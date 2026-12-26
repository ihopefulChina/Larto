import { describe, expect, it } from 'vitest'
import {
  eligibleContextCookies,
  isPassportApiUrl,
  mergeCookieHeader,
  passportApiOrigins,
  passportCookieChange,
  passportCookiePair,
  rewriteCookieHeader
} from '../src/main/guest-passport'

const ORIGINS = passportApiOrigins('feishu')
const OPEN = ORIGINS.find((o) => o.includes('open.')) ?? 'https://open.feishu.cn'
const PASSPORT = ORIGINS.find((o) => o.includes('passport.')) ?? 'https://passport.feishu.cn'

it.each(['feishu', 'lark'] as const)('checks auth against the selected %s cookie scope', (env) => {
  const root = env === 'feishu' ? 'feishu.cn' : 'larksuite.com'
  const scopes = ['accounts.' + root, '.passport.' + root, '.' + root]
  for (const [i, selected] of scopes.entries()) {
    for (const [j, changed] of scopes.entries()) {
      expect(passportCookieChange(env, selected, changed)).toBe(j > i ? 'secondary' : 'possible')
    }
    expect(passportCookieChange(env, undefined, selected)).toBe('possible')
    expect(passportCookieChange(env, selected, 'other.' + root)).toBe('unrelated')
  }
})

it.each(['feishu', 'lark'] as const)(
  'limits restored context to live %s cookies and complete scopes',
  (env) => {
    const root = env === 'feishu' ? 'feishu.cn' : 'larksuite.com'
    const base = {
      name: 'context',
      value: '',
      domain: '.device.' + root,
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'strict' as const,
      expirationDate: 11
    }
    const first = { ...base, name: 'session', domain: 'accounts.' + root }
    const list = { ...first, name: 'session_list' }
    expect(
      eligibleContextCookies(
        [
          base,
          first,
          list,
          { ...base, expirationDate: 10 },
          { ...base, expirationDate: NaN },
          { ...base, path: 'relative' },
          { ...base, domain: 'other' + root },
          { ...base, domain: 'other.invalid/.' + root },
          { ...base, domain: 'other.invalid' },
          { ...base, sameSite: 'invalid' as never }
        ],
        env,
        10
      )
    ).toEqual([base, first, list])
    for (const other of [
      { ...list, path: '/different' },
      { ...list, domain: '.' + first.domain },
      { ...list, expirationDate: 9 },
      { ...list, secure: false }
    ])
      expect(eligibleContextCookies([first, other], env, 10)).toEqual([])
    for (const domain of ['other.' + root, 'accounts.other.invalid']) {
      expect(
        eligibleContextCookies(
          [
            { ...first, domain },
            { ...list, domain }
          ],
          env,
          10
        )
      ).toEqual([])
    }
  }
)

it.each(['feishu', 'lark'] as const)('ignores empty normalized %s session lists', (env) => {
  const root = env === 'feishu' ? 'feishu.cn' : 'larksuite.com'
  const domain = 'accounts.' + root
  const pair = [
    { name: 'session', value: 'a', domain, path: '/' },
    { name: 'session_list', value: '___', domain, path: '/' }
  ] as Electron.Cookie[]
  expect(passportCookiePair(pair, env)).toBeNull()
  expect(
    passportCookiePair(
      [
        ...pair,
        { ...pair[0]!, domain: root, value: 'b' },
        { ...pair[1]!, domain: root, value: '_c__d_' }
      ],
      env
    )
  ).toEqual({ session: 'b', sessionList: ['c', 'd'] })
})

