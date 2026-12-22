# 架构

Electron 44 · electron-vite 5 · React 19 · TypeScript 5.9（strict）· zustand · zod（仅主进程）· `@modelcontextprotocol/sdk` · electron-updater · electron-builder。

## 1. 进程与模块

```
               MCP 客户端或 larto-mcp stdio 桥
                           ↕ 127.0.0.1:17331（默认）
┌────────────────── larto-sidecar --mcp (Rust) ────────────────────┐
│ mcp.rs       Streamable HTTP、/health、工具目录和请求分发         │
│ mcp/host.rs  为并发请求分配独立 ID，关联主进程回包                │
└──────────────────────────────────────────────────────────────────┘
                           ↕ 私有 stdin/stdout JSON-RPC
┌──────────────────────── main (Node, ESM) ────────────────────────┐
│ index.ts      启动、单实例、--smoke-test、装配下列模块            │
│ window.ts     BrowserWindow、窗口边界持久化、will-attach-webview 加固 │
│ window-sizes.ts   窗口内容尺寸表校验、同步查询及本地回退             │
│ menu.ts       原生菜单（应用/编辑/视图/帮助）→ shell:command 事件   │
│ theme.ts      nativeTheme 三态                                      │
│ store.ts + settings-schema.ts  原子 JSON 设置 + zod 校验            │
│ guest.ts      H5 guest WebContents：附着、加固、CDP 仿真、console、清缓存 │
│ devtools-dock.ts  WebContentsView 承载 DevTools 前端并叠加到窗口    │
│ account.ts    passport 扫码登录子窗口、会话状态与租户切换          │
│ account-storage.ts  safeStorage、账号文件 RPC 与 TypeScript 回退    │
│ openapi.ts    JSAPI 签名校验、requestAuthCode、requestAccess(+confirm)、PC 预览推送 │
│ consent.ts    requestAccess 授权确认：主进程等待 shell 弹窗的决定    │
│ jsapi-backend.ts  `main` 类 JSAPI（剪贴板/网关 IP/定位/鉴权）       │
│ preview.ts    网卡选择、预览链接校验和回退、二维码绘制、PC 推送      │
│ updater.ts    electron-updater（GitHub Releases）状态机             │
│ proxy.ts      default/guest/login/updater Session 的统一代理策略    │
│ permissions.ts guest 按来源授权策略（敏感能力询问、未知能力拒绝）   │
│ security.ts   Chromium 沙箱安全门（拒绝参数、实际开关与环境变量）   │
│ mcp.ts / mcp-sidecar.ts  MCP 生命周期、工具执行与 HTTP 回退       │
│ ipc.ts        ipcMain.handle 注册，全部按 shared/ipc.ts 类型        │
│ logger.ts / http.ts  文件日志 / Electron Session fetch JSON 封装    │
└──────────────────────────────────────────────────────────────────┘
          ▲ ipcRenderer.invoke / webContents.send（白名单）
┌──────── preload/shell.ts (CJS, sandbox) ────────┐
│ contextBridge.exposeInMainWorld('larto', {invoke,on}) │
└─────────────────────────────────────────────────┘
          ▲
┌──────────────────── renderer (React) ───────────────────┐
│ App.tsx  → Toolbar(AccountMenu) / Simulator(UrlBar) / DevToolsPane / modals │
│ store/app.ts        设置、主题、账号、更新、MCP 状态、当前 modal          │
│ store/simulator.ts  webview 引用、URL/标题/加载态、导航栏、JSAPI 覆盖层状态 │
│ jsapi/host.ts       监听 <webview> ipc-message，路由 main/shell/mock，记日志 │
│ components/Simulator.tsx  <webview partition={info.guestPartition} preload=guest> │
└─────────────────────────────────────────────────────────┘
          ▲ ipcRenderer.sendToHost / webview.send（channel larto:jsapi）
┌──────── preload/guest.ts (CJS, sandbox, contextIsolation) ────────┐
│ 在主世界注入 WebViewJavascriptBridge / __LarkPCSDK__ / LkWebViewJavascriptBridge │
└──────────────────────────────────────────────────────────────────┘
          ▲
        H5 页面（飞书 JSSDK 通过 UA `Lark/x.y.z` 识别为容器内）
```

## 2. 关键数据流

### 2.1 加载 URL

模拟器顶部 UrlBar 回车 → `normalizeUrl()`（`shared/url.ts`）→ `UrlBar.navigateTo()` → `simulatorActions.loadUrl()` + `settings:pushHistory`（最多 10 条，最近优先）→ `did-navigate` 更新 `lastUrl`。无效 URL 会在 shell 中提示且不会写入历史；两个环境在 `ENV_ENDPOINTS` 声明的官方默认页不会写入地址栏（`displayUrl`）。

