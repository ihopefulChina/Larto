import { TrashIcon } from '../icons'
import { type RefObject, useLayoutEffect, useRef, useState } from 'react'
import {
  emptySocketFilter,
  socketPattern,
  socketDirections,
  socketKinds,
  SOCKET_QUERY_LIMIT,
  type SocketFilter
} from '@shared/sockets'
import type { SocketMessage, SocketPreview, SocketSnapshot } from '@shared/sockets'
import { invoke, on } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { hasSiteDocument, useSimulator } from '@/store/simulator'
import '../../styles/sockets.css'

function SocketText({ frame, query }: { frame: SocketMessage; query: string }) {
  const t = useT()
  const [data, setData] = useState<SocketPreview | null>()
  useLayoutEffect(() => {
    if (!frame.preview) return
    let current = true
    void invoke('sockets:preview', frame.id)
      .catch(() => null)
      .then((result) => {
        if (current) setData(result)
      })
    return () => {
      current = false
    }
  }, [frame.id, frame.preview])
  if (!frame.preview || !data)
    return (
      <div className="socketHint">
        {!frame.preview
          ? t(frame.opcode === 1 ? 'socket.noText' : 'socket.onlySize')
          : data === null
            ? t('socket.expired')
            : '…'}
      </div>
    )
  return (
    <div className="socketPreview">
      <div>
        <span>
          #{frame.id} · {frame.bytes} B {data.clipped && ' · ' + t('socket.clipped')}
        </span>
        <button
          type="button"
          disabled={!data.text}
          onClick={async () => {
            try {
              await invoke('app:copyText', data.text)
              useApp.getState().showToast(t('preview.copied'))
            } catch {
              useApp.getState().showToast(t('preview.copyFailed'))
            }
          }}
        >
          {t('common.copy')}
        </button>
      </div>
      <pre dir="auto">
        {query
          ? data.text
              .split(socketPattern(query))
              .map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
          : data.text || '""'}
      </pre>
    </div>
  )
}

// Keep only numeric positions across panel switches and stops. Every reopen
// checks these IDs against a fresh snapshot and requests selected text again.
export interface SocketPosition {
  connection?: number | undefined
  selected?: number | undefined
}

