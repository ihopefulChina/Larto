import type { DevicePlatform } from './devices'
import { DEFAULT_BRIGHTNESS } from './backlight'

/**
 * Fixed JSAPI responses. The official tool hard-codes these in
 * extraResources/h5/preload.js (official tool reference §5.3); values here follow
 * it closely so pages behave the same. A later phase can make them editable
 * (Mock panel) — keep the shape `{ [method]: payload | (params) => payload }`.
 */
export type MockResponder = (params: Record<string, unknown>) => Record<string, unknown>

const ok =
  (data: Record<string, unknown> = {}): MockResponder =>
  () =>
    data

// Preserve the official legacy field without exposing a host or account identifier.
export const LEGACY_MOCK_DEVICE_ID = '10eb342jbsda989009dgslojalvm'

const networkType = ok({ networkType: 'wifi', networkAvailable: true })

const wifi = {
  SSID: 'Feishu H5 MOCK',
  BSSID: '38:17:c3:16:e1:f2',
  secure: true,
  signalStrength: 51
}

// The H5 SDK passes the bridge reply through. Keep the legacy container for
// existing pages, and expose the documented top-level fields for each preset.
// All current Android presets run Android 10, which omits secure.
export function connectedWifi(platform: DevicePlatform) {
  return {
    wifi,
    SSID: wifi.SSID,
    ...(platform !== 'pc' && { BSSID: wifi.BSSID }),
    ...(platform === 'android' && { signalStrength: wifi.signalStrength })
  }
}

export const JSAPI_MOCKS: Record<string, MockResponder> = {
  getDeviceID: ok({ deviceId: 'uuid1234567890' }),
  getNetworkType: networkType,
  'device.connection.getNetworkType': networkType,
  getConnectedWifi: ok({ wifi }),
  'device.connection.getConnectedWifi': ok({
    ssid: wifi.SSID,
    bssid: wifi.BSSID,
    macIp: '192.168.1.2'
  }),
  getWifiStatus: ok({ status: 'on' }),
  openBluetoothAdapter: ok(),
  closeBluetoothAdapter: ok(),
  getBluetoothAdapterState: ok({ discovering: false, available: true }),
  startBluetoothDevicesDiscovery: ok(),
  stopBluetoothDevicesDiscovery: ok(),
  getBluetoothDevices: ok({ devices: [] }),
  startAccelerometer: ok(),
  stopAccelerometer: ok(),
  startCompass: ok(),
  stopCompass: ok(),
  getScreenBrightness: ok({ value: DEFAULT_BRIGHTNESS }),
  setScreenBrightness: ok(),
  setKeepScreenOn: ok(),
  makePhoneCall: ok(),
  vibrateLong: ok(),
  vibrateShort: ok(),
  'device.notification.vibrate': ok(),
  scanCode: ok({ result: 'https://open.feishu.cn', scanType: 'QR_CODE' }),
  getUserInfo: ok({
    userInfo: {
      nickName: '张三',
      avatarUrl: '',
      gender: 0,
      country: 'China',
      province: '湖北',
      city: '武汉',
      language: 'zh_CN'
    }
  }),
  authorize: ok(),
  mailto: ok(),
  startDeviceCredential: ok({ result: true }),
  checkWatermark: ok({ hasWatermark: false }),
  startPasswordVerify: ok({ result: true }),
  getChatInfo: ok({ chatId: '', chatName: '', chatType: 0 }),
  chooseChat: ok({ data: [] }),
  sendMessageCard: ok(),
  getSetting: ok({ authSetting: {} }),
  openSetting: ok({ authSetting: {} }),
  openSchema: ok(),
  docsPicker: ok({ data: [] }),
  openDocument: ok(),
  chooseLocation: ok({
    name: '花颜SPA',
    address: '花颜SPA',
    latitude: 30.493866,
    longitude: 114.404815
  }),
  openLocation: ok(),
  reverseGeocode: ok({
    address: '学清嘉创大厦',
    country: 'China',
    province: '北京',
    city: '北京',
    district: '海淀区',
    street: '学清路'
  }),
  startLocationUpdate: ok(),
  stopLocationUpdate: ok(),
  monitorReport: ok(),
  'device.screen.lockViewOrientation': ok(),
  'device.screen.unlockViewOrientation': ok(),
  getSDKConfig: ok({ code: 0 })
}
