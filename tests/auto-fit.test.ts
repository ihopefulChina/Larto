import { describe, it, expect, vi } from 'vitest'
import {
  LOCAL_FIT_STEPS,
  defaultColumnWidth,
  fitMobileLayout,
  isFitSteps,
  localSteps
} from '../src/shared/auto-fit'
import { DEVICES, findDevice } from '../src/shared/devices'
import { loadFitSteps } from '../src/main/window-sizes'
import { RustSidecarClient } from '../src/main/rust-sidecar'

describe('mobile auto fit', () => {
  const pad = findDevice('ipad-pro')
  const landscape = { width: pad.height, height: pad.width }
  const narrow = { panelWidth: 1150, canvasHeight: 530, requestedWidth: 410, docked: true }
  it('takes the largest whole percentage and keeps a user-defined split independent of the zoom', () => {
    const view = (
      screen: typeof landscape,
      requestedWidth: number | null,
      canvasHeight = 530,
      docked = true
    ) =>
      fitMobileLayout(LOCAL_FIT_STEPS, screen, { ...narrow, canvasHeight, docked, requestedWidth })
    expect(view(pad, 410)).toEqual({ zoom: 38, columnWidth: 410 })
    expect(view(landscape, 410)).toEqual({ zoom: 30, columnWidth: 410 })
    expect(view(landscape, 760, 792)).toEqual({ zoom: 55, columnWidth: 760 })
    expect(view(landscape, null)).toEqual({ zoom: 51, columnWidth: 729 })
    expect(view(landscape, null, 1200)).toEqual({ zoom: 61, columnWidth: 840 })
    expect(view(landscape, 410, 530, false)).toEqual({ zoom: 51, columnWidth: 1150 })
    expect(view(pad, 410, 0)).toBeNull()
    expect(view(findDevice('pc-mac'), 410)).toBeNull()
  })
  it('fits every screen and rotation at pixel boundaries without enlarging small devices', () => {
    const failures = [] as string[]
    for (const d of DEVICES.filter((p) => p.platform !== 'pc')) {
      for (const [width, height] of [
        [d.width, d.height],
        [d.height, d.width]
      ] as const) {
        for (const p of [29, 30, 38, 50, 67, 75, 85, 99, 100, 130]) {
          for (const delta of [-1, 0, 1]) {
            const panelWidth = Math.ceil((width * p) / 100) + delta
            const canvasHeight = Math.ceil((height * p) / 100) + delta
            const result = fitMobileLayout(
              LOCAL_FIT_STEPS,
              { width, height },
              { panelWidth, canvasHeight, docked: false, requestedWidth: null }
            )
            const limit = Math.min(
              100,
              Math.floor((panelWidth * 100) / width),
              Math.floor((canvasHeight * 100) / height)
            )
            if (result?.zoom !== limit) failures.push([d.id, width, p, delta].join('/'))
          }
        }
      }
    }
    expect(failures).toEqual([])
  })
  it('shares mobile columns with manual zoom while preserving PC and enlarged widths', () => {
    const device = { platform: 'ios', width: 1366, height: 1024 }
    for (const zoom of [30, 47, 50, 75, 85, 100]) {
      expect(defaultColumnWidth(LOCAL_FIT_STEPS, device, zoom)).toBe(
        LOCAL_FIT_STEPS[1366]![zoom - 1]![1]
      )
    }
    expect(defaultColumnWidth(LOCAL_FIT_STEPS, { ...device, platform: 'pc' }, 75)).toBe(500)
    expect(defaultColumnWidth(LOCAL_FIT_STEPS, device, 125)).toBe(1740)
    expect(defaultColumnWidth(LOCAL_FIT_STEPS, device, 150)).toBe(2081)
    expect(defaultColumnWidth({}, device, 75)).toBe(1057)
    const custom = { ...device, width: 900 }
    // 900 * 0.56 is just over 504 in floating point, exactly 504 on the fit grid.
    expect(defaultColumnWidth(localSteps([custom]), custom, 56)).toBe(536)
  })
  it('rejects stale, partial and malformed tables and falls back without an RPC for layout changes', async () => {
    const local = await loadFitSteps()
    expect(local.source).toBe('TypeScript')
    for (const bad of [
      null,
      {},
      [],
      { ...LOCAL_FIT_STEPS, 999: [] },
      { ...LOCAL_FIT_STEPS, 1366: [] },
      { ...LOCAL_FIT_STEPS, 1366: [...LOCAL_FIT_STEPS[1366]!.slice(0, 99), [1366, 1]] }
    ]) {
      expect(isFitSteps(bad)).toBe(false)
      expect(await loadFitSteps({ request: vi.fn().mockResolvedValue(bad) })).toEqual(local)
    }
    expect(
      await loadFitSteps({ request: vi.fn().mockRejectedValue(new Error('old binary')) })
    ).toEqual(local)
  })
  const executablePath = process.env.LARTO_TEST_SIDECAR
  if (executablePath)
    it('uses the same Rust thresholds on both axes after the sidecar exits', async () => {
      const client = new RustSidecarClient({ executablePath })
      const request = vi.spyOn(client, 'request')
      try {
        const { source, steps } = await loadFitSteps(client)
        await client.close()
        expect(source).toBe('Rust')
        expect(steps).toEqual(LOCAL_FIT_STEPS)
        expect(defaultColumnWidth(steps, { platform: 'ios', width: 1366 }, 75)).toBe(1057)
        expect(fitMobileLayout(steps, pad, narrow)?.zoom).toBe(38)
        expect(fitMobileLayout(steps, landscape, narrow)?.zoom).toBe(30)
        expect(request).toHaveBeenCalledExactlyOnceWith('window.fit_steps', {})
      } finally {
        await client.close()
      }
    })
})
