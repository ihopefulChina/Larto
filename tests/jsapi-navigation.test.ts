import { expect, it } from 'vitest'
import { jsapiLogEntry } from '../src/shared/jsapi'
import {
  DEFAULT_NAV,
  nextNavigationBar,
  navigationPatch
} from '../src/renderer/src/jsapi/navigation'

it('routes SDK buttons to click subscriptions and preserves untouched sides', () => {
  const item = { id: 'left_one', text: 'Menu' }
  expect(navigationPatch({ left: { items: [item] } })).toEqual({
    left: [{ ...item, control: true }]
  })
  expect(navigationPatch({ right: { items: [item] }, title: 'Test' })).toEqual({
    right: [{ ...item, control: true }],
    title: 'Test'
  })
  expect(navigationPatch({ title: 'Updated' })).toEqual({ title: 'Updated' })
  expect(navigationPatch({ right: { items: [] } })).toEqual({ right: [] })
})

it('retains flat items, menu and visibility controls from the internal bridge', () => {
  const items = [{ text: 'Back', control: false }]
  expect(navigationPatch({ items })).toEqual({ right: items })
  expect(navigationPatch({ left: items, right: items, showRight: false, menu: items })).toEqual({
    left: items,
    right: [],
    menu: items
  })
  expect(navigationPatch({ left: false })).toEqual({ left: [], showBack: false })
})

it('distinguishes a hidden side from restored defaults and an empty SDK list', () => {
  expect(navigationPatch({ showRight: false })).toEqual({ right: [] })
  expect(navigationPatch({ showLeft: false })).toEqual({ left: [], showBack: false })
  expect(navigationPatch({ showLeft: true, showRight: true })).toEqual({
    left: null,
    right: null,
    showBack: true
  })
  expect(navigationPatch({ left: { items: [] } })).toEqual({ left: [], showBack: true })
  expect(navigationPatch({ left: [] })).toEqual({ left: [], showBack: false })
  const current = {
    title: 'Current',
    left: [{ id: 'a', text: 'Keep' }],
    right: [],
    showBack: false,
    showClose: true,
    menu: null
  }
  expect(navigationPatch({ showLeft: true, showRight: true }, current)).toEqual({ right: null })
})

it('rejects invalid navigation payloads without partially applying the title or buttons', () => {
  expect(navigationPatch({ menu: [null] })).toBeNull()
  const icon = { id: 'only', imageBase64: 'data:image/png;base64,eA==' }
  expect(navigationPatch({ menu: [icon] })).toEqual({ menu: [icon] })
  for (const imageBase64 of [
    'data:image/svg+xml;base64,eA==',
    'https://example.test/icon.png',
    'data:image/png;base64,'
  ]) {
    expect(navigationPatch({ menu: [{ ...icon, imageBase64 }] })).toBeNull()
  }
  expect(navigationPatch({ menu: [{ text: { unexpected: true } }] })).toBeNull()
  for (const items of [
    null,
    {},
    [null],
    [{ text: {} }],
    [{ imageBase64: 1 }],
    [{ imageBase64: 'a'.repeat(10241) }],
    [{}, {}, {}]
  ]) {
    expect(navigationPatch({ title: 'Ignored', left: [], right: { items } })).toBeNull()
  }
})

const pair = [
  { id: 'a', text: 'Read' },
  { id: 'b', text: 'Edit' }
]

it('orders only the SDK right pair, keeping its original event indices and both input arrays intact', () => {
  for (const platform of ['ios', 'android', 'pc'] as const) {
    for (const iosRightItemsFlipped of [undefined, false, true]) {
      const sides = { left: { items: pair }, right: { items: pair }, iosRightItemsFlipped }
      const bar = navigationPatch(sides, DEFAULT_NAV, platform)
      expect(bar?.left?.map((b) => b.id)).toEqual(['a', 'b'])
      expect(bar?.right?.map((b) => [b.id, b.sourceIndex])).toEqual(
        platform === 'ios' && !iosRightItemsFlipped
          ? [
              ['b', 1],
              ['a', 0]
            ]
          : [
              ['a', 0],
              ['b', 1]
            ]
      )
      expect(pair.map((b) => b.id)).toEqual(['a', 'b'])
      expect(navigationPatch({ right: pair }, DEFAULT_NAV, platform)).toEqual({ right: pair })
    }
    expect(navigationPatch({ left: { items: [] } }, DEFAULT_NAV, platform)?.showBack).toBe(
      platform === 'ios'
    )
  }
})