describe('isPassportApiUrl', () => {
  it('scopes requests and cookie pairs to one environment and cookie scope', () => {
    const cookies = [
      { name: 'session', value: 'a', domain: '.feishu.cn', path: '/' },
      { name: 'session_list', value: 'b', domain: '.larksuite.com', path: '/' }
    ] as Electron.Cookie[]
    expect(passportCookiePair(cookies, 'feishu')).toBeNull()
    expect(passportCookiePair(cookies, 'lark')).toBeNull()
    expect(isPassportApiUrl('https://accounts.larksuite.com/authen/v1/authorize', ORIGINS)).toBe(
      false
    )
    expect(
      passportCookiePair([...cookies, { ...cookies[1]!, domain: '.feishu.cn' }], 'feishu')
    ).toEqual({ session: 'a', sessionList: ['b'] })
  })
  it('matches the OAuth authorize navigation pages redirect to (prefixed)', () => {
    const url =
      `${OPEN}/open-apis/authen/v1/authorize?client_id=cli_x&redirect_uri=` +
      encodeURIComponent('https://miaoda.feishu.cn/af/api/v1/account/oauth/callback')
    expect(isPassportApiUrl(url, ORIGINS)).toBe(true)
  })

  it('matches the authorize hop on the accounts host where the session is checked', () => {
    const ACCOUNTS = ORIGINS.find((o) => o.includes('accounts.')) ?? 'https://accounts.feishu.cn'
    const url = `${ACCOUNTS}/open-apis/authen/v1/authorize?client_id=cli_a8fcb11112a89013`
    expect(isPassportApiUrl(url, ORIGINS)).toBe(true)
  })

  it('matches authen endpoints with and without the /open-apis prefix', () => {
    expect(isPassportApiUrl(`${OPEN}/open-apis/authen/v1/get_auth_info_inner`, ORIGINS)).toBe(true)
    expect(isPassportApiUrl(`${OPEN}/authen/v1/get_auth_info_inner`, ORIGINS)).toBe(true)
    expect(isPassportApiUrl(`${OPEN}/authen/v1/confirm_inner?x=1`, ORIGINS)).toBe(true)
  })

  it('matches the renamed confirm endpoint used by the consent page', () => {
    expect(isPassportApiUrl(`${OPEN}/open-apis/authen/v1/confirm`, ORIGINS)).toBe(true)
    expect(isPassportApiUrl(`${OPEN}/open-apis/authen/v1/confirm_inner`, ORIGINS)).toBe(true)
  })

  it('matches the passport-origin account endpoints', () => {
    expect(isPassportApiUrl(`${PASSPORT}/accounts/web/switch`, ORIGINS)).toBe(true)
    expect(isPassportApiUrl(`${PASSPORT}/accounts/security/user/u1`, ORIGINS)).toBe(true)
    expect(isPassportApiUrl(`${PASSPORT}/accounts/auth/code/abc`, ORIGINS)).toBe(true)
  })

  it('rejects unrelated paths on the same origins', () => {
    expect(isPassportApiUrl(`${OPEN}/open-apis/doc/v2/index`, ORIGINS)).toBe(false)
    expect(isPassportApiUrl(`${PASSPORT}/accounts/page/login`, ORIGINS)).toBe(false)
    expect(isPassportApiUrl(`${OPEN}/`, ORIGINS)).toBe(false)
  })

  it('rejects matching paths on foreign origins and malformed URLs', () => {
    expect(isPassportApiUrl('https://evil.example/open-apis/authen/v1/authorize', ORIGINS)).toBe(
      false
    )
    expect(isPassportApiUrl('not a url', ORIGINS)).toBe(false)
  })
})

describe('rewriteCookieHeader', () => {
  it('drops the guest session entries and appends the account pair', () => {
    expect(
      rewriteCookieHeader(
        'foo=1; session=guest; session_list=guest_a',
        'session=acc; session_list=acc_a'
      )
    ).toBe('foo=1; session=acc; session_list=acc_a')
  })

  it('keeps unrelated cookies and works without an existing header', () => {
    expect(rewriteCookieHeader('foo=1; bar=2', 'session=acc')).toBe('foo=1; bar=2; session=acc')
    expect(rewriteCookieHeader(undefined, 'session=acc')).toBe('session=acc')
  })
})

describe('mergeCookieHeader', () => {
  it('leaves the header untouched when the jar already carries the same session', () => {
    const jar = 'did=1; session=ROTATED; session_list=a_b; locale=zh-CN'
    expect(mergeCookieHeader(jar, 'session=ROTATED; session_list=a_b')).toBe(jar)
  })

  it('splices the account session in when the jar session differs', () => {
    expect(mergeCookieHeader('did=1; session=page', 'session=acc; session_list=a')).toBe(
      'did=1; session=acc; session_list=a'
    )
  })

  it('injects when the jar has no session at all', () => {
    expect(mergeCookieHeader('did=1', 'session=acc; session_list=a')).toBe(
      'did=1; session=acc; session_list=a'
    )
    expect(mergeCookieHeader(undefined, 'session=acc')).toBe('session=acc')
  })
})
