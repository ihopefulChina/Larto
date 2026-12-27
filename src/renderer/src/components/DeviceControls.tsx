import { VibrationBadge } from './VibrationFeedback'
import { BacklightControl } from '@/components/BacklightControl'
import { useBacklight } from '@/jsapi/backlight'
import { AccelerometerControl } from '@/components/AccelerometerControl'
import { CompassControl } from '@/components/CompassControl'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { searchDevices } from '@shared/device-search'
import { ZOOM_LEVELS, deviceMenuGroup, findDeviceProfile } from '@shared/devices'
import { setAutoFit, useApp, useT } from '@/store/app'
import { simulatorActions, useSimulator, toggleScan } from '@/store/simulator'
import { Dropdown } from './Dropdown'
import type { SimulatorSystemInfo } from '@shared/jsapi'
import { invoke } from '@/lib/bridge'
import {
  ScanIcon,
  BackgroundIcon,
  CameraIcon,
  ChevronDown,
  RefreshIcon,
  RotateDeviceIcon,
  SiteIcon
} from './icons'
import { canCapture, openCapture } from './modals/CaptureModal'

const family = { iphone: 'iPhone', android: 'Android', ipad: 'iPad', pc: 'PC' }

function DevicePicker({ onClose }: { onClose: () => void }) {
  const t = useT()
  const profiles = useApp((s) => s.deviceProfiles)
  const active = useApp((s) => s.settings.deviceId)
  const [query, setQuery] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const index = useApp((s) => s.deviceSearch)
  const matches = searchDevices(profiles, index, query)
  const section = (d: (typeof profiles)[number]['device']) =>
    d.baseId ? t('custom.title') : family[deviceMenuGroup(d)]
  useLayoutEffect(() => {
    const menu = list.current
    if (!menu) return
    if (query) menu.scrollTop = 0
    else menu.querySelector('[aria-checked=true]')?.scrollIntoView({ block: 'nearest' })
  }, [query])

  const pick = (id: string) => {
    onClose()
    if (id !== active) void simulatorActions.changeDevice(id)
  }
  return (
    <>
      <input
        type="search"
        autoFocus
        spellCheck={false}
        autoComplete="off"
        aria-label={t('toolbar.findDevice')}
        placeholder={t('toolbar.findDevice')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          if (e.key === 'Enter' && matches.length === 1) {
            e.preventDefault()
            pick(matches[0]!.device.id)
          }
        }}
      />
      <div ref={list} role="menu" aria-label={t('menu.device')}>
        {matches.map(({ device: d }, i) => {
          const prev = matches[i - 1]?.device
          const group = section(d)
          return (
            <div role="none" key={d.id}>
              {(!prev || section(prev) !== group) && (
                <div className="menu-label" aria-hidden>
                  {group}
                </div>
              )}
              <button
                type="button"
                role="menuitemradio"
                data-device={d.id}
                className={`menu-item ${d.id === active ? 'checked' : ''}`}
                aria-checked={d.id === active}
                onClick={() => pick(d.id)}
              >
                <span>
                  <span className="deviceLabel" title={d.name}>
                    {d.name}
                  </span>
                  {(query.trim() || d.baseId) && d.platform !== 'pc' && (
                    <small>
                      {d.system} · DPR {d.dpr}
                    </small>
                  )}
                </span>
                <span className="dim">
                  {d.platform === 'pc'
                    ? d.id === 'pc-mac'
                      ? 'macOS'
                      : 'Windows'
                    : d.width + '×' + d.height}
                </span>
              </button>
            </div>
          )
        })}
      </div>
      {!matches.length && (
        <div className="history-empty" role="status">
          {t('toolbar.noDevice')}
        </div>
      )}
      <button
        type="button"
        className="customEntry"
        onClick={() => {
          onClose()
          useApp.getState().openModal('customDevices')
        }}
      >
        <SiteIcon aria-hidden />
        {t('custom.title')}
      </button>
    </>
  )
}

