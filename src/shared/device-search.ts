import { DEVICES, deviceMenuGroup, type DeviceProfile } from './devices'

export interface DeviceSearchRow {
  id: string
  models: string[]
  tags: string[]
  system: string
}

const groups = {
  iphone: ['ios', '苹果', '手机', 'phone'],
  ipad: ['ios', '苹果', '平板', 'tablet'],
  android: ['android', '安卓', '手机', 'phone'],
  mac: ['pc', '电脑', 'desktop', 'mac', 'macos'],
  windows: ['pc', '电脑', 'desktop', 'win', 'windows']
}

// Local fallback and independent reference for the data-only Rust snapshot.
export function deviceSearchRow(d: DeviceProfile['device']): DeviceSearchRow {
  const { width: w, height: h, id } = d
  const family = deviceMenuGroup(d)
  const group = family === 'pc' ? (id === 'pc-mac' ? 'mac' : 'windows') : family
  const models =
    family === 'pc'
      ? [id.replace('-', ''), d.name.toLowerCase().replace(/[()]/g, '')]
      : d.name
          .toLowerCase()
          .split('/')
          .map((alias) => {
            const key = alias.replaceAll(' ', '').replaceAll('+', 'plus')
            return family === 'iphone' && !key.startsWith('iphone') ? 'iphone' + key : key
          })
  return {
    id,
    models: d.baseId ? [searchWords(d.name).join(''), ...searchWords(d.name)] : models,
    tags: [
      ...(d.baseId ? ['custom', '自定义'] : []),
      String(w),
      String(h),
      w + 'x' + h,
      h + 'x' + w,
      'dpr' + d.dpr,
      ...groups[group]
    ],
    system: d.system.toLowerCase().replaceAll(' ', '').replaceAll('_', '.')
  }
}
export const LOCAL_DEVICE_SEARCH = DEVICES.map(deviceSearchRow)

export function isDeviceSearchIndex(input: unknown): input is DeviceSearchRow[] {
  if (!Array.isArray(input) || input.length !== LOCAL_DEVICE_SEARCH.length) return false
  const same = (a: string[], b: unknown) =>
    Array.isArray(b) && a.length === b.length && a.every((k, i) => k === b[i])
  return LOCAL_DEVICE_SEARCH.every(({ id, models, tags, system }, i) => {
    const row = input[i]
    return (
      row?.id === id &&
      row.system === system &&
      Object.keys(row).length === 4 &&
      same(models, row.models) &&
      same(tags, row.tags)
    )
  })
}

function searchWords(query: string) {
  return query
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/(\d)\s*[×*x]\s*(?=\d)/g, '$1x')
    .replace(/(?:dpr\s*[:=]?\s*|@)(\d+(?:\.\d+)?)x?/g, 'dpr$1')
    .replace(/\b(\d\.\d+)x\b/g, 'dpr$1')
    .replace(/mac\s+os/g, 'macos')
    .replace(/(ios|android|windows|macosx?)\s+(?=\d)/g, '$1')
    .replaceAll('+', 'plus')
    .split(/[\s-]+/)
    .filter(Boolean)
}

/** An OS version must never supply the model number. Match all model
 * fragments inside the same alias. Keep catalogue order on ties. */
export function searchDevices(
  profiles: readonly DeviceProfile[],
  index: readonly DeviceSearchRow[],
  query: string
) {
  if (!query.trim()) return profiles
  const words = searchWords(query)
  if (!words.length) return []
  const rank = (row: DeviceSearchRow) => {
    const terms = words.filter(
      (word) => !row.tags.includes(word) && !(/^[a-z]/.test(word) && row.system.startsWith(word))
    )
    if (!terms.length) return 1
    const compact = terms.join('')
    if (row.models.includes(compact)) return 0
    // A standalone model number starts the numeric part of the alias. "6"
    // must not select a 16, and "iPhone X" must not match the x in "Max".
    return row.models.some((model) =>
      terms.every((term) => {
        if (/^\d/.test(term)) return model.replace(/^\D+/, '').startsWith(term)
        if (term === 'x' && model.startsWith('iphone')) return model.startsWith('iphonex')
        return model.includes(term)
      })
    )
      ? 1
      : -1
  }
  return profiles
    .map((profile, i) => ({ profile, rank: rank(index[i]!) }))
    .filter((item) => item.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((item) => item.profile)
}