### 2.2 机型切换

主进程启动时向普通 Rust sidecar 请求一次 `devices.profiles`，得到有序的 28 组机型参数、默认网页视口和中英文 UA。主进程逐项比对 TypeScript 目录，整份通过才使用。禁用、缺少、超时、不支持或任一字段不一致时，本次启动使用完整的本地目录。已选定的快照独立于后续进程状态。原生菜单、`GuestManager`、`devices:list` 和 MCP `list_devices` 共用此快照，公开列表的字段保持不变。shell 在初始化时通过只读 `devices:profiles` 取得同一快照。

切换机型时，`simulatorActions.changeDevice(id)` 保存 `settings.deviceId`，等待布局完成，按当前语言调用 `webview.setUserAgent()`，再经 `guest:setDevice` 提交 `webContentsId`、机型、CSS 视口和重载选项。主进程通过 CDP 应用屏幕尺寸、DPR 和触控状态。移动端使用预设的网页视口，PC 的 CDP 宽高为 0，屏幕尺寸来自固定设置或布局实测。切机、切换语言、回滚、拖拽和检查元素都不再为设备参数发起 RPC。

默认机型是 iPhone 17 Pro（402×874、DPR 3）；其 59px 状态栏与 44px 导航栏从 guest viewport 扣除，底部 Home Indicator 则覆盖在网页上方，不再额外扣高度或绘制一条独立安全区背景。首次创建的 `<webview>` 先停在 `about:blank`，等主进程完成全部 CDP 仿真后才加载真实 URL，避免首屏脚本读到桌面 viewport 或 `maxTouchPoints=0`；PC 自适应模式还会等待布局并测量 `.gadgetBox.pc`，首屏的 `innerWidth/Height` 与 `screen.width/height` 从一开始就等于实际面板。布局等待正常走双 `requestAnimationFrame`，隐藏/最小化窗口则以 120ms 定时器兜底，避免 MCP 命令永久挂起。若 attach 期间设置发生变化，渲染层按最新稳定快照重新配置；任一 CDP 指令失败时保持 `about:blank` 并重试，不把半应用状态误报为成功。主进程只有在 renderer 完成配置、设置 webview 引用且首个真实 URL 导航已经完成或失败后才把 `/health.guest.attached` 置为 true；重试耗尽时模拟器显示错误和重试按钮。运行中切机由 generation 淘汰旧请求，失败会恢复上一机型及 UA，恢复也失败才回到安全空白页。CDP `Emulation.*` 走 latest-wins 单队列，后到的命令不会被先发出的旧视口盖住；`this.device` 只在本轮 CDP 成功后提交。MCP `failDeviceRequest` 会提升 generation 并打断进行中的 reload。PC `ResizeObserver` 尺寸上报标为 background，对照 in-flight 目标机型而不是已提交机型，不增加显式切机 generation，也不能抢走带 request id 的回执。缩放只改 `<webview>` 的 CSS `transform: scale()`，不改 CSS 视口（E2E 有断言）；PC 机型同样展示 50%–150% 下拉，只缩放窗口外观，测量自适应尺寸时会除回缩放比。随后 `window.ts#fitWindowToDevice(device, zoom)` 按官方规则把窗口最小宽度设为 `deviceWidth + 70 + 387 + 100`（PC 机型回到 909），并在此之上"只增不减"地把窗口撑到能完整露出当前缩放下的机身：高度 = 40 顶栏 + 20×2 内边距 + `device.height × zoom`，宽度 = 模拟器列（`device.width × zoom + 32`，最小 410）+ DevTools 列 300；均不超过当前显示器工作区（iPad Pro 在笔记本屏上仍会滚动）。首次启动没有 `windowBounds` 时按同一规则算默认尺寸，启动恢复旧尺寸后也会跑一次，`zoom` 变化经 `settings.on('change')` 触发。