/** Read the same applied snapshot the main process serves to H5, before page rules. */
function DeviceInfo() {
  const env = useApp((s) => s.settings.env)
  const t = useT()
  const [info, setInfo] = useState<SimulatorSystemInfo | null>()
  const [revision, refresh] = useState(0)
  const [copied, setCopied] = useState<'done' | 'failed'>()
  useEffect(() => {
    let active = true
    setCopied(undefined)
    void invoke('devices:systemInfo').then(
      (next) => {
        if (active) setInfo(next)
      },
      () => {
        if (active) setInfo(null)
      }
    )
    return () => {
      active = false
    }
  }, [revision, t, env])
  if (!info)
    return (
      <>
        <BacklightControl />
        <div className="history-empty" role="status">
          {info === null ? (
            <>
              {t('device.unavailable')}{' '}
              <button className="btn" onClick={() => refresh(revision + 1)}>
                {t('simulator.retry')}
              </button>
            </>
          ) : (
            t('toolbar.loading')
          )}
        </div>
      </>
    )
  const { screenWidth: w, screenHeight: h, safeArea, windowWidth, windowHeight } = info
  const bottom = safeArea ? h - safeArea.bottom : 0
  const scale = Math.min(83 / w, 132 / h)
  const copy = async () => {
    try {
      await invoke('app:copyText', JSON.stringify(info, null, 2))
      setCopied('done')
    } catch {
      setCopied('failed')
    }
  }
  return (
    <>
      <div className="systemTitle">
        <div>
          <strong>{info.model}</strong>
          <div>
            {info.system} · {info.language.replace('_', '-')}
          </div>
        </div>
        <button
          type="button"
          className="tbtn"
          title={t('toolbar.refresh')}
          aria-label={t('toolbar.refresh')}
          onClick={() => refresh(revision + 1)}
        >
          <RefreshIcon aria-hidden />
        </button>
      </div>
      <CompassControl />
      <AccelerometerControl />
      <BacklightControl />
      <div className="systemSummary">
        <div
          className="deviceDiagram"
          aria-hidden
          style={{
            width: w * scale,
            height: h * scale,
            borderRadius: safeArea && w < 768 ? 9 : 4
          }}
        >
          <div
            style={{
              top: (h - windowHeight) * scale,
              bottom: bottom * scale,
              insetInline: (safeArea?.left ?? 0) * scale
            }}
          />
        </div>
        <dl>
          <dt>{t('device.screen')}</dt>
          <dd>
            {w} × {h}
          </dd>
          <dt className="viewSize">{t('device.viewport')}</dt>
          <dd className="viewSize">
            {windowWidth} × {windowHeight}
          </dd>
          <dt>DPR</dt>
          <dd>{info.pixelRatio}</dd>
          {info.statusBarHeight !== undefined && (
            <>
              <dt>{t('device.status')}</dt>
              <dd>{info.statusBarHeight} px</dd>
            </>
          )}
          {safeArea && (
            <>
              <dt>{t('device.bottom')}</dt>
              <dd>{bottom} px</dd>
            </>
          )}
          {!!safeArea?.left && (
            <>
              <dt>{t('device.sides')}</dt>
              <dd>{safeArea.left} px</dd>
            </>
          )}
          <dt>{t('device.client')}</dt>
          <dd>
            {info.appName} {info.version}
          </dd>
        </dl>
      </div>
      <p>{t('device.note')}</p>
      <div className="systemActions">
        <span role="status">
          {copied && t(copied === 'done' ? 'preview.copied' : 'preview.copyFailed')}
        </span>
        <button type="button" className="btn" onClick={() => void copy()}>
          {t('device.copy')}
        </button>
      </div>
    </>
  )
}

