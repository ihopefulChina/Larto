import { useState } from 'react'
import { tenantChoiceStatus } from '@shared/account'
import type { I18nKey } from '@shared/i18n'
import { TenantChoices } from './TenantChoices'
import { SessionNotice } from './SessionNotice'
import { loginProgress } from '@/lib/login-progress'
import { invoke } from '@/lib/bridge'
import { cancelLogin, logout, retrySync, showLoginWindow, useApp, useT } from '@/store/app'
import { Dropdown } from './Dropdown'
import { CloseIcon, UserIcon } from './icons'

export function LoginNotice() {
  const t = useT()
  const progress = loginProgress(useApp((s) => s.account))
  const issue = useApp((s) => s.loginIssue)
  const problem = useApp(({ account }) => {
    if (account.status === 'signedIn')
      return account.saveIssue ?? (account.cookieSyncFailed ? 'sync' : undefined)
    if (account.status === 'signedOut') return account.cleanup ?? account.restoreIssue
    if (account.status === 'expired') return account.cleanup
    return undefined
  })
  const syncFailed = useApp(
    ({ account }) => account.status === 'signedIn' && !!account.cookieSyncFailed
  )
  if (problem)
    return (
      <SessionNotice
        key={problem + syncFailed}
        t={t}
        problem={problem}
        syncFailed={syncFailed}
        issue={issue}
        login={showLoginWindow}
        sync={retrySync}
        retry={async (kind) => {
          const app = useApp.getState()
          try {
            if (kind === 'save') {
              const result = await invoke('account:retrySave')
              if (result !== 'ignored')
                app.showToast(t(result === 'saved' ? 'login.saved' : 'login.saveFailed'))
            } else {
              const result = await invoke('account:retryRestore')
              if (result === 'empty' || result === 'failed')
                app.showToast(t(result === 'empty' ? 'login.restoreEmpty' : 'login.restoreFailed'))
            }
          } catch {
            app.showToast(t('login.retryFailed'))
          }
        }}
      />
    )
  if (!progress && !issue) return null
  return (
    <div className="loginNotice" role={progress ? 'status' : 'alert'}>
      <strong>{t(progress?.message ?? 'login.title')}</strong>
      {progress
        ? progress.cancel && (
            <button type="button" className="linkBtn" onClick={cancelLogin}>
              {t('login.cancel')}
            </button>
          )
        : issue && (
            <>
              <button
                type="button"
                className="tbtn icon"
                aria-label={t('common.close')}
                onClick={() => useApp.setState({ loginIssue: null })}
              >
                <CloseIcon aria-hidden />
              </button>
              <span>{t(`login.${issue}`)}</span>
              <button type="button" className="linkBtn" onClick={showLoginWindow}>
                {t('login.retry')}
              </button>
            </>
          )}
    </div>
  )
}

export function AccountMenu() {
  const t = useT()
  const account = useApp((s) => s.account)
  const signedIn = account.status === 'signedIn'
  const info =
    account.status === 'signedIn' || account.status === 'expired' ? account.account : null
  const initial = info?.user.name?.slice(0, 1) ?? ''

  const [busy, setBusy] = useState<'switch' | 'refresh' | null>(null)
  const [message, setMessage] = useState<I18nKey | null>(null)

  async function updateTenant(id?: string) {
    if (busy || !signedIn || !info) return
    setBusy(id ? 'switch' : 'refresh')
    setMessage(null)
    try {
      if (id) {
        const state = await invoke('account:switchTenant', id)
        if (state.status === 'expired') useApp.getState().showToast(t('toolbar.sessionExpired'))
        if (state.status === 'signedIn' && state.account.user.id === id && !state.cookieSyncFailed)
          useApp.getState().showToast(t('tenant.switched'))
      } else {
        const result = await invoke('account:refreshTenants')
        if (result === 'updated') setMessage('tenant.updated')
      }
    } catch {
      const app = useApp.getState()
      if (
        app.account.status !== 'signedIn' ||
        app.account.account.env !== info.env ||
        app.account.account.user.id !== info.user.id
      )
        return
      if (id) app.showToast(t('toolbar.switchTenantFailed'))
      else setMessage('tenant.refreshFailed')
    } finally {
      setBusy(null)
    }
  }

  const listNote =
    signedIn && account.tenantIssue
      ? account.tenantIssue === 'cached'
        ? 'tenant.cached'
        : 'tenant.partial'
      : null

  // Signed out: the toolbar button *is* the login action (official tool behaviour), no menu.
  if (!info) {
    const progress = loginProgress(account)
    const label = t(
      progress?.focus ? 'toolbar.resumeLogin' : (progress?.message ?? 'toolbar.login')
    )
    return (
      <button
        type="button"
        className="tbtn"
        onClick={showLoginWindow}
        title={label}
        aria-label={label}
        aria-busy={!!progress}
        disabled={!!progress && !progress.focus}
      >
        {progress ? <span className="spinner sm" aria-hidden /> : <UserIcon aria-hidden />}
        {t('toolbar.login')}
      </button>
    )
  }

  return (
    <Dropdown
      align="right"
      className="tenantMenu"
      dialogLabel={t('tenant.account')}
      trigger={(open, toggle) => (
        <button
          type="button"
          className="tbtn icon"
          onClick={() => {
            setMessage(null)
            toggle()
          }}
          title={
            busy === 'switch'
              ? t('tenant.switching')
              : [info.user.name, info.tenant.name].filter(Boolean).join(' · ')
          }
          aria-label={
            busy === 'switch' ? t('tenant.switching') : info.user.name || t('tenant.account')
          }
          aria-busy={!!busy}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <span className={`avatar ${signedIn ? '' : 'expired'}`}>
            {busy === 'switch' ? (
              <span className="spinner sm" aria-hidden />
            ) : info.user.avatar ? (
              <img src={info.user.avatar} alt="" />
            ) : (
              initial
            )}
          </span>
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="account-head">
            <span className="avatar">
              {info.user.avatar ? <img src={info.user.avatar} alt="" /> : initial}
            </span>
            <div>
              <div className="name" title={info.user.name}>
                {info.user.name}
              </div>
              <div className="tenant" title={info.tenant.name}>
                {info.tenant.name || t('tenant.unnamed')}
              </div>
            </div>
          </div>
          {account.status === 'expired' && (
            <div className="menu-label">{t('toolbar.sessionExpired')}</div>
          )}
          {signedIn && (
            <>
              <div className="menu-sep" />
              <TenantChoices
                rows={(info.tenantList.length ? info.tenantList : [info.tenant]).map((tenant) => ({
                  userId: tenant.userId,
                  name: tenant.name,
                  avatar: tenant.avatar,
                  status: tenantChoiceStatus(tenant, info.user.id, account.tenantIssue)
                }))}
                t={t}
                busy={busy}
                message={message === 'tenant.refreshFailed' ? message : (listNote ?? message)}
                refresh={() => void updateTenant()}
                choose={(id) => {
                  close()
                  void updateTenant(id)
                }}
              />
            </>
          )}
          <div className="menu-sep" />
          {!signedIn && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                close()
                showLoginWindow()
              }}
            >
              {t('toolbar.login')}
            </button>
          )}
          <button
            type="button"
            className="menu-item danger"
            onClick={() => {
              close()
              logout()
            }}
          >
            {t('toolbar.logout')}
          </button>
        </>
      )}
    </Dropdown>
  )
}
