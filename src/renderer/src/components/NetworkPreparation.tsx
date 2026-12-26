import { networkLimitLabel } from '@shared/network'
import { useT } from '@/store/app'
import { simulatorActions, useSimulator } from '@/store/simulator'

/** The current network remains active until the first Chromium write. */
export function NetworkPreparation() {
  const t = useT()
  const waiting = useSimulator((s) => s.networkWaiting)
  const target = useSimulator((s) => s.changingNetwork)
  const active = useSimulator((s) => s.networkApplied)
  const limits = useSimulator((s) => s.appliedLimits)
  const needsReset = useSimulator((s) => s.networkNeedsReset)
  if (waiting === null || !target || target === 'normal') return null
  const current = needsReset
    ? t('network.resetNeeded')
    : limits
      ? networkLimitLabel(limits)
      : t(`network.profile.${active}`)
  const next = typeof target === 'string' ? t(`network.profile.${target}`) : t('limits.title')
  return (
    <div className="networkPreparation" role="status">
      <span className="spinner sm" aria-hidden />
      <div>
        <strong>{t('network.preparing').replace('{target}', next)}</strong>
        <div>{t('network.stillActive').replace('{current}', current)}</div>
      </div>
      <button type="button" onClick={() => void simulatorActions.cancelPendingNetwork()}>
        {t('network.cancelChange')}
      </button>
    </div>
  )
}
