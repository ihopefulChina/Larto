import { randomUUID } from 'node:crypto'
import { BrowserWindow, dialog, screen, session } from 'electron'
import { translate } from '@shared/i18n'
import type { JsapiBackendRequest, JsapiBackendResponse } from '@shared/ipc'
import { JSAPI_ERROR, jsapiFail, okMsg } from '@shared/jsapi'
import type { PreviewIssue } from '@shared/jsapi-diagnostics'
import type { ProxySettings, ResolvedLanguage } from '@shared/settings'
import { guestManager } from './guest'
import { transportIssue } from './network-log'
import { permissionOrigin } from './permissions'
import { previewSize, previewTarget } from './preview-plan'
import { applyProxyToSession } from './proxy'
import type { RustSidecarClient } from './rust-sidecar'

function fail(code: number, message: string, previewIssue?: PreviewIssue): JsapiBackendResponse {
  return {
    ok: false,
    data: jsapiFail('openSchema', code, message),
    ...(previewIssue && { previewIssue })
  }
}

// loadURL rejects ERR_ABORTED when a page replaces itself before its first
// load event. It can also resolve on a subframe's fragment change while the
// main response is incomplete. Require a same-origin main-frame commit and
// its load event in both cases, since even Chromium error pages can finish.
async function loadPreview(
  win: BrowserWindow,
  target: URL,
  diagnose: (issue: PreviewIssue) => void
) {
  const contents = win.webContents
  const requests = contents.session.webRequest
  const origin = target.origin
  const allowed = (url: string) => previewTarget(url)?.origin === origin
  let starts = 0
  let committed = false
  let finish!: (ok: boolean) => void
  const mainFrameLoaded = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  const blocked = (issue: PreviewIssue) => {
    diagnose(issue)
    finish(false)
  }
  const guard = (event: { url: string; isMainFrame: boolean; preventDefault(): void }) => {
    if (!allowed(event.url)) {
      if (event.isMainFrame) blocked('redirect')
      event.preventDefault()
    }
  }
  contents.on('will-frame-navigate', guard)
  contents.on('will-redirect', guard)
  requests.onBeforeRequest((details, respond) => {
    const frame = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame'
    const cancel = frame && !allowed(details.url)
    if (cancel && details.resourceType === 'mainFrame') blocked('redirect')
    respond({ cancel })
  })
  requests.onResponseStarted(({ resourceType, statusCode, responseHeaders }) => {
    if (resourceType !== 'mainFrame') return
    if (statusCode === 204 || statusCode === 205) blocked('empty')
    else if (
      statusCode >= 200 &&
      statusCode < 300 &&
      Object.entries(responseHeaders ?? {}).some(
        ([header, values]) =>
          header.toLowerCase() === 'content-disposition' &&
          values.some((value) => /^\s*attachment(?:\s*;|\s*$)/i.test(value))
      )
    )
      blocked('download')
  })
  const start = (event: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (event.isMainFrame && !event.isSameDocument) {
      starts++
      committed = false
    }
  }
  const commit = (_event: Electron.Event, url: string) => {
    committed = allowed(url)
  }
  const failed = (
    _event: Electron.Event,
    code: number,
    description: string,
    _url: string,
    main: boolean
  ) => {
    if (!main || code === -3) return
    const issue = transportIssue(description)
    if (issue) diagnose(issue)
    else if (committed) diagnose('partial')
    finish(false)
  }
  const ready = () => {
    if (committed) finish(true)
  }
  const stop = () => {
    if (starts > 0) finish(false)
  }
  contents.on('did-start-navigation', start)
  contents.on('did-navigate', commit)
  contents.on('did-fail-provisional-load', failed)
  // Interrupted response bodies may only emit did-fail-load, with an empty description.
  contents.on('did-fail-load', failed)
  contents.on('did-finish-load', ready)
  contents.on('did-stop-loading', stop)
  contents.once('destroyed', stop)
  try {
    await win.loadURL(target.href).catch((error: unknown) => {
      if (
        starts < 2 ||
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'ERR_ABORTED'
      )
        throw error
    })
    if (!(await mainFrameLoaded)) return false
    return !win.isDestroyed() && committed && allowed(contents.getURL())
  } finally {
    requests.onResponseStarted(null)
    contents.off('did-start-navigation', start)
    contents.off('did-navigate', commit)
    contents.off('did-fail-provisional-load', failed)
    contents.off('did-fail-load', failed)
    contents.off('did-finish-load', ready)
    contents.off('did-stop-loading', stop)
    contents.off('destroyed', stop)
  }
}

/** A single user-confirmed, disposable web preview. Never share the authenticated
 * webview partition, inject its bridge or pass guest URLs to an OS handler. */
export class WebPreview {
  private pending?: AbortController
  private window?: BrowserWindow

  close() {
    this.pending?.abort()
    this.pending = undefined
    this.window?.destroy()
    this.window = undefined
  }

