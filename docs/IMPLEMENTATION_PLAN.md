# Larto 实施计划（接力手册）

> 面向接力的人或 AI。读完本文件 + `docs/ARCHITECTURE.md` + `docs/progress.md`，不看聊天记录也能继续。
> 所有阶段都以「可验证的验收标准」结束；未经真实飞书环境验证的项一律标为 **UAT 待做**，不要在文档里写成已完成。

## 0. 目标与边界

**目标**：复刻飞书开发者工具「网页调试」模块（界面 + 工作流），提供 macOS、Windows、Linux 原生包并内建 MCP；v0.1.1 建立可持续验证的跨平台发布基线。

**范围内**（用户原始需求 1–6）

| # | 需求 | 代码位置 | 状态 |
| --- | --- | --- | --- |
| 1a | 设备机型切换、旋转、网页方向锁和前后台可见性模拟 | `src/shared/devices.ts`, `src/main/guest.ts`, `renderer/components/Simulator.tsx` | 已覆盖 Electron E2E。真机生命周期待 UAT |
| 1b | Chromium DevTools、JSAPI 调用、网络和页面日志共享停靠区 | `src/main/devtools-dock.ts`, `renderer/components/DevToolsPane.tsx`, `src/main/page-console.ts`, `larto-core/src/console.rs` | E2E 覆盖日志隔离、重复项、清空、跨标签保留搜索与暂停、暂停时换页和切换后首个触摸事件 |
| 1c | 飞书扫码登录 / 多租户切换 | `src/main/account.ts`, `renderer/components/AccountMenu.tsx` | 代码完成，**UAT 待做** |
| 1d | 飞书官方 JSAPI（真实 `config` 鉴权 + `requestAuthCode` / `requestAccess` 等） | `src/preload/guest.ts`, `renderer/jsapi/host.ts`, `src/main/jsapi-backend.ts`, `src/main/openapi.ts`, `src/main/consent.ts`, `modals/ConsentModal.tsx` | 路由、鉴权诊断与授权确认弹窗已接入。验证飞书 H5 SDK 的 `appID`、未登录回调、Mock 隔离和脱敏摘要。真实授权成功链路 **UAT 待做** |
| 1e | 主题、语言、模拟网页和停靠面板联动 | `src/main/languages.ts`、`larto-core/src/languages.rs`、`src/main/devtools-dock.ts`、`src/main/theme.ts` | E2E 覆盖请求头、页面 API、JSAPI、控制台草稿、单独偏好和离线换色 |
| 1f | URL 输入记录、常用网址和本地起始页 | `settings.urlHistory`, `settings.bookmarks`, `settings.reopenLastUrl`, `renderer/components/UrlBar.tsx`, `renderer/components/StartPage.tsx`, `larto-core/src/addresses.rs` | macOS 验证单条删除、重排、中英文搜索、切机时提交、替换与取消，等待时删除、重启恢复与关闭自动重开后的外部链接 |
| 1g | 二维码预览 / 推送 PC 端预览 | `src/main/preview.ts`, `src/main/preview-qr.ts`, `rust/crates/larto-core/src/preview.rs`, `PreviewModal.tsx` | 已验证长短链接内容、超限复制和网卡切换。手机实扫与 PC 推送 **待 UAT** |
| 1h | 网络和代码缓存、当前网站、所有网站 | `larto-core/src/site_data.rs`、`src/main/site-data.ts`、`guest.ts#clearCache`、`ClearCacheModal.tsx` | 同主机不同端口验证五类存储、共享 Cookie、页面切换中断和 MCP 全量清理。已登录会话待 UAT |
| 1i | 自动更新（下载→安装→重启） | `src/main/updater.ts`, `modals/UpdateDialog.tsx`, `.github/workflows/release.yml` | 代码完成，**需要一次真实 Release 才能 UAT** |
| 1j | 系统菜单（帮助/设置/关于/检查更新…） | `src/main/menu.ts` + 各 modal | 完成 |
| 1k | 网页弱网、离线与恢复 | `larto-core/src/network.rs`、`src/main/network-emulation.ts`、`modals/NetworkModal.tsx` | 本机 E2E 覆盖顶栏切换、实际限速、隔离、双版本网络查询、断网重连及定位共存时重试。真机和跨平台待 UAT |
| 1l | 网络代理设置、实际路由与失败恢复 | `larto-core/src/proxy.rs`、`src/main/proxy.ts`、`modals/ProxyEditor.tsx` | 本机回环验证四个分区及回滚。企业代理和真实授权待 UAT |
| 1m | 网页弹窗、菜单与提示 | `larto-core/src/jsapi.rs`、`src/shared/feedback.ts`、`renderer/components/JsapiOverlays.tsx` | 直调桥和两版 H5 SDK 已在 macOS 验证，真机样式待 UAT |
| 1n | Mock 单条编辑与优先级预览 | `larto-core/src/jsapi.rs`、`renderer/components/modals/MockRuleEditor.tsx`、`src/shared/mock-rules.ts` | 检查草稿试匹配、鉴权保护、覆盖提示、当前页热更新和重启后的字段顺序 |
| 1o | 网页截图 | `larto-core/src/capture.rs`、`src/main/page-capture.ts`、`renderer/components/modals/CaptureModal.tsx` | 可见区域与整页像素、滚动位置、导出一致性、失效与回退 |
| 1p | 网站权限与 JSAPI 剪贴板 | `larto-core/src/permissions.rs`、`src/main/permissions.ts`、`renderer/components/modals/SitePermissionsModal.tsx` | 检查读写分权、联合媒体请求、单站点重置、过期回调丢弃与旧版回退。系统设备授权待 UAT |
| 1q | 网页模拟扫码 | `larto-core/src/scan.rs`、`src/main/scan.ts`、`renderer/components/ScanDialog.tsx` | 核对新旧 SDK、码型过滤、用户确认、取消、换页、日志脱敏和禁用 Rust 回退。真机相机扫码待 UAT |
| 1r | JSAPI 虚拟文件与配额 | `larto-sidecar/src/saved_files.rs`、`src/main/guest-files.ts`、`VirtualFilesModal.tsx` | 当前网站和身份的文件列表、虚拟路径复制、同名替换保护、删除确认及换页失效 |
| 1s | 飞书与网页模拟定位 | `larto-core/src/location.rs`、`src/main/browser-location.ts`、`LocationEditor.tsx` | 默认仅 JSAPI，显式同步后核对权限、精度、持续更新、位置不可用、停靠与刷新恢复 |
| 1t | 飞书 H5 持续定位 | `larto-core/src/location.rs`、`renderer/jsapi/location-updates.ts`、`src/preload/guest.ts` | 手机和平板按需开启，核对一次性回调、独立事件、后台暂停、身份和文档隔离、旧定位与 Mock 兼容 |
| 1u | 飞书 H5 指南针 | `larto-core/src/devices.rs`、`jsapi/compass.ts`、`CompassControl.tsx` | 覆盖隐式启动、角度和跨北、方向变化、停止、后台、换页、规则优先和旧版回退。手机实测待 UAT |
| 1v | 亮度读写与模拟待机 | `larto-core/src/devices.rs`、`jsapi/backlight.ts`、`BacklightControl.tsx` | 可选网页亮度、原始截图隔离、常亮和唤醒、切页与重开、设备差异及规则覆盖。真机和原生电源行为待 UAT |
| 1w | 网页导航按钮与跨页点击 | `larto-core/src/jsapi.rs`、`jsapi/navigation.ts`、`NavBar.tsx` | 核对 iOS 右侧双按钮、原始点击索引、同源保留、旧文档事件隔离、PC 图标和旧版回退。飞书真机待 UAT |
| 1x | 飞书 H5 加速度计 | `larto-core/src/devices.rs`、`jsapi/accelerometer.ts`、`AccelerometerControl.tsx` | 覆盖 SDK 隐式启动、三轴调节、倾斜、摇动、后台暂停、停止、换页与身份隔离、Mock 优先和旧版回退。手机实测待 UAT |
| 1y | 网页网络监听与 Wi-Fi | `larto-core/src/network.rs`、`network-emulation.ts`、`jsapi/host.ts`、`JsapiInspector.tsx` | 同步模拟器状态、SDK 查询和监听，覆盖取消、断网恢复、CDP 写入失败、Mock 优先及日志脱敏。客户端与真机待 UAT |
| 1z | 地址纠错、刷新与收藏恢复 | `larto-core/src/url.rs`、`UrlBar.tsx`、`store/simulator.ts`、`BookmarkModal.tsx` | 回归相对路径补全、MCP 与地址栏目标一致、主动进入空白页后的重试、启动时手输与系统链接先后顺序、代理恢复时仅请求最终地址、超长链接、无效端口、过期提交、204、停止加载、忽略缓存、JSAPI 回调及授权确认打断收藏。真实授权待 UAT |
| 1aa | 请求瀑布图与并发统计 | `larto-core/src/network.rs`、`network-log.ts`、`network-view.ts`、`modals/NetworkModal.tsx` | 覆盖重叠与相接请求、精确编号、边操作边查看、暂停时 JSAPI 路由与 Mock 时序、身份切换及旧版回退 |
| 1ab | 快速操作与机型搜索 | `larto-core/src/device_search.rs`、`device-search.ts`、`QuickActions.tsx` | 验证 28 个机型的别名、屏幕和系统筛选，核对旧版回退、键盘焦点、授权提示、Mock 回调顺序与原生调试器遮挡 |
| 1ac | 移动端自动适应窗口 | `larto-core/src/window.rs`、`auto-fit.ts`、`IdePanel.tsx` | 旋转、拖动分栏与调整窗口后设备完整可见。核对视口、触控、MCP、重启、旧版回退和 JSAPI 启动预取 |
| 1ad | 工具栏自定义与同窗跳转 | `larto-core/src/toolbar.rs`、`Toolbar.tsx`、`guest.ts` | 核对分组排序、窄窗口、弱网恢复、配置持久化和独立回退。检查新窗口链接、表单、返回与前后两页的 JSAPI 时序和鉴权优先级 |
| 1ae | 自定义手机和平板 | `larto-core/src/devices.rs`、`custom-devices.ts`、`CustomDevices.tsx` | 核对 26 个模板、首屏与旋转、同 ID 编辑、重启恢复、旧版回退、MCP 选择和 JSAPI 鉴权与 Mock 时序 |
| 1af | 慢请求分段计时 | `larto-core/src/network.rs`、`network-log.ts`、`NetworkModal.tsx` | 对照延迟响应与分块传输，验证缓存、重定向、暂停、错误、清空、旧版回退、窄栏与 HTTP/stdio 输出边界 |
| 1ag | 从 JSAPI 命中记录编辑规则 | `jsapi.mock_plan`、`guest.ts`、`JsapiInspector.tsx` | 同名条件规则定位、变更后失效、跨页隔离、草稿保护、真实鉴权和同步回调顺序 |
| 1ah | 搜索网页文字 | `window.shortcuts`、`PageFindBar`、`page-find.ts` | 工作区与网页快捷键、输入法、前后定位、移动端和 PC 缩放、文档切换、TypeScript 回退 |
| 1ai | 独立调试窗口 | `DevToolsDock`、`DevToolsPane` | 同一 Chromium 前端移出和移回，保留草稿和网络记录，同时查看 JSAPI。独立窗口关闭、主窗口销毁和网络模拟回归 |
| 1aj | 快捷键设置 | `shortcuts.rs`、`src/shared/shortcuts.ts`、`ShortcutEditor.tsx` | 录入、冲突交换、停用、恢复默认、各平台独立持久化。保存后同步更新网页与工作区，保留原生菜单和手柄操作 |
| 1ak | HTTP 重定向排查 | `network.rs`、`network-log.ts`、`NetworkModal.tsx` | 并发跳转、POST 转 GET、筛选恢复、循环跳转、脱敏复制、旧版回退与清空 |
| 1al | JSAPI 日志隔离 | `jsapi.ts`、`jsapi/host.ts`、`ipc.ts`、`mcp.ts` | 链接、位置与身份等调用的参数和结果脱敏。清空记录或切换身份后拒收迟到日志，保留原页面回调 |
| 1am | JSAPI 网页跳转预览 | `jsapi.routes`、`jsapi.preview_size`、`web-preview.ts` | 默认固定响应、规则优先、逐次确认、隔离窗口、同源替换、代理等待中取消与重试、失败诊断、旧文档失效和回调时序 |
| 1an | 网页存储 | `site_data.inventory`、`WebStorageModal.tsx`、`preload/web-storage.ts` | 按来源查看和修改单条记录，冲突时保留草稿，切换身份后取消排队写入，验证 JSAPI 同步回调 |
| 1ao | JSAPI 接口目录 | `jsapi.catalog`、`MethodCatalogModal.tsx`、`jsapi-catalog.ts` | 由功能或 SDK 名定位桥方法，显示 23 个旧接口的回调提示。试匹配区分原名与 SDK 映射，真实鉴权不可模拟，旧版回退不改变有效调用的回调顺序 |
| 1ap | 自定义网页限速 | `network.custom`、`network-emulation.ts`、`NetworkLimits.tsx` | 分开设置连接、上下行与延迟，验证真实传输、请求和 JSAPI 记录、切换通知、旧版回退与解除限速 |
| 1aq | 网页振动提示 | `jsapi.feedback`、`vibration.ts`、`VibrationFeedback.tsx` | 短振、长振与旧 SDK 入口，验证前后台、连发、重看、Mock、回调顺序、PC 说明、日志隔离与旧版回退 |
| 1ar | 手机屏幕方向 | `devices.orientations`、`jsapi.routes`、`guest.ts`、`jsapi/host.ts` | 旧版 SDK 正反横屏、解锁恢复、页面与设备隔离、取消导航、写入失败重试、回调时的视口和安全区。真机对照待 UAT |
| 1as | JSAPI 事件调试 | `jsapi.catalog`、`jsapi.analyze`、`jsapi/trace.ts`、`NavBar.tsx` | 按监听名查事件，区分注册与发送。核对取消监听、连续事件合并、图片菜单、旧版回退、Mock 与鉴权时序 |
| 1at | 重复报错与接口定位 | `console.analyze`、`console-view.ts`、`ConsolePanel.tsx`、`QuickActions.tsx` | 按次查看与复制日志，展开同次加载的上下文，验证过滤计数、焦点、滚动淘汰、旧版回退、部分 SDK 名检索和 MCP 顺序 |
| 1au | 定位并发请求 | `network.analyze`、`network-view.ts`、`NetworkModal.tsx` | 按时段查看峰值请求，覆盖同毫秒交接、并列峰值、重定向往返、筛选恢复、身份清理、复制边界与旧版回退 |
| 1av | JSAPI 调用定位 | `jsapi.analyze`、`trace-view.ts`、`JsapiInspector.tsx` | 按匹配结果统计，区分同名监听注册与事件发送。检查同次加载的鉴权顺序、快照、返回、保留上限、失效编辑入口和旧版回退 |
| 1aw | 电话与邮件调试 | `jsapi.catalog`、`jsapi-contact.ts`、`ContactDetails.tsx` | 按中英文功能词检索，核对字段和调用时平台。验证空参数模板、原始参数命中、临时规则、回调时序、隐私边界和旧目录回退 |
| 1ax | 权限与鉴权对照 | `jsapi.catalog`、`jsapi.analyze`、`jsapi-access.ts`、`AccessDetails.tsx` | 区分七项模拟结果与三项真实鉴权。核对同次加载的顺序、平台、参数提示、网站权限隔离、规则回调时序、脱敏与旧版回退 |
| 1ay | 单条请求并发对照 | `network.analyze`、`network-view.ts`、`NetworkModal.tsx` | 校验其他请求数量、重叠总时长、逐条交集和旧版回退。检查进行中转完成、记录过期、暂停、嵌套重定向、恢复选中与脱敏复制 |
| 1az | 网页操作前后存储对照 | `site_data.inventory`、`preload/web-storage.ts`、`lib/storage-view.ts`、`WebStorageModal.tsx` | 验证长键同前缀、等长改值、移除项只读、跨区同名、列表不全、触摸操作与返回、文档和身份失效、旧版回退 |
| 1ba | 刷新后定位原日志和原调用 | `console.analyze`、`console-view.ts`、`trace-view.ts`、`JsapiInspector.tsx` | 验证按次加载查看与跳到首条错误、同源重载、暂停、筛选、旧版回退、淘汰后禁止替代复制、鉴权列表类型和 Mock 编辑定位 |
| 1bb | 打开前编辑常用网址和历史记录 | `addresses.rs`、`settings.rs`、`store.ts`、`address-list.ts`、`UrlBar.tsx` | 验证协议与同名序号、填入不跳转、取消、删除后回车、历史去重与容量、旧版和禁用回退 |
| 1bc | 从 PC 预览登录、核对并发送 | `passport.login_routes`、`account.ts`、`preview.ts`、`PreviewModal.tsx` | 双品牌、两种语言、回退、取消和复用窗口、合并 Cookie、过期请求与启动失败隔离。实际扫码、切租户和推送成功待 UAT |
| 1bd | 登录中断后继续调试、恢复账号与退出清理 | `network.analyze`、`account.rs`、`account.ts`、`guest.ts`、`AccountMenu.tsx` | 验证登录取消或失败保留调试记录与文件访问，真实身份变更仍隔离。覆盖代理故障、迟到请求、错误记录拒绝解密、Cookie 写入中断及清理重试。登录成功与切换租户待真实账号 UAT |
| 1be | 连续请求对照和阅读位置 | `network.analyze`、`NetworkLog.poll`、`NetworkModal.tsx` | 同路径按开始时间对比、失败与最慢定位、重定向返回。核对空闲不重复发送整表、活动计时、筛选后原选择、满表新增和切换标签的滚动位置 |
| 1bf | 页面报错与调用定位 | `console.analyze`、`PageConsole.changes`、`ConsolePanel.tsx`、`JsapiInspector.tsx` | 折叠时按发生顺序逐条跳转，验证增量读取、来源截断、暂停期间的错误计数、切换标签后的阅读位置和退出上下文后的跟随状态 |
| 1bg | 调试器启动期间的网络模拟 | `network.limit_presets`、`GuestManager.applyNetwork`、`DevToolsDock.holdNetwork`、`NetworkLimits.tsx` | 覆盖网络准备中旋转、取消、身份变化、真实页面请求与状态对照、限速预设填入和撤销、选中独立调试器后唤回 |
| 1bh | 首屏与调试器恢复 | `DevToolsDock`、`DevToolsPane`、`window.devtools_bounds`、`useMcpStatus` | 验证首个网页不依赖 MCP 状态查询、启动中先看日志、后台连接提示与焦点、独立窗口大小和位置、重载时撤销旧分离请求、断开后保留网页输入及弱网状态、仅刷新调试器后仍可选取元素并恢复触摸，覆盖 Rust 和 TypeScript 回退 |
| 1bi | 离线重连与跨平台语言资源 | `GuestManager`、guest preload、`verify-packaged-resources.mjs` | 断开重连不触发页面重试，解除模拟仍通知联网。检查三平台打包和解压后的中英文资源、扫码许可文件。原生启动及本地化另行验收 |
| 1bj | 网页启动、进程退出与错误恢复 | `PageRecovery`、`GuestManager`、`network.analyze` | 首航等待时能换网址、停止与重试，进程退出时能从模拟器或 MCP 恢复，浏览器拒绝端口时可直接修改网址 |
| 1bk | 高频 JSAPI 调用日志 | `JsapiLogWriter`、`jsapiLogEntry`、`McpService` | 延迟日志确认时网页仍收到全部回调，普通参数按序保留，超限正文不进入日志 IPC，身份切换和清空后拒收旧记录 |
| 1bl | 工作区截图与取消预览 | `capture.workspace`、`workspace-capture.ts`、`page-capture.ts` | 停靠面板与单独截图一致，隐藏或分离后不拼入。存储检查期间阻止整窗截图。关掉等待中的预览后可立即切换设备 |
| 1bm | 按操作比较网络请求与定位失败页面 | `network.compare`、`network-log.ts`、`NetworkComparison.tsx` | 对比跨刷新、跨弹窗的两组请求，验证旧请求迟到、淘汰、身份切换、回退与失败记录缺失时禁止误选 |
| 1bn | 网页默认底色 | `GuestManager.hardenWebPreferences`、`scripts/fixtures/shell-session.mjs` | 检查明暗主题、网页主动选择配色、未声明配色时实际网页截图的亮度与不透明度 |
| 1bo | 网页加载耗时 | `network.timing`、`page-timing.ts`、`PageTimingView.tsx` | 对照 Chromium 实测首字节、首次内容绘制、DOM 就绪和加载完成。验证空白页面、超时、跨文档失效、窄栏和回退 |
| 1bp | 地址栏深链和连续调试 | `url.inspect`、`JsapiTrace`、`DevToolsPane` | 粘贴深链直达网页、错误前缀保留草稿、暂停越过保留上限显示缺失条数、弹窗遮盖时停止读取 |
| 1bq | 旧账号恢复和授权隔离 | `account.load`、`account:retryRestore`、`GuestManager`、`jsapi-backend.ts` | 区分未登录、记录损坏和无法解密，清理失败可重试。环境切换须确认，旧文档和旧身份授权失效。真实登录恢复及授权成功待 UAT |
| 1br | 登录保存和租户列表恢复 | `account.load`、`AccountStorage`、`account:retrySave`、`SessionNotice` | 保护旧记录，区分加密失败、文件写入和网页同步问题。支持单独重试并核对 Cookie 作用域。真实密钥库和跨租户恢复待 UAT |
| 1bs | 多租户选择与切换 | `passport.tenant_plan`、`TenantSwitchGate`、`account:refreshTenants`、`TenantChoices` | 核对匿名选行、缺失和冲突凭据、切换互斥、网页凭据失效、列表刷新与键盘搜索。实际跨租户切换待 UAT |
| 1bt | 授权确认与网页关闭 | `ConsentBroker`、`jsapi-backend.ts`、`ConsentModal`、`host.ts` | 核对弹窗错序、重复点击、唤醒后超时、关闭与重新打开前的鉴权隔离。授权成功和拒绝待真实应用 UAT |
| 1bu | 多网卡、短链接与 PC 接收身份 | `preview.lan_plan`、`preview.qr`、`preview:pushPc`、`PreviewModal` | 检查网卡顺序、断网重选、映射回环地址、二维码解码、文档与账号校验、发送状态保留。真机访问和实际送达待 UAT |
| 1bv | 扫码定位、放大与复制反馈 | `preview/qr_mask.rs`、`preview-qr-mask.ts`、`PreviewModal` | 比对原图自动定位与解码、短码与密集码的定位干扰和屏幕显示、飞书和 Lark 提示、复制图片失败和旧操作失效。实际相机与局域网访问待 UAT |
| 1bw | DevTools 首次连接与重载 | `DevToolsDock`、`DevToolsPane`、`RosettaHint` | 验证调试器启动、连接中、重连、离线恢复和转译提示。CI 本地页面同时核对网络就绪与工作区绘制，缺少面板必须失败 |
| 1bx | JSAPI 签名与回传参数排查 | `jsapi.analyze`、`preload/guest.ts`、`jsapi/trace.ts`、`JsapiInspector.tsx` | 检查秒与毫秒、调用时钟偏差、同页路径与查询变化、非字符串 `state`、跨页保留、复制与旧版兼容。真实应用签名和授权回传待 UAT |
| 1by | 逐次加载排查鉴权与中断 | `jsapi.analyze`、`jsapi-backend.ts`、`trace-view.ts`、`JsapiInspector.tsx` | 检查应用 ID 字段冲突、`20047` 本地原因、选中项与打开对照的记录分别超限、同网址刷新、跨页隔离与旧版回退。真实账号下授权决策和连续请求待 UAT |
| 1bz | 从网络对比查看实时请求并返回 | `network.compare`、`NetworkComparison.tsx`、`NetworkModal.tsx` | 复核中位耗时对应的请求、切换标签后的阅读位置、实时列表淘汰与返回、重定向仅剩最后一跳、旧版与异常回退 |
| 1ca | 文件操作中止、另存与空间不足 | `guest.ts`、`image-preview.ts`、`jsapi.analyze`、`VirtualFilesModal.tsx` | 关闭后拒绝旧页面请求，核对迟到选择、部分写入、同名目标变更、两类空间与并发提示、旧版回退。系统选择器与相册行为待 UAT |
| 1cb | 代理切换失败后的线路对比与恢复 | `proxy.compare`、`proxy.ts`、`ProxyEditor.tsx` | 核对草稿往返、分区创建失败、线路超时、回滚失败后重开与恢复、旧版回退。企业 PAC 和代理认证待 UAT |
| 1cc | 启动等待与代理故障恢复 | `proxy.startup`、`ProxyPolicy`、`App.tsx`、`Simulator.tsx` | 双重失败时终止重复加载，恢复后核对首屏视口和加载次数，旧版及慢响应回退。真实登录会话和企业代理待 UAT |
| 1cd | 选择启动面板与取消排队的网址 | `settings.startupPanel`、`DevToolsPane`、`Simulator`、`scripts/fixtures/startup-panel.mjs` | 验证启动时取消和替换链接、下次启动生效、缩放表延迟时读取首个网页的调用、网络和日志，以及随后打开调试器时保留输入与安全区 |
| 1ce | 高频请求和页面日志保留 | `console.analyze`、`page-console.ts`、`network-log.ts`、`diagnostic-memory.test.mjs` | 核对长正文与来源的实际内存保留、按加载区分丢失的错误、暂停和清空、窄栏统计与旧版回退 |
| 1cf | 模拟器分栏与自动宽度 | IdeSplitController、IdePanel、window.fit_steps、auto-fit.mjs | 核对主键单击、快速松手、拖动中断、双击和键盘恢复，确认窗口扩大后仍按可用宽度缩放 |
| 1cg | 关闭网页后的导航和重开 | jsapi.routes、GuestManager、JsapiOverlays、closed-page.mjs | 验证六个导航别名、网页延迟跳转、弹窗、慢请求、204、主动停止、输入焦点、地址栏、清除并重载和 MCP 重开。确保原有鉴权、文件和传感器隔离仍有效 |
| 1ch | 按来源定位网络请求 | `network.origins`、`NetworkOrigins`、`network-origins.mjs` | 核对多端口、重叠和空闲时段、跨来源跳转、筛选和暂停恢复、离屏清空、旧版回退、摘要与调用负载的隐私边界 |
| 1ci | 按网站限制 Mock 规则 | `jsapi.mock_plan`、`jsapi.mock_edit`、`MockRuleEditor`、`mock-sites.mjs` | 核对双端口首屏、切站保存、试匹配、清空热更新、失效来源、旧版回退与鉴权隔离 |
| 1cj | 手机扫码前检查本机开发服务 | `preview:checkLan`、`preview_check.rs`、`preview-check.ts`、`PreviewModal` | 仅用户操作时连接已提交本地网页端口，核对选中网卡、无应用数据、网卡移除与迟到回包、回退不重连和复制操作，手机实扫待 UAT |
| 1ck | 登录进度与退出清理 | `account.ts`、`guest.ts`、`login-progress.ts`、`preview-session.mjs` | 核对准备、聚焦、取消与代理失败的提示。登录期间保留清理失败结果，区分设备和凭据 Cookie 失败。确认账号、租户及会话同步成功待真实账号 UAT |
| 1cl | 启动等待与网络就绪检查 | `Startup.tsx`、`updater.ts`、`startup-recovery.mjs` | 核对会话、网络、工作区分段等待和重试，取消重启及失效确认。代理生效前不发起更新请求，失败后提供网络设置入口。实际升级待 UAT |
| 1cm | PC 预览发送与失败处理 | `preview.pc_failure`、`http.ts`、`proxy.ts`、`PreviewModal.tsx` | 核对代理变更、同页往返、401 复查、HTTP 408 长连接重发和双语提示。旧版或禁用 Rust 仍可用。真实送达待 UAT |
| 1cn | 临时链接和地址历史 | `addresses.rs`、`addresses.ts`、`UrlBar`、`BookmarkModal` | 手动选仅本次打开时保留原启动目标，登录参数自动跳过历史，身份链接不自动重开。验证深链、MCP、队列、单条删除保留收藏和旧版回退 |
| 1co | Mock 用例切换与设置恢复 | `jsapi.mock_plan`、`jsapi.mock_edit`、`MockRoutingPanel`、`JsonStore` | 核对同条件优先级、复制试匹配、切换启停方法、失败草稿、设置文件头和损坏保护、旧版本回退 |
| 1cp | 设置文件冲突与临时会话 | `settings.save_checked`、`SettingsStore`、`SettingsRecovery` | 核对启动异常时的账号、网页文件和 MCP 隔离，外部改写、恢复确认过期、旧版回退与 Mock 保存期间切换弹窗 |
| 1cq | 批量 Mock 预览与追加 | `jsapi.mock_batch`、`MockBatchEditor`、`mock-editor.mjs` | 核对重复键、长编号、同名与跨站点、仅追加去重、移除确认、切换弹窗和保存失败后重试，旧版回退与页面回调 |
| 1cr | Mock 试匹配过程和独立匹配兼容性 | `MockProbe`、`mock-rules.ts`、`mock_rules.rs`、`mock_probe.rs` | 核对草稿位置、网站限制、未通过条件、跳过后续规则、旧名称移除与本地事件。独立进程校验 UTF-16、参数转文本、前瞻与超时后恢复 |
| 1cs | 网络组合筛选和匹配统计 | `network.selection`、`NetworkFilters`、`network-query.ts` | 核对响应码与路径、中文路径、排除条件、域名端口、耗时单位、跟随最新、并发交接与筛选内峰值、摘要隐私、清空和旧版回退 |
| 1ct | 网页回调问题定位 | `guest.ts`、`JsapiTrace`、`jsapi.analyze`、`JsapiInspector` | 核对具名函数、直接回调与订阅优先级、异常分类、异步回调顺序、同方法并发和清空。授权与 Mock 原结果不变，回调标识不进入日志或 Rust |
| 1cu | 同期活动 | `activity.timeline`、`ActivityPanel`、`activity.ts` | 从日志、请求、调用查看前后记录。核对重复项、跨越时刻的长请求、模拟与真实结果区分、清空、切身份、返回定位、旧版回退和匿名输入 |
| 1cv | 跨刷新区分网络请求 | `NetworkLog`、`network.analyze`、`NavigationFilter`、`network-view.ts` | 核对顶层请求、迟到的子资源重定向、暂停后跟随、固定编号、未记录起点、容量淘汰、全量对比及清空。旧版回退，MCP 输出不变 |
| 1cw | 首次使用的移动端适配 | `settings.rs`、`window.ts`、`DeviceControls.tsx`、`IdeSplitController` | 小屏看全底部且能点按，大屏默认手机可达 100%。保留已有缩放和外框，切换自动与手动时不重载网页，编辑自定义机型后 MCP 仍报告实际比例。 |
| 1cx | MCP 首次读取日志 | `mcp.rs`、`mcp-sidecar.ts`、`mcp.ts` | 在首次导航挂起时检查三类日志及 SDK 加载时机。核对筛选、条数、正文、私密字段、异常、跨端口同编号、stdio 和旧版回退 |
| 1cy | 从同期活动查看原记录 | `ActivityPanel`、`ActivityRecord` 和三个面板共用的详情 | 核对同名日志的具体一次、请求阶段、鉴权与回调诊断。切换和刷新详情不改变快照，淘汰不替换，清空不回填，收起后恢复定位。 |
| 1cz | JSAPI 调用统计 | `jsapi.summary`、`CallSummaryPanel`、`JsapiInspector` | 当前筛选内按加载、接口、条件和来源分组。定位最近失败和耗时最长的原记录，退出恢复暂停、筛选和阅读位置。旧版或停用 Rust 时回退。 |
| 1da | JSAPI 错误码筛选和移出提示 | `jsapi.analyze`、`JsapiTrace`、`JsapiInspector` | 区分 JSAPI 错误码、同尾数字与鉴权 HTTP 状态。按搜索与分类统计可选项。超过容量后核对失败、鉴权、当前页 config、暂停、统计、保留与清空。 |
| 1db | 同期活动单条读取 | `console:record`、`network:record`、`ActivityRecord` | 核对详情不重复传整份报告，保留全页时间偏移、重定向链及页面恢复计时。验证进行中、刷新、淘汰和清空后的迟到响应。 |
| 1dc | 同期活动脱敏摘要 | `activity.summary`、`ActivityShare`、`activity-summary.ts` | 只统计当前时间窗和筛选内的快照。核对关键记录与全部记录、隐藏基准、预览和复制一致、私密字段排除、清空后的迟到结果及旧版回退 |
| 1dd | 网络面板持续计时 | `network.analyze`、`network:watch`、`network-clock.ts` | 在途请求无新事件时只传计时。核对分段、慢请求筛选、并发峰段、重定向链、暂停与基准。时间边界或版本改变后回到全量分析。旧版保留 TypeScript 回退 |
| 1de | WebSocket 观察 | `network.sockets`、`SocketMonitor`、`SocketView` | 手动录制新连接，核对文本和二进制双向流量、断开与失败、可选文本预览、选中恢复、身份隔离、模拟器安全区、网络模拟和 DevTools 共存。旧版与停用 Rust 时保留 TypeScript 回退 |
| 1df | WebSocket 查找与录制入口 | `network.sockets`、`SocketView`、`Toolbar` | 验证隐藏工具栏按钮后仍能停止录制、跨连接查找、筛选时保留原始间隔、迟到结果与回退。正文和查询词留在本机，不传给 Rust |
| 2 | MCP | `mcp.rs`、`mcp-sidecar.ts`、`mcp.ts` | 仅回环，验证工具按需加载、并发同 ID、端口切换、进程退出与 TypeScript 回退 |
| 3 | 名称/图标 | `build/icon.icns`, `resources/`, `scripts/make-icons.mjs` | 完成 |
| 4 | 官网（Apple 风、暗色切换） | `website/`（纯静态，无构建） + `pages.yml` | 完成；hero 为应用真实截图；Pages 已部署 https://ihopefulchina.github.io/Larto/ |
| 5 | GitHub、v0.1.0、无 bug | `.github/workflows/*`, 本文件 §3 | **v0.1.0 已发布**（未签名）；签名与真实飞书 UAT 仍为已知限制 |
| 6 | 跨平台发行 | `src/main/*`, `electron-builder.yml`, `.github/workflows/*` | v0.1.1：macOS arm64/x64、Windows x64、Linux x64 |

