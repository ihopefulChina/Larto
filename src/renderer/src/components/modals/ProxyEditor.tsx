import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProxySettings } from '@shared/settings'
import { parseProxy, proxySessions, type ProxyInspection } from '@shared/proxy'
import { invoke, on } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'

function useProxyCheck(visible: boolean) {
  const page = useSimulator((s) => s.url)
  const closed = useSimulator((s) => s.closed)
  const available = !closed && /^https?:\/\//i.test(page)
  const [report, setReport] = useState<ProxyInspection | null>()
  const [pending, setPending] = useState(false)
  const serial = useRef(0)
  const inspect = useCallback(
    async (compare = false) => {
      const revision = ++serial.current
      setPending(true)
      setReport(undefined)
      try {
        const status = await invoke('proxy:inspect', 'status')
        if (revision !== serial.current) return
        setReport(status)
        if (!available || !status || (!status.ready && !compare)) return
        const result = await invoke('proxy:inspect', compare ? 'all' : 'guest')
        if (revision === serial.current) setReport(result ?? status)
      } catch {
        if (revision === serial.current) setReport(null)
      } finally {
        if (revision === serial.current) setPending(false)
      }
    },
    [available]
  )
  useEffect(() => {
    if (!visible) return
    const update = () => void inspect()
    const off = on('proxy:changing', update)
    update()
    return () => {
      serial.current++
      off()
    }
  }, [page, visible, inspect])
  return { report, pending, available, inspect }
}

