# Rust 迁移计划

## 结论

Larto 的核心体验依赖 Electron 44 的 Chromium 能力，包括 `<webview>` 的沙箱、`webContents.debugger` 的 CDP 设备仿真和 `WebContentsView` 停靠 DevTools。Tauri 2、wry 或系统 WebView 可以承载网页和 React，但在 macOS WKWebView、Windows WebView2、Linux WebKitGTK 上无法直接提供同一套 Chromium DevTools/CDP 行为。一次性替换窗口层会改变产品验收标准，尤其是右侧停靠 DevTools、移动设备 UA/视口仿真和真实 JSAPI 桥。

因此采用可回退的增量迁移。

## 阶段 0：Rust 领域核心（已开始）

- 新增 `rust/` Cargo workspace 和 `larto-core` crate。
- 迁移不依赖 Electron 的设置模型、URL/deep-link 解析、设备目录/视口计算、JSAPI 分类和 mock 规则。
- 用 Rust 单元测试锁定当前 TypeScript 行为。
- Electron 继续作为运行时宿主，现有登录、Cookie、guest WebView、CDP、DevTools 和 MCP 行为不变。

验收命令：

```bash
cargo test --manifest-path rust/Cargo.toml
cargo fmt --manifest-path rust/Cargo.toml -- --check
```

## 阶段 1：Rust sidecar 试点（已开始）

`larto-sidecar` 在默认模式下使用标准 JSON-RPC 2.0 的逐行传输。每行一个请求，stdout 只写 JSON 响应，诊断写 stderr。无 `id` 的通知不返回内容。领域逻辑保持无状态，文件操作只接受主进程在子进程启动时选定的配置目录。

