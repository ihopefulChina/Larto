/**
 * Guest preload: installs the Feishu JSAPI host bridge into the H5 page so the official
 * JSSDK (h5sdk / tt.*) believes it runs inside a Feishu container. Runs sandboxed with
 * context isolation; page-visible objects are installed with contextBridge.
 *
 * Protocol and rationale: src/shared/jsapi.ts, official tool reference §5.
 */
import { contextBridge, ipcRenderer } from 'electron'
import { GUEST_MOCK_SNAPSHOT, type GuestStartupSnapshot } from '@shared/ipc'
import {
  STORAGE_COMMAND,
  STORAGE_REPLY,
  STORAGE_AUTHORIZE,
  changesStorage,
  type StorageRequest
} from '@shared/web-storage'
import { WebStorageInspector } from './web-storage'
import { isPassportImageTarget } from '@shared/passport-api'
import {
  IMAGE_TIMEOUT,
  readImageBody,
  type GuestImageRequest,
  type GuestImageResult
} from '@shared/image-preview'
import {
  JSAPI_CHANNEL,
  JSAPI_CALLBACK_KEYS,
  JSAPI_ERROR,
  configAddressChange,
  jsapiFail,
  type BridgeFlavor,
  type CallbackIssue,
  type GuestToHost,
  type HostToGuest,
  type JsapiMockSync
} from '@shared/jsapi'
import { accessInput } from '@shared/jsapi-access'
import { contactShape } from '@shared/jsapi-contact'
import { isMockSyncMethod, matchMockRule, parseMockRules, type MockRule } from '@shared/mock-rules'

type Callback = (result: Record<string, unknown>) => void

interface Pending {
  method: string
  invocation?: number
  reported?: CallbackIssue
  onSuccess?: Callback | undefined
  onFail?: Callback | undefined
  /** Page-global function names (iOS flavour) resolved in the main world. */
  successName?: string | undefined
  failName?: string | undefined
  /** `tt.*` style callback id routed through window.ttJSBridge. */
  callbackId?: string | number | undefined
}

// Keep ordinary new-window form posts in Chromium. Reissuing them from
// webContents.loadURL loses the initiating origin and the text/plain enctype.
// Respect submitter overrides and never inspect the values being sent.
window.addEventListener('submit', (event) => {
  const form = event.target
  if (!event.isTrusted || event.defaultPrevented || !(form instanceof HTMLFormElement)) return
  const button = event.submitter
  // Named controls can shadow methods and properties on the form.
  const attr = (name: string) =>
    (button && button.getAttribute('form' + name)) ??
    Element.prototype.getAttribute.call(form, name)
  if (attr('method')?.toLowerCase() !== 'post' || attr('target')?.toLowerCase() !== '_blank') return
  const action = attr('action')
  const url = URL.parse(action || location.href, document.baseURI)
  if (!url || !/^https?:$/.test(url.protocol)) return
  const target = button ?? form
  const key = button ? 'formtarget' : 'target'
  const old = Element.prototype.getAttribute.call(target, key)
  Element.prototype.setAttribute.call(target, key, '_self')
  setTimeout(() => {
    if (Element.prototype.getAttribute.call(target, key) !== '_self') return
    if (old === null) Element.prototype.removeAttribute.call(target, key)
    else Element.prototype.setAttribute.call(target, key, old)
  }, 0)
})

// Disconnecting Chromium DevTools briefly clears navigator's override
// even though our separate traffic rule still blocks all requests. Filter
// only that impossible online transition and its paired return to offline.
// Leave the first actual offline, genuine recovery, and script events alone.
let offlineSimulation = false
let hiddenOnline = false
function setOfflineSimulation(enabled: boolean) {
  offlineSimulation = enabled === true
  if (!offlineSimulation) hiddenOnline = false
}
function filterInspectorNetworkEvent(event: Event) {
  if (!offlineSimulation || !event.isTrusted || event.target !== window) return
  if (event.type === 'online') hiddenOnline = true
  else if (hiddenOnline) hiddenOnline = false
  else return
  event.stopImmediatePropagation()
}
if (process.isMainFrame) {
  window.addEventListener('online', filterInspectorNetworkEvent, true)
  window.addEventListener('offline', filterInspectorNetworkEvent, true)
}

