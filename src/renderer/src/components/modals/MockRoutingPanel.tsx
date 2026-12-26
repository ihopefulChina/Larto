import { useEffect, useMemo, useState } from 'react'
import { ListenerHint, localListener, MockProbeResult, ProbeSite } from './MockProbe'
import {
  canPreferCase,
  mockHeader,
  planMockRoutes,
  preferMockCase,
  type MockRule,
  type MockRoute
} from '@shared/mock-rules'
import { beginRule, duplicateRule } from '@/store/mock-editor'
import { probeMockRoute } from '@/jsapi/mock-editor'
import { useSimulator, currentMockOrigin } from '@/store/simulator'
import { invoke } from '@/lib/bridge'
import { useT } from '@/store/app'
import { useMethodCatalog, usePreviewRoute } from '@/jsapi/catalog'
import { methodSuggestions, sdkLabel, sdkTarget } from '@shared/jsapi-catalog'
import { ChevronDown } from '../icons'

interface Props {
  rules: MockRule[]
  disabled: boolean
  onChange: (rules: MockRule[]) => void
}

export function MockRoutingPanel({ rules, disabled, onChange }: Props) {
  const t = useT()
  const classify = usePreviewRoute()
  const { entries } = useMethodCatalog()
  const [method, setMethod] = useState('')
  const [params, setParams] = useState('')
  const site = useSimulator(currentMockOrigin)
  const [selectedSite, setSelectedSite] = useState<string>()
  const sites = [...new Set(rules.flatMap((r) => (r.origin ? [r.origin] : [])))]
  const testSite =
    selectedSite !== undefined && (!selectedSite || sites.includes(selectedSite))
      ? selectedSite
      : site
  // Existing rules match their exact stored bridge name, even if a later SDK
  // directory recognizes the same text as an alias for another method.
  const [useLiteral, setLiteral] = useState(false)
  const hasLiteral = rules.some((rule) => rule.apiName === method.trim())
  const literal = useLiteral && hasLiteral
  useEffect(() => {
    if (!hasLiteral) setLiteral(false)
  }, [hasLiteral])
  const listener = !hasLiteral && localListener(entries, method)
  const alias = sdkTarget(entries, method)
  const target = literal ? undefined : alias
  const [report, setResult] = useState<{
    rulesKey: string
    probe: ReturnType<typeof probeMockRoute>
  }>()
  const [snapshot, setSnapshot] = useState<MockRoute[]>()
  // Every settings IPC creates a new array, even when only the theme changed.
  const rulesKey = useMemo(() => JSON.stringify(rules), [rules])
  // The list may shrink before the reset effect runs. Never dereference
  // indexes from a previous probe against the replacement array.
  const result = report?.rulesKey === rulesKey ? report.probe : undefined
  useEffect(() => {
    setSelectedSite(undefined)
    setResult(undefined)
  }, [site, rulesKey])
  const fallback = useMemo(() => planMockRoutes(rules), [rules])
  const routes =
    Array.isArray(snapshot) &&
    snapshot.length === fallback.length &&
    fallback.every((route, index) => {
      const saved = snapshot[index]
      return (
        saved?.kind === route.kind &&
        (route.kind !== 'shadowed' || (saved.kind === 'shadowed' && saved.by === route.by))
      )
    })
      ? snapshot
      : fallback
  useEffect(() => {
    setResult(undefined)
    if (!rules.length) return
    let current = true
    void invoke('jsapi:mockPlan')
      .then((plan) => {
        if (current) setSnapshot(plan)
      })
      .catch(() => {
        if (current) setSnapshot(undefined)
      })
    return () => {
      current = false
    }
  }, [rulesKey, classify])

  const move = (from: number, to: number) => {
    const next = rules.slice()
    const [rule] = next.splice(from, 1)
    if (rule) {
      next.splice(to, 0, rule)
      onChange(next)
    }
  }

  return (
    <>
      {rules.length > 0 && (
        <ol className="mockOrder">
          {rules.map((rule, i) => {
            const route = routes[i]
            const label = '#' + (i + 1) + ' ' + rule.ruleName
            const swap =
              route?.kind === 'shadowed' && canPreferCase(rule, rules[route.by]!)
                ? t('settings.mocks.swap') + ' #' + (route.by + 1)
                : undefined
            const description =
              route?.kind === 'shadowed'
                ? t('settings.mocks.shadowed') + ' #' + (route.by + 1)
                : route?.kind === 'reserved'
                  ? t('settings.mocks.reserved')
                  : !rule.enable
                    ? t('settings.mocks.disabled')
                    : mockHeader(rule).filtered
                      ? t('settings.mocks.conditional')
                      : t('settings.mocks.any')
            return (
              <li key={i} data-kind={route?.kind}>
                <span className="mockIndex">{i + 1}</span>
                <input
                  type="checkbox"
                  checked={rule.enable}
                  aria-label={label}
                  disabled={disabled || route?.kind === 'reserved'}
                  onChange={() =>
                    onChange(
                      rules.map((r, index) => (i === index ? { ...r, enable: !r.enable } : r))
                    )
                  }
                />
                <button
                  type="button"
                  className="mockMethod"
                  title={t('settings.mocks.select') + ' ' + rule.apiName}
                  onClick={() => {
                    setMethod(rule.apiName)
                    setSelectedSite(rule.origin)
                    setLiteral(true)
                    setResult(undefined)
                  }}
                >
                  <span>{rule.ruleName}</span>
                  {rule.ruleName !== rule.apiName && <code>{rule.apiName}</code>}
                  {sites.length > 0 && (
                    <code className="mockSite" title={rule.origin}>
                      {rule.origin ?? t('settings.mocks.allSites')}
                    </code>
                  )}
                </button>
                <span className="mockState">
                  <span className="mockOutcome" data-result={rule.response.status}>
                    {t(
                      rule.response.status === 'fail'
                        ? 'settings.mocks.fail'
                        : 'settings.mocks.success'
                    )}
                  </span>
                  {description}
                </span>
                {swap && (
                  <button
                    type="button"
                    className="mockPrefer"
                    disabled={disabled}
                    title={swap}
                    aria-label={t('settings.mocks.prefer') + ' ' + label + ' · ' + swap}
                    onClick={() => {
                      const next = preferMockCase(rules, i)
                      if (next) onChange(next)
                    }}
                  >
                    {t('settings.mocks.prefer')}
                  </button>
                )}
                <button
                  type="button"
                  className="mockDuplicate"
                  disabled={disabled || route?.kind === 'reserved'}
                  title={t('settings.mocks.duplicate')}
                  aria-label={t('settings.mocks.duplicate') + ' ' + label}
                  onClick={() => duplicateRule(i, t('settings.mocks.copySuffix'))}
                >
                  {t('settings.mocks.copy')}
                </button>
                <button
                  type="button"
                  className="mockEdit"
                  disabled={disabled}
                  aria-label={t('settings.mocks.edit') + ' ' + label}
                  onClick={() => beginRule(i)}
                >
                  {t('settings.mocks.change')}
                </button>
                {([-1, 1] as const).map((delta) => {
                  const action = t(delta < 0 ? 'settings.mocks.up' : 'settings.mocks.down')
                  return (
                    <button
                      type="button"
                      className="mockMove"
                      key={delta}
                      title={action}
                      aria-label={action + ' ' + label}
                      disabled={disabled || !rules[i + delta]}
                      onClick={() => move(i, i + delta)}
                    >
                      <ChevronDown width={16} height={16} aria-hidden="true" />
                    </button>
                  )
                })}
              </li>
            )
          })}
        </ol>
      )}
      <div className="field fieldColumn mockProbe">
        <label htmlFor="mock-method">{t('settings.mocks.test')}</label>
        <ProbeSite
          id="mock-test-origin"
          sites={sites}
          site={site}
          selected={testSite}
          change={(value) => {
            setSelectedSite(value)
            setResult(undefined)
          }}
        />
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (!disabled && !listener && method.trim())
              setResult({
                rulesKey,
                probe: probeMockRoute(
                  rules,
                  target?.method ?? method,
                  params,
                  classify,
                  target?.condition,
                  testSite || undefined
                )
              })
          }}
        >
          <input
            id="mock-method"
            list="probe-methods"
            type="text"
            spellCheck={false}
            autoComplete="off"
            value={method}
            placeholder="getNetworkType"
            onChange={(event) => {
              setMethod(event.target.value)
              setLiteral(false)
              setResult(undefined)
            }}
          />
          <input
            id="mock-params"
            type="text"
            spellCheck={false}
            autoComplete="off"
            aria-label={t('settings.mocks.sample')}
            placeholder={t('settings.mocks.sample')}
            value={params}
            aria-invalid={result?.invalid}
            onChange={(event) => {
              setParams(event.target.value)
              setResult(undefined)
            }}
          />
          <button type="submit" className="btn" disabled={disabled || !!listener || !method.trim()}>
            {t('settings.mocks.try')}
          </button>
        </form>
        <datalist id="probe-methods">
          {methodSuggestions(entries, true).map((method) => (
            <option key={method} value={method} />
          ))}
        </datalist>
        {alias && (
          <small className="sdkMapping" data-literal={literal}>
            {literal ? t('methods.literal') : t('methods.bridge') + ' · ' + sdkLabel(alias)}
            {hasLiteral && (
              <button
                type="button"
                className="methodLink"
                onClick={() => {
                  setLiteral(!literal)
                  setResult(undefined)
                }}
              >
                {literal ? t('methods.probeSdk') : t('methods.probeLiteral')}
              </button>
            )}
          </small>
        )}
        {listener && (
          <ListenerHint
            method={listener.method}
            useMethod={() => {
              setMethod(listener.method)
              setLiteral(false)
              setResult(undefined)
            }}
          />
        )}
        {result && !disabled && !listener && <MockProbeResult probe={result} rules={rules} />}
      </div>
    </>
  )
}
