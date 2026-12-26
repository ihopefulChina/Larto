import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'

export async function verifyAccelerometer({ guest, shell, page, until, click, set }) {
  const menu = '.systemPanel .deviceMetrics'
  const control = '.systemPanel .accelControl'
  const listen = () =>
    page(`window.motionLog=[]
 window.ttJSBridge={
   invokeHandler(id,result){motionLog.push([id,result.errMsg])},
   subscribeHandler(name,result){motionLog.push([name,result])}
 }
 window.addEventListener('onAccelerometerChange',()=>motionLog.push(['unexpected DOM event']))
 void 0`)
  const events = () => page('motionLog')
  const invoke = (name, params = {}) =>
    page(
      `new Promise(resolve=>WebViewJavascriptBridge.callHandler(${JSON.stringify(name)},${JSON.stringify(params)},resolve))`
    )
  const change = (enable) => invoke('enableAccelerometer', { enable })
  const rule = (enable) =>
    invoke('$syncMockList', {
      mockList:
        enable === undefined
          ? []
          : [
              {
                apiName: 'enableAccelerometer',
                paramRules: [{ name: 'enable', regExp: '^' + enable + '$' }],
                response: { status: 'success', data: [{ json: { local: true } }] }
              }
            ]
    })
  const waitState = (state) =>
    until(
      () => shell(`!!document.querySelector('${control}[data-state=${state}]')`),
      'acceleration ' + state
    )
  const quiet = async () => {
    const previous = await events()
    await sleep(225)
    assert.deepEqual(await events(), previous)
  }
  await listen()
  await page(
    "WebViewJavascriptBridge.invoke({method:'enableAccelerometer',args:{enable:true,callbackId:0}});void 0"
  )
  await until(() => page('motionLog.length'), 'accelerometer start reply')
  await click(menu)
  await waitState('idle')
  assert.ok(await shell(`!!document.querySelector('${control} input:not(:checked):enabled')`))
  await quiet()
  assert.deepEqual(await events(), [[0, 'enableAccelerometer:ok']])
  await click(control + ' input[type=checkbox]')
  await waitState('active')
  await until(() => page('motionLog.length>=2'), 'accelerometer implicit subscription')
  assert.deepEqual((await events())[1], ['onAccelerometerChange', { x: 0, y: 0, z: -1 }])
  assert.equal((await change('false')).errorCode, 104)
  await click(control + ' [data-motion=upright]')
  await until(() => page('motionLog.at(-1)[1].y===-1'), 'upright')
  await shell(`(()=>{
   const el=document.querySelector('${control} .accelAxis[data-axis=x] input')
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'0.36')
   el.dispatchEvent(new Event('input',{bubbles:true}))
 })()`)
  await until(() => page('motionLog.at(-1)[1].x===0.36'), 'manual X')
  await click(control + ' [data-motion=tilt]')
  await until(() => page('motionLog.some(([,v])=>v.x>0.5 && v.z<0)'), 'roll')
  await click(control + ' [data-motion=flat]')
  await click(control + ' [data-motion=shake]')
  await until(() => page('motionLog.some(([,v])=>v.x===1.8)'), 'shake pulse')
  await click(menu)
  await click('.toggleBackground:enabled')
  await until(() => shell("!!document.querySelector('.guestBackground')"), 'accelerometer hidden')
  await click(menu)
  await waitState('paused')
  await quiet()
  await click(control + ' [data-motion=upright]')
  const paused = (await events()).length
  await click(menu)
  await click('.guestBackground button')
  await until(() => page('motionLog.length>' + paused), 'visible again')
  assert.deepEqual((await events())[paused], ['onAccelerometerChange', { x: 0, y: -1, z: 0 }])
  await rule(false)
  assert.equal((await change(false)).local, true)
  const resumed = (await events()).length
  await page("history.replaceState({},'', '#motion');void 0")
  await until(() => page('motionLog.length>' + resumed), 'mock stop and hash do not stop updates')
  await rule(true)
  assert.equal((await change(false)).errMsg, 'enableAccelerometer:ok')
  assert.equal((await change(true)).local, true)
  await quiet()
  await rule()
  const count = (await events()).length
  assert.equal((await invoke('startAccelerometer')).errMsg, 'startAccelerometer:ok')
  await until(() => page('motionLog.length>' + count), 'direct start')
  assert.equal((await invoke('stopAccelerometer')).errMsg, 'stopAccelerometer:ok')
  await quiet()
  assert.ok((await events()).slice(1).every(([event]) => event === 'onAccelerometerChange'))
  await change(true)
  await set({ guestDebugIdentity: true })
  await set({ guestDebugIdentity: false })
  await quiet()
  await change(true)
  const loaded = once(guest, 'did-finish-load')
  guest.reload()
  await loaded
  await listen()
  guest.send('larto:jsapi', {
    kind: 'accelerometer',
    documentId: 'old-document',
    name: 'onAccelerometerChange',
    data: { x: 0, y: 1, z: 0 }
  })
  await quiet()
  assert.deepEqual(await events(), [])
  await click(menu)
  await waitState('idle')
  await click(control + ' input[type=checkbox]')
  await click(menu)
  await page('delete window.ttJSBridge;void 0')
  console.log('accelerometer-verified')
}
