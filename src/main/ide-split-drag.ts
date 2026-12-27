import { screen, WebContentsView, type InputEvent, type WebContents } from 'electron'
import {
  clampSimulatorColumnWidth,
  isSplitPress,
  isSplitRelease,
  sameIdeSplitLayout,
  sashViewBounds,
  type IdeSplitLayout,
  type SplitPointer
} from '@shared/ide-split'
import type { SettingsStore } from './store'
import { getMainWindow, sendToRenderer } from './window'

/**
 * Official-style column sash: a native 10px strip in the gap between the
 * simulator column and DevTools. The strip is only a hit target; its mark
 * stays transparent. Press starts a drag and hides the mark so a painted
 * mark cannot stay parked over the phone. The sash view stays
 * mounted (mouseup must not be lost) and a full-window overlay follows
 * the screen cursor until mouseup. While a shell menu or modal covers the
 * strip, the view is detached so it cannot paint above that DOM.
 */
export class IdeSplitController {
  private layout: IdeSplitLayout | null = null
  private seed: { startX: number; startWidth: number; latest: number } | null = null
  private sash: WebContentsView | null = null
  private overlay: WebContentsView | null = null
  private ticker: ReturnType<typeof setInterval> | null = null
  private readonly hooked = new WeakSet<WebContents>()
  private readonly ready = new WeakSet<WebContents>()
  private blurWin: Electron.BrowserWindow | null = null

  constructor(
    private readonly settings: SettingsStore,
    private readonly hint: () => string
  ) {
    settings.on('change', (_next, keys) => {
      if (keys.includes('language')) this.setSashMark(!this.seed)
    })
  }

  setLayout(layout: IdeSplitLayout): void {
    // Editing a custom device invalidates the measured zoom even if the
    // renderer reports exactly the same geometry for the updated device.
    if (layout.fit) this.settings.reportAutoFit(layout.fit.deviceId, layout.fit.zoom)
    if (this.layout && sameIdeSplitLayout(this.layout, layout)) return
    this.layout = layout
    if (!layout.enabled || layout.covered) {
      this.end('cancel')
      this.hideSash()
      return
    }
    this.syncSash()
    this.watchBlur()
  }

  refreshHooks(): void {
    if (this.sash) this.hook(this.sash.webContents, 'sash')
    if (this.overlay) this.hook(this.overlay.webContents, 'overlay')
    const win = getMainWindow()
    if (win && !win.isDestroyed()) this.hook(win.webContents, 'window')
    this.syncSash()
  }

  handleRendererPointer(type: SplitPointer): void {
    if (type === 'down') this.begin()
    else if (type === 'move' && this.seed) this.track()
    else if (type === 'up') this.end('commit')
    else if (type === 'cancel') this.end('cancel')
  }

  private watchBlur(): void {
    const win = getMainWindow()
    if (!win || this.blurWin === win) return
    this.blurWin?.off('blur', this.onBlur)
    this.blurWin = win
    win.on('blur', this.onBlur)
    this.hook(win.webContents, 'window')
  }

  private readonly onBlur = (): void => {
    this.end('cancel')
  }

  private hook(wc: WebContents, role: 'sash' | 'overlay' | 'window'): void {
    if (wc.isDestroyed() || this.hooked.has(wc)) return
    this.hooked.add(wc)
    const onKey = (event: Electron.Event, input: Electron.Input) => {
      if (this.seed && input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        this.end('cancel')
      }
    }
    const onInput = (_event: Electron.Event, input: InputEvent) => {
      if (input.type === 'pointerCancel') {
        this.end('cancel')
        return
      }
      if (!isSplitPress(input.type) && !isSplitRelease(input.type)) return
      if (
        'button' in input &&
        input.button !== undefined &&
        input.button !== 'left' &&
        input.button !== 0
      )
        return
      if (isSplitRelease(input.type)) {
        this.end('commit')
        return
      }
      if (role !== 'sash' || !this.ready.has(wc)) return
      if ('clickCount' in input && Number(input.clickCount) >= 2) this.end('reset')
      else this.begin()
    }
    wc.on('before-input-event', onKey)
    wc.on('input-event', onInput)
    if (role !== 'window') {
      wc.once('did-finish-load', () => {
        this.ready.add(wc)
        if (role === 'sash') this.setSashMark(!this.seed)
      })
      if (wc.getURL() && !wc.isLoading()) this.ready.add(wc)
    }
    wc.once('destroyed', () => {
      wc.off('input-event', onInput)
      wc.off('before-input-event', onKey)
    })
  }

  private screenX(): number {
    return screen.getCursorScreenPoint().x
  }

  private begin(): void {
    const layout = this.layout
    if (!layout?.enabled || layout.covered || this.seed) return
    this.seed = {
      startX: this.screenX(),
      startWidth: layout.columnWidth,
      latest: layout.columnWidth
    }
    this.setSashMark(false)
    this.showOverlay()
    this.startTicker()
    this.emit(layout.columnWidth, true)
  }

