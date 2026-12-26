import { describe, expect, it, vi } from 'vitest'
import {
  localToolbarPlan,
  normalizeToolbar,
  DEFAULT_TOOLBAR,
  TOOLBAR_ACTIONS
} from '../src/shared/toolbar'
import { SettingsSchema } from '../src/main/settings-schema'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { loadToolbarPlan } from '../src/main/window-sizes'

describe('toolbar preferences and responsive plans', () => {
  it('keeps both groups ordered, removes duplicates, and distinguishes empty from corrupt', () => {
    for (const input of [null, {}, ['unknown'], 'preview', undefined])
      expect(SettingsSchema.parse({ toolbar: input, zoom: 85 })).toMatchObject({
        toolbar: DEFAULT_TOOLBAR,
        zoom: 85
      })
    expect(SettingsSchema.parse({ toolbar: [] }).toolbar).toEqual([])
    expect(normalizeToolbar(['capture', 'jsapi', 4, 'console', 'jsapi', 'cache', 'wrong'])).toEqual(
      ['jsapi', 'console', 'capture', 'cache']
    )
  })

  it('preserves the selected order and makes a restricted connection reachable for every subset', () => {
    const errors = []
    for (let mask = 0; mask < 256; mask++) {
      const chosen = normalizeToolbar(TOOLBAR_ACTIONS.filter((_, i) => mask & (1 << i)).reverse())
      const plan = localToolbarPlan(chosen)
      for (const key of ['normal', 'limited'] as const) {
        const all = key === 'limited' ? normalizeToolbar([...chosen, 'network']) : chosen
        for (const [i, row] of plan[key].entries()) {
          if (
            row.length !== Math.min(4 + i, all.length) ||
            new Set(row).size !== row.length ||
            (key === 'limited' && !row.includes('network')) ||
            all.filter((id) => row.includes(id)).join(',') !== row.join(',')
          )
            errors.push({ mask, key, i, row })
        }
      }
    }
    expect(errors).toEqual([])
  })

  it('uses the full local plan for missing or inconsistent RPC results', async () => {
    const expected = await loadToolbarPlan(DEFAULT_TOOLBAR)
    expect(expected.source).toBe('TypeScript')
    for (const request of [
      vi.fn().mockRejectedValue(new Error('older binary')),
      vi.fn().mockResolvedValue({ normal: expected.plan.normal, limited: [] })
    ]) {
      expect(await loadToolbarPlan(DEFAULT_TOOLBAR, { request })).toEqual(expected)
      expect(request).toHaveBeenCalledExactlyOnceWith('window.toolbar', {
        actions: DEFAULT_TOOLBAR
      })
    }
  })

  const executablePath = process.env.LARTO_TEST_SIDECAR
  if (executablePath)
    it('shares persisted order and both network layouts with the packaged binary', async () => {
      const client = new RustSidecarClient({ executablePath })
      try {
        for (const toolbar of [
          [],
          ['old'],
          [...TOOLBAR_ACTIONS].reverse(),
          ['network', 'mocks', 'console', 'mocks'],
          ['console', 'jsapi', 'capture', 'preview', 'cache']
        ]) {
          const prefs = await client.request<{ toolbar: string[] }>('settings.normalize', {
            settings: { toolbar }
          })
          const actions = normalizeToolbar(toolbar)
          expect(prefs.toolbar).toEqual(actions)
          expect(await loadToolbarPlan(actions, client)).toEqual({
            source: 'Rust',
            plan: localToolbarPlan(actions)
          })
        }
      } finally {
        await client.close()
      }
    })
})