const pending = new Map<number, Pending>()
let seq = 0
/** Guest-side mock rule engine, synced from the host (official `$syncMockList`). */
let mockRules: MockRule[] = []
let ruleNumbers: number[] | undefined
let pageRules = false
let pageRuleRevision = 0
let committedSnapshot = false
let revision = -1

function installRules(msg: JsapiMockSync): void {
  if (msg.documentId !== undefined && msg.documentId !== currentDocumentId()) return
  if (msg.revision <= revision) return
  revision = msg.revision
  mockRules = msg.rules
  ruleNumbers = msg.ruleNumbers
  committedSnapshot = msg.documentId === undefined
  pageRules = false
}

function send(msg: GuestToHost): void {
  ipcRenderer.sendToHost(JSAPI_CHANNEL, msg)
}

/** Runs a small function in the page's main world (needed for name-based callbacks / ttJSBridge). */
function inMainWorld(func: (...args: never[]) => unknown, args: unknown[]): void {
  try {
    contextBridge.executeInMainWorld({ func: func as (...a: unknown[]) => unknown, args })
  } catch (err) {
    console.warn('[Larto] main world call failed', err)
  }
}

// Only fixed observations can leave the page. Do not copy a callback's
// value, wait for its Promise or inspect an exception thrown by page code.
function callPage(
  key: 'invokeHandler' | 'subscribeHandler' | null,
  id: string | number,
  result: Record<string, unknown>
): CallbackIssue | undefined {
  try {
    const outcome: unknown = contextBridge.executeInMainWorld({
      func: (
        kind: 'invokeHandler' | 'subscribeHandler' | null,
        name: string | number,
        payload: Record<string, unknown>
      ) => {
        try {
          if (kind) {
            const bridge = (window as unknown as { ttJSBridge?: Record<string, unknown> })
              .ttJSBridge
            const fn = bridge?.[kind]
            if (typeof fn !== 'function') return false
            fn.call(bridge, name, payload)
          } else {
            const fn = (window as unknown as Record<string, unknown>)[name]
            if (typeof fn !== 'function') return false
            fn(payload)
          }
          return true
        } catch {
          return null
        }
      },
      args: [key, id, result]
    })
    if (outcome === true) return
    if (outcome === null) return 'exception'
    if (outcome === false)
      return key === 'invokeHandler'
        ? 'invokeMissing'
        : key === 'subscribeHandler'
          ? 'subscribeMissing'
          : 'nameMissing'
  } catch {
    // A torn-down execution context cannot receive a diagnostic either.
  }
  return 'delivery'
}

function reportCallback(p: Pending, issue: CallbackIssue | undefined) {
  if (
    !issue ||
    p.invocation === undefined ||
    !documentId ||
    p.reported === issue ||
    (p.reported && p.reported !== 'sameName')
  )
    return
  p.reported = issue
  try {
    send({ kind: 'callbackIssue', documentId, id: p.invocation, issue })
  } catch {
    // The document may have closed itself inside the callback.
  }
}

function isOk(result: Record<string, unknown>): boolean {
  const errMsg = typeof result['errMsg'] === 'string' ? result['errMsg'] : ''
  return errMsg.split(':').pop() === 'ok'
}

function deliver(
  p: Pending,
  result: Record<string, unknown>,
  ok: boolean,
  continued = false
): void {
  if (p.callbackId !== undefined) {
    // The H5 SDK unwraps native buffers before invoking the readFile callback.
    const payload =
      !continued && p.method === 'readFile' && result.data instanceof ArrayBuffer
        ? { errMsg: result.errMsg, __nativeBuffers__: [{ key: 'data', value: result.data }] }
        : result
    reportCallback(
      p,
      callPage(continued ? 'subscribeHandler' : 'invokeHandler', p.callbackId, payload)
    )
    return
  }
  const direct = ok ? p.onSuccess : p.onFail
  if (direct) {
    try {
      direct.call(p, result)
    } catch (error) {
      reportCallback(p, 'exception')
      throw error
    }
    return
  }
  const name = ok ? p.successName : p.failName
  if (!name) return
  const issue = callPage(null, name, result)
  const shared = !p.onSuccess && !p.onFail && p.successName === p.failName
  reportCallback(p, issue ?? (shared ? 'sameName' : undefined))
}

