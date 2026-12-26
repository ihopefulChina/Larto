import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import { shortcutAria, shortcutLabel } from '@shared/shortcuts'
import { useApp, useT, useShortcuts } from '@/store/app'
import { canFindInPage, useSimulator, type PageFindRequest } from '@/store/simulator'
import { PageSearch, revealMatch } from '@/lib/page-find'
import { ChevronDown, CloseIcon, SearchIcon } from './icons'
import '../styles/page-find.css'

type Result = { index: number; count: number } | 'failed' | null

export function PageFindBar({ view, request }: { view: WebviewTag; request: PageFindRequest }) {
  const t = useT()
  const keys = useShortcuts()
  const input = useRef<HTMLInputElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  const composing = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const search = useMemo(() => new PageSearch(view), [view])
  const [text, setText] = useState('')
  const [matchCase, setCase] = useState(false)
  const [result, setResult] = useState<Result>(null)

  const current = () => {
    const state = useSimulator.getState()
    return (
      state.webview === view &&
      canFindInPage(state) &&
      !useApp.getState().modal &&
      state.visibility?.documentId === request.documentId &&
      state.findRequest !== null
    )
  }

  useLayoutEffect(() => {
    const found = (event: Electron.FoundInPageEvent) => {
      const match = search.accept(event.result)
      if (!match || !current()) return
      setResult({ index: match.activeMatchOrdinal, count: match.matches })
      if (match.matches && match.activeMatchOrdinal > 0) revealMatch(view, match.selectionArea)
    }
    view.addEventListener('found-in-page', found)
    return () => {
      clearTimeout(timer.current)
      view.removeEventListener('found-in-page', found)
      search.stop()
    }
  }, [view, search, request.documentId])

  function find(value: string, sensitive: boolean, forward = true) {
    clearTimeout(timer.current)
    if (!current() || composing.current || !value) return
    if (!search.find(value, sensitive, forward)) setResult('failed')
  }

  function update(value: string, sensitive: boolean) {
    setText(value)
    setCase(sensitive)
    setResult(null)
    clearTimeout(timer.current)
    search.stop()
    if (value && !composing.current) timer.current = setTimeout(() => find(value, sensitive), 80)
  }

  // Focus after a quick-action modal has restored its previous control.
  useEffect(() => {
    if (!current()) return
    const target = document.activeElement
    if (!previous.current && target instanceof HTMLElement && !target.closest('.pageFind'))
      previous.current = target.closest('.urlbox') ? target : view
    input.current?.focus({ preventScroll: true })
    if (request.action === 'open') input.current?.select()
    else find(text, matchCase, request.action === 'next')
  }, [request])

  function close() {
    if (!current()) return
    const origin = previous.current
    if (origin?.isConnected) origin.focus({ preventScroll: true })
    useSimulator.setState({ findRequest: null })
  }

  const status =
    result === 'failed'
      ? t('find.failed')
      : result
        ? result.count
          ? result.index + ' / ' + result.count
          : t('find.empty')
        : text && !composing.current
          ? '…'
          : ''
  return (
    <div
      className="pageFind"
      role="search"
      aria-label={t('find.title')}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229 || composing.current) return
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        } else if (e.key === 'Enter' && e.target === input.current) {
          e.preventDefault()
          find(text, matchCase, !e.shiftKey)
        }
      }}
    >
      <div className="pageFindField" data-missed={result === 'failed' || result?.count === 0}>
        <SearchIcon aria-hidden />
        <input
          ref={input}
          type="text"
          value={text}
          spellCheck={false}
          autoComplete="off"
          aria-label={t('find.title')}
          aria-keyshortcuts={shortcutAria(keys.find)}
          placeholder={t('find.title')}
          onCompositionStart={() => {
            composing.current = true
            clearTimeout(timer.current)
          }}
          onCompositionEnd={(e) => {
            composing.current = false
            update(e.currentTarget.value, matchCase)
          }}
          onChange={(e) => update(e.currentTarget.value, matchCase)}
        />
        <output aria-live="polite" aria-atomic="true">
          {status}
        </output>
        <button
          type="button"
          aria-label={t('find.case')}
          title={t('find.case')}
          aria-pressed={matchCase}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => update(text, !matchCase)}
        >
          Aa
        </button>
      </div>
      {(['findPrevious', 'findNext'] as const).map((key) => {
        const next = key === 'findNext'
        const label = t(next ? 'find.next' : 'find.previous')
        return (
          <button
            type="button"
            key={key}
            data-step={next ? 'next' : 'previous'}
            disabled={!text || (result !== 'failed' && result?.count === 0)}
            aria-label={label}
            aria-keyshortcuts={shortcutAria(keys[key])}
            title={
              label +
              ' (' +
              [next ? 'Enter' : 'Shift+Enter', ...keys[key].map(shortcutLabel)].join(' · ') +
              ')'
            }
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => find(text, matchCase, next)}
          >
            <ChevronDown aria-hidden />
          </button>
        )
      })}
      <button
        type="button"
        className="pageFindClose"
        aria-label={t('common.close')}
        title={t('common.close') + ' (Esc)'}
        onClick={close}
      >
        <CloseIcon aria-hidden />
      </button>
    </div>
  )
}
