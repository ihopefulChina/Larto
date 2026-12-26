import { findDeviceProfile } from '@shared/devices'
import { resting, setAcceleration, useAccelerometer } from '@/jsapi/accelerometer'
import { useApp, useT } from '@/store/app'
import '../styles/accelerometer.css'

const axes = ['x', 'y', 'z'] as const

export function AccelerometerControl({ onInteract }: { onInteract?: () => void }) {
  const t = useT()
  const pc = useApp(
    (s) => findDeviceProfile(s.deviceProfiles, s.settings.deviceId).device.platform === 'pc'
  )
  const { enabled, state, motion, sample, history } = useAccelerometer()
  const active = enabled && !pc
  const label = pc
    ? 'compass.pc'
    : !active
      ? 'compass.off'
      : state === 'active'
        ? 'accel.active'
        : state === 'paused'
          ? 'compass.paused'
          : 'compass.idle'
  return (
    <section
      className="accelControl"
      data-state={state}
      aria-label={t('accel.title')}
      onClickCapture={onInteract}
      onFocusCapture={onInteract}
    >
      <label className="accelHeader">
        <strong>{t('accel.title')}</strong>
        <span>{t(label)}</span>
        <input
          type="checkbox"
          aria-label={t('accel.title')}
          disabled={pc}
          checked={active}
          onChange={(e) => useAccelerometer.setState({ enabled: e.target.checked })}
        />
      </label>
      {active && (
        <div className="accelBody">
          <div className="accelModes">
            <button type="button" data-motion="flat" onClick={() => setAcceleration(resting)}>
              {t('accel.flat')}
            </button>
            <button
              type="button"
              data-motion="upright"
              onClick={() => setAcceleration({ x: 0, y: -1, z: 0 })}
            >
              {t('accel.upright')}
            </button>
            <button
              type="button"
              data-motion="tilt"
              aria-pressed={motion === 'tilt'}
              onClick={() =>
                useAccelerometer.setState({ motion: motion === 'tilt' ? 'manual' : 'tilt' })
              }
            >
              {t('accel.tilt')}
            </button>
            <button
              type="button"
              data-motion="shake"
              disabled={state !== 'active' || motion === 'shake'}
              onClick={() => useAccelerometer.setState({ motion: 'shake' })}
            >
              {t('accel.shake')}
            </button>
          </div>
          <div className="accelPlot">
            <svg
              viewBox="0 0 290 56"
              preserveAspectRatio="none"
              aria-label={t('accel.chart')}
              role="img"
            >
              <path
                d="M0 16H290 M0 28H290 M0 40H290 M90 0V56 M190 0V56"
                stroke="var(--url-border)"
                strokeDasharray="3 3"
              />
              {axes.map((axis) => (
                <polyline
                  key={axis}
                  data-axis={axis}
                  points={history
                    .map((point, i) => `${(30 - history.length + i) * 10},${28 - point[axis] * 12}`)
                    .join(' ')}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
          </div>
          {axes.map((axis) => (
            <label key={axis} className="accelAxis" data-axis={axis}>
              {axis.toUpperCase()}
              <input
                type="range"
                min="-2"
                max="2"
                step="0.01"
                value={sample[axis].toFixed(2)}
                aria-label={axis.toUpperCase() + ' (g)'}
                aria-valuetext={sample[axis].toFixed(2) + ' g'}
                onChange={(e) => setAcceleration({ ...sample, [axis]: e.target.valueAsNumber })}
              />
              <output aria-live="off">{sample[axis].toFixed(2)} g</output>
            </label>
          ))}
          <small>{t(state === 'idle' ? 'accel.waiting' : 'accel.hint')}</small>
        </div>
      )}
    </section>
  )
}
