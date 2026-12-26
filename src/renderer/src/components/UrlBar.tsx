import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { HistoryIntent } from '@shared/ipc'
import { MAX_URL_LENGTH } from '@shared/settings'
import {
  addressKey,
  canBookmark,
  canRecordHistory,
  withoutLoginParameters
} from '@shared/addresses'
import { listAddresses } from '../lib/address-list'
import { translate } from '@shared/i18n'
import {
  completeAddressPath,
  displayUrl,
  inspectAddress,
  type AddressInspection,
  type AddressIssue
} from '@shared/url'
import { shortcutAria, shortcutTitle } from '@shared/shortcuts'
import { invoke, isMac, on } from '@/lib/bridge'
import { popoverShield } from '@/lib/popoverShield'
import { useApp, useCoversDevTools, useT, useShortcuts } from '@/store/app'
import { canManageSite, simulatorActions, useSimulator } from '@/store/simulator'
import { openPermissions } from './modals/SitePermissionsModal'
import {
  SiteIcon,
  BackIcon,
  ChevronDown,
  RefreshIcon,
  StarIcon,
  CloseIcon,
  FillAddressIcon
} from './icons'
import { openBookmark } from './modals/BookmarkModal'

const retainedBookmark = Symbol('removed from history')
let navigationGeneration = 0
// A slow URL normalization may finish after a user has already cleared the
// matching record. Let the page open without writing that record back.
let pendingDeletes: Set<string> | undefined

export function clearRecentAddresses() {
  pendingDeletes?.add('*')
  return invoke('settings:clearHistory')
}

export async function removeRecentAddress(url: string) {
  pendingDeletes?.add(addressKey(url))
  return invoke('settings:editAddress', { action: 'remove', url })
}

async function inspectInput(
  raw: string,
  localOnly: boolean
): Promise<AddressInspection & { history?: HistoryIntent }> {
  const input = raw.trim()
  if (localOnly || input.length > MAX_URL_LENGTH) return inspectAddress(input)
  const result = await invoke('url:inspect', input).catch(() => null)
  // An older main process can return a syntactically valid but wrong target
  // (e.g. a raw opdev wrapper). Only use a reply for the same destination.
  const local = inspectAddress(input)
  if (
    'url' in local &&
    result &&
    typeof result === 'object' &&
    'url' in result &&
    result.url === local.url &&
    !('error' in result)
  )
    return result
  return local
}

/** Shared by toolbar navigation and shell commands from the menu and protocol handler. */
export function navigateTo(
  raw: string,
  finishEdit?: (issue: AddressIssue | null) => boolean,
  history?: HistoryIntent | 'once'
): Promise<void> {
  const task = submitNavigation(raw, finishEdit, history)
  if (!useSimulator.getState().webview) simulatorActions.trackSubmission(task)
  return task
}

async function submitNavigation(
  raw: string,
  finishEdit?: (issue: AddressIssue | null) => boolean,
  history?: HistoryIntent | 'once'
): Promise<void> {
  const generation = ++navigationGeneration
  const deleted = new Set<string>()
  pendingDeletes = deleted
  const { webview } = useSimulator.getState()
  // Snapshot the OS link order at submission, not when the sidecar replies.
  const startup = !webview ? invoke('guest:startupLink') : null
  // A link, reload or MCP command can navigate while the address is being prepared.
  const supersede = (event: Electron.DidStartNavigationEvent) => {
    if (event.isMainFrame && generation === navigationGeneration) navigationGeneration++
  }
  webview?.addEventListener('did-start-navigation', supersede)
  const [result, snapshot] = await Promise.all([
    inspectInput(raw, history === 'once'),
    startup
  ]).finally(() => {
    webview?.removeEventListener('did-start-navigation', supersede)
    if (pendingDeletes === deleted) pendingDeletes = undefined
  })
  if (
    (webview && webview !== useSimulator.getState().webview) ||
    generation !== navigationGeneration
  ) {
    finishEdit?.(null)
    return
  }
  if (finishEdit && !finishEdit('error' in result ? result.error : null)) return
  if ('error' in result) {
    if (!finishEdit) {
      const app = useApp.getState()
      app.showToast(translate(app.lang, `address.${result.error}`))
    }
    return
  }
  const { url } = result
  const current = useSimulator.getState().url
  const remember =
    history !== 'once' &&
    canRecordHistory(url) &&
    !deleted.has('*') &&
    !deleted.has(addressKey(url))
      ? (history ?? result.history ?? {})
      : undefined
  if (snapshot) {
    simulatorActions.queueAddress({ url, revision: snapshot.revision, history: remember }, 'edit')
    return
  }
  if (url === current) {
    simulatorActions.reload()
  } else {
    // Failed navigations (dead dev servers, DNS errors) used to fail silently: the address bar
    // kept the old URL and nothing else happened, which read as "selecting history does
    // nothing". Abort just means the load was superseded or redirected — not an error toast.
    void simulatorActions.loadUrlAndWait(url, remember).catch((err) => {
      if (generation === navigationGeneration && !String(err).includes('ERR_ABORTED')) {
        const app = useApp.getState()
        app.showToast(translate(app.lang, 'toolbar.navFailed'))
      }
    })
    return
  }
  if (!remember) return
  await invoke('settings:pushHistory', url, remember).catch(() => {
    const app = useApp.getState()
    app.showToast(translate(app.lang, 'toolbar.historyFailed'))
  })
}

