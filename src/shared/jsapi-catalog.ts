import { LOCAL_JSAPI_GROUPS, type JsapiRouteGroups, type HostToGuest } from './jsapi'
import { ORIENTATION_METHODS } from './orientation'
import { JSAPI_MOCKS } from './jsapi-mocks'
import { accessTopic, type AccessTopic } from './jsapi-access'
import { localContact, sameContactSpec, type ContactSpec } from './jsapi-contact'

const searchTopics = {
  phone: ['makePhoneCall'],
  mail: ['mailto'],
  nav: [
    'biz.navigation.close',
    'biz.navigation.goBack',
    'biz.navigation.setLeft',
    'biz.navigation.setMenu',
    'biz.navigation.setRight',
    'biz.navigation.setTitle',
    'setNavigationBar',
    'setNavigationInfo',
    'closeWindow'
  ],
  dialog: [
    'device.notification.alert',
    'device.notification.confirm',
    'device.notification.prompt',
    'showModal',
    'showPrompt'
  ],
  toast: [
    'device.notification.toast',
    'device.notification.showPreloader',
    'device.notification.hidePreloader',
    'showToast',
    'hideToast',
    'showLoading',
    'hideLoading'
  ],
  clipboard: [
    'biz.util.getClipboardInfo',
    'biz.util.copyText',
    'getClipboardData',
    'setClipboardData'
  ],
  language: ['biz.util.getAppLanguage'],
  location: [
    'device.geolocation.get',
    'device.geolocation.start',
    'device.geolocation.stop',
    'getLocation',
    'loadLocation',
    'chooseLocation',
    'openLocation',
    'startLocationUpdate',
    'stopLocationUpdate'
  ],
  orientation: [...ORIENTATION_METHODS],
  vibration: ['device.notification.vibrate', 'vibrateShort', 'vibrateLong'],
  gateway: ['device.connection.getGatewayIP', 'getIp']
}
type Topic = keyof typeof searchTopics
const topics = new Map<string, Topic>()
for (const key of Object.keys(searchTopics) as Topic[])
  for (const method of searchTopics[key]) topics.set(method, key)

export type GuestEventName = Exclude<
  Extract<HostToGuest, { name: string }>['name'],
  'setSessionExpired'
>
export type CatalogEvent = { name: GuestEventName; listen?: string; remove?: string }

// The SDK can register listeners locally. Their names must not participate in
// method alias resolution, Mock suggestions or rule matching.
const relatedEvents: Record<string, GuestEventName[]> = {
  setNavigationBar: ['onLeftNavigationBarClick', 'onRightNavigationBarClick'],
  'biz.navigation.setMenu': ['onMenuItemClick'],
  enableLeaveConfirm: ['onLeaveConfirmCancel'],
  onNetworkStatusChange: ['onNetworkStatusChange'],
  startLocationUpdate: ['onLocationChange', 'onLocationChangeError'],
  startCompass: ['onCompassChange'],
  enableAccelerometer: ['onAccelerometerChange']
}
function describeEvent(name: GuestEventName): CatalogEvent {
  if (name === 'onMenuItemClick') return { name }
  return { name, listen: 'tt.' + name, remove: 'tt.off' + name.slice(2) }
}
export function eventTarget(entries: MethodEntry[], query: string) {
  const key = query.trim().toLowerCase().replace(/\(\)$/, '')
  if (!key) return
  for (const row of entries) {
    for (const event of row.events ?? []) {
      const label = [event.name, event.listen, event.remove].find(
        (value) => value?.toLowerCase() === key
      )
      if (label) return { event, method: row.method, label }
    }
  }
}
export function matchingEvents(entries: MethodEntry[], query: string) {
  const key = query.trim().toLowerCase().replace(/\(\)$/, '')
  const exact = eventTarget(entries, key)
  if (exact) return new Set([exact.event.name])
  return new Set(
    entries
      .flatMap((row) => row.events ?? [])
      .filter((event) =>
        [event.name, event.listen, event.remove].some((name) => name?.toLowerCase().includes(key))
      )
      .map((event) => event.name)
  )
}

export interface MethodEntry {
  method: string
  group: Exclude<keyof JsapiRouteGroups, 'realAuth'> | 'auth' | 'fixed'
  sdk: string[]
  callbacks?: 'successFail' | 'onSuccessFail' | 'onSuccessOnly' | 'none'
  topic?: Topic | AccessTopic
  contact?: ContactSpec
  events?: CatalogEvent[]
}
export type MethodCatalog = { entries: MethodEntry[]; source: 'Rust' | 'TypeScript' }

