import { addressKey, canRemember, type Bookmark } from '@shared/addresses'

export interface AddressRow {
  key: string
  url: string
  name: string
  protocol: string
  variant?: string
  recent: boolean
  host: string
  path: string
}

function decoded(raw: string): string {
  try {
    return decodeURI(raw)
  } catch {
    return raw
  }
}

function describe(raw: string) {
  const url = URL.parse(raw)
  // Do not expose a data URL payload, query values or opaque fragments in a
  // tooltip. Selecting a suggestion still navigates to the exact stored string.
  if (!url) return { protocol: '', host: '…', path: '' }
  if (!/^https?:$/.test(url.protocol)) return { protocol: '', host: url.protocol, path: '…' }
  const path = url.pathname === '/' ? '' : decoded(url.pathname)
  // A hash router may append its own query or a second fragment.
  const hash = url.hash.startsWith('#/')
    ? '#' + decoded(url.hash.slice(1).replace(/([?#]|%3f|%23).*$/i, '$1…'))
    : url.href.includes('#')
      ? '#…'
      : ''
  const query = url.href.split('#', 1)[0]!.includes('?') ? '?…' : ''
  return { protocol: url.protocol + '//', host: url.host, path: path + query + hash }
}

export function listAddresses(
  bookmarks: Bookmark[],
  history: string[],
  query: string,
  lastUrl = ''
): AddressRow[] {
  const rows: AddressRow[] = []
  const seen = new Set<string>()
  const recent = new Set(history.map(addressKey))
  if (lastUrl) recent.add(addressKey(lastUrl))
  const labels = new Map<string, AddressRow[]>()
  function add(url: string, name = '') {
    if (!canRemember(url)) return
    const key = addressKey(url)
    if (seen.has(key)) return
    seen.add(key)
    const row = { key, url, name, recent: recent.has(key), ...describe(url) }
    rows.push(row)
    const label = JSON.stringify([name, row.protocol, row.host, row.path])
    const group = labels.get(label)
    if (group) group.push(row)
    else labels.set(label, [row])
  }
  for (const item of bookmarks) add(item.url, item.name)
  for (const url of history) add(url)
  // Assign positions before filtering. Typing a search must not renumber matches.
  for (const group of labels.values()) {
    if (group.length > 1)
      group.forEach((row, i) => {
        row.variant = i + 1 + ' / ' + group.length
      })
  }
  const search = query.trim().toLowerCase()
  return search
    ? rows.filter(({ name, url, host, path }) =>
        [name, host, path, url, decoded(url)].some((value) => value.toLowerCase().includes(search))
      )
    : rows
}
