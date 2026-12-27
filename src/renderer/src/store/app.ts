import { localSteps, LOCAL_FIT_STEPS, isFitSteps, type FitSteps } from '@shared/auto-fit'
import {
  LOCAL_DEVICE_SEARCH,
  deviceSearchRow,
  isDeviceSearchIndex,
  type DeviceSearchRow
} from '@shared/device-search'
import {
  LOCAL_CONNECTIVITY,
  isConnectivity,
  type Connectivity,
  LOCAL_LIMIT_PRESETS,
  isLimitPresets,
  type LimitPresets
} from '@shared/network'
import { LOCAL_BACKLIGHT, isBacklightProfile, type BacklightProfile } from '@shared/backlight'
import {
  LOCAL_ACCELEROMETER,
  isAccelerometerProfile,
  type AccelerometerProfile
} from '@shared/accelerometer'
import { LOCAL_COMPASS, isCompassProfile, type CompassProfile } from '@shared/compass'
import { useCallback, useLayoutEffect, useMemo, type RefObject } from 'react'
import { effectiveShortcuts, shortcutPlatform } from '@shared/shortcuts'
import { create } from 'zustand'
import type { AccountState, LoginIssue } from '@shared/account'
import { LOCAL_UPDATES, isUpdatePolicy, type UpdatePolicy } from '@shared/location'
import { findDeviceProfile, LOCAL_DEVICE_PROFILES, type DeviceProfile } from '@shared/devices'
import { rectsOverlap } from '@shared/ide-split'
import { resolveLanguage, translate, type I18nKey } from '@shared/i18n'
import { classifyJsapi, createJsapiClassifier, type MockTargets } from '@shared/jsapi'
import { isFeedbackPolicy, LOCAL_FEEDBACK, type FeedbackPolicy } from '@shared/feedback'
import type {
  AccessConsentPrompt,
  AppInfo,
  IpcEventChannel,
  IpcEvents,
  UpdateState
} from '@shared/ipc'
import {
  DEFAULT_SETTINGS,
  type ResolvedLanguage,
  type Settings,
  type WritableSettingKey
} from '@shared/settings'
import { invoke, on } from '@/lib/bridge'

export type SettingsStart = 'shortcuts' | 'general' | 'debug' | 'network' | 'app' | 'mocks'

export function useShortcuts() {
  const info = useApp((s) => s.info!)
  const changes = useApp((s) => s.settings.shortcutOverrides[shortcutPlatform(info.platform)])
  return useMemo(() => effectiveShortcuts(info.shortcuts, changes), [info, changes])
}

export type ModalId =
  | 'toolbar'
  | 'customDevices'
  | 'quick'
  | 'permissions'
  | 'methods'
  | 'storage'
  | 'storagePage'
  | 'clearCachePage'
  | 'files'
  | 'capture'
  | 'preview'
  | 'settings'
  | 'about'
  | 'update'
  | 'consent'
  | 'clearHistory'
  | 'bookmark'
  | 'clearCache'
  | 'network'
  | 'limits'
  | null

// Keep the inspector and its owner mounted during a before/after check.
// The comparison bar replaces the toolbar and does not cover native views.
export function comparingStorage(modal: ModalId) {
  return modal === 'storagePage' || modal === 'clearCachePage'
}

export function blocksWorkspace({ modal }: AppState) {
  return modal !== null && !comparingStorage(modal)
}

export function locationUpdatesEnabled({ settings, deviceProfiles }: AppState) {
  return (
    settings.simulateLocationUpdates &&
    findDeviceProfile(deviceProfiles, settings.deviceId).device.platform !== 'pc'
  )
}