// Fallback for older sidecars. Keep SDK spellings distinct from direct bridge
// methods, and don't infer availability from a tt. prefix.
const direct = new Set([
  'authorize',
  'checkWatermark',
  'chooseChat',
  'chooseImage',
  'chooseLocation',
  'chooseMedia',
  'chooseVideo',
  'closeBluetoothAdapter',
  'closeWindow',
  'compressImage',
  'disableLeaveConfirm',
  'docsPicker',
  'enableLeaveConfirm',
  'filePicker',
  'getBluetoothAdapterState',
  'getBluetoothDevices',
  'getChatInfo',
  'getClipboardData',
  'getConnectedWifi',
  'getDeviceID',
  'getImageInfo',
  'getLocation',
  'getNetworkType',
  'getSavedFileList',
  'getScreenBrightness',
  'getSetting',
  'getSystemInfo',
  'getUserInfo',
  'getVideoInfo',
  'getWifiStatus',
  'hideToast',
  'mailto',
  'makePhoneCall',
  'offNetworkStatusChange',
  'onNetworkStatusChange',
  'openBluetoothAdapter',
  'openDocument',
  'openLocation',
  'openSchema',
  'openSetting',
  'previewImage',
  'removeSavedFile',
  'requestAccess',
  'requestAuthCode',
  'reverseGeocode',
  'saveFile',
  'saveImageToPhotosAlbum',
  'saveVideoToPhotosAlbum',
  'scanCode',
  'sendMessageCard',
  'setClipboardData',
  'setKeepScreenOn',
  'setNavigationBar',
  'setScreenBrightness',
  'showActionSheet',
  'showModal',
  'showPrompt',
  'showToast',
  'startBluetoothDevicesDiscovery',
  'startCompass',
  'startDeviceCredential',
  'startLocationUpdate',
  'startPasswordVerify',
  'stopBluetoothDevicesDiscovery',
  'stopCompass',
  'stopLocationUpdate',
  'updateMeta',
  'vibrateLong',
  'vibrateShort'
])
const legacy = new Set([
  'config',
  'device.base.getSystemInfo',
  'device.notification.vibrate',
  'device.connection.getNetworkType',
  'device.connection.getConnectedWifi'
])
// Tested with both kinds of user rules. These hints describe the SDK
// options object, not the direct bridge or its callback schedule.
const legacyCallbacks = new Map<string, NonNullable<MethodEntry['callbacks']>>([
  ['biz.navigation.setRight', 'successFail'],
  ['biz.navigation.setTitle', 'successFail'],
  ['biz.util.copyText', 'successFail'],
  ['device.notification.alert', 'successFail'],
  ['device.notification.showPreloader', 'successFail'],
  ['device.notification.toast', 'successFail'],
  ['biz.util.getClipboardInfo', 'onSuccessFail'],
  ['biz.util.openLink', 'onSuccessFail'],
  ['device.connection.getGatewayIP', 'onSuccessFail'],
  ['device.geolocation.get', 'onSuccessFail'],
  ['device.geolocation.start', 'onSuccessFail'],
  ['device.geolocation.stop', 'onSuccessFail'],
  ['device.screen.lockViewOrientation', 'onSuccessFail'],
  ['device.screen.unlockViewOrientation', 'onSuccessFail'],
  ['biz.navigation.close', 'onSuccessOnly'],
  ['biz.navigation.goBack', 'onSuccessOnly'],
  ['biz.navigation.setLeft', 'onSuccessOnly'],
  ['biz.navigation.setMenu', 'onSuccessOnly'],
  ['biz.util.getAppLanguage', 'onSuccessOnly'],
  ['biz.util.scan', 'onSuccessOnly'],
  ['device.notification.confirm', 'onSuccessOnly'],
  ['device.notification.prompt', 'onSuccessOnly'],
  ['device.notification.hidePreloader', 'none']
])
const files = new Set([
  'readFile',
  'stat',
  'access',
  'unlink',
  'getFileInfo',
  'getSavedFileInfo',
  'getSavedFileList',
  'removeSavedFile',
  'saveFile'
])
function names(method: string) {
  if (method === 'enableAccelerometer') return ['tt.startAccelerometer', 'tt.stopAccelerometer']
  const sdk: string[] = []
  if (legacy.has(method)) sdk.push('h5sdk.' + method)
  if (files.has(method)) sdk.push('tt.getFileSystemManager().' + method)
  if (direct.has(method)) sdk.push('tt.' + method)
  if (method === 'showToast') sdk.push('tt.showLoading')
  if (method === 'hideToast') sdk.push('tt.hideLoading')
  return sdk
}
function localCatalog(): MethodEntry[] {
  const groups = new Map<string, MethodEntry['group']>()
  for (const name of Object.keys(JSAPI_MOCKS)) groups.set(name, 'fixed')
  for (const key of Object.keys(LOCAL_JSAPI_GROUPS) as (keyof JsapiRouteGroups)[]) {
    if (key !== 'realAuth') for (const method of LOCAL_JSAPI_GROUPS[key]) groups.set(method, key)
  }
  for (const method of LOCAL_JSAPI_GROUPS.realAuth) groups.set(method, 'auth')
  return [...groups.keys()].sort().map((method) => {
    const group = groups.get(method)!
    const callbacks = legacyCallbacks.get(method)
    const topic = topics.get(method) ?? accessTopic(method)
    const contact = localContact(method)
    const events = relatedEvents[method]?.map(describeEvent)
    return {
      method,
      group,
      sdk: callbacks ? ['h5sdk.' + method] : names(method),
      ...(callbacks && { callbacks }),
      ...(topic && { topic }),
      ...(contact && { contact }),
      ...(events && { events })
    }
  })
}