**范围外 / 不做**：小程序/网关/工作台等其它开发者工具模块；32 位系统；账号密码自动登录；任何形式的"假登录"或伪造 open-apis 响应；把 `<webview>` 的 `contextIsolation`/`sandbox` 关掉。

**硬约束（违反即回退）**

1. `<webview>` 保持 `contextIsolation=true, sandbox=true, nodeIntegration=false`（`src/main/window.ts` 的 `will-attach-webview` 强制）。JSAPI 桥只能通过 `src/preload/guest.ts` 注入。
2. 主进程只暴露 `src/shared/ipc.ts` 里声明过的通道；新增通道必须同时改 `shared/ipc.ts`、`preload/shell.ts` 白名单、`main/ipc.ts`。
3. MCP 只监听 `127.0.0.1`，默认端口 17331，本身无额外鉴权；不要转发该端口。可选的 Chromium 远程调试端口默认关闭，开启后也只绑 `127.0.0.1:17332`。
4. 不提交密钥、Cookie、租户信息、截图中的个人信息。会话仅用 `safeStorage` 存于 userData。
5. 发布矩阵固定为 macOS arm64/x64、Windows x64、Linux x64；Electron 44 不提供 Windows 32 位与 Linux armv7l 包。macOS 最低 13（Ventura）。