渲染层顶栏是窗口命令栏（地址、预览、清缓存、调试器、设置、账号）；机型与缩放在模拟器列上方的独立工具条。下面左右对齐：左列模拟器画布，右列原生 DevTools。调试器打开时左右栏中间有官方同款 sash：左列默认 `max(410, deviceWidth × zoom + 32)`，PC 为 500；右列最小 300。拖动改左列宽度并写入 `settings.simulatorColumnWidth`，切机型回到自动宽度，双击 sash 也回到自动。左右栏之间是 10px 原生 sash 条（压在 guest 与 DevTools 之上）。菜单或模态与这条缝相交时卸下原生条；弹层保持打开时，列宽、面板或窗口尺寸变化会重新测量，原生条不会盖在弹层上。静止时 sash 标记和壳层 `.resizer::after` 都是透明的，10px 条只负责命中；悬停、拖动和键盘焦点仍画 3px 蓝色。按下只藏标记、不卸 sash，避免 mouseup 丢了之后 ticker 仍跟光标；全窗口透明层按屏幕位移跟手，壳层/sash/overlay 任一松开即结束，列宽落盘。顶栏「H5 网页调试」铭牌 `visibility: hidden` 并保留宽度。窗口拖动只在顶栏（`.toolBar-content` 与隐藏但仍占位的铭牌）。模拟器列、状态栏和导航标题不是拖拽区：这些区域若标成 `drag`，GPU 合成下会把盖在页面上的历史和菜单弹层的按下事件吞成窗口拖拽。地址栏、按钮、网页、导航两侧按钮、Home Indicator、PC 尺寸条和分栏缝是 `no-drag`，调试器列不作为拖拽区。`.gadgetBox` 取缩放后的实际尺寸并 `margin: 0 auto` 居中（溢出时自动贴左、可滚动），内部 `.gadget` 保持 CSS 像素尺寸、`transform: scale()` 以左上角为原点。PC 机型默认 `.gadgetBox.pc` 填满列（`calc(100% - 40px)`），缩放时按同一比例缩小/放大视觉框；右下角 28×28 命中区按视觉 1:1（指针位移 ÷ zoom）拖成固定 viewport，拖动时用 latest-only 单飞队列发送 background CDP 预览，松开后才持久化一次。Esc 取消、方向键（10px；Shift 50px；Option 1px）和可编辑宽高输入提供非拖拽路径，「适应」恢复响应式布局。地址历史、机型与缩放菜单都向下展开。

启动时，`window.sizes` 与 `devices.profiles` 并行读取。Rust 为 28 个机型和 6 档缩放计算主窗口目标内容尺寸及最小尺寸，按机型 ID 和缩放百分比索引。主进程用 TypeScript 对照全部 168 项。旧版 sidecar 缺少方法、超时或表内任一值不符时，窗口尺寸单独回退。非预设缩放和自定义尺寸沿用本地公式。

首次启动、切换机型和调整缩放均同步取值。移动端按缩放后的整机尺寸计算目标大小，最小宽度按原始机宽计算。PC 初始内容尺寸为 1180×845，后续只约束最小尺寸。Electron 恢复保存的外框坐标，按当前显示器工作区、原生边框和窗口状态决定是否扩大窗口。后台视口测量不会触发窗口调整。此 RPC 不接收窗口位置或屏幕信息。

### 2.3 DevTools

Toolbar「调试器」→ `settings.showDevTools` → 渲染 `DevToolsPane`（占位 div）→ `guest:openDevTools { guestWebContentsId, bounds }` → `devtools-dock.ts`：
`new WebContentsView()` → `win.contentView.addChildView` → `guest.setDevToolsWebContents(view.webContents)` → `guest.openDevTools({mode:'detach', activate:false})` → `did-finish-load` 后 remove+add child view（使 RWHV 由 hidden 变 visible），再向前端 `insertCSS(THEME_CSS)` + `executeJavaScript(INSPECT_HOOK_JS)`（`devtools-frontend.ts`）。`ResizeObserver`/窗口 resize → `guest:setDevToolsBounds`。关闭 → `guest:closeDevTools` → `closeDevTools()` + 销毁 view。`settings.showDevTools` 默认 `true`（与官方一致，调试器随窗口打开）。

原生 view 永远盖在 DOM 之上，所以凡是要显示在 DevTools 上方的 shell UI（modal、账号菜单、地址栏历史）都要先把 view 藏起来：`useApp.modal`、`useApp.devtoolsCovers`（`useCoversDevTools(open, ref)` 在弹层与 `.devtoolsColumn` 相交时计数）→ `DevToolsPane` 先 `guest:snapshotDevTools` 拿到面板 PNG 画进占位 div 的 `background-image`，再 `guest:setDevToolsBounds { visible:false }`；弹层关闭后反向恢复。用户看到的是"冻结"的面板而不是空洞。同一钩子在弹层与 `.resizer` 相交时增加 `sashCovers`，并在弹层仍打开时随列宽和窗口尺寸重测。`IdePanel` 把 `covered` 放进 `split:setLayout`，主进程卸下 sash；模态本身也算盖住这条缝。

