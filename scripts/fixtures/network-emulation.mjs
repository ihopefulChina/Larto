import assert from 'node:assert/strict'
import { session } from 'electron'

export async function verifyNetworkEmulation({
  win,
  guest,
  shell,
  page,
  until,
  dismiss,
  requests
}) {
  const url = guest.getURL()
  const path = '/test-network'
  const check = () =>
    page(`(async () => {
    const start = performance.now()
    const bytes = await fetch('${path}?private=' + Date.now(), {cache:'no-store'})
      .then(r => r.arrayBuffer()).then(v => v.byteLength).catch(() => 0)
    return [bytes, performance.now()-start, navigator.onLine]
  })()`)
  const open = async () => {
    await shell("document.querySelector('button[data-network]').click()")
    await until(
      () => shell("!!document.querySelector('.networkActions select:enabled')"),
      'network control'
    )
  }
  const choose = async (profile) => {
    await shell(`{
      const sel = document.querySelector('.networkActions select')
      sel.value = '${profile}'
      sel.dispatchEvent(new Event('change', { bubbles: true }))
      void 0
    }`)
    await until(
      () =>
        shell(`!!document.querySelector('button[data-network="${profile}"]') &&
      !!document.querySelector('.networkActions select:enabled')`),
      'network profile ' + profile
    )
  }
  const quick = async (from, to) => {
    await shell("document.querySelector('.networkMenu > button:enabled').click()")
    await until(
      () => shell("document.querySelectorAll('.networkMenu [role=menuitemradio]').length===4"),
      'quick network menu'
    )
    assert.equal(
      await shell("document.querySelector('.networkMenu [aria-checked=true]').dataset.profile"),
      from
    )
    await shell(`document.querySelector('.networkMenu [data-profile="${to}"]').click()`)
    await until(
      () =>
        shell(`!!document.querySelector('button[data-network="${to}"]') &&
      !!document.querySelector('.networkMenu > button:enabled') && !document.querySelector('.networkMenu .menu,.networkPanel')`),
      'quick network ' + to
    )
  }
  const rows = () => shell("window.larto.invoke('network:read').then(r => r.rows)")
  const rules = await shell("window.larto.invoke('settings:get').then(s => s.mockRules)")
  const set = (patch) => shell(`window.larto.invoke('settings:set', ${JSON.stringify(patch)})`)
  const legacy = 'device.connection.getNetworkType'
  const network = (name = 'getNetworkType') =>
    page(`new Promise(r => WebViewJavascriptBridge.callHandler('${name}', {}, r))`)
  assert.equal(
    await shell(`window.larto.invoke('network:setProfile', ${guest.id}, 'unknown')`),
    false
  )
  assert.equal(await shell("window.larto.invoke('network:setProfile', -1, 'offline')"), false)
  assert.equal((await check())[0], 49152)
  await set({ mockRules: [] })
  await until(async () => (await network()).networkType === 'wifi', 'fixed network response')
  assert.deepEqual(await network(legacy), {
    errMsg: legacy + ':ok',
    networkType: 'wifi',
    networkAvailable: true
  })
  const wifiMethods = ['getConnectedWifi', 'device.connection.getConnectedWifi']
  const listen = 'onNetworkStatusChange'
  const stop = 'offNetworkStatusChange'
  const watch = () =>
    page(`window.netEvents=[]
    window.ttJSBridge={subscribeHandler(name,data){
      netEvents.push([name,data,navigator.onLine])
    }}
    document.addEventListener('onNetworkStatusChange',()=>netEvents.push('unexpected DOM event'))
    void 0`)
  const checkWifi = async (profile) => {
    const connected = profile === 'normal'
    const status = await network('getWifiStatus')
    assert.equal(status.status, profile === 'offline' ? 'off' : 'on')
    for (const method of wifiMethods) {
      const result = await network(method)
      if (connected) {
        assert.equal(result.SSID ?? result.ssid, 'Feishu H5 MOCK')
        if (method === 'getConnectedWifi') assert.equal(result.SSID, result.wifi.SSID)
      } else {
        assert.equal(result.errMsg, method + ':fail')
        assert.equal(result.errno, 1506001)
        assert.equal(result.errorCode, 1506001)
        assert.doesNotMatch(JSON.stringify(result), /SSID|Feishu H5 MOCK/i)
      }
    }
  }
  const expectedEvents = (...types) =>
    types.map((networkType) => [
      listen,
      { networkType, isConnected: networkType !== 'none' },
      networkType !== 'none'
    ])
  await checkWifi('normal')
  await watch()
  assert.equal((await network(listen)).errMsg, listen + ':ok')
  await network(listen)
  await verifyColdNetwork({ guest, shell, page, until, set, check, network })
  await verifyCustomNetwork({
    guest,
    shell,
    page,
    until,
    check,
    network,
    rows,
    checkWifi,
    open,
    dismiss
  })
  await page(`window.changes = []
    for (const name of ['online','offline'])
      addEventListener(name, () => {
        const online=navigator.onLine
        Promise.all(['getNetworkType','${legacy}'].map(m=>new Promise(r=>WebViewJavascriptBridge.callHandler(m,{},r))))
          .then(([a,b])=>changes.push([name,online,a.networkType,b.networkType,a.networkAvailable,b.networkAvailable]))
      })
    void 0`)
  await quick('normal', '4g')
  await checkWifi('4g')
  await until(
    () => shell(`!!document.querySelector('.statusBar [data-profile="4g"]')`),
    'cellular status'
  )
  assert.equal((await network(legacy)).networkType, '4g')
  await quick('4g', '3g')
  await checkWifi('3g')
  await set({
    mockRules: [
      {
        apiName: 'getConnectedWifi',
        response: { status: 'success', data: [{ json: { testRule: true } }] }
      },
      { apiName: stop, response: { status: 'fail' } }
    ]
  })
  await until(
    async () => (await network('getConnectedWifi')).testRule,
    'Wi-Fi rule overrides cellular profile'
  )
  assert.equal((await network(wifiMethods[1])).errno, 1506001)
  assert.equal((await network(stop)).errMsg, stop + ':fail')
  await set({ mockRules: [] })
  await until(async () => (await network('getConnectedWifi')).errno === 1506001, 'clear Wi-Fi rule')
  const [bytes, duration] = await check()
  assert.equal(bytes, 49152)
  assert.ok(duration > 800, '3G must actually limit the transfer')
  assert.equal((await network()).networkType, '3g')
  assert.equal((await network(legacy)).networkType, '3g')
  await quick('3g', 'offline')
  await quick('offline', 'offline')
  await until(() => page('changes.length === 1'), 'offline event')
  await checkWifi('offline')
  assert.deepEqual(await page('netEvents'), expectedEvents('4g', '3g', 'none'))
  assert.ok(await shell("!!document.querySelector('.statusBar [data-profile=offline]')"))
  const hits = requests()
  const [blocked, , online] = await check()
  assert.equal(blocked, 0)
  assert.equal(online, false)
  assert.equal(requests(), hits)
  const report = await until(async () => {
    const matches = (await rows()).filter((r) => r.path === path)
    return matches[0]?.issue === 'simulatedOffline' && matches
  }, 'simulated offline diagnostics')
  assert.equal(report[1].profile, '3g')
  assert.equal(JSON.stringify(report).includes('private'), false)
  for (const host of [guest.session, session.defaultSession]) {
    const response = await host.fetch(new URL(path, url).href, { cache: 'no-store' })
    assert.equal((await response.arrayBuffer()).byteLength, 49152)
  }
  assert.equal(requests(), hits + 2)
  // Neither opening nor hiding the inspector may restore the page network.
  await set({ showDevTools: true })
  await until(() => shell("!!document.querySelector('#tab-devtools')"), 'dock shown')
  assert.equal((await check())[0], 0)
  const inspector = await until(
    () =>
      win.contentView.children.find(
        (view) => view.getVisible() && view.webContents?.getURL().startsWith('devtools://')
      )?.webContents,
    'visible inspector'
  )
  const theme = await shell("window.larto.invoke('settings:get').then(s => s.theme)")
  for (const mode of [theme === 'light' ? 'dark' : 'light', theme]) {
    await set({ theme: mode })
    const dark = await shell("window.larto.invoke('theme:resolve').then(t=>t.dark)")
    await until(
      () =>
        inspector.executeJavaScript(
          `document.documentElement.classList.contains('theme-with-dark-background') === ${dark}`
        ),
      'offline inspector follows theme'
    )
    assert.equal(guest.devToolsWebContents, inspector)
    assert.equal((await check())[0], 0)
  }
  const inspect = async () => {
    await toggleInspectorSelection(inspector)
    await until(() => page('navigator.maxTouchPoints === 0'), 'element selection')
  }
  const verifyTap = async (target) => {
    await until(() => page('navigator.maxTouchPoints === 5'), 'touch input restored')
    await page(`window.tapEvents=[]
      for(const type of ['touchstart','touchend','click'])
        addEventListener(type,event=>tapEvents.push([event.type,event.isTrusted]),{once:true})
      void 0`)
    const point = await shell(`(()=>{
    const rect = document.querySelector('webview').getBoundingClientRect()
    return {x:Math.round(rect.left+35), y:Math.round(rect.top+43), id:3}
  })()`)
    await guest.debugger.sendCommand('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [point]
    })
    await guest.debugger.sendCommand('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: []
    })
    await until(() => page("tapEvents.some(([type])=>type==='click')"), 'first tap after ' + target)
    assert.deepEqual(
      await page('tapEvents'),
      [
        ['touchstart', true],
        ['touchend', true],
        ['click', true]
      ],
      'first touch sequence after ' + target
    )
  }
  for (const tab of ['jsapi', 'network', 'console']) {
    await inspect()
    await shell(`document.querySelector('#tab-${tab}').click()`)
    await until(
      () => shell(`document.querySelector('#tab-${tab}').getAttribute('aria-selected')==='true'`),
      'switch to ' + tab
    )
    await verifyTap(tab)
    await shell("document.querySelector('#tab-devtools').click()")
    await until(
      () =>
        win.contentView.children.some(
          (view) => view.webContents === inspector && view.getVisible()
        ),
      'return to native inspector'
    )
  }
  await inspect()
  await set({ showDevTools: false })
  await until(() => shell("!document.querySelector('#tab-devtools')"), 'dock hidden')
  await verifyTap('hiding the inspector')
  console.log('selection-touch-verified')
  assert.equal((await check())[0], 0)
  await open()
  await until(
    () =>
      shell(
        "document.querySelector('.networkDetail')?.textContent.includes('simulator was offline')"
      ),
    'offline hint'
  )
  await shell("document.querySelector('.networkActions button').click()")
  await shell("document.querySelector('.networkActions button:last-child').click()")
  await until(() => shell("!!document.querySelector('.networkEmpty')"), 'clear while offline')
  assert.equal((await check())[0], 0)
  await choose('normal')
  await until(() => page('changes.length >= 2'), 'online event')
  await checkWifi('normal')
  assert.deepEqual(await page('netEvents'), expectedEvents('4g', '3g', 'none', 'wifi'))
  assert.equal((await network(stop)).errMsg, stop + ':ok')
  assert.deepEqual(await page('changes'), [
    ['offline', false, 'none', 'none', false, false],
    ['online', true, 'wifi', 'wifi', true, true]
  ])
  assert.equal((await check())[0], 49152)
  await choose('4g')
  assert.equal((await network()).networkType, '4g')
  await set({ mockRules: [{ apiName: 'getNetworkType', response: { status: 'fail' } }] })
  await until(
    async () => (await network()).errMsg === 'getNetworkType:fail',
    'user rule over network profile'
  )
  // Preload matches the exact requested method before resolving aliases.
  assert.equal((await network(legacy)).networkType, '4g')
  await set({ mockRules: [{ apiName: legacy, response: { status: 'fail' } }] })
  await until(async () => (await network(legacy)).errMsg === legacy + ':fail', 'legacy override')
  assert.equal((await network()).networkType, '4g')
  // Keep the restored fixture's intentional getNetworkType failure out
  // of the rollback probe; it masks the simulated response.
  await set({ mockRules: [] })
  console.log('network-aliases-verified')
  await choose('offline')
  await dismiss()
  assert.deepEqual(await page('netEvents'), expectedEvents('4g', '3g', 'none', 'wifi'))
  await watch()
  await network(listen)

  // Keep a real location override on this CDP connection. Allow traffic
  // writes through, but fail both the state change and its rollback.
  const { syncBrowserLocation, mockLocation } = await shell("window.larto.invoke('settings:get')")
  const point = () => shell("window.larto.invoke('location:status').then(s=>s.state==='point')")
  await set({ syncBrowserLocation: true, mockLocation: { latitude: 0, longitude: 120 } })
  await until(point, 'shared location override')
  const dbg = guest.debugger
  const send = dbg.sendCommand
  let rejected = 0
  try {
    dbg.sendCommand = function (method, ...params) {
      if (method === 'Network.overrideNetworkState') {
        rejected++
        return Promise.reject(new Error('state override unavailable'))
      }
      return send.call(this, method, ...params)
    }
    assert.equal(await shell(`window.larto.invoke('network:setProfile', ${guest.id}, '3g')`), false)
    assert.equal(rejected, 2)
    assert.equal(await page('navigator.onLine'), false)
    await until(
      () => shell("!!document.querySelector('button[data-network=error]')"),
      'network reset needed'
    )
  } finally {
    dbg.sendCommand = send
  }
  await open()
  assert.equal(await shell("document.querySelector('.networkActions select').value"), 'error')
  assert.deepEqual(await page('netEvents'), [])
  assert.equal((await network()).networkType, 'none')
  await checkWifi('offline')
  await choose('normal')
  assert.equal(await page('navigator.onLine'), true)
  assert.equal((await check())[0], 49152)
  assert.deepEqual(await page('netEvents'), expectedEvents('wifi'))
  assert.ok(await point())
  await set({ syncBrowserLocation, mockLocation })
  await page(`window.edgeProbe={capture:[],property:[],bubble:[],retries:0}
    for(const name of ['offline','online']) {
      const record=(e)=>[e.type,e.isTrusted,navigator.onLine]
      addEventListener(name,e=>edgeProbe.capture.push(record(e)),true)
      window['on'+name]=e=>edgeProbe.property.push(record(e))
      addEventListener(name,e=>{
        edgeProbe.bubble.push(record(e))
        if(e.isTrusted && name==='online') edgeProbe.retries++
      })
    }
    void 0`)
  await choose('offline')
  await dismiss()
  console.log('network-recovery-verified')
  await verifyInspectorRecovery({ guest, win, shell, page, until, set, check, network })
  // Author-dispatched events still reach the page while traffic is blocked.
  const offline = [['offline', true, false]]
  assert.deepEqual(await page('edgeProbe'), {
    capture: offline,
    property: offline,
    bubble: offline,
    retries: 0
  })
  assert.deepEqual(await page('netEvents'), expectedEvents('wifi', 'none'))
  await page("dispatchEvent(new Event('online'));dispatchEvent(new Event('offline'));void 0")
  const recover = (profile) =>
    shell(`window.larto.invoke('network:setProfile',${guest.id},'${profile}')`)
  assert.equal(await recover('normal'), true)
  await until(
    () => page('edgeProbe.retries===1 && netEvents.length===3'),
    'one genuine online event'
  )
  const expected = [
    ...offline,
    ['online', false, false],
    ['offline', false, false],
    ['online', true, true]
  ]
  assert.deepEqual(await page('edgeProbe'), {
    capture: expected,
    property: expected,
    bubble: expected,
    retries: 1
  })
  assert.deepEqual(await page('netEvents'), expectedEvents('wifi', 'none', 'wifi'))
  assert.equal((await check())[0], 49152)
  assert.equal(await recover('offline'), true)
  await until(() => page('!navigator.onLine'), 'offline before reloading guest')
  console.log('inspector-network-events-verified')
  guest.reload()
  await until(() => shell("!!document.querySelector('.guestLoadError')"), 'offline document')
  assert.ok(
    await shell(
      "document.querySelector('.guestLoadError .primary').textContent.includes('Reconnect')"
    )
  )
  await shell("document.querySelector('.guestLoadError .primary').click()")
  await until(
    async () =>
      !guest.isLoading() &&
      guest.getURL() === url &&
      (await shell(
        "!!document.querySelector('button[data-network=normal]') && !document.querySelector('.guestLoadError')"
      )) &&
      (await page("typeof window.network==='function' && navigator.onLine")),
    'reconnected page'
  )
  assert.equal((await check())[0], 49152)
  await watch()
  await quick('normal', '4g')
  await checkWifi('4g')
  assert.deepEqual(await page('netEvents'), [])
  await quick('4g', 'normal')
  await set({ mockRules: rules })
  console.log('wifi-verified')
  console.log('network-emulation-verified')
}

