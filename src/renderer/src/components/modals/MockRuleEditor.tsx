import { useEffect, useMemo, useState } from 'react'
import { methodSuggestions, sdkFilters, sdkLabel, sdkTarget } from '@shared/jsapi-catalog'
import { useMethodCatalog, usePreviewRoute } from '@/jsapi/catalog'
import {
  isMockSyncMethod,
  planMockEdit,
  requiresRealAuth,
  type MockEditPlan
} from '@shared/mock-rules'
import {
  applyRuleEdit,
  inspectMockRoute,
  parseRuleFields,
  type RuleFields
} from '@/jsapi/mock-editor'
import { useApp, useT } from '@/store/app'
import { useMockDraft, type EditingRule } from '@/store/mock-editor'
import { useSimulator, currentMockOrigin } from '@/store/simulator'
import { invoke } from '@/lib/bridge'
import { Modal } from '../Modal'
import { CloseIcon } from '../icons'

function useEditPlan(form: EditingRule) {
  const { rules, index, fields } = form
  const apiName = fields.apiName.trim()
  const filtered = fields.paramRules.some((p) => p.regExp !== '')
  const enable = fields.enable
  const origin = fields.origin
  const edit = useMemo(
    () => ({ index, draft: { apiName, enable, filtered, ...(origin ? { origin } : {}) } }),
    [index, apiName, enable, filtered, origin]
  )
  const local = useMemo(() => planMockEdit(rules, edit), [rules, edit])
  const [report, setReport] = useState<{
    edit: typeof edit
    plan: MockEditPlan & { source: string }
  }>()
  useEffect(() => {
    if (!apiName || requiresRealAuth(apiName) || isMockSyncMethod(apiName)) return
    let active = true
    const timer = setTimeout(() => {
      void invoke('jsapi:mockEditPlan', edit)
        .then((plan) => {
          if (
            active &&
            plan.index === local.index &&
            plan.blockedBy === local.blockedBy &&
            JSON.stringify(plan.hides) === JSON.stringify(local.hides)
          )
            setReport({ edit, plan })
        })
        .catch(() => {
          if (active) setReport({ edit, plan: { ...local, source: 'TypeScript' } })
        })
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [local, edit, apiName])
  return report?.edit === edit ? report.plan : { ...local, source: undefined }
}

export function MockRuleEditor({ form }: { form: EditingRule }) {
  const t = useT()
  const { fields, rules, index } = form
  const site = useSimulator(currentMockOrigin)
  const testSite = fields.origin || site
  const editing = index !== null
  const plan = useEditPlan(form)
  const parsed = useMemo(() => parseRuleFields(fields), [fields])
  const [sample, setSample] = useState(form.initialSample ?? '')
  const [tested, setTested] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [question, setQuestion] = useState<'remove' | 'discard'>()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const classify = usePreviewRoute()
  const { entries } = useMethodCatalog()
  const methods = methodSuggestions(entries, false)
  const target = sdkTarget(entries, fields.apiName)
  // Do not rewrite a literal bridge rule that was saved before SDK lookup.
  const needsBridge = !!target && (!editing || fields.apiName !== form.original.apiName)
  const current = useApp((s) => s.settings.mockRules)
  const stale = useMemo(() => JSON.stringify(current) !== JSON.stringify(rules), [rules, current])
  const error =
    parsed.error && (attempted || parsed.error === 'realAuth' || parsed.error === 'reserved')
      ? parsed.error
      : undefined
  const next = parsed.rule && applyRuleEdit(rules, plan, editing, parsed.rule)
  const result =
    !needsBridge &&
    tested &&
    next &&
    parsed.rule &&
    inspectMockRoute(next, parsed.rule.apiName, sample, classify, undefined, testSite)
  const dirty = JSON.stringify(fields) !== JSON.stringify(form.original)
  const filters = fields.paramRules
  const locked = saving || !!question
  useEffect(() => {
    if (stale && question === 'remove') setQuestion(undefined)
  }, [stale, question])
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      document.getElementById(fields.apiName ? 'rule-name' : 'rule-method')?.focus()
    )
    return () => cancelAnimationFrame(frame)
  }, [])
  const change = (patch: Partial<RuleFields>) => {
    setTested(false)
    setFailed(false)
    useMockDraft.setState({ form: { ...form, fields: { ...fields, ...patch } } })
  }
  const close = () => {
    useMockDraft.setState({ form: null })
    if (useApp.getState().modal !== 'settings') return
    if (form.fromTrace) useApp.getState().openModal(null)
    else
      requestAnimationFrame(() =>
        document.querySelector<HTMLButtonElement>('#add-mock-rule')?.focus()
      )
  }
  const dismiss = () => {
    if (saving) return
    if (question) setQuestion(undefined)
    else if (dirty) setQuestion('discard')
    else close()
  }
  const commit = async (remove = false) => {
    if (
      saving ||
      stale ||
      JSON.stringify(useApp.getState().settings.mockRules) !== JSON.stringify(rules)
    )
      return
    setAttempted(true)
    const updated = remove ? rules.filter((_, i) => i !== index) : next
    if (!updated) {
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('.ruleEditor [aria-invalid=true]')?.focus()
      )
      return
    }
    setSaving(true)
    setFailed(false)
    try {
      await useApp.getState().setSetting('mockRules', updated)
      close()
    } catch {
      setQuestion(undefined)
      setFailed(true)
      setSaving(false)
    }
  }
  const notice = stale ? 'conflict' : failed ? 'saveFailed' : error
  const footer = question ? (
    <>
      <span role="alert">
        {t(
          question === 'remove' ? 'settings.mocks.confirmRemove' : 'settings.mocks.confirmDiscard'
        )}
      </span>
      <button
        type="button"
        className="btn"
        disabled={saving}
        onClick={() => setQuestion(undefined)}
      >
        {t('common.cancel')}
      </button>
      <button
        type="button"
        id="rule-confirm"
        className="btn ruleDanger"
        disabled={saving}
        onClick={() => (question === 'remove' ? void commit(true) : close())}
      >
        {t(question === 'remove' ? 'settings.mocks.remove' : 'settings.mocks.discard')}
      </button>
    </>
  ) : (
    <>
      {editing && (
        <button
          type="button"
          className="btn ruleDanger"
          id="rule-remove"
          disabled={saving || stale}
          onClick={() => setQuestion('remove')}
        >
          {t('settings.mocks.remove')}
        </button>
      )}
      <span role="status" data-source={plan.source} className={notice ? 'fieldValidation' : ''}>
        {notice
          ? t(`settings.mocks.${notice}` as const)
          : t('settings.mocks.position') + ' #' + (plan.index + 1)}
      </span>
      <button type="button" className="btn" disabled={saving} onClick={dismiss}>
        {t('common.cancel')}
      </button>
      <button
        type="button"
        className="btn primary"
        id="rule-save"
        disabled={saving || stale || needsBridge}
        onClick={() => void commit()}
      >
        {t('settings.mocks.saveOne')}
      </button>
    </>
  )
  return (
    <Modal
      width={620}
      title={editing ? t('settings.mocks.edit') + ' #' + (index + 1) : t('settings.mocks.create')}
      className="settings ruleEditor"
      onClose={dismiss}
      footer={footer}
    >
      <fieldset disabled={locked} className="settingsPage" aria-busy={saving}>
        <div className="settingsRows">
          <div className="field ruleIdentity">
            <label>
              {t('settings.mocks.method')}
              <input
                type="text"
                list="mock-methods"
                id="rule-method"
                value={fields.apiName}
                autoComplete="off"
                spellCheck={false}
                placeholder="getNetworkType"
                aria-invalid={error === 'apiName' || error === 'reserved' || error === 'realAuth'}
                onChange={(e) => change({ apiName: e.target.value })}
              />
            </label>
            <datalist id="mock-methods">
              {methods.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <label>
              {t('settings.mocks.name')}
              <input
                type="text"
                id="rule-name"
                value={fields.ruleName}
                autoComplete="off"
                placeholder={fields.apiName || t('settings.mocks.optional')}
                onChange={(e) => change({ ruleName: e.target.value })}
              />
            </label>
            <label>
              {t('settings.mocks.enabled')}
              <input
                type="checkbox"
                checked={fields.enable}
                id="rule-enabled"
                onChange={(e) => change({ enable: e.target.checked })}
              />
            </label>
          </div>
          <div className="field mockScope">
            <label htmlFor="rule-origin">{t('settings.mocks.scope')}</label>
            <select
              id="rule-origin"
              value={fields.origin}
              title={fields.origin || t('settings.mocks.allSites')}
              onChange={(e) => change({ origin: e.target.value })}
            >
              <option value="">{t('settings.mocks.allSites')}</option>
              {site ? (
                <option value={site}>
                  {t('settings.mocks.thisSite')} · {site}
                </option>
              ) : (
                <option disabled value="none">
                  {t('settings.mocks.noSite')}
                </option>
              )}
              {fields.origin && fields.origin !== site && (
                <option value={fields.origin}>{fields.origin}</option>
              )}
            </select>
          </div>
          {target && (
            <div className="field sdkMapping">
              <span>
                {!needsBridge && <>{t('methods.literal')} </>}
                {t('methods.bridge')} · {sdkLabel(target)}
              </span>
              {requiresRealAuth(target.method) ? (
                <span>{t('settings.mocks.realAuth')}</span>
              ) : (
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    if (target.condition && !sample.trim())
                      setSample(JSON.stringify(target.condition))
                    change({
                      apiName: target.method,
                      ...(!filters.length ? { paramRules: sdkFilters(target.condition) } : {})
                    })
                  }}
                >
                  {t('methods.use')}
                </button>
              )}
            </div>
          )}
          <div className="field ruleConditions">
            <span>{t('settings.mocks.filters')}</span>
            <span>{t(filters.length ? 'settings.mocks.every' : 'settings.mocks.any')}</span>
            <button
              type="button"
              className="btn"
              id="add-condition"
              onClick={() => {
                change({ paramRules: [...filters, { name: '', regExp: '' }] })
                requestAnimationFrame(() =>
                  document.getElementById('rule-key-' + filters.length)?.focus()
                )
              }}
            >
              {t('settings.mocks.addFilter')}
            </button>
          </div>
          {filters.map((filter, i) => (
            <div className="field ruleFilter" key={i}>
              {(['name', 'regExp'] as const).map((key) => {
                const label = t(
                  key === 'name' ? 'settings.mocks.param' : 'settings.mocks.expression'
                )
                return (
                  <input
                    type="text"
                    key={key}
                    autoComplete="off"
                    id={key === 'name' ? 'rule-key-' + i : 'rule-re-' + i}
                    spellCheck={false}
                    placeholder={label}
                    aria-label={label + ' ' + (i + 1)}
                    value={filter[key]}
                    aria-invalid={
                      parsed.index === i &&
                      ((error === 'regex' && key === 'regExp') ||
                        (error === 'condition' && !filter[key].trim()))
                    }
                    onChange={(e) =>
                      change({
                        paramRules: filters.map((p, j) =>
                          j === i ? { ...p, [key]: e.target.value } : p
                        )
                      })
                    }
                  />
                )
              })}
              <button
                type="button"
                className="tbtn icon"
                aria-label={t('settings.mocks.removeFilter') + ' ' + (i + 1)}
                onClick={() => change({ paramRules: filters.filter((_, j) => j !== i) })}
              >
                <CloseIcon aria-hidden />
              </button>
            </div>
          ))}
          {!parsed.error && (plan.blockedBy !== null || plan.hides.length > 0) && (
            <div role="status" className="ruleWarning">
              {plan.blockedBy !== null
                ? t('settings.mocks.shadowed') + ' #' + (plan.blockedBy + 1)
                : t('settings.mocks.hides') + ' ' + plan.hides.map((i) => '#' + (i + 1)).join(', ')}
            </div>
          )}
        </div>
        <div className="settingsRows">
          <div className="field ruleResponse">
            <label htmlFor="rule-body">{t('settings.mocks.response')}</label>
            <div className="segmented" role="group" aria-label={t('settings.mocks.status')}>
              {(['success', 'fail'] as const).map((status) => (
                <button
                  type="button"
                  key={status}
                  data-result={status}
                  className={fields.status === status ? 'active' : ''}
                  aria-pressed={fields.status === status}
                  onClick={() => change({ status })}
                >
                  {t(status === 'success' ? 'settings.mocks.success' : 'settings.mocks.fail')}
                </button>
              ))}
            </div>
          </div>
          <div className="field fieldColumn ruleBody">
            <textarea
              id="rule-body"
              rows={5}
              className="mockRulesEditor"
              spellCheck={false}
              aria-invalid={error === 'body'}
              value={fields.body}
              onChange={(e) => change({ body: e.target.value })}
            />
          </div>
        </div>
        <div className="settingsRows">
          <div className="field fieldColumn mockProbe">
            <label htmlFor="rule-sample">
              {t('settings.mocks.preview')}
              {testSite && (fields.origin || rules.some((rule) => rule.origin)) && (
                <code className="mockTestOrigin" title={testSite}>
                  {testSite}
                </code>
              )}
            </label>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                setAttempted(true)
                setTested(true)
              }}
            >
              <input
                type="text"
                value={sample}
                id="rule-sample"
                spellCheck={false}
                autoComplete="off"
                placeholder={t('settings.mocks.sample')}
                onChange={(e) => {
                  setSample(e.target.value)
                  setTested(false)
                }}
              />
              <button type="submit" className="btn" disabled={stale || needsBridge}>
                {t('settings.mocks.try')}
              </button>
            </form>
            {result && !stale && (
              <output data-kind={result.kind}>
                {t(`settings.mocks.${result.kind}` as const)}
                {result.kind === 'hit' && (
                  <>
                    {' '}
                    #{result.row} · {next?.[result.row - 1]?.ruleName}
                    <pre>{JSON.stringify(result.payload, null, 2)}</pre>
                  </>
                )}
              </output>
            )}
          </div>
        </div>
      </fieldset>
    </Modal>
  )
}
