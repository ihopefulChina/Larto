import { randomUUID } from 'node:crypto'
import type { AccessConsentClosedReason, AccessConsentInfo } from '@shared/ipc'
import { createLogger } from './logger'
import { getMainWindow, sendToRenderer } from './window'

const log = createLogger('consent')

/** Same budget as the official login window (§4): a forgotten dialog must not hang the page. */
export const CONSENT_TIMEOUT_MS = 180_000

type Decision = 'accepted' | 'refused' | AccessConsentClosedReason

interface Pending {
  id: string
  expiresAt: number
  resolve: (decision: Decision) => void
  cleanup: () => void
}

/** A page has at most one requestAccess flow, including the two network steps. */
export class ConsentBroker {
  private generation = 0
  private access = 0
  private pending?: Pending

  get revision(): number {
    return this.generation
  }

  /** Order by invocation, not by the arrival of get_auth_info_inner replies.
   * Leave independent config and requestAuthCode requests alone. */
  beginAccess(): () => boolean {
    const ticket = ++this.access
    if (this.pending) this.settle(this.pending.id, 'superseded')
    return () => ticket === this.access
  }

  ask(info: AccessConsentInfo, current = this.beginAccess(), origin?: string): Promise<Decision> {
    if (!current() || this.pending) return Promise.resolve('superseded')
    const win = getMainWindow()
    if (!win) return Promise.resolve('closed')
    const id = randomUUID()
    const expiresAt = Date.now() + CONSENT_TIMEOUT_MS
    return new Promise<Decision>((resolve) => {
      const timer = setTimeout(() => this.settle(id, 'timeout'), CONSENT_TIMEOUT_MS)
      timer.unref()
      const onClosed = () => this.settle(id, 'closed')
      win.once('closed', onClosed)
      this.pending = {
        id,
        expiresAt,
        resolve,
        cleanup: () => {
          clearTimeout(timer)
          win.off('closed', onClosed)
        }
      }
      try {
        sendToRenderer('jsapi:consent', { id, info, expiresAt, origin })
      } catch {
        this.settle(id, 'closed')
      }
    })
  }

  decide(id: string, accept: boolean): void {
    const pending = this.pending
    if (!pending || id !== pending.id) return
    // After sleep the IPC reply may run before the scheduled timeout.
    if (Date.now() >= pending.expiresAt) return this.settle(id, 'timeout')
    this.settle(id, accept === true ? 'accepted' : 'refused')
  }

  cancelAll(): void {
    this.generation++
    this.access++
    if (this.pending) this.settle(this.pending.id, 'cancelled')
  }

  get hasPending(): boolean {
    return !!this.pending
  }

  private settle(id: string, result: Decision): void {
    const pending = this.pending
    if (!pending || id !== pending.id) return
    this.pending = undefined
    pending.cleanup()
    pending.resolve(result)
    if (result === 'accepted' || result === 'refused') return
    try {
      sendToRenderer('jsapi:consentClosed', { id, reason: result })
    } catch {
      log.warn('consent dialog unavailable')
    }
  }
}

export const consentBroker = new ConsentBroker()
