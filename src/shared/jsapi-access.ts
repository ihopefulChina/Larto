import type { DevicePlatform } from './devices'

// Only fixed, argument-independent simulations belong here. In particular,
// the three real authentication methods must keep their original parameters.
export const accessTopics = {
  authorize: 'grant',
  getSetting: 'readGrants',
  openSetting: 'openGrants',
  getUserInfo: 'userInfo',
  startDeviceCredential: 'unlock',
  startPasswordVerify: 'password',
  checkWatermark: 'watermark'
} as const
export type AccessMethod = keyof typeof accessTopics
export type AccessTopic = (typeof accessTopics)[AccessMethod]
export function isAccessMock(method: string): method is AccessMethod {
  return Object.hasOwn(accessTopics, method)
}
export function accessTopic(method: string) {
  return isAccessMock(method) ? accessTopics[method] : undefined
}

const states = ['none', 'missing', 'blank', 'text', 'invalid', 'supplied'] as const
export type AccessInput = (typeof states)[number]
export interface AccessTrace {
  method: AccessMethod
  platform: DevicePlatform
  input: AccessInput
}

// Never copy a permission name, prompt, account data or arbitrary argument.
// "none" still suppresses the entire guest payload for no-input methods.
export function accessInput(
  method: string,
  args: Record<string, unknown>
): AccessInput | undefined {
  if (!isAccessMock(method)) return
  try {
    if (method === 'getUserInfo')
      return Object.hasOwn(args, 'withCredentials') ? 'supplied' : 'none'
    if (method !== 'authorize' && method !== 'startDeviceCredential') return 'none'
    const key = method === 'authorize' ? 'scope' : 'authContent'
    const value = Object.hasOwn(args, key) ? args[key] : undefined
    if (value === undefined) return 'missing'
    if (typeof value !== 'string') return 'invalid'
    return value.trim() ? 'text' : 'blank'
  } catch {
    return 'invalid'
  }
}

export function accessAtCall(
  method: string,
  input: AccessInput | undefined,
  platform: DevicePlatform
): AccessTrace | undefined {
  if (!isAccessMock(method) || !input || !states.includes(input)) return
  return { method, input, platform }
}
