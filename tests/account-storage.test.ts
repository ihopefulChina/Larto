import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({
  profile: '',
  fetch: vi.fn(),
  decrypt: vi.fn(),
  available: true,
  failBackendLookup: false,
  backend: 'gnome_libsecret' as Electron.SafeStorage extends {
    getSelectedStorageBackend(): infer B
  }
    ? B
    : string
}))

vi.mock('electron', () => ({
  app: { getPath: () => storage.profile, getVersion: () => 'test' },
  BrowserWindow: class {},
  safeStorage: {
    isEncryptionAvailable: () => storage.available,
    decryptString: storage.decrypt,
    getSelectedStorageBackend: () => {
      if (storage.failBackendLookup) throw new Error('backend unavailable')
      return storage.backend
    }
  },
  session: { defaultSession: { fetch: storage.fetch } }
}))

const { AccountService, denyAllSessionPermissions, hasSecureAccountStorage } =
  await import('../src/main/account')
const { setHttpSidecar } = await import('../src/main/http')

beforeEach(() => {
  storage.available = true
  storage.failBackendLookup = false
  storage.backend = 'gnome_libsecret'
})

describe('hasSecureAccountStorage', () => {
  it('requires the OS encryption service on every platform', () => {
    storage.available = false
    expect(hasSecureAccountStorage('darwin')).toBe(false)
    expect(hasSecureAccountStorage('win32')).toBe(false)
    expect(hasSecureAccountStorage('linux')).toBe(false)
  })

  it('accepts macOS Keychain and Windows DPAPI when available', () => {
    storage.backend = 'basic_text'
    expect(hasSecureAccountStorage('darwin')).toBe(true)
    expect(hasSecureAccountStorage('win32')).toBe(true)
  })

  it('rejects Linux basic_text and unknown backends but accepts keyrings', () => {
    storage.backend = 'basic_text'
    expect(hasSecureAccountStorage('linux')).toBe(false)
    storage.backend = 'unknown'
    expect(hasSecureAccountStorage('linux')).toBe(false)
    storage.failBackendLookup = true
    expect(hasSecureAccountStorage('linux')).toBe(false)
    storage.failBackendLookup = false
    for (const backend of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'] as const) {
      storage.backend = backend
      expect(hasSecureAccountStorage('linux')).toBe(true)
    }
  })
})

it('reports failed identity adoption and discards a pending cookie read across logout', async () => {
  storage.profile = mkdtempSync(join(tmpdir(), 'larto-adopt-'))
  try {
    const account = new AccountService(
      () => 'feishu',
      () => 'en-US',
      () => ({ mode: 'system', url: '', bypass: '' })
    )
    const empty = { session: '', sessionList: [], extra: [] }
    storage.fetch.mockRejectedValueOnce(new Error('offline'))
    await expect(account.adoptSession(async () => empty)).rejects.toThrow('offline')
    expect(account.getState()).toEqual({ status: 'signedOut' })
    let finish!: () => void
    const pending = account.adoptSession(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(empty)
        })
    )
    account.logout()
    finish()
    await expect(pending).rejects.toThrow('superseded')
    expect(storage.fetch).toHaveBeenCalledTimes(1)
  } finally {
    rmSync(storage.profile, { recursive: true, force: true })
  }
})

it('does not send a pending Passport request after logout during request preparation', async () => {
  storage.profile = mkdtempSync(join(tmpdir(), 'larto-passport-'))
  storage.fetch.mockClear()
  try {
    const account = new AccountService(
      () => 'lark',
      () => 'en-US',
      () => ({ mode: 'system', url: '', bypass: '' })
    )
    const request = vi.fn(async () => {
      account.logout()
      throw new Error('sidecar exited')
    })
    setHttpSidecar({ request })
    await expect(
      account.adoptSession(async () => ({ session: '', sessionList: [], extra: [] }))
    ).rejects.toThrow('superseded')
    expect(request).toHaveBeenCalledExactlyOnceWith('http.prepare', {
      version: 'test',
      method: 'GET',
      hasBody: false,
      passport: { env: 'lark', locale: 'en-US', operation: 'user' }
    })
    expect(storage.fetch).not.toHaveBeenCalled()
    expect(account.getState()).toEqual({ status: 'signedOut' })
  } finally {
    setHttpSidecar()
    rmSync(storage.profile, { recursive: true, force: true })
  }
})

it('ignores incomplete persisted profile metadata before reading credentials', () => {
  storage.profile = mkdtempSync(join(tmpdir(), 'larto-profile-'))
  try {
    writeFileSync(
      join(storage.profile, 'account.json'),
      JSON.stringify({
        env: 'feishu',
        sessionEnc: 'unreadable',
        sessionListEnc: 'unreadable',
        account: { env: 'feishu' }
      })
    )
    const account = new AccountService(
      () => 'feishu',
      () => 'en-US',
      () => ({ mode: 'system', url: '', bypass: '' })
    )
    account.restore()
    expect(storage.decrypt).not.toHaveBeenCalled()
    expect(account.getState()).toEqual({ status: 'signedOut', restoreIssue: 'unreadable' })
  } finally {
    rmSync(storage.profile, { recursive: true, force: true })
  }
})

describe('login session permissions', () => {
  it('denies checks and requests in the throw-away passport partition', () => {
    const setPermissionCheckHandler = vi.fn()
    const setPermissionRequestHandler = vi.fn()
    denyAllSessionPermissions({
      setPermissionCheckHandler,
      setPermissionRequestHandler
    } as unknown as Parameters<typeof denyAllSessionPermissions>[0])

    const check = setPermissionCheckHandler.mock.calls[0]?.[0] as () => boolean
    expect(check()).toBe(false)
    let decision: boolean | undefined
    const request = setPermissionRequestHandler.mock.calls[0]?.[0] as (
      contents: unknown,
      permission: string,
      callback: (allowed: boolean) => void
    ) => void
    request(null, 'media', (allowed) => {
      decision = allowed
    })
    expect(decision).toBe(false)
  })
})
