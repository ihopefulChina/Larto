/**
 * Shell-side JSAPI host. Receives invocations from the guest preload (via the
 * <webview> `ipc-message` event), answers UI-type APIs with simulator overlays,
 * forwards network/system APIs to main, and serves fixed mocks for the rest.
 */
import type { WebviewTag } from 'electron'
import {
  JSAPI_CHANNEL,
  mockSnapshotForPage,
  JSAPI_ERROR,
  JSAPI_FILE_METHODS,
  inactiveFileResult,
  JSAPI_LOCATION_UPDATES,
  NETWORK_LISTENERS,
  JSAPI_LOCATION_METHODS,
  JSAPI_NETWORK_METHODS,
  PAGE_NOTICES,
  jsapiFail,
  okMsg,
  type GuestToHost,
  type HostToGuest,
  type JsapiInvoke
} from '@shared/jsapi'
import { requiresRealAuth } from '@shared/mock-rules'
import { isScanMethod, scanOptions } from '@shared/scan'
import { connectedWifi, JSAPI_MOCKS } from '@shared/jsapi-mocks'
import { locationPayload, locationUnavailable } from '@shared/location'
import { imageHeaders, imageUrl } from '@shared/image-preview'
import { translate } from '@shared/i18n'
import { invoke, on } from '@/lib/bridge'
import { BACKLIGHT_METHODS } from '@shared/backlight'
import {
  ORIENTATION_METHODS,
  readSdkDirection,
  supportsOrientationLock,
  type Display
} from '@shared/orientation'
import { useBacklight, screenCall, resetBacklight, endScreenPage } from './backlight'
import { COMPASS_METHODS } from '@shared/compass'
import { accelerometerCommand } from '@shared/accelerometer'
import { createAccelerometer, useAccelerometer } from './accelerometer'
import { createCompass, useCompass } from './compass'
import { createLocationUpdates } from './location-updates'
import { locationUpdatesEnabled, useApp } from '@/store/app'
import { cancelScan, simulatorActions, useSimulator, type NavItem } from '@/store/simulator'
import { createJsapiDocumentGuard } from './document'
import { DEFAULT_NAV, navigationPatch } from './navigation'
import { accessAtCall } from '@shared/jsapi-access'
import { contactAtCall } from '@shared/jsapi-contact'
import { JsapiLogWriter } from './log'
import { jsapiTrace, type TraceDetails } from './trace'
import type { JsapiBackendResponse } from '@shared/ipc'
import { fitsLabel, readLeaveConfirm, readPageNotice } from './page'
import { clearVibration, describeVibration, showVibration, vibrationVisibility } from './vibration'
import { toastPlan } from '@shared/feedback'
import { findDeviceProfile } from '@shared/devices'
import { planExit, type ExitRequest, type ExitTrigger } from '@shared/page-exit'

type Result = JsapiBackendResponse & TraceDetails
const ok = (method: string, data: Record<string, unknown> = {}): Result => ({
  ok: true,
  data: { errMsg: okMsg(method), ...data }
})
const fail = (method: string, code: number, message: string): Result => ({
  ok: false,
  data: jsapiFail(method, code, message)
})

function sendToGuest(webview: WebviewTag, msg: HostToGuest): void {
  // Electron acknowledges the send. The SDK does not acknowledge handling.
  const generation = jsapiTrace.generation
  const observe = (sent: boolean) => {
    if (
      !('name' in msg) ||
      msg.name === 'setSessionExpired' ||
      jsapiTrace.generation !== generation
    )
      return
    const current = useSimulator.getState()
    if (
      current.closed ||
      current.webview !== webview ||
      current.visibility?.documentId !== msg.documentId
    )
      return
    jsapiTrace.event(msg.name, sent, msg.kind === 'event' ? msg.data.index : undefined)
  }
  const failed = (err: unknown) => {
    observe(false)
    console.warn('[jsapi] send failed', err)
  }
  try {
    const sent = webview.send(JSAPI_CHANNEL, msg)
    if ('name' in msg && msg.name !== 'setSessionExpired')
      void sent.then(() => observe(true), failed)
    else void sent.catch(failed)
  } catch (err) {
    failed(err)
  }
}

export function emitGuestEvent(
  name:
    | 'onLeftNavigationBarClick'
    | 'onRightNavigationBarClick'
    | 'onMenuItemClick'
    | 'onLeaveConfirmCancel',
  data: Record<string, unknown> = {}
): void {
  const { webview, visibility, closed } = useSimulator.getState()
  if (webview && visibility && !closed)
    sendToGuest(webview, { kind: 'event', name, data, documentId: visibility.documentId })
}

/** Official M→R `setSessionExpired`: lets the page react to a dead passport session. */
function emitSessionExpired(): void {
  const { webview } = useSimulator.getState()
  if (webview) sendToGuest(webview, { kind: 'event', name: 'setSessionExpired', data: {} })
}

