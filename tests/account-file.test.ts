import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountInfo } from '../src/shared/account'

const { vault, log } = vi.hoisted(() => ({
  vault: {
    isEncryptionAvailable: vi.fn(),
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: vi.fn(),
    decryptString: vi.fn()
  },
  log: vi.fn()
}))
vi.mock('electron', () => ({ app: {}, safeStorage: vault }))
vi.mock('../src/main/logger', () => ({ createLogger: () => ({ warn: log }) }))
vi.mock('node:child_process', async (original) => {
  const mod = await original<typeof import('node:child_process')>()
  return { ...mod, spawnSync: vi.fn(mod.spawnSync) }
})

const { AccountStorage } = await import('../src/main/account-storage')
const { AccountService } = await import('../src/main/account')
const { writeProfileJson } = await import('../src/main/store')
const native = process.env.LARTO_TEST_SIDECAR
const modes = native ? ['TypeScript', 'Rust'] : ['TypeScript']
let dir: string
let file: string

// Storage fixtures only. They never install an AccountService identity or answer an API call.
function metadata(env: AccountInfo['env'] = 'feishu'): AccountInfo {
  const tenant = {
    id: '',
    name: '',
    userId: '',
    brand: env,
    credentialId: '',
    isLogin: false,
    avatar: ''
  }
  return {
    env,
    user: { id: '', name: '存储检查', avatar: '', displayName: '', loginCredentialId: '' },
    tenant,
    tenantList: [tenant]
  }
}
const values = () => ({
  session: randomBytes(16).toString('hex'),
  sessionList: [randomBytes(12).toString('hex'), randomBytes(12).toString('hex')],
  extra: [
    {
      name: 'context',
      value: randomBytes(8).toString('hex'),
      domain: '.example.invalid',
      path: '/',
      secure: true,
      httpOnly: true,
      expirationDate: 123
    }
  ]
})
const empty = {
  version: 1,
  env: null,
  sessionEnc: null,
  sessionListEnc: null,
  extraEnc: null,
  account: null
}
const disk = () => JSON.parse(readFileSync(file, 'utf8'))
const rpcCalls = () =>
  vi.mocked(spawnSync).mock.calls.map((call) => JSON.parse(String(call[2]?.input)))
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'larto-vault-'))
  file = join(dir, 'account.json')
  vi.mocked(spawnSync).mockClear()
  log.mockClear()
  // Opaque handles model the safeStorage boundary, not cryptography.
  const handles = new Map<string, string>()
  vault.isEncryptionAvailable.mockReset().mockReturnValue(true)
  vault.encryptString.mockReset().mockImplementation((plain: string) => {
    const bytes = randomBytes(36)
    handles.set(bytes.toString('base64'), plain)
    return bytes
  })
  vault.decryptString.mockReset().mockImplementation((enc: Buffer) => {
    const value = handles.get(enc.toString('base64'))
    if (value === undefined) throw new Error('key unavailable')
    return value
  })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe.each(modes)('AccountStorage %s', (mode) => {
  const create = () => new AccountStorage(dir, mode === 'Rust' ? native : null)
  it('stores only sealed cookies, preserves both brands and commits the complete next snapshot', () => {
    const store = create()
    expect(store.restore('feishu')).toBeNull()
    const a = metadata(),
      secrets = values()
    store.save(a, secrets)
    expect(disk()).toStrictEqual({
      version: 1,
      env: a.env,
      account: a,
      sessionEnc: expect.any(String),
      sessionListEnc: expect.any(String),
      extraEnc: expect.any(String)
    })
    expect(vault.encryptString.mock.calls.map((c) => c[0])).toStrictEqual([
      secrets.session,
      secrets.sessionList.join('_'),
      JSON.stringify(secrets.extra)
    ])
    const raw = readFileSync(file, 'utf8')
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    if (mode === 'Rust') {
      expect(rpcCalls().map((c) => c.method)).toEqual(['account.load', 'account.save'])
      expect(rpcCalls()[1].params).toStrictEqual({ contents: raw })
      expect(vi.mocked(spawnSync).mock.calls[1]?.[1]).toEqual(['--account'])
      expect(JSON.parse(String(vi.mocked(spawnSync).mock.results[1]?.value.stdout)).result).toEqual(
        { ok: true }
      )
    } else expect(spawnSync).not.toHaveBeenCalled()
    for (const item of [secrets.session, ...secrets.sessionList, secrets.extra[0]!.value]) {
      expect(raw).not.toContain(item)
      expect(JSON.stringify(vi.mocked(spawnSync).mock.calls)).not.toContain(item)
    }
    expect(create().restore('lark')).toBeNull()
    expect(vault.decryptString).not.toHaveBeenCalled()
    expect(create().restore(a.env)).toEqual({ account: a, secrets })
    const next = { ...a, tenant: { ...a.tenant, userId: 'next', credentialId: 'other' } }
    const rotated = { ...secrets, session: values().session }
    store.save(next, rotated)
    expect(create().restore(a.env)).toEqual({ account: next, secrets: rotated })
    const lark = metadata('lark')
    const other = { ...values(), sessionList: [], extra: [] }
    store.save(lark, other)
    expect(disk().extraEnc).toBeNull()
    expect(create().restore('lark')).toEqual({ account: lark, secrets: other })
    store.clear()
    expect(disk()).toEqual(empty)
    expect(create().restore('lark')).toBeNull()
    expect(readdirSync(dir)).toEqual(['account.json'])
    if (mode === 'Rust') {
      expect(rpcCalls().at(-2)).toMatchObject({ method: 'account.clear', params: {} })
      for (const call of vi.mocked(spawnSync).mock.results)
        expect(JSON.parse(String(call.value.stdout)).error).toBeUndefined()
    }
  })
  it('reads older v1 profiles without device cookies or tenant defaults and tolerates damaged extra data', () => {
    const secrets = values()
    create().save(metadata(), secrets)
    const old = disk()
    delete old.extraEnc
    delete old.account.tenantList
    delete old.account.user.loginCredentialId
    delete old.account.tenant.credentialId
    for (const extra of [undefined, 'not valid base64', 'AA==']) {
      writeFileSync(file, JSON.stringify({ ...old, extraEnc: extra }))
      const result = create().restore('feishu')
      expect(result?.secrets).toEqual({ ...secrets, extra: [] })
      expect(result?.account).toMatchObject({
        tenantList: [],
        user: { loginCredentialId: '' },
        tenant: { credentialId: '' }
      })
    }
  })
  it('reads an unversioned legacy profile locally and writes v1 on the next save', () => {
    const secrets = values()
    create().save(metadata(), secrets)
    const legacy = disk()
    delete legacy.version
    writeFileSync(file, JSON.stringify(legacy))
    const reopened = create()
    expect(reopened.restore('feishu')).toEqual({ account: metadata(), secrets })
    expect(disk()).toEqual(legacy)
    reopened.save(metadata(), secrets)
    expect(disk().version).toBe(1)
    expect(create().restore('feishu')?.secrets).toEqual(secrets)
  })
  it('never decrypts mismatched, plaintext, partial or unknown-version records', () => {
    create().save(metadata(), values())
    const old = disk()
    for (const changed of [
      { version: 2 },
      { env: 'lark' },
      { account: { ...old.account, env: 'lark' } },
      { sessionEnc: null },
      { session: 'forbidden' },
      { account: { env: 'feishu' } }
    ]) {
      const input = JSON.stringify({ ...old, ...changed })
      writeFileSync(file, input)
      const store = create()
      expect(store.restore('feishu')).toBeNull()
      expect(store.restore('lark')).toBeNull()
      expect(readFileSync(file, 'utf8')).toBe(input)
    }
    expect(vault.decryptString).not.toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toContain('forbidden')
  })
  it('keeps the on-disk profile after transient decryption failure and retries on next launch', () => {
    const secrets = values()
    create().save(metadata(), secrets)
    const contents = readFileSync(file, 'utf8')
    vault.decryptString.mockImplementationOnce(() => {
      throw new Error(secrets.session)
    })
    expect(create().restore('feishu')).toBeNull()
    expect(readFileSync(file, 'utf8')).toBe(contents)
    expect(create().restore('feishu')?.secrets).toEqual(secrets)
    expect(JSON.stringify(log.mock.calls)).not.toContain(secrets.session)
  })
  it('clears the old profile on keyring loss or partial encryption failure without leaking inputs', () => {
    const store = create()
    const secrets = values()
    store.save(metadata(), secrets)
    vault.isEncryptionAvailable.mockReturnValue(false)
    expect(store.restore('feishu')).toBeNull()
    expect(vault.decryptString).not.toHaveBeenCalled()
    expect(disk()).toEqual(empty)
    vault.encryptString.mockClear()
    store.save(metadata(), secrets)
    expect(vault.encryptString).not.toHaveBeenCalled()
    expect(disk()).toEqual(empty)
    vault.isEncryptionAvailable.mockReturnValue(true)
    store.save(metadata(), secrets)
    vault.encryptString.mockReturnValueOnce(randomBytes(32)).mockImplementationOnce(() => {
      throw new Error(secrets.session)
    })
    store.save(metadata(), secrets)
    expect(disk()).toEqual(empty)
    expect(JSON.stringify(log.mock.calls)).not.toContain(secrets.session)
    expect(JSON.stringify(rpcCalls())).not.toContain(secrets.session)
  })
  it('propagates failed commits and clears the current process on logout even when disk cleanup fails', () => {
    mkdirSync(file)
    expect(() => create().save(metadata(), values())).toThrow()
    const service = new AccountService(
      () => 'feishu',
      () => 'en-US',
      () => ({ mode: 'system', url: '', bypass: '' }),
      create()
    )
    const changed = vi.fn()
    service.on('change', changed)
    expect(() => service.logout()).toThrow()
    expect(changed).toHaveBeenCalledExactlyOnceWith({ status: 'signedOut' })
    expect(service.getCookie()).toBeNull()
    expect(service.getSession()).toBeNull()
    expect(service.getAdoptCookies()).toBeNull()
    expect(readdirSync(dir)).toEqual(['account.json'])
  })
  it.skipIf(process.platform === 'win32')('never follows an account file symlink', () => {
    const original = join(dir, 'other.json')
    create().save(metadata(), values())
    const contents = readFileSync(file, 'utf8')
    writeProfileJson(original, contents)
    rmSync(file)
    symlinkSync(original, file)
    expect(create().restore('feishu')).toBeNull()
    expect(vault.decryptString).not.toHaveBeenCalled()
    create().clear()
    expect(disk()).toEqual(empty)
    expect(readFileSync(original, 'utf8')).toBe(contents)
  })
})

