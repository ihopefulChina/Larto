import { toggleWebPreview, useSimulator } from '@/store/simulator'
import { BacklightControl } from '@/components/BacklightControl'
import { AccelerometerControl } from '@/components/AccelerometerControl'
import { CompassControl } from '@/components/CompassControl'
import { useEffect, useRef, useState } from 'react'
import { DEBUG_PANELS, type FeishuEnv, type Language, type ThemeMode } from '@shared/settings'
import { applyOrder, beginRule, useMockDraft } from '@/store/mock-editor'
import { MockBatchEditor } from './MockBatchEditor'
import { MockRuleEditor } from './MockRuleEditor'
import { useApp, useT } from '@/store/app'
import { useMcpStatus } from '@/lib/mcp-status'
import { RecoveryMessage } from '../SettingsRecovery'
import { Modal } from '../Modal'
import { useProxyEditor } from './ProxyEditor'
import { useLocationEditor } from './LocationEditor'
import { MockRoutingPanel } from './MockRoutingPanel'

import { ShortcutEditor } from './ShortcutEditor'

type SettingsTab = 'shortcuts' | 'general' | 'network' | 'debug' | 'app'

const TABS: SettingsTab[] = ['general', 'network', 'debug', 'shortcuts', 'app']

function EnvironmentSetting({ env }: { env: FeishuEnv }) {
  const t = useT()
  const [pending, setPending] = useState<FeishuEnv>()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const group = useRef<HTMLDivElement>(null)
  const cancel = () => {
    if (saving) return
    setPending(undefined)
    setFailed(false)
    group.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus()
  }
  const apply = async () => {
    if (saving || !pending || useApp.getState().settings.env !== env) return
    setSaving(true)
    setFailed(false)
    try {
      await useApp.getState().setSetting('env', pending)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div
      className="environmentSetting"
      data-escape-scope={pending ? '' : undefined}
      onKeyDown={(e) => {
        if (pending && e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          cancel()
        }
      }}
    >
      <div className="field">
        <span id="set-env">{t('settings.env')}</span>
        <div
          className="segmented"
          ref={group}
          role="radiogroup"
          aria-labelledby="set-env"
          aria-describedby="env-hint"
        >
          {(['feishu', 'lark'] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={env === id}
              className={env === id ? 'active' : ''}
              disabled={saving}
              onClick={() => (env === id ? cancel() : setPending(id))}
            >
              {t(`settings.env.${id}`)}
            </button>
          ))}
        </div>
      </div>
      <p id="env-hint" className="settingsHint">
        {t('settings.env.hint')}
      </p>
      {pending && (
        <div className="environmentConfirm" role="group" aria-describedby="env-hint">
          {failed && <span role="alert">{t('settings.env.failed')}</span>}
          <button type="button" className="btn" autoFocus disabled={saving} onClick={cancel}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={saving}
            onClick={() => void apply()}
          >
            {t(`settings.env.switch.${pending}`)}
          </button>
        </div>
      )}
    </div>
  )
}