const documents = createJsapiDocumentGuard()
let exitAttempt: symbol | null = null

function currentDevice() {
  const { deviceProfiles, settings } = useApp.getState()
  return findDeviceProfile(deviceProfiles, settings.deviceId).device
}
function currentPlatform() {
  return currentDevice().platform
}
function orientationSnapshot({ source, hint, landscape, locked, angle, supportsLock }: Display) {
  return { source, hint, landscape, locked, angle, supportsLock }
}

/** Only simulator user actions use this policy. Browser history and explicit
 * navigateBack/closeWindow calls keep their own semantics. */
export async function requestPageExit(trigger: ExitTrigger): Promise<void> {
  const { webview, pagePolicy, closed, dialogs, imagePreview, url } = useSimulator.getState()
  if (!webview?.isConnected || closed || dialogs.length || imagePreview || exitAttempt) return
  const { tag, page, view, leave } = pagePolicy
  const options: ExitRequest = {
    platform: currentPlatform(),
    trigger,
    canGoBack: webview.canGoBack(),
    tag,
    page,
    view,
    confirmBack: !!leave?.back,
    confirmClose: !!leave?.close
  }
  const attempt = Symbol()
  exitAttempt = attempt
  const active = () => {
    const now = useSimulator.getState()
    return (
      exitAttempt === attempt &&
      now.webview === webview &&
      webview.isConnected &&
      !now.closed &&
      now.url === url &&
      now.pagePolicy.leave === leave &&
      currentPlatform() === options.platform
    )
  }
  try {
    const plan = await invoke('jsapi:exitPlan', options).catch(() => planExit(options))
    if (!active() || plan.action === 'ignore') return
    const now = useSimulator.getState()
    if (now.dialogs.length || now.imagePreview) return
    if (plan.confirm && leave) {
      const response = await dialog({
        type: 'leave',
        title: leave.title,
        message: leave.content,
        buttons: [leave.cancelText || t('common.cancel'), leave.confirmText || t('common.ok')]
      })
      if (!active() || response.cancel) return
      if (response.buttonIndex !== 1) {
        emitGuestEvent('onLeaveConfirmCancel')
        return
      }
    }
    if (plan.action === 'close') simulatorActions.close()
    else simulatorActions.traverseHistory('back')
  } finally {
    if (exitAttempt === attempt) exitAttempt = null
  }
}

// --- geolocation streaming (continued result + periodic pushes) ---

const GEO_STREAM_INTERVAL_MS = 5000
const geoStreams = new Map<number, () => void>()
let geoGeneration = 0

function stopGeoStream(id: number): void {
  geoStreams.get(id)?.()
  geoStreams.delete(id)
}

function stopAllGeoStreams(): void {
  geoGeneration++
  for (const id of [...geoStreams.keys()]) stopGeoStream(id)
}

function cancelGuestJsapi(): void {
  exitAttempt = null
  documents.begin()
  useSimulator.getState().clearOverlays()
  jsapiTrace.navigate()
  stopAllGeoStreams()
}