it('carries only explicitly retained button sides on a same-origin document commit', () => {
  const from = 'https://site.example/form'
  const next = 'https://SITE.example:443/result#top'
  const bar = {
    ...DEFAULT_NAV,
    title: 'old',
    menu: pair,
    ...navigationPatch({ autoResetNavigationBar: false, right: { items: pair }, left: false })
  }
  const retained = nextNavigationBar(bar, from, next)
  expect(retained).toEqual({
    ...DEFAULT_NAV,
    autoResetNavigationBar: false,
    showBack: false,
    left: [],
    right: bar.right
  })
  expect(nextNavigationBar(retained, next, from)).toEqual(retained)
  expect(nextNavigationBar({ ...bar, autoResetNavigationBar: true }, from, next)).toBe(DEFAULT_NAV)
  expect(nextNavigationBar({ ...DEFAULT_NAV, right: pair }, from, next)).toBe(DEFAULT_NAV)
  for (const dest of [
    undefined,
    'https://else.example/',
    'https://site.example:3000/',
    'http://site.example/',
    'blob:https://site.example/a',
    'file:///page',
    'broken'
  ]) {
    expect(nextNavigationBar(bar, from, dest)).toBe(DEFAULT_NAV)
  }
  expect(nextNavigationBar(bar, 'data:text/plain,1', 'data:text/plain,2')).toBe(DEFAULT_NAV)
})

it('validates nested buttons and both flags before applying any part of a patch', () => {
  for (const item of [
    {},
    { id: 'x' },
    { id: 'x', text: 'Example', sourceIndex: 1 },
    { id: 'x', text: 'Example', imageLabel: 'unexpected' },
    { text: 'Empty id' },
    { id: 'x', text: '  ' },
    { id: ' ', text: 'Button' },
    { id: 'a', imageBase64: 'data:image/svg+xml;base64,eA==' },
    { id: 'a', imageBase64: 'data:image/png;base64,' },
    { id: 'a', imageBase64: 'a'.repeat(10241) }
  ]) {
    expect(
      navigationPatch({ title: 'Ignored', left: { items: pair }, right: { items: [item] } })
    ).toBeNull()
  }
  for (const key of ['iosRightItemsFlipped', 'autoResetNavigationBar'])
    for (const value of [0, 'false', null]) {
      expect(navigationPatch({ right: { items: pair }, [key]: value })).toBeNull()
    }
})

it('supports raw and prefixed images, keeping a desktop image label without duplicating it', () => {
  for (const imageBase64 of [
    'a'.repeat(10240),
    'data:image/png;base64,eA==',
    'data:image/jpg;base64,eA==',
    'data:image/x-icon;base64,eA=='
  ]) {
    const item = { id: 'button', text: 'Next', imageBase64 }
    const input = { left: { items: [item] } }
    expect(navigationPatch(input, DEFAULT_NAV, 'ios')?.left).toEqual([{ ...item, control: true }])
    expect(navigationPatch(input, DEFAULT_NAV, 'pc')?.left).toEqual([
      { id: 'button', imageLabel: 'Next', imageBase64, control: true }
    ])
  }
})

it('omits page and button content from navigation logs', () => {
  for (const method of [
    'setNavigationBar',
    'setNavigationInfo',
    'biz.navigation.setLeft',
    'biz.navigation.setRight',
    'biz.navigation.setMenu',
    'biz.navigation.setTitle'
  ]) {
    expect(
      jsapiLogEntry({
        ts: 0,
        method,
        ok: true,
        params: { title: 'private', right: { items: pair } },
        result: { errMsg: 'private' },
        handler: 'shell'
      })
    ).toMatchObject({ params: {}, result: {} })
  }
})
