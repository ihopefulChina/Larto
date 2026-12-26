import { expect, it } from 'vitest'
import {
  contactAtCall,
  contactIssues,
  contactShape,
  localContact,
  type ContactShape
} from '../src/shared/jsapi-contact'
import { findMethods, LOCAL_METHODS } from '../src/shared/jsapi-catalog'
import { topicKeywords, contactTarget } from '../src/renderer/src/jsapi/method-search'
import { JsapiTrace, traceObservations } from '../src/renderer/src/jsapi/trace'
import { traceView } from '../src/renderer/src/jsapi/trace-view'
import { analyzeJsapi } from '../src/shared/jsapi-diagnostics'

const issues = (name: string, data: Record<string, unknown>) =>
  contactIssues(localContact(name)!, contactShape(name, data)!)

it('distinguishes absent, blank and non-string numbers without imposing a country format', () => {
  expect(issues('makePhoneCall', {})).toEqual([{ name: 'phoneNumber', reason: 'missing' }])
  expect(issues('makePhoneCall', { phoneNumber: ' \t ' })).toEqual([
    { name: 'phoneNumber', reason: 'blank' }
  ])
  for (const phoneNumber of [123, ['number'], null, {}])
    expect(issues('makePhoneCall', { phoneNumber })).toEqual([
      { name: 'phoneNumber', reason: 'text' }
    ])
  expect(issues('makePhoneCall', { phoneNumber: '+1 (555) 010-0000' })).toEqual([])
  expect(issues('makePhoneCall', Object.create({ phoneNumber: 'inherited' }))).toHaveLength(1)
  expect(
    contactShape('makePhoneCall', {
      get phoneNumber() {
        throw Error('private')
      }
    })
  ).toEqual(['other'])
})

it('checks every supplied mail field, allowing omitted fields, empty arrays and empty text', () => {
  expect(issues('mailto', {})).toEqual([])
  expect(
    issues('mailto', { to: [], cc: ['test@example.invalid'], bcc: [], subject: '', body: '' })
  ).toEqual([])
  expect(
    issues('mailto', { to: 'wrong', cc: [1], bcc: ['x', null], subject: [], body: 42 })
  ).toEqual([
    { name: 'to', reason: 'list' },
    { name: 'cc', reason: 'list' },
    { name: 'bcc', reason: 'list' },
    { name: 'subject', reason: 'text' },
    { name: 'body', reason: 'text' }
  ])
  expect(issues('mailto', { to: new Array(2), cc: null })).toHaveLength(2)
})

it('accepts only complete field shapes for exact methods and never sends them to analysis', () => {
  const data = {
    to: ['private'],
    bcc: ['private'],
    body: 'private',
    get unknown() {
      throw Error('not read')
    }
  }
  const shape = contactShape('mailto', data)!
  expect(shape).toEqual(['strings', 'missing', 'strings', 'missing', 'text'])
  for (const method of ['tt.mailto', 'requestAccess', 'constructor', 'makephonecall']) {
    expect(contactShape(method, data)).toBeUndefined()
    expect(contactAtCall(method, shape, 'ios')).toBeUndefined()
  }
  expect(contactAtCall('makePhoneCall', shape, 'ios')).toBeUndefined()
  expect(contactAtCall('mailto', ['strings'], 'ios')).toBeUndefined()
  expect(
    contactAtCall('mailto', [...shape.slice(1), 'private'] as ContactShape, 'ios')
  ).toBeUndefined()
  const trace = new JsapiTrace()
  const original = contactAtCall('mailto', shape, 'pc')!
  shape.length = 0
  expect(original.shape).toHaveLength(5)
  trace.preserve = true
  trace.finish(
    trace.start('mailto', 'mock', {}, undefined, undefined, undefined, original),
    true,
    null
  )
  trace.navigate()
  const hit = {
    kind: 'ruleHit' as const,
    method: 'makePhoneCall',
    documentId: 'private',
    pageRule: true,
    ruleNumber: 1,
    ok: false,
    errorCode: 301
  }
  trace.rule(hit, contactAtCall(hit.method, ['blank'], 'android'))
  const rows = trace.read()
  expect(rows[0]).toMatchObject({ current: false, contact: { platform: 'pc' } })
  expect(rows[1]).toMatchObject({ route: 'pageRule', contact: { platform: 'android' } })
  expect(JSON.stringify(rows)).not.toContain('private')
  const calls = traceObservations(rows)
  expect(calls).toEqual([
    { route: 'fixed', state: 'ok', current: false, errorCode: null },
    { route: 'pageRule', state: 'failed', current: true, errorCode: 301 }
  ])
  for (const [query, index] of [
    ['邮件', 0],
    ['拨号', 1],
    ['email', 0],
    ['tt.makePhoneCall()', 1]
  ] as const) {
    const result = traceView(rows, analyzeJsapi(calls), LOCAL_METHODS, {
      query,
      filter: 'mocked',
      origin: undefined,
      selected: undefined,
      context: undefined
    })
    expect(result.visible).toEqual([rows[index]])
  }
})

it('finds contact topics in either UI language without introducing Mock aliases or device shortcuts', () => {
  for (const [query, expected] of [
    ['电话', 'makePhoneCall'],
    ['拨号', 'makePhoneCall'],
    ['dial', 'makePhoneCall'],
    ['邮件', 'mailto'],
    ['收件人', 'mailto'],
    ['E-mail', 'mailto']
  ] as const) {
    const target = contactTarget(LOCAL_METHODS, query)
    expect(target).toEqual(expected)
    expect(
      findMethods(LOCAL_METHODS, target ?? query, topicKeywords).map((row) => row.method)
    ).toEqual([expected])
  }
  for (const query of ['手机', 'phone', 'PC', 'cc', 'to', '设备', '位置', ''])
    expect(contactTarget(LOCAL_METHODS, query)).toBeUndefined()
  expect(LOCAL_METHODS.filter((row) => row.contact).map((row) => row.sdk)).toEqual([
    ['tt.mailto'],
    ['tt.makePhoneCall']
  ])
})
