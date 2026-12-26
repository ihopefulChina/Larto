import type { I18nKey } from '@shared/i18n'
import type { PcPreviewResult } from '@shared/ipc'

export type PcFeedback = Omit<Extract<PcPreviewResult, { ok: false }>, 'ok' | 'reason'> & {
  reason: Extract<PcPreviewResult, { ok: false }>['reason'] | 'opened'
}

export function PcPreviewFeedback({
  feedback: { reason, hint, httpStatus },
  t,
  networkSettings
}: {
  feedback: PcFeedback
  t: (key: I18nKey) => string
  networkSettings: () => void
}) {
  return (
    <div className="previewIssue previewDelivery" role={reason === 'opened' ? 'status' : 'alert'}>
      {httpStatus && <strong>HTTP {httpStatus}</strong>}
      {hint && <span>{t(`preview.failure.${hint}`)}</span>}
      {(!hint || reason === 'unconfirmed') && <span>{t(`preview.${reason}`)}</span>}
      {(hint === 'proxy' || hint === 'proxySetup') && (
        <button type="button" className="linkBtn" onClick={networkSettings}>
          {t('simulator.networkSettings')}
        </button>
      )}
    </div>
  )
}