**主题**：DevTools 前端只在加载时读取 `prefers-color-scheme`，之后不跟随 `nativeTheme` 变化，因此 `devtools-dock.ts` 监听 `nativeTheme#updated`，深浅色变化时销毁并重建 view（等 `devtools-closed` 后再打开，否则 Elements 面板为空）。深色时 `THEME_CSS` 把 `--sys-color-cdt-base-container` 等表面/分割线 token 改成 app.css 的深色配色（#13151a / #191c22 / #1c1f26），语法高亮等语义色不动；浅色沿用 Chromium 原生白。

**选择元素**：移动机型开着 `Emulation.setTouchEmulationEnabled` 时，浏览器把鼠标移动/点击转成触摸手势，DevTools 的 inspect overlay 收不到 hover，因而不高亮、点不中（Chrome 自带的 device mode 也是在 inspect 期间关掉触摸模拟）。`INSPECT_HOOK_JS` 包一层 `InspectorFrontendHost.sendMessageToBackend`，看到 `Overlay.setInspectMode` 就 `console.info('[larto] inspect:on|off')`；`devtools-dock.ts` 在前端 `console-message` 里识别并 emit `inspect-mode` → `guestManager.setInspecting()` 临时关闭触摸模拟（`setTouchEmulationEnabled` / `setEmitTouchEventsForMouse`），选完或关掉 DevTools 后恢复。

### 2.4 JSAPI 调用

页面 `WebViewJavascriptBridge.callHandler(method, params, cb)` → preload 生成 `callbackId`，`sendToHost('larto:jsapi', {type:'invoke', ...})` → `jsapi/host.ts`：`classifyJsapi(method)`
- `main`：`invoke('jsapi:backend', ...)` → `jsapi-backend.ts`（`config` → `openapi.verifyJsapiSignature`，需要登录；未登录返回 `99991691`）。`requestAccess` 先 `POST /authen/v1/get_auth_info_inner`：`auto_confirm && code` 直接返回；否则 `consent.ts#ConsentBroker.ask()` 发事件 `jsapi:consent {id, info}` 让 shell 渲染 `ConsentModal`（与官方 passport `AuthzModal` 同款），用户点「授权」→ `jsapi:consentDecision {id, accept}` → `POST /authen/v1/confirm_inner`（同一份参数）取 `code`；取消/Esc/180 s 超时/窗口关闭 → `20047`。
- `shell`：写入 `useSimulator` 状态 → `JsapiOverlays`/`NavBar` 渲染，用户操作后回结果。
- `mock`：`jsapi-mocks.ts` 固定值（与官方一致）。`config`、`requestAuthCode` 和 `requestAccess` 保留给真实鉴权，导入规则和 guest 的规则分发均检查这三个方法。

结果经 `webview.send('larto:jsapi', {type:'result', callbackId, data})` 回 preload → 调 cb。每次调用 `invoke('jsapi:log', entry)` 进入主进程环形缓冲（MCP `get_jsapi_log`）。顶层文档提交时，renderer 提升 document generation，主进程同时作废旧授权请求（包括仍在等待授权信息的请求）：未完成的结果不再发给新文档，进行中的 `requestAccess` 弹窗按拒绝结算。开放平台 HTTP 401 / passport 过期码映射为 `99991691` 并触发 `account.refresh()`，不再伪装成网络错误 `1014`。

### 2.5 登录

未登录时 AccountMenu 只是一个「登录」按钮，点击直接 `account:login`（不再先展开菜单）→ `account.ts#login()`：子 `BrowserWindow`（`parent` = 主窗口，独立临时 partition `login-*`）加载 `buildLoginUrl(env, lang)`，注入官方相同的 CSS 让扫码区适配窄窗；监听导航到 `loginSuccessPage` → 读取该 partition 的 Cookie（`session`、`sessionList`）→ `loadAccount()` 调 `passport /accounts/web/user`（当前身份）、`/accounts/security/user/web_list`（已登录身份）、`/accounts/security/user/user_center`（全部绑定身份，未登录的标 `isLogin:false`）得到用户与租户 → 主进程通过 `safeStorage` 加密 Cookie，交由 `larto-sidecar --account` 写入 `account.json` → 同步当前 guest Cookie → 广播 `account:changed`。顶层页面通过 `#mode=account` 接管时，在当前品牌的同一 Cookie 域和路径读取凭证对，读取及校验期间会核对账号代次、环境和发起接管的顶层文档；profile 成功返回后才提交。接管的原始 Cookie 作用域和根域镜像一同随账号轮换、退出清理。

