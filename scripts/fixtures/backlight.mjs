import assert from 'node:assert/strict'
import { once } from 'node:events'

export async function verifyBacklight({ win, guest, shell, page, until }) {
  const click = async (selector) => {
    await until(() => shell(`!!document.querySelector('${selector}')`), selector)
    await shell(`document.querySelector('${selector}').click()`)
  }
  const call = (method, args = {}) =>
    page(
      `new Promise(r=>WebViewJavascriptBridge.callHandler('${method}',${JSON.stringify(args)},r))`
    )
  const read = async () => (await call('getScreenBrightness')).value
  const write = (value) => call('setScreenBrightness', { value })
  const menu = '.systemPanel>button'
  const toggle = '.systemPanel .backlightHeader input'
  const idle = '.systemPanel .backlightIdle button:enabled'
  const current = async () =>
    shell("document.querySelector('.systemPanel [data-idle]')?.dataset.idle")
  const setting = (flag) =>
    shell(`window.larto.invoke('settings:set',{guestDebugIdentity:${flag}})`)
  const brightness = async () => {
    // The guest draws an empty white test page. Contrast the composited
    // simulator region with the actual guest pixels, independent of DPR.
    const rect = await shell(`(()=>{
      const r=document.querySelector('webview').getBoundingClientRect()
      return {x:Math.round(r.x+r.width/2)-4,y:Math.round(r.y+r.height/3)-4,width:8,height:8}
    })()`)
    return (await win.webContents.capturePage(rect)).resize({ width: 1, height: 1 }).toBitmap()[1]
  }
  await page("document.body.style.background='white';void 0")
  await write(0.31)
  assert.equal(await read(), 0.8)
  await click(menu)
  await click(toggle)
  await until(async () => (await current()) === 'auto', 'mobile brightness opt-in')
  await click(menu)
  const pair =
    await page(`Promise.all([['setScreenBrightness',{value:.2634}],['getScreenBrightness',{}]]
    .map(([name,p])=>new Promise(r=>WebViewJavascriptBridge.callHandler(name,p,r))))`)
  assert.deepEqual(pair, [
    { errMsg: 'setScreenBrightness:ok' },
    { errMsg: 'getScreenBrightness:ok', value: 0.2634 }
  ])
  assert.equal((await write('1')).errno, 104)
  assert.equal(await read(), 0.2634)
  await call('$syncMockList', {
    mockList: ['setScreenBrightness', 'setKeepScreenOn'].map((apiName) => ({
      apiName,
      response: { status: 'success', data: [{ json: { fromRule: true } }] }
    }))
  })
  assert.equal((await write(0.65)).fromRule, true)
  assert.equal((await call('setKeepScreenOn')).fromRule, true)
  assert.equal(await read(), 0.2634)
  await call('$syncMockList', { mockList: [] })
  await write(1)
  await until(async () => (await brightness()) > 235, 'undimmed page')
  await write(0)
  await until(async () => {
    const level = await brightness()
    return level > 20 && level < 60
  }, 'visible minimum brightness')
  assert.equal(await read(), 0)
  const raw = await guest.capturePage()
  assert.ok(
    raw.resize({ width: 1, height: 1 }).toBitmap()[1] > 235,
    'raw page capture stays bright'
  )
  await call('showLoading', { title: 'Wait', mask: true })
  await click(menu)
  assert.equal(await current(), 'auto')
  await click(idle)
  await click(menu)
  await until(
    () =>
      shell("!!document.querySelector('.screenWake') && document.querySelector('webview').inert"),
    'sleep'
  )
  const wakeTarget = () =>
    shell(`(()=>{
    const button=document.querySelector('.screenWake')
    const rect=button.getBoundingClientRect()
    return document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===button
  })()`)
  await until(wakeTarget, 'wake above masked loading indicator')
  await call('hideLoading')
  await page(
    "window.callBridge('showModal',{title:'Wake',content:'Resume?'}).then(v=>window.afterWake=v);void 0"
  )
  await until(() => shell("!!document.querySelector('.overlay[inert] .dlg')"), 'sleep holds modal')
  assert.ok(await wakeTarget())
  await click('.screenWake')
  await until(
    () =>
      shell("!document.querySelector('.screenWake') && !document.querySelector('webview').inert"),
    'wake'
  )
  await click('.overlay:not([inert]) .dlg button:last-child')
  await until(() => page("window.afterWake==='showModal:ok'"), 'resume pending dialog')
  await call('setKeepScreenOn')
  await click(menu)
  await until(async () => (await current()) === 'keep', 'implicit keep screen on')
  await click(idle)
  assert.equal(await current(), 'held')
  assert.ok(await shell("!document.querySelector('.screenWake')"))
  await click(menu)
  await write(0.42)
  await page("history.replaceState({},'', '#light');void 0")
  assert.equal(await read(), 0.42)
  const loaded = once(guest, 'did-finish-load')
  guest.reload()
  await loaded
  assert.equal(await read(), 0.42, 'simulated iOS retains brightness')
  await click(menu)
  await until(async () => (await current()) === 'auto', 'new page releases keep awake')
  await click(menu)
  // Stall only the reload request so the old page can deterministically
  // run its last timer after reopening but before the next document commits.
  const vibrate = async () => {
    assert.equal((await call('vibrateShort')).errMsg, 'vibrateShort:ok')
    await until(
      () => shell("!!document.querySelector('.vibrationBadge')"),
      'short vibration on the active document'
    )
  }
  const silent = () =>
    until(() => shell("!document.querySelector('.vibrationBadge')"), 'clear previous vibration')
  await vibrate()
  await call('closeWindow')
  await until(() => shell("!!document.querySelector('.closedPage')"), 'page closed')
  await silent()
  await shell(`(()=>{
    const frame=document.querySelector('webview')
    const reload=frame.reload
    frame.reload=()=>{frame.reload=reload; window.reopenRequested=true}
    document.querySelector('.closedPage button').click()
  })()`)
  assert.equal(
    await shell("window.reopenRequested && !!document.querySelector('.closedPage')"),
    true
  )
  const staleMotion = await page(
    "new Promise(r=>WebViewJavascriptBridge.callHandler('enableAccelerometer',{enable:true},r))"
  )
  assert.equal(staleMotion.errorCode, 1001, 'old document cannot restart the sensor during reopen')
  await call('vibrateLong')
  await silent()
  await write(0.01)
  const reopened = once(guest, 'did-finish-load')
  guest.reload()
  await reopened
  assert.equal(await read(), 0.42, 'old page cannot dim a reopened document')
  // The same live page must remain able to signal after the identity changes.
  const documentStart = await page('performance.timeOrigin')
  await vibrate()
  await setting(true)
  await silent()
  await vibrate()
  await setting(false)
  await silent()
  assert.equal(await page('performance.timeOrigin'), documentStart)
  await until(
    () =>
      shell(
        "!document.querySelector('.deviceMetrics[data-light]') && !document.querySelector('webview').style.filter"
      ),
    'identity resets brightness'
  )
  assert.equal(await read(), 0.8)
  console.log('backlight-verified')
}
