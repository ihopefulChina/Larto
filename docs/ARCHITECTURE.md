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

地址栏提交时调用 `url:inspect`。主进程向 Rust 请求 `url.inspect`，检查完整地址或返回空输入、格式、相对路径、端口、超长五类错误。自动补齐的 `http://` 也计入 2048 个 UTF-16 单元。超长内容留在输入框里，不截断导航。原有 `url.normalize` 仍保持截断行为。TypeScript 校对地址和 `opdev://` 深链，超时、旧版缺少方法或结果不一致时独立回退。输入法选词不触发导航。新编辑、取消、打开弹窗、主框架导航或替换 webview 会使尚未返回的提交失效。默认页只在源和路径同时匹配时隐藏。

交互提交时先拒绝缺少冒号或斜杠的 HTTP 前缀，避免被当成名为 `http` 或 `https` 的主机。粘贴 `opdev://` 时先解包，只允许无内嵌凭据的 HTTP(S) 目标。校验原始输入和解析后的长度。历史与启动页只接收目标。旧版主进程若回传原始协议，输入框按本地检查结果处理。

只输入路径时，`url.inspect` 返回 `relativePath`。在已提交的 HTTP(S) 页面上，shell 使用 Chromium 的 URL 规则和当前文档的网址生成同源建议。拒绝内嵌凭据、超长目标或跨源结果。点选只填入输入框，下一次回车才按完整网址校验。没有可用页面时只给出输入示例。显式 `//host/path` 沿用 HTTP 默认协议，单斜杠、三斜杠和破损的协议头不会隐式选择主机。

MCP 的 `navigate` 保持 URI 工具声明，Rust 监听与 TypeScript 回退共用宿主同步校验，展开 `opdev://` 和本地服务地址后加载目标，符合记录条件时才写入相同网址。旧版保存的包装链接和裸 `localhost:端口` 不会自动重开。有效目标在历史列表中可选，带凭据或解析失败的包装链接丢弃。

「仅本次打开」和地址栏 `Shift+Enter` 在本地校验输入，提交不附带历史写入意图。切换设备、代理等待、首次附着和同址重载均沿用该决定。此选项控制 Larto 的最近记录和启动页，不影响 Chromium 网页前进后退、Cookie 或网站存储。

自动记录按查询和片段分别检查登录参数，识别百分号编码的字段名、哈希路由、重复字段和同组的 `code` 与 `state`。不递归解释参数值内的其他网址。已识别的链接由主进程直接校验并保留原始导航目标，不调用网址规划或历史写入 RPC。Rust 读取旧记录和处理独立的 `settings.push_history` 时也会过滤。页面身份切换指令可留在历史列表，启动地址为空。读取旧文件不强制写盘，过滤后的历史随下一次设置实际变更保存，已明确保存的收藏不变。

地址栏和收藏编辑器中的「移除登录参数」只处理编辑副本，保留其他键的顺序、重复项、加号与百分号编码。如果移除字段会使原来无效的身份指令生效，也去掉该指令。手动收藏仍存明文，预览保留原参数。收藏和最近记录按规范化地址合并展示，单独保留是否可移除历史的状态，删除操作不会自动取消收藏。

收藏编辑器只在内存保留草稿。自动更新提示暂不打断编辑，原生菜单和授权确认可以临时接管焦点。授权完成或取消时校验请求 ID，再恢复仍存在的草稿。保存或取消收藏成功只结束本次编辑，不能关闭其他弹窗。

地址栏与 MCP 共用历史写入队列。冷启动深链写入和异步结果冲突时，以当前设置重新计算。MCP 的页面加载与历史写入并行。历史和常用网址分别最多 10 条。通过 `settings:editAddress` 增改收藏、取消收藏或删除一条历史。主进程只把本操作需要的字段交给 `settings.edit_address`，逐项比对结果后再合并。旧版或结果异常时用 TypeScript。规范化 URL 用来去重和保持高亮，导航仍提交原网址。

手动输入从 `url:inspect` 开始、系统链接从接收事件时、MCP 从发出导航时各自记下历史删除序号。代理恢复和空白页切机期间只保留待打开的目标。`guest:loadPage` 确认所属窗口后，在调用 `loadURL` 时才排入历史写入。切机失败、取消或被替换的目标不写入。已尝试打开但服务器不可用的网址仍可再次选择。自动重开与重试不额外写历史。

等待时清空历史会阻止旧提交写回。单条删除只影响规范化地址相同的提交。主进程把最近十个不同删除目标的摘要和序号保存在内存中，超出窗口的旧请求无法确认时跳过写入。清空时一并丢弃摘要。被拦截的历史写入不进入 Rust，也不影响已经请求打开的网页。

读取设置和写入最近记录时，`settings.normalize` 与 `settings.push_history` 均先过滤不合规条目，按规范化网址去重，再保留最近 10 条。保留每个地址最新提交的写法。写入历史只传入目标地址、原历史与启动页，主进程对照队列中的最新状态复核顺序和启动页。

候选列表先合并收藏和历史，再按省略查询值后的显示内容编号，筛选时保留原编号。选中行按地址标识跟随，移除后禁止回车误提交。填入只更新草稿并作废未完成的校验，既不导航也不写设置。

单条删除同时清除匹配的 `lastUrl`，清空历史传 `clearLastUrl: true`，两者均保留收藏和当前网页。删除前发出的慢速规范化结果仍可导航，但不会重建被删记录。带用户名或密码的 URL 不进入历史或收藏，读取旧配置时过滤，下次实际写入时从设置文件移除。不要在网址中放置凭据，历史与收藏的查询参数和片段在磁盘上是明文。

首次启动没有调试目标时，模拟器保留初始 `about:blank`，由 shell 的 `StartPage` 提供输入网址、快速操作和登录入口。展示期间 webview 不接收焦点和指针事件。起始页不载入外部欢迎页，也不把网址或界面注入网页。已有网址默认按 `reopenLastUrl` 自动重开，关闭后仅跳过这次自动导航，保留历史与收藏。手动提交与系统调试链接仍按启动时的顺序处理。首次提交实际网页后，再导航到空白文档也不会重新显示起始页。

