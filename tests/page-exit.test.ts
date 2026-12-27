import { expect, it, vi } from 'vitest'
import { readExitPlan } from '../src/main/jsapi-routes'
import { RustSidecarClient } from '../src/main/rust-sidecar'
import { planExit, type ExitRequest } from '../src/shared/page-exit'
import {
  emptyPolicy,
  navigatePolicy,
  readLeaveConfirm,
  readPageNotice
} from '../src/renderer/src/jsapi/page'
import { JsapiTrace, traceObservations } from '../src/renderer/src/jsapi/trace'
import { analyzeJsapi } from '../src/shared/jsapi-diagnostics'

const url = (view: string, page?: string) =>
  'https://example.test/?lk_meta=' +
  encodeURIComponent(
    JSON.stringify({
      'view-meta': { slideToClose: view },
      'page-meta': { slideToClose: page }
    })
  )
const options: ExitRequest = {
  platform: 'ios',
  trigger: 'back',
  canGoBack: true,
  view: true,
  page: null,
  tag: null,
  confirmBack: true,
  confirmClose: false
}

it('resolves HTML, URL and first-view settings without losing explicit false or carrying tags to another document', () => {
  const first = navigatePolicy(navigatePolicy(emptyPolicy, 'about:blank'), url('true', 'false'))
  expect(first).toMatchObject({ initialized: true, view: true, page: false })
  const next = navigatePolicy(first, url('false'))
  expect(next).toMatchObject({ view: true, page: null })
  const notice = readPageNotice(
    'updateMeta',
    {
      metas: [
        { name: 'slideToClose', content: 'true' },
        { name: 'slideToClose', content: 'false' }
      ]
    },
    next,
    'ios'
  )!
  expect(notice.details).toMatchObject({ source: 'tag', slide: false })
  const spa = navigatePolicy(notice.policy, url('false', 'true'), true)
  expect(spa).toMatchObject({ view: true, page: true, tag: false })
  expect(readPageNotice('updateMeta', { metas: [] }, spa, 'android')?.details).toMatchObject({
    source: 'page',
    slide: true
  })
  expect(navigatePolicy(spa, 'https://example.test/?lk_meta=%7B')).toMatchObject({
    tag: null,
    page: null,
    view: true
  })
  expect(
    navigatePolicy(navigatePolicy(emptyPolicy, 'https://example.test/'), url('true')).view
  ).toBeNull()
  expect(readPageNotice('updateMeta', { metas: [] }, next, 'pc')?.details).toMatchObject({
    source: 'pc',
    slide: false
  })
})
it.each([
  ['title', '稿', 8],
  ['title', 'é', 16],
  ['title', '📝', 4],
  ['content', '稿', 40],
  ['confirmText', '稿', 4],
  ['cancelText', '稿', 4]
] as const)('weights %s in SDK units for %s', (field, char, length) => {
  const check = (n: number) =>
    readLeaveConfirm({ effect: ['close'], title: 'Leave?', [field]: char.repeat(n) })
  expect(check(length)).not.toBeNull()
  expect(check(length + 1)).toBeNull()
})