export function attachJsapiHost(webview: WebviewTag): () => void {
  // Snapshot at invocation, not completion. A slow dialog can return after the
  // user has cleared the log or switched identities. Never delay the page reply.
  let writer = new JsapiLogWriter(invoke('jsapi:logRevision').catch(() => -1))
  const unsubscribeLog = on('jsapi:logCleared', (revision) => {
    writer.retire()
    writer = new JsapiLogWriter(Promise.resolve(revision))
    jsapiTrace.clear()
  })
  let documentId: string | undefined
  const stopNetwork = () => {
    if (useSimulator.getState().networkListening) useSimulator.setState({ networkListening: false })
  }
  const clearNavigation = () => useSimulator.setState({ navBar: DEFAULT_NAV, canRetainNav: false })
  const endScreen = () => endScreenPage(useApp.getState().backlight, currentPlatform())
  const accelerometer = createAccelerometer(useApp.getState().accelerometer, (message) => {
    if (webview.isConnected && message.documentId === documentId) sendToGuest(webview, message)
  })
  const compass = createCompass(useApp.getState().compass, (message) => {
    if (webview.isConnected && message.documentId === documentId) sendToGuest(webview, message)
  })
  const updates = createLocationUpdates({
    policy: useApp.getState().locationUpdates,
    current: () => useApp.getState().settings.mockLocation,
    send: (message) => {
      if (webview.isConnected && message.documentId === documentId) sendToGuest(webview, message)
    },
    changed: (tracking) => useSimulator.setState({ tracking })
  })
  const stopSensors = () => {
    // Identity changes can keep the same foreground document alive.
    clearVibration()
    stopNetwork()
    compass.stop()
    accelerometer.stop()
    updates.stop()
    stopAllGeoStreams()
  }
  const unsubscribe = useApp.subscribe((s, prev) => {
    updates.settings(s.settings, prev.settings)
    if (
      s.settings.deviceId !== prev.settings.deviceId ||
      s.settings.env !== prev.settings.env ||
      s.settings.guestDebugIdentity !== prev.settings.guestDebugIdentity
    ) {
      stopNetwork()
      compass.stop()
      accelerometer.stop()
      if (s.settings.deviceId !== prev.settings.deviceId) vibrationVisibility(false)
      else clearVibration()
      if (currentPlatform() === 'pc') useCompass.setState({ enabled: false })
      if (currentPlatform() === 'pc') useAccelerometer.setState({ enabled: false })
      clearNavigation()
      resetBacklight()
    }
    if (prev.settings.mockLocation && !s.settings.mockLocation) stopAllGeoStreams()
    if (s.account.status === 'expired' && prev.account.status === 'signedIn') emitSessionExpired()
  })
  const unsubscribeIdentity = on('guest:identityChanged', () => {
    useSimulator.setState({
      findRequest: null,
      webPreview: false,
      lastLimits: null,
      changingNetwork: null,
      networkWaiting: null
    })
    clearNavigation()
    resetBacklight()
    cancelScan()
    stopSensors()
  })
  const unsubscribeClose = useSimulator.subscribe((s, prev) => {
    if (s.visibility !== prev.visibility && (s.visibility?.hidden || s.visibility?.pending))
      clearVibration()
    if (
      prev.webPreview &&
      (!s.webPreview ||
        (s.closed && !prev.closed) ||
        (!prev.visibility?.hidden && s.visibility?.hidden))
    ) {
      void invoke('jsapi:closePreview')
    }
    if (
      s.networkApplied !== prev.networkApplied &&
      s.networkListening &&
      documentId &&
      !s.closed &&
      s.visibility?.documentId === documentId &&
      webview.isConnected &&
      currentPlatform() !== 'pc'
    ) {
      const { isConnected, networkType } = useApp.getState().connectivity[s.networkApplied]
      sendToGuest(webview, {
        kind: 'network',
        name: 'onNetworkStatusChange',
        data: { isConnected, networkType },
        documentId
      })
    }
    if (s.closed && !prev.closed) {
      // The webview stays alive behind the closed-page overlay.
      void invoke('jsapi:cancelPending', documentId).catch(() => undefined)
      vibrationVisibility(false)
      jsapiTrace.navigate()
      stopSensors()
      endScreen()
    }
  })
  const onMessage = (event: Electron.IpcMessageEvent) => {
    if (event.channel !== JSAPI_CHANNEL) return
    const msg = event.args[0] as GuestToHost | undefined
    if (!msg || typeof msg !== 'object') return
    if (msg.kind === 'ready') {
      if (useSimulator.getState().closed) return
      if (documentId && documentId !== msg.documentId) {
        stopSensors()
        endScreen()
      }
      documentId = msg.documentId
      vibrationVisibility(!msg.hidden)
      updates.visibility(msg.hidden)
      compass.visibility(msg.hidden)
      accelerometer.visibility(msg.hidden)
      useSimulator.setState({
        canRetainNav: true,
        visibility: { documentId, hidden: false, pending: false }
      })
      if (!msg.hasMockSnapshot) {
        const rules = useApp.getState().settings.mockRules
        sendToGuest(
          webview,
          mockSnapshotForPage(
            {
              kind: 'mocks',
              documentId: msg.documentId,
              revision: 0,
              rules,
              ruleNumbers: rules.map((_, i) => i + 1)
            },
            webview.getURL()
          )
        )
      }
      return
    }
    if (msg.kind === 'visibility') {
      if (documentId === msg.documentId) {
        vibrationVisibility(!msg.hidden)
        updates.visibility(msg.hidden)
        compass.visibility(msg.hidden)
        accelerometer.visibility(msg.hidden)
      }
      simulatorActions.observeVisibility(msg.documentId, msg.hidden)
      return
    }
    if (msg.kind === 'edgeBack') {
      if (documentId && msg.documentId === documentId) void requestPageExit('swipe')
      return
    }
    if (msg.kind === 'title') {
      if (useSimulator.getState().closed) return
      useSimulator.getState().setNavBar({ title: msg.title })
      return
    }
    if (msg.kind === 'callbackIssue') {
      if (documentId && msg.documentId === documentId && !useSimulator.getState().closed)
        jsapiTrace.callback(msg.id, msg.issue)
      return
    }
    if (
      msg.kind === 'ruleHit' &&
      documentId &&
      msg.documentId === documentId &&
      !useSimulator.getState().closed
    )
      jsapiTrace.rule(
        msg,
        msg.contact
          ? contactAtCall(msg.method, msg.contact, currentDevice().platform)
          : msg.accessInput && accessAtCall(msg.method, msg.accessInput, currentDevice().platform)
      )
    if (msg.kind === 'invoke') {
      if (!documentId || msg.documentId !== documentId) return
      void handleInvoke(webview, msg, updates, compass, accelerometer, writer)
    }
  }
  const onNavigate = () => {
    endScreen()
    vibrationVisibility(false)
    documentId = undefined
    stopNetwork()
    compass.stop()
    accelerometer.stop()
    updates.stop()
    useSimulator.setState({ visibility: null })
    cancelGuestJsapi()
  }
  const onFail = (event: Electron.DidFailLoadEvent) => {
    if (
      event.isMainFrame &&
      event.errorCode !== -3 &&
      webview.getURL().split('#')[0] === event.validatedURL.split('#')[0]
    )
      onNavigate()
  }
  webview.addEventListener('ipc-message', onMessage)
  webview.addEventListener('did-navigate', onNavigate)
  const onGone = () => {
    clearNavigation()
    onNavigate()
  }
  webview.addEventListener('render-process-gone', onGone)
  webview.addEventListener('did-fail-load', onFail)
  return () => {
    vibrationVisibility(false)
    unsubscribe()
    stopNetwork()
    unsubscribeClose()
    if (useSimulator.getState().webPreview) void invoke('jsapi:closePreview')
    unsubscribeIdentity()
    unsubscribeLog()
    writer.retire()
    compass.dispose()
    accelerometer.dispose()
    resetBacklight()
    updates.stop()
    cancelGuestJsapi()
    webview.removeEventListener('ipc-message', onMessage)
    webview.removeEventListener('did-navigate', onNavigate)
    webview.removeEventListener('render-process-gone', onGone)
    webview.removeEventListener('did-fail-load', onFail)
  }
}