## 1. 现状快照（更新于 2026-11-09）

- 当前桌面端和 `larto-mcp` 版本均为 **0.3.0**。版本变更见 `CHANGELOG.md`，发布验证见 `docs/progress.md`。
- 窗口拖动只在顶栏。模拟器列、状态栏、导航标题不是拖拽区（0.2.1 为修弹层点击吞事件而移除）。机型与缩放在模拟器列上方的工具条，不在顶栏。
- GitHub Release v0.2.1 的打包与 `publish-release` 成功；`publish-mcp` 因 npm Trusted Publishing `ENEEDAUTH` 失败，包由维护者本机补发，当时 registry 上的 latest 为 0.2.1。每次发版分别核对 GitHub 与 npm 结果。
- 阶段 5 清单未收口：真实登录恢复、切租户、`h5sdk.config` / `requestAuthCode` / `requestAccess`、PC 预览推送仍待 UAT。签名与公证未做。进度里对弹层点击和 DevTools zoom/全屏错位的记录仍是「待用户确认」，本次未重跑 e2e。
- 自动化门禁与历史验证结果以 `docs/progress.md` 最新记录为准，不要把旧快照里的用例数当成当前结果。

## 2. 开发环境与命令

```bash
# 需要 Node ≥ 22.12、pnpm ≥ 10（package.json 里 packageManager 指定了 pnpm 版本，corepack 会自动用）
pnpm install
pnpm dev              # electron-vite 热更新开发
pnpm typecheck        # 三个 tsconfig
pnpm test             # vitest（tests/**）
pnpm build            # 产出 out/
pnpm e2e              # 需要先 build；MCP 驱动的端到端冒烟（本机有屏幕即可，不需要登录）
pnpm dist:mac         # 本机打 macOS arm64+x64 dmg/zip
pnpm dist:win         # Windows x64 安装版、便携版与 zip
pnpm dist:linux       # Linux x64 AppImage/deb/rpm/tar.gz
# 完整跨平台矩阵由 .github/workflows/release.yml 在各原生 runner 构建
pnpm icons            # 由 resources/logo-source.png 重新生成 icns/png
pnpm format           # prettier --write
```