interface AppState {
  ready: boolean
  deviceSearch: DeviceSearchRow[]
  fitSteps: FitSteps
  deviceProfiles: readonly DeviceProfile[]
  classifyJsapi: typeof classifyJsapi
  mockTargets: MockTargets | undefined
  locationUpdates: UpdatePolicy
  compass: CompassProfile
  connectivity: Connectivity
  limitPresets: LimitPresets
  accelerometer: AccelerometerProfile
  backlight: BacklightProfile
  feedback: FeedbackPolicy
  settings: Settings
  dark: boolean
  lang: ResolvedLanguage
  account: AccountState
  loginIssue: LoginIssue | null
  update: UpdateState
  info: AppInfo | null
  debugTab: Settings['startupPanel']
  focusJsapiMethod: string | { event: string }
  networkTarget: 'failure' | 'sockets' | null
  fileQuota: 'temporary' | 'saved' | null
  openFileQuota: (group: 'temporary' | 'saved') => void
  openQuickActions: () => void
  openNetwork: (target?: 'failure' | 'sockets') => void
  modal: ModalId
  bookmarkTarget: string
  settingsStart: SettingsStart
  /** Pending requestAccess consent (main is waiting on `jsapi:consentDecision`). */
  consent: AccessConsentPrompt | null
  /**
   * Number of open popovers (dropdowns, history) that overlap the DevTools column. The DevTools
   * overlay is a native view above the DOM, so it is hidden while this is > 0 (see DevToolsPane).
   */
  devtoolsCovers: number
  /**
   * Open popovers that overlap the column sash. That strip is a native view above the DOM, so it
   * is detached while this is > 0 (see IdePanel / IdeSplitController).
   */
  sashCovers: number
  /** Transient shell notice (bottom-centre), e.g. "cache cleared" or a failed sign-in. */
  toast: string | null

  init: () => Promise<void>
  setSetting: <K extends WritableSettingKey>(key: K, value: Settings[K]) => Promise<void>
  setPreferences: (patch: Partial<Pick<Settings, WritableSettingKey>>) => Promise<void>
  finishConsent: (id: string) => void
  finishBookmark: () => void
  openModal: (id: ModalId, settingsStart?: SettingsStart) => void
  coverDevTools: (delta: 1 | -1) => void
  coverSash: (delta: 1 | -1) => void
  showToast: (message: string, ms?: number) => void
}

let toastTimer: ReturnType<typeof setTimeout> | undefined
let initPromise: Promise<void> | null = null
let settingWriteQueue: Promise<void> = Promise.resolve()
let settingsRevision = 0

const systemLocale = navigator.language

