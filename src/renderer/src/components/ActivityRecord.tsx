import { useLayoutEffect, useState } from 'react'
import { jsapiTrace } from '@/jsapi/trace'
import { locateActivity, type ActivityTarget } from '@/lib/activity'
import { invoke } from '@/lib/bridge'
import { useT } from '@/store/app'
import { ConsoleRecord, consoleTime } from './ConsoleRecord'
import { NetworkRecord } from './NetworkRecord'
import { TraceRecord, readTraceReport } from './TraceRecord'
import { RefreshIcon } from './icons'

async function readRecord(target: ActivityTarget) {
  const { source } = target
  const at = Date.now()
  const match = locateActivity(
    target,
    source === 'jsapi'
      ? { source, rows: jsapiTrace.read() }
      : source === 'network'
        ? { source, rows: (await invoke('network:read')).rows }
        : { source, rows: (await invoke('console:read'))?.rows ?? [] }
  )
  if (!match) return null
  if (match.source === 'jsapi') {
    const report = await readTraceReport(match.rows)
    return { ...match, report, at }
  }
  return { ...match, at }
}

// Read only the selected source. Late replies cannot repopulate the next
// selection, a closed detail or an invalidated timeline.
export function ActivityRecord({
  target,
  focusList
}: {
  target: ActivityTarget
  focusList: () => void
}) {
  const t = useT()
  const [revision, setRevision] = useState(0)
  const [record, setRecord] = useState<Awaited<ReturnType<typeof readRecord>> | 'error'>()
  useLayoutEffect(() => {
    let live = true
    setRecord(undefined)
    // Avoid starting a full buffer read for every key repeat when browsing.
    const timer = setTimeout(() => {
      void readRecord(target).then(
        (next) => {
          if (live) setRecord(next)
        },
        () => {
          if (live) setRecord('error')
        }
      )
    }, 75)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [target, revision])
  return (
    <section className="activityRecord" data-kind={target.source} data-id={target.id}>
      {record && record !== 'error' ? (
        record.source === 'console' ? (
          <ConsoleRecord row={record.row} />
        ) : record.source === 'network' ? (
          <NetworkRecord selected={record.row}>
            {record.row.earlierRedirect && <p>{t('network.earlierRedirect')}</p>}
            {record.row.chain && (
              <p>
                {t('network.chain')} · {record.row.chain.index + 1} / {record.row.chain.count}
              </p>
            )}
          </NetworkRecord>
        ) : (
          <TraceRecord readOnly chosen={record.row} rows={record.rows} report={record.report} />
        )
      ) : (
        <p className="activityEmpty" role="status">
          {t(
            record === null
              ? 'activity.missing'
              : record === 'error'
                ? 'activity.unavailable'
                : 'activity.loading'
          )}
        </p>
      )}
      {record !== null && (
        <div className="activityRead">
          {record && record !== 'error' && (
            <span>
              {t('activity.readAt')} {consoleTime(record.at)}
            </span>
          )}
          <button
            type="button"
            disabled={record === undefined}
            onClick={() => {
              focusList()
              setRevision((n) => n + 1)
            }}
          >
            <RefreshIcon aria-hidden /> {t('activity.refresh')}
          </button>
        </div>
      )}
    </section>
  )
}