- 日志：Electron `userData/logs/main.log`（macOS `~/Library/Application Support/Larto`；Windows `%APPDATA%/Larto`；Linux `~/.config/Larto`）。
- 设置：同目录 `settings.json`；会话：有受保护的系统密钥环时写入 `account.json`（Cookie 经 safeStorage 加密），否则只保留在当前进程内存中。
- 一次性自检：`pnpm exec electron . --smoke-test=/tmp/smoke.png`（CI 用；等 guest 附着后截图退出，非 0 表示失败）。
- 打包自检使用隔离配置和内置测试页。已挂载的 DevTools 单独等待网络初始化，随后检查断网与恢复、页面日志分组、JSAPI 路由和其他包内服务。任何要求 Rust 的检查发生回退均失败。一般网页不注入测试日志，不切换网络。
- 开发时 MCP 地址：`http://127.0.0.1:17331/mcp`，健康检查 `GET /health`。

## 3. 阶段计划

每个阶段 = 目标 → 具体步骤 → 验收标准 → 验证命令。按顺序做；阶段 5–7 需要真实飞书账号和 Apple 开发者账号，由用户配合。

### 阶段 1 — 交互与像素级还原复核（0.5 天）— 已完成 2026-09-04

目标：对照官方工具行为逐项核对 UI（原研究文档已移除，规则保留在代码注释）。