function catalogue(profiles: readonly DeviceProfile[], index: DeviceSearchRow[], steps: FitSteps) {
  const custom = profiles.filter((p) => p.device.baseId).map((p) => p.device)
  if (!custom.length) return { deviceProfiles: profiles, deviceSearch: index, fitSteps: steps }
  return {
    deviceProfiles: profiles,
    deviceSearch: [...index, ...custom.map(deviceSearchRow)],
    fitSteps: { ...localSteps(custom), ...steps }
  }
}

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  deviceSearch: LOCAL_DEVICE_SEARCH,
  fitSteps: LOCAL_FIT_STEPS,
  deviceProfiles: LOCAL_DEVICE_PROFILES,
  classifyJsapi,
  locationUpdates: LOCAL_UPDATES,
  mockTargets: undefined,
  compass: LOCAL_COMPASS,
  connectivity: LOCAL_CONNECTIVITY,
  limitPresets: LOCAL_LIMIT_PRESETS,
  accelerometer: LOCAL_ACCELEROMETER,
  backlight: LOCAL_BACKLIGHT,
  feedback: LOCAL_FEEDBACK,
  settings: DEFAULT_SETTINGS,
  dark: matchMedia('(prefers-color-scheme: dark)').matches,
  lang: resolveLanguage('system', systemLocale),
  account: { status: 'signedOut' },
  loginIssue: null,
  update: { status: 'idle' },
  info: null,
  debugTab: 'devtools',
  focusJsapiMethod: '',
  networkTarget: null,
  fileQuota: null,
  openFileQuota(group) {
    if (get().consent) return
    set({ modal: 'files', fileQuota: group })
  },
  openQuickActions() {
    if (!get().modal) get().openModal('quick')
  },
  openNetwork(target) {
    if (get().modal) return
    if (get().settings.showDevTools) set({ debugTab: 'network', networkTarget: target ?? null })
    else set({ modal: 'network', networkTarget: target ?? null })
  },
  modal: null,
  bookmarkTarget: '',
  settingsStart: 'general',
  consent: null,
  devtoolsCovers: 0,
  sashCovers: 0,
  toast: null,

  async init() {
    if (!initPromise) {
      const subscriptions: Array<() => void> = []
      initPromise = (async () => {
        // Subscribe before requesting snapshots. Startup proxy rollback and account refresh can
        // publish while another initial IPC request is still pending.
        const seen = new Set<IpcEventChannel>()
        const subscribe = <C extends IpcEventChannel>(
          channel: C,
          listener: (payload: IpcEvents[C]) => void
        ) => {
          subscriptions.push(
            on(channel, (payload) => {
              seen.add(channel)
              listener(payload)
            })
          )
        }
        let presetIndex = LOCAL_DEVICE_SEARCH
        let presetSteps = LOCAL_FIT_STEPS
        // The local table is also the acceptance contract. Don't gate the
        // first page on an identical copy or lose edits made in the meantime.
        let active = true
        subscriptions.push(() => {
          active = false
        })
        void invoke('devices:fitSteps')
          .then((steps) => {
            if (!active || !isFitSteps(steps)) return
            presetSteps = steps
            const { ready, deviceProfiles } = get()
            if (ready) set({ fitSteps: catalogue(deviceProfiles, presetIndex, steps).fitSteps })
          })
          .catch(() => undefined)

        subscribe('devices:changed', (profiles) =>
          set(catalogue(profiles, presetIndex, presetSteps))
        )
        subscribe('jsapi:mockTargetsChanged', (mockTargets) => set({ mockTargets }))
        subscribe('settings:conflict', () =>
          set((s) => ({
            info: s.info ? { ...s.info, settingsMemoryOnly: true, settingsIssue: 'changed' } : null
          }))
        )
        subscribe('settings:changed', (s) => {
          settingsRevision += 1
          set({
            ...(s.env !== get().settings.env ? { loginIssue: null } : {}),
            settings: s,
            lang: resolveLanguage(s.language, get().info?.systemLocale ?? systemLocale)
          })
        })
        subscribe('jsapi:consentClosed', ({ id, reason }) => {
          if (get().consent?.id !== id) return
          get().finishConsent(id)
          if (reason === 'timeout') get().showToast(translate(get().lang, 'consent.timeout'), 4000)
        })
        subscribe('theme:changed', ({ dark }) => set({ dark }))
        subscribe('account:changed', (account) =>
          set({
            account,
            ...(account.status === 'signedIn' || account.status === 'signingIn'
              ? { loginIssue: null }
              : {})
          })
        )
        subscribe('update:state', (update) => {
          set({ update })
          // Only good news interrupts the user. Errors from the silent startup check (offline,
          // proxy…) stay in the state and show up when the dialog is opened from the menu, which
          // also covers user-initiated checks. Do not interrupt consent or settings drafts.
          const { modal, bookmarkTarget } = get()
          if (
            !bookmarkTarget &&
            (update.status === 'available' || update.status === 'downloaded') &&
            modal !== 'quick' &&
            modal !== 'settings' &&
            modal !== 'permissions' &&
            modal !== 'methods' &&
            modal !== 'storage' &&
            !comparingStorage(modal) &&
            modal !== 'clearCache' &&
            modal !== 'files' &&
            modal !== 'preview' &&
            modal !== 'capture' &&
            modal !== 'consent' &&
            modal !== 'update'
          )
            get().openModal('update')
        })
        subscribe('jsapi:consent', (consent) => set({ consent, modal: 'consent' }))
        const [
          settings,
          theme,
          account,
          update,
          info,
          deviceSearch,
          deviceProfiles,
          classify,
          mockTargets,
          feedback,
          compass,
          connectivity,
          limitPresets,
          accelerometer,
          backlight,
          updates
        ] = await Promise.all([
          invoke('settings:get'),
          invoke('theme:resolve'),
          invoke('account:getState'),
          invoke('update:getState'),
          invoke('app:getInfo'),
          invoke('devices:searchIndex').catch(() => LOCAL_DEVICE_SEARCH),
          invoke('devices:profiles'),
          invoke('jsapi:routes')
            .then(createJsapiClassifier)
            .catch(() => classifyJsapi),
          invoke('jsapi:mockTargets').catch(() => undefined),
          invoke('jsapi:feedback').catch(() => LOCAL_FEEDBACK),
          invoke('devices:compass').catch(() => LOCAL_COMPASS),
          invoke('network:connectivity').catch(() => LOCAL_CONNECTIVITY),
          invoke('network:limitPresets').catch(() => LOCAL_LIMIT_PRESETS),
          invoke('devices:accelerometer').catch(() => LOCAL_ACCELEROMETER),
          invoke('devices:backlight').catch(() => LOCAL_BACKLIGHT),
          invoke('jsapi:locationUpdates').catch(() => LOCAL_UPDATES)
        ])
        const current = get()
        const initialSettings = seen.has('settings:changed') ? current.settings : settings
        presetIndex = isDeviceSearchIndex(deviceSearch) ? deviceSearch : LOCAL_DEVICE_SEARCH
        set({
          ...catalogue(
            seen.has('devices:changed') ? current.deviceProfiles : deviceProfiles,
            presetIndex,
            presetSteps
          ),
          classifyJsapi: classify,
          mockTargets: seen.has('jsapi:mockTargetsChanged') ? current.mockTargets : mockTargets,
          compass: isCompassProfile(compass) ? compass : LOCAL_COMPASS,
          connectivity: isConnectivity(connectivity) ? connectivity : LOCAL_CONNECTIVITY,
          limitPresets: isLimitPresets(limitPresets) ? limitPresets : LOCAL_LIMIT_PRESETS,
          accelerometer: isAccelerometerProfile(accelerometer)
            ? accelerometer
            : LOCAL_ACCELEROMETER,
          backlight: isBacklightProfile(backlight) ? backlight : LOCAL_BACKLIGHT,
          locationUpdates: isUpdatePolicy(updates) ? updates : LOCAL_UPDATES,
          feedback: isFeedbackPolicy(feedback) ? feedback : LOCAL_FEEDBACK,
          settings: initialSettings,
          debugTab: initialSettings.showDevTools ? initialSettings.startupPanel : 'devtools',
          dark: seen.has('theme:changed') ? current.dark : theme.dark,
          lang: resolveLanguage(initialSettings.language, info.systemLocale ?? systemLocale),
          account: seen.has('account:changed') ? current.account : account,
          update: seen.has('update:state') ? current.update : update,
          info: seen.has('settings:conflict')
            ? { ...info, settingsMemoryOnly: true, settingsIssue: 'changed' }
            : info,
          ready: true
        })
      })().catch((err) => {
        subscriptions.forEach((unsubscribe) => unsubscribe())
        initPromise = null
        throw err
      })
    }
    await initPromise
  },

  setSetting(key, value) {
    return get().setPreferences({ [key]: value })
  },

  setPreferences(patch) {
    const original = 'mockRules' in patch ? JSON.stringify(get().settings.mockRules) : undefined
    // `settings:set` returns the complete snapshot. Serialise renderer-originated writes so two
    // fast controls cannot apply their responses out of order and restore an older value for an
    // unrelated key (for example set_zoom immediately followed by set_device from MCP).
    const operation = settingWriteQueue
      .catch(() => undefined)
      .then(async () => {
        if (original !== undefined && original !== JSON.stringify(get().settings.mockRules))
          throw new Error('Mock rules changed while waiting to save')
        const revision = settingsRevision
        const settings = await invoke('settings:set', patch)
        if (settingsRevision !== revision) return
        set({
          settings,
          lang: resolveLanguage(settings.language, get().info?.systemLocale ?? systemLocale)
        })
      })
    settingWriteQueue = operation.then(
      () => undefined,
      () => undefined
    )
    return operation
  },

  finishConsent(id) {
    const { consent, bookmarkTarget } = get()
    if (consent?.id !== id) return
    set({ consent: null, modal: bookmarkTarget ? 'bookmark' : null })
  },

  finishBookmark() {
    // An in-flight save can finish while a higher priority dialog is open.
    set(({ modal }) => ({ bookmarkTarget: '', modal: modal === 'bookmark' ? null : modal }))
  },

  openModal(id, settingsStart = 'general') {
    const { consent, modal, bookmarkTarget } = get()
    // Only the consent dialog or the broker can settle an authorization prompt.
    // A late menu command must not implicitly refuse the pending request.
    if (consent) return
    if (!id && modal === 'bookmark') return get().finishBookmark()
    set({ modal: id ?? (bookmarkTarget ? 'bookmark' : null), settingsStart, fileQuota: null })
  },

  coverDevTools(delta) {
    set((s) => ({ devtoolsCovers: Math.max(0, s.devtoolsCovers + delta) }))
  },

  coverSash(delta) {
    set((s) => ({ sashCovers: Math.max(0, s.sashCovers + delta) }))
  },

  showToast(message, ms = 2000) {
    clearTimeout(toastTimer)
    set({ toast: message })
    toastTimer = setTimeout(() => set({ toast: null }), ms)
  }
}))

