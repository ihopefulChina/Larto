import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { VirtualFile, VirtualFiles } from '@shared/ipc'
import type { I18nKey } from '@shared/i18n'
import { invoke, on } from '@/lib/bridge'
import { storageSize } from '@/lib/storage-size'
import { useApp, useT } from '@/store/app'
import { canManageSite, useSimulator } from '@/store/simulator'
import { Modal } from '../Modal'
import { RefreshIcon } from '../icons'
import '../../styles/virtual-files.css'

type Group = 'saved' | 'temporary'
const pageSize = 50

function close() {
  const app = useApp.getState()
  if (app.modal === 'files') app.openModal(null)
}

// Make invisible direction changes visible in the confirmation as well as in the table.
function display(path: string) {
  return path.replace(
    /[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  )
}

export function VirtualFilesModal() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const [target] = useState(() => {
    const { webContentsId, visibility } = useSimulator.getState()
    return { id: webContentsId, documentId: visibility?.documentId }
  })
  const current = useSimulator(
    (s) =>
      canManageSite(s) &&
      s.webContentsId === target.id &&
      s.visibility?.documentId === target.documentId
  )
  const [catalog, setCatalog] = useState<VirtualFiles | null>()
  const [group, setGroup] = useState<Group | undefined>(
    () => useApp.getState().fileQuota ?? undefined
  )
  const [largestFirst, setLargestFirst] = useState(() => !!useApp.getState().fileQuota)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const [selected, select] = useState<VirtualFile>()
  const [message, setMessage] = useState<I18nKey>()
  const [busy, setBusy] = useState(false)
  const serial = useRef(0)
  const deleting = useRef(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const restoreFocus = useRef<string | undefined>(undefined)
  const table = useRef<HTMLUListElement>(null)
  const refresh = useCallback(async () => {
    const { id, documentId } = target
    if (!id || !documentId) return close()
    const revision = ++serial.current
    setBusy(true)
    const result = await invoke('files:inspect', id, documentId).catch(() => null)
    if (revision !== serial.current) return
    setCatalog(result)
    if (result)
      setGroup(
        (old) =>
          old ??
          (result.saved.entries.length || !result.temporary.entries.length ? 'saved' : 'temporary')
      )
    setBusy(false)
  }, [target])

  useEffect(() => {
    if (!current) return close()
    let timer: ReturnType<typeof setTimeout>
    const off = on('files:changed', (reason) => {
      if (reason === 'expired') return close()
      if (deleting.current) return
      serial.current++
      setBusy(true)
      select(undefined)
      setMessage('catalog.changed')
      clearTimeout(timer)
      timer = setTimeout(() => void refresh(), 100)
    })
    void refresh()
    return () => {
      serial.current++
      off()
      clearTimeout(timer)
    }
  }, [current, refresh])

  const copy = async (path: string) => {
    const revision = serial.current
    const result = await invoke('app:copyText', path).then(
      () => true,
      () => false
    )
    if (revision === serial.current) setMessage(result ? 'preview.copied' : 'preview.copyFailed')
  }
  const remove = async () => {
    const { id, documentId } = target
    if (!id || !documentId || !current || !selected || busy || deleting.current) return
    deleting.current = true
    const revision = ++serial.current
    setBusy(true)
    const result = await invoke('files:remove', id, documentId, selected.token).catch(
      () => 'failed' as const
    )
    deleting.current = false
    if (revision !== serial.current) return
    select(undefined)
    setMessage(`catalog.${result}`)
    await refresh()
  }
  const dismiss = () => {
    if (!selected) return close()
    if (!deleting.current) select(undefined)
  }
  const active = group ?? 'saved'
  const filter = query.trim().toLowerCase()
  const rows = useMemo(() => {
    const entries = catalog?.[active].entries ?? []
    const matches = filter
      ? entries.filter((file) => file.path.toLowerCase().includes(filter))
      : entries
    return largestFirst ? matches.toSorted((a, b) => b.size - a.size) : matches
  }, [catalog, active, filter, largestFirst])
  useEffect(() => {
    if (selected) {
      restoreFocus.current = selected.token
      cancel.current?.focus()
    } else if (restoreFocus.current && !busy) {
      const index = rows.findIndex((row) => row.token === restoreFocus.current)
      const previous = table.current?.querySelectorAll<HTMLButtonElement>('.fileRemove')[index]
      const target = previous ?? search.current
      target?.focus()
      restoreFocus.current = undefined
    }
  }, [selected, busy, rows])
  const time = new Intl.DateTimeFormat(lang, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
  return (
    <Modal
      title={t('catalog.title')}
      className="virtualFiles"
      width={680}
      onClose={dismiss}
      dismissible={!selected || !busy}
      footer={
        selected ? (
          <>
            <button className="btn" type="button" disabled={busy} ref={cancel} onClick={dismiss}>
              {t('common.cancel')}
            </button>
            <button
              className="btn confirmRemove"
              type="button"
              disabled={busy}
              onClick={() => void remove()}
            >
              {t('catalog.confirmButton')}
            </button>
          </>
        ) : (
          <>
            <span role="status">
              {catalog && (busy ? t('toolbar.loading') : message && t(message))}
            </span>
            <button className="btn primary" type="button" onClick={close}>
              {t('common.close')}
            </button>
          </>
        )
      }
    >
      {catalog ? (
        <>
          <div className="fileOrigin">
            <strong dir="ltr" data-engine={catalog.source} title={catalog.origin}>
              {catalog.origin}
            </strong>
            {!selected && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setMessage(undefined)
                  void refresh()
                }}
              >
                <RefreshIcon aria-hidden />
                {t('catalog.refresh')}
              </button>
            )}
          </div>
          {selected ? (
            <section className="fileConfirm">
              <h3>{t('catalog.confirm')}</h3>
              <code dir="ltr">{display(selected.path)}</code>
              <span>
                {storageSize(selected.size)} · {time.format(selected.modified * 1000)}
              </span>
              <p>{t('catalog.warning')}</p>
            </section>
          ) : (
            <>
              <div className="fileGroups">
                {(['saved', 'temporary'] as const).map((key) => {
                  const area = catalog[key]
                  return (
                    <button
                      type="button"
                      data-files={key}
                      aria-pressed={active === key}
                      key={key}
                      onClick={() => {
                        setGroup(key)
                        setLimit(pageSize)
                        setQuery('')
                        setMessage(undefined)
                      }}
                    >
                      <span>
                        <b>
                          {t(`catalog.${key}`)} <small>{area.entries.length}</small>
                        </b>
                        <span>
                          {storageSize(area.used)} / {storageSize(catalog.limit)}
                        </span>
                      </span>
                      <progress
                        value={area.used}
                        max={catalog.limit}
                        aria-label={t(`catalog.${key}`)}
                        title={t('catalog.remaining').replace(
                          '{size}',
                          storageSize(Math.max(0, catalog.limit - area.used))
                        )}
                      />
                    </button>
                  )
                })}
              </div>
              <p className="fileNote">
                {t(
                  active === 'temporary'
                    ? 'catalog.temporaryHint'
                    : catalog.source === 'memory'
                      ? 'catalog.memoryHint'
                      : 'catalog.savedHint'
                )}
              </p>
              <div className="fileTools">
                <input
                  type="search"
                  autoComplete="off"
                  ref={search}
                  spellCheck={false}
                  value={query}
                  placeholder={t('catalog.find')}
                  aria-label={t('catalog.find')}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setLimit(pageSize)
                    setMessage(undefined)
                  }}
                />
                <span>
                  {t('catalog.remaining').replace(
                    '{size}',
                    storageSize(Math.max(0, catalog.limit - catalog[active].used))
                  )}
                </span>
                <button
                  type="button"
                  aria-pressed={largestFirst}
                  onClick={() => {
                    setLargestFirst((value) => !value)
                    setLimit(pageSize)
                  }}
                >
                  {t('catalog.largest')}
                </button>
              </div>
              <ul
                className="fileRows"
                ref={table}
                aria-busy={busy}
                key={active + query + largestFirst}
              >
                {rows.length === 0 && (
                  <li className="fileEmpty">
                    {t(
                      filter
                        ? 'catalog.noResults'
                        : active === 'temporary'
                          ? 'catalog.noneTemporary'
                          : 'catalog.noneSaved'
                    )}
                  </li>
                )}
                {rows.slice(0, limit).map((row) => {
                  const path = display(row.path)
                  return (
                    <li key={row.token}>
                      <div>
                        <code dir="ltr" title={path}>
                          {path}
                        </code>
                        <span>
                          {storageSize(row.size)} · {time.format(row.modified * 1000)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="fileCopy"
                        disabled={busy}
                        aria-label={t('catalog.copy') + ' ' + path}
                        onClick={() => void copy(row.path)}
                      >
                        {t('catalog.copy')}
                      </button>
                      <button
                        type="button"
                        className="fileRemove"
                        disabled={busy}
                        aria-label={t('catalog.remove') + ' ' + path}
                        onClick={() => {
                          select(row)
                          setMessage(undefined)
                        }}
                      >
                        {t('catalog.remove')}
                      </button>
                    </li>
                  )
                })}
                {rows.length > limit && (
                  <li>
                    <button type="button" onClick={() => setLimit(limit + pageSize)}>
                      {t('catalog.more')}
                    </button>
                  </li>
                )}
              </ul>
            </>
          )}
        </>
      ) : catalog === null ? (
        <>
          <p role="alert">{t('catalog.loadFailed')}</p>
          <button className="btn" type="button" onClick={() => void refresh()}>
            {t('simulator.retry')}
          </button>
        </>
      ) : (
        <p role="status">{t('toolbar.loading')}</p>
      )}
    </Modal>
  )
}