passport 所有接口的响应体都是信封 `{ code, message, data }`（`http.ts#requestJson` 只拆 HTTP 层，信封由 `passport.ts#unwrapPassport()` 拆）；`code ∈ {34, 4401}` 或 HTTP 401 视为会话过期（`SessionExpiredError`）；`/accounts/web/user` 在已登录时也把 code `4` 当过期，租户列表接口的 code `4` 只当缺列表。过期 → `refresh()` / `markExpired()` 把状态置为 `expired`（保留头像原色，只用琥珀描边提示过期，菜单里给「登录」入口），其它错误（离线等）不改状态。`refresh` / `login` / `switchTenant` / `logout` 共用 `accountGeneration`：await 之后若 generation、secrets 或 `signedOut`/`signingIn` 已变，禁止把旧资料写回或把新 cookie 配上旧档案。`http.ts` 通过 `session.defaultSession.fetch(..., { credentials: 'omit' })` 发送显式 `session/session_list` Cookie，避免默认 Session 的同名 Cookie 覆盖扫码分区刚取到的会话，同时仍沿用 Electron 代理。`switchTenant` 用目标身份的 `user_id + credential_id` 调 `/accounts/web/switch`，从 `Set-Cookie` 取新 `session`/`session_list`（解析器也接受拼在一条里的 header）；401 / 过期码会标成 `expired` 而不是只 toast。登录中再点头像只是聚焦已打开的登录窗口；取消重新登录不会丢掉仍有效的旧会话。

### 2.6 更新

启动后（`autoCheckUpdates`，`check({manual:false})`）与菜单「检查更新」（`manual:true`）→ `updater.ts`：先判断当前包能否原地更新，再由 `autoUpdater.checkForUpdates()` 驱动状态机 `idle/checking/available/notAvailable/unsupported/downloading/downloaded/error`，通过 `update:state` 事件推给 `UpdateDialog`。带 Developer ID 签名的 macOS app、Windows NSIS 与 Linux AppImage 支持应用内更新；ad-hoc 的 macOS 包在检查时即为 `macUnsigned`，和 Windows portable 及 Linux DEB/RPM/tar.gz 一样直接提示手动替换，开发构建也不会误连正式更新通道。更新弹窗采用 Sparkle 式布局：图标 + 版本行 + 经白名单清洗的 Release notes + 「自动检查」复选框。重叠的自动/手动检查只共享一个 updater 操作，并保留手动可见语义；五秒启动定时器会重读实时设置，已有可用版本或正在下载/已下载时不会再检查覆盖状态。「安装」会先同步进入 `downloading` 再调用 `downloadUpdate()`，防止连点绕过状态锁；`downloaded` 后「安装并重新启动」→ `quitAndInstall()`，`error` 时改为「前往下载页」。`update:skip` 让静默检查跳过指定版本，手动检查仍报告。Feed 来自 `electron-builder.yml` 的 GitHub provider；开发环境可用 `LARTO_UPDATE_FEED=http://127.0.0.1:<port>/` 走本地假 feed。

### 2.7 网络代理

`settings.proxy`（系统 / 直连 / 手动）→ `proxy.ts#applyProxy()`，恢复的账号在代理配置完成后刷新资料。代理同时应用到 `session.defaultSession`、当前 guest 分区与 electron-updater 分区，并关闭旧连接池，保证下一次请求立即采用新策略；登录子窗口每次新建临时 Session 后也先套用同一策略再加载扫码页，窗口打开期间切换策略会重配该临时 Session 并刷新登录页。手动模式的空地址只作为设置页草稿，不能落盘或静默退回系统代理。运行时修改按顺序应用；一次应用会等全部 Session settle 后才报告部分失败，随后恢复所有网络路径与持久设置到上一条已成功策略，避免迟到的原操作反向覆盖回滚；启动应用代理失败只记录并提示，不阻断主窗口。Passport / Open Platform 的 `http.ts#requestJson()` 使用 `session.defaultSession.fetch()`，因此不再绕开 Electron 代理；代理仍不读取或记录 Cookie。

在 `requestJson()` 发包前，主进程通过 `http.prepare` 或 `openapi.prepare` 让 Rust 组装请求。主进程按本地规则逐项核对方法、完整 URL、请求头、超时和公开字段（包括 scope 的顺序与重复项），再绑定 Cookie、Session ID、签名、网页地址、OAuth state 或切租户凭证。主进程在等待期间遇到登录态、品牌或授权页面变化，会在发送前丢弃失效请求。RPC 失败、超时或结果不符时用 TypeScript 组装，整个请求仍受同一超时限制。应用层只调用一次 `fetch`。真实响应、登录态更新、授权确认和错误码映射继续在主进程处理。

### 2.8 MCP

