import { mockPageOrigin } from '@shared/mock-rules'
import { create } from 'zustand'
import type { WebviewTag } from 'electron'
import type { StartupLink, HistoryIntent, WaitingNavigation } from '@shared/ipc'
import type { UpdateState } from '@shared/location'
import type { ScanOptions } from '@shared/scan'
import type { ToastIcon } from '@shared/feedback'
import type { ImagePreview } from '@shared/image-preview'
import type { CustomNetwork, NetworkProfile } from '@shared/network'
import type { Display } from '@shared/orientation'
import type { CustomDevice } from '@shared/custom-devices'
import { cssViewportFromVisualBox, findDeviceProfile, type DeviceProfile } from '@shared/devices'
import { translate } from '@shared/i18n'
import { invoke } from '@/lib/bridge'
import { afterLayout } from '@/lib/layout'
import { useApp } from '@/store/app'
import { emptyPolicy, type PagePolicy } from '../jsapi/page'
import { DEFAULT_NAV, nextNavigationBar } from '../jsapi/navigation'

export interface NavItem {
  id?: string
  text?: string
  /** Base64 image (data URL) — official caps at 10240 chars. */
  imageBase64?: string
  imageLabel?: string
  sourceIndex?: number
  /** Built-in glyphs used by `setLeft`/`setRight`. */
  icon?: 'back' | 'close' | 'more' | 'refresh'
  control?: boolean
}

export interface NavBarState {
  autoResetNavigationBar?: boolean
  title: string
  showBack: boolean
  showClose: boolean
  left: NavItem[] | null
  right: NavItem[] | null
  menu: NavItem[] | null
}

export interface DialogState {
  id: number
  type: 'alert' | 'confirm' | 'prompt' | 'modal' | 'leave' | 'sheet' | 'scan'
  scan?: ScanOptions & { origin: string; documentId: string; guestId: number }
  title: string
  message: string
  buttons: string[]
  menuImages?: (string | undefined)[]
  /** prompt only */
  defaultValue?: string
  placeholder?: string
  maxLength?: number
  resolve: (result: {
    buttonIndex: number
    value?: string
    confirm?: boolean
    cancel?: boolean
  }) => void
}

export interface ToastState {
  text: string
  icon: ToastIcon
  duration: number | null
  mask?: boolean
}

export type PageFindRequest = {
  documentId: string
  action: 'open' | 'next' | 'previous'
}

interface SimulatorState {
  findRequest: PageFindRequest | null
  webview: WebviewTag | null
  webContentsId: number | null
  attachIssue: 'proxy' | 'emulation' | null
  preparingDock: { id: number; ready: Promise<void>; done: () => void } | null
  /** Hold back cancelled launch links until the initial hand-off, including proxy retries. */
  cancelledThrough: number | null
  queuedAddress: (StartupLink & { url: string; source: 'link' | 'edit' }) | null
  waitingNavigation: WaitingNavigation | null
  /** Only a requested destination. Never use for permissions, previews or JSAPI. */
  firstRequest: string | null
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  closed: boolean
  tracking: UpdateState
  scanEnabled: boolean
  webPreview: boolean
  networkListening: boolean
  networkApplied: NetworkProfile
  recordingSockets: boolean
  networkProfile: NetworkProfile
  networkLimits: CustomNetwork | null
  appliedLimits: CustomNetwork | null
  lastLimits: CustomNetwork | null
  networkNeedsReset: boolean
  changingNetwork: NetworkProfile | CustomNetwork | null
  networkWaiting: number | null
  visibility: { documentId: string; hidden: boolean; pending: boolean } | null
  pagePolicy: PagePolicy
  display: Display | null
  navBar: NavBarState
  canRetainNav: boolean
  dialogs: DialogState[]
  toast: ToastState | null
  imagePreview: ImagePreview | null

  setWebview: (el: WebviewTag | null, id: number | null) => void
  patch: (
    p: Partial<
      Pick<
        SimulatorState,
        | 'attachIssue'
        | 'url'
        | 'firstRequest'
        | 'title'
        | 'loading'
        | 'canGoBack'
        | 'canGoForward'
        | 'closed'
      >
    >
  ) => void
  setNavBar: (p: Partial<NavBarState>) => void
  resetPage: (destination?: string) => void
  pushDialog: (d: Omit<DialogState, 'id'>) => void
  popDialog: (id: number) => void
  clearOverlays: () => void
  setToast: (t: ToastState | null) => void
  setImagePreview: (p: ImagePreview | null) => void
}

