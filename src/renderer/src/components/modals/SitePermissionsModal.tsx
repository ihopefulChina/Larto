import { useCallback, useEffect, useRef, useState } from 'react'
import type { PermissionChange, SitePermissions } from '@shared/permissions'
import { invoke, on } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { canManageSite, useSimulator } from '@/store/simulator'
import { Modal } from '../Modal'
import { useBrowserLocation } from '../../lib/useBrowserLocation'

export function openPermissions() {
  const app = useApp.getState()
  if (!app.modal && canManageSite(useSimulator.getState())) app.openModal('permissions')
}

function close() {
  const app = useApp.getState()
  if (app.modal === 'permissions') app.openModal(null)
}

export function SitePermissionsModal() {
  const t = useT()
  const location = useBrowserLocation()
  const [site, setSite] = useState<SitePermissions | null>(null)
  const [failed, setFailed] = useState(false)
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
  const latest = useRef(0)
  const update = useCallback(
    async (change?: PermissionChange) => {
      const { id, documentId } = target
      if (!id || !documentId) return close()
      const revision = ++latest.current
      try {
        const result = change
          ? await invoke('permissions:change', id, documentId, change)
          : await invoke('permissions:read', id, documentId)
        if (latest.current !== revision) return
        if (!result) return close()
        setSite(result)
        setFailed(false)
      } catch {
        if (latest.current === revision) setFailed(true)
      }
    },
    [target]
  )

  useEffect(() => {
    if (!current) return close()
    const off = on('permissions:changed', () => void update())
    void update()
    return () => {
      latest.current++
      off()
    }
  }, [current, update])

  return (
    <Modal
      title={t('permissions.title')}
      className="sitePermissions"
      width={496}
      footer={
        <>
          <button
            type="button"
            className="btn permissionReset"
            disabled={!site?.rows.some((row) => row.state !== 'ask')}
            onClick={() => void update({ scope: 'all', state: 'ask' })}
          >
            {t('permissions.all')}
          </button>
          <button type="button" className="btn primary" onClick={close}>
            {t('common.close')}
          </button>
        </>
      }
    >
      {failed && <p role="alert">{t('permissions.failed')}</p>}
      {site && (
        <>
          <strong className="permissionOrigin" dir="ltr" data-engine={site.source}>
            {site.origin}
          </strong>
          <p>{t('permissions.description')}</p>
          <ul aria-live="polite">
            {site.rows.map(({ scope, state }) => {
              const name = t(`permissions.${scope}`)
              const action = state === 'ask' ? 'block' : 'reset'
              return (
                <li key={scope} data-scope={scope} data-state={state}>
                  <span>{name}</span>
                  <span className="permissionState">{t(`permissions.${state}`)}</span>
                  <button
                    type="button"
                    className="btn"
                    aria-label={t(`permissions.${action}`) + ' ' + name}
                    onClick={() => void update({ scope, state: state === 'ask' ? 'deny' : 'ask' })}
                  >
                    {t(`permissions.${action}`)}
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="permissionLocation">
            <span>{t(`settings.location.${location?.state ?? 'unknown'}` as const)}</span>
            <button type="button" onClick={() => useApp.getState().openModal('settings', 'debug')}>
              {t('settings.location')}
            </button>
          </div>
          <p>{t('permissions.note')}</p>
        </>
      )}
    </Modal>
  )
}
