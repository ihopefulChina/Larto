import { useLayoutEffect, useState } from 'react'
import { summarizeActivity, type ActivitySummaryReport } from '@shared/activity'
import { activityPreview, type ActivityDraft } from '@/lib/activity-summary'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'

export function ActivityShare({ draft }: { draft: ActivityDraft }) {
  const t = useT()
  const [report, setReport] = useState<ActivitySummaryReport>()
  const [all, setAll] = useState(false)
  useLayoutEffect(() => {
    let live = true
    void invoke('activity:summary', draft.selection)
      .catch((): ActivitySummaryReport => ({
        ...summarizeActivity(draft.selection),
        source: 'TypeScript'
      }))
      .then((result) => {
        if (live) setReport(result)
      })
    return () => {
      live = false
    }
  }, [draft])
  if (!report)
    return (
      <p className="activityEmpty" role="status">
        {t('activity.loading')}
      </p>
    )
  const { heading, context, rows, text } = activityPreview(draft, report, all, t)
  const total = draft.selection.events.length
  const offerAll = report.keyRows.length < total
  const copy = async () => {
    try {
      await invoke('app:copyText', text)
      useApp.getState().showToast(t('preview.copied'))
    } catch {
      useApp.getState().showToast(t('preview.copyFailed'))
    }
  }
  return (
    <div className="activityShare" data-source={report.source}>
      <div className="activityShareTools">
        <p className="activityShareNote">{t('activity.privacy')}</p>
        <button type="button" className="btn primary" onClick={copy}>
          {t('activity.copy')}
        </button>
      </div>
      {offerAll && (
        <div className="activityFilters">
          <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>
            {t('activity.keyRows')} <b>{report.keyRows.length}</b>
          </button>
          <button type="button" aria-pressed={all} onClick={() => setAll(true)}>
            {t('activity.allRows')} <b>{total}</b>
          </button>
        </div>
      )}
      <pre key={String(all)} aria-label={t('activity.preview')} tabIndex={0}>
        <strong>{heading}</strong>
        {'\n'}
        <span className="activityShareContext">{context}</span>
        {'\n'}
        {rows.map(({ index, problem, line }) => (
          <span
            key={index}
            data-problem={problem || undefined}
            data-anchor={index === draft.selection.reference || undefined}
            data-selected={index === draft.selection.selected || undefined}
          >
            {'\n'}
            {line}
          </span>
        ))}
      </pre>
      {offerAll && !all && <p className="activityShareNote">{t('activity.keyHint')}</p>}
    </div>
  )
}