function SocketTraffic({
  data,
  blocked,
  position,
  filter,
  applied,
  update
}: {
  filter: SocketFilter
  applied: SocketFilter
  update: (value: SocketFilter) => void
  data: SocketSnapshot
  blocked: boolean
  position: RefObject<SocketPosition>
}) {
  const t = useT()
  const [initial] = useState(() =>
    data.connections.some((c) => c.id === position.current.connection) ? position.current : {}
  )
  const [connection, choose] = useState(initial.connection)
  const pending = applied !== filter
  const queued = useRef<1 | -1 | null>(null)
  const refine = (changes: Partial<SocketFilter>) => {
    queued.current = null
    update({ ...filter, ...changes })
  }
  const [selected, select] = useState(initial.selected)
  const follow = useRef(!initial.selected)
  const tracking = useRef(!!initial.selected)
  useLayoutEffect(() => {
    position.current = { connection, selected }
  }, [position, connection, selected])
  const list = useRef<HTMLDivElement>(null)
  const index = data.connections.findIndex((c) => c.id === connection)
  const slot = index < 0 ? data.connections.length - 1 : index
  const row = data.connections[slot]!
  const stats = data.streams[slot]!
  const match = data.selection?.[slot]
  const indices =
    match?.rows ?? data.frames.flatMap((frame, i) => (frame.connection === row.id ? [i] : []))
  const messages = indices.map((i) => ({ frame: data.frames[i]!, gap: data.gapsMs[i] }))
  const matches = data.selection?.flatMap((s) => s.rows).sort((a, b) => a - b) ?? []
  const cursor = matches.findIndex((i) => data.frames[i]!.id === selected)
  function step(delta: 1 | -1) {
    if (pending) {
      queued.current = delta
      return
    }
    if (!matches.length) return
    const offset =
      cursor < 0
        ? delta === 1
          ? 0
          : matches.length - 1
        : (cursor + delta + matches.length) % matches.length
    changeMessage(data.frames[matches[offset]!]!)
  }
  useLayoutEffect(() => {
    if (blocked) queued.current = null
    if (!pending && queued.current) {
      const next = queued.current
      queued.current = null
      step(next)
    }
  }, [pending, blocked])
  const last = messages.at(-1)?.frame
  const focused =
    selected === undefined ? undefined : messages.find(({ frame }) => frame.id === selected)?.frame
  const state = (c: typeof row) => t(`socket.${c.state}`)
  const describe = (c: typeof row, i: number) => {
    const count = data.selection?.[data.connections.length - 1 - i]?.rows.length
    return (
      '#' +
      c.id +
      ' · ' +
      state(c) +
      (count === undefined ? '' : ' · ' + t('socket.hits') + ' ' + count)
    )
  }
  const change = (id: number) => {
    follow.current = true
    choose(id)
    select(undefined)
    tracking.current = false
  }
  const kind = (opcode: number) =>
    opcode === 1
      ? t('socket.text')
      : opcode === 2
        ? t('socket.binary')
        : ({ 8: 'Close', 9: 'Ping', 10: 'Pong' }[opcode] ?? 'Op ' + opcode)
  function reveal() {
    const table = list.current
    if (!table) return
    if (follow.current) table.scrollTop = table.scrollHeight
    else if (tracking.current)
      table.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
  }
  function browse() {
    choose(row.id)
    follow.current = false
    tracking.current = false
  }
  useLayoutEffect(() => {
    if (!list.current || blocked) return
    const observer = new ResizeObserver(reveal)
    observer.observe(list.current)
    return () => observer.disconnect()
  }, [blocked])
  useLayoutEffect(() => {
    if (!blocked) reveal()
  }, [last?.id, selected, blocked, applied, row.id])
  return (
    <div className="socketBody">
      <div className="socketConnections" role="group" aria-label={t('socket.connections')}>
        <strong>
          {t('socket.connections')} · {data.connections.length}
        </strong>
        {data.connections
          .slice()
          .reverse()
          .map((c, i) => (
            <button
              key={c.id}
              type="button"
              onClick={() => change(c.id)}
              aria-pressed={row.id === c.id}
              title={c.address}
            >
              <span>{c.address}</span>
              <small data-state={c.state}>{describe(c, i)}</small>
            </button>
          ))}
      </div>
      <div className="socketStream">
        <select
          className="socketSelect"
          aria-label={t('socket.connections')}
          value={row.id}
          onChange={(e) => change(Number(e.target.value))}
        >
          {data.connections
            .slice()
            .reverse()
            .map((c, i) => (
              <option key={c.id} value={c.id}>
                {describe(c, i)} · {c.address}
              </option>
            ))}
        </select>
        <div className="socketAddress" title={row.address}>
          {row.address}
        </div>
        <div className="socketStats">
          <strong data-state={row.state}>{state(row)}</strong>
          {(row.status !== undefined || row.handshakeMs !== undefined) && (
            <span>
              {t('socket.handshake')} {row.status}
              {row.status !== undefined && row.handshakeMs !== undefined ? ' · ' : ''}
              {row.handshakeMs !== undefined && row.handshakeMs + ' ms'}
            </span>
          )}
          <span>
            ↑ {stats.sent} · {stats.sentBytes} B
          </span>
          <span>
            ↓ {stats.received} · {stats.receivedBytes} B
          </span>
          {stats.longestGapMs !== null && (
            <span>
              {t('socket.longest')} {stats.longestGapMs} ms
            </span>
          )}
        </div>
        {!!(row.dropped || data.omitted) && (
          <div className="socketWarning">
            {!!data.omitted && (
              <span>
                {t('socket.omitted')} {data.omitted} ·{' '}
              </span>
            )}
            {!!row.dropped && (
              <span>
                {t('socket.dropped')} {row.dropped} ·{' '}
              </span>
            )}
            {t('socket.retained')}
          </div>
        )}
        <div className="networkTabs">
          {socketDirections.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter.direction === key}
              onClick={() => {
                refine({ direction: key })
              }}
            >
              {key === 'all' ? t('network.all') : t(`socket.${key}`)}
            </button>
          ))}
          {last && (
            <button
              type="button"
              className="socketLatest"
              onClick={() => {
                follow.current = true
                select(undefined)
                if (list.current) list.current.scrollTop = list.current.scrollHeight
              }}
            >
              {t('socket.latest')} ↓
            </button>
          )}
        </div>
        <div className="socketFilters">
          <input
            className="socketQuery"
            type="search"
            maxLength={SOCKET_QUERY_LIMIT}
            autoComplete="off"
            spellCheck={false}
            disabled={!data.text}
            aria-label={t('socket.search')}
            title={t(data.text ? 'socket.searchHint' : 'socket.noText')}
            placeholder={t(data.text ? 'socket.search' : 'socket.noText')}
            value={filter.text}
            onChange={(e) => refine({ text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
              e.preventDefault()
              step(e.shiftKey ? -1 : 1)
            }}
          />
          <select
            className="socketKind"
            aria-label={t('socket.kind')}
            value={filter.kind}
            onChange={(e) => refine({ kind: e.target.value as SocketFilter['kind'] })}
          >
            {socketKinds.map((k) => (
              <option key={k} value={k}>
                {k === 'all' ? t('socket.types') : t(`socket.${k}`)}
              </option>
            ))}
          </select>
          <input
            className="socketMin"
            inputMode="numeric"
            maxLength={10}
            title={t('socket.minBytes')}
            aria-label={t('socket.minBytes')}
            placeholder={t('socket.minBytes')}
            value={filter.minBytes || ''}
            onChange={(e) => {
              if (/^\d*$/.test(e.target.value))
                refine({ minBytes: Math.min(0xffff_ffff, Number(e.target.value)) })
            }}
          />
        </div>
        {(pending || match) && (
          <div className="socketMatches" aria-busy={pending}>
            <span role="status">
              {pending
                ? '…'
                : t('socket.hits') + ' ' + (cursor < 0 ? '' : cursor + 1 + ' / ') + matches.length}
            </span>
            <button
              type="button"
              disabled={pending || !matches.length}
              title={t('socket.prev')}
              aria-label={t('socket.prev')}
              onClick={() => step(-1)}
            >
              ↑
            </button>
            <button
              type="button"
              disabled={pending || !matches.length}
              title={t('socket.next')}
              aria-label={t('socket.next')}
              onClick={() => step(1)}
            >
              ↓
            </button>
            {!pending && match && (
              <span>
                {t('socket.here')} {match.rows.length} · {match.bytes} B
              </span>
            )}
            <button type="button" className="socketReset" onClick={() => update(emptySocketFilter)}>
              {t('socket.resetFilters')}
            </button>
            {!pending && !!applied.text && data.clipped > 0 && (
              <span className="socketCoverage">
                {t('socket.coverage')} {data.clipped}
              </span>
            )}
          </div>
        )}
        <div className="socketGrid socketHead" title={t('socket.hint')}>
          <span>{t('socket.dir')}</span>
          <span>{t('socket.kind')}</span>
          <span>{t('socket.size')}</span>
          <span>{t('socket.since')}</span>
          <span>{t('socket.gap')}</span>
        </div>
        <div
          ref={list}
          className="socketRows"
          onWheel={browse}
          onTouchStart={browse}
          onPointerDown={browse}
        >
          {!messages.length && (
            <div className="socketHint">{t(match ? 'socket.noMatch' : 'socket.noFrames')}</div>
          )}
          {messages.map(({ frame, gap }) => (
            <button
              className="socketGrid"
              type="button"
              key={frame.id}
              data-direction={frame.sent ? 'sent' : 'received'}
              aria-pressed={selected === frame.id}
              onClick={() => changeMessage(frame)}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
                e.preventDefault()
                const next =
                  e.key === 'ArrowDown'
                    ? e.currentTarget.nextElementSibling
                    : e.currentTarget.previousElementSibling
                if (next instanceof HTMLButtonElement) {
                  next.focus()
                  next.click()
                }
              }}
            >
              <span>{frame.sent ? '↑ ' + t('socket.sent') : '↓ ' + t('socket.received')}</span>
              <span>{kind(frame.opcode)}</span>
              <span>{frame.bytes} B</span>
              <span>{frame.offsetMs} ms</span>
              <span>{gap == null ? '—' : gap + ' ms'}</span>
            </button>
          ))}
        </div>
        {selected !== undefined &&
          !blocked &&
          (focused ? (
            <SocketText key={focused.id} frame={focused} query={applied.text} />
          ) : (
            !data.frames.some((frame) => frame.id === selected) && (
              <div className="socketHint">{t('socket.expired')}</div>
            )
          ))}
      </div>
    </div>
  )

  function changeMessage(frame: SocketMessage) {
    follow.current = false
    tracking.current = true
    choose(frame.connection)
    select(frame.id)
    requestAnimationFrame(reveal)
  }
}

