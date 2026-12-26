import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { once } from 'node:events'

export async function verifyCompass({ guest, shell, page, until, click, invoke, set }) {
  const listen = () =>
    page(`window.eventsForCompass=[]
 window.ttJSBridge={
   invokeHandler(id,r){eventsForCompass.push([id,r.errMsg])},
   subscribeHandler(name,r){eventsForCompass.push([name,r])}
 }
 void 0`)
  const events = () => page('eventsForCompass')
  const last = (degree) =>
    until(
      () => page(`eventsForCompass.at(-1)?.[1]?.direction===${degree}`),
      'compass heading ' + degree
    )
  const menu = '.systemPanel .deviceMetrics'
  const toggle = '.systemPanel .compassHeader input'
  const aim = (degrees) =>
    shell(`(()=>{
 const el=document.querySelector('.systemPanel .compassValue input')
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'${degrees}')
 el.dispatchEvent(new Event('input',{bubbles:true}))
 })()`)
  const mock = (method) =>
    page(`new Promise(r=>WebViewJavascriptBridge.callHandler('$syncMockList',{
   mockList:${method ? JSON.stringify([{ apiName: method, response: { status: 'success', data: [{ json: { local: true } }] } }]) : '[]'}
 },r))`)
  await listen()
  await page("WebViewJavascriptBridge.invoke({method:'startCompass',args:{callbackId:0}});void 0")
  await until(() => page('eventsForCompass.length>0'), 'implicit start reply')
  await click(menu)
  await until(
    () =>
      shell("!!document.querySelector('.systemPanel .compassHeader input:not(:checked):enabled')"),
    'compass starts disabled'
  )
  await sleep(245)
  assert.deepEqual(await events(), [[0, 'startCompass:ok']])
  await click(toggle)
  await until(
    () => shell("!!document.querySelector('.systemPanel .compassControl[data-state=active]')"),
    'existing subscription active'
  )
  await aim(359.9)
  await last(359.9)
  await shell(`document.querySelector('.systemPanel .compassDial').dispatchEvent(
    new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true,cancelable:true})
  )`)
  await last(0)
  assert.equal(await shell("document.querySelector('.systemPanel .compassValue input').value"), '0')
  await aim(354.5)
  await last(354.5)
  const turnStart = (await events()).length
  await click('.systemPanel .compassModes button:nth-child(2)')
  // A moving heading lasts only 200 ms. Read past north and check the first
  // transition in order even when several events arrived between polls.
  const turn = await until(async () => {
    const samples = (await events()).slice(turnStart)
    const moved = samples.findIndex(([, data]) => data.direction !== 354.5)
    if (moved < 0 || samples.length < moved + 2) return
    return samples.slice(0, moved + 2)
  }, 'compass rotation across north')
  assert.deepEqual(turn.slice(-3), [
    ['onCompassChange', { direction: 354.5 }],
    ['onCompassChange', { direction: 0.5 }],
    ['onCompassChange', { direction: 6.5 }]
  ])
  await click(menu)
  await click('.toggleBackground:enabled')
  await until(() => shell("!!document.querySelector('.guestBackground')"), 'hidden compass')
  await click(menu)
  await until(
    () => shell("!!document.querySelector('.systemPanel .compassControl[data-state=paused]')"),
    'paused compass'
  )
  const paused = await events()
  await aim(181)
  await aim(42.3)
  await sleep(255)
  assert.deepEqual(await events(), paused)
  await click(menu)
  await click('.guestBackground button')
  await last(42.3)
  assert.deepEqual((await events())[paused.length], ['onCompassChange', { direction: 42.3 }])
  await mock('stopCompass')
  assert.equal((await invoke('stopCompass')).local, true)
  await mock()
  await page("history.replaceState({},'', '#same-compass');void 0")
  const length = (await events()).length
  await until(() => page('eventsForCompass.length>' + length), 'same-document compass')
  assert.deepEqual(await invoke('stopCompass'), { errMsg: 'stopCompass:ok' })
  await mock('startCompass')
  assert.equal((await invoke('startCompass')).local, true)
  await mock()
  const stopped = await events()
  await sleep(260)
  assert.deepEqual(await events(), stopped)
  await invoke('startCompass')
  await until(() => page('eventsForCompass.length>' + stopped.length), 'restarted compass')
  await set({ guestDebugIdentity: true })
  await set({ guestDebugIdentity: false })
  const oldIdentity = await events()
  await sleep(260)
  assert.deepEqual(await events(), oldIdentity)
  await invoke('startCompass')
  const loaded = once(guest, 'did-finish-load')
  guest.reload()
  await loaded
  await listen()
  guest.send('larto:jsapi', {
    kind: 'compass',
    documentId: 'stale',
    name: 'onCompassChange',
    data: { direction: 123 }
  })
  await sleep(260)
  assert.deepEqual(await events(), [])
  await click(menu)
  await click(toggle)
  await click(menu)
  await page('delete window.ttJSBridge;void 0')
  console.log('compass-verified')
}