async function handleInvoke(
  webview: WebviewTag,
  msg: JsapiInvoke,
  updates: ReturnType<typeof createLocationUpdates>,
  compass: ReturnType<typeof createCompass>,
  accelerometer: ReturnType<typeof createAccelerometer>,
  writer: JsapiLogWriter
): Promise<void> {
  const { method, params, url } = msg
  const { networkProfile, networkLimits, scanEnabled, webPreview, closed, visibility } =
    useSimulator.getState()
  const app = useApp.getState()
  // New document commits and preload readiness are separate events. Ignore
  // sensor starts from the outgoing document during both transitions.
  const device = currentDevice()
  const platform = device.platform
  const mobile = !closed && visibility?.documentId === msg.documentId && platform !== 'pc'
  const inactiveResult = (): Result => ({
    ...fail(method, JSAPI_ERROR.ACCESS_REFUSED, 'inactive page'),
    authStop: 'inactive'
  })
  const inactive = () => {
    const state = useSimulator.getState()
    return state.closed || state.visibility?.documentId !== msg.documentId
  }
  const inactiveAuth = () => requiresRealAuth(method) && inactive()
  const inactiveFile = () => JSAPI_FILE_METHODS.has(method) && inactive()
  const sensor = mobile && COMPASS_METHODS.has(method)
  const acceleration = accelerometerCommand(method, params)
  const handler = app.classifyJsapi(
    method,
    networkProfile,
    scanEnabled,
    locationUpdatesEnabled(app),
    sensor && useCompass.getState().enabled,
    mobile && useBacklight.getState().enabled,
    mobile && useAccelerometer.getState().enabled,
    webPreview,
    mobile && supportsOrientationLock(device)
  )
  const tracking = handler === 'shell' && JSAPI_LOCATION_UPDATES.has(method)
  const started = Date.now()
  const generation = documents.current()
  // Stop immediately. A late start response must not revive a cleared subscription,
  // and a delayed stop response must not cancel the next subscription.
  if (method === 'device.geolocation.stop') stopAllGeoStreams()
  const geoAtStart = geoGeneration
  const networkCall = NETWORK_LISTENERS.has(method) || JSAPI_NETWORK_METHODS.has(method)
  const vibration =
    handler === 'mock' && !closed
      ? describeVibration(
          app.feedback.vibration,
          method,
          platform,
          visibility?.documentId === msg.documentId && !visibility.hidden && !visibility.pending
        )
      : undefined
  const traceId = closed
    ? undefined
    : jsapiTrace.start(
        method,
        handler,
        params,
        networkCall ? networkProfile : undefined,
        networkLimits,
        vibration,
        contactAtCall(method, msg.contact, platform) ??
          accessAtCall(method, msg.accessInput, platform),
        msg.signChange,
        msg.id
      )
  let result: Result
  try {
    if (NETWORK_LISTENERS.has(method)) {
      if (!mobile) result = fail(method, JSAPI_ERROR.NOT_SUPPORTED, 'network listener unavailable')
      else {
        useSimulator.setState({ networkListening: method === 'onNetworkStatusChange' })
        result = ok(method)
      }
    } else if (method === 'enableAccelerometer' && !mobile)
      result = fail(method, JSAPI_ERROR.NOT_SUPPORTED, 'accelerometer unavailable')
    else if (method === 'enableAccelerometer' && !acceleration)
      result = fail(method, JSAPI_ERROR.INVALID_PARAM, 'enable must be a boolean')
    else if ((sensor || acceleration) && handler === 'shell') result = ok(method)
    else if (handler === 'shell' && BACKLIGHT_METHODS.has(method))
      result = screenCall(method, params)
    else if (tracking) {
      if (method === 'stopLocationUpdate') {
        updates.stop()
        result = ok(method)
      } else if (useSimulator.getState().closed || !app.settings.mockLocation) {
        result = fail(method, JSAPI_ERROR.NOT_SUPPORTED, locationUnavailable.errString)
        Object.assign(result.data, locationUnavailable)
      } else result = ok(method)
    } else if (
      handler === 'main' &&
      method === 'openSchema' &&
      (closed ||
        visibility?.documentId !== msg.documentId ||
        visibility.hidden ||
        visibility.pending)
    ) {
      result = fail(method, JSAPI_ERROR.USER_CANCEL, 'inactive page')
    } else if (inactiveFile()) {
      result = inactiveFileResult(method)
    } else if (inactiveAuth()) {
      result = inactiveResult()
    } else if (handler === 'main') {
      result = await invoke('jsapi:backend', { method, params, url, documentId: msg.documentId })
      if (inactiveAuth()) result = inactiveResult()
      if (inactiveFile()) result = inactiveFileResult(method)
      if (result.ok && JSAPI_LOCATION_METHODS.has(method) && 'netType' in result.data)
        result.data.netType = app.connectivity[networkProfile].networkType
    } else if (handler === 'shell') {
      result = await handleShell(method, params, msg.imageContext, msg.documentId)
    } else {
      const mock = Object.hasOwn(JSAPI_MOCKS, method) ? JSAPI_MOCKS[method] : undefined
      if (mock)
        result = ok(
          method,
          method === 'getConnectedWifi' ? connectedWifi(currentPlatform()) : mock(params)
        )
      else {
        console.warn('not handler api', method)
        result = fail(method, JSAPI_ERROR.NOT_SUPPORTED, `not handler api ${method}`)
      }
    }
  } catch (err) {
    result = fail(method, JSAPI_ERROR.NETWORK, err instanceof Error ? err.message : String(err))
  }
  if (!documents.isCurrent(generation)) return
  if (
    method === 'device.geolocation.start' &&
    result.ok &&
    (geoAtStart !== geoGeneration ||
      useSimulator.getState().closed ||
      !useApp.getState().settings.mockLocation)
  )
    result = fail(method, JSAPI_ERROR.USER_CANCEL, 'location subscription stopped')
  if (traceId !== undefined) {
    const { ok, data, ...details } = result
    jsapiTrace.finish(traceId, ok, data.errorCode, details)
  }
  // Streaming start: answer `continued` (keeps the guest callback alive) and push fresh
  // positions periodically — mirrors the official container's subscription semantics.
  const { documentId } = msg
  if (method === 'device.geolocation.start' && result.ok && documentId) {
    stopGeoStream(msg.id)
    sendToGuest(webview, {
      kind: 'result',
      id: msg.id,
      data: result.data,
      ok: true,
      documentId,
      continued: true
    })
    const timer = setInterval(() => {
      const data = locationPayload(useApp.getState().settings, method)
      if (!data || !documents.isCurrent(generation)) {
        stopGeoStream(msg.id)
        return
      }
      data.netType =
        useApp.getState().connectivity[useSimulator.getState().networkProfile].networkType
      sendToGuest(webview, { kind: 'push', documentId, id: msg.id, data })
    }, GEO_STREAM_INTERVAL_MS)
    geoStreams.set(msg.id, () => {
      clearInterval(timer)
      if (documents.isCurrent(generation))
        sendToGuest(webview, { kind: 'endLocation', documentId, id: msg.id })
    })
  } else {
    sendToGuest(webview, {
      kind: 'result',
      id: msg.id,
      data: result.data,
      ok: result.ok,
      documentId
    })
    if (result.ok && vibration?.state === 'shown') showVibration(app.feedback.vibration, vibration)
    // Enqueue the one-shot success before any named event, without an IPC round trip.
    if (tracking && method === 'startLocationUpdate' && result.ok) updates.start(documentId)
    // The SDK can subscribe implicitly while the simulator is still off.
    // Rule hits stay in the preload and never reach this path.
    if (mobile && result.ok && acceleration) {
      if (acceleration === 'start') accelerometer.start(documentId)
      else accelerometer.stop()
    }
    if (sensor && result.ok) {
      if (method === 'startCompass') compass.start(documentId)
      else compass.stop()
    }
  }
  writer.record({
    ts: started,
    method,
    params,
    ok: result.ok,
    result: result.data,
    handler
  })
}

