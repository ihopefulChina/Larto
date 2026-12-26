import { resizeKeys } from '@/lib/shortcut-focus'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { defaultColumnWidth, fitMobileLayout } from '@shared/auto-fit'
import { findDeviceProfile } from '@shared/devices'
import { clampSimulatorColumnWidth, SIMULATOR_COLUMN_MIN_W } from '@shared/ide-split'
import { invoke, on } from '@/lib/bridge'
import { blocksWorkspace, useApp, useT } from '@/store/app'
import { useSimulator } from '@/store/simulator'
import { DevToolsPane } from './DevToolsPane'
import { Simulator } from './Simulator'

export function IdePanel({ focusUrl }: { focusUrl: () => void }) {
  const t = useT()
  const showDevTools = useApp((s) => s.settings.showDevTools)
  const deviceId = useApp((s) => s.settings.deviceId)
  const zoom = useApp((s) => s.settings.zoom)
  const autoFit = useApp((s) => s.settings.autoFit)
  const steps = useApp((s) => s.fitSteps)
  const savedWidth = useApp((s) => s.settings.simulatorColumnWidth)
  const sashCovered = useApp((s) => blocksWorkspace(s) || s.sashCovers > 0)
  const setSetting = useApp((s) => s.setSetting)

  const panelRef = useRef<HTMLDivElement>(null)
  const lastDeviceId = useRef(deviceId)
  const lastLayoutKey = useRef('')

  const [panelWidth, setPanelWidth] = useState(0)
  const [canvasHeight, setCanvasHeight] = useState(0)
  const [draftWidth, setDraftWidth] = useState<number | null>(null)
  // Native pointer IPC and keyboard input can arrive before the next render.
  // Read the most recent drag state even when the last frame shows the opposite.
  const draggingRef = useRef(false)

  const device = useApp((s) => findDeviceProfile(s.deviceProfiles, s.settings.deviceId).device)
  const screen = useSimulator((s) => (s.display?.deviceId === deviceId ? s.display : device))
  const requestedWidth = draftWidth ?? savedWidth
  const fitted =
    autoFit && device.platform !== 'pc'
      ? fitMobileLayout(steps, screen, {
          panelWidth,
          canvasHeight,
          docked: showDevTools,
          requestedWidth
        })
      : null
  const desired =
    requestedWidth ??
    defaultColumnWidth(steps, { platform: device.platform, width: screen.width }, zoom)
  const columnWidth =
    fitted?.columnWidth ??
    (panelWidth > 0 ? clampSimulatorColumnWidth(desired, panelWidth) : desired)
  const liveZoom = fitted?.zoom

  useLayoutEffect(() => {
    const el = panelRef.current
    if (!el) return
    const report = () => {
      const r = el.getBoundingClientRect()
      if (r.width > 0) setPanelWidth(r.width)
      if (autoFit) {
        // Ignore scrollbars left behind by the old scale. Neither this height
        // nor the panel width depends on the chosen phone size.
        const canvas = el.querySelector<HTMLElement>('.simulatorContent')
        if (canvas) {
          const style = getComputedStyle(canvas)
          setCanvasHeight(
            Math.floor(
              canvas.getBoundingClientRect().height -
                parseFloat(style.paddingTop) -
                parseFloat(style.paddingBottom)
            )
          )
        }
      }
      const next = {
        enabled: showDevTools,
        panelLeft: r.left,
        panelWidth: r.width,
        panelTop: r.top,
        panelBottom: r.bottom,
        columnWidth,
        ...(liveZoom !== undefined ? { fit: { deviceId, zoom: liveZoom } } : {}),
        covered: sashCovered
      }
      // Editing a saved device can preserve its id and scale while invalidating liveZoom.
      const key = JSON.stringify([next, liveZoom !== undefined && device.baseId ? device : null])
      if (key === lastLayoutKey.current) return
      lastLayoutKey.current = key
      void invoke('split:setLayout', next)
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    window.addEventListener('resize', report)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [showDevTools, columnWidth, sashCovered, autoFit, liveZoom, deviceId, device])

  useEffect(() => {
    return on('split:changed', ({ width, dragging, failed }) => {
      if (failed) useApp.getState().showToast(t('toolbar.splitFailed'))
      draggingRef.current = dragging
      document.body.classList.toggle('ide-resizing', dragging)
      if (dragging && width > 0) setDraftWidth(width)
      else if (!dragging) setDraftWidth(null)
    })
  }, [t])

  useEffect(
    () => () => {
      document.body.classList.remove('ide-resizing')
    },
    []
  )

  const saveWidth = (width: number | null) => {
    setDraftWidth(width)
    void setSetting('simulatorColumnWidth', width)
      .catch(() => useApp.getState().showToast(t('toolbar.splitFailed')))
      .finally(() => setDraftWidth((draft) => (draft === width ? null : draft)))
  }

  useEffect(() => {
    if (lastDeviceId.current === deviceId) return
    lastDeviceId.current = deviceId
    if (
      !(autoFit && device.platform !== 'pc') &&
      useApp.getState().settings.simulatorColumnWidth !== null
    ) {
      void setSetting('simulatorColumnWidth', null).catch(() =>
        useApp.getState().showToast(t('toolbar.splitFailed'))
      )
    }
    setDraftWidth(null)
  }, [deviceId, setSetting, autoFit, device.platform, t])

  return (
    <div className="idePanel" ref={panelRef}>
      <Simulator
        focusUrl={focusUrl}
        zoom={liveZoom ?? zoom}
        {...(showDevTools ? { columnWidth } : {})}
      />
      {showDevTools && (
        <>
          <div
            className="resizer"
            ref={resizeKeys}
            role="separator"
            aria-orientation="vertical"
            aria-label={t('toolbar.splitResize')}
            aria-controls="simulator-column"
            aria-description={t('toolbar.splitHint')}
            title={t('toolbar.splitHint')}
            aria-valuemin={SIMULATOR_COLUMN_MIN_W}
            aria-valuemax={clampSimulatorColumnWidth(panelWidth, panelWidth)}
            aria-valuenow={columnWidth}
            tabIndex={0}
            onPointerDown={(event) => {
              if (event.button !== 0 || event.buttons !== 1) return
              event.preventDefault()
              void invoke('split:pointer', { type: 'down' })
            }}
            onPointerUp={(event) => {
              if (event.button === 0) void invoke('split:pointer', { type: 'up' })
            }}
            onPointerCancel={() => void invoke('split:pointer', { type: 'cancel' })}
            onDoubleClick={(event) => {
              if (event.button === 0) saveWidth(null)
            }}
            onKeyDown={(event) => {
              if (event.ctrlKey || event.metaKey || draggingRef.current || sashCovered) return
              const step = event.altKey ? 1 : event.shiftKey ? 50 : 10
              const panel = panelRef.current?.getBoundingClientRect().width ?? panelWidth
              let target: number
              switch (event.key) {
                case 'Enter':
                  event.preventDefault()
                  saveWidth(null)
                  return
                case 'Home':
                  target = SIMULATOR_COLUMN_MIN_W
                  break
                case 'End':
                  target = panel
                  break
                case 'ArrowLeft':
                  target = columnWidth - step
                  break
                case 'ArrowRight':
                  target = columnWidth + step
                  break
                default:
                  return
              }
              event.preventDefault()
              const next = clampSimulatorColumnWidth(target, panel)
              if (next !== columnWidth) saveWidth(next)
            }}
          />
          <DevToolsPane />
        </>
      )}
    </div>
  )
}
