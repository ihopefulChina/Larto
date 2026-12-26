import assert from 'node:assert/strict'
import { once } from 'node:events'

const listeners = `
  window.trackingEvents=[]
  window.ttJSBridge={
    invokeHandler(id,result){trackingEvents.push([id,result.errMsg])},
    subscribeHandler(name,result){trackingEvents.push([name,result])}
  }
  void 0`

export async function verifyLocationUpdates({
  guest,
  shell,
  page,
  until,
  click,
  invoke,
  set,
  dismiss
}) {
  const point = { latitude: 12, longitude: -36, accuracy: 0 }
  const move = (latitude) => set({ mockLocation: { ...point, latitude } })
  const listen = () => page(listeners)
  const count = async (n) => until(() => page('trackingEvents.length>=' + n), 'tracking event ' + n)
  const events = () => page('trackingEvents')
  const rule = (method) =>
    page(`new Promise(r=>WebViewJavascriptBridge.callHandler('$syncMockList',{
    mockList:${method ? JSON.stringify([{ apiName: method, response: { status: 'success', data: [{ json: { local: true } }] } }]) : '[]'}
  },r))`)
  const start = () => invoke('startLocationUpdate')
  const stop = () => invoke('stopLocationUpdate')
  const hidden = () => shell("!!document.querySelector('.guestBackground')")

  await listen()
  await move(11)
  assert.deepEqual(await start(), { errMsg: 'startLocationUpdate:ok' })
  await shell(
    "[...document.querySelectorAll('button')].find(b=>b.textContent==='Settings').click()"
  )
  await click('#settings-tab-debug')
  await click('#set-location-updates')
  await click('.locationFooter .primary')
  await until(() => shell("!document.querySelector('.locationFooter .primary')"), 'applied updates')
  await dismiss()
  await rule('startLocationUpdate')
  assert.equal((await start()).local, true)
  await rule()
  await move(12)
  assert.deepEqual(await events(), [])
  await page(
    "WebViewJavascriptBridge.invoke({method:'startLocationUpdate',args:{callbackId:0}});void 0"
  )
  await count(2)
  const [[id, result], [name, fix]] = await events()
  assert.deepEqual([id, result, name], [0, 'startLocationUpdate:ok', 'onLocationChange'])
  assert.ok(Number.isSafeInteger(fix.timestamp))
  assert.deepEqual(fix, {
    ...point,
    horizontalAccuracy: 0,
    verticalAccuracy: 0,
    timestamp: fix.timestamp,
    type: 'wgs84'
  })
  await page(
    "LkWebViewJavascriptBridge.callHandler('startLocationUpdate',{callbackId:'again'});void 0"
  )
  await count(3)
  await click('.toggleBackground:enabled')
  await until(hidden, 'paused location')
  await move(20)
  await move(30)
  assert.equal((await events()).length, 3)
  await click('.guestBackground button')
  await count(4)
  assert.deepEqual((await events())[2], ['again', 'startLocationUpdate:ok'])
  assert.equal((await events())[3][1].latitude, 30)
  await rule('stopLocationUpdate')
  assert.equal((await stop()).local, true)
  await rule()
  await page("history.replaceState({},'', '#same-location');void 0")
  await move(40)
  await count(5)
  assert.equal((await events())[4][1].latitude, 40)
  await page("__LarkPCSDK__.bridge.invoke('stopLocationUpdate',{callbackId:'stop'});void 0")
  await count(6)
  assert.deepEqual((await events())[5], ['stop', 'stopLocationUpdate:ok'])
  await move(50)
  await start()
  await count(7)
  await set({ mockLocation: null })
  await count(8)
  assert.deepEqual((await events())[7], [
    'onLocationChangeError',
    { errno: 1700004, errString: 'Unable to access location' }
  ])
  assert.equal((await start()).errno, 1700004)
  await move(60)
  await start()
  await count(9)
  // A combined settings transaction must not publish the next identity's fix.
  await set({ guestDebugIdentity: true, mockLocation: { ...point, latitude: 65 } })
  await set({ guestDebugIdentity: false })
  await move(70)
  await start()
  await count(10)
  assert.deepEqual(
    (await events()).slice(8).map(([, p]) => p.latitude),
    [60, 70]
  )

  const done = once(guest, 'did-finish-load')
  guest.reload()
  await done
  await listen()
  guest.send('larto:jsapi', {
    kind: 'location',
    documentId: 'stale',
    name: 'onLocationChange',
    data: point
  })
  await move(80)
  await start()
  await count(1)
  await set({ simulateLocationUpdates: false })
  await move(81)
  await stop()
  assert.deepEqual(
    (await events()).map(([, p]) => p.latitude),
    [80]
  )
  await page('delete window.ttJSBridge;void 0')
  await set({ mockLocation: null })
  console.log('location-updates-verified')
}
