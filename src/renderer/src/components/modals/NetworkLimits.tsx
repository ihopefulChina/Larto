import { useEffect, useState, useRef } from 'react'
import { invalidLimit, initialFields, parseLimits, type LimitFields } from '@/lib/network-limits'
import type { CustomNetwork } from '@shared/network'
import { useApp, useT } from '@/store/app'
import { simulatorActions, useSimulator } from '@/store/simulator'
import { NetworkPreparation } from '../NetworkPreparation'
import { Modal } from '../Modal'

export function NetworkLimitsModal() {
  const t = useT()
  const pending = useSimulator((s) => !!s.changingNetwork)
  const close = () => {
    if (useApp.getState().modal === 'limits') useApp.getState().openModal(null)
  }
  return (
    <Modal width={474} title={t('limits.title')} className="networkLimits" dismissible={!pending}>
      <NetworkLimitsEditor close={close} />
    </Modal>
  )
}

export function NetworkLimitsEditor({ close }: { close: () => void }) {
  const t = useT()
  const custom = useSimulator((s) => s.appliedLimits)
  const presets = useApp((s) => s.limitPresets)
  const [previous, setPrevious] = useState<LimitFields>()
  const pending = useSimulator((s) => !!s.changingNetwork)
  const unavailable = useSimulator((s) => s.webContentsId === null || s.closed)
  const [fields, setFields] = useState(() => {
    const { networkApplied, lastLimits } = useSimulator.getState()
    return initialFields(custom ?? lastLimits, networkApplied, presets)
  })
  const [failed, setFailed] = useState(false)
  const waiting = useSimulator((s) => s.networkWaiting !== null)
  const first = useRef<HTMLInputElement>(null)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    const frame = requestAnimationFrame(() => first.current?.select())
    return () => cancelAnimationFrame(frame)
  }, [])
  const parsed = parseLimits(fields)
  const invalid = typeof parsed === 'string'
  const patch = (part: Partial<LimitFields>) => {
    setPrevious(undefined)
    setFailed(false)
    setFields((f) => ({ ...f, ...part }))
  }
  const template = initialFields(null, fields.profile, presets)
  const atPreset =
    template.downloadKbps === fields.downloadKbps &&
    template.uploadKbps === fields.uploadKbps &&
    template.latencyMs === fields.latencyMs
  const fillPreset = () => {
    setFailed(false)
    setPrevious(previous ? undefined : fields)
    setFields(previous ?? template)
  }
  // When applying disables the submit button, keep Esc and Tab inside the editor.
  useEffect(() => {
    if (waiting)
      form.current?.querySelector<HTMLButtonElement>('.networkPreparation button')?.focus()
  }, [waiting])
  const apply = async (input: CustomNetwork | 'normal') => {
    if (pending || unavailable) return
    const node = form.current
    setFailed(false)
    const ok = await simulatorActions.setNetworkProfile(input, () => {
      if (!node?.isConnected) return false
      setFailed(true)
      return true
    })
    if (ok && node?.isConnected) close()
  }
  const field = (
    key: 'downloadKbps' | 'uploadKbps' | 'latencyMs',
    label: 'download' | 'upload' | 'latency'
  ) => {
    const text = fields[key]
    const rate = key !== 'latencyMs'
    const bad = invalidLimit(key, text)
    const seconds = rate && text && !bad ? (1024 * 1024 * 8) / (Number(text) * 1000) : 0
    return (
      <label className="limitField">
        <span>{t(`limits.${label}`)}</span>
        <span className="limitInput">
          <input
            autoComplete="off"
            ref={key === 'downloadKbps' ? first : undefined}
            id={'limit-' + label}
            inputMode="numeric"
            placeholder={rate ? t('limits.free') : '0'}
            value={text}
            aria-invalid={bad}
            aria-describedby={bad ? 'limitsError' : undefined}
            onChange={(e) => patch({ [key]: e.target.value })}
          />
          <span>{rate ? 'Kbps' : 'ms'}</span>
        </span>
        {seconds > 0 && (
          <small>
            {t('limits.estimate').replace(
              '{time}',
              seconds < 0.01 ? '< 0.01' : String(Number(seconds.toFixed(2)))
            )}
          </small>
        )}
      </label>
    )
  }
  return (
    <form
      ref={form}
      className="limitEditor"
      aria-label={t('limits.title')}
      data-escape-scope
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && (!pending || waiting)) {
          e.preventDefault()
          e.stopPropagation()
          if (waiting) void simulatorActions.cancelPendingNetwork()
          else close()
        }
      }}
      onSubmit={(e) => {
        e.preventDefault()
        if (!invalid) void apply(parsed)
      }}
    >
      <fieldset disabled={pending || unavailable}>
        <legend>{t('limits.link')}</legend>
        <div className="limitTypes">
          {(['normal', '4g', '3g'] as const).map((profile) => (
            <label key={profile}>
              <input
                type="radio"
                name="networkType"
                value={profile}
                checked={fields.profile === profile}
                onChange={() => patch({ profile })}
              />
              <span>{profile === 'normal' ? 'Wi-Fi' : profile.toUpperCase()}</span>
            </label>
          ))}
        </div>
        <div className="limitPreset">
          <p>{t('limits.linkHint')}</p>
          <button type="button" onClick={fillPreset} disabled={!previous && atPreset}>
            {previous
              ? t('limits.undo')
              : fields.profile === 'normal'
                ? t('limits.sample')
                : t('limits.fill').replace('{profile}', fields.profile.toUpperCase())}
          </button>
        </div>
        <div className="limitRates">
          {field('downloadKbps', 'download')}
          {field('uploadKbps', 'upload')}
        </div>
        <div className="limitDelay">{field('latencyMs', 'latency')}</div>
        {invalid || failed ? (
          <p role="alert" id="limitsError">
            {t(invalid ? parsed : 'network.changeFailed')}
          </p>
        ) : (
          <p>{t('limits.hint')}</p>
        )}
      </fieldset>
      {waiting ? (
        <NetworkPreparation />
      ) : (
        <div className="limitFooter">
          {custom && (
            <button
              type="button"
              className="limitReset"
              disabled={pending || unavailable}
              onClick={() => void apply('normal')}
            >
              {t('limits.restore')}
            </button>
          )}
          <button type="button" className="btn" disabled={pending} onClick={close}>
            {t('common.cancel')}
          </button>
          <button
            id="limit-apply"
            type="submit"
            className="btn primary"
            disabled={invalid || pending || unavailable}
          >
            {t(pending ? 'network.applying' : 'limits.apply')}
          </button>
        </div>
      )}
    </form>
  )
}