// Hold only Larto's readiness marker in the bundled inspector. Actual CDP
// commands, fetches, orientation changes and browser network events stay real.
async function verifyColdNetwork({ guest, shell, page, until, set, check, network }) {
  const show = (selector) => until(() => shell(`!!document.querySelector('${selector}')`), selector)
  const click = async (selector) => {
    await show(selector)
    await shell(`document.querySelector('${selector}').click()`)
  }
  let resumeNetwork
  const bind = guest.setDevToolsWebContents.bind(guest)
  const delay = (contents) => {
    const emit = contents.emit.bind(contents)
    contents.emit = (name, ...args) => {
      if (
        name === 'console-message' &&
        args[0]?.message === '[larto] network ready' &&
        contents.getURL().startsWith('devtools://')
      ) {
        contents.emit = emit
        resumeNetwork = () => emit(name, ...args)
        return true
      }
      return emit(name, ...args)
    }
    return bind(contents)
  }
  const wasOpen = await shell("window.larto.invoke('settings:get').then(s=>s.showDevTools)")
  await set({ showDevTools: false })
  await until(() => !guest.devToolsWebContents, 'close inspector for cold network check')
  guest.setDevToolsWebContents = delay
  const open = guest.openDevTools.bind(guest)
  let resume
  guest.openDevTools = (...args) => {
    resume = () => open(...args)
  }
  try {
    await set({ showDevTools: true })
    await until(() => resume, 'native inspector requested')
    await show('.debugStartup[data-phase=loading]')
    await click('.debugStartup button')
    await show('#panel-console:not([hidden])')
    await show('#tab-devtools[data-startup=loading][title]')
    assert.equal(await shell('document.activeElement.id'), 'tab-console')
    guest.openDevTools = open
    resume()
    await until(() => resumeNetwork, 'inspector network defaults', 96_000)
    await show('.debugPlacement:enabled')
    await show('#panel-console:not([hidden])')
    await show('#tab-devtools[data-startup=ready]')
    await click('#tab-devtools')
    console.log('cold-inspector-verified')
    const angle = () => page('screen.orientation.angle')
    const before = await angle()
    await page(
      "window.coldEvents=[]; for(const type of ['offline','online'])window.addEventListener(type,()=>coldEvents.push(type));void 0"
    )
    await click('.networkMenu > button:enabled')
    await click('.networkMenu [data-profile=offline]')
    await show('.simulatorColumn > .networkPreparation')
    await click('.rotateDevice')
    await until(async () => (await angle()) !== before, 'rotate while waiting for network')
    assert.equal((await check())[0], 49152)
    assert.equal((await network()).networkType, 'wifi')
    assert.equal(await shell(`window.larto.invoke('network:cancelPending',${guest.id},-1)`), false)
    await click('.networkPreparation button')
    await show('.networkMenu > button:enabled')
    await click('.rotateDevice')
    await until(async () => (await angle()) === before, 'restore original rotation')
    await click('.networkMenu > button:enabled')
    await click('.networkMenu .editLimits')
    await click('.limitTypes input[value="3g"]')
    await click('.limitPreset button:enabled')
    await click('#limit-apply')
    await show('.limitEditor .networkPreparation button')
    await shell(
      `document.querySelector('.limitEditor .networkPreparation button').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`
    )
    await show('#limit-apply:enabled')
    assert.equal(await shell("document.querySelector('#limit-download').value"), '400')
    assert.equal(await shell("!!document.querySelector('#limitsError,.appToast')"), false)
    await click('.networkLimits .modal-head button')
    resumeNetwork()
    await set({ showDevTools: wasOpen })
    if (!wasOpen)
      await until(
        () => !guest.devToolsWebContents,
        'no hold after cancelling a cold network change'
      )
    assert.deepEqual(await page('coldEvents'), [])
    assert.equal(await page('navigator.onLine'), true)
    assert.equal((await network()).networkType, 'wifi')
    assert.deepEqual(await page('netEvents'), [])
    console.log('cold-network-verified')
  } finally {
    guest.openDevTools = open
    guest.setDevToolsWebContents = bind
  }
}

