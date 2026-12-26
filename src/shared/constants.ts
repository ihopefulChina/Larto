import type { FeishuEnv } from './settings'

export const APP_NAME = 'Larto'
export const APP_ID = 'app.ihopeful.Larto'
export const GITHUB_REPO = 'ihopefulChina/Larto'
export const GITHUB_URL = `https://github.com/${GITHUB_REPO}`
export const WEBSITE_URL = 'https://ihopefulchina.github.io/Larto/'

/** Manual installs must match the version the user reviewed, including an RC.
 * The update feed never supplies an external origin or a path. */
export function manualDownload(
  system: { platform: string; arch: string; rosetta: boolean } | null,
  version?: string
) {
  const tag =
    version &&
    version.length <= 128 &&
    /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.test(version)
  const page = GITHUB_URL + '/releases/' + (tag ? 'tag/v' + version : 'latest')
  const macPackage =
    system?.platform !== 'darwin'
      ? undefined
      : system.rosetta || system.arch === 'arm64'
        ? 'mac-arm64.dmg'
        : system.arch === 'x64'
          ? 'mac-x64.dmg'
          : undefined
  return { page, macPackage }
}

export const FEISHU_H5_DOCS_URL =
  'https://open.feishu.cn/document/client-docs/h5/development-guide/h5-development-guide'
export const OFFICIAL_TOOL_DOCS_URL =
  'https://open.feishu.cn/document/tools-and-resources/development-tools/overview-of-ide'

/** `app_id=7` is the Open Platform's own application id used by the official tool. */
export const OPEN_PLATFORM_APP_ID = '7'

export interface EnvEndpoints {
  /** Root domain, e.g. feishu.cn */
  domain: string
  passport: string
  /**
   * The accounts host where the web session actually lives and where the
   * OAuth authorize flow lands after open.* delegates to it.
   */
  accounts: string
  open: string
  /** Default page shown in the simulator before the user enters a URL. */
  defaultPage: string
  /** Login success redirect target used by the official IDE login flow. */
  loginSuccessPage: string
}

export const ENV_ENDPOINTS: Record<FeishuEnv, EnvEndpoints> = {
  feishu: {
    domain: 'feishu.cn',
    passport: 'https://passport.feishu.cn',
    accounts: 'https://accounts.feishu.cn',
    open: 'https://open.feishu.cn',
    defaultPage:
      'https://sf1-cdn-tos.huoshanstatic.com/obj/larkdeveloper/opdev/staticPage/h5_zh_CN.html',
    loginSuccessPage:
      'https://open.feishu.cn/miniprogram/api/v4/opdev_ide/pages/success.html?lang=zh-CN'
  },
  lark: {
    domain: 'larksuite.com',
    passport: 'https://passport.larksuite.com',
    accounts: 'https://accounts.larksuite.com',
    open: 'https://open.larksuite.com',
    defaultPage:
      'https://sf1-cdn-tos.huoshanstatic.com/obj/larkdeveloper/opdev/staticPage/h5_lark_en_US.html',
    loginSuccessPage:
      'https://open.larksuite.com/miniprogram/api/v4/opdev_ide/pages/success.html?lang=en-US'
  }
}

export function buildLoginUrl(env: FeishuEnv, lang: 'zh-CN' | 'en-US'): string {
  const ep = ENV_ENDPOINTS[env]
  const redirect = encodeURIComponent(ep.loginSuccessPage)
  return `${ep.passport}/accounts/page/login?app_id=${OPEN_PLATFORM_APP_ID}&redirect_uri=${redirect}&lang=${lang}`
}

/** Deep link that opens an H5 page inside the Feishu mobile client (§6). */
export function buildMobilePreviewSchema(url: string, appId?: string): string {
  const params = new URLSearchParams({ isDev: '1', url })
  if (appId) params.set('app_id', appId)
  return `lark://client/web?${params.toString()}`
}

export const LARK_OPEN_SCHEMA = 'lark://client/open'

/** Session partitions. `persist:` keeps cookies on disk like the official tool. */
export const GUEST_PARTITION = 'persist:h5-guest'
export const IMAGE_PARTITION = 'h5-images'
export const LOGIN_PARTITION_PREFIX = 'login-'

/** Official URL scheme for deep links (`opdev://open?url=…`). */
export const URL_SCHEME = 'opdev'
/** Loopback-only CDP remote-debugging port (opt-in; sibling of the MCP port). */
export const REMOTE_DEBUGGING_PORT = 17332
