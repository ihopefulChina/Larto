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
import { alignTenant, matchesSwitchTarget } from '../src/main/passport'
import { withoutCredentialIds } from '../src/main/account-work'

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

it('removes all switch credentials from MCP without changing the stored metadata', () => {
  const original = metadata()
  original.user.loginCredentialId = 'private-login'
  original.tenant.credentialId = 'private-primary'
  original.tenantList.push({
    ...original.tenant,
    name: 'Second',
    credentialId: 'private-secondary'
  })
  const visible = withoutCredentialIds(original)
  expect(JSON.stringify(visible)).not.toContain('private-')
  expect(visible.tenantList[1]?.name).toBe('Second')
  expect(visible.user.loginCredentialId).toBe('')
  expect(original.tenantList[1]?.credentialId).toBe('private-secondary')
  expect(original.tenant.credentialId).toBe('private-primary')
  expect(original.user.loginCredentialId).toBe('private-login')
})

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

it.each(['feishu', 'lark'] as const)(
  'keeps a verified %s tenant across incomplete profile refreshes and switches',
  (env) => {
    const profile = metadata(env)
    profile.user.id = profile.tenant.userId = 'selected'
    const primaryRow = { ...profile.tenant }
    const other = { ...primaryRow, userId: 'other' }
    profile.tenantList = [other, primaryRow]
    const target = { ...profile.tenant, id: 'verified', credentialId: 'never-copy' }
    expect(alignTenant(profile, { ...target, userId: 'other' })).toBe(false)
    expect(alignTenant(profile, { ...target, brand: env === 'feishu' ? 'lark' : 'feishu' })).toBe(
      false
    )
    expect(profile.tenant.id).toBe('')
    expect(alignTenant(profile, target)).toBe(true)
    expect(profile.tenant.id).toBe('verified')
    expect(primaryRow.id).toBe('verified')
    expect(other.id).toBe('')
    expect(profile.tenant.credentialId).toBe('')
    expect(alignTenant(profile, { ...target, id: 'conflict' })).toBe(false)
    expect(profile.tenant.id).toBe('verified')
  }
)

it('allows an unfamiliar brand on refresh without enabling unknown switch targets', () => {
  const profile = metadata()
  profile.user.id = profile.tenant.userId = 'same'
  const original = { ...profile.tenant, id: 'old', brand: 'future-brand' }
  expect(alignTenant(profile, original)).toBe(true)
  expect(profile.tenant.id).toBe('old')
})

it('requires the new profile to match both the selected user and tenant before saving', () => {
  const profile = metadata()
  profile.user.id = profile.tenant.userId = 'next'
  profile.tenant.id = 'selected'
  expect(matchesSwitchTarget(profile, profile.tenant)).toBe(true)
  expect(matchesSwitchTarget(profile, { ...profile.tenant, userId: 'previous' })).toBe(false)
  expect(matchesSwitchTarget(profile, { ...profile.tenant, id: 'previous' })).toBe(false)
  expect(matchesSwitchTarget(profile, { ...profile.tenant, id: '' })).toBe(true)
})

