import { useRef, useState, type KeyboardEvent } from 'react'
import type { I18nKey } from '@shared/i18n'
import { RefreshIcon, SearchIcon } from './icons'

export interface TenantChoice {
  userId: string
  name: string
  avatar: string
  status: 'current' | 'available' | 'inactive' | 'incomplete' | 'unknown'
}

interface Props {
  rows: TenantChoice[]
  t: (key: I18nKey) => string
  busy: 'switch' | 'refresh' | null
  message: I18nKey | null
  refresh: () => void
  choose: (userId: string) => void
}

export function TenantChoices({ rows, t, busy, message, refresh, choose }: Props) {
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const filter = query.trim().toLowerCase()
  const matches = rows.filter((row) =>
    (row.name || t('tenant.unnamed')).toLowerCase().includes(filter)
  )
  const searchable = rows.length > 5 || !!query
  function onKey(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Escape' && query) {
      e.preventDefault()
      setQuery('')
      search.current?.focus()
      return
    }
    // A search with no selectable result must never move focus to Sign out.
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const choices = [...(list.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])]
    const index = choices.findIndex((button) => button === document.activeElement)
    const next = e.key === 'ArrowDown' ? index + 1 : index < 0 ? choices.length - 1 : index - 1
    if (search.current && (next < 0 || next >= choices.length)) search.current.focus()
    else if (choices.length) choices[(next + choices.length) % choices.length]?.focus()
  }

  return (
    <div className="tenantChoices" aria-busy={!!busy}>
      <div className="tenantHeading">
        <strong>
          {t('toolbar.switchTenant')}{' '}
          <span aria-live="polite">
            {filter ? matches.length + ' / ' : ''}
            {rows.length}
          </span>
        </strong>
        <button
          type="button"
          className="tbtn"
          disabled={!!busy}
          onClick={refresh}
          aria-label={t('tenant.refreshList')}
          title={t('tenant.refreshList')}
        >
          {busy === 'refresh' ? (
            <span className="spinner sm" aria-hidden />
          ) : (
            <RefreshIcon aria-hidden />
          )}
          {t('tenant.refresh')}
        </button>
      </div>
      <div className="tenantBody" onKeyDown={onKey}>
        {searchable && (
          <label className="tenantFilter">
            <SearchIcon aria-hidden />
            <input
              type="search"
              ref={search}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-label={t('tenant.search')}
              placeholder={t('tenant.search')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        )}
        <div ref={list} className="tenantRows" role="group" aria-label={t('toolbar.switchTenant')}>
          {matches.map((row) => {
            const name = row.name || t('tenant.unnamed')
            const status = row.status === 'available' ? '' : t(`tenant.${row.status}`)
            return (
              <button
                type="button"
                key={row.userId}
                className="menu-item"
                data-tenant={row.status}
                title={status ? name + ' · ' + status : name}
                disabled={!!busy || row.status !== 'available'}
                aria-current={row.status === 'current' || undefined}
                onClick={() => choose(row.userId)}
              >
                <span className="avatar" aria-hidden>
                  {row.avatar ? <img src={row.avatar} alt="" /> : Array.from(name)[0]}
                </span>
                <span className="tenantName">{name}</span>
                {status && <small>{status}</small>}
              </button>
            )
          })}
          {!matches.length && (
            <div className="tenantNote" role="status">
              {t('tenant.empty')}
            </div>
          )}
        </div>
      </div>
      {(busy === 'switch' || message || matches.some((row) => row.status === 'incomplete')) && (
        <div role="status" className="tenantNote">
          {t(busy === 'switch' ? 'tenant.switching' : (message ?? 'tenant.hint'))}
        </div>
      )}
    </div>
  )
}
