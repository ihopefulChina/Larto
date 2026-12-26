import { useEffect, useRef, useState } from 'react'
import {
  addressKey,
  canBookmark,
  withoutLoginParameters,
  MAX_BOOKMARK_NAME,
  type AddressEdit
} from '@shared/addresses'
import { MAX_URL_LENGTH } from '@shared/settings'
import { displayUrl } from '@shared/url'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { Modal } from '../Modal'

export function openBookmark(url: string) {
  if (useApp.getState().modal || !canBookmark(displayUrl(url))) return
  useApp.setState({ modal: 'bookmark', bookmarkTarget: url })
}

export function BookmarkModal({ target, visible }: { target: string; visible: boolean }) {
  const t = useT()
  const [original] = useState(() =>
    useApp.getState().settings.bookmarks.find((b) => addressKey(b.url) === addressKey(target))
  )
  const [name, setName] = useState(
    original?.name ?? new URL(target).host.slice(0, MAX_BOOKMARK_NAME)
  )
  const [url, setUrl] = useState(original?.url ?? target)
  const cleaned = withoutLoginParameters(url)
  const loginLink = cleaned !== url
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const close = useApp((s) => s.finishBookmark)
  const fields = useRef<HTMLDivElement>(null)
  const selection = useRef<{ id: string; start: number; end: number } | null>(null)
  const rememberSelection = (input: EventTarget) => {
    if (input instanceof HTMLInputElement)
      selection.current = {
        id: input.id,
        start: input.selectionStart ?? 0,
        end: input.selectionEnd ?? 0
      }
  }
  useEffect(() => {
    if (!visible || busy) return
    const last = selection.current
    const field = fields.current?.querySelector<HTMLInputElement>(
      last ? '#' + last.id : '#bookmark-name'
    )
    field?.focus()
    if (last) field?.setSelectionRange(last.start, last.end)
    else field?.select()
  }, [visible, busy])
  // Keep the draft and pending save alive, but unmount the focus trap and mask.
  if (!visible) return null
  async function apply(edit: AddressEdit) {
    if (busy) return
    setBusy(true)
    try {
      const result = await invoke('settings:editAddress', edit)
      if (result === 'ok') close()
      else setError(t(`address.${result}`))
    } catch {
      setError(t('address.failed'))
    } finally {
      setBusy(false)
    }
  }
  function save() {
    if (url.trim().length > MAX_URL_LENGTH) {
      setError(t('address.tooLong'))
      return
    }
    void apply({
      action: 'save',
      name: name.trim(),
      url: url.trim(),
      ...(original ? { previous: original.url } : {})
    })
  }
  return (
    <Modal
      className="bookmarkModal"
      title={t(original ? 'address.edit' : 'address.add')}
      width={430}
      dismissible={!busy}
      footer={
        <>
          {original && (
            <button
              className="btn bookmarkRemove"
              disabled={busy}
              type="button"
              onClick={() => void apply({ action: 'unpin', url: original.url })}
            >
              {t('address.unpin')}
            </button>
          )}
          <button className="btn" type="button" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
          <button
            className={loginLink ? 'btn' : 'btn primary'}
            type="button"
            disabled={busy || !name.trim() || !url.trim()}
            onClick={save}
          >
            {t(loginLink ? 'address.saveAnyway' : 'address.save')}
          </button>
        </>
      }
    >
      <div
        className="bookmarkFields"
        ref={fields}
        onFocus={(e) => rememberSelection(e.target)}
        onSelect={(e) => rememberSelection(e.target)}
        onInput={(e) => rememberSelection(e.target)}
        onKeyDown={(e) => {
          if (
            e.target instanceof HTMLInputElement &&
            e.key === 'Enter' &&
            !e.nativeEvent.isComposing &&
            e.nativeEvent.keyCode !== 229
          ) {
            e.preventDefault()
            if (loginLink)
              fields.current?.querySelector<HTMLButtonElement>('.addressPrivacy button')?.focus()
            else save()
          }
        }}
      >
        <label>
          {t('address.name')}
          <input
            id="bookmark-name"
            value={name}
            disabled={busy}
            maxLength={MAX_BOOKMARK_NAME}
            onChange={(e) => {
              setError('')
              setName(e.target.value)
            }}
          />
        </label>
        <label>
          {t('address.url')}
          <input
            id="bookmark-url"
            spellCheck={false}
            value={url}
            disabled={busy}
            onChange={(e) => {
              setError('')
              setUrl(e.target.value)
            }}
          />
        </label>
        {loginLink ? (
          <div className="addressPrivacy" role="status">
            <span>{t('address.loginBookmark')}</span>
            <button
              type="button"
              className="linkBtn"
              disabled={busy}
              onClick={() => {
                setError('')
                setUrl(cleaned)
                fields.current?.querySelector<HTMLInputElement>('#bookmark-url')?.focus()
              }}
            >
              {t('address.stripLogin')}
            </button>
          </div>
        ) : (
          <div>{t('address.hint')}</div>
        )}
        {error && (
          <div className="addressError" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  )
}