it('accepts only known leave effects and bounded labels, keeping no extra fields', () => {
  expect(readLeaveConfirm({ effect: ['close'], title: 'Stay?', private: 'secret' })).toEqual({
    title: 'Stay?',
    content: '',
    cancelText: '',
    confirmText: '',
    close: true,
    back: false
  })
  for (const bad of [
    { effect: [] },
    { effect: ['back', 'exit'] },
    { effect: 'close' },
    { title: '  ' },
    { content: 3 },
    { title: 'x'.repeat(17) },
    { content: 'x'.repeat(81) },
    { confirmText: 'x'.repeat(9) },
    { cancelText: 1 }
  ]) {
    expect(readLeaveConfirm({ effect: ['back'], title: 'confirm', ...bad })).toBeNull()
  }
})
it('page observations cannot install a cached policy or expose SDK arguments in diagnostics', () => {
  const log = new JsapiTrace()
  const payload = {
    navigationBarConfig: { title: 'private' },
    leaveConfirmConfig: { title: 'private' },
    meta: [
      { name: 'slideToClose', content: 'true' },
      { name: 'private', content: 'secret' }
    ]
  }
  for (const [method, input, state] of [
    ['pageshow', { persisted: true, navigationType: 2 }, 'restore'],
    ['pageshow', { persisted: false, navigationType: 1 }, 'reload'],
    ['visibilitychange', { visibilityState: 'hidden' }, 'hidden'],
    ['visibilitychange', { visibilityState: 'visible' }, 'visible']
  ] as const) {
    const notice = readPageNotice(method, { ...input, ...payload }, emptyPolicy, 'ios')!
    expect(notice.policy).toBe(emptyPolicy)
    expect(notice.details).toMatchObject({ state, count: 2, slide: false, source: 'default' })
    log.finish(log.start(method, 'shell'), true, null, { notice: notice.details })
  }
  expect(JSON.stringify(log.read())).not.toMatch(/private|secret/)
  const observed = traceObservations(log.read())
  expect(observed[0]).toEqual({ route: 'page', state: 'ok', current: true, errorCode: null })
  expect(observed[2]).toEqual({
    route: 'page',
    state: 'ok',
    current: true,
    errorCode: null,
    visibility: 'hidden'
  })
  expect(JSON.stringify(observed)).not.toMatch(
    /observedAt|time|count|private|secret|slide|tags|orientation/
  )
  log.finish(log.start('updateMeta', 'shell'), false, 104)
  log.finish(log.start('pagehide', 'mock'), false, 1001)
  expect(analyzeJsapi(traceObservations(log.read()))).toEqual({
    auth: 0,
    failed: 2,
    mocked: 0,
    configIndex: null,
    byFilter: { failed: [4, 5], auth: [], mocked: [], pages: [0, 1, 2, 3, 4], events: [] },
    byCode: { 104: [4], 1001: [5] },
    resumes: [[2, 3]],
    hints: ['page', 'page', 'page', 'page', 'params', 'unsupported']
  })
  log.preserve = true
  log.navigate()
  expect(traceObservations(log.read()).some((row) => row.visibility)).toBe(false)
  for (const [method, params] of [
    ['pageshow', {}],
    ['updateMeta', { metas: [null] }],
    ['visibilitychange', { visibilityState: 'invalid' }]
  ] as const)
    expect(readPageNotice(method, params, emptyPolicy, 'ios')).toBeNull()
})
it('distinguishes a simulator back press from a close, a swipe and PC controls', () => {
  expect(planExit(options)).toEqual({ action: 'close', confirm: true })
  expect(planExit({ ...options, trigger: 'swipe' })).toEqual({ action: 'close', confirm: false })
  expect(planExit({ ...options, platform: 'android', trigger: 'swipe', page: false })).toEqual({
    action: 'back',
    confirm: true
  })
  expect(planExit({ ...options, platform: 'pc', trigger: 'swipe' })).toEqual({
    action: 'ignore',
    confirm: false
  })
  expect(planExit({ ...options, platform: 'pc' })).toEqual({ action: 'back', confirm: true })
  expect(planExit({ ...options, tag: false, canGoBack: false })).toEqual({
    action: 'close',
    confirm: true
  })
  expect(planExit({ ...options, trigger: 'close', tag: false })).toEqual({
    action: 'close',
    confirm: false
  })
})
it('rejects unrelated fields before RPC and falls back on timeout, missing or conflicting plans', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ action: 'close', confirm: false })
    .mockRejectedValueOnce(Error('timeout'))
  await expect(readExitPlan({ ...options, title: 'private' }, { request })).rejects.toThrow(
    'Invalid page exit options'
  )
  expect(request).not.toHaveBeenCalled()
  for (const client of [undefined, { request }, { request }]) {
    expect(await readExitPlan(options, client)).toEqual({
      action: 'close',
      confirm: true,
      source: 'TypeScript'
    })
  }
  expect(request).toHaveBeenCalledWith('jsapi.exit_plan', options)
})
if (process.env.LARTO_TEST_SIDECAR) {
  it('Rust and TypeScript agree for every supported trigger, history, effect and slide policy', async () => {
    const client = new RustSidecarClient({ executablePath: process.env.LARTO_TEST_SIDECAR })
    const flags = [true, false, null]
    const variants: ExitRequest[] = []
    for (const platform of ['ios', 'android', 'pc'] as const)
      for (const trigger of ['swipe', 'back', 'close'] as const)
        for (const canGoBack of [true, false])
          for (const tag of flags)
            for (const page of flags)
              for (const view of flags)
                for (const confirmBack of [true, false])
                  for (const confirmClose of [true, false])
                    variants.push({
                      platform,
                      trigger,
                      canGoBack,
                      tag,
                      page,
                      view,
                      confirmBack,
                      confirmClose
                    })
    expect(variants).toHaveLength(1944)
    try {
      for (let i = 0; i < variants.length; i += 24) {
        const cases = variants.slice(i, i + 24)
        const actual = await Promise.all(cases.map((input) => readExitPlan(input, client)))
        expect(actual).toEqual(cases.map((input) => ({ ...planExit(input), source: 'Rust' })))
      }
    } finally {
      await client.close()
    }
  }, 15000)
}