// A new document must never replay a previous page's headers or read its blobs.
// getRandomValues is also available on LAN origins outside secure contexts.
let documentId: string | undefined
function currentDocumentId() {
  return (documentId ??= crypto.getRandomValues(new Uint32Array(4)).join('-'))
}
// Private host channel, deliberately outside the page-visible JSAPI bridge.
const storage = new WebStorageInspector()
ipcRenderer.on(STORAGE_COMMAND, (_event, request: StorageRequest) => {
  if (
    window.top !== window ||
    request.documentId !== documentId ||
    request.origin !== location.origin
  )
    return
  if (request.command.op === 'forget') {
    storage.handle(request, window)
    return
  }
  // Re-check queued writes immediately before the synchronous compare and write.
  // No storage IPC runs during JSAPI dispatch or document startup.
  const result =
    request.deadline &&
    Date.now() < request.deadline &&
    (!changesStorage(request.command) ||
      (ipcRenderer.sendSync(STORAGE_AUTHORIZE, request.id) === true &&
        Date.now() < request.deadline))
      ? storage.handle(request, window)
      : { kind: 'error', reason: 'expired' }
  ipcRenderer.send(STORAGE_REPLY, request.id, result)
})

let reading: { id: string; controller: AbortController } | undefined
async function readGuestImage(msg: GuestImageRequest) {
  if (!documentId || msg.documentId !== documentId) return
  reading?.controller.abort()
  const controller = new AbortController()
  reading = { id: msg.id, controller }
  let body: GuestImageResult['body'] = 'failed'
  try {
    const url = new URL(msg.url)
    if (!['blob:', 'http:', 'https:'].includes(url.protocol)) return
    // Guest webRequest can splice login cookies even on credentials:omit.
    if (isPassportImageTarget(url)) return
    body = await readImageBody(
      await fetch(url, {
        headers: url.protocol === 'blob:' ? {} : msg.header,
        mode: 'cors',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(IMAGE_TIMEOUT)])
      })
    )
  } catch {
    // A failed load changes the preview UI, never the completed JSAPI callback.
  } finally {
    if (reading?.controller === controller) {
      reading = undefined
      if (!controller.signal.aborted) send({ kind: 'imageBytes', id: msg.id, body })
    }
  }
}

