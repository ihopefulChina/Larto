import { EventEmitter } from 'node:events'
import {
  BaseWindow,
  BrowserWindow,
  screen,
  webContents,
  WebContentsView,
  type WebContents
} from 'electron'
import type { IpcEvents, Rect } from '@shared/ipc'
import { localInspectorBounds, planInspectorBounds } from './window-sizes'
import {
  defaultLanguageScript,
  REFRESH_THEME_JS,
  INSPECT_HOOK_JS,
  INSPECT_MARK,
  NETWORK_READY,
  STOP_INSPECT_JS,
  THEME_CSS
} from './devtools-frontend'
import { createLogger } from './logger'

const log = createLogger('devtools')
const isBundledInspector = (url: string) =>
  url.split('?')[0] === 'devtools://devtools/bundled/devtools_app.html'

// Every committed frontend document has its own connection and network defaults.
// Keep only relative timings so smoke failures can be diagnosed without logging a URL.
class InspectorStartup {
  private readonly start = performance.now()
  readonly timings: Partial<Record<'committed' | 'loaded' | 'opened' | 'network', number>> = {}

  mark(stage: keyof InspectorStartup['timings']) {
    this.timings[stage] ??= Math.round(performance.now() - this.start)
  }
}

export interface DevToolsDockEvents {
  /** The frontend entered (true) or left (false) "select an element" mode. */
  'inspect-mode': [on: boolean]
  placement: [id: number, detached: boolean]
  frontend: [id: number, phase: IpcEvents['guest:devToolsFrontend']['phase']]
  networkDisrupted: [guest: WebContents, disconnected: boolean]
  /** Native view was re-attached after the frontend committed; sash can raise above it. */
  ready: []
}

/**
 * Hosts Chromium DevTools for the guest in a WebContentsView overlaid on the shell window.
 * `setDevToolsWebContents` requires a never-navigated WebContents, which a fresh
 * WebContentsView guarantees (a <webview> target is broken upstream: electron#15874).
 * The renderer owns layout and reports the placeholder bounds; we just mirror them.
 */
export class DevToolsDock extends EventEmitter<DevToolsDockEvents> {
  private view: WebContentsView | null = null
  private target: WebContents | null = null
  language: () => 'zh' | 'en-US' = () => 'en-US'
  private floating: BaseWindow | null = null
  private previousPopup?: Rect
  placementClient?: Parameters<typeof planInspectorBounds>[2]
  private moveRevision = 0
  private dockVisible = true
  private inspecting = false
  private stoppingInspection?: Promise<unknown>
  private inactive = false
  private networkHeld = false
  hasNetworkOverride?: (guest: WebContents) => boolean
  private startup?: InspectorStartup

  get startupTimings() {
    return this.startup ? { ...this.startup.timings } : null
  }

  private frontendOpened = false
  private parked = false
  private networkReady = Promise.resolve(false)
  private finishNetworkStartup?: (ready: boolean) => void
  private detachGuest: (() => void) | null = null
  /** Window the current view is attached to (for the zoom-transition re-attach hooks). */
  private ownerWin: BrowserWindow | null = null
  /** Last visible rect the renderer reported; the anchor for the post-zoom nudge. */
  private lastRect: Rect | null = null
  private nudgeTimer: ReturnType<typeof setTimeout> | null = null

  // Refresh the actual inspector. Recreating its view would drop the console
  // draft, panel state, breakpoints in progress and the current network log.
  refreshTheme(): void {
    const contents = this.webContents
    if (!contents || !isBundledInspector(contents.getURL())) return
    void contents.executeJavaScript(REFRESH_THEME_JS).catch(() => {
      if (this.webContents === contents) log.warn('devtools theme refresh unavailable')
    })
  }

  afterOpen?: (guest: WebContents) => Promise<void>
  private emulationReady: Promise<void> = Promise.resolve()

  get detached(): boolean {
    return this.floating !== null
  }

