import type { ReactNode } from 'react'
import type { ConsoleLine } from '@shared/page-console'
import { invoke } from '@/lib/bridge'
import { logLocation } from '@/lib/console-view'
import { useApp, useT } from '@/store/app'

export function consoleTime(ts: number) {
  const d = new Date(ts)
  return (
    [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, '0'))
      .join(':') +
    '.' +
    String(d.getMilliseconds()).padStart(3, '0')
  )
}

export function ConsoleRecord({
  row,
  link,
  children
}: {
  row: ConsoleLine
  link?: ReactNode
  children?: ReactNode
}) {
  const t = useT()
  const copy = async (row: ConsoleLine) => {
    try {
      await invoke(
        'app:copyText',
        [consoleTime(row.ts), row.level, row.message, logLocation(row)].filter(Boolean).join(' ')
      )
      useApp.getState().showToast(t('preview.copied'))
    } catch {
      useApp.getState().showToast(t('preview.copyFailed'))
    }
  }

  return (
    <div className="consoleDetail" data-level={row.level}>
      <div>
        <span className="consoleLevel">{t(`console.${row.level}`)}</span>
        <time>{consoleTime(row.ts)}</time>
        <span>#{row.document}</span>
        <button type="button" onClick={() => void copy(row)}>
          {t('console.copy')}
        </button>
        {link}
      </div>
      {children}
      <pre dir="auto">{row.message}</pre>
      {row.source && <code>{logLocation(row)}</code>}
    </div>
  )
}
