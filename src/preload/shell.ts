import { contextBridge, ipcRenderer } from 'electron'
import type { IpcArgs, IpcEventChannel, IpcEvents, IpcRequestChannel, IpcResult } from '@shared/ipc'

/**
 * Shell renderer bridge. Exposes a tiny typed surface (`window.larto`) — the renderer
 * never touches ipcRenderer directly. Channel names are validated against the shared contract.
 */
const REQUEST_CHANNELS = {
  'app:getInfo': true,
  'app:startup': true,
  'app:shortcutContext': true,
  'app:openExternal': true,
  'app:openLogFolder': true,
  'app:relaunch': true,
  'app:copyText': true,
  'settings:get': true,
  'settings:set': true,
  'settings:pushHistory': true,
  'url:inspect': true,
  'url:normalize': true,
  'settings:clearHistory': true,
  'settings:editAddress': true,
  'theme:resolve': true,
  'devices:list': true,
  'devices:searchIndex': true,
  'toolbar:plan': true,
  'devices:fitSteps': true,
  'devices:profiles': true,
  'devices:fitZoom': true,
  'devices:systemInfo': true,
  'guest:attach': true,
  'guest:startupLink': true,
  'guest:ready': true,
  'guest:cancelNavigation': true,
  'guest:loadPage': true,
  'guest:deviceSwitch': true,
  'guest:setDevice': true,
  'guest:orientation': true,
  'guest:visibility': true,
  'guest:deviceCommandFailed': true,
  'guest:clearCache': true,
  'guest:siteData': true,
  'storage:request': true,
  'storage:close': true,
  'guest:openDevTools': true,
  'guest:setDevToolsBounds': true,
  'guest:devToolsWindow': true,
  'guest:closeDevTools': true,
  'guest:snapshotDevTools': true,
  'split:setLayout': true,
  'split:pointer': true,
  'account:getState': true,
  'account:login': true,
  'account:cancelLogin': true,
  'account:retryRestore': true,
  'account:retrySave': true,
  'account:retrySync': true,
  'account:logout': true,
  'account:refreshTenants': true,
  'account:switchTenant': true,
  'account:adoptGuestSession': true,
  'guest:enableDebugIdentity': true,
  'preview:mobileQr': true,
  'preview:checkLan': true,
  'preview:pushPc': true,
  'jsapi:catalog': true,
  'jsapi:routes': true,
  'jsapi:locationUpdates': true,
  'devices:compass': true,
  'devices:accelerometer': true,
  'devices:backlight': true,
  'jsapi:feedback': true,
  'image:load': true,
  'image:clear': true,
  'image:save': true,
  'scan:decode': true,
  'permissions:read': true,
  'files:inspect': true,
  'files:remove': true,
  'permissions:change': true,
  'capture:page': true,
  'capture:clear': true,
  'capture:copy': true,
  'capture:save': true,
  'jsapi:mockPlan': true,
  'jsapi:mockTargets': true,
  'jsapi:mockEditPlan': true,
  'jsapi:analyze': true,
  'jsapi:exitPlan': true,
  'proxy:inspect': true,
  'proxy:resolve': true,
  'network:connectivity': true,
  'network:limitPresets': true,
  'network:loadIssue': true,
  'network:timing': true,
  'network:read': true,
  'network:poll': true,
  'network:origins': true,
  'network:mark': true,
  'network:unmark': true,
  'network:compare': true,
  'location:status': true,
  'console:status': true,
  'console:read': true,
  'console:changes': true,
  'console:clear': true,
  'network:clear': true,
  'network:setProfile': true,
  'network:cancelPending': true,
  'jsapi:backend': true,
  'jsapi:closePreview': true,
  'jsapi:consentDecision': true,
  'jsapi:cancelPending': true,
  'jsapi:log': true,
  'jsapi:logRevision': true,
  'jsapi:clearLog': true,
  'update:check': true,
  'update:download': true,
  'update:install': true,
  'update:skip': true,
  'update:getState': true,
  'mcp:getStatus': true
} satisfies Record<IpcRequestChannel, true>

const EVENT_CHANNELS = {
  'network:cleared': true,
  'console:changed': true,
  'network:changed': true,
  'network:preparation': true,
  'location:changed': true,
  'proxy:changing': true,
  'app:startupStage': true,
  'settings:changed': true,
  'theme:changed': true,
  'account:changed': true,
  'update:state': true,
  'shell:command': true,
  'guest:navigationWaiting': true,
  'settings:historyFailed': true,
  'guest:titleChanged': true,
  'guest:devToolsFrontend': true,
  'guest:devToolsPlacement': true,
  'jsapi:logCleared': true,
  'guest:identityChanged': true,
  'storage:expired': true,
  'permissions:changed': true,
  'files:changed': true,
  'capture:expired': true,
  'jsapi:mockTargetsChanged': true,
  'devices:changed': true,
  'guest:display': true,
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
