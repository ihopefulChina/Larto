import { findDeviceProfile } from '@shared/devices'
import { useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import { useBacklight, setBaseline, resetBacklight, simulateIdle } from '@/jsapi/backlight'
import '../styles/backlight.css'

export function BacklightControl({ onInteract }: { onInteract?: () => void }) {
  const t = useT()
  const pc = useApp(
    (s) => findDeviceProfile(s.deviceProfiles, s.settings.deviceId).device.platform === 'pc'
  )
  const inactive = useSimulator(
    (s) => s.closed || !s.visibility || s.visibility.hidden || s.visibility.pending
  )
  const { enabled, value, keepScreenOn, idle } = useBacklight()
  const active = enabled && !pc
  const percent = Math.round(value * 100)
  const label = Math.round(value * 10000) / 100 + '%'
  const idleState = idle === 'awake' ? (keepScreenOn ? 'keep' : 'auto') : idle
  return (
    <section
      className="backlight"
      aria-label={t('light.title')}
      onClickCapture={onInteract}
      onFocusCapture={onInteract}
    >
      <label className="backlightHeader">
        <strong>{t('light.title')}</strong>
        <span title={active ? String(value) : undefined}>
          {pc ? t('light.pc') : active ? label : t('light.off')}
        </span>
        <input
          type="checkbox"
          aria-label={t('light.title')}
          checked={active}
          disabled={pc}
          onChange={(e) => resetBacklight(e.target.checked)}
        />
      </label>
      {active && (
        <div className="backlightBody">
          <div className="backlightSlider">
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden
            >
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
            </svg>
            <input
              type="range"
              min={0}
              max={100}
              value={percent}
              aria-label={t('light.slider')}
              aria-valuetext={label}
              onChange={(e) => setBaseline(e.target.valueAsNumber / 100)}
              onKeyDown={(e) => {
                if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End')
                  e.stopPropagation()
              }}
            />
            <button type="button" onClick={() => resetBacklight(true)}>
              {t('light.reset')}
            </button>
          </div>
          <div className="backlightIdle">
            <span role="status" data-idle={idleState}>
              {t(`light.${idleState}`)}
            </span>
            <button type="button" disabled={inactive} onClick={simulateIdle}>
              {t(idle === 'sleeping' ? 'light.wake' : 'light.test')}
            </button>
          </div>
          <small>{t('light.hint')}</small>
        </div>
      )}
    </section>
  )
}
