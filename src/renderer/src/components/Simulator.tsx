import { resizeKeys } from '@/lib/shortcut-focus'
import { useBacklight, simulateIdle } from '@/jsapi/backlight'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import { translate } from '@shared/i18n'
import { StartPage, PreparingPage } from './StartPage'
import {
  SIM_HOME_INDICATOR_HEIGHT,
  clampPcSize,
  cssViewportFromVisualBox,
  deviceCornerRadius,
  deviceHasIsland,
  findDeviceProfile,
  zoomScale
} from '@shared/devices'
import { attachJsapiHost } from '@/jsapi/host'
import { navigatePolicy } from '@/jsapi/page'
import { invoke, on } from '@/lib/bridge'
import { afterLayout } from '@/lib/layout'
import { blocksWorkspace, useApp, useT } from '@/store/app'
import { NetworkPreparation } from './NetworkPreparation'
import { LoginNotice } from './AccountMenu'
import {
  canFindInPage,
  prepareInitialDock,
  simulatorActions,
  useSimulator
} from '@/store/simulator'
import { guestHashMode, isPreviewableUrl } from '@shared/url'
import { PageRecovery, type PageProblem } from './PageRecovery'
import { PageFindBar } from './PageFindBar'
import { VibrationEdges } from './VibrationFeedback'
import { DeviceControls } from './DeviceControls'
import { JsapiOverlays } from './JsapiOverlays'
import { NavBar } from './NavBar'
import { StatusBar } from './StatusBar'
import { BackgroundIcon, NetworkIcon } from './icons'

/** Any truthy value works: main replaces it with the real guest preload in `will-attach-webview`. */
const PRELOAD_PLACEHOLDER = 'file:///larto-guest-preload.cjs'