let dialogSeq = 0

// A document can disappear with more than one outstanding prompt or menu.
// Dismissal is never a click, even when there is only one button.
function dismissedOverlays(s: SimulatorState) {
  for (const d of s.dialogs) d.resolve({ buttonIndex: 0, cancel: true, confirm: false })
  return { dialogs: [], toast: null, imagePreview: null }
}

export const useSimulator = create<SimulatorState>((set) => ({
  findRequest: null,
  webview: null,
  webContentsId: null,
  attachIssue: null,
  cancelledThrough: null,
  queuedAddress: null,
  waitingNavigation: null,
  preparingDock: null,
  firstRequest: null,
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  closed: false,
  tracking: 'idle',
  scanEnabled: false,
  webPreview: false,
  networkListening: false,
  networkApplied: 'normal',
  recordingSockets: false,
  networkProfile: 'normal',
  networkLimits: null,
  appliedLimits: null,
  lastLimits: null,
  networkNeedsReset: false,
  changingNetwork: null,
  visibility: null,
  networkWaiting: null,
  pagePolicy: emptyPolicy,
  display: null,
  canRetainNav: false,
  navBar: DEFAULT_NAV,
  dialogs: [],
  toast: null,
  imagePreview: null,

  setWebview: (webview, webContentsId) =>
    set({
      findRequest: null,
      webview,
      webContentsId,
      attachIssue: null,
      firstRequest: null,
      waitingNavigation: null,
      canRetainNav: false,
      navBar: DEFAULT_NAV,
      networkListening: false,
      networkApplied: 'normal',
      recordingSockets: false,
      networkProfile: 'normal',
      networkLimits: null,
      appliedLimits: null,
      lastLimits: null,
      networkNeedsReset: false,
      changingNetwork: null,
      visibility: null,
      networkWaiting: null,
      display: null,
      preparingDock: null,
      canGoBack: false,
      canGoForward: false,
      pagePolicy: emptyPolicy
    }),
  patch: (p) => set(p),
  setNavBar: (p) => set((s) => ({ navBar: { ...s.navBar, ...p } })),
  resetPage: (destination) =>
    set((s) => {
      return {
        findRequest: null,
        ...dismissedOverlays(s),
        navBar:
          s.closed || !s.canRetainNav
            ? DEFAULT_NAV
            : nextNavigationBar(s.navBar, s.url, destination),
        title: '',
        pagePolicy: {
          ...emptyPolicy,
          view: s.pagePolicy.view,
          initialized: s.pagePolicy.initialized
        },
        closed: false
      }
    }),
  pushDialog: (d) =>
    set((s) => {
      if (s.closed) {
        d.resolve({ buttonIndex: 0, cancel: true })
        return s
      }
      return { dialogs: [...s.dialogs, { ...d, id: ++dialogSeq }] }
    }),
  popDialog: (id) => set((s) => ({ dialogs: s.dialogs.filter((d) => d.id !== id) })),
  clearOverlays: () => set(dismissedOverlays),
  setToast: (toast) => set({ toast }),
  setImagePreview: (imagePreview) => set({ imagePreview })
}))

export function cancelScan() {
  const sim = useSimulator.getState()
  for (const d of sim.dialogs) {
    if (!d.scan) continue
    sim.popDialog(d.id)
    d.resolve({ buttonIndex: 0, cancel: true })
  }
}

export function toggleWebPreview() {
  useSimulator.setState((s) => ({ webPreview: !s.webPreview }))
}

export function toggleScan() {
  const scanEnabled = !useSimulator.getState().scanEnabled
  useSimulator.setState({ scanEnabled })
  if (!scanEnabled) cancelScan()
  const app = useApp.getState()
  app.showToast(translate(app.lang, scanEnabled ? 'scan.started' : 'scan.stopped'), 3000)
}

export function canPreview(s: SimulatorState) {
  return (
    !!s.webContentsId &&
    !!s.visibility?.documentId &&
    !s.closed &&
    !!s.url &&
    s.url !== 'about:blank'
  )
}