/**
 * Hides native overlays while `open` and the popover overlaps them. Child views always paint
 * above the DOM, so a dropdown can sit on top only after DevTools and the column sash step aside.
 * Overlap is measured again while the popover stays open: column width and window size move the
 * sash without changing the menu's own box.
 */
export function useCoversDevTools(open: boolean, ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    if (!open) return
    const el = ref.current
    if (!el) return
    let devtools = false
    let sash = false
    const apply = (nextDevtools: boolean, nextSash: boolean): void => {
      if (nextDevtools !== devtools) {
        useApp.getState().coverDevTools(nextDevtools ? 1 : -1)
        devtools = nextDevtools
      }
      if (nextSash !== sash) {
        useApp.getState().coverSash(nextSash ? 1 : -1)
        sash = nextSash
      }
    }
    const measure = (): void => {
      const menu = el.getBoundingClientRect()
      if (menu.width === 0 || menu.height === 0) return
      const hit = (selector: string): boolean => {
        const pane = document.querySelector(selector)
        return !!pane && rectsOverlap(menu, pane.getBoundingClientRect())
      }
      apply(hit('.devtoolsColumn'), hit('.resizer'))
    }
    const ro = new ResizeObserver(() => measure())
    const observe = (node: Element | null): void => {
      if (node) ro.observe(node)
    }
    const bind = (): void => {
      ro.disconnect()
      observe(el)
      observe(document.querySelector('.idePanel'))
      observe(document.querySelector('.simulatorColumn'))
      observe(document.querySelector('.devtoolsColumn'))
      observe(document.querySelector('.resizer'))
      measure()
    }
    const panel = document.querySelector('.idePanel')
    const mutations = new MutationObserver(() => bind())
    if (panel) mutations.observe(panel, { childList: true })
    window.addEventListener('resize', measure)
    bind()
    return () => {
      mutations.disconnect()
      ro.disconnect()
      window.removeEventListener('resize', measure)
      apply(false, false)
    }
  }, [open, ref])
}

