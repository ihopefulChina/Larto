import { eventTarget, sdkTarget, type MethodEntry } from '@shared/jsapi-catalog'
import type { MockRule } from '@shared/mock-rules'
import type { probeMockRoute } from '@/jsapi/mock-editor'
import { useT } from '@/store/app'

export function localListener(entries: MethodEntry[], method: string) {
  const name = method.trim()
  if (!name || sdkTarget(entries, name) || entries.some((e) => e.method === name)) return
  return eventTarget(entries, name)
}

export function ListenerHint({ method, useMethod }: { method: string; useMethod: () => void }) {
  const t = useT()
  return (
    <div className="field sdkMapping mockListener">
      <span>{t('settings.mocks.listener')}</span>
      <button type="button" className="methodLink" onClick={useMethod}>
        {method}
      </button>
    </div>
  )
}

export function ProbeSite({
  id,
  site,
  sites,
  selected,
  change
}: {
  id: string
  site: string | undefined
  sites: string[]
  selected: string | undefined
  change: (site: string) => void
}) {
  const t = useT()
  if (!sites.length) return null
  return (
    <select
      id={id}
      aria-label={t('settings.mocks.testSite')}
      title={selected || t('settings.mocks.globalOnly')}
      value={selected ?? ''}
      onChange={(e) => change(e.target.value)}
    >
      {site && (
        <option value={site}>
          {t('settings.mocks.thisSite')} · {site}
        </option>
      )}
      {sites
        .filter((origin) => origin !== site)
        .map((origin) => (
          <option key={origin} value={origin}>
            {origin}
          </option>
        ))}
      <option value="">{t('settings.mocks.globalOnly')}</option>
    </select>
  )
}

export function MockProbeResult({
  probe,
  rules,
  draft,
  inserting
}: {
  probe: ReturnType<typeof probeMockRoute>
  rules: readonly MockRule[]
  draft?: number
  inserting?: boolean
}) {
  const t = useT()
  const { result, steps, invalid } = probe
  const name = (index: number) => {
    const rule = rules[index]!
    return (
      <>
        #{index + 1} · {rule.ruleName}
        {index === draft && <strong> · {t('settings.mocks.currentDraft')}</strong>}
        {inserting && draft !== undefined && index > draft && (
          <>
            {' '}
            ({t('settings.mocks.previousRow')} #{index})
          </>
        )}
      </>
    )
  }
  return (
    <>
      <output data-kind={result.kind} data-invalid={invalid}>
        {t(`settings.mocks.${result.kind}` as const)}
        {result.kind === 'hit' && (
          <>
            {' '}
            {name(result.row - 1)}
            <pre>{JSON.stringify(result.payload, null, 2)}</pre>
          </>
        )}
      </output>
      {steps.length > 0 && (
        <details className="mockSteps" open={steps.length <= 5}>
          <summary>
            {t('settings.mocks.trace')} · {steps.length}
          </summary>
          <ol>
            {steps.map((step) => {
              const { index, state } = step
              const rule = rules[index]!
              return (
                <li key={index} data-step={state} data-draft={draft === index}>
                  <span>{name(index)}</span>
                  <span>
                    {'filter' in step && (
                      <code>
                        #{step.filter + 1} {rule.paramRules[step.filter]!.name} ·{' '}
                      </code>
                    )}
                    {t(`settings.mocks.${state}` as const)}
                    {state === 'otherSite' && <> · {rule.origin}</>}
                    {state === 'notReached' && result.kind === 'hit' && <> #{result.row}</>}
                  </span>
                </li>
              )
            })}
          </ol>
        </details>
      )}
    </>
  )
}