export function SettingsModal() {
  const t = useT()
  const settings = useApp((s) => s.settings)
  const webPreview = useSimulator((s) => s.webPreview)
  const info = useApp((s) => s.info)
  const setSetting = useApp((s) => s.setSetting)
  const { raw, form } = useMockDraft()
  const [start] = useState(() => useApp.getState().settingsStart)
  const [tab, setTab] = useState<SettingsTab>(() =>
    raw || form || start === 'mocks' ? 'debug' : start
  )
  const mcp = useMcpStatus(tab === 'app')
  useEffect(() => {
    if (start !== 'mocks' || raw || form) return
    const frame = requestAnimationFrame(() => {
      document.getElementById('settings-mocks')?.scrollIntoView({ block: 'start' })
      document.getElementById('add-mock-rule')?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [start])
  const { proxyEditor, commitProxy, focusProxy } = useProxyEditor(tab === 'network')
  const [mcpPort, setMcpPort] = useState(String(settings.mcp.port))
  const { locationEditor, commitLocation } = useLocationEditor()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const commitMcpPort = () => {
    const port = Number(mcpPort)
    if (Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== settings.mcp.port)
      void setSetting('mcp', { ...settings.mcp, port })
    else setMcpPort(String(settings.mcp.port))
  }
  const closeSettings = async () => {
    const [locationSaved, proxySaved] = await Promise.all([commitLocation(), commitProxy()])
    const app = useApp.getState()
    if (!mounted.current || app.modal !== 'settings' || useMockDraft.getState().form) return
    if (!proxySaved) {
      setTab('network')
      requestAnimationFrame(focusProxy)
    } else if (locationSaved) {
      const draft = useMockDraft.getState().raw
      app.openModal(null)
      if (draft && !draft.saving) app.showToast(t('settings.mocks.retained'))
    } else {
      setTab('debug')
      if (!locationSaved)
        requestAnimationFrame(() => {
          const invalid = document.querySelector<HTMLInputElement>(
            '.locationPair [aria-invalid=true]'
          )
          ;(invalid ?? document.getElementById('set-location-lat'))?.focus()
        })
    }
  }

  if (form) return <MockRuleEditor form={form} />

  const seg = <V extends string>(
    labelledBy: string,
    value: V,
    options: [V, string][],
    onChange: (v: V) => void
  ) => (
    <div className="segmented" role="radiogroup" aria-labelledby={labelledBy}>
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === value}
          className={v === value ? 'active' : ''}
          onClick={() => onChange(v)}
        >
          {label}
        </button>
      ))}
    </div>
  )

  return (
    <Modal
      title={t('settings.title')}
      width={620}
      className="settings"
      onClose={() => void closeSettings()}
    >
      <div className="settingsPage">
        {info?.settingsMemoryOnly && (
          <div className="settingsStorageWarning" role="status">
            <span aria-hidden="true">!</span>
            <div>
              <RecoveryMessage issue={info.settingsIssue} />
            </div>
          </div>
        )}
        {info?.accountStorage === 'memoryOnly' &&
          (!info.settingsMemoryOnly || info.settingsIssue === 'changed') && (
            <div className="settingsStorageWarning" role="status">
              <span aria-hidden="true">!</span>
              <div>
                <strong>{t('settings.accountStorage.memoryOnlyTitle')}</strong>
                <p>{t('settings.accountStorage.memoryOnly')}</p>
              </div>
            </div>
          )}

        <div className="settingsTabs" role="tablist" aria-label={t('settings.title')}>
          {TABS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`settings-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`settings-panel-${id}`}
              className={tab === id ? 'active' : ''}
              onClick={() => setTab(id)}
            >
              {t(`settings.tab.${id}` as const)}
            </button>
          ))}
        </div>

        {tab === 'shortcuts' && <ShortcutEditor />}
        {tab === 'general' && (
          <div
            id="settings-panel-general"
            role="tabpanel"
            aria-labelledby="settings-tab-general"
            className="settingsPanel"
          >
            <section className="settingsSection" aria-labelledby="settings-general">
              <h3 id="settings-general" className="section-title">
                {t('settings.general')}
              </h3>
              <div className="settingsRows">
                <div className="field">
                  <span id="set-appearance">{t('settings.appearance')}</span>
                  {seg<ThemeMode>(
                    'set-appearance',
                    settings.theme,
                    [
                      ['system', t('menu.appearance.system')],
                      ['light', t('menu.appearance.light')],
                      ['dark', t('menu.appearance.dark')]
                    ],
                    (v) => void setSetting('theme', v)
                  )}
                </div>
                <div className="field">
                  <span id="set-language">{t('settings.language')}</span>
                  {seg<Language>(
                    'set-language',
                    settings.language,
                    [
                      ['system', t('menu.language.system')],
                      ['zh-CN', '简体中文'],
                      ['en-US', 'English']
                    ],
                    (v) => void setSetting('language', v)
                  )}
                </div>
                <p className="settingsHint">{t('settings.language.hint')}</p>
                <EnvironmentSetting env={settings.env} key={settings.env} />
                <div className="field">
                  <label htmlFor="set-startup-panel">{t('settings.startupPanel')}</label>
                  <select
                    id="set-startup-panel"
                    value={settings.startupPanel}
                    aria-describedby="startup-panel-hint"
                    onChange={(event) => {
                      const panel = DEBUG_PANELS.find((key) => key === event.target.value)
                      if (panel)
                        void setSetting('startupPanel', panel).catch(() =>
                          useApp.getState().showToast(t('settings.reopenFailed'))
                        )
                    }}
                  >
                    <option value="devtools">DevTools</option>
                    <option value="jsapi">{t('trace.title')}</option>
                    <option value="network">{t('network.short')}</option>
                    <option value="console">{t('console.title')}</option>
                  </select>
                </div>
                <p id="startup-panel-hint" className="settingsHint">
                  {t(settings.showDevTools ? 'settings.panelHint' : 'settings.panelHidden')}
                </p>
                <div className="field">
                  <label htmlFor="set-reopen">{t('settings.reopen')}</label>
                  <input
                    id="set-reopen"
                    type="checkbox"
                    checked={settings.reopenLastUrl}
                    aria-describedby="reopen-hint"
                    onChange={(e) =>
                      void setSetting('reopenLastUrl', e.target.checked).catch(() =>
                        useApp.getState().showToast(t('settings.reopenFailed'))
                      )
                    }
                  />
                </div>
                <p id="reopen-hint" className="settingsHint">
                  {t('settings.reopenHint')}
                </p>
              </div>
            </section>

            <section className="settingsSection" aria-labelledby="settings-update">
              <h3 id="settings-update" className="section-title">
                {t('settings.update')}
              </h3>
              <div className="settingsRows">
                <div className="field">
                  <label htmlFor="set-autoupdate">{t('settings.autoCheckUpdates')}</label>
                  <input
                    id="set-autoupdate"
                    type="checkbox"
                    checked={settings.autoCheckUpdates}
                    onChange={(e) => void setSetting('autoCheckUpdates', e.target.checked)}
                  />
                </div>
              </div>
            </section>
          </div>
        )}

        {tab === 'network' && (
          <div
            id="settings-panel-network"
            role="tabpanel"
            aria-labelledby="settings-tab-network"
            className="settingsPanel"
          >
            {proxyEditor}
          </div>
        )}

        {tab === 'debug' && (
          <div
            id="settings-panel-debug"
            role="tabpanel"
            aria-labelledby="settings-tab-debug"
            className="settingsPanel"
          >
            {locationEditor}
            <CompassControl />
            <AccelerometerControl />
            <BacklightControl />
            <section className="settingsSection" aria-labelledby="settings-web-preview">
              <div className="settingsSectionHead">
                <h3 id="settings-web-preview" className="section-title">
                  {t('schema.title')}
                </h3>
                <p id="schema-help">{t('schema.hint')}</p>
              </div>
              <div className="settingsRows">
                <div className="field">
                  <label htmlFor="set-web-preview">{t('schema.label')}</label>
                  <input
                    id="set-web-preview"
                    type="checkbox"
                    checked={webPreview}
                    aria-describedby="schema-help"
                    onChange={toggleWebPreview}
                  />
                </div>
              </div>
            </section>
            <section className="settingsSection" aria-labelledby="settings-mocks">
              <div className="settingsSectionHead">
                <h3 id="settings-mocks" className="section-title">
                  {t('settings.mocks')}
                </h3>
                <p>{t('settings.mocks.hint')}</p>
                <button
                  type="button"
                  className="btn"
                  id="add-mock-rule"
                  disabled={!!raw}
                  onClick={() => beginRule(null)}
                >
                  {t('settings.mocks.create')}
                </button>
              </div>
              <div className="settingsRows">
                <MockRoutingPanel
                  rules={settings.mockRules}
                  disabled={!!raw}
                  onChange={(rules) => applyOrder(settings.mockRules, rules)}
                />
                <MockBatchEditor rules={settings.mockRules} draft={raw} />
              </div>
            </section>

            <section className="settingsSection" aria-labelledby="settings-debug">
              <div className="settingsSectionHead">
                <h3 id="settings-debug" className="section-title">
                  {t('settings.debug')}
                </h3>
                <p>{t('settings.remoteDebug.hint')}</p>
              </div>
              <div className="settingsRows">
                <div className="field">
                  <label htmlFor="set-guest-identity" title={t('settings.guestIdentity.hint')}>
                    {t('settings.guestIdentity')}
                  </label>
                  <input
                    id="set-guest-identity"
                    type="checkbox"
                    checked={settings.guestDebugIdentity}
                    onChange={(e) => void setSetting('guestDebugIdentity', e.target.checked)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="set-remote-debug">{t('settings.remoteDebug')}</label>
                  <div className="ctl">
                    <input
                      id="set-remote-debug"
                      type="checkbox"
                      checked={settings.remoteDebugging}
                      onChange={(e) => void setSetting('remoteDebugging', e.target.checked)}
                    />
                    <span
                      className={
                        info?.remoteDebugging.setting === info?.remoteDebugging.active
                          ? ''
                          : 'error'
                      }
                    >
                      {info
                        ? info.remoteDebugging.active
                          ? `127.0.0.1:${info.remoteDebugging.port}`
                          : t('settings.remoteDebug.restart')
                        : ''}
                    </span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {tab === 'app' && (
          <div
            id="settings-panel-app"
            role="tabpanel"
            aria-labelledby="settings-tab-app"
            className="settingsPanel"
          >
            <section className="settingsSection" aria-labelledby="settings-mcp">
              <h3 id="settings-mcp" className="section-title">
                {t('settings.mcp')}
              </h3>
              <div className="settingsRows">
                <div className="field">
                  <label htmlFor="set-mcp">{t('settings.mcp.enabled')}</label>
                  <input
                    id="set-mcp"
                    type="checkbox"
                    checked={settings.mcp.enabled}
                    onChange={(e) =>
                      void setSetting('mcp', { ...settings.mcp, enabled: e.target.checked })
                    }
                  />
                </div>
                <div className="field">
                  <label htmlFor="set-mcp-port">{t('settings.mcp.port')}</label>
                  <div className="ctl mcpStatus">
                    <input
                      id="set-mcp-port"
                      type="number"
                      min={1024}
                      max={65535}
                      value={mcpPort}
                      onChange={(e) => setMcpPort(e.target.value)}
                      onBlur={commitMcpPort}
                    />
                    <span role="status" className={mcp.error ? 'error' : ''}>
                      {mcp.label}
                    </span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}
      </div>
    </Modal>
  )
}
