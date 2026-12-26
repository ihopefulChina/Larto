import { expect, it, vi } from 'vitest'
import { localLanguages, loadLanguages } from '../src/main/languages'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { defaultLanguageScript } from '../src/main/devtools-frontend'
import { runInNewContext } from 'node:vm'

it('keeps native browser preferences for system and uses only supported app locales', async () => {
  for (const systemLocale of ['zh', 'zh-Hans-CN', 'ZH_TW', 'zh-Hant', 'zhx', 'en-GB', 'de', '']) {
    const zh = ['zh', 'zh-Hans-CN', 'ZH_TW', 'zh-Hant'].includes(systemLocale)
    const profiles = localLanguages(systemLocale)
    expect(profiles.system).toEqual({
      language: zh ? 'zh-CN' : 'en-US',
      devTools: zh ? 'zh' : 'en-US',
      locale: '',
      acceptLanguage: ''
    })
    for (const locale of ['zh-CN', 'en-US'] as const) {
      expect(profiles[locale]).toEqual({
        language: locale,
        locale,
        acceptLanguage: locale + ',' + locale.slice(0, 2),
        devTools: locale === 'zh-CN' ? 'zh' : 'en-US'
      })
    }
    const request = vi.fn().mockResolvedValue(profiles)
    const loaded = await loadLanguages(systemLocale, { request })
    expect(loaded.source).toBe('Rust')
    expect(loaded.profiles).toBe(profiles)
    expect(request).toHaveBeenCalledExactlyOnceWith('devices.languages', { systemLocale })
  }
})

it('falls back on partial tables, incorrect preferences, unsafe headers or a missing method', async () => {
  const fallback = await loadLanguages('zh')
  const table = fallback.profiles
  expect(fallback.source).toBe('TypeScript')
  for (const value of [
    null,
    {},
    localLanguages('en'),
    { ...table, extra: {} },
    { ...table, system: { ...table.system, locale: 'zh-CN' } },
    { ...table, 'zh-CN': { ...table['zh-CN'], devTools: 'fr' } },
    { ...table, 'en-US': { ...table['en-US'], acceptLanguage: 'en-US\r\nX-Test: injection' } }
  ]) {
    expect(await loadLanguages('zh', { request: vi.fn().mockResolvedValue(value) })).toEqual(
      fallback
    )
  }
  expect(
    await loadLanguages('zh', { request: vi.fn().mockRejectedValue(new Error('-32601')) })
  ).toEqual(fallback)
})

it('supplies a DevTools default only once and respects explicit inspector preferences', () => {
  for (const language of [undefined, '"en-US"', '"zh-TW"', '"browserLanguage"']) {
    const read = vi.fn((cb: (prefs: Record<string, string>) => void) =>
      cb(language ? { language } : {})
    )
    const host = { getPreferences: read }
    runInNewContext(defaultLanguageScript('zh'), { InspectorFrontendHost: host })
    const received = vi.fn()
    host.getPreferences(received)
    expect(host.getPreferences).toBe(read)
    host.getPreferences(received)
    expect(received.mock.calls).toEqual([
      [{ language: language ?? '"zh"' }],
      [language ? { language } : {}]
    ])
  }
})

const executablePath = process.env.LARTO_TEST_SIDECAR
if (executablePath)
  it('loads the same native language presets once and uses them after shutdown', async () => {
    const client = new RustSidecarClient({ executablePath })
    try {
      for (const locale of ['zh', 'ZH_tw', 'zh-Hans-CN', 'zhx', 'fr-FR', 'en-US', '']) {
        const table = await loadLanguages(locale, client)
        expect(table.source).toBe('Rust')
        expect(table.profiles).toStrictEqual(localLanguages(locale))
      }
      const table = await loadLanguages('zh', client)
      await client.close()
      expect(table.profiles.system.devTools).toBe('zh')
      expect((await loadLanguages('zh', client)).source).toBe('TypeScript')
    } finally {
      await client.close()
    }
  })
