# 进度日志

按时间倒序追加。每条写清：做了什么、怎么验证的、结论、遗留。不要写账号/租户/密钥。

## 2026-12-22 — 主窗口尺寸计算跨平台验证通过

- **提交与本机复验**。[56c2962](https://github.com/ihopefulChina/Larto/commit/56c296222d7035fb4b129e4d38f8161f98d569bb) 已推送到 `main`。34 项专项测试、Rust 格式和 45 项测试、双架构 sidecar 构建与 RPC、Prettier、类型检查、268 项 Vitest、36 项 Node 测试、应用构建及 49 项 E2E 均通过。
- **[三平台 CI](https://github.com/ihopefulChina/Larto/actions/runs/50971323844)**。macOS arm64、Intel x64、Windows x64 和 Linux x64 各通过 14 项窗口测试。四端应用日志均确认加载 Rust 窗口尺寸表，二维码、Rust MCP 和截图检查通过。Apple Silicon 的桌面 E2E 还验证了多次切机和缩放只请求一次 `window.sizes`。
- **[发布包 smoke](https://github.com/ihopefulChina/Larto/actions/runs/50971333550)**。四个原生运行器分别解压对应的 ZIP 或 tar.gz，确认包内二进制覆盖 28 个机型和 6 档缩放。应用启动、截图和退出检查均通过，四份截图均已上传。macOS 9 项、Windows 5 项、Linux 5 项产物通过清单检查。
- **发布边界**。两条工作流均在首次运行通过。`verify-npm`、`publish-release`、`publish-mcp` 均跳过。未打标签或发布。实体多屏切换、不同显示缩放下的实际窗口边框、真实飞书登录与 JSAPI、安装升级和正式签名仍待 UAT。

## 2026-12-22 — 主窗口目标尺寸和最小尺寸迁入 Rust

- **范围**。评估窗口尺寸、JSAPI 路由、登录入口、更新和代理策略后，优先复用已有机型目录。空参 `window.sizes` 一次生成 28 个机型 × 6 档缩放的尺寸表。启动时并行读取，全表比对后同步用于首次打开、切机和缩放。Electron 保留工作区裁剪、原生边框、已有窗口恢复、全屏和最大化处理。未新增公开 IPC，未向 Rust 发送屏幕或窗口位置。
- **回退验证**。禁用、超时、进程退出、旧版缺少方法或任意一项错误时独立使用 TypeScript。非预设缩放和自定义机型按原公式计算。在隔离目录分别启动新版、旧版和禁用 sidecar 的 Electron，iPhone 17 Pro 以 85% 缩放启动时，三份截图均为 2360×1646 像素。旧版仍使用 Rust 设备目录，窗口尺寸单独回退。
- **本机检查**。34 项相关测试、Rust 格式与 45 项测试、双架构 sidecar 构建、Prettier、类型检查、268 项 Vitest、36 项 Node 测试及应用构建通过。启用和禁用 sidecar 各通过 49 项 E2E，切机和缩放期间未重复请求尺寸表。Clippy 仅报告 `devices.rs` 原有的两处参数过多提示。
- **本机包验证**。macOS arm64 原生和 x64（Rosetta）临时签名 ZIP 均通过签名完整性、解压启动、包内 RPC、手机二维码、Rust MCP、截图及退出检查。两份日志均确认 `window sizes: Rust`。打包应用的 smoke 会在窗口尺寸回退时失败，正常启动仍允许回退。
- **遗留**。原生 Intel、Windows、Linux 的窗口边框和工作区、实体多显示器切换、真实飞书登录与 JSAPI 仍待 UAT。本轮未触发远端 CI 或发布。

## 2026-12-22 — 修复 macOS CI 截图失败

- [3c9a053 的 Intel 任务](https://github.com/ihopefulChina/Larto/actions/runs/50961597365/job/157325095493) 在二维码和 Rust MCP 检查通过后，`capturePage` 报 `UnknownVizError`。运行器日志记录了五次 EGL 初始化失败和 GPU 进程退出。macOS CI 的两条 smoke 命令现与发布包一致，使用 `--disable-gpu`。正常应用启动、桌面 E2E 和发布包配置均未改动。
- 从工作流提取两条命令，在本机隔离目录执行。正常页面通过二维码、Rust MCP 和截图检查，无法访问的页面按预期返回非零退出码并生成失败截图。保留原生四架构 CI、截图和失败退出断言。

## 2026-12-22 — 手机预览链接与 LAN 替换跨平台验证通过

- **提交与本机复验**。[2ebfaa1](https://github.com/ihopefulChina/Larto/commit/2ebfaa15c8c5a04a109c8a20f92c29c1e6fa9575) 已推送到 `main`。首次复验时预览和 OpenAPI 各有一次 RPC 超时，未调整超时阈值。独立测量首次响应均在 7 毫秒内，调试版、发布版分别通过 53 项相关测试。Rust 格式与 42 项测试、双架构 sidecar 构建与 RPC、Prettier、类型检查、258 项 Vitest、36 项 Node、应用构建和 48 项 E2E 通过。
- **[三平台 CI](https://github.com/ihopefulChina/Larto/actions/runs/50957157707)**。macOS arm64、Intel x64、Windows x64、Linux x64 均通过 21 项预览测试，原生启动日志均记录 `preview.mobile` 调用、二维码检查和 Rust MCP `get_state` 成功。Apple Silicon 还通过了桌面 E2E。
- **[发布包 smoke](https://github.com/ihopefulChina/Larto/actions/runs/50957166397)**。首次 macOS 任务因 GitHub 托管运行器容量不足未启动，单独重跑该任务和下游 Intel 验证后通过。四个原生运行器分别解压对应的 ZIP 或 tar.gz，包内 sidecar 的 IPv6 到 LAN IPv4 替换、链接编码、18 项 MCP 工具目录及应用启动、二维码与截图检查均通过。macOS 9 项、Windows 5 项、Linux 5 项产物通过清单检查。
- **发布边界**。`verify-npm`、`publish-release`、`publish-mcp` 均跳过。远端标签未变，未发布。真实飞书手机扫码、局域网可达性、PC 推送唤起、登录与 JSAPI、安装升级及正式签名仍待 UAT。

## 2026-12-22 — 手机预览链接和 LAN 替换迁入 Rust

- **实现**。新增普通 sidecar RPC `preview.mobile`，在一次请求中判断本机地址、替换主机名、编码链接并选择提示。修正 Rust 对 `localhost..` 的误判。Electron 按需读取一次网卡，逐项核对链接和提示，异常或不一致时整体回退 TypeScript。二维码绘制、复制、PC 推送和公开 IPC 保持原样。
- **回归**。53 项相关测试通过，覆盖 IPv4、IPv6、子域、端口、中文、查询、片段、可选 appId、禁用和缺少 LAN、无效响应与真实二进制对照。PC 测试在传输边界拦截请求，验证原始 URL、单次 PUT、未登录和切换账号或环境时不发包、失败不唤起客户端。未模拟成功响应。
- **本机验证**。Rust 格式和 42 项测试、双架构 sidecar 构建与 RPC、Prettier、类型检查、258 项 Vitest、36 项 Node 测试和应用构建通过。启用与禁用 sidecar 各通过 48 项 E2E。另用当前二进制、缺少方法的旧二进制和纯 TypeScript 生成同一测试地址的二维码，三份 240×240 PNG 的 SHA-256 一致，macOS Core Image 离线解码均还原预期链接。
- **应用 smoke**。开发构建启用与禁用 sidecar 均通过 shell IPC 生成二维码。macOS arm64 原生和 x64（Rosetta）临时签名 ZIP 解压后通过签名完整性、包内 RPC、二维码 IPC、Rust MCP、截图与退出检查。两份应用日志均记录了 `preview.mobile` 调用，未出现测试链接。Clippy 仅报告已有的两处设备构造函数参数过多提示。
- **边界**。原生 Intel、Windows、Linux、正式签名、真实飞书手机扫码及局域网可达性、PC 推送成功后唤起、登录与 JSAPI 仍待 UAT。未触发远端 CI、未发布。

## 2026-12-22 — 设备预设、视口与 UA 跨平台验证通过

- **提交与本机复验**。[6a33809](https://github.com/ihopefulChina/Larto/commit/6a3380930a25648c866c6b26115cb2ebeb787eca) 已推送到 `main`。提交前 69 项相关用例、Rust 格式与 37 项测试、双架构 sidecar 检查、格式、类型、237 项 Vitest、36 项 Node 测试、构建和 48 项 E2E 均通过。
- **[三平台 CI](https://github.com/ihopefulChina/Larto/actions/runs/50948627381)**。macOS arm64、Intel x64、Windows x64 和 Linux x64 均通过原生 RPC、构建、启动与 Rust MCP `get_state`。四端应用日志均确认加载 Rust 的 28 个设备预设。Apple Silicon 首次排队 15 分钟后因 GitHub 运行器容量不足被取消，[单独重跑](https://github.com/ihopefulChina/Larto/actions/runs/50948627381/job/157290053619) 通过 48 项 E2E，含首屏英文 UA、Nexus 5x 小数 DPR、快速切机和 PC 自适应。Windows 按既有配置排除 1 项 Unix 专用 Rust 测试并跳过 3 项符号链接用例，其余通过。
- **[发布包 smoke](https://github.com/ihopefulChina/Larto/actions/runs/50948634778)**。四架构分别在原生运行器解压 macOS 和 Windows ZIP、Linux tar.gz。包内预设、双语 UA、小数 DPR、18 项 MCP 工具目录、应用启动与截图检查通过，三平台共 19 个文件通过清单校验。CI 和发布包共 8 份截图归档均核对提交、SHA-256 与 PNG 解码。
- **发布边界**。分支验证中 `verify-npm`、`publish-release`、`publish-mcp` 全部跳过。未打标签、未发布。真实飞书登录和 JSAPI、手机预览、安装升级及正式签名仍待 UAT。

## 2026-12-22 — Rust 接管设备预设、默认视口和双语 UA

- **范围**。按[迁移计划](RUST_MIGRATION_PLAN.md)优先接入可一次生成、无需登录数据的设备预设。主进程启动时调用一次 `devices.profiles`，逐字段核对 28 个机型和 56 条 UA。shell 通过只读 `devices:profiles` 获取快照，原生菜单、模拟器、`devices:list` 和 MCP 共用同一目录。保持原有公开字段、首屏屏障、PC 实测尺寸、触控、CDP 队列与重载确认。修正 iOS 26.0.0 被截成 26 的问题，并保留 Nexus 5x 的 2.6 DPR 精度。
- **回退验证**。缺少程序、禁用、超时、方法缺失或任一预设不一致时，整表回退 TypeScript。实测旧程序返回 `-32601` 后，Electron 用本地预设启动 Nexus 5x，Rust MCP 仍可调用 `get_state`。回归测试覆盖切机失败后按最新语言恢复原机型及视口、PC 固定尺寸和 MCP 公开列表。
- **本机验证**。Rust 格式、37 项 Rust 测试、格式检查、类型检查、237 项 Vitest、36 项 Node 测试和构建通过。Rust 与禁用 sidecar 两种模式分别通过 48 项 E2E，含首屏 UA、小数 DPR、快速切机、PC 自适应、stdio 桥和未登录鉴权拒绝。工作区 Clippy 保留 `devices.rs` 两处既有的函数参数数量警告。
- **发布包验证范围**。本机新建的 macOS arm64 和 x64 ZIP（x64 通过 Rosetta）解压后均通过 ad-hoc 签名校验、包内设备 RPC、18 项工具目录核对、Rust 设备预设加载、应用启动和截图检查。原生 Intel、Windows、Linux、真实飞书登录与 JSAPI、手机预览和正式签名仍待 UAT。版本保持 0.3.0，未发布。

## 2026-12-22 — 修复 larto-mcp 的 GitHub Actions 自动发布认证

- **原因与修复**。npm 返回的可信发布者列表为空，原来的 `publish-mcp` 虽有 `id-token: write`，仍会报 `ENEEDAUTH`。已在 npm 为 `ihopefulChina/Larto` 的 `release.yml` 配置可信发布，回读确认允许直接发布。GitHub 的 `npm` 环境仅允许 `main` 分支和 `v*` 标签。临时 npm 登录已退出，未添加长期发布令牌。
- **线上验证**。[工作流修复](https://github.com/ihopefulChina/Larto/commit/fd7ce995571115f922c7fb0d8e934e2406b8b8bf) 增加 `verify-npm`，版本标签发布前必须通过认证。[从 main 单独运行](https://github.com/ihopefulChina/Larto/actions/runs/50945804510/job/157272828166) 已成功用 GitHub OIDC 身份换取 `larto-mcp` 短期令牌。构建和两个发布任务均按预期跳过。npm `latest` 仍为 0.3.0，完整性摘要与本地打包一致。新版本上传和对应标签更新留到下次正式发版核验。
- **本地验证**。`actionlint`、6 个令牌交换成功和异常场景、MCP 包内容检查、Rust 格式与 34 项测试、macOS 双架构 sidecar 自检、格式、类型、223 项 Vitest、36 项 Node 测试、构建及 45 项 E2E 通过。本次未改动应用代码，真实飞书登录、租户切换与 JSAPI 仍待 UAT。

## 2026-12-22 — larto-mcp 0.3.0 已发布并验证

- **npm**。在官方 registry 完成暂存、自动审核和发布授权。[larto-mcp@0.3.0](https://www.npmjs.com/package/larto-mcp/v/0.3.0) 已成为 `latest`。子包与 `v0.3.0` 标签一致，25 项桥测试通过。暂存包、公开 tarball 和本地打包结果逐字节一致，公开包 SHA-512 与 `dist.integrity` 匹配。
- **[Release 工作流](https://github.com/ihopefulChina/Larto/actions/runs/50911207993/attempts/3)**。首次重跑仍报 `ENEEDAUTH`。本机补发后只重跑失败的 `publish-mcp` 任务，第 3 次运行成功。任务通过 25 项测试，识别到同版本已存在并跳过上传。GitHub Trusted Publishing 直接上传仍待验证。
- **官网与桌面端**。[官网](https://ihopefulchina.github.io/Larto/) 的 `npx --yes larto-mcp@latest install cursor` 在官方 registry 和本机镜像分别用空缓存、临时用户目录运行，均安装 0.3.0 并写入正确的 Cursor 配置。公开 npm 包与桌面版 0.3.0 联测通过 45 项 E2E，含 stdio 初始化、18 项工具目录比对与 `get_state` 调用。未修改日常使用的客户端配置。

## 2026-12-22 — 发布 Larto 0.3.0 并更新官网

- **版本和主分支**。将 Rust 迁移分支快进合入仓库默认分支 `main`，推送带说明的标签 [`v0.3.0`](https://github.com/ihopefulChina/Larto/releases/tag/v0.3.0)。标签对应 [`390dc18`](https://github.com/ihopefulChina/Larto/commit/390dc18c33b934761411010ff6bd864cbd3f6efb)。同步更新桌面与 MCP 包版本、发布说明、安装指南、安全政策和官网升级指引。
- **[桌面发布](https://github.com/ihopefulChina/Larto/actions/runs/50911207993)**。macOS arm64、Intel Mac、Windows x64、Linux x64 均通过包内账号文件读写清空、18 个 MCP 工具和原生应用启动检查。四份截图归档通过 SHA-256 与 PNG 解码检查。GitHub Latest 已指向 v0.3.0，公开 19 个平台文件及 `SHA256SUMS.txt`。已按源码提交和标签验证 [GitHub 构建证明](https://github.com/ihopefulChina/Larto/attestations/84843178)，19 项摘要均与清单和 GitHub 资产一致。三个更新元数据文件均返回 0.3.0。
- **[官网](https://ihopefulchina.github.io/Larto/)**。[Pages 首次部署](https://github.com/ihopefulChina/Larto/actions/runs/50913818899) 后核对线上 HTML、CSS 和脚本，11 个安装包及校验清单链接均返回 200。在 320、390、1440 像素宽度下验证图片、页面锚点和下载区域。安装命令使用 `larto-mcp@latest`，避免 npm 同步期间指向不存在的版本。
- **本机验证**。Rust 格式、34 项测试、macOS 双架构 sidecar 构建与 RPC 检查通过。通过 `pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm e2e`。启用和禁用 Rust 分别通过 223 和 197 项 Vitest，两种模式均通过 36 项 Node 和 45 项 E2E。直接使用 npm 已发布的 0.2.2 桥连接 0.3.0 桌面端，45 项 E2E 同样通过。
- **npm**。工作流的 `publish-mcp` 通过 25 项桥测试及打包检查，上传时返回 `ENEEDAUTH`。本机官方 registry 会话也已失效。0.3.0 桥尚待维护者完成 npm 登录和发布授权，当前公开的 latest 为 0.2.2。
- **待 UAT**。真实飞书与 Lark 登录、会话恢复、租户切换、登录后的 JSAPI 鉴权、系统密钥环、真机预览与安装升级。macOS 应用仅做 ad-hoc 签名且未公证，Windows 和 Linux 包未签名。

## 2026-12-21 — 账号和 Cookie 持久化迁移通过三平台 CI 和发布包 smoke

- 将 [`020890f`](https://github.com/ihopefulChina/Larto/commit/020890f279025eb9460c9624722ee2e54c24a144) 推送到 `huangpengfei/rust-sidecar-packaging`。两条工作流均在该分支手动触发，首次运行通过，无需修复或重跑。桌面应用与 MCP 桥保持 0.2.2。`publish-release` 和 `publish-mcp` 均已跳过，未合并、打标签或发布。
- [CI](https://github.com/ihopefulChina/Larto/actions/runs/50792743877) 在 macOS arm64、Intel Mac、Windows x64 和 Linux x64 均通过构建、原生 sidecar 账号读写与清空、Electron 启动和 Rust MCP 的 `get_state` 检查。两个 macOS 环境和 Linux 各通过 34 项 Rust、223 项 Vitest、35 项 Node 测试。Windows 通过 33 项 Rust、221 项 Vitest、34 项 Node 测试，按平台规则排除 1 项 Rust 符号链接测试，跳过 2 项 Vitest 和 1 项 Node 符号链接测试。
- Apple Silicon 通过 45 项 E2E 和错误导航反例。使用隔离目录、测试钥匙串和随机测试值，验证 Electron `safeStorage` 跨进程解密及清空，并验证未登录的 `config`、`requestAuthCode` 和 `requestAccess` 均被拒绝。本机提交前通过 Rust 格式、单测、sidecar 严格 Clippy、`pnpm format:check`、`pnpm typecheck`、`pnpm test`、`pnpm build` 和 `pnpm e2e`。本机禁用 Rust 后另通过 197 项 Vitest、35 项 Node、构建及 45 项 E2E。
- [发布包 smoke](https://github.com/ihopefulChina/Larto/actions/runs/50792737873) 在对应原生机器解压两个 macOS ZIP、Windows ZIP 和 Linux tar.gz。四份包均直接调用包内 `--account` 验证记录写入、读取和清空，再启动应用检查页面、Rust MCP 和 `url.normalize`。macOS、Windows、Linux 分别校验 9、5、5 个交付文件。下载 CI 和发布包的 8 份截图归档，SHA-256 均与 Actions 摘要一致，PNG 均可解码且有非单色内容。
- **待 UAT**。实际系统钥匙串、Windows DPAPI 和 Linux keyring，真实飞书扫码登录、重启恢复、租户切换、登录后的 JSAPI 鉴权、退出及过期行为，安装器、升级、正式签名和公证。

## 2026-12-21 — Rust 接管账号和 Cookie 文件持久化

- **实现**。主进程的 `AccountStorage` 继续用 Electron `safeStorage` 加解密会话、会话列表和附加 Cookie。独立的 `larto-sidecar --account` 只读写 `account.json`，按 v1 格式整体替换账号资料和密文。退出和会话过期写空记录，防止旧目录重新导入。普通 RPC 和 MCP 不提供这三个文件方法。真实登录、租户切换、guest 会话同步和 JSAPI 网络请求仍由 Electron 处理。
- **兼容和故障**。Rust 禁用、缺失、超时、异常退出或回包无效时由 TypeScript 接管同一文件。写入丢失回包时先核对磁盘内容。新增回归覆盖旧记录、未知版本、跨品牌拒绝、租户和 Cookie 一起替换、临时解密失败、加密后端不可用、文件写入失败和清空。没有受保护的后端时只使用内存，不降级保存明文 Cookie。
- **本机回归**。Rust 格式、34 项测试、release 构建与 sidecar 严格 Clippy 通过。工作区 Clippy 仍提示 `devices.rs` 两处已有的参数数量警告。通过 `pnpm format:check`、`pnpm typecheck`。启用 Rust 时通过 223 项 Vitest，禁用时通过 197 项。两种模式各通过 35 项 Node 测试、`pnpm build` 和 45 项 E2E，含未登录的 `config`、`requestAuthCode`、`requestAccess` 拒绝路径。
- **隔离验证**。两个 macOS ZIP 解压后均通过 ad-hoc 签名检查、包内账号读写清空、MCP、主进程 RPC、启动和截图检查。x64 经 Rosetta 运行，另通过 38 项账号相关测试。Electron 使用临时目录和 `--use-mock-keychain` 加密随机测试值，跨进程重启后可解密和清空。两份包内 sidecar 均与 TypeScript 双向互读。两种模式下均实测飞书与 Lark 官方登录页加载、取消后保持未登录，匿名查询用户资料均收到 HTTP 401。
- **待 UAT**。真实扫码成功、重启恢复真实会话、切换租户后 guest Cookie 与 JSAPI 授权、退出及过期后的服务端行为，macOS 系统钥匙串、Windows DPAPI 和 Linux keyring，以及 Intel Mac、Windows 和 Linux 原生包。本轮未提交、推送、运行远端 CI 或发布。

## 2026-12-21 — MCP 迁移通过三平台 CI 和发布包 smoke

- **版本**。将 [`33ef83c`](https://github.com/ihopefulChina/Larto/commit/33ef83cf6e3776e0e19f100aaa28af01730f4b79) 推送到 `huangpengfei/rust-sidecar-packaging`。两条工作流均以该分支的同一提交手动触发，首次运行全部通过。桌面端与 npm 桥保持 0.2.2，`publish-release` 和 `publish-mcp` 均已跳过。未合并、打标签或发布。
- **[CI](https://github.com/ihopefulChina/Larto/actions/runs/50774788902)**。macOS arm64、macOS Intel、Windows x64 和 Linux x64 各通过 29 项 Rust 测试、196 项 Vitest（含 29 项 MCP 测试）、原生 sidecar 检查、构建和 Electron 启动。四台机器均记录了 `Rust MCP get_state passed`。Windows 的 Node 测试通过 34 项，按既有规则跳过 1 项符号链接测试，其他平台各通过 35 项。Apple Silicon 另通过 44 项 E2E 和错误导航反例。
- **[发布包 smoke](https://github.com/ihopefulChina/Larto/actions/runs/50774782750)**。两个 macOS ZIP、Windows ZIP 与 Linux tar.gz 均在对应原生机器解压，检查包内二进制、回环监听和 18 项工具目录，再启动打包应用验证测试页、Rust MCP 的 `get_state` 与 `url.normalize`。macOS、Windows、Linux 分别校验 9、5、5 个交付文件。共下载 8 份 CI 与发布包截图归档，SHA-256 均与 Actions 提供的摘要一致，PNG 均可解码且有非单色内容。
- **本机补验**。两个 macOS ZIP 解压后均通过 ad-hoc 签名校验和应用内 MCP 检查，x64 使用 Rosetta。禁用 Rust 时，179 项 Vitest、35 项 Node 测试和 44 项 E2E 通过。工作区 Clippy 仍有两处既有的 `devices.rs` 参数数量警告。
- **待 UAT**。真实飞书扫码登录、会话恢复、切租户、登录后的 JSAPI 鉴权、PC 预览、安装器与升级、正式签名及公证。

## 2026-12-21 — 在 CI 和发布包 smoke 中验证 Electron 与 Rust MCP 联通

- 原有 smoke 单独检查包内 sidecar 的工具目录，启动 Electron 时则关闭 MCP。现在正常启动用例会开启 MCP，检查 `get_state` 经过同一个 Rust 子进程，且工具返回的端口、URL 和就绪状态与当前测试页一致。保留错误导航反例和独立的包内二进制检查，未改变发布条件。
- 本机以隔离配置启动 Electron，Rust 监听时 `get_state` 成功并以 0 退出，禁用 Rust 后仍能启动 TypeScript 服务，要求 Rust 的检查按预期以 1 退出。两次均保存了截图。格式、类型、29 项 Rust 测试、sidecar 严格 Clippy、196 项 Vitest（含 29 项 MCP 测试）、35 项 Node 测试、构建与 44 项 E2E 通过。两种 macOS 架构的包内检查脚本通过，x64 通过 Rosetta 复验 MCP 专项。远端三平台结果另记。

## 2026-12-21 — MCP 服务迁入 Rust sidecar，保留 TypeScript 回退

- **服务与工具**。独立的 `larto-sidecar --mcp` 仅监听 `127.0.0.1`，负责 `/health`、无会话的 Streamable HTTP、SSE、协议协商、工具目录与请求分发。Rust 嵌入 stdio 桥的公开目录，通过私有管道获取实时 guest 状态并调用 Electron 原有的 18 个工具。两条路径共用 SDK 参数校验、执行逻辑和错误处理。未新增 IPC 或修改 npm 桥的公开接口。
- **异常处理**。进程缺失、启动超时或意外退出后，TypeScript 在原端口接管新请求，不重放已分发的操作。验证了端口冲突、连续切换、带有 GET 长连接的退出、旧版程序等待 stdin、同一请求 ID 的并发调用，以及慢调用期间的健康检查。打包检查脚本新增临时端口启动、公开目录全量比对和管道关闭后退出的验证。
- **回归修复**。整批校验 JSON-RPC 消息后再执行，避免无效批次中的前一项已修改状态。支持分行的 `Accept`，保留 DOM 截断在表情符号中间时的转义结果。请求完成后移除超时监听器。在 Node 和 Electron 中分别用 40 次调用检查参数对象，强制回收后仍被引用的数量从 40 降到 0。
- **本机验收**。Rust 格式、29 项 Rust 测试、sidecar 严格 Clippy、前端格式、类型检查和构建通过。工作区 Clippy 仍有 `devices.rs` 两处既有的参数数量警告。macOS arm64 开启 Rust 后通过 194 项 Vitest（含 27 项 MCP 测试），禁用 Rust 后通过 178 项 Vitest。两次均通过 35 项 Node 测试与 44 项桌面 E2E，覆盖 18 个工具、截图、未登录鉴权拒绝和从本地 npm 包安装的 stdio 桥。x64 通过 Rosetta 复验 27 项 MCP 测试。
- **打包应用实测**。使用 `electron-builder --dir --mac --arm64 --x64 --publish never`，两个架构均通过 ad-hoc 签名校验、包内 sidecar 检查和隔离配置启动，x64 使用 Rosetta。用 stdio 桥在本地测试页执行异步计数，确认计数已变为 1 后终止 MCP 子进程。同一桥进程只收到一次 `-32000`，接管后在原端口读到同一页面的计数仍为 1，正常退出且应用关闭后端口已释放。开发模式下另验证了启动超时后，即使包装脚本的子进程仍占用管道，TypeScript 也能及时接管。
- **范围**。本轮未提交、推送、触发远端 CI 或发布。Intel Mac、Windows 和 Linux 原生运行、三平台发布包、正式签名与公证、真实飞书扫码和登录后的 JSAPI 授权仍待 UAT。

## 2026-12-21 — HTTP/OpenAPI 迁移三平台 CI 和发布包 smoke 通过

- **验证版本**。在 `huangpengfei/rust-sidecar-packaging` 推送迁移与回归测试 [`684b159`](https://github.com/ihopefulChina/Larto/commit/684b1594b16d2bd1cb640c99b0a2635005ac9a8f)，修复首次 Windows 测试并发安装后，针对 [`00ef0a7`](https://github.com/ihopefulChina/Larto/commit/00ef0a70f35e2a86034bcfea9389b8aef2d8e31d) 手动重跑两条工作流。Apple Silicon 的 CI 和打包任务各因 GitHub 托管机器不足而在排队时取消一次。单独重跑相应任务后，两个工作流均成功。
- **本机复验**。Rust 格式、25 项 Rust 测试、sidecar 严格 Clippy、格式、类型检查、170 项 Vitest、35 项 Node 测试、构建与 39 项 E2E 通过。两个 macOS ZIP 均在解压后通过 ad-hoc 签名校验、包内 RPC 和应用启动检查，x64 使用 Rosetta。工作区 Clippy 仍有两处既有的 `devices.rs` 参数数量警告。
- **[CI](https://github.com/ihopefulChina/Larto/actions/runs/50763468364)**。macOS arm64、Intel x64、Windows x64、Linux x64 各通过 25 项 Rust 测试、170 项 Vitest（含 11 项 HTTP/OpenAPI 请求测试）、原生 sidecar RPC、构建和 Electron 启动。Windows 的 Node 测试通过 34 项，按既有规则跳过 1 项符号链接测试，其余平台各通过 35 项。Apple Silicon 另通过 39 项 E2E 和错误导航反例。
- **[发布包 smoke](https://github.com/ihopefulChina/Larto/actions/runs/50763313558)**。macOS 两个架构和 Windows 的 ZIP、Linux 的 tar.gz 均在对应原生机器解压。直接执行包内 sidecar，验证 HTTP/OpenAPI 请求组装、URL、设置和日志。启动包内 Electron，核对测试页 URI、标题、就绪状态和 `url.normalize` 调用。macOS、Windows、Linux 分别校验 9、5、5 个交付文件。下载并解码 CI 和发布包共 8 张 PNG，均有非单色内容。
- **范围**。版本保持 0.2.2，`publish-release` 与 `publish-mcp` 均跳过。未合并、打标签或发布。真实扫码登录成功、会话恢复、切租户、JSAPI 签名与授权、PC 预览、安装器和升级、正式签名与公证仍待 UAT。

## 2026-12-21 — 修复 HTTP/OpenAPI 迁移验证中的 Windows 并发安装

- **复现**。提交 [`684b159`](https://github.com/ihopefulChina/Larto/commit/684b1594b16d2bd1cb640c99b0a2635005ac9a8f) 的 [Windows CI](https://github.com/ihopefulChina/Larto/actions/runs/50762553773/job/156645288091) 显示，`openapi.test.ts` 和 `guest-security.test.ts` 在首次导入 Electron 时并发解压同一运行时。创建 `dist/locales` 返回 Windows 错误 183，导致 OpenAPI 测试文件加载失败。
- **修复与复验**。使用已锁定的 Electron 44.1.1 自带的 `install-electron`，在 `pnpm test` 和 `pnpm test:watch` 启动并行测试之前完成安装，不改变并行度或跳过测试。三个相关测试文件共 16 项通过。在不含 Electron 的 `dist` 和 `path.txt` 的隔离副本运行 `pnpm test`，运行时安装成功，测试进程不再触发下载，170 项 Vitest 和 35 项 Node 测试通过。

## 2026-12-21 — HTTP 与 OpenAPI 请求组装迁入 Rust sidecar

- **范围**。新增 `http.prepare`、`openapi.prepare`。Rust 生成飞书和 Lark 的 Passport 资料、租户列表、切租户、签名校验、授权码、授权查询与确认、PC 预览请求的路由、方法、请求头和公开字段。主进程核对结果，负责绑定凭证、复查当前账号和授权页面、使用 Electron 代理发包及处理真实响应。两个 RPC 不传 Cookie、Session ID、租户凭证、网页 URL、签名、nonce 或 OAuth state。不改登录协议、凭证存储、授权弹窗和 guest 沙箱。
- **回退**。缺失、禁用、RPC 失败或结果不匹配时由 TypeScript 组装。等待准备、发包及读响应共用一个超时时间。超出总时限、退出账号或授权页失效后不发包。两种品牌各比较 10 种调用，在发送前截获请求，核对目标、方法、请求头和序列化请求体。覆盖错误域名、篡改 scope、过期回包及日志脱敏。
- **自动化**。Rust 格式、25 项 Rust 测试、sidecar 严格 Clippy、`pnpm format:check`、`pnpm typecheck`、170 项 Vitest、35 项 Node 测试、`pnpm build` 和 39 项 E2E 通过。禁用 sidecar 后通过 167 项 Vitest、35 项 Node 测试和 39 项 E2E。工作区 Clippy 仍有两处既有的 `devices.rs` 参数数量警告。
- **登录和网络**。隔离配置下飞书、Lark 官方登录页均加载成功，取消后保持未登录。两种品牌在 Rust 和回退模式下匿名请求真实 Passport 资料接口均收到 HTTP 401。未登录网页通过真实桥调用 `config`、`requestAuthCode` 和 `requestAccess`，均返回 99991691。独立 Electron 回环检查覆盖显式 Cookie 隔离、两个 Set-Cookie、401、禁止跟随重定向和手动代理。
- **超时与断连**。把真实 sidecar 的 4 个 HTTP 回包各延迟 2 秒，超过客户端 1.5 秒超时，39 项 E2E 通过，回环服务每个路径只收到一次请求。另测复用连接时服务端收完 POST 后主动断开且不返回响应。迁移前的 `c994caa`、Rust 和回退模式下，应用均调用一次 `fetch`，服务器均收到两次 POST。应用层没有在失败后重发，不能据此保证 Chromium 在连接中断时只发一次。
- **打包**。macOS arm64 和 Rosetta x64 目录包通过 ad-hoc 签名校验、包内 HTTP/OpenAPI 等 RPC、Electron 页面加载和截图检查。x64 二进制另通过 11 项请求回归。
- **待 UAT**。真实扫码登录成功、会话恢复、租户切换、有效签名、授权码、授权同意与拒绝、PC 预览以及 Windows、Linux 和 Intel Mac 原生环境尚未验证。本轮没有提交、推送或发布。

## 2026-12-21 — Rust 存储迁移三平台 CI 和发布包 smoke

- **提交与修复**。在 `huangpengfei/rust-sidecar-packaging` 推送 [`b3bb565`](https://github.com/ihopefulChina/Larto/commit/b3bb5652ca44d7f65eaa1d32b47c6d0a8c51850f)。手动触发 CI 时也安装 Xvfb 并执行 Linux 启动验证。各平台开发版 smoke 显式指定本轮构建的 sidecar，避免误用默认路径或回退。两条工作流均以该分支和提交手动触发。
- **本机复验**。Rust 格式、21 项 Rust 测试、sidecar 严格 Clippy、macOS 两种架构直接 RPC、格式、类型检查、151 项 Vitest、35 项 Node 测试、构建和 37 项 E2E 通过。
- **[CI](https://github.com/ihopefulChina/Larto/actions/runs/50757277849)**。macOS arm64、Intel x64、Windows x64、Linux x64 均通过原生构建、21 项 Rust 测试、151 项 Vitest、设置与日志实际读写和 Electron 页面 smoke。Windows 的 Node 测试通过 34 项，按既有规则跳过 MCP 安装器的符号链接测试。其他平台各通过 35 项。Apple Silicon 另通过 37 项 E2E 和错误导航反例。
- **[发布包验证](https://github.com/ihopefulChina/Larto/actions/runs/50757282755)**。macOS 两个架构和 Windows 从 ZIP 解压、Linux 从 tar.gz 解压后在原生 runner 启动。四份包内 sidecar 的 URL、设置和日志 RPC、磁盘内容、Electron 页面与截图检查均通过。三平台分别校验 9、5、5 个发布文件。下载检查 CI 和发布包共 8 张 PNG，均可解码且有非单色内容。截图只作窗口证据，页面加载由文档 URI、标题和就绪状态断言。
- **发布边界**。版本保持 0.2.2，`publish-release` 和 `publish-mcp` 均跳过。未打标签、合并或发布。Windows 安装版和便携版启动、各 Linux 发行版安装、真实飞书登录与 JSAPI、升级、正式签名和公证仍待 UAT。

## 2026-12-21 — Rust sidecar 设置持久化和文件日志

- **实现**。新增 `settings.load`、`settings.save` 和 `logs.append`。主进程选择 userData，文件名固定。原有设置格式、Zod 逐项恢复、写入成功后才更新内存和发送事件的行为不变。Rust 分栏宽度上限与 TypeScript 对齐为 16000。账号、Cookie 和 `safeStorage` 路径保持不变。
- **故障处理**。设置只在实际读写时启动同步进程，默认超时 1.5 秒。日志使用独立常驻进程，按顺序写入并在写前检查 5 MiB 轮转阈值。进程退出或回包异常后，先检查设置原文或日志偏移与尾部内容，再由 TypeScript 接管。退出时最多给日志队列 2 秒使用 sidecar，之后停止进程并在本地写剩余行。
- **实测修复**。隔离启动 Electron，分别正常回包、写完后丢弃回包、写完后延迟 4 秒。发现已回退的日志队列可能在 `will-quit` 内立即结束，重入退出被忽略。改为下一轮事件循环调用 `app.quit()` 后，三次均以 0 退出、保存窗口尺寸，8 条日志无重复。另在本机复现直接覆盖已执行的 Mach-O 后启动被 `SIGKILL`，构建改为同目录重命名替换，连续两轮构建后两个架构的原生存储 RPC 检查均通过。
- **回归**。Rust 格式和 21 项单测、sidecar 严格 Clippy、`pnpm format:check`、`pnpm typecheck`、151 项 Vitest（含真实进程读写）、35 项 Node 测试及 `pnpm build` 通过。工作区 Clippy 有两处既有 `devices.rs` 参数数量警告，按 `-D warnings` 运行会失败。CI 在四类 runner 构建后运行原生客户端测试，发布包校验新增隔离目录中的设置读写和日志内容核对。
- **桌面验证**。指定 release sidecar、禁用 sidecar 和模拟超时三种模式下，`pnpm e2e` 各通过 37 项，新增进程退出、窗口尺寸落盘和日志内容检查。禁用模式与打包应用并行运行时出现过一次 PC 切换超时，当时设置已落盘，未见设备应用日志。隔离复跑该项耗时 2209 毫秒，通过原有标准，未确定首次超时原因。禁用 Rust 后另跑 150 项 Vitest 和 35 项 Node 测试通过。
- **包验证**。本机 electron-builder 目录包 macOS arm64 和 Rosetta x64 均通过 ad-hoc 签名校验、包内 sidecar 的文件读写与 URL RPC、Electron 页面 smoke 和非空截图检查，退出后日志中保留了成功记录。
- **待 UAT**。本轮未在 Windows、Linux 或 Intel Mac 原生环境运行，未验证真实飞书登录和 JSAPI、升级、正式签名与公证。未提交、推送或发布。

## 2026-12-21 — Rust sidecar：CI、extraResources 与发布包 smoke

- **实现**。三平台 `dist` 和 Release 工作流按锁文件构建 Rust，通过 electron-builder 的 `extraResources` 按目标系统、架构选入单个 sidecar。CI 增加 Rust 格式、单测与 RPC 检查。Release 从 ZIP 或 tar.gz 运行独立 RPC、Electron 主进程 RPC 和隔离页面截图，避免 TypeScript 回退掩盖缺包。
- **回归处理**。E2E 首次发现异步链接解析落后于首窗创建，导致冷启动先打开历史页面。首窗现等待启动链接解析。发布包不搜索启动目录里的程序，日常使用仍支持回退。补齐短链接端口、IPv6 本机判断和设置并发更新保护。
- **本机验证**。Rust 格式、17 项 Rust 测试、`pnpm format:check`、`pnpm typecheck`、135 项 Vitest、35 项 Node 测试和 `pnpm build` 通过。指定 release sidecar、禁用 sidecar、延迟启动 3 秒三种条件下，`pnpm e2e` 各通过 34 项。延迟测试记录到 `url.parse_opdev` 超时回退，首次打开的仍是协议指定页面。
- **macOS 包验证**。本机 arm64 与 Rosetta x64 的 ZIP 解压和 DMG 复制出的应用均通过 ad-hoc 签名检查、RPC 和页面截图。禁用 sidecar 后，打包版 smoke 按预期返回失败。首次从只读挂载点直接执行 arm64 sidecar 超过 10 秒，重新挂载后相同 RPC 用时 164 毫秒，未确认首次超时原因。
- **原生验证**。分支代码 `b26779b` 的 [CI](https://github.com/ihopefulChina/Larto/actions/runs/50752028429) 和 [Release 构建验证](https://github.com/ihopefulChina/Larto/actions/runs/50752022872) 均成功。macOS arm64、Intel x64、Windows x64 分别解压 ZIP，Linux x64 解压 tar.gz 后在 Xvfb 下启动。四次均通过包内 sidecar 直接 RPC、Electron RPC、本地页面和非空截图检查。两个发布作业均跳过。
- **产物核验**。下载本次工作流的 19 个文件到 `dist/ci-b26779b/`。发布资产检查通过，三份更新元数据中 8 个文件的大小与 SHA-512 均相符。本地生成并回验 `SHA256SUMS.txt`，19 项通过。逐字节比对 11 个分发包中的 sidecar，同架构 macOS DMG 与 ZIP、Windows NSIS 与便携版及 ZIP、Linux AppImage 与 DEB、RPM 及 tar.gz 各自一致。
- **待 UAT**。Windows 安装与便携启动、Linux 各发行版安装、真实飞书登录与 JSAPI、升级、商业签名和公证均未验收。版本维持 0.2.2，分支构建仅用于验证，未替换线上资产。

## 2026-12-21 — Rust sidecar client：Electron 接入与 fallback

**做了什么**

- 新增 `src/main/rust-sidecar.ts`，实现可选 sidecar 的进程发现、启动、逐行 JSON-RPC 请求匹配、超时、退出清理和错误回退。
- 支持 `LARTO_RUST_SIDECAR` 指定路径、开发目录 `rust/target/{debug,release}` 和未来的 `resources/sidecar` 路径。设置 `LARTO_DISABLE_RUST_SIDECAR=1` 可关闭。
- `settings:set`、`settings:pushHistory`、`settings:clearHistory` 优先走 Rust 规范化，失败后沿用 `SettingsStore` 的同步 TypeScript 实现。
- 冷启动和二次唤起的 `opdev://` 解析、手机预览本机地址判断优先走 Rust，解析失败时回退现有 URL 逻辑。
- guest preload 的同步 Mock 规则仍保留 TypeScript 路径，避免改变 JSAPI 回调时序。sidecar 尚未打入 Electron 发布包。

**验证**

- `pnpm format:check`
- `pnpm typecheck`
- `pnpm test`，23 个测试文件、134 项通过
- `pnpm build`
- `cargo fmt --manifest-path rust/Cargo.toml -- --check`
- `cargo test --manifest-path rust/Cargo.toml`，larto-core 10 项、larto-sidecar 7 项通过
- `cargo build --manifest-path rust/Cargo.toml --release -p larto-sidecar`
- 使用显式 `LARTO_RUST_SIDECAR` 路径运行 Electron E2E，Rust sidecar 启动日志出现，34 项 E2E 全部通过
- `git diff --check`

**结论**

- Rust sidecar 已在 Electron 主进程的异步边界实际生效，设置、deep-link 和手机预览均保留可用 fallback。

**遗留**

- sidecar 尚未由 CI 在四类原生 runner 构建，也未通过 electron-builder `extraResources` 分发。guest preload Mock 和 renderer 同步 URL 规范化仍待独立的异步 IPC 设计。

## 2026-12-21 — Rust sidecar 阶段 1：JSON-RPC 试点

**做了什么**

- 新增 `larto-sidecar` Rust 可执行程序，采用逐行 JSON-RPC 2.0，stdout 只输出响应，通知请求不回包，解析和参数错误使用标准错误码。
- 通过 sidecar 暴露设置默认值、设置规范化、地址历史更新/清空、URL 规范化/展示/本机预览/deep-link/hash 模式、Mock 规则规范化/匹配，以及 JSAPI handler 分类。
- `config`、`requestAuthCode`、`requestAccess` 仍强制走真实鉴权分类，不能被 Mock 规则截获。
- 增加 `pnpm rust:test` 和 `pnpm rust:sidecar` 开发命令。sidecar 当前无状态，不读取 userData，也没有接入 Electron 打包。

**验证**

- `cargo fmt --manifest-path rust/Cargo.toml -- --check`
- `cargo test --manifest-path rust/Cargo.toml`，larto-core 10 项、larto-sidecar 7 项通过
- `pnpm rust:test`
- `cargo build --manifest-path rust/Cargo.toml --release -p larto-sidecar`
- 通过 stdin 实际运行 `pnpm rust:sidecar`，验证 `url.guest_hash_mode` JSON-RPC 响应
- `pnpm format:check`
- `pnpm typecheck`
- `pnpm test`（132 项 Vitest、35 项 Node）
- `pnpm build`
- `git diff --check`

**结论**

- Rust sidecar 已能独立处理设置、URL 和 Mock 领域逻辑，Electron 仍可保留原有 TypeScript fallback。

**遗留**

- 尚未把 sidecar 接入 Electron 主进程，也没有加入 electron-builder 的跨平台 extraResources。下一步应先做 TypeScript JSON-RPC client 和 fallback 对拍，再决定开发包与 Release 包的 sidecar 构建矩阵。

## 2026-12-21 — Rust 迁移阶段 0：领域核心骨架

**做了什么**

- 新增 `rust/` Cargo workspace 和 `larto-core` crate，保留现有 Electron/React 运行时不变。
- 迁移并用 Rust 类型表达设置默认值/边界、设备目录和视口计算、URL/deep-link 规范化、JSAPI handler 分类、mock rule 解析与匹配。
- 新增 `docs/RUST_MIGRATION_PLAN.md`，记录 Electron Chromium 能力的保留边界、sidecar 路线和纯 Rust 窗口层的技术验证门槛。

**验证**

- `cargo test --manifest-path rust/Cargo.toml`
- `cargo fmt --manifest-path rust/Cargo.toml -- --check`
- `pnpm format:check`
- `pnpm typecheck`
- `pnpm test`（132 项 Vitest、35 项 Node）
- `pnpm build`

**结论**

- Rust 领域核心可以独立测试，当前 Electron 的 guest WebView、CDP、DevTools、登录和 JSAPI 运行时没有被替换。

**遗留**

- 尚未建立 Rust sidecar，也未迁移 Cookie/safeStorage、账号网络协议或窗口层。下一步应先做 stdin/stdout JSON-RPC 试点并与 TypeScript fixture 对拍。

## 2026-12-03 — 0.2.2 补丁发版

- 桌面应用和 `larto-mcp` 同步升至 0.2.2。更新 CHANGELOG、安装命令、安全说明及官网的下载链接，收录本日两轮审查修复。
- 本地使用 0.2.2 重跑格式、类型检查、132 项 Vitest、35 项 Node 测试、构建和 34 项 Electron E2E，均通过。发布说明提取、npm 打包清单、CLI 版本及发布工作流使用的离线 smoke 页面均已验证。
- [v0.2.2 GitHub Release](https://github.com/ihopefulChina/Larto/releases/tag/v0.2.2) 已公开并标为 Latest，标签对应 `f576fd3`。macOS arm64、Intel x64、Windows x64 和 Linux x64 的包内启动检查通过。20 个资产已上传，19 项清单摘要与 GitHub 公布的资产摘要一致，12 个官网下载入口均有对应资产。使用 `gh attestation verify` 核验了 macOS 更新元数据的构建来源。
- [发布工作流](https://github.com/ihopefulChina/Larto/actions/runs/47042994446) 首次运行时，`publish-mcp` 返回 `ENEEDAUTH`。维护者随后完成 npm 验证并补发 [larto-mcp@0.2.2](https://www.npmjs.com/package/larto-mcp/v/0.2.2)。npm 官方 registry 的 `latest` 已指向 `0.2.2`，从 registry 下载的压缩包与本地发布包的 SHA-512 一致。
- 单独重跑 `publish-mcp` 后，作业识别出 0.2.2 已发布并跳过上传，整个工作流通过。自动发布使用的 OIDC 鉴权仍待下次新版本发布验证。
- 真实账号登录、租户切换、JSAPI 授权交换、真机预览及用户设备上的升级仍待 UAT。

## 2026-12-03 — 复查冷启动、身份接管与自动化操作

- **冷启动与设置**。macOS 真窗口出现过 `ready-to-show` 和 `show()` 已执行、却没有独立 `show` 事件的情况，导致应用一直等待、MCP 未监听。启动现在随首次显示窗口的调用继续。首个 H5 导航等待代理设置，设置页首次打开即可看到 MCP 地址或端口占用错误。初始化先订阅变更再读取快照；旧 Cookie 清理失败时提示重试并继续使用内存分区。临时 profile 和 smoke 运行跳过系统默认协议注册。
- **账号与页面身份**。补上 shell 白名单中遗漏的 `account:adoptGuestSession` 和 `guest:enableDebugIdentity`，用类型检查保证它覆盖共享 IPC 契约。主文档的完整导航和 hash 导航都处理身份协议。接管绑定当前文档，随账号管理原始凭证作用域。后台刷新不能抢占显式切换租户，目标凭证校验失败时保留并重新验证原账号。三个真实鉴权 JSAPI 均丢弃过期上下文的结果，迟到的 401 不再刷新当前账号。登录成功页按品牌地址判定，从磁盘恢复前校验账号资料。
- **模拟器与预览**。MCP 刷新和清缓存等待新文档，设置缩放和调试器可见性后可立即读回。表单填写拒绝禁用字段及浏览器无法接受的值，保留原输入。清缓存使旧权限弹窗失效；替换 webview 时清理旧 JSAPI 回调。补全协议后的地址也遵守 2048 字符上限，地址历史跟随主进程事件。二维码按主机判断本机地址；异步复制与 PC 预览反馈跟随发起的对话框。
- **官网与发布**。纠正 Darwin、32 位及架构信息不完整时的下载选择。发布说明保留无日期标题下的首行；预发布 channel 重名时跳过同名移动；更新元数据须包含当前版本及实际安装文件条目。
- **验证**。`pnpm format:check`、`pnpm typecheck`、`pnpm test`（132 项 Vitest、35 项 Node）、`pnpm build`、`pnpm e2e`（34 项，独立端口）及 `git diff --check` 通过。另用独立配置的真实 Electron 窗口验证了首个页面通过保存的 HTTP 代理加载、两种身份 hash 走到主进程、无页面登录时接管失败、MCP 监听成功和端口冲突时设置页均显示实际结果，并回测了切机、子框架导航、操作面板和二维码恢复。macOS arm64 的 ad-hoc 应用通过本地签名完整性检查，三次冷启动 smoke 返回 0，错误页面标题返回 1。按发布工作流在临时目录构建 macOS 双架构 DMG 和 ZIP，验证脚本通过全部 9 个文件，实际 `latest-mac.yml` 含两种架构的 ZIP。x64 应用通过签名完整性检查，并在 Rosetta 下冷启动、生成截图并返回 0。
- **待 UAT**。真实飞书/Lark 扫码、接管成功、租户切换和授权交换，手机扫码和 PC 推送，受管网络代理及 Linux keyring。Windows、Linux、实体 Intel Mac 的安装和系统协议关联，Developer ID 签名、公证、已安装客户端真实升级与远端发布仍待验证。

## 2026-12-03 — 修复全项目审查中的 20 项问题

本次处理下方清单中的 4 项 P1、13 项 P2、3 项 P3。改动保留在工作区。

- **账号、鉴权与代理（7 项）**。缺少受保护存储时使用内存 guest，启动时清理旧分区内飞书和 Lark 的 Cookie。按当前品牌和 Cookie 作用域配对凭证；接管先读取真实 profile，再按账号代次提交。账号镜像按顺序写入和移除，退出等待清理。三个真实鉴权 JSAPI 从规则导入到 guest 分发均受保护。文档、账号变化会作废在途授权请求；恢复账号后等待代理配置完成再刷新。
- **模拟器、MCP 与预览（8 项）**。地址栏和预览只跟踪主框架，业务 `h5_*.html` 地址正常显示。切机保留新页面注册的按钮，操作面板被替换时旧调用收到取消结果。MCP `fill` 更新受控表单状态，`navigate` 等待实际加载并传播失败。过长二维码显示错误，可在同一对话框恢复。界面与存储统一校验经纬度，读取旧非法值时保留其他偏好。
- **桌面集成与发布（5 项）**。`opdev` 同时处理冷启动参数和已运行实例，打包声明协议，支持包装及短链接。Linux 非 AppImage 的空检查结果进入手动下载状态。原生 smoke 校验页面内容并捕获主框架加载失败。RC 单独生成更新元数据，GitHub 标记 prerelease，npm 使用 next。官网补齐 12 个静态下载地址，API 不可用时主按钮复用对应平台的链接。
- **验证**。`pnpm format:check`、`pnpm typecheck`、`pnpm test`（126 项 Vitest、32 项 Node）、`pnpm build`、`pnpm e2e`（28 项）及 `git diff --check` 通过。MCP 在真实 Electron 中提交 React 受控表单，验证延迟页面和失败导航。额外在 macOS arm64 的独立窗口检查了切机按钮、iframe hash、两次操作面板回调、业务地址、二维码错误与恢复、非法纬度。8 次延迟首屏的冷启动均在就绪时读到目标页。使用无账号的原生 Electron 分区验证了旧品牌 Cookie 被移除、无关域名 Cookie 保留、当前 guest 没有持久存储。
- **发布验证**。本机重建 macOS arm64 app，检查了 ad-hoc 签名与包内 `opdev` 声明。包内 smoke 在预期页面返回 0，在不可达地址和错误标题分别返回 1，三次均生成截图。macOS 自动化使用临时 profile 与 Chromium 测试钥匙串；普通启动先显示窗口，再请求系统钥匙串。以临时资产目录验证了正式版与 RC 的元数据及发布参数，并对照已发布 0.2.1 的 GitHub 资产核实全部 12 个静态下载链接。
- **待 UAT**。真实飞书/Lark 扫码、账号接管、租户切换、JSAPI 签名和授权交换、手机扫码及 PC 推送；受管代理和 Linux 无 keyring 的跨重启场景；macOS Intel、Windows、Linux 安装和系统协议唤起；Developer ID 签名、公证与已安装客户端的真实版本升级。未触发远端 CI、发布或部署。

## 2026-12-03 — 0.2.1 全项目审查

审查基线为 `main@7a21556`。以下是修复前的审查记录。处理结果见上方同日修复条目。表中的「实测」指本机 macOS arm64、当前构建及独立临时 profile，「源码」指从当前入口追踪到实际执行分支。

### 账号、鉴权和网络

| 优先级 | 发现与影响 | 证据和修复落点 |
| --- | --- | --- |
| P1 | Linux 无安全 keyring 时，账号 Cookie 仍进入持久 guest 分区。账号文件的内存模式生效后，guest 同步仍给两个会话 Cookie 设置 180 天有效期。与设置页承诺的「仅本次进程」冲突。 | 源码：`src/main/account.ts:157`、`src/main/guest.ts:147`、`src/shared/constants.ts:74`。让 guest 的凭证存储也服从内存模式，并处理旧分区残留。Linux 重启后的实际行为待 UAT。 |
| P1 | 通用 Mock 可以截获 `config`、`requestAuthCode` 和 `requestAccess`，让页面看到本地配置的成功结果。三项真实鉴权可能在联调时被误判为通过。 | 源码：`src/preload/guest.ts:187`。在桥的分发处保证这三项只能走真实后端，设置导入和更新规则时也应给出反馈。 |
| P1 | 页面登录后的 `#mode=account` 接管无法提交。IPC 每次创建新凭证对象，提交条件却要求它与当前凭证是同一对象，还排除了已登出状态。加载失败也会被这个判断吞掉，界面照样提示接管成功。 | 源码：`src/main/ipc.ts:166`、`src/main/account.ts:361`、`src/main/account-work.ts:26`、`src/renderer/src/components/Simulator.tsx:197`。接管需校验请求发起时的状态和代次，再原子替换凭证；只有实际完成才提示成功。 |
| P1 | 飞书和 Lark 的鉴权请求共用两个环境合并的域名表，注入时却只有一份当前账号 Cookie。打开另一品牌的鉴权页面时，当前环境的凭证也会被发送。 | 源码：`src/main/guest-passport.ts:35`、`src/main/guest.ts:262`。按当前环境选择请求来源和页面身份，两个 Cookie 的选择也应属于同一身份。 |
| P2 | 退出登录与 guest 写入可交错。登录或刷新触发异步写入，待全部写完才记录待删除的键；如果退出发生在两者之间，清除可能看到空清单，旧写入随后又留下 Cookie。 | 源码：`src/main/index.ts:265`、`src/main/guest.ts:134`、`src/main/guest.ts:162`。按账号代次串行同步，并在退出完成前确认 guest 清理结果。 |
| P2 | 网页 A 等待授权信息时切到 B，A 的响应晚到后，旧授权框仍能覆盖 B。导航只取消已创建的提示，而确认接口仍使用 A 调用时保存的会话。 | 源码：`src/main/jsapi-backend.ts:131`、`src/main/consent.ts:51`。把请求绑定到文档和账号，在弹框前和提交确认前重新核对。 |
| P2 | 恢复已登录账号时，第一次 profile 请求先于保存的代理配置。依赖手动代理的用户启动时可能先刷新失败；代理应用后没有针对该次失败的重试。 | 源码：`src/main/account.ts:214`、`src/main/index.ts:269`、`src/main/index.ts:277`。窗口可先显示，账号网络操作应等待对应 Session 的代理配置就绪。 |

### 模拟器、MCP 与预览

| 优先级 | 发现与影响 | 证据和修复落点 |
| --- | --- | --- |
| P2 | iframe 修改自己的 hash 后，地址栏和预览目标变成 iframe URL。 | 实测同一时刻地址栏为 `/frame#section`，顶层文档仍为 `/start`。`src/renderer/src/components/Simulator.tsx:189` 应只接受主框架导航；预览读取同一个 store。 |
| P2 | 切机后的页面初始化会被第二次重置。页面拿到 `biz.navigation.setRight:ok`，右侧自定义按钮仍恢复为默认的「更多」。 | 实测切机前为 `PageAction`，切机后为 `More`。`src/renderer/src/store/simulator.ts:290` 在 reload 结束后又执行 `resetPage`；应在文档切换时统一清理旧状态。 |
| P2 | MCP `fill` 改了输入框显示值，React 受控表单的状态仍是旧值，读取该状态提交会得到旧数据。 | 实测可见值为 `review`，React 输出仍为 `empty`。`src/main/mcp.ts:493` 应使用能触发框架变更检测的输入路径，并用表单提交值验收。 |
| P2 | MCP `navigate` 在导航提交前返回成功，紧接着的状态或截图可以对应上一页，加载失败也无法反映到原调用。 | 实测本地页面延迟 1 秒响应，工具在 41 ms 返回 `ok`，立即读取的已提交地址仍为 `/start`。`src/main/mcp.ts:257` 应关联导航完成、失败或被取代的结果。 |
| P2 | 同一页连续调用两次 `showActionSheet`，第二次覆盖第一次的回调。关闭第二张后第一张也不会出现。 | 实测两个请求只有第二个收到回调。`src/renderer/src/store/simulator.ts:137`、`src/renderer/src/jsapi/host.ts:320`。覆盖前返回取消结果，或将两次调用排队。 |
| P2 | 地址栏允许的 URL 可能超过二维码容量。打开手机预览后一直显示加载动画，也没有可操作的错误提示。 | 实测 1,966 字符的本地 URL 未生成图片，加载动画持续存在；用锁定版本的 QR 编码器复核了容量异常。`src/renderer/src/components/modals/PreviewModal.tsx:23` 应清掉旧图并处理失败。 |
| P3 | 名称为 `h5_*.html` 的业务页被当作官方启动页，页面打开后地址栏为空。 | 实测 `/h5_invoice.html`。`src/shared/url.ts:29` 应匹配两个环境明确列出的默认页。 |
| P3 | 模拟定位接受超出地理范围的坐标，JSAPI 仍把它们作为成功结果返回。 | 源码：`src/renderer/src/components/modals/SettingsModal.tsx:49`、`src/main/settings-schema.ts:44`、`src/main/jsapi-backend.ts:185`。界面和持久化校验应统一限制纬度 ±90、经度 ±180，并保留编辑错误提示。 |

### 桌面集成、发布和官网

| 优先级 | 发现与影响 | 证据和修复落点 |
| --- | --- | --- |
| P2 | `opdev://` 集成有三处断点。macOS 包缺少 URL scheme 声明；Windows/Linux 的命令行接收逻辑只处理第二实例；文档列出的 `opdev://host/path` 也被解析为无效链接。 | 用 `plutil` 检查了现有 arm64 0.2.1 包。向本机 Electron 首次启动传入目标 `/deep`，实际打开 `/start`。直接调用解析器对短形式返回 `null`。对应 `electron-builder.yml:42`、`src/main/index.ts:238`、`src/shared/url.ts:65`。各系统安装后的外部唤起待 UAT。 |
| P2 | Linux tar.gz 等使用默认 AppImage updater、又没有 `APPIMAGE` 的安装方式，手动检查更新会停在「检查中」。 | 源码及锁定依赖：`src/main/updater.ts:226` 先设置 checking；electron-updater 6.8.9 的 `AppImageUpdater.isUpdaterActive()` 会返回 false，`checkForUpdates()` 直接返回 null 且不发结果事件。应处理空结果并提供可用下载入口。实际 Linux 包待 UAT。 |
| P2 | 原生 smoke 会将加载失败的页面判为通过。CI 的截图与成功退出码不能证明预期页面内容已经运行。 | 实测不可达的本机 URL，进程输出 `smoke test passed`、生成 PNG 且退出码为 0。`src/main/index.ts:361`、`src/renderer/src/components/Simulator.tsx:159`。应让 smoke 检查测试页标记并处理主框架失败。 |
| P2 | 预发布标签也进入正式 Release 的发布步骤，只要前置构建通过，RC 就会被标记为 Latest。与实施计划中的 RC 升级验收流程冲突。 | 工作流：`.github/workflows/release.yml:7`、`.github/workflows/release.yml:287`。按 tag 区分 prerelease 和 latest，并验证 RC 更新元数据。此次未触发发布。 |
| P3 | 官网识别出系统后，GitHub API 不可用时，「下载 Windows x64 安装版」会跳到整个 Release 页面，静态下载表同样指向 Release 页面。 | 在隔离 JS 环境运行现有官网脚本，模拟 API 请求失败并核对最终 href。`website/script.js:125`。修复时对照了源码 HTML，需同时补齐静态资产链接，并让主按钮复用对应链接。 |

### 验证和遗留

- 聚焦的账号、guest passport、JSAPI 文档代次和 MCP 测试共 20 项通过。全套 `pnpm format:check`、`pnpm typecheck`、`pnpm test`（118 项 Vitest、28 项 Node）、`pnpm build`、`pnpm e2e`（24 项）通过。E2E 使用独立本机端口与临时 profile。
- 通过 Electron 鼠标输入事件点选了地址历史和 50% 缩放。DevTools 停靠时，正常、进入 macOS 全屏、退出全屏三个稳态的原生视图 bounds 与渲染层占位区一致。尚未人工核对全屏过渡中的每一帧。
- 回归优先覆盖凭证存储与环境隔离、账号接管、授权请求期间换页、受控表单提交、切机后页面按钮，以及失败导航。CI 至少在一个有显示能力的 runner 运行正常交互 E2E，给 smoke 增加成功页与失败页断言。
- 待 UAT：真实飞书/Lark 扫码、租户切换、签名鉴权和授权码交换、手机扫码和 PC 推送；macOS Intel、Windows/Linux 原生安装与系统协议唤起；签名、公证和实际版本升级。未提交或发布。

## 2026-11-09 — 公开文档对齐到 0.2.1

**做了什么**

- README、SECURITY、`packages/larto-mcp/README.md`、实施计划现状快照从 0.1.8 对齐到 0.2.1。下载文件名与 v0.2.1 Release 资产一致，校验示例和 `npx larto-mcp@0.2.1` 一并更新。
- 安全政策与架构补上 0.2 的信任面：鉴权路径注入真实会话 Cookie、采纳进模拟器分区、默认关闭的回环远程调试端口、`native-resource://` 只服务已登记 token。未把真实飞书 UAT 或签名写成已完成。
- 架构文档纠正窗口拖拽区：只在顶栏；模拟器列、状态栏、导航标题不是拖拽区。机型/缩放在模拟器工具条。`app.css` 里仍写「列是拖拽区」的注释已改掉，避免以后把 `drag` 加回去。

**验证**

- 对照根包与 `larto-mcp` 的 `package.json`（均为 0.2.1）、`app.css` 里仅顶栏两处 `app-region: drag`、`gh release view v0.2.1` 的资产文件名，以及 Release run `38392050540`（打包与 `publish-release` 成功，`publish-mcp` 失败）。
- 对改过的文件跑 prettier。未跑 typecheck / test / e2e：没有运行时行为变更。

**结论 / 遗留**

- 按 README 安装不会再指向 0.1.8。
- npm Trusted Publishing、阶段 5 真实账号 UAT、签名公证仍未做。弹层点击与 DevTools zoom/全屏仍是进度里的待确认项，本次未重测。

## 2026-10-14 — larto-mcp@0.2.1 npm 补发完成

**做了什么**

- 用户本地 `npm login`（前一日 publish 404 的根因是本地登录态失效，whoami 401）+ OTP 手动发布 `larto-mcp@0.2.1`，registry 确认 latest=0.2.1。
- v0.2.1 发布链路全部对齐：GitHub Release / 官网 / 本机 App / 本机全局 CLI / npm。

**验证**

- `npm view larto-mcp version` = 0.2.1（latest）；/Applications/Larto.app = 0.2.1。

**结论 / 遗留**

- CI publish-mcp 的 Trusted Publishing 仍未匹配（ENEEDAUTH）：需逐字核对 npm 后台 Trusted Publisher 的 repo/workflow filename/environment 与 release.yml（job 无 environment 声明）；配好后重跑 failed job 即全自动。未配前每次发版手动补发。
- 待用户确认 0.2.1 App 内弹层点击修复效果。

## 2026-10-13 — v0.2.1 发布完成 + 本机更新

**做了什么**

- GitHub Release v0.2.1 已正式发布（CI 全绿：三平台构建+冒烟+SHA256SUMS+attestations；20 个资产，Latest）。**publish-mcp 仍因 npm ENEEDAUTH 失败**（Trusted Publishing 未配置，与 0.2.0 相同），larto-mcp@0.2.1 待用户 OTP 手动补发。
- 本机更新：/Applications/Larto.app 0.2.0 → **0.2.1**（下载 CI 官方 arm64 zip，SHA-256 与 SHA256SUMS 比对一致，ditto 安装，旧版移入废纸篓）；全局 larto-mcp 0.1.6 → **0.2.1**（从本地包安装）。App 已启动。
- 本地 electron-builder 打包在 WorkBuddy CLI 的文件代理 shim 下不可行（mkdir ~/Library/Caches、/tmp、隐藏目录均被拦，HOME 重定向无效），改用 CI 产物。

**验证**

- 产物校验：Larto-0.2.1-mac-arm64.zip sha256 与 release SHA256SUMS.txt 一致（21393ba…）。
- 安装后 Info.plist CFBundleShortVersionString = 0.2.1；`open -a Larto` 启动成功。
- 待用户在新 App 里确认弹层点击修复生效。

**结论 / 遗留**

- larto-mcp@0.2.1 npm 补发（用户 OTP）；或配置 npm Trusted Publishing 后重跑 publish-mcp job。
- 官网 script.js 的 SITE_VERSION 已随本次更新到 0.2.1（此前 0.2.0 发布时漏改，注意后续发布清单加入此项）。

## 2026-10-13 — 发布 v0.2.1

**做了什么**

- 版本号 0.2.1（package.json + larto-mcp）；CHANGELOG 增加 0.2.1 条目（弹层点击修复、地址栏历史交互、authorize accounts 域修复、guest jar Cookie 采纳）。
- 官网同步：index.html 全部 0.2.0 → 0.2.1（26 处，含下载链接与 mcp 安装命令）；script.js `SITE_VERSION` 0.1.8 → 0.2.1（0.2.0 发布时漏改，已补）。
- 提交 `92d54a0`（弹层/地址栏修复）+ `53088cd`（chore: release Larto 0.2.1），tag `v0.2.1` 已推送，Release 工作流自动触发（run 38392050540）。

**验证**

- 本地：prettier / tsc ×3 / vitest 118 / build 全绿；e2e 沙箱无法运行，由 CI 三平台冒烟替代。
- CI：v0.2.0 的 run 除 `publish-mcp`（npm ENEEDAUTH，Trusted Publishing 未配置）外全绿且 Release 已发布；v0.2.1 的 npm 发布预计同样失败，需在 npm 包设置配置 Trusted Publishing 或手动 `npm publish`。

**结论 / 遗留**

- larto-mcp@0.2.1 的 npm 发布待处理（ENEEDAUTH）。
- 模拟器列空白处拖动窗口的能力随拖拽区移除而取消（工具栏可拖）；如需恢复走自研 IPC 拖拽。

## 2026-10-13 — 弹层点击失效根因实锤与终版修复：移除模拟器列拖拽区

**做了什么**

- 用户现场测试实锤根因：按住历史项拖动，**窗口跟着移动** → `.simulatorColumn` 的 `-webkit-app-region: drag` 把弹层上的 mousedown 吞成窗口拖拽；点击既不进壳也不进 guest（两渲染器监听均无输出），与全部现象闭环。
- 动态方案（弹层打开时整列置 no-drag）被证伪：用户重启后拖拽依旧 → 本环境下 `-webkit-app-region` 的动态更新不可靠（连首次帧的静态 no-drag 挖洞都丢失）。
- **终版修复（静态化）**：移除 `.simulatorColumn`、`.statusBar`、`.navigator` 的 drag（均为弹层可能悬停其上的区域，纯静态 CSS 首次布局即定型）。保留 `.toolBar-content` 的拖拽（窗口拖动仍在）与 `.toolBar-title`（pointer-events:none）。popoverShield（webview pointer-events + Modal/UrlBar/Dropdown 接入）保留作纵深防御。
- 行为变化：模拟器列空白处不再能拖动窗口（工具栏拖动保留）。

**验证**

- prettier / electron-vite build 全绿；`grep app-region: drag` 仅剩工具栏两处。
- 待用户重启 dev 确认：历史项/缩放菜单点击恢复，清空历史确认框、历史过滤正常。

**结论 / 遗留**

- 若需恢复「拖手机周围空白移动窗口」，需换非 app-region 实现（如自实现拖拽 IPC），另行评估。
- e2e 仍未跑（沙箱无法启动 GPU Electron），待桌面环境。

## 2026-10-13 — 弹层点击失效根因实锤：模拟器列拖拽区吞 mousedown

**做了什么**

- 用户现场测试（19:26-19:31）：在历史项上**按住拖动，窗口跟着移动** → 实锤 `.simulatorColumn` 的 `-webkit-app-region: drag` 把弹层上的 mousedown 吞成窗口拖拽。事件既不进壳渲染器也不进 guest（用户在页面 DevTools 挂监听无输出），与全部现象闭环（下拉不关闭、无 hover、工具条/模拟器栏正常）。
- 修复定稿：`data-popover-open`（popoverShield，引用计数）→ `:root[data-popover-open] .simulatorColumn { -webkit-app-region: no-drag }`——弹层打开期间整个模拟器列退出拖拽区，关闭自动恢复；不依赖逐元素 no-drag 挖洞（其在 GPU 合成下不可靠）。附带 webview pointer-events:none 与 Modal 接入保持不变。
- 未根究：挖洞失效的底层机理（疑 popIn 合成层动画导致拖拽区数据陈旧）；列级开关已绕过。

**验证**

- 用户拖动测试实锤根因；prettier / electron-vite build 全绿。
- 待用户重启 dev 后点击历史项/缩放菜单项确认恢复（「不能选择历史」「缩放菜单点不动」「清空历史无确认」应一并解决）。

**结论 / 遗留**

- 若恢复，本轮 UrlBar 系列修复全部收口。观察项：弹层关闭后列拖拽是否正常恢复（区域数据回传依赖帧，异常时表现为暂不能拖窗，轻微）。

## 2026-10-13 — 弹层悬在模拟器页面上方时点击/悬停全部失效（OOPIF 命中测试）

**做了什么**

- 用户实测（截图×2）：历史项、缩放菜单项**悬在模拟器页面矩形上方时点击无反应、无 hover**；下拉保持打开（说明渲染器根本没收到 mousedown）。模拟器栏/工具条上的按钮全部正常——**失败点击区域与 webview 矩形 100% 重合**。
- 排查过程（6 个独立 Electron 最小复现实验，全部通过=未能复现）：拖拽区 no-drag 挖洞、无边框 hiddenInset、popIn 合成层动画、活体 `<webview>` 覆盖、`transform: scale` 容器——均正常。真实应用的差异只剩 **GPU 合成 + 真实 OOPIF guest**。
- 结论（待用户端确认）：Electron 44 的 `<webview>` 底层是 OOPIF（官方文档明确警告事件路由稳定性），GPU 合成下浏览器进程按几何把指针事件路由进 guest，压过画在它上面的 DOM 弹层。本沙箱 `--disable-gpu`/EGL 初始化失败无法复现 GPU 路径。
- 修复：新增 `lib/popoverShield.ts`（引用计数）——弹层打开期间给 `<html>` 标 `data-popover-open`，CSS 将 `webview` 置 `pointer-events: none`，把 guest 从嵌入层命中测试数据中摘除。接入 UrlBar 历史下拉、Dropdown（设备/缩放/账号菜单）、Modal（遮罩同样盖在 webview 上）。根因若不在此则该改动无害。

**验证**

- prettier / tsc(web) / vitest 118 / build 全绿。
- 待用户 UAT：弹层打开后点击菜单项/历史项是否恢复响应；顺带确认清空历史确认框、历史过滤等此前修复。

**结论 / 遗留**

- 若 shield 无效，后续候选：① electron 44.1.1 → 44.5.0 补丁位升级（Chromium 命中测试修复）；② 模拟器 guest 迁移 WebContentsView（官方推荐替代，工程量大）。
- 本沙箱无法启动真实 GPU Electron（EGL/Vulkan 初始化被限制），e2e 继续留待桌面环境。

## 2026-10-13 — 地址栏历史交互修复（选择/过滤/确认框/失败反馈）

**做了什么**

- 用户反馈「url 输入框 bug 很多：不能选择历史、清空历史没有对话框等」，逐项排查修复：
  1. **清空历史加确认对话框**：原来点「清空历史」立即无提示清空。新增 `ClearHistoryModal`（Modal + `modal` 状态体系，原生 DevTools 视图在其打开期间自动隐藏），i18n 中英文齐备（`toolbar.clearHistoryConfirm*`）；确认后才调 `settings:clearHistory`，取消/ESC/遮罩关闭不动数据。
  2. **导航失败静默（被感知为「选了没反应」）**：点击历史项后 `loadURL` 失败（dev server 已关、DNS 失败等）原来被吞掉，地址栏停留在旧 URL 且无任何提示。现在 `navigateTo` 捕获失败并 toast `toolbar.navFailed`（`ERR_ABORTED` 视为被取代/重定向，不误报）。
  3. **历史列表按输入过滤**：输入时 combobox 过滤（大小写不敏感子串），聚焦未输入仍显示全部；无匹配显示「无匹配结果」（`toolbar.historyNoMatch`），与空历史「暂无记录」区分。
  4. **chevron 打开即聚焦输入框**：修掉 progress 早前记录的「历史按钮直接按 ArrowDown 无响应」——点箭头打开后键盘（↑↓/Enter）立即可用。
  5. **点输入框可重新展开下拉**：此前经 chevron 收起后输入框仍持有焦点，再点输入框 `onFocus` 不触发，下拉打不开（体感「点了没反应」）。
  6. **失焦联动收起**：焦点离开 urlbox（如 Tab）时下拉同步收起；点历史项（mousedown preventDefault 保持焦点）不受影响。

**验证**

- `prettier --check .` / `tsc --noEmit ×3`（web/node/preload）/ `vitest 118/118` / `electron-vite build` 全部通过。
- 未跑 `pnpm e2e`：本沙箱环境 Electron GUI 启动固有失败（HEAD 上同样失败，见 2026-10-13 全量审查条目），待正常桌面环境 UAT：点历史项导航、清空确认框、输入过滤、chevron 后键盘导航。

**结论 / 遗留**

- 上列 6 项已修；「无效 URL（可达性未知）仍会写入历史」维持现状（需等导航结果再决定写入，涉及 MCP navigate 时序，另行处理）。

## 2026-10-13 — 会话 Cookie 全量采纳进模拟器（Chrome parity）

**做了什么**

- 登录窗口成功时捕获 passport 全套 Cookie（设备绑定、csrf、locale 上下文），加密持久化（account.json `extraEnc`，schema v1 容错兼容旧文件）。
- 模拟器分区在每次账号变化时采纳这套 Cookie（启动恢复、登录、切换租户、`#mode=account` 采纳 → 写入；登出/过期 → 清除）；清缓存后自动重新采纳。
- 请求头注入升级 `mergeCookieHeader`：分区里已是同值会话则不重写（尊重 passport 轮换出的新 Cookie），不同才走官方剥/注。

**验证**

- vitest 12 用例（guest-passport）+ tsc ×3 + build 全绿；复现环境确认 `adopted 2 account cookies into the guest jar` 且 OAuth 链路无退化。

**结论 / 遗留**

- 旧格式账号（本批改动前登录的）没有设备 Cookie，**重新登录一次**工具账号即可捕获完整上下文（预期消除「请重新授权」的新设备确认，达成与浏览器一致的静默授权）。

## 2026-10-13 — 修复 H5 应用跳登录页（authorize 会话注入断链）

**做了什么**

- 现象：打开妙达类 H5 应用被 302 到 accounts 登录页，未自动识别工具账号。
- 用 CDP 抓包定位（launchd 包装器 + 独立 profile 复现）：authorize 在 open 域带上 session 后 302 到 **accounts 域**的同路径做真正的会话校验，而注入 origins 不含 accounts 域 → 断链。
- 修复：`ENV_ENDPOINTS` 增加 `accounts`（accounts.feishu.cn / accounts.larksuite.com）；注入 origins 与 cookie 域匹配覆盖 accounts；补 `/authen/v1/authorize` 路径与 `/open-apis` 前缀剥离；新增 `tests/guest-passport.test.ts`（8 用例）。

**验证**

- CDP 现场复验：accounts authorize 请求携带 session 后不再弹登录页，到达「飞书授权」同意页并正确显示账号身份；vitest 8 用例 + tsc + build 全绿。

**结论 / 遗留**

- 同意页需用户点一次「授权」（安全边界，官方行为一致）；飞书记住授权后后续访问静默通过。
- 官方 DMG 已删，路径表无法逐字核对，修复为行为驱动的超集。

## 2026-10-13 — DevTools 面板在 macOS zoom/全屏后错位修复

**做了什么**

- 用户反馈：双击标题栏 zoom 后 DevTools 原生视图被「拉升」（盖住命令栏），拖动窗口边框恢复。根因：macOS zoom/全屏是动画过渡，动画期间落在 AppKit 快照里的 `WebContentsView.setBounds` 会留下缩放/偏移的显示帧，存储 frame 正确但显示错误；渲染进程已上报最终 bounds，同值短路导致无法自愈。
- 修复（`src/main/devtools-dock.ts`）：记录渲染进程最后上报的可见矩形；监听 `maximize`/`unmaximize`/`enter-full-screen`/`leave-full-screen`（只有动画过渡会触发，普通拖动不碰），过渡结束后 500ms 强制重贴最终矩形（1px 抖动 + 复位，绕过同值短路逼 AppKit 重排）；`closeNow` 解绑并清理。

**验证**

- prettier / tsc(node) / vitest 118/118 / build 全绿。
- 待 UAT：真机双击标题栏 zoom、绿色按钮全屏，确认 DevTools 不再错位、普通拖动窗口无视觉抖动。

## 2026-10-13 — larto-mcp@0.2.0 发 npm + 手动更新检查覆盖不可自更新安装

**做了什么**

- `larto-mcp@0.2.0` 已发布到 npm（用户完成 2FA 网页认证后 `npm publish --access public` 成功，registry 可查），v0.2.0 发布流程全部收尾。
- 不可自更新的安装方式（mac ad-hoc、Windows 便携版、非 AppImage Linux）原本点「检查更新」不联网、直接提示不支持；现在手动检查照常向 feed 比对版本：已是最新显示"你已经是最新版本"，有新版则弹 available 对话框并把「安装更新」换成「前往下载页」（下载后手动替换）。`UpdateState.available` 新增 `manualInstall?` 标记，主进程 `download()`/`install()` 对不可自更新安装为 no-op 双保险；静默启动检查行为不变（不联网、不弹窗）。

**验证**

- prettier / tsc ×3 / vitest 113/113（updater 测试改 2 例语义、新增 3 例）/ build / scripts node --test 全绿。
- 新对话路径待真机 UAT：mac ad-hoc 安装包点「检查更新」→ 提示前往下载页。

## 2026-10-13 — v0.2.0 发布

**做了什么**

- 版本号 0.1.8 → 0.2.0（`package.json` 与 `packages/larto-mcp/package.json`，满足 release 工作流的三方一致性校验）。
- CHANGELOG 新增 0.2.0 条目（新增 8 项 / 变更 6 项 / 已知限制沿用），发布说明将由 `scripts/extract-release-notes.mjs` 自动提取。
- 官网：26 处版本引用替换为 0.2.0，hero 文案补充 JSAPI Mock 规则引擎。
- 软件截图：官网 6 张截图已在本机重新生成（应用经 launchd 包装器拉起、脚本驱动 MCP 抓取，2360×1908 @2x、深浅双主题），含 v0.2.0 新布局（模拟器顶部机型/缩放工具条）。
- 提交全部待发布改动并打 tag `v0.2.0`，由 release 工作流构建三平台产物、生成草稿 Release 并发布，随后 larto-mcp 发 npm。

**验证**

- prettier / tsc ×3 / build / test 28/28 全绿。

## 2026-10-13 — 设置 tab 布局修复 + 机型/缩放迁移

**做了什么**

- 修复用户截图反馈的三个布局问题：① tab 面板包裹层吃掉 `.settingsPage` 的 18px 间距（gap 只作用于直接子级）→ 新增 `.settingsPanel` 面板容器；② 长提示文案把节标题挤成两行 → `.settingsSectionHead` 标题 `flex:none`、提示 `flex:1` 右对齐换行；③ Mock 规则字段横排难看 → `.field.fieldColumn` 纵排（标签在上、编辑器全宽）。
- 机型/缩放控件从全局命令栏迁至**模拟器上方独立工具条**（`.simulatorBar`，居中、官方 28px 工具条同构、`no-drag` 保证可点）——控件作用域与模拟器绑定，顶部命令栏地址栏获得更多空间。

**验证**

- `format:check` / `tsc ×3` / `build` / `test 28/28` 全通过；vite HMR 即时可见。

## 2026-10-13 — 设置页 tab 拆分

**做了什么**

- SettingsModal 由单页长滚动改为四个 tab：**通用**（外观/语言/环境/自动更新）、**网络**（代理）、**调试**（模拟定位/Mock 规则/页面登录身份/远程调试）、**应用**（MCP）。
- 下划线式 tab 栏（`.settingsTabs`，--accent 高亮 + focus-visible），role=tablist/tab/tabpanel 完整无障碍标注；账号存储警告保持在 tab 区之外的页面顶部（全局性质）。
- 全部编辑状态（proxy 草稿、mock JSON 草稿、经纬度草稿、MCP 端口）保留在父组件 hook 中，切 tab 不丢草稿；tab 切换不重置。

**验证**

- `format:check` / `tsc --noEmit ×3` / `build` / `test 28/28` 全通过；i18n 中英文齐备（settings.tab.*）。dev 实例 vite HMR 可直接看到新布局。

## 2026-10-13 — 上线前全量审查（三个批次改动）

**做了什么**

对全部未提交改动（25 文件，+1238/-38）逐 diff 复查，发现并修复 3 个问题：

1. **`second-instance` 误读 `process.argv`**：deep link 在*新实例*的命令行里，应使用事件参数 `commandLine`——否则 Windows/Linux 的 `opdev://` 拉起永远收不到。已修复。
2. **冷启动 deep link 丢失**：macOS 冷启动时 `open-url` 触发早于窗口创建，链接被静默丢弃。加 `pendingDeepLink` 队列，窗口 `did-finish-load`+300ms 补发。
3. **geolocation 流式定时器泄漏**：模拟器关闭（无导航）时 interval 不停。host.ts 导出 `stopGuestStreams()`，Simulator 卸载时调用；顺带把 guest cookies 监听条件收紧为仅 session 系列 Cookie。

另：6 个文件 prettier 格式偏差已修复（`format:check` 全绿）。

**验证**

- `format:check` / `tsc --noEmit ×3` / `build` / `test 28/28` 全部通过。
- e2e（`npm run e2e`）在当前环境报 "app did not become ready"：**HEAD（不含任何本批改动）上同样失败**，已 stash 对照定性为本沙箱环境的固有问题（Electron 渲染/GUI 层），非本批回归；app 本体启动与 MCP 监听在 e2e 内均正常（有 INFO 日志）。需在正常桌面环境跑一次 `pnpm build && pnpm e2e` 确认。

**审查结论**

- 其余改动逐项核对无逻辑错误：mock 命中路径不写 pending（无泄漏）、geo 流按 generation 自停、passport 注入未登录不碰 Cookie、native-resource 仅服务已登记 token、remote debugging 默认关且仅回环、adoptSession 有 generation 守卫。

## 2026-10-13 — 对齐批次三：剩余差距 8 项中的 7 项

**做了什么**

1. **内部 API 别名**：`setNavigationInfo`（title/left/right/showLeft/showRight/menu 任意组合）、`navigateBack`、`navigateClose`（shell 路由）；`getIp`、`loadLocation`（main 路由别名）。
2. **`setSessionExpired` 事件**：账号状态转为 expired 时向 guest 推送（宿主订阅 account 状态沿 `event` 通道下发），页面可自行引导重新登录。
3. **mock 固定值对齐官方硬编码**：pixelRatio 2.75、appVersion 3.42.4、deviceID `10eb342jbsda989009dgslojalvm`、getDeviceID `uuid1234567890`、WiFi `Feishu H5 MOCK`/`38:17:c3:16:e1:f2`/信号 51（官方 -51dBm）、张三（湖北武汉）、chooseLocation 花颜SPA（114.404815,30.493866）、reverseGeocode 学清嘉创大厦、PC getSystemInfo 1497×697/DPR 2。
4. **hash 换租户协议**：`#mode=account` → 读 guest partition 里 passport 域最新 `session/session_list` Cookie → `account.adoptSession`（加载身份+持久化，等价官方 updateAccount）；`#mode=debug` → 开启 `guestDebugIdentity` 设置。页面驱动，由 Simulator 监听 did-navigate-in-page 触发，成功/失败有 toast。
5. **调试身份（debugAccountInfo 等价）**：guest.ts 缓存 guest partition 自身 passport session Cookie（cookies changed 监听 + 200ms 防抖），`guestDebugIdentity` 开启时注入优先用页面登录身份；设置面板可手动开关。
6. **opdev:// deep link**：`setAsDefaultProtocolClient`（dev 下带参数注册）+ `open-url`/`second-instance` 路由，`parseOpdevDeepLink`（shared/url.ts）支持 `opdev://open?url=…` 与 `opdev://host/path` 两种形态，命中后走 `shell:command navigate`。
7. **native-resource:// 协议**：privileged 注册（standard/secure/supportFetchAPI/stream）+ token 注册表（32 位 hex token→本地文件映射，仅服务已登记文件，404 兜底），随 guest 缓存清理；供未来文件类 JSAPI 使用。
8. **远程调试端口**：`remoteDebugging` 设置（默认关）→ 启动时 `--remote-debugging-port=17332`（Chromium 仅绑 127.0.0.1，重启生效）；AppInfo 增 `remoteDebugging {setting,active,port}`，设置面板展示生效状态。

**未做（1 项，有意）**

- PAC 代理/`opdev.<env>` 域名抓包劫持：官方背后是本地流量拦截服务（opdevPacPort 的宿主核心），单独设计一批实现；仅搬 PAC 空壳无意义。

**验证**

- `tsc --noEmit` ×3、`npm run build`、`npm test` 28/28 全通过。
- 待实测：`#mode=account` 采纳（页面内登录后触发）、chrome://inspect 连接 17332、`opdev://open?url=…` 拉起。

## 2026-10-13 — 补齐 guest passport 请求头注入（登录态差距）

**做了什么**

- 比对发现：登录环节（passport 网页登录→抓 session/session_list→加密持久化）与官方等价；但官方在 **guest 请求头层** 对 7 条 passport 路径剥原 `session*`、注入账号 Cookie 并改写 `X-Device-Info: platform=websdk`（§3/§4.4），Larto 只覆盖了 JSAPI 主进程 fetch 层，guest 页面自身的 `/accounts/*`、`/authen/v1/*` 请求不带登录态。
- 新增 `src/main/guest-passport.ts`（纯函数）：官方路径表（`/accounts/web/switch`、`/accounts/security/user/`、`/accounts/auth/code/`、`/authen/v1/get_auth_info_inner`、`/authen/v1/confirm_inner`）+ passport/open 双 origin 匹配 + Cookie 剥/注拼接。
- `main/guest.ts`：guestSession `onBeforeSendHeaders` 命中路径时改写 `X-Device-Info` 并注入账号 Cookie（未登录不动 Cookie，避免破坏页面自带的匿名态）；`setAccountCookieProvider` 由 index.ts 接线 `account.getCookie()`，登录/登出/换租户即时生效。

**有意不做**

- 官方同时从请求体读 `user_id` 做页面驱动的换租户（hash 协议 `#mode=account`）——依赖 hash 监听，仍列后续可选。
- per-project 调试身份（官方 `debugAccountInfo`）——Larto 用全局账号，报告对照表中的可选项。

**验证**

- `tsc --noEmit` ×3、`npm run build`、`npm test` 28/28 全通过。真实链路验证需登录后打开内嵌 passport SDK 的 H5 页面观察请求头（可后续用 DevTools 网络面板确认）。

## 2026-10-13 — 按官方行为对照重构（第一批）

**做了什么**

依据官方 3.4.2 行为对照的重构建议落地 5 项：

1. **Mock 规则引擎**（对齐官方 `$syncMockList` 结构）：新增 `src/shared/mock-rules.ts`（MockRule/apiName+paramRules(regExp)+response、`matchMockRule`、容错 `parseMockRules`）；规则存入 `settings.mockRules`（zod 校验逐条容错）；guest preload 内置命中拦截（命中即本地返回 `{errMsg: "<api>:ok|fail", ...json}`，不走真实桥），同时兼容 `$syncMockList`/`$mockListUpdated` 内部名；宿主在 preload `ready` 时下发、设置变更时增量重发（导航后自动重装）。
2. **continued 事件流语义**：`JsapiResult` 增加 `continued` 标记，guest 收到后续传（subscribeHandler/成功回调）且保留任务，后续同 id `push` 持续送达。首个实际消费方：`device.geolocation.start`（continued 应答 + 每 5s push 位置直到 stop/导航/关闭 mockLocation）。
3. **导航栏标题跟随**：`page-title-updated` 现同步写入 `navBar.title`（官方语义：document.title 变化与 biz.navigation.setTitle 同通道、后来者覆盖）。官方的 guest 内 `document.title` setter 劫持在 Larto 由 `page-title-updated` 等价覆盖，未重复实现。
4. **`X-Device-Info: platform=websdk`**：`requestJson` 默认携带（可覆盖）。
5. **SameSite=None; Secure 注入**：guest session `onHeadersReceived` 给所有缺 SameSite 的 Set-Cookie 追加（官方 §4.4 行为）。

设置面板新增「Mock 规则」JSON 编辑区（失焦校验，非法则 toast 拒绝），i18n 中英文齐备。

**有意不做（与官方的偏差）**

- 未强制 `window.devicePixelRatio = 1`：Larto 用 CDP 设备仿真提供真实 DPR（机型预设 pixelRatio 3/2 等），强制 1 会回退仿真保真度。官方强制 1 是因为其 H5 窗口不做设备仿真。
- 未做 hash 换租户协议（`#mode=account`）与 DevTools inspector.html 路线（官方的可选路线，保持现有 dock）。

**验证**

- `tsc --noEmit` ×3（node/preload/web）通过；`npm run build` 通过（guest.cjs 6.42 kB）；`npm test` 28/28。

**遗留**

- mock 规则引擎暂无逐规则 UI（现 JSON 编辑器）；DevTools inspector.html 路线、hash 换租户、per-project 调试身份为后续可选项。

## 2026-10-03 — v0.1.8 已发布，本机应用已替换

**做了什么**

- tag `v0.1.8` 指向 `39d46d1`。Release 工作流 `37105015542` 的 validate、三平台打包、macOS Intel smoke 与 `publish-release` 成功。公开 Release 为 Latest，20 个附件已上传（含 `SHA256SUMS.txt` 与 latest yml）。
- 下载 `Larto-0.1.8-mac-arm64.dmg`，SHA-256 与清单一致（`3c0e8fc212fd99ce0e3fac1fa78f27a31300d0642971bd031aab134a2a42b6da`）。退出旧进程后，把 `/Applications/Larto.app` 换成该包；0.1.7 备份在 `/tmp/larto-0.1.8/Larto-0.1.7.app`。未改 userData。

**验证**

- CI `37105011353` 与 Website `37105011380` 成功。官网页面已是 0.1.8。
- 安装后 `CFBundleShortVersionString=0.1.8`，Mach-O arm64，`codesign --verify --deep --strict` 通过（ad-hoc，无 Developer ID）。`/health` 返回 `version=0.1.8`，guest 已附着。启动日志有 `automatic updater disabled: macUnsigned`。
- `publish-mcp` 失败：`ENEEDAUTH`，Trusted Publishing 没有登录 npm。本机 `npm whoami` 也是 401，没有代发。

**结论 / 遗留**

- 桌面包：https://github.com/ihopefulChina/Larto/releases/tag/v0.1.8 。本机应用程序已是 0.1.8。
- `larto-mcp@0.1.8` 仍待维护者登录 npm 后发布。真飞书 UAT 与正式签名仍待做。

## 2026-10-03 — 准备发布 v0.1.8

**做了什么**

- 根包与 `larto-mcp` 版本改为 0.1.8。CHANGELOG、README、SECURITY、ARCHITECTURE、官网、MCP README 与实施计划同步到该版本。
- 分栏竖线静止时完全透明。顶栏「H5 网页调试」铭牌隐藏但保留宽度。空白顶栏和手机周围暗色区域可以拖动窗口。

**验证**

- `pnpm format:check && pnpm typecheck && pnpm test && pnpm build && LARTO_MCP_PORT=17497 pnpm e2e` 通过。Vitest 105/105，Node 测试 28/28，E2E 24/24，stdio `version=0.1.8`。
- 开发窗口整屏扫描：旧 sash 灰条 `rgb(62,63,66)` 已不在，手机区域为纯白。悬停时的蓝色拖拽提示这次没有点开。
- 真飞书 UAT 与签名仍待做。Release 资产、Pages 与 npm 以 tag 工作流结果为准。

**结论 / 遗留**

- 代码与文档已对齐 0.1.8。GitHub Release、官网 Pages 与 `larto-mcp@0.1.8` 待 tag 工作流。真飞书 UAT 与签名仍待做。

## 2026-10-03 — 分栏竖线静止时完全透明

**做了什么**

- 模拟器与 DevTools 之间的原生 sash 灰条改为透明，10px 命中条还在，按住仍能拖。
- 壳层 `.resizer::after` 静止时不再画 1px 分隔线。悬停、拖动、键盘焦点仍是 3px 蓝色。

**验证**

- 对照标注截图：调试器左侧那条竖线在窗口像素里是 `rgb(62,63,66)`，与 `rgba(128,128,128,.4)` 叠在 `#13151a` 上一致，就是 sash 灰条。
- 手机白屏里另一条浅竖线（约 8px 宽，离屏幕右缘约 64px，只出现在网页区域）当前空白页上没有，纯白 `rgb(255,255,255)`。没有改网页。
- 未跑 typecheck / test / e2e。正在跑的是已安装的 0.1.7，源码改动还没进那个进程。

**结论 / 遗留**

- 分栏缝静止时不再有灰线。开发窗口或重新打包后才看得到。
- 手机里那条浅线不是壳层画的，页面重新打开后如果还在，再对那一条改。

## 2026-10-03 — 空白区域可以拖动窗口

**做了什么**

- 顶栏不再把整组标成不可拖。铭牌空位、控件之间的空隙可以拖动窗口；地址栏、按钮、下拉菜单仍然可点。
- 手机周围的暗色画布、状态栏、导航栏标题区可以拖动窗口。网页、返回/关闭/更多、PC 尺寸条和分栏缝保持操作。调试器面板不拿来拖窗口，避免点不了 Console / Elements。

**验证**

- 独立 userData 加远程调试端口启动开发窗口。计算样式：铭牌空位、画布、状态栏、导航标题为 `drag`；地址栏、按钮、网页为 `no-drag`；调试器列为 `none`。
- 在铭牌空位按下鼠标会进入系统窗口拖拽（调试命令被拖拽循环堵住）。本机没有辅助功能权限，合成鼠标移动没有真正把窗口拖走。未跑 typecheck / test / e2e。已安装的 0.1.7 未换包。

**结论 / 遗留**

- 源码已改。exe 与 Mac 共用这套样式，重新打包后生效。真机拖拽手感仍待本机手拖确认。

## 2026-10-03 — 去掉顶栏「H5 网页调试」铭牌，占位保留

**做了什么**

- 顶栏模式铭牌不再绘制，元素仍占原来的宽度，地址栏不往左靠。Mac 与 Windows/Linux 共用这一行，右侧按钮区没有改，仍然贴边。

**验证**

- 用独立 userData 启动开发窗口，截取顶栏。铭牌不可见；地址栏起点约在窗口左侧 192px（红绿灯 80px 内边距加上原铭牌宽度）。右侧「预览」到「登录」贴着右缘。
- 未跑 `pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm e2e`。已安装的 0.1.7 没有换包。

**结论 / 遗留**

- 源码里的顶栏已按这个布局改完。exe 要重新打包后才会变成这样；当前安装包仍是旧顶栏。真机 UAT 与签名仍待做。

## 2026-09-23 — v0.1.7 已发布，本机应用已替换

**做了什么**

- tag `v0.1.7` 指向 `1eb2f79`。Release 工作流 `35845784023` 的 validate、三平台打包、macOS Intel smoke 与 `publish-release` 成功。公开 Release 为 Latest，20 个附件已上传（含 `SHA256SUMS.txt` 与 latest yml）。
- 下载 `Larto-0.1.7-mac-arm64.dmg`，SHA-256 与清单一致（`cf664fb66c0dacd62fa4263f70f48975b748ddd1ed80dc8a21dbf687026c3e6e`）。退出旧进程后，把 `/Applications/Larto.app` 换成该包；0.1.6 备份在 `/tmp/larto-0.1.7/Larto-0.1.6.app`。未改 userData。

**验证**

- CI `35845778244` 与 Website `35845778243` 成功。
- 安装后 `CFBundleShortVersionString=0.1.7`，Mach-O arm64，`codesign --verify --deep --strict` 通过（ad-hoc，无 Developer ID）。`/health` 返回 `version=0.1.7`，guest 已附着。启动日志有 `automatic updater disabled: macUnsigned`。
- `publish-mcp` 失败：`ENEEDAUTH`，Trusted Publishing 没有登录 npm。本机 `npm whoami` 也是 401，没有代发。

**结论 / 遗留**

- 桌面包：https://github.com/ihopefulChina/Larto/releases/tag/v0.1.7 。本机应用程序已是 0.1.7。
- `larto-mcp@0.1.7` 仍待维护者登录 npm 后发布。真飞书 UAT 与正式签名仍待做。

## 2026-09-23 — 准备发布 v0.1.7

**做了什么**

- 根包与 `larto-mcp` 版本改为 0.1.7。CHANGELOG、README、SECURITY、官网、MCP README 与实施计划同步到该版本。
- 机型菜单盖住分栏缝时卸下原生竖线，菜单开着时列宽变化会重测。没有 Developer ID 的 macOS 包检查更新时直接去下载页。

**验证**

- `pnpm format:check && pnpm typecheck && pnpm test && pnpm build && LARTO_MCP_PORT=17497 pnpm e2e` 通过。Vitest 105/105，Node 测试 28/28，E2E 24/24，stdio `version=0.1.7`。
- 真飞书 UAT 与签名仍待做。Release 资产、Pages 与 npm 以 tag 工作流结果为准。

**结论 / 遗留**

- 代码与文档已对齐 0.1.7。GitHub Release、官网 Pages 与 `larto-mcp@0.1.7` 待 tag 工作流。真飞书 UAT 与签名仍待做。

## 2026-09-23 — 未签名 Mac 不走应用内更新，菜单开着时重测分栏

**做了什么**

- 已打包的 macOS 只有 `codesign -dv` 里出现 `Authority=Developer ID Application:` 才允许原地更新。ad-hoc 包在检查时就是 `macUnsigned`，手动检查直接去下载页；静默检查不弹窗。
- 机型等弹层保持打开时，列宽、面板和窗口尺寸变化会重新判断是否盖住 DevTools 与分栏缝，计数只在相交状态变化时加减。
- 官网 Linux arm64 提示不再写死 0.1.1。

**验证**

- `pnpm exec vitest run tests/updater.test.ts tests/ide-split.test.ts` 15/15。`tsc` node、preload、web 通过。改过的文件已跑 prettier。
- 隔离 userData 的 `pnpm dev`：机型菜单先不压住分栏，再把列加宽到缝进入菜单。菜单区域像素与菜单底色一致，没有 4px 灰条；菜单仍开着把列移开后，灰条回到缝上（约 8 个设备像素宽）。
- `/Applications/Larto.app` 的 codesign 输出是 `Signature=adhoc`，没有 Developer ID authority。未跑全套 `format:check && typecheck && test && build && e2e`。真飞书 UAT 与正式签名仍待做。

**结论 / 遗留**

- 当前这种 ad-hoc 安装包不会再先下载再因签名失败。菜单开着拖列宽时，原生竖线会跟着让开或回来。
- 已安装的 0.1.6 还是旧包，要下次发布才带上这两处行为。

## 2026-09-23 — 机型菜单打开时卸下分栏竖线

**做了什么**

- 分栏灰线是盖在壳层 DOM 上的原生 sash。机型等下拉与 `.resizer` 相交时计入 `sashCovers`，`split:setLayout` 带上 `covered`，主进程卸下这条 view。模态同样算盖住。菜单关掉后灰线回到缝上。

**验证**

- `pnpm exec vitest run tests/ide-split.test.ts` 7/7。`tsc` node 与 web 通过。
- 隔离 userData 的 `pnpm dev` 里打开机型菜单：相交时 `sashCovers=1`，窗口截图像素里菜单区域不再有灰条；关掉后 `sashCovers=0`，4px 灰线回到缝上。
- 未跑全套 `format:check && typecheck && test && build && e2e`。真飞书 UAT 与签名仍待做。

**结论 / 遗留**

- 菜单压住分隔缝时，原生竖线不再画在菜单上。缝以下仍是 DOM 的 1px 分隔线，直到菜单关闭、原生灰线回来。

## 2026-09-18 — `larto-mcp@0.1.6` 已发到 npm

**做了什么**

- 本机以维护者身份 `npm publish --access public`。第一次 PUT 因 2FA 进入 npm 暂存/扫描，约 90s 后 registry 可见。
- `latest` 现为 0.1.6。0.1.5 从未上过 registry，版本从 0.1.4 跳到 0.1.6。

**验证**

- `packages/larto-mcp` Node Test 25/25；`npm pack --dry-run` 10 个文件（LICENSE、README、package.json、bin、src）。
- `npm view larto-mcp version` = `0.1.6`；`dist-tags.latest` = `0.1.6`；tarball `https://registry.npmjs.org/larto-mcp/-/larto-mcp-0.1.6.tgz`。
- 未再跑桌面 e2e。Trusted Publisher 自动发布仍未通。

**结论 / 遗留**

- stdio 桥可用 `npx --yes larto-mcp@0.1.6` 或 `@latest`。真飞书 UAT 与签名仍待做。

## 2026-09-18 — v0.1.6 GitHub Release 已公开，npm 待补发

**做了什么**

- tag `v0.1.6` 指向 `5779e49`。Release 工作流 `35301251257` 的 validate、三平台打包、macOS Intel smoke 与 `publish-release` 成功；公开 Release 为 Latest、非草稿非预发布，20 个附件已上传（含 `SHA256SUMS.txt` 与 latest yml）。
- `publish-mcp` 因 Trusted Publisher / npm 认证失败，与 0.1.3–0.1.5 相同。registry 上 `larto-mcp` 仍为自动发布失败前的版本。
- CI `35301246491` 与 Website `35301246492` 成功；官网已指向 0.1.6。

**验证**

- `gh release view v0.1.6`：20 个资产文件名与文档矩阵一致。未再下载 DMG 做本机安装核对。
- 官网 `https://ihopefulchina.github.io/Larto/` 已出现 0.1.6。
- `npm view larto-mcp version` 仍为自动发布失败前的 registry 状态；stdio 桥需等补发或先用应用内 HTTP MCP。

**结论 / 遗留**

- 桌面包已从 GitHub Releases 可下：https://github.com/ihopefulChina/Larto/releases/tag/v0.1.6
- `larto-mcp@0.1.6` 待维护者本机 `npm publish` 或修好 Trusted Publisher 后重跑 `publish-mcp`。真飞书 UAT 与签名仍待做。

## 2026-09-18 — 准备发布 v0.1.6

**做了什么**

- 根包与 `larto-mcp` 版本改为 0.1.6。CHANGELOG、README、SECURITY、官网、MCP README 与实施计划同步到该版本。
- 本版只修分栏拖拽：拖时灰线不压机身，松手后不再跟光标改列宽；`contentView.children` 为空不再打崩主进程。未重截官网图（静止界面未改）。

**验证**

- `pnpm format:check && pnpm typecheck && pnpm test && pnpm build && pnpm e2e` 通过（Vitest 20/102，Node Test 28/28）。
- `node scripts/e2e.mjs` 24/24，stdio `version=0.1.6`。
- 未重截官网图（静止界面未改）。未宣称 GitHub Release、Pages 或 npm 已成功，待 tag 工作流结束。

**结论 / 遗留**

- 代码、文档与官网已对齐 0.1.6。资产、清单、attestation 与 `larto-mcp@0.1.6` 待 Release 工作流。真飞书 UAT 与签名仍待做。

## 2026-09-18 — 松手后分栏不再跟着光标走

**做了什么**

- 上一轮 `begin()` 里 `hideSash()` 会卸掉按下的那条原生 sash。mouseup 只能打到 overlay，而 `input-event` 还要等 `did-finish-load` 才处理，松手被丢掉后 16ms ticker 仍按屏幕光标改列宽，看起来像没按住鼠标窗口还在跟手。
- 拖的时候只藏 `#mark` 灰线，sash 继续挂着接松开。松开不再看 `ready`。壳层 `webContents` 在拖的过程中也结束拖拽。`contentView.children` 仍按空数组兜底。

**验证**

- `pnpm exec prettier --write src/main/ide-split-drag.ts docs/ARCHITECTURE.md docs/progress.md`
- `pnpm exec vitest run tests/ide-split.test.ts` 7/7
- `pnpm exec tsc --noEmit -p tsconfig.node.json` 通过
- 未跑全套 e2e。正在重启 `pnpm dev` 以便目视确认松手即停。

**结论 / 遗留**

- 跟手只应发生在按住期间。静止灰线仍在，拖时不压机身。

## 2026-09-18 — 拖分栏时原生 sash 不再压在机身上

**做了什么**

- 按下分栏后 `IdeSplitController.begin()` 立刻 `hideSash()`。拖的过程中原生 10px 条不再停在按下时的 X，机身居中后也不会再看到一条竖线。
- 松手、失焦、双击恢复自动宽度仍走原来的 `syncSash()` / `cancel()`，sash 回到新缝。DOM `.resizer` 继续跟手显示当前分隔位置。

**验证**

- `pnpm exec prettier --write src/main/ide-split-drag.ts docs/ARCHITECTURE.md docs/progress.md`
- `pnpm exec vitest run tests/ide-split.test.ts` 7/7
- `pnpm exec tsc --noEmit -p tsconfig.node.json` 通过
- 未跑全套 format/typecheck/test/build/e2e；未做真飞书 UAT。本机窗口仍是 0.1.5，拖分栏需重启/热更新后目视确认。

**结论 / 遗留**

- 拖动中只留 overlay 跟手，不再残留原生 sash 灰线。静止命中条与官方同款视觉未改。

## 2026-09-17 — 修复 0.1.4 安装后打不开，准备 v0.1.5

**做了什么**

- 本机 `/Applications/Larto.app` 0.1.4 有 Chrome quarantine；一个 Larto 进程停了 40+ 分钟（`sample` 只看到 `_dyld_start`，RSS 极低），二次打开被单实例锁吸走，窗口不出现。
- 启动改为先 `openWindow()`，代理和 MCP listen 后台进行；`second-instance` 对隐藏窗口补 `show()`，并给 `ready-to-show` 2.5s 兜底。
- 去掉 sash 每 500ms `addChildView`；相同分栏布局不再下发；PC 相同视口不再打 CDP。DevTools `did-finish-load` 后发 `ready` 再抬 sash。
- `larto-mcp` 在 macOS 启动应用前尽量 `xattr -dr com.apple.quarantine`。版本改为 0.1.5，文档/官网同步。

**验证**

- `pnpm format:check && pnpm typecheck && pnpm test && pnpm build` 通过（Vitest 20/102，Node Test 28/28）。
- `node scripts/e2e.mjs` 24/24，stdio `version=0.1.5`。
- tag `v0.1.5` → `a1e0d94`。Release 工作流 `35187724379`：validate、三平台打包、macOS Intel smoke 与 `publish-release` 成功；公开 Release 为 Latest。`publish-mcp` 仍 `ENEEDAUTH`（Trusted Publisher 未通）。
- 未做真飞书 UAT。未重截官网图（界面未改）。本机 `electron-builder --mac --arm64` 因下载超时未打出本地包。

**结论 / 遗留**

- 0.1.4 安装后卡死是启动被代理/MCP 堵住、sash/DevTools 抢层级，再加上未公证包的 Gatekeeper/quarantine。桌面 0.1.5 已公开：https://github.com/ihopefulChina/Larto/releases/tag/v0.1.5
- 浏览器下载后若 Dock 仍一直跳，先退出再执行 `xattr -dr com.apple.quarantine /Applications/Larto.app`。`larto-mcp@0.1.5` 待维护者本机 `npm publish`。签名与真飞书 UAT 仍待做。

## 2026-09-17 — v0.1.4 GitHub Release 已公开，npm 待补发

**做了什么**

- tag `v0.1.4` 指向 `81d9c24`。Release 工作流 `35182487108` 的 validate、三平台打包、macOS Intel smoke 与 `publish-release` 成功；公开 Release 为 Latest、非草稿非预发布，20 个附件已上传（含 `SHA256SUMS.txt` 与 latest yml）。
- `publish-mcp` 因 `ENEEDAUTH` 失败，与 0.1.3 首次自动发布相同。本机 `npm whoami` 也未登录，未改 registry 上的 `larto-mcp`。
- CI `35182482824` 与 Website `35182482823` 成功；官网已指向 0.1.4。

**验证**

- `gh release view v0.1.4`：20 个资产文件名与文档矩阵一致。未再下载 DMG 做本机安装核对。
- `npm view larto-mcp version` 仍为自动发布失败前的 registry 状态；stdio 桥需等补发或先用应用内 HTTP MCP。

**结论 / 遗留**

- 桌面包已从 GitHub Releases 可下。`larto-mcp@0.1.4` 待维护者本机 `npm publish` 或修好 Trusted Publisher 后重跑 `publish-mcp`。真飞书 UAT 与签名仍待做。

## 2026-09-17 — 准备发布 v0.1.4

**做了什么**

- 根包与 `larto-mcp` 版本改为 0.1.4。CHANGELOG、README、SECURITY、官网与 MCP README 同步到该版本。
- 官网 DevTools 能力补充可拖分栏；下载矩阵与安装示例指向 `v0.1.4`。

**验证**

- `pnpm format:check && pnpm typecheck && pnpm test && pnpm build` 通过（Vitest 20/101，Node Test 28/28）。
- `node scripts/e2e.mjs` 24/24，含 stdio `version=0.1.4`。
- `node scripts/capture-site-screenshots.mjs` 重建明暗 hero / simulator / DevTools 共 6 张（匿名诊断页）。
- 未宣称 GitHub Release、Pages 或 npm 已成功，待 tag 工作流结束。

**结论 / 遗留**

- 代码、文档与官网截图已对齐 0.1.4。资产、清单、attestation 与 `larto-mcp@0.1.4` 待 Release 工作流。真飞书 UAT 与签名仍待做。

## 2026-09-17 — 壳层布局与动效重写

**做了什么**

- 删掉左列地址行、底部机型胶囊和页面状态条。地址、机型、缩放收到一行窗口命令栏，模拟器与 DevTools 齐顶。
- 重写 `app.css` token 与动效：自定义 ease-out、按压 `scale(0.97)`、菜单从 `scale(0.96)` 进入、弹层居中缩放、JSAPI sheet 自底部滑入。hover 只在精细指针下生效；`prefers-reduced-motion` 去掉位移、保留 spinner。
- 机身改为真实投影 + Dynamic Island / Home Indicator；DevTools 深色表面跟新壳层。PC 宽高收到画布底部 HUD。窗口高度公式改为 `40 + 20×2`。

**验证**

- `prettier --write` 已改文件；三个 `tsc --noEmit`；`vitest tests/window.test.ts tests/shared.test.ts tests/ide-split.test.ts` 28/28。
- 本机 `pnpm dev` 用 MCP 截了深色/浅色 iPhone 与 PC 窗口；切换 `set_theme` / `set_device`。
- 未跑 `pnpm e2e` / 真飞书 UAT。设置/预览/授权弹层只走了样式，没在本轮逐个点完。

**结论 / 遗留**

- 日常工作台改成一行命令栏，左右栏对齐。未跑 e2e；官网 hero 仍是旧截图。

## 2026-09-17 — 评审缺口收口

**做了什么**

- `refresh()` 只在真有 session 且未在扫码时才加 generation；登录窗开着时页面 401 不再把扫码结果丢掉。登录被更新的 generation 打断时返回当前状态，不再当成失败抛出。
- 分栏宽度 clamp 与 `settings.json` 共用 `SIMULATOR_COLUMN_MAX_W`（16000），超宽屏拖拽不会在落盘时被 Zod 打掉。
- `guest.state.deviceId` 报 in-flight 目标机型；CDP 队列跳过且带 requestId 时发出 `deviceFailed`。双击 sash 直接清宽度，不再先落盘再清空。`split:pointer` / `split:changed` 去掉未使用的 `x` / `hover`。

**验证**

- `vitest tests/account-work.test.ts tests/ide-split.test.ts tests/store.test.ts`；`tsc --noEmit`。
- 未跑 `pnpm e2e` / 真飞书 UAT。

**结论 / 遗留**

- 评审里点名的行为缺口已对齐。未跑 e2e。

## 2026-09-17 — PC 窗口补上缩放下拉

**做了什么**

- 官方工具栏在 PC 机型上也有 50%–150% 缩放。Larto 之前藏掉是因为 `transform` 只作用在手机机身。PC（含 Windows）现在同样展示缩放下拉。
- 缩放只改窗口外观，不改 CSS 视口：测量 `.gadgetBox.pc` 时除回缩放比；右下角拖拽按视觉 1:1（指针位移 ÷ zoom）。

**验证**

- `vitest tests/shared.test.ts`；本机 PC 模拟器上切换缩放核对工具栏与页面 `innerWidth`。
- 未跑 `pnpm e2e` / 真飞书 UAT。

**结论 / 遗留**

- PC 适应窗口与 1:1 固定窗口都能缩放外观。未跑 e2e。

## 2026-09-17 — 官方式左右栏拖拽

**做了什么**

- 调试器打开时在模拟器列和 DevTools 列之间加官方同款 sash（左列默认设备宽 + 32 / PC 500，右列最小 300）。宽度写入 `settings.simulatorColumnWidth`；切机型或双击分隔条回到自动宽度。
- 不把 DevTools 改回 `<webview>`（electron#15874 Elements 会空白）。分栏拖拽改由主进程跟踪 shell / guest / DevTools 的鼠标，并在拖动时盖一层透明捕获层；DOM sash 单独不够，原生叠层会吃掉 `pointermove`。
- 重写分栏拖拽：不再猜 guest/DevTools 命中。两栏中间 10px 原生 sash 条按住即拖，全窗口层跟手。

**验证**

- 分栏拖拽已重写为「10px 原生 sash + 按下即跟手」。`tsc` / `vitest tests/ide-split.test.ts` 本轮跑过。
- 未跑 `pnpm e2e` / 真飞书 UAT。

**结论 / 遗留**

- 旧命中状态机在 PC 全幅页面上点不到缝。请在左右栏中间竖线按住拖。未跑 e2e。

## 2026-09-17 — 登录 / JSAPI / 切机竞态收口

**做了什么**

- JSAPI：guest `did-navigate` 提升 document generation，过期结果不再 `webview.send` 到新文档；同时 `jsapi:cancelPending` 拒绝未决 `requestAccess`。授权弹窗按 id 清理，超时/换页/新请求会推 `jsapi:consentClosed`。
- 账号：`refresh` / `login` / `switchTenant` / `logout` 共用 generation；`persist` 只加密本次 `loadAccount` 用的 secrets。切租户 401 / 过期码走 `expired`。可选租户列表不再把 code `4` 当成整段会话死亡。`Set-Cookie` 解析兼容拼在一条里的 header。
- JSAPI 401 / `SessionExpiredError` 映射 `99991691` 并 `account.refresh()`，不再报网络错误 1014。
- 切机：CDP latest-wins 队列；成功后才提交 `this.device`；`failDeviceRequest` 提升 generation 并打断 reload；MCP `set_device` 等待 30s。渲染层 `settings:set` 回包若已有更新的 `settings:changed` 则丢弃。

**验证**

- `pnpm format:check`、三个 `tsc --noEmit`、`pnpm test`：Vitest 19 文件 / 91 项，Node 28/28。
- `pnpm build && LARTO_MCP_PORT=17531 pnpm e2e`：24/24，含首屏仿真、慢页切机、重叠 `set_device`、PC ResizeObserver、JSAPI `:ok`、stdio 18 工具。
- 未跑真飞书扫码 / `tt.config` / `requestAccess` / 切租户 UAT。

**结论 / 遗留**

- 代码层竞态与串页回调已按审查项修复并有回归。真机登录鉴权仍待 UAT。

## 2026-09-07 — v0.1.3 发布与本机更新完成

**完成 / 验证**

- 修复提交 `10f5023a0f8d664816870d58a8f970cea8d627fc` 已推送 main；四平台 CI `34094081826` 与 Website `34094081699` 成功。tag `v0.1.3` 固定到该提交。
- Release run `34094310172` 的 macOS arm64/x64、Windows x64、Linux x64 打包与原生 smoke 全部成功；公开 Release 为 Latest、非草稿非预发布，20 个附件全部 uploaded，19 项 SHA-256 清单与 GitHub asset digest 逐项一致，清单自身 digest 也通过。官网 HTML/JS live 已显示 0.1.3 和按需启动说明。
- 从公开 Release 下载 arm64 DMG：SHA-256 为 `776dff82bec563599c203e5d28eeef05ad70dbb905293a6597ffabe4cd528417`，与清单一致；`hdiutil verify` 和 `gh attestation verify --repo ihopefulChina/Larto` 均返回 0。只读挂载后核对版本 0.1.3、Bundle ID、arm64、最低 macOS 13，`codesign --verify --deep --strict` 通过；用隔离 profile、本地 data 页运行下载包 smoke，退出 0 并生成非空截图（101091 bytes），未使用真实账号做 UAT。
- npm 自动发布初次因 `ENEEDAUTH` 失败；通过本机已登录维护者账号执行 `npm publish --access public` 并完成 npm 认证后，registry 已公开 `larto-mcp@0.1.3` 且 latest=0.1.3。其 shasum `e1c951cb4e10ae8e08cc979f466b07d62e539437` 与完整 integrity 精确匹配本地待发布包（10 个文件）。重跑失败 job 后，工作流走“精确版本已存在则跳过”，attempt 2 最终全绿，没有重打或替换桌面资产。
- 正常退出旧应用，将公开 DMG 内的 0.1.3 更新到本机应用目录，保留旧 bundle 备份；未修改 userData。安装后再次验证签名并卸载镜像。`npx --yes larto-mcp@latest --version` 返回 0.1.3；应用关闭状态下连续三次运行公开 npm 桥，初始化返回 0.1.3、枚举 18 个工具、心跳成功，进程检查确认 Larto 一直保持关闭。本机客户端入口已是 `@latest`，无需改写配置；重启客户端后加载新桥。

**遗留**

- Trusted Publisher 授权尚未修复；本次本机补发成功与重跑跳过均不代表后续版本可以免认证自动发布。
- 真实飞书登录/鉴权、真实自动更新、各安装格式人工 UAT 与正式代码签名/公证仍待完成。当前为 macOS ad-hoc 签名、未公证；Windows/Linux 未正式签名。
- 原有 README 手动 npm 发布说明、progress 的 EPRIVATE 排查记录继续保留为用户未提交改动，未混入本轮提交。

## 2026-09-07 — v0.1.3 修复 MCP 后台连接反复打开应用

**做了什么**

- 确认根因：旧 stdio CLI 在读取 stdin 前就以 `launch=true` 执行 `ensureApp()`，客户端后台初始化或重连时只要 `/health` 不通，就会执行系统启动命令。macOS 路径为通过 Bundle ID 的 `open -g -b`；应用二次启动会聚焦窗口。本机安装版 0.1.2 和已启用的 `larto-mcp@latest` 配置与此路径一致；源码未发现登录启动项注册，更新器也已禁用自动下载和退出时安装。
- stdio 新增本地协议路由：启动、初始化、心跳、工具列表、空资源/提示词列表与通知不连接或启动桌面应用；只有具备请求 id 的已知工具调用才按需启动。同桥并发调用共享启动过程，失败逐请求返回错误并允许后续重试；`--no-launch` 禁止启动，底层 `ensureApp` 也默认不启动。
- 内置 18 个公开工具完整目录，使用隔离的真实 `McpService` HTTP 响应作严格契约回归；不是复制工具业务实现或模拟飞书接口。同步架构说明、版本号、CHANGELOG、README、MCP README、安全政策和官网下载版本到 0.1.3。
- 保留开工前 README 的手动 npm 发布说明与 progress 的 EPRIVATE 排查记录，发布提交不包含这两段既有未提交内容。

**验证**

- 最窄 MCP Node 测试 25/25、真实 HTTP 目录契约与生命周期 Vitest 3/3 通过。
- `pnpm format:check && pnpm typecheck && pnpm test && pnpm build && LARTO_MCP_PORT=17523 pnpm e2e` 全通过：Vitest 15 文件 / 79 项，Node 28/28，Electron E2E 24/24（从 npm tarball 安装后验证 stdio 握手、18 工具列表及真实 `get_state` 往返）。
- 新增 CLI 子进程回归连续运行三次，拦截任何启动/网络副作用：无请求退出、离线初始化、通知、心跳、工具/资源/提示词枚举均无副作用；并发工具启动合并、失败响应及重试、`--no-launch` 和版本协商测试通过。独立只读 review 未发现产品阻断问题；采用 `close` 事件等管道排空，避免 Windows 子进程测试竞态。

**结论 / 遗留**

- 代码与本地自动化通过，远端原生 CI、安装包、公开 GitHub/npm/Pages 发布结果待后续记录；未把本地 E2E 视为跨平台原生安装或真实飞书 UAT。
- 修复在 npm 桥中，仅替换桌面应用不足以修复仍固定旧 npm 版本或旧脚本的客户端；发布后须核对 registry 与本机实际桥入口。
- 真实飞书账号、鉴权、更新安装仍待 UAT；macOS 仍为 ad-hoc 签名且未公证，Windows/Linux 未正式签名。

## 2026-09-07 — 明确 MCP 手动发布目录，排查 EPRIVATE

**做了什么**

- 确认根目录 `larto` 是带 `private: true` 的桌面应用包；当时 npm 发布目标是 `packages/larto-mcp`（条目写下时版本为 0.1.2；随后 v0.1.3 已在 registry 发布，以倒序更早的 0.1.3 条目为准）。保留两个包的配置，在 README 补充切换目录、预览包内容、手动发布和查询版本的命令，以及 OTP 占位文字说明。

**验证**

- 在 `packages/larto-mcp` 执行 `npm test`：20/20 通过。
- 同目录 `npm pack --dry-run --ignore-scripts --json`：通过，仅含 LICENSE、README、package.json、bin 与四个 src 文件，共 8 个文件；没有桌面构建产物、测试、日志或认证配置。
- 同目录 `npm publish --dry-run --ignore-scripts --access public`：退出码 0，目标 `larto-mcp@0.1.2`，不再出现 `EPRIVATE`；这是预演，没有上传 npm。
- `pnpm exec prettier --check README.md docs/progress.md` 与 `git diff --check`：通过。

**结论 / 遗留**

- 本次错误由发布目录错误导致，无需删除根包 `private`。实际 npm 发布及账号权限尚未验证，需在子包目录完成发布与 npm 双因素验证后查询 registry 确认。
- 仅调整发布文档；未运行全项目类型检查、构建、Electron E2E 或跨平台/真实飞书 UAT，未提交或推送。

## 2026-09-07 — v0.1.2 GitHub Release 已公开

**做了什么**

- 推送 tag `v0.1.2`。Release 工作流 run `34074920703` 的 validate、macOS arm64/x64、Windows、Linux、Intel smoke 与 `publish-release` 成功；公开 Release 为 Latest，资产文件名均为 `Larto-0.1.2-…`，不含旧前缀。
- 本机核对 `Larto-0.1.2-mac-arm64.dmg` SHA-256 与 `SHA256SUMS.txt` 一致后安装到 `/Applications/Larto.app`。
- `publish-mcp` 失败：`larto-mcp` 是新包名，npm Trusted Publisher 仍绑在旧包上，`npm publish` 返回 `ENEEDAUTH`。

**验证**

- 本地 SHA-256 `ad3212301869c610eafa4b981bad62357e5e541cc62c5a865efd2f5590a3a82a` 与清单一致。
- 安装后 Bundle ID `app.ihopeful.Larto`、版本 0.1.2；`/health` 返回 `app=Larto` `version=0.1.2`。

**结论 / 遗留**

- 桌面包已按 Larto 名称公开：https://github.com/ihopefulChina/Larto/releases/tag/v0.1.2
- `larto-mcp@0.1.2` 尚未出现在 npm。需在 npmjs 为 `larto-mcp` 配置 Trusted Publisher（仓库 `ihopefulChina/Larto`、工作流 `release.yml`），再重跑 `publish-mcp`。本机 Codex 仍走仓库内 bin。

## 2026-09-07 — 准备发布 v0.1.2（Larto 资产）

**做了什么**

- 版本升到 0.1.2；CHANGELOG、README、SECURITY、官网与 MCP 文档改为新版本。官网遗留的 `FEISHUDEVTOOLS` 字样改为 `LARTO`。
- v0.1.1 tag 不能覆盖：其 Release 资产仍是旧文件名。新 tag 将产出 `Larto-0.1.2-…` 并发布 `larto-mcp@0.1.2`。

**验证**

- Prettier、三份 tsc、Vitest 15/78、Node 23/23、`electron-vite build`、`LARTO_MCP_PORT=17493` E2E 24/24（stdio `name=larto` `version=0.1.2`）。
- 本条写入时 tag 尚未推送；最终 GitHub Release / npm 结果以下一条记录为准。

**结论 / 遗留**

- npm Trusted Publisher 目前是旧包名配置；`larto-mcp` 首次发布可能需要在 npmjs 上绑定仓库 `ihopefulChina/Larto` 与 `release.yml`。

## 2026-09-07 — 博客改名发布，本机换成 Larto

**做了什么**

- 博客文章 `post/feishu-devtools-h5-debugging` 全文改为 Larto（permalink 未改）；封面换成同构图的 Larto 字标，工作台截图换成标题为 Web - Larto 的实机图。Gridea 已渲染；GitHub Pages 仓库 `ihopefulchina.github.io` 已包含该版本。
- Larto 源码已推到 `ihopefulChina/Larto`（含官网截图）。本机打了 arm64 包，将 `/Applications` 旧应用移入废纸篓后安装 `Larto.app`（Bundle ID `app.ihopeful.Larto` 0.1.1）。官方「飞书开发者工具」未动。
- Codex MCP 从表 `feishu-devtools`（`npx feishu-devtools-mcp@latest`）改为 `larto`，命令指向仓库内 `packages/larto-mcp/bin.mjs`；原配置备份在 `~/.codex/config.toml.bak-*`。

**验证**

- `/health` 返回 `app=Larto`、`version=0.1.1`、`guest.attached=true`。userData 在 `~/Library/Application Support/Larto`，设置已从旧目录迁过来。
- 博客 live HTML：`Larto` 31 处，旧产品名 0；封面 PNG `content-length=912805`。官网 `https://ihopefulchina.github.io/Larto/` HTTP 200。

**结论 / 遗留**

- `larto-mcp` 尚未发布到 npm；本机 Codex 走本地 bin。Codex 需重启后才会加载新 server。
- 未打新的 GitHub Release（v0.1.1 资产文件名仍是旧前缀）。真实飞书登录 / JSAPI / 签名仍待 UAT。

## 2026-09-07 — 产品更名为 Larto

**做了什么**

- 将软件品牌从原名称全面改为 **Larto**：应用显示名、窗口标题、i18n、关于/更新对话框、Bundle ID `app.ihopeful.Larto`、Linux 可执行文件 `larto`、GitHub / Pages / electron-builder 发布仓库名 `ihopefulChina/Larto`、MCP 服务名 `larto`、npm 包 `packages/larto-mcp`（bin `larto-mcp`）、环境变量 `LARTO_*` / `LARTO_PATH`、shell 桥 `window.larto`、JSAPI 通道 `larto:jsapi`。
- 官方飞书 / Lark 平台词、开放平台 URL、以及调研文档里的官方包名 `@bdeefe/feishu-devtools-core` 未改。首次启动若新 userData 还没有 `settings.json` / `account.json`，会从旧产品目录复制一次，避免改名丢设置和登录态。
- `CHANGELOG.md` 增加 Unreleased 说明。

**验证**

- `prettier --check`、三个 `tsc --noEmit`、Vitest 15 文件 / 78 项、`node --test` 23/23、`electron-vite build` 全部通过。
- `LARTO_MCP_PORT=17491 node scripts/e2e.mjs`：24/24 通过，stdio bridge `serverInfo.name === "larto"`。
- 未跑 `pnpm format` / `pnpm typecheck` / `pnpm test` 包装命令：本机 `pnpm` 在执行脚本前尝试校验 lockfile 时因代理 URL 解析失败退出；已用对应本地二进制跑完同等检查。
- 未打跨平台安装包、未发布 npm。已用 `gh repo rename Larto` 把 GitHub 仓库改为 `ihopefulChina/Larto`，并把 `origin` 改为 `git@github.com:ihopefulChina/Larto.git`。

**结论 / 遗留**

- 源码、文档与 GitHub 仓库名已是 Larto；本机克隆目录仍是 `FeishuDevTools`，关闭占用后可自行改名为 `Larto`。Pages 地址为 `https://ihopefulchina.github.io/Larto/`（旧路径通常会重定向）。
- 新 npm 包 `larto-mcp` 尚未发布；Trusted Publisher 需改到新仓库与新包名。已安装客户端里的旧 MCP 配置键不会自动迁移。
- 已发布的 v0.1.1 GitHub 资产文件名仍是旧前缀，要到下一次 Release 才会变成 `Larto-…`。macOS 已安装的 `/Applications` 旧 .app 不会自动改名。
- 真实飞书登录 / JSAPI 鉴权 / 签名公证仍待 UAT。

## 2026-09-04 — v0.1.1 npm、Release 与本机安装

**做了什么**

- 首次公开发布 `larto-mcp@0.1.1`，并把 `ihopefulChina/Larto` 的 `.github/workflows/release.yml` 配置为 npm Trusted Publisher；Codex 用户配置只新增 `[mcp_servers.larto]`，运行命令为 `npx --yes larto-mcp@latest`，原配置完整备份到 `config.toml.bak`。
- 创建并推送注释 tag `v0.1.1`。Release 工作流重新在原生 runner 生成 macOS arm64/x64、Windows x64、Linux x64 包，完成打包后启动 smoke、19 项发布资产校验、SHA-256 清单和 GitHub artifact attestation，再将含 20 个附件的 Release 从草稿原子公开。
- 将本机 `/Applications/Larto.app` 的旧 0.1.0 移入废纸篓后安装 0.1.1 arm64，并刷新 LaunchServices/Dock 图标缓存；用户设置目录未删除。旧开发实例不响应正常退出且忽略 `SIGTERM`，确认其精确 PID/可执行路径后仅终止该实例，再执行替换。
- 正式 tag 流程的 `publish-mcp` 在包已存在时暴露顺序缺陷：内容检查先执行 `npm publish --dry-run`，npm 11 将不可覆盖的既有版本判为失败，使后续“已发布则跳过”无法运行。内容检查改为不访问 registry 的 `npm pack --dry-run --ignore-scripts`；实际发布步骤仍先查询精确版本，存在即保持不变。

**验证**

- `npm view larto-mcp@0.1.1` 返回 `latest=0.1.1`、发布 integrity/shasum；`npx --yes larto-mcp@0.1.1 --version` 返回 0.1.1。Trusted Publisher 创建成功，限定仓库、`release.yml` 和 publish 权限。
- 手动 Release 门禁 `33871463954` 全平台成功；正式 tag run `33873672040` 的 validate、macOS arm64/x64、Windows、Linux 与 `publish-release` 全部成功。公开 Release 为非草稿、非预发布，20 个附件均为 uploaded；attestation 为 19 个发布主体并进入 Sigstore/Rekor。
- 从公开 Release 重新下载 `SHA256SUMS.txt` 与 arm64 DMG：清单恰含 19 项，DMG 的 SHA-256 匹配，`hdiutil verify` 通过，`gh attestation verify --repo ihopefulChina/Larto` 返回成功。
- 本机安装版版本 0.1.1、Bundle ID `app.ihopeful.Larto`、arm64、最低 macOS 13；新图标 SHA-256 为 `fd02dc5e0c4d5f4d0596890e31defa2fef148527831aefdece4a4595e973e128`，`codesign --verify --deep --strict` 与 `/health` 200 通过，当前从 `/Applications` 启动。Codex `config.toml` 与备份均为有效 TOML、权限 0600；结构化比对确认除新增 MCP 表外其余配置未变。
- 工作流修复运行 MCP Node Test 20/20、`npm pack --dry-run --ignore-scripts`、定向 Prettier 与 `git diff --check`，全部通过。

**结论 / 遗留**

- v0.1.1 应用 Release 与 npm MCP 已公开，本机应用和 Codex MCP 已安装；Codex 需要重启一次后在 `/mcp` 查看新 server。
- 正式 tag run 的最终总状态因上述 npm dry-run 顺序缺陷显示 failure，但应用 Release、证明与 npm 实际状态均已独立核验成功；修复保留在 main，供后续 tag 使用，不移动已公开的 v0.1.1 tag。
- 真实飞书扫码登录、多租户、`tt.config` / `requestAuthCode` / `requestAccess`、真实更新下载安装仍待账号/租户 UAT。macOS 仅 ad-hoc 签名且未公证，Windows/Linux 未签名；Linux unpacked smoke 不等于每一种安装格式的真实发行版 UAT。

## 2026-09-04 — v0.1.1 图标复核与跨平台 CI 收口

**做了什么**

- 核对用户截图、已安装应用与当前候选包：`/Applications/Larto.app` 仍是 0.1.0，旧 ICNS 会被 macOS 26 缩进灰色系统底板；0.1.1 的现有 ICNS 已按标准 squircle 重生成。本轮不引入只有 Xcode 26 能重现的静态 `Assets.car`，保持 macOS 13–15 回退路径单一。
- 修复 Windows runner 的全库 Prettier 假失败：新增 `.gitattributes` 将文本工作树统一为 LF，不放宽 Prettier 规则，二进制图片仍由 Git 自动识别为 `-text`。
- 修复 Ubuntu runner 的 Electron smoke 启动失败：在源码 smoke 和打包后 `linux-unpacked` smoke 前，验证 `chrome-sandbox` 是工作区内的普通文件，再设置为 `root:root 4755` 并断言数值权限。依旧禁止 `--no-sandbox`，不用 root 启动应用；PR 不对可修改的工作区二进制设 SUID，完整 Linux smoke 在 main push 上执行。
- 远程 Intel smoke 暴露官方欢迎页的公网依赖：应用与设备仿真已启动，但加载飞书 CDN 超时导致假失败。CI 和 Release 的四平台 smoke 改用隔离 userData 中的本地 `data:` 页，正常用户的默认首页不变。
- Windows 单测不再把 macOS `/Applications/...` 字面路径当作跨平台 fixture；改用当前平台的绝对路径 round-trip，保持生产代码对打包入口的精确匹配，不放宽 shell 导航安全边界。
- Release 的 macOS Intel 打包后 smoke 补齐隔离配置中的 `lastUrl`，与 arm64、Windows、Linux 一致使用本地 `data:` 页，不再在正式发布矩阵里重新引入公网依赖。
- Ubuntu 源码 smoke 已完成安全沙箱、guest 仿真与 DevTools 附着，但 Xvfb 的 GPU 截图路径偶发 `UnknownVizError`；该步骤补 `--disable-gpu`，与既有 Linux 打包后 smoke 保持一致，不改变应用默认启动参数。
- MCP 包的跨平台路径分支不再借用运行测试机器的默认 `node:path.join`：macOS/Linux 显式用 `posix`、Windows 继续用 `win32`，确保 Windows 上也能可靠校验和生成各平台应用候选及 Claude Desktop 配置路径。

**验证**

- macOS 26.6.2 用 `NSWorkspace.icon(forFile:)` 实际渲染：0.1.0 安装包精确复现「灰底大图标 + 居中小图标」；纯 ICNS 的 0.1.1 候选包为满尺寸图标、无灰底。重打 arm64 app 后确认版本 0.1.1、`CFBundleIconFile=icon.icns`、无 `CFBundleIconName`/`Assets.car`，且 `codesign --verify --deep --strict` 通过（ad-hoc）；已启动该候选包供试用。
- `git ls-files --eol` 显示文本为 `i/lf w/lf attr/text=auto eol=lf`，现有 PNG/ICNS/WebP 仍为 `-text`。`pnpm format:check && pnpm typecheck && pnpm test && pnpm build && LARTO_MCP_PORT=17471 pnpm e2e` 全部通过：Vitest 15 文件 / 78 项、Node Test 23/23，E2E 含 18 个 MCP 工具与 stdio 往返。使用与远程相同的隔离配置运行本地 `data:` smoke，6 秒内完成 guest/DevTools 附着、生成非空截图并返回 0。
- `pnpm exec vitest run tests/window.test.ts`：4/4 通过；MCP 路径修复后又运行 `node --test packages/larto-mcp/test/*.test.mjs`（20/20）以及 `pnpm format:check && pnpm typecheck && pnpm test && pnpm build && LARTO_MCP_PORT=17482 pnpm e2e`，全部通过（Vitest 15 文件 / 78 项、Node Test 23/23、E2E 24/24）。远端 Windows 仍以新 commit 的原生 runner 结果为准。

**结论 / 遗留**

- 图标问题是试用时误启动旧安装包，0.1.1 候选资产已满足当前视觉验收；发布时不能混入 0.1.0 包。
- 本条记录时 Windows LF 与 Linux sandbox 修复尚待最终 commit 的远程原生 CI 验证；四平台全绿前不创建 tag/Release。AppImage/DEB/RPM/tar.gz 的真实安装 UAT 仍不能由 `linux-unpacked` smoke 代替。

## 2026-09-04 — v0.1.1 跨平台发布候选与公开资料收口

**做了什么**

- 将发布目标扩展为 macOS arm64/x64（DMG、ZIP）、Windows x64（NSIS、portable、ZIP）与 Linux x64（AppImage、DEB、RPM、tar.gz）；CI/Release 使用对应原生 runner 构建和启动 unpacked app，聚合前校验 19 个目标资产，再生成 SHA-256 清单与 GitHub artifact attestation。应用、MCP、更新元数据与 Release 统一为 0.1.1。
- 新增公开 npm 包 `larto-mcp`：stdio 桥、跨平台应用发现与拉起、Cursor / Claude Code / Claude Desktop / Codex 安装命令。安装器只合并自身条目，以同目录临时文件 + rename 原子替换，覆盖前保留 `.bak`；保留 JSON/TOML 换行与缩进、文件权限、符号链接及 UTF-8 BOM，无变化不重写。
- README、官网、CHANGELOG 与 SECURITY 重写为可核验的跨平台发布资料：明确下载矩阵、系统要求、校验命令、MCP 边界、真实 UAT 状态和签名限制；官网换为六张匿名诊断页实机截图，未包含账号、租户或内部地址。仓库启用 GitHub 私密漏洞报告。
- 继续收口发布前缺陷：MCP 监听生命周期串行化；设置原子写盘成功后才更新内存/广播；登录、HTTP 与 JSAPI 异常日志只保留错误类型、错误码、状态码和主机等安全摘要。特权 shell 的开发态导航同时校验协议和 origin，并拦截重定向；CI 专用 smoke 截图完成后确定性退出，避免原生 helper teardown 造成假超时。
- 保留本轮工作台与试用修复：默认深色/iPhone 17 Pro、PC viewport 拖拽、透明移动端底部安全区、低噪声地址栏/placeholder、设置/更新二级界面、登录 Cookie/头像、更新与设备切换竞态。产品仍只做官方「网页调试」范围，没有加入小程序编译、编辑器或上传。

**验证**

- 最终源码运行 `pnpm format:check && pnpm typecheck && pnpm test && pnpm build && pnpm e2e`：全部通过；Vitest 15 文件 / 78 项，Node Test 23/23。E2E 覆盖首次 iPhone 17 Pro 仿真、650ms 慢页面与连续切机 latest-only、PC resize、DevTools、主题、缓存、npm tarball 安装后的 18 个 MCP 工具与 stdio 往返。
- `pnpm dist:unsigned` 生成最终 macOS 双架构候选；`verify-release-assets` 校验 9 个 macOS 资产，Mach-O 分别为 arm64/x86_64，两个 `.app` 的 Bundle ID 均为 `app.ihopeful.Larto`、版本均为 0.1.1。两份 `.app` 通过 `codesign --verify --deep --strict`（ad-hoc），两份 DMG 通过 `hdiutil verify`。
- 最终 arm64 包与 x64 包（Rosetta）均真实启动、完成 guest/DevTools 附着、生成非空截图并返回 0；arm64 16s，x64 冷启动 115s。此前发现的截图后退出等待已改为 CI smoke 确定性结束并在这轮验证。
- 独立只读终审未发现剩余 P0/P1 代码缺陷；发现的配置写入、MCP 并发、日志脱敏、开发态 `blob:`/redirect 边界均已在最终候选补齐并新增回归测试。

**结论 / 遗留**

- 本地源码、完整 E2E 与 macOS 双架构候选通过，可以进入远端门禁；本条记录时尚未提交、推送、发布 npm、创建 v0.1.1 tag 或公开 Release。
- 必须先让最终 commit 的 main CI、Pages 与手动 Release 全平台原生矩阵通过，并先完成 npm 首次发布/Trusted Publisher，再创建 tag；任何一步失败都不能宣称 0.1.1 已发布。
- 真实飞书扫码登录、多租户、`tt.config` / `requestAuthCode` / `requestAccess`、真实更新下载安装仍待账号/租户 UAT。macOS 仅 ad-hoc 签名且未公证，Windows/Linux 未签名；这些限制继续在 README、官网、SECURITY 与 Release 公开披露。

## 2026-09-04 — 试用反馈第三轮：登录 Cookie、iPhone 17 Pro、PC 拖拽与二级界面

**做了什么**

- 应用 Bundle ID 改为 `app.ihopeful.Larto`；MCP stdio 包的自动拉起目标同步更新。
- 新增独立 iPhone 17 Pro（402×874、DPR 3、iOS 26）并设为首启默认；默认主题保持深色，窗口继续按完整机身高度计算。Home Indicator 改为网页上方的透明覆盖层，guest viewport 不再为底部额外扣一段高度或绘制独立背景。
- PC 模式新增右下角拖拽手柄：拖动过程实时预览 CDP viewport，latest-only 单飞队列避免乱序，松手后只持久化一次；拖动时固定左上角保证手柄 1:1 跟手，结束后恢复居中。支持 Esc 取消、方向键微调、宽高输入与「适应窗口」。PC 不再显示无效的移动端缩放下拉。
- 登录资料请求继续走 Electron Session 代理，但加 `credentials: 'omit'`，防止 default Session 的同名 Cookie 覆盖扫码临时分区取得并显式传入的 `session/session_list`；补回归测试。过期账号头像保留原色，仅用琥珀描边提示状态。
- 深色工作台按微信开发者工具式层级继续收口：外部模拟器画布、机身与控件跟随深色；被调试 H5 仍按自身颜色渲染，透明页面使用浏览器白色画布，避免篡改页面后出现黑字黑底。地址栏改为低对比表面；设备/缩放模块收成紧凑胶囊。
- 设置页改为分组卡片；MCP、更新、代理、模拟定位分别成组，深色 placeholder 使用独立 token 且经纬度有可辨识示例。检查更新弹窗统一表面、间距、按钮层级与模糊遮罩。修复前端层样式误把过期头像灰阶化的问题。
- `larto-mcp` 补 package-local MIT LICENSE 与公开发布配置；安装器/文档生成 `npx --yes larto-mcp@latest`。E2E 先 `npm pack`、安装生成的 tarball，再运行安装后的 bin 做真实 stdio 往返；准备阶段失败也清理临时目录。

**验证**

- `pnpm format:check && pnpm typecheck && pnpm test && pnpm build && pnpm e2e`：全部通过；Vitest 8 文件 / 46 项、MCP Node Test 11/11。E2E 覆盖首启 iPhone 17 Pro（inner 402×771、screen 402×874、DPR 3、touch 5）、iOS/Android/PC、快速切机竞态、DevTools、主题、缓存，以及从 npm tarball 安装后的 18 个 MCP 工具与 `get_state` 往返。
- CUA 实机视觉检查设置页、检查更新与默认工作台；PC 手柄从 550×870 拖到 687×870，实时值变化并在松手后进入 1:1 固定模式。检查中发现透明欢迎页在强制深色 canvas 下对比度丢失，已改回中性白色网页 canvas 后再复核。
- `npm pack --dry-run --json`：包内含 LICENSE；registry 查询当前仍为 404，未把源码存在误报为已发布。
- `pnpm dist:unsigned`：arm64 app / dmg / zip 构建完成；`Info.plist` 的 `CFBundleIdentifier = app.ihopeful.Larto`、版本 0.1.0，`codesign --verify --deep --strict` 与 `hdiutil verify` 均通过（ad-hoc，未公证）。

**结论 / 遗留**

- 本地代码、构建、自动化和本机拖拽/视觉检查通过；未提交、未推送、未打 tag、未发布 npm 或应用 Release。
- 仍待用户真实 UAT：飞书扫码登录后的账号资料/头像/租户切换、`tt.config` / `requestAuthCode` / `requestAccess`，以及真实更新下载安装。
- `larto-mcp` 仍需获得明确发布授权并由有 npm 权限的账号完成首次 registry 发布；在 registry 可见前，`npx ...@latest` 不能作为已可用能力宣传。

## 2026-09-04 — Bug 收口 + 微信开发者工具式工作台重构

**做了什么**

- 先按真实调用链修 Bug：
  - 首次 H5 导航先停在 `about:blank`，等待 guest attach 与全部 CDP 设备仿真完成；PC 自适应首次加载还会等布局并使用实际面板尺寸，避免首屏脚本读到桌面 viewport、`maxTouchPoints=0` 或 `inner/screen` 不一致。attach 期间切换设备会按最新稳定设置重配；CDP 任一指令失败会真实回传、保持空白并重试，不再带着半应用状态加载页面。`/health` 只在 renderer 配置完成且首个真实导航已经完成或失败后才报告 ready；重试耗尽会显示错误与重试按钮。
  - 运行中切机增加 renderer/main 双 generation：快速连续操作不再让旧调用重载页面；最新操作失败会恢复上一机型、UA 与完整 CDP 参数，恢复也失败才保持安全空白。MCP `set_device` 用 request id 精确关联，等对应 reload 停止后才返回；任何更新的切机操作都会在 renderer 立即淘汰仍在等待的旧 MCP 请求，新 MCP 请求还会在主进程先行淘汰上一请求，避免改 UA 提前终止旧 reload 时误报成功。慢页面与重叠命令均已加入 E2E。
  - 网络代理统一覆盖 default、guest、登录临时分区与 electron-updater；Passport/Open Platform 改走 Electron Session fetch；切换策略后关闭旧连接池，确保下一次请求立即生效。手动空地址不能落盘/伪装成系统代理；打开中的登录窗会热切换并刷新；一次应用会先等所有 Session settle，运行中部分失败再回滚全部 Session 与设置，避免迟到操作覆盖回滚，启动应用失败也不再阻断窗口。
  - DevTools 主题重开增加 generation/target/timer 取消，显式关闭后旧回调不会把面板复活；更新检查的并发自动/手动调用共享一次操作，手动意图不会被静默检查覆盖，已有可用版本或下载状态不会被新检查覆盖，下载连点也由同步状态锁挡住；不再覆盖 updater 对 rc 频道的自动识别。
  - 修复下拉菜单被工具条 overflow 裁切、PC 切换后 ResizeObserver 结果被旧尺寸覆盖、离开 PC 后排队回调反向覆盖新机型、隐藏/最小化窗口下 `requestAnimationFrame` 永不回调、StrictMode 重复永久监听、未登录租户仍可点击、无效 URL 写入历史、iPhone 15–17 沿用旧 iOS UA；PC 后台尺寸上报不再增加显式切机 generation 或抢走回执。
  - MCP stdio 桥对 SSE 中断、超时、空/非 JSON/未完成响应均只给尚未完成的请求返回一次 `-32000`，notification 保持静默；安装器不再把注释 TOML 当活动配置，并识别单双引号等价表头。
  - 下拉菜单经 Escape 或键盘选择后统一把焦点交回触发按钮；地址栏补齐 combobox/listbox 关联，设备与缩放项使用单选菜单语义。
- 界面按参考图改成微信开发者工具式深色高密度工作台：40px 顶部命令栏；左侧地址栏、设备画布、居中的设备/缩放控制与页面状态；右侧原生 DevTools 从顶栏下方铺满。保留本项目 H5 网页调试边界，没有引入小程序编译、编辑器、上传等越界模块；系统/浅色主题仍可从设置切换。
- 更新架构文档与 E2E：首屏同时断言 viewport、screen、DPR、touch；增加 PC 自适应 `inner === screen`；产出可合成的 shell/DevTools 同状态截图。

**验证**

- `pnpm format:check`：通过。
- `pnpm typecheck`：三个 tsconfig 全部通过。
- `pnpm test`：Vitest 7 文件 / 42 项通过；MCP Node Test 10/10 通过。
- `pnpm build`：main / preload / renderer 全部通过。
- `LARTO_MCP_PORT=17431 pnpm e2e`：24 项全部 PASS，覆盖首次仿真、650ms 慢页面切机等待、重叠命令淘汰、1200ms PC 切机与 DevTools 并发、iOS/Android/PC、JSAPI、DevTools、主题、缓存与 stdio bridge；隔离 userData 由脚本清理。
- 最终压力复跑：重新构建后在 17441 / 17442 / 17443 连续三轮 E2E 均 24/24 PASS，第三轮启用 `NODE_OPTIONS=--unhandled-rejections=strict`；三轮均无运行期 ERROR 或未处理 rejection，端口与临时进程均已清理。
- 独立只读终审：首导航后立即切机精确复现 5/5 通过；1200ms PC 切机 + 250ms 后切换 DevTools 在约 1.28s 正确返回；本轮关注的代理、更新、attach 与隐藏窗口布局链路未发现剩余 P0/P1/P2。
- 独立运行时键盘复核：设备菜单 ArrowDown + Enter、缩放菜单 ArrowDown + Space 均实际切换并把 AX 焦点恢复到原触发按钮；本范围未发现剩余 P0/P1。
- 将用户参考图与最终 iPhone + DevTools 实机截图放入同一画布逐项对照：顶栏层级、左右分栏、设备画布、底部控制/状态、深色表面与分割线均达到当前视觉验收；最终合成截图在 `/tmp/larto-e2e/final-current.png`，对照图在 `/tmp/larto-design-compare-final.png`，均不入库。

**结论 / 遗留**

- 本地代码、构建、E2E 与当前视觉验收通过；没有提交、推送、打 tag 或发布。
- 待真实 UAT：飞书扫码登录、租户切换、`tt.config` / `requestAuthCode` / `requestAccess`、真实代理链路、更新下载、Developer ID 签名 / 公证 / Gatekeeper。
- Chromium DevTools 顶部语言提示条仍需用户点一次 “Don't show again”；909px 最小窗口只做了布局约束检查，未做鼠标拖拽实测。历史按钮直接按 ArrowDown 进入选项、真实账号退出后的焦点交接属于后续低优先级无障碍打磨，不阻塞本轮。

## 2026-09-04 — 验收前剩余壳层问题

**做了什么**（对照试用中仍会绊验收的细节，不重开 15/16/17 与 PC 改尺寸争论）

- 14 Pro+ 状态栏：原先所有刘海机都画成从上沿垂下来的舌形缺口；14 Pro 起改为居中胶囊（灵动岛），时间 / 信号垂直居中。13 及更早仍为刘海。水平内边距继续用 `statusBarInset()`。
- 登录后头像：工具条芯片选择器误伤了 `.dropdown > .tbtn`，头像被套上 28px 描边方钮；现在芯片只打在带文案的顶栏按钮上。
- 机身 1px 描边：`.gadget` 的 `overflow: hidden` 会裁掉外阴影，浅色下几乎看不见边；改为 `inset` 阴影。
- 机型下拉在 iPhone / Android / iPad / PC 之间加分隔线（目录变长后好扫）。
- PC 宽高 `input[type=number]` 去掉步进器（22×56 的格子里步进器会挤掉数字）。
- 顶栏过窄时允许横向滚动，避免图标+文案芯片把「登录」顶出窗口。
- 登录会话：`AccountService` 在 `app.ready` 前调 `safeStorage.decrypt`，macOS 抛错后走「本轮登出、保留文件」分支，每次启动都显示未登录。改为 `whenReady` 之后再 `restore()`。

**验证**：prettier 触及文件；`pnpm typecheck` 通过；`pnpm test` vitest 29 + MCP 4 通过。未跑 e2e（无 guest/MCP/导航契约变更）。已重启 `electron-vite preview`；`GET /health` 200，本轮日志无 `safeStorage cannot be used before app is ready`。

**遗留**：真机 UAT；PC 适应窗口时缩放下拉仍无视觉效果（与官方 `calc(100% - 40px)` 一致）；未提交。

## 2026-09-04 — 工具条图标 + 按钮轮廓

**做了什么**

- 预览 / 清缓存 / 模拟器 / 调试器：SVG 图标（QR / 垃圾桶 / 手机框 / 尖括号）+ 原有文案；`aria-hidden`。登录仍用 `UserIcon`，同一套 `.tbtn` 描边。
- `.tbtn` 在顶栏是 28px 描边芯片（`var(--border)` + 相对工具条略抬的填充）；hover/active/selected 仍走原 token。地址栏内部图标、模拟器工具条不套这层描边。

**验证**：`prettier --write` 触及文件（unchanged）；`pnpm typecheck` 通过；`pnpm test` vitest 27 + MCP 4 通过。未跑 e2e。已重启 `electron-vite preview`（MCP 17331）便于验收。

**遗留**：待窗口里看一眼深/浅色；机型 15/16/17 与 PC 改尺寸不是本条。

## 2026-09-04 — 状态栏安全区 / 15–17 机型 / PC 可改尺寸

**做了什么**

- 刘海机型状态栏左右 14px 贴在 47–62px 圆角上：`statusBarInset()` = `max(20, radius×0.48)`（14 Pro ≈ 26）。圆角仍按状态栏高度估（与真机显示圆角接近），所以圆角和间距是联动的。
- 官方目录停在 iPhone 14：补 15/15 Pro、15 Plus/Max、16、16 Plus、16 Pro/17/17 Pro、16 Pro Max/17 Pro Max、Air。
- PC：官方是 `calc(100% - 40px)` 随列宽，不是不能改；现在工具条可输入宽高写入 `settings.pcViewport`，「适应窗口」清空后回到随窗口。`ResizeObserver` 把实测尺寸交给 CDP。

**验证**：prettier / typecheck / vitest 27 + MCP 4。未跑 e2e。官网文案已改。

**遗留**：真机 UAT；PC 无拖拽把手（数字输入）。

## 2026-09-04 — 壳层 UI 细节打磨（官方 token，不改产品气质）

**做了什么**（对照官方 §2.2 色板 + UI/UX Pro Max：焦点、按压、对比、键盘、icon 语义；不采用 OLED/文档站那套无关推荐）

- Token：次级文字对比提到约 4.5:1；浅色遮罩 0.45；按压色 `--bg-active` / `--accent-press`；`--ease/--dur`。
- 控件：`:focus-visible` 2px 飞书蓝；hover/active 不位移；禁用「模拟器」按钮不再发灰；地址栏浅色下有描边；机型菜单可滚动 + 勾选标记（不只靠颜色）；历史空态文案；登录中小 spinner 替代「…」。
- 弹窗：焦点陷阱、Escape/点遮罩关闭；授权弹窗关闭 = 拒绝；关闭钮改 SVG；关于/更新图标不再二次圆角裁 squircle。
- 下拉：方向键/Home/End；`aria-expanded` / `role="menu"`；设置分段控件 `radiogroup`；预览 tab + 二维码加载。
- `prefers-reduced-motion`；toast `role="status"`。

**验证**

- `prettier --write` 触及文件；`pnpm typecheck` 通过；`pnpm test` 26 + 4 通过。
- 未跑 e2e（纯壳层视觉/a11y，无 IPC/MCP 契约变更）。待用户在已开窗口里过一遍。

**结论 / 遗留**

- 壳层交互更齐，视觉仍是官方深色工具条。待验收；未提交。

## 2026-09-04 — v0.1.0 第二批抛光（更新 UI / MCP npm / 官网 / 深色机身 / 地址栏；待验收后再发布）

**做了什么**（承接试用反馈修复；同版本号 0.1.0，未重新发 Release）

- **检查更新对话框**：Sparkle 风格（图标、版本行、Release 说明经 `sanitizeReleaseNotes` 白名单清洗、「自动检查」；按钮「跳过 / 稍后 / 安装」；`skippedUpdateVersion` + `update:skip`；静默检查尊重跳过，手动检查仍报告；离线 `error` 不自动弹窗）。dev 可用 `LARTO_UPDATE_FEED`。
- **afterPack ad-hoc 签名**：`scripts/after-pack.mjs`，无 `CSC_LINK`/`CSC_NAME` 时对 `.app` 做 `codesign --force --deep --sign -`，避免 Gatekeeper「已损坏」。
- **npm stdio 桥**：`packages/larto-mcp` + `.github/workflows/npm-mcp.yml`；`install` 写入 cursor / claude-code / claude-desktop / codex；应用未运行时自动拉起并等 `/health`。
- **官网 + README 重写**：跟随系统外观、真实截图（hero / simulator / DevTools）、MCP 与 npm 桥说明、Gatekeeper FAQ；MCP 工具表与 `src/main/mcp.ts` 共 18 个工具对齐。
- **导航竞态**：`pendingUrl` / `flushPendingUrl`；`Simulator.tsx#attachGuest` 失败后重试，避免 MCP `navigate` 早于 webview attach 被吞。
- **深色模拟器机身**：`--sim-*` 色板跟随主题；网页内容配色不变，无背景页仍在白色画布上（对齐官方 `#iframeContainer webview`）。
- **地址栏**：输入框固定 320px（官方 `.urlbox .select`），整体约 386px，不再随窗口拉伸。
- **图标 squircle / 窗口按机型撑开**：已在上一批落地。
- **文档收尾**：`CHANGELOG.md` 补深色机身与地址栏两条；`docs/ARCHITECTURE.md` 此前已含 updater / pendingUrl / stdio / afterPack / website。工作树 `git add -A` 对齐 index，确认无 `__nav` 调试残留。

**验证**（本会话收尾复跑；打包验证沿用既有 `dist/`）

- `git add -A` 后 `rg "__nav|dbg.push"`：`src/` 无匹配；`simulator.ts` 仅 `pendingUrl` / `flushPendingUrl`。
- `prettier --write`（CHANGELOG / progress）+ `prettier --check .` → 通过。
- `pnpm typecheck`（tsc ×3）→ 通过。
- `pnpm test`：vitest 26 用例 + `larto-mcp` node --test 4 用例 → 全部通过。
- `pnpm build`（electron-vite）→ 通过。
- `node scripts/e2e.mjs`：19 项 PASS（含 fresh iPhone 13 + debugger、首屏 emulation、stdio bridge tools/list = 18）。
- 既有 `dist/mac-arm64/Larto.app`：`codesign --verify --deep --strict` 通过（adhoc）；本会话未重打包。

**结论**

- 第二批抛光与文档已齐；未提交、未推送、未改 tag（仍为 0.1.0）、未发 Release。工作树可供用户验收后再决定同版本号重新打包发布。

**遗留 / 待 UAT**

- 真实飞书扫码登录、租户切换、`tt.config` / `requestAuthCode` / `requestAccess` 鉴权、PC 预览推送。
- Developer ID 签名与 Apple 公证；干净机器 Gatekeeper「仍要打开」流程。
- 用户验收通过后再重新发布 0.1.0 产物；`larto-mcp` 需 `NPM_TOKEN` 随发布；官网改动需合并 `main` 后由 `pages.yml` 部署。

## 2026-09-04 — v0.1.0 试用反馈修复（同版本号重新打包，待验收后再发布）

**做了什么**（对应用户反馈 1–10）

1. **图标偏小/留白**：`scripts/make-icons.mjs` 先 `trim()` 掉素材四周透明边距，再铺满画布；重新生成 `build/icon.icns|png`、`resources/icon*.png`、`src/renderer/src/assets/icon.png`（关于弹窗）、`website/public/*`。`iconutil` 在沙箱里报 Invalid Iconset，需在沙箱外执行。按 macOS 网格 824/1024 铺满和改成 90% 两版用户都说"还是小"——用 Swift 调 `NSWorkspace.icon(forFile:)` 渲染打包后的 .app 才看清根因：**macOS 26 会拿旧式 .icns 的 alpha 形状对照系统 squircle 网格，形状不符（我们的卡片圆角比 Apple 的圆得多）就缩小放进一块灰色系统底板**，所以填多少画布都没用。第三版把卡片渲染*进*精确的 squircle：`squirclePath()`（figma-squircle 算法，半径 22.37%、平滑 0.6）做 1024 画布上 824 的蒙版，卡片放大 5% 让自身圆角落在蒙版外、底下垫卡片边框均值色，再 `dest-in` 裁切。IconServices 实渲染：无灰底板、尺寸与官方图标一致（`/tmp/larto-probe/sys/final-compare.png`）。
    **默认窗口盖不住模拟器**（追加反馈）：旧默认 1180×845 放不下 iPhone 13@100%（需要 82+28+20×2+844 = 994）。`window.ts#sizeForDevice()` 按机型 + 缩放算尺寸并裁到工作区，首次启动用它当默认；`fitWindowToDevice(device, zoom)` 改成"只增不减"地撑到能完整露出机身（宽度同时满足官方 `deviceWidth+557` 最小宽度），启动恢复旧 bounds 后也跑一次，`zoom` 变化经 `settings.on('change')` 触发；PC 机型不撑高。
2. （用户第 2 条为空图，未处理。）
3. **默认机型不是 iPhone 13**：根因是 `scripts/e2e.mjs` / `--smoke-test` 一直写真实 `settings.json`（上次 e2e 结束在 Nexus 5）。新增 `LARTO_USER_DATA` 环境变量（`main/index.ts` 在实例锁之前 `setPath('userData'|'sessionData')`），e2e 每次用 `mkdtemp` 临时目录并在结束时删除。**机身圆角**：`shared/devices.ts#deviceCornerRadius()`（带刘海机型 = 状态栏高度，iPad Pro 18，其它移动机型 12，PC 8），`Simulator.tsx` 套到 `.gadget`。
4. **调试器默认打开**：`DEFAULT_SETTINGS.showDevTools = true`。
5. **选择元素不可用 / "DevTools 连接"**：实测（CDP 抓前端↔后端协议）移动机型开着 `Emulation.setTouchEmulationEnabled` 时 hover 完全不产生 `Overlay.nodeHighlightRequested`，关掉触摸模拟后 hover 高亮、点击 `inspectNodeRequested` 正常。方案：`main/devtools-frontend.ts` 向 DevTools 前端注入 `INSPECT_HOOK_JS`（包 `InspectorFrontendHost.sendMessageToBackend`，见到 `Overlay.setInspectMode` 就 `console.info('[larto] inspect:on|off')`），`devtools-dock.ts` 在前端 `console-message` 识别并 emit `inspect-mode`，`index.ts` 接到 `guestManager.setInspecting()` 暂停/恢复触摸模拟（`applyEmulation(scope:'touch')`）。DevTools 关闭时也恢复。"连接"本身经首启动、关开、reload、从加载失败页导航四种场景核对 Elements 树均正常（此前看到的空面板是前端冷启动 4–6 s 内截图太早）。
6. **DevTools 深色与应用不一致**：`THEME_CSS` 通过 `insertCSS` 覆盖 `--sys-color-cdt-base-container / surface / base / divider / --color-background*` 等 token 为 app.css 深色配色；浅色不动。
7. **登录层级低于 DevTools**：原生 `WebContentsView` 永远盖住 DOM。新增 `guest:snapshotDevTools`（IPC 三处同步）与 `useApp.devtoolsCovers` 计数 + `useCoversDevTools(open, ref)` 钩子（`Dropdown`/`UrlBar` 历史）；`DevToolsPane` 在弹层或 modal 打开时先把 `capturePage()` 的 PNG 画进占位 div，再隐藏 view，关闭后恢复并延迟 400 ms 清掉底图。登录窗口本身是 `parent` 子窗口，本来就在上面。
8. **点登录还要点二级按钮**：`AccountMenu` 未登录时只渲染一个「登录」按钮直接触发 `account:login`；已登录/过期才是头像 + 下拉（过期头像半透明、菜单里给「登录」）。`login()` 进行中再点只聚焦登录窗口。
9. **扫码后仍未登录**：日志 `Cannot read properties of undefined (reading 'id')`——passport 响应是 `{code, message, data}` 信封，原来当裸对象读。抽出 `main/passport.ts`（`unwrapPassport`、`toUserEntries`、`brandMatchesEnv`、`parseSessionCookies`、`SessionExpiredError`），`loadAccount()` 三个接口都走信封解析，`code 34/4401/4` 与 HTTP 401 一样视为过期；`switchTenant` 改用目标身份的 `user_id + credential_id` 并从 `Set-Cookie` 取新 cookie；取消重新登录不再清掉有效会话。日志不再打印用户名。
10. **复查其它 bug**（子代理只读走查 + 人工确认，修掉的）：
    - **首屏没有设备仿真**：`Simulator.tsx` 原来在 `dom-ready` 才 `guest:attach`/`guest:setDevice`，第一页的脚本跑在默认 DPR/无触摸下，且 attach 之前的 console 全丢。现在主进程在 `did-attach-webview`（早于 `<webview>` 发起 `src` 导航）就 `guestManager.attach()`，启动时用持久化的 `deviceId` `presetDevice()`；`viewport` 不再可能为 0×0；三条 Emulation 命令并发下发。渲染层 `did-attach`/`dom-ready` 的 attach 变成幂等兜底。
    - **离线启动弹「检查更新失败」**：`update:state` 只在 `available`/`downloaded` 时自动弹窗，`error` 留给用户从菜单打开时看；consent 弹窗期间不抢。
    - **更新说明 `dangerouslySetInnerHTML`**：改为扁平化成文本渲染（`htmlToText`）。
    - **切换租户状态漂移 / 静默失败**：`switchTenant` 先用新 cookie `loadAccount` 成功再一起替换 `secrets` + 状态；登录（非用户取消）/切换失败在模拟器列顶部 toast 提示（`toolbar.loginFailed` / `toolbar.switchTenantFailed`）。过期状态下取消重新登录保留头像；解密失败不再删 `account.json`。
    - **toast 被 DevTools 盖住**：`appToast` 从窗口居中改到 `.simulatorColumn` 内绝对定位（调试器默认打开后窗口中心就在 DevTools 下面）；toast 状态挪进 `useApp.showToast()`。
    - **`settings.json` 一个字段坏了全部重置**：`JsonStore.read()` 只剔除报错的顶层 key（`tests/store.test.ts` 6 个用例）。
    - **DevTools 每次开关多挂一个 guest 监听器**：`devtools-dock.ts` 记录 handler 并在 `close()` 里 `off`。
    - **JSAPI 弹窗在换页时挂起**：`resetPage()` 先 resolve 未决的 dialog/actionSheet；主框架 `did-navigate` 统一 `resetPage()`（链接点击、重定向也会清掉上一页的 preloader/toast/closed）。
    - 语言切换后 UA 的 `LarkLocale` 不更新（`useragent` 属性首航后失效）→ `setUserAgent`，下次加载生效；设置里经纬度只填一项时不再把空值当 0 写入；主题切换同步 `win.setBackgroundColor`。
    - `SettingsStore.patchWritable()` 原来只在类型上限制白名单，运行时任何 key 都能写；现在按 `WritableSettingKeys` 过滤（`urlHistory`/`windowBounds` 等只能由主进程写）。`useT()` 返回值按语言 `useCallback`，否则 `App` 里依赖 `t` 的 `shell:command` 订阅每次渲染都重挂。
    - **未修、记录在案**：代理设置未作用于登录窗口分区与 passport/开放平台请求（Node `fetch` 不走 Electron 代理）；PC 机型下缩放下拉仍可选但无效果；`init()` 在 StrictMode 下重复注册监听（仅 dev）；无效 URL 仍写入历史。

**验证**

- `prettier --check` / `tsc ×3` / `vitest`（26 用例，新增 `tests/passport.test.ts` 8 个、`tests/store.test.ts` 7 个）/ `electron-vite build` / `scripts/e2e.mjs`（16 项 PASS，新增「fresh profile defaults: iPhone 13 + debugger docked」与「first page load already emulated and its console captured」，后者靠预置 `settings.json.lastUrl` 指向测试页）。
- 临时脚本（`/tmp/larto-probe/*.mjs`，未入库）用 `--remote-debugging-port` 连 DevTools 前端与 guest 两个 target 实测：进入选择模式 `navigator.maxTouchPoints` 5→0，hover 有 `Overlay.nodeHighlightRequested`，点击 `inspectNodeRequested` 且 Elements 选中 `<div id="b">`，选完/手动关闭/关掉 DevTools 三种路径都恢复为 5；主题 token 计算值 `#1f2329`；历史弹层打开时 `devtools.visible=false` 且占位 div 有 PNG 底图，关闭后恢复；首屏脚本读到 `innerWidth 390 / dpr 3`（本地零延迟服务器下 `maxTouchPoints` 偶有一次读到 0，30 ms 延迟即稳定 5——触摸标志经 WebPreferences 异步下发，真实网络页面不受影响）；清缓存 toast 显示在模拟器列内；窗口尺寸（CDP 读 shell 的 `innerHeight` 与 `.simulatorContent` 溢出）：新配置 1180×994 无溢出、缩放 125% → 1205、存了 845 高的旧配置启动后 994、PC 不变、iPad Pro → 1581×工作区高并滚动。合成截图（窗口 + DevTools）深/浅各一张人工核对。
- 未跑：真实飞书扫码登录（本机 shell 无法直连外网，且需要用户账号）、Gatekeeper 首次安装。

**结论**

- 10 条反馈中 1、3–9 已修并验证；2 为空；10 的复查修掉 12 处、记录 4 处。未提交、未打 tag、未发布，等用户验收。

**遗留**

- 真实账号 UAT：扫码登录 → 头像/租户列表 → 切换租户 → `tt.config`，仍待用户跑一遍。
- DevTools 顶部「DevTools is now available in Chinese」信息条仍需用户点一次「Don't show again」。

## 2026-09-04 — 阶段 7：v0.1.0 文档、本机打包、打 tag

**做了什么**

- 新建 [`CHANGELOG.md`](../CHANGELOG.md)；README 补产品截图（`website/public/hero-dark.webp`）、状态改为 v0.1.0 已发布并写明已知限制。
- 官网缩放文案 50%–200% → 50%–150%（与 `ZOOM_LEVELS` 一致）。
- `electron-builder.yml` `minimumSystemVersion` 12.0 → 13.0（Electron 44 要求 Ventura）；README / 实施计划硬约束同步。
- 仓库此前已推到 GitHub：CI 与 Pages 在 `main` 均 success；官网 https://ihopefulchina.github.io/Larto/ 可访问。
- 本机 `pnpm dist:unsigned`：`dist/Larto-0.1.0-arm64.dmg`（105 MB）与 `.zip`（113 MB）；`Info.plist` 版本 0.1.0、最低系统 13.0。
- 打 annotated tag `v0.1.0` 并推送。
- 第一次 Release 失败：空 `CSC_LINK` 被当成证书路径 → `not a file`。已 `unset` 空变量。
- 第二次 Release 打包成功，但 dmg 与 zip 并行 `POST /releases`，后到的请求 422 `tag_name already_exists`。已改为 `--publish never` + `softprops/action-gh-release`。
- 本机未签名产物已上传到 GitHub Release：`Larto-0.1.0-arm64.dmg`（105 MB）、`.zip`（113 MB）、`latest-mac.yml`、两份 blockmap。

**验证**

- `pnpm format:check` / `pnpm typecheck` / `pnpm test`（11 用例）/ `pnpm build` / `pnpm e2e`（14 项全部 PASS）。
- 打包应用 `--smoke-test` 退出码 0，窗口截图有工具栏与模拟器机身（未入库）。因 userData 里上次 e2e 留下的 `lastUrl` 已失效，guest 落到 `about:blank`，不影响启动结论。
- 未跑：Lighthouse；真实飞书登录 / JSAPI 鉴权 / PC 预览；签名与公证；干净机器首次安装。

**结论**

- v0.1.0 已发布：https://github.com/ihopefulChina/Larto/releases/tag/v0.1.0 。官网下载按钮会指向最新 arm64 dmg。包未签名。

**遗留**

- 阶段 5（真实飞书 UAT）、阶段 6（签名 / 公证 / 自动更新 UAT）仍待用户账号与 Apple 开发者证书。
- `gh` 钥匙串 token 已失效；本次推送走 SSH。
- 干净 Apple Silicon Mac 上的首次安装 Gatekeeper 流程待人工走一遍。

## 2026-09-04 — 阶段 1–4：布局复核、JSAPI 差集、requestAccess 授权弹窗、官网真图

**做了什么**

- 阶段 1（布局复核）：用 MCP 驱动应用逐个截取 iPhone 13 / iPhone 8 / Nexus 5 / iPad / iPad Pro / PC、缩放 75%/150%、深/浅主题、DevTools 开关的窗口截图（`/tmp/larto-e2e/p1-*.png`，未入库）对照研究文档 §2。修正三处：
  1. 窗口最小宽度随机型：`window.ts#fitWindowToDevice()` 实现官方 `setBrowserOptions` 的 `deviceWidth + 70 + 387 + 100` 规则（PC 回到 909，按显示器工作区裁剪），`guest:setDevice` 之后调用，窗口过窄时自动加宽（iPad Pro → 1581）。
  2. 模拟器溢出：`.simulatorContent` 原来 `justify-content: center` 在内容超宽时会把左边裁掉且滚不到；改为 `.gadgetBox`（缩放后的实际尺寸）+ `margin: 0 auto`，`.gadget` 以左上角为缩放原点。PC 机型由 `.gadgetBox.pc` 填满列。
  3. 滚动条由常显改为悬停显示（`:hover::-webkit-scrollbar-thumb`）。
- 阶段 2（JSAPI 差集）：研究文档 §5.3 全部方法与 `JSAPI_MAIN_METHODS` / `JSAPI_SHELL_METHODS` / `jsapi-mocks.ts` 逐项对比，无缺失；未改代码。
- 阶段 3（`requestAccess` 授权确认）：重新读官方 `vendor.js` 中 passport `AuthzModal` 与 `libs/main/browsers/base.js`，确认官方流程是「`get_auth_info_inner` → 渲染层弹窗 → 同参数 `confirm_inner`」而非打开确认网页（已把结论写进 IMPLEMENTATION_PLAN 阶段 3）。实现：
  - `openapi.ts`：`AuthInfoInnerData` 类型、`parseAccessConsent()`、`confirmAccess()`；
  - `main/consent.ts`：`ConsentBroker`（事件 `jsapi:consent` → 等待 `jsapi:consentDecision`，180 s 超时 / 窗口关闭 / 新请求覆盖 = 拒绝）；
  - 新 IPC：事件 `jsapi:consent`、请求 `jsapi:consentDecision`（`shared/ipc.ts` + `preload/shell.ts` 白名单 + `main/ipc.ts`）；
  - `ConsentModal.tsx`：应用图标 ⇄ 飞书图标、「{appName}请求你的授权」、授权账号、权限列表（前 3 项 + 查看更多）、取消 / 授权；Esc、遮罩、切换到其它 modal 均按拒绝处理；DevTools 叠层在弹窗期间自动隐藏；
  - 错误码 `JSAPI_ERROR.ACCESS_REFUSED = 20047`、`ACCESS_INTERNAL = 20050`（passport 常量）；i18n `consent.*` 中英文。
- 阶段 4（官网真图）：应用加载本地示例 H5（虚构审批列表）、iPhone 13 + 停靠 DevTools，用 MCP `screenshot(window)` 与 `screenshot(devtools)` 按 `get_state().devtools.bounds` 合成，裁掉 Chromium DevTools 顶部「切换到中文」信息条，暗/亮各一张 → `website/public/hero-{dark,light}.webp`。`index.html` 的 `.shot` 改为两张 `<img>` 按 `data-theme` 切换，删除 CSS 产品图及其 token。
- 顺手修的真 bug：
  1. **DevTools 不跟随外观切换**：DevTools 前端只在加载时读 `prefers-color-scheme`，切深/浅色后仍是旧主题 → `devtools-dock.ts` 监听 `nativeTheme#updated` 重建 view；必须等 `devtools-closed` 再 `open`，否则 Elements 面板为空（已验证）。
  2. **父进程退出后日志 EPIPE 死循环**：spawn 应用的脚本先退出时 `console.error` 抛 EPIPE → `uncaughtException` 再 `console.error` → 无限循环刷 `main.log` 且占着单实例锁与 MCP 端口 → `logger.ts` 吞掉 stdout/stderr 的 `error` 并停止镜像到控制台。`scripts/e2e.mjs` 启动前先探测 `/health`，若已有实例在跑直接报错退出，避免测到旧实例。
- 测试基建：新增 `vitest.config.ts`（`@shared` 别名，`tests/**/*.test.ts`），`tests/openapi.test.ts` 4 个用例（授权载荷解析 / verify 错误码映射）。

**验证**

- `pnpm format:check` / `pnpm typecheck` / `pnpm test`（11 用例）/ `pnpm build` / `pnpm e2e`（14 项全部 PASS）。
- 人工截图核对（未入库）：六机型布局、75%/150% 缩放居中、iPad Pro 开 DevTools 时窗口自动加宽到 1581 且机身完整、深/浅主题、ConsentModal 深/浅两版（用临时环境变量触发 `ConsentBroker.ask()` 后已删除该调试代码）、切换主题后 DevTools 重建且 Elements 有 DOM 树、官网本地预览两种主题下 hero 图切换正常。

**遗留**

- `requestAccess` 只验证了 UI 与解析逻辑，`get_auth_info_inner` / `confirm_inner` 真实响应字段需 UAT 时核对（阶段 5）。
- DevTools 顶部的 Chromium「DevTools is now available in Chinese」信息条无法通过预置 `Preferences` 关闭（尝试 `electron.devtools.preferences` 与 `synced_preferences_sync_disabled` 均无效）；用户点一次「Don't show again」即持久关闭。
- 仓库已公开，CI 与 Pages 已跑通（见同日阶段 7 条目）。

## 2026-09-03 — 基底框架完成（首次提交）

**完成**

- 对照官方「飞书开发者工具」网页调试模块，产出官方行为研究文档（布局尺寸、色板、机型表、UA 规则、JSAPI 三种桥的消息格式、passport 登录流程、预览 schema、鉴权接口；该文档已随本次清理移除）。
- 工程：Electron 44.1.1 / electron-vite 5 / React 19 / TS 5.9 strict（含 `exactOptionalPropertyTypes`）/ pnpm 11。三个 tsconfig；main ESM、preload CJS。
- 主进程全部模块（window/menu/theme/store/guest/devtools-dock/account/openapi/jsapi-backend/preview/updater/mcp/ipc/logger/http）。
- preload：shell 桥（白名单 IPC）与 guest JSAPI 桥（iOS/PC/Android 三种）。
- 渲染层：工具栏、地址栏 + 历史、账号菜单、模拟器（状态栏/导航栏/机型/缩放）、JSAPI 覆盖层（alert/confirm/prompt/toast/actionSheet/preloader/previewImage）、DevTools 占位、设置/关于/预览/更新四个 modal、中英文、三态主题。
- MCP：17 个工具（见 README），Streamable HTTP，仅回环。
- 官网 `website/`（纯静态，Apple 风格，暗/亮切换，GitHub API 自动填充最新 Release 下载链接）。
- CI：`ci.yml`（format/typecheck/test/build/--smoke-test）、`release.yml`（tag → arm64 dmg/zip → GitHub Release；签名/公证凭据可选）、`pages.yml`。

**验证（本机 macOS arm64）**

- `pnpm format:check` / `pnpm typecheck` / `pnpm test`（7 用例）通过。
- `pnpm build && pnpm e2e` 全部 PASS：启动与 MCP 健康、iPhone 13 仿真（innerWidth 390、dpr 3、screen 390×844）、Lark UA、JSAPI `setTitle`/`toast`/`getSystemInfo` 回调 `:ok` 且进入 JSAPI 日志、Nexus 5 切换（Android UA、360 宽）、缩放 75% 不改 CSS 视口、DevTools 停靠 + 面板截图（Elements 面板有 DOM 树）、关闭、窗口截图、主题切换、清缓存后页面存活。
- 手工核对 DevTools 截图：Elements/Styles 正常，非空白。

**过程中修掉的问题（供参考）**

1. `webview` 作为 DevTools 宿主时 Elements 面板空白（electron#15874）→ 改为主进程 `WebContentsView` 叠加。
2. `WebContentsView` 中 devtools:// 前端提交后 RWHV 保持 hidden（`document.visibilityState === 'hidden'`，`capturePage` 报 "Current display surface not available for capture"）→ `did-finish-load` 后 remove+add child view 一次即可绘制。
3. 相同 bounds 重复 `setBounds` 导致 surface 重置 → `devtools-dock.ts#setBounds` 去重。
4. `enableDeviceEmulation` 不稳定 → 改为 CDP `Emulation.*`，并由渲染层传入精确 CSS 视口。
5. 测试页内容溢出导致 Chromium 移动端视口缩放让 `innerWidth` 变 4 倍 → 测试页加 `word-break`；真实页面不受影响，但说明 `mobile: true` 时页面需自己设置 viewport meta。
6. `normalizeUrl('localhost:5173')` 被当作 `localhost:` 协议 → 只把 `scheme://` 或 `about:/data:/blob:/file:` 视为带协议。
7. `Session can only be received when app is ready` → `guestManager.installGlobalHooks()` 移到 `app.whenReady()` 之后。
8. zod 被打进渲染包 → schema 拆到 `main/settings-schema.ts`。

**未做 / 待 UAT（详见 IMPLEMENTATION_PLAN.md §3）**

- 真实飞书扫码登录、租户切换、`tt.config` 鉴权、`requestAuthCode`、PC 预览推送：代码完成，未用真实账号跑过。
- `requestAccess` 授权确认 UI 未实现（`jsapi-backend.ts` 内有注释）。
- 签名/公证、真实 Release 自动更新链路未验证。
- 官网 hero 目前是 CSS 绘制的产品图，未放真实截图。
- 未在干净机器上安装验证 dmg。
