import { useEffect, useMemo, useState } from 'react'
import { mockBatch, planMockBatch, type BatchReport } from '@shared/mock-batch'
import { planMockRoutes, type MockRule } from '@shared/mock-rules'
import { validateMockDraft } from '@/jsapi/mock-editor'
import { invoke } from '@/lib/bridge'
import { useT } from '@/store/app'
import { applyBatch, staleBatch, useMockDraft, type BatchDraft } from '@/store/mock-editor'

function useBatchPreview(draft: BatchDraft | null) {
  const input = useMemo(
    () => (draft ? { ordered: draft.ordered, rules: draft.rules, text: draft.text } : undefined),
    [draft?.ordered, draft?.rules, draft?.text]
  )
  type ErrorResult = Extract<ReturnType<typeof validateMockDraft>, { error: string }>
  const [result, setResult] = useState<{
    input: typeof input
    value: ErrorResult | { rules: MockRule[]; report: BatchReport }
  }>()
  useEffect(() => {
    if (!input) {
      setResult(undefined)
      return
    }
    let current = true
    const timer = setTimeout(() => {
      const parsed = input.ordered ? { rules: input.ordered } : validateMockDraft(input.text)
      if ('error' in parsed) {
        setResult({ input, value: parsed })
        return
      }
      const batch = mockBatch(input.rules, parsed.rules)
      void invoke('jsapi:mockBatch', batch)
        .catch(() => ({ ...planMockBatch(batch), source: 'TypeScript' as const }))
        .then((report) => {
          if (current) setResult({ input, value: { rules: parsed.rules, report } })
        })
    }, 140)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [input])
  return useMemo(() => {
    if (!draft || !result || result.input !== input) return
    if ('error' in result.value) return result.value
    const { rules, report } = result.value
    const saved = draft.rules
    const added = draft.append ? report.append : report.added
    const removed = draft.append ? [] : report.removed
    const updated = draft.append ? [] : report.updated
    const reordered = !draft.append && report.reordered
    const next = draft.append ? [...saved, ...added.map((i) => rules[i]!)] : rules
    const blocked = planMockRoutes(next).flatMap((row, i) =>
      row.kind === 'shadowed' && (!draft.append || i >= saved.length) ? [i + 1] : []
    )
    return {
      next,
      added,
      removed,
      updated,
      reordered,
      blocked,
      skipped: rules.length - added.length,
      source: report.source
    }
  }, [draft, input, result])
}

export function MockBatchEditor({ rules, draft }: { rules: MockRule[]; draft: BatchDraft | null }) {
  const t = useT()
  const [open, setOpen] = useState(!!draft)
  const [checked, setChecked] = useState(false)
  const [confirm, setConfirm] = useState<BatchDraft>()
  const result = useBatchPreview(draft)
  const preview = result && 'next' in result ? result : undefined
  const stale = useMemo(
    () => draft && !draft.saving && staleBatch(draft, rules),
    [draft?.rules, draft?.saving, rules]
  )
  const invalid = result && 'error' in result && checked
  const error = stale
    ? t('settings.mocks.conflict')
    : draft?.failed
      ? t('settings.mocks.saveFailed')
      : invalid
        ? [result.row && '#' + result.row, result.field, t(`settings.mocks.${result.error}`)]
            .filter(Boolean)
            .join(' · ')
        : ''
  const expanded = open || (!!draft && (!draft.ordered || !!draft.failed))
  const confirming = draft && confirm === draft && !stale
  const busy = !!draft?.saving
  const changed =
    preview &&
    (preview.added.length + preview.removed.length + preview.updated.length > 0 ||
      preview.reordered)
  useEffect(() => {
    if (!draft || draft.saving) return
    const timer = setTimeout(() => setChecked(true), 350)
    return () => clearTimeout(timer)
  }, [draft])
  useEffect(() => {
    if (!expanded) return
    setOpen(true)
    const frame = requestAnimationFrame(() => {
      document.getElementById('mock-batch')?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [expanded])
  const change = (next: BatchDraft | null) => {
    if (busy || draft !== useMockDraft.getState().raw) return
    setChecked(false)
    setConfirm(undefined)
    useMockDraft.setState({ raw: next })
  }
  const save = () => {
    if (!draft || busy || stale || !preview || !changed) return
    if (preview.removed.length && !confirming) {
      setConfirm(draft)
      return
    }
    setConfirm(undefined)
    void applyBatch(draft, preview.next)
  }
  return (
    <>
      <button
        type="button"
        id="toggle-mock-json"
        aria-expanded={expanded}
        disabled={!!draft}
        onClick={() => setOpen(!open)}
      >
        {t('settings.mocks.bulk')}
      </button>
      {expanded && (
        <div id="mock-batch" className="field fieldColumn" aria-busy={busy}>
          <label htmlFor="set-mock-rules">{t('settings.mocks.rules')}</label>
          <textarea
            id="set-mock-rules"
            className="mockRulesEditor"
            spellCheck={false}
            value={draft?.text ?? JSON.stringify(rules, null, 2)}
            aria-invalid={!!invalid}
            aria-describedby={error ? 'mock-rules-error' : undefined}
            readOnly={busy}
            onChange={(event) =>
              change({
                rules: draft?.rules ?? rules,
                text: event.target.value,
                append: !!draft?.append
              })
            }
            onBlur={() => setChecked(true)}
            rows={10}
          />
          {draft && (
            <>
              {draft.rules.length > 0 && (
                <div className="mockBatchMode">
                  <div
                    className="segmented"
                    role="group"
                    aria-label={t('settings.mocks.applyMode')}
                  >
                    {([false, true] as const).map((append) => (
                      <button
                        type="button"
                        key={String(append)}
                        aria-pressed={!!draft.append === append}
                        className={!!draft.append === append ? 'active' : ''}
                        data-mode={append ? 'append' : 'replace'}
                        disabled={busy || !!stale}
                        onClick={() => {
                          if (append !== !!draft.append) change({ ...draft, append, failed: false })
                        }}
                      >
                        {t(append ? 'settings.mocks.onlyNew' : 'settings.mocks.replaceAll')}
                      </button>
                    ))}
                  </div>
                  <span>
                    {t(draft.append ? 'settings.mocks.onlyNewHint' : 'settings.mocks.replaceHint')}
                  </span>
                </div>
              )}
              {preview && !stale && (
                <div className="mockBatchReport" data-source={preview.source} role="status">
                  <div>
                    <strong>
                      {draft.rules.length} → {preview.next.length}
                    </strong>
                    {changed ? (
                      <>
                        <span>
                          {t('settings.mocks.added')} {preview.added.length}
                        </span>
                        {!draft.append && (
                          <>
                            <span>
                              {t('settings.mocks.updated')} {preview.updated.length}
                            </span>
                            <span className={preview.removed.length ? 'mockLoss' : ''}>
                              {t('settings.mocks.removed')} {preview.removed.length}
                            </span>
                          </>
                        )}
                        {preview.reordered && <span>{t('settings.mocks.reordered')}</span>}
                      </>
                    ) : (
                      <span>{t('settings.mocks.unchanged')}</span>
                    )}
                    {draft.append && preview.skipped > 0 && (
                      <span>
                        {t('settings.mocks.skipped')} {preview.skipped}
                      </span>
                    )}
                  </div>
                  {!!preview.blocked.length && (
                    <p className="mockLoss">
                      {t('settings.mocks.unreachable')}{' '}
                      {preview.blocked
                        .slice(0, 8)
                        .map((i) => '#' + i)
                        .join(', ')}
                      {preview.blocked.length > 8 ? '…' : ''}
                    </p>
                  )}
                  {preview.removed.length > 0 && (
                    <details>
                      <summary>
                        {t('settings.mocks.reviewRemoved')} ({preview.removed.length})
                      </summary>
                      <ol>
                        {preview.removed.map((i) => {
                          const r = draft.rules[i]!
                          return (
                            <li key={i}>
                              #{i + 1} · {r.ruleName} · {r.apiName} ·{' '}
                              {r.origin ?? t('settings.mocks.allSites')}
                            </li>
                          )
                        })}
                      </ol>
                    </details>
                  )}
                </div>
              )}
              {error && (
                <span id="mock-rules-error" role="alert" className="fieldValidation">
                  {error}
                </span>
              )}
              <div className="mockEditorActions">
                {confirming && preview ? (
                  <>
                    <span role="alert">
                      {t('settings.mocks.confirmBatch')} ({preview.removed.length})
                    </span>
                    <button
                      type="button"
                      id="confirm-replace-mocks"
                      className="btn ruleDanger"
                      onClick={(event) => {
                        if (event.detail <= 1) save()
                      }}
                    >
                      {t('settings.mocks.confirmReplace')}
                    </button>
                    <button
                      type="button"
                      id="cancel-replace-mocks"
                      className="btn"
                      onClick={() => setConfirm(undefined)}
                    >
                      {t('common.cancel')}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      id="discard-mock-draft"
                      className="btn"
                      type="button"
                      disabled={busy}
                      onClick={() => change(null)}
                    >
                      {t('settings.mocks.discard')}
                    </button>
                    <button
                      id="apply-mock-draft"
                      className="btn primary"
                      type="button"
                      disabled={busy || !!stale || !changed}
                      onClick={save}
                    >
                      {t(
                        busy
                          ? 'settings.mocks.saving'
                          : draft.append
                            ? 'settings.mocks.appendSave'
                            : 'settings.mocks.save'
                      )}
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </>
  )
}
