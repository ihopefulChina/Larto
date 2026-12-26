/**
 * The shell changes the saved device, lays out the frame, and finally applies
 * CDP. A first navigation during that gap would run with stale metrics and be
 * reissued by the device reload. This gate is only opened on an idle blank page.
 */
export class InitialNavigation {
  private device?: { key: string; timer: ReturnType<typeof setTimeout> }
  private pending?: { order: number; finish: (ok: boolean) => void }
  private latest = 0

  begin(key: string, timeoutMs: number) {
    // Carry a waiting address through another selection without extending the deadline.
    if (this.device) this.device.key = key
    else this.device = { key, timer: setTimeout(() => this.cancel(), timeoutMs) }
  }

  end(key: string, ok: boolean) {
    if (this.device?.key !== key) return
    clearTimeout(this.device.timer)
    this.device = undefined
    this.pending?.finish(ok)
  }

  cancel() {
    this.latest++
    if (this.device) this.end(this.device.key, false)
  }

  // Stopping an address must never release the device barrier for its replacement.
  stop(order: number) {
    if (this.pending?.order !== order) return
    this.latest++
    this.pending.finish(false)
  }

  async run<T>(
    open: () => T | Promise<T>,
    waiting?: (order: number, active: boolean) => void
  ): Promise<T> {
    const order = ++this.latest
    this.pending?.finish(false)
    if (!this.device) return open()
    try {
      do {
        const ready = new Promise<boolean>((finish) => {
          this.pending = { order, finish }
        })
        waiting?.(order, true)
        if (!(await ready) || this.latest !== order)
          throw Object.assign(new Error('navigation cancelled'), { code: 'ERR_ABORTED' })
      } while (this.device)
    } finally {
      if (this.pending?.order === order) this.pending = undefined
      waiting?.(order, false)
    }
    return open()
  }
}
