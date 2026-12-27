import { DEVICES } from '@shared/devices'
import { normalizeCustomDevices } from '@shared/custom-devices'
import { normalizeShortcutOverrides } from '@shared/shortcuts'
import { normalizeToolbar } from '@shared/toolbar'
import { z } from 'zod'
import { startupAddress, normalizeBookmarks, normalizeHistory } from '@shared/addresses'
import { SIMULATOR_COLUMN_MAX_W, SIMULATOR_COLUMN_MIN_W } from '@shared/ide-split'
import { isMockOrigin, parseMockRules } from '@shared/mock-rules'
import { parseProxy } from '@shared/proxy'
import { DEBUG_PANELS, DEFAULT_SETTINGS, type Settings } from '@shared/settings'

export const ThemeModeSchema = z.enum(['system', 'light', 'dark'])
export const LanguageSchema = z.enum(['system', 'zh-CN', 'en-US'])
export const FeishuEnvSchema = z.enum(['feishu', 'lark'])

const d = DEFAULT_SETTINGS

export const ProxySettingsSchema = z
  .object({
    mode: z.enum(['system', 'none', 'manual']).default(d.proxy.mode),
    url: z.string().default(d.proxy.url),
    bypass: z.string().default(d.proxy.bypass)
  })
  .transform((proxy, ctx) => {
    const result = parseProxy(proxy)
    if ('value' in result) return result.value
    ctx.addIssue({ code: 'custom', path: [result.field], message: result.error })
    return z.NEVER
  })

export const McpSettingsSchema = z.object({
  enabled: z.boolean().default(d.mcp.enabled),
  port: z.number().int().min(1024).max(65535).default(d.mcp.port)
})

/** Validates settings.json on disk; unknown keys are stripped, invalid values fall back to defaults. */
export const SettingsSchema: z.ZodType<Settings, unknown> = z
  .object({
    version: z.literal(1).default(1),
    theme: ThemeModeSchema.default(d.theme),
    language: LanguageSchema.default(d.language),
    env: FeishuEnvSchema.default(d.env),
    deviceId: z.string().default(d.deviceId),
    customDevices: z.unknown().transform(normalizeCustomDevices).default([]),
    // Preserve older intermediate values (e.g. 90%). Smaller one-off fits stay in memory.
    zoom: z.number().int().min(50).max(150).optional(),
    autoFit: z.boolean().optional(),
    toolbar: z.unknown().transform(normalizeToolbar).default(d.toolbar),
    shortcutOverrides: z.unknown().transform(normalizeShortcutOverrides).default({}),
    showDevTools: z.boolean().default(d.showDevTools),
    startupPanel: z.enum(DEBUG_PANELS).default(d.startupPanel),
    reopenLastUrl: z.boolean().default(d.reopenLastUrl),
    urlHistory: z.unknown().transform(normalizeHistory).default([]),
    lastUrl: z.string().default('').transform(startupAddress),
    bookmarks: z.unknown().transform(normalizeBookmarks).default([]),
    // Old versions could save an invalid manual draft alongside "No proxy".
    // Preserve the effective policy without re-saving the invalid address.
    proxy: ProxySettingsSchema.or(
      z.object({ mode: z.enum(['none', 'system']) }).transform(({ mode }) => ({ ...d.proxy, mode }))
    ).default(() => ({ ...d.proxy })),
    mcp: McpSettingsSchema.default(() => ({ ...d.mcp })),
    autoCheckUpdates: z.boolean().default(d.autoCheckUpdates),
    skippedUpdateVersion: z.string().nullable().default(null),
    mockLocation: z
      .object({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        accuracy: z.number().nonnegative().optional()
      })
      .nullable()
      .default(null),
    simulateLocationUpdates: z.boolean().default(d.simulateLocationUpdates),
    syncBrowserLocation: z.boolean().default(d.syncBrowserLocation),
    /** Malformed rules are dropped entry-by-entry via the tolerant normaliser. */
    mockRules: z
      .array(z.unknown())
      .default([])
      .transform((rows) =>
        parseMockRules(
          rows.map((row) => {
            if (!row || typeof row !== 'object' || !('siteRule' in row)) return row
            const rule = row.siteRule
            return rule && typeof rule === 'object' && 'origin' in rule && isMockOrigin(rule.origin)
              ? rule
              : null
          })
        )
      ),
    guestDebugIdentity: z.boolean().default(d.guestDebugIdentity),
    remoteDebugging: z.boolean().default(d.remoteDebugging),
    pcViewport: z
      .object({
        width: z.number().int().min(320).max(2560),
        height: z.number().int().min(320).max(2560)
      })
      .nullable()
      .default(null),
    simulatorColumnWidth: z
      .number()
      .int()
      .min(SIMULATOR_COLUMN_MIN_W)
      .max(SIMULATOR_COLUMN_MAX_W)
      .nullable()
      .default(null),
    windowBounds: z
      .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
      .nullable()
      .default(null)
  })
  .transform((s) => {
    if (
      !DEVICES.some((row) => row.id === s.deviceId) &&
      !s.customDevices.some((row) => row.id === s.deviceId)
    )
      s.deviceId = d.deviceId
    // A zoom saved before the auto-fit switch existed was a fixed percentage,
    // even at 100%. A profile with no zoom preference follows the canvas.
    return {
      ...s,
      zoom: s.zoom ?? d.zoom,
      autoFit: s.autoFit ?? (s.zoom === undefined && d.autoFit)
    }
  })
