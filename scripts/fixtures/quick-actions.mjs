import assert from 'node:assert/strict'
import { verifyGuestRoutes } from './guest-routes.mjs'

export async function verifyQuickActions({ win, guest, shell, page, click, until, dismiss }) {
  const selected = (id) =>
    until(
      () =>
        shell(`document.activeElement.matches('.quickField input') &&
      document.activeElement.getAttribute('aria-activedescendant') === 'quick-${id}'`),
      'quick action ' + id
    )
  const open = () => shell("!!document.querySelector('.quickPanel')")
  const input = (selector, value) =>
    shell(`(()=>{
    const field = document.querySelector('${selector}')
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)})
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  const query = (value) => input('.quickField input', value)
  const key = (key, isComposing = false) =>
    shell(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{
      bubbles:true, cancelable:true, key:${JSON.stringify(key)}, isComposing:${isComposing}
    }))`)
  const shortcut = (contents, patch = {}) => {
    let handled = false
    contents.emit(
      'before-input-event',
      {
        preventDefault: () => {
          handled = true
        }
      },
      {
        type: 'keyDown',
        code: 'KeyK',
        shift: true,
        meta: process.platform === 'darwin',
        control: process.platform !== 'darwin',
        ...patch
      }
    )
    return handled
  }
  const closed = () => until(async () => !(await open()), 'close quick actions')
  const native = () =>
    win.contentView.children.find((v) => v.webContents?.getURL().startsWith('devtools:'))
  const initialSize = win.getContentSize()
  const before = await shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
  for (const patch of [
    { shift: false },
    { alt: true },
    { isComposing: true },
    { isAutoRepeat: true },
    { type: 'keyUp' }
  ])
    assert.equal(shortcut(guest, patch), false)
  await input('.urlbox input', 'http://draft.test/unfinished')
  assert.ok(shortcut(win.webContents))
  await selected('jsapi')
  await key('ArrowDown')
  await selected('network')
  await key('Enter', true)
  await key('Escape', true)
  await selected('network')
  await query('no-such-action')
  await until(() => shell("!!document.querySelector('.quickEmpty')"), 'empty results')
  await key('Enter')
  assert.ok(await open())
  await query('iPhone 14 Plus')
  await selected('iphone-13-pro-max')
  assert.equal(await shell("document.querySelectorAll('#quick-list [role=option]').length"), 1)
  await key('Escape')
  await closed()
  await until(
    () =>
      shell(
        "document.activeElement.matches('.urlbox input') && document.activeElement.value==='http://draft.test/unfinished'"
      ),
    'restore address draft'
  )
  await key('Escape')

  assert.ok(shortcut(guest))
  await selected('jsapi')
  await click('#quick-devices')
  await until(
    () => shell("document.querySelectorAll('#quick-list [role=option]').length===28"),
    'quick devices'
  )
  await key('Backspace')
  await selected('jsapi')
  await verifyGuestRoutes(page, before)
  await query('Mock')
  await selected('mocks')
  await key('Enter')
  await until(() => shell("document.activeElement.id==='add-mock-rule'"), 'focus Mock rules')
  assert.ok(shortcut(guest))
  assert.ok(
    await shell("!!document.querySelector('.settings') && !document.querySelector('.quickPanel')")
  )
  await dismiss()
  await until(() => shell("!document.querySelector('.modal')"), 'leave settings')
  assert.deepEqual(await shell("window.larto.invoke('settings:get').then(s=>s.mockRules)"), before)
  await click('.quickTrigger')
  await selected('jsapi')
  await query('鉴权')
  await selected('jsapi')
  await key('Enter')
  await until(
    () =>
      shell(`document.querySelector('#tab-jsapi')?.getAttribute('aria-selected')==='true' &&
        !!document.querySelector('.tracePanel')?.getClientRects().length`),
    'show JSAPI from the collapsed debugger'
  )
  assert.equal(native(), undefined, 'opening JSAPI alone must not start DevTools')
  await click('#tab-devtools')
  await until(() => native()?.getVisible(), 'open DevTools on first selection')
  assert.equal(shortcut(native().webContents), false)
  await shell("window.larto.invoke('settings:set',{showDevTools:false})")
  await until(
    () => !native() && shell("!document.querySelector('#tab-devtools')"),
    'close debugger'
  )
  win.setContentSize(...initialSize)
  console.log('quick-actions-verified')
}