/**
 * Translation hook bound to the current language. Stable per language so callbacks/effects that
 * depend on `t` (e.g. the `shell:command` subscription in App) do not re-run every render.
 */
export async function revealTab(tab: AppState['debugTab']) {
  const app = useApp.getState()
  useApp.setState({ debugTab: tab, networkTarget: null })
  if (!app.settings.showDevTools) {
    try {
      await app.setSetting('showDevTools', true)
    } catch {
      useApp.setState({ debugTab: 'devtools' })
      app.showToast(translate(app.lang, 'quick.failed'))
    }
  }
}

export function showLoginWindow() {
  useApp.setState({ loginIssue: null })
  const env = useApp.getState().settings.env
  const failed = (reason: LoginIssue) => {
    const app = useApp.getState()
    if (app.settings.env === env && app.account.status !== 'signedIn')
      useApp.setState({ loginIssue: reason })
  }
  void invoke('account:login').then(
    (result) => {
      if (result.status === 'failed') failed(result.reason)
    },
    () => failed('unknown')
  )
}

export function retrySync() {
  void invoke('account:retrySync').catch(() => {
    const app = useApp.getState()
    app.showToast(translate(app.lang, 'login.retryFailed'))
  })
}

export function logout() {
  void invoke('account:logout').catch(() => {
    const app = useApp.getState()
    app.showToast(translate(app.lang, 'login.logoutFailed'))
  })
}

export function cancelLogin() {
  void invoke('account:cancelLogin').catch(() => {
    const app = useApp.getState()
    app.showToast(translate(app.lang, 'login.cancelFailed'))
  })
}

export function setAutoFit(enabled: boolean) {
  const app = useApp.getState()
  void app
    .setSetting('autoFit', enabled)
    .catch(() => app.showToast(translate(app.lang, 'toolbar.autoFitFailed')))
}

export function useT(): (key: I18nKey) => string {
  const lang = useApp((s) => s.lang)
  return useCallback((key: I18nKey) => translate(lang, key), [lang])
}