结果：iPhone/Android/iPad/iPad Pro/PC 六种机型、50%–150% 缩放、深/浅主题、DevTools 开关截图复核（`/tmp/larto-e2e/p1-*.png`，未入库）。修正：窗口最小宽度随机型（`window.ts#fitWindowToDevice`，官方规则 `deviceWidth + 70 + 387 + 100`，按显示器工作区裁剪，窗口过窄时自动加宽）；模拟器内容溢出时用 `margin: auto` 居中而非 `justify-content: center`（避免左侧被裁切）；缩放后的机身用 `.gadgetBox` 包裹成缩放后的实际尺寸，滚动/居中按视觉尺寸计算；滚动条改为悬停显示。剩余人工核对项如下，供后续再校：

1. 运行 `pnpm dev`，核对顶栏、地址栏、历史记录、机型和缩放操作。当前工作区按用户指定的微信开发者工具风格调整，命令栏 52px，设备栏 34px。原飞书工具的窗口样式仅用于历史对照。保留网页调试、设备仿真与真实鉴权行为。
2. 检查亮色主题下 `styles/app.css` 的 token（官方仅有暗色，亮色是按同一结构推导的），确保对比度 ≥ 4.5:1。
3. 检查 iPad/PC 的窗口最小尺寸和滚动。手动缩放时允许滚动。iPad Pro 在 410 × 530 的画布上点击「缩放至窗口（仅一次）」后应为 38%，窗口大小、网页 CSS 视口、DPR 和安全距离保持不变。开启「自动适应窗口」后旋转到横屏应为 30%，放宽至 760 × 792 后为 55%。缩放不重载网页。切换 PC 恢复原比例。核对地址栏的后退和前进，检查页面内跳转保留 JSAPI 菜单且不会回到启动空白页。