当前方法如下。

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `devices.search_index` | `{}` | 按机型顺序返回 `{ id, models, tags, system }` 数组，查询和排序留在本地界面 |
| `devices.custom` | `{ devices }` | 由移动端模板生成自定义机型、视口及中英文 UA，拒绝重复、超限和非法字段 |
| `devices.custom_fit` | `{ device, width, height }` | 按当前自定义屏幕和可用画布计算一次性缩放比例 |
| `devices.profiles` | `{}` | 有序数组，每项含 `device`、默认 `viewport` 和按 `zh-CN`、`en-US` 索引的 `userAgents` |
| `devices.system_info` | `{}` | 按机型 ID 索引的网页系统信息，移动端提供状态栏和安全区坐标 |
| `devices.languages` | `{ systemLocale }` | 系统、简体中文与英文的应用语言、模拟网页区域、请求语言列表和内置 DevTools 语言 |
| `devices.accelerometer` | `{}`，启动时读取一次 | `{ intervalMs, tilt, shake }`，100 毫秒间隔、40 组 X/Z 读数与 12 个 X 轴偏移，单位为千分之一 g |
| `devices.compass` | `{}`，启动时读取一次 | `{ intervalMs, turn, sweep }`，从起始方向算起的整数偏移量，单位为十分之一度 |
| `devices.backlight` | `{}`，启动时读取一次 | `{ gains, retainOnNavigation }`，百分比对应的 sRGB 增益和文档间保留亮度的平台 |
| `devices.orientations` | `{}` | 26 款移动设备的横屏尺寸、网页视口、侧边安全距离、网页方向锁和旧版 SDK 旋转角度。PC 独立响应式布局 |
| `devices.fit_zoom` | `{ deviceId, width, height }` | 适合当前画布的移动设备显示百分比。选择能完整显示的最大预设，最高 100%。50% 仍放不下时返回更小的整数百分比 |
| `window.fit_steps` | `{}` | 按移动端屏幕边长索引 1% 至 100% 的最小画布像素与建议分栏宽度，横竖屏共用 |
| `window.toolbar` | `{ actions }` | 已排序的工具栏操作 ID，返回 `normal`、`limited` 两组布局，每组按 4 至 8 个位置排列 |
| `window.shortcuts` | `{}` | `mac`、`other` 各含 7 项工作区命令和 9 个按键组合 |
| `window.devtools_bounds` | `{ area, previous }` | 独立调试器的外框和最小尺寸。两个矩形均用屏幕逻辑像素，`previous` 首次为 `null`，允许负的显示器原点 |
| `window.sizes` | `{}` | 按机型 ID 和缩放百分比索引的窗口内容尺寸，每项含 `width`、`height`、`minWidth`、`minHeight` |
| `settings.defaults` | 无 | 默认 `Settings` |
| `settings.normalize` | `{ settings }` | 规范化后的 `Settings`。启用 `serde_json` 的 `float_roundtrip`，确保 JS 数值往返一致。旧版改变定位坐标或 Mock 内容时按原始补丁回退 |
| `settings.push_history` | `{ settings, url }` | 跳过带登录参数的网址，身份链接不自动重开。按规范化 URL 保留最近 10 条不同记录的 `Settings` |
| `settings.clear_history` | `{ settings, clearLastUrl? }` | 清空地址历史后的 `Settings`，只有明确传入 `true` 时才同时清除启动网址 |
| `settings.edit_address` | `save` 或 `unpin` 带收藏列表和目标网址，保存时传名称，编辑时加原网址。单条 `remove` 带历史、启动网址和目标网址 | 仅返回 `{ bookmarks }` 或 `{ urlHistory, lastUrl }` |
| `settings.load` | `{}` | `{ contents }`，文件原文，缺失时为 `null` |
| `settings.save` | `{ contents }`，已校验的 JSON 对象原文 | `{ ok: true }` |
| `settings.save_checked` | `{ contents, expected }`，上次原文或 `null` | `{ ok: true }`，检测到外部改动返回 `{ changed: true }`，保留原文件 |
| `logs.append` | `{ line }`，包含行尾换行 | `{ size }`，写入后当前文件的字节数 |
| `passport.login_routes` | `{}` | 飞书与 Lark 的中英文登录地址，按品牌固定回调页，不接收网页或身份数据 |
| `http.prepare` | `{ version, method, hasBody, passport? }` | 方法、默认请求头、超时，以及 Passport 操作对应的 URL 和公开参数 |
| `openapi.prepare` | `{ version, env, action }` | Open Platform 的 URL、方法、默认请求头、超时和公开请求体字段 |
| `url.inspect` | `{ input }` | 完整的 `{ url }` 或 `{ error }`，错误值为 `empty`、`invalidPort`、`invalidUrl`、`relativePath`、`tooLong` |
| `url.normalize` | `{ input }` | `{ url }` |
| `url.display` | `{ url }` | `{ url }` |
| `url.is_local_preview` | `{ url }` | `{ local }` |
| `preview.lan_plan` | `{ rows }`，最多 256 组 IPv4 前两段组成的 16 位整数和疑似虚拟网卡标记 | 按推荐顺序排列的原行下标和类别，不含完整地址或网卡名称 |
| `preview.lan_ready` | `{}`，独立的 `--preview-check` 进程 | `true` 表示支持检查，旧版、不可用或已禁用时由主进程回退 |
| `preview.check_lan` | `{ address, port }`，仅上述独立进程，已校验的本机 IPv4 和当前预览服务的非零端口 | 返回 `connected`、`refused`、`timeout` 或 `failed`。连接前先绑定到同一地址，不发送应用数据 |
| `preview.pc_failure` | `{ issue }`，HTTP 400–599 或约定的传输、代理准备和预览拒绝类别 | `{ reason, hint?, httpStatus? }`，区分明确拒绝与送达未知，不接收网址、账号或响应正文 |
| `preview.mobile` | `{ url, appId?, useLanIp?, lanIp? }`，`lanIp` 仅接受 IPv4 | `{ schema, warnings }` |
| `preview.qr` | `{ schema }`，限定飞书网页预览前缀和至多 2331 字节的 ASCII 链接 | `{ size, mask, modules }`，模块按行排列，每格一个 0 或 1 字节，整体用 Base64 编码 |
| `url.guest_hash_mode` | `{ url }` | `{ mode }` |
| `url.parse_opdev` | `{ url }` | `{ url }` |
| `mock.normalize_rules` | `{ rules }` | `{ rules }` |
| `mock.match` | `{ rules, method, params, origin? }` | `MockHit` 或 `null`。省略来源时跳过指定网站的规则。与 `jsapi.mock_plan` 共用保留方法判断，三项鉴权和两项列表同步方法始终返回 `null`。独立筛选进程失败返回 `-32010`，超时返回 `-32011`，均不选择后续规则 |
| `proxy.plan` | `{ mode, url, bypass }`。仅手动模式发送代理地址和绕过列表 | Chromium 的 `system`、`direct` 或 `fixed_servers` 配置。校验规则和端口、规范化列表，不访问代理或目标网站 |
| `proxy.startup` | 与 `proxy.plan` 一致，打开窗口时预取 | 有序候选配置。手动和直连各自后备系统代理，系统模式只尝试一次。等会话恢复后额外等待上限 200 毫秒，不影响连接池和已有会话的处理 |
| `proxy.compare` | `{ routes }`，按模拟器、默认、图片、更新顺序传入首个同线路分区的下标，缺失为 `null` | 返回分组、缺失下标和 `same`、`different`、`partial` 或 `unknown`。不传网站、代理地址和 PAC 原文 |
| `network.connectivity` | `{}`，启动时读取一次 | 依据流量预设生成各档位的 `networkType`、`pcType`、`isConnected` 和 `wifi`。不接收网页参数或本机网络标识 |
| `network.limit_presets` | `{}`，启动时预取一次 | 编辑器的三组上下行 Kbps 和延迟毫秒数。3G、4G 与实际限速预设共用参数。Wi-Fi 示例仅供编辑，默认网络仍不限速 |
| `network.custom` | `{ profile, downloadKbps, uploadKbps, latencyMs }`，应用自定义限速时请求 | 将 `normal`、`4g` 或 `3g` 转为当前网页的 CDP 参数。速率乘 125 得到字节每秒，零表示该方向不限速。拒绝全零、超限、离线和多余字段。Electron 校验全部字段并独立回退 |
| `network.profiles` | `{}`，启动时读取一次 | `normal`、`4g`、`3g` 和 `offline`，延迟用毫秒，吞吐量用字节每秒。Electron 校验完整预设，异常或旧版时回退到 TypeScript |
| `activity.timeline` | `{ events }`，至多 500 条日志、300 条网络和 300 条 JSAPI，仅含来源、相对起点、时长和问题标记 | 前后 0.5、2、10 秒内的记录和问题索引、分类数量及跨越基准时刻的索引 |
| `network.selection` | `{ rows }`，筛选后至多 300 条相对起点、时长、状态 | 跨度、活跃时间、并发峰值与时段、失败、进行中、成功数量和成功耗时中位数、P95 |
| `network.origins` | `{ groups }`，按来源分组且按发起顺序排列的相对开始时间、时长和状态，合计最多 300 条 | 每组的活跃毫秒数、失败和进行中数量、首个失败与最长已结束请求的组内下标。无符合项时省略对应下标 |
| `network.analyze` | `{ observations, nowMs }`，最多 300 条计时（含可选 `sentMs`、`responseMs`）、状态码、错误码、缓存、重定向及可选的 `simulatedOffline`、前一跳位置 `redirectFrom`、同路径首行位置 `seriesFrom`、同次导航首个保留位置 `navigationFrom` | `{ timeline, summary, rows, chains?, peaks?, series?, navigations? }`，按输入顺序给出相对开始时间、总耗时、可选分段 `phases`、状态、慢请求标记和问题类别，区分模拟断网与普通断网。时间轴包含 `spanMs`、`busyMs` 和 `peak`，并发至少为 2 时另附各段峰值的 `offsetMs`、`durationMs`。与其他请求重叠的行附 `overlap`（`count`、`sharedMs`） |
| `files.plan` | `pick`、`media`、`video`、`read` 或 `store`，仅选项与数值 | 选择上限、媒体时长和压缩策略、读取范围和编码、保存后用量或错误码 |
| `system.ping` | `{}` | `"pong"`，仅在共享进程发生超时后检查是否恢复处理请求 |
| `jsapi.catalog` | `{}` | 按桥方法名排序的 `{ method, group, sdk, callbacks?, topic?, contact?, events? }[]`，不含响应、规则和查询条件 |
| `jsapi.routes` | `{}` 或 `{"navigation":true}` | `{ main, shell, realAuth, network, scan, webPreview, locationUpdates, compass, accelerometer, backlight, orientation }`。启用导航选项时另含 pageBack、pageClose、pageOpen，均只传方法名 |
| `jsapi.preview_size` | `{ platform, defaultSize, workArea, width?, height? }` | 返回可用区域内的预览窗口尺寸，不接收链接或页面参数 |
| `scan.decode` | `width`、`height`、`kinds`、Base64 编码的连续灰度像素 `pixels` | `{kind, text}` 或 `null`，校验单边 8 至 1280 像素、完整长度和请求的码型。只在用户选择图片时调用 |
| `site_data.inventory` | `{ local, session, comparison? }`，每类最多 4096 对 UTF-16 长度。对照时按区带上次行数、完整性标志和每行的旧下标及内容变化标志 | 每条估算字节数、稳定降序下标、分类和合计大小。对照附原行定位和增改删下标，不传键名或内容 |
| `site_data.plan` | `{ scope }`，范围为 `cache` 或 `all`。单个来源传 `{ scope: "origin", kinds }` | 返回缓存、整个分区、指定的存储类型和 Cache Storage 的清理计划。拒绝空列表、重复项、Cookie 及任意网站地址 |
| `location.policy` | `{}`，启动时读取一次 | 浏览器定位覆盖的 16 种状态转换 |
| `location.updates` | `{}`，启动时读取一次 | 飞书持续定位的定时间隔、前后台、位置变化与停止规则，不接收坐标或页面参数 |
| `permissions.policy` | `{}`，启动时读取一次 | 自动允许项、需确认项、媒体类型与单项或双项请求的决策表。拒绝返回 `null`，无需询问返回空数组，其余返回需确认的位置 |
| `capture.plan` | 截图模式、宽高，整页模式另传 CSS 视口和实际画面宽高 | `density` 和有序的 `tiles` 矩形。单边、像素总数或分块数超限时为空计划 |
| `jsapi.feedback` | `{}` | 提示时长、平台图标和遮罩、菜单项数量、输入框文案与长度上限、导航按钮顺序和显示规则、三种振动调用的提示类型和适用平台 |
| `console.analyze` | 最多 500 项 `rows: [{ key, level, current }]`，可选 `starts` 只含各次加载在快照中的首行下标，可选 `includeErrors` | 本页和全部分级统计、按最后出现倒序的组、重复组的有序 `members`。提供 `starts` 时另返回按先后排列的 `loads`，含首末下标、分级计数和首条错误下标（没有则为 `null`）。仅在 `includeErrors: true` 时附带所有错误的有序下标 `errorRows` |
| `jsapi.exit_plan` | 平台、触发方式、历史可用性、标签及页面和容器的侧滑选项、返回和关闭确认开关 | `back`、`close` 或 `ignore` 和是否提示确认。仅由模拟器的用户操作触发 |
| `jsapi.image_formats` | `{}` | 图片类型、保存扩展名、文件头特征和适用平台，不传图片、地址或请求参数 |
| `jsapi.analyze` | `{ calls }`，最多 300 项，来源类别、状态、数字错误码和当前页面标记。本页成功的可见性通知可加 `visibility` 枚举，授权请求可加 `authFlow` 枚举（`code` 或 `access`）。按路由允许签名时钟和地址差异、回传类型、`appKeyIssue` 及 `authStop` 分类。已返回的调用还可附 `callbackIssue` | 可选的 `callbackNotes` 保存回调提示及原行下标。失败、鉴权和 Mock 计数，`byFilter` 各类记录下标，当前文档最后一次 config 的下标，诊断类别。存在完整的隐藏和恢复通知时另返回 `resumes` 下标对 |
| `jsapi.mock_plan` | `{ rules: [{ apiName, enable, filtered, scope?, condition? }] }` | 按原始行顺序返回 `candidate`、`reserved`、`disabled` 或 `shadowed`，后者的 `by` 为首条覆盖规则的零基下标 |
| `jsapi.mock_batch` | `{ saved, draft }`，每行含两个本次请求内的正整数编号 | 新增、修改、移除、顺序变化和仅追加的下标。移除针对原列表，其他下标针对草稿 |
| `jsapi.mock_edit` | `{ rules, draft, index }`，已有规则和草稿只传与 mock_plan 相同的字段，新建时 index 为 null | 插入或编辑下标 `index`、挡住草稿的原行 `blockedBy` 和新受影响的原行 `hides`，下标从 0 开始 |
| `jsapi.classify` | `{ method }` | handler 类型和真实鉴权标记 |

