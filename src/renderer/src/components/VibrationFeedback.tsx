import { useVibration, showVibration, type VibrationNotice } from '@/jsapi/vibration'
import { useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import '../styles/vibration.css'

function VibrationIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden
    >
      <rect x="6.25" y="3.5" width="7.5" height="13" rx="1.7" />
      <path d="M3.5 6v8M16.5 6v8M1 8.5v3M19 8.5v3" />
    </svg>
  )
}

export function VibrationBadge() {
  const t = useT()
  const signal = useVibration((s) => s.signal)
  if (!signal) return null
  const { pattern, count, replay } = signal
  return (
    <span className="vibrationBadge" data-kind={pattern.kind} data-replay={replay} aria-hidden>
      <VibrationIcon />
      <span>{t(`vibration.${pattern.kind}`)}</span>
      {count > 1 && <b>×{count > 99 ? '99+' : count}</b>}
    </span>
  )
}

export function VibrationEdges() {
  const t = useT()
  const signal = useVibration((s) => s.signal)
  // Draw outside the transformed phone. Never resize the guest or move its hit targets.
  return (
    <div className="vibrationEdges" role="status" aria-atomic="true">
      {signal && (
        <>
          <i key={signal.id} style={{ animationIterationCount: signal.pattern.pulses }} />
          <span>{t(`vibration.${signal.pattern.kind}`)}</span>
        </>
      )}
    </div>
  )
}

export function VibrationDetail({
  notice,
  current
}: {
  notice: VibrationNotice
  current: boolean
}) {
  const t = useT()
  const policy = useApp((s) => s.feedback.vibration)
  const visible = useVibration((s) => s.visible)
  const active = useSimulator(
    (s) => !s.closed && !!s.visibility && !s.visibility.hidden && !s.visibility.pending
  )
  return (
    <div className="vibrationDetail" data-state={notice.state}>
      <strong>
        <VibrationIcon />
        {t(`vibration.${notice.kind}`)}
      </strong>
      <span>{t(`vibration.${notice.state}`)}</span>
      {current && notice.state !== 'pc' && active && visible && (
        <button
          type="button"
          className="vibrationReplay"
          title={t('vibration.replayHint')}
          onClick={() => showVibration(policy, notice, true)}
        >
          {t('vibration.replay')}
        </button>
      )}
    </div>
  )
}