describe.each(modes)('AccountStorage %s', (mode) => {
  const create = () => new AccountStorage(dir, mode === 'Rust' ? native : null)
  const serviceFor = (store = create()) =>
    new AccountService(
      () => 'feishu',
      () => 'en-US',
      () => ({ mode: 'system', url: '', bypass: '' }),
      store
    )

  it('reports a site wipe cookie error without resetting the account and ignores superseded results', async () => {
    const service = serviceFor()
    const changed = vi.fn()
    service.on('change', changed)
    const rejected = () => Promise.reject(new Error('private'))
    await service.observeCookieRestore(rejected())
    expect(service.getState()).toEqual({ status: 'signedOut', cleanup: 'cookies' })
    expect(changed).toHaveBeenCalledExactlyOnceWith(service.getState(), 'cookies')
    const late = service.observeCookieRestore(rejected())
    service.retrySync()
    await late
    expect(service.getState()).toEqual({ status: 'signedOut' })
    expect(changed).toHaveBeenCalledTimes(2)
    service.cookieSyncFailed(service.getState())
    await service.observeCookieRestore(Promise.resolve())
    expect(service.getState()).toEqual({ status: 'signedOut' })
    expect(changed).toHaveBeenCalledTimes(3)
    expect(changed).toHaveBeenLastCalledWith(service.getState(), 'cookies')
  })

  it('preserves a storage failure when the site wipe repairs only the cookie cleanup', async () => {
    const service = serviceFor()
    mkdirSync(file)
    const failed = service.logout()
    service.cookieSyncFailed(failed)
    expect(service.getState()).toEqual({ status: 'signedOut', cleanup: 'both' })
    await service.observeCookieRestore(Promise.resolve())
    expect(service.getState()).toEqual({ status: 'signedOut', cleanup: 'storage' })
  })

  it.each(['before cancel', 'after cancel', 'login failure'])(
    'retains a failed cleanup across a sign-in prompt (%s)',
    async (when) => {
      const service = serviceFor()
      const initial = service.logout()
      service.cookieSyncFailed(initial)
      service.retrySync()
      const owner = service.getState()
      const gate = Promise.withResolvers<void>()
      const login = service.login(() => gate.promise)
      if (when !== 'after cancel') service.cookieSyncFailed(owner)
      expect(service.getState().status).toBe('signingIn')
      if (when === 'login failure') {
        gate.reject(new Error('network unavailable'))
        await expect(login).rejects.toMatchObject({ code: 'ERR_PROXY_CONNECTION_FAILED' })
      } else {
        service.cancelLogin()
        if (when === 'after cancel') service.cookieSyncFailed(owner)
        gate.resolve()
        await login
      }
      expect(service.getState()).toEqual({ status: 'signedOut', cleanup: 'cookies' })
      service.retrySync()
      service.cookieSyncFailed(owner)
      expect(service.getState()).toEqual({ status: 'signedOut' })
      expect(service.getAdoptCookies()).toBeNull()
    }
  )

  it('keeps storage and cookie errors separate across sign-in and ignores late site wipes after logout', async () => {
    const service = serviceFor()
    mkdirSync(file)
    service.logout()
    const gate = Promise.withResolvers<void>()
    const login = service.login(() => gate.promise)
    await service.observeCookieRestore(Promise.reject(new Error('private')))
    expect(service.getState().status).toBe('signingIn')
    const repair = service.observeCookieRestore(Promise.resolve())
    service.cancelLogin()
    expect(service.getState()).toEqual({ status: 'signedOut', cleanup: 'both' })
    await repair
    expect(service.getState()).toEqual({ status: 'signedOut', cleanup: 'storage' })
    const late = service.observeCookieRestore(Promise.reject(new Error('private')))
    rmSync(file, { recursive: true })
    service.logout()
    gate.resolve()
    await Promise.all([late, login])
    expect(service.getState()).toEqual({ status: 'signedOut' })
  })

  it('distinguishes a missing or cleared session from a damaged or unreadable one', () => {
    for (const setup of [() => {}, () => create().clear()]) {
      setup()
      const service = serviceFor()
      service.restore()
      expect(service.getState()).toEqual({ status: 'signedOut' })
      expect(service.retryRestore()).toBe('ignored')
    }
    for (const kind of ['directory', 'damaged']) {
      rmSync(file)
      if (kind === 'directory') mkdirSync(file)
      else writeFileSync(file, '{"private-marker":')
      const service = serviceFor()
      service.restore()
      expect(service.getState()).toEqual({ status: 'signedOut', restoreIssue: 'unreadable' })
      const changed = vi.fn()
      service.on('change', changed)
      expect(service.retryRestore()).toBe('failed')
      expect(changed).toHaveBeenCalledExactlyOnceWith(service.getState(), 'prompt')
      service.cookieSyncFailed(service.getState())
      expect(service.retryRestore()).toBe('ignored')
      service.retrySync()
      expect(service.getState()).toEqual({ status: 'signedOut', restoreIssue: 'unreadable' })
      if (kind === 'damaged') expect(readFileSync(file, 'utf8')).toBe('{"private-marker":')
      rmSync(file, { recursive: true })
      create().clear()
      expect(service.retryRestore()).toBe('empty')
      expect(service.retrySave()).toBe('ignored')
      expect(service.getState()).toEqual({ status: 'signedOut' })
      expect(service.retryRestore()).toBe('ignored')
    }
    expect(vault.decryptString).not.toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-marker')
  })

  it('does not retry a failed restore after logout or during a new sign-in', async () => {
    writeFileSync(file, '{')
    const service = serviceFor()
    service.restore()
    const pending = Promise.withResolvers<void>()
    const login = service.login(() => pending.promise)
    expect(service.retrySave()).toBe('ignored')
    expect(service.retryRestore()).toBe('ignored')
    service.cancelLogin()
    pending.resolve()
    await login
    expect(service.getState()).toEqual({ status: 'signedOut', restoreIssue: 'unreadable' })
    service.logout()
    expect(service.retryRestore()).toBe('ignored')
    expect(disk()).toEqual(empty)
  })

  it('exposes a cleanup retry if the system cannot protect or discard a previous session', () => {
    const store = create()
    store.save(metadata(), values())
    vault.isEncryptionAvailable.mockReturnValue(false)
    const clear = vi.spyOn(store, 'clear').mockImplementationOnce(() => {
      throw new Error('private-marker')
    })
    const service = serviceFor(store)
    service.restore()
    expect(service.getState()).toEqual({ status: 'signedOut', cleanup: 'storage' })
    expect(service.retryRestore()).toBe('ignored')
    service.retrySync()
    expect(clear).toHaveBeenCalledTimes(2)
    expect(disk()).toEqual(empty)
    expect(service.getState()).toEqual({ status: 'signedOut' })
    expect(vault.decryptString).not.toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-marker')
  })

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
      // The first launch has no file, so the first native call must be a sealed write.
      expect(rpcCalls().map((c) => c.method)).toEqual(['account.save'])
      expect(rpcCalls()[0].params).toStrictEqual({ contents: raw })
      expect(vi.mocked(spawnSync).mock.calls[0]?.[1]).toEqual(['--account'])
      expect(JSON.parse(String(vi.mocked(spawnSync).mock.results[0]?.value.stdout)).result).toEqual(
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
    const nextTenant = { ...a.tenant, userId: 'next', credentialId: 'other' }
    const next = {
      ...a,
      user: { ...a.user, id: nextTenant.userId },
      tenant: nextTenant,
      tenantList: [{ ...a.tenant, userId: 'previous' }, nextTenant]
    }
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
    for (const extra of [
      undefined,
      'not valid base64',
      'AA==',
      123,
      { value: 'invalid-extra' },
      ['invalid-extra']
    ]) {
      writeFileSync(file, JSON.stringify({ ...old, extraEnc: extra }))
      const result = create().restore('feishu')
      if (mode === 'Rust') {
        const response = String(vi.mocked(spawnSync).mock.results.at(-1)?.value.stdout)
        expect(JSON.parse(response).error).toBeUndefined()
        expect(response).not.toContain('not valid base64')
        expect(response).not.toContain('invalid-extra')
      }
      expect(result?.secrets).toEqual({ ...secrets, extra: [] })
      expect(result?.account).toMatchObject({
        tenantList: [],
        user: { loginCredentialId: '' },
        tenant: { credentialId: '' }
      })
    }
  })
  it.each(['feishu', 'lark'] as const)(
    'restores the %s picker without duplicates or unrelated brands',
    (env) => {
      const record = metadata(env)
      record.user.id = record.tenant.userId = 'primary'
      const other = env === 'feishu' ? 'lark' : 'feishu'
      const first = { ...record.tenant, userId: 'other', brand: env + '-pre' }
      record.tenantList = [
        { ...first, brand: other, isLogin: true },
        first,
        { ...first, isLogin: true },
        { ...first, userId: 'foreign', brand: other + '-boe' },
        { ...first, userId: 'unknown', brand: 'unknown' }
      ]
      create().save(record, values())
      const bytes = readFileSync(file, 'utf8')
      const expected = [record.tenant, first]
      expect(create().restore(env)?.account.tenantList).toEqual(expected)
      if (mode === 'Rust') {
        const response = JSON.parse(String(vi.mocked(spawnSync).mock.results.at(-1)?.value.stdout))
        expect(JSON.parse(response.result.contents).account.tenantList).toEqual(expected)
      }
      expect(readFileSync(file, 'utf8')).toBe(bytes)
    }
  )

  it('reads an unversioned legacy profile and writes v1 only on the next save', () => {
    const secrets = values()
    create().save(metadata(), secrets)
    const legacy = disk()
    delete legacy.version
    writeFileSync(file, JSON.stringify(legacy))
    const reopened = create()
    expect(reopened.restore('feishu')).toEqual({ account: metadata(), secrets })
    expect(disk()).toEqual(legacy)
    reopened.save(metadata(), secrets)
    if (mode === 'Rust') {
      expect(rpcCalls().at(-1)?.method).toBe('account.save')
      for (const call of vi.mocked(spawnSync).mock.results)
        expect(JSON.parse(String(call.value.stdout)).error).toBeUndefined()
    }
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
    const store = create()
    const service = serviceFor(store)
    service.restore()
    expect(service.getState()).toEqual({ status: 'signedOut', restoreIssue: 'locked' })
    expect(service.getSession()).toBeNull()
    expect(readFileSync(file, 'utf8')).toBe(contents)
    expect(create().restore('feishu')?.secrets).toEqual(secrets)
    expect(store.restore('feishu')?.secrets).toEqual(secrets)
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
  it.each([true, false])(
    'preserves the old file when optional metadata is malformed (keyring %s)',
    (available) => {
      const store = create()
      store.save(metadata(), values())
      const original = readFileSync(file)
      const invalid = metadata()
      invalid.tenantList = [{ ...invalid.tenant, isLogin: 'false' as unknown as boolean }]
      vault.encryptString.mockClear()
      vault.isEncryptionAvailable.mockReturnValue(available)
      const clear = vi.spyOn(store, 'clear')
      expect(() => store.save(invalid, values())).toThrow('inconsistent account metadata')
      expect(clear).not.toHaveBeenCalled()
      expect(vault.encryptString).not.toHaveBeenCalled()
      expect(readFileSync(file)).toEqual(original)
    }
  )

  it.each(['encryption', 'keyring'])(
    'reports an uncleared old record after %s failure and retries only local storage',
    (cause) => {
      const store = create()
      const current = values()
      store.save(metadata(), values())
      const old = readFileSync(file)
      const clear = vi.spyOn(store, 'clear').mockImplementationOnce(() => {
        throw new Error(current.session)
      })
      if (cause === 'encryption')
        vault.encryptString.mockImplementationOnce(() => {
          throw new Error(current.session)
        })
      else vault.isEncryptionAvailable.mockReturnValue(false)
      expect(store.save(metadata(), current)).toBe('stale')
      expect(readFileSync(file)).toEqual(old)
      expect(clear).toHaveBeenCalledTimes(1)
      expect(vault.decryptString).not.toHaveBeenCalled()
      vault.isEncryptionAvailable.mockReturnValue(false)
      expect(store.save(metadata(), current)).toBe('memoryOnly')
      expect(disk()).toEqual(empty)
      vault.isEncryptionAvailable.mockReturnValue(true)
      expect(store.save(metadata(), current)).toBeUndefined()
      expect(create().restore('feishu')?.secrets).toEqual(current)
      expect(JSON.stringify(log.mock.calls)).not.toContain(current.session)
      expect(JSON.stringify(rpcCalls())).not.toContain(current.session)
    }
  )

  it('does not replace the previous file when a switch produced an inconsistent snapshot', () => {
    const store = create()
    store.save(metadata(), values())
    const previous = disk()
    const mixed = metadata()
    mixed.tenant.userId = 'mismatch'
    expect(() => store.save(mixed, values())).toThrow('inconsistent')
    expect(disk()).toEqual(previous)
  })
  it.each(['wrong user', 'wrong brand', 'other prerelease brand'])(
    'rejects %s before any decryption',
    (kind) => {
      create().save(metadata(), values())
      const saved = disk()
      if (kind === 'wrong user') saved.account.tenant.userId = 'conflict'
      else saved.account.tenant.brand = kind === 'wrong brand' ? 'lark' : 'lark-pre'
      writeProfileJson(file, JSON.stringify(saved))
      expect(create().restore('feishu')).toBeNull()
      expect(vault.decryptString).not.toHaveBeenCalled()
      expect(disk()).toEqual(saved)
    }
  )

  it.each(['', 'feishu-boe', 'feishu-pre'])(
    'accepts matching legacy, BOE and pre-release records (%s)',
    (brand) => {
      const user = metadata()
      user.tenant.brand = brand
      create().save(user, values())
      expect(create().restore('feishu')?.account).toEqual(user)
    }
  )
  it('revokes access, reports failed account cleanup and retries without retaining stale errors', () => {
    mkdirSync(file)
    expect(() => create().save(metadata(), values())).toThrow(
      expect.objectContaining({ code: 'ACCOUNT_WRITE_FAILED' })
    )
    const service = new AccountService(
      () => 'feishu',
      () => 'en-US',
      () => ({ mode: 'system', url: '', bypass: '' }),
      create()
    )
    const changed = vi.fn()
    service.on('change', changed)
    const failed = service.logout()
    expect(changed).toHaveBeenCalledExactlyOnceWith({ status: 'signedOut', cleanup: 'storage' })
    expect(service.getCookie()).toBeNull()
    expect(service.getSession()).toBeNull()
    expect(service.getAdoptCookies()).toBeNull()
    expect(readdirSync(dir)).toEqual(['account.json'])
    service.cookieSyncFailed(failed)
    expect(service.getState()).toEqual({ status: 'signedOut', cleanup: 'both' })
    rmSync(file, { recursive: true })
    service.retrySync()
    service.cookieSyncFailed(failed)
    expect(service.getState()).toEqual({ status: 'signedOut' })
    expect(disk()).toEqual(empty)
    service.retrySync()
    expect(changed).toHaveBeenCalledTimes(2)
    service.cookieSyncFailed(service.getState())
    expect(service.getState()).toEqual({ status: 'signedOut', cleanup: 'cookies' })
    service.retrySync()
    expect(changed).toHaveBeenCalledTimes(3)
    expect(service.getState()).toEqual({ status: 'signedOut' })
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