export function UrlBar({ focusSignal }: { focusSignal: number }) {
  const t = useT()
  const shortcuts = useShortcuts()
  const back = useSimulator((s) => s.canGoBack)
  const forward = useSimulator((s) => s.canGoForward)
  const bar = useRef<HTMLDivElement>(null)
  const traverse = (direction: 'back' | 'forward') => {
    if (useApp.getState().modal || !simulatorActions.traverseHistory(direction)) return
    navigationGeneration++
    bar.current?.querySelector('input')?.blur()
  }
  useEffect(
    () =>
      on('shell:command', (command) => {
        if (command.type === 'history') traverse(command.direction)
      }),
    []
  )
  return (
    <div className="addressBar toolBar-group" ref={bar}>
      {(['back', 'forward'] as const).map((direction) => {
        const previous = direction === 'back'
        const label = t(previous ? 'toolbar.back' : 'toolbar.forward')
        const chords = shortcuts[direction]
        return (
          <button
            key={direction}
            type="button"
            className="tbtn icon"
            data-history={direction}
            title={shortcutTitle(label, chords)}
            aria-label={label}
            aria-keyshortcuts={shortcutAria(chords)}
            disabled={previous ? !back : !forward}
            onClick={() => traverse(direction)}
          >
            <BackIcon aria-hidden />
          </button>
        )
      })}
      <AddressInput focusSignal={focusSignal} />
    </div>
  )
}

