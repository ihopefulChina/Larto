import { describe, expect, it, vi } from 'vitest'
import {
  defaultPermissionDecision,
  GuestPermissionPolicy,
  loadPermissionPolicy,
  permissionOrigin
} from '../src/main/permissions'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { hasSandboxOptOut } from '../src/main/security'

describe('guest permission policy', () => {
  it('revokes simulated location grants and pending requests but preserves denials and other permissions', async () => {
    const policy = new GuestPermissionPolicy()
    const a = 'https://one.example'
    const b = 'https://two.example'
    const allow = vi.fn(async () => true)
    await policy.request('geolocation', a, [], allow)
    await policy.request('clipboard-read', a, [], allow)
    policy.edit(b, { scope: 'geolocation', state: 'deny' })
    const granted = policy.grant(a, 'geolocation')
    const pending = policy.request(
      'geolocation',
      'https://three.example',
      [],
      () => new Promise(() => {})
    )
    policy.resetLocationGrants()
    expect(await pending).toBe(false)
    expect(granted()).toBe(false)
    expect(policy.check('geolocation', a)).toBe(false)
    expect(policy.check('clipboard-read', a)).toBe(true)
    expect(await policy.request('geolocation', b, [], allow)).toBe(false)
    expect(allow).toHaveBeenCalledTimes(2)
  })
  it('only accepts HTTP(S) origins', () => {
    expect(permissionOrigin('https://example.com/path')).toBe('https://example.com')
    expect(permissionOrigin('http://localhost:5173/page')).toBe('http://localhost:5173')
    expect(permissionOrigin('file:///tmp/page.html')).toBeNull()
    expect(permissionOrigin('data:text/html,hello')).toBeNull()
    expect(permissionOrigin('not a url')).toBeNull()
  })

  it('allows sanitized writes, prompts for known sensitive capabilities and denies unknowns', () => {
    expect(defaultPermissionDecision('clipboard-sanitized-write')).toBe('allow')
    expect(defaultPermissionDecision('clipboard-write')).toBe('prompt')
    expect(defaultPermissionDecision('media')).toBe('prompt')
    expect(defaultPermissionDecision('geolocation')).toBe('prompt')
    expect(defaultPermissionDecision('usb')).toBe('deny')
  })

  it('caches an explicit choice only for the same origin and permission', async () => {
    const policy = new GuestPermissionPolicy()
    const confirm = vi.fn(async () => true)
    await expect(
      policy.request('media', 'https://one.example/a', ['video'], confirm)
    ).resolves.toBe(true)
    await expect(
      policy.request('media', 'https://one.example/b', ['video'], confirm)
    ).resolves.toBe(true)
    expect(policy.check('media', 'https://one.example/c', ['video'])).toBe(true)
    expect(policy.check('media', 'https://one.example/c', ['audio'])).toBe(false)
    expect(policy.check('geolocation', 'https://one.example/c')).toBe(false)
    expect(policy.check('media', 'https://two.example/c', ['video'])).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(1)
    policy.clear()
    expect(policy.check('media', 'https://one.example/c')).toBe(false)
  })

  it('coalesces simultaneous prompts and fails closed when confirmation throws', async () => {
    const policy = new GuestPermissionPolicy()
    let release = () => {}
    const confirm = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          release = () => resolve(false)
        })
    )
    const first = policy.request('geolocation', 'https://example.com/a', [], confirm)
    const second = policy.request('geolocation', 'https://example.com/b', [], confirm)
    release()
    await expect(Promise.all([first, second])).resolves.toEqual([false, false])
    expect(confirm).toHaveBeenCalledTimes(1)

    await expect(
      new GuestPermissionPolicy().request('media', 'https://example.com', ['video'], async () => {
        throw new Error('dialog failed')
      })
    ).resolves.toBe(false)
  })

  it('invalidates pending decisions when site data is cleared', async () => {
    const policy = new GuestPermissionPolicy()
    let answer!: (value: boolean) => void
    const old = policy.request(
      'geolocation',
      'https://one.example',
      [],
      () =>
        new Promise((resolve) => {
          answer = resolve
        })
    )
    policy.clear()
    const fresh = policy.request('geolocation', 'https://one.example', [], async () => false)
    answer(true)
    expect(await old).toBe(false)
    expect(await fresh).toBe(false)
    expect(policy.check('geolocation', 'https://one.example')).toBe(false)
  })

  it('keeps camera and microphone decisions separate', async () => {
    const policy = new GuestPermissionPolicy()
    const confirm = vi.fn(async (_origin: string, permission: string) => permission === 'media')
    await expect(policy.request('media', 'https://example.com', ['video'], confirm)).resolves.toBe(
      true
    )
    expect(policy.check('media', 'https://example.com', ['video'])).toBe(true)
    expect(policy.check('media', 'https://example.com', ['audio'])).toBe(false)
    await expect(policy.request('media', 'https://example.com', ['audio'], confirm)).resolves.toBe(
      true
    )
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('records a combined media approval for both requested device types', async () => {
    const policy = new GuestPermissionPolicy()
    await policy.request('media', 'https://example.com', ['video', 'audio'], async () => true)
    expect(policy.check('media', 'https://example.com', ['video'])).toBe(true)
    expect(policy.check('media', 'https://example.com', ['audio'])).toBe(true)
    expect(policy.check('media', 'https://example.com', ['unknown'])).toBe(true)
  })

  it('keeps JSAPI clipboard read and write approvals separate', async () => {
    const policy = new GuestPermissionPolicy()
    await policy.request('clipboard-write', 'https://example.com', [], async () => true)
    expect(policy.check('clipboard-write', 'https://example.com')).toBe(true)
    expect(policy.check('clipboard-read', 'https://example.com')).toBe(false)
  })
})