示例请求和响应如下。

```json
{"jsonrpc":"2.0","id":1,"method":"url.normalize","params":{"input":"localhost:5173"}}
{"jsonrpc":"2.0","id":1,"result":{"url":"http://localhost:5173"}}
```

标准错误码使用 `-32700`、`-32600`、`-32601` 和 `-32602`。`config`、`requestAuthCode`、`requestAccess` 始终绕过 Mock 规则。

Electron 主进程保留 TypeScript fallback，使用相同样例比对结果。当前 client 已接入设置规范化、地址历史和收藏管理、冷启动 deep-link 解析、手机预览网卡排序、链接生成、二维码编码及 JSAPI 路由预取。`src/preload/guest.ts` 仍用 TypeScript 在同一调用栈替换和匹配 Mock 规则，定时器在微任务之后按入队顺序交付本地回调。宿主回复还须符合本次调用的文档标识，防止刷新后沿用旧结果。账号与 Cookie 文件操作见阶段 2，safeStorage 与登录协议继续留在主进程。

开发时可用 `LARTO_RUST_SIDECAR=/absolute/path/to/larto-sidecar` 指定程序，也可使用 `rust/target/{debug,release}` 的本机构建。设置 `LARTO_DISABLE_RUST_SIDECAR=1` 可停用。已打包应用只从自身资源目录启动当前架构的程序，缺失、进程退出或请求超时时保留 TypeScript 回退。

共享进程按行串行处理请求。首次超时后，客户端只追加一条空参 `system.ping`，等待期间的新请求直接使用本地实现。仅相同 ID 的 `pong` 或旧版进程的标准方法不存在错误可恢复后续请求。原请求不重发，迟到的结果不写回启动表。保留 1.5 秒期限。日志、目录、扫码和同步文件操作使用独立进程。首次启动明确没有账号或设置文件时跳过对应的同步读取，后续保存仍使用 Rust。

### 打包与验证

- `pnpm rust:build` 使用 `rust/Cargo.lock` 构建 release 程序。macOS 一次构建 arm64、x64 两个目标。Windows x64 使用 MSVC，Linux x64 使用 GNU。各平台的 `pnpm dist:*` 会自动执行这一步。常规 CI 使用 `node scripts/build-rust-sidecar.mjs --native`，只构建已执行 Rust 测试的本机目标，避免 Intel Mac 依赖另一架构的下载。Mac 打包仍准备两个目标，`rustup target add` 退出码为 1 时最多再尝试两次。手动在分支上运行 CI 或打包验证时，若默认 Apple 芯片队列长时间无可用机器，可以选择 `use_macos_15`，改用 macOS 15 的原生 arm64 环境。标签打包和常规推送不受此项影响。
- electron-builder 从 `build/sidecar/${os}/${arch}` 选取当前目标，放到 `process.resourcesPath/sidecar/<arch>/larto-sidecar`，Windows 带 `.exe` 后缀。
- CI 在四类 runner 上执行 Rust 格式、单测、构建和原生 RPC 检查。为覆盖 Intel Mac 在空目录验包的条件，CI 在安装 JS 依赖前直接用 Node 启动 Rust 构建与检查脚本。中文二维码使用独立生成的固定矩阵，另测短链接排除歧义掩码和长短链接编码解码。设置 `LARTO_TEST_SIDECAR` 指向当前架构的可执行文件后，`pnpm test` 会额外核对实际读写回包、文件内容、飞书与 Lark 的请求参数，以及 MCP 双路径和中断接管。Release 工作流解压 ZIP 或 tar.gz，使用 `node scripts/verify-packaged-sidecar.mjs <可执行文件>` 在临时目录检查 URL、HTTP/OpenAPI 请求组装、设置、日志和进程退出码，并单独以 `--account` 验证账号记录写入、读取与清空。脚本还会以 `--mcp 0` 启动临时回环监听，核对全部 19 项工具的描述和参数，关闭 stdin 后验证进程退出。随后启动打包后的 Electron，以隔离配置加载本地测试页，核对页面、截图与主进程的真实 RPC。CI 与发布包的正常启动检查都设置 `LARTO_SMOKE_RUST_MCP=1`，由应用向自己启动的 Rust 监听器请求 `get_state`。只有请求前后为同一 Rust 子进程，且返回的 MCP 地址、页面地址与就绪状态均正确才通过。自检通过 `node:http` 直连该回环地址，拒绝重定向。5 秒期限包含读取 SSE 正文。
- `pnpm e2e` 使用两个独立的 Electron 进程和同一临时目录，验证随机测试值加密、重启解密及清空。macOS 使用 `--use-mock-keychain`，Linux 缺少受保护后端时检查只留下空记录。
- 在分支上手动运行 `release.yml` 只构建和验证，发布作业只接受版本标签。

## 阶段 2：无 UI 主进程能力（已开始）

- 设备预设接入普通 sidecar。启动时并行预取一次 28 个机型、默认 CSS 视口和两种语言的 UA。对照 TypeScript 逐字段检查顺序、机型、尺寸、DPR 和完整 UA。程序不可用、旧版缺少方法、超时或数据不匹配时整表回退。结果随本次应用进程复用，侧车退出不会中断已打开的模拟器。切机与回滚直接选取当前语言的 UA。PC 实测尺寸、缩放、检查模式、CDP 和页面重载保留在 Electron。
- 设备验证覆盖实际 RPC 与 TypeScript 全量对照、错误回退、切换失败后恢复、首屏 UA 和小数 DPR。打包检查会直接请求包内二进制，打包后的应用 smoke 还会拒绝静默回退。普通启动允许回退。
- 已接入设置持久化和文件日志。主进程仅向文件操作进程传入 `LARTO_SIDECAR_DATA_DIR`。未指定绝对目录返回 `-32001`，文件操作失败返回 `-32002`，额外的路径参数返回 `-32602`。默认模式的文件方法只操作 `settings.json`、`logs/main.log` 及相应的临时文件和轮转文件。
- 保留原有设置格式、Zod 逐字段恢复、可写字段白名单和同步变更事件。设置读写单次启动进程，日志使用独立常驻进程，单次请求默认超时 1.5 秒。失败时先结束对应进程，再核对已完成的写入和执行 TypeScript 回退，避免迟到写入覆盖新状态或重复追加日志。
- HTTP/OpenAPI 已接入请求组装。Rust 根据品牌、语言和操作选择固定路由，生成请求头和公开字段。覆盖 Passport 资料、两类租户列表、切换租户，以及签名校验、授权码、授权查询与确认、PC 预览。两个 RPC 都不接收任意目标地址、Cookie、Session ID、凭证 ID、网页地址、签名、nonce、OAuth state 或真实响应。
- TypeScript 保留相同的请求规则。主进程核对完整结果，超时、进程异常或字段不一致时使用本地结果。主进程在发包前等待代理变更或回滚结束，复查身份与页面。Passport 和 JSAPI 保留 Electron 默认会话，PC 推送使用独立内存会话。两者都应用生效的代理、显式 Cookie 和手动重定向策略。准备、发送和读取响应共享超时时间，发包后不通过回退重发。
- MCP 的回环监听、健康检查、Streamable HTTP、工具目录与请求分发已迁到独立的 Rust 进程。Electron 通过私有管道提供实时状态和 19 个工具的执行能力。stdio 桥继续使用同一份公开目录和 HTTP 接口。启动时检查 Rust 内嵌目录。目录缺失、不匹配、启动失败或进程意外退出时，TypeScript 在原端口接管新请求，已分发的工具调用不会自动重放。
- Rust 监听下，`/health`、协议协商、列出工具以及普通 `get_state`、`list_devices` 和三种常规日志查询均不需要加载 SDK。Rust 在状态与设备查询只带空参数对象时移除该对象，日志查询保留参数对象并补齐默认值。保持私有管道兼容。主进程与 SDK 共用脱敏和设备字段筛选。每次读取当前机型列表，保留自定义机型的顺序和像素比。其他工具或带元数据、额外字段、非法参数的查询首次使用时建立一次主进程工具连接，由 Rust 用独立编号匹配每个请求。SDK 只处理工具参数、执行和结果校验。端口切换后重新建立连接，旧请求不会在新端口重放。
- 账号文件由独立的 `larto-sidecar --account` 进程读写，只能操作指定目录的 `account.json`。普通 RPC 与 MCP 不开放下列方法。每次读写启动一个进程，失败时按设置文件相同的规则回退。Electron 保留品牌校验、`safeStorage` 加解密、实时 Cookie、登录和鉴权流程。macOS Keychain、Windows DPAPI 和 Linux keyring 仍需各自在真实环境验收。

