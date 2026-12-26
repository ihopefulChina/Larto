import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  areas,
  exceedsStorageLimit,
  MAX_VALUE_UNITS,
  MAX_KEY_UNITS,
  type StorageArea,
  type StorageCommand,
  type StorageFailure,
  type StorageSnapshot,
  type StorageRow
} from '@shared/web-storage'
import { invoke, on } from '@/lib/bridge'
import { storageSize } from '@/lib/storage-size'
import {
  orderedEntries,
  restoreEntry,
  storageEntries,
  type Change,
  type Entry
} from '@/lib/storage-view'
import { comparingStorage, useApp, useT } from '@/store/app'
import { canManageSite, hasSiteDocument, useSimulator } from '@/store/simulator'
import { Modal } from '../Modal'
import { RefreshIcon, SearchIcon, FolderIcon } from '../icons'
import '../../styles/web-storage.css'

const PAGE_SIZE = 30
function display(row: StorageRow) {
  const key = JSON.stringify(row.key)
    .slice(1, -1)
    .replace(
      /[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
    )
  return (
    (!key.trim() || key !== key.trim() ? '"' + key + '"' : key) +
    (row.keyUnits > MAX_KEY_UNITS ? '…' : '')
  )
}
const changeTypes = ['added', 'modified', 'removed'] as const
type View = StorageSnapshot & { entries: Record<StorageArea, Entry[]> }

function close() {
  const app = useApp.getState()
  if (app.modal === 'clearCache' || app.modal === 'storage' || comparingStorage(app.modal))
    app.openModal(null)
}

interface Props {
  back?: (bytes: number | undefined) => void
}
type Editor = { kind: 'add' | 'update'; key: string; value: string }

export function WebStorageModal({ back }: Props) {
  const t = useT()
  const comparing = useApp((s) => comparingStorage(s.modal))
  const [target] = useState(() => {
    const sim = useSimulator.getState()
    return {
      id: sim.webContentsId,
      documentId: sim.visibility?.documentId,
      owner: crypto.randomUUID()
    }
  })
  const mayResume = useSimulator(canManageSite)
  const current = useSimulator(
    (s) =>
      (comparing ? hasSiteDocument(s) : canManageSite(s)) &&
      s.webContentsId === target.id &&
      s.visibility?.documentId === target.documentId
  )
  const serial = useRef(0)
  const [data, setData] = useState<View>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<StorageFailure>()
  const [notice, setNotice] = useState<'saved' | 'deleted'>()
  const [area, setArea] = useState<StorageArea>('local')
  const [query, setQuery] = useState('')
  const [largest, setLargest] = useState(true)
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<Entry | null>()
  const [filter, setFilter] = useState<Change>()
  const [value, setValue] = useState<string>()
  const [editor, setEditor] = useState<Editor>()
  const [question, setQuestion] = useState<'delete' | 'discard'>()
  const cancel = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const stats = data?.usage[area]
  const changes = stats?.changes
  const matches = useMemo(
    () => (data ? orderedEntries(data.entries[area], largest, query, filter) : []),
    [data, area, largest, query, filter]
  )
  const pages = Math.ceil(matches.length / PAGE_SIZE)
  const visible = matches.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const entry = selected === undefined ? visible[0] : selected
  const index = entry?.index
  const row = entry?.row
  const locked = busy || !!question || !!editor
  const needsRefresh = error === 'changed' || error === 'unknown'
  const partial = data && areas.some((a) => data.counts[a] !== data.rows[a].length)
  const limited = !!row && (row.keyUnits > MAX_KEY_UNITS || row.valueUnits > MAX_VALUE_UNITS)
  function select(item?: Entry) {
    setSelected(item)
    setValue(undefined)
    setError(undefined)
    setNotice(undefined)
  }
  function reset() {
    select()
    setPage(0)
    if (list.current) list.current.scrollTop = 0
  }

  async function request(command: StorageCommand, focusKey?: string) {
    const { id, documentId, owner } = target
    if (!id || !documentId || !current) return close()
    const n = ++serial.current
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    if (command.op !== 'update') setValue(undefined)
    try {
      const result = await invoke(
        'storage:request',
        id,
        documentId,
        owner,
        command.op === 'list' && data ? { op: 'list', previous: data.snapshot } : command
      )
      if (n !== serial.current) return
      if (result.kind === 'error') {
        if (result.reason === 'expired') return close()
        setError(result.reason)
        return
      }
      if (result.kind === 'rows') {
        const entries = {
          local: storageEntries(result, 'local', data),
          session: storageEntries(result, 'session', data)
        }
        setData({ ...result, entries })
        const search =
          focusKey !== undefined && !focusKey.toLowerCase().includes(query.toLowerCase())
            ? ''
            : query
        const next = restoreEntry(entries[area], result, area, entry ?? selected, focusKey)
        const ordered = orderedEntries(entries[area], largest, search)
        const position = next ? ordered.indexOf(next) : -1
        setFilter(undefined)
        setQuery(search)
        setSelected(next)
        setPage(
          position < 0
            ? Math.max(0, Math.min(page, Math.ceil(ordered.length / PAGE_SIZE) - 1))
            : Math.floor(position / PAGE_SIZE)
        )
      } else if (result.kind === 'value') {
        setValue(result.value)
      } else {
        setEditor(undefined)
        setData(undefined)
        await request({ op: 'list' }, editor?.key)
        if (n + 1 === serial.current) setNotice(command.op === 'delete' ? 'deleted' : 'saved')
      }
    } catch {
      if (n === serial.current) setError('unknown')
    } finally {
      if (n === serial.current) setBusy(false)
    }
  }

  useEffect(() => {
    const expire = () => {
      const app = useApp.getState()
      if (comparingStorage(app.modal)) app.showToast(t('storage.ended'))
      close()
    }
    if (!current) return expire()
    const off = on('storage:expired', expire)
    void request({ op: 'list' })
    return () => {
      const closing = ++serial.current
      off()
      void invoke('storage:close', target.owner).catch(() => undefined)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (closing === serial.current)
            void invoke('storage:close', target.owner, true).catch(() => undefined)
        })
      )
    }
  }, [target, current])
  useLayoutEffect(() => {
    if (question) cancel.current?.focus()
    else if (editor) form.current?.querySelector<HTMLElement>('input,textarea')?.focus()
  }, [question, editor?.kind])
  useLayoutEffect(() => {
    if (data)
      list.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
  }, [data, largest])
  function cancelEdit() {
    if (
      editor &&
      (needsRefresh ||
        (editor.kind === 'add' ? editor.key !== '' || editor.value !== '' : editor.value !== value))
    )
      setQuestion('discard')
    else {
      setEditor(undefined)
      setError(undefined)
    }
  }
  function exit() {
    if (question) return setQuestion(undefined)
    if (editor) return cancelEdit()
    if (back) back(partial ? undefined : data?.usage.bytes)
    else close()
  }
  const remove = () => {
    if (!data || index === undefined || !row || row.keyUnits > MAX_KEY_UNITS || locked) return
    setQuestion('delete')
  }
  function changePage(next: number) {
    select()
    setPage(next)
    if (list.current) list.current.scrollTop = 0
  }
  if (comparing)
    return (
      <div className="storageSession toolBar-content" role="region" aria-label={t('storage.title')}>
        <FolderIcon aria-hidden />
        <strong>{t('storage.title')}</strong>
        <span>{t(mayResume ? 'storage.actionHint' : 'storage.dismissPageDialog')}</span>
        <button className="btn" type="button" onClick={close}>
          {t('storage.finish')}
        </button>
        <button
          className="btn primary storageResume"
          disabled={!mayResume}
          title={mayResume ? undefined : t('storage.dismissPageDialog')}
          type="button"
          onClick={() => {
            useApp.getState().openModal(back ? 'clearCache' : 'storage')
            void request({ op: 'list' })
          }}
        >
          {t('storage.resume')}
        </button>
      </div>
    )
  return (
    <Modal
      title={t('storage.title')}
      className="webStorage"
      width={800}
      onClose={exit}
      dismissible={!busy}
      footer={
        <>
          <span className="storageNote">{t('storage.note')}</span>
          {!editor && !question && (
            <button className="btn storageExit" disabled={busy} onClick={exit}>
              {t(back ? 'storage.back' : 'common.close')}
            </button>
          )}
        </>
      }
    >
      <div className="storageTop">
        <strong dir="ltr">{data?.origin ?? (busy ? t('storage.loading') : '')}</strong>
        {data && (
          <button
            className="btn storageInteract"
            type="button"
            disabled={locked || !!error}
            title={t('storage.actionHint')}
            onClick={() => {
              setValue(undefined)
              setNotice(undefined)
              useApp.getState().openModal(back ? 'clearCachePage' : 'storagePage')
            }}
          >
            {t('storage.interact')}
          </button>
        )}
        <button
          className="btn storageRefresh"
          disabled={locked}
          onClick={() => void request({ op: 'list' })}
        >
          <RefreshIcon aria-hidden />
          {t('storage.refresh')}
        </button>
      </div>
      {error && (
        <div className="storageWarning" role="alert">
          {t(('storage.' + error) as `storage.${typeof error}`)}
        </div>
      )}
      {!error && notice && (
        <div className="storageSuccess" role="status">
          {t(notice === 'saved' ? 'storage.saved' : 'storage.deleted')}
        </div>
      )}
      {data && stats && (
        <>
          <div className="storageAreas" data-source={data.source}>
            {areas.map((a) => (
              <button
                key={a}
                data-area={a}
                disabled={locked}
                aria-pressed={a === area}
                onClick={() => {
                  if (a === area) return
                  setArea(a)
                  setFilter(undefined)
                  setQuery('')
                  reset()
                }}
              >
                <span>
                  <b>{a}Storage</b>
                  <small>{data.counts[a]}</small>
                  {changeTypes.some((kind) => data.usage[a].changes?.[kind].length) && (
                    <small className="storageChanged">{t('storage.hasChanges')}</small>
                  )}
                  <code>{storageSize(data.usage[a].bytes)}</code>
                </span>
                <i>
                  <i
                    style={{
                      width: (100 * data.usage[a].bytes) / Math.max(1, data.usage.bytes) + '%'
                    }}
                  />
                </i>
              </button>
            ))}
          </div>
          {partial && <p>{t('storage.partial')}</p>}
          <div className="storageTools">
            <label>
              <SearchIcon aria-hidden />
              <input
                disabled={locked}
                type="search"
                aria-label={t('storage.search')}
                placeholder={t('storage.search')}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  reset()
                }}
              />
            </label>
            <select
              disabled={locked}
              aria-label={t('storage.largest')}
              value={largest ? 'size' : 'key'}
              onChange={(e) => {
                const bySize = e.target.value === 'size'
                setLargest(bySize)
                if (entry) {
                  setSelected(entry)
                  setPage(
                    Math.floor(
                      orderedEntries(data.entries[area], bySize, query, filter).indexOf(entry) /
                        PAGE_SIZE
                    )
                  )
                }
              }}
            >
              <option value="size">{t('storage.largest')}</option>
              <option value="key">{t('storage.name')}</option>
            </select>
            <button
              className="btn primary storageAdd"
              disabled={locked}
              onClick={() => {
                setValue(undefined)
                setError(undefined)
                setNotice(undefined)
                setEditor({ kind: 'add', key: '', value: '' })
              }}
            >
              ＋ {t('storage.add')}
            </button>
          </div>
          {changes && (
            <div className="storageDiff" role="group" aria-label={t('storage.compare')}>
              {!changes.complete ? (
                <span>{t('storage.incomplete')}</span>
              ) : !changeTypes.some((kind) => changes[kind].length) ? (
                <span role="status">{t('storage.unchanged')}</span>
              ) : (
                <>
                  <span>{t('storage.compare')}</span>
                  {changeTypes.map((kind) => (
                    <button
                      type="button"
                      key={kind}
                      data-change={kind}
                      aria-pressed={filter === kind}
                      disabled={locked || !changes[kind].length}
                      onClick={() => {
                        setFilter(filter === kind ? undefined : kind)
                        reset()
                      }}
                    >
                      {t(('storage.' + kind) as `storage.${Change}`)} <b>{changes[kind].length}</b>
                    </button>
                  ))}
                  {filter && (
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() => {
                        setFilter(undefined)
                        reset()
                      }}
                    >
                      {t('storage.all')}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          <div className="storageGrid">
            <div className="storageIndex">
              <div className="storageList" ref={list}>
                {!visible.length && (
                  <p>{t(data.entries[area].length ? 'storage.miss' : 'storage.empty')}</p>
                )}
                {visible.map((item, j) => (
                  <button
                    key={item.change === 'removed' ? 'old-' + item.previous : item.index}
                    data-change={item.change}
                    aria-pressed={item === entry && editor?.kind !== 'add'}
                    disabled={locked}
                    onClick={() => select(item)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return
                      if ((e.key === 'Delete' || e.key === 'Backspace') && item === entry) {
                        e.preventDefault()
                        remove()
                      }
                      const next = j + (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0)
                      if (j !== next && visible[next] !== undefined) {
                        e.preventDefault()
                        select(visible[next])
                        list.current?.querySelectorAll('button')[next]?.focus()
                      }
                    }}
                  >
                    <bdi dir="ltr">{display(item.row)}</bdi>
                    {item.change && (
                      <span className="storageTag">
                        {t(('storage.' + item.change) as `storage.${Change}`)}
                      </span>
                    )}
                    <code>{storageSize(item.bytes)}</code>
                  </button>
                ))}
              </div>
              {pages > 1 && (
                <div className="storagePages">
                  <button
                    className="btn"
                    disabled={locked || !page}
                    onClick={() => changePage(page - 1)}
                  >
                    {t('storage.prev')}
                  </button>
                  {page + 1} / {pages}
                  <button
                    className="btn"
                    disabled={locked || page + 1 >= pages}
                    onClick={() => changePage(page + 1)}
                  >
                    {t('storage.next')}
                  </button>
                </div>
              )}
            </div>
            <div className="storageDetail">
              {editor?.kind !== 'add' && row && (
                <bdi dir="ltr" className="storageKey">
                  {display(row)}
                </bdi>
              )}
              {question ? (
                <div className="storageConfirm">
                  <strong>{t(question === 'delete' ? 'storage.ask' : 'storage.discard')}</strong>
                  {question === 'delete' && <p>{t('storage.confirm')}</p>}
                  <div className="storageButtons">
                    <button className="btn" ref={cancel} onClick={() => setQuestion(undefined)}>
                      {t('common.cancel')}
                    </button>
                    <button
                      className="btn danger"
                      onClick={() => {
                        setQuestion(undefined)
                        if (question === 'delete' && index !== undefined)
                          void request({ op: 'delete', snapshot: data.snapshot, area, index })
                        else {
                          setEditor(undefined)
                          setValue(undefined)
                          setError(undefined)
                          if (needsRefresh) void request({ op: 'list' })
                        }
                      }}
                    >
                      {t(
                        question === 'delete'
                          ? 'storage.remove'
                          : needsRefresh
                            ? 'storage.reload'
                            : 'storage.drop'
                      )}
                    </button>
                  </div>
                </div>
              ) : editor ? (
                <form
                  ref={form}
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (busy || needsRefresh) return
                    if (exceedsStorageLimit(editor.key, editor.value)) return setError('large')
                    if (editor.kind === 'add')
                      void request({
                        op: 'add',
                        area,
                        snapshot: data.snapshot,
                        key: editor.key,
                        value: editor.value
                      })
                    else if (index !== undefined)
                      void request({
                        op: 'update',
                        area,
                        index,
                        snapshot: data.snapshot,
                        value: editor.value
                      })
                  }}
                >
                  {editor.kind === 'add' && (
                    <label>
                      {t('storage.key')}
                      <input
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy}
                        value={editor.key}
                        onChange={(e) => setEditor({ ...editor, key: e.target.value })}
                      />
                    </label>
                  )}
                  <label>
                    {t('storage.value')}
                    <textarea
                      autoComplete="off"
                      spellCheck={false}
                      disabled={busy}
                      value={editor.value}
                      onChange={(e) => setEditor({ ...editor, value: e.target.value })}
                    />
                  </label>
                  <div className="storageButtons">
                    <button type="button" className="btn" disabled={busy} onClick={cancelEdit}>
                      {t(needsRefresh ? 'storage.reload' : 'common.cancel')}
                    </button>
                    <button
                      type="submit"
                      className="btn primary"
                      disabled={
                        busy || needsRefresh || (editor.kind === 'update' && value === editor.value)
                      }
                    >
                      {t('storage.save')}
                    </button>
                  </div>
                </form>
              ) : entry?.change === 'removed' ? (
                <div className="storageReveal storageGone" role="status">
                  <strong>
                    {t('storage.removed')} · {storageSize(entry.bytes)}
                  </strong>
                  <span>{t('storage.removedHint')}</span>
                </div>
              ) : selected === null ? (
                <div className="storageReveal storageGone" role="status">
                  {t('storage.unselected')}
                </div>
              ) : row && index !== undefined ? (
                <>
                  {entry?.change === 'modified' && (
                    <div className="storageDelta">
                      {entry.beforeBytes === entry.bytes ? (
                        t('storage.sameSize')
                      ) : (
                        <>
                          {t('storage.total')} · {storageSize(entry.beforeBytes)} →{' '}
                          {storageSize(entry.bytes)}
                        </>
                      )}
                    </div>
                  )}
                  {value === undefined ? (
                    <div className="storageReveal">
                      <FolderIcon aria-hidden />
                      <span>
                        {t('storage.hidden')} · {storageSize(row.valueUnits * 2)}
                      </span>
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() =>
                          void request({ op: 'read', snapshot: data.snapshot, area, index })
                        }
                      >
                        {t('storage.reveal')}
                      </button>
                    </div>
                  ) : (
                    <pre dir="ltr">{value || t('storage.emptyValue')}</pre>
                  )}
                  {limited && <p>{t('storage.limited')}</p>}
                  <div className="storageButtons">
                    <button
                      className="btn storageRemove"
                      disabled={busy || row.keyUnits > MAX_KEY_UNITS}
                      onClick={remove}
                    >
                      {t('storage.remove')}
                    </button>
                    {value !== undefined && (
                      <>
                        <button className="btn" onClick={() => setValue(undefined)}>
                          {t('storage.hide')}
                        </button>
                        <button
                          className="btn storageEdit"
                          disabled={limited}
                          onClick={() => setEditor({ kind: 'update', key: row.key, value })}
                        >
                          {t('storage.edit')}
                        </button>
                      </>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </>
      )}
    </Modal>
  )
}