it.each(['crash', 'timeout', 'bad id', 'old binary', 'bad record', 'false missing'])(
  'falls back to the local record after %s and never retries a disabled transport',
  (reason) => {
    const secrets = values()
    new AccountStorage(dir, null).save(metadata(), secrets)
    const result = { contents: reason === 'false missing' ? null : '{bad' }
    const stdout = JSON.stringify({
      jsonrpc: '2.0',
      id: reason === 'bad id' ? 2 : 1,
      ...(reason === 'old binary' ? { error: { code: -32601 } } : { result })
    })
    vi.mocked(spawnSync).mockReturnValueOnce({
      status: reason === 'crash' ? 1 : 0,
      stdout,
      error: reason === 'timeout' ? new Error('timeout') : undefined
    } as never)
    const store = new AccountStorage(dir, 'test', 25)
    expect(store.restore('feishu')?.secrets).toEqual(secrets)
    store.clear()
    expect(disk()).toEqual(empty)
    expect(spawnSync).toHaveBeenCalledExactlyOnceWith(
      'test',
      ['--account'],
      expect.objectContaining({ timeout: 25, killSignal: 'SIGKILL' })
    )
  }
)
it.each(['save', 'clear'])(
  'recognizes %s committed before the reply was lost and never replaces the file twice',
  (op) => {
    let inode: number | undefined
    const store = new AccountStorage(dir, 'test')
    vi.mocked(spawnSync).mockImplementationOnce((_bin, _args, opts) => {
      const rpc = JSON.parse(String(opts?.input))
      writeProfileJson(file, op === 'clear' ? JSON.stringify(empty, null, 2) : rpc.params.contents)
      inode = statSync(file).ino
      return { status: 1, stdout: '' } as never
    })
    if (op === 'clear') store.clear()
    else store.save(metadata(), values())
    expect(statSync(file).ino).toBe(inode)
    expect(rpcCalls()[0].method).toBe('account.' + op)
    store.clear()
    expect(spawnSync).toHaveBeenCalledOnce()
    expect(disk()).toEqual(empty)
  }
)
it('can replace and clear encrypted data with a missing executable', () => {
  const secrets = values()
  const store = new AccountStorage(dir, join(dir, 'absent'))
  store.save(metadata(), secrets)
  expect(new AccountStorage(dir, null).restore('feishu')?.secrets).toEqual(secrets)
  store.clear()
  expect(disk()).toEqual(empty)
})

