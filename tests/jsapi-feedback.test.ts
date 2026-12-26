import { expect, it, vi } from 'vitest'
import { loadFeedback } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { LOCAL_FEEDBACK, toastPlan } from '../src/shared/feedback'

it('reads static rules once without sending dialog or toast content', async () => {
  const snapshot = structuredClone(LOCAL_FEEDBACK)
  const request = vi.fn().mockResolvedValue(snapshot)
  const { source, policy } = await loadFeedback({ request })
  expect(source).toBe('Rust')
  expect(policy).toBe(snapshot)
  for (const platform of ['ios', 'android'] as const) {
    expect(toastPlan(policy, platform, false, { title: 'ok', mask: true })).toEqual({
      text: 'ok',
      duration: 1500,
      mask: true,
      icon: 'success'
    })
    expect(
      toastPlan(policy, platform, true, { title: 'wait', duration: 1, icon: 'info', mask: true })
    ).toEqual({
      text: 'wait',
      duration: 86_400_000,
      mask: true,
      icon: 'loading'
    })
    expect(toastPlan(policy, platform, false, { title: 'ok', icon: 'warning' })).toMatchObject({
      icon: 'none'
    })
  }
  for (const icon of ['info', 'warning', 'error']) {
    expect(toastPlan(policy, 'pc', false, { title: 'PC', icon, mask: true, duration: 0 })).toEqual({
      text: 'PC',
      duration: 0,
      mask: false,
      icon
    })
  }
  expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.feedback', {})
})

it('rejects missing or malformed toast content and unsafe timers', () => {
  for (const title of [undefined, 123, null]) {
    expect(toastPlan(LOCAL_FEEDBACK, 'ios', true, { title })).toBe('title')
  }
  for (const duration of [-1, Infinity, NaN, '100']) {
    expect(toastPlan(LOCAL_FEEDBACK, 'pc', false, { title: '', duration })).toBe('duration')
  }
})

it('falls back locally for unavailable or stale feedback methods', async () => {
  const local = await loadFeedback()
  expect(local).toEqual({ source: 'TypeScript', policy: LOCAL_FEEDBACK })
  for (const reply of [
    null,
    [],
    {},
    { ...LOCAL_FEEDBACK, vibration: undefined },
    { ...LOCAL_FEEDBACK, vibration: { ...LOCAL_FEEDBACK.vibration, holdMs: 50000 } },
    { ...LOCAL_FEEDBACK, vibration: { ...LOCAL_FEEDBACK.vibration, platforms: ['pc'] } },
    { ...LOCAL_FEEDBACK, sheetItems: 7 },
    { ...LOCAL_FEEDBACK, navigation: undefined },
    { ...LOCAL_FEEDBACK, navigation: { ...LOCAL_FEEDBACK.navigation, imageUnits: 500000 } },
    {
      ...LOCAL_FEEDBACK,
      navigation: {
        ...LOCAL_FEEDBACK.navigation,
        ios: { ...LOCAL_FEEDBACK.navigation.ios, right: [0, 1] }
      }
    },
    {
      ...LOCAL_FEEDBACK,
      navigation: {
        ...LOCAL_FEEDBACK.navigation,
        android: { ...LOCAL_FEEDBACK.navigation.android, right: [0, 0] }
      }
    },
    { ...LOCAL_FEEDBACK, maskPlatforms: ['ios', 'pc'] },
    { ...LOCAL_FEEDBACK, mobileIcons: ['success', 'success', 'none'] },
    { ...LOCAL_FEEDBACK, pcIcons: null },
    { ...LOCAL_FEEDBACK, title: 'unexpected' }
  ]) {
    expect(await loadFeedback({ request: vi.fn().mockResolvedValue(reply) })).toEqual(local)
  }
  for (const reason of ['timeout', 'process exited', 'Method not found (-32601)']) {
    expect(await loadFeedback({ request: vi.fn().mockRejectedValue(new Error(reason)) })).toEqual(
      local
    )
  }
})

if (process.env.LARTO_TEST_SIDECAR) {
  it('uses the packaged Rust feedback contract', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    try {
      expect(await loadFeedback(client)).toEqual({ source: 'Rust', policy: LOCAL_FEEDBACK })
    } finally {
      await client.close()
    }
  })
}