`McpService` 优先启动独立的 `larto-sidecar --mcp <port> <version>`。Rust 仅绑定 `127.0.0.1`，检查 Host，提供 `/health` 和无会话的 `/mcp`，处理协议协商、工具目录、批量请求、通知、SSE 和工具分发。入口与普通 sidecar RPC 隔离，HTTP 不能直接调用文件、设置、网络或内部回调。请求体上限为 4 MiB，读取时限为 30 秒。每批最多并行处理 16 条消息，整批校验通过后才分发。

Rust 绑定成功后在私有管道发送 `mcp.ready`。随后只通过 `mcp.guest` 查询实时页面状态（2 秒）和 `mcp.tool` 请求执行工具（60 秒），最多等待 64 个回包。管道使用独立的递增 ID，响应返回客户端时恢复原始 ID，保留工具结果的原始 JSON。Electron 为每次调用创建 `McpServer`，经 `InMemoryTransport` 复用 `mcp.ts` 的工具注册、参数校验和执行逻辑。管道关闭时 Rust 退出。

禁用或缺少 sidecar、启动失败、3 秒内未就绪或运行中进程意外退出时，TypeScript 在相同端口接管新请求，为每个 HTTP 请求创建 `StreamableHTTPServerTransport`。端口占用直接报错。已分发的操作可能已经生效，连接中断或单次调用超时均不自动重放。主进程日志中的 `MCP Rust sidecar listening on` 或 `MCP TypeScript listening on` 标明当前服务实现。

端口启停经串行生命周期队列执行，并以 generation 淘汰被新设置覆盖的旧监听，避免连续修改开关或端口时并发占用、旧回调覆盖状态。工具通过 `guestManager`（主进程直接操控 guest WebContents：`loadURL`、`executeJavaScript`、`capturePage`、console 缓冲）与 `shell:command` 事件（让渲染层执行 UI 级操作：切机型/缩放/DevTools/主题）完成。`set_device` 为每次调用生成 request id，在发命令前订阅完全匹配的 `guestManager.deviceApplied/deviceFailed`（默认等 30s，覆盖停当前加载 5s + 新 reload 15s + CDP）；新的 MCP 切机调用会在主进程先 `failDeviceRequest`（提升 generation 并打断 reload）再发新命令，renderer 的任何更新切机操作也会立即淘汰其尚未结束的带 id 请求，防止改 UA 让旧 reload 提前停止并误报成功。主进程完成 CDP、相关页面 reload 停止后才确认当前调用，不会被同机型的 ResizeObserver 事件误满足。离开 PC 后已排队的 ResizeObserver 回调会校验当前机型并退出，不能再覆盖新设备。`/health` 只在 renderer 真正就绪且首导航已完成尝试后返回 `guest.attached=true`。

`navigate` 在 guest 就绪后写入地址栏历史，并等待该次 `WebContents.loadURL()` 完成；导航失败或被取代时，调用收到错误。渲染层 `<webview>` 元素拿到 guest id 会比主进程 `did-attach-webview` 晚一拍：Electron 把 `did-attach` 作为普通消息派发，可能先于元素自己 create-and-attach 调用的回包到达，此时 `getWebContentsId()` 抛错。因此 `Simulator.tsx#attachGuest` 失败后每 20ms 重试（`dom-ready` 仍是兜底），`loadUrl()` 在还没有 webview 时把 URL 记为 `pendingUrl`；attach 完成后用 `takePendingUrl()` 取出，并由 `loadUrlAndWait()` 等到导航完成或失败后才发 `guest:ready`。这样 `/health` 就绪后立刻 `navigate` 不会被静默吞掉，紧接着的 `set_device` 也不会取消启动导航并把页面留在 `about:blank`。

**stdio 桥（`packages/larto-mcp`，npm）**：面向只支持 stdio 的客户端与“由 AI 调用工具时拉起应用”的场景。`bin.mjs` 只启动 stdin 处理；`server.mjs` 在本地响应 `initialize`、`ping`、`tools/list` 与空资源/提示词列表，后台连接、枚举、重连和通知都不会探测或拉起应用。`src/tools.json` 保存完整的公开工具目录；`tests/mcp.test.ts` 启动隔离的真实 `McpService` HTTP 服务，严格比对目录与 `tools/list` 全量响应，防止工具参数漂移。变更工具后可通过 `LARTO_UPDATE_MCP_TOOLS=1 pnpm exec vitest run tests/mcp.test.ts -t 'complete HTTP tools/list'` 重新生成，再格式化目录文件。Rust 通过 `include_str!` 嵌入同一份目录，变更后需重新构建 sidecar，再设置 `LARTO_TEST_SIDECAR` 指向新程序执行双路径测试。