const str = (v: unknown, fallback = ''): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback
const t = (key: Parameters<typeof translate>[1]) => translate(useApp.getState().lang, key)
const stringList = (items: unknown): items is string[] =>
  Array.isArray(items) && items.every((item) => typeof item === 'string' && item.trim() !== '')

function dialog(
  d: Omit<Parameters<ReturnType<typeof useSimulator.getState>['pushDialog']>[0], 'resolve'>
) {
  return new Promise<{ buttonIndex: number; value?: string; cancel?: boolean }>((resolve) => {
    useSimulator.getState().pushDialog({ ...d, resolve })
  })
}

async function handleShell(
  method: string,
  p: Record<string, unknown>,
  imageContext: JsapiInvoke['imageContext'],
  documentId: string | undefined
): Promise<Result> {
  const sim = useSimulator.getState()
  // Only explicit, applied network emulation supersedes the built-in Wi-Fi
  // response. User rules have already matched synchronously in the preload.
  if (JSAPI_NETWORK_METHODS.has(method) && sim.networkProfile !== 'normal') {
    const state = useApp.getState().connectivity[sim.networkProfile]
    if (method === 'getWifiStatus')
      return ok(method, { status: state.wifi === 'off' ? 'off' : 'on' })
    if (method === 'getConnectedWifi' || method === 'device.connection.getConnectedWifi') {
      const errno = 1506001
      return { ok: false, data: { ...jsapiFail(method, errno, 'Wi-Fi not connected'), errno } }
    }
    return ok(method, {
      networkType: currentPlatform() === 'pc' ? state.pcType : state.networkType,
      networkAvailable: state.isConnected
    })
  }
  if (isScanMethod(method)) {
    const failed = (errno: number, message: string, code = errno) => ({
      ok: false,
      data: { ...jsapiFail(method, code, message), errno }
    })
    if (currentPlatform() === 'pc')
      return failed(103, 'scanning is unavailable on PC', JSAPI_ERROR.NOT_SUPPORTED)
    if (!sim.webContentsId || !documentId || !sim.url || sim.closed)
      return failed(109, 'page destroyed')
    if (sim.visibility?.hidden) return failed(112, 'page is in the background')
    if (sim.dialogs.some((d) => d.scan)) return failed(1505001, 'already scanning')
    const options = scanOptions(method, p)
    if (!options) return failed(104, 'invalid scan parameters')
    const target = new URL(sim.webview?.getURL() || sim.url)
    const origin = target.origin
    if (!['https:', 'http:'].includes(target.protocol))
      return failed(103, 'scanning requires a website', JSAPI_ERROR.NOT_SUPPORTED)
    if (useApp.getState().toast === t('scan.started')) useApp.setState({ toast: null })
    const answer = await dialog({
      type: 'scan',
      title: '',
      message: '',
      buttons: [],
      scan: { ...options, origin, guestId: sim.webContentsId, documentId }
    })
    if (answer.cancel || !answer.value) return failed(1505002, 'user canceled scanning')
    return ok(method, { result: answer.value })
  }
  const dismissed = () => fail(method, JSAPI_ERROR.USER_CANCEL, 'dialog dismissed')
  const navigation = useApp.getState().classifyJsapi.navigation(method)
  if (navigation) {
    if (sim.closed || !documentId || sim.visibility?.documentId !== documentId)
      return fail(method, JSAPI_ERROR.USER_CANCEL, 'inactive page')
    if (navigation === 'pageOpen') {
      const url = str(p['url'])
      if (!/^https?:/i.test(url)) return fail(method, JSAPI_ERROR.INVALID_PARAM, 'invalid url')
      simulatorActions.loadUrl(url)
    } else if (navigation === 'pageBack') simulatorActions.goBack()
    else simulatorActions.close()
    return ok(method)
  }
  const invalid = (field: string) => fail(method, JSAPI_ERROR.INVALID_PARAM, 'invalid ' + field)
  if (
    (method === 'updateMeta' ||
      method.startsWith('biz.navigation.set') ||
      method === 'setNavigationInfo' ||
      method === 'setNavigationBar') &&
    (sim.closed || !documentId || sim.visibility?.documentId !== documentId)
  )
    return dismissed()
  if (ORIENTATION_METHODS.has(method)) {
    const value = method === 'device.screen.unlockViewOrientation' ? null : readSdkDirection(p)
    if (value === undefined) return invalid('toHorizontal or clockwise')
    if (
      !documentId ||
      sim.visibility?.documentId !== documentId ||
      sim.closed ||
      sim.webContentsId === null
    )
      return dismissed()
    const deviceId = currentDevice().id
    const display = await invoke('guest:orientation', sim.webContentsId, {
      kind: 'sdk',
      value,
      documentId,
      deviceId
    })
    const now = useSimulator.getState()
    if (
      now.closed ||
      now.visibility?.documentId !== documentId ||
      currentDevice().id !== deviceId ||
      display.deviceId !== deviceId ||
      !display.supportsLock ||
      (value === null
        ? display.source === 'sdk'
        : display.source !== 'sdk' ||
          display.angle !== (value === 'portrait' ? 0 : value === 'clockwise' ? 90 : 270))
    )
      return dismissed()
    return { ...ok(method), orientation: orientationSnapshot(display) }
  }
  const labels = p.buttonLabels
  const feedback = useApp.getState().feedback
  const confirmText = str(p.confirmText).trim() || t('common.ok')
  const cancelText = str(p.cancelText).trim() || t('common.cancel')
  if (PAGE_NOTICES.has(method)) {
    const notice = readPageNotice(method, p, sim.pagePolicy, currentPlatform())
    if (!notice) return invalid('page notification')
    let display = sim.display
    if (method === 'updateMeta' && documentId && sim.webContentsId !== null) {
      display = await invoke('guest:orientation', sim.webContentsId, {
        kind: 'tag',
        value: notice.policy.orientationTag,
        documentId
      })
    }
    if (notice.policy !== sim.pagePolicy) {
      // Publish only after CDP succeeds. A SPA or leave confirmation can
      // change the other page settings while this command is in flight.
      const latest = useSimulator.getState()
      if (latest.closed || latest.visibility?.documentId !== documentId) return dismissed()
      const { tag, orientationTag } = notice.policy
      useSimulator.setState({ pagePolicy: { ...latest.pagePolicy, tag, orientationTag } })
    }
    if (display?.hint) notice.details.orientation = orientationSnapshot(display)
    return { ...ok(method), notice: notice.details }
  }
  switch (method) {
    case 'enableLeaveConfirm':
    case 'disableLeaveConfirm': {
      const leave = method === 'enableLeaveConfirm' ? readLeaveConfirm(p) : null
      if (method === 'enableLeaveConfirm' && !leave)
        return fail(method, 1000001, 'invalid leave confirmation')
      simulatorActions.dismissLeavePrompt()
      useSimulator.setState({ pagePolicy: { ...sim.pagePolicy, leave } })
      return {
        ...ok(method),
        leave: !leave
          ? 'disabled'
          : leave.back && leave.close
            ? 'both'
            : leave.back
              ? 'back'
              : 'close'
      }
    }
    case 'device.notification.alert': {
      const r = await dialog({
        type: 'alert',
        title: str(p['title']),
        message: str(p['message']),
        buttons: [str(p['buttonName']).trim() || t('common.ok')]
      })
      return r.cancel ? dismissed() : ok(method)
    }
    case 'device.notification.confirm': {
      if (labels !== undefined && !stringList(labels)) return invalid('buttonLabels')
      const r = await dialog({
        type: 'confirm',
        title: str(p['title']),
        message: str(p['message']),
        buttons: labels?.length ? labels : [t('common.cancel'), t('common.ok')]
      })
      if (r.cancel) return dismissed()
      return ok(method, { buttonIndex: r.buttonIndex })
    }
    case 'device.notification.prompt': {
      if (labels !== undefined && !stringList(labels)) return invalid('buttonLabels')
      const r = await dialog({
        type: 'prompt',
        title: str(p['title']),
        message: str(p['message']),
        buttons: labels?.length ? labels : [t('common.cancel'), t('common.ok')],
        defaultValue: str(p['defaultText'])
      })
      if (r.cancel) return dismissed()
      return ok(method, { buttonIndex: r.buttonIndex, value: r.value ?? '' })
    }
    case 'showModal': {
      if (!str(p.title).trim() && !str(p.content).trim()) return invalid('title and content')
      const showCancel = p['showCancel'] !== false
      const buttons = showCancel ? [cancelText, confirmText] : [confirmText]
      const r = await dialog({
        type: 'modal',
        title: str(p['title']),
        message: str(p['content']),
        buttons
      })
      if (r.cancel) return dismissed()
      const confirm = r.buttonIndex === buttons.length - 1
      return ok(method, { confirm, cancel: !confirm })
    }
    case 'showPrompt': {
      if (!fitsLabel(p.title ?? '', feedback.promptTitleUnits)) return invalid('title')
      if (!fitsLabel(p.confirmText ?? '', feedback.promptButtonUnits)) return invalid('confirmText')
      if (!fitsLabel(p.cancelText ?? '', feedback.promptButtonUnits)) return invalid('cancelText')
      const limit = p.maxLength ?? feedback.promptLength
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < -1 || limit > 2147483647)
        return invalid('maxLength')
      const r = await dialog({
        type: 'prompt',
        title: str(p['title']),
        message: '',
        buttons: [cancelText, confirmText],
        ...(limit === -1 ? {} : { maxLength: limit }),
        placeholder: str(p['placeholder']) || t('simulator.promptPlaceholder')
      })
      if (r.cancel) return dismissed()
      const confirm = r.buttonIndex === 1
      return ok(method, {
        confirm,
        cancel: !confirm,
        ...(confirm ? { inputValue: r.value ?? '' } : {})
      })
    }
    case 'device.notification.toast': {
      if (sim.closed) return dismissed()
      sim.setToast({
        text: str(p['text']),
        icon: toastIcon(p['icon']),
        duration: Number(p['duration'] ?? 2) * 1000
      })
      return ok(method)
    }
    case 'showLoading':
    case 'showToast': {
      if (sim.closed) return dismissed()
      const plan = toastPlan(feedback, currentPlatform(), method === 'showLoading', p)
      if (typeof plan === 'string') return invalid(plan)
      sim.setToast(plan)
      return ok(method)
    }
    case 'hideLoading':
    case 'hideToast':
    case 'device.notification.hidePreloader':
      sim.setToast(null)
      return ok(method)
    case 'device.notification.showPreloader':
      if (sim.closed) return dismissed()
      sim.setToast({ text: str(p['text']), icon: 'loading', duration: null })
      return ok(method)
    case 'showActionSheet': {
      const items = p.itemList
      if (!stringList(items) || !items.length || items.length > feedback.sheetItems)
        return invalid('itemList')
      const result = await dialog({
        type: 'sheet',
        title: str(p.title),
        message: '',
        buttons: items
      })
      if (result.cancel) return fail(method, JSAPI_ERROR.USER_CANCEL, 'cancel')
      return ok(method, { tapIndex: result.buttonIndex })
    }
    case 'biz.navigation.setTitle':
      sim.setNavBar({ title: str(p['title']) })
      return ok(method)
    case 'biz.navigation.setLeft': {
      const show = p['show'] !== false
      const item: NavItem = {
        text: str(p['text']),
        control: p['control'] === true,
        ...((p.isShowIcon ?? p.showIcon) !== false ? { icon: 'back' as const } : {})
      }
      sim.setNavBar({ left: show ? [item] : [], showBack: show })
      return ok(method)
    }
    case 'biz.navigation.setRight': {
      const show = p['show'] !== false
      sim.setNavBar({
        right: show ? [{ text: str(p['text'], 'More'), control: p['control'] === true }] : []
      })
      return ok(method)
    }
    case 'biz.navigation.setMenu':
    case 'setNavigationBar':
    case 'setNavigationInfo': {
      const patch = navigationPatch(
        method === 'biz.navigation.setMenu' ? { menu: p.items ?? [] } : p,
        sim.navBar,
        currentPlatform(),
        feedback.navigation
      )
      if (!patch) return fail(method, JSAPI_ERROR.INVALID_PARAM, 'invalid navigation items')
      sim.setNavBar(patch)
      if (method !== 'setNavigationBar') return ok(method)
      const { right, left, autoResetNavigationBar } = useSimulator.getState().navBar
      return {
        ...ok(method),
        navigation: {
          retain: sim.canRetainNav && autoResetNavigationBar === false,
          reversed: right?.[0]?.sourceIndex === 1,
          pcText:
            currentPlatform() === 'pc' &&
            [...(left ?? []), ...(right ?? [])].some((item) => !!item.text && !item.imageBase64)
        }
      }
    }
    case 'previewImage': {
      if (sim.closed) return dismissed()
      const urls = p.urls
      if (!stringList(urls) || !urls.length) return invalid('urls')
      const current =
        typeof p.current === 'string' && p.current !== ''
          ? urls.indexOf(p.current)
          : p.current === ''
            ? 0
            : (p.current ?? 0)
      if (
        typeof current !== 'number' ||
        !Number.isInteger(current) ||
        current < 0 ||
        current >= urls.length
      )
        return invalid('current')
      if (!imageContext) return invalid('urls')
      const header = imageHeaders(p.header)
      if (!header) return invalid('header')
      if (p.shouldShowSaveOption !== undefined && typeof p.shouldShowSaveOption !== 'boolean')
        return invalid('shouldShowSaveOption')
      const resolved = urls.map((url) => imageUrl(url, imageContext.base))
      if (!resolved.every((url): url is string => url !== null)) return invalid('urls')
      sim.setImagePreview({
        id: crypto.randomUUID(),
        urls: resolved,
        current,
        header,
        allowSave: p.shouldShowSaveOption !== false,
        documentId: imageContext.documentId
      })
      return ok(method)
    }
    default:
      return fail(method, JSAPI_ERROR.NOT_SUPPORTED, `not handler api ${method}`)
  }
}

function toastIcon(v: unknown): 'none' | 'success' | 'error' | 'loading' {
  return v === 'success' || v === 'error' || v === 'loading' ? v : 'none'
}
