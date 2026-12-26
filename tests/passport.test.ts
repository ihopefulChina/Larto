import { describe, expect, it } from 'vitest'
import {
  brandMatchesEnv,
  checkSwitchCode,
  parseSessionCookies,
  SessionExpiredError,
  toUserEntries,
  unwrapPassport
} from '../src/main/passport'

it('checks the switch decision independently of Set-Cookie and retains legacy success', () => {
  for (const code of [undefined, 0]) expect(() => checkSwitchCode(code)).not.toThrow()
  for (const code of [4, 34, 4401]) expect(() => checkSwitchCode(code)).toThrow(SessionExpiredError)
  for (const code of [200, 500, false, '0', null])
    expect(() => checkSwitchCode(code)).toThrow('tenant switch rejected')
})

describe('unwrapPassport', () => {
  it('returns the data field of the { code, data } envelope', () => {
    expect(unwrapPassport({ code: 0, data: { user: { id: 'u1' } } }, false)).toEqual({
      user: { id: 'u1' }
    })
  })

  it('treats passport session codes as expired regardless of HTTP status', () => {
    expect(() => unwrapPassport({ code: 4401, data: null }, false)).toThrow(SessionExpiredError)
    expect(() => unwrapPassport({ code: 34 }, false)).toThrow(SessionExpiredError)
    // code 4 (not login) only counts as expired once we believe we are signed in
    expect(() => unwrapPassport({ code: 4 }, true)).toThrow(SessionExpiredError)
    expect(() => unwrapPassport({ code: 4 }, false)).toThrow(/code 4/)
  })

  it('fails loudly on other error codes and on empty payloads', () => {
    expect(() => unwrapPassport({ code: 500, message: 'boom' }, false)).toThrow(/500 boom/)
    expect(() => unwrapPassport({ code: 0 }, false)).toThrow(/no data/)
    expect(() => unwrapPassport(null, false)).toThrow(/empty/)
  })
})

describe('toUserEntries', () => {
  const alice = { id: 'a', name: 'Alice', tenant: { id: 't1', name: 'T1' } }
  const bob = { id: 'b', name: 'Bob', tenant: { id: 't2', name: 'T2' } }

  it('accepts the bare array returned by web_list', () => {
    expect(toUserEntries([{ user: alice, is_login: true }, { nope: 1 }])).toEqual([
      { user: alice, is_login: true }
    ])
  })

  it('flattens user_center credential_binding_identities', () => {
    const entries = toUserEntries({
      step_info: {
        credential_binding_identities: [
          { credential: { credential: 'x', credential_type: 1 }, user_list: [{ user: alice }] },
          { credential: { credential: 'y', credential_type: 2 }, user_list: [{ user: bob }] },
          { credential: { credential: 'z', credential_type: 32 } }
        ]
      }
    })
    expect(entries.map((e) => e.user.id)).toEqual(['a', 'b'])
  })

  it('keeps usable tenant entries around malformed optional rows without treating strings as login flags', () => {
    const malformed = [
      { user: alice, is_login: 'false' },
      { user: { ...alice, tenant: { id: 42 } } },
      { user: { ...alice, login_credential_id: {} } },
      { user: { ...alice, id: '' } },
      null
    ]
    expect(
      toUserEntries({
        step_info: {
          credential_binding_identities: [
            null,
            { user_list: [...malformed, { user: bob, is_login: false }] },
            { user_list: [{ user: alice }] }
          ]
        }
      })
    ).toEqual([{ user: bob, is_login: false }, { user: alice }])
  })

  it('distinguishes an empty list from missing or malformed entries without discarding valid rows', () => {
    let partial = false
    const unavailable = () => {
      partial = true
    }
    for (const empty of [
      [],
      { user_list: [] },
      { step_info: { credential_binding_identities: [] } }
    ]) {
      expect(toUserEntries(empty, unavailable)).toEqual([])
      expect(partial).toBe(false)
    }
    for (const data of [{}, [null], { step_info: { credential_binding_identities: [{}] } }]) {
      partial = false
      expect(toUserEntries(data, unavailable)).toEqual([])
      expect(partial).toBe(true)
    }
    partial = false
    expect(toUserEntries([{ user: alice }, { user: bob, is_login: 1 }], unavailable)).toEqual([
      { user: alice }
    ])
    expect(partial).toBe(true)
  })

  it('returns [] for unknown shapes', () => {
    expect(toUserEntries(null)).toEqual([])
    expect(toUserEntries({ foo: 1 })).toEqual([])
  })
})

describe('brandMatchesEnv', () => {
  it('mirrors the official isbrandInEnv filter', () => {
    expect(brandMatchesEnv('feishu', 'feishu')).toBe(true)
    expect(brandMatchesEnv('lark', 'feishu')).toBe(false)
    expect(brandMatchesEnv('lark-pre', 'lark')).toBe(true)
    expect(brandMatchesEnv(undefined, 'lark')).toBe(true)
  })
})

describe('parseSessionCookies', () => {
  it('extracts the new session cookies from Set-Cookie headers', () => {
    expect(
      parseSessionCookies([
        'session=XN0YXJ0; Path=/; HttpOnly',
        'session_list=XN0YXJ0_YWJj; Path=/',
        'other=1'
      ])
    ).toEqual({ session: 'XN0YXJ0', sessionList: ['XN0YXJ0', 'YWJj'] })
    expect(parseSessionCookies([])).toEqual({})
  })

  it.each([
    'session=A, session_list=A_B',
    'session_list=A_B,session=A',
    'session_list=A_B , other=1, session=A ',
    'session=old, session_list=A_B; Expires=Wed, 21 Oct 2026 07:28:00 GMT, session=A'
  ])('separates joined cookies without attributes (%s)', (header) => {
    expect(parseSessionCookies([header])).toEqual({ session: 'A', sessionList: ['A', 'B'] })
  })

  it('finds session cookies when Chromium joins Set-Cookie values', () => {
    expect(
      parseSessionCookies([
        'session=XN0YXJ0; Path=/; HttpOnly, session_list=XN0YXJ0_YWJj; Path=/; Expires=Wed, 21 Oct 2026 07:28:00 GMT'
      ])
    ).toEqual({ session: 'XN0YXJ0', sessionList: ['XN0YXJ0', 'YWJj'] })
    expect(
      parseSessionCookies(['session_list=AAA_BBB; Path=/, session=SWITCHED; Path=/; HttpOnly'])
    ).toEqual({ session: 'SWITCHED', sessionList: ['AAA', 'BBB'] })
  })
})
