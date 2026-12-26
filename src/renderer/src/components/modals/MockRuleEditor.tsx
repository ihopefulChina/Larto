import { useEffect, useMemo, useState } from 'react'
import { ListenerHint, localListener, MockProbeResult, ProbeSite } from './MockProbe'
import { methodSuggestions, sdkLabel, sdkTarget } from '@shared/jsapi-catalog'
import { useMethodCatalog, usePreviewRoute } from '@/jsapi/catalog'
import {
  isMockSyncMethod,
  mockDraftHeader,
  planMockEdit,
  requiresRealAuth,
  type MockEditPlan
} from '@shared/mock-rules'
import {
  applyRuleEdit,
  probeMockRoute,
  parseRuleFields,
  sdkRuleMapping,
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
  const filters = fields.paramRules
  const enable = fields.enable
  const origin = fields.origin
  const edit = useMemo(
    () => ({
      index,
      draft: mockDraftHeader(rules, {
        apiName,
        enable,
        paramRules: filters,
        ...(origin ? { origin } : {})
      })
    }),
    [rules, index, apiName, enable, filters, origin]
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
  const [selectedSite, setSelectedSite] = useState<string>()
  const sites = [
    ...new Set([fields.origin, ...rules.map((r) => r.origin)].filter((s): s is string => !!s))
  ]
  const testSite = selectedSite ?? (fields.origin || site)
  const editing = index !== null
  const plan = useEditPlan(form)
  const parsed = useMemo(() => parseRuleFields(fields, form.original), [fields, form.original])
  const sample = form.sample ?? ''
  const [tested, setTested] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [question, setQuestion] = useState<'remove' | 'discard'>()
  const { saving = false, failed = false } = form
  const classify = usePreviewRoute()
  const { entries } = useMethodCatalog()
  const methods = methodSuggestions(entries, false)
  const target = sdkTarget(entries, fields.apiName)
  // Do not rewrite a literal bridge rule that was saved before SDK lookup.
  const changedName = (!editing && !form.copied) || fields.apiName.trim() !== form.original.apiName
  const listener = changedName && localListener(entries, fields.apiName)
  const needsBridge = !!listener || (!!target && changedName)
  const current = useApp((s) => s.settings.mockRules)
  const stale = useMemo(() => JSON.stringify(current) !== JSON.stringify(rules), [rules, current])
  const error =
    parsed.error && (attempted || parsed.error === 'realAuth' || parsed.error === 'reserved')
      ? parsed.error
      : undefined
  const next = parsed.rule && applyRuleEdit(rules, plan, editing, parsed.rule)
  const result =
    !stale &&
    !needsBridge &&
    tested &&
    next &&
    parsed.rule &&
    probeMockRoute(next, parsed.rule.apiName, sample, classify, undefined, testSite || undefined)
  const dirty = JSON.stringify(fields) !== JSON.stringify(form.original)
  const filters = fields.paramRules
  const mapping =
    (target || listener) && sdkRuleMapping(filters, sample, target?.condition, form.generated)
  const locked = saving || !!question
  useEffect(() => {
    setSelectedSite(undefined)
    setTested(false)
  }, [site, fields.origin, fields.apiName])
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
    if (locked || useMockDraft.getState().form !== form) return
    setTested(false)
    useMockDraft.setState({ form: { ...form, failed: false, fields: { ...fields, ...patch } } })
  }
  const applyBridgeMethod = (apiName: string) => {
    if (locked || useMockDraft.getState().form !== form || !mapping) return
    setTested(false)
    useMockDraft.setState({
      form: {
        ...form,
        failed: false,
        generated: target?.condition,
        sample: mapping.sample,
        fields: { ...fields, apiName, paramRules: mapping.paramRules }
      }
    })
  }
  const close = (expected = form) => {
    if (useMockDraft.getState().form !== expected) return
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
      (!remove && needsBridge) ||
      useMockDraft.getState().form !== form ||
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
    // Settings can unmount while IPC is pending. Only the submitting draft owns the reply.
    const pending = { ...form, saving: true, failed: false }
    useMockDraft.setState({ form: pending })
    try {
      await useApp.getState().setSetting('mockRules', updated)
      close(pending)
    } catch {
      if (useMockDraft.getState().form !== pending) return
      setQuestion(undefined)
      useMockDraft.setState({ form: { ...form, saving: false, failed: true } })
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
          {listener && (
            <ListenerHint
              method={listener.method}
              useMethod={() => applyBridgeMethod(listener.method)}
            />
          )}
          {target && mapping && (
            <div className="field sdkMapping">
              <span>
                {!needsBridge && <>{t('methods.literal')} </>}
                {t('methods.bridge')} · {sdkLabel(target)}
                {mapping.replaces && (
                  <small className="mockReplace">
                    {t('settings.mocks.replaceField')} {mapping.replaces}
                  </small>
                )}
              </span>
              {requiresRealAuth(target.method) ? (
                <span>{t('settings.mocks.realAuth')}</span>
              ) : (
                <button
                  className="btn"
                  type="button"
                  onClick={() => applyBridgeMethod(target.method)}
                >
                  {mapping.replaces ? t('settings.mocks.replaceAndUse') : t('methods.use')}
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
              aria-invalid={error === 'body' || error === 'duplicateKey' || error === 'precision'}
              value={fields.body}
              onChange={(e) => change({ body: e.target.value })}
            />
          </div>
        </div>
        <div className="settingsRows">
          <div className="field fieldColumn mockProbe">
            <label htmlFor="rule-sample">{t('settings.mocks.preview')}</label>
            <ProbeSite
              id="rule-test-origin"
              sites={sites}
              site={site}
              selected={testSite}
              change={(value) => {
                setSelectedSite(value)
                setTested(false)
              }}
            />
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
                aria-invalid={!!result && result.invalid}
                spellCheck={false}
                autoComplete="off"
                placeholder={t('settings.mocks.sample')}
                onChange={(e) => {
                  if (locked || useMockDraft.getState().form !== form) return
                  useMockDraft.setState({ form: { ...form, sample: e.target.value } })
                  setTested(false)
                }}
              />
              <button type="submit" className="btn" disabled={stale || needsBridge}>
                {t('settings.mocks.try')}
              </button>
            </form>
            {result && !stale && next && (
              <MockProbeResult
                probe={result}
                rules={next}
                draft={plan.index}
                inserting={!editing}
              />
            )}
          </div>
        </div>
      </fieldset>
    </Modal>
  )
}
