import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { findDeviceProfile } from '@shared/devices'
import { supportsOrientationLock } from '@shared/orientation'
import { isMethodCatalog, localCatalogReport, type MethodCatalog } from '@shared/jsapi-catalog'
import { invoke } from '@/lib/bridge'
import { locationUpdatesEnabled, useApp } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import { useAccelerometer } from './accelerometer'
import { useBacklight } from './backlight'
import { useCompass } from './compass'

const state = create<{ catalog: MethodCatalog; query: string; event: boolean }>(() => ({
  catalog: localCatalogReport,
  query: '',
  event: false
}))
let requested = false
export function useMethodCatalog() {
  const catalog = state((s) => s.catalog)
  useEffect(() => {
    if (requested) return
    requested = true
    void invoke('jsapi:catalog')
      .then((report) => {
        if (isMethodCatalog(report)) state.setState({ catalog: report })
      })
      .catch(() => undefined)
  }, [])
  return catalog
}
export function openMethods(query = '', event = false) {
  const app = useApp.getState()
  if (app.modal || app.consent) return
  state.setState({ query, event })
  app.openModal('methods')
}
export function initialEventSearch() {
  return state.getState().event
}
export function initialMethodSearch() {
  return state.getState().query
}

// This is the route before user-defined rules and method-specific checks.
// Use the same control state as handleInvoke, without invoking the bridge.
export function usePreviewRoute() {
  const classify = useApp((s) => s.classifyJsapi)
  const device = useApp((s) => findDeviceProfile(s.deviceProfiles, s.settings.deviceId).device)
  const mobile = device.platform !== 'pc'
  const ready = useSimulator((s) => !s.closed && !!s.visibility) && mobile
  const phone = ready && supportsOrientationLock(device)
  const profile = useSimulator((s) => s.networkProfile)
  const scan = useSimulator((s) => s.scanEnabled)
  const preview = useSimulator((s) => s.webPreview)
  const location = useApp(locationUpdatesEnabled)
  const compass = useCompass((s) => s.enabled) && ready
  const light = useBacklight((s) => s.enabled) && ready
  const motion = useAccelerometer((s) => s.enabled) && ready
  return useMemo(
    () => (method: string) =>
      classify(method, profile, scan, location, compass, light, motion, preview, phone),
    [classify, profile, scan, location, compass, light, motion, preview, phone]
  )
}