| 账号进程方法 | 参数 | 返回 |
| --- | --- | --- |
| `account.load` | `{}` | `{ contents }`，无需修复的 v1 保留原文。读取时在内存中补旧版本号、整理租户列表、清空类型或编码异常的附加 Cookie 密文。文件不存在时为 `null` |
| `account.save` | `{ contents }`，含账号资料和 Cookie 密文的 v1 原文 | `{ ok: true }` |
| `account.clear` | `{}` | `{ ok: true }`，写入不含资料和密文的空 v1 记录 |

### 网页保存副本的目录

`--saved-files` 进程只开放 `files.catalog`。普通进程、账号进程和 MCP 均不提供此方法。入参只有 64 位小写十六进制的 `scope`。读取配置目录中 `h5-files/<scope>` 下符合格式的条目，按存储键排序，返回 `{ entries: [{ key, size, modifiedNs }], used }`。键是可还原的虚拟名称编码，仅用于本机私有管道。主进程校验键、顺序、重复项、大小、时间和合计。超过 8192 项时本机 TypeScript 路径完整列举，不丢弃超出部分。文件选择、内容读取、保存与删除不会因该 RPC 失败而重放。

## 阶段 3：窗口层技术验证

若确实需要纯 Rust 桌面壳，单独建立 Tauri 2/wry spike，验收单窗口、远程 H5、桥注入、权限提示和三平台打包。只有在能够接受 DevTools/CDP 行为差异，或完成 Chromium 嵌入方案后，才评估替换 Electron。当前阶段不把 Tauri 原型宣称为产品实现。

## 剩余能力的优先级