if (native) {
  it('restores identical records when enabling or disabling the sidecar between launches', () => {
    const local = new AccountStorage(dir, null)
    const rust = new AccountStorage(dir, native)
    const secrets = values()
    local.save(metadata(), secrets)
    expect(rust.restore('feishu')?.secrets).toEqual(secrets)
    const next = { ...secrets, session: values().session }
    rust.save(metadata(), next)
    expect(local.restore('feishu')?.secrets).toEqual(next)
    local.clear()
    expect(rust.restore('feishu')).toBeNull()
    expect(rpcCalls().map((c) => c.method)).toEqual([
      'account.load',
      'account.save',
      'account.load'
    ])
  })
}

it('falls back on write timeout before commit, then clears the replacement without replaying RPC', () => {
  const local = new AccountStorage(dir, null)
  const store = new AccountStorage(dir, 'test')
  const previous = values()
  local.save(metadata(), previous)
  vi.mocked(spawnSync).mockReturnValueOnce({
    status: null,
    stdout: '',
    error: new Error('timeout')
  } as never)
  const next = values()
  store.save(metadata('lark'), next)
  expect(local.restore('feishu')).toBeNull()
  expect(local.restore('lark')?.secrets).toEqual(next)
  store.clear()
  expect(disk()).toEqual(empty)
  expect(spawnSync).toHaveBeenCalledOnce()
})
