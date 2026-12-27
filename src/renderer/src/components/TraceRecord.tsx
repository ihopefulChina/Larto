import type { ReactNode } from 'react'
import { analyzeJsapi, type TraceReport } from '@shared/jsapi-diagnostics'
import { traceObservations, type TraceRow } from '@/jsapi/trace'
import { simulated, traceStatus } from '@/jsapi/trace-view'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import { networkLimitLabel } from '@shared/network'
import { openMethods, useMethodCatalog } from '@/jsapi/catalog'
import { BACKLIGHT_METHODS } from '@shared/backlight'
import { AccessDetails } from './AccessDetails'
import { ContactCheck } from './ContactDetails'
import { VibrationDetail } from './VibrationFeedback'
import { isAccelerometer } from '@shared/accelerometer'
import { COMPASS_METHODS } from '@shared/compass'
import { JSAPI_LOCATION_UPDATES, JSAPI_NETWORK_METHODS, NETWORK_LISTENERS } from '@shared/jsapi'
import { findDeviceProfile } from '@shared/devices'
import { isScanMethod } from '@shared/scan'

export function readTraceReport(rows: TraceRow[]) {
  const calls = traceObservations(rows)
  return invoke('jsapi:analyze', calls).catch((): TraceReport => ({
    ...analyzeJsapi(calls),
    source: 'TypeScript'
  }))
}

function OrientationDetail({ state }: { state: NonNullable<TraceRow['orientation']> }) {
  const t = useT()
  const { angle, hint, landscape, source, locked, supportsLock } = state
  return (
    <p data-orientation={hint ?? 'default'}>
      <code>orientation</code> {landscape ? 'landscape' : 'portrait'} · {angle}° ·{' '}
      {source !== 'system' && <>{t(`trace.page.${source}` as const)} · </>}
      {t(
        locked
          ? landscape
            ? 'device.lockedLandscape'
            : 'device.lockedPortrait'
          : supportsLock
            ? 'device.follow'
            : 'device.ignored'
      )}
    </p>
  )
}