export function currentMockOrigin(s: SimulatorState) {
  return hasSiteDocument(s) ? mockPageOrigin(s.url) : undefined
}

export function hasSiteDocument(s: SimulatorState) {
  return !!s.webContentsId && !!s.visibility?.documentId && /^https?:\/\//i.test(s.url) && !s.closed
}

export function canManageSite(s: SimulatorState) {
  return hasSiteDocument(s) && !s.dialogs.length && !s.imagePreview
}

export function canFindInPage(s: SimulatorState) {
  return (
    !!s.webview &&
    canManageSite(s) &&
    !s.visibility!.hidden &&
    !s.visibility!.pending &&
    !s.toast?.mask
  )
}

export function requestPageFind(action: PageFindRequest['action'] = 'open') {
  const state = useSimulator.getState()
  const app = useApp.getState()
  if (app.modal || app.consent || !canFindInPage(state) || !state.visibility) return
  // The PC size fields commit on blur. Do not submit an unfinished dimension.
  if (document.activeElement?.closest('.pcSize')) return
  useSimulator.setState({ findRequest: { documentId: state.visibility.documentId, action } })
}

let startupSubmission: Promise<void> | null = null
let deviceChangeGeneration = 0
let activeDeviceChange: { generation: number; deviceId: string; requestId?: string } | null = null

function resolveDeviceViewport({ device, viewport }: DeviceProfile): {
  width: number
  height: number
} {
  const pc = useApp.getState().settings.pcViewport
  const adaptivePc =
    device.platform === 'pc' && !pc ? document.querySelector('.gadgetBox.pc') : null
  const rect = adaptivePc?.getBoundingClientRect()
  if (device.platform === 'pc' && pc) return pc
  if (rect && rect.width >= 50 && rect.height >= 50) {
    return cssViewportFromVisualBox(rect, useApp.getState().settings.zoom)
  }
  return viewport
}

function failDeviceCommand(deviceId: string, requestId: string | undefined, message: string): void {
  if (!requestId) return
  void invoke('guest:deviceCommandFailed', { deviceId, requestId, message }).catch(() => undefined)
}

/** Give the dock its target while navigation is still queued behind about:blank. */
export function prepareInitialDock(id: number): Promise<void> {
  const current = useSimulator.getState().preparingDock
  if (current?.id === id) return current.ready
  let done!: () => void
  const ready = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 3200)
    done = () => {
      clearTimeout(timer)
      resolve()
    }
  })
  useSimulator.setState({ preparingDock: { id, ready, done } })
  return ready
}

let networkAttempt = 0

