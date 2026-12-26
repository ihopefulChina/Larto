import { useState } from 'react'
import { clearRecentAddresses } from '../UrlBar'
import { useApp, useT } from '@/store/app'
import { Modal } from '../Modal'

/** Clear recent submissions and the startup URL, leaving bookmarks intact. */
export function ClearHistoryModal() {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const close = () => {
    if (useApp.getState().modal === 'clearHistory') useApp.getState().openModal(null)
  }
  const clear = async () => {
    if (busy) return
    setBusy(true)
    try {
      await clearRecentAddresses()
      close()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={t('toolbar.clearHistoryConfirmTitle')}
      width={360}
      dismissible={!busy}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void clear()}
          >
            {t('toolbar.clearHistory')}
          </button>
        </>
      }
    >
      <p className="confirmText">{t('toolbar.clearHistoryConfirm')}</p>
      {failed && (
        <p className="addressError" role="alert">
          {t('address.failed')}
        </p>
      )}
    </Modal>
  )
}