验收：无明显错位；截图对比差异只在字体渲染层面。验证：`pnpm e2e` 仍通过；人工截图存 `/tmp`（不要提交）。

### 阶段 2 — JSAPI 覆盖面补齐（1 天）— 差集核对完成 2026-09-04

目标：官方 preload 支持而我们缺失的方法补全；保持三类路由（`main`/`shell`/`mock`，见 `shared/jsapi.ts`）。

结果：研究文档 §5.3 三张表（宿主实现 / 固定 Mock / 未列出）与 `JSAPI_MAIN_METHODS`、`JSAPI_SHELL_METHODS`、`jsapi-mocks.ts` 逐项对比，无缺失方法。下列细节项仍可打磨（非阻塞）：

1. 用官方 `extraResources/h5/preload.js` 的方法表（研究文档 §5.3）对比 `JSAPI_MAIN_METHODS`/`JSAPI_SHELL_METHODS`/`jsapi-mocks.ts`，列出差集。
2. 界面层验证 `biz.navigation.setLeft/setRight/setMenu` 的按钮、操作菜单取消与底部安全区、输入法选词、键盘提交、工作区焦点和关闭网页后的回调。验证提示替换与跨接口关闭，以及图片预览的滑动切换、移动端长按保存和 PC 下载。界面见 `renderer/components/JsapiOverlays.tsx`、`ImageViewer.tsx` 与 `NavBar.tsx`。
3. `mock` 类：与官方相同的固定值（`jsapi-mocks.ts`），不要"更真实"。
4. `main` 类：`device.geolocation.*` 使用 `settings.mockLocation`（设置里可改）；未配置时返回 1001，设置界面说明该行为。
5. 每加一个方法：在 `tests/` 加路由分类断言；在 `scripts/e2e.mjs` 的测试页里加一次调用并断言 `:ok`。

验收：`pnpm test`、`pnpm e2e` 通过；`get_jsapi_log` 中无 `not handler api` 的常用方法。

### 阶段 3 — `requestAccess` 授权确认 UI（0.5 天）— 代码完成 2026-09-04，UAT 待做

官方并不是打开一个确认网页：h5 渲染层内嵌的 passport web SDK（`vendor.js` 中的 `AuthzModal`）读取 `POST /authen/v1/get_auth_info_inner` 的响应——`auto_confirm && code` 直接返回；否则用 `app_info / suite_info / current_user.scope_list` 渲染确认弹窗，用户点「授权」后把**同一份** auth 参数 `POST /authen/v1/confirm_inner`，取 `data.code`；拒绝返回 `20047`（`ERRCODE_REFUSE_AUTHORIZATION`），无 code 返回 `20050`。主进程通过 `webRequest.onBeforeSendHeaders` 给这两个请求注入 `session` Cookie 与 `X-Device-Info: platform=websdk`（`libs/main/browsers/base.js`）。

实现（与官方一致）：

1. `openapi.ts`：`requestAccess` 解析 `consent`（`parseAccessConsent`），`confirmAccess` 发 `confirm_inner`。
2. `main/consent.ts` 在请求发出前记录先后顺序，`ConsentBroker.ask` 只对当前请求发出 `jsapi:consent`。主进程等候 `jsapi:consentDecision`，超过 180 秒、换页、换身份和窗口关闭均取消。新请求代替上一条 `requestAccess`，不影响并行的签名校验和获取授权码。
3. `renderer/components/modals/ConsentModal.tsx` 展示应用和套件图标、请求网站、账号与环境、权限数量和倒计时。默认列出前三项，允许展开和收起。按 Esc、点遮罩或取消均拒绝。等待确认时阻止其他弹窗覆盖，通信失败允许再次操作。
4. `jsapi-backend.ts`：`requestAccess` → 直出 code / 弹窗 → `confirm_inner` → `{code, state}`。

