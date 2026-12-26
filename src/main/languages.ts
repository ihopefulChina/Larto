import { isDeepStrictEqual } from 'node:util'
import { resolveLanguage } from '@shared/i18n'
import type { Language, ResolvedLanguage } from '@shared/settings'
import type { RustSidecarClient } from './rust-sidecar'

export interface LanguageProfile {
  language: ResolvedLanguage
  locale: string
  acceptLanguage: string
  devTools: 'zh' | 'en-US'
}
type Languages = Record<Language, LanguageProfile>

export function localLanguages(systemLocale: string): Languages {
  const system = resolveLanguage('system', systemLocale)
  return {
    system: {
      language: system,
      locale: '',
      acceptLanguage: '',
      devTools: system === 'zh-CN' ? 'zh' : 'en-US'
    },
    'zh-CN': { language: 'zh-CN', locale: 'zh-CN', acceptLanguage: 'zh-CN,zh', devTools: 'zh' },
    'en-US': { language: 'en-US', locale: 'en-US', acceptLanguage: 'en-US,en', devTools: 'en-US' }
  }
}

export async function loadLanguages(
  systemLocale: string,
  client?: Pick<RustSidecarClient, 'request'>
): Promise<{
  profiles: Languages
  source: 'Rust' | 'TypeScript'
}> {
  const expected = localLanguages(systemLocale)
  // Only fixed, validated presets may supply request headers or frontend defaults.
  try {
    const profiles = await client?.request<Languages>('devices.languages', { systemLocale })
    if (profiles && isDeepStrictEqual(profiles, expected)) return { profiles, source: 'Rust' }
  } catch {
    // request can also throw synchronously when the process is stopped.
  }
  return { profiles: expected, source: 'TypeScript' }
}
