import type { WebviewTag } from 'electron'

type FindTarget = Pick<WebviewTag, 'findInPage' | 'stopFindInPage'>
type Match = Pick<Electron.FoundInPageResult, 'activeMatchOrdinal' | 'matches' | 'selectionArea'>

export class PageSearch {
  private id: number | undefined
  constructor(private readonly target: FindTarget) {}

  stop() {
    if (this.id === undefined) return
    this.id = undefined
    try {
      this.target.stopFindInPage('clearSelection')
    } catch {
      // Navigation or teardown can destroy the frame before effect cleanup.
    }
  }

  find(text: string, matchCase: boolean, forward: boolean): boolean {
    if (!text) return false
    try {
      this.id = this.target.findInPage(text, {
        forward,
        matchCase,
        findNext: this.id === undefined
      })
      return true
    } catch {
      this.stop()
      return false
    }
  }

  accept(result: Electron.FoundInPageResult): Match | undefined {
    if (this.id === undefined || this.id !== result.requestId || !result.finalUpdate) return
    return result
  }
}

// Chromium scrolls the document. An oversized tablet or fixed PC also has
// a separate scroll container in the shell. Convert guest CSS pixels to it.
export function revealDelta(start: number, size: number, limit: number) {
  if (size <= 0 || limit <= 0 || (start >= 0 && start + size <= limit)) return 0
  return Math.round(start - Math.max(0, (limit - size) / 2))
}

export function revealMatch(view: WebviewTag, area: Electron.Rectangle) {
  const outer = view.closest<HTMLElement>('.simulatorContent')
  if (!outer || !view.offsetWidth || !view.offsetHeight || !area.width || !area.height) return
  const port = outer.getBoundingClientRect()
  const rect = view.getBoundingClientRect()
  const sx = rect.width / view.offsetWidth
  const sy = rect.height / view.offsetHeight
  const dx = revealDelta(rect.left - port.left + area.x * sx, area.width * sx, outer.clientWidth)
  const dy = revealDelta(rect.top - port.top + area.y * sy, area.height * sy, outer.clientHeight)
  if (dx || dy) outer.scrollBy(dx, dy)
}
