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
| `devices.profiles` | `{}` | 有序数组，每项含 `device`、默认 `viewport` 和按 `zh-CN`、`en-US` 索引的 `userAgents` |
| `window.sizes` | `{}` | 按机型 ID 和缩放百分比索引的窗口内容尺寸，每项含 `width`、`height`、`minWidth`、`minHeight` |
| `settings.defaults` | 无 | 默认 `Settings` |
| `settings.normalize` | `{ settings }` | 规范化后的 `Settings` |
| `settings.push_history` | `{ settings, url }` | 更新地址历史后的 `Settings` |
| `settings.clear_history` | `{ settings }` | 清空地址历史后的 `Settings` |
| `settings.load` | `{}` | `{ contents }`，文件原文，缺失时为 `null` |
| `settings.save` | `{ contents }`，已校验的 JSON 对象原文 | `{ ok: true }` |
| `logs.append` | `{ line }`，包含行尾换行 | `{ size }`，写入后当前文件的字节数 |
| `http.prepare` | `{ version, method, hasBody, passport? }` | 方法、默认请求头、超时，以及 Passport 操作对应的 URL 和公开参数 |
| `openapi.prepare` | `{ version, env, action }` | Open Platform 的 URL、方法、默认请求头、超时和公开请求体字段 |
| `url.normalize` | `{ input }` | `{ url }` |
| `url.display` | `{ url }` | `{ url }` |
| `url.is_local_preview` | `{ url }` | `{ local }` |
| `preview.mobile` | `{ url, appId?, useLanIp?, lanIp? }`，`lanIp` 仅接受 IPv4 | `{ schema, warnings }` |
| `url.guest_hash_mode` | `{ url }` | `{ mode }` |
| `url.parse_opdev` | `{ url }` | `{ url }` |
| `mock.normalize_rules` | `{ rules }` | `{ rules }` |
| `mock.match` | `{ rules, method, params }` | `MockHit` 或 `null` |
| `jsapi.classify` | `{ method }` | handler 类型和真实鉴权标记 |

示例请求和响应如下。

```json
{"jsonrpc":"2.0","id":1,"method":"url.normalize","params":{"input":"localhost:5173"}}
{"jsonrpc":"2.0","id":1,"result":{"url":"http://localhost:5173"}}
```

标准错误码使用 `-32700`、`-32600`、`-32601` 和 `-32602`。`config`、`requestAuthCode`、`requestAccess` 始终绕过 Mock 规则。

Electron 主进程暂时保留 TypeScript fallback，先用相同 fixture 做结果对比。当前 client 已接入设置 IPC 的规范化、地址历史更新/清空、冷启动 deep-link 解析和手机预览链接生成。`src/preload/guest.ts` 的同步 Mock 回调继续使用 TypeScript，避免改变 JSAPI 回调时序。此阶段不迁移 Cookie、safeStorage 或登录协议。

开发时可用 `LARTO_RUST_SIDECAR=/absolute/path/to/larto-sidecar` 指定程序，也可使用 `rust/target/{debug,release}` 的本机构建。设置 `LARTO_DISABLE_RUST_SIDECAR=1` 可停用。已打包应用只从自身资源目录启动当前架构的程序，缺失、进程退出或请求超时时保留 TypeScript 回退。

### 打包与验证

- `pnpm rust:build` 使用 `rust/Cargo.lock` 构建 release 程序。macOS 一次构建 arm64、x64 两个目标。Windows x64 使用 MSVC，Linux x64 使用 GNU。各平台的 `pnpm dist:*` 会自动执行这一步。
- electron-builder 从 `build/sidecar/${os}/${arch}` 选取当前目标，放到 `process.resourcesPath/sidecar/<arch>/larto-sidecar`，Windows 带 `.exe` 后缀。
- CI 在四类 runner 上执行 Rust 格式、单测、构建和原生 RPC 检查。设置 `LARTO_TEST_SIDECAR` 指向当前架构的可执行文件后，`pnpm test` 会额外核对实际读写回包、文件内容、飞书与 Lark 的请求参数，以及 MCP 双路径和中断接管。Release 工作流解压 ZIP 或 tar.gz，使用 `node scripts/verify-packaged-sidecar.mjs <可执行文件>` 在临时目录检查 URL、HTTP/OpenAPI 请求组装、设置、日志和进程退出码，并单独以 `--account` 验证账号记录写入、读取与清空。脚本还会以 `--mcp 0` 启动临时回环监听，核对全部 18 项工具的描述和参数，关闭 stdin 后验证进程退出。随后启动打包后的 Electron，以隔离配置加载本地测试页，核对页面、截图与主进程的真实 RPC。CI 与发布包的正常启动检查都设置 `LARTO_SMOKE_RUST_MCP=1`，由应用向自己启动的 Rust 监听器请求 `get_state`。只有请求前后为同一 Rust 子进程，且返回的 MCP 地址、页面地址与就绪状态均正确才通过。
- `pnpm e2e` 使用两个独立的 Electron 进程和同一临时目录，验证随机测试值加密、重启解密及清空。macOS 使用 `--use-mock-keychain`，Linux 缺少受保护后端时检查只留下空记录。
- 在分支上手动运行 `release.yml` 只构建和验证，发布作业只接受版本标签。

## 阶段 2：无 UI 主进程能力（已开始）

