import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  localToolbarPlan,
  TOOLBAR_ACTIONS,
  isDebugAction,
  type ToolbarAction,
  type ToolbarPlan
} from '@shared/toolbar'
import { toolbarItems } from './toolbar-items'
import { canCapture, openCapture } from './modals/CaptureModal'
import { networkLimitLabel, networkProfiles } from '@shared/network'
import { invoke } from '@/lib/bridge'
import { shortcutAria, shortcutLabel, shortcutTitle } from '@shared/shortcuts'
import { revealTab, useApp, useT, useShortcuts } from '@/store/app'
import {
  canPreview,
  canFindInPage,
  requestPageFind,
  simulatorActions,
  useSimulator
} from '@/store/simulator'
import iconUrl from '@/assets/icon.png'
import { AccountMenu } from './AccountMenu'
import { Dropdown } from './Dropdown'
import { ChevronDown, MoreIcon, SearchIcon, SiteIcon } from './icons'
import { UrlBar } from './UrlBar'

function useToolbar(limited: boolean) {
  const actions = useApp((s) => s.settings.toolbar)
  const signature = actions.join(',')
  const [snapshot, setSnapshot] = useState<{
    signature: string
    plan: ToolbarPlan
    source: string
  }>()
  const measure = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    let current = true
    const expected = localToolbarPlan(useApp.getState().settings.toolbar)
    void invoke('toolbar:plan')
      .then(({ plan, source }) => {
        if (
          current &&
          JSON.stringify(plan.normal) === JSON.stringify(expected.normal) &&
          JSON.stringify(plan.limited) === JSON.stringify(expected.limited)
        )
          setSnapshot({ signature, plan, source })
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [signature])
  const ready = snapshot?.signature === signature ? snapshot : undefined
  const plan = ready?.plan ?? localToolbarPlan(actions)
  const rows = limited ? plan.limited : plan.normal
  // Measure translated labels independently of the active row. Reading the
  // live buttons alone makes them oscillate near a breakpoint.
  useLayoutEffect(() => {
    const sample = measure.current!
    const bar = sample.parentElement!
    const address = bar.querySelector<HTMLElement>('.addressBar')!
    const input = address.querySelector('input')!
    const fixed = bar.querySelectorAll<HTMLElement>(
      '.toolBar-account,.toolBar-brand,.toolBar-divider'
    )
    const resize = () => {
      const style = getComputedStyle(bar)
      const gap = parseFloat(style.columnGap)
      const occupied = Array.from(fixed).reduce((n, el) => n + el.offsetWidth + gap, 0)
      const budget =
        bar.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight) -
        occupied -
        (address.offsetWidth - input.offsetWidth) -
        160
      const widths = Array.from(sample.children, (el) => el.getBoundingClientRect().width)
      const index = rows.findLastIndex((row) => {
        // Five or more actions always span both groups.
        const buttons = row.reduce((n, key) => n + widths[TOOLBAR_ACTIONS.indexOf(key)]!, 0)
        const chevron = row.includes('network') ? widths.at(-1)! + 2 : 0
        return buttons + chevron + 2 * gap + (row.length - 2) * 2 <= budget
      })
      setWidth(Math.max(0, index))
    }
    resize()
    const observer = new ResizeObserver(resize)
    for (const node of [bar, ...fixed, ...sample.children]) observer.observe(node)
    return () => observer.disconnect()
  }, [rows])
  const visible = rows[width]!
  const overflow = actions.filter((key) => !visible.includes(key))
  const hidden = TOOLBAR_ACTIONS.filter((key) => !visible.includes(key) && !actions.includes(key))
  return { measure, visible, more: [...overflow, ...hidden], source: ready?.source }
}