只有具备请求 id 的已知 `tools/call` 才执行 `ensureApp()`：`GET /health` 不通则按系统尝试启动已安装应用——macOS 用 bundle id，Windows 查 LocalAppData/Program Files 与 PATH，Linux 查常见 bin/opt 路径与 PATH；非标准或 portable 位置可用 `LARTO_PATH` 明确指定。随后轮询到 `guest.attached`（45 s 超时）；`--no-launch` 时只报告应用未运行，握手和工具发现仍可正常完成。同一个桥里的并发工具请求共享一次启动操作，失败会逐个回复请求 id，下一次显式调用可以重试。工具调用再由 `bridge.mjs` 转发到无会话的 `/mcp`，将 SSE/JSON 响应逐条写回 stdout（诊断只走 stderr）。桥跟踪每个请求 id：SSE 中断、空/非 JSON/未完成响应与超时都会为尚未完成的请求返回一次 `-32000`，通知保持静默。`install <cursor|claude-code|claude-desktop|codex>` 合并写入对应客户端配置，统一注册 `npx --yes larto-mcp@latest`。桥只内置公开工具描述，不缓存应用状态、不持有凭证；升级桌面安装包不会替换客户端固定的旧 npm 包或本地桥脚本，需同步更新入口。

### 2.9 手机和 PC 预览

手机页通过 `preview:mobileQr` 传入原始地址。仅当用户启用替换且 HTTP(S) 地址指向本机时，主进程读取一次网卡，选取首个非内部 IPv4。普通 sidecar 的 `preview.mobile` 检查主机名、替换地址、选择提示并生成 `lark://client/web` 链接。未替换时保留原始 URL。TypeScript 用同一份输入核对完整链接和提示，RPC 不可用或不一致时采用本地结果。主进程只绘制一次 240×240 PNG，复制文本沿用同一链接。

PC 页通过 `preview:pushPc` 提交原始 URL。主进程在发送前和返回后检查当前环境与 Cookie，推送成功且会话仍有效才打开 `lark://client/open`。手机页的 LAN 选项和预览链接不参与 PC 推送。

## 3. 安全模型

- 渲染层无 Node；shell preload 只暴露 `invoke(channel ∈ 白名单)` 与 `on(event ∈ 白名单)`。
- guest `<webview>`：`will-attach-webview` 强制使用项目内 guest preload，并固定 `nodeIntegration=false`、`contextIsolation=true`、`sandbox=true`、`webSecurity=true`；启动入口检测到任何 `--no-sandbox` 参数、Electron 实际开关或 `ELECTRON_DISABLE_SANDBOX` 环境变量即报错退出。AppImage 的 desktop entry 不携带该参数，Linux 原生构建还会解包检查实际 `Exec=` 行，避免打包器升级后静默降级隔离。自签名证书例外仅适用于实际解析为 loopback / RFC1918 的 IP、`localhost` / `*.localhost` 与 mDNS `.local` 名称；字符前缀相似的公网域名不会进入例外。
- guest Session 同时安装 Electron 的 permission check/request handler：仅 sanitized clipboard write 自动允许；剪贴板读取、摄像头/麦克风、定位、通知、全屏与 pointer lock 按 HTTP(S) origin 弹原生确认，选择仅保留到本次进程；未知权限与非 Web origin 默认拒绝，清缓存同时清除选择。注入桥的 JSAPI 剪贴板读写也复用同一策略，主进程从当前 guest WebContents 取 origin，忽略请求携带的 URL。Passport 登录窗口使用独立临时分区并拒绝全部 Web 权限。
- 账号 Cookie（`session`/`sessionList`）只在主进程内存与受保护的 `safeStorage` 密文中；Linux 检测到 `basic_text`/未知后端时绝不落盘，设置页明确提示会话仅在当前进程有效。渲染层只拿到 `AccountState`（姓名/头像/租户列表）。已登录时，guest 发往当前品牌 passport、accounts 与 open 的鉴权路径（`guest-passport.ts`）会注入账号 `session`/`session_list` 并改写 `X-Device-Info`；账号变化时串行同步会话级 Cookie；无受保护存储时 guest 使用内存分区，并清理旧持久分区中的品牌 Cookie。这是转发真实会话，不是伪造 open-apis 成功响应。
- 远程调试端口默认关闭。开启后在 `ready` 之前请求，Chromium 只绑 `127.0.0.1:17332`，设置变更下次启动生效。`native-resource://` 只服务本次进程登记过的 token，不是任意读文件。
- 外链 `app:openExternal` 只允许 `http(s):`、`mailto:`、`lark:`；shell 窗口与 guest 的 `window.open` 分别由 `window.ts`/`guest.ts` 的 `setWindowOpenHandler` 接管。生产 shell 顶层导航只接受精确的打包 renderer 入口，开发 shell 只接受配置的同源页面；IPC 还必须来自主窗口的 main frame 且当前 URL 可信。

