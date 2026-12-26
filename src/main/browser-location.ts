import { isDeepStrictEqual } from 'node:util'
import {
  locationPoint,
  type LocationMode,
  type LocationPreferences,
  type LocationStatus
} from '@shared/location'
import type { RustSidecarClient } from './rust-sidecar'

type Policy = Record<LocationMode, Record<'set' | 'clear' | 'disable' | 'navigate', LocationMode>>
const local: Policy = {
  native: { set: 'point', clear: 'unavailable', disable: 'native', navigate: 'native' },
  point: { set: 'point', clear: 'unavailable', disable: 'releasing', navigate: 'point' },
  unavailable: {
    set: 'point',
    clear: 'unavailable',
    disable: 'releasing',
    navigate: 'unavailable'
  },
  releasing: { set: 'point', clear: 'unavailable', disable: 'releasing', navigate: 'native' }
}
type PolicySnapshot = { rules: Policy; source: LocationStatus['source'] }
export async function loadLocationPolicy(
  client?: Pick<RustSidecarClient, 'request'>
): Promise<PolicySnapshot> {
  try {
    const rules = await client?.request<Policy>('location.policy', {})
    if (rules && isDeepStrictEqual(rules, local)) return { rules, source: 'Rust' }
  } catch {
    // Independent of settings persistence and the JSAPI routing table.
  }
  return { rules: local, source: 'TypeScript' }
}

/** One target only. In particular, do not clear DevTools Sensors on a page
 * where Larto never owned the override. All writes run in the guest CDP queue. */
export class BrowserLocation {
  private mode: LocationMode = 'native'
  private point?: ReturnType<typeof locationPoint>
  private state: LocationStatus['state'] = 'native'
  private revision = 0

  constructor(
    private readonly policy: PolicySnapshot = { rules: local, source: 'TypeScript' },
    private readonly changed = () => {}
  ) {}

  get status(): LocationStatus {
    return { state: this.state, source: this.policy.source }
  }
  get ownsOverride() {
    return this.state !== 'native'
  }
  get canRequest() {
    return this.state === 'native' || this.state === 'point' || this.state === 'unavailable'
  }

  configure({ syncBrowserLocation, mockLocation }: LocationPreferences): boolean {
    const action = !syncBrowserLocation ? 'disable' : mockLocation ? 'set' : 'clear'
    const next = this.policy.rules[this.mode][action]
    const point = syncBrowserLocation && mockLocation ? locationPoint(mockLocation) : undefined
    if (next === this.mode && isDeepStrictEqual(point, this.point)) return false
    this.point = point
    this.mode = next
    this.invalidate()
    return true
  }

  navigate(): boolean {
    const next = this.policy.rules[this.mode].navigate
    if (next === this.mode && this.state !== 'failed') return false
    this.mode = next
    this.invalidate()
    return true
  }

  private invalidate() {
    this.revision++
    this.state = 'applying'
    this.changed()
  }

  detached() {
    this.revision++
    this.state = this.mode === 'native' ? 'native' : 'failed'
    this.changed()
  }

  async apply(dbg?: Pick<Electron.Debugger, 'isAttached' | 'sendCommand'>) {
    if (this.state !== 'applying' && this.state !== 'failed') return
    const revision = this.revision
    try {
      if (!dbg?.isAttached()) throw new Error('unavailable')
      if (this.mode === 'native') await dbg.sendCommand('Emulation.clearGeolocationOverride')
      else await dbg.sendCommand('Emulation.setGeolocationOverride', this.point ?? {})
      if (revision !== this.revision) return
      this.state = this.mode
    } catch {
      if (revision !== this.revision) return
      this.state = 'failed'
      // A previous fix must not be mistaken for the newly selected point.
      if (this.point && dbg?.isAttached()) {
        try {
          await dbg.sendCommand('Emulation.setGeolocationOverride', {})
        } catch {
          // Block further permission requests until a successful write.
        }
      }
    }
    if (revision === this.revision) this.changed()
  }
}