  /** Reparent the existing frontend. Opening a new DevTools session would
   * discard console input, network history, and the active inspection. */
  async move(
    id: number,
    action: 'detach' | 'dock' | 'focus',
    client = this.placementClient
  ): Promise<boolean> {
    const view = this.view
    const owner = this.ownerWin
    if (
      !view ||
      !owner ||
      owner.isDestroyed() ||
      this.parked ||
      this.target?.id !== id ||
      this.target.isDestroyed() ||
      view.webContents.isDestroyed()
    )
      return false
    if (action === 'dock') {
      this.moveRevision++
      if (this.floating) this.returnToDock(this.floating)
      return true
    }
    if (!this.frontendOpened) return false
    if (action !== 'focus' && action !== 'detach') return false
    if (!this.floating && action === 'focus') return false
    try {
      if (!this.floating) {
        const revision = ++this.moveRevision
        const display = () =>
          screen.getDisplayMatching(this.previousPopup ?? owner.getBounds()).workArea
        const area = display()
        const planned = await planInspectorBounds(area, this.previousPopup, client)
        if (
          revision !== this.moveRevision ||
          this.view !== view ||
          owner.isDestroyed() ||
          this.parked ||
          this.floating
        )
          return false
        // A monitor can be unplugged while the sidecar computes the bounds.
        const now = display()
        const changed =
          now.x !== area.x ||
          now.y !== area.y ||
          now.width !== area.width ||
          now.height !== area.height
        const bounds = changed ? localInspectorBounds(now, this.previousPopup) : planned.bounds
        log.debug('DevTools window placement: ' + (changed ? 'TypeScript' : planned.source))
        const popup = new BaseWindow({
          title: 'DevTools · Larto',
          show: false,
          autoHideMenuBar: true,
          ...bounds
        })
        this.floating = popup
        const resize = () => {
          if (popup !== this.floating || popup.isDestroyed() || view.webContents.isDestroyed())
            return
          const bounds = popup.getContentBounds()
          view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height })
        }
        popup.on('resize', resize)
        popup.once('close', () => this.returnToDock(popup, true))
        popup.once('closed', () => this.returnToDock(popup, true))
        owner.contentView.removeChildView(view)
        popup.contentView.addChildView(view)
        // When the shell tab gets hidden, Chromium may throttle the moved
        // frontend with the old host, leaving an empty or stale surface.
        view.webContents.setBackgroundThrottling(false)
        resize()
        view.setVisible(true)
        this.emit('placement', id, true)
      }
      if (this.floating.isMinimized()) this.floating.restore()
      this.floating.show()
      this.floating.focus()
      view.webContents.focus()
      return true
    } catch {
      log.warn('could not open the independent DevTools window')
      if (this.floating) this.returnToDock(this.floating)
      return false
    }
  }

  private returnToDock(popup: BaseWindow, closing = false) {
    if (this.floating !== popup) return
    if (!popup.isDestroyed()) this.previousPopup = popup.getNormalBounds()
    const view = this.view
    const owner = this.ownerWin
    this.floating = null
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.setBackgroundThrottling(true)
      view.setVisible(false)
      if (!popup.isDestroyed() && popup.contentView.children.includes(view))
        popup.contentView.removeChildView(view)
      if (owner && !owner.isDestroyed() && this.target && !this.target.isDestroyed()) {
        if (!owner.contentView.children.includes(view)) owner.contentView.addChildView(view)
        if (this.lastRect) this.setBounds(this.lastRect, this.dockVisible)
        this.emit('ready')
        this.emit('placement', this.target.id, false)
      }
    }
    if (!closing && !popup.isDestroyed()) popup.destroy()
  }

  get isOpen(): boolean {
    return !!this.view && !this.parked
  }

  get webContents(): WebContents | null {
    if (!this.view || this.view.webContents.isDestroyed()) return null
    return this.view.webContents
  }

  /** Observe the current inspector without opening, pinning or changing it.
   * Closing or replacing it before the first network command cancels the wait. */
  networkInitialization(guest: WebContents): Promise<boolean> | undefined {
    return this.target === guest && this.view ? this.networkReady : undefined
  }

  get state() {
    return {
      open: this.isOpen,
      bounds: this.view && !this.parked ? this.view.getBounds() : null,
      visible: this.view ? this.view.getVisible() : false,
      url:
        this.view && !this.view.webContents.isDestroyed() ? this.view.webContents.getURL() : null,
      // isDevToolsOpened() reports false for a connected WebContentsView.
      // A tab switch hides the view without disconnecting the inspector.
      targetOpen: this.frontendOpened && !!this.target && !this.target.isDestroyed()
    }
  }

  /** A workspace contains exactly the main window. A detached frontend
   * reports visible=true and coordinates relative to its own window. */
  workspacePanel(win: BrowserWindow) {
    const view = this.view
    if (
      !view ||
      this.ownerWin !== win ||
      !this.dockVisible ||
      this.inactive ||
      this.floating ||
      this.parked ||
      !this.frontendOpened ||
      !view.getVisible() ||
      !win.contentView.children.includes(view) ||
      !this.target ||
      this.target.isDestroyed() ||
      view.webContents.isDestroyed() ||
      !isBundledInspector(view.webContents.getURL())
    )
      return null
    return { contents: view.webContents, bounds: view.getBounds() }
  }

  /** PNG of the DevTools frontend (it is a separate compositor layer, invisible to shell captures). */
  async capture(): Promise<Electron.NativeImage | null> {
    if (this.parked || !this.view || this.view.webContents.isDestroyed()) return null
    return this.view.webContents.capturePage()
  }

  open(win: BrowserWindow, guestId: number, bounds: Rect, retry = false): Promise<void> {
    const guest = webContents.fromId(guestId)
    if (!guest) throw new Error(`guest webContents ${guestId} not found`)
    // Hiding a panel normally parks a network-held view. An explicit
    // reconnect must replace a stalled frontend even if that session is held.
    if (retry && this.target === guest && !this.frontendOpened) {
      this.parked = this.inactive = false
      this.lastRect = bounds
      this.dockVisible = true
      return this.reopenDisconnected(win, guest)
    }
    this.parked = false
    this.inactive = false
    this.openNow(win, guest, bounds)
    this.emit(
      'frontend',
      guest.id,
      this.frontendOpened
        ? 'ready'
        : this.startup?.timings.loaded !== undefined
          ? 'connecting'
          : 'loading'
    )
    return this.emulationReady
  }

  /** Chrome sets its own network defaults after devtools-opened and clears
   * navigator overrides on disconnect. Keep one target session throughout
   * a simulation, including when the inspector pane is hidden. */
  async holdNetwork(
    win: BrowserWindow,
    guest: WebContents,
    signal?: AbortSignal
  ): Promise<boolean> {
    if (signal?.aborted) return false
    if (this.target !== guest || !this.view) {
      this.openNow(win, guest, { x: 0, y: 0, width: 1, height: 1 })
      this.parked = true
      this.view?.setVisible(false)
    }
    this.networkHeld = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // A cold frontend took over 50 s to open under Rosetta. Its default network
    // commands arrived *after* devtools-opened. Wait for the actual marker
    // even when the inspector is already visible, with a short post-open cap.
    let onOpened: (() => void) | undefined
    let cancel: (() => void) | undefined
    try {
      const ready = await Promise.race([
        this.networkReady,
        new Promise<boolean>((resolve) => {
          cancel = () => resolve(false)
          signal?.addEventListener('abort', cancel, { once: true })
          if (signal?.aborted) return cancel()
          const timeout = () => {
            log.warn('timed out waiting for inspector network defaults')
            resolve(false)
          }
          onOpened = () => {
            clearTimeout(timer)
            timer = setTimeout(timeout, 5000)
          }
          if (this.frontendOpened) onOpened()
          else {
            timer = setTimeout(timeout, 90_000)
            guest.once('devtools-opened', onOpened)
          }
        })
      ])
      return ready && !signal?.aborted && this.target === guest && this.networkHeld
    } finally {
      clearTimeout(timer)
      if (cancel) signal?.removeEventListener('abort', cancel)
      if (onOpened) guest.off('devtools-opened', onOpened)
    }
  }

  releaseNetwork(guest: WebContents) {
    if (this.target !== guest || !this.networkHeld) return
    this.networkHeld = false
    if (this.parked) this.closeNow()
  }

  private openNow(
    win: BrowserWindow,
    guest: WebContents,
    bounds: Rect,
    detachWhenReady = false
  ): void {
    if (this.view && this.target === guest) {
      this.setBounds(bounds, true)
      return
    }
    this.closeNow()
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    view.setBackgroundColor('#00000000')
    view.setVisible(false)
    win.contentView.addChildView(view)
    this.watchWindowTransition(win)
    this.lastRect = bounds
    this.dockVisible = true
    view.setBounds(roundRect(bounds))
    // The frontend reads preferences before dom-ready. Do not wait for
    // did-finish-load or touch the guest's main world.
    const frontend = view.webContents
    this.startup = new InspectorStartup()
    let reloading = false
    frontend.on('did-navigate', (_event, url) => {
      if (this.view !== view || !this.startup || !isBundledInspector(url)) return
      if (this.startup.timings.committed !== undefined) {
        // A refresh reuses the native view but not the old page connection.
        // Expose retry even if the new document never finishes loading.
        reloading = true
        // Pending bounds belong to the previous document, even if the
        // replacement connects on the same native view before they arrive.
        this.moveRevision++
        this.startup = new InspectorStartup()
        this.frontendOpened = false
        view.setVisible(false)
        this.floating?.hide()
        if (!this.parked) this.emit('frontend', guest.id, 'loading')
        this.setInspecting(false)
        this.resetNetworkStartup()
      }
      this.startup.mark('committed')
      const language = this.language()
      if (language !== 'en-US') {
        void frontend.mainFrame
          .executeJavaScript(defaultLanguageScript(language))
          .catch(() => log.warn('devtools language default unavailable'))
      }
      // WebContents.executeJavaScript waits for load. The frontend can send
      // its one-off Network.overrideNetworkState before that callback runs.
      void frontend.mainFrame.executeJavaScript(INSPECT_HOOK_JS).catch(() => {
        // The native host may be missing at commit. Retry on did-finish-load.
      })
    })
    this.view = view
    this.target = guest
    this.networkHeld = this.hasNetworkOverride?.(guest) ?? false
    this.resetNetworkStartup()
    const markOpened = () => {
      if (this.view !== view || this.frontendOpened || reloading) return
      this.frontendOpened = true
      this.startup?.mark('opened')
      if (!this.floating && this.lastRect) this.setBounds(this.lastRect, this.dockVisible)
      if (!this.parked) this.emit('frontend', guest.id, 'ready')
      if (this.floating) {
        view.setVisible(true)
        this.floating.showInactive()
        this.emit('placement', guest.id, true)
      } else if (detachWhenReady && !this.parked) void this.move(guest.id, 'detach')
      // After restoring the popup, the user's next docking choice wins.
      detachWhenReady = false
      log.debug(`devtools frontend opened for wc#${guest.id}`)
    }
    const onGone = () => {
      if (this.view === view) this.closeNow()
    }
    const lost = () => {
      if (this.view !== view) return
      const held = this.networkHeld
      const parked = this.parked
      this.closeNow()
      if (guest.isDestroyed() || win.isDestroyed()) return
      if (held) this.emit('networkDisrupted', guest, true)
      if (!parked) this.emit('frontend', guest.id, 'lost')
    }
    guest.once('devtools-opened', markOpened)
    guest.once('destroyed', onGone)
    guest.once('devtools-closed', lost)
    frontend.once('destroyed', lost)
    frontend.once('render-process-gone', lost)
    frontend.on('did-fail-load', (_event, _code, _message, _url, mainFrame) => {
      if (mainFrame) lost()
    })
    this.detachGuest = () => {
      guest.off('devtools-opened', markOpened)
      guest.off('destroyed', onGone)
      guest.off('devtools-closed', lost)
      frontend.off('destroyed', lost)
      frontend.off('render-process-gone', lost)
    }
    frontend.on('console-message', (event) => {
      if (this.view !== view) return
      if (event.message === NETWORK_READY) {
        if (!this.finishNetworkStartup) return
        this.startup?.mark('network')
        log.debug(`devtools network defaults ready for wc#${guest.id}`)
        // A replacement frontend may clear the simulated navigator state.
        if (this.hasNetworkOverride?.(guest)) this.emit('networkDisrupted', guest, false)
        this.finishNetworkStartup?.(true)
        this.finishNetworkStartup = undefined
      }
      if (!event.message.startsWith(INSPECT_MARK)) return
      const on = event.message.slice(INSPECT_MARK.length) === 'on'
      if (on && ((this.inactive && !this.floating) || this.parked)) this.stopInspecting()
      else this.setInspecting(on)
    })
    try {
      guest.setDevToolsWebContents(frontend)
      guest.openDevTools({ mode: 'detach', activate: false })
    } catch (error) {
      lost()
      throw error
    }
    if (this.view !== view) return
    // Do not wait for Chromium's UI before applying the first mobile viewport.
    this.emulationReady =
      this.afterOpen?.(guest).catch((err) => {
        log.warn('could not restore emulation after opening DevTools', err)
      }) ?? Promise.resolve()
    log.info(`devtools docked for wc#${guest.id}`)
    // The devtools:// frontend commits in a new RenderWidgetHostView that stays hidden
    // (document.visibilityState === 'hidden', no frames, capturePage fails) until the native
    // view is re-attached to the window. Re-attaching once after load makes it paint normally.
    frontend.on('did-finish-load', () => {
      if (this.view !== view || frontend.isDestroyed() || !isBundledInspector(frontend.getURL()))
        return
      const startup = this.startup
      if (!startup) return
      startup.mark('loaded')
      if (!this.frontendOpened && !this.parked) this.emit('frontend', guest.id, 'connecting')
      if (reloading) {
        // A hosted frontend has no native connection. A second refresh can
        // commit on the same WebContents while this check is still pending.
        void frontend
          .executeJavaScript('globalThis.InspectorFrontendHost?.isHostedMode?.() !== false')
          .then((disconnected) => {
            if (this.startup !== startup || guest.isDestroyed() || win.isDestroyed()) return
            if (disconnected) return this.reopenDisconnected(win, guest)
            reloading = false
            markOpened()
          })
          .catch(() => {
            if (this.startup === startup) lost()
          })
      }
      const host = this.floating ?? win
      if (host.isDestroyed()) return
      host.contentView.removeChildView(view)
      host.contentView.addChildView(view)
      view.webContents
        .insertCSS(THEME_CSS)
        .catch((err) => log.warn('devtools theme css failed', err))
      view.webContents
        .executeJavaScript(INSPECT_HOOK_JS)
        .catch((err) => log.warn('devtools inspect hook failed', err))
      this.emit('ready')
    })
  }

  private async reopenDisconnected(win: BrowserWindow, guest: WebContents) {
    const bounds = this.lastRect
    if (!bounds) return
    const { parked, networkHeld, detached } = this
    // During frontend reload Electron still points to the old WebContents
    // even when isDevToolsOpened() is false. The next binding will be lost
    // if we open a replacement before devtools-closed.
    const previous = guest.devToolsWebContents
    const closed =
      previous &&
      new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timeout)
          guest.off('destroyed', finish)
          guest.off('devtools-closed', finish)
          resolve()
        }
        const timeout = setTimeout(finish, 3000)
        guest.once('destroyed', finish)
        guest.once('devtools-closed', finish)
      })
    this.closeNow()
    const revision = this.moveRevision
    if (networkHeld) this.emit('networkDisrupted', guest, true)
    if (!parked) this.emit('frontend', guest.id, 'loading')
    if (closed) await closed
    if (parked || revision !== this.moveRevision || win.isDestroyed() || guest.isDestroyed()) return
    if (previous && guest.devToolsWebContents === previous) {
      this.emit('frontend', guest.id, 'lost')
      return
    }
    try {
      const { dockVisible, inactive } = this
      const rect = this.lastRect ?? bounds
      this.openNow(win, guest, rect, detached)
      this.setBounds(rect, dockVisible, inactive)
      await this.emulationReady
    } catch {
      log.warn('could not reconnect reloaded DevTools')
    }
  }

  private resetNetworkStartup() {
    this.finishNetworkStartup?.(false)
    this.networkReady = new Promise((resolve) => {
      this.finishNetworkStartup = resolve
    })
  }

  private setInspecting(on: boolean): void {
    this.stoppingInspection = undefined
    if (this.inspecting === on) return
    this.inspecting = on
    this.emit('inspect-mode', on)
  }

  private stopInspecting(): void {
    if (this.stoppingInspection) return
    const frontend = this.view?.webContents
    if (!frontend || frontend.isDestroyed()) return this.setInspecting(false)
    // DevTools can consume touchstart/end even after maxTouchPoints is back
    // to 5. Restore touch on its actual Overlay.setInspectMode("none") signal.
    // Fall back on completion if there was no active action or the hook failed.
    const pending = frontend.executeJavaScript(STOP_INSPECT_JS)
    this.stoppingInspection = pending
    void pending
      .catch(() => log.warn('could not exit element selection'))
      .finally(() => {
        if (this.stoppingInspection === pending) this.setInspecting(false)
      })
  }

  setBounds(bounds: Rect, visible: boolean, inactive?: boolean): void {
    if (this.parked) return
    // Overlays temporarily hide the frontend. Only switching the actual
    // dock tab should exit element selection and restore guest touch input.
    if (inactive !== undefined) this.inactive = inactive
    this.dockVisible = visible
    this.lastRect = bounds
    if (this.floating) return
    if (this.inactive && this.inspecting) this.stopInspecting()
    if (!this.view) return
    // Only touch the native view when something changed: re-applying identical bounds resets
    // the compositor surface and, since an idle DevTools UI produces no new frame, capturePage
    // then fails with "Current display surface not available for capture".
    const show = visible && this.frontendOpened && !this.inactive
    if (this.view.getVisible() !== show) this.view.setVisible(show)
    if (!visible) return
    const next = roundRect(bounds)
    const cur = this.view.getBounds()
    if (
      cur.x !== next.x ||
      cur.y !== next.y ||
      cur.width !== next.width ||
      cur.height !== next.height
    )
      this.view.setBounds(next)
  }

  /**
   * macOS zoom (double-click title bar) and native fullscreen animate the window frame while
   * the renderer keeps reporting placeholder bounds; `setBounds` calls that land inside the
   * animation can leave the child view with a scaled or offset *displayed* frame even though
   * the stored frame is correct. The user sees the panel shifted over the toolbar until the
   * next real bounds change. These events fire only for animated transitions — never for plain
   * resize drags — so a one-shot corrective nudge after the transition cannot disturb them.
   */
  private watchWindowTransition(win: BrowserWindow): void {
    if (this.ownerWin === win) return
    this.ownerWin = win
    win.once('closed', this.ownerClosed)
    win.on('maximize', this.onWindowTransition)
    win.on('unmaximize', this.onWindowTransition)
    win.on('enter-full-screen', this.onWindowTransition)
    win.on('leave-full-screen', this.onWindowTransition)
  }

  private unwatchWindowTransition(): void {
    const win = this.ownerWin
    if (this.nudgeTimer) {
      clearTimeout(this.nudgeTimer)
      this.nudgeTimer = null
    }
    if (!win || win.isDestroyed()) {
      this.ownerWin = null
      return
    }
    win.off('closed', this.ownerClosed)
    win.off('maximize', this.onWindowTransition)
    win.off('unmaximize', this.onWindowTransition)
    win.off('enter-full-screen', this.onWindowTransition)
    win.off('leave-full-screen', this.onWindowTransition)
    this.ownerWin = null
  }

  private ownerClosed = () => {
    this.previousPopup = undefined
    this.closeNow()
  }

  private onWindowTransition = (): void => {
    if (this.nudgeTimer) clearTimeout(this.nudgeTimer)
    // Zoom and fullscreen animations run ~300-400ms; wait them out, then force re-layout.
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null
      this.nudge()
    }, 500)
  }

  /** Force two real frame changes (bypassing the same-rect short circuit) after a transition. */
  private nudge(): void {
    const view = this.view
    const rect = this.lastRect
    if (this.floating || !view || view.webContents.isDestroyed() || !view.getVisible() || !rect)
      return
    const next = roundRect(rect)
    view.setBounds({ ...next, width: next.width + 1 })
    setTimeout(() => {
      if (
        !this.floating &&
        this.view === view &&
        !view.webContents.isDestroyed() &&
        this.lastRect === rect
      )
        view.setBounds(next)
    }, 20)
  }

  close(): void {
    this.moveRevision++
    if (this.floating) this.returnToDock(this.floating)
    if (this.networkHeld && this.target && !this.target.isDestroyed() && this.view) {
      this.parked = true
      if (this.inspecting) this.stopInspecting()
      this.view.setVisible(false)
      return
    }
    this.closeNow()
  }

  private closeNow(): void {
    this.moveRevision++
    // BaseWindow does not dispose its WebContentsView. Release the popup
    // separately, then follow the ordinary frontend/target shutdown below.
    const popup = this.floating
    this.floating = null
    if (popup && !popup.isDestroyed()) {
      this.previousPopup = popup.getNormalBounds()
      if (this.view && popup.contentView.children.includes(this.view))
        popup.contentView.removeChildView(this.view)
      popup.destroy()
    }
    this.finishNetworkStartup?.(false)
    this.finishNetworkStartup = undefined
    this.startup = undefined
    this.frontendOpened = false
    this.networkHeld = this.parked = false
    const view = this.view
    const target = this.target
    const owner = this.ownerWin
    const frontend = view?.webContents
    this.view = null
    this.target = null
    this.lastRect = null
    this.unwatchWindowTransition()
    this.detachGuest?.()
    this.detachGuest = null
    this.setInspecting(false)
    if (!view) return
    try {
      if (target && !target.isDestroyed()) target.closeDevTools()
    } catch (err) {
      log.warn('closeDevTools failed', err)
    }
    // WebContentsView.webContents is already absent when Chromium closed
    // the frontend itself. The native child must still be detached.
    if (owner && !owner.isDestroyed() && owner.contentView.children.includes(view))
      owner.contentView.removeChildView(view)
    if (frontend && !frontend.isDestroyed()) frontend.close()
  }
}

function roundRect(r: Rect): Rect {
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.max(0, Math.round(r.width)),
    height: Math.max(0, Math.round(r.height))
  }
}

export const devToolsDock = new DevToolsDock()
