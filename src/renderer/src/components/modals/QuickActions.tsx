import { openMethods, useMethodCatalog } from '@/jsapi/catalog'
import { accessTargets, contactTarget } from '@/jsapi/method-search'
import { eventTarget, findMethods, sdkTarget } from '@shared/jsapi-catalog'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  shortcutLabel,
  matchesShortcut,
  effectiveShortcuts,
  shortcutPlatform
} from '@shared/shortcuts'
import { canBookmark } from '@shared/addresses'
import { findDeviceProfile } from '@shared/devices'
import { searchDevices } from '@shared/device-search'
import { translate, type I18nKey } from '@shared/i18n'
import { displayUrl } from '@shared/url'
import { isMac } from '@/lib/bridge'
import { revealTab, setAutoFit, useApp, useT } from '@/store/app'
import {
  canPreview,
  canFindInPage,
  requestPageFind,
  canManageSite,
  simulatorActions,
  useSimulator
} from '@/store/simulator'
import { Modal } from '../Modal'
import {
  BackIcon,
  CameraIcon,
  CodeIcon,
  FolderIcon,
  NetworkIcon,
  PhoneIcon,
  PreviewIcon,
  RefreshIcon,
  SearchIcon,
  SiteIcon,
  StarIcon,
  TrashIcon
} from '../icons'
import { openBookmark } from './BookmarkModal'
import { canCapture, openCapture } from './CaptureModal'
import { openPermissions } from './SitePermissionsModal'
import '../../styles/quick-actions.css'

type Tab = ReturnType<typeof useApp.getState>['debugTab']

interface Action {
  id: string
  title: string
  icon: typeof CodeIcon
  run: () => void
  keywords?: string
  shortcut?: string
  detail?: string
  current?: boolean
  disabled?: boolean
  device?: boolean
}

const mod = isMac ? '⌘' : 'Ctrl+'
const shift = isMac ? '⇧⌘' : 'Ctrl+Shift+'