## 4. 存储与路径

平台 userData 目录（macOS `~/Library/Application Support/Larto`、Windows `%APPDATA%/Larto`、Linux `~/.config/Larto`）：
- `settings.json` 保存 `Settings`（`shared/settings.ts`），version 字段用于迁移。主进程启动时通过 `settings.load` 读取原文，按 Zod 规则逐项恢复。变更先校验，再调用 `settings.save` 写同目录临时文件、同步并重命名。写入成功后才更新缓存和通知订阅者。启动早于 Electron ready，窗口关闭时也要保存，所以每次实际读写使用一次同步 RPC，读取缓存不启动子进程。
- `account.json` 继续使用 v1。账号和租户资料为明文，`sessionEnc`、`sessionListEnc`、`extraEnc` 分别保存主进程用 `safeStorage` 加密的会话、会话列表和附加 Cookie，以 base64 编码。登录、接管、资料刷新和切换租户时，整份记录经同目录临时文件同步并原子替换，随后才通知订阅者。退出或过期时写入空记录，防止启动迁移再次导入旧目录中的账号。
- `AccountStorage` 在 Electron 就绪后恢复账号。先校验记录和当前品牌，再解密。暂时解密失败时本次保持未登录，保留原记录。没有受保护的加密后端或保存时加密失败，当前登录只在内存生效，并尝试清空旧记录。独立的 `--account` 进程只接收账号资料和 Cookie 密文，普通 RPC 与 MCP 均不提供账号文件方法。
- 环境变量 `LARTO_USER_DATA=<dir>` 可把 userData / sessionData 整体指到别处（`scripts/e2e.mjs` 用临时目录，避免测试污染真实设置）。
- `logs/main.log` 的文本和控制台输出由主进程生成。独立的常驻 sidecar 串行处理 `logs.append`，写前文件大于 5 MiB 才轮转到 `main.log.1`。收到的文件字节数用于在下一次回包丢失时核对偏移和末尾内容。退出时等待队列写完，超过 2 秒则停止子进程，把剩余日志交给本地实现。
- 主进程仅为文件操作子进程设置 `LARTO_SIDECAR_DATA_DIR`，取值是当前 userData 绝对路径。请求不能传文件名。设置、日志和账号分别处理故障。进程缺失、禁用、超时或响应异常时，TypeScript 接管对应文件。账号写入回包丢失时先等待进程结束，核对文件内容后再决定是否补写。
- `Partitions/h5-guest/`：受保护存储可用时的 H5 会话 `persist:h5-guest`（清缓存会 `clearStorageData` + `clearCache`）。
- 登录子窗口使用非持久分区 `login-<timestamp>`，关闭即丢弃。

## 5. 构建

- `electron.vite.config.ts`：main → ESM（`out/main/index.js`），preload → CJS（sandbox preload 必须 CJS），renderer → Vite/React；`@shared` 别名指向 `src/shared`。
- 三个 tsconfig：`tsconfig.node.json`（main + shared）、`tsconfig.preload.json`（preload，含 DOM）、`tsconfig.web.json`（renderer）。
- `electron-builder.yml`：macOS arm64/x64 均产出 DMG+ZIP，Windows x64 产出 NSIS/portable/ZIP，Linux x64 产出 AppImage/DEB/RPM/tar.gz；文件名均含平台与架构。有正式 Apple 凭据时启用 hardened runtime、entitlements、Developer ID 签名与公证；没有凭据时 `after-pack.mjs` 只对包内 `.app` 做可验证的 ad-hoc 签名，DMG/ZIP 容器不具备 Developer ID 签名，且该 fallback 不宣称 hardened runtime。Windows/Linux 当前未签名。`extraResources` 按系统与架构选取 Rust sidecar，放在 ASAR 外的 `sidecar/<arch>/`。Release 工作流在原生 runner 解压 macOS/Windows ZIP 和 Linux tar.gz，分别直接验证二进制和通过 Electron 调用 JSON-RPC，再检查页面与截图。只有版本标签构建才会聚合发布元数据、SHA-256 与 GitHub artifact attestation。
- 官网 `website/`：纯静态（`index.html` / `styles.css` / `script.js`），跟随系统外观，自动识别平台只提供首选下载，完整矩阵始终可见。六张 WebP 由 `pnpm screenshots` 以匿名临时 profile 和本地 H5 诊断页从真实应用可重复生成，不含账号或租户数据。
- 图标：`resources/logo-source.png` → `scripts/make-icons.mjs`（sharp + iconutil）→ `build/icon.icns`、`build/icon.png`、`website/public/*`。