1. **已接入设备预设**。已有 Rust 目录可复用，能用全量数据和首屏行为验证，且无需传递账号或网页数据。
2. **已接入手机预览**。`preview.mobile` 在一次请求内处理本机判断、LAN 主机替换、表单编码和提示选择。Electron 保留网卡枚举、完整结果校验、TypeScript 回退、二维码绘制和独立的 PC 推送。包内 RPC 检查覆盖 IPv6 替换与参数编码，应用 smoke 通过 shell IPC 检查链接、提示和 PNG 尺寸。
3. **已接入窗口尺寸和画布适配**。复用 Rust 机型目录和缩放档位，启动时并行预取全部 168 组目标尺寸和最小尺寸。切机、手动缩放和首次打开窗口同步查表。只在点击「缩放至窗口」时请求 `devices.fit_zoom`，主进程用 TypeScript 复核，旧版缺少此方法时单独回退。显示器、原生边框、窗口位置和状态仍由 Electron 处理。
4. **已接入 JSAPI 路由表**。启动时请求 `{"navigation":true}`，预取 Rust 的 69 条固定路由、19 条条件路由、导航分组与真实鉴权名单。主进程和 shell 按完整契约校验，失败整表回退。保留单条 `jsapi.classify` 兼容接口。网页调用时只做同步查表，不传用户参数。Mock 编辑器检查每条规则，保存经设置规范化，JS 正则仍在 guest 中执行。独立匹配接口的兼容性改进见第 91 项，网页同步回调继续使用原生 JavaScript。
5. **已接入地址栏与历史队列**。保留 `url.normalize` 兼容旧调用，地址栏现用 `url.inspect`，冷启动协议调用 `url.parse_opdev`，按 Chromium 使用的 JS URL 结果校验。系统入口和地址栏都拒绝带凭据的外层协议。主进程在占用启动顺序前拦截无效链接，Rust 解析器也先检查再解包。历史队列共享 `settings.push_history`、`settings.clear_history` 和 `settings.edit_address`。收藏和历史分别传输，不传代理和 Mock。旧版缺少编辑方法或清空时仍返回旧启动页，主进程按本地结果更新。`settings.normalize` 接受 `reopenLastUrl` 布尔值，旧设置默认开启。写入时若旧版 sidecar 忽略开关，主进程按 TypeScript 校验结果保存。启动时由 shell 处理自动重开与手动输入的顺序。Rust 和 TypeScript 同步区分网页路径、双斜杠主机、破损协议和有效调试链接。历史读取时还原旧工具保存的有效本地地址和包装链接，拒绝直接恢复旧包装值。相对路径的建议由工作区根据已提交文档生成，不额外传输当前网址。
6. **已接入 Mock 优先级计算**。在启动和编辑规则时由 Rust 扫描一次规则头。只要前面的同名规则仍有条件，就保留后续候选。主进程独立复核并在内存中缓存候选列表，旧二进制或结果不一致时仅该能力回退。网页首屏、规则热更新及在设置里试匹配都不逐次请求 sidecar。JS 正则、参数转换和回调顺序由原有 JavaScript 逻辑负责。
7. **已接入网络诊断和弱网预设**。启动时单独加载一次网络预设，CDP 操作、网页联网事件和 `getNetworkType` 的同步分派留在 Electron。仅在面板或 MCP 读取记录时批量分析，网络事件不等待 sidecar。主进程按同一批次逐行校验 Rust 的分类和统计，失败时返回本地结果。网址、请求内容和账号数据均不进入分析 RPC。
8. **已接入 JSAPI 诊断**。仅在右侧调用面板可见且内容更新时批量分析。Rust 按实际路由区分真实鉴权失败与规则返回的相同数字错误码。分别解释签名和票据、可信域名、应用可见性、重定向地址及授权会话错误。旧版不识别 `authFlow` 时单批回退，不改变已加载路由或网页收到的错误码。可见性通知按当前文档内首次隐藏和下一次恢复配对，忽略重复、失败、规则命中及不完整区间。时间、文档标识、方法名、原始入参、URL、响应和规则内容均不进入诊断 RPC。主进程严格校验输入和结果，旧版、超时或不一致时独立使用 TypeScript。诊断不参与鉴权、回调和规则匹配。
9. **已接入图片格式表**。Rust 为 iOS、Android、PC 定义文件头与可保存格式。主进程启动时核对本地表并缓存，旧版独立回退。识别使用实际字节，最终可用性由 Chromium 解码确认。图片请求与保存均不经过 sidecar。
10. **已接入文件操作规划**。`filePicker`、`chooseImage`、`chooseVideo`、`chooseMedia`、视频信息与另存、文件管理器复用现有主进程通道。`files.plan` 不接收文件名、来源、身份或内容。Rust 处理选择、视频尺寸和时长校验、目标码率、读取和配额，文件错误的排查建议由 `jsapi.analyze` 提供。 同一错误码下，通过 `fileIssue` 区分文件任务忙碌、页面停用、本机读写失败、临时与已保存空间、并发读取、单次读取和媒体大小限制。字段只在本地失败时出现，主进程与 Rust 复核取值。缺少新方法的旧版 sidecar 可以继续提供其他能力。
11. **已接入网页设备信息**。启动时校验 28 款设备的系统信息，整表回退与设备目录相互独立。已应用的 PC 尺寸、语言与环境由主进程补充。新旧桥与设备信息面板共用同一份模拟值，逐次调用不等待 sidecar。
12. **已接入页面退出决策**。Rust 根据平台和页面配置决定返回或关闭，区分未设置和明确关闭。旧版 sidecar 缺少此方法或结果与契约不符时回退 TypeScript。原始地址、网页标签和弹窗文案留在 shell。网页通知和 preload 同步规则不等待决策 RPC。
13. **已接入横竖屏预设**。Rust 生成横屏尺寸和各机型对 `portrait`、`landscape`、`default` 的锁定规则。启动时与 TypeScript 核对，失败时仅回退这一张表。主进程依据当前文档和手动方向即时查表。切换方向不向 Rust 发送地址或页面数据。
14. **已接入代理规则**。`proxy.startup` 同时准备首次应用与后备配置，旧版回退。`proxy.plan` 负责系统、直连和手动代理的校验与转换。Electron 向 Chromium 查询当前网站的路由并处理分区应用和回滚。按需对比时通过 `proxy.compare` 归并线路，按顺序比较完整代理链。主进程复核返回内容，异常或旧版本自动回退。
15. **已接入页面日志分析**。Rust 校验同一批记录的重复项引用和级别，按最后出现的记录排序并统计各级别原始条数。只在日志标签可见且需要刷新时分析。正文、来源、时间和搜索词不送入分析 RPC，MCP 读取仍按原有契约返回逐条记录。
16. **已接入交互反馈规则**。启动时读取 `jsapi.feedback`，在主进程和 shell 分别检查字段及平台列表，包括导航栏左侧清空、右侧显示顺序与原始索引的对应关系、图标文字策略和图片限制。规则缺失时独立回退。页面调用、输入和键盘事件不等待 RPC。弹窗队列、焦点、提示计时器和回调跟随本地文档生命周期。
17. **已接入 Mock 单条编辑规划**。Rust 计算优先级与受影响的原规则。旧程序缺少编辑方法时仅该项回退。响应对象按输入顺序写入设置，修改其他设置无需经规范化 RPC 重传规则。沿用 JS 正则匹配和同步回调调度。
18. **已接入网页截图规划**。Rust 根据实际画面和视口选择整页输出倍率，计算水平与垂直分块。主进程按 TypeScript 结果校验，旧版本、超时或计划不符时只回退此项。原生截图、剪贴板、文件选择框和导出留在 Electron。
19. **已接入网站权限决策表**。Rust 生成 12 种单项与联合请求的结果，启动时校验后缓存。站点、授权选择和剪贴板内容不传给此 RPC。Electron 处理原生确认、并发请求与文档生命周期。
20. **已接入网页图片扫码**。Rust 使用 rxing 的解码功能，按请求过滤二维码、一维条码、Data Matrix 和 PDF417。现有 qrcode 负责生成，无法识别图片。解码进程不带用户目录，TypeScript 使用单独加载的 ZXing Web Worker 兜底。两条路径均不打开结果网址。
21. **已接入网站清理计划**。Rust 生成两种全局范围与 31 种单来源组合，分别映射到 Electron 的两套存储操作。TypeScript 逐项核对计划，只在执行前回退。URL、键值与用量不进入规划 RPC。
22. **已接入模拟语言**。只传系统语言标记。主进程比对完整预设，启动后从内存选取。语言切换和网页调用均不需要新的 RPC。CDP 和 Chromium 内置翻译由 Electron 应用。
23. **已接入文件清单**。目录读取与用量统计在隔离的 Rust 进程中进行，工作区和网页读取同一来源，旧程序可以独立回退。
24. **已接入网页定位策略**。`location.policy` 在启动时生成设置、清空、关闭和换页的状态转换表，不传网站或位置。配置规范化保留精度及独立开关。旧版或结果不一致时本地校验，持续定位不增加 RPC。网站授权、实际 CDP 写入和订阅定时器由 Electron 负责。
25. **已接入飞书持续定位**。Rust 生成 24 种状态与事件组合，主进程与 shell 独立核验。开关默认关闭。只在当前文档按需启动定时器，事件发送和 SDK 回调保留在 Electron，不逐次请求 Rust。
26. **已接入长短链接二维码**。复用 rxing 编码器，Rust 负责生成矩阵和选择掩码。只传已核实的飞书预览链接，不读网卡或访问网络。先检查推荐矩阵是否有额外的定位图案，必要时在其余掩码中按正向、旋转方向和标准评分择优。Electron 逐格复核，对有歧义的旧版二维码按相同字节分段检查能否改善。短链接保留 240 像素画布，按整数像素绘制每格并至少留出四格白边。旧版、禁用或矩阵异常时使用 TypeScript，超出字节模式上限时也会尝试自动分段。回退时若自动分段在全部掩码下都有干扰，且字节模式容量足够，会检查一次整段字节编码，不缩小 PNG 数据格。密集码复用分段，候选间允许其他 IPC 运行。无需短链服务。
27. **已接入指南针轨迹**。Rust 按每秒五次生成转圈和摆动的周期采样点。主进程与 shell 校验完整返回值。开关、起始朝向和 SDK 监听器留在本机工作区，移动指针和推送事件均不经过 RPC。
28. **已接入 JSAPI 条件路由**。沿用一次性 `jsapi.routes`，统一下发新旧网络查询、Wi-Fi、扫码、持续定位、指南针、加速度计、屏幕控制和旧版方向锁的桥名。沿用 `jsapi.classify` 无开关时的原有行为。旧版缺少任何一组时回退 TypeScript，网页在当前调用栈读取模拟器开关，无需将设置和页面参数发往 Rust。
29. **已接入屏幕亮度预览**。Rust 启动时计算 101 档预览增益并下发亮度保留策略。主进程与 shell 分别检查，旧版独立回退。亮度原值和当前文档常亮请求保留在 shell，网页参数、加载时序和唤醒事件都不经过 RPC。
30. **已接入加速度计轨迹**。Rust 提供左右倾斜和单次摇动的采样表。主进程和 shell 校验表结构与数值，旧版或异常响应独立回退。SDK 启停合用 `enableAccelerometer`，旧版直调保留条件路由。定时器、模拟开关和文档归属留在 shell，逐次回调不经过 RPC。
31. **已接入网络连接状态**。Rust 由流量预设推导移动端和 PC 网络类型、联网与 Wi-Fi 状态。主进程和 shell 各自核验，旧版可继续提供限速预设。只有已确认生效的变化才发 SDK 通知。隔离的 guest preload 复用流量档位的离线标记过滤重连时的临时联网事件。保留 TypeScript 回退，浏览器事件处理不等待 RPC。网页规则、监听器与页面代次留在 Electron。
32. **已接入完整地址校验**。Rust 共用原规范化解析过程，区分端口、格式、空输入和超长错误。输入框和历史均不导航到被截短的前缀。旧二进制、禁用、超时或返回错误时回退 TypeScript。焦点、草稿和文档提交状态留在 Electron。
33. **已接入请求时间轴**。复用 `network.analyze` 批量计算相对偏移、总跨度、实际在途时间和峰值并发。合并重叠区间，排除空闲时间。旧版仍可提供其他能力，时间轴独立回退。搜索内容、请求地址、筛选条件和复制操作留在 Electron。
34. **已接入机型搜索索引**。启动时从 Rust 目录生成一份索引，展开共用预设的各个机型别名。主进程和 shell 对照 TypeScript 逐项校验，缺失、过期或字段不一致时独立回退。搜索词不进入 RPC。切换机型沿用已有的重载和网页桥流程。
35. **已接入自动适应窗口**。Rust 按 29 种屏幕边长预计算缩放表。主窗口创建后在代理规划之后发起一次后台读取，保留原 RPC 超时。首屏不等待缩放表。旧版缺少方法时仅缩放表回退。实际画布测量、匹配和临时显示比例留在 shell，不向 Rust 发送窗口位置或连续拖动事件。
36. **已接入工具栏布局**。Rust 规范化设置中的操作 ID，按组分配剩余空间。网络受限时保留恢复入口。校验失败或旧版本不支持时独立使用 TypeScript 结果。语言、窗口测量与排序草稿留在 shell。包内 smoke 需要通过 Rust 布局 IPC。
37. **已接入自定义机型**。Rust 校验持久化记录，按移动模板构造配置并计算适应比例。主进程保留 TypeScript 对照和独立回退。网页读取基于已应用配置，切换不重新请求 JSAPI 路由表。包内自检覆盖模板、视口、UA、缩放和无效输入。
38. **已接入分段耗时**。Rust 对同一请求的发送和响应事件计算各段时长。保留 TypeScript 回退，复用现有网络快照。缓存命中、重复发送和时钟异常时省略分段。进程间只增加两个可选时间戳，现有地址、请求头和正文隔离边界不变。
39. **从 JSAPI 命中记录编辑规则**。复用 `jsapi.mock_plan` 的候选行和 `jsapi.mock_edit` 的位置校验，保留两者的 TypeScript 回退。仅宿主和 preload 处理规则版本、页面归属和回调入队。每次命中不会新增 RPC。
40. **已接入工作区快捷键**。启动时并行预取 `window.shortcuts`。主进程用 TypeScript 对照两套完整映射，缺失、旧版、歧义或超时都整表回退。编译后的映射供工作区与模拟网页同步查表，保留原生菜单、DevTools 和输入法处理。不上传按键、网页内容或查找文字。
41. **已接入快捷键偏好**。Rust 在 `settings.normalize` 中按平台合并九个位置的默认按键，整表检查冲突、保留键和停用状态，只保留变更。TypeScript 同时用于录入提示、读档校验和旧版回退。只在保存时发送确认的设置，录入过程不传给 Rust。冷启动仍只预取一次 `window.shortcuts`。
42. **已接入重定向链**。沿用 `network.analyze`。每条记录至多有一个前驱，Rust 检查指向、重复引用和前驱状态，按请求顺序返回成员位置与时间跨度。时钟回退时保留成员，省略耗时。Electron 将结果还原为面板编号，检查失败、旧程序或禁用时整批走 TypeScript。Rust 不接收请求编号、地址和 Location 头。
43. **已接入网页跳转预览**。增加仅由用户启用的主进程条件路由。独立窗口按平台计算大小，旧版缺少路由组或尺寸方法时分别回退。确认、URL 校验和窗口生命周期由 Electron 控制。
44. **已接入网页存储用量**。用户主动打开面板或刷新时，Rust 计算列表中的用量和排序。主进程逐项对照，缺失方法、超时或不一致时使用本地计算。键名、值、来源与写入命令均留在 Electron。回退不会重发写入。
45. **已接入 JSAPI 接口目录**。Rust 从路由表、仅有固定值的桥方法和 SDK 别名构建只读目录。主进程缓存并与 TypeScript 全表对照。旧版缺失此方法时仍可使用已验证的 Rust 路由。搜索、模拟开关、规则编辑与回调留在 Electron。
46. **已接入自定义限速**。Rust 根据连接类型和三个整数生成流量设置。主进程保留生效配置，调试器重连时复用。旧程序可以继续提供 `network.profiles` 和 `jsapi.routes`。网络查询、监听和 preload 回调不等待限速 RPC。
47. **已接入振动提示规则**。在 `jsapi.feedback` 中生成方法对应的提示类型、脉冲次数、移动平台和展示时长。`jsapi.catalog` 补充旧版 `h5sdk.device.notification.vibrate`。旧程序的反馈策略和目录独立回退，仍可复用 Rust 路由表。页面参数、计时器与回调留在宿主。
48. **已接入旧版 H5 SDK 目录提示**。Rust 生成 23 个旧版调用名与回调提示，为导航、定位、方向等功能补充分组。旧目录缺字段或字段值不符时单独回退到 TypeScript。SDK 适配与规则原名的对照只用于查找和试算。
49. **已接入手机方向锁**。`devices.orientations` 提供设备能力与角度，`jsapi.routes` 和 `jsapi.catalog` 声明旧版锁定与解锁接口。Chromium 切换、失败回滚和回调时机由宿主控制。
50. **已接入 JSAPI 事件目录与发送诊断**。Rust 在 7 个桥方法上描述 9 个命名事件，为 `jsapi.analyze` 增加事件发送成功与失败两种提示。TypeScript 分别校验目录和诊断，旧版回退不影响已加载的 Rust 路由。监听、点击派发和连续事件计数留在本地。
51. **已接入逐次日志定位**。`console.analyze` 生成重复组的成员序列。Electron 按整批结果复核，缺少或错序时独立回退。分组、展开、上下文与复制共享同一条记录，不追加 RPC。
52. **已接入峰值并发定位**。`network.analyze` 在累计在途时间时记录并列峰值和同毫秒交接。TypeScript 独立计算并校验整批区间，缺失、错序或不一致时回退。成员定位、筛选、快照与复制留在 Electron。
53. **已接入 JSAPI 检索分类**。Rust 生成五类有序记录下标。TypeScript 对照路由、状态、计数及顺序，旧版本、结果不一致或不可用时整批回退。匹配搜索词、展开同次加载的调用和保留选中记录不新增 RPC。
54. **已接入电话与邮件的字段约定**。`jsapi.catalog` 为两项固定响应提供功能词分类、移动端起始版本和字段顺序及类型。无此信息或字段有误时仅目录回退 TypeScript。输入形态在 preload 提取，检查和模板生成留在本地，不传原文给 sidecar。
55. **已接入模拟权限和真实鉴权对照**。Rust 为七项固定响应提供目录主题，按调用顺序生成 `accessReview`。只有涉及这七项的诊断快照才带新标记。TypeScript 分别核对目录和整批诊断，任一回退均保留已加载的路由。字段检查、同次加载过滤和焦点恢复由 Electron 处理。
56. **已接入同期请求对照**。在 `network.analyze` 的同一次遍历中累计每个边界之前开始的请求数、截至该边界结束的请求数和并发时长。按行返回其他请求数与重叠时长，不展开全部请求对。TypeScript 独立处理起止事件、校验整批结果，旧版或异常时回退。只在本地展开当前选中的时间范围。
57. **已接入网页存储变化分析**。复用 `site_data.inventory` 生成旧行到新行的映射、增改及移除下标。只接收数值和标志。完整键和值仅在隔离 preload 内比较。按存储区判断是否完整，避免将缺失的样本标记为删除。TypeScript 核对全量结果，回退不重发网页操作。
58. **已接入按加载定位日志**。Rust 检查分段非空且连续、分组引用不跨段、本次加载如有日志必须在末段。旧调用不传分段时维持原输出。TypeScript 核对分段和组内下标，缺失或不一致时仅回退此次读取。文档编号、消息、来源、时间和搜索词均留在 Electron。
59. **已接入网址历史去重与容量控制**。读取旧设置和写入历史共用 Rust 的 `normalize_history`，先去重再限制数量。协议、查询与片段参与比较。历史和启动页保留最新提交的原文。主进程比对本地结果，旧程序按原始文本去重或返回旧快照时由 TypeScript 接管。列表展示和编辑留在 Electron。
60. **已接入登录入口**。顶栏、真实鉴权提示及 PC 预览共用登录窗口。启动预取四个固定入口，Electron 按品牌和语言逐一对照。缺少方法、任一项不符或禁用时，整表使用 TypeScript。焦点切换、实际回调校验和 Cookie 读取留在 Electron。
61. **已接入登录网络故障诊断**。复用 `network.analyze` 处理允许的 Chromium 错误类别和 HTTP 状态。把 407、代理连接、隧道及 SOCKS 错误归入代理问题。未知错误不发 RPC，旧版判断不同或进程不可用时沿用 TypeScript。登录地址、异常正文、Cookie 和真实耗时不进入诊断。
62. **已接入账号记录一致性检查**。私有 `--account` 进程在读写时核对当前用户、当前租户的用户标识和品牌。明确的冲突会拒绝读写，TypeScript 在解密前同样复核。兼容缺失品牌和旧记录中的可选字段。真实会话验证仍使用飞书服务。
63. **已接入同路径请求对比**。用同一快照中的首行下标表示方法、来源和完整路径相同。Rust 按开始时间和行号排序，返回每组成员、失败次数、首次失败和耗时最长的已结束请求。取消和仍在进行的请求保留在列表中，耗时不参与最长值比较。TypeScript 核对整个快照并兼容旧程序。主进程只在有更新或计时仍在进行时向面板发送整表。
64. **已接入跨组错误定位**。Rust 在扫描日志时按原始顺序记录每次错误的位置。TypeScript 校验完整顺序，旧程序缺字段或结果异常时独立回退。日志内容、来源、搜索词和增量读取的游标不进入 Rust。退出上下文和手动滚动仍由界面处理。
65. **已接入限速编辑预设**。Rust 用同一组 3G 和 4G 参数生成编辑值和浏览器限速。Wi-Fi 的示例只会在显式应用后生效。旧版、额外字段或速率不符时，编辑器单独回退到 TypeScript。保留 `network.profiles`、`network.custom` 和 `network.connectivity` 原协议。准备阶段不占用设备队列，取消和 CDP 写入由 Electron 执行。
66. **已接入独立调试器布局**。仅在分离时向 Rust 传入当前工作区和上次普通窗口的外框。主进程复核全部字段并重读可用区域。响应超过 150 毫秒、屏幕变化、方法缺失或值不符时本地计算。收起、替换模拟器和返回主窗口可使未完成的分离请求失效。调整尺寸和移动窗口期间不发 RPC。
67. **已接入网页加载失败诊断**。沿用登录与网络面板的 `network.analyze`，只传入已识别的错误常量。Chromium 明确给出 `ERR_UNSAFE_PORT` 时，Rust 和 TypeScript 都返回 `restrictedPort`。旧版返回普通连接错误时按本地结果显示。页面地址、错误详情、重载、编辑与已提交文档的判断留在 Electron。
68. **已接入工作区截图布局**。`capture.workspace` 只接收窗口内容尺寸、停靠位置和两张图的尺寸。Rust 以四条边计算像素位置，检查范围、面积及缩放舍入误差。TypeScript 校验结果并在缺失或不一致时回退。Electron 负责核对窗口与存储检查状态、获取画面和合成 PNG。
69. **已接入操作前后网络对比**。主进程按发起编号划定两批请求并按完整路径分组。`network.compare` 只接收两批分组后的状态、耗时和缓存标记，统计次数、失败、取消、重定向、等待、缓存、成功中位耗时及变化。老版本、不合法结果或不可用时只回退本次对比。没有逐请求 RPC，也不重放请求。 对比还返回成功耗时中间一条或两条样本的位置、分组筛选项和显示顺序。TypeScript 校验同耗时顺序、筛选归属和排名，保留请求编号与路径的本地映射。
70. **已接入页面耗时**。Rust 的 `network.timing` 接收相对毫秒值，计算主文档加载各段时长、最长区间和首字节到首次内容绘制的间隔。首绘允许缺失、早于文档接收结束或晚于加载完成。页面、绝对时间和资源信息留在浏览器内。旧程序或结果异常时独立回退。
71. **已接入旧版账号记录恢复**。仅在读取时接受缺版本号且必需字段完整的账号记录。可选的附加 Cookie 密文若为无效 Base64 字符串，返回空字段。兼容读取本身不改写原文件，后续正常保存和会话清理仍按原有策略执行。写入仍要求完整版本和有效编码。主进程检查环境、状态和账号一致性后调用系统密钥库，旧二进制或不兼容记录使用原有 TypeScript 读取逻辑。
72. **已接入恢复时的租户列表整理**。私有 `account.load` 读取时按当前环境筛选租户，同一用户保留首个可用条目的原登录标记，当前条目以账号主记录为准。可选密文类型错误时忽略该字段。原文件保持不变。Electron 再次核对结果，兼容旧二进制与 TypeScript 回退。明文 Cookie 的作用域和有效期检查仍在 Electron 内完成。
73. **已接入在线租户列表合并**。`passport.tenant_plan` 对合并后的列表选行。主进程先过滤环境不匹配的条目，按已登录列表、绑定列表的顺序排列。一次请求仅含按次编号的三元组，分别表示用户、品牌与租户的组合、切换凭据。未知范围和缺失凭据用零表示。Rust 选择每位用户的首行，只有范围明确且一致时才从后续行选取唯一的缺失凭据来源。返回的两个下标均与本地结果逐项核对。只有一行时直接使用，超过 4096 行、旧程序不支持、超时或结果不一致时本地处理。RPC 不传原始账号、品牌、凭据、Cookie 或登录状态，不重放网络请求。
74. **已接入手机预览网卡排序**。`preview.lan_plan` 筛选地址前缀并稳定排序。网卡名称匹配、按完整 IP 去重和手选地址校验留在主进程。排序请求不含网卡名、完整地址、MAC 或网页。生成链接的 `preview.mobile` 仍使用选定的完整地址。超过 256 行、旧版、超时或结果不一致时使用本地排序。
75. **已接入鉴权字段与中止原因诊断**。Rust 校验 `jsapi.analyze` 中的输入分类、鉴权方法、失败状态及错误码，区分字段拼写、取值冲突和本地终止。只接收固定枚举，不传应用 ID、授权消息、页面地址或加载编号。TypeScript 对整个结果做相等校验，旧版、超时或不一致时独立回退。主进程和模拟器继续执行授权，诊断不会触发重试。
76. **已接入启动面板偏好**。Rust 和 TypeScript 共同约束 `startupPanel` 的四个选项，默认为 DevTools。旧版 sidecar 无法保存新字段时由 TypeScript 处理。面板选择、网页准备、首次创建与后续显示仍由 Electron 控制。
77. **已接入页面日志保留范围分析**。沿用 `console.analyze`，仅在日志超限时补充两组匿名计数。Rust 验证数量关系，区分同站所有加载与最早保留的那次加载，计算各自移出的日志与错误数。TypeScript 复核实际移出量并兼容旧程序。不传正文、网址、时间或文档编号，也不增加请求频率。
78. **复用缩放表计算分栏宽度**。移动端固定比例和单次适应在 1% 至 100% 区间读取已有的 Rust 整数像素表，和自动适应使用相同的列宽。自定义边长和缺失的表由 TypeScript 补齐。PC 与放大比例使用原公式，拖动和键盘调整不增加跨进程计算。
79. **网页导航别名与失活检查**。扩展 jsapi.routes 的启动请求，Rust 提供 2 个返回、3 个关闭和 1 个打开链接的方法名。空参数仍返回旧表。额外分组均为界面方法的子集，不改变目录或鉴权分组。主进程和渲染层核对顺序与内容，旧版、缺项、错误归类时用 TypeScript。是否已关闭、文档归属和可用历史只在本机执行动作时判定，不增加每次调用的通信。
80. **已接入请求来源汇总**。工作区按完整来源分组。仅在打开来源列表时把冻结的匿名样本传给 `network.origins`。Rust 计算同一来源各时间段的并集，剔除空闲时间，保留首条失败与耗时最长的已结束请求位置。TypeScript 核对整个返回值，旧版、超时或异常只回退本次汇总。不改变常规轮询、路径对比和 MCP 输出。
81. **按网站规划 Mock 规则**。Rust 和 TypeScript 按原顺序分别跟踪网站与全局的默认规则，用编辑前后的候选行计算影响范围。已有规则和草稿共用请求内匿名编号 `scope`，无域名或路径。旧版不支持新字段或结果不一致时单次回退。主帧筛选和 preload 匹配保持同步，独立的 `mock.match` 仅用于显式传入样例的检查。早期包中发现的数组、对象、前瞻和全角数字差异已加入第 91 项的回归。
82. **手机预览的本机端口检查**。主进程复核已提交的本地网址和当前接口，在一次点击内使用独立 Rust 子进程，不占用常规 RPC 队列。使用已有 Tokio 能力绑定并连接本机端口。TypeScript 通过异步 Socket 实现相同的超时与无数据连接。握手后再次判断文档与网卡，提交检查后不重复建立连接。
83. **已接入网页跳转失败诊断**。在已有的 `jsapi.analyze` 快照中区分 18 种预览失败原因。Rust 按路由、调用状态和错误码核对分类，给出对应提示。旧版或不一致时按批次回退。主进程负责观察独立分区和页面事件，主网页回调不增加 RPC 等待。
84. **暂缓更新判断**。更新能力取决于本机签名和安装方式。单独为这些判断增加 RPC 的收益有限。
85. **已接入鉴权请求失败诊断**。沿用 `jsapi.analyze`。Rust 对 `config`、`requestAuthCode`、`requestAccess` 的 HTTP 错误和本地传输分类给出排查建议。仅接受已知状态与错误码组合，旧版不识别或建议不符时按批次使用 TypeScript。真实请求、会话失效和网页回调仍由宿主处理。
86. **已接入 PC 预览失败诊断**。Rust 根据错误类别或 HTTP 状态判断发送结果及下一步操作，旧版、禁用或异常时回退到 TypeScript。401 由主进程单独复查账号，408 与 5xx 提醒先核对桌面客户端。预览连接在发送前单独清理，避免在复用的 HTTP/1.1 连接上遇到 408 时重复发送。
87. **已接入临时网址和身份链接过滤**。Rust 在读取设置和写入历史时检查查询、哈希路由与身份切换指令。主进程在历史队列及读取旧文件时独立检查，旧程序返回的启动目标不能覆盖本机规则。仅本次打开时不排入历史写入，页面实际导航和编辑框交互继续由 Electron 处理。
88. **已接入相同 Mock 条件的优先级计算**。Rust 根据请求内的网站和条件编号判断前序覆盖、草稿位置和受影响行。只合并条件原文相同且适用范围覆盖的规则，保持 JavaScript 正则、网页同步匹配、鉴权和消息顺序不变。旧程序不支持条件编号时，宿主按相同规则回退。缺失或类型错误的条件字段不再放宽为无条件匹配。
89. **已接入保存设置前的文件比对**。Rust 在临时文件同步后核对已有文件的字节或缺失状态。检测到变化即清除临时文件。冲突结果不会触发覆盖写入，旧版、超时和禁用时由 TypeScript 独立核对。Electron 负责临时会话、恢复检查和重启确认。
90. **已接入批量规则对比和追加计划**。Rust 使用匿名组号和内容编号，按完全相同的项优先配对，处理同名、多站点、重复和换序。仅追加按输入顺序去重。旧版、禁用或响应不一致时回退到 TypeScript。规划 RPC 不携带响应数据、网站、接口名或表达式。
91. **独立 Mock 匹配与脚本对照**。用 `ryu-js` 转换数字，按 JavaScript 规则拼接数组并处理对象转换失败。用 `regress` 按无标志正则和 UTF-16 码元检查条件，同一次匹配缓存重复条件。只对需检查非空表达式的独立请求启动限时进程。编辑器和网页仍在本地共用 JavaScript 匹配，保留真实鉴权和同步时序。已覆盖常见边界，未证明所有语法与 V8 等价。
92. **已接入网络筛选统计**。Rust 与完整网络时间线复用一次区间扫描。同一时刻交接的请求分属两个时段，保留相对于原始记录的起点。成功耗时中位数向上取整，P95 按从小到大第 `ceil(0.95 × n)` 项计算。筛选与搜索在工作区完成，旧版、超时和结果不一致时回退 TypeScript。
93. **已接入网页回调诊断**。Rust 在现有快照中校验六类回调观察结果，结合成功或失败状态区分八种提示。拒绝未返回、已中断和事件行上的回调诊断。旧版或结果不一致时按批次回退。不向 Rust 传递网页回调名、标识、异常、参数或返回值。
94. **已接入同期活动**。稳定排序三个缓冲区的相对时间。时间窗包含两端和从窗外延伸至窗内的请求，严格跨越基准时刻才标记跨越。拒绝不安全整数、日志时长、超量记录和多余字段。旧版、超时和结果不一致时使用 TypeScript。
95. **已接入按导航分组的请求统计**。沿用 `network.analyze` 的快照顺序与状态分类。每组返回成员位置、失败和进行中数量及按发起顺序的首个失败位置。拒绝前向引用、间接引用和跨组重定向。分组无需传递网址、文档标识或本地请求编号。分组与普通网络分析共同回退，MCP 接口不变。
96. **首次启动的缩放偏好**。`settings.defaults` 和 `settings.normalize` 与 TypeScript 同步处理无偏好、旧固定比例和显式开关。仅允许保存 50 到 150 的整数，连续适配及平板单次适配可临时低于 50%。默认手机首窗复用 `window.sizes` 的 100% 目标，实时缩放沿用 `window.fit_steps`。测量边框和触摸命中留在 Electron。
97. **MCP 读取实时日志**。Rust 对控制台、JSAPI 和网络查询分别校验条数与可用筛选。默认返回 100、100、50 条，上限为 500、300、300。参数对象缺失和传入空对象含义不同。带任务、元数据、未知字段或无效值的请求完整转给 SDK。沿用 `mcp.tool` 传递合规参数，新旧两端可交叉使用。日志缓冲、身份切换清理与输出投影仍在 Electron。
98. **按筛选结果统计 JSAPI 调用**。Rust `jsapi.summary` 在打开统计时按组计算成员、异常、已计时的成功次数、中位数、P95 和耗时最长的完成记录。输入仅含快照内的组号、状态、毫秒数和回调提示标记。主进程复核结果并保留 TypeScript 回退。方法名、参数、页面与规则标识留在渲染层，不改动网页注入、同步回调或鉴权流程。
99. **JSAPI 错误码与鉴权 HTTP 状态**。Rust 基于现有诊断输入分别索引失败错误码和已验证的 HTTP 状态。仅返回快照位置，错误码限 JavaScript 安全整数。主进程核对完整索引，保留 TypeScript 回退。方法名、筛选词、加载边界与移出记录的计数留在渲染层，搜索不追加 RPC。
100. **同期活动详情**。打开时间线时生成完整快照。切换原记录时，网络复用现有报告或只向 `network.analyze` 提交当前重定向链的时序，沿用 Rust 校验与 TypeScript 回退。JSAPI 单条诊断保留恢复事件配对所需的可见性变化。已收集的控制台消息直接按编号与时间定位，无需再做整页分组。

`openapi.prepare` 继续只处理可公开的请求字段。应用 ID 先校验原始类型，有异常时保留宿主现有的转换和发送路径。在途请求、授权确认顺序和是否已到期需要根据当前文档、身份、窗口与用户输入实时判断。主进程在发包前再次核对，授权码及授权服务的响应不进入 sidecar。

真实扫码登录、运行中的 Cookie/session、JSAPI preload 注入、Chromium DevTools 停靠、CDP 命令执行、Electron 权限回调、更新安装和发布打包继续由宿主负责。真实飞书与原生平台验收另行记录。
