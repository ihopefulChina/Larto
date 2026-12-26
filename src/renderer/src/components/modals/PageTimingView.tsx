import { useLayoutEffect, useState } from 'react'
import type { PageTiming } from '@shared/network'
import { invoke } from '@/lib/bridge'
import { useApp, useT } from '@/store/app'
import { hasSiteDocument, useSimulator } from '@/store/simulator'

const stages = [
  'timing.prepare',
  'timing.waiting',
  'timing.receive',
  'timing.ready',
  'timing.rest'
] as const

export function PageTimingView({ blocked, back }: { blocked: boolean; back: () => void }) {
  const t = useT()
  const guest = useSimulator((s) => s.webContentsId)
  const documentId = useSimulator((s) => (hasSiteDocument(s) ? s.visibility?.documentId : null))
  const loading = useSimulator((s) => s.loading)
  const [refresh, setRefresh] = useState(0)
  const [data, setData] = useState<PageTiming | null>()
  useLayoutEffect(() => {
    setData(undefined)
    if (blocked) return
    if (loading) return
    if (!guest || !documentId) {
      setData(null)
      return
    }
    let current = true
    let retry: ReturnType<typeof setTimeout> | undefined
    const read = async (again = false) => {
      const result = await invoke('network:timing', guest, documentId).catch(() => null)
      if (!current) return
      if (!again || result) setData(result)
      // Load can finish before the compositor presents the first frame.
      // One delayed sample covers that case without polling an empty page.
      if (!again && result?.marks.paint === null) retry = setTimeout(() => void read(true), 400)
    }
    void read()
    return () => {
      current = false
      clearTimeout(retry)
    }
  }, [guest, documentId, loading, refresh, blocked])

  const values =
    data &&
    ([
      [t('timing.ttfb'), 'TTFB', data.marks.response],
      [t('timing.paint'), 'FCP', data.marks.paint],
      [t('timing.dom'), 'DOMContentLoaded', data.marks.dom],
      [t('timing.load'), 'Load', data.marks.load]
    ] as const)
  const display = (n: number | null) => (n === null ? t('timing.missing') : n + ' ms')
  async function copy() {
    if (!data || !values) return
    const lines = [
      ...values.map(([label, mark, n]) => label + ' (' + mark + ') ' + display(n)),
      ...stages.map((label, i) => t(label) + ' ' + display(data.intervalsMs[i]!))
    ]
    try {
      await invoke('app:copyText', lines.join('\n'))
      useApp.getState().showToast(t('timing.copied'))
    } catch {
      useApp.getState().showToast(t('preview.copyFailed'))
    }
  }
  return (
    <section
      className="networkView pageTiming"
      aria-label={t('timing.title')}
      data-source={data?.source}
      data-escape-scope
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.keyCode === 229) return
        e.stopPropagation()
        e.preventDefault()
        back()
      }}
    >
      <div className="networkActions">
        <button type="button" className="networkBack" autoFocus onClick={back}>
          ← {t('comparison.back')}
        </button>
        <strong>{t('timing.title')}</strong>
        <button
          type="button"
          className="btn timingRefresh"
          onClick={() => setRefresh((v) => v + 1)}
          disabled={data === undefined}
        >
          {t('timing.update')}
        </button>
        <button
          type="button"
          className="btn timingCopy"
          disabled={!data}
          onClick={() => void copy()}
        >
          {t('timing.copy')}
        </button>
      </div>
      {!data || !values ? (
        <p className="networkEmpty" role="status">
          {t(data === null ? 'timing.none' : loading ? 'timing.wait' : 'network.loading')}
        </p>
      ) : (
        <div className="timingBody">
          <dl className="timingMarks">
            {values.map(([label, mark, n]) => (
              <div key={mark} data-mark={mark}>
                <dt title={mark}>
                  {label}
                  {(mark === 'FCP' || mark === 'TTFB') && <small> {mark}</small>}
                </dt>
                <dd>{display(n)}</dd>
              </div>
            ))}
          </dl>
          <p className="timingPaint">
            {data.toPaintMs === null
              ? t('timing.noPaint')
              : t('timing.after').replace('{n}', String(data.toPaintMs))}
          </p>
          <h3>{t('timing.stages')}</h3>
          <div className="timingAxis" aria-hidden="true">
            <span>0 ms</span>
            <span>{display(Math.round(data.marks.load / 2))}</span>
            <span>{display(data.marks.load)}</span>
          </div>
          <ol className="timingStages">
            {stages.map((label, i) => {
              const ms = data.intervalsMs[i]!
              const start = [
                0,
                data.marks.request,
                data.marks.response,
                data.marks.received,
                data.marks.dom
              ][i]!
              const scale = Math.max(1, data.marks.load)
              return (
                <li key={label} data-longest={i === data.longest}>
                  <span>
                    {t(label)} {i === data.longest && <small>{t('timing.longest')}</small>}
                  </span>
                  <div
                    className="timingTrack"
                    aria-hidden="true"
                    title={display(start) + ' → ' + display(start + ms)}
                  >
                    {ms > 0 && (
                      <i
                        style={{
                          left: (start * 100) / scale + '%',
                          width: (ms * 100) / scale + '%'
                        }}
                      />
                    )}
                  </div>
                  <b>{display(ms)}</b>
                </li>
              )
            })}
          </ol>
          <p className="timingNote">{t('timing.note')}</p>
        </div>
      )}
    </section>
  )
}