// Search only known actions and preset metadata. Never index the current URL,
// settings, diagnostic history or page-provided text.
function actionList(
  t: ReturnType<typeof useT>,
  focusUrl: () => void,
  showDevices: () => void,
  lookup: string
) {
  const app = useApp.getState()
  const sim = useSimulator.getState()
  const { openModal } = app
  const bindings = effectiveShortcuts(
    app.info!.shortcuts,
    app.settings.shortcutOverrides[shortcutPlatform(app.info!.platform)]
  )
  const hasPage = !!sim.webContentsId && !!sim.url && sim.url !== 'about:blank'
  const panel = (tab: Tab) => ({
    current: app.settings.showDevTools && app.debugTab === tab,
    run: () => void revealTab(tab)
  })
  const item = (
    id: string,
    key: I18nKey,
    icon: Action['icon'],
    keywords: string,
    extra: Omit<Action, 'id' | 'title' | 'icon' | 'keywords'>
  ): Action => ({
    id,
    title: t(key),
    icon,
    keywords: [translate('zh-CN', key), translate('en-US', key), keywords].join(' '),
    ...extra
  })
  return [
    item(
      'jsapi',
      'trace.title',
      CodeIcon,
      'api config requestAuthCode requestAccess 鉴权 调用记录 auth',
      panel('jsapi')
    ),
    item(
      'network',
      'network.title',
      NetworkIcon,
      '请求 瀑布图 限速 断网 离线 弱网 waterfall xhr offline 3g 4g',
      panel('network')
    ),
    item(
      'sockets',
      'socket.title',
      NetworkIcon,
      'ws wss 长连接 实时消息 消息录制 socket messages',
      {
        run: () => useApp.getState().openNetwork('sockets')
      }
    ),
    item(
      'limits',
      'limits.title',
      NetworkIcon,
      '网络 上行 下行 上传 下载 延迟 latency download upload bandwidth',
      {
        disabled: sim.closed || sim.webContentsId === null || !!sim.changingNetwork,
        run: () => openModal('limits')
      }
    ),
    item('console', 'console.title', CodeIcon, 'console errors 错误 控制台', panel('console')),
    item(
      'devtools',
      'quick.devtools',
      SiteIcon,
      'elements sources inspect 元素 源码',
      panel('devtools')
    ),
    item('devices', 'quick.devices', PhoneIcon, '设备 模拟器 手机 平板 preset simulator', {
      run: showDevices,
      detail: '›'
    }),
    item('customDevices', 'custom.title', PhoneIcon, '屏幕尺寸 添加设备 custom resolution DPR', {
      run: () => openModal('customDevices')
    }),
    item(
      'autoFit',
      app.settings.autoFit ? 'toolbar.autoFitStop' : 'toolbar.autoFit',
      PhoneIcon,
      'zoom resize fit to window 缩放 适配 跟随 旋转 平板',
      {
        disabled:
          findDeviceProfile(app.deviceProfiles, app.settings.deviceId).device.platform === 'pc',
        run: () => setAutoFit(!app.settings.autoFit)
      }
    ),
    item('methods', 'methods.title', CodeIcon, '方法目录 接口清单 API bridge catalog sdk', {
      run: () => openMethods(lookup)
    }),
    item('mocks', 'settings.mocks', CodeIcon, '模拟 接口 jsapi', {
      run: () => openModal('settings', 'mocks')
    }),
    item('preview', 'toolbar.preview', PreviewIcon, 'qr code 扫码 二维码 手机 推送', {
      ...(bindings.openPreview[0] ? { shortcut: shortcutLabel(bindings.openPreview[0]) } : {}),
      disabled: !canPreview(sim),
      run: () => openModal('preview')
    }),
    item('capture', 'capture.title', CameraIcon, 'screenshot capture 长图 整页 可见区域', {
      shortcut: isMac ? '⌥⌘S' : 'Ctrl+Alt+S',
      disabled: !canCapture(sim),
      run: openCapture
    }),
    item('permissions', 'permissions.title', SiteIcon, '权限 相机 剪贴板 麦克风', {
      disabled: !canManageSite(sim),
      run: openPermissions
    }),
    item(
      'storage',
      'storage.title',
      FolderIcon,
      'localStorage sessionStorage 网页 本地 会话 数据 键值',
      {
        disabled: !canManageSite(sim),
        run: () => openModal('storage')
      }
    ),
    item('files', 'catalog.title', FolderIcon, 'ttfile 本地 临时 保存', {
      disabled: !canManageSite(sim),
      run: () => openModal('files')
    }),
    item('location', 'settings.location', SiteIcon, 'geolocation gps 位置 经纬度', {
      run: () => openModal('settings', 'debug')
    }),
    item('proxy', 'settings.proxy', NetworkIcon, '网络 服务器', {
      run: () => openModal('settings', 'network')
    }),
    item('mcp', 'settings.mcp', CodeIcon, '端口 port', { run: () => openModal('settings', 'app') }),
    item('toolbar', 'toolbar.customize', SiteIcon, '界面 管理 工具栏 buttons toolbar', {
      run: () => openModal('toolbar')
    }),
    item(
      'shortcuts',
      'settings.tab.shortcuts',
      SiteIcon,
      '快捷键 按键 键盘 热键 组合 keyboard binding hotkey shortcuts',
      {
        run: () => openModal('settings', 'shortcuts')
      }
    ),
    item('settings', 'settings.title', SiteIcon, 'preferences 主题 语言 外观 theme language', {
      shortcut: mod + ',',
      run: () => openModal('settings')
    }),
    item('find', 'find.title', SearchIcon, '网页 页面内查找 文字 搜索 find in page search text', {
      ...(bindings.find[0] ? { shortcut: shortcutLabel(bindings.find[0]) } : {}),
      disabled: !canFindInPage(sim),
      run: () => requestPageFind()
    }),
    item('url', 'menu.focusUrl', SearchIcon, 'url 网址 搜索 历史 history', {
      shortcut: mod + 'L',
      run: focusUrl
    }),
    item('bookmark', 'address.current', StarIcon, 'bookmark 收藏', {
      shortcut: mod + 'D',
      disabled: !canBookmark(displayUrl(sim.url)),
      run: () => openBookmark(sim.url)
    }),
    item('reload', 'menu.reload', RefreshIcon, '刷新', {
      shortcut: mod + 'R',
      disabled: !hasPage,
      run: () => simulatorActions.reload()
    }),
    item('hardReload', 'menu.forceReload', RefreshIcon, '强制刷新 hard reload', {
      shortcut: shift + 'R',
      disabled: !hasPage,
      run: () => simulatorActions.reload(true)
    }),
    item('cache', 'menu.clearCache', TrashIcon, '网站数据 存储 storage', {
      shortcut: shift + 'Delete',
      disabled: !hasPage,
      run: () => openModal('clearCache')
    })
  ]
}

function filterActions(actions: Action[], text: string) {
  const query = text.trim().normalize('NFKC').toLowerCase()
  if (!query) return actions
  const words = query.split(/\s+/)
  return actions
    .filter(
      (item) =>
        matchesShortcut(item.shortcut, query) ||
        words.every((w) => item.keywords?.toLowerCase().includes(w))
    )
    .sort(
      (a, b) =>
        Number(b.title.toLowerCase().startsWith(query)) -
        Number(a.title.toLowerCase().startsWith(query))
    )
}