describe('permission startup table and site controls', () => {
  const url = 'https://demo.example:8443/page?q=hidden#fragment'
  const other = 'https://demo.example'
  const media = ['audio', 'video']
  it('falls back on unsupported, expanded or inconsistent rules', async () => {
    const local = await loadPermissionPolicy()
    expect(local.source).toBe('TypeScript')
    for (const policy of [
      null,
      { ...local.policy, automatic: ['clipboard-read'] },
      { ...local.policy, prompt: [...local.policy.prompt, 'usb'] },
      { ...local.policy, plans: { ...local.policy.plans, 'deny,ask': [1] } }
    ]) {
      const request = vi.fn().mockResolvedValue(policy)
      expect(await loadPermissionPolicy({ request })).toEqual(local)
      expect(request).toHaveBeenCalledWith('permissions.policy', {})
    }
    expect(
      await loadPermissionPolicy({ request: vi.fn().mockRejectedValue(new Error('old')) })
    ).toEqual(local)
  })

  if (process.env.LARTO_TEST_SIDECAR) {
    it('uses identical rules from a real sidecar', async () => {
      const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
      try {
        const result = await loadPermissionPolicy(client)
        expect(result).toEqual({ ...(await loadPermissionPolicy()), source: 'Rust' })
        const access = new GuestPermissionPolicy(result)
        expect(access.check('clipboard-sanitized-write', url)).toBe(true)
        expect(access.check('clipboard-sanitized-write', 'data:,')).toBe(false)
        expect(await access.request('media', url, [], async () => true)).toBe(true)
        expect(access.check('media', url, ['unknown'])).toBe(true)
      } finally {
        await client.close()
      }
    })
  }

  it('never overrides denied camera access or revokes an earlier audio grant', async () => {
    const policy = new GuestPermissionPolicy()
    const prompt = vi.fn(async () => true)
    policy.edit(url, { scope: 'media:video', state: 'deny' })
    expect(await policy.request('media', url, media, prompt)).toBe(false)
    expect(prompt).not.toHaveBeenCalled()
    expect(await policy.request('media', url, ['audio'], prompt)).toBe(true)
    policy.edit(url, { scope: 'media:video', state: 'ask' })
    expect(policy.check('media', url, ['audio', 'unknown'])).toBe(false)
    prompt.mockResolvedValue(false)
    expect(await policy.request('media', url, media, prompt)).toBe(false)
    expect(prompt).toHaveBeenLastCalledWith(
      'https://demo.example:8443',
      'media',
      ['media:video'],
      expect.any(AbortSignal)
    )
    expect(policy.check('media', url, ['audio'])).toBe(true)
    expect(policy.check('media', url, ['video'])).toBe(false)
  })

  it('joins overlapping device prompts before asking for missing permissions', async () => {
    const policy = new GuestPermissionPolicy()
    let release!: (value: boolean) => void
    const first = policy.request(
      'media',
      url,
      ['video'],
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const next = vi.fn(async () => false)
    const both = policy.request('media', url, media, next)
    expect(next).not.toHaveBeenCalled()
    release(true)
    expect(await Promise.all([first, both])).toEqual([true, false])
    expect(next).toHaveBeenCalledWith(
      expect.any(String),
      'media',
      ['media:audio'],
      expect.any(AbortSignal)
    )
    expect(policy.check('media', url, ['video'])).toBe(true)
  })

  it.each(['navigation', 'edit', 'identity'])(
    'cancels an unanswered request on %s without accepting a late reply',
    async (action) => {
      const policy = new GuestPermissionPolicy()
      let release!: (value: boolean) => void
      let signal!: AbortSignal
      await policy.request('media', url, ['video'], async () => true)
      const first = policy.request(
        'media',
        url,
        media,
        (_o, _p, _s, s) =>
          new Promise((resolve) => {
            signal = s
            release = resolve
          })
      )
      const second = policy.request('media', url, ['audio'], async () => true)
      expect(policy.snapshot(url)?.rows[1]?.state).toBe('pending')
      if (action === 'edit') policy.edit(url, { scope: 'media:video', state: 'ask' })
      if (action === 'navigation') policy.cancelPending()
      if (action === 'identity') policy.clear()
      expect(signal.aborted).toBe(true)
      expect(await Promise.all([first, second])).toEqual([false, false])
      release(true)
      expect(policy.check('media', url, ['audio'])).toBe(false)
      expect(policy.check('media', url, ['video'])).toBe(action === 'navigation')
    }
  )

  it('only edits supported controls, scopes reset to the origin and invalidates stale grants', async () => {
    const policy = new GuestPermissionPolicy()
    for (const input of [
      { scope: 'all', state: 'deny' },
      { scope: 'constructor', state: 'ask' },
      { scope: 'clipboard-read', state: 'allow' },
      { scope: 'clipboard-read', state: 'deny', origin: other },
      null
    ]) {
      expect(policy.edit(url, input as never)).toBeNull()
    }
    expect(policy.snapshot('file:///tmp/test')).toBeNull()
    expect(await policy.request('constructor', url, [], async () => true)).toBe(false)
    const read = 'clipboard-read'
    for (const site of [url, other]) await policy.request(read, site, [], async () => true)
    const current = policy.grant(url, read)
    expect(current()).toBe(true)
    expect(policy.snapshot(url)?.origin).toBe('https://demo.example:8443')
    policy.edit('https://demo.example:8443/other', { scope: 'all', state: 'ask' })
    expect(policy.check(read, other)).toBe(true)
    expect(policy.check(read, url)).toBe(false)
    await policy.request(read, url, [], async () => true)
    expect(current()).toBe(false)
  })
})

describe('sandbox launch guard', () => {
  it('rejects every --no-sandbox command-line form', () => {
    expect(hasSandboxOptOut(['electron', '.'], {})).toBe(false)
    expect(hasSandboxOptOut(['electron', '.', '--no-sandbox'], {})).toBe(true)
    expect(hasSandboxOptOut(['electron', '.', '--no-sandbox=true'], {})).toBe(true)
    expect(hasSandboxOptOut(['electron', '.'], {}, { hasSwitch: () => true })).toBe(true)
  })

  it('rejects ELECTRON_DISABLE_SANDBOX even when its value is empty', () => {
    expect(hasSandboxOptOut(['electron', '.'], { ELECTRON_DISABLE_SANDBOX: '1' })).toBe(true)
    expect(hasSandboxOptOut(['electron', '.'], { ELECTRON_DISABLE_SANDBOX: '' })).toBe(true)
  })
})