ipcRenderer.on(JSAPI_CHANNEL, (_event, msg: HostToGuest) => {
  if (msg.kind === 'offlineSimulation') return setOfflineSimulation(msg.enabled)
  if (msg.kind === 'readImage') return void readGuestImage(msg)
  if (msg.kind === 'cancelImage') {
    if (reading?.id === msg.id) reading.controller.abort()
    return
  }
  if (msg.kind === 'result') {
    if (!documentId || msg.documentId !== documentId) return
    const p = pending.get(msg.id)
    if (!p) return
    if (msg.continued) {
      // Official `callbackType: 'continued'`: deliver through the subscription
      // channel and keep the task alive for later pushes with the same id.
      deliver(p, msg.data, true, true)
      return
    }
    pending.delete(msg.id)
    deliver(p, msg.data, msg.ok && isOk(msg.data))
  } else if (msg.kind === 'endLocation') {
    if (msg.documentId === documentId && pending.get(msg.id)?.method === 'device.geolocation.start')
      pending.delete(msg.id)
  } else if (msg.kind === 'push') {
    if (msg.documentId !== documentId) return
    const p = pending.get(msg.id)
    if (p?.method === 'device.geolocation.start') deliver(p, msg.data, true, true)
  } else if (msg.kind === 'network') {
    // Chromium also changes its online state while the page is in the background.
    if (documentId && msg.documentId === documentId)
      callPage('subscribeHandler', msg.name, msg.data)
  } else if (msg.kind === 'location' || msg.kind === 'compass' || msg.kind === 'accelerometer') {
    // Unlike legacy continued replies the SDK owns the listeners. Never
    // broadcast sensor data to unrelated DOM listeners or a replacement page.
    if (!documentId || msg.documentId !== documentId || document.hidden) return
    callPage('subscribeHandler', msg.name, msg.data)
  } else if (msg.kind === 'event') {
    // A retained button gets a new listener after navigation. A queued click
    // from the previous document must not reach that listener.
    if (msg.name !== 'setSessionExpired' && (!documentId || msg.documentId !== documentId)) return
    // The H5 SDK subscribes by event name. Keep the DOM and named callback paths for
    // pages that use the bridge directly.
    if (
      msg.name === 'onLeftNavigationBarClick' ||
      msg.name === 'onRightNavigationBarClick' ||
      msg.name === 'onLeaveConfirmCancel'
    )
      callPage('subscribeHandler', msg.name, msg.data)
    inMainWorld(
      ((name: string, data: Record<string, unknown>) => {
        document.dispatchEvent(new CustomEvent(name, { detail: data }))
        const fn = (window as unknown as Record<string, unknown>)[name]
        if (typeof fn === 'function') (fn as (d: unknown) => void)(data)
      }) as never,
      [msg.name, msg.data]
    )
  } else if (msg.kind === 'mocks') {
    installRules(msg)
  }
})

// One in-memory read per document, before inline scripts. Bridge calls never
// block on IPC. If attaching failed, ready can still request the shell copy.
try {
  const initial = ipcRenderer.sendSync(
    GUEST_MOCK_SNAPSHOT,
    currentDocumentId()
  ) as GuestStartupSnapshot | null
  if (initial?.kind === 'mocks') {
    installRules(initial)
    setOfflineSimulation(initial.offlineSimulation)
  }
} catch {
  // Fall back to the asynchronous ready exchange.
}

function sanitise(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object') return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (JSAPI_CALLBACK_KEYS.has(k) || typeof v === 'function') continue
    try {
      out[k] = JSON.parse(JSON.stringify(v))
    } catch {
      /* drop non-serialisable values */
    }
  }
  return out
}

function mockObservation(name: string, args: Record<string, unknown>) {
  const contact = contactShape(name, args)
  if (contact) return { contact }
  const input = accessInput(name, args)
  if (input) return { accessInput: input }
  return undefined
}

