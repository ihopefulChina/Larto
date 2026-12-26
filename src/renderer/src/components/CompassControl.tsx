import { useState, type PointerEvent } from 'react'
import { useCompass, setHeading } from '@/jsapi/compass'
import { findDeviceProfile } from '@shared/devices'
import { useApp, useT } from '@/store/app'
import '../styles/compass.css'

function aim(e: PointerEvent<HTMLDivElement>) {
  const rect = e.currentTarget.getBoundingClientRect()
  const x = e.clientX - rect.left - rect.width / 2
  const y = rect.top + rect.height / 2 - e.clientY
  if (Math.hypot(x, y) < 6) return
  const angle = (Math.atan2(x, y) * 180) / Math.PI
  // Make the four printed cardinal labels easy to hit.
  const cardinal = Math.round(angle / 90) * 90
  setHeading(Math.abs(cardinal - angle) < 3 ? cardinal : angle)
}

const keys: Record<string, number> = {
  ArrowUp: 1,
  ArrowRight: 1,
  ArrowDown: -1,
  ArrowLeft: -1,
  PageUp: 45,
  PageDown: -45
}
function CompassDial({ degrees }: { degrees: number }) {
  const t = useT()
  return (
    <div
      className="compassDial"
      role="slider"
      aria-label={t('compass.heading')}
      aria-valuemin={0}
      aria-valuemax={359.9}
      aria-valuenow={degrees}
      aria-valuetext={degrees + '°'}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
        aim(e)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) aim(e)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Home') setHeading(0)
        else if (e.key === 'End') setHeading(359.9)
        else if (Object.hasOwn(keys, e.key))
          setHeading(degrees + keys[e.key]! * (e.shiftKey ? 0.1 : 1))
        else return
        e.preventDefault()
      }}
    >
      <svg viewBox="0 0 108 108" aria-hidden>
        <circle cx="54" cy="54" r="53" fill="var(--bg-input)" stroke="var(--url-border)" />
        {Array.from({ length: 36 }, (_, i) => (
          <path
            key={i}
            transform={`rotate(${10 * i} 54 54)`}
            d={i % 3 ? 'M54 5v2' : 'M54 4v5'}
            stroke={i % 3 ? 'var(--fg-tertiary)' : 'var(--fg-secondary)'}
          />
        ))}
        <text x="54" y="17" fill="var(--command)">
          N
        </text>
        <text x="91" y="54">
          E
        </text>
        <text x="54" y="91">
          S
        </text>
        <text x="17" y="54">
          W
        </text>
        <g transform={`rotate(${degrees} 54 54)`}>
          <path d="M54 24L61 54H47Z" fill="var(--command)" />
          <path d="M54 84L61 54H47Z" fill="var(--fg-tertiary)" />
          <circle
            cx="54"
            cy="54"
            r="4"
            fill="var(--bg-input)"
            stroke="var(--command)"
            strokeWidth="2"
          />
        </g>
      </svg>
    </div>
  )
}

export function CompassControl({ onInteract }: { onInteract?: () => void }) {
  const t = useT()
  const pc = useApp(
    (s) => findDeviceProfile(s.deviceProfiles, s.settings.deviceId).device.platform === 'pc'
  )
  const { enabled, state, direction, motion } = useCompass()
  // Keep only invalid edits locally. Valid headings may also change from
  // another panel, keyboard input or rotation while focus is in the guest.
  const [invalid, edit] = useState<string>()
  const active = enabled && !pc
  return (
    <section
      onClickCapture={onInteract}
      onFocusCapture={onInteract}
      className="compassControl"
      aria-label={t('compass.title')}
      data-state={state}
    >
      <label className="compassHeader">
        <strong>{t('compass.title')}</strong>
        <span>{t(pc ? 'compass.pc' : !active ? 'compass.off' : `compass.${state}`)}</span>
        <input
          type="checkbox"
          checked={active}
          disabled={pc}
          aria-label={t('compass.title')}
          onChange={(e) => {
            edit(undefined)
            useCompass.setState({ enabled: e.target.checked, motion: 'fixed' })
          }}
        />
      </label>
      {active && (
        <div className="compassBody">
          <CompassDial degrees={direction} />
          <div className="compassOptions">
            <label className="compassValue">
              <input
                type="number"
                inputMode="decimal"
                min="0"
                max="360"
                step="0.1"
                aria-label={t('compass.degrees')}
                aria-invalid={invalid !== undefined}
                value={invalid ?? direction}
                onFocus={(e) => e.target.select()}
                onChange={(e) => {
                  const input = e.currentTarget
                  if (input.value === '' || !input.validity.valid) edit(input.value)
                  else {
                    edit(undefined)
                    setHeading(input.valueAsNumber)
                  }
                }}
                onBlur={() => edit(undefined)}
                onKeyDown={(e) => {
                  if (['ArrowUp', 'ArrowDown'].includes(e.key)) e.stopPropagation()
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    e.currentTarget.blur()
                  }
                  if (e.key === 'Escape' && invalid !== undefined) {
                    e.stopPropagation()
                    edit(undefined)
                  }
                }}
              />
              <span>°</span>
              <b>
                {t(
                  `compass.${(['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const)[Math.round(direction / 45) % 8]!}`
                )}
              </b>
            </label>
            <div className="compassModes" role="group" aria-label={t('compass.motion')}>
              {(['fixed', 'turn', 'sweep'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={m === motion}
                  onClick={() => {
                    edit(undefined)
                    useCompass.setState({ motion: m })
                  }}
                >
                  {t(`compass.${m}`)}
                </button>
              ))}
            </div>
            <small>{t(state === 'idle' ? 'compass.waiting' : 'compass.hint')}</small>
          </div>
        </div>
      )}
    </section>
  )
}