function NetworkMenu() {
  const t = useT()
  const profile = useSimulator((s) => s.networkProfile)
  const custom = useSimulator((s) => s.networkLimits)
  const last = useSimulator((s) => s.lastLimits)
  const needsReset = useSimulator((s) => s.networkNeedsReset)
  const pending = useSimulator((s) => s.changingNetwork)
  const unavailable = useSimulator((s) => s.webContentsId === null || s.closed)
  const recording = useSimulator((s) => s.recordingSockets)
  const label = t('network.simulate')
  const current = needsReset
    ? t('network.resetNeeded')
    : custom
      ? networkLimitLabel(custom)
      : t(`network.profile.${profile}`)
  return (
    <Dropdown
      className="networkMenu"
      trigger={(open, toggle) => (
        <button
          type="button"
          className="tbtn"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={unavailable || !!pending}
          aria-busy={!!pending}
          title={pending ? t('network.applying') : label}
          aria-label={[label, pending ? t('network.applying') : current].join(' · ')}
          onClick={toggle}
        >
          {pending ? (
            <span className="spinner sm" aria-hidden />
          ) : (
            <ChevronDown className="chevron" aria-hidden />
          )}
        </button>
      )}
    >
      {(close) => (
        <>
          {recording && (
            <button
              type="button"
              role="menuitem"
              className="menu-item socketStop"
              onClick={() => {
                close()
                void invoke('sockets:stop').catch(() =>
                  useApp.getState().showToast(t('socket.stopFailed'))
                )
              }}
            >
              <span className="socketDot" aria-hidden />
              {t('socket.stopNow')}
            </button>
          )}
          <div className="menu-label">{needsReset ? t('network.resetHint') : label}</div>
          {networkProfiles.map((key) => {
            const active = !needsReset && !custom && key === profile
            return (
              <button
                key={key}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`menu-item${active ? ' checked' : ''}`}
                data-profile={key}
                disabled={unavailable || !!pending}
                onClick={() => {
                  close()
                  if (!active) void simulatorActions.setNetworkProfile(key)
                }}
              >
                <span>
                  {t(`network.profile.${key}`)}
                  <small>
                    {key === 'offline' ? t('network.disconnect') : t(`network.detail.${key}`)}
                  </small>
                </span>
              </button>
            )
          })}
          {last && !custom && !needsReset && (
            <button
              type="button"
              className="menu-item lastLimits"
              role="menuitem"
              onClick={() => {
                close()
                void simulatorActions.setNetworkProfile(last)
              }}
            >
              <span>
                {t('limits.last')}
                <small>{networkLimitLabel(last)}</small>
              </span>
            </button>
          )}
          <button
            type="button"
            className={'menu-item editLimits' + (custom ? ' checked' : '')}
            role="menuitem"
            aria-haspopup="dialog"
            onClick={() => {
              close()
              useApp.getState().openModal('limits')
            }}
          >
            <span>
              {t(custom ? 'limits.edit' : 'limits.title')}…
              {custom && <small>{networkLimitLabel(custom)}</small>}
            </span>
          </button>
        </>
      )}
    </Dropdown>
  )
}

interface ToolbarProps {
  onClearCache: () => void
  onToggleDevTools: () => void
  focusSignal: number
}