export function Simulator({
  columnWidth,
  zoom,
  focusUrl
}: {
  columnWidth?: number
  zoom: number
  focusUrl: () => void
}) {
  const partition = useApp((s) => s.info!.guestPartition)
  const settings = useApp((s) => s.settings)
  const hasModal = useApp(blocksWorkspace)
  const lang = useApp((s) => s.lang)
  const setSetting = useApp((s) => s.setSetting)
  const toast = useApp((s) => s.toast)
  const t = useT()
  const profiles = useApp((s) => s.deviceProfiles)
  const { device, userAgents } = findDeviceProfile(profiles, settings.deviceId)
  const display = useSimulator((s) => (s.display?.deviceId === device.id ? s.display : null))
  const visibility = useSimulator((s) => s.visibility)
  const firstRequest = useSimulator((s) => s.firstRequest)
  const landscape = !!display?.landscape
  const screen = display ?? device
  const hideStatus =
    landscape && device.platform === 'ios' && !(device.baseId ?? device.id).startsWith('ipad')
  const ua = userAgents[lang]
  const webviewRef = useRef<WebviewTag>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const isPc = device.platform === 'pc'
  const light = useBacklight()
  const gains = useApp((s) => s.backlight.gains)
  const closed = useSimulator((s) => s.closed)
  const loading = useSimulator((s) => s.loading)
  const activeLight = !isPc && light.enabled && !closed && !!visibility
  const sleeping = activeLight && light.idle === 'sleeping'
  const request = useSimulator((s) => s.findRequest)
  const findable = useSimulator(canFindInPage) && !sleeping && !hasModal
  const finding = findable && request && request.documentId === visibility?.documentId
  useEffect(() => {
    if (request && !finding && useSimulator.getState().findRequest === request)
      useSimulator.setState({ findRequest: null })
  }, [request, finding])
  const filter = activeLight
    ? `brightness(${gains[Math.round(light.value * 100)]! / 1000})`
    : undefined
  const pcFixed = isPc ? settings.pcViewport : null
  const [livePc, setLivePc] = useState({ width: device.width, height: device.height })
  // `fit` is distinct from no draft: it lets the frame lay out responsively before the persisted
  // fixed size is cleared, so we can apply the measured viewport before committing the setting.
  const [pcDraft, setPcDraft] = useState<{ width: number; height: number } | 'fit' | null>(null)
  // Fixed PC frames are normally centred. During a corner drag, hold the current left edge in
  // place so the bottom-right handle tracks the pointer 1:1 instead of moving only half as far.
  const [pcDragLeft, setPcDragLeft] = useState<number | null>(null)
  const pcPreviewQueue = useRef<{
    deviceId: string
    size: { width: number; height: number }
  } | null>(null)
  const pcPreviewRun = useRef<Promise<void> | null>(null)
  const pcResizeGeneration = useRef(0)
  const lastPcSize = useRef<{ width: number; height: number } | null>(null)
  const attachIssue = useSimulator((s) => s.attachIssue)
  const [loadError, setLoadError] = useState<PageProblem | null>(null)
  // The bootstrap document stays in place until the first real navigation.
  // An explicit about:blank later in the session is not a request for the start page.
  const [startedLocally, setStartedLocally] = useState(false)
  const preparing = useSimulator((s) => s.webContentsId === null && !s.attachIssue)
  const showStart = startedLocally && !firstRequest && !loadError && !closed && !attachIssue
  const [attachRetry, setAttachRetry] = useState(0)
  useEffect(() => {
    if (attachIssue !== 'proxy') return
    let revision = 0
    const check = () => {
      const current = ++revision
      void invoke('proxy:inspect', 'status')
        .then((report) => {
          if (report?.ready && revision === current) setAttachRetry((n) => n + 1)
        })
        .catch(() => undefined)
    }
    // Subscribe first so even a recovery during the failed attach is observed.
    const off = on('proxy:changing', check)
    check()
    return () => {
      revision++
      off()
    }
  }, [attachIssue])
  // The `useragent` attribute is only read before the first navigation; later changes (language →
  // LarkLocale) have to go through setUserAgent and apply from the next load on.
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv || useSimulator.getState().webContentsId === null) return
    try {
      if (wv.getUserAgent() !== ua) wv.setUserAgent(ua)
    } catch {
      /* not attached yet: the attribute still applies */
    }
  }, [ua])

  // Wire webview events once the element exists.
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv) return
    const sim = useSimulator.getState()
    let attached = false
    let disposed = false
    let retries = 0
    let idRetries = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    sim.patch({ attachIssue: null })
    const stop = (issue: 'proxy' | 'emulation') => {
      // A final about:blank navigation itself fires dom-ready. Only a
      // deliberate retry or a recovered policy can start a new attempt.
      attached = true
      clearTimeout(timer)
      sim.setWebview(null, null)
      sim.patch({ attachIssue: issue, loading: false })
      if (issue === 'emulation') {
        try {
          const url = wv.getURL()
          if (url && url !== 'about:blank') void wv.loadURL('about:blank').catch(() => undefined)
        } catch {
          // An unattached element has no document to clear.
        }
      }
    }
    const retry = (delay: number) => {
      if (retries++ >= 50) return stop('emulation')
      timer = setTimeout(attachGuest, delay)
    }
    setLoadError(null)
    // Hand the guest to main as soon as it exists (`did-attach`, before the first navigation
    // commits) so device emulation and console capture cover the very first page load too.
    // `dom-ready` stays as a fallback for Electron versions where `did-attach` fires early.
    const attachGuest = () => {
      if (attached) return
      clearTimeout(timer)
      let id: number
      try {
        id = wv.getWebContentsId()
      } catch {
        // `did-attach` is dispatched by main as a plain message and can reach the element before
        // the reply to its own create-and-attach call, i.e. before it knows its guest id. Retry
        // on the next turn; `dom-ready` (hundreds of ms later) stays the last-resort fallback.
        if (idRetries++ < 50) timer = setTimeout(attachGuest, 10)
        else sim.patch({ attachIssue: 'emulation' }) // still accept a late did-attach
        return
      }
      attached = true
      if (idRetries > 50) sim.patch({ attachIssue: null })
      // Keep the real page behind an about:blank barrier until main confirms every CDP
      // emulation command. This prevents zero-delay pages from observing desktop/touch defaults.
      void (async () => {
        const result = await invoke('guest:attach', id)
        if (disposed) return
        if (result === 'proxy-unavailable') {
          stop('proxy')
          const link = await invoke('guest:startupLink')
          if (!disposed) simulatorActions.queueAddress(link)
          return
        }
        let launchSettings = useApp.getState().settings
        const layoutKey = (s: typeof launchSettings) =>
          JSON.stringify([
            s.deviceId,
            s.customDevices.find((d) => d.id === s.deviceId),
            s.pcViewport,
            s.language,
            s.showDevTools,
            s.showDevTools && useApp.getState().debugTab === 'devtools'
          ])
        let configured = false
        for (let attempt = 0; attempt < 10 && !disposed; attempt++) {
          const before = useApp.getState().settings
          const beforeKey = layoutKey(before)
          // A second emulation session can clear CSS env() during the first commit.
          // Recheck both device and dock after waiting on about:blank.
          if (
            before.showDevTools &&
            useApp.getState().debugTab === 'devtools' &&
            findDeviceProfile(useApp.getState().deviceProfiles, before.deviceId).device
              .homeIndicator
          )
            await prepareInitialDock(id)
          // Wait for the matching React layout and user-agent effect. If the user chooses another
          // device while the guest is attaching, loop and configure only the newest stable state.
          await afterLayout()
          const currentSettings = useApp.getState().settings
          if (disposed) return
          const currentKey = layoutKey(currentSettings)
          if (currentKey !== beforeKey) continue
          const profile = findDeviceProfile(
            useApp.getState().deviceProfiles,
            currentSettings.deviceId
          )
          const current = profile.device
          wv.setUserAgent(profile.userAgents[useApp.getState().lang])
          let initialViewport =
            current.platform === 'pc' && currentSettings.pcViewport
              ? currentSettings.pcViewport
              : profile.viewport
          if (current.platform === 'pc' && !currentSettings.pcViewport) {
            // Adaptive PC fills its rendered box, which is often much smaller than the preset's
            // nominal 900×866. Measure it before allowing the real page's first script to run.
            const rect = boxRef.current?.getBoundingClientRect()
            if (rect && rect.width >= 50 && rect.height >= 50) {
              initialViewport = cssViewportFromVisualBox(rect, currentSettings.zoom)
            }
          }
          await invoke('guest:setDevice', {
            webContentsId: id,
            deviceId: current.id,
            viewport: initialViewport
          })
          // Resolve the destination before opening any page. Recheck the
          // layout afterwards in case the device changed during validation.
          if (disposed) return
          await simulatorActions.prepareStartup(id)
          if (disposed) return
          launchSettings = useApp.getState().settings
          const launchKey = layoutKey(launchSettings)
          if (launchKey !== currentKey) continue
          configured = true
          break
        }
        if (!configured) throw new Error('device settings did not settle while attaching guest')
        if (disposed) return
        const target = simulatorActions.takeQueuedAddress(
          launchSettings.reopenLastUrl ? launchSettings.lastUrl : undefined
        )
        sim.setWebview(wv, id)
        // Report MCP ready after this navigation settles so an immediate device reload uses the real page.
        if (target) {
          try {
            await simulatorActions.loadUrlAndWait(target.url, target.history)
          } catch {
            // A network failure has completed the navigation attempt and leaves Chromium's error
            // document usable; it is not a device-emulation attach failure.
          }
        } else {
          setStartedLocally(true)
        }
        if (disposed) return
        await invoke('guest:ready', id)
      })().catch((err) => {
        console.warn('guest attach failed', err)
        if (disposed) return
        attached = false
        retry(20)
      })
    }
    const onDomReady = attachGuest
    const onStart = () => sim.patch({ loading: true })
    const onRequest = (e: Electron.DidStartNavigationEvent) => {
      if (!e.isMainFrame || e.isInPlace) return
      const { url } = useSimulator.getState()
      if (!url || url === 'about:blank') {
        sim.patch({ firstRequest: isPreviewableUrl(e.url) ? e.url : null, loading: true })
      }
    }
    const historyState = () => ({ canGoBack: wv.canGoBack(), canGoForward: wv.canGoForward() })
    const onStop = () => sim.patch({ loading: false, ...historyState() })
    let navigation = 0
    const onNavigate = (e: Electron.DidNavigateEvent) => {
      if (e.url !== 'about:blank') setStartedLocally(false)
      setLoadError(null)
      // Decide retention at commit, using the final URL after redirects.
      sim.resetPage(e.url)
      useSimulator.setState((s) => ({ pagePolicy: navigatePolicy(s.pagePolicy, e.url) }))
      sim.patch({ url: e.url, firstRequest: null, ...historyState() })
      handlePageMode(e.url)
    }
    const onNavigateInPage = (e: Electron.DidNavigateInPageEvent) => {
      if (useSimulator.getState().closed) return
      if (!e.isMainFrame) return
      if (e.url !== 'about:blank') setStartedLocally(false)
      if (e.url !== useSimulator.getState().url) simulatorActions.dismissLeavePrompt()
      useSimulator.setState((s) => ({ pagePolicy: navigatePolicy(s.pagePolicy, e.url, true) }))
      sim.patch({ url: e.url, firstRequest: null, ...historyState() })
      handlePageMode(e.url)
    }
    const handlePageMode = (url: string) => {
      const current = ++navigation
      const notify = (message: string) => {
        if (!disposed && navigation === current) useApp.getState().showToast(message)
      }
      // Official page-driven protocol (official tool reference §3): the page can hand
      // its own passport identity to the tool (`#mode=account`) or request the debug identity
      // mode (`#mode=debug`).
      const mode = guestHashMode(url)
      if (mode === 'account')
        void invoke('account:adoptGuestSession')
          .then((state) => {
            if (state.status === 'signedIn' && !state.cookieSyncFailed)
              notify(t('guest.hashAccountAdopted'))
          })
          .catch(() => notify(t('guest.hashAdoptFailed')))
      else if (mode === 'debug')
        void invoke('guest:enableDebugIdentity')
          .then(() => notify(t('guest.hashDebugEnabled')))
          .catch(() => notify(t('guest.hashDebugFailed')))
    }
    const onTitle = (e: Electron.PageTitleUpdatedEvent) => {
      if (useSimulator.getState().closed) return
      sim.patch({ title: e.title })
      // Official container: document.title changes drive the navigation bar title — last writer
      // wins on the same channel as biz.navigation.setTitle (official tool reference §4.3).
      sim.setNavBar({ title: e.title })
    }
    const onFail = (e: Electron.DidFailLoadEvent) => {
      if (!e.isMainFrame || e.errorCode === -3) return
      // Chromium commits a network error page without did-navigate. Only show
      // the failed address while that document is still the active one.
      const url = wv.getURL()
      if (!/^https?:/i.test(url) || url.split('#')[0] !== e.validatedURL.split('#')[0]) return
      navigation++
      sim.resetPage()
      setStartedLocally(false)
      sim.patch({ url, firstRequest: null, title: '', ...historyState() })
      const code =
        /^(?:net::)?(ERR_[A-Z0-9_]+)$/.exec(e.errorDescription)?.[1] ?? String(e.errorCode)
      setLoadError({ kind: 'network', origin: new URL(url).origin, code })
    }
    const onGone = (event: Electron.RenderProcessGoneEvent) => {
      navigation++
      sim.resetPage()
      sim.patch({ loading: false })
      setLoadError({ kind: 'gone', memory: event.details?.reason === 'oom' })
    }
    wv.addEventListener('did-attach', attachGuest)
    wv.addEventListener('dom-ready', onDomReady)
    wv.addEventListener('did-start-loading', onStart)
    wv.addEventListener('did-start-navigation', onRequest)
    wv.addEventListener('render-process-gone', onGone)
    wv.addEventListener('did-stop-loading', onStop)
    wv.addEventListener('did-navigate', onNavigate)
    wv.addEventListener('did-navigate-in-page', onNavigateInPage)
    wv.addEventListener('page-title-updated', onTitle)
    wv.addEventListener('did-fail-load', onFail)
    const detachJsapi = attachJsapiHost(wv)
    const offWaiting = on('guest:navigationWaiting', simulatorActions.observeWaiting)
    const offHistoryError = on('settings:historyFailed', () => {
      const app = useApp.getState()
      app.showToast(translate(app.lang, 'toolbar.historyFailed'))
    })
    const offDisplay = on('guest:display', (display) => useSimulator.setState({ display }))
    const offPreparation = on('network:preparation', ({ id, request, stage }) => {
      const state = useSimulator.getState()
      if (
        state.webContentsId !== id ||
        !state.changingNetwork ||
        state.changingNetwork === 'normal'
      )
        return
      if (stage === 'waiting') useSimulator.setState({ networkWaiting: request })
      else if (state.networkWaiting === request)
        useSimulator.setState({
          networkWaiting: null,
          ...(stage === 'cancelled' && { changingNetwork: null })
        })
    })
    const offSockets = on('sockets:recording', (recordingSockets) =>
      useSimulator.setState({ recordingSockets })
    )
    const offNetwork = on('network:changed', ({ id, profile, custom, needsReset, applying }) => {
      const state = useSimulator.getState()
      if (state.webContentsId !== id) return
      // Synchronous queries from Chromium online/offline handlers need the
      // early traffic profile. Publish events only after both writes succeed.
      // If rollback also failed, keep the last confirmed state for the SDK.
      useSimulator.setState({
        networkProfile: needsReset && !applying ? state.networkApplied : profile,
        networkLimits: needsReset && !applying ? state.appliedLimits : (custom ?? null),
        networkNeedsReset: !!needsReset,
        ...(!applying &&
          !needsReset && {
            networkApplied: profile,
            appliedLimits: custom ?? null,
            ...(custom && { lastLimits: custom })
          })
      })
    })
    // React drops a boolean allowpopups attribute on <webview>. Set the property
    // before the first src so Chromium forwards targets to main's deny handler.
    if (!wv.hasAttribute('src')) {
      wv.allowpopups = true
      wv.src = 'about:blank'
    }
    // A retry can reuse an already attached guest.
    attachGuest()
    return () => {
      disposed = true
      attached = true // stop pending retries
      clearTimeout(timer)
      detachJsapi()
      offWaiting()
      offHistoryError()
      offDisplay()
      offPreparation()
      offSockets()
      offNetwork()
      wv.removeEventListener('did-attach', attachGuest)
      wv.removeEventListener('dom-ready', onDomReady)
      wv.removeEventListener('did-start-loading', onStart)
      wv.removeEventListener('did-start-navigation', onRequest)
      wv.removeEventListener('render-process-gone', onGone)
      wv.removeEventListener('did-stop-loading', onStop)
      wv.removeEventListener('did-navigate', onNavigate)
      wv.removeEventListener('did-navigate-in-page', onNavigateInPage)
      wv.removeEventListener('page-title-updated', onTitle)
      wv.removeEventListener('did-fail-load', onFail)
      sim.setWebview(null, null)
    }
  }, [attachRetry])

  /**
   * Background emulation updates are single-flight with a latest-value queue. A raw
   * ResizeObserver (and especially pointermove) can otherwise start several CDP rounds whose
   * promises complete out of order, leaving the guest at an older size.
   */
  const drainPcPreviews = useCallback((): Promise<void> => {
    if (pcPreviewRun.current) return pcPreviewRun.current
    const run = (async () => {
      while (pcPreviewQueue.current) {
        const next = pcPreviewQueue.current
        pcPreviewQueue.current = null
        const latest = useApp.getState().settings
        const id = useSimulator.getState().webContentsId
        if (id === null || latest.deviceId !== next.deviceId) continue
        await invoke('guest:setDevice', {
          webContentsId: id,
          deviceId: next.deviceId,
          viewport: next.size,
          background: true
        })
      }
    })()
      .catch((err) => console.warn('PC resize preview failed', err))
      .finally(() => {
        pcPreviewRun.current = null
        // A pointer event may have queued one last value while the previous run was settling.
        if (pcPreviewQueue.current) void drainPcPreviews()
      })
    pcPreviewRun.current = run
    return run
  }, [])

  const queuePcEmulation = useCallback(
    (size: { width: number; height: number }) => {
      if (!isPc || useApp.getState().settings.deviceId !== device.id) return
      pcPreviewQueue.current = { deviceId: device.id, size }
      void drainPcPreviews()
    },
    [device.id, isPc, drainPcPreviews]
  )

  const previewPcViewport = useCallback(
    (size: { width: number; height: number }) => {
      lastPcSize.current = null
      setPcDraft(size)
      queuePcEmulation(size)
    },
    [queuePcEmulation]
  )

  const commitPcViewport = useCallback(
    async (next: { width: number; height: number } | null) => {
      const generation = ++pcResizeGeneration.current
      const previous = useApp.getState().settings.pcViewport
      pcPreviewQueue.current = null
      const running = pcPreviewRun.current
      if (running) await running
      if (generation !== pcResizeGeneration.current) return

      let viewport = next
      lastPcSize.current = null
      setPcDraft(next ?? 'fit')
      if (!viewport) {
        // Return to the responsive PC frame first, then measure the actual laid-out viewport.
        await afterLayout()
        const rect = boxRef.current?.getBoundingClientRect()
        if (generation !== pcResizeGeneration.current) return
        viewport = rect
          ? cssViewportFromVisualBox(rect, useApp.getState().settings.zoom)
          : { width: device.width, height: device.height }
      }

      try {
        const id = useSimulator.getState().webContentsId
        if (id !== null) {
          await invoke('guest:setDevice', {
            webContentsId: id,
            deviceId: device.id,
            viewport
          })
        }
        if (generation !== pcResizeGeneration.current) return
        await setSetting('pcViewport', next)
        if (generation !== pcResizeGeneration.current) return
        if (!next) {
          lastPcSize.current = viewport
          setLivePc(viewport)
        }
        setPcDraft(null)
      } catch (err) {
        if (generation !== pcResizeGeneration.current) return
        setPcDraft(null)
        const id = useSimulator.getState().webContentsId
        if (id !== null && previous) {
          void invoke('guest:setDevice', {
            webContentsId: id,
            deviceId: device.id,
            viewport: previous
          }).catch(() => undefined)
        }
        useApp.getState().showToast(t('toolbar.deviceFailed'))
        console.warn('PC viewport emulation failed', err)
      }
    },
    [device.height, device.id, device.width, setSetting, t]
  )

  const cancelPcResize = useCallback(() => {
    ++pcResizeGeneration.current
    pcPreviewQueue.current = null
    setPcDraft(null)
    const previous = useApp.getState().settings.pcViewport
    const id = useSimulator.getState().webContentsId
    if (id !== null && previous) {
      void Promise.resolve(pcPreviewRun.current)
        .then(() => {
          if (useApp.getState().settings.deviceId !== device.id) return
          return invoke('guest:setDevice', {
            webContentsId: id,
            deviceId: device.id,
            viewport: previous
          })
        })
        .catch((err) => console.warn('could not restore PC size after cancelling resize', err))
    }
  }, [device.id])

  useEffect(() => {
    // Device switches interrupt a pointer session; late background work is ignored by main's
    // device guard and must not keep a stale draft visible in the next preset.
    ++pcResizeGeneration.current
    pcPreviewQueue.current = null
    lastPcSize.current = null
    setPcDraft(null)
    setPcDragLeft(null)
  }, [device.id])

  // Official PC gadget is `calc(100% - 40px)`: fill the column and let CDP use the element size.
  // A stored `pcViewport` pins a CSS size; pointer dragging previews locally and persists once.
  useEffect(() => {
    if (!isPc || pcFixed || pcDraft) return
    const el = boxRef.current
    if (!el) return
    const report = () => {
      const latest = useApp.getState().settings
      // A ResizeObserver callback already queued for the PC layout can run after a device switch.
      // Do not let that stale callback overwrite the newly selected device's CDP metrics.
      if (latest.deviceId !== device.id || latest.pcViewport) return
      const id = useSimulator.getState().webContentsId
      if (id === null) return
      const r = el.getBoundingClientRect()
      const { width, height } = cssViewportFromVisualBox(r, latest.zoom)
      if (width < 50 || height < 50) return
      const prev = lastPcSize.current
      if (prev && prev.width === width && prev.height === height) return
      lastPcSize.current = { width, height }
      setLivePc({ width, height })
      queuePcEmulation({ width, height })
    }
    const ro = new ResizeObserver(report)
    ro.observe(el)
    report()
    return () => ro.disconnect()
  }, [isPc, pcFixed, pcDraft, device.id, zoom, queuePcEmulation])

  // Measure the space without the current scrollbars. This is a one-shot
  // command, independent of the webview viewport and future window resizes.
  const fitDevice = () => {
    const canvas = boxRef.current?.parentElement
    if (!canvas) return
    const style = getComputedStyle(canvas)
    const rect = canvas.getBoundingClientRect()
    const width = Math.floor(
      rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    )
    const height = Math.floor(
      rect.height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
    )
    void invoke('devices:fitZoom', { deviceId: device.id, width, height }).catch(() =>
      useApp.getState().showToast(t('toolbar.autoFitFailed'))
    )
  }

  // Visual scale only: CDP / innerWidth stay at the CSS viewport (mobile and PC).
  const scale = zoomScale(zoom)
  const shownPc = isPc ? (pcDraft === 'fit' ? null : (pcDraft ?? pcFixed)) : null
  const displayedPc = pcDraft && pcDraft !== 'fit' ? pcDraft : (pcFixed ?? livePc)
  // The frame keeps its CSS-pixel size and is scaled visually; the box around it takes the
  // scaled size so centring and scrolling work on the visible footprint.
  const boxStyle = isPc
    ? shownPc
      ? {
          width: shownPc.width * scale,
          height: shownPc.height * scale,
          ...(pcDragLeft === null ? {} : { marginLeft: pcDragLeft, marginRight: 'auto' })
        }
      : scale === 1
        ? undefined
        : {
            width: `calc((100% - 40px) * ${scale})`,
            height: `calc((100% - 4px) * ${scale})`
          }
    : { width: screen.width * scale, height: screen.height * scale }
  const radius = deviceCornerRadius(device)
  const frameStyle = isPc
    ? shownPc
      ? {
          width: shownPc.width,
          height: shownPc.height,
          transform: `scale(${scale})`,
          borderRadius: radius
        }
      : {
          width: scale === 1 ? '100%' : `calc(100% / ${scale})`,
          height: scale === 1 ? '100%' : `calc(100% / ${scale})`,
          ...(scale === 1 ? {} : { transform: `scale(${scale})` }),
          borderRadius: radius
        }
    : {
        width: screen.width,
        height: screen.height,
        ['--screen-side' as string]: `${display?.sideInset ?? 0}px`,
        ['--screen-bottom' as string]: `${device.homeIndicator ? SIM_HOME_INDICATOR_HEIGHT : 0}px`,
        ['--shell-page-zoom' as string]: 1 / Math.min(scale, 1),
        transform: `scale(${scale})`,
        borderRadius: radius
      }

  return (
    <div
      id="simulator-column"
      className="simulatorColumn"
      style={columnWidth === undefined ? { flex: 1 } : { width: columnWidth, flex: 'none' }}
    >
      {/* Simulator-scoped chrome (official 28px simulator toolbar): device/zoom only act on
          the guest, so they live next to it instead of the global command bar. */}
      <div className="simulatorBar">
        {finding && webviewRef.current ? (
          <PageFindBar key={request.documentId} view={webviewRef.current} request={request} />
        ) : (
          <>
            <DeviceControls onFit={fitDevice} zoom={zoom} />
            {isPc && !showStart && !preparing && <NavBar compact />}
          </>
        )}
      </div>
      <div
        className="simulatorContent"
        data-auto-fit={(settings.autoFit && !isPc) || undefined}
        inert={!!visibility?.hidden || hasModal}
      >
        <div
          ref={boxRef}
          inert={!!attachIssue}
          className={`gadgetBox ${isPc ? `pc ${shownPc ? 'fixed' : 'fit'}` : ''}`}
          style={boxStyle}
        >
          <div
            className={`gadget ${isPc ? 'pc' : landscape ? 'landscape' : ''}`}
            style={frameStyle}
          >
            {!isPc && !hideStatus && <StatusBar device={device} />}
            {landscape && device.notch && (
              <span
                aria-hidden
                className={`sideNotch ${deviceHasIsland(device) ? 'island' : ''} ${display?.angle === 270 ? 'reverse' : ''}`}
              />
            )}
            {!isPc &&
              (showStart || preparing ? (
                <div className="navigator startNav">Larto</div>
              ) : (
                <NavBar />
              ))}
            <div className="webviewContainer">
              <webview
                ref={webviewRef}
                style={{ filter }}
                inert={closed || sleeping || showStart || preparing}
                partition={partition}
                preload={PRELOAD_PLACEHOLDER}
                useragent={ua}
              />
              {preparing ? (
                <PreparingPage focusUrl={focusUrl} />
              ) : (
                showStart && <StartPage focusUrl={focusUrl} />
              )}
              {!attachIssue && (loadError || firstRequest) && (
                <PageRecovery
                  focusUrl={focusUrl}
                  problem={loadError}
                  firstRequest={firstRequest}
                  loading={loading}
                />
              )}
              {sleeping && (
                <button type="button" className="screenWake" onClick={simulateIdle}>
                  {t('light.tap')}
                </button>
              )}
              <JsapiOverlays pc={isPc} sleeping={sleeping} focusUrl={focusUrl} />
            </div>
            {device.homeIndicator && (
              <div className="homeIndicator" style={{ height: SIM_HOME_INDICATOR_HEIGHT }}>
                <span />
              </div>
            )}
          </div>
          {!isPc && <VibrationEdges />}
          {isPc && (
            <PcResizeHandle
              size={displayedPc}
              scale={scale}
              onPreview={previewPcViewport}
              onCommit={(size) => void commitPcViewport(size)}
              onCancel={cancelPcResize}
              onActiveChange={(active) => {
                setPcDragLeft(active ? (boxRef.current?.offsetLeft ?? 0) : null)
              }}
            />
          )}
        </div>
      </div>
      {attachIssue && (
        <div className="guestAttachError" data-issue={attachIssue} role="alert" inert={hasModal}>
          {attachIssue === 'proxy' && <NetworkIcon aria-hidden />}

          <strong>
            {t(attachIssue === 'proxy' ? 'simulator.proxyFailed' : 'simulator.attachFailed')}
          </strong>
          <span>
            {t(
              attachIssue === 'proxy' ? 'simulator.proxyFailedHint' : 'simulator.attachFailedHint'
            )}
          </span>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              if (attachIssue === 'proxy') useApp.getState().openModal('settings', 'network')
              else setAttachRetry((value) => value + 1)
            }}
          >
            {t(attachIssue === 'proxy' ? 'simulator.networkSettings' : 'simulator.retry')}
          </button>
        </div>
      )}
      {visibility?.hidden && <BackgroundCover pending={visibility.pending} />}
      {isPc && (
        <div className="pcChrome">
          <span className="fitMode">{t(shownPc ? 'toolbar.pcFixed' : 'toolbar.pcFit')}</span>
          <PcSizeFields
            fallback={displayedPc}
            fixed={!!pcFixed}
            onCommit={(size) => void commitPcViewport(size)}
            onFit={() => void commitPcViewport(null)}
          />
        </div>
      )}
      {!hasModal && <NetworkPreparation />}
      {!hasModal && <LoginNotice />}
      {/* Lives in the simulator column: the DevTools native view would cover a window-centred toast. */}
      {toast && (
        <div className="appToast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  )
}

function BackgroundCover({ pending }: { pending: boolean }) {
  const t = useT()
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const timer = setInterval(
      () => setSeconds(Math.floor((performance.now() - start) / 1000)),
      1000
    )
    return () => clearInterval(timer)
  }, [])
  return (
    <div className="guestBackground">
      <BackgroundIcon aria-hidden />
      <strong role="status">{t('simulator.hidden')}</strong>
      <time dateTime={`PT${seconds}S`}>
        {String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}
      </time>
      <code>document.visibilityState === "hidden"</code>
      <p>{t('simulator.backgroundHint')}</p>
      <button
        autoFocus
        type="button"
        className="btn primary"
        disabled={pending}
        onClick={simulatorActions.toggleVisibility}
      >
        {t('simulator.foreground')}
      </button>
    </div>
  )
}

