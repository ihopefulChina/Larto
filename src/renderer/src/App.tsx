import { useCallback, useEffect, useState } from 'react'
import { ZOOM_LEVELS } from '@shared/devices'
import type { ShellCommand } from '@shared/ipc'
import { Startup } from './components/Startup'
import { on } from '@/lib/bridge'
import { SettingsRecovery } from './components/SettingsRecovery'
import { setAutoFit, useApp, useT } from '@/store/app'
import { canPreview, requestPageFind, simulatorActions, useSimulator } from '@/store/simulator'
import { IdePanel } from './components/IdePanel'
import { Toolbar } from './components/Toolbar'
import { CustomDevices } from './components/modals/CustomDevices'
import { ToolbarEditor } from './components/modals/ToolbarEditor'
import { navigateTo } from './components/UrlBar'
import { QuickActions } from './components/modals/QuickActions'
import { AboutModal } from './components/modals/AboutModal'
import { ClearHistoryModal } from './components/modals/ClearHistoryModal'
import { BookmarkModal, openBookmark } from './components/modals/BookmarkModal'
import { ClearCacheModal } from './components/modals/ClearCacheModal'
import { PreviewModal } from './components/modals/PreviewModal'
import { VirtualFilesModal } from './components/modals/VirtualFilesModal'
import { MethodCatalogModal } from './components/modals/MethodCatalogModal'
import { WebStorageModal } from './components/modals/WebStorageModal'
import { SitePermissionsModal } from './components/modals/SitePermissionsModal'
import { CaptureModal, openCapture } from './components/modals/CaptureModal'
import { NetworkModal } from './components/modals/NetworkModal'
import { NetworkLimitsModal } from './components/modals/NetworkLimits'
import { SettingsModal } from './components/modals/SettingsModal'
import { UpdateDialog } from './components/modals/UpdateDialog'
import { ConsentModal } from './components/modals/ConsentModal'

export function App() {
  const ready = useApp((s) => s.ready)
  const lang = useApp((s) => s.lang)
  const dark = useApp((s) => s.dark)
  const modal = useApp((s) => s.modal)
  const bookmarkTarget = useApp((s) => s.bookmarkTarget)
  const consent = useApp((s) => s.consent)
  const setSetting = useApp((s) => s.setSetting)
  const [focusSignal, setFocusSignal] = useState(0)
  const focusUrl = () => setFocusSignal((n) => n + 1)

  const [startupFailed, setStartupFailed] = useState(false)
  const initialize = useCallback(() => {
    setStartupFailed(false)
    void useApp
      .getState()
      .init()
      .catch(() => setStartupFailed(true))
  }, [])
  useEffect(initialize, [initialize])

  useEffect(() => {
    document.documentElement.lang = lang
    document.documentElement.dataset['theme'] = dark ? 'dark' : 'light'
  }, [dark, lang])

  const clearCache = useCallback(() => {
    const app = useApp.getState()
    if (!app.modal && useSimulator.getState().webContentsId !== null) app.openModal('clearCache')
  }, [])

  const toggleDevTools = useCallback(
    (show?: boolean) => {
      const next = show ?? !useApp.getState().settings.showDevTools
      void setSetting('showDevTools', next)
    },
    [setSetting]
  )

  // Commands from the native menu and the MCP server.
  useEffect(() => {
    return on('shell:command', (cmd: ShellCommand) => {
      switch (cmd.type) {
        case 'findInPage':
          requestPageFind(cmd.action)
          break
        case 'quickActions':
          useApp.getState().openQuickActions()
          break
        case 'reload':
          simulatorActions.reload(cmd.ignoreCache)
          break
        case 'startupLink':
          simulatorActions.queueAddress(cmd.link)
          break
        case 'navigate':
          void navigateTo(cmd.url, undefined, cmd.history)
          break
        case 'toggleDevTools':
          toggleDevTools(cmd.show)
          break
        case 'setDevice':
          void simulatorActions.changeDevice(cmd.deviceId, cmd.requestId)
          break
        case 'setAutoFit':
          setAutoFit(cmd.enabled)
          break
        case 'setZoom':
          if (ZOOM_LEVELS.includes(cmd.zoom)) void setSetting('zoom', cmd.zoom)
          break
        case 'clearCache':
          clearCache()
          break
        case 'capture':
          openCapture()
          break
        case 'openPreview': {
          if (!useApp.getState().modal && canPreview(useSimulator.getState()))
            useApp.getState().openModal('preview')
          break
        }
        case 'openSettings':
          useApp.getState().openModal('settings')
          break
        case 'openAbout':
          useApp.getState().openModal('about')
          break
        case 'showUpdateDialog':
          useApp.getState().openModal('update')
          break
        case 'focusUrlBar':
          if (!useApp.getState().modal) setFocusSignal((n) => n + 1)
          break
        case 'bookmark':
          openBookmark(useSimulator.getState().url)
          break
      }
    })
  }, [clearCache, setSetting, toggleDevTools])

  if (!ready) return <Startup failed={startupFailed} retry={initialize} />

  return (
    <div className="main">
      <Toolbar
        focusSignal={focusSignal}
        onClearCache={clearCache}
        onToggleDevTools={() => toggleDevTools()}
      />
      <SettingsRecovery />
      <IdePanel focusUrl={focusUrl} />
      {modal === 'customDevices' && <CustomDevices />}
      {modal === 'toolbar' && <ToolbarEditor />}
      {modal === 'quick' && <QuickActions focusUrl={focusUrl} />}
      <PreviewModal />
      {modal === 'files' && <VirtualFilesModal />}
      {modal === 'permissions' && <SitePermissionsModal />}
      {modal === 'methods' && <MethodCatalogModal />}
      {(modal === 'storage' || modal === 'storagePage') && <WebStorageModal />}
      {modal === 'capture' && <CaptureModal />}
      {modal === 'network' && <NetworkModal />}
      {modal === 'limits' && <NetworkLimitsModal />}
      {modal === 'settings' && <SettingsModal />}
      {modal === 'about' && <AboutModal />}
      {modal === 'update' && <UpdateDialog />}
      {modal === 'consent' && consent && <ConsentModal key={consent.id} />}
      {modal === 'clearHistory' && <ClearHistoryModal />}
      {bookmarkTarget && (
        <BookmarkModal
          key={bookmarkTarget}
          target={bookmarkTarget}
          visible={modal === 'bookmark'}
        />
      )}
      {(modal === 'clearCache' || modal === 'clearCachePage') && <ClearCacheModal />}
    </div>
  )
}