// Use the inspector's own close command, not closing the native popup
// (which simply moves a still-live inspector back to the workspace).
async function toggleInspectorSelection(inspector) {
  await inspector.executeJavaScript(`(async () => {
    const UI = await import('./ui/legacy/legacy.js')
    await UI.ActionRegistry.ActionRegistry.instance().getAction('elements.toggle-element-search').execute()
  })()`)
}

async function verifyInspectorRecovery({ guest, win, shell, page, until, set, check, network }) {
  const ready = () =>
    until(
      () => shell("!!document.querySelector('.debugPlacement:enabled')"),
      'ready to move inspector',
      90_000
    )
  const before = await page('performance.timeOrigin')
  const live = async () => {
    await until(() => page('!navigator.onLine'), 'offline navigator after inspector loss')
    assert.equal((await check())[0], 0)
    assert.equal((await network()).networkType, 'none')
    assert.equal(await page('performance.timeOrigin'), before)
    assert.ok(await shell("!!document.querySelector('button[data-network=offline]')"))
  }
  await set({ showDevTools: true })
  await ready()
  const frontend = guest.devToolsWebContents
  await shell("document.querySelector('.debugPlacement').click()")
  await until(
    () => shell("!!document.querySelector('.debugPlacement[data-detached=true]')"),
    'detached inspector before disconnect'
  )
  await shell("document.querySelector('#tab-network').click()")
  await frontend.executeJavaScript('InspectorFrontendHost.closeWindow()').catch(() => {})
  await until(
    () => frontend.isDestroyed() && shell("!!document.querySelector('#dock-retry')"),
    'disconnected inspector'
  )
  assert.ok(
    await shell("document.querySelector('#tab-network').getAttribute('aria-selected')==='true'")
  )
  assert.ok(await shell("!!document.querySelector('#tab-devtools[data-startup=lost][title]')"))
  await live()
  await shell("document.querySelector('#tab-devtools').click()")
  await shell("document.querySelector('#dock-retry').click()")
  await ready()
  await until(
    () =>
      win.contentView.children.some(
        (v) => v.webContents === guest.devToolsWebContents && v.getVisible()
      ),
    'replacement inspector'
  )
  assert.notEqual(guest.devToolsWebContents, frontend)
  await live()
  const reloading = guest.devToolsWebContents
  const stamp = await reloading.executeJavaScript('performance.timeOrigin')
  await toggleInspectorSelection(reloading)
  await until(() => page('navigator.maxTouchPoints === 0'), 'selection before inspector reload')
  // Hold the connection probe after the native frontend has committed.
  // The old document must no longer enable detaching or cover reconnect.
  const execute = reloading.executeJavaScript.bind(reloading)
  let resumeProbe
  reloading.executeJavaScript = async (script, ...args) => {
    if (!script.includes('isHostedMode')) return execute(script, ...args)
    const result = await execute(script, ...args)
    reloading.executeJavaScript = execute
    await new Promise((resolve) => {
      resumeProbe = resolve
    })
    return result
  }
  reloading.reload()
  try {
    await until(() => resumeProbe, 'host connection probe')
    await until(
      () =>
        shell(
          "!!document.querySelector('.debugStartup[data-phase=connecting]') && !!document.querySelector('.debugPlacement:disabled')"
        ),
      'reloading connection indicator'
    )
    assert.ok(!win.contentView.children.some((v) => v.webContents === reloading && v.getVisible()))
    assert.equal(await page('performance.timeOrigin'), before)
    assert.equal(
      await shell(`window.larto.invoke('guest:devToolsWindow', {id:${guest.id}, action:'detach'})`),
      false
    )
    await shell("document.querySelector('.debugStartup .btn:not(.primary)').click()")
    await until(
      () =>
        shell(
          "!!document.querySelector('#tab-devtools[data-startup=connecting][title]') && document.activeElement.id === 'tab-console'"
        ),
      'connection status while reading page logs'
    )
    console.log('inspector-connecting-verified')
  } finally {
    resumeProbe?.()
  }
  await until(
    () => shell("!!document.querySelector('#tab-devtools[data-startup=ready]')"),
    'inspector connected in background',
    90_000
  )
  assert.ok(
    await shell(
      "!!document.querySelector('#tab-console[aria-selected=true]') && document.activeElement.id === 'tab-console'"
    )
  )
  assert.ok(
    !win.contentView.children.some(
      (v) => v.webContents === guest.devToolsWebContents && v.getVisible()
    )
  )
  await shell("document.querySelector('#tab-devtools').click()")
  await until(
    () =>
      shell("!!document.querySelector('#tab-devtools[aria-selected=true]:not([data-startup])')"),
    'acknowledged inspector connection'
  )
  console.log('inspector-background-verified')
  await until(
    async () => {
      const wc = guest.devToolsWebContents
      if (
        !wc ||
        wc.isDestroyed() ||
        wc.isLoading() ||
        !win.contentView.children.some((v) => v.webContents === wc && v.getVisible())
      )
        return false
      return wc
        .executeJavaScript(
          `performance.timeOrigin !== ${stamp} &&
      !!globalThis.__lartoInspectHook && globalThis.InspectorFrontendHost?.isHostedMode?.() === false &&
      import('./ui/legacy/legacy.js').then(UI => !!UI.ActionRegistry.ActionRegistry.instance().getAction('elements.toggle-element-search')?.enabled())`
        )
        .catch(() => false)
    },
    'active inspector after frontend reload',
    90_000
  )
  await ready()
  await until(() => page('navigator.maxTouchPoints === 5'), 'touch after inspector reload')
  await toggleInspectorSelection(guest.devToolsWebContents)
  await until(() => page('navigator.maxTouchPoints === 0'), 'selection after inspector reload')
  await toggleInspectorSelection(guest.devToolsWebContents)
  await until(() => page('navigator.maxTouchPoints === 5'), 'touch after leaving selection')
  await live()
  console.log('inspector-reload-verified')
  await set({ showDevTools: false })
  await until(() => shell("!document.querySelector('#tab-devtools')"), 'park recovered inspector')
  await live()
  console.log('inspector-recovery-verified')
}

