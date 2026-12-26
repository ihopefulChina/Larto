import { useEffect, useState } from 'react'
import { invoke, on } from '@/lib/bridge'
import type { LocationStatus } from '@shared/location'

export function useBrowserLocation() {
  const [browser, setBrowser] = useState<LocationStatus>()
  useEffect(() => {
    let stale = false
    const unsubscribe = on('location:changed', (next) => {
      stale = true
      setBrowser(next)
    })
    void invoke('location:status').then(
      (initial) => {
        if (!stale) setBrowser(initial)
      },
      () => {
        if (!stale) setBrowser(undefined)
      }
    )
    return () => {
      stale = true
      unsubscribe()
    }
  }, [])
  return browser
}
