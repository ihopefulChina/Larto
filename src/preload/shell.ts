import { contextBridge, ipcRenderer } from 'electron'
import type { IpcArgs, IpcEventChannel, IpcEvents, IpcRequestChannel, IpcResult } from '@shared/ipc'

/**
 * Shell renderer bridge. Exposes a tiny typed surface (`window.larto`) — the renderer
 * never touches ipcRenderer directly. Channel names are validated against the shared contract.
 */
const REQUEST_CHANNELS = {
  'app:getInfo': true,
  'app:openExternal': true,
  'app:openLogFolder': true,
  'app:relaunch': true,
  'app:copyText': true,
  'settings:get': true,
  'settings:set': true,
  'settings:pushHistory': true,
  'settings:clearHistory': true,
  'theme:resolve': true,
  'devices:list': true,
  'devices:profiles': true,
  'guest:attach': true,
  'guest:ready': true,
  'guest:setDevice': true,
  'guest:deviceCommandFailed': true,
  'guest:clearCache': true,
  'guest:openDevTools': true,
  'guest:setDevToolsBounds': true,
  'guest:closeDevTools': true,
  'guest:snapshotDevTools': true,
  'split:setLayout': true,
  'split:pointer': true,
  'account:getState': true,
  'account:login': true,
  'account:logout': true,
  'account:switchTenant': true,
  'account:adoptGuestSession': true,
  'guest:enableDebugIdentity': true,
  'preview:mobileQr': true,
  'preview:pushPc': true,
  'jsapi:backend': true,
  'jsapi:consentDecision': true,
  'jsapi:cancelPending': true,
  'jsapi:log': true,
  'update:check': true,
  'update:download': true,
  'update:install': true,
  'update:skip': true,
  'update:getState': true,
  'mcp:getStatus': true
} satisfies Record<IpcRequestChannel, true>

const EVENT_CHANNELS = {
  'settings:changed': true,
  'theme:changed': true,
  'account:changed': true,
  'update:state': true,
  'shell:command': true,
  'guest:titleChanged': true,
  'jsapi:consent': true,
  'jsapi:consentClosed': true,
  'split:changed': true
} satisfies Record<IpcEventChannel, true>

export interface ShellBridge {
  invoke<C extends IpcRequestChannel>(channel: C, ...args: IpcArgs<C>): Promise<IpcResult<C>>
  on<C extends IpcEventChannel>(channel: C, listener: (payload: IpcEvents[C]) => void): () => void
  platform: NodeJS.Platform
}

const bridge: ShellBridge = {
  invoke(channel, ...args) {
    if (!Object.hasOwn(REQUEST_CHANNELS, channel))
      return Promise.reject(new Error(`unknown ipc channel ${channel}`))
    return ipcRenderer.invoke(channel, ...args)
  },
  on(channel, listener) {
    if (!Object.hasOwn(EVENT_CHANNELS, channel)) throw new Error(`unknown ipc event ${channel}`)
    const wrapped = (_e: Electron.IpcRendererEvent, payload: unknown) => listener(payload as never)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.off(channel, wrapped)
  },
  platform: process.platform
}

contextBridge.exposeInMainWorld('larto', bridge)