/** Navigation helpers used by toolbar, menu commands, MCP and JSAPI. */
export const simulatorActions = {
  async cancelPendingNetwork(): Promise<boolean> {
    const { webContentsId, networkWaiting } = useSimulator.getState()
    if (webContentsId === null || networkWaiting === null) return false
    return invoke('network:cancelPending', webContentsId, networkWaiting).catch(() => false)
  },
  async setNetworkProfile(
    profile: NetworkProfile | CustomNetwork,
    onFailure?: () => boolean
  ): Promise<boolean> {
    const { webContentsId, changingNetwork, closed } = useSimulator.getState()
    if (webContentsId === null || ((changingNetwork || closed) && profile !== 'normal'))
      return false
    const attempt = ++networkAttempt
    useSimulator.setState({ changingNetwork: profile, networkWaiting: null })
    const ok = await invoke('network:setProfile', webContentsId, profile).catch(() => false)
    const state = useSimulator.getState()
    if (
      attempt !== networkAttempt ||
      state.webContentsId !== webContentsId ||
      state.changingNetwork !== profile
    )
      return false
    // The main-process event is authoritative, including resets after an
    // identity change or a disconnected debugger.
    useSimulator.setState({ changingNetwork: null, networkWaiting: null })
    if (!ok && !onFailure?.()) {
      const app = useApp.getState()
      app.showToast(translate(app.lang, 'network.changeFailed'))
    }
    return ok
  },
  async reconnectAndRetry() {
    const { webview, url } = useSimulator.getState()
    if (!webview || !(await simulatorActions.setNetworkProfile('normal'))) return
    const state = useSimulator.getState()
    if (state.webview === webview && state.url === url && !state.closed && !state.loading)
      simulatorActions.reload()
  },
  observeVisibility(documentId: string, hidden: boolean) {
    const state = useSimulator.getState().visibility
    if (!state || state.documentId !== documentId || state.hidden === hidden) return
    // Minimize/occlusion alone must never start a simulation. A real restore,
    // however, can override Electron's cached hidden state.
    if (hidden && !state.pending) return
    useSimulator.setState({ visibility: { documentId, hidden, pending: false } })
  },
  toggleVisibility() {
    const { visibility, webContentsId, closed } = useSimulator.getState()
    if (!visibility || visibility.pending || closed || webContentsId === null) return
    const request = { ...visibility, pending: true }
    useSimulator.setState({ visibility: request })
    const send = (hidden: boolean) =>
      invoke('guest:visibility', webContentsId, request.documentId, hidden)
    const failed = () => {
      if (useSimulator.getState().visibility !== request) return
      useSimulator.setState({ visibility })
      const app = useApp.getState()
      app.showToast(translate(app.lang, 'simulator.visibilityFailed'))
    }
    // A successful IPC only confirms dispatch. Wait for the current preload
    // to read both properties before covering the canvas or letting input in.
    const timer = setTimeout(() => {
      if (useSimulator.getState().visibility !== request) return
      if (!request.hidden) void send(false).catch(() => undefined)
      failed()
    }, 2500)
    void send(!request.hidden)
      .catch(() => false)
      .then((sent) => {
        if (!sent) {
          clearTimeout(timer)
          failed()
        }
      })
  },
  dismissLeavePrompt() {
    const { dialogs, popDialog } = useSimulator.getState()
    const previous = dialogs.find((d) => d.type === 'leave')
    if (!previous) return
    popDialog(previous.id)
    previous.resolve({ buttonIndex: 0, cancel: true })
  },
  loadUrl(url: string): void {
    void simulatorActions.loadUrlAndWait(url).catch(() => undefined)
  },
  async loadUrlAndWait(url: string, history?: HistoryIntent): Promise<void> {
    const { webview, webContentsId } = useSimulator.getState()
    if (!webview) {
      simulatorActions.queueAddress(
        { url, history, revision: useSimulator.getState().queuedAddress?.revision ?? 0 },
        'edit'
      )
      return
    }
    // Only a new document resets JSAPI UI. Hash changes and cancelled
    // navigations must leave the current page's menu and dialogs intact.
    if (webContentsId === null || !/^https?:/i.test(url)) {
      const opened = webview.loadURL(url)
      if (history)
        void invoke('settings:pushHistory', url, history).catch(() => {
          const app = useApp.getState()
          app.showToast(translate(app.lang, 'toolbar.historyFailed'))
        })
      return opened
    }
    const result = history
      ? await invoke('guest:loadPage', webContentsId, url, history)
      : await invoke('guest:loadPage', webContentsId, url)
    if (result !== 'loaded') throw new Error(result === 'aborted' ? 'ERR_ABORTED' : 'ERR_FAILED')
  },
  // Keep queued addresses separate from page identity, permissions and previews.
  // A manual submission wins ties with the last OS link observed at submit time.
  queueAddress({ revision, url, history }: StartupLink, source: 'link' | 'edit' = 'link'): boolean {
    const { webview, queuedAddress: current, cancelledThrough } = useSimulator.getState()
    if (
      webview ||
      !url ||
      (cancelledThrough !== null &&
        (revision < cancelledThrough || (revision === cancelledThrough && source === 'link'))) ||
      (current &&
        (current.revision > revision || (current.revision === revision && source === 'link')))
    )
      return false
    useSimulator.setState({ queuedAddress: { revision, url, history, source } })
    return true
  },
  trackSubmission(task: Promise<void>) {
    startupSubmission = task
    const clear = () => {
      if (startupSubmission === task) startupSubmission = null
    }
    void task.then(clear, clear)
  },
  async prepareStartup(id: number) {
    while (startupSubmission) await startupSubmission
    const latest = await invoke('guest:startupLink', id)
    simulatorActions.queueAddress(latest)
    while (startupSubmission) await startupSubmission
  },
  takeQueuedAddress(restore?: string) {
    const { queuedAddress, cancelledThrough } = useSimulator.getState()
    if (queuedAddress || cancelledThrough !== null)
      useSimulator.setState({ queuedAddress: null, cancelledThrough: null })
    if (queuedAddress) return queuedAddress
    // Cancelling a pending address should leave the start page visible even
    // if there is a different URL saved for automatic reopening.
    return cancelledThrough === null && restore ? { url: restore, history: undefined } : null
  },
  reload(ignoreCache = false): void {
    const sim = useSimulator.getState()
    if (!sim.webview) return
    // A cancelled first navigation leaves Chromium on its bootstrap document.
    if (sim.firstRequest) return simulatorActions.loadUrl(sim.firstRequest)
    // Stop, beforeunload and HTTP 204 can all leave the original document active.
    // A closed document can still change its fragment or call pushState.
    // Restore the address the user closed, and wait for a real commit.
    if (sim.closed && sim.url && sim.webview.getURL() !== sim.url)
      return simulatorActions.loadUrl(sim.url)
    if (ignoreCache) sim.webview.reloadIgnoringCache()
    else sim.webview.reload()
  },
  observeWaiting(event: WaitingNavigation) {
    const { webContentsId, waitingNavigation } = useSimulator.getState()
    if (event.id !== webContentsId) return
    if (event.url === null) {
      if (waitingNavigation?.order === event.order)
        useSimulator.setState({ waitingNavigation: null })
    } else if (!waitingNavigation || event.order >= waitingNavigation.order) {
      useSimulator.setState({ waitingNavigation: event })
    }
  },
  stop(): void {
    const { webview, loading, waitingNavigation, queuedAddress } = useSimulator.getState()
    if (!webview && queuedAddress) {
      useSimulator.setState({ queuedAddress: null, cancelledThrough: queuedAddress.revision })
    } else if (waitingNavigation) {
      void invoke('guest:cancelNavigation', waitingNavigation.id, waitingNavigation.order).catch(
        () => undefined
      )
    } else if (loading) webview?.stop()
  },
  /** The workspace never closes a page at a history boundary. */
  traverseHistory(direction: 'back' | 'forward'): boolean {
    const { webview } = useSimulator.getState()
    if (!webview?.isConnected) return false
    if (direction === 'back' ? !webview.canGoBack() : !webview.canGoForward()) return false
    if (direction === 'back') webview.goBack()
    else webview.goForward()
    return true
  },
  goBack(): void {
    const { webview } = useSimulator.getState()
    if (!webview) return
    if (webview.canGoBack()) webview.goBack()
    else simulatorActions.close()
  },
  close(): void {
    const {
      webContentsId,
      visibility,
      networkProfile,
      networkLimits,
      networkNeedsReset,
      changingNetwork
    } = useSimulator.getState()
    if (networkProfile !== 'normal' || networkLimits || networkNeedsReset || changingNetwork)
      void simulatorActions.setNetworkProfile('normal')
    if (webContentsId !== null && visibility && (visibility.pending || visibility.hidden))
      void invoke('guest:visibility', webContentsId, visibility.documentId, false).catch(
        () => undefined
      )
    if (webContentsId !== null)
      void invoke('guest:orientation', webContentsId, { kind: 'reset' }).catch(() => undefined)
    useSimulator.setState((s) => ({
      ...dismissedOverlays(s),
      closed: true,
      visibility: null,
      canRetainNav: false,
      navBar: DEFAULT_NAV,
      pagePolicy: emptyPolicy
    }))
  },
  /**
   * Official behaviour: switch UA → reload. We also re-apply CDP emulation and wait for the
   * resized <webview> to lay out before reloading (an OOPIF guest reports 0×0 while resizing).
   */
  async changeDevice(
    deviceId: string,
    requestId?: string,
    customDevices?: CustomDevice[]
  ): Promise<boolean> {
    const generation = ++deviceChangeGeneration
    let appliedByMain = false
    const superseded = activeDeviceChange
    if (superseded?.requestId) {
      failDeviceCommand(superseded.deviceId, superseded.requestId, 'device request was superseded')
    }
    activeDeviceChange = { generation, deviceId, ...(requestId ? { requestId } : {}) }
    const initial = useSimulator.getState()
    // MCP starts its own hold before sending the command to the shell.
    const blankId =
      !requestId && !initial.firstRequest && (!initial.url || initial.url === 'about:blank')
        ? initial.webContentsId
        : null
    try {
      if (blankId !== null) {
        await invoke('guest:deviceSwitch', blankId, generation, 'begin')
        if (generation !== deviceChangeGeneration) return false
      }
      const { deviceId: previousDeviceId, customDevices: previousRecords } =
        useApp.getState().settings
      const saveDevice = (deviceId: string, devices?: CustomDevice[]) =>
        devices
          ? useApp.getState().setPreferences({ deviceId, customDevices: devices })
          : useApp.getState().setSetting('deviceId', deviceId)
      if (customDevices && useSimulator.getState().webContentsId === null) return false
      try {
        await saveDevice(deviceId, customDevices)
      } catch (err) {
        if (generation === deviceChangeGeneration) {
          const app = useApp.getState()
          app.showToast(translate(app.lang, 'toolbar.deviceFailed'))
        }
        console.warn('could not save device setting', err)
        failDeviceCommand(deviceId, requestId, 'could not save device setting')
        return false
      }
      if (
        generation !== deviceChangeGeneration ||
        useApp.getState().settings.deviceId !== deviceId
      ) {
        failDeviceCommand(deviceId, requestId, 'device request was superseded')
        return false
      }
      await afterLayout()
      if (
        generation !== deviceChangeGeneration ||
        useApp.getState().settings.deviceId !== deviceId
      ) {
        failDeviceCommand(deviceId, requestId, 'device request was superseded')
        return false
      }
      const { webview, webContentsId } = useSimulator.getState()
      if (!webview || webContentsId === null) {
        failDeviceCommand(deviceId, requestId, 'simulator is not ready')
        return false
      }
      const { deviceProfiles, lang } = useApp.getState()
      const profile = findDeviceProfile(deviceProfiles, deviceId)
      webview.setUserAgent(profile.userAgents[lang])
      const viewport = resolveDeviceViewport(profile)
      try {
        await invoke('guest:setDevice', {
          webContentsId,
          deviceId,
          viewport,
          reload: true,
          ...(requestId ? { requestId } : {})
        })
        appliedByMain = true
      } catch (err) {
        if (generation !== deviceChangeGeneration) return false
        const app = useApp.getState()
        app.showToast(translate(app.lang, 'toolbar.deviceFailed'))
        console.warn('device emulation failed', err)
        // A failed CDP round may have applied only some metrics. Restore the previous preset and
        // reload it; if even that fails, keep the guest on a safe blank page instead of pretending
        // the selected device is active.
        try {
          await saveDevice(previousDeviceId, customDevices ? previousRecords : undefined)
          await afterLayout()
          if (generation !== deviceChangeGeneration) return false
          const previous = findDeviceProfile(useApp.getState().deviceProfiles, previousDeviceId)
          webview.setUserAgent(previous.userAgents[useApp.getState().lang])
          await invoke('guest:setDevice', {
            webContentsId,
            deviceId: previous.device.id,
            viewport: resolveDeviceViewport(previous),
            reload: true
          })
        } catch (rollbackError) {
          console.warn('could not restore previous device', rollbackError)
          void webview.loadURL('about:blank').catch(() => undefined)
        }
        return false
      }
      // did-navigate already reset the previous document before the new page's JSAPI calls.
      return generation === deviceChangeGeneration
    } catch (err) {
      if (generation === deviceChangeGeneration) {
        const app = useApp.getState()
        app.showToast(translate(app.lang, 'toolbar.deviceFailed'))
      }
      console.warn('device change failed before reaching the emulator', err)
      if (!appliedByMain) {
        failDeviceCommand(
          deviceId,
          requestId,
          err instanceof Error ? err.message : 'device change failed'
        )
      }
      return false
    } finally {
      if (blankId !== null)
        await invoke(
          'guest:deviceSwitch',
          blankId,
          generation,
          appliedByMain ? 'applied' : 'failed'
        ).catch(() => undefined)
      if (activeDeviceChange?.generation === generation) activeDeviceChange = null
    }
  }
}