- 设备预设接入普通 sidecar。启动时并行预取一次 28 个机型、默认 CSS 视口和两种语言的 UA。对照 TypeScript 逐字段检查顺序、机型、尺寸、DPR 和完整 UA。程序不可用、旧版缺少方法、超时或数据不匹配时整表回退。结果随本次应用进程复用，侧车退出不会中断已打开的模拟器。切机与回滚直接选取当前语言的 UA。PC 实测尺寸、缩放、检查模式、CDP 和页面重载保留在 Electron。
- 设备验证覆盖实际 RPC 与 TypeScript 全量对照、错误回退、切换失败后恢复、首屏 UA 和小数 DPR。打包检查会直接请求包内二进制，打包后的应用 smoke 还会拒绝静默回退。普通启动允许回退。
- 已接入设置持久化和文件日志。主进程仅向文件操作进程传入 `LARTO_SIDECAR_DATA_DIR`。未指定绝对目录返回 `-32001`，文件操作失败返回 `-32002`，额外的路径参数返回 `-32602`。默认模式的文件方法只操作 `settings.json`、`logs/main.log` 及相应的临时文件和轮转文件。
- 保留原有设置格式、Zod 逐字段恢复、可写字段白名单和同步变更事件。设置读写单次启动进程，日志使用独立常驻进程，单次请求默认超时 1.5 秒。失败时先结束对应进程，再核对已完成的写入和执行 TypeScript 回退，避免迟到写入覆盖新状态或重复追加日志。
- HTTP/OpenAPI 已接入请求组装。Rust 根据品牌、语言和操作选择固定路由，生成请求头和公开字段。覆盖 Passport 资料、两类租户列表、切换租户，以及签名校验、授权码、授权查询与确认、PC 预览。两个 RPC 都不接收任意目标地址、Cookie、Session ID、凭证 ID、网页地址、签名、nonce、OAuth state 或真实响应。
- TypeScript 保留相同的请求规则。主进程核对完整结果，超时、进程异常或字段不一致时使用本地结果。主进程在发包前复查身份与页面，仍由 Electron 的 `session.defaultSession.fetch` 统一应用代理、显式 Cookie 和重定向策略。准备、发送和读取响应共享超时时间，发包后不通过回退重发。
- MCP 的回环监听、健康检查、Streamable HTTP、工具目录与请求分发已迁到独立的 Rust 进程。Electron 通过私有管道提供实时状态和原有 18 个工具的执行能力。stdio 桥继续使用同一份公开目录和 HTTP 接口。启动失败或进程意外退出时，TypeScript 在原端口接管新请求，已分发的工具调用不会自动重放。
- 账号文件由独立的 `larto-sidecar --account` 进程读写，只能操作指定目录的 `account.json`。普通 RPC 与 MCP 不开放下列方法。每次读写启动一个进程，失败时按设置文件相同的规则回退。Electron 保留品牌校验、`safeStorage` 加解密、实时 Cookie、登录和鉴权流程。macOS Keychain、Windows DPAPI 和 Linux keyring 仍需各自在真实环境验收。

| 账号进程方法 | 参数 | 返回 |
| --- | --- | --- |
| `account.load` | `{}` | `{ contents }`，v1 原文，文件不存在时为 `null` |
| `account.save` | `{ contents }`，含账号资料和 Cookie 密文的 v1 原文 | `{ ok: true }` |
| `account.clear` | `{}` | `{ ok: true }`，写入不含资料和密文的空 v1 记录 |

## 阶段 3：窗口层技术验证

若确实需要纯 Rust 桌面壳，单独建立 Tauri 2/wry spike，验收单窗口、远程 H5、桥注入、权限提示和三平台打包。只有在能够接受 DevTools/CDP 行为差异，或完成 Chromium 嵌入方案后，才评估替换 Electron。当前阶段不把 Tauri 原型宣称为产品实现。

## 剩余能力的优先级

1. **已接入设备预设**。已有 Rust 目录可复用，能用全量数据和首屏行为验证，且无需传递账号或网页数据。
2. **已接入手机预览**。`preview.mobile` 在一次请求内处理本机判断、LAN 主机替换、表单编码和提示选择。Electron 保留网卡枚举、完整结果校验、TypeScript 回退、二维码绘制和独立的 PC 推送。包内 RPC 检查覆盖 IPv6 替换与参数编码，应用 smoke 通过 shell IPC 检查链接、提示和 PNG 尺寸。
3. **已接入窗口尺寸计算**。复用 Rust 机型目录和缩放档位，启动时并行预取全部 168 组目标尺寸和最小尺寸。独立校验和回退，旧版 sidecar 仍能提供设备目录。切机、缩放及首次打开窗口均无需额外 RPC。显示器、原生边框、窗口位置和状态仍由 Electron 处理。
4. **下一候选为 JSAPI 路由表**。Rust 已有分类规则，渲染层仍在每次调用时使用本地分类。可以在启动时获取静态表，先全量验证方法、别名和真实鉴权路径。需要额外的只读 shell IPC，避免逐次跨进程传递参数或改变 preload 同步回调时序。
5. **暂缓登录入口、更新和代理策略**。双品牌登录入口只有四种语言组合，回调校验和会话读取依赖宿主。更新能力取决于本机签名和安装方式。代理转换规则较短，且配置可能包含凭证。单独为这些判断增加 RPC 的收益有限。

真实扫码登录、运行中的 Cookie/session、JSAPI preload 注入、Chromium DevTools 停靠、CDP 命令执行、Electron 权限策略、更新安装和发布打包继续由宿主负责。真实飞书与原生平台验收另行记录。
