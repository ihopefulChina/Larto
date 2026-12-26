import { useEffect, useState } from 'react'
import type { IpcResult } from '@shared/ipc'
import { useApp, useT } from '@/store/app'
import { invoke } from './bridge'

/** Only the app settings and copyable diagnostics need the live listener. */
export function useMcpStatus(active = true) {
  const { enabled, port } = useApp((s) => s.settings.mcp)
  const t = useT()
  const [result, setResult] = useState<IpcResult<'mcp:getStatus'> | 'failed'>()
  useEffect(() => {
    setResult(undefined)
    if (!active) return
    let current = true
    void invoke('mcp:getStatus').then(
      (status) => {
        if (current) setResult(status)
      },
      () => {
        if (current) setResult('failed')
      }
    )
    return () => {
      current = false
    }
  }, [enabled, port, active])

  if (!result) return { label: t('settings.mcp.checking'), error: false }
  if (result === 'failed') return { label: t('settings.mcp.unavailable'), error: true }
  return {
    label: result.error ?? (result.running && result.url ? result.url : t('settings.mcp.off')),
    error: !!result.error
  }
}