  async open(
    parent: BrowserWindow,
    { documentId, params }: JsapiBackendRequest,
    lang: ResolvedLanguage,
    proxy: ProxySettings,
    client?: RustSidecarClient
  ): Promise<JsapiBackendResponse> {
    const canceled = () => fail(JSAPI_ERROR.USER_CANCEL, 'preview canceled')
    const guest = guestManager.contents
    const source = guest && permissionOrigin(guest.getURL())
    if (!source || !guest || !documentId) return canceled()
    if (this.pending || this.window) return fail(JSAPI_ERROR.NOT_SUPPORTED, 'preview busy', 'busy')
    if (params.external === true)
      return fail(JSAPI_ERROR.NOT_SUPPORTED, 'external applications are disabled', 'external')
    const target = previewTarget(params.schema)
    if (!target || (params.external !== undefined && params.external !== false))
      return fail(JSAPI_ERROR.INVALID_PARAM, 'expected an HTTP(S) link without credentials')
    const controller = new AbortController()
    const { signal } = controller
    const current = () =>
      !signal.aborted &&
      !parent.isDestroyed() &&
      !guest.isDestroyed() &&
      guestManager.isCurrentDocument(parent.webContents, guest.id, documentId) &&
      !guest.isLoadingMainFrame() &&
      permissionOrigin(guest.getURL()) === source
    if (!current()) return canceled()
    this.pending = controller
    let win: BrowserWindow | undefined
    let loaded = false
    let timer: NodeJS.Timeout | undefined
    let issue: PreviewIssue | undefined
    // An Electron operation can outlive the document, even after aborting a
    // native dialog. Only this invocation may resume or create its child window.
    let interrupt!: () => void
    const stopped = new Promise<never>((_, reject) => {
      interrupt = () => reject(new Error('preview stopped'))
    })
    signal.addEventListener('abort', interrupt, { once: true })
    const wait = <T>(task: Promise<T>) => Promise.race([task, stopped])
    try {
      const platform = guestManager.currentDevice.platform
      const bounds = parent.getBounds()
      const size = await wait(
        previewSize(
          platform,
          platform === 'pc' ? bounds : guestManager.currentViewport,
          screen.getDisplayMatching(bounds).workArea,
          params.options,
          client
        )
      )
      if (!current()) return canceled()
      if (!size) return fail(JSAPI_ERROR.INVALID_PARAM, 'invalid window options')
      const title = translate(lang, 'schema.title')
      const answer = await wait(
        dialog.showMessageBox(parent, {
          type: 'question',
          title,
          message: translate(lang, 'schema.question'),
          detail: [source, '↓', target.origin, '', translate(lang, 'schema.isolated')].join('\n'),
          buttons: [translate(lang, 'common.cancel'), translate(lang, 'schema.open')],
          defaultId: 0,
          cancelId: 0,
          signal
        })
      )
      if (answer.response !== 1 || !current()) return canceled()

      const partition = session.fromPartition('preview-' + randomUUID(), { cache: false })
      issue = 'proxySetup'
      timer = setTimeout(() => {
        issue = issue === 'proxySetup' ? 'proxyTimeout' : 'loadTimeout'
        interrupt()
      }, 15000)
      await wait(applyProxyToSession(partition, proxy))
      if (!current()) return canceled()
      issue = undefined
      partition.setPermissionCheckHandler(() => false)
      partition.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
      partition.setDisplayMediaRequestHandler((_request, respond) => respond({}))
      partition.on('will-download', (event) => event.preventDefault())
      win = new BrowserWindow({
        parent,
        show: false,
        ...size,
        autoHideMenuBar: true,
        fullscreenable: false,
        title: title + ' · ' + target.origin,
        webPreferences: {
          session: partition,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          webviewTag: false,
          devTools: false,
          disableDialogs: true,
          navigateOnDragDrop: false
        }
      })
      this.window = win
      win.removeMenu()
      win.once('closed', () => {
        if (this.window === win) this.window = undefined
        partition.webRequest.onBeforeRequest(null)
        void partition.clearData().catch(() => undefined)
      })
      const contents = win.webContents
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.on('page-title-updated', (event) => event.preventDefault())
      contents.on('will-prevent-unload', (event) => event.preventDefault())
      const ready = await wait(
        loadPreview(win, target, (kind) => {
          issue ??= kind
        })
      )
      if (!current()) return canceled()
      if (!ready) return fail(JSAPI_ERROR.NETWORK, 'preview unavailable', issue)
      win.show()
      loaded = true
      return { ok: true, data: { errMsg: okMsg('openSchema') } }
    } catch (error) {
      if (!current()) return canceled()
      if (error instanceof Error && 'code' in error) issue ??= transportIssue(error.code)
      return fail(JSAPI_ERROR.NETWORK, 'preview unavailable', issue)
    } finally {
      signal.removeEventListener('abort', interrupt)
      clearTimeout(timer)
      if (!loaded && win && !win.isDestroyed()) win.destroy()
      if (this.pending === controller) this.pending = undefined
    }
  }
}
