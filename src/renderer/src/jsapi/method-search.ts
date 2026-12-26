import { isAccessMock } from '@shared/jsapi-access'
import { translate } from '@shared/i18n'
import type { MethodEntry } from '@shared/jsapi-catalog'

export function topicKeywords(row: MethodEntry) {
  if (!row.topic) return ''
  const key = `methods.${row.topic}Feature` as const
  if (isAccessMock(row.method))
    return [translate('zh-CN', key), translate('en-US', key)].join('|').replaceAll('|', ' ')
  return [translate('zh-CN', key), translate('en-US', key)].join(' ')
}

// Only exact feature terms open a shortcut. Short device queries such as
// "phone" and "PC" keep their existing action ordering.
export function contactTarget(entries: MethodEntry[], query: string) {
  const key = query.trim().toLowerCase()
  if (key.length < 2) return
  return entries.find(
    (entry) => entry.contact && topicKeywords(entry).toLowerCase().split(' ').includes(key)
  )?.method
}

// A phrase may intentionally describe several entries (e.g. both settings
// calls). Never claim generic workbench actions such as settings or auth.
export function accessTargets(entries: MethodEntry[], query: string) {
  const key = query.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!key) return []
  return entries.filter((row) => {
    if (!isAccessMock(row.method) || !row.topic) return false
    const label = `methods.${row.topic}Feature` as const
    return [translate('zh-CN', label), translate('en-US', label)].some((line) =>
      line.toLowerCase().split('|').includes(key)
    )
  })
}