function ProxyRoute({ check, busy }: { check: ReturnType<typeof useProxyCheck>; busy: boolean }) {
  const { report, pending, available, inspect } = check
  const t = useT()
  const comparison = report?.comparison
  const format = (routes: string[]) =>
    routes
      .map((value) =>
        value === 'DIRECT' ? t('settings.proxy.direct') : value.replace(/^PROXY /, 'HTTP ')
      )
      .join(' → ')
  const names = (ids: number[]) =>
    ids.map((i) => t(`settings.proxy.session.${proxySessions[i]!}` as const)).join(' · ')
  return (
    <section className="settingsSection proxyRoute" aria-labelledby="proxy-route-title">
      <div className="settingsSectionHead">
        <h3 id="proxy-route-title" className="section-title">
          {t('settings.proxy.route')}
        </h3>
        <p>{t('settings.proxy.scope')}</p>
      </div>
      <div className="settingsRows">
        <div className="field">
          <div className="proxyResult" role="status">
            {busy || pending ? (
              <span>{t('toolbar.loading')}</span>
            ) : comparison ? (
              <>
                <span>{report.origin}</span>
                <strong>{t(`settings.proxy.${comparison.status}` as const)}</strong>
              </>
            ) : report?.origin && report.routes[0] ? (
              <>
                <span>{report.origin}</span>
                <strong>{format(report.routes[0])}</strong>
              </>
            ) : (
              <span>
                {t(
                  !available
                    ? 'settings.proxy.unavailable'
                    : report && !report.ready
                      ? 'settings.proxy.inspectHint'
                      : 'settings.proxy.noResult'
                )}
              </span>
            )}
          </div>
          <div className="proxyRouteActions">
            {available && report?.ready !== false && (
              <button
                className="btn"
                type="button"
                disabled={busy || pending}
                onClick={() => void inspect()}
              >
                {t('settings.proxy.check')}
              </button>
            )}
            {available && (
              <button
                className="btn"
                type="button"
                id="compare-proxy"
                disabled={busy || pending}
                onClick={() => void inspect(true)}
              >
                {t('settings.proxy.compare')}
              </button>
            )}
          </div>
        </div>
        {comparison && !busy && !pending && (
          <div
            className="proxyGroups"
            data-source={comparison.source}
            data-consistency={comparison.status}
          >
            {comparison.groups.map((ids) => (
              <div key={ids[0]}>
                <span>{names(ids)}</span>
                <code>{format(report.routes[ids[0]!]!)}</code>
              </div>
            ))}
            {!!comparison.missing.length && (
              <div>
                <span>{names(comparison.missing)}</span>
                <span>{t('settings.proxy.noResult')}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

export function useProxyEditor(visible: boolean) {
  const t = useT()
  const check = useProxyCheck(visible)
  const active = useApp((s) => s.settings.proxy)
  const setSetting = useApp((s) => s.setSetting)
  const [draft, setDraft] = useState<ProxySettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const manualDraft = useRef<ProxySettings | null>(null)
  const unconfirmed = check.report?.ready === false
  const pending = useRef<Promise<boolean> | null>(null)
  const values = draft ?? active
  const parsed = parseProxy(values)
  const invalid = 'error' in parsed ? parsed : null
  function edit(next: ProxySettings | null) {
    setFailed(false)
    setDraft(
      next &&
        (next.mode !== active.mode || next.url !== active.url || next.bypass !== active.bypass)
        ? next
        : null
    )
  }
  function discard() {
    manualDraft.current = null
    edit(null)
  }
  async function commitProxy(restore = false): Promise<boolean> {
    if (pending.current) return pending.current
    if (!restore && !draft) return true
    const next = restore ? { value: active } : parsed
    if ('error' in next) return false
    setBusy(true)
    setFailed(false)
    pending.current = setSetting('proxy', next.value)
      .then(() => {
        discard()
        return true
      })
      .catch(() => {
        setFailed(true)
        return false
      })
      .finally(() => {
        pending.current = null
        setBusy(false)
      })
    return pending.current
  }
  const focusProxy = () =>
    document.getElementById(invalid ? 'set-proxy-' + invalid.field : 'apply-proxy')?.focus()
  const proxyEditor = (
    <>
      <section className="settingsSection proxyEditor" aria-labelledby="settings-proxy">
        <div className="settingsSectionHead">
          <h3 id="settings-proxy" className="section-title">
            {t('settings.proxy')}
          </h3>
          <p>
            {t(check.report?.ready && !busy ? 'settings.proxy.active' : 'settings.proxy.saved')} ·{' '}
            {t(`settings.proxy.${active.mode}` as const)}
          </p>
        </div>
        <div className="settingsRows">
          {unconfirmed && (
            <div className="field proxyRecovery" role="alert">
              <div>
                <strong>{t('settings.proxy.unconfirmed')}</strong>
                <p>{t('settings.proxy.recoverHint')}</p>
              </div>
              <button
                id="restore-proxy"
                className="btn"
                type="button"
                disabled={busy}
                onClick={() => void commitProxy(true)}
              >
                {t('settings.proxy.restore')}
              </button>
            </div>
          )}
          <div className="field">
            <span id="set-proxy">{t('settings.proxy.mode')}</span>
            <div className="segmented" role="radiogroup" aria-labelledby="set-proxy">
              {(['system', 'none', 'manual'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  disabled={busy}
                  aria-checked={mode === values.mode}
                  className={mode === values.mode ? 'active' : ''}
                  onClick={() => {
                    if (mode === values.mode) return
                    if (values.mode === 'manual')
                      manualDraft.current = invalid?.error === 'credentials' ? null : values
                    edit(
                      mode === 'manual' && manualDraft.current
                        ? manualDraft.current
                        : { ...active, mode }
                    )
                  }}
                >
                  {t(`settings.proxy.${mode}` as const)}
                </button>
              ))}
            </div>
          </div>
          {values.mode === 'manual' &&
            (['url', 'bypass'] as const).map((field) => (
              <div className="field fieldColumn" key={field}>
                <label htmlFor={'set-proxy-' + field}>
                  {t(`settings.proxy.${field}` as const)}
                </label>
                <input
                  type="text"
                  id={'set-proxy-' + field}
                  spellCheck={false}
                  autoComplete="off"
                  value={values[field]}
                  placeholder={
                    field === 'url' ? 'http://127.0.0.1:7890' : '<local>, *.example.com, 10.0.0.0/8'
                  }
                  disabled={busy}
                  required={field === 'url'}
                  aria-invalid={invalid?.field === field}
                  aria-describedby={
                    invalid?.field === field ? 'proxy-state' : 'proxy-hint-' + field
                  }
                  onChange={(e) => edit({ ...values, [field]: e.target.value })}
                  onKeyDown={(event) => {
                    if (
                      event.key !== 'Enter' ||
                      event.nativeEvent.isComposing ||
                      event.nativeEvent.keyCode === 229
                    )
                      return
                    event.preventDefault()
                    if (invalid) focusProxy()
                    else void commitProxy()
                  }}
                />
                <small id={'proxy-hint-' + field}>
                  {t(field === 'url' ? 'settings.proxy.urlHint' : 'settings.proxy.bypassHint')}
                </small>
              </div>
            ))}
          <div className="field proxyFooter">
            <span id="proxy-state" role={invalid || failed ? 'alert' : 'status'}>
              {invalid
                ? t(`settings.proxy.${invalid.error}` as const)
                : t(
                    busy
                      ? 'settings.proxy.applying'
                      : failed
                        ? 'settings.proxy.failed'
                        : draft
                          ? 'settings.proxy.pending'
                          : unconfirmed
                            ? 'settings.proxy.notReady'
                            : 'settings.proxy.effect'
                  )}
            </span>
            {draft && (
              <div className="mockEditorActions">
                <button
                  className="btn"
                  id="discard-proxy"
                  type="button"
                  disabled={busy}
                  onClick={discard}
                >
                  {t('settings.mocks.discard')}
                </button>
                <button
                  className="btn primary"
                  id="apply-proxy"
                  type="button"
                  disabled={busy || !!invalid}
                  onClick={() => void commitProxy()}
                >
                  {t('settings.proxy.apply')}
                </button>
              </div>
            )}
          </div>
        </div>
      </section>
      <ProxyRoute check={check} busy={busy} />
    </>
  )
  return { proxyEditor, commitProxy, focusProxy }
}