function invoke(
  method: string | undefined,
  rawArgs: unknown,
  cbs: { onSuccess?: Callback; onFail?: Callback }
): void {
  const args = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>
  const id = ++seq
  const name = String(method)
  const p: Pending = { method: name }
  if (typeof cbs.onSuccess === 'function') p.onSuccess = cbs.onSuccess
  if (typeof cbs.onFail === 'function') p.onFail = cbs.onFail
  if (typeof args['onSuccess'] === 'function') p.onSuccess = args['onSuccess'] as Callback
  if (typeof args['onFailed'] === 'function') p.onFail = args['onFailed'] as Callback
  if (typeof args['onFail'] === 'function') p.onFail = args['onFail'] as Callback
  if (typeof args['success'] === 'function') p.onSuccess = args['success'] as Callback
  if (typeof args['fail'] === 'function') p.onFail = args['fail'] as Callback
  if (typeof args['onSuccess'] === 'string') p.successName = args['onSuccess']
  if (typeof args['onFailed'] === 'string') p.failName = args['onFailed']
  if (typeof args['callbackId'] === 'string' || typeof args['callbackId'] === 'number')
    p.callbackId = args['callbackId']

  // h5sdk.biz.navigation.setMenu first calls the bridge without a method.
  // Preserve the unsupported reply but never match a literal "undefined" rule
  // or record an invocation for a method the page did not name.
  if (method === undefined) {
    const result = jsapiFail(name, JSAPI_ERROR.NOT_SUPPORTED, 'not handler api ' + name)
    setTimeout(() => deliver(p, result, false), 0)
    return
  }
  if (isMockSyncMethod(name)) {
    // Official internal sync channel: the payload may carry a full mock list.
    const list = args['mockList'] ?? args['mockConfig'] ?? args['data']
    if (Array.isArray(list)) {
      mockRules = parseMockRules(list)
      ruleNumbers = undefined
      pageRules = true
      pageRuleRevision++
      revision = Math.max(revision, 0) // ignore a late ready response
    }
    setTimeout(() => deliver(p, { errMsg: `${name}:ok` }, true), 0)
    return
  }
  // Mock rule engine: an enabled rule whose apiName matches and whose paramRules all hit is
  // served locally, exactly like the official guest preload — the real bridge is not touched.
  // Use the isolated document's own origin even for a page-supplied list.
  const origin =
    (location.protocol === 'http:' || location.protocol === 'https:') &&
    globalThis.origin === location.origin
      ? location.origin
      : undefined
  const hit = matchMockRule(mockRules, name, args, origin)
  p.invocation = id
  if (hit) {
    setTimeout(() => deliver(p, hit.payload, hit.ok), 0)
    // Queue the callback first. A diagnostic is never a backend invocation and
    // must not carry a response, regular expression, rule name, or arguments.
    const index = mockRules.indexOf(hit.rule)
    const code = hit.payload.errorCode ?? hit.payload.errCode
    send({
      kind: 'ruleHit',
      id,
      ...mockObservation(name, args),
      ...(name === 'showToast' && args.icon === 'loading' ? { loading: true as const } : {}),
      ...(name === 'enableAccelerometer' && typeof args.enable === 'boolean'
        ? { acceleration: args.enable ? ('start' as const) : ('stop' as const) }
        : {}),
      documentId: currentDocumentId(),
      ...(pageRules
        ? { pageRuleRevision }
        : committedSnapshot && ruleNumbers?.[index] !== undefined
          ? { ruleRevision: revision }
          : {}),
      method: name.slice(0, 120),
      pageRule: pageRules,
      ruleNumber: ruleNumbers?.[index] ?? index + 1,
      ok: hit.ok,
      errorCode: !hit.ok && typeof code === 'number' && Number.isSafeInteger(code) ? code : null
    })
    return
  }

  pending.set(id, p)
  // The exact fixed mocks recognized here do not need the arguments or URL.
  // All other calls (including real auth) keep the normal dispatch path.
  const observation = mockObservation(name, args)
  const url = observation ? '' : location.href
  let signChange
  if (name === 'config') {
    try {
      signChange = configAddressChange(url, performance.getEntriesByType('navigation')[0]?.name)
    } catch {
      // A missing timing entry must never interrupt dispatch.
    }
  }
  send({
    kind: 'invoke',
    id,
    method: name,
    ...(observation ? { ...observation, params: {}, url: '' } : { params: sanitise(args), url }),
    ...(signChange && { signChange }),
    documentId: currentDocumentId(),
    ...(name === 'previewImage'
      ? {
          imageContext: {
            base: document.baseURI,
            documentId: currentDocumentId()
          }
        }
      : {})
  })
}

// iOS flavour: window.WebViewJavascriptBridge.invoke({ method, args })
contextBridge.exposeInMainWorld('WebViewJavascriptBridge', {
  invoke(e: { method: string; args?: unknown }) {
    invoke(e?.method, e?.args, {})
  },
  callHandler(method: string, args: unknown, callback?: Callback) {
    invoke(method, args, callback ? { onSuccess: callback, onFail: callback } : {})
  },
  registerHandler() {
    /* page → host handlers are not used by the JSSDK */
  }
})

// The PC SDK installs on/off and wraps invoke. A contextBridge-exposed object is
// frozen, so create its mutable wrapper in the page and proxy only the narrow call.
function invokePc(
  method: string,
  args: unknown,
  cbs?: { onSuccess?: Callback; onFail?: Callback }
) {
  invoke(method, args, cbs ?? {})
}
inMainWorld(
  ((call: typeof invokePc) => {
    Object.defineProperty(window, '__LarkPCSDK__', { value: { bridge: { invoke: call } } })
  }) as never,
  [invokePc]
)

