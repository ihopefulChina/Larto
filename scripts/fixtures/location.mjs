import { verifyAccelerometer } from './accelerometer.mjs'
import { verifyCompass } from './compass.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { verifyLocationUpdates } from './location-updates.mjs'
import { dialog } from 'electron'

export async function verifyLocation({ win, guest, shell, page, until, dismiss }) {
  const click = async (selector) => {
    await until(() => shell(`!!document.querySelector('${selector}')`), selector)
    await shell(`document.querySelector('${selector}').click()`)
  }
  const invoke = (name) =>
    page(`new Promise(resolve => WebViewJavascriptBridge.callHandler('${name}', {}, resolve))`)
  const get = async (name = 'getLocation') => {
    const { latitude, longitude } = await invoke(name)
    return [latitude, longitude]
  }
  const saved = () => shell("window.larto.invoke('settings:get').then(s => s.mockLocation)")
  const edit = (axis, value) =>
    shell(`(() => {
      const el = document.getElementById('set-location-${axis}')
      el.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('input', {bubbles: true}))
    })()`)
  const start = async (key) => {
    await page(`window.${key} = []
      WebViewJavascriptBridge.callHandler('device.geolocation.start', {}, v => ${key}.push([v.latitude, v.longitude]))
      void 0`)
    await until(() => page(`${key}.length`), 'location callback ' + key)
  }

  assert.equal((await invoke('getLocation')).errorCode, 1001)
  await shell(
    "[...document.querySelectorAll('button')].find(b=>b.textContent==='Settings').click()"
  )
  await click('#settings-tab-debug')
  await until(() => shell("!!document.querySelector('#set-location-lat')"), 'location editor')
  await edit('lat', '12')
  await edit('lng', '34')
  await click('.locationFooter .primary:enabled')
  await until(async () => (await saved())?.longitude === 34, 'initial coordinates')
  await until(() => shell("!document.querySelector('.locationFooter .primary')"), 'apply finished')
  await edit('lat', '56')
  await shell(`(() => {
    const next = document.getElementById('set-location-lng')
    if (!document.hasFocus()) document.getElementById('set-location-lat')
      .dispatchEvent(new FocusEvent('focusout',{bubbles:true, relatedTarget:next}))
    next.focus()
  })()`)
  assert.deepEqual(await get(), [12, 34])
  assert.deepEqual(await saved(), { latitude: 12, longitude: 34 })
  const precise = 121.47372999999999
  await edit('lng', String(precise))
  await click('.locationFooter .primary:enabled')
  await until(async () => (await saved())?.longitude === precise, 'coordinate precision')
  for (const name of ['getLocation', 'loadLocation', 'device.geolocation.get'])
    assert.deepEqual(await get(name), [56, precise])

  await edit('lat', '')
  await until(
    () => shell("!!document.querySelector('#location-state[role=alert]')"),
    'missing latitude'
  )
  await dismiss()
  await until(
    () => shell("document.activeElement.id === 'set-location-lat'"),
    'invalid field focus'
  )
  assert.deepEqual(await get(), [56, precise])
  await click('.locationFooter .btn:not(.primary)')
  await until(
    () => shell("!document.querySelector('.locationFooter .primary')"),
    'discard location draft'
  )
  await start('geoCleared')
  await click('.locationFooter .btn')
  await until(async () => (await saved()) === null, 'clear location')
  assert.equal((await invoke('getLocation')).errorCode, 1001)
  await until(() => shell("!document.querySelector('.locationFooter .btn')"), 'clear finished')
  await edit('lat', '2')
  await edit('lng', '-3')
  await dismiss()
  await until(() => shell("!document.querySelector('#settings-tab-debug')"), 'save on close')
  assert.deepEqual(await get(), [2, -3])

  // Wait for one real interval after both forms of cancellation. Only the
  // active subscription should receive the next coordinate pair.
  // Verify both directions of legacy/modern cancellation with real timers.
  await shell("window.larto.invoke('settings:set',{simulateLocationUpdates:true})")
  await page(
    'window.track=[];window.ttJSBridge={subscribeHandler(name,data){track.push([name,data.latitude])}};void 0'
  )
  await start('geoLive')
  await invoke('startLocationUpdate')
  await invoke('stopLocationUpdate')
  await shell("window.larto.invoke('settings:set', {mockLocation: {latitude: 0, longitude: -180}})")
  await until(() => page('geoLive.length >= 2'), 'continued location')
  assert.deepEqual(await page('[geoCleared, geoLive.slice(0, 2)]'), [
    [[56, precise]],
    [
      [2, -3],
      [0, -180]
    ]
  ])
  assert.deepEqual(await page('track'), [['onLocationChange', 2]])
  await invoke('startLocationUpdate')
  // A stop would also cancel the cleared stream, so check it separately.
  await invoke('device.geolocation.stop')
  const count = await page('geoLive.length')
  await start('geoRestarted')
  await until(() => page('geoRestarted.length >= 2'), 'location after restart')
  await until(() => page('track.length>=3'), 'independent modern interval')
  assert.deepEqual(await page('track'), [
    ['onLocationChange', 2],
    ['onLocationChange', 0],
    ['onLocationChange', 0]
  ])
  await invoke('stopLocationUpdate')
  await page('delete window.ttJSBridge;void 0')
  assert.equal(await page('geoLive.length'), count)
  await invoke('device.geolocation.stop')
  await shell(
    "window.larto.invoke('settings:set', {mockLocation: null,simulateLocationUpdates:false})"
  )
  console.log('location-verified')

  const set = (patch) => shell(`window.larto.invoke('settings:set',${JSON.stringify(patch)})`)
  await verifyLocationUpdates({ guest, shell, page, until, click, invoke, set, dismiss })
  await verifyCompass({ guest, shell, page, until, click, invoke, set })
  await verifyAccelerometer({ guest, shell, page, until, click, set })
  const state = () => shell("window.larto.invoke('location:status').then(s=>s.state)")
  const position = () =>
    page(`new Promise(resolve => navigator.geolocation.getCurrentPosition(
    p => resolve([p.coords.latitude,p.coords.longitude,p.coords.accuracy]),
    e => resolve(e.code), {maximumAge:0,timeout:3500}))`)
  const reload = async () => {
    const done = once(guest, 'did-finish-load')
    guest.reload()
    await done
  }
  const wasOpen = await shell("window.larto.invoke('settings:get').then(s=>s.showDevTools)")
  const show = dialog.showMessageBox
  let allow = false,
    prompts = 0
  const detached = () => {
    throw new Error('location override dropped during docking')
  }
  try {
    assert.equal(await state(), 'native')
    await click('.sitePermissionsButton')
    await click('.permissionLocation button')
    await until(
      () => shell("!!document.querySelector('#set-location-lat')"),
      'location from permissions'
    )
    await edit('lat', '-12')
    await edit('lng', '34')
    await edit('accuracy', '-1')
    await click('#set-location-sync')
    assert.equal(await shell("document.querySelector('.locationFooter .primary').disabled"), true)
    assert.equal(await state(), 'native')
    await edit('accuracy', '7.5')
    await click('.locationFooter .primary:enabled')
    await until(
      () =>
        shell(
          "document.querySelector('#location-state')?.dataset.state==='point' && !document.querySelector('.locationFooter .primary')"
        ),
      'applied browser location'
    )
    await dismiss()
    assert.deepEqual(await saved(), { latitude: -12, longitude: 34, accuracy: 7.5 })
    const fix = await invoke('getLocation')
    assert.equal(fix.accuracy, 7.5)
    assert.equal(fix.horizontalAccuracy, 7.5)
    assert.equal(fix.type, 'wgs84')
    assert.equal(fix.timestamp, fix.time)
    assert.equal((await invoke('device.geolocation.get')).type, undefined)
    dialog.showMessageBox = async (_win, options) => {
      assert.ok(options.message.startsWith(new URL(guest.getURL()).origin + ' '))
      prompts++
      return { response: allow ? 0 : 1 }
    }
    assert.equal(await position(), 1)
    assert.equal(prompts, 1)
    await click('.sitePermissionsButton')
    await click('[data-scope="geolocation"][data-state="deny"] button')
    await until(
      () => shell('!!document.querySelector(\'[data-scope="geolocation"][data-state="ask"]\')'),
      'reset denied location'
    )
    await dismiss()
    allow = true
    assert.deepEqual(await position(), [-12, 34, 7.5])
    assert.equal(prompts, 2)
    allow = false
    guest.debugger.on('detach', detached)
    await set({ showDevTools: false })
    await until(() => !guest.devToolsWebContents, 'close inspector before location replay')
    // The dock keeps the native view hidden while Chromium starts.
    // Verify the same view becomes visible after the frontend opens.
    let opened = false
    const markOpened = () => {
      opened = true
    }
    guest.once('devtools-opened', markOpened)
    try {
      await set({ showDevTools: true })
      const inspector = await until(
        () =>
          win.contentView.children.find(
            (view) => view.webContents === guest.devToolsWebContents && !!view.webContents
          )?.webContents,
        'mount inspector with active location'
      )
      await until(() => opened, 'load inspector frontend with active location', 90_000)
      assert.equal(guest.devToolsWebContents, inspector)
      await until(
        () => win.contentView.children.some((v) => v.webContents === inspector && v.getVisible()),
        'visible inspector after loading'
      )
      assert.ok(guest.debugger.isAttached())
    } finally {
      guest.off('devtools-opened', markOpened)
    }
    await reload()
    assert.equal(
      await page(`(()=>{const probe=document.createElement('div')
      probe.style.paddingBottom='env(safe-area-inset-bottom)';document.body.append(probe)
      const value=getComputedStyle(probe).paddingBottom;probe.remove();return value})()`),
      '20px'
    )
    assert.deepEqual(await position(), [-12, 34, 7.5])
    guest.debugger.off('detach', detached)
    await page(`window.positions=[]
      window.geoWatcher=navigator.geolocation.watchPosition(p=>positions.push([p.coords.latitude,p.coords.longitude,p.coords.accuracy]),()=>{})
      void 0`)
    await until(() => page('positions.length>0'), 'first browser watch')
    await set({ mockLocation: { latitude: 0, longitude: -180, accuracy: 0 } })
    await until(() => page('positions.at(-1)?.[1]===-180'), 'browser position update')
    assert.deepEqual(
      await page('navigator.geolocation.clearWatch(geoWatcher);positions.at(-1)'),
      [0, -180, 0]
    )
    await set({ mockLocation: null })
    assert.equal(await state(), 'unavailable')
    assert.equal(await position(), 2)
    assert.equal((await invoke('getLocation')).errorCode, 1001)
    await set({ mockLocation: { latitude: 20, longitude: 10 } })
    await page(`window.watchBeforeRelease=[]
      window.releaseWatcher=navigator.geolocation.watchPosition(p=>watchBeforeRelease.push(p.coords.accuracy===65?'point':'unexpected'),e=>watchBeforeRelease.push(e.code))
      void 0`)
    await until(() => page('watchBeforeRelease.includes("point")'), 'active watch before release')
    await set({ syncBrowserLocation: false })
    assert.equal(await state(), 'releasing')
    await until(() => page('watchBeforeRelease.includes(2)'), 'watch receives location unavailable')
    assert.equal(await page("watchBeforeRelease.includes('unexpected')"), false)
    await page('navigator.geolocation.clearWatch(releaseWatcher)')
    await page("history.pushState({},'', '#geo-unchanged')")
    assert.equal(await state(), 'releasing')
    assert.equal(await position(), 1)
    assert.equal(prompts, 2)
    await reload()
    await until(async () => (await state()) === 'native', 'release on document commit')
    assert.equal(
      await page("navigator.permissions.query({name:'geolocation'}).then(s=>s.state)"),
      'denied'
    )
    await set({ mockLocation: null })
    console.log('browser-location-verified')
  } finally {
    dialog.showMessageBox = show
    guest.debugger.off('detach', detached)
    await set({ showDevTools: wasOpen })
  }
}
