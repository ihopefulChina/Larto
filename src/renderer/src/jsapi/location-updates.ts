import {
  locationChange,
  locationUnavailable,
  type UpdateEvent,
  type UpdateState,
  type UpdatePolicy
} from '@shared/location'
import type { Settings } from '@shared/settings'
import type { HostToGuest } from '@shared/jsapi'

type Options = {
  policy: UpdatePolicy
  current: () => Settings['mockLocation']
  send: (msg: Extract<HostToGuest, { kind: 'location' }>) => void
  changed: (state: UpdateState) => void
}

/** One instance per attached webview. A timer never closes over a coordinate. */
export function createLocationUpdates({ policy, current, send, changed }: Options) {
  let state: UpdateState = 'idle'
  let timer: ReturnType<typeof setInterval> | undefined
  let owner: string | undefined
  let hidden = false

  function setState(next: UpdateState) {
    if (state === next) return
    state = next
    changed(next)
  }

  function transition(event: UpdateEvent): void {
    const action = policy[state][event]
    if (action === 'ignore' || !owner) return
    const documentId = owner
    if (event !== 'tick') {
      clearInterval(timer)
      timer = undefined
    }
    if (action === 'publish') {
      const point = current()
      if (!point) return transition('stop')
      if (!timer) timer = setInterval(() => transition('tick'), policy.intervalMs)
      setState('active')
      send({ kind: 'location', documentId, name: 'onLocationChange', data: locationChange(point) })
    } else if (action === 'pause') {
      setState('paused')
    } else {
      owner = undefined
      setState('idle')
      if (action === 'unavailable')
        send({
          kind: 'location',
          documentId,
          name: 'onLocationChangeError',
          data: locationUnavailable
        })
    }
  }
  return {
    start(documentId: string) {
      if (!current() || (owner && owner !== documentId)) return
      owner = documentId
      transition(hidden ? 'startHidden' : 'start')
    },
    visibility(value: boolean) {
      hidden = value
      transition(hidden ? 'hide' : 'show')
    },
    stop: () => transition('stop'),
    settings(next: Settings, previous: Settings) {
      if (!owner) return
      if (
        !next.simulateLocationUpdates ||
        next.deviceId !== previous.deviceId ||
        next.guestDebugIdentity !== previous.guestDebugIdentity ||
        next.env !== previous.env
      )
        return transition('stop')
      const before = previous.mockLocation
      const after = next.mockLocation
      if (!after) return transition('clear')
      if (
        after.latitude !== before?.latitude ||
        after.longitude !== before.longitude ||
        after.accuracy !== before.accuracy
      )
        transition('move')
    }
  }
}