  private currentWidth(): number | null {
    const seed = this.seed
    if (!this.layout || !seed) return null
    return clampSimulatorColumnWidth(
      seed.startWidth + this.screenX() - seed.startX,
      this.layout.panelWidth
    )
  }

  private track(): void {
    const next = this.currentWidth()
    if (!this.seed || next === null || next === this.seed.latest) return
    this.seed.latest = next
    this.emit(next, true)
  }

  private end(action: 'commit' | 'cancel' | 'reset'): void {
    const seed = this.seed
    if (action === 'reset') {
      if (!this.layout?.enabled || this.layout.covered) return
    } else if (!seed) return

    // Release can precede the first tick. A click or a drag back to the
    // starting point must preserve automatic sizing and any clamped preference.
    const width = action === 'commit' ? this.currentWidth() : null
    this.stopTicker()
    this.hideOverlay()
    this.seed = null
    this.syncSash()
    this.setSashMark(true)
    const changed = action === 'reset' || (width !== null && width !== seed?.startWidth)
    if (changed && this.settings.get().simulatorColumnWidth !== width) {
      try {
        this.settings.patchWritable({ simulatorColumnWidth: width })
      } catch {
        sendToRenderer('split:changed', { width: 0, dragging: false, failed: true })
        return
      }
    }
    this.emit(width ?? 0, false)
  }

  private emit(width: number, dragging: boolean): void {
    sendToRenderer('split:changed', { width, dragging })
  }

  private startTicker(): void {
    this.stopTicker()
    this.ticker = setInterval(() => this.track(), 16)
  }

  private stopTicker(): void {
    if (!this.ticker) return
    clearInterval(this.ticker)
    this.ticker = null
  }

  private syncSash(): void {
    const win = getMainWindow()
    const layout = this.layout
    if (!win || win.isDestroyed() || !layout?.enabled || this.seed) return
    if (layout.covered) {
      this.hideSash()
      return
    }
    const view = this.ensureSash()
    const next = sashViewBounds(layout)
    const cur = view.getBounds()
    if (
      cur.x !== next.x ||
      cur.y !== next.y ||
      cur.width !== next.width ||
      cur.height !== next.height
    ) {
      view.setBounds(next)
    }
    view.setVisible(true)
    const children = win.contentView.children ?? []
    if (children[children.length - 1] !== view) {
      win.contentView.addChildView(view)
    }
  }

  private hideSash(): void {
    const view = this.sash
    if (!view) return
    this.detachView(view)
    view.setVisible(false)
  }

  private setSashMark(visible: boolean): void {
    const view = this.sash
    if (!view || view.webContents.isDestroyed()) return
    const display = visible ? 'block' : 'none'
    const hint = JSON.stringify(this.hint())
    void view.webContents
      .executeJavaScript(
        `(() => { document.body.title = ${hint}; const el = document.getElementById('mark'); if (el) el.style.display = '${display}'; })()`
      )
      .catch(() => undefined)
  }

  private ensureSash(): WebContentsView {
    if (this.sash && !this.sash.webContents.isDestroyed()) {
      this.hook(this.sash.webContents, 'sash')
      return this.sash
    }
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    view.setBackgroundColor('#00000001')
    void view.webContents.loadURL(
      'data:text/html;charset=utf-8,' +
        encodeURIComponent(
          `<!doctype html><html><body style="margin:0;height:100%;cursor:col-resize;background:rgba(0,0,0,.01)">
            <div id="mark" style="position:absolute;inset:0 3px;background:transparent"></div>
          </body></html>`
        )
    )
    this.sash = view
    this.hook(view.webContents, 'sash')
    return view
  }

  private showOverlay(): void {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return
    const view = this.ensureOverlay()
    const { width, height } = win.getContentBounds()
    view.setBounds({ x: 0, y: 0, width, height })
    view.setVisible(true)
    win.contentView.addChildView(view)
  }

  private hideOverlay(): void {
    const view = this.overlay
    if (!view) return
    this.detachView(view)
    view.setVisible(false)
  }

  private detachView(view: WebContentsView): void {
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return
    const children = win.contentView.children ?? []
    if (children.includes(view)) win.contentView.removeChildView(view)
  }

  private ensureOverlay(): WebContentsView {
    if (this.overlay && !this.overlay.webContents.isDestroyed()) {
      this.hook(this.overlay.webContents, 'overlay')
      return this.overlay
    }
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    view.setBackgroundColor('#00000001')
    void view.webContents.loadURL(
      'data:text/html;charset=utf-8,' +
        encodeURIComponent(
          '<!doctype html><html><body style="margin:0;height:100%;cursor:col-resize;background:rgba(0,0,0,.01)"></body></html>'
        )
    )
    this.overlay = view
    this.hook(view.webContents, 'overlay')
    return view
  }
}
