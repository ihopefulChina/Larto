import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  fetch: vi.fn<(input: string, init?: RequestInit) => Promise<Response>>()
}))

vi.mock('electron', () => ({
  app: { getVersion: () => '0.1.0', isPackaged: false },
  session: { defaultSession: { fetch: electron.fetch } }
}))

const { requestJson, setHttpSidecar, HttpError } = await import('../src/main/http')

beforeEach(() => {
  electron.fetch.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  setHttpSidecar()
})

describe('requestJson', () => {
  it('stops before sending when the deadline expires during RPC, even if a reply arrives later', async () => {
    vi.useFakeTimers()
    let resume!: () => void
    const request = vi.fn().mockReturnValue(
      new Promise((resolve) => {
        resume = () => resolve(null)
      })
    )
    setHttpSidecar({ request })
    const result = expect(
      requestJson('https://example.org/', { method: 'POST', timeoutMs: 25 })
    ).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(25)
    await result
    resume()
    await vi.advanceTimersByTimeAsync(1)
    expect(electron.fetch).not.toHaveBeenCalled()
  })

  it('keeps overrides, raw strings and repeated Set-Cookie headers on local fallback', async () => {
    const request = vi.fn().mockRejectedValue(new Error('RPC timeout'))
    setHttpSidecar({ request })
    const headers = new Headers()
    headers.append('Set-Cookie', 'one=1; Path=/')
    headers.append('Set-Cookie', 'two=2; Path=/')
    const response = new Response('plain text', { headers })
    electron.fetch.mockResolvedValueOnce(response)
    const res = await requestJson('https://example.org/private', {
      method: 'PUT',
      body: 'unchanged',
      headers: { 'Content-Type': 'text/plain', Authorization: 'private' }
    })
    expect(request).toHaveBeenCalledExactlyOnceWith('http.prepare', {
      version: '0.1.0',
      method: 'PUT',
      hasBody: true
    })
    expect(electron.fetch).toHaveBeenCalledTimes(1)
    const init = electron.fetch.mock.calls[0]![1]!
    expect(init).toMatchObject({
      method: 'PUT',
      body: 'unchanged',
      credentials: 'omit',
      redirect: 'manual'
    })
    expect(new Headers(init.headers).get('Content-Type')).toBe('text/plain')
    expect(res.data).toBe('plain text')
    expect(res.headers).toBe(response.headers)
    expect(res.headers.getSetCookie()).toEqual(['one=1; Path=/', 'two=2; Path=/'])
  })

  it.each([302, 401, 503])(
    'preserves HttpError for %i without following redirects or retrying',
    async (status) => {
      const request = vi.fn().mockResolvedValue(null)
      setHttpSidecar({ request })
      const url = 'https://example.org/test'
      electron.fetch.mockResolvedValueOnce(new Response('response text', { status }))
      const result = requestJson(url, { method: 'POST', body: { name: '值' } })
      await expect(result).rejects.toBeInstanceOf(HttpError)
      await expect(result).rejects.toMatchObject({ status, url, bodyText: 'response text' })
      expect(electron.fetch).toHaveBeenCalledTimes(1)
      expect(request).toHaveBeenCalledTimes(1)
    }
  )

  it('aborts the single transport on timeout and never replays it', async () => {
    vi.useFakeTimers()
    electron.fetch.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
        )
    )
    const result = expect(
      requestJson('https://example.org/', { timeoutMs: 25 })
    ).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(25)
    await result
    expect(electron.fetch).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the explicit account cookies isolated from the Electron session cookie jar', async () => {
    electron.fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 0, data: { ok: true } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )

    await requestJson('https://passport.feishu.cn/accounts/web/user?app_id=7', {
      cookie: 'session=fresh-session; session_list=fresh-session_other-session'
    })

    expect(electron.fetch).toHaveBeenCalledOnce()
    const [, init] = electron.fetch.mock.calls[0]!
    expect(init?.credentials).toBe('omit')
    expect(new Headers(init?.headers).get('cookie')).toBe(
      'session=fresh-session; session_list=fresh-session_other-session'
    )
  })
})
