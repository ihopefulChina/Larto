import { create } from 'zustand'
import { heading, type CompassMotion, type CompassProfile } from '@shared/compass'
import type { HostToGuest } from '@shared/jsapi'

type Settings = {
  enabled: boolean
  direction: number
  motion: CompassMotion
  state: 'idle' | 'active' | 'paused'
}

export const useCompass = create<Settings>(() => ({
  enabled: false,
  direction: 0,
  motion: 'fixed',
  state: 'idle'
}))

export function setHeading(degrees: number) {
  if (Number.isFinite(degrees))
    useCompass.setState({ direction: heading(degrees), motion: 'fixed' })
}

/** The SDK owns listeners, including listeners registered before the developer
 * enables simulation. Only an unmocked start in this document arms the clock. */
export function createCompass(
  profile: CompassProfile,
  send: (msg: Extract<HostToGuest, { kind: 'compass' }>) => void
) {
  let owner: string | undefined
  let hidden = false
  let timer: ReturnType<typeof setInterval> | undefined
  let origin = 0
  let index = 0

  function tick() {
    if (!owner || hidden) return
    const { motion, direction, enabled } = useCompass.getState()
    if (!enabled) return
    let current = direction
    if (motion !== 'fixed') {
      const offsets = profile[motion]
      current = heading(origin, offsets[index])
      index = (index + 1) % offsets.length
      useCompass.setState({ direction: current })
    }
    send({
      kind: 'compass',
      documentId: owner,
      name: 'onCompassChange',
      data: { direction: current }
    })
  }
  function update() {
    const { enabled, state } = useCompass.getState()
    const next = owner && enabled ? (hidden ? 'paused' : 'active') : 'idle'
    if (next !== 'active') {
      clearInterval(timer)
      timer = undefined
    } else if (!timer) timer = setInterval(tick, profile.intervalMs)
    if (next !== state) useCompass.setState({ state: next })
  }
  const unsubscribe = useCompass.subscribe((s, prev) => {
    if (s.motion !== prev.motion || s.enabled !== prev.enabled) {
      origin = s.direction
      index = 0
    }
    if (s.enabled !== prev.enabled) update()
  })
  function stop() {
    owner = undefined
    useCompass.setState({ motion: 'fixed' })
    update()
  }
  return {
    start(id: string) {
      if (!id || owner) return
      owner = id
      update()
    },
    visibility(value: boolean) {
      hidden = value
      update()
    },
    stop,
    dispose() {
      unsubscribe()
      stop()
    }
  }
}
