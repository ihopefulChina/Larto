import { describe, expect, it, vi } from 'vitest'
import { redactNavigationWarning } from '../src/main/log-summary'
import { previewSize, previewTarget } from '../src/main/preview-plan'
import { MAX_URL_LENGTH } from '../src/shared/settings'

describe('openSchema web preview', () => {
  it('requires a complete HTTP(S) address and confirms its canonical origin', () => {
    for (const link of [
      undefined,
      null,
      3,
      '',
      'site.test',
      '//site.test',
      'data:text/html,ok',
      'javascript:alert(1)',
      'file:///tmp/test',
      'lark://open',
      'http:///site.test',
      'https://@site.test',
      'https://me:pass@site.test',
      'https://site.test\\@another.test',
      'http://site.test/\n',
      'http://site.test/\ud800',
      'https://a.test/' + 'a'.repeat(MAX_URL_LENGTH)
    ])
      expect(previewTarget(link)).toBeNull()
    expect(previewTarget('HTTPS://EXAMPLE.TEST:443/测试?q=hi#test')?.origin).toBe(
      'https://example.test'
    )
    expect(previewTarget('http://[::1]:3100/a@b?c=@d#e')?.href).toBe('http://[::1]:3100/a@b?c=@d#e')
    expect(previewTarget('https://例子.test/')?.hostname).toMatch(/^xn--/)
  })

  it('redacts URL warnings even if the stack was already formatted, keeping other warnings intact', () => {
    const warning = new Error(
      'Failed to load URL: https://example.test/path?key=private with error: ERR_EMPTY_RESPONSE'
    )
    const message = warning.message
    redactNavigationWarning(warning)
    expect(warning.message).toBe(message)
    warning.name = 'electron'
    expect(warning.stack).toContain('private')
    redactNavigationWarning(warning)
    expect(warning.message).toBe('Failed to load URL: [redacted] with error: ERR_EMPTY_RESPONSE')
    expect(warning.stack).not.toContain('private')
    const other = Object.assign(new Error('Other warning'), { name: 'electron' })
    redactNavigationWarning(other)
    expect(other.message).toBe('Other warning')
  })

  const parent = { width: 1280, height: 900, x: 42 }
  const work = { width: 1440, height: 800, y: 450 }
  it('extracts dimensions only, clamps to PC minimums and respects smaller displays', async () => {
    const request = vi.fn().mockResolvedValue({ width: 640, height: 800 })
    const opts = { width: 340, path: 'private' }
    expect(await previewSize('pc', parent, work, opts, { request })).toEqual({
      width: 640,
      height: 800
    })
    expect(request).toHaveBeenCalledExactlyOnceWith('jsapi.preview_size', {
      platform: 'pc',
      defaultSize: { width: 1280, height: 900 },
      workArea: { width: 1440, height: 800 },
      width: 340
    })
    expect(await previewSize('pc', parent, { width: 400, height: 300 }, {})).toEqual({
      width: 400,
      height: 300
    })
    expect(await previewSize('pc', parent, work, { width: 2000, height: 50 })).toEqual({
      width: 1440,
      height: 480
    })
    for (const options of [
      false,
      [],
      null,
      { width: '2' },
      { height: -1 },
      { height: Infinity },
      { height: null }
    ])
      expect(await previewSize('pc', parent, work, options, { request })).toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('uses the mobile viewport and discards stale, malformed or unavailable Rust replies', async () => {
    const phone = { width: 390, height: 844 }
    const request = vi
      .fn()
      .mockResolvedValueOnce({ width: 640, height: 480 })
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('old sidecar'))
    for (const platform of ['ios', 'android', 'ios'] as const)
      expect(
        await previewSize(platform, phone, work, { width: 1024, height: 0 }, { request })
      ).toEqual({ width: 390, height: 800 })
    for (const [, input] of request.mock.calls)
      expect(Object.keys(input)).toEqual(['platform', 'defaultSize', 'workArea'])
  })
})