export function SocketView({
  backRef,
  blocked,
  back,
  position
}: {
  blocked: boolean
  backRef: RefObject<HTMLButtonElement | null>
  back: () => void
  position: RefObject<SocketPosition>
}) {
  const t = useT()
  const ready = useSimulator(hasSiteDocument)
  const [data, setData] = useState<SocketSnapshot>()
  const [filter, update] = useState(emptySocketFilter)
  const [applied, apply] = useState(emptySocketFilter)
  const currentDocument = useSimulator((s) => s.visibility?.documentId)
  const [optIn, setOptIn] = useState<string>()
  const text = !!currentDocument && optIn === currentDocument
  const [readFailed, setReadFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [generation, reset] = useState(0)
  const recording = useSimulator((s) => s.recordingSockets)
  const version = useRef(0)
  const hasRows = !!data?.connections.length

  useLayoutEffect(
    () =>
      on('sockets:recording', (active) => {
        if (active) update(emptySocketFilter)
        version.current++
        setData(undefined)
        setOptIn(undefined)
        setFailed(false)
        reset((n) => n + 1)
      }),
    []
  )
  useLayoutEffect(() => {
    if (blocked) return
    const current = ++version.current
    let timer: ReturnType<typeof setTimeout>
    let since: number | undefined
    const refresh = async () => {
      try {
        const snapshot = await invoke('sockets:read', since, filter)
        if (current !== version.current) return
        setReadFailed(false)
        if (snapshot) {
          since = snapshot.revision
          if (!snapshot.connections.length) update(emptySocketFilter)
          apply(filter)
          setData(snapshot)
          if (!snapshot.recording) return
        }
      } catch {
        if (current === version.current) setReadFailed(true)
      }
      if (current === version.current) timer = setTimeout(refresh, 450)
    }
    if (filter.text || filter.minBytes) timer = setTimeout(refresh, 110)
    else void refresh()
    return () => {
      version.current++
      clearTimeout(timer)
    }
  }, [generation, blocked, filter])

  async function control(action: 'start' | 'stop' | 'clear') {
    setBusy(true)
    setFailed(false)
    try {
      if (action === 'start') {
        const s = useSimulator.getState()
        if (
          !s.webContentsId ||
          !s.visibility ||
          !(await invoke(
            'sockets:start',
            s.webContentsId,
            s.visibility.documentId,
            text && s.visibility.documentId === optIn
          ))
        )
          setFailed(true)
      } else await invoke(action === 'stop' ? 'sockets:stop' : 'sockets:clear')
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className="networkView socketView"
      aria-label="WebSocket"
      data-source={data?.source}
      data-recording={recording}
      data-escape-scope
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.keyCode === 229) return
        e.stopPropagation()
        e.preventDefault()
        if (filter.text || filter.minBytes || filter.direction !== 'all' || filter.kind !== 'all')
          update(emptySocketFilter)
        else back()
      }}
    >
      <div className="networkActions">
        <button ref={backRef} className="networkBack" autoFocus type="button" onClick={back}>
          ← {t('comparison.back')}
        </button>
        <strong>WebSocket</strong>
        <button
          type="button"
          className="btn socketRecord"
          aria-pressed={recording}
          disabled={busy || (!recording && !ready)}
          title={!recording && hasRows ? t('socket.replace') : undefined}
          onClick={() => void control(recording ? 'stop' : 'start')}
        >
          <span className="socketDot" aria-hidden />
          {t(recording ? 'socket.stop' : hasRows ? 'socket.restart' : 'socket.start')}
        </button>
        {(recording || hasRows || data?.interrupted) && (
          <button
            className="btn networkClear socketClear"
            title={t(recording ? 'socket.reset' : 'socket.clear')}
            aria-label={t(recording ? 'socket.reset' : 'socket.clear')}
            type="button"
            disabled={busy}
            onClick={() => void control('clear')}
          >
            <TrashIcon aria-hidden />
          </button>
        )}
      </div>
      {!recording && (
        <div className="socketOption">
          <label>
            <input
              type="checkbox"
              checked={text}
              disabled={busy || !ready}
              onChange={(e) => setOptIn(e.target.checked ? currentDocument : undefined)}
            />
            {t(hasRows ? 'socket.nextBody' : 'socket.body')}
          </label>
          {text && <span>{t('socket.privacy')}</span>}
        </div>
      )}
      {(failed || readFailed || data?.interrupted) && (
        <div className="socketWarning" role="alert">
          {t(failed || readFailed ? 'socket.failed' : 'socket.interrupted')}
        </div>
      )}
      {data && hasRows ? (
        <SocketTraffic
          filter={filter}
          update={update}
          applied={applied}
          data={data}
          blocked={blocked}
          position={position}
        />
      ) : (
        <div className="socketEmpty" role="status">
          <strong>
            {t(!ready ? 'socket.needPage' : recording ? 'socket.waiting' : 'socket.intro')}
          </strong>
          <p>{t(recording ? 'socket.reload' : 'socket.help')}</p>
          <p>{t('socket.scope')}</p>
        </div>
      )}
      {recording && hasRows && (
        <div className="socketFoot">
          {data?.text && <strong>{t('socket.body')} · </strong>}
          {t('socket.scope')}
        </div>
      )}
    </section>
  )
}