export const LOCAL_METHODS = localCatalog()
export const localCatalogReport: MethodCatalog = { source: 'TypeScript', entries: LOCAL_METHODS }
export function isMethodCatalog(value: unknown): value is MethodCatalog {
  const index = value as MethodCatalog | undefined
  return (
    !!index &&
    (index.source === 'Rust' || index.source === 'TypeScript') &&
    Array.isArray(index.entries) &&
    index.entries.length === LOCAL_METHODS.length &&
    LOCAL_METHODS.every(({ method, group, sdk, callbacks, topic, contact, events }, i) => {
      const entry = index.entries[i]
      return (
        !!entry &&
        entry.method === method &&
        entry.group === group &&
        entry.callbacks === callbacks &&
        entry.topic === topic &&
        sameContactSpec(contact, entry.contact) &&
        (events
          ? Array.isArray(entry.events) &&
            entry.events.length === events.length &&
            events.every(({ name, listen, remove }, j) => {
              const e = entry.events?.[j]
              return e?.name === name && e.listen === listen && e.remove === remove
            })
          : entry.events === undefined) &&
        Array.isArray(entry.sdk) &&
        entry.sdk.length === sdk.length &&
        sdk.every((name, j) => entry.sdk[j] === name)
      )
    })
  )
}

export function methodSuggestions(entries: MethodEntry[], allowAuth: boolean) {
  return entries.flatMap(({ method, group, sdk }) =>
    group === 'auth' && !allowAuth ? [] : [method, ...sdk]
  )
}

// Include only stable bridge discriminators. hideLoading and hideToast
// have no distinguishable parameter in the SDK.
export type SdkCondition = { enable: boolean } | { icon: 'loading' }
export function sdkCondition(name: string): SdkCondition | undefined {
  if (name === 'tt.startAccelerometer' || name === 'tt.stopAccelerometer')
    return { enable: name === 'tt.startAccelerometer' }
  if (name === 'tt.showLoading') return { icon: 'loading' }
}
export interface SdkTarget {
  method: string
  name: string
  condition: SdkCondition | undefined
}
export function sdkTarget(entries: MethodEntry[], query: string): SdkTarget | undefined {
  const text = query.trim().toLowerCase().replace(/\(\)$/, '')
  if (!text.includes('.')) return
  for (const entry of entries) {
    for (const name of entry.sdk) {
      const key = name.toLowerCase()
      if (
        key === text ||
        (key.startsWith('tt.getfilesystemmanager().') &&
          text === 'filesystemmanager.' + entry.method.toLowerCase())
      ) {
        return {
          method: entry.method,
          name,
          condition: sdkCondition(name)
        }
      }
    }
  }
}
export function sdkLabel(target: SdkTarget) {
  return target.method + (target.condition ? ' · ' + conditionLabel(target.condition) : '')
}
export function conditionLabel(condition: SdkCondition) {
  return 'enable' in condition ? 'enable = ' + condition.enable : 'icon = loading'
}
export function sdkFilters(condition?: SdkCondition) {
  if (!condition) return []
  return Object.entries(condition).map(([name, value]) => ({ name, regExp: '^' + value + '$' }))
}

export function findMethods(
  entries: MethodEntry[],
  query: string,
  description: (row: MethodEntry) => string
) {
  const key = query.trim().toLowerCase().replace(/\(\)$/, '')
  if (!key) return entries
  const target = sdkTarget(entries, query)
  const listener = eventTarget(entries, query)
  const terms = key.split(/\s+/)
  function rank(row: MethodEntry) {
    const method = row.method.toLowerCase()
    if (method === key) return 0
    if (row.method === (target?.method ?? listener?.method)) return 1
    if (method.startsWith(key)) return 2
    if (method.includes(key)) return 3
    if (row.sdk.some((name) => name.toLowerCase().includes(key))) return 4
    const eventNames = row.events?.flatMap((e) => [e.name, e.listen, e.remove]) ?? []
    const line = [method, ...row.sdk, ...eventNames, description(row)].join(' ').toLowerCase()
    return terms.every((t) => line.includes(t)) ? 5 : 6
  }
  return entries
    .map((row) => ({ row, rank: rank(row) }))
    .filter((hit) => hit.rank < 6)
    .sort((a, b) => a.rank - b.rank)
    .map((hit) => hit.row)
}
interface MethodTrace {
  method: string
  acceleration?: 'start' | 'stop'
  loading?: true
}
export function traceCondition(row: MethodTrace): SdkCondition | undefined {
  if (row.method === 'enableAccelerometer' && row.acceleration)
    return { enable: row.acceleration === 'start' }
  if (row.method === 'showToast' && row.loading) return { icon: 'loading' }
}
export function matchesSdkTrace(target: SdkTarget | undefined, row: MethodTrace) {
  if (!target || target.method !== row.method) return false
  if (!target.condition) return true
  if ('icon' in target.condition) return !!row.loading
  return row.acceleration === (target.condition.enable ? 'start' : 'stop')
}