// Android flavour: window.LkWebViewJavascriptBridge.callHandler(method, args, _, _, { onSuccess, onFail })
contextBridge.exposeInMainWorld('LkWebViewJavascriptBridge', {
  init() {
    // Android H5 SDK handshake. Requests already enter through callHandler.
  },
  callHandler(
    method: string,
    args: unknown,
    _a: unknown,
    _b: unknown,
    cbs?: { onSuccess?: Callback; onFail?: Callback; onFailed?: Callback }
  ) {
    const onFail = cbs?.onFail ?? cbs?.onFailed
    invoke(method, args, onFail ? { ...cbs, onFail } : (cbs ?? {}))
  },
  registerHandler() {
    /* no-op, mirrors official preload */
  }
})

function detectFlavor(): BridgeFlavor {
  const ua = navigator.userAgent
  if (ua.includes('iPhone') || ua.includes('iPad')) return 'ios'
  if (ua.includes('Macintosh') || ua.includes('Windows')) return 'pc'
  return 'android'
}

function announceReady(): void {
  inMainWorld(
    (() => {
      document.dispatchEvent(new Event('WebViewJavascriptBridgeReady'))
      document.dispatchEvent(new Event('LkWebViewJavascriptBridgeReady'))
    }) as never,
    []
  )
}

// Observe a single trusted edge gesture without covering the page or stealing
// scroll, editor, range-input or multi-touch events. Only the intent crosses IPC.
if (detectFlavor() !== 'pc' && process.isMainFrame) {
  let start: { id: number; x: number; y: number } | undefined
  const clear = () => {
    start = undefined
  }
  window.addEventListener(
    'touchstart',
    (e) => {
      clear()
      const point = e.touches[0]
      if (
        !e.isTrusted ||
        e.defaultPrevented ||
        e.touches.length !== 1 ||
        !point ||
        point.clientX < 0 ||
        point.clientX > 16 ||
        (e.target instanceof Element &&
          e.target.closest('input, textarea, select, button, [contenteditable]'))
      )
        return
      start = { id: point.identifier, x: point.clientX, y: point.clientY }
    },
    { passive: true }
  )
  window.addEventListener(
    'touchmove',
    (e) => {
      if (!start) return
      const point = e.touches[0]
      if (
        !e.isTrusted ||
        e.defaultPrevented ||
        e.touches.length !== 1 ||
        point?.identifier !== start.id ||
        point.clientX < start.x - 8 ||
        Math.abs(point.clientY - start.y) > 45
      )
        clear()
    },
    { passive: true }
  )
  window.addEventListener('touchcancel', clear, { passive: true })
  window.addEventListener(
    'touchend',
    (e) => {
      const origin = start
      clear()
      const point = e.changedTouches[0]
      if (
        !e.isTrusted ||
        e.defaultPrevented ||
        !origin ||
        !point ||
        e.touches.length ||
        point.identifier !== origin.id
      )
        return
      const dx = point.clientX - origin.x
      if (dx >= 72 && Math.abs(point.clientY - origin.y) * 2 < dx)
        send({ kind: 'edgeBack', documentId: currentDocumentId() })
    },
    { passive: true }
  )
}
// Observe Electron's actual cached state in the isolated world. This is an
// acknowledgement to the simulator, separate from the SDK's own JSAPI calls.
window.addEventListener(
  'visibilitychange',
  () => {
    const hidden = document.hidden
    if (document.visibilityState === (hidden ? 'hidden' : 'visible'))
      send({ kind: 'visibility', documentId: currentDocumentId(), hidden })
  },
  true
)
send({
  kind: 'ready',
  flavor: detectFlavor(),
  hasMockSnapshot: revision >= 0,
  hidden: document.hidden,
  documentId: currentDocumentId()
})
announceReady()
document.addEventListener('DOMContentLoaded', announceReady)