async function verifyCustomNetwork({
  guest,
  shell,
  page,
  until,
  check,
  network,
  rows,
  checkWifi,
  open,
  dismiss
}) {
  const find = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const show = (selector) => until(() => shell('!!' + find(selector)), selector)
  const click = async (selector) => {
    await show(selector)
    await shell(find(selector) + '.click()')
  }
  const input = async (id, value) =>
    shell(`{
    const el=document.getElementById('limit-'+${JSON.stringify(id)})
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)})
    el.dispatchEvent(new Event('input',{bubbles:true}))
  }`)
  const post = () =>
    page(`(async()=>{
   const t=performance.now()
   const response=await fetch('/test-upload',{cache:'no-store',method:'POST',body:new Uint8Array(49152)})
   return [Number(await response.text()),performance.now()-t]
  })()`)
  const upload = { profile: 'normal', downloadKbps: 0, uploadKbps: 256, latencyMs: 100 }
  const patch = (options) =>
    shell(`window.larto.invoke('network:setProfile',${guest.id},${JSON.stringify(options)})`)
  for (const invalid of [
    null,
    {},
    { ...upload, profile: 'offline' },
    { ...upload, urlPattern: '*' },
    { ...upload, latencyMs: -1 }
  ]) {
    assert.equal(await patch(invalid), false)
  }
  await click('.networkMenu > button:enabled')
  await click('.networkMenu .editLimits')
  await show('#limit-apply')
  const values = () => shell("[...document.querySelectorAll('.limitInput input')].map(i=>i.value)")
  assert.deepEqual(await values(), ['2000', '256', '120'])
  await input('download', '819')
  for (const [type, expected] of [
    ['4g', ['4000', '2000', '100']],
    ['3g', ['400', '200', '400']],
    ['normal', ['2000', '256', '120']]
  ]) {
    await click('.limitTypes input[value="' + type + '"]')
    assert.deepEqual(await values(), ['819', '256', '120'])
    await click('.limitPreset button:enabled')
    assert.deepEqual(await values(), expected)
    await click('.limitPreset button:enabled')
    assert.deepEqual(await values(), ['819', '256', '120'])
    assert.equal((await network()).networkType, 'wifi')
  }
  console.log('limit-presets-verified')
  await input('download', '')
  await input('upload', '-1')
  await show('#limit-apply:disabled')
  await show('#limit-upload[aria-invalid=true]')
  await input('upload', '256')
  await input('latency', '100')
  await click('#limit-apply:enabled')
  // Applying the first limit can open a hidden inspector. Distinguish an
  // accepted, pending request from a missed click and from an actual error.
  const applyState = () =>
    shell(`(() => {
    if (document.querySelector('#limitsError')) return 'rejected'
    if (document.querySelector('button[data-network=custom]')) return 'applied'
    return document.querySelector('#limit-apply:disabled,.limitEditor .networkPreparation') ? 'pending' : null
  })()`)
  const initial = await until(applyState, 'submit custom limit')
  assert.notEqual(initial, 'rejected')
  if (initial === 'pending') {
    // holdNetwork allows 90 s to open the frontend and 5 s for defaults.
    // The service still owns the timeout and any rejection fails the test.
    const final = await until(
      async () => {
        const status = await applyState()
        return status !== 'pending' && status
      },
      'inspector network startup and limit result',
      96_000
    )
    assert.equal(final, 'applied')
  }
  await show('button[data-network=custom]')
  await show('.networkMenu > button:enabled')
  await checkWifi('normal')
  const [size, uploadTime] = await post()
  assert.equal(size, 49152)
  assert.ok(uploadTime > 950, 'server must receive a throttled upload')
  const [bytes, onlyLatency] = await check()
  assert.equal(bytes, 49152)
  assert.ok(onlyLatency >= 75, 'latency must apply even with unlimited download')
  await open()
  await click('.networkOverview .changeLimits')
  await show('.networkPanel #limit-apply')
  await input('upload', '')
  await input('download', '400')
  await input('latency', '0')
  await click('#limit-apply:enabled')
  await until(
    () =>
      shell(
        "!document.querySelector('.limitEditor') && document.querySelector('.networkMode')?.textContent.includes('400 Kbps')"
      ),
    'applied download limit'
  )
  const [length, downloadTime] = await check()
  assert.equal(length, 49152)
  assert.ok(downloadTime > 650, 'download must be throttled on Wi-Fi')
  assert.deepEqual(await page('netEvents'), [])
  assert.equal((await network()).networkType, 'wifi')
  const reports = await rows()
  assert.deepEqual(reports.find((e) => e.path === '/test-upload')?.custom, upload)
  assert.deepEqual(reports.find((e) => e.path === '/test-network')?.custom, {
    ...upload,
    uploadKbps: 0,
    downloadKbps: 400,
    latencyMs: 0
  })
  await dismiss()
  await click('.networkMenu > button:enabled')
  await click('.networkMenu [data-profile=normal]')
  await show('button[data-network=normal]')
  await click('.networkMenu > button:enabled')
  await click('.networkMenu .lastLimits')
  await show('button[data-network=custom]')
  await show('.networkMenu > button:enabled')
  await open()
  await click('.networkOverview .changeLimits')
  await click('.limitReset')
  await show('.networkActions select[data-network=normal]:enabled')
  await dismiss()
  assert.deepEqual(await page('netEvents'), [])
  await click('.networkMenu > button:enabled')
  await click('.networkMenu [data-profile="4g"]')
  await show('button[data-network="4g"]')
  await click('.networkMenu > button:enabled')
  await click('.networkMenu .editLimits')
  await show('.limitTypes input[value="4g"]:checked')
  await click('.networkLimits .modal-head button')
  assert.equal(await patch({ ...upload, profile: '4g' }), true)
  await until(() => page('netEvents.length===1'), 'one 4G event')
  assert.equal((await network()).networkType, '4g')
  await checkWifi('4g')
  await click('.networkMenu > button:enabled')
  await click('.networkMenu [data-profile="4g"]')
  await show('button[data-network="4g"]')
  assert.equal(await patch('normal'), true)
  await until(() => page('netEvents.length===2'), 'return to Wi-Fi')
  assert.deepEqual(await page('netEvents.map(e=>e[1].networkType)'), ['4g', 'wifi'])
  await page('window.netEvents=[];void 0')
  console.log('custom-network-verified', Math.round(uploadTime), Math.round(downloadTime))
}