export function QuickActions({ focusUrl }: { focusUrl: () => void }) {
  const t = useT()
  const [devices, setDevices] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const profiles = useApp((s) => s.deviceProfiles)
  const index = useApp((s) => s.deviceSearch)
  const current = useApp((s) => s.settings.deviceId)
  useApp((s) => s.debugTab)
  useApp((s) => s.settings.showDevTools)
  useApp((s) => s.settings.autoFit)
  useApp((s) => s.settings.shortcutOverrides)
  useSimulator(canCapture)
  useSimulator(canPreview)
  useSimulator(canFindInPage)
  useSimulator(canManageSite)
  useSimulator((s) => s.url)
  const reset = (next: boolean) => {
    setDevices(next)
    setQuery('')
    setActive(0)
    input.current?.focus()
  }
  const { entries } = useMethodCatalog()
  const name = query.trim().toLowerCase()
  const method =
    name &&
    (sdkTarget(entries, query)?.name ??
      eventTarget(entries, query)?.label ??
      entries.find((row) => row.method.toLowerCase() === name)?.method ??
      (contactTarget(entries, name) || accessTargets(entries, name).length
        ? query.trim()
        : undefined) ??
      (/^(tt|h5sdk)\.[a-z]/.test(name) && findMethods(entries, query, () => '').length
        ? query.trim()
        : ''))
  const commands = () => actionList(t, focusUrl, () => reset(true), method || '')
  const rows: Action[] = devices ? [] : filterActions(commands(), query)
  if (!devices && method && !rows.some((action) => action.id === 'methods')) {
    const catalog = commands().find((action) => action.id === 'methods')!
    rows.unshift({ ...catalog, detail: method })
  }
  if (devices || query.trim()) {
    for (const { device: d } of searchDevices(profiles, index, query)) {
      rows.push({
        id: d.id,
        title: d.name,
        device: true,
        icon: PhoneIcon,
        current: current === d.id,
        detail: d.platform === 'pc' ? d.system : d.width + ' × ' + d.height + '  ·  DPR ' + d.dpr,
        run: () => {
          if (d.id !== useApp.getState().settings.deviceId) void simulatorActions.changeDevice(d.id)
        }
      })
    }
  }
  const selected = rows[active]
  useLayoutEffect(() => {
    results.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query, devices])
  function choose(row?: Action) {
    const app = useApp.getState()
    if (app.modal !== 'quick' || !row || row.disabled) return
    // Re-check against the current document before acting on a page request.
    const action = row.device ? row : commands().find((c) => c.id === row.id)
    if (!action || action.disabled) return
    if (action.id !== 'devices') app.openModal(null)
    action.run()
  }
  return (
    <Modal chrome="plain" className="quickPanel" title={t('quick.title')} width={576}>
      <div className="quickField">
        {devices ? (
          <button type="button" aria-label={t('quick.back')} onClick={() => reset(false)}>
            <BackIcon aria-hidden />
            {t('menu.device')}
          </button>
        ) : (
          <SearchIcon aria-hidden />
        )}
        <input
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          ref={input}
          aria-label={t(devices ? 'toolbar.findDevice' : 'quick.title')}
          aria-controls="quick-list"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={selected ? 'quick-' + selected.id : undefined}
          value={query}
          placeholder={t(devices ? 'toolbar.findDevice' : 'quick.find')}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Enter') {
              event.preventDefault()
              if (!event.repeat) choose(selected)
            } else if (event.key === 'Backspace' && devices && !query) {
              event.preventDefault()
              reset(false)
            } else if (rows.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault()
              setActive((active + rows.length + (event.key === 'ArrowUp' ? -1 : 1)) % rows.length)
            }
          }}
        />
        <button
          type="button"
          className="quickClose"
          aria-label={t('common.close')}
          onClick={() => useApp.getState().openModal(null)}
        >
          Esc
        </button>
      </div>
      <div
        id="quick-list"
        ref={results}
        role="listbox"
        aria-label={t(devices ? 'menu.device' : 'quick.title')}
      >
        {rows.map((row, i) => {
          const Icon = row.icon
          return (
            <div
              key={row.id}
              id={'quick-' + row.id}
              role="option"
              aria-selected={active === i}
              aria-disabled={row.disabled}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(row)}
            >
              <Icon aria-hidden />
              <span>{row.title}</span>
              {row.current && <small>{t('quick.current')}</small>}
              <span className="quickMeta">
                {row.disabled ? (
                  t('quick.unavailable')
                ) : row.shortcut ? (
                  <kbd>{row.shortcut}</kbd>
                ) : (
                  row.detail
                )}
              </span>
            </div>
          )
        })}
      </div>
      {!rows.length && (
        <div className="quickEmpty" role="status">
          <strong>{t('quick.noMatch')}</strong>
          {t(devices ? 'quick.tryDevice' : 'quick.try')}
        </div>
      )}
      <div className="quickFooter">
        <span aria-live="polite">
          {selected?.device && !selected.current
            ? t('quick.reload')
            : t(devices ? 'quick.devices' : 'quick.title')}
        </span>
        <kbd>↑</kbd>
        <kbd>↓</kbd>
        {t('quick.pick')}
        <kbd>↵</kbd>
        {t('quick.run')}
      </div>
    </Modal>
  )
}