export function timestamp(ms: number, precise = false) {
  const d = new Date(ms)
  const clock = [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
  return precise ? clock + '.' + String(d.getMilliseconds()).padStart(3, '0') : clock
}

function duration(ms: number) {
  return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(2) + ' s'
}

function previewHint(row: TraceRow) {
  if (row.method !== 'openSchema' || row.route !== 'main') return
  if (row.previewIssue) return // Use the checked snapshot hint for this specific failure.
  if (row.state === 'pending') return 'schema.pending'
  if (row.state === 'ok') return 'schema.opened'
  switch (row.errorCode) {
    case 104:
      return 'schema.invalid'
    case 1001:
      return 'schema.blocked'
    case 1002:
      return 'trace.hint.cancel'
    case 1014:
      return 'schema.unavailable'
  }
}

function scanHint(row: TraceRow) {
  if (!isScanMethod(row.method)) return
  if (row.route === 'fixed') return 'scan.off'
  if (row.route === 'unsupported' && row.method === 'biz.util.scan') return 'methods.scanOff'
  if (row.route !== 'shell') return
  if (row.state === 'pending') return 'scan.pending'
  if (row.state === 'ok') return 'scan.sent'
  switch (row.errorCode) {
    case 1001:
      return 'scan.pc'
    case 1505001:
      return 'scan.busy'
    case 1505002:
      return 'trace.hint.cancel'
    case 112:
      return 'scan.background'
  }
}

export function traceControls(chosen?: TraceRow) {
  const updates =
    chosen &&
    chosen.current &&
    JSAPI_LOCATION_UPDATES.has(chosen.method) &&
    (chosen.route === 'fixed' || chosen.route === 'location')
  const light =
    chosen &&
    chosen.current &&
    BACKLIGHT_METHODS.has(chosen.method) &&
    (chosen.route === 'fixed' || chosen.route === 'shell')
  const acceleration =
    chosen &&
    isAccelerometer(chosen.method) &&
    (chosen.route === 'fixed' || chosen.route === 'shell')
  const compass =
    chosen &&
    chosen.current &&
    COMPASS_METHODS.has(chosen.method) &&
    (chosen.route === 'fixed' || chosen.route === 'shell')

  return { updates, light, acceleration, compass }
}

export function useTraceLabels() {
  const t = useT()
  const source = (row: TraceRow) => {
    if (row.route === 'main' && row.method === 'openSchema') return t('schema.title')
    if (row.route === 'shell') {
      if (BACKLIGHT_METHODS.has(row.method)) return t('light.source')
      if (isAccelerometer(row.method))
        return t(row.acceleration ? `accel.${row.acceleration}Source` : 'accel.source')
      if (COMPASS_METHODS.has(row.method)) return t('compass.title')
      if (isScanMethod(row.method)) return t('scan.title')
      if (JSAPI_NETWORK_METHODS.has(row.method) || NETWORK_LISTENERS.has(row.method))
        return t('network.simulate')
    }
    return t(`trace.route.${row.route}` as const) + (row.ruleNumber ? ' #' + row.ruleNumber : '')
  }
  const elapsed = (row: TraceRow) => (row.durationMs === null ? '—' : duration(row.durationMs))
  const status = (row: TraceRow) => t(traceStatus(row))

  return { source, elapsed, status }
}

export function TraceRecord({
  rows,
  report,
  chosen,
  readOnly = false,
  login,
  header,
  withoutAuth,
  children
}: {
  rows: TraceRow[]
  report: TraceReport
  chosen: TraceRow
  readOnly?: boolean
  login?: ReactNode
  header?: ReactNode
  withoutAuth?: boolean
  children?: ReactNode
}) {
  const t = useT()
  const { entries } = useMethodCatalog()
  const { source, elapsed, status } = useTraceLabels()
  const { updates, light, acceleration, compass } = traceControls(chosen)
  const connectivity = useApp((s) => s.connectivity)
  const tracking = useSimulator((s) => s.tracking)
  const pc = useApp(
    (s) => findDeviceProfile(s.deviceProfiles, s.settings.deviceId).device.platform === 'pc'
  )
  const contact = chosen.contact && entries.find((entry) => entry.method === chosen.method)?.contact
  const index = rows.indexOf(chosen)
  const hint = report.hints[index]
  const callbackNote = report.callbackNotes?.find(([position]) => position === index)?.[1]
  const pair = report.resumes?.find(([, end]) => end === index)
  const started = pair && rows[pair[0]]?.observedAt
  const check = chosen.authCheck
  const notes = report.authNotes?.filter(([row]) => row === index) ?? []
  const fieldSummary =
    check &&
    (check.issues.length
      ? t('trace.checkFields').replace('{fields}', check.issues.join(', '))
      : t('trace.suppliedFields').replace('{fields}', check.fields.join(', ')))
  const authHttp = typeof chosen.authNetwork === 'number' ? `HTTP ${chosen.authNetwork}` : undefined
  const copyAuth = async () => {
    if (!check || !hint) return
    const text = [
      [check.method, status(chosen), chosen.errorCode].filter((v) => v !== null).join(' '),
      !chosen.current && t('trace.previous'),
      authHttp,
      fieldSummary,
      t(`trace.hint.${hint}` as const),
      ...notes.map(([, note]) => t(`trace.note.${note}` as const))
    ]
      .filter(Boolean)
      .join('\n')
    try {
      await invoke('app:copyText', text)
      useApp.getState().showToast(t('preview.copied'))
    } catch {
      useApp.getState().showToast(t('preview.copyFailed'))
    }
  }

  if (!hint) return null
  return (
    <section className="traceDetail" data-state={chosen.state} data-hint={hint}>
      <div>
        <code>{chosen.method}</code>
        <strong className="traceStatus" data-simulated={simulated(chosen) || undefined}>
          {status(chosen)} {chosen.errorCode}
        </strong>
        {header}
      </div>
      <p>
        {[
          !chosen.current && t('trace.previous') + ' #' + (chosen.load + 1),
          timestamp(chosen.time, true),
          source(chosen),
          chosen.durationMs !== null && elapsed(chosen)
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {callbackNote && (
        <p className="traceCallback" data-callback={callbackNote}>
          <strong>{t('trace.callbackTitle')}</strong> {t(`trace.callback.${callbackNote}` as const)}
        </p>
      )}
      {chosen.event ? (
        <>
          <p data-event={chosen.event.name}>
            {chosen.event.index !== undefined && (
              <>
                <code>index = {chosen.event.index}</code> ·{' '}
              </>
            )}
            {chosen.event.count > 1 && (
              <>{t('trace.grouped').replace('{n}', String(chosen.event.count))} · </>
            )}
            {t(chosen.state === 'failed' ? 'trace.hint.eventFailed' : 'trace.hint.event')}
          </p>
          {!readOnly && (
            <button
              type="button"
              className="traceEventLink"
              onClick={() => openMethods(chosen.method, true)}
            >
              {t('trace.related')}
            </button>
          )}
        </>
      ) : chosen.access &&
        (chosen.route === 'fixed' || chosen.route === 'rule' || chosen.route === 'pageRule') ? (
        <>
          <AccessDetails readOnly={readOnly} trace={chosen.access} source={chosen.route} />
          {withoutAuth && <p className="accessNoAuth">{t('access.noAuth')}</p>}
        </>
      ) : chosen.contact && contact ? (
        <>
          {(chosen.route === 'rule' || chosen.route === 'pageRule') && (
            <p>{t(`trace.hint.${chosen.route}`)}</p>
          )}
          <ContactCheck
            readOnly={readOnly}
            method={chosen.method}
            spec={contact}
            trace={chosen.contact}
          />
        </>
      ) : chosen.notice ? (
        <>
          <p>
            {t(`trace.page.${chosen.notice.state}` as const)} ·{' '}
            {started !== undefined && chosen.observedAt !== undefined && (
              <>
                <strong className="traceBackgroundTime">
                  {t('trace.page.backgroundTime').replace(
                    '{time}',
                    duration(chosen.observedAt - started)
                  )}
                </strong>{' '}
                ·{' '}
              </>
            )}
            {t('trace.page.count').replace('{count}', String(chosen.notice.count))}
          </p>
          <p data-source={chosen.notice.source}>
            {chosen.notice.source === 'pc' ? (
              t('trace.page.pc')
            ) : (
              <>
                <code>slideToClose</code> {String(chosen.notice.slide)} ·{' '}
                {t(`trace.page.${chosen.notice.source}` as const)} ·{' '}
                {t(chosen.notice.slide ? 'trace.page.close' : 'trace.page.back')}
              </>
            )}
          </p>
          {chosen.notice.orientation && <OrientationDetail state={chosen.notice.orientation} />}
        </>
      ) : chosen.orientation ? (
        <OrientationDetail state={chosen.orientation} />
      ) : chosen.vibration ? (
        <VibrationDetail notice={chosen.vibration} current={!readOnly && chosen.current && !pc} />
      ) : chosen.network ? (
        <p data-at-network={chosen.network}>
          {NETWORK_LISTENERS.has(chosen.method) && chosen.errorCode === 1001
            ? t('network.pcListener')
            : [
                t('network.atCall'),
                chosen.limits
                  ? networkLimitLabel(chosen.limits)
                  : t(`network.profile.${chosen.network}`),
                t(`network.wifi.${connectivity[chosen.network].wifi}`)
              ].join(' · ')}
          {chosen.errorCode === 1506001 && <> · {t('network.restoreWifi')}</>}
        </p>
      ) : light && (pc || chosen.route === 'fixed') ? (
        <p>{t(pc ? 'light.pc' : 'light.help')}</p>
      ) : acceleration && chosen.current && chosen.state !== 'pending' ? (
        <p>
          {t(
            pc
              ? 'compass.pc'
              : chosen.acceleration === 'start'
                ? 'accel.start'
                : chosen.acceleration === 'stop'
                  ? 'accel.stop'
                  : 'accel.params'
          )}
        </p>
      ) : compass ? (
        <p>{t(pc ? 'compass.pc' : 'compass.help')}</p>
      ) : updates && chosen.route === 'fixed' ? (
        <p>{t(pc ? 'settings.location.pc' : 'settings.location.fixed')}</p>
      ) : updates && chosen.state === 'ok' ? (
        <p data-tracking={tracking}>
          {t(`settings.location.${tracking === 'active' ? 'running' : tracking}` as const)}
        </p>
      ) : chosen.navigation ? (
        <>
          {chosen.navigation.reversed && (
            <p>
              {t('trace.nav.reverse')} <code>iosRightItemsFlipped: true</code>
            </p>
          )}
          {chosen.navigation.pcText && <p>{t('trace.nav.pc')}</p>}
          <p>{t(chosen.navigation.retain ? 'trace.nav.keep' : 'trace.nav.reset')}</p>
        </>
      ) : chosen.leave ? (
        <p data-leave={chosen.leave}>{t(`trace.leave.${chosen.leave}` as const)}</p>
      ) : (
        <p>
          {authHttp && (
            <>
              <strong>{authHttp}</strong>
              {' · '}
            </>
          )}
          {t(previewHint(chosen) ?? scanHint(chosen) ?? (`trace.hint.${hint}` as const))}
        </p>
      )}
      {fieldSummary && (
        <p className="traceAuthFields" data-issues={!!check?.issues.length}>
          {fieldSummary}
        </p>
      )}
      {check && notes.length > 0 && (
        <ul className="traceAuthNotes">
          {notes.map(([, note]) => (
            <li key={note} data-auth-note={note}>
              {t(`trace.note.${note}` as const)}
            </li>
          ))}
        </ul>
      )}
      {children}
      {check && (
        <button type="button" className="traceCopyAuth" onClick={copyAuth}>
          {t('trace.copyAuth')}
        </button>
      )}
      {login}
    </section>
  )
}
