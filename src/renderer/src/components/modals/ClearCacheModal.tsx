import { useEffect, useState } from 'react'
import { storageKinds, type StorageKind, type SiteData } from '@shared/site-data'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import { storageSize } from '@/lib/storage-size'
import { WebStorageModal } from './WebStorageModal'
import { Modal } from '../Modal'
import '../../styles/site-data.css'

function close() {
  const app = useApp.getState()
  if (app.modal === 'clearCache') app.openModal(null)
}

export function ClearCacheModal() {
  const t = useT()
  const [scope, setScope] = useState<'cache' | 'all' | 'origin'>('cache')
  const [kinds, setKinds] = useState<StorageKind[]>([...storageKinds])
  const [busy, setBusy] = useState(false)
  const [inspect, setInspect] = useState(false)
  const [webBytes, setWebBytes] = useState<number>()
  const [site, setSite] = useState<SiteData | null | undefined>()
  const [{ id, documentId }] = useState(() => {
    const { webContentsId, visibility } = useSimulator.getState()
    return { id: webContentsId, documentId: visibility?.documentId ?? null }
  })
  const current = useSimulator(
    (s) => s.webContentsId === id && (s.visibility?.documentId ?? null) === documentId
  )
  useEffect(() => {
    if (!busy && !current) close()
  }, [current, busy])
  useEffect(() => {
    if (!id || !documentId) return setSite(null)
    let active = true
    void invoke('guest:siteData', id, documentId)
      .catch(() => null)
      .then((value) => {
        if (active) setSite(value)
      })
    return () => {
      active = false
    }
  }, [id, documentId])
  const disabled = busy || !current || !id || (scope === 'origin' && (!site || !kinds.length))
  const clear = async () => {
    if (!id || disabled) return
    setBusy(true)
    try {
      const result = await invoke(
        'guest:clearCache',
        id,
        scope === 'origin' ? { scope, kinds } : scope,
        documentId
      )
      useApp.getState().showToast(t(`cache.${result}`), result === 'cleared' ? 1500 : 4000)
    } catch {
      useApp.getState().showToast(t('cache.failed'))
    } finally {
      close()
    }
  }
  if (inspect)
    return (
      <WebStorageModal
        back={(bytes) => {
          setWebBytes(bytes)
          setInspect(false)
        }}
      />
    )
  return (
    <Modal
      title={t('menu.clearCache')}
      className="siteData"
      width={478}
      dismissible={!busy}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={scope === 'all' ? 'btn clearAll' : 'btn primary'}
            disabled={disabled}
            onClick={() => void clear()}
          >
            {t(busy ? 'cache.busy' : scope === 'all' ? 'cache.confirmAll' : 'cache.reload')}
          </button>
        </>
      }
    >
      <div className="clearScopes" role="radiogroup" aria-label={t('cache.range')}>
        {(['cache', 'origin', 'all'] as const).map((value) => (
          <label key={value}>
            <input
              name="cacheScope"
              type="radio"
              value={value}
              checked={scope === value}
              disabled={busy || (value === 'origin' && !site)}
              onChange={() => setScope(value)}
            />
            {t(`cache.${value}`)}
          </label>
        ))}
      </div>
      {scope === 'origin' && site ? (
        <>
          <div className="clearTarget">
            <strong className="clearOrigin" dir="ltr">
              {site.origin}
            </strong>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                setKinds(kinds.length === storageKinds.length ? [] : [...storageKinds])
              }
            >
              {t(kinds.length === storageKinds.length ? 'cache.none' : 'cache.selectAll')}
            </button>
          </div>
          <p>{t('cache.selected')}</p>
          <div className="clearTypes">
            {storageKinds.map((kind) => (
              <label key={kind}>
                <input
                  type="checkbox"
                  value={kind}
                  disabled={busy}
                  checked={kinds.includes(kind)}
                  onChange={(event) =>
                    setKinds(
                      event.target.checked ? [...kinds, kind] : kinds.filter((k) => k !== kind)
                    )
                  }
                />
                <span>
                  {kind === 'indexedDB'
                    ? 'IndexedDB'
                    : kind === 'serviceWorkers'
                      ? 'Service Workers'
                      : t(`cache.${kind}`)}
                </span>
                <span>
                  {kind === 'webStorage' && webBytes === undefined
                    ? t('storage.onDemand')
                    : storageSize(kind === 'webStorage' ? webBytes : site.bytes[kind])}
                </span>
              </label>
            ))}
          </div>
          <button
            type="button"
            className="siteDataLink storageLink"
            disabled={busy}
            onClick={() => setInspect(true)}
          >
            {t('storage.open')}
          </button>
          <p>{t('cache.snapshot')}</p>
          <button
            className="siteDataLink catalogLink"
            disabled={busy}
            type="button"
            onClick={() => useApp.getState().openModal('files')}
          >
            {t('catalog.open')}
          </button>
        </>
      ) : (
        <p>{t(scope === 'all' ? 'cache.includeData' : 'cache.scope')}</p>
      )}
      {site === null && <p>{t('cache.unavailable')}</p>}
    </Modal>
  )
}