/** Preset and visual scale, local to the simulator column. */
export function DeviceControls({ onFit, zoom }: { onFit: () => void; zoom: number }) {
  const light = useBacklight((s) => s.enabled)
  const t = useT()
  const settings = useApp((s) => s.settings)
  const setSetting = useApp((s) => s.setSetting)
  const profiles = useApp((s) => s.deviceProfiles)
  const { device } = findDeviceProfile(profiles, settings.deviceId)
  const display = useSimulator((s) => (s.display?.deviceId === device.id ? s.display : null))
  const screen = display ?? device
  const scan = useSimulator((s) => s.scanEnabled)
  const scanTitle = t(scan ? 'scan.disable' : 'scan.enable')
  const rotateTitle = display?.locked
    ? t(display.landscape ? 'device.lockedLandscape' : 'device.lockedPortrait') +
      ' · ' +
      t(`trace.page.${display.source === 'system' ? 'default' : display.source}` as const) +
      ' · ' +
      display.angle +
      '°'
    : t(display?.landscape ? 'device.toPortrait' : 'device.toLandscape')
  const rotate = () => {
    const id = useSimulator.getState().webContentsId
    if (id === null) return
    if (display?.locked) {
      useApp.getState().showToast(rotateTitle)
      return
    }
    void invoke('guest:orientation', id, { kind: 'rotate', deviceId: device.id }).catch(() =>
      useApp.getState().showToast(t('toolbar.deviceFailed'))
    )
  }
  const automatic = settings.autoFit && device.platform !== 'pc'
  const visibility = useSimulator((s) => s.visibility)
  const toggle = useRef<HTMLButtonElement>(null)
  const previousHidden = useRef<string | null>(null)
  useLayoutEffect(() => {
    // The focused 'Return' button disappears after the preload acknowledges
    // this document. Leave focus alone if the user moved to the inspector.
    if (
      visibility &&
      !visibility.hidden &&
      previousHidden.current === visibility.documentId &&
      document.activeElement === document.body
    )
      toggle.current?.focus({ preventScroll: true })
    previousHidden.current = visibility?.hidden ? visibility.documentId : null
  }, [visibility])
  const unavailable = useSimulator((s) => !s.webContentsId || s.closed || s.url === 'about:blank')
  const captureEnabled = useSimulator(canCapture)
  const visibilityTitle = t(visibility?.hidden ? 'simulator.foreground' : 'simulator.background')

  return (
    <div className="simulatorChrome">
      <Dropdown
        className="wide devicePicker"
        dialogLabel={t('menu.device')}
        trigger={(open, toggle) => (
          <button
            type="button"
            className="tbtn"
            onClick={toggle}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={`${t('menu.device')}: ${device.name}`}
          >
            <span className="deviceName" title={device.name}>
              {device.name}
            </span>{' '}
            <ChevronDown aria-hidden className="chevron" />
          </button>
        )}
      >
        {(close) => <DevicePicker onClose={close} />}
      </Dropdown>
      <Dropdown
        key={[device.id, screen.width, screen.height, device.dpr, device.baseId].join('-')}
        className="systemPanel"
        dialogLabel={t('device.info')}
        trigger={(open, toggle) => (
          <button
            type="button"
            className="tbtn deviceMetrics"
            data-light={light ? true : undefined}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={toggle}
            title={t('device.info')}
            aria-label={t('device.info')}
          >
            {device.platform === 'pc' ? (
              <>
                <span className="pcInfoText">{t('device.info')}</span>
                <svg className="pcInfoIcon" viewBox="0 0 20 20" aria-hidden>
                  <circle
                    cx="10"
                    cy="10"
                    r="8"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    fill="none"
                  />
                  <path d="M9 9h2v6H9z" />
                  <circle cx="10" cy="6" r="1.15" />
                </svg>
              </>
            ) : (
              <>
                {screen.width} × {screen.height}
              </>
            )}{' '}
            <span className="deviceDpr">DPR {device.dpr}</span>
            {device.platform !== 'pc' && <VibrationBadge />}
            <ChevronDown aria-hidden className="chevron" />
          </button>
        )}
      >
        {() => <DeviceInfo />}
      </Dropdown>
      {device.platform !== 'pc' && (
        <button
          type="button"
          className="tbtn rotateDevice"
          aria-label={rotateTitle}
          aria-disabled={!!display?.locked}
          title={rotateTitle}
          data-landscape={!!display?.landscape}
          onClick={rotate}
        >
          <RotateDeviceIcon locked={!!display?.locked} aria-hidden />
        </button>
      )}
      <button
        ref={toggle}
        type="button"
        className="tbtn toggleBackground"
        title={visibilityTitle}
        aria-label={visibilityTitle}
        aria-pressed={!!visibility?.hidden}
        disabled={!visibility || visibility.pending || unavailable}
        onClick={simulatorActions.toggleVisibility}
      >
        <BackgroundIcon aria-hidden />
      </button>
      <button
        type="button"
        className="tbtn scanToggle"
        aria-pressed={scan}
        aria-label={scanTitle}
        title={scanTitle}
        onClick={toggleScan}
      >
        <ScanIcon aria-hidden />
      </button>
      <button
        type="button"
        className="tbtn capturePage"
        title={t('capture.title')}
        aria-label={t('capture.title')}
        aria-haspopup="dialog"
        disabled={!captureEnabled}
        onClick={openCapture}
      >
        <CameraIcon aria-hidden />
      </button>
      {device.platform !== 'pc' && (
        <button
          type="button"
          className="tbtn fitToggle"
          aria-label={t('toolbar.autoFit')}
          aria-pressed={automatic}
          title={t(automatic ? 'toolbar.autoFitStop' : 'toolbar.autoFitHint')}
          onClick={() => setAutoFit(!automatic)}
        >
          <svg viewBox="0 0 16 16" aria-hidden>
            <path
              d="M6 2H2v4m8-4h4v4M2 10v4h4m8-4v4h-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </svg>
        </button>
      )}
      <Dropdown
        className="zoomMenu"
        align="right"
        trigger={(open, toggle) => (
          <button
            type="button"
            className="tbtn"
            onClick={toggle}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`${t(automatic ? 'toolbar.autoFit' : 'menu.zoom')}: ${zoom}%`}
            data-auto={automatic || undefined}
            title={
              automatic
                ? t('toolbar.autoFitHint')
                : zoom < 50
                  ? t('toolbar.fitTemporary')
                  : t('menu.zoom')
            }
          >
            {zoom}% <ChevronDown aria-hidden className="chevron" />
          </button>
        )}
      >
        {(close) => (
          <>
            {device.platform !== 'pc' && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className={`menu-item ${!automatic && zoom < 50 ? 'checked' : ''}`}
                  onClick={() => {
                    close()
                    onFit()
                  }}
                >
                  {t('toolbar.fitDevice')}
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={automatic}
                  className={
                    automatic ? 'menu-item autoFitOption checked' : 'menu-item autoFitOption'
                  }
                  onClick={() => {
                    close()
                    setAutoFit(!automatic)
                  }}
                >
                  <span>
                    {t('toolbar.autoFit')}
                    <small>{t('toolbar.autoFitHint')}</small>
                  </span>
                </button>
                <div className="menu-sep" role="separator" />
              </>
            )}
            {ZOOM_LEVELS.map((z) => (
              <button
                key={z}
                data-zoom={z}
                type="button"
                role="menuitemradio"
                className={`menu-item ${!automatic && z === zoom ? 'checked' : ''}`}
                aria-checked={!automatic && z === zoom}
                onClick={() => {
                  close()
                  void setSetting('zoom', z)
                }}
              >
                {z}%
              </button>
            ))}
          </>
        )}
      </Dropdown>
    </div>
  )
}
