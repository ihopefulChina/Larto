import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'

export async function verifyPageVisibility({ win, guest, shell, page, until }) {
  const original = guest.getURL()
  const ready = () => shell("!!document.querySelector('.toggleBackground:enabled')")
  const hidden = () => shell("!!document.querySelector('.guestBackground')")
  const click = (selector) => shell(`document.querySelector('${selector}').click()`)
  await until(ready, 'simulator visibility control')
  assert.equal(
    await shell(`window.larto.invoke('guest:visibility',${guest.id},'other-document',true)`),
    false
  )
  const hostVisibility = await shell('document.visibilityState')
  const origin = await page(`
    window.transitions=[]
    window.pageClicks=0
    window.draft=document.createElement('input')
    draft.value='draft'
    document.body.append(draft)
    draft.focus()
    window.addEventListener('click',()=>pageClicks++)
    document.addEventListener('visibilitychange',()=>{
      transitions.push([document.visibilityState,document.hidden])
      void callBridge('visibilitychange',{visibilityState:document.visibilityState})
    })
    performance.timeOrigin
  `)
  await click('.toggleBackground')
  await until(hidden, 'background confirmed from isolated preload')
  assert.deepEqual(await page('transitions'), [['hidden', true]])
  assert.equal(await shell('document.visibilityState'), hostVisibility)
  assert.ok(await shell("document.querySelector('.simulatorContent').inert"))
  // Try a real click over the guest, away from the restore button.
  const pos = await until(
    () =>
      shell(`(()=>{
    const rect=document.querySelector('webview').getBoundingClientRect()
    const x=Math.round(rect.left+30), y=Math.round(rect.top+30)
    return document.elementFromPoint(x,y)?.matches('.guestBackground')?{x,y}:null
  })()`),
    'click shield over webview'
  )
  for (const type of ['mouseDown', 'mouseUp'])
    win.webContents.sendInputEvent({ type, ...pos, button: 'left', clickCount: 1 })
  await page("history.replaceState({},'', '#still-hidden');void 0")
  await until(() => shell("address.value.endsWith('#still-hidden')"), 'same document navigation')
  assert.ok(await hidden())
  assert.deepEqual(await page('[pageClicks,document.hidden]'), [0, true])
  await page(`
    window.answers=[]
    WebViewJavascriptBridge.callHandler('showPrompt',{title:'Draft'},r=>answers.push(r))
    void 0
  `)
  await until(() => shell("!!document.querySelector('.dlg input')"), 'background prompt')
  assert.ok(await shell("!document.activeElement.closest('.simulatorContent')"))
  await click('.guestBackground button')
  await until(async () => !(await hidden()) && (await ready()), 'return to foreground')
  await shell(`{
    const input=document.querySelector('.dlg input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'abc')
    input.dispatchEvent(new Event('input',{bubbles:true}))
  }`)
  await click('.toggleBackground')
  await until(hidden, 'second hide')
  assert.deepEqual(await page('answers'), [])
  await click('.toggleBackground')
  await until(async () => !(await hidden()) && (await ready()), 'foreground via toolbar')
  assert.equal(await shell("document.querySelector('.dlg input').value"), 'abc')
  await click('.dlg button:last-child')
  await until(() => page('answers.length===1'), 'one prompt result')
  await sleep(80)
  assert.deepEqual(
    await page('[answers.map(x=>x.inputValue),draft.value,performance.timeOrigin,transitions]'),
    [
      ['abc'],
      'draft',
      origin,
      [
        ['hidden', true],
        ['visible', false],
        ['hidden', true],
        ['visible', false]
      ]
    ]
  )
  await click('.toggleBackground')
  await until(hidden, 'background before full reload')
  const reloaded = once(guest, 'did-finish-load')
  guest.reload()
  await reloaded
  await until(async () => !(await hidden()) && (await ready()), 'full document restores visibility')
  assert.deepEqual(await page('[document.hidden,typeof transitions]'), [false, 'undefined'])
  await page(`history.replaceState({},'',${JSON.stringify(original)});void 0`)
  console.log('page-visibility-verified')
}