用真实 H5 调用 `requestAccess`，应用需关闭 auto_confirm。确认网页成功回调收到了非空 `code`，取消后触发拒绝回调。`get_jsapi_log` 只核对方法、成败和数字错误码，日志中不应出现授权码、签名和 state。**需要真实账号（UAT）。** 若线上 `app_info`/`scope_list` 字段名与 `AuthInfoInnerData` 不一致，以真实响应为准修正并回写研究文档 §5.3。

### 阶段 4 — 官网真图与文案（0.5 天）— 已完成 2026-09-04

1. 已做：应用加载本地示例 H5（审批列表，虚构数据，无账号信息），iPhone 13 + 停靠 DevTools，用 MCP `screenshot` 的 `window` 与 `devtools` 两张按 `get_state().devtools.bounds` 合成（DevTools 顶部 Chromium 的「切换语言」信息条已裁掉），暗/亮各一张，存为 `website/public/hero-{dark,light}.webp`（≈130 KB/张，3162×1690）。`index.html` 的 `.shot` 现为两张 `<img>`，按 `data-theme` 显示其一；CSS 产品图及其 token 已删除。
2. 仓库已推送；`pages.yml` 部署成功，官网 https://ihopefulchina.github.io/Larto/ 可访问。Lighthouse 未跑（待有空再测，不阻塞发版）。
3. 重新截图：复用 `docs/progress.md` 2026-09-04 条目里描述的流程（本地 http 服务 + MCP），禁止包含账号信息。

验收：Pages 部署成功。Lighthouse 性能/可访问性 ≥ 90 仍待补测。

### 阶段 5 — 真实飞书 UAT（1 天，需要用户账号）

按下列清单逐项验证并把结果写进 `docs/progress.md`（只写结论，不写账号/租户名）：

1. 登录：右上「登录」→ 子窗口出现 passport 扫码页 → 扫码 → 窗口自动关闭 → 头像/姓名/租户显示正确。断网重试提示正确。
2. 会话恢复：退出应用再打开仍为登录态（`account.json` 中的密文由 safeStorage 解密）。
3. 切换租户：菜单列出所有租户；切换后 `account:changed` 事件刷新 UI，页面重新 `config` 成功。
4. 退出登录：Cookie 清除，页面 `config` 返回 `99991691`。
5. `h5sdk.config`：在真实 H5 页面（用飞书 JSSDK）调用 → `verifyJsapiSignature` 走 `/open-apis/...`（研究文档 §5.4） → `config:ok`。
6. `tt.requestAuthCode`：返回 code，后端换 token 成功。
7. 预览：二维码用飞书 App 扫描能打开页面（`lark://client/web?isDev=1&url=...`）；`localhost` 被替换成局域网 IP 的提示正确；「PC 预览」能唤起本机飞书桌面端打开页面。
8. 切换飞书与 Lark 时先取消，确认原账号、登录窗口和配置不变。再次切换并确认后，核对当前账号退出、登录窗口关闭、域名切换。
9. `requestAccess` 分别验证同意和拒绝。等待授权时刷新网页或切换调试身份，核对旧弹窗关闭，旧操作不能让新页面获得授权码。仅低优先级域的 Cookie 更新应保留有效授权。
10. 在独立测试资料目录验证密钥库不可用和旧记录清理失败。恢复系统权限后点「重试保存」，确认没有再次扫码或切换租户。重启后核对当前租户和网页身份。若同时出现网页同步失败，分别重试两项，检查其余提示保留。
11. 多租户测试账号登录后，核对当前、需登录和缺凭据的条目不能切换。刷新列表期间确认网页独立登录不变。连续点击同一目标仅发一次切换请求。分别在切换期间断网、退出和切换环境，核对旧结果没有覆盖当前状态。切换成功后对照网页身份、授权和重启后的默认租户。测试记录不得包含账号或租户信息。

任何一项失败：先看 `main.log`；接口字段与研究文档不一致时，以线上真实响应为准更新 `account.ts`/`openapi.ts`，并把差异记进研究文档。

### 阶段 6 — 签名、公证与自动更新 UAT（0.5–1 天，需要 Apple 开发者账号）

1. 在仓库 Secrets 配置：`CSC_LINK`（Developer ID Application .p12 的 base64）、`CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`。没有证书时 Release 仍会产出未签名包（`CSC_IDENTITY_AUTO_DISCOVERY=false`），网站 FAQ 已写明 Gatekeeper 处理方式。
2. 先发一个预发布：`package.json` version 改为 `0.1.0-rc.1`，打 tag `v0.1.0-rc.1` 推送 → `release.yml` 产出 dmg/zip/`rc-mac.yml`。
3. 安装 rc.1；把 version 改为 `0.1.0-rc.2` 再发一次；在 rc.1 里「检查更新」→ 出现更新对话框 → 下载进度 → 「重启安装」→ 重启后版本为 rc.2。
4. 若 `electron-updater` 报签名校验错误，说明包未签名：macOS 上自动更新**必须**签名，此时只能保留"提示前往下载"路径（`UpdateDialog` 已有 GitHub Release 链接兜底）。

验收：rc→rc 自动更新一次成功；`spctl -a -vv Larto.app` 显示 accepted（签名时）。

### 阶段 7 — v0.1.0 正式发布（0.5 天）— 已发布 2026-09-04

1. 阶段 1–4 通过；阶段 5（真实飞书 UAT）与阶段 6（签名/公证/自动更新）**作为已知限制**写进 CHANGELOG / README / `progress.md`，不阻塞首发。
2. 已更新 `CHANGELOG.md` 与 README 截图；`package.json` version = `0.1.0`。最低系统版本与 Electron 44 对齐为 macOS 13。
3. tag `v0.1.0` 已推送。GitHub Release 含 arm64 dmg/zip/`latest-mac.yml`：https://github.com/ihopefulChina/Larto/releases/tag/v0.1.0 。`release.yml` 改为先 `--publish never` 再 `softprops/action-gh-release`（避免 dmg/zip 并行创建 Release 的 422）。
4. 干净机器首次安装 / Gatekeeper / 登录鉴权仍待人工（阶段 5–6）。

### 阶段 8 — v0.1.1 跨平台发布（1 天）

1. 消除宿主平台假设：macOS 使用隐藏标题栏与应用菜单；Windows/Linux 使用原生窗口框架和对应菜单；诊断信息显示真实操作系统；MCP stdio 桥能在三个平台查找并启动已安装应用。
2. 会话落盘继续使用 `safeStorage`。Linux 若 `getSelectedStorageBackend()` 为 `basic_text`，不得把 Cookie 写成可逆的弱保护数据；保持本次会话、提示需要系统 keyring，并在可用后再持久化。
3. 构建 macOS arm64/x64 的 dmg+zip、Windows x64 的 NSIS 安装包/portable/zip、Linux x64 的 AppImage/deb/rpm/tar.gz。不同 target 必须使用不冲突的文件名。
4. Release workflow 在原生 runner 构建，最终 job 一次性创建 GitHub Release；发布 `latest-mac.yml` / `latest.yml` / `latest-linux.yml`、`SHA256SUMS.txt`，并生成 GitHub artifact provenance。标签必须与根包和 MCP 包版本一致。
5. 官网与 README 的首要任务是让开发者确认能力、安全边界并选择正确下载；系统自动识别只做推荐，始终提供完整手动下载矩阵。截图使用匿名本地示例页，不含账号、租户或内部域名。
6. 发布前跑本文件 §5 全套、本机 macOS arm64/x64 包启动；发布后等待 CI、Release、Pages 和 npm registry 的最终状态，再记录真实结果。未签名/未公证、Windows SmartScreen、Linux keyring、真实飞书账号 UAT 均需如实披露。

