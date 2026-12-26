import { create } from 'zustand'
import type { Acceleration, AccelerometerProfile } from '@shared/accelerometer'
import type { HostToGuest } from '@shared/jsapi'

type Motion = 'manual' | 'tilt' | 'shake'
interface Simulation {
  enabled: boolean
  state: 'idle' | 'active' | 'paused'
  motion: Motion
  sample: Acceleration
  history: Acceleration[]
}

export const resting = { x: 0, y: 0, z: -1 }
export const useAccelerometer = create<Simulation>(() => ({
  enabled: false,
  state: 'idle',
  motion: 'manual',
  sample: resting,
  history: []
}))

export function setAcceleration(sample: Acceleration) {
  const { x, y, z } = sample
  if ([x, y, z].every((n) => Number.isFinite(n) && Math.abs(n) <= 2))
    useAccelerometer.setState({ motion: 'manual', sample: { x, y, z } })
}

// This clock belongs to the attached webview. SDK listeners can be registered
// before simulation is enabled. A mocked start/stop never reaches the clock.
export function createAccelerometer(
  profile: AccelerometerProfile,
  send: (message: Extract<HostToGuest, { kind: 'accelerometer' }>) => void
) {
  let owner: string | undefined
  let hidden = false
  let timer: ReturnType<typeof setInterval> | undefined
  let frame = 0
  let baseline = resting

  function tick() {
    const { state, sample, motion, history } = useAccelerometer.getState()
    if (!owner || hidden || state !== 'active') return
    let data = sample
    let next = motion
    if (motion === 'tilt') {
      const [x, z] = profile.tilt[frame]!
      data = { x: x / 1000, y: 0, z: z / 1000 }
      frame = (frame + 1) % profile.tilt.length
    } else if (motion === 'shake') {
      const offset = profile.shake[frame++]!
      data = { ...baseline, x: Math.max(-2, Math.min(2, baseline.x + offset / 1000)) }
      if (frame === profile.shake.length) next = 'manual'
    }
    send({ kind: 'accelerometer', documentId: owner, name: 'onAccelerometerChange', data })
    // Keep sending steady readings to SDK listeners without redrawing a static plot.
    if (motion === 'manual' && history.length === 30 && history.every((point) => point === data))
      return
    useAccelerometer.setState({
      sample: data,
      motion: next,
      history: [...history.slice(-29), data]
    })
  }

  function sync() {
    const s = useAccelerometer.getState()
    const state = owner && s.enabled ? (hidden ? 'paused' : 'active') : 'idle'
    if (state === 'active') {
      timer ??= setInterval(tick, profile.intervalMs)
    } else {
      clearInterval(timer)
      timer = undefined
    }
    // Never resume a one-shot shake after hiding the page or switching identity.
    if (state !== s.state || (state === 'idle' && s.motion !== 'manual'))
      useAccelerometer.setState({
        state,
        ...(state !== 'active' && s.motion === 'shake'
          ? { motion: 'manual' as const, sample: baseline }
          : {}),
        ...(state === 'idle' ? { history: [], motion: 'manual' as const } : {})
      })
  }
  const unsubscribe = useAccelerometer.subscribe((s, prev) => {
    if (s.motion !== prev.motion) {
      frame = 0
      if (s.motion === 'shake') baseline = s.sample
    }
    if (s.enabled !== prev.enabled) sync()
  })
  function stop() {
    owner = undefined
    sync()
  }
  return {
    start(id: string) {
      if (!id || owner) return
      owner = id
      sync()
    },
    stop,
    visibility(value: boolean) {
      hidden = value
      sync()
    },
    dispose() {
      stop()
      unsubscribe()
    }
  }
}