/** Window command bar: address and actions. Device and zoom live on the simulator bar. */
export function Toolbar({ onClearCache, onToggleDevTools, focusSignal }: ToolbarProps) {
  const findable = useSimulator(canFindInPage)
  const keys = useShortcuts()
  const t = useT()
  const showDevTools = useApp((s) => s.settings.showDevTools)
  const tab = useApp((s) => s.debugTab)
  const available = useSimulator(canCapture)
  const checkingUpdate = useApp((s) => s.update.status === 'checking')
  const openModal = useApp((s) => s.openModal)
  const previewReady = useSimulator(canPreview)
  const hasUrl = useSimulator((s) => !!s.url && s.url !== 'about:blank')
  const network = useSimulator((s) => s.networkProfile)
  const custom = useSimulator((s) => s.networkLimits)
  const needsReset = useSimulator((s) => s.networkNeedsReset)
  const recording = useSimulator((s) => s.recordingSockets)
  const networkTitle = needsReset
    ? t('network.resetHint')
    : custom
      ? t('network.title') + ' · ' + networkLimitLabel(custom)
      : network === 'normal'
        ? t('network.title')
        : t('network.title') + ' · ' + t(`network.profile.${network}` as const)
  const env = useApp((s) => s.settings.env)

  const { measure, visible, more, source } = useToolbar(
    recording || needsReset || !!custom || network !== 'normal'
  )
  const customize = () => openModal('toolbar')
  const run: Record<ToolbarAction, () => void> = {
    debugger: onToggleDevTools,
    network: () => useApp.getState().openNetwork(recording ? 'sockets' : undefined),
    jsapi: () => void revealTab('jsapi'),
    console: () => void revealTab('console'),
    preview: () => openModal('preview'),
    cache: onClearCache,
    capture: openCapture,
    mocks: () => openModal('settings', 'mocks')
  }
  const labelFor = (id: ToolbarAction) => {
    const [key] = toolbarItems[id]
    const label =
      id !== 'network'
        ? t(key)
        : needsReset
          ? t('network.resetNeeded')
          : custom
            ? t('limits.active')
            : network === 'normal'
              ? t(key)
              : t(`network.profile.${network}` as const)
    return label
  }
  const action = (id: ToolbarAction, close?: () => void) => {
    const [key, Icon] = toolbarItems[id]
    const title =
      id === 'network'
        ? networkTitle + (recording ? ' · ' + t('socket.active') : '')
        : id === 'preview'
          ? shortcutTitle(t(key), keys.openPreview)
          : t(key)
    const selected = showDevTools && (id === 'debugger' || id === tab)
    const disabled =
      id === 'capture' ? !available : id === 'preview' ? !previewReady : id === 'cache' && !hasUrl
    return (
      <Fragment key={id}>
        <button
          className={close ? 'menu-item' : 'tbtn' + (selected ? ' selected' : '')}
          type="button"
          role={close ? 'menuitem' : undefined}
          data-tool={id}
          data-network={
            id === 'network' ? (needsReset ? 'error' : custom ? 'custom' : network) : undefined
          }
          aria-label={id === 'network' ? title : undefined}
          aria-pressed={id === 'debugger' ? showDevTools : undefined}
          aria-controls={id === 'network' && showDevTools ? 'panel-network' : undefined}
          aria-haspopup={id === 'network' && !showDevTools ? 'dialog' : undefined}
          aria-keyshortcuts={id === 'preview' ? shortcutAria(keys.openPreview) : undefined}
          title={title}
          disabled={disabled}
          onClick={() => {
            close?.()
            run[id]()
          }}
        >
          <Icon aria-hidden />
          {labelFor(id)}
          {id === 'network' && recording && <span className="socketDot" aria-hidden />}
        </button>
        {!close && id === 'network' && <NetworkMenu />}
      </Fragment>
    )
  }
  const group = (left: boolean) => {
    const items = visible.filter((id) => isDebugAction(id) === left)
    return (
      items.length > 0 && (
        <div className="toolBar-group toolBar-actions">{items.map((id) => action(id))}</div>
      )
    )
  }
  const checkForUpdates = () => {
    openModal('update')
    void invoke('update:check')
  }

  return (
    <header
      className="toolPanel"
      aria-label={t('toolbar.webMode')}
      data-toolbar-source={source}
      onContextMenu={(event) => {
        if (
          !(event.target instanceof Element) ||
          event.target.closest('.urlbox, .menu, .history, input')
        )
          return
        event.preventDefault()
        customize()
      }}
    >
      <div className="toolBar-content">
        <div className="toolBar-actions toolbarMeasure" aria-hidden inert ref={measure}>
          {TOOLBAR_ACTIONS.map((id) => (
            <span key={id} className="tbtn" aria-pressed={id === 'debugger' && showDevTools}>
              {labelFor(id)}
            </span>
          ))}
          <span className="networkMenu">
            <span className="tbtn" />
          </span>
        </div>
        <div className="toolBar-brand">
          <img src={iconUrl} alt="" draggable={false} />
          <div>
            <strong>Larto</strong>
            <span>{t(`settings.env.${env}`)}</span>
          </div>
        </div>
        <span className="toolBar-divider" aria-hidden />
        {group(true)}
        <UrlBar focusSignal={focusSignal} />
        {group(false)}
        <span className="toolBar-divider" aria-hidden />
        <div className="toolBar-group toolBar-account">
          <button
            type="button"
            className="tbtn icon quickTrigger"
            aria-haspopup="dialog"
            aria-label={t('quick.title')}
            aria-keyshortcuts={shortcutAria(keys.quickActions)}
            title={shortcutTitle(t('quick.title'), keys.quickActions)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => useApp.getState().openQuickActions()}
          >
            <SearchIcon aria-hidden />
          </button>
          <button type="button" className="tbtn text" onClick={() => openModal('settings')}>
            {t('settings.title')}
          </button>
          <Dropdown
            className="toolbarMore"
            align="right"
            trigger={(open, toggle) => (
              <button
                type="button"
                className="tbtn icon"
                onClick={toggle}
                title={t('simulator.more')}
                aria-label={t('simulator.more')}
                aria-haspopup="menu"
                aria-expanded={open}
              >
                {checkingUpdate ? (
                  <span className="spinner sm" aria-hidden />
                ) : (
                  <MoreIcon aria-hidden />
                )}
              </button>
            )}
          >
            {(close) => (
              <>
                {more.map((id) => action(id, close))}
                {more.length > 0 && <div className="menu-sep" />}
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  data-page-find
                  disabled={!findable}
                  aria-keyshortcuts={shortcutAria(keys.find)}
                  onClick={() => {
                    close()
                    requestPageFind()
                  }}
                >
                  <SearchIcon aria-hidden />
                  {t('find.title')}
                  {keys.find[0] && <span className="findHint">{shortcutLabel(keys.find[0])}</span>}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  data-customize
                  onClick={() => {
                    close()
                    customize()
                  }}
                >
                  <SiteIcon aria-hidden />
                  {t('toolbar.customize')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  disabled={checkingUpdate}
                  aria-busy={checkingUpdate}
                  onClick={() => {
                    close()
                    checkForUpdates()
                  }}
                >
                  {t('toolbar.checkUpdate')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    close()
                    openModal('about')
                  }}
                >
                  {t('menu.about')}
                </button>
              </>
            )}
          </Dropdown>
          <AccountMenu />
        </div>
      </div>
    </header>
  )
}