验收：`v0.1.1` Release 中各平台资产与 SHA-256 清单齐全，Actions 原生 smoke 通过，官网 Pages 已部署；`npm view larto-mcp@0.1.1 version` 可查。任何一项未完成都不能写成已发布。当前桌面与 MCP 包版本为 **0.3.0**。窗口拖动只在顶栏；模拟器列不再是拖拽区。没有 Developer ID 的 macOS 包检查更新时前往下载页。每次发版都需单独核对 npm 上的版本、latest 标签和包完整性。发布结果以 `docs/progress.md` 最新记录为准。

### 后续（v0.2+，非必须）

- ~~DevTools 面板宽度可拖拽（现为固定比例）；记忆宽度到 settings。~~ 已做：官方左右栏 sash，宽度写入 `settings.simulatorColumnWidth`。
- MCP 已增加 `network_log`，通过 guest Session 的 `webRequest` 采集，打开或关闭 DevTools 均可用。后续评估 `set_mock_location` 和 `login_state`。
- 代理后续验收覆盖受管系统代理、企业 PAC 和代理认证环境。单机代理规则、实际路由与回滚已纳入阶段 1l。
- 工作区语言与主题联动已纳入 1e。升级 Electron 时复测 DevTools 首次加载、本地翻译资源、外观刷新和用户单独偏好。

## 4. 关键实现约定（改代码前必读）

- **设备仿真**。启动时批量读取 `devices.profiles`、`devices.orientations`、`devices.system_info` 和 `devices.languages`，分别校验和回退。新旧网页系统信息接口与设备信息面板使用已应用的机型和视口。改机型走 `simulatorActions.changeDevice()`，渲染层同步设置当前语言的 UA，经 `guest:setDevice` 传递移动端 CSS 视口或 PC 实际尺寸。主进程用 `webContents.debugger` 发送 `Emulation.setDeviceMetricsOverride`、`setTouchEmulationEnabled` 和 `setEmitTouchEventsForMouse`。保留首航屏障和重载确认。
- **DevTools 停靠**：`<webview>` 不能做 DevTools 宿主（electron#15874 Elements 空白）。用主进程 `WebContentsView` 叠加在窗口上，渲染层 `DevToolsPane` 只负责占位与上报 `getBoundingClientRect()`。两个坑已在 `devtools-dock.ts` 注释：① devtools:// 前端提交后 RWHV 处于 hidden，`did-finish-load` 后需 remove+add 一次 child view 才会绘制；② 相同 bounds 不要重复 `setBounds`，否则 surface 重置、`capturePage` 失败。模态框打开时 `setDevToolsBounds(visible=false)` 隐藏叠层。
- **JSAPI 桥**：`preload/guest.ts` 在主世界注入三种桥（iOS `WebViewJavascriptBridge`、PC `__LarkPCSDK__`、Android `LkWebViewJavascriptBridge`），根据机型 UA 选择；消息经 `ipcRenderer.sendToHost` → 渲染层 `jsapi/host.ts` 路由：`main` 走 `jsapi:backend` IPC，`shell` 由 React 覆盖层渲染，`mock` 直接回。经过渲染层的调用记入 `jsapi:log`（MCP `get_jsapi_log`）。
- **账号**：`account.ts` 在子窗口加载 passport 登录页（研究文档 §4），成功页跳转时抓 `session` 等 Cookie；Cookie 明文只存在内存，落盘经 `safeStorage.encryptString`。`env` 切换必登出。
- **设置**：`store.ts` 原子写 JSON，Zod schema 在 `main/settings-schema.ts`（不要把 zod 打进渲染包）。渲染层通过 `settings:get/set` 与 `settings:changed` 事件同步（zustand `useApp`）。
- **IPC 契约**：`shared/ipc.ts` 是唯一事实来源；`preload/shell.ts` 只放白名单通道；`renderer/lib/bridge.ts` 的 `invoke/on` 带类型。
- **MCP**。Rust 负责无状态 HTTP 服务，普通状态、设备列表以及三类常规日志查询直接读取实时数据，打包自检在同一次请求中比对网页、监听端口和机型列表。其余调用按监听进程共用一套 SDK 工具，检查参数、并发请求编号及端口切换。回退时使用 `StreamableHTTPServerTransport`。新增工具需同步 `mcp.ts`、stdio 工具目录、Rust 包内目录、README 表格和 `scripts/e2e.mjs`。

## 5. 验证矩阵（提交前必跑）

| 命令 | 覆盖 | 时长 |
| --- | --- | --- |
| `pnpm format:check` | 代码风格 | 2s |
| `pnpm typecheck` | 三进程类型 | 10s |
| `pnpm test` | 纯函数 | 1s |
| `pnpm build && pnpm e2e` | 启动、仿真、JSAPI、DevTools、截图、主题、清缓存 | 15s |
| `pnpm dist:mac` 后分别检查 arm64/x64 `.app`、dmg、zip | macOS 双架构打包完整性 | 3–6min |
| GitHub Release matrix smoke | Windows x64 / Linux x64 原生启动与截图 | 5–15min |

CI（`.github/workflows/ci.yml`）在 macOS arm64/x64、Windows x64 与 Linux x64 跑静态检查、构建和原生 `--smoke-test`。设置 `LARTO_SMOKE_RUST_MCP=1` 并使用本地 `data:text/html,` 测试页时，从源码构建运行与解包启动均需验证 Rust 服务、调试器网络、离线恢复与面板实际绘制。macOS arm64 另验导航失败和缺少面板。Linux 使用虚拟显示器。完整 E2E 仍需有显示器，发布前至少在本机 macOS 跑一遍；Release workflow 的每个平台构建结果是跨平台资产是否可发布的事实依据。

## 6. 风险与应对

| 风险 | 表现 | 应对 |
| --- | --- | --- |
| passport/open-apis 接口变更 | 登录后取不到用户/租户；`config` 一直失败 | 以线上响应为准修正 `account.ts`/`openapi.ts`；研究文档记录抓包字段 |
| DevTools 前端行为随 Electron 升级变化 | Elements 空白 / 不绘制 | 固定 Electron 主版本；`e2e` 的 DevTools 截图断言会第一时间暴露 |
| 未签名导致自动更新不可用 | `electron-updater` 报 code signature 错误 | 阶段 6；退化为"前往下载" |
| Windows/macOS 未签名警告 | SmartScreen / Gatekeeper 拦截 | README/官网明确说明；以 SHA256 与 provenance 供核验；正式签名后再移除提示 |
| Linux 无系统 secret store | `safeStorage` 选择 `basic_text` | 不持久化会话 Cookie；提示安装并启用 Secret Service/KWallet |
| macOS 权限（定位/剪贴板） | JSAPI 返回 fail | `entitlements.mac.plist` 已声明；首次调用需用户在系统设置允许 |
| pnpm ≥10 阻止依赖构建脚本 | `electron` 二进制缺失 | `pnpm-workspace.yaml` 的 `allowBuilds` 已放行 electron/esbuild/sharp |
