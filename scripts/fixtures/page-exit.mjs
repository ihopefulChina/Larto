import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

// Real emulator touch input is in the parent window's coordinates while the
// website sees unscaled CSS pixels. Never rely on a fixed simulator position.
export async function verifyPageExit({ guest, shell, page, until }) {
  const invoke = (name, args = {}) =>
    page(
      `new Promise(r=>WebViewJavascriptBridge.callHandler(${JSON.stringify(name)},${JSON.stringify(args)},r))`
    )
  const click = async (selector) => {
    await until(() => shell(`!!document.querySelector('${selector}')`), selector)
    await shell(`document.querySelector('${selector}').click()`)
  }
  const hash = async (name) =>
    until(() => shell(`address.value.endsWith('#${name}')`), 'history at ' + name)
  const go = async (name) => {
    await guest.executeJavaScript(`history.pushState({},'', '#${name}')`, true)
    await hash(name)
  }
  const back = '.navigator .left button:first-child'
  const close = '.navigator .left button:nth-child(2)'
  const enable = {
    effect: ['back', 'close'],
    title: 'Leave?',
    content: 'Unsaved changes',
    cancelText: 'Stay',
    confirmText: 'Leave'
  }
  const shown = () => shell("!!document.querySelector('.dlg')")
  await go('start')
  await go('editing')
  await page(
    `window.cancelCount=0;document.addEventListener('onLeaveConfirmCancel',()=>window.cancelCount++)`
  )
  assert.equal((await invoke('enableLeaveConfirm', enable)).errMsg, 'enableLeaveConfirm:ok')
  assert.equal(
    (await invoke('enableLeaveConfirm', { ...enable, title: '要放弃这份草稿吗？' })).errorCode,
    1000001
  )
  assert.equal(
    (await invoke('enableLeaveConfirm', { ...enable, effect: ['invalid'] })).errorCode,
    1000001
  )
  await click(back)
  await click(back)
  await until(shown, 'back guard')
  assert.deepEqual(
    await shell("[...document.querySelectorAll('.dlg button')].map(b=>b.textContent)"),
    ['Stay', 'Leave']
  )
  await click('.dlg button')
  await until(() => page('window.cancelCount===1'), 'single cancellation')
  await hash('editing')
  await click(close)
  await until(shown, 'close guard')
  await go('next')
  await until(async () => !(await shown()), 'same-document navigation dismissed the old prompt')
  await click(close)
  await until(shown, 'close guard preserved on the same document')
  await invoke('disableLeaveConfirm')
  await until(async () => !(await shown()), 'disabled confirmation dismissed')
  assert.equal(await page('window.cancelCount'), 1)
  await invoke('enableLeaveConfirm', enable)
  await click(back)
  await click('.dlg button:last-child')
  await hash('editing')
  await invoke('disableLeaveConfirm')
  await go('swipe')
  const rect = await shell("document.querySelector('webview').getBoundingClientRect().toJSON()")
  const scale = rect.width / (await page('innerWidth'))
  const swipe = async (origin) => {
    const send = (type, x) =>
      guest.debugger.sendCommand('Input.dispatchTouchEvent', {
        type,
        touchPoints:
          type === 'touchEnd'
            ? []
            : [{ x: Math.round(rect.x + x * scale), y: Math.round(rect.y + 250 * scale), id: 3 }]
      })
    await send('touchStart', origin)
    for (const offset of [35, 80, 125]) {
      await send('touchMove', origin + offset)
      await sleep(24)
    }
    await send('touchEnd', origin + 125)
  }
  await page(
    `window.swipes=[];window.addEventListener('touchstart',e=>swipes.push(e.touches[0].clientX))`
  )
  await swipe(95)
  await until(() => page('swipes.length===1'), 'middle gesture')
  await sleep(120)
  assert.equal(await page('location.hash'), '#swipe')
  await swipe(6)
  await hash('editing')
  assert.ok(await page('swipes[1]>=0&&swipes[1]<=16'))
  const lk = encodeURIComponent(JSON.stringify({ 'page-meta': { slideToClose: 'true' } }))
  await guest.executeJavaScript(`history.pushState({},'', '?lk_meta=${lk}#slide')`, true)
  await hash('slide')
  const tag = (value) => ({ metas: [{ name: 'slideToClose', content: value, 'lk-config': '' }] })
  await invoke('updateMeta', tag('false'))
  await invoke('visibilitychange', {
    visibilityState: 'visible',
    meta: tag('true').metas,
    leaveConfirmConfig: enable
  })
  await click(back)
  await hash('editing')
  await go('mock')
  await invoke('$syncMockList', {
    mockList: [
      { apiName: 'updateMeta', response: { status: 'fail', data: [{ json: { errorCode: 987 } }] } }
    ]
  })
  assert.equal((await invoke('updateMeta', tag('true'))).errorCode, 987)
  await invoke('$syncMockList', { mockList: [] })
  await click(back)
  await hash('editing')
  await go('close')
  await invoke('updateMeta', tag('true'))
  await click('[data-history=back]')
  await hash('editing')
  await click('[data-history=forward]')
  await hash('close')
  await swipe(7)
  await until(
    () => shell("!!document.querySelector('.closedPage')"),
    'edge closes instead of going back'
  )
  assert.equal(await page('location.hash'), '#close')
  const reloaded = new Promise((resolve) => guest.once('did-finish-load', () => resolve()))
  await click('.closedPage button')
  await reloaded
  await until(() => page("typeof network==='function'"), 'fresh document')
  await go('fresh')
  await click(back)
  await hash('close')
  assert.equal(await shell("!!document.querySelector('.closedPage')"), false)
  console.log('page-exit-verified')
}