function AddressInput({ focusSignal }: { focusSignal: number }) {
  const t = useT()
  const currentUrl = useSimulator((s) => s.url)
  const blocked = useSimulator((s) => !!s.attachIssue)
  const queued = useSimulator((s) => s.queuedAddress?.url)
  const waiting = useSimulator((s) => s.waitingNavigation)
  const firstRequest = useSimulator((s) => s.firstRequest)
  const loading = useSimulator((s) => s.loading)
  const history = useApp((s) => s.settings.urlHistory)
  const lastUrl = useApp((s) => s.settings.lastUrl)
  const bookmarks = useApp((s) => s.settings.bookmarks)
  const permissions = useSimulator(canManageSite)
  const modal = useApp((s) => s.modal)
  // A submitted draft must stop hiding the live URL even when a background
  // window doesn't deliver focusout on programmatic blur.
  const [draft, setDraft] = useState<string | null>(null)
  const finding = useSimulator((s) => !!s.findRequest)
  const pausedAt = useRef<string | null>(null)
  const editRevision = useRef(0)
  const [issue, setIssue] = useState<AddressIssue | null>(null)
  const errorId = useId()
  const [pathBase, setPathBase] = useState('')
  const suggestion =
    issue === 'relativePath' && permissions && !loading && pathBase === currentUrl
      ? completeAddressPath(draft ?? '', currentUrl)
      : null
  const errorRef = useRef<HTMLDivElement>(null)
  useCoversDevTools(!!issue, errorRef)
  const resetEdit = () => {
    pausedAt.current = null
    editRevision.current++
    setDraft(null)
    setIssue(null)
  }
  const value =
    draft ??
    queued ??
    waiting?.url ??
    firstRequest ??
    (blocked && currentUrl === 'about:blank' ? '' : displayUrl(currentUrl))
  const [open, setOpen] = useState(false)
  // A removed choice must never turn Enter into submission of the search text.
  const [activeKey, setActiveKey] = useState<string | symbol | null>(null)
  const historyId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  useCoversDevTools(open, historyRef)

  // A background window can switch fields without dispatching focusout.
  // Suspend the draft when Find opens, even in that case.
  useLayoutEffect(() => {
    if (finding) {
      pausedAt.current = currentUrl
      editRevision.current++
      setOpen(false)
      setActiveKey(null)
      setIssue(null)
    } else if (pausedAt.current !== null) {
      if (document.activeElement !== inputRef.current) resetEdit()
      pausedAt.current = null
    }
  }, [finding])

  useLayoutEffect(() => {
    if (pausedAt.current !== null && pausedAt.current !== currentUrl) resetEdit()
  }, [currentUrl])

  // Combobox behaviour: the list narrows to what was typed. Merely focusing the bar (value is
  // the current URL) still shows the full history.
  const items = useMemo(
    () => listAddresses(bookmarks, history, draft ?? '', lastUrl),
    [history, bookmarks, draft, lastUrl]
  )
  const active = items.findIndex((row) => row.key === activeKey)
  const gone = activeKey !== null && active < 0
  const fillShortcut = isMac ? '⌥ ↵' : 'Alt + Enter'
  const currentSaved = bookmarks.some((b) => addressKey(b.url) === addressKey(currentUrl))
  const hasHistory = history.length > 0 || !!lastUrl
  const inspected =
    open && value && (draft !== null || value.includes('=')) ? inspectAddress(value) : null
  const destination = inspected && 'url' in inspected ? inspected.url : ''
  const cleaned = withoutLoginParameters(destination)
  const loginLink = cleaned !== destination
  const offerOnce =
    draft !== null &&
    active < 0 &&
    !gone &&
    !loginLink &&
    !!destination &&
    canRecordHistory(destination) &&
    /[.:/?#]/.test(draft)

  useEffect(() => {
    if (focusSignal > 0) {
      editRevision.current++
      setIssue(null)
      setActiveKey(null)
      setOpen(true)
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [focusSignal])

  useEffect(() => {
    if (!open || active < 0) return
    document.getElementById(`${historyId}-option-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open, historyId])

  const closeHistory = () => {
    setOpen(false)
    setActiveKey(null)
  }
  const browse = (key: string | null = null) => {
    editRevision.current++
    setIssue(null)
    setActiveKey(key)
    setOpen(true)
  }
  const fill = (url: string) => {
    editRevision.current++
    setIssue(null)
    setDraft(url)
    inputRef.current?.focus()
    closeHistory()
  }

  useEffect(() => {
    if (modal) {
      closeHistory()
      // The command search can be cancelled. Keep the draft and cursor in the
      // mounted input but invalidate any URL inspection that was in flight.
      if (modal === 'quick') {
        editRevision.current++
        return
      }
      resetEdit()
      inputRef.current?.blur()
    }
  }, [modal])

  const remove = async (url: string, bookmarked: boolean) => {
    editRevision.current++
    const removed = Symbol()
    inputRef.current?.focus()
    setActiveKey(removed)
    try {
      if ((await removeRecentAddress(url)) === 'ok') {
        if (bookmarked) setActiveKey((key) => (key === removed ? retainedBookmark : key))
        return
      }
    } catch {
      /* keep the entry visible for retry */
    }
    setActiveKey((key) => (key === removed ? addressKey(url) : key))
    useApp.getState().showToast(t('address.failed'))
  }

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) closeHistory()
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])

  // While the list is open the guest surface must not swallow the pointer (see popoverShield).
  useEffect(() => {
    if (!open) return
    popoverShield(true)
    return () => popoverShield(false)
  }, [open])

  const submit = (raw: string, once = false) => {
    const revision = ++editRevision.current
    closeHistory()
    const base = useSimulator.getState().url
    void navigateTo(
      raw,
      (error) => {
        // A slow sidecar response must not take over a new edit or a modal.
        if (!inputRef.current || revision !== editRevision.current || useApp.getState().modal)
          return false
        closeHistory()
        if (error) {
          setPathBase(error === 'relativePath' ? base : '')
          setDraft(raw)
          setIssue(error)
        } else {
          resetEdit()
          inputRef.current.blur()
        }
        return true
      },
      once ? 'once' : undefined
    )
  }
  const pending = !!queued || !!waiting
  const canStop =
    pending || (loading && (!!firstRequest || (!!currentUrl && currentUrl !== 'about:blank')))
  const refreshLabel = t(pending ? 'start.cancel' : canStop ? 'toolbar.stop' : 'toolbar.refresh')

  return (
    <div
      ref={boxRef}
      className="urlbox"
      aria-busy={loading || pending}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          if (
            useApp.getState().modal !== 'quick' &&
            !(e.relatedTarget instanceof Element && e.relatedTarget.closest('.pageFind'))
          )
            resetEdit()
          closeHistory()
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
          resetEdit()
          closeHistory()
          if (e.target instanceof HTMLElement) e.target.blur()
        }
      }}
    >
      <button
        type="button"
        className="tbtn icon"
        title={canStop ? refreshLabel : t('toolbar.refreshHint')}
        aria-label={refreshLabel}
        data-action={canStop ? 'stop' : 'reload'}
        onClick={(e) => {
          resetEdit()
          closeHistory()
          if (canStop) simulatorActions.stop()
          else simulatorActions.reload(e.shiftKey)
        }}
        disabled={
          !pending &&
          (blocked ||
            ((!currentUrl || currentUrl === 'about:blank') && !firstRequest) ||
            (loading && !canStop))
        }
      >
        {canStop ? <CloseIcon aria-hidden /> : <RefreshIcon aria-hidden />}
      </button>
      <button
        type="button"
        className="tbtn icon sitePermissionsButton"
        aria-label={t('permissions.title')}
        aria-haspopup="dialog"
        title={t('permissions.title')}
        disabled={!permissions}
        onClick={openPermissions}
      >
        <SiteIcon aria-hidden />
      </button>
      <span className="urlProgress" aria-hidden />
      <input
        ref={inputRef}
        value={value}
        aria-invalid={issue ? true : undefined}
        aria-describedby={issue ? errorId : undefined}
        placeholder={t('toolbar.urlPlaceholder')}
        spellCheck={false}
        role="combobox"
        aria-label={t('toolbar.pagePath')}
        aria-haspopup="grid"
        aria-autocomplete="list"
        aria-keyshortcuts={open && active >= 0 ? 'Alt+Enter Shift+Enter' : 'Shift+Enter'}
        aria-controls={historyId}
        aria-activedescendant={open && active >= 0 ? `${historyId}-option-${active}` : undefined}
        aria-expanded={open}
        onFocus={() => {
          if (issue) return
          pausedAt.current = null
          browse()
        }}
        onClick={() => {
          // After closing via the chevron the input keeps focus, so onFocus never fires again;
          // an explicit click must reopen the list.
          if (!issue && !open) browse()
        }}
        onChange={(e) => {
          setDraft(e.target.value)
          browse()
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          if (e.key === 'Enter') {
            e.preventDefault()
            if (open && gone) return
            const pick = open && active >= 0 ? items[active] : undefined
            if (e.altKey) {
              if (pick) fill(pick.url)
              return
            }
            submit(pick?.url ?? value, e.shiftKey && !e.metaKey && !e.ctrlKey)
          } else if (
            open &&
            e.key === 'Delete' &&
            e.shiftKey &&
            !e.metaKey &&
            !e.ctrlKey &&
            !e.altKey &&
            active >= 0
          ) {
            e.preventDefault()
            const row = items[active]
            if (row?.recent) void remove(row.url, !!row.name)
          } else if (e.key === 'ArrowDown' && items.length) {
            e.preventDefault()
            browse(items[Math.min(items.length - 1, active + 1)]?.key ?? null)
          } else if (e.key === 'ArrowUp' && items.length) {
            e.preventDefault()
            browse(items[active < 0 ? items.length - 1 : active - 1]?.key ?? null)
          }
        }}
      />
      <button
        type="button"
        className="tbtn icon right"
        title={t('toolbar.history')}
        aria-label={t('toolbar.history')}
        aria-expanded={open}
        aria-haspopup="grid"
        aria-controls={historyId}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (open) {
            closeHistory()
          } else {
            inputRef.current?.focus()
            browse()
          }
        }}
      >
        <ChevronDown aria-hidden />
      </button>
      {issue && (
        <div
          ref={errorRef}
          id={errorId}
          className="history addressIssue"
          role="alert"
          onMouseDown={(e) => e.preventDefault()}
        >
          {suggestion ? (
            <>
              <button
                type="button"
                className="completePath"
                onClick={() => {
                  if (useSimulator.getState().url === pathBase) fill(suggestion.href)
                }}
              >
                <FillAddressIcon aria-hidden />
                <span>{t('address.useSite')}</span>
                <bdi>{suggestion.origin}</bdi>
              </button>
              <div>{t('address.reviewPath')}</div>
            </>
          ) : (
            t(`address.${issue}`)
          )}
        </div>
      )}
      {open && (
        <div ref={historyRef} className="history" onMouseDown={(e) => e.preventDefault()}>
          <div className="history-head">
            <span>{t(bookmarks.length ? 'address.url' : 'toolbar.history')}</span>
            {canBookmark(displayUrl(currentUrl)) && (
              <button
                type="button"
                className="bookmarkCurrent"
                title={isMac ? '⌘D' : 'Ctrl+D'}
                onClick={() => openBookmark(currentUrl)}
              >
                <StarIcon aria-hidden fill={currentSaved ? 'currentColor' : 'none'} />
                {t(currentSaved ? 'address.edit' : 'address.current')}
              </button>
            )}
            {hasHistory && (
              <button
                type="button"
                className="clearHistory"
                onClick={() => useApp.getState().openModal('clearHistory')}
              >
                {t('toolbar.clearHistory')}
              </button>
            )}
          </div>
          {loginLink && (
            <div className="addressPrivacy" role="status">
              <span>{t('address.noHistory')}</span>
              <button type="button" className="linkBtn" onClick={() => fill(cleaned)}>
                {t('address.stripLogin')}
              </button>
            </div>
          )}
          {offerOnce && (
            <button
              type="button"
              className="historyOnce"
              title={t('address.openOnceHint')}
              onClick={() => submit(value, true)}
            >
              <span>{t('address.openOnce')}</span>
              <kbd>Shift + Enter</kbd>
            </button>
          )}
          {!loginLink && !offerOnce && items.length === 0 && (
            <div className="history-empty">
              {t(
                history.length || bookmarks.length
                  ? 'toolbar.historyNoMatch'
                  : 'toolbar.historyEmpty'
              )}
            </div>
          )}
          <div id={historyId} role="grid" aria-label={t('toolbar.history')}>
            {items.map(({ key, url, name, protocol, host, path, variant, recent }, i) => {
              const label = [name, protocol + host + path, variant].filter(Boolean).join(' ')
              const edit = t(name ? 'address.edit' : 'address.add')
              const removeLabel = t(name ? 'address.removeRecent' : 'address.remove')
              const firstOfGroup = i === 0 || (!name && items[i - 1]?.name)
              return (
                <div key={key} role="presentation">
                  {firstOfGroup && items[0]?.name && (
                    <div role="row" className="history-section">
                      <span role="columnheader">
                        {t(name ? 'address.saved' : 'toolbar.history')}
                      </span>
                    </div>
                  )}
                  <div
                    className={`history-item ${i === active ? 'active' : ''}`}
                    role="row"
                    aria-selected={i === active}
                    onFocus={() => setActiveKey(key)}
                    id={`${historyId}-option-${i}`}
                  >
                    <div role="gridcell" className="history-main">
                      <button
                        type="button"
                        className="history-target"
                        title={label}
                        onClick={() => submit(url)}
                      >
                        <span className="history-summary">
                          <bdi className="history-host" dir="auto">
                            {name || (
                              <>
                                <span className="history-protocol">{protocol}</span>
                                {host}
                              </>
                            )}
                          </bdi>
                          {variant && <span className="history-variant">{variant}</span>}
                        </span>
                        {(name || path) && (
                          <bdi className="history-path" dir="ltr">
                            {name ? protocol + host : ''}
                            {path}
                          </bdi>
                        )}
                      </button>
                    </div>
                    <div role="gridcell">
                      <button
                        type="button"
                        className="history-action history-fill"
                        title={t('address.fill') + ' (' + fillShortcut + ')'}
                        aria-label={t('address.fill') + ' ' + label}
                        onClick={() => fill(url)}
                      >
                        <FillAddressIcon aria-hidden />
                      </button>
                    </div>
                    {canBookmark(url) && (
                      <div role="gridcell">
                        <button
                          type="button"
                          className="history-action history-star"
                          title={edit}
                          aria-label={edit + ' ' + label}
                          onClick={() => openBookmark(url)}
                        >
                          <StarIcon aria-hidden fill={name ? 'currentColor' : 'none'} />
                        </button>
                      </div>
                    )}
                    {recent && (
                      <div role="gridcell">
                        <button
                          type="button"
                          className="history-action history-remove"
                          title={removeLabel + ' (Shift+Delete)'}
                          aria-label={removeLabel + ' ' + label}
                          onClick={() => void remove(url, !!name)}
                        >
                          <CloseIcon aria-hidden />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          {(gone || items.length > 0) && (
            <div className="history-hints">
              {gone ? (
                <span role="status">
                  {t(activeKey === retainedBookmark ? 'address.retained' : 'address.gone')}
                </span>
              ) : (
                <>
                  <span>
                    <kbd>↑ ↓</kbd>
                    {t('address.choose')}
                  </span>
                  <span>
                    <kbd>{fillShortcut}</kbd>
                    {t('address.fill')}
                  </span>
                  <span>
                    <kbd>↵</kbd>
                    {t('address.open')}
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