interface PcViewport {
  width: number
  height: number
}

function PcResizeHandle({
  size,
  scale,
  onPreview,
  onCommit,
  onCancel,
  onActiveChange
}: {
  size: PcViewport
  scale: number
  onPreview: (size: PcViewport) => void
  onCommit: (size: PcViewport) => void
  onCancel: () => void
  onActiveChange: (active: boolean) => void
}) {
  const t = useT()
  const drag = useRef<{
    pointerId: number
    x: number
    y: number
    start: PcViewport
    latest: PcViewport
  } | null>(null)
  const [active, setActive] = useState(false)

  const moved = (width: number, height: number): PcViewport => ({
    width: clampPcSize(width, size.width),
    height: clampPcSize(height, size.height)
  })
  const finish = (commit: boolean) => {
    const current = drag.current
    drag.current = null
    setActive(false)
    onActiveChange(false)
    document.body.classList.remove('pc-resizing')
    if (!current) return
    if (
      commit &&
      (current.start.width !== current.latest.width ||
        current.start.height !== current.latest.height)
    )
      onCommit(current.latest)
    else onCancel()
  }

  useEffect(
    () => () => {
      document.body.classList.remove('pc-resizing')
    },
    []
  )

  return (
    <button
      type="button"
      ref={resizeKeys}
      className={`pcResizeHandle ${active ? 'active' : ''}`}
      title={t('toolbar.pcResize')}
      aria-label={`${t('toolbar.pcResize')}: ${size.width} × ${size.height}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          start: size,
          latest: size
        }
        setActive(true)
        onActiveChange(true)
        document.body.classList.add('pc-resizing')
      }}
      onPointerMove={(event) => {
        const current = drag.current
        if (!current || current.pointerId !== event.pointerId) return
        const next = moved(
          current.start.width + (event.clientX - current.x) / scale,
          current.start.height + (event.clientY - current.y) / scale
        )
        current.latest = next
        onPreview(next)
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId)
        finish(true)
      }}
      onPointerCancel={() => finish(false)}
      onLostPointerCapture={() => {
        if (drag.current) finish(false)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          const current = drag.current
          if (current && event.currentTarget.hasPointerCapture(current.pointerId))
            event.currentTarget.releasePointerCapture(current.pointerId)
          if (current) finish(false)
          else onCancel()
          return
        }
        const step = event.altKey ? 1 : event.shiftKey ? 50 : 10
        let next: PcViewport | null = null
        if (event.key === 'ArrowLeft') next = moved(size.width - step, size.height)
        if (event.key === 'ArrowRight') next = moved(size.width + step, size.height)
        if (event.key === 'ArrowUp') next = moved(size.width, size.height - step)
        if (event.key === 'ArrowDown') next = moved(size.width, size.height + step)
        if (!next) return
        event.preventDefault()
        onCommit(next)
      }}
    >
      <span aria-hidden />
      {active && (
        <output className="pcResizeValue" aria-live="polite">
          {size.width} × {size.height}
        </output>
      )}
    </button>
  )
}

function PcSizeFields({
  fallback,
  fixed,
  onCommit,
  onFit
}: {
  fallback: PcViewport
  fixed: boolean
  onCommit: (size: PcViewport) => void
  onFit: () => void
}) {
  const t = useT()
  const shown = fallback
  const [w, setW] = useState(String(shown.width))
  const [h, setH] = useState(String(shown.height))

  useEffect(() => {
    setW(String(shown.width))
    setH(String(shown.height))
  }, [shown.width, shown.height])

  const commit = (nextW: string, nextH: string) => {
    if (!nextW.trim() || !nextH.trim() || Number(nextW) <= 0 || Number(nextH) <= 0) {
      setW(String(shown.width))
      setH(String(shown.height))
      return
    }
    if (Number(nextW) === shown.width && Number(nextH) === shown.height) return
    const width = clampPcSize(Number(nextW), shown.width)
    const height = clampPcSize(Number(nextH), shown.height)
    setW(String(width))
    setH(String(height))
    if (width !== shown.width || height !== shown.height) onCommit({ width, height })
  }

  return (
    <>
      <div className="pcSize">
        <input
          type="number"
          inputMode="numeric"
          min={320}
          max={2560}
          aria-label={t('toolbar.pcWidth')}
          value={w}
          onChange={(e) => setW(e.target.value)}
          onBlur={() => commit(w, h)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          }}
        />
        <span>×</span>
        <input
          type="number"
          inputMode="numeric"
          min={320}
          max={2560}
          aria-label={t('toolbar.pcHeight')}
          value={h}
          onChange={(e) => setH(e.target.value)}
          onBlur={() => commit(w, h)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          }}
        />
      </div>
      {fixed && (
        <button type="button" className="tbtn" onClick={onFit}>
          {t('toolbar.pcFit')}
        </button>
      )}
    </>
  )
}
