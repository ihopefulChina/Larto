import { useRef, useState } from 'react'
import { parseLocation, type LocationDraft } from '@/jsapi/location'
import { useSimulator } from '@/store/simulator'
import { findDeviceProfile } from '@shared/devices'
import { useApp, useT } from '@/store/app'
import { invoke } from '@/lib/bridge'
import { DEFAULT_ACCURACY } from '@shared/location'

import { useBrowserLocation } from '../../lib/useBrowserLocation'

/** Coordinates, accuracy and both simulation switches are one settings transaction. */
export function useLocationEditor() {
  const t = useT()
  const active = useApp((s) => s.settings.mockLocation)
  const updates = useApp((s) => s.settings.simulateLocationUpdates)
  const pc = useApp(
    (s) => findDeviceProfile(s.deviceProfiles, s.settings.deviceId).device.platform === 'pc'
  )
  const tracking = useSimulator((s) => s.tracking)
  const sync = useApp((s) => s.settings.syncBrowserLocation)
  const save = useApp((s) => s.setPreferences)
  const [draft, setDraft] = useState<(LocationDraft & { sync: boolean; updates: boolean }) | null>(
    null
  )
  const browser = useBrowserLocation()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const pending = useRef<Promise<boolean> | null>(null)
  const values = draft ?? {
    lat: String(active?.latitude ?? ''),
    lng: String(active?.longitude ?? ''),
    accuracy: String(active?.accuracy ?? ''),
    sync,
    updates
  }
  const parsed = parseLocation(values)
  const invalid = parsed.error ? parsed : null
  function status() {
    if (invalid) return t(`settings.location.${invalid.error}` as const)
    if (saving) return t('toolbar.loading')
    if (failed) return t('settings.mocks.saveFailed')
    if (draft) return t('settings.location.pending')
    if (sync && !browser) return t('settings.location.unknown')
    if (browser && browser.state !== 'native')
      return t(`settings.location.${browser.state}` as const)
    return t(active ? 'settings.location.active' : 'settings.location.off')
  }

  function edit(next: typeof draft) {
    setDraft(next)
    setFailed(false)
  }
  async function commitLocation(clear = false) {
    if (pending.current) return pending.current
    if (!draft && !clear) return true
    const next = clear ? { value: null } : parsed
    if ('error' in next) return false
    if (clear) edit({ lat: '', lng: '', accuracy: '', sync: values.sync, updates: values.updates })
    setSaving(true)
    pending.current = save({
      mockLocation: next.value,
      syncBrowserLocation: values.sync,
      simulateLocationUpdates: values.updates
    })
      .then(async () => {
        edit(null)
        return (await invoke('location:status')).state !== 'failed'
      })
      .catch(() => {
        setFailed(true)
        return false
      })
      .finally(() => {
        pending.current = null
        setSaving(false)
      })
    return pending.current
  }
  const locationEditor = (
    <section className="settingsSection" aria-labelledby="settings-location">
      <div className="settingsSectionHead">
        <h3 id="settings-location" className="section-title">
          {t('settings.location')}
        </h3>
        <p>{t('settings.location.hint')}</p>
      </div>
      <div className="settingsRows">
        <div className="field locationPair">
          {(['lat', 'lng', 'accuracy'] as const).map((key) => (
            <label key={key}>
              {t(`settings.${key}` as const)}
              <input
                id={`set-location-${key}`}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  key === 'accuracy'
                    ? String(DEFAULT_ACCURACY)
                    : t(`settings.${key}Placeholder` as const)
                }
                readOnly={saving}
                aria-invalid={invalid?.field === key}
                aria-describedby="location-state"
                value={values[key] ?? ''}
                onChange={(event) => edit({ ...values, [key]: event.target.value })}
                onKeyDown={(event) => {
                  if (
                    event.key !== 'Enter' ||
                    event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229
                  )
                    return
                  event.preventDefault()
                  if (invalid) document.getElementById('set-location-' + invalid.field)?.focus()
                  else void commitLocation()
                }}
              />
            </label>
          ))}
        </div>
        <div className="field locationSync">
          <label htmlFor="set-location-updates">
            {t('settings.location.updates')}
            {tracking !== 'idle' && (
              <span role="status" className="locationTracking" data-tracking={tracking}>
                {t(`settings.location.${tracking === 'active' ? 'running' : 'paused'}` as const)}
              </span>
            )}
            <small id="location-updates-help">
              {t(
                pc
                  ? 'settings.location.pc'
                  : values.updates
                    ? 'settings.location.updatesHint'
                    : 'settings.location.fixed'
              )}
            </small>
          </label>
          <input
            id="set-location-updates"
            type="checkbox"
            checked={values.updates}
            aria-describedby="location-updates-help"
            disabled={saving}
            onChange={(event) => edit({ ...values, updates: event.target.checked })}
          />
        </div>
        <div className="field locationSync">
          <label htmlFor="set-location-sync">
            {t('settings.location.sync')}
            <small id="location-sync-help">
              {t(values.sync ? 'settings.location.syncHint' : 'settings.location.nativeHint')}
            </small>
          </label>
          <input
            id="set-location-sync"
            type="checkbox"
            checked={values.sync}
            aria-describedby="location-sync-help"
            disabled={saving}
            onChange={(event) => edit({ ...values, sync: event.target.checked })}
          />
        </div>
        <div className="field locationFooter">
          <span
            id="location-state"
            data-state={browser?.state}
            role={invalid || failed || browser?.state === 'failed' ? 'alert' : 'status'}
          >
            {status()}
          </span>
          <div className="mockEditorActions">
            {draft ? (
              <>
                <button type="button" className="btn" disabled={saving} onClick={() => edit(null)}>
                  {t('settings.mocks.discard')}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={saving || !!invalid}
                  onClick={() => void commitLocation()}
                >
                  {t(
                    parsed.value === null &&
                      active &&
                      sync === values.sync &&
                      updates === values.updates
                      ? 'settings.location.clear'
                      : 'settings.location.apply'
                  )}
                </button>
              </>
            ) : (
              active && (
                <button type="button" className="btn" onClick={() => void commitLocation(true)}>
                  {t('settings.location.clear')}
                </button>
              )
            )}
          </div>
        </div>
      </div>
    </section>
  )
  return { commitLocation, locationEditor }
}
