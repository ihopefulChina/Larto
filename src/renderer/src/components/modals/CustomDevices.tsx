import { useState } from 'react'
import {
  customProfile,
  CUSTOM_LIMIT,
  deviceError,
  MOBILE_TEMPLATES,
  type CustomDevice
} from '@shared/custom-devices'
import { DEFAULT_DEVICE_ID, findDevice } from '@shared/devices'
import { useApp, useT } from '@/store/app'
import { simulatorActions, useSimulator } from '@/store/simulator'
import { Modal } from '../Modal'
import { PhoneIcon, TrashIcon } from '../icons'
import '../../styles/custom-devices.css'

const fields = ['width', 'height', 'dpr'] as const
function dimensions(device: Pick<CustomDevice, 'width' | 'height' | 'dpr'>) {
  return { width: String(device.width), height: String(device.height), dpr: String(device.dpr) }
}
function draftFor(template: string, record?: CustomDevice) {
  const base = findDevice(template)
  return record
    ? { ...record, ...dimensions(record) }
    : {
        id: 'custom-' + crypto.randomUUID().replaceAll('-', ''),
        name: '',
        baseId: base.id,
        ...dimensions(base)
      }
}

export function CustomDevices() {
  const t = useT()
  const { customDevices: records, deviceId } = useApp((s) => s.settings)
  const current = records.find((d) => d.id === deviceId)
  const initial =
    current?.baseId ?? MOBILE_TEMPLATES.find((d) => d.id === deviceId)?.id ?? DEFAULT_DEVICE_ID
  const [draft, setDraft] = useState(() => draftFor(initial, current))
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [failed, setFailed] = useState(false)
  const available = useSimulator((s) => s.webContentsId !== null && !s.closed)
  const saved = records.find((r) => r.id === draft.id)
  const active = draft.id === deviceId
  const row: CustomDevice = {
    ...draft,
    name: draft.name.trim(),
    width: Number(draft.width),
    height: Number(draft.height),
    dpr: Number(draft.dpr)
  }
  const changed =
    !saved ||
    saved.name !== row.name ||
    saved.baseId !== row.baseId ||
    fields.some((key) => saved[key] !== row[key])
  const full = records.length >= CUSTOM_LIMIT
  const error = !saved && full ? 'custom.limit' : deviceError(row, records)
  const validSize = !error || error === 'custom.invalidName' || error === 'custom.duplicate'
  const preview = validSize ? customProfile(row) : null
  const close = () => {
    if (useApp.getState().modal === 'customDevices') useApp.getState().openModal(null)
  }
  function select(record?: CustomDevice) {
    setDraft(draftFor(initial, record))
    setConfirm(false)
    setFailed(false)
  }
  async function commit(action: 'use' | 'save' | 'delete') {
    if (busy || (action !== 'delete' && error)) return
    const next =
      action === 'delete'
        ? records.filter((d) => d.id !== row.id)
        : saved
          ? records.map((d) => (d.id === row.id ? row : d))
          : [...records, row]
    const target =
      action === 'use' ? row.id : action === 'delete' && active ? saved?.baseId : undefined
    setFailed(false)
    setBusy(true)
    try {
      if (target) {
        if (
          !(await simulatorActions.changeDevice(
            target,
            undefined,
            action === 'use' && !changed ? undefined : next
          ))
        ) {
          setFailed(true)
          return
        }
      } else {
        await useApp.getState().setSetting('customDevices', next)
      }
      if (action === 'delete' && !active) select(next[0])
      else close()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={t('custom.title')}
      className="customDevices"
      width={704}
      dismissible={!busy}
      footer={
        <>
          {saved && !confirm && (
            <button
              type="button"
              disabled={busy}
              className="btn removeDevice"
              onClick={() => {
                setConfirm(true)
                setFailed(false)
              }}
            >
              <TrashIcon aria-hidden />
              {t('custom.delete')}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            className="btn"
            onClick={() => (confirm ? setConfirm(false) : close())}
          >
            {t('common.cancel')}
          </button>
          {confirm ? (
            <button
              type="button"
              className="btn ruleDanger"
              data-remove
              disabled={busy || (active && !available)}
              onClick={() => void commit('delete')}
            >
              {t('custom.delete')}
            </button>
          ) : (
            <>
              {!active && changed && (
                <button
                  type="button"
                  className="btn saveOnly"
                  disabled={busy || !!error}
                  onClick={() => void commit('save')}
                >
                  {t('custom.save')}
                </button>
              )}
              <button
                type="submit"
                form="device-form"
                className="btn primary"
                disabled={busy || !!error || !available || (!changed && active)}
              >
                {t(changed ? 'custom.apply' : 'custom.use')}
              </button>
            </>
          )}
        </>
      }
    >
      <div className="deviceLibrary">
        <aside>
          <button
            type="button"
            className="addDevice"
            aria-pressed={!saved}
            disabled={busy || full || confirm}
            onClick={() => select()}
          >
            <span aria-hidden>＋</span>
            {t('custom.add')}
          </button>
          <h3>
            {t('custom.saved')}
            <span>
              {records.length} / {CUSTOM_LIMIT}
            </span>
          </h3>
          {records.length === 0 && <p>{t('custom.empty')}</p>}
          <div className="deviceRecords">
            {records.map((d) => (
              <button
                type="button"
                key={d.id}
                data-record={d.id}
                disabled={busy || confirm}
                aria-pressed={draft.id === d.id}
                onClick={() => select(d)}
              >
                <PhoneIcon aria-hidden />
                <span>
                  <strong title={d.name}>{d.name}</strong>
                  <small>
                    {d.width} × {d.height} · {d.dpr}×
                  </small>
                </span>
                {d.id === deviceId && (
                  <i title={t('custom.inUse')} aria-label={t('custom.inUse')} />
                )}
              </button>
            ))}
          </div>
          {full && <p>{t('custom.limit')}</p>}
        </aside>
        <form
          id="device-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            if (!confirm && available && (changed || !active)) void commit('use')
          }}
        >
          <fieldset disabled={busy || confirm}>
            <label>
              {t('custom.name')}
              <input
                name="name"
                autoComplete="off"
                maxLength={32}
                value={draft.name}
                placeholder={t('custom.example')}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              {t('custom.template')}
              <select
                name="baseId"
                value={draft.baseId}
                onChange={(e) => {
                  const base = findDevice(e.target.value)
                  const previous = dimensions(findDevice(draft.baseId))
                  const defaults = fields.every((key) => draft[key] === previous[key])
                  setDraft({ ...draft, baseId: base.id, ...(defaults ? dimensions(base) : {}) })
                }}
              >
                {MOBILE_TEMPLATES.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} · {d.system}
                  </option>
                ))}
              </select>
            </label>
            <div className="deviceMeasures">
              {fields.map((key) => (
                <label key={key}>
                  {t(('custom.' + key) as 'custom.width' | 'custom.height' | 'custom.dpr')}
                  <span>
                    <input
                      name={key}
                      type="number"
                      inputMode={key === 'dpr' ? 'decimal' : 'numeric'}
                      step={key === 'dpr' ? '0.001' : 1}
                      value={draft[key]}
                      onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                    />
                    <span aria-hidden>{key === 'dpr' ? '×' : 'px'}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="customPreview">
              <div className="previewFrame">
                {preview && (
                  <div
                    style={{
                      aspectRatio: row.width + '/' + row.height,
                      height: Math.min(80, (65 * row.height) / row.width)
                    }}
                  >
                    <span
                      style={{ height: 100 * (1 - preview.viewport.height / row.height) + '%' }}
                    />
                    {preview.device.homeIndicator && <i />}
                  </div>
                )}
              </div>
              <div>
                <small>{t('custom.viewport')}</small>
                <strong data-viewport>
                  {preview ? preview.viewport.width + ' × ' + preview.viewport.height + ' px' : '–'}
                </strong>
                <small>
                  {t('custom.frame')}{' '}
                  {preview ? row.width + ' × ' + row.height + ' · DPR ' + row.dpr : '–'}
                </small>
              </div>
            </div>
          </fieldset>
          <div className="deviceMessage" role="status">
            {failed ? (
              <span>{t('custom.failed')}</span>
            ) : confirm ? (
              <>
                <strong>{t('custom.ask')}</strong> {active && t('custom.deleteActive')}
              </>
            ) : error && (draft.name || error !== 'custom.invalidName') ? (
              <span>{t(error)}</span>
            ) : (
              <>
                {t('custom.note')} {t('custom.reload')}
              </>
            )}
          </div>
        </form>
      </div>
    </Modal>
  )
}
