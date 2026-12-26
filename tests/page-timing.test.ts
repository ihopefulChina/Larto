import { expect, it, vi } from 'vitest'
import { pageTiming, analyzeTiming } from '../src/main/page-timing'
import { RustSidecarClient } from '../src/main/rust-sidecar'

const marks = { request: 10, response: 270, received: 308, dom: 320, load: 355, paint: 290 }
const breakdown = { intervalsMs: [10, 260, 38, 12, 35], longest: 1, toPaintMs: 20 }
function fakePage() {
  return {
    isLoadingMainFrame: vi.fn(() => false),
    getURL: vi.fn(() => 'https://local.example/private?key=sentinel'),
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({ ...marks, url: 'sentinel' })
  }
}

it('accepts streaming, late and missing paints without folding them into load time', async () => {
  expect(await analyzeTiming(marks)).toEqual({ ...breakdown, marks, source: 'TypeScript' })
  expect(await analyzeTiming({ ...marks, paint: 500 })).toMatchObject({ toPaintMs: 230 })
  expect(await analyzeTiming({ ...marks, paint: null })).toMatchObject({ toPaintMs: null })
  expect(
    await analyzeTiming({
      ...marks,
      request: 0,
      response: 0,
      received: 0,
      dom: 0,
      load: 0,
      paint: 0
    })
  ).toMatchObject({ longest: null, toPaintMs: 0 })
})
it('rejects non-monotonic timestamps and never sends malformed values', async () => {
  const tryRequest = vi.fn()
  for (const bad of [
    { request: -1 },
    { response: 400 },
    { received: 321 },
    { dom: 300 },
    { load: 10 },
    { request: 1.1 },
    { paint: 50 },
    { paint: NaN },
    { load: Number.MAX_SAFE_INTEGER + 1 }
  ])
    expect(await analyzeTiming({ ...marks, ...bad }, { tryRequest })).toBeNull()
  expect(tryRequest).not.toHaveBeenCalled()
})
it('uses only the isolated numeric marks, rejects unrelated fields and falls back independently', async () => {
  const guest = fakePage()
  const tryRequest = vi.fn()
  for (const result of [
    null,
    {},
    { ...breakdown, longest: 0 },
    { ...breakdown, extra: 'sentinel' },
    { ...breakdown, toPaintMs: 0 }
  ]) {
    tryRequest.mockResolvedValueOnce(result)
    expect(await pageTiming(guest, () => true, { tryRequest })).toEqual({
      ...breakdown,
      marks,
      source: 'TypeScript'
    })
    expect(tryRequest).toHaveBeenLastCalledWith('network.timing', marks)
  }
  expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledWith(1001, [
    { code: expect.stringContaining("getEntriesByType('navigation')") }
  ])
  expect(JSON.stringify(tryRequest.mock.calls)).not.toMatch(/sentinel|local.example/)
})
it('ignores sign-in and non-web pages, provisional navigations and stale replies on both sides of the RPC', async () => {
  const guest = fakePage()
  const tryRequest = vi.fn().mockResolvedValue(breakdown)
  for (const url of [
    'https://passport.feishu.cn/',
    'https://accounts.larksuite.com/',
    'https://open.feishu.cn/',
    'file:///demo',
    'about:blank'
  ]) {
    guest.getURL.mockReturnValueOnce(url)
    expect(await pageTiming(guest, () => true, { tryRequest })).toBeNull()
  }
  guest.isLoadingMainFrame.mockReturnValueOnce(true)
  expect(await pageTiming(guest, () => true, { tryRequest })).toBeNull()
  expect(await pageTiming(guest, () => false, { tryRequest })).toBeNull()
  expect(guest.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
  expect(
    await pageTiming(guest, vi.fn().mockReturnValueOnce(true).mockReturnValue(false), {
      tryRequest
    })
  ).toBeNull()
  expect(tryRequest).not.toHaveBeenCalled()
  expect(
    await pageTiming(
      guest,
      vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false),
      { tryRequest }
    )
  ).toBeNull()
  expect(tryRequest).toHaveBeenCalledTimes(1)
})
it('stops waiting at a paused breakpoint and ignores a late document', async () => {
  vi.useFakeTimers()
  try {
    const guest = fakePage()
    const tryRequest = vi.fn()
    const waiting = Promise.withResolvers()
    guest.executeJavaScriptInIsolatedWorld.mockReturnValueOnce(waiting.promise)
    const reading = pageTiming(guest, () => true, { tryRequest })
    await vi.advanceTimersByTimeAsync(1500)
    expect(await reading).toBeNull()
    waiting.resolve(marks)
    await Promise.resolve()
    expect(tryRequest).not.toHaveBeenCalled()
    expect(await pageTiming(guest, () => true)).toMatchObject({ marks })
  } finally {
    vi.useRealTimers()
  }
})
if (process.env.LARTO_TEST_SIDECAR) {
  it('matches real Rust results and rejects wrong order, addresses and unsafe numbers in the RPC', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      for (const paint of [null, 270, 290, 355, 503]) {
        const sample = { ...marks, paint }
        expect(await analyzeTiming(sample, client)).toEqual({
          ...(await analyzeTiming(sample)),
          source: 'Rust'
        })
      }
      for (const extra of [
        { response: 350 },
        { dom: -1 },
        { url: 'no' },
        { load: Number.MAX_SAFE_INTEGER + 1 }
      ])
        await expect(client.request('network.timing', { ...marks, ...extra })).rejects.toThrow(
          '-32602'
        )
    } finally {
      await client.close()
    }
  })
}