工作区后退和前进沿用 Chromium 的[页面历史](https://www.electronjs.org/docs/latest/api/navigation-history)，不写入地址栏最近记录。首个文档提交时只删除启动用的 `about:blank`。顶栏使用 [webview 的导航能力](https://www.electronjs.org/docs/latest/api/webview-tag)，页面内路由、跨文档跳转和加载失败都会同步地址和两个按钮。只有换文档才重置原页面的菜单。JSAPI 受控左键仍只触发网页事件，系统返回键保留无上一页时关闭的语义。

模拟器首次加载前显式设置 webview 的 `allowpopups` 属性。主进程在 `web-contents-created` 注册 `setWindowOpenHandler`，拒绝创建子窗口，将允许的目标与 Chromium 提供的 referrer 交给当前 webview。HTTP(S) 的 `_blank` POST 在未取消的 `submit` 事件中临时改为本页提交，尊重按钮的覆盖属性，交给浏览器处理编码和来源。下一个任务只恢复仍是临时值的属性。脚本直接调用 `form.submit()` 会绕过事件，主进程用 [Electron 的 PostBody](https://www.electronjs.org/docs/latest/api/structures/post-body) 转交原上传分块。Electron 44 下这种提交的 Origin 可能为 `null`，脚本直提的 `text/plain` 可能被当作 URL 编码表单。请求正文不进路由 RPC 或日志。

顶栏普通刷新和忽略缓存刷新分别调用 `reload()`、`reloadIgnoringCache()`。已有网页加载时可点停止调用 `stop()`。主文档提交或 Chromium 载入错误文档才重置 JSAPI 界面。中止请求和 HTTP 204 保留原页按钮、提示和回调，取消重试时重新显示原错误。关闭后重开等待新文档提交。遇到停止或 HTTP 204 保持关闭，网络错误页按原有流程恢复。键盘焦点从原页面移到重开按钮，地址栏已有输入焦点时保留。MCP 刷新、清缓存和工具栏清除并重载共用关闭时保存的地址。隐藏网页改写历史时按保存的地址打开，排队中的刷新会在实际发出前复核地址与关闭状态。

模拟器关闭时，主进程撤销页面授权，保存关闭时的地址和标题，停止尚未提交的主文档请求。关闭期间，will-navigate 阻止网页主动导航，弹窗处理器拒绝把 window.open 和新标签表单改成当前页加载。网页在原文档中修改片段、历史和标题时不更新主界面与 MCP 地址，也不触发身份切换。关闭遮罩不会销毁网页，计时器和普通子资源请求仍有可能运行。用户主动重开、提交其他地址或使用 MCP 时，只有片段变化的导航需再等待一次完整重载，旧页不能因此恢复权限。

#### 自定义工具栏

`settings.toolbar` 只存勾选的操作 ID，按调试和网页两组保留组内顺序。显式空数组允许全部取消固定。首次渲染和顺序变化时，shell 通过只读 `toolbar:plan` 读取已保存的布局。主进程只把 ID 数组交给 `window.toolbar`。Rust 为正常和受限网络分别生成 4 至 8 个按钮的五行布局。主进程和 shell 各自检查，缺少方法、超时、旧请求迟到或结果不一致时保留本地布局。

`ResizeObserver` 按当前语言测量按钮，给地址输入框预留宽度，缩放窗口时只做本地查表。实际网络受限或需要重置时优先展示网络控件，恢复后按原偏好显示。「更多」可以打开未固定和放不下的功能。编辑器只在点击「保存」后写设置，真实授权弹窗优先。

#### 快速操作

主窗口和网页的 `before-input-event` 在非输入法组词、非连按的情况下处理 ⇧⌘K 或 Ctrl+Shift+K。原生菜单和工具栏共用 `openQuickActions`，有弹窗时不抢焦点。Esc 取消后恢复地址栏草稿。真实授权提示始终优先，搜索框无权回应。命令表复用既有调试标签、设置分区和模拟器操作。调试器关闭时先选中目标，再展开。只有选中 DevTools 时原生视图才会显示。

#### 工作区快捷键与网页内查找

主进程启动时请求一次 `window.shortcuts`，核对 macOS 和其他平台的完整按键表。`app:getInfo` 将当前平台默认按键提供给 shell。主窗口和模拟网页的 `before-input-event` 同步匹配修饰键和物理键，排除输入法组合与自动重复。没有给 Chromium DevTools 和登录窗口绑定这些快捷键。

`shortcutOverrides` 按宿主 `darwin`、`win32`、`linux` 分开存放。七个操作有九个可独立设置的位置，含两个查找备用键。缺失表示继承，`null` 表示停用。保存时主进程校验当前平台，拒绝改动其他平台。Rust `settings.normalize` 和 TypeScript 都检查完整映射中的保留键、平台差异与重复占用。允许同一次保存互换。读取损坏文件时仅舍弃有问题的平台。写入成功后主进程更新键位映射，shell 用同一份设置更新标签和快速操作检索。

`app:shortcutContext` 只传 `normal`、`record` 或 `resize`。录入框持有焦点时只在 shell 暂停工作区分发和菜单加速键。焦点移出、切换标签或卸载时清理，避免只依赖后台窗口可能缺少的焦点事件。分栏和 PC 视口手柄聚焦时优先响应 `Alt+←/→` 微调。没有逐键 RPC。

查找栏复用模拟器工具行。`PageSearch` 调用当前 `webview.findInPage`，只处理该文档本次请求的最终 `found-in-page` 结果。Chromium 负责正文内高亮与滚动。模拟器大于工作区时，`revealMatch` 按实际缩放换算命中矩形，滚动外层画布。关闭、切页和切换账号时清理查找状态与选区。搜索词不写设置或历史，不通过 sidecar。

#### 模拟网页的默认背景

网页的 `WebPreferences.transparent` 设为 `false`。Chromium 按网页根元素的配色方案绘制默认画布，避免透明网页上的白字叠到模拟器白底。网页自己的背景和外观切换由 Chromium 处理，无需修改网页 DOM 或注入样式。参见 [Electron WebPreferences](https://www.electronjs.org/docs/latest/api/structures/web-preferences)。

### 2.2 机型切换

登录地址表与已有自定义机型在应用就绪前同其他预设一起请求，创建原生窗口前统一核对。登录窗口、账号解密和 Cookie 恢复的时序不变。二维码模块在手机预览需要实际绘码时加载。

主进程启动时向普通 Rust sidecar 请求一次 `devices.profiles`，得到有序的 28 组机型参数、默认网页视口和中英文 UA。主进程逐项比对 TypeScript 目录，整份通过才使用。禁用、缺少、超时、不支持或任一字段不一致时，本次启动使用完整的本地目录。已选定的快照独立于后续进程状态。原生菜单、`GuestManager`、`devices:list` 和 MCP `list_devices` 共用此快照，公开列表的字段保持不变。shell 在初始化时通过只读 `devices:profiles` 取得同一快照。

`devices.search_index` 并行生成每个预设的机型别名、系统名、标签、横竖尺寸和像素比。主进程和 shell 分别逐条核对，shell 只经 `devices:searchIndex` 读取一次。旧版不支持此方法时仅索引回退，不改变 UA、系统参数或 JSAPI 路由。设备下拉框和快速操作共用本地筛选。机型数字只能匹配同一别名中的型号，单独查询系统版本时需带系统名。输入内容不发送给 sidecar。

自定义机型仅持久化 `id`、`baseId`、`name`、`width`、`height`、`dpr`。加载配置会丢弃坏记录并修复失效的当前选择。修改时严格检查整批数据和当前选择，避免慢请求覆盖新选择。基础预设与登录入口就绪后，有记录才调用 `devices.custom`。主进程用本地移动端模板核对每个字段，包括两种语言的 UA。旧版或返回不符时，只有自定义目录使用 TypeScript。自定义名称不进入 UA 或 `getSystemInfo`。

更新目录时，主进程先安装核对后的机型，再同步持久化。`devices:changed` 先于 `settings:changed` 到达 shell。仅更新未使用的机型不会重新挂载网页。应用编辑时保存目录与选择，CDP 失败时尝试一起恢复旧记录、UA 和视口。应用成功后，`guest:display` 比较完整显示信息，机型 ID 不变时也能刷新外框、方向和安全区。网页桥从当前已应用的机型读取尺寸。一次性适应使用 `devices.custom_fit`，连续缩放按自定义边长在本地补充查找表。

原生菜单、设备搜索、快速操作与本地 MCP 使用同一份目录。`set_device` 从固定枚举改为字符串，执行时按实时目录校验。预设 ID 继续有效，未知或已删除的 ID 会在重载前被拒绝。旧 npm 桥的离线目录不会随桌面程序更新。

切换机型时，`simulatorActions.changeDevice(id)` 保存 `settings.deviceId`，等待布局完成，按当前语言调用 `webview.setUserAgent()`，再经 `guest:setDevice` 提交 `webContentsId`、机型、CSS 视口和重载选项。主进程通过 CDP 应用屏幕尺寸、DPR 和触控状态。移动端使用预设的网页视口，PC 的网页视口和屏幕尺寸都使用固定设置或布局实测的 CSS 像素。显式传给 CDP 可避免遮挡或隐藏窗口时网页仍报告旧宽度。切机、切换语言、回滚、拖拽和检查元素都不再为设备参数发起 RPC。

主进程还单独加载并校验一次 `devices.system_info`。Rust 按机型计算屏幕、视口、DPR 和移动端安全区，TypeScript 保留完整回退表。每次使用时补入环境、语言和已应用的 PC 窗口尺寸。网页的 `getSystemInfo` 和旧接口 `device.base.getSystemInfo` 先匹配 Mock，再经 `jsapi:backend` 读取模拟值。旧接口保留历史虚拟 ID 和连字符语言。设备信息面板打开或刷新时通过 `devices:systemInfo` 读取规则覆盖前的值。

网页顶部已扣除状态栏与导航栏，CSS 顶部安全距离为零。带底部横条的设备通过 `Emulation.setSafeAreaInsetsOverride` 保留底部 20px，换机时显式归零。停靠的 DevTools 有独立的 CDP 会话。Electron 44 实测在文档提交时，后接入的会话会覆盖前一个会话的底部安全距离。打开或重建停靠窗口时，主进程在 CDP 队列里重新连接自己的模拟会话，并重放刚生效的视口、DPR、安全区和触摸配置。启动时选中 DevTools 才在 about:blank 等待原生会话就绪，调试器界面可独立加载。无需调用 DevTools 前端的内部 SDK。

主进程启动时读取 `devices.orientations`，校验 26 组横屏几何数据和方向规则。页面配置按 HTML 标签、当前 URL 的 `page-meta`、首个提交 URL 的 `view-meta` 逐项取值。导航开始时先用候选配置调整 CDP，提交时再替换文档状态。SPA 换网址只更新页面级 URL 配置。取消加载时按已提交的文档恢复。有效的 `updateMeta` 经 `guest:orientation` 传方向枚举和当前文档标识。手动方向仅在当前模拟器会话里保留，网页解除锁定后恢复。

手机网页通过 `h5sdk.device.screen.lockViewOrientation` 临时覆盖上述方向。Rust 为手机预设提供竖屏 0°、正向横屏 90° 和反向横屏 270° 的映射，平板为 `null`。自定义机型沿用模板能力，PC 和 iPad 上的旧版接口保留固定回调。shell 通过已有 `guest:orientation` 发送方向枚举、文档和设备标识，主进程只接受当前文档和机型的请求。锁定期间继续记录网页配置。`unlockViewOrientation` 重新应用最新的网页或手动方向，同文档导航保留锁，提交新文档、切换机型或关闭时清除。调用详情只记录生效方向、来源、角度和锁定状态。网页参数不进入 Rust，用户规则仍优先在 preload 命中。

旋转和停靠操作按顺序写入 Chromium。方向、屏幕、视口和安全区写入成功后，主进程统一更新系统信息并通过 `guest:display` 通知 shell。失败时重放上一组尺寸。手机横屏移除 iPhone 状态栏，在刘海机型左右各预留与竖屏状态栏等宽的安全距离，Android 和 iPad 保留 20px 状态栏。横屏适配时交换画布宽高，复用 `devices.fit_zoom`。旋转不改变窗口尺寸、网页 UA、手动分栏及已保存缩放。

默认机型是 iPhone 17 Pro（402×874、DPR 3）；其 59px 状态栏与 44px 导航栏从 guest viewport 扣除，底部 Home Indicator 则覆盖在网页上方，不再额外扣高度或绘制一条独立安全区背景。首次创建的 `<webview>` 先停在 `about:blank`，等主进程完成全部 CDP 仿真后才加载真实 URL，避免首屏脚本读到桌面 viewport 或 `maxTouchPoints=0`；PC 自适应模式还会等待布局并测量 `.gadgetBox.pc`，首屏的 `innerWidth/Height` 与 `screen.width/height` 从一开始就等于实际面板。布局等待正常走双 `requestAnimationFrame`，隐藏/最小化窗口则以 120ms 定时器兜底，避免 MCP 命令永久挂起。若 attach 期间设置发生变化，渲染层按最新稳定快照重新配置；任一 CDP 指令失败时保持 `about:blank` 并重试，不把半应用状态误报为成功。渲染层完成配置并设置 webview 引用后，有启动目标时等首次导航结束或失败，无目标时直接进入本地起始页，再通知主进程把 `/health.guest.attached` 置为 true；重试耗尽时模拟器显示错误和重试按钮。运行中切机由 generation 淘汰旧请求，失败会恢复上一机型及 UA，恢复也失败才回到安全空白页。CDP `Emulation.*` 走 latest-wins 单队列，后到的命令不会被先发出的旧视口盖住；`this.device` 只在本轮 CDP 成功后提交。MCP `failDeviceRequest` 会提升 generation 并打断进行中的 reload。PC `ResizeObserver` 尺寸上报标为 background，对照 in-flight 目标机型而不是已提交机型，不增加显式切机 generation，也不能抢走带 request id 的回执。缩放只改 `<webview>` 的 CSS `transform: scale()`，不改 CSS 视口（E2E 有断言）；PC 机型同样展示 50%–150% 下拉，只缩放窗口外观，测量自适应尺寸时会除回缩放比。窗口尺寸计算见下文。

渲染层顶栏按调试、网络、导航、预览、清缓存、设置和账号分组。机型、旋转与缩放在模拟器列上方的独立工具条。下面左右对齐：左列模拟器画布，右列原生 DevTools。调试器打开时左右栏中间有官方同款 sash：左列默认 `max(410, deviceWidth × zoom + 32)`，PC 为 500；右列最小 300。拖动改左列宽度并写入 `settings.simulatorColumnWidth`，切机型回到自动宽度，双击 sash 也回到自动。左右栏之间是 10px 原生 sash 条（压在 guest 与 DevTools 之上）。菜单或模态与这条缝相交时卸下原生条；弹层保持打开时，列宽、面板或窗口尺寸变化会重新测量，原生条不会盖在弹层上。静止时 sash 标记和壳层 `.resizer::after` 都是透明的，10px 条只负责命中；悬停、拖动和键盘焦点仍画 3px 蓝色。按下只藏标记、不卸 sash，避免 mouseup 丢了之后 ticker 仍跟光标；全窗口透明层按屏幕位移跟手，壳层、分隔线或覆盖层收到主键松开时再次取光标位置，实际列宽有变化才保存。单击、在边界继续向外推或拖回起点均保留自动宽度或原有设置。收起调试器、弹窗遮住分隔线、窗口失焦、取消指针或按 Esc 时取消拖动并通知界面撤销预览。双击和回车恢复自动宽度。窗口拖动只在顶栏的品牌区与控件之间的空白处。模拟器列、状态栏和导航标题不是拖拽区：这些区域若标成 `drag`，GPU 合成下会把盖在页面上的历史和菜单弹层的按下事件吞成窗口拖拽。地址栏、按钮、网页、导航两侧按钮、Home Indicator、PC 尺寸条和分栏缝是 `no-drag`，调试器列不作为拖拽区。`.gadgetBox` 取缩放后的实际尺寸并 `margin: 0 auto` 居中（溢出时自动贴左、可滚动），内部 `.gadget` 保持 CSS 像素尺寸、`transform: scale()` 以左上角为原点。PC 机型默认 `.gadgetBox.pc` 填满列（`calc(100% - 40px)`），缩放时按同一比例缩小/放大视觉框；右下角 28×28 命中区按视觉 1:1（指针位移 ÷ zoom）拖成固定 viewport，拖动时用 latest-only 单飞队列发送 background CDP 预览，松开后才持久化一次。Esc 取消、方向键（10px；Shift 50px；Option 1px）和可编辑宽高输入提供非拖拽路径，「适应」恢复响应式布局。地址历史、机型与缩放菜单都向下展开。设备选择器以机型、系统和屏幕尺寸筛选，单一结果可直接回车切换。

启动时，`window.sizes` 与 `devices.profiles` 并行读取。Rust 为 28 个机型和 6 档缩放计算主窗口目标内容尺寸及最小尺寸，按机型 ID 和缩放百分比索引。主进程用 TypeScript 对照全部 168 项。旧版 sidecar 缺少方法、超时或表内任一值不符时，窗口尺寸单独回退。非预设缩放和自定义尺寸沿用本地公式。

首次启动、切换机型和手动缩放均同步取值。移动端目标高度计入整机高度、52px 命令栏、34px 设备栏和上下各 12px 间距，目标宽度包含 10px 拖动区域和至少 300px 的调试器。最小宽度按原始机宽计算。PC 尺寸栏独占底部一行，切回自适应时先按缩放反算 CSS 像素再交给 CDP。PC 初始内容尺寸为 1180×845，后续只约束最小尺寸。Electron 恢复保存的外框坐标，按当前显示器工作区、原生边框和窗口状态决定是否扩大窗口。后台视口测量不会触发窗口调整。此 RPC 不接收窗口位置或屏幕信息。

「缩放至窗口（仅一次）」扣除画布内边距，通过 `devices:fitZoom` 向主进程提交机型和可用宽高。Rust `devices.fit_zoom` 选择不超过 100% 的预设。若 50% 仍放不下，按宽高分别求整数百分比并取较小值。主进程逐次核对，超时、缺少方法或不匹配时用 TypeScript。适配不放大窗口，也不改变 CDP 视口。低于 50% 的比例只保留在主进程有效设置中，菜单、shell 和 MCP 读取相同的值，写盘保留原比例。切机或手动缩放取消临时值。后续适配、切机、手动选档或分栏设置变更会使未完成的计算失效。旧配置中 50% 到 150% 之间的整数可直接使用，手动菜单和 MCP `set_zoom` 保持六档。

未指定 `zoom` 和 `autoFit` 时，移动端默认自动适应窗口。有 `autoFit` 时遵循显式值。旧配置中只有 `zoom` 时按手动比例恢复，包括 100%。无保存边界时，默认手机首窗按 100% 目标内容尺寸加上实测的原生边框，再限制到可用工作区。已保存的外框不重复加边框。创建主窗口并发起代理规划后，后台请求一次 `window.fit_steps`。首屏可直接使用本地等价表，无需等待约 28 KiB 的回复。表通过校验后按最新自定义机型合并，不覆盖期间的修改。包内自检仍等待 Rust 结果并检查来源。Rust 按移动端屏幕边长去重，生成每个整数比例 1% 到 100% 所需的像素和建议分栏宽度。主进程与 shell 逐项核验，`devices:fitSteps` 不可用或表不一致时使用本地表。固定缩放与单次适应在 1% 至 100% 之间也读取同一行的建议分栏宽度。自定义边长由本地表补齐，PC、缺行或超过 100% 时沿用本地公式。

shell 根据实际方向、扣除内边距的画布高度和分栏可用宽度选出能完整显示的最大比例。固定分栏保留指定宽度，自动分栏先为调试器留出空间，收起调试器时用整个面板宽度。计算不依赖上一次缩放产生的列宽。自动模式沿用默认窗口最小尺寸，不随平板尺寸强制扩大窗口。`split:setLayout` 附带机型和显示比例供 MCP 和诊断读取。自定义机型变更会清空读数，重复布局也先更新读数再跳过分栏绘制。缩放不改设备模拟参数，也不逐帧写盘或请求 sidecar。只持久化 `autoFit` 开关和原手动比例。PC 暂停自动适应，选择固定档位或执行 `set_zoom` 即使数值相同也退出自动模式。

### 2.3 DevTools

调试器右上角按钮通过 `guest:devToolsWindow` 请求分离、聚焦或返回。主进程核对当前 guest，移动同一个沙箱 `WebContentsView` 到 `BaseWindow`，通过 `guest:devToolsPlacement` 通知 shell。独立期间仅由独立窗口调整原生视图，停靠栏继续记录位置。为避免窗口被遮挡后留在旧尺寸，分离期间仅对 DevTools 前端关闭后台节流，返回时恢复。`guest:snapshotDevTools` 不会把独立窗口画到占位区。

创建独立窗口时，主进程读取显示器工作区及本次使用中记下的 `getNormalBounds()`。Rust 通过 `window.devtools_bounds` 算出默认靠右居中的 960 × 760 窗口，或把上次位置和尺寸限制在可见范围内。常规最小尺寸为 460 × 320。可用空间更小时以实际空间为准。主进程核对完整返回值及当前视图，并复查显示器。迟到或异常结果不能改变窗口。收回及聚焦不需要 Rust。仅已连接的前端可以分离或聚焦。新文档提交时取消上次尚未返回的分离请求，即使沿用原生视图且已经重新连接。重建后仅首次连接恢复此前的独立窗口，之后遵照用户的停靠选择。

关闭独立窗口时移回主窗口，收起整个调试器时按既有网络模拟策略保留或结束会话。销毁主窗口或 guest 时主动释放独立窗口和前端。分离状态限本次调试。

调试区展开时，启动偏好 `startupPanel` 决定初始标签，默认使用 DevTools。选择 JSAPI、网络或页面日志时，先采集首个网页的数据，首次选择 DevTools 时再创建可见的原生调试器。模拟网络有需要时仍可提前创建隐藏视图。切换标签沿用同一视图，不写回启动偏好。模拟器准备期间可以修改或取消排队的网址。取消操作只拦截已排队的请求，后续新链接仍能打开。

Toolbar「调试器」→ `settings.showDevTools` → 渲染 `DevToolsPane`（占位 div）→ `guest:openDevTools { guestWebContentsId, bounds }` → `devtools-dock.ts`：
`new WebContentsView()` → `win.contentView.addChildView` → `guest.setDevToolsWebContents(view.webContents)` → `guest.openDevTools({mode:'detach', activate:false})` → `did-finish-load` 后 remove+add child view（使 RWHV 由 hidden 变 visible），再向前端 `insertCSS(THEME_CSS)` + `executeJavaScript(INSPECT_HOOK_JS)`（`devtools-frontend.ts`）。`ResizeObserver`/窗口 resize → `guest:setDevToolsBounds`。关闭 → `guest:closeDevTools` → `closeDevTools()` + 销毁 view。`settings.showDevTools` 默认 `true`（与官方一致，调试器随窗口打开）。

原生占位建立后即可应用机型参数。工作区用 `guest:devToolsFrontend` 区分启动、连接中、已连接和断开。内置页面完成加载时转入连接中，启动和连接共用 10 秒的重试计时。刷新 DevTools 会先隐藏旧原生层、撤销旧连接状态。延迟到达的连接检测只对发起检测的那次导航有效。启动时隐藏原生层，等 `devtools-opened` 再遵照当前标签和弹窗恢复，网络模拟仍单独等待 Chromium 设置默认网络。慢启动时可先查看日志或手动重连。查看日志会将键盘焦点移到页面日志标签。在后台等待的调试器复用现有阶段通知，连接完成后保留标记到下一次选中 DevTools，不切换标签或移动焦点。仅当 macOS x64 进程由 [Electron 确认为转译运行](https://www.electronjs.org/docs/latest/api/app#apprunningunderarm64translation-readonly-macos-windows)时，等待提示和「关于」显示 Apple Silicon 下载入口。意外关闭时解除选择、回收独立窗口，保持调试标签和模拟器文档。若 Chromium 清掉 `navigator.onLine` 覆盖，按当前网页及网络复位代次串行重放生效中的网络条件。断开时取消尚未写入的旧切换。新切换在准备阶段被取消，不影响现有网络模拟的恢复。重连后也会在默认网络信号到达时复核当前模拟。

MCP `get_state` 在 `devtools.open` 报告面板是否打开，在 `devtools.visible` 报告原生视图显隐。使用 `WebContentsView` 时，已连接的目标仍可能由 `isDevToolsOpened()` 报告为关闭。现从同一前端的 `devtools-opened` 和断开事件维护 `devtools.targetOpen`。切换到其他标签或将仍承担离线模拟的调试器暂时隐藏，不会误报断线。

单独刷新 DevTools 会重建其 JavaScript 上下文。在内置调试器页面的 `did-navigate` 事件中通过 `mainFrame` 监听元素选取及首次网络设置，避免等待 `did-finish-load` 错过 `Network.overrideNetworkState`。若原生接口尚未出现，在加载完成时重试。已包装的发送方法不会重复包装。若 Chromium 进入无原生连接的 hosted mode，先等待原目标的 `devtools-closed`，再为同一网页绑定新调试器。3 秒仍未释放时提示手动重连。期间关闭面板或切换网页会使原重连请求失效。原本已分离的窗口在新调试器就绪后才恢复。切换连接时 Chromium 可能额外发出 `online` 和 `offline`。主文档的处理见下文网络模拟说明。

原生 view 永远盖在 DOM 之上，所以凡是要显示在 DevTools 上方的 shell UI（modal、账号菜单、地址栏历史）都要先把 view 藏起来：`useApp.modal`、`useApp.devtoolsCovers`（`useCoversDevTools(open, ref)` 在弹层与 `.devtoolsColumn` 相交时计数）→ `DevToolsPane` 先 `guest:snapshotDevTools` 拿到面板 PNG 画进占位 div 的 `background-image`，再 `guest:setDevToolsBounds { visible:false }`；快照最多等待 100 毫秒，超时先隐藏原生层。切换模拟器或重连后忽略旧截图。弹层关闭后恢复原生画面。同一钩子在弹层与 `.resizer` 相交时增加 `sashCovers`，并在弹层仍打开时随列宽和窗口尺寸重测。`IdePanel` 把 `covered` 放进 `split:setLayout`，主进程卸下 sash；模态本身也算盖住这条缝。

**外观**。切换主题后，Electron 的 `nativeTheme` 驱动窗口、工作区和网页原生 CSS 媒体查询。嵌入的 DevTools 能读到最新颜色模式，但在 Electron 44 中可能收不到变更事件。主进程仅在内置 `devtools_app.html` 调用 Chromium 的 `ThemeSupport.fetchColorsAndApplyHostTheme()`，保留用户的 DevTools 主题、控制台草稿和网络会话。深色的表面色与工作区一致，语法高亮等语义色沿用 Chromium。

**语言**。Electron 就绪后读取一次 `devices.languages`，校验三种选择，遇到旧版、异常或数据不符时回退 TypeScript。工作区以主进程的系统语言为准。指定语言时，主进程在模拟网页的 CDP 队列中设置 `acceptLanguage` 和 `locale`，初次连接和重连也会应用。空 UA 保留设备 UA，恢复系统时清空这两个覆盖值。菜单、JSAPI 和设备信息读取同一选择。DevTools 仅在加载时首次读取偏好且用户未单独设置语言时使用工作区默认值，不写回偏好。更改语言不重建正在使用的面板。

**选择元素**：移动机型开着 `Emulation.setTouchEmulationEnabled` 时，浏览器把鼠标移动/点击转成触摸手势，DevTools 的 inspect overlay 收不到 hover，因而不高亮、点不中（Chrome 自带的 device mode 也是在 inspect 期间关掉触摸模拟）。`INSPECT_HOOK_JS` 包一层 `InspectorFrontendHost.sendMessageToBackend`，看到 `Overlay.setInspectMode` 就 `console.info('[larto] inspect:on|off')`；`devtools-dock.ts` 在前端 `console-message` 里识别并 emit `inspect-mode` → `guestManager.setInspecting()` 临时关闭触摸模拟（`setTouchEmulationEnabled` / `setEmitTouchEventsForMouse`），选完或关掉 DevTools 后恢复。

#### 页面日志与元素选取

原生 DevTools、JSAPI 调用、网络和页面日志共用右侧空间。切到其他标签时隐藏原生视图，保留前端和网络模拟会话。若在选取元素，先让 Chromium 退出选取，收到退出信号再恢复移动端触摸。动作结束时若未收到信号，由主进程兜底，旧动作不能复位新一轮选取。隐藏后迟到的选取通知也要复位。临时打开弹窗或下拉框不退出选取。

`PageConsole` 只监听当前 guest 的 `console-message`。最多 500 条，正文和来源合计不超过 524288 个 UTF-16 单元，单条正文最多 16384 个单元。过滤飞书和 Lark 的登录、开放平台来源，去掉来源网址中的凭据、查询和片段。页面打印的正文按原文显示，超长时截断。日志只存内存。MCP 读取同一缓冲，先按级别过滤再取最近 N 项，保持原始顺序和字段。

对日志来源、超长正文的保留部分、页面来源及网络快照的来源与路径，主进程使用 UTF-16LE 复制保留的码元。V8 的子串可能引用整个原字符串，仅截短可见字段仍会保留大段正文或查询参数。完整的普通日志正文直接使用 Chromium 传入的字符串。网络对比基线复用已经复制的字段。

完整文档提交时更新文档编号。仅同源页面可回看上次加载的日志，页内导航不变。跨来源、身份切换、清除全部网站数据、渲染进程退出和解绑都会清空。清除缓存文件本身不删除同站日志。主进程合并连续通知，`console:changed` 只发送版本、重置代次、文档编号、当前行数、本页错误数和自上次清空以来的累计行数与错误数。清除立即通知，面板暂停时仍丢弃旧快照。应用启动和打开停靠区时不会主动读取消息正文。

仅在选中「页面日志」且未暂停时通过 `console:changes` 获取变化后的记录。面板传入重置代次和已显示的最后一行 ID。主进程返回可复用部分的首尾 ID、数量以及新增行，统计下标对应合并后的整批记录。游标失效时返回完整记录，面板无法核对保留部分时改用 `console:read`。暂停时用最新通知与显示快照的累计差值提示新增量，覆盖已经移出缓冲区的错误。MCP 仍按原接口读取逐条记录。

主进程给同一文档中级别、显示来源、行号和正文相同的记录分配相同编号。正文或来源被截断时不合并，截断标志和分组键只在主进程内存保留。Rust `console.analyze` 接收级别、首条下标、本页标志和每次加载在快照中的首行位置。按最后出现顺序从新到旧排列分组，返回本页与全部计数，以及每段的起止位置、级别计数和最早保留的错误下标。传入 `includeErrors` 时，另以 `errorRows` 返回发生顺序下的所有错误位置。主进程完整比对结果，独立回退 TypeScript，等待期间发生的清空或换页会使旧回复失效。搜索和复制由 UI 按当前快照操作。

日志超出容量后，`console.analyze` 才会附带 `history`。其中 `received` 是自清空以来收到的日志和错误数，`earlier` 是已完全移出缓冲区的加载所占的日志和错误数。Rust 减去保留的条数和错误数，得到整个来源的 `omitted`，再扣除完整移出的加载，只把仍缺失的数量标给最早保留的那次加载。主进程按实际移出行复核，计数只随该次快照返回。切到新的加载时不会继承上次的丢失提示。搜索不推断已移出内容是否匹配。

重复组的 `members` 保存从早到晚的下标，单条日志省略该字段。渲染层用原始日志 ID 记住具体一次，按新快照重新查找下标。筛选计数以匹配的原始条数为准。上下文临时忽略关键词、级别与分组，只展开目标文档，返回时恢复原来的手动选择或自动跟随。超过条数或文本总量限制后，若所选记录仍在则保留选择和键盘焦点，若已淘汰则移除操作入口并提示。

「调用统计」打开时固定 JSAPI 当前筛选结果，排除事件和页面通知。渲染层按加载、调用名、SDK 条件、处理来源、规则行号和版本分组。名称达到截断长度时各自成组。网页下发临时规则时，guest 只给命中记录追加本页内的列表序号，与设置版本分开。`jsapi:summary` 仅接收从新到旧排列的连续组号、状态、可空耗时与回调提示标记，最多 300 项。主进程校验后调用 `jsapi.summary`，与 TypeScript 结果逐项核对。请求失败、程序较旧或结果不一致时沿用本地计算。

返回的成员与最长耗时位置都指向这次快照。只有成功且有计时的调用参与中位数和 P95，最长耗时也包括已计时的失败，并列时取最近一次。逐次查看和定位都使用原记录编号，回调提示独立于调用成败。返回先前列表时保留暂停状态与阅读位置。清空、换页或切换身份会关闭统计并忽略迟到结果。

「同期活动」在打开时分别读取三个缓冲区，读取期间新到的记录可能只在其中一方出现。页面日志、JSAPI 的文档编号和网络导航编号相互独立，时间相近不代表来自同一页或有因果关系。改变时间范围、重新选定基准和刷新详情都保留原时间线。清空任何来源、换页或切换调试身份都会丢弃快照及迟到的分析结果。外部指定的接口查找和失败请求定位优先于旧快照。

展开、切换或刷新原记录时，`ActivityRecord` 只读对应来源。控制台和网络通过 `console:record` 和 `network:record` 向主进程传入编号与原始时间戳（`ts` 或 `startMs`），只取回一条。网络已有快照时复用，否则只分析选中请求的在存重定向链。详情仍以整页最早在存请求为时间起点，省略仅对全页有意义的重叠统计。JSAPI 在渲染进程按编号与 `time` 定位，通常只分析本次调用。页面恢复通知保留本次加载中截至选中项的成功可见性通知。短暂合并连续按键，切换和关闭后丢弃迟到结果。原记录已经移出时保留时间线摘要，读取失败可手动重试。详情复用三个面板的展示与复制逻辑，JSAPI 沿用现有的 Rust 诊断与 TypeScript 回退，编辑规则、登录与模拟控制留在原面板。

`activity:timeline` 只传相对起点、持续毫秒数、来源类别和问题标记。Rust 返回索引，主进程与本地计算逐项比对。关闭或版本较旧时使用 TypeScript。页面文字、网址、方法名和记录编号不进入这次分析。

用户打开「脱敏摘要」时，渲染进程从已筛选的时间线生成独立快照。`activity:summary` 只接收和时间线相同的四个字段及选中项、基准在筛选结果中的位置。基准不可见时传 `null`。主进程校验总量、各来源上限、顺序和位置，再用 TypeScript 核对 Rust `activity.summary` 的计数和行号。旧版、异常或结果不一致时整体回退。

`ActivityShare` 只在本地把固定状态文案、数值码和时间写入预览。切换关键记录与全部记录沿用同一份结果，不重新查询原记录。用户点「复制摘要」才调用 `app:copyText`。返回保留筛选和原详情，快照失效则一并销毁预览。不新增文件、上传或 MCP 接口。

按次查看采用本地文档编号。某次加载没有保留的日志就没有对应分段。面板暂停时可看到比快照更新的文档编号，此时本次计数为零，旧记录仍可按原文档查看。只要没有手选记录，日志和 JSAPI 面板都跟随最新结果。手选后若被筛掉则收起详情、复制及规则操作，定位时保留仍相符的条件。鉴权字段诊断与 OpenAPI 规划共用字符串列表判断，异常列表只提示字段名。诊断不决定请求是否发出。

#### 网站权限

启动时的 `permissions.policy` 只接收空对象，返回自动允许项、需询问项、音视频类型与 12 种选择组合。主进程逐项核对，读不到或有差异时独立回退到 TypeScript。Electron 同步权限检查直接读取内存。联合请求含已拒绝项时立即拒绝，已有允许项时只询问其余项。重叠请求等候同一项的选择后再判断。

`permissions:read` 和 `permissions:change` 核对宿主、webContentsId 与文档标识，网站来源取自主框架已加载的网址。面板仅能阻止或重置，授权必须经过原生对话框。`permissions:changed` 不携带数据。更换文档取消未决请求，切换身份清除所有选择。普通缓存清理保留选择。

JSAPI 剪贴板读写还会验证发起调用的文档与当前授权是否仍有效。主进程等待 Electron 44 的异步操作完成，拒绝把已撤销权限下读取的文字返回网页。已交给系统的写入无法撤销。网页不接触 shell IPC，权限计算与剪贴板内容均不进入 guest 的同步 Mock 回调路径。

#### 网站数据清理

打开清理窗口时记录 guest 与文档编号。主进程的 `guest:siteData` 只接受当前宿主和文档，来源由 WebContents 的 HTTP(S) 地址确定。用 `Storage.getUsageAndQuota` 查询用量，不读键名、内容或 Cookie。缺失值显示横线。`guest:clearCache` 保留原来的显式 `cache` 和 `all`，增加带类型列表的 `origin` 选择，缺失范围不执行。MCP 仍显式使用 `all`。

Rust `site_data.plan` 只收范围和类型。主进程核对完整计划，失败或旧版不支持时用本地计划。单站点按协议、主机和端口隔离。`clearData` 使用 `origin-in-all-contexts` 和非空类型列表，Web Storage 同时处理本地与会话存储。Cache Storage 单独用限定来源和类型的 `clearStorageData`。不传 cookies，不清共享缓存、权限或已保存的 JSAPI 副本。

同一时间只允许一次清理。计划返回、分步执行及重载队列开始和发送前检查当前文档与主框架导航。切页后停止剩余操作，已完成的删除无法撤销。全部清理先清网络和代码缓存，再清 JSAPI 副本与分区存储。分区删除即使抛错也尝试从当前账号重新同步 Cookie。清理中断与已经清理但重载失败分开提示，原生操作不会自动重放。

#### 网页存储

用户从快速操作或清理选项主动进入面板。主进程对 `storage:request` 校验 shell 主框架、网页、文档编号和 HTTP(S) 来源，排除登录和平台站点。通过 [WebFrameMain.send](https://www.electronjs.org/docs/latest/api/web-frame-main#framesendchannel-args) 向指定主框架的隔离世界发消息。网页 JSAPI 桥、远程脚本和子框架不接收面板接口。

- 快照保留在 guest preload。每类最多读取 4096 条，列表只带键名预览和长度，查看值需要单独请求。键名最多显示 512 个 UTF-16 代码单元，值最多显示 131072 个。截短的记录不可编辑，键名截短时也不可删除。首次读取仅将两组长度对发给 Rust。
- 同一检查窗口再次读取时，主进程确认网页、来源、文档及持有者与上次相符。隔离 preload 仅在快照编号一致时按完整键名分区匹配并比对完整值。Rust `site_data.inventory` 额外接收旧行数、配对下标、内容是否不同和列表是否完整。返回按旧行查找新行的映射与三类变化的下标。当前列表或上次列表不完整时仅匹配原行。主进程独立复算、验证和回退，不重发读写。上一版 sidecar 仍能处理首次读取。
- 「去网页操作」保留检查窗口持有者，只在顶栏显示返回入口。模拟器接受输入，原生调试器和分隔条恢复，整窗截图保护继续生效。同一文档内的 JSAPI 弹窗、模拟扫码和图片预览会暂时禁用返回按钮，真实授权确认仍优先接管。返回后重新读取并隐藏内容。删除行仅使用前次的键名预览与大小，没有可用于读写的新下标。成功写入使旧快照失效，新增和更新只按完整键名及长度定位。
- 单条写入执行前，隔离世界以一次性请求编号向主进程同步复核当前文档与有效期，随后在同一任务内比对原值并操作对应存储。新增拒绝覆盖。此复核只服务面板写操作，JSAPI 与 Mock 分发不触发它。超时或结果不确定时不重试。[Web Storage 规范](https://html.spec.whatwg.org/multipage/webstorage.html)没有跨进程锁保证，其他同源页面仍可能在比对后并发写入。
- 切换文档、身份、开始清理或关闭时取消待处理命令并通知 preload 释放快照。MCP 整窗截图在面板开启时暂停，关闭后由原面板在两次绘制回调后确认，取图期间发生切换也丢弃结果。此限制只针对工作区画面，MCP 仍可按原能力直接调试网页。

#### 网页截图

设备栏和「视图」菜单打开独立的截图窗口。只有受信任的 shell 主帧可调用 `capture:page`。主进程验证 webview、宿主和文档标识，把截图排在设备与网络变更之间。只在自带 DevTools 前端临时关闭高亮，完成、取消和出错时都尝试恢复。读取画面有超时限制，原生保存对话框在队列之外。

可见区域直接读取 `guest.capturePage()`。整页按 `Page.getLayoutMetrics` 的 CSS 内容尺寸分块，`capture.plan` 只接收尺寸与模式。主进程检查每块的实际像素和结束时的文档尺寸，再拼成 PNG。单次截图上限为 1200 万像素、单边 16384 像素和 48 块。实际画面能容纳两倍视口且总量允许时优先 2 倍，其他整页使用 1 倍。弹窗只接收预览和尺寸信息，主进程最多保留一个有效的原始 PNG。复制和保存凭当前截图标识执行，保存路径只能由原生对话框返回。关闭、重新截图、文档结束、身份变更或清理时旧标识失效。网页 preload、JSAPI 路由、MCP 的截图接口均不持有这个标识。

关闭预览时，等待原生取图或尺寸规划的任务立即让出队列，迟到的结果作废。已发出的 CDP 操作和高亮恢复仍按顺序完成。

#### MCP 工作区截图

`screenshot` 默认截网页视口，`window` 截主窗口的渲染层，`devtools` 单截调试器。显式请求 `workspace` 时，`captureWorkspace` 在同一次存储检查保护下读取主窗口和可见的停靠面板。两次复核窗口尺寸、面板身份与位置，变化时丢弃本帧。隐藏、分离或暂时停用的调试器不参与合成。检查网页存储或暂时返回网页操作期间，整窗与工作区取图均受限。

`capture.workspace` 只接收尺寸和坐标。主进程复核像素边界并合成 PNG，MCP 随结果返回 `_meta["larto/dock"]`，表示面板在图中的像素矩形或 `null`。发布包自检等待截图弹窗消失和渲染帧更新，再核对 Rust 定位结果和调试器标签栏的像素。官网截图脚本为深浅外观分别使用独立临时配置，检查调试器外观，从同一张工作区图裁出两个局部。

### 2.4 JSAPI 调用

调试面板只从失败的真实鉴权调用提取可选的 `authNetwork`。主进程把 HTTP 错误状态或预定义的传输分类放在 `JsapiBackendResponse.data` 外。401 仍交给会话失效流程。请求在本地超时时保留原有回调错误码，普通业务错误码 20 或 23 不单独作为超时依据。渲染层、主进程和 Rust 都复核路由、结果与错误码，批量诊断不阻塞页面回调。摘要不含原始错误消息、请求值、地址或响应正文。

#### 路由与规则

主进程启动时并行预取 `jsapi.routes`、`jsapi.feedback`、机型目录和窗口尺寸。路由请求通过 navigation 选项读取 6 个界面方法对应的返回、关闭、打开链接操作。校验 35 个主进程方法、34 个界面方法、8 组共 19 个条件方法及主进程方法中的 3 个真实鉴权方法。可信 shell 首次初始化通过 `jsapi:routes` 取得只读表，完整校验后以方法名为键构建 Map，再挂载网页。扫码、指南针、加速度计、持续定位、屏幕控制、方向锁、网页跳转和网络查询按调用时的设备与模拟状态分派。首次加载后 sidecar 退出不影响查表。

接口目录通过可信 shell 的 `jsapi:catalog` 延迟读取。主进程缓存同一个 Promise，Rust 的 `jsapi.catalog` 只接收 `{}`。按桥方法名排序，合并路由和 29 个仅有固定响应的键。3 个真实鉴权方法归入单独分组，共 117 个不重复的桥方法，关联 110 个 SDK 调用名。主进程对照本地路由、`JSAPI_MOCKS` 键名、SDK 别名、回调提示和功能分组逐项校验，缺失或不匹配时单独回退。固定响应内容仍只在 `src/shared/jsapi-mocks.ts` 定义。

`makePhoneCall` 和 `mailto` 的 `contact` 描述列出移动端版本和有序字段。主进程与 shell 都校验完整目录。preload 先用原参数匹配规则，已命中时仍先排队回调。两种调用都只提取白名单字段的类型状态，按固定顺序记录缺失、空白、文本、字符串数组或其他类型。未命中时 `invoke` 附空参数对象和空 URL，命中时 `ruleHit` 不带参数。模拟器按调用时平台和已校验目录生成提示，`jsapi.analyze` 和 MCP 不接收这份字段状态。模板完全由字段声明生成，网页参数和规则内容不参与。

`jsapi-access.ts` 对 `authorize`、`getSetting`、`openSetting`、`getUserInfo`、`startDeviceCredential`、`startPasswordVerify`、`checkWatermark` 七个固定方法沿用相同的规则匹配和消息边界。`accessInput` 只表示 `scope` 或 `authContent` 的类型及空白状态、是否提供 `withCredentials`，其余一律为 `none`。调用时的设备平台和字段状态只留在 shell 内存。真实鉴权保留原始参数，始终绕过 Mock 规则。

目录条目的可选 `callbacks` 字段来自三版 SDK 的规则命中测试，只提示可观察到的网页回调，不参与实际派发。`topic` 用于本地中英文功能检索。选择已保存规则默认按原名试算，手动输入 SDK 名会解析到桥方法。二者冲突时可直接切换，保存内容保持原样。

目录在 7 个桥方法上附带 `events`，每项含事件名和可选的 SDK 监听、取消监听名。监听名只用于搜索和展示，不扩展 Mock 的方法别名。`onNetworkStatusChange` 的注册调用和模拟器发往网页的同名事件按方向分开。菜单点击走已有的 DOM 和同名函数通道。旧版图片菜单沿用导航图片限制，接受纯 Base64 和允许的图片前缀。PC 紧凑栏在仅设置菜单时也显示入口，换页或替换菜单后忽略旧选项。

模拟器发送命名事件后，按 `webview.send` 的结果在本地记录发送成功或失败。排除会话过期通知，检查清空代数、当前 webview 和文档，回调派发不等待诊断。事件行只保留名称、发送状态、时间、次数和可选的导航按钮原序号 0 或 1。连续的定位、指南针和加速度计事件按名称和发送结果合并，保留首次时间，只有次数变化时不重新请求诊断。`jsapi.analyze` 只接收事件类别、状态、空错误码和当前文档标志。事件记录不写入 MCP 调用日志。

旧版 `h5sdk.biz.navigation.setMenu` 会在菜单调用前传入一次未定义的方法。preload 只对真正缺失的方法异步返回原有 1001 错误，不生成虚假的 `undefined` 调用记录。显式字符串 `"undefined"` 仍按字面匹配。旧版关闭、返回、获取语言、锁定和解锁方向在日志 IPC 之前移除参数和结果正文。

界面在本地查找 SDK 调用名，并根据当前设备和模拟开关说明未命中规则时的去向。目录不执行网页调用。`tt.startAccelerometer` 和 `tt.stopAccelerometer` 对应同一桥方法，新建规则时按 `enable` 预填条件。直接桥调用仍按原名匹配。`tt.showLoading` 选中 `showToast` 并预填 `icon` 匹配 `^loading$`，两个隐藏操作都走 `hideToast`。preload 在命中规则并安排原回调后，只为布尔开关或加载图标补充标记，不保留原参数。搜索、规则试算和查看调用不发路由 RPC。

`jsapi.feedback` 同样只收空对象，经 `jsapi:feedback` 返回各平台图标、遮罩范围、默认时长、输入和菜单限制。两份表分别校验，缺失或不匹配的表独立回退 TypeScript。弹窗内容、输入草稿和回调留在本机界面，不发给这两个 RPC。输入框、确认框和菜单共用队列，工作区编辑器优先保留焦点。关闭、替换文档或解绑时取消未决交互。Toast、Loading 与旧版 Preloader 共用一个状态，超时只能移除对应的那次提示。

网页回调分为 SDK 标识、直接函数和具名函数，按原优先级选择。具名函数和 `ttJSBridge` 在[当前网页环境](https://www.electronjs.org/docs/latest/api/context-bridge#contextbridgeexecuteinmainworldexecutionscript-experimental)按实际派发时的名称读取一次。只取固定的执行状态，忽略函数返回值，不等待 Promise。没有主动传入回调时不提示。成功和失败回调同名仅提醒核对注册，已观察到的查找或执行错误优先。订阅每次推送仍尝试派发，同一次订阅仅报告首个具体问题。

`callbackIssue` 沿用 `larto:jsapi`，仅含文档、preload 生成的调用序号和固定类别。宿主按当前文档与序号更新原调用或原规则命中行，已清空、移出或关闭的记录直接丢弃。暂停视图保留原对象，规则编辑另核对行号和最新已提交规则。Rust 只看到已有匿名快照和可选类别，按调用状态生成 `callbackNotes`。独立提示不改变结果、失败数、来源、鉴权判断或复制的摘要。回调名、SDK 回调标识和异常正文不进入这条诊断消息。匹配规则仍使用原始参数，转发调用和写入 MCP 日志时剔除包括 `callback` 和 `onProgress` 在内的顶层回调字段。

页面重载后回调编号会重用。所有需要宿主处理的 `invoke` 和 `result` 同时携带文档标识和调用编号。shell 检查调用所属的文档，preload 在查找回调前丢弃无标识或来自其他文档的结果。文档标识只在桥内使用，不进入 Rust 路由请求、网页参数或 OpenAPI 请求。规则命中仍在当前调用栈完成，回调在微任务之后执行。

主进程在启动和显式写入规则时调用 `jsapi.mock_plan`，只传方法名、启用状态、是否有非空正则及可选的网站和条件编号。同一网站复用请求内的匿名编号。按参数名和正则原文对非空条件去重排序，用首条相同条件的行号表示这一组。Rust 根据方法、网站范围与条件编号寻找最早能覆盖本行的规则，保留跨站点和条件不同的候选。旧版只有 `filtered` 标记时不合并有条件的规则。主进程校验整表，异常时使用本地计算结果。设置页通过 `jsapi:mockPlan` 展示优先级。旧版规则的空正则直接通过，不对值做字符串转换，避免遇到含 `toString` 属性的 JSON 对象时与候选计划发生分歧。非空正则仍由 JavaScript 匹配。

`jsapi:mockTargets` 和 `jsapi:mockTargetsChanged` 仅向可信 shell 提供已提交版本和候选规则原始行号。preload 匹配成功后先排入回调，再发送 `ruleHit`。宿主丢弃其他文档的消息。只有主进程快照的本地命中携带设置版本。网页临时列表的序号只用于区分调用，不参与设置规则定位。打开编辑器时重新核对已保存列表、候选行号、版本、启用状态和完整方法名。网页下发、历史文档、已截断或没有版本的记录均无法定位到已保存规则。文档标识和规则版本不进入诊断 RPC 或 MCP。

从调用记录新建规则只带入方法名。单条编辑器通过 `jsapi:mockEditPlan` 查询插入位置、阻挡草稿的规则和将失效的原规则。主进程校验参数并对已保存规则和草稿使用同一份匿名编号表，再请求 `jsapi.mock_edit`。重新编辑保留行号，新建或复制时排在第一条会覆盖草稿的同条件规则或默认规则之前。「优先使用」仅交换两条方法、范围、条件完全相同的启用规则。网站默认规则只能覆盖同站的规则，全局默认规则覆盖其后同方法的所有网站。计划不含条件表达式、输入样例和响应正文，结果与本地推演不一致即回退。试匹配将草稿暂时插入副本，使用与 preload 相同的 JS 正则逻辑。单条和批量编辑均需明确保存。中途切换弹窗仅保留内存草稿，重新打开设置可恢复。检测到其他写入已改变列表时阻止覆盖。

试匹配和网页命中使用同一个 `matchMockRule`。只有试匹配请求检查过程。每行记录原位置、首个失败条件编号和原因，命中后只标注其余同名规则未检查。没有将样例发给主进程或 Rust。渲染时先核对规则快照再读取行号，避免删行或替换列表时使用过期结果。试匹配网站与草稿生效范围分别保存。

独立 `mock.match` 用 Rust 筛选同名、启用且来源一致的行，遇到无条件规则即停止收集。需要执行正则时通过管道将条件组和参数送入 `--mock-filters` 子进程。该进程只读一份输入并返回首个命中位置或空值，不打开配置文件，也不分派其他请求。父进程限时一秒，超时终止并回收进程。父进程中断时，子进程仍会在启动约三秒后自行退出。正则超过解析上限或执行超时均返回错误，避免错选下一条默认规则。后续调用可继续。此限制只对独立接口生效，编辑器及网页依然使用 JavaScript 正则。

批量编辑由 `MockBatchEditor` 在停笔后检查 JSON。校验器检查对象内重复字段、转义后的同名键、无法准确往返的数字及字符串形式的嵌套响应。编辑器保留一份已保存规则和一份原文草稿，`jsapi:mockBatch` 和 Rust 的 `jsapi.mock_batch` 仅收到当次共用的两列整数编号，分别表示网站、接口和名称的组合及规范化后的完整内容。按完全相同的行优先，再在各组内按先后配对。移动判断只比较配对行的相对顺序。仅追加模式按原始输入顺序选取未出现过的内容。主进程核对计划，不支持、超时或结果不一致时回退到 TypeScript。页面规则匹配和回调时序仍由 preload 掌握。

保存中切换弹窗，草稿对象保留忙碌状态。只有提交它的请求可以结清该对象。失败后可重试，没有待保存的规则时仍可直接启停或排序。批量编辑不会在失焦、切换标签或退出设置时保存，关闭应用会丢弃未保存的草稿。

`settings.normalize` 只接收当前变更的普通偏好字段。Mock 规则单独规划，避免 Rust JSON 对象排序改变网页可观察的键顺序。主进程以序列化内容比较是否刷新规则快照，持久化仍由现有存储通道写入完整设置文件。两种编辑入口均拦截解析后非有限的数字，防止重启后变成 null。

网站规则只接受规范的 HTTP(S) `origin`，省略表示全局。单条编辑固定选中时的网站，批量编辑拒绝无效来源。存盘时用 `{ siteRule: rule }` 包裹限定网站的行，旧版桌面程序读取时因缺少顶层方法名而跳过，避免误当全局生效。旧版程序重写文件可能丢失这些规则。全局行和设置页 JSON 格式保持不变。启动快照和保存后的更新按主帧地址筛选，保留原行号，即使本站没有规则也会发空列表。ready 补发关联文档标识，不能作为编辑命中的版本依据。preload 在匹配前再次检查当前文档的真实来源，网页临时规则也遵守这一限制。

每个文档的 guest preload 在暴露桥前通过 `larto:guest-mock-snapshot` 登记隔离上下文生成的文档标识并同步读取一次候选规则。这个通道仅接受当前 webview 主帧，只返回内存数据，不碰磁盘和 sidecar，也不暴露给网页或 shell。首次读取失败时保留异步 ready 下发路径，此时页面最早的内联调用可能早于下发。保存成功且规则内容改变后，主进程向当前 guest 推送新版本。旧版本和重复版本被忽略，主题、历史等变更不会覆盖网页自己的列表。

页面调用桥后，guest preload 先处理 `$syncMockList`、`$mockListUpdated` 和用户规则。当前调用栈完成替换与匹配，回调通过零延时定时器交付。同一轮中连续替换列表时，每次调用使用发起时的规则。`scripts/fixtures/guest-routes.mjs` 在第一次回调触发前换表，检查旧响应、条件响应和默认响应各自的值及回调顺序。未命中才 `sendToHost('larto:jsapi', {kind:'invoke', id, ...})`。渲染层在捕获当前文档代次前同步分类。路由不逐次调用 sidecar，不发送页面参数、网址或会话信息。

Android 桥接受 SDK 的 `init` 和 `onFailed`。PC 桥只代理调用函数，页面可在自己的包装对象上注册方法。导航栏同时支持 SDK 的左右 `items` 对象和内部扁平数组。自定义按钮经 `ttJSBridge.subscribeHandler` 返回对应的事件名和按钮 ID。显式隐藏右键时不补「更多」。SDK 清空左侧列表时，iOS 保留系统返回键。PC 只在页面指定操作时显示自定义按钮，保持预览视口尺寸。单独设置文字菜单时可从 PC 模拟器工具栏打开，选择后通过原有 `onMenuItemClick` 文档事件回传 ID 与文字。取消不会派发事件。同文档导航保留按钮。换文档时默认重置。

#### 可选的网页跳转预览

`openSchema` 默认为固定 Mock。用户开启后，`webPreview` 条件路由在未命中规则时走 `jsapi:backend`。主进程只依据当前 guest、宿主和文档确定来源。只接受不带凭据的完整 HTTP(S) 地址，不调用系统外部处理程序。确认框只显示两个规范化来源，默认取消。

`jsapi.preview_size` 只收到平台与尺寸。PC 以主窗口为默认值，按 640 × 480 下限和屏幕可用区域限制大小。移动端按模拟视口计算，不采纳 PC 选项。主进程校验回包，失败时用本地结果。确认后重新核对来源和文档，建立独立非持久分区并应用代理。子窗口没有 preload、Node、弹窗、下载或设备权限，导航与重定向限于确认过的同一来源。标题由主进程固定，加载完成后才通知成功。文档失效、身份变化或 `jsapi:closePreview` 会中止待确认请求并销毁窗口。

确认后，配置独立分区代理和加载网页共用 15 秒期限。关闭预览时，尺寸计算、原生确认、代理配置或网页加载中的等待都会结束。取消返回 1002，超时返回 1014。已提交给 Chromium 的代理操作可以在旧分区完成，迟到结果不会创建窗口或撤销后续请求。

首个文档还在加载时，如果脚本发起同源替换，Electron 会以 `ERR_ABORTED` 拒绝第一笔 `loadURL`。此时继续观察原窗口，不重新发送请求。每次跨文档主框导航都清掉前一页的提交标志。首个文档和替换页都必须同源提交并发出主框 `did-finish-load`。子框架改变锚点时，`loadURL` 可能提前兑现，主框响应此时仍可能中断。失败页的完成事件、子框架载入和旧文档的中止均不构成成功。

主进程仅在 `JsapiBackendResponse.data` 外附带可选的 `previewIssue` 分类。渲染层只接受本地 `openSchema` 主进程失败记录。调试面板通过既有 `jsapi.analyze` 批量诊断，主进程和 Rust 校验路由、状态与错误码。旧版或回包不一致时由 TypeScript 复核并提供提示。网址、响应头、原始错误、代理配置和回调参数均不进入诊断请求。网页和 MCP 不接收诊断字段，网页回调不等待诊断。

#### 导航按钮与点击事件

`jsapi.feedback` 在启动时计算各平台的右侧按钮顺序、左侧清空行为和图标文字策略。主进程和 shell 都核对完整策略。旧版本缺字段时仅交互反馈策略回退。SDK 嵌套参数最多每侧两个按钮，逐项校验标识、显示内容与图片前缀。只对 iOS 的右侧双按钮应用反序，传入 `iosRightItemsFlipped: true` 可按原顺序渲染。实际排列和键盘焦点顺序保持一致，点击使用原始数组索引。保留内部扁平数组、显隐开关和 PC 文字兼容入口。PC 同时提供图片和文字时，文字作为可访问名称。

显式 `autoResetNavigationBar: false` 仅在同源 HTTP(S) 文档间保留左右按钮，依据提交后的最终网址判定。标题、菜单和订阅不继承。切机、切换身份、页面关闭、加载失败和进程退出时清空配置。按钮、菜单和离开确认取消事件带有目标文档标识，preload 在分发前检查。会话过期事件仍按会话通知。诊断面板只记录顺序、保留及 PC 文字兼容提示，MCP 日志省略标题、按钮和图片内容。

#### 其他调用路径

- `main`：`invoke('jsapi:backend', ...)` → `jsapi-backend.ts`（`config` → `openapi.verifyJsapiSignature`，需要登录；未登录返回 `99991691`）。`requestAccess` 优先读取 H5 SDK 的 `appID`，兼容 `appId`。`requestAuthCode` 读取 `appId`，兼容 `appid`。前者先 `POST /authen/v1/get_auth_info_inner`：`auto_confirm && code` 直接返回；否则 `consent.ts#ConsentBroker.ask()` 发事件 `jsapi:consent {id, info}` 让 shell 渲染 `ConsentModal`（与官方 passport `AuthzModal` 同款），用户点「授权」→ `jsapi:consentDecision {id, accept}` → `POST /authen/v1/confirm_inner`（同一份参数）取 `code`；取消/Esc/180 s 超时/窗口关闭 → `20047`。
- `shell`：写入 `useSimulator` 状态 → `JsapiOverlays`/`NavBar` 渲染，用户操作后回结果。
- `mock`：`jsapi-mocks.ts` 固定值（与官方一致）。`config`、`requestAuthCode` 和 `requestAccess` 保留给真实鉴权，导入规则和 guest 的规则分发均检查这三个方法。

结果经 `webview.send('larto:jsapi', {kind:'result', id, data, ok})` 回 preload → 调 cb。经过渲染层的调用通过 `invoke('jsapi:log', entry, revision)` 进入主进程环形缓冲（MCP `get_jsapi_log`）。顶层文档提交时，renderer 提升 document generation，主进程同时作废旧授权请求（包括仍在等待授权信息的请求）：未完成的结果不再发给新文档，进行中的 `requestAccess` 弹窗按拒绝结算。开放平台 HTTP 401 / passport 过期码映射为 `99991691` 并触发 `account.refresh()`，不再伪装成网络错误 `1014`。

shell 绑定时读取一次 `jsapi:logRevision`。调用开始时记下当次日志版本，回包先发给网页，记日志时再使用该版本。主进程清空 `get_jsapi_log` 缓冲并递增版本后通过 `jsapi:logCleared` 通知 shell 清理当前或暂停中的快照。触发条件为 `jsapi:clearLog`、切换调试身份或清除所有网站。版本不匹配的迟到日志不入库。`jsapiLogEntry` 在 shell 发送前和 MCP 入库前各过滤一次，覆盖 `openSchema`、位置选择、聊天和文档等固定响应。只处理日志副本。每个日志版本只允许一笔 `jsapi:log` 在途。单条记录仍可直接发送，等待确认时按应答顺序积累最多 300 条，随后每批最多发送 32 条。日志清空后立即丢弃旧版本的等待队列，已发送的旧版本由主进程拒收。普通条目按 UTF-8 格式化 JSON 限制为 4 KiB，另限制结构深度、字段数与方法名长度。超限或不可序列化时记录 `payloadOmitted`，省略参数及结果正文。真实鉴权等私密方法直接去掉正文，原有回调与页面本地规则不等日志。

#### 振动提示

`jsapi.feedback` 中的 `vibration` 表将 `vibrateShort`、`vibrateLong` 和 `device.notification.vibrate` 分别映射到一、三、两次视觉脉冲。提示保留 1.6 秒，连续同类调用更新计数。数值只控制界面。旧 SDK 的 `duration` 不参与计时。规则命中仍在 preload 结束，未命中时保留原固定 Mock，先向网页发送结果，再更新提示。三个方法在日志 IPC 和 MCP 入口都移除参数及结果正文。

`attachJsapiHost` 同时检查当前文档、preload 报告的可见性和模拟器前后台状态。切到后台、换身份、切设备、离开文档或关闭会清除提示。同一前台文档切身份后仍可发起新调用。界面只更新设备栏和设备框外侧的阴影，缩放、命中区域和 Toast 通道互不影响。调用详情保留提示类型、脉冲数与调用时的显示状态，诊断 RPC 仍只传已有的分类与结果。重看仅允许当前移动网页在前台触发，不调用网页、发送事件或写入调用记录。

#### 模拟扫码

设备栏和调用详情共用工作区的 `scanEnabled` 开关。关闭时保留 69 条静态路由和官方固定值。开启时在同步分类函数中把 `scanCode`、`biz.util.scan` 交给 shell，试匹配与实际分发使用同一开关。preload 命中的用户规则仍然优先。两种方法的 JSAPI 日志均丢弃参数和结果正文。身份切换通过 `guest:identityChanged` 撤销扫码并停止 JSAPI 定位，页面切换沿用文档代次和弹窗清理。

扫码框显示已加载 HTTP(S) 页面的来源。用户选择、拖放或粘贴的本地图片在 shell 解码，按比例缩到最长边 1280 像素并转成 8 位灰度。`scan:decode` 仅接受可信 shell 的当前文档。主进程通过独立短时 sidecar 发送 `scan.decode`，不传文件名、URL、路径或登录数据。单独的进程防止图片识别阻塞设置和鉴权。超时、未识别、旧版或禁用 Rust 时按需启动 TypeScript Web Worker。两条路径都校验码型，最多返回 8192 个 UTF-16 码元。确认前网页没有结果，返回时只给文字。扫码内容不会自动打开或保存。

#### 模拟亮度与常亮

启动时只用空参请求一次 `devices.backlight`，由 `devices:backlight` 交给 shell。Rust 将 0–100% 对应到预览用的 sRGB 通道增益，最低保留 2% 的线性白色亮度。每端都核对所有档位和跨页保留策略。只对模拟器中的 webview 元素应用 CSS 滤镜。网页原始像素、工具栏和设备外部均保持原样。

手机和平板预设开启后，`setScreenBrightness` 写入 0–1 的有限数，`getScreenBrightness` 同步读回原值。只在渲染时使用整数档位。手动滑块更新基准值。hash 变化时保留当前状态，文档替换后 iOS 保留亮度、Android 恢复基准，常亮和待机均清空。关闭与重开之间根据网页文档标识阻断旧定时器写入。切换调试身份或设备时关闭模拟。参数和返回正文不进入 JSAPI 日志。

`setKeepScreenOn` 只更新当前页面的模拟请求。测试待机时，有常亮请求则保持点亮，否则暂时屏蔽网页输入与网页弹层。唤醒后原弹窗可以继续操作。没有系统电源管理调用或自动休眠定时器。开关关闭、PC 或命中自定义 Mock 时沿用原有优先级。

#### 模拟加速度计

`jsapi.routes` 将 SDK 的 `enableAccelerometer` 交给 shell，布尔值 `enable` 区分启停。PC 预设返回 1001，移动预设非布尔值返回 104。直接调用 `startAccelerometer`、`stopAccelerometer` 时默认沿用固定响应，移动预设开启模拟后走条件路由。preload 先匹配自定义规则，命中后不改变订阅。JSAPI 详情只保留启停方向，日志不记录这些方法的参数或响应正文。

主进程启动时只请求一次 `devices.accelerometer`，由 `devices:accelerometer` 交给 shell。两端核对 100 毫秒间隔、40 组倾斜采样和 12 个摇动偏移，异常时使用 TypeScript。shell 先发一次回执再记住当前文档的启动请求，模拟开启且处于前台时才启动唯一的定时器。preload 检查文档标识与可见性，通过 `ttJSBridge.subscribeHandler` 派发 `onAccelerometerChange`，数据仅含三个数值 `x`、`y`、`z`。SDK 自行管理监听器。读数不进入日志或 RPC。

面板保留最近 30 个读数，后台暂停且丢弃未完成的单次摇动。停止、换页、换设备、切换身份、关闭和解绑均清理旧订阅，同文档导航保留。重开期间必须等新文档就绪，旧页面无法提前恢复订阅。

#### 模拟指南针

主进程在启动时向 Rust 请求一次 `devices.compass`，通过 `devices:compass` 交给 shell。两端分别核对 200 毫秒间隔、60 个转圈采样点和 40 个摆动采样点。偏移量单位为十分之一度，基于起始角度计算，整圈回到原值。表缺失或校验失败仅影响这一项，由 TypeScript 生成等价轨迹。角度、网页和回调编号不进入该 RPC。

前台时，网页未被规则接管的 `startCompass` 先得到一次回执。shell 在当前文档记住启动请求，只有移动预设显式开启模拟时才创建定时器。已注册的监听器因此可以在调试中途开始收数。重复启动共用一个定时器。切到后台暂停，返回时继续。手动改角度会切回固定方向。停止、身份或设备改变、关闭和文档替换均取消旧订阅，同文档导航保留。命中自定义 Mock 的调用在 preload 处理，不启停模拟。

事件只含 `direction`。preload 核对当前文档标识和可见性后，按 `onCompassChange` 交给飞书 SDK。监听器的增删由 SDK 处理。方向事件不进入调用日志，启动和停止的参数及返回正文也不会出现在 MCP。


#### 模拟定位

设置窗口将经纬度、可选的精度、`simulateLocationUpdates` 和 `syncBrowserLocation` 两个独立开关作为同一份草稿并一次保存。精度单位为米，允许 0，未填时沿用 65。侧车通过 `settings.normalize` 规范化设置，结果有差异或旧版缺少字段时由主进程按本地 schema 校验原始补丁。`getLocation`、`loadLocation`、`device.geolocation.get` 和 `device.geolocation.start` 均读取已保存的坐标。未配置时返回 1001。仅在开启网页同步时，`getLocation` 额外返回 `type: 'wgs84'`、`horizontalAccuracy` 和毫秒 `timestamp`，不做坐标转换。

手机、平板开启「模拟飞书持续定位」后，同步路由把 `startLocationUpdate` 和 `stopLocationUpdate` 从固定 Mock 切到 shell。默认值、PC 预设、69 条静态路由、三项鉴权和 preload 的规则优先级保持原状。Rust `location.updates` 启动时提供三种状态对八种事件的处理方式和 5000 毫秒间隔。主进程和 shell 各自核验，异常仅回退该表。变更身份时，主进程先通知停止订阅再广播设置，shell 也会检查同一批变更中的环境和身份字段。

每份文档最多一条现代订阅。先按调用编号应答，再通过 `ttJSBridge.subscribeHandler` 按事件名派发。只发送给原文档，隔离 preload 在隐藏期间拒收。监听器增删由 SDK 管理。前台首次启动、坐标或精度改变、恢复前台时立即读取最新生效值。后台暂停计时，清空坐标则结束订阅，只有前台发一次 `onLocationChangeError`。关闭开关、换设备、换文档、切换身份或关闭网页均结束。新旧 JSAPI 的停止调用相互独立，均不干预浏览器 `watchPosition`。

浏览器定位默认不覆盖。启动时读取一次 Rust `location.policy`，比对全部 16 种转换，失败时独立使用本地表。只有模拟网页的 CDP 接收坐标。开启同步后，使用 `Emulation.setGeolocationOverride`，清空时发送空对象以模拟位置不可用。关闭同步时，先撤销所有来源的定位允许和待决请求，保留拒绝与其他权限，在当前文档继续覆盖为不可用。下一次主文档提交才清除覆盖，地址栏片段和其他同文档跳转不释放。模拟期间仍走网站权限检查。`location:status` 和 `location:changed` 只向 shell 提供状态及策略来源。

重新停靠 DevTools 时保持定位所用的调试连接，仅给当前目标追加负责 CSS 安全区的子会话并移除旧子会话。否则 Chromium 会在刷新时用停靠面板的默认值覆盖底部安全距离。模拟写入失败或调试连接中断时阻止新定位请求，下一次文档提交时重试。外部调试器、Sensors 或操作系统可能改变已有订阅的行为。定位模拟不能用作系统隐私隔离。

旧版 `device.geolocation.start` 首次成功后，shell 每五秒读取最新生效值，沿用原调用标识推送。停止、清除定位、切换身份、关闭网页或替换文档时取消定时器并使尚未完成的启动请求失效。若原文档仍在，发送 `endLocation` 让 preload 释放回调。定位结果、推送和清理都核验文档标识，避免页面重载后误用同号回调。命中自定义规则时仍沿用 preload 的本地处理。

#### 调用日志与诊断

三项真实鉴权、设备信息、页面通知、离开确认、剪贴板、对话框、定位、网址、文件和图片预览等在发出日志 IPC 之前丢弃请求参数和响应内容，只保留方法、时间、处理方、成败与数字错误码。主进程在 MCP 日志入队前重复这一检查。网页规则仍在 preload 同步匹配，排入原回调定时器之后才向 shell 发送不含请求或响应的 `ruleHit` 消息。该消息不触发宿主调用，不进入 MCP。

切换调试器标签保留筛选、暂停和选中项。JSAPI 详情在 shell 内检查鉴权字段，记录只保留固定字段名称及脱敏检查结果，复制摘要复用选中行的固定名称、状态和本地化提示。参数值、网址、动态键和原始错误信息都不会进入摘要或诊断 RPC。字段检查不影响真实调用。即使标签页已隐藏或暂停，文档切换仍立即清空当前状态或将已显示的记录标为先前页面。身份切换直接清空，新旧页面的登录和设备控制入口相互隔离。

仅在 `config` 分发时，隔离的 preload 取同一条 `location.href` 与导航条目中的文档地址比较。两边都按第一个 `#` 截断，保留原始查询顺序、重复项与编码。发送的附加字段只有 `signChange` 的路径或查询类别。缺少导航记录时跳过比较。真实请求沿用调用时的网址，不改签名输入。`requestAccess` 的非字符串 `state` 只记录 `nonTextState` 标记。

shell 在接收请求时计算 `signClock`，保留类型标记或截断至整分钟并限制在正负 11 内的时间差，不在翻看记录时重新计时。`jsapi.analyze` 验证类别与路由的对应关系，并对至少 10 分钟的偏差给出核对提示。新增的 `authNotes` 按原始行号关联，只有出现提示时才返回，不改变主错误、筛选计数或 `configIndex`。旧版无法解析或返回不符时，该批由 TypeScript 分析，不重新发送鉴权请求。

应用 ID 仍按后台实际取值的大小写和空值优先级处理。shell 仅在方法名与问题类型匹配时记录 `appKeyIssue`，区分未识别的大小写与两种受支持写法的值不同。`jsapi:backend` 的内部结果在 `data` 外附本地中止原因 `authStop`。宿主分开传递诊断和网页结果，服务端消息、错误文案和网页参数均不能设置原因。只有真实鉴权路由失败且编号为 `20047` 才接受原因，超时、拒绝、弹窗不可用和新请求替代还要求 `requestAccess`。未给原因时保留通用建议。发送给网页的只有原结果，MCP 沿用原脱敏记录。

右侧「JSAPI 调用」标签页隐藏原生 DevTools 视图并保留其会话。shell 内存最多存 300 条调用摘要。面板每 250ms 检查一次快照，单批完成后才检查下一批。未打开、暂停刷新或数据未变化时不发 RPC。切换标签时保存首个可见调用的 ID 与行内偏移，返回时复用未变化的记录和分析。暂停或查看上下文时按快照最末序号与上次清空点中较大的一个统计新增记录，超过缓冲上限时另报移出条数。保留跨页记录时也保留原快照的计数起点。原调用完成和同一行的传感器次数变化不算新增。`jsapi:analyze` 提交来源类别、状态、数字错误码和当前页面标记。本页成功的可见性通知额外携带 `hidden` 或 `visible`。授权请求附带 `authFlow` 枚举 `access` 或 `code`。签名校验沿用独立的 `config` 类别。Rust 返回统计、当前页面最后一个 config 的下标、成对出现的可见性通知下标和逐行排查建议类别，TypeScript 校验并回退。shell 用本地单调时钟计算两次通知的间隔。每次清空或新文档提交后忽略旧批次。跨页保留时未结算调用标为中断。已失效文档的结果不投递也不作为成功写进 MCP。网页弹窗随页面重置时取消，不模拟点击首个按钮。

`jsapi.analyze` 同时生成 `byFilter`，分别列出失败、鉴权、Mock、页面通知和发送事件在本批中的位置。失败可以与来源分类重叠。主进程对照 TypeScript 检查完整结果。shell 先在本地匹配搜索词和目录目标，再按下标取交集，统计各类数量。目录来的事件、同名监听注册在切换分类时保持区分。手输搜索可以同时匹配两者。顶部 `config` 按钮只定位当前文档最近一次仍在列表里的签名调用。若本页签名记录已全部移出，则禁用并显示「已移出」。

`jsapi.analyze` 按失败记录的数字错误码生成 `byCode`，另按已校验的鉴权 HTTP 状态生成 `byHttp`。值为从早到晚的快照位置，空表省略，旧版缺项或结果不一致时采用 TypeScript。搜索只在渲染层进行，纯整数及 `code:` 匹配完整错误码，`status-code:` 匹配 HTTP 状态。选择器保留方法文本和当前分类，选项计数不受待替换的数字条件影响。

`JsapiTrace` 仅保存全局和最早保留的那次加载的移出计数。每次移出记录时更新计数，跨越加载边界则重置局部计数。合并的传感器事件只占一条。面板在请求分析前同时取得列表和计数，暂停、查看前后调用与调用统计共用各自打开时的快照。保留日志换页后，仅核对原快照与仍然保留的行，新排队的记录不提前纳入统计。移出计数不进入 RPC、MCP 或设置文件。

当快照包含上述七种模拟调用时，`jsapi.analyze` 对相关的 `fixed`、`rule`、`pageRule` 行额外接收 `accessMock: true`。Rust 返回这些行与所有 `config`、`auth` 行按原序合并的 `accessReview`，原有的鉴权分类仍只统计真实鉴权。无标记时省略新字段。旧版或错误结果仅影响相应批次，TypeScript 在本地重算。面板用选中行的加载代次过滤，切换至真实鉴权时优先定位之后最近的一次，若没有则定位末条。没有真实鉴权记录时禁用该筛选并解释原因。

每次清空或提交新文档会增加本地代次，追加记录时保存当时代次。查看前后调用或鉴权顺序时，shell 固定当时的快照，按发起顺序展示相同代次的记录。进入对照时保存加载代次，独立于发起对照的那一行。换页后即使首行已被移出，仍按原代次和顺序筛选，当前选中项移出后才提示重选。离开后恢复原搜索、筛选、选中 ID 与暂停状态。跨页保留时原页面的记录会标为历史，身份变化后清空。实时列表中选中的记录被淘汰后不再回退到第一条，暂停期间被淘汰的规则命中不能继续编辑原规则。搜索词、记录 ID、加载代次和方法名不进入诊断请求。

#### 页面通知与退出

设备栏通过 `guest:visibility` 模拟网页进入后台与返回前台。仅主窗口的可信 shell 主帧可操作，主进程核对 guest 类型、宿主、WebContents ID、文档标识及布尔参数。Electron 44.1.1 没有公开的单网页可见性设置接口。参考[同版本的通知路径](https://github.com/electron/electron/blob/v44.1.1/lib/browser/guest-view-manager.ts#L185-L190)，私有调用限定为当前 guest 主帧的 `GUEST_INSTANCE_VISIBILITY_CHANGE`，没有对外暴露通用消息发送能力。

隔离 preload 在 `visibilitychange` 时读取 `document.hidden` 和 `document.visibilityState`，用已有网页桥回传文档标识和布尔值。收到同一文档的确认才切换画布。接口不可用或 2.5 秒内未确认时提示失败，切后台超时会尝试恢复可见。网页、弹层、停靠调试器保持挂载，后台画布禁止输入。同页历史保留模拟，真实可见通知、跨文档提交、渲染进程退出和关闭网页会结束模拟。飞书 SDK 是否上报由网页自身决定。这里不模拟系统调度或进程挂起。

guest 通过 `ready` 标识当前文档。`updateMeta` 更新标签中的侧滑和方向选项，`pageshow` 与 `visibilitychange` 记录页面状态，不重放 SDK 缓存中的导航栏和离开确认。页面筛选显示通知类型、标签数、侧滑和方向配置的来源及取值。`enableLeaveConfirm` 的文案只用于当前文档的弹窗，详情仅显示作用范围。跨文档时清空网页级配置，同文档换地址时保留已开启的确认，撤销仍在等待的旧提示。

模拟器返回、关闭或移动端左缘右滑时，shell 调用 `jsapi:exitPlan`。主进程只把平台、手势或按钮、历史是否可用、三级侧滑选项和确认开关传给 `jsapi.exit_plan`。无法获取可信结果时回退 TypeScript。文档、地址或确认配置失效时丢弃迟到的动作。弹窗和取消事件仍在 shell 与 guest 之间处理。网页接管的左键、网页主动导航和工作区历史不走这条路径。

### 2.5 登录

未登录时 AccountMenu 只是一个「登录」按钮，点击直接 `account:login`（不再先展开菜单）→ `account.ts#login()`：子 `BrowserWindow`（`parent` = 主窗口，独立临时 partition `login-*`）按当前品牌和界面语言选择入口，注入官方相同的 CSS 让扫码区适配窄窗；监听导航到 `loginSuccessPage` → 读取该 partition 的 Cookie（`session`、`sessionList`）→ `loadAccount()` 调 `passport /accounts/web/user`（当前身份）、`/accounts/security/user/web_list`（已登录身份）、`/accounts/security/user/user_center`（全部绑定身份，未登录的标 `isLogin:false`）得到用户与租户 → 主进程通过 `safeStorage` 加密 Cookie，交由 `larto-sidecar --account` 写入 `account.json` → 同步当前 guest Cookie → 广播 `account:changed`。顶层页面通过 `#mode=account` 接管时，在当前品牌的同一 Cookie 域和路径读取凭证对，读取及校验期间会核对账号代次、环境和发起接管的顶层文档；profile 成功返回后才提交。接管的原始 Cookie 作用域和根域镜像一同随账号轮换、退出清理。

登录入口在启动时通过 `passport.login_routes` 一次性读取。返回四个固定的网址，必须与 `buildLoginUrl` 本地生成的整表一致。实际回调网址与任何 Cookie 都不会进入这个请求。顶栏、JSAPI 鉴权提示和 PC 预览复用 `account:login`。已登录时直接返回当前状态。等待代理和首屏时显示 `preparing`，子窗口调用 `show()` 后进入 `waiting`，此时才可聚焦。拿到会话后在 `confirming` 阶段核对账号和租户。以上阶段可取消。账号提交后到 Cookie 同步结束，主进程向工作区发送 `syncing`，隐藏取消入口。MCP 仍只报告 `signingIn`。登录时保留设备 Cookie 的 SameSite，处理切租户后的合并 Set-Cookie 时按字段边界取值。

登录请求在等待代理切换前占用本次尝试。重复点击只聚焦，`account:cancelLogin` 即使在窗口首次显示前也能撤销等待，过期的资料请求不能提交。首次导航由带版本检查的 `loadURL` 处理，后续主文档加载失败、进程退出、超时和 HTTP 错误会结束本次尝试。子框架、XHR 和已被新导航取代的请求不触发主文档失败。诊断向 `network.analyze` 传递固定错误常量或 HTTP 状态，时间字段为零，主进程复核后才向界面提供分类。

网页调用 `config`、`requestAuthCode` 和 `requestAccess` 时，主进程在读取会话前核对 shell、webview 和 preload 同步登记的文档编号。网络发包及返回时继续查验文档、授权版本、环境与工具会话。切换账号、环境或调试身份会取消正在等待的授权。网页身份模式下，按 accounts、passport、根域的顺序选取同作用域的完整 Cookie 对。选中的域或更高优先级域发生变化时，立即撤销授权并使旧读取失效。仅低优先级域变化时仍清空原有调试记录和文件引用，保留授权。

`requestAccess` 在调用开始时取得独立序号。后发请求立即关闭旧弹窗，旧回复不能重新拉起弹窗。发送确认请求前、异步返回时均核对序号。已发出的请求无法撤回，失效结果不交给网页。模拟器关闭后底层 webview 仍在运行，shell 会调用 `jsapi:cancelPending`，直到新的文档报告就绪前都不再转发三种鉴权调用。

授权框的网站来自当前 guest 的 HTTP(S) 来源，不使用网页传入的跳转参数。主进程同时通过计时器和收到决定时的时钟检查三分钟期限。仅布尔值 `true` 能触发自动授权或同意。手动授权需要可显示的应用与账号，有请求范围时也需要可读的权限列表。缺少有效授权码返回 `20050`。非字符串应用 ID 保留原有请求体转换方式，转换前跳过 Rust 规划。凭据、授权决定和服务响应仍在 Electron 中处理。

账号事件区分登录提示、会话同步和实际身份变更。登录进度立即通知工作区。返回未登录或已过期状态时等已有的 Cookie 同步结束，保留调试记录，不重新复制 Cookie。账号、租户、环境、有效会话和网页调试身份发生变化时仍撤销旧文件与记录。恢复前在 Rust 私有账号进程和 TypeScript 两侧拒绝当前用户标识矛盾或已知品牌错配的记录。切换时先核对服务结果，再对照主资料、租户列表和目标用户。

启动时缺少账号文件、已清理或品牌不符都保持普通未登录状态。读取失败和解密失败保留磁盘原文，仅发送 `unreadable` 或 `locked`。只有未登录且没有清理任务时才能从这两种状态调用 `account:retryRestore`。恢复成功触发正常身份变更、Cookie 同步和资料刷新。失败时只更新提示，避免重置网页自己的 Cookie。密钥库不可用时沿用清理策略，清理成功显示 `unprotected`，失败进入已有清理重试。切换服务环境须在设置中确认，取消时不写配置。

登录、接管页面身份、刷新资料和切换租户均先校验资料，再加密并写入。资料不一致或文件写入失败时不替换内存凭据。加密不可用时尝试清理旧记录，当前登录仅在内存生效。清理成功标记 `memoryOnly`，清理失败标记 `stale` 并提示重启风险。可信 shell 的 `account:retrySave` 仅在当前环境、已登录且存在保存问题时重试。只更新保存结果，保留网页同步状态，不重放网络请求或触发身份变化。

恢复时，Rust 和 TypeScript 均按用户去重、过滤其他品牌的租户，保留首个匹配项的登录标记。当前用户采用主记录，空列表保持为空。解密后再过滤作用域不符、过期或格式异常的附加 Cookie。只有对应品牌的登录域名、完整匹配域名和路径且安全的凭据对才能用于恢复原作用域。Cookie 同步的发起方负责报告失败。已完成的页面身份接管和环境切换只等同步结束，避免把同步出错误报为整个操作失败。

退出时先撤销内存凭据。磁盘清理失败、网页 Cookie 清理失败和两者同时失败分别记录为 `storage`、`cookies`、`both`。每项单独尝试，删除失败的项保留在主进程待重试。写入会话对失败时尝试撤回已管理的两项，避免把不同会话拼在一起。同步失败可由可信 shell 调用 `account:retrySync`，按当前状态清理或重写镜像，不重发登录、授权和租户请求。清空所有网站数据时，即使只删除了部分数据，也会尝试恢复当前账号的 Cookie。按发起同步的账号状态跟踪结果。临时登录提示和取消不替换该归属。登录中把结果写回待恢复的状态，新的退出、同步重试或登录成功会使旧操作失效。失败可重试，成功只清除 Cookie 问题，保留磁盘清理或保存错误。界面收到结果不会再次触发同步。如果仅设备 Cookie 同步失败，后续网页凭据变化仍可触发读取。凭据写入或移除失败时，继续阻止自动读取，直至新的同步成功。选择凭据对时跳过解析后为空的会话列表。

passport 所有接口的响应体都是信封 `{ code, message, data }`（`http.ts#requestJson` 只拆 HTTP 层，信封由 `passport.ts#unwrapPassport()` 拆）；`code ∈ {34, 4401}` 或 HTTP 401 视为会话过期（`SessionExpiredError`）；`/accounts/web/user` 在已登录时也把 code `4` 当过期，租户列表接口的 code `4` 只当缺列表。过期 → `refresh()` / `markExpired()` 把状态置为 `expired`（保留头像原色，只用琥珀描边提示过期，菜单里给「登录」入口），其它错误（离线等）不改状态。`refresh` / `login` / `switchTenant` / `logout` 共用 `accountGeneration`：await 之后若 generation、secrets 或 `signedOut`/`signingIn` 已变，禁止把旧资料写回或把新 cookie 配上旧档案。`http.ts` 通过 `session.defaultSession.fetch(..., { credentials: 'omit' })` 发送显式 `session/session_list` Cookie，避免默认 Session 的同名 Cookie 覆盖扫码分区刚取到的会话，同时仍沿用 Electron 代理。`switchTenant` 用目标身份的 `user_id + credential_id` 调 `/accounts/web/switch`，从 `Set-Cookie` 取新 `session`/`session_list`（解析器也接受拼在一条里的 header）；401 / 过期码会标成 `expired` 而不是只 toast。登录中再点头像只是聚焦已打开的登录窗口；取消重新登录不会丢掉仍有效的旧会话。

#### 租户切换和网页身份

- 已登录列表优先于绑定列表。主进程过滤环境，Rust `passport.tenant_plan` 只接收本次列表内的匿名编号并返回行号。主进程复核结果后才绑定原始字段。绑定列表不能赋予登录权限。只有已登录列表未提供 `is_login` 字段时沿用隐含登录规则，明确的空值按未登录处理。缺凭据时仅从同用户、同品牌、同一已知租户且唯一的候选补齐。首条自带的目标凭据优先，禁止借用当前用户的凭据。
- 启动复查和手动刷新共用资料请求。返回的用户与租户须符合原身份，保留同步错误、网页 Cookie 和正在处理的授权。刷新或切换后资料缺少租户标识时，只补回已核对身份的目标标识，主记录和菜单保持一致。若从无到有补齐租户标识，按身份变化重新核对作用域。
- 启动先标明本地记录。登录列表请求失败或格式异常时，保留可用行，无法确认登录的行显示「状态未知」且禁止切换。绑定列表单独失败不影响登录列表已确认的状态。完整刷新后清除提示。临时提示不写入账号文件。
- 同一来源会话只能有一个切换请求。异步边界核对原始凭据对象、操作序号、账号状态和环境。切换期间的后台刷新请求合并处理。成功后直接采用新身份，失败后仅在原身份仍有效且确需复查时检查原资料，避免用工具身份重新覆盖网页 Cookie。IPC 等待镜像操作结束再返回，失败由单独的同步提示处理。
- 调试身份模式下，选中域或更高优先级域发生变化时立即作废旧缓存和迟到读取。等待重读时保留 Chromium 自己的请求头。确认没有可用网页会话后才允许回到工具身份。MCP `get_state` 保留账号结构，用户和租户的切换凭据字段一律返回空串。

### 2.6 更新

首次实际检查更新时才加载 `electron-updater` 并注册一次监听。自动检查和手动检查共享同一次加载。不支持自动更新时静默检查跳过加载。手动下载已知版本时使用固定仓库内对应的版本页，版本未知时使用公开的最新版本页。macOS 按芯片提示 DMG 文件名，Rosetta 进程推荐原生 arm64。桌面链接仅携带固定的 `?download=mac-arm64#downloads`。官网只在 Mac 上按此提示推荐已有链接，用户自行决定是否下载。

启动后（`autoCheckUpdates`，`check({manual:false})`）与菜单「检查更新」（`manual:true`）→ `updater.ts`：先判断当前包能否原地更新，再由 `autoUpdater.checkForUpdates()` 驱动状态机 `idle/checking/available/notAvailable/unsupported/downloading/downloaded/error`，通过 `update:state` 事件推给 `UpdateDialog`。带 Developer ID 签名的 macOS app、Windows NSIS 与 Linux AppImage 支持应用内更新；ad-hoc 的 macOS 包在检查时即为 `macUnsigned`，和 Windows portable 及 Linux DEB/RPM/tar.gz 一样直接提示手动替换，开发构建也不会误连正式更新通道。更新弹窗采用 Sparkle 式布局：图标 + 版本行 + 经白名单清洗的 Release notes + 「自动检查」复选框。重叠的自动/手动检查只共享一个 updater 操作，并保留手动可见语义；五秒启动定时器会重读实时设置，已有可用版本或正在下载/已下载时不会再检查覆盖状态。「安装」会先同步进入 `downloading` 再调用 `downloadUpdate()`，防止连点绕过状态锁；`downloaded` 后「安装并重新启动」→ `quitAndInstall()`，`error` 时改为「前往下载页」。`update:skip` 让静默检查跳过指定版本，手动检查仍报告。Feed 来自 `electron-builder.yml` 的 GitHub provider；开发环境可用 `LARTO_UPDATE_FEED=http://127.0.0.1:<port>/` 走本地假 feed。

### 2.7 网络代理

「设置 → 网络」把连接方式、地址和绕过规则作为一份草稿。应用、回车或关闭设置时走 `settings:set`。主进程先校验代理设置，避免把内嵌凭据送入设置规范化 RPC。对旧设置，丢弃无效的非活动手动草稿时保留直连或系统模式。无效的已选手动规则回到系统代理并提示。

`proxy.plan` 按 [Electron ProxyConfig](https://www.electronjs.org/docs/latest/api/structures/proxy-config) 生成规则。主进程核对模式、地址、顺序和绕过列表，不匹配、缺少方法或超时时回退到 TypeScript。`ProxyPolicy` 串行切换策略，等待默认、模拟器、匿名图片和更新分区全部完成 `setProxy` 和关闭连接池，再更新已打开的登录会话，最后才保存并广播。应用或保存失败会在返回前恢复上一份策略。回滚也失败时，依赖网络就绪的登录和模拟器初始化会被阻止，直到重新应用成功。启动时先建立策略，再刷新恢复的账号。首次应用失败且选用的不是系统代理时会尝试系统代理，改用系统代理成功后提示。

主窗口构造返回后、等待首次绘制期间发起一次 `proxy.startup`。Rust 复用代理校验并返回按顺序排列的 Chromium 配置，系统代理不重复。代理地址和绕过列表仅在选用手动模式时传入。恢复会话后主进程复查当前设置，最多再等 200 毫秒，旧版、异常、序列或内容不符时使用 TypeScript。只限制计划等待，实际应用和连接池清理仍要全部结束。`app:startup` 返回语言、深色状态和启动阶段，`app:startupStage` 在会话和网络准备完成后更新阶段。网页仍在会话恢复和首次配置尝试结束后才可创建。

启动页 `StartupHelp` 按阶段重新计时。单个阶段持续 8 秒后提供对应建议、日志入口和手动重启。此计时只控制显示，不让初始化提前完成。阶段变化时撤销旧提示和重启确认。主进程在 `app:relaunch` 收到预期阶段时再次检查当前阶段、网页是否已创建及是否已请求重启。仅初始化拒绝时允许重试。系统密钥库的同步调用可能暂时占用主线程，此时日志和重启操作也需等待系统返回。切换调试器的菜单命令在点击时读取已保存的偏好，避免使用尚未初始化的渲染层默认值。

更新检查和下载复用登录前的网络等待逻辑。先等启动流程，再等 `ProxyPolicy.wait()` 确认所有分区写入和旧连接清理已结束。手动和静默检查在等待期间共用一次请求。代理未能生效时返回固定 `proxy` 原因，更新窗口可跳转到网络设置。读取更新状态、离线判断不支持的安装方式、安装已下载文件均不等待网络。

若启动时没有可用的配置，`guest:attach` 返回 `proxy-unavailable`。模拟器停在空白文档，显示网络设置入口，保留待打开的页面。先监听 `proxy:changing`，再查询队列稳定后的状态，成功时重新挂载。设备仿真失败达到重试上限后丢弃迟到的 `dom-ready`，用户可手动重试。账号恢复时的有效期检查在代理就绪后复核账号再执行。手动刷新和切换租户同样先检查网络设置和当前账号。

临时登录分区在加载扫码页之前配置代理。切换策略时只串行写入配置，不等待旧导航结束。以代次检查首次加载结果，忽略已被新请求取代的导航错误。完成首次加载后再切换时刷新当前页。Passport 与 Open Platform 调用沿用默认会话。代理处理不读取登录 Cookie。

`proxy:resolve` 不接收网址参数。主进程只向当前模拟器分区的 `resolveProxy` 传递当前 HTTP(S) 来源，不带用户信息、路径、查询或片段。返回时重新核对网页，结果只保留来源与允许的代理类型、地址、端口或直连。该操作只查询 Chromium 路由，不验证连通性。弱网模拟使用网页级 CDP，与分区代理独立。

`proxy:inspect` 的 `status` 仅读取策略状态，`guest` 用于模拟器线路，`all` 仅按用户操作并行查询模拟器、默认、匿名图片和更新分区，不访问临时登录分区。每个分区最多等 5 秒，异常、格式无效或超时单独标为未知。`proxy.compare` 只接收四个线路编号或空值。主进程逐项复核分组、缺失项和结论，旧版或异常结果由 TypeScript 接替。策略入队时通过 `proxy:changing` 让界面丢弃旧结果，主进程返回前也核对队列和页面。

分区创建时同步抛错也计入本批结果。等待其他分区结束后才回滚。回滚失败时保留已保存的设置，网络页不再标为「当前生效」。恢复操作重新应用已保存的配置，成功后丢弃草稿。

在 `requestJson()` 发包前，主进程通过 `http.prepare` 或 `openapi.prepare` 让 Rust 组装请求。主进程按本地规则逐项核对方法、完整 URL、请求头、超时和公开字段（包括 scope 的顺序与重复项），再绑定 Cookie、Session ID、签名、网页地址、OAuth state 或切租户凭证。主进程在等待期间遇到登录态、品牌或授权页面变化，会在发送前丢弃失效请求。RPC 失败、超时或结果不符时用 TypeScript 组装，整个请求仍受同一超时限制。应用层只调用一次 `fetch`。真实响应、登录态更新、授权确认和错误码映射继续在主进程处理。

### 2.8 MCP

模拟器启动仍等待会话恢复、初始代理和首屏 JSAPI 配置，MCP 监听器独立启动。打开设置的应用页或关于窗口才查询监听状态。查询等待当前端口切换完成，如果期间有新请求则再等最新一次。离开页面或改变端口会丢弃旧查询的结果。暂时不可用和仍在查询时均不显示已关闭。

`McpService` 优先启动独立的 `larto-sidecar --mcp <port> <version>`。Rust 仅绑定 `127.0.0.1`，检查 Host，提供 `/health` 和无会话的 `/mcp`，处理协议协商、工具目录、批量请求、通知、SSE 和工具分发。入口与普通 sidecar RPC 隔离，HTTP 不能直接调用文件、设置、网络或内部回调。请求体上限为 4 MiB，读取时限为 30 秒。每批最多并行处理 16 条消息，整批校验通过后才分发。

Rust 绑定成功后在私有管道发送 `mcp.ready`。随后只通过 `mcp.guest` 查询实时页面状态（2 秒）和 `mcp.tool` 请求执行工具（60 秒），最多等待 64 个回包。管道使用独立的递增 ID，响应返回客户端时恢复原始 ID，保留工具结果的原始 JSON。`get_state` 和 `list_devices` 在仅提供工具名或另带空参数对象时，走普通只读查询。Rust 在核对工具名和所有字段后移除这个空对象。Electron 再次核对请求，直接返回与 SDK 共用的实时数据。账号信息按原规则脱敏。设备列表从当前已验证的配置读取，含已保存的自定义机型，每项只返回 ID、名称、宽、高、像素比和平台。

`get_console`、`get_jsapi_log` 和 `network_log` 需要 `arguments` 对象。常规请求只含工具名和该对象。Rust 按各自的字段、枚举和范围检查，整条有效才补齐默认值。主进程再次校验，复用 SDK 路径的实时查询和输出字段。网络记录先过滤，再从新到旧截取，省略路径和查询串。控制台和 JSAPI 记录从末尾取出，返回时保持时间顺序。控制台保留网页主动输出的消息，JSAPI 沿用写入时的敏感字段处理。读取失败统一返回工具错误，不携带内部异常详情。异步网络分析完成后需监听实例仍有效才能发回。

其余请求（包括带元数据、其他字段或无效参数的状态查询）首次调用时，Electron 加载 SDK，为本轮 Rust 监听建立一个 `McpServer` 和一对 `InMemoryTransport`。即使外部 ID 相同，也可用各自的管道编号独立返回。关闭管道时 Rust 退出，主进程关闭这套服务。端口切换或关闭时尚未加载完的请求不能执行。TypeScript 回退在收到 `/mcp` 请求时加载 HTTP 传输组件，仍为每个请求新建服务。两种方式共用 `mcp.ts` 的参数校验和工具处理。

主进程的 SDK、内存传输和 HTTP 传输分别按需加载。构建时将相关依赖和主进程共用的 Zod 一起打包，在 `out/main/third-party-licenses.md` 保留许可说明。Rust 监听使用内存传输，TypeScript 回退使用 HTTP 传输。桌面回归在第一次导航前后记录实际加载的模块。打包自检用同一批请求读取实时状态与完整设备列表，在原有 5 秒内按响应 ID 分别核对，允许返回顺序不同。

禁用或缺少 sidecar、启动失败、3 秒内未就绪或运行中进程意外退出时，TypeScript 在相同端口接管新请求，为每个 HTTP 请求创建 `StreamableHTTPServerTransport`。端口占用直接报错。已分发的操作可能已经生效，连接中断或单次调用超时均不自动重放。主进程日志中的 `MCP Rust sidecar listening on` 或 `MCP TypeScript listening on` 标明当前服务实现。

端口启停经串行生命周期队列执行，并以 generation 淘汰被新设置覆盖的旧监听，避免连续修改开关或端口时并发占用、旧回调覆盖状态。工具通过 `guestManager`（主进程直接操控 guest WebContents：`loadURL`、`executeJavaScript`、`capturePage`、console 缓冲）与 `shell:command` 事件（让渲染层执行 UI 级操作：切机型/缩放/DevTools/主题）完成。`set_device` 为每次调用生成 request id，在发命令前订阅完全匹配的 `guestManager.deviceApplied/deviceFailed`（默认等 30s，覆盖停当前加载 5s + 新 reload 15s + CDP）；新的 MCP 切机调用会在主进程先 `failDeviceRequest`（提升 generation 并打断 reload）再发新命令，renderer 的任何更新切机操作也会立即淘汰其尚未结束的带 id 请求，防止改 UA 让旧 reload 提前停止并误报成功。主进程完成 CDP、相关页面 reload 停止后才确认当前调用，不会被同机型的 ResizeObserver 事件误满足。离开 PC 后已排队的 ResizeObserver 回调会校验当前机型并退出，不能再覆盖新设备。`/health` 只在 renderer 真正就绪且首导航已完成尝试后返回 `guest.attached=true`。

首次导航尚未提交时，地址栏单独使用 `firstRequest` 显示初始目标。只有不含凭据的 HTTP(S) 网址会进入该字段。权限、网站数据、预览和网页桥仍使用已提交的地址和当前文档标识。等待 1.2 秒后显示「停止加载」，用户停止后可重新发起请求。提交新文档或浏览器网络错误页后撤下旧目标。加载失败时 `network:loadIssue` 通过现有网络分析器取得提示，只传入已知的错误常量，不传网址。

模拟器通过 `guest:loadPage` 加载 HTTP(S) 网址。主进程核对调用窗口、当前 webview 和目标协议，捕获加载异常，只返回 `loaded`、`aborted` 或 `failed`。这样停止、重试或替换请求时，Electron 的 IPC 异常不会把含查询参数的地址写入终端。非 HTTP(S) 地址仍由 webview 加载。

启动时先检查系统调试链接的外层凭据和目标。只有可用的 HTTP(S) 链接才分配序号并向 Rust 校验。`guest:startupLink` 不带参数时只读序号与已就绪的候选地址。手动提交在校验前读取序号，通过后优先于同序号的系统链接。无效输入和取消编辑不替换候选地址。地址栏可以显示等待中的目标，不授予网站权限、共享预览或 MCP 就绪状态。

代理和设备准备好后，模拟器带当前 webview 编号调用 `guest:startupLink`。主进程等待正在校验的链接，核对窗口和网页归属后一次性交接。此后系统链接按正常导航处理。迟到的地址展示通知不会触发二次加载。首个真实请求发出前再次检查设备设置，只有真正选中的系统链接才写入历史。停止首个请求后，模拟器与 MCP 再次刷新都会重试未提交的目标，切换机型本身不会重发请求。

等待中的导航用 `guest:navigationWaiting` 在地址栏显示，包含内嵌凭据的目标不回显。起始页仅显示进度和操作，当前页面、预览和网站权限仍使用已提交的文档。`guest:cancelNavigation` 核对窗口、网页与请求序号。停止或更换目标只结束对应的请求，既不会中断切机，也不会提前放行下一条网址。

空闲页切机时，手动选机在保存设置前通过 `guest:deviceSwitch` 通知主进程。MCP 选机在转交给工作区前开始等待。`InitialNavigation` 只在空闲的空白文档上暂缓导航，直到机型、UA 和仿真参数生效。连续切机以最后一次为准，过期回执不释放等待。只执行等待中的最后一次导航，失败、超时、网页退出或解绑会取消。已有实际页面时仍采用原先的重载行为。主动进入 `about:blank` 后停止下一次请求，地址栏与 MCP 都保留对应请求供重试。启动历史的清理仍只执行一次。

切机开始时如果仍在空闲的 `about:blank`，没有首次请求，渲染进程也没有异常退出，则只应用仿真设置，避免空白文档的重载取消同时提交的网址。独立 `--smoke-test` 在未指定目标、没有自动重开的网址且仍为空白文档时，主动加载本地测试文档。指定目标加载失败时仍判定失败，空白文档本身不能通过检查。

`render-process-gone` 会作废当前文档和等待中的刷新，原有权限、文件、弹窗和页面日志清理保持不变。MCP 的 `get_state` 和健康检查返回 `guest.error = RENDERER_GONE`，`attached` 和 `attaching` 均为 false。停止向失效文档执行页面脚本。原 WebContents 仍可用来重新导航或刷新，等新文档提交再解除退出状态。程序不会自动重发请求。

设备仿真设置后，首个 HTTP(S) 主文档开始导航时就允许 `navigate` 取代等待中的请求。在此之前保留启动保护。`navigate` 写入地址栏历史并等待该次 `WebContents.loadURL()` 完成，导航失败或被取代时调用收到错误。渲染层 `<webview>` 元素拿到 guest id 会比主进程 `did-attach-webview` 晚一拍：Electron 把 `did-attach` 作为普通消息派发，可能先于元素自己 create-and-attach 调用的回包到达，此时 `getWebContentsId()` 抛错。因此 `Simulator.tsx#attachGuest` 失败后每 20ms 重试（`dom-ready` 仍是兜底），`loadUrl()` 在还没有 webview 时把 URL 记为 `pendingUrl`；挂载完成后用 `takePendingUrl()` 取出。`loadUrlAndWait()` 等到首次加载完成、被取代或失败后才发 `guest:ready`。`navigate` 可提前接管加载，`/health` 的就绪判断与 `set_device` 等操作仍等待 `guest:ready`。

**stdio 桥（`packages/larto-mcp`，npm）**：面向只支持 stdio 的客户端与“由 AI 调用工具时拉起应用”的场景。`bin.mjs` 只启动 stdin 处理；`server.mjs` 在本地响应 `initialize`、`ping`、`tools/list` 与空资源/提示词列表，后台连接、枚举、重连和通知都不会探测或拉起应用。`src/tools.json` 保存完整的公开工具目录；`tests/mcp.test.ts` 启动隔离的真实 `McpService` HTTP 服务，严格比对目录与 `tools/list` 全量响应，防止工具参数漂移。变更工具后可通过 `LARTO_UPDATE_MCP_TOOLS=1 pnpm exec vitest run tests/mcp.test.ts -t 'complete HTTP tools/list'` 重新生成，再格式化目录文件。Rust 通过 `include_str!` 嵌入同一份目录，变更后需重新构建 sidecar，再设置 `LARTO_TEST_SIDECAR` 指向新程序执行双路径测试。

只有具备请求 id 的已知 `tools/call` 才执行 `ensureApp()`：`GET /health` 不通则按系统尝试启动已安装应用——macOS 用 bundle id，Windows 查 LocalAppData/Program Files 与 PATH，Linux 查常见 bin/opt 路径与 PATH；非标准或 portable 位置可用 `LARTO_PATH` 明确指定。随后轮询到 `guest.attached`（45 s 超时）；`--no-launch` 时只报告应用未运行，握手和工具发现仍可正常完成。同一个桥里的并发工具请求共享一次启动操作，失败会逐个回复请求 id，下一次显式调用可以重试。工具调用再由 `bridge.mjs` 转发到无会话的 `/mcp`，将 SSE/JSON 响应逐条写回 stdout（诊断只走 stderr）。桥跟踪每个请求 id：SSE 中断、空/非 JSON/未完成响应与超时都会为尚未完成的请求返回一次 `-32000`，通知保持静默。`install <cursor|claude-code|claude-desktop|codex>` 合并写入对应客户端配置，统一注册 `npx --yes larto-mcp@latest`。桥只内置公开工具描述，不缓存应用状态、不持有凭证；升级桌面安装包不会替换客户端固定的旧 npm 包或本地桥脚本，需同步更新入口。

### 2.9 手机和 PC 预览

预览快捷键为 macOS 的 ⇧⌘P 和 Windows/Linux 的 Ctrl+Shift+P。只在 shell 或网页聚焦、模拟器有活动文档时处理。两端仅接受无内嵌账号密码的 HTTP(S) 网址。手机预览也识别映射为 IPv6 的 IPv4 回环和未指定地址。地址、文档、页签或选项变化时，shell 在绘制前撤下旧结果，丢弃迟到的响应。

需要替换本机地址时，`preview:mobileQr` 只读取一次非内部 IPv4 列表。`preview.lan_plan` 最多接收 256 组地址前两段与虚拟网卡标记。按普通私网、其他地址、疑似虚拟网卡和链路本地地址稳定排序，过滤首段为 0、127 或不小于 224 的地址。主进程核对下标和类别，按完整 IP 去重，附上网卡名称。超限、旧程序或结果异常时本地排序。刷新时手选地址失效则撤下网址、二维码和复制操作。排序不代表手机一定能访问。JSAPI 取 IP 的逻辑独立。

「检查本机端口」只在本地网页已替换局域网 IP 后出现，点击时由可信 shell 调用 `preview:checkLan`。主进程按当前文档、网页地址、调试身份、网卡名和地址核对，端口从与当前网页完全相同的本地网址取得。普通 HTTP 和 HTTPS 分别默认 80、443。未绑定当前网页、端口为零或接口失效时不连接。网卡移除会撤下旧码，连接失败仍可复制网址和二维码。关闭、换页、刷新或切标签时撤销结果。

主进程在单独的 `--preview-check` 进程中握手和检测。仅在握手未成功或 Rust 禁用时改由 TypeScript 执行，已提交的连接不会重试。两端均将 TCP 源地址和目标地址设为所选本机 IPv4，限时 1100 毫秒，连接后立即关闭。只有能力握手和本机连接两种方法，主 RPC 队列、MCP 与网页桥不提供该操作。侧进程只接收数字地址和端口，不接收网页路径、网卡名、Cookie 或用户资料。结果无法判断手机网络是否互通、HTTP 服务内容或 TLS 证书。

主进程将选中的地址交给 `preview.mobile`，对照 TypeScript 的完整链接和提示。Rust `preview.qr` 按 M 级纠错编码。长短链接都检查定位图案。先取编码器推荐的掩码，若数据区横纵相交的黑白条纹可能被识别为第四个定位点，再比较同一版本的其余掩码。先考虑正向定位，再比较另外三个方向的冲突数，最后采用编码器的标准评分。不改变链接、纠错级别或单个数据格。

Electron 根据核实的链接和掩码重建矩阵并逐格对照。遇到旧版返回的疑似伪定位图案，会用相同的字节分段复核候选，只有能降低冲突时才改用本地结果。Rust 不可用、矩阵异常或超出字节模式容量时改用 TypeScript 自动分段。检查密集码时复用分段结果，在候选间让出主进程执行时间。如果自动分段在八种掩码下都有定位干扰，且整段字节编码可以容纳，TypeScript 还会尝试整段字节编码。仅当 PNG 每格像素数不变或增加且干扰减少时采用。长度不超过 144 的短码在 240 像素画布上居中，按整像素绘制每格，四周至少留 4 格。长码按每格 6 像素和四周各 4 格直接绘制。

普通视图的长码与放大视图按屏幕像素比计算大小。短码将整张原图按整数倍放大，长码按整格调整。点击或按 Esc 返回。复制图片始终使用原始 PNG。图片写入失败后先确认仍是当前请求，再复制客户端链接并明确提示。换页、关闭或新复制请求会使旧的回退失效。二维码生成失败时仍可复制有效网址和客户端链接。

PC 页登录后手动通过 `preview:pushPc` 提交原始网址与界面对应的网页、文档、环境、用户和租户标识。主进程只允许一个进行中的请求，读取凭据前、发送前和返回时核对当前目标。关闭模拟器、换文档或切换身份会作废旧操作，已发出的网络请求无法撤回。推送确认后才尝试打开 `lark://client/open`。已发送但启动客户端失败时只允许通过 `app:openExternal` 用固定协议打开客户端。同一目标关闭并重开预览后仍能看到发送中、已发送或无法确认的状态，切换目标后清除。结果不明时提示重复发送风险。

PC 推送和本机端口检查共用 `GuestManager.previewGuard`。同一文档内主地址变化也使旧操作失效，回到原地址不能恢复旧请求。子框架跳转和原址替换不影响当前操作。发送前仍须单独校验文档归属和接收人。

Passport 和 JSAPI 使用默认会话。请求规划完成后，主进程在原请求时限内等待代理变更及可能的回滚结束。PC 推送单独使用固定内存分区 `larto-pc-preview`。每次发送前按已提交的代理配置清理该分区的连接，避免 HTTP/1.1 复用旧连接时 Chromium 对 408 自动重发。准备动作按实际完成顺序串行执行，超时后不补发。发送前再次核实代理版本、账号和网页。Cookie 仍由主进程明确传入，不读取分区的 Cookie，不放宽证书检查。

`preview.pc_failure` 只接收 HTTP 状态码或约定的错误类别。主进程逐项对照本地结果，旧版、禁用或异常时只在本地计算提示。401 时单独复查账号，登录态由账号服务确认。代理准备失败时明确告知尚未发送。超时、5xx 及无法确认的传输错误保留重复发送风险提示。诊断与打开客户端都不会重新发起推送。

### 2.10 页面网络诊断

`guest.ts` 给模拟器分区安装一次 `NetworkLog`。[Electron webRequest](https://www.electronjs.org/docs/latest/api/web-request) 每种事件只保留最后一个监听器。采集使用 `onBeforeRequest`、`onSendHeaders`、`onResponseStarted`、`onBeforeRedirect`、`onCompleted` 和 `onErrorOccurred`，避开 Cookie 注入、Set-Cookie 处理及 CDP。只接收当前 guest ID 的 HTTP(S) 事件，跳过飞书和 Lark 的 passport、accounts、open 主机。重定向按跳分行，最多 300 条，未结束请求也计入上限。流式响应完成时原 frame 可能已经释放，Electron 有时只返回请求编号。此时只更新当前 guest 已登记且尚未结束的请求。显式给出其他窗口编号的事件仍被拒绝。错误事件缺少缓存标记时按未命中处理。同一文档加载成功后，无引荐来源的 other 类型 GET 对该地址的缓存探测若返回 ERR_CACHE_MISS，不列为页面故障。XHR、导航和其他地址的实际错误仍可见。

主进程只保留来源、最多 512 个字符的路径及必要的请求元数据。停靠标签和弹窗共用 `NetworkPanel`。仅在可见且未暂停时读取快照，每次返回后等待 750 毫秒再读。`network:watch` 首次返回报告和版本，后续由同一轮读取使用上次的版本和可选采样时间。每次记录变化、清空和删除缓存探测都会使版本失效。没有活动请求且版本未变时返回 `null`。读前固定版本，返回前核对清空代次。原 `network:poll`、`network:read` 和 MCP 仍按原接口读取快照。暂停后仍采集，隐藏、暂停和清空都会使未返回的读取失效。读取时仅向 `network.analyze` 传递计时、状态、错误码、缓存、重定向及前驱行号、可选的模拟离线标记。每条记录使用发起时的模式，恢复网络后仍可追溯断网原因。并发读取共享同一轮分析，所有请求结束后复用快照。主进程对照 TypeScript 校验结果。清空、完整清除网站数据、解绑、切换环境、账号或调试身份时令旧快照失效，并通知已打开的面板。未结束请求的迟到结果无法恢复已删除的记录。

网络面板需要持续计时时，主进程可在 `network.analyze` 开启 `includeClock`。所有已知事件都早于本次采样时刻时，从这个时刻往后只有未完成的区间一起延长。Rust 返回本次采样时刻、在途行与需要同步延长的重定向链成员位置，以及是否延长最后一个峰值时段。主进程逐项核对，缺失或不符时采用 TypeScript 结果。计划与当次报告绑定，同版本的不同面板可各自按其采样时刻刷新。

在途请求没有新事件且时间未回退时，`network:watch` 只返回版本与当前时间。面板用 `advanceNetwork` 更新等待或接收、慢请求、共享时长、峰值时段与链总耗时，保留已冻结的快照。匹配统计先按实际耗时筛选，再还原到上次完整采样时的时长，按该组样本复用 `network.selection`。改变筛选成员时重新统计。时间倒退或版本改变时重取快照。清空、隐藏、暂停与退出钻取后不复用前一轮的游标。普通详情、同期活动和 MCP 都不接收计时计划。

网络快照另存本轮因容量移出的记录数 `omitted`，不用请求编号推算，排除未记录的登录请求及被识别并移除的缓存探测。计数在分析前与当前记录一同固定，暂停和钻取时不追随新到请求，清空后一并重置。窄栏通过移出数量旁的悬停提示说明字段保留范围。MCP 输出字段保持不变。

每个采集到的顶层 HTTP(S) 请求以本地编号开始一次导航，失败、取消或返回空响应也会分组。重定向沿用已关联的前一跳，即使后一跳晚于另一轮刷新。子框架、页面内路由和片段变化不产生分组。清空或进入不采集的登录站点后，不给没有起始记录的请求套用上一组编号。分组仅表示采集时的请求顺序，不能据此判断某个脚本属于哪个文档。

`network.analyze` 新增可选的 `navigationFrom`，只提供该组在本次快照中首条保留记录的下标。Rust 校验组首、前后跳归属并返回成员、失败数、进行中数量和首条失败位置。主进程校验结果后按采集时的本地编号降序排列，起始请求移出仍能识别原组。无此字段的旧调用继续返回原有形状。未识别扩展或结果不匹配时使用 TypeScript。

网络筛选在工作区内完成。先选导航范围，再匹配文字、编号和字段，最后应用分类按钮。「最新导航」随新分组更新，固定编号超出保留范围后显示过期。筛选内计数、字段建议、瀑布图和匹配峰值跟随可见范围。全量统计、同路径、同期、来源和基准对比仍可跨导航查看。清空重置导航范围。列表按需解码路径中完整的非 ASCII 字符，保留转义的分隔符、不可见字符和残缺字节，详情和悬停提示保留原路径。清空记录时移除编号条件，身份切换清除全部条件。

「匹配」统计先在工作区即时计算，样本稳定 120 毫秒后经 `network:selection` 和 `network.selection` 传递最多 300 条相对起点、时长和状态。搜索词、地址、编号均留在工作区。Rust 与整份报告共用并发计算，筛选后的跨度从第一条匹配请求开始，峰值时段保留原坐标。只统计成功请求的耗时中位数和 P95，无成功请求时显示空值。主进程拒绝额外字段，结果与 TypeScript 完整核对，过期回复不更新面板。查看筛选内峰值时冻结报告，沿用字段和分类条件。查看全部请求的峰值时保留全部参与者。MCP 不新增字段。

打开「请求来源」时，工作区冻结当时可见的整份报告，包含筛选外的请求。按标准化的 `URL.origin` 分组，组内按相对开始时间和显示编号排序。一次性通过 `network:origins` 和 `network.origins` 提交各组相对时间、时长和状态，不传主机、路径、查询、请求编号或任何搜索内容。Rust 合并每组重叠区间，取首个失败和最慢已结束请求的组内下标。取消和进行中的耗时参与活跃时间，二者不参与最慢请求比较。旧程序和校验失败时仅本次使用 TypeScript。切换来源和查看跳转链均复用原报告，仍在采集的请求等退出快照并恢复更新才显示。清空、切换身份和解绑会丢弃快照和未返回的结果。MCP 不增加来源汇总字段。

工作区弹窗遮住停靠区时暂停网络快照轮询、页面日志增量读取和 JSAPI 分析，保留底层采集和清空、身份变更通知。单独打开的网络弹窗可正常读取。

「页面耗时」只在主动展开时通过 `network:timing` 查询。Electron 在模拟器主文档的隔离世界读取 [Navigation Timing](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceNavigationTiming) 和 [Paint Timing](https://developer.mozilla.org/en-US/docs/Web/API/PerformancePaintTiming)。不读取子资源、网址、正文或绝对时刻。仅读取已加载的普通网页，跳过账号与开放平台域名。查询前后和 Rust 返回后校验文档编号。网页断点阻塞超过 1.5 秒可重试。加载完成但未记录 FCP 时 400 毫秒后补读一次，空白页面不继续轮询。

`network.timing` 按导航开始、发出请求、响应开始、响应结束、DOMContentLoaded 处理结束、load 处理结束切分五段。按相邻相对时间的差值选择最长非零阶段，长度相同时取第一个。首次内容绘制独立计算，可以早于或晚于 load。只使用相对毫秒值，复制同样省略网址。换文档或重新加载后重读，单页路由沿用原文档的计时。

`network:mark` 同步保存当前请求发起编号和当时的报告，独立于界面轮询及筛选。`network:poll` 携带基准的编号、时间、记录数与淘汰标记，关闭网络弹窗后可恢复。`network:compare` 只比较切分点之后发起的请求与基准。基准前仍在等待的请求始终保留当时的状态。只在实际淘汰时记录被移除的编号，过滤缓存探测产生的编号间隙不触发淘汰提示。`network:unmark` 核对编号再丢弃基准。清空记录、切换身份和解绑网页均清理基准，读取报告和等待对比时复核基准是否仍有效。

对比由主进程按方法、来源和完整路径分组，忽略查询，跳过未知方法及过长路径。仅主动查看或更新对比时调用 `network.compare`，每条只传状态、耗时和缓存标志，前后各至多 300 条。只使用成功请求计算中位耗时，偶数个样本取中间两项的平均值，半毫秒向上取整。未取得成功样本时返回 `null`。两组都有成功样本才计算差值。TypeScript 复核完整结果或回退。原有 MCP 接口不提供基准、路径或新增对比信息。

`network.compare` 按成功请求的耗时和组内原顺序计算 `medianAt`，返回零至两个下标。`filters` 可同时包含多个筛选项。`rank` 优先显示失败增量大的分组，再按中位耗时差降序排列，缺失差值按零排序，同分保留输入顺序。响应数组本身保持原顺序，主进程核对所有字段后关联本地路径和请求编号。

对比视图在切换调试标签和查看实时记录时保持挂载，隐藏期间不抢焦点。请求行按本机编号查找，实时详情与对比时的状态分开显示。找不到时提示记录已移出，仍可返回。已知上一跳被淘汰且只剩最后一跳时，主进程标记 `earlierRedirect`，供重定向筛选、详情和复制摘要使用。不会根据同网址猜测前一跳。

从错误页进入网络面板时，仅按来源和完整路径匹配最新主文档。若仍在加载，后续只接受同一请求编号。已移除、截断或不再匹配时提示手选，隐藏无关详情和复制入口。

Rust 按最早请求计算各行相对起点，对正时长区间的起止事件按时刻合并，得到总跨度、至少一项请求在途的时间和峰值并发。相接的区间没有重叠，耗时为零的记录仍保留。TypeScript 独立排序端点并核对每一行及汇总，旧版缺失时间轴或结果不符时回退。搜索、排序、定位失败文档和缩放横条在 shell 完成。复制摘要省略路径，MCP 保持原有字段。身份变动时立即清空请求记录，网页 Cookie 的异步读取结束前旧请求已失效。

当并发峰值至少为 2 时，`network.analyze` 返回所有达到全局峰值的正时长区间 `peaks`。同一毫秒有请求结束、另有请求开始时，即使总数相同也保留分界。只传起点偏移与持续时间，避免长请求在大量并列峰值里重复占用空间。面板从同一快照取出完整覆盖该区间的请求，按开始时间和编号排序。进入时忽略未返回的刷新，主进程继续采集。优先进入包含选中请求的第一段，否则进入首段。可以展开重定向链，再依次返回峰值和原筛选。原暂停状态不变。清空或切换身份会撤销快照。

同期请求沿用同一份时间轴。只统计正时长的半开区间。Rust 按起止边界累加计数，每行的同期请求数等于结束前已开始的数量减去开始时已结束的数量，再减自身。用结束与开始边界之间至少两条请求在途的累计时长差计算 `sharedMs`。只有存在交集的行才返回 `overlap`。排序与查表耗时为 O(n log n)，返回数据量为 O(n)。TypeScript 按结束优先的顺序独立计算，逐项核对。面板打开同期对照后，在同一快照中取有正时长交集的行。峰值视图仍只取完整覆盖时段的行。两者都能进入重定向链。文本检索、逐对计算、定位原请求与复制不新增 RPC。

手动选择后用稳定请求编号跟踪。不再符合筛选的记录可清除筛选后定位，超出记录上限的需要重新选择。两种情况都不展示其他请求的详情或复制操作。按方法、来源与完整路径比较多次请求时，只有同组的后续行带 `seriesFrom`，其值为首次出现的位置。类型不明的方法与超过 512 字符的路径不分组。截断记录也不能证明是同一条缓存探测。Rust 输出的 `series` 成员、首次失败及最慢行按下标返回，时间相同时沿用记录顺序。主进程复核后映射回本地编号。

查看单独的重定向链、峰值、同路径或同期请求时固定当前快照，继续在主进程采集。返回后恢复原筛选、排序、暂停状态和手动选中项或自动跟随。滚动浏览时记住首条可见记录和行内位置，新增请求和切换标签后尽量保持该位置。清空与身份切换使快照失效。MCP `network_log` 仍只返回原有白名单字段。

`onSendHeaders` 和 `onResponseStarted` 只为当前 guest 已登记的请求记录毫秒时间戳。缓存命中标记在响应开始和结束时合并。重定向先结束原记录，同一请求编号的下一跳从头计时。每次事件替换计时对象，并使已缓存的读请求失效，避免异步分析混入下一阶段。原有登录与 Set-Cookie 钩子仍分别独占 `onBeforeSendHeaders` 和 `onHeadersReceived`。

Rust 在一次 `network.analyze` 中对每条记录按顺序计算 `prepareMs`、`waitMs` 和可选的 `receiveMs`。活动请求使用同批次的 `nowMs`。等待包括上传和网络往返。只有已观察到响应开始的记录才有接收段，0 毫秒是有效值。重定向或传输错误可能在响应开始前终止。遇到缓存、重复发送、不完整或逆序时间戳时不做推测。主进程逐项对照 TypeScript 结果，旧版不认识新字段或结果不符时整批本地分析。没有新增每请求 RPC、IPC 通道或 MCP 字段。分段仅用于工作区面板和用户主动复制的摘要。

重定向以浏览器实际事件为准。当前 guest 同一请求编号的下一次 `onBeforeRequest` 消费前一条重定向记录，跳过登录域、切换窗口、清空或前驱已被移除都不能续接。主进程仅将前驱换算成当前快照内的 `redirectFrom`。Rust 按索引验证每条边，聚合交错出现的请求，`chains` 只包含成员下标和可选跨度。时间逆序时不显示整链耗时。只保留部分成员时显示截断提示。用户点入后按发起顺序查看整链，返回时恢复搜索、筛选、排序和原选中项。复制整链逐行沿用单条脱敏摘要。`network_log` 不输出路径和链信息。

#### 网页网络模拟

启动时校验 `network.profiles`，旧版或异常时保留本地预设。`network:setProfile` 只允许当前宿主传入已绑定的网页编号，搭配四种预设之一或自定义限速对象。自定义模式仅向 `network.custom` 发送连接类型和三个整数。上下行分别为 0 至 1,000,000 Kbps，0 表示不限制该方向。延迟为 0 至 60,000 毫秒。全零、离线或额外字段均拒绝。主进程比对完整计划，旧版、超时或不一致时使用 TypeScript。普通 Wi-Fi 与自定义 Wi-Fi 共用 `normal`，后者保留流量计划，重连调试器时复用。

启动时用空参数请求 `network.limit_presets`，提供编辑器里的 3G、4G 参数和 Wi-Fi 示例。前两档和 `network.profiles` 共用 Kbps 与延迟数据。Wi-Fi 示例不改变默认不限速策略。主进程和 shell 通过 `network:limitPresets` 传递并分别核对表格，旧版缺少此方法只回退编辑初始值。填入、撤销和字段编辑均在本地处理。

主进程按 CDP 队列顺序写入当前网页的流量限制，派发 `network:changed` 后再更新浏览器联网状态，让网页在 `online` 或 `offline` 回调中立即调用 `tt.getNetworkType` 或旧版 `h5sdk.device.connection.getNetworkType` 时读到新值。两种桥名共用固定响应和模拟结果，保留各自的规则匹配、回调方法名与日志脱敏。写入失败先撤销两项覆盖。若撤销也失败，通常重新连接调试会话并恢复设备参数。正在模拟网页定位时保留连接，`network:changed` 携带 `needsReset`。即使流量限制已经取消，仍须重新写入联网状态并关闭 Network 域后才可确认恢复。更换网页或身份时复位模式，普通刷新保留模式。

`network.connectivity` 空参预取的四档状态经 `network:connectivity` 发给 shell，与 CDP 参数表分别校验和回退。流量规则生效时，主进程先发带 `applying` 的 `network:changed` 供页面同步查询，第二次写入成功后再确认。状态栏与 SDK 事件按已确认的 `networkApplied` 更新。回滚失败时保留上次确认的读数并提示重试。切网不读取主机网卡。应用自定义限速时请求一次计划，网页查询网络和切换预设均使用已有数据。

`onNetworkStatusChange` 和 `offNetworkStatusChange` 由移动端当前文档在 shell 启停。SDK 负责管理具体监听函数。preload 只向文档标识匹配的 SDK 发送 `{isConnected, networkType}`。仅调整速率或延迟时不发送切网事件，关闭、换页、换设备和切换身份时解除订阅。自定义规则先在 preload 精确匹配。网络查询、`getWifiStatus` 和新旧 Wi-Fi 详情接口在默认档保留内置响应来源。新版查询按机型补充顶层字段，同时保留旧 `wifi` 容器。请求和网络查询详情保留当时的档位与自定义数值，便于与当前连接对照。限速快照仅供本地界面查看，不发给分析接口或 MCP，不存 Wi-Fi 标识。Wi-Fi 接口、监听、电话和邮件的入参及响应正文不进 MCP 调用记录。

断开调试器时，Chromium 会清除浏览器联网状态的覆盖。重新打开时，前端还会写入默认值。此时请求仍被模拟器的离线规则阻断。主进程使用已校验的 `network.profiles` 档位，随现有文档初始快照和 `larto:jsapi` 消息把离线标记交给隔离的 guest preload。仅在明确模拟离线时，主文档捕获阶段拦下临时的可信 `online` 和成对返回的 `offline`。正常断网、主动恢复联网、网页自行派发的事件照常传递。需要恢复、解除模拟或调试连接丢失时解除过滤。用户请求联网先等排队中的离线状态重放结束，身份复位则立刻使旧重放失效。不覆盖 `navigator.onLine`，不向页面补发合成事件。子框架、Worker 及直接轮询浏览器属性不在这个过滤范围内。

DevTools 首次连接和断开都可能改写网络状态。开启模拟时等该网页的 DevTools 发出默认网络设置指令，再应用预设。冷启动最多等待 90 秒，收到 `devtools-opened` 后为默认网络设置另留 5 秒。若已收到网络信号则直接继续。隐藏面板时退出选取元素并恢复触摸，保留会话。结束模拟后释放隐藏会话，换色无需等待网络恢复。模拟仅使用网页的调试连接，主进程不会改写分区网络或系统代理。

准备限速计划和等待调试器均在 CDP 写入队列外进行，设备、定位等已就绪的操作不必排在后面。等待超过 350 毫秒时，`network:preparation` 发送网页编号、请求编号和阶段。界面继续展示已生效的模式，并提供 `network:cancelPending`。主进程按发起窗口、当前网页和请求编号核对取消。新请求、身份复位或解绑会终止旧等待。已入队的预设和自定义限速在写入前再次核对，部分写入时沿用串行恢复流程。已进入写入阶段不再提供取消，成功后才记住上次限速。等待截图等排队操作期间仍可取消。取消立即回复，等之前的身份复位完成后再核对当前请求，按需释放隐藏的调试器。

MCP 的 `network_log` 只读接口使用字段白名单，网址部分仅有 origin。请求编号可对照本机面板。Rust 监听进程在私有 `mcp.ready` 中附带内嵌目录。主进程逐项核对与 stdio 共用的目录，有差异时等待旧进程释放端口，再启动 TypeScript 监听。

#### WebSocket 录制

`SocketView` 通过 `sockets:start` 传入当前模拟器和文档编号。主进程复核 shell、网页、文档与调试器，限定 HTTP(S) 页面，排除登录和开放平台主机。按需通过 [Electron Debugger](https://www.electronjs.org/docs/latest/api/debugger) 在同一目标上创建独立子会话。仅处理该会话的新连接与后继事件，不包装网页的 WebSocket，不动弱网使用的根会话。开启超时为 5 秒，迟到的子会话会被释放。为避免 Blink 在新文档上复原零安全区，录制与重开 DevTools 时都保留原调试器并将安全区会话放在最后。关闭网页、站点数据清除、跨来源提交、身份变化或销毁模拟器时撤销录制与旧结果。同来源提交保留历史并结束旧连接的追踪。

最多保留 32 条连接与共计 300 条消息。达到连接上限时优先移出已结束或出错的连接。只记来源与最多 512 个路径字符，忽略用户信息、查询、片段、握手头和原始错误。默认仅保留元数据。每轮可选择在本地内存预览文本，每条上限 2048 个 UTF-16 码元，移出消息时同步释放。二进制只计算解码后的字节数。选项绑定点选时的文档。同来源刷新后已经开始的录制继续生效。用户主动复制时才会将所选预览写入剪贴板。

`sockets:recording` 通知状态变化，`sockets:read` 按版本返回不含正文的快照，`sockets:preview` 按单调递增的消息编号单独查询。只在 WebSocket 面板可见且录制中时持续读取。每次读取完成后间隔 450 毫秒，未变化时不调用 `network.sockets`。Rust 分析匿名元数据，TypeScript 对照并回退。停止保留当前数据。重新录制或清空移除旧快照，HTTP 请求的暂停、清空与 WebSocket 分开。MCP 接口没有新增正文入口。

录制时工具栏临时显示网络入口，快捷操作和工具栏共用 `openNetwork`。停靠面板切换时保留筛选，隐藏时不读预览。筛选变化后以空版本重新取样，旧响应作废。主进程按字面量匹配本机预览，`network.sockets` 只接收逐条匹配标记、操作码和数值条件。返回每条连接命中的原始位置和字节总量。跨连接定位使用原始到达次序，间隔仍相对同连接的上一条保留消息。

### 2.11 JSAPI 图片预览

`previewImage` 沿用 shell 路由。guest preload 先同步匹配 Mock。未命中时传入调用文档的标识和 `baseURI`，shell 校验参数并打开预览后即返回。后续切图、重试、解码和保存不再向网页回调。Rust 的 `jsapi.image_formats` 仅在启动时请求一次，主进程逐项比对，独立于路由和 Mock 计划回退。

- 有显式请求头的网络图和网页的 `blob:` 在原文档隔离环境读取。网络请求遵循浏览器跨域限制，不带环境凭据，不自动重定向，排除飞书和 Lark 可能注入登录 Cookie 的鉴权路径。切图、替换、关闭和文档销毁会取消读取，旧标识的结果不可覆盖当前图片。
- 匿名 HTTP(S) 图片使用独立内存分区 `h5-images`，沿用代理设置。允许网络跳转，每一跳检查协议和 URL 凭据。分区不安装登录 Cookie 注入。支持常用栅格图的 base64 数据地址和本次进程登记的 `native-resource:`，拒绝任意 `file:`。
- `image:load` 只允许可信 shell 调用。单图读取限 15 秒和 16 MiB。主进程根据机型及文件头选择格式，shell 仅显示由主进程生成的栅格图数据地址。解码成功且允许保存时，用户操作才能触发 `image:save`。主进程弹出系统保存框，校验当前预览标识和扩展名，写出原始字节。`image:clear` 取消下载并释放保存句柄。图片内容和请求头都不进入 JSAPI 日志或格式 RPC。

### 2.12 H5 文件、图片与视频选择

- 主进程沿用 `jsapi:backend`。调用前从活动 webContents 获取 HTTP(S) 来源，核对调用来源。用户在标明网站来源的系统选择器中授权后，Electron 读取文件快照并分配 `ttfile://temp/` 路径。跨文档导航、进程退出、账号或调试身份变更会撤销临时访问。身份变更后必须提交新文档才可继续。文件回调还核对 preload 生成的文档标识，防止编号复用。
- 默认按来源、飞书环境、用户和租户隔离 `ttfile://user/`。显式保存的副本位于 userData 的 `h5-files` 下，目录用作用域摘要，文件名使用单层 UTF-8 十六进制编码，拒绝目录穿越和符号链接。副本为普通站点数据，未加密。写入串行，成功才撤销临时句柄。网页调试身份用内存保存副本，身份改变或进程退出即清除。清理「所有网站」会删除所有副本，「仅缓存」和「当前网站」随重载撤销临时句柄。三种操作都不会删除电脑原件。
- `files.plan` 只接收机型、选项、字节数、用量和媒体尺寸与时长。主进程逐项验证 Rust 结果，回退不重放弹窗、读取或保存。单次读取 10 MiB，PC 的 40 MiB 总量按并发读取计算。单个站点的已保存副本和单个页面的临时文件分别限制为 200 MiB。读文件默认返回独立 ArrayBuffer，SDK 回调用原生缓冲区协议。图片处理限制为 16 MiB、单边 16384 像素、总计 2400 万像素，最终可用格式取决于 Electron 本机解码器。图片导出必须经用户确认，保存前重新校验当前文档与后缀。
- 视频选择和另存经过同一套授权与容量检查。一次混选在全部成功后才登记临时文件。只读视频快照可并发查询尺寸与时长。重新打开保存的副本时再解码校验。视频单边上限 8192 像素、总计 3400 万像素。
- 视频解码使用独立非持久化 session 和沙箱窗口，不加载 preload，不开放 Node、导航或新窗口。临时协议仅提供固定的本地页面和当前快照的分段读取。iOS 模拟配置按 Rust 计划使用 Chromium 录制 H.264，有声时保留 AAC 音轨，核对结果的尺寸、时长和音轨，编码器不支持、产物无法读取、属性不符或体积没有减小时保留原件。取消、跨文档导航或身份变化时销毁窗口并撤销协议处理器。

关闭模拟器只覆盖原网页。shell 用 `jsapi:cancelPending` 传入关闭时的文档标识，主进程核对宿主与文档，撤销权限请求、文件上下文、图片与截图句柄，保留控制台历史。文件调用在 shell 派发前和返回后检查活动文档，主进程还核对当前 webview 及 preload 登记的标识。同源刷新也不能沿用旧标识。关闭期间直接返回带 `errno` 的 `109`，不添加新调用记录。新文档提交后可重新使用当前网站和身份下已保存的副本。

`exportMedia` 处理系统另存位置。图片、视频与截图在目标所在目录独占创建临时文件，写入、同步并关闭后重新检查目标类型、文件标识、大小和时间，以及原操作是否仍有效。只有检查通过才重命名替换，未提交时尝试清理本次创建的临时文件。最后一次状态检查与文件系统重命名为两个操作，不能保证隔离外部进程同时修改目标的情况。

`jsapi.analyze` 在文件失败记录中可接收 `fileIssue`。仅传本地判定的枚举，不传路径、内容或操作系统错误消息。Rust 和 TypeScript 都验证路由、失败状态和对应错误码。保存或临时空间不足时，详情按钮会打开相应分组并按大小降序展示。排序只影响面板，不改变 SDK 目录顺序。

### 2.13 JSAPI 文件管理

`getSavedFileList` 和工作区共用已保存文件目录。单独的 `--saved-files` 进程按需启动，只处理 `files.catalog`。主进程通过环境传入当前配置目录，调用时只传从当前网站、环境和身份派生的作用域摘要。Rust 校验两层目录、单层十六进制文件名与文件类型，返回文件键、字节数、修改时间和总用量。不会打开文件内容。Unix 检查硬链接数，Windows 排除重解析点后由主进程额外核对链接数和文件状态。旧版、数据格式错误、超时或超过单次回包上限时，主进程完整读取目录。保存前仍独立检查重名和配额。调试身份的内存目录和当前文档的临时文件不经过目录 RPC。

`files:inspect` 仅向当前 shell 返回网站来源、用量和虚拟条目。每条记录含随机标识，主进程保存对应路径、大小和修改时间。删除确认通过 `files:remove` 提交标识，不能提交路径。清单刷新、文件改变、切换身份和跨文档导航都会撤销旧标识。工作区读取清单与写入使用同一队列，删除前再次核对宿主、文档、作用域和文件状态。`files:changed` 只通知变更类型。清单内容与标识不写入 JSAPI 诊断或 MCP 日志。

## 3. 安全模型

- 渲染层无 Node；shell preload 只暴露 `invoke(channel ∈ 白名单)` 与 `on(event ∈ 白名单)`。
- guest `<webview>`：`will-attach-webview` 强制使用项目内 guest preload，并固定 `nodeIntegration=false`、`contextIsolation=true`、`sandbox=true`、`webSecurity=true`；启动入口检测到任何 `--no-sandbox` 参数、Electron 实际开关或 `ELECTRON_DISABLE_SANDBOX` 环境变量即报错退出。AppImage 的 desktop entry 不携带该参数，Linux 原生构建还会解包检查实际 `Exec=` 行，避免打包器升级后静默降级隔离。自签名证书例外仅适用于实际解析为 loopback / RFC1918 的 IP、`localhost` / `*.localhost` 与 mDNS `.local` 名称；字符前缀相似的公网域名不会进入例外。
- guest Session 同时安装 Electron 的 permission check/request handler：仅 sanitized clipboard write 自动允许；剪贴板读取、摄像头/麦克风、定位、通知、全屏与 pointer lock 按 HTTP(S) origin 弹原生确认，选择仅保留到本次进程；未知权限与非 Web origin 默认拒绝，选择「所有网站」或执行 MCP 全量清理时清除选择。注入桥的 JSAPI 剪贴板读写也复用同一策略，主进程从当前 guest WebContents 取 origin，忽略请求携带的 URL。Passport 登录窗口使用独立临时分区并拒绝全部 Web 权限。
- 账号 Cookie（`session`/`sessionList`）只在主进程内存与受保护的 `safeStorage` 密文中；Linux 检测到 `basic_text`/未知后端时绝不落盘，设置页明确提示会话仅在当前进程有效。渲染层只拿到 `AccountState`（姓名/头像/租户列表）。已登录时，guest 发往当前品牌 passport、accounts 与 open 的鉴权路径（`guest-passport.ts`）会注入账号 `session`/`session_list` 并改写 `X-Device-Info`；账号变化时串行同步会话级 Cookie；无受保护存储时 guest 使用内存分区，并清理旧持久分区中的品牌 Cookie。这是转发真实会话，不是伪造 open-apis 成功响应。
- 远程调试端口默认关闭。开启后在 `ready` 之前请求，Chromium 只绑 `127.0.0.1:17332`，设置变更下次启动生效。`native-resource://` 只服务本次进程登记过的 token，不是任意读文件。
- 外链 `app:openExternal` 只允许 `http(s):`、`mailto:`、`lark:`；shell 窗口与 guest 的 `window.open` 分别由 `window.ts`/`guest.ts` 的 `setWindowOpenHandler` 接管。生产 shell 顶层导航只接受精确的打包 renderer 入口，开发 shell 只接受配置的同源页面；IPC 还必须来自主窗口的 main frame 且当前 URL 可信。

## 4. 存储与路径

平台 userData 目录（macOS `~/Library/Application Support/Larto`、Windows `%APPDATA%/Larto`、Linux `~/.config/Larto`）：
- `settings.json` 保存 `Settings`（`shared/settings.ts`）。主进程启动时通过 `settings.load` 读取原文，按 Zod 规则逐项恢复。两条读取路径均接受单个 UTF-8 BOM，拒绝非法 UTF-8。文件缺失时可正常初始化。文件无法读取、非普通文件、解析失败、根节点非对象或显式版本号不兼容时，启动临时工作区。账号存储不访问常规文件，网页使用独立内存分区，网页文件仅存于内存。MCP 和自动检查更新默认关闭。明确登录仍走真实服务。
- `settings.save_checked` 按最后一次读取或写入的原文核对目标，缺失用 `null` 表示。先同步同目录临时文件，再比对当前文件和重命名。外部修改、删除或新建触发一次 `settings:conflict`，保留当前会话和内存更改，直到重启不再写回。此检查不提供跨进程文件锁，其他程序仍可能在最后一次比对与重命名之间写入。旧版或禁用 Rust 时由宿主做相同比对。普通写入异常保留前一次缓存。读写按需使用一次同步 RPC，读取缓存不启动子进程。
- `app:getInfo` 暴露 `settingsMemoryOnly` 和 `settingsIssue`。保护状态下 `settings:openFolder` 只打开当前配置目录，`settings:checkFile` 检查文件、版本和原字段是否保留。检查不写盘，原文只在主进程保留。用户确认时 `app:relaunch` 再次核对同一份文件，重启参数排除启动时的深链。
- `account.json` 继续使用 v1。账号和租户资料为明文，`sessionEnc`、`sessionListEnc`、`extraEnc` 分别保存主进程用 `safeStorage` 加密的会话、会话列表和附加 Cookie，以 base64 编码。登录、接管、资料刷新和切换租户时，整份记录经同目录临时文件同步并原子替换，随后才通知订阅者。退出或过期时写入空记录，防止启动迁移再次导入旧目录中的账号。
- `AccountStorage` 在 Electron 就绪后恢复账号。先校验记录和当前品牌，再解密。暂时解密失败时本次保持未登录，保留原记录。没有受保护的加密后端或保存时加密失败，当前登录只在内存生效，并尝试清空旧记录。独立的 `--account` 进程只接收账号资料和 Cookie 密文，普通 RPC 与 MCP 均不提供账号文件方法。
- 环境变量 `LARTO_USER_DATA=<dir>` 可把 userData / sessionData 整体指到别处（`scripts/e2e.mjs` 用临时目录，避免测试污染真实设置）。
- `logs/main.log` 的文本和控制台输出由主进程生成。独立的常驻 sidecar 串行处理 `logs.append`，写前文件大于 5 MiB 才轮转到 `main.log.1`。收到的文件字节数用于在下一次回包丢失时核对偏移和末尾内容。退出时等待队列写完，超过 2 秒则停止子进程，把剩余日志交给本地实现。
- 主进程仅为文件操作子进程设置 `LARTO_SIDECAR_DATA_DIR`，取值是当前 userData 绝对路径。请求不能传文件名。设置、日志和账号分别处理故障。进程缺失、禁用、超时或响应异常时，TypeScript 接管对应文件。账号写入回包丢失时先等待进程结束，核对文件内容后再决定是否补写。
- `Partitions/h5-guest/`：受保护存储可用时的 H5 会话 `persist:h5-guest`。界面默认清网络缓存和代码缓存。选择「所有网站」或使用 MCP `clear_cache` 会额外执行 `clearStorageData`，清权限并重新同步当前飞书账号的 Cookie。
- 登录子窗口使用非持久分区 `login-<timestamp>`，关闭即丢弃。

## 5. 构建

CI 在本地测试页通过 Rust MCP 自检时，会继续核对调试器连接、前后台切换、离线恢复、页面截图与工作区合成。判定结果时，在截图写盘前输出当前架构以及调试器从创建到提交、加载、连接和网络就绪的相对毫秒数。未到达的阶段留空。这里不记录网页地址、调试协议消息或用户目录。

- `electron.vite.config.ts`：main → ESM（`out/main/index.js`），preload → CJS（sandbox preload 必须 CJS），renderer → Vite/React；`@shared` 别名指向 `src/shared`。
- 三个 tsconfig：`tsconfig.node.json`（main + shared）、`tsconfig.preload.json`（preload，含 DOM）、`tsconfig.web.json`（renderer）。
- `electron-builder.yml`：macOS arm64/x64 均产出 DMG+ZIP，Windows x64 产出 NSIS/portable/ZIP，Linux x64 产出 AppImage/DEB/RPM/tar.gz；文件名均含平台与架构。有正式 Apple 凭据时启用 hardened runtime、entitlements、Developer ID 签名与公证；没有凭据时 `after-pack.mjs` 只对包内 `.app` 做可验证的 ad-hoc 签名，DMG/ZIP 容器不具备 Developer ID 签名，且该 fallback 不宣称 hardened runtime。Windows/Linux 当前未签名。`extraResources` 按系统与架构选取 Rust sidecar，放在 ASAR 外的 `sidecar/<arch>/`。Release 工作流在原生 runner 解压 macOS/Windows ZIP 和 Linux tar.gz，分别直接验证二进制和通过 Electron 调用 JSON-RPC，再检查页面与截图。只有版本标签构建才会聚合发布元数据、SHA-256 与 GitHub artifact attestation。
- Windows 和 Linux 保留 `locales/zh-CN.pak` 和 `locales/en-US.pak`。macOS 单独配置 `zh_CN` 和 `en`，检查 Electron Framework 对应 `.lproj/locale.pak`。打包过滤完成后和发布任务解压后均由 `scripts/verify-packaged-resources.mjs` 检查语言文件非空并比对扫码许可声明与源码。
- 官网 `website/`：纯静态（`index.html` / `styles.css` / `script.js`），跟随系统外观，自动识别平台只提供首选下载，完整矩阵始终可见。六张 WebP 由 `pnpm screenshots` 以匿名临时 profile 和本地 H5 诊断页从真实应用可重复生成，不含账号或租户数据。
- 图标：`resources/logo-source.png` → `scripts/make-icons.mjs`（sharp + iconutil）→ `build/icon.icns`、`build/icon.png`、`website/public/*`。
