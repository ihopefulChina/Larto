/** Isolated Electron UI checks. No test IPC or debugging port in the shipped application. */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { app, BrowserWindow, dialog, ipcMain, webContents } from 'electron'
import { serveImage, verifyImages } from './image-session.mjs'
import { verifyFiles } from './file-session.mjs'
import { verifyPageExit } from './page-exit.mjs'
import { verifyClosedPage } from './closed-page.mjs'
import { verifyScreenRotation } from './screen-rotation.mjs'
import { verifyPreview, verifyPreviewAdapters } from './preview-session.mjs'
import { verifyPageVisibility } from './page-visibility.mjs'
import { verifyLocation } from './location.mjs'
import { verifyBacklight } from './backlight.mjs'
import { verifyNetworkEmulation } from './network-emulation.mjs'
import { verifyProxy } from './proxy-session.mjs'
import { verifyAddresses } from './address-session.mjs'
import { verifyConsole } from './console-session.mjs'
import { verifySockets } from './socket-session.mjs'
import { verifyNetworkDock } from './network-dock.mjs'
import { verifyFeedback } from './feedback-session.mjs'
import { verifyMethodCatalog } from './method-catalog.mjs'
import { verifyRuleEditor } from './mock-editor.mjs'
import { verifyMockSites } from './mock-sites.mjs'
import { verifyPreviewDiagnostics, verifyWebPreview } from './web-preview.mjs'
import { verifyScan } from './scan-session.mjs'
import { verifyPermissions } from './permission-session.mjs'
import { verifySiteData } from './site-data.mjs'
import { verifyAppearance } from './appearance.mjs'
import { verifyCapture } from './capture-session.mjs'
import { verifyNavigation } from './navigation.mjs'
import { verifyWorkspaceShortcuts } from './workspace-shortcuts.mjs'
import { verifyPageFind } from './page-find.mjs'
import { verifyQuickActions } from './quick-actions.mjs'
import { verifyAutoFit } from './auto-fit.mjs'
import { verifyToolbar } from './toolbar.mjs'
import { verifyCustomDevices } from './custom-devices.mjs'
import { verifyGuestTargets } from './guest-targets.mjs'

const profile = process.env.LARTO_SHELL_TEST_PROFILE
assert.ok(profile && profile === process.env.LARTO_USER_DATA && !app.isPackaged)
const lastUrl = 'data:text/html,%3Ctitle%3ELarto%20Shell%3C%2Ftitle%3E'
let recovered = false
let startResponse
let finishRequest
let networkRequests = 0
let initialLanguage
let interceptDocument
let partialPreview
const server = createServer((_req, res) => {
  const path = _req.url.split('?')[0]
  if (interceptDocument && _req.headers['sec-fetch-dest'] === 'document') {
    const next = interceptDocument
    interceptDocument = undefined
    return next(res)
  }
  if (path === '/test') initialLanguage ??= _req.headers['accept-language']
  if (path === '/language') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    return res.end(JSON.stringify([_req.headers['accept-language'], _req.headers['user-agent']]))
  }
  if (path.startsWith('/overlap/')) {
    // The page aborts each stream independently, without a wall-clock race.
    res.writeHead(200, { 'cache-control': 'no-store', 'content-type': 'text/plain' })
    res.write('ready')
    return
  }
  if (path === '/parallel/redirect') {
    res.writeHead(302, {
      location: '/parallel/stores?redirect-sentinel',
      'cache-control': 'no-store'
    })
    return res.end()
  }
  if (path.startsWith('/parallel/')) {
    // Both requests have the same elapsed time. One holds headers, the other
    // sends the first chunk immediately and keeps the body open.
    res.writeHead(path.endsWith('/stock') ? 503 : 200, {
      'cache-control': 'no-store',
      'content-type': 'text/plain',
      'x-content-type-options': 'nosniff'
    })
    if (path.endsWith('/stores')) res.write('response-sentinel'.repeat(256))
    setTimeout(() => res.end('response-sentinel'), 180)
    return
  }
  if (path === '/test-upload') {
    let size = 0
    _req.on('data', (chunk) => {
      size += chunk.length
    })
    _req.on('end', () => {
      res.writeHead(200, { 'cache-control': 'no-store' })
      res.end(String(size))
    })
    return
  }
  if (path === '/test-network') {
    networkRequests++
    res.writeHead(200, { 'cache-control': 'no-store' })
    return res.end(Buffer.alloc(49152, 65))
  }
  if (path.startsWith('/image/')) return serveImage(_req, res)
  if (path === '/schema-partial' || path === '/schema-frame') {
    partialPreview = res
    const frame =
      path === '/schema-frame' ? '<iframe srcdoc="<script>location.hash=1</script>"></iframe>' : ''
    const body = '<title>Partial</title>' + frame + '<p>' + '.'.repeat(4096)
    res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': body.length + 1 })
    res.write(body)
    return
  }
  if (path === '/schema-next') {
    res.writeHead(302, { location: '/schema' })
    return res.end()
  }
  if (
    path === '/schema-replace' ||
    path === '/schema-replace-offline' ||
    path === '/schema-replace-partial'
  ) {
    const target = path === '/schema-replace' ? '/schema-next' : path.replace('-replace', '')
    res.writeHead(200, { 'Content-Type': 'text/html' })
    return res.end('<script>location.replace("' + target + '")</script><img src="/schema-hold">')
  }
  if (path === '/schema-hold') return
  if (path === '/schema-empty') {
    res.writeHead(204)
    return res.end()
  }
  if (path === '/schema-attachment') {
    res.writeHead(200, { 'Content-Disposition': 'attachment; filename=preview.txt' })
    return res.end('preview')
  }
  if (path === '/schema-offline') return _req.socket.destroy()
  if (path === '/schema-other') {
    res.writeHead(302, { location: 'http://127.0.0.1:1/blocked' })
    return res.end()
  }
  if (path === '/schema') {
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
    return res.end('<title>Untrusted page title</title><p>Preview</p>')
  }
  if (path === '/other-window') return res.end('isolated')
  if (path.startsWith('/truncated/')) return _req.socket.destroy()
  if (path === '/recover' && !recovered) return _req.socket.destroy()
  if (path.startsWith('/chain/')) {
    const next = {
      '/chain/create': [307, 'validate'],
      '/chain/validate': [303, 'unavailable'],
      '/chain/list': [302, 'items'],
      '/chain/loop': [302, 'loop']
    }[path]
    res.setHeader('cache-control', 'no-store')
    if (next) res.writeHead(next[0], { location: '/chain/' + next[1] + '?code=location-sentinel' })
    else res.writeHead(path === '/chain/unavailable' ? 404 : 200)
    return res.end(_req.method)
  }
  if (path === '/redirect') {
    res.writeHead(302, { location: '/missing?private=redirect' })
    return res.end()
  }
  if (path === '/missing') {
    res.writeHead(404, { 'x-test': 'private' })
    return res.end('private')
  }
  if (path === '/pending') {
    startResponse = () => {
      res.writeHead(200, { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' })
      res.write('do')
    }
    finishRequest = () => res.end('ne')
    return
  }
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
  res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><script>
    window.firstLanguage=[navigator.language,Intl.DateTimeFormat().resolvedOptions().locale]
    window.firstScreen=[screen.width,screen.height,innerWidth,innerHeight,screen.orientation.type]
    window.callBridge = (name,args) => new Promise(resolve =>
      WebViewJavascriptBridge.callHandler(name,args,r=>resolve(r.errMsg)))
    window.network = () => callBridge('getNetworkType',{probe:'hit'})
    window.first = network()
    window.firstOrder = ['returned']
    first.then(result=>firstOrder.push(result))
    queueMicrotask(()=>firstOrder.push('microtask'))
  </script><title>Shell test</title>`)
}).listen(0, '127.0.0.1')
await new Promise((resolve) => server.once('listening', resolve))
const target = 'http://127.0.0.1:' + server.address().port + '/test?x=a+b#tab'
writeFileSync(
  join(profile, 'settings.json'),
  JSON.stringify({
    lastUrl,
    deviceId: 'iphone-13',
    zoom: 90,
    theme: 'dark',
    mockRules: [{ apiName: 'getNetworkType', response: { status: 'fail' } }],
    language: 'en-US',
    autoCheckUpdates: false,
    showDevTools: false,
    mcp: { enabled: false },
    urlHistory: Array.from({ length: 10 }, (_, i) => 'data:text/plain,history-' + i)
  }),
  { flag: 'wx' }
)

// A directory in place of the file is unreadable even on privileged CI runners.
const record = join(profile, 'account.json')
mkdirSync(record)

// Leave all actual status replies untouched. Check the first guest loads
// without querying an optional listener, and a port status on demand.
const register = ipcMain.handle.bind(ipcMain)
let authDocument
let authCalls = 0
let fileDocument
let fileCalls = 0
let authCancellations = 0
let delayedLanCheck
let checkCount = 0
let failPreview = false
let failMockSave = false
let pendingMockSave
let statusQueries = 0
let networkPolls = 0
let networkTicks = 0
let networkSelections = 0
const activityReads = []
let delayedTraceDetail
let delayedActivitySummary
let holdStatus
ipcMain.handle = (channel, handler) => {
  if (['network:read', 'network:record', 'console:read', 'console:record'].includes(channel))
    return register(channel, async (event, ...args) => {
      const reply = await handler(event, ...args)
      if (channel.endsWith(':record')) {
        assert.ok(reply && !('rows' in reply))
        assert.deepEqual(args, [reply.id, reply.ts ?? reply.startMs])
      }
      activityReads.push([channel, args[0]])
      return reply
    })
  if (channel === 'activity:summary')
    return register(channel, async (event, selection) => {
      assert.deepEqual(Object.keys(selection).sort(), ['events', 'reference', 'selected'])
      for (const row of selection.events)
        assert.deepEqual(Object.keys(row).sort(), ['durationMs', 'offsetMs', 'problem', 'source'])
      const reply = await handler(event, selection)
      const gate = delayedActivitySummary
      if (gate) {
        delayedActivitySummary = undefined
        await gate.promise
      }
      return reply
    })
  if (channel === 'jsapi:analyze')
    return register(channel, async (event, calls) => {
      const reply = await handler(event, calls)
      const gate = delayedTraceDetail
      if (
        gate &&
        calls.some((call) => call.route === 'auth' && call.callbackIssue === 'nameMissing')
      ) {
        delayedTraceDetail = undefined
        gate.sent.resolve(calls.length)
        await gate.resume.promise
      }
      return reply
    })
  if (channel === 'settings:set')
    return register(channel, async (event, patch) => {
      if (pendingMockSave && patch?.mockRules) {
        const gate = pendingMockSave
        pendingMockSave = undefined
        gate.sent.resolve()
        await gate.resume.promise
      }
      if (failMockSave && patch?.mockRules) {
        failMockSave = false
        throw new Error('Test interrupted rule update')
      }
      return handler(event, patch)
    })
  if (channel === 'preview:checkLan')
    return register(channel, async (event, req) => {
      checkCount++
      const gate = delayedLanCheck
      assert.ok(gate, 'checks must be explicit and controlled')
      gate.sent.resolve(req)
      await gate.resume.promise
      // The interface was removed before dispatch. No synthetic address is contacted.
      assert.ok(
        !Object.values((await import('node:os')).networkInterfaces())
          .flat()
          .some((row) => row.address === req.address)
      )
      assert.deepEqual(await handler(event, { ...req, documentId: 'expired' }), {
        state: 'changed'
      })
      assert.deepEqual(await handler(event, { ...req, url: 'http://localhost:1/' }), {
        state: 'changed'
      })
      const reply = await handler(event, req)
      gate.done.resolve(reply)
      return reply
    })
  if (channel === 'preview:mobileQr')
    return register(channel, (...args) => {
      if (failPreview) {
        failPreview = false
        throw new Error('QR generation interrupted')
      }
      return handler(...args)
    })
  if (channel === 'jsapi:cancelPending')
    return register(channel, (...args) => {
      authCancellations++
      return handler(...args)
    })
  if (channel === 'jsapi:backend')
    return register(channel, (event, request) => {
      if (['config', 'requestAuthCode', 'requestAccess'].includes(request.method)) authCalls++
      if (request.method === 'config') authDocument = request.documentId
      if (request.method === 'filePicker') {
        fileDocument = request.documentId
        fileCalls++
      }
      return handler(event, request)
    })
  if (channel === 'network:poll' || channel === 'network:watch')
    return register(channel, async (...args) => {
      networkPolls++
      const reply = await handler(...args)
      if (channel === 'network:watch' && reply && 'nowMs' in reply) {
        assert.deepEqual(Object.keys(reply).sort(), ['nowMs', 'revision'])
        assert.equal(reply.revision, args[1]?.revision)
        assert.ok(reply.nowMs >= args[1]?.atMs)
        networkTicks++
      }
      return reply
    })
  if (channel === 'network:selection')
    return register(channel, (...args) => {
      networkSelections++
      return handler(...args)
    })
  if (channel === 'mcp:getStatus')
    return register(channel, async (...args) => {
      statusQueries++
      if (holdStatus) await holdStatus.promise
      return handler(...args)
    })
  return register(channel, handler)
}
await import('../../out/main/index.js')

async function until(read, description, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  do {
    const result = await read()
    if (result) return result
    await sleep(40)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for ' + description)
}

async function verifyWorkbench(win, guest, shell, page, dismiss, readClipboard) {
  const click = async (selector) => {
    await until(() => shell(`!!document.querySelector('${selector}')`), selector)
    await shell(`document.querySelector('${selector}').click()`)
  }
  await click('.toolBar-account .dropdown > button')
  await click('.toolBar-account .menu button:last-child')
  await until(
    () => shell("!!document.querySelector('.about') && !!document.activeElement.closest('.modal')"),
    'about from More retains keyboard focus'
  )
  const translated =
    process.platform === 'darwin' &&
    process.arch === 'x64' &&
    app.runningUnderARM64Translation === true
  assert.equal(
    await shell("window.larto.invoke('app:getInfo').then(info => info.rosetta)"),
    translated
  )
  assert.equal(
    await shell(
      '!!document.querySelector(\'.about .rosettaHint a[href$="?download=mac-arm64#downloads"]\')'
    ),
    translated
  )
  await dismiss()
  win.setContentSize(960, 780)
  await until(() => shell('innerHeight <= 780 && innerWidth <= 960'), 'compact workbench')
  assert.ok(
    await shell(`[...document.querySelectorAll('.toolBar-actions button')].every(
    b=>parseFloat(getComputedStyle(b).fontSize)>0 && b.getBoundingClientRect().right<=innerWidth
  ) && document.querySelector('.urlbox input').clientWidth>=140`)
  )
  await verifyQuickActions({ win, guest, shell, page, click, until, dismiss })
  await verifyPageFind({ win, guest, shell, page, click, until })
  await verifyWorkspaceShortcuts({ win, guest, shell, page, click, until, dismiss, profile })
  await verifyToolbar({ win, guest, shell, page, click, until, dismiss, profile })
  await verifyCustomDevices({ win, guest, shell, page, click, until, profile })
  // macOS may cap a requested 780 px window at the display's work area.
  // Use an exact compact canvas: 550 px fit 50% of 844, but not 75%.
  win.setContentSize(960, 660)
  await until(() => shell('innerWidth === 960 && innerHeight === 660'), 'compact phone canvas')
  await click('.zoomMenu > button')
  await click('.zoomMenu [role=menuitem]')
  await until(
    () =>
      shell(`document.querySelector('.zoomMenu > button').textContent.trim()==='50%' &&
    document.querySelector('.simulatorContent').scrollHeight===document.querySelector('.simulatorContent').clientHeight`),
    'largest fitting device zoom'
  )
  assert.equal(await page('screen.width'), 390)
  const deviceInfo = async () => {
    const info = await shell("window.larto.invoke('devices:systemInfo')")
    await click('.systemPanel > button')
    await until(() => shell("!!document.querySelector('.systemSummary')"), 'device info visible')
    await until(
      () =>
        shell(
          `document.querySelector('.systemSummary dd.viewSize').textContent === '${info.windowWidth} × ${info.windowHeight}'`
        ),
      'CSS viewport in panel'
    )
    assert.ok(
      await shell(`(()=>{
      const panel=document.querySelector('.systemPanel [role=dialog]')
      const rect=panel.getBoundingClientRect()
      const column=panel.closest('.simulatorColumn').getBoundingClientRect()
      return panel.scrollWidth===panel.clientWidth && rect.left>=column.left && rect.right<=column.right && rect.bottom<innerHeight
    })()`)
    )
    const { errMsg, ...actual } = await page(
      "new Promise(r=>WebViewJavascriptBridge.callHandler('getSystemInfo',{},r))"
    )
    assert.equal(errMsg, 'getSystemInfo:ok')
    assert.deepEqual(actual, info)
    await click('.systemTitle button')
    await click('.systemActions button')
    await until(() => readClipboard() === JSON.stringify(info, null, 2), 'copy system info as JSON')
    await shell(
      "document.querySelector('.systemActions button').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
    )
    await until(
      () =>
        shell(
          "!document.querySelector('.systemSummary') && document.activeElement.matches('.systemPanel>button')"
        ),
      'device info returns focus'
    )
    return info
  }
  const phone = await deviceInfo()
  assert.deepEqual(
    [phone.windowWidth, phone.windowHeight, phone.statusBarHeight, phone.safeArea.bottom],
    [390, 753, 47, 824]
  )
  const nav = async (method, params) => {
    assert.equal(await page(`callBridge('${method}',${JSON.stringify(params)})`), method + ':ok')
  }
  const buttons = (side, count) =>
    until(
      () => shell(`document.querySelectorAll('.navigator .${side} .navBtn').length===${count}`),
      `${side} navigation buttons: ${count}`
    )
  await nav('biz.navigation.setRight', { show: false })
  await buttons('right', 0)
  await buttons('left', 2)
  await nav('setNavigationInfo', { showLeft: false, showRight: true })
  await buttons('left', 0)
  await buttons('right', 1)
  await nav('biz.navigation.setLeft', { text: 'Keep', isShowIcon: false, control: true })
  await buttons('left', 1)
  assert.ok(await shell("!document.querySelector('.navigator .left svg')"))
  const mobileStart = guest.getURL()
  await guest.executeJavaScript(
    `window.leftClicks = 0
    document.addEventListener('onLeftNavigationBarClick', () => leftClicks++)
    history.pushState({}, '', '#mobile')`,
    true
  )
  await until(() => shell("address.value.endsWith('#mobile')"), 'mobile route')
  await click('.navigator .left button')
  await until(() => page('leftClicks===1'), 'controlled JSAPI button')
  assert.equal(guest.getURL(), new URL('#mobile', mobileStart).href)
  await click('[data-history=back]')
  await until(
    async () =>
      guest.getURL() === mobileStart &&
      (await shell("!document.querySelector('[data-history=forward]').disabled")),
    'mobile workspace back'
  )
  assert.equal(await page('leftClicks'), 1)
  assert.equal(await shell("document.querySelector('.navigator .left').textContent"), 'Keep')
  await nav('setNavigationBar', { right: { items: [] } })
  await buttons('right', 0)
  assert.equal(await shell("document.querySelector('.navigator .left').textContent"), 'Keep')
  await nav('setNavigationBar', { left: { items: [] } })
  await until(() => shell("!!document.querySelector('.navigator .left svg')"), 'iOS system back')
  await click('.devicePicker > button')
  await until(() => shell("!!document.querySelector('.devicePicker input')"), 'device search')
  const queryDevice = (query) =>
    shell(`{
    const field=document.querySelector('.devicePicker input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(query)})
    field.dispatchEvent(new Event('input',{bubbles:true}))
  }`)
  await queryDevice('no-such-device')
  await until(
    () => shell("!!document.querySelector('.devicePicker [role=status]')"),
    'empty device search'
  )
  for (const [query, id] of [
    ['iPhone 14 Plus', 'iphone-13-pro-max'],
    ['iphone17promax', 'iphone-16-pro-max'],
    ['安卓 731×411', 'nexus-5x'],
    ['DPR 2.6', 'nexus-5x'],
    ['macOS', 'pc-mac']
  ]) {
    await queryDevice(query)
    assert.equal(
      await shell(
        "[...document.querySelectorAll('.devicePicker [data-device]')].map(x=>x.dataset.device).join(',')"
      ),
      id,
      query
    )
  }
  await queryDevice('iPhone 402 × 874')
  await until(
    () =>
      shell(
        "!!document.querySelector('[data-device=iphone-17-pro]') && !document.querySelector('[data-device=pc-mac]')"
      ),
    'device name and screen dimensions'
  )
  await shell(
    "document.querySelector('.devicePicker input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
  )
  await until(
    () => shell("!document.querySelector('.devicePicker input')"),
    'device picker dismissed'
  )
  const switchDevice = async (id) => {
    let loaded = false
    guest.once('did-finish-load', () => {
      loaded = true
    })
    if (id === 'ipad-pro') {
      await click('.quickTrigger')
      await click('#quick-devices')
      await click('#quick-ipad-pro')
    } else if (id === 'pc-mac') {
      await click('.simulatorChrome .wide > button')
      await until(
        () => shell("!!document.querySelector('.devicePicker input')"),
        'reopen device search'
      )
      await queryDevice('mac OS')
      await until(
        () =>
          shell(
            "document.querySelectorAll('.devicePicker [data-device]').length===1 && !!document.querySelector('[data-device=pc-mac]')"
          ),
        'OS filter'
      )
      await shell(
        "document.querySelector('.devicePicker input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))"
      )
    } else {
      await click('.simulatorChrome .wide > button')
      await click(`[data-device="${id}"]`)
    }
    await until(() => loaded, 'device navigation ' + id, 20000)
    await until(() => page('typeof window.network==="function"'), 'device reload')
  }
  await verifyNavigation({
    guest,
    shell,
    page,
    until,
    intercept: (next) => {
      interceptDocument = next
    }
  })
  await switchDevice('ipad-pro')
  await buttons('right', 1)
  assert.equal(await shell("document.querySelector('.navigator .right').textContent"), 'More')
  console.log('navigation-policy-verified')
  const set = (patch) => shell(`window.larto.invoke('settings:set',${JSON.stringify(patch)})`)
  await set({ showDevTools: true, simulatorColumnWidth: 410 })
  win.setContentSize(1024, 640)
  await until(
    () =>
      shell(`document.querySelector('.simulatorContent').getBoundingClientRect().width===410 &&
    document.querySelector('.simulatorContent').getBoundingClientRect().height===554`),
    'short tablet canvas'
  )
  await verifyPageFind({ win, guest, shell, page, click, until, tablet: true })
  const before = win.getContentSize()
  const tabletFit = async (zoom = 38) => {
    await click('.zoomMenu > button')
    await click('.zoomMenu [role=menuitem]')
    await until(
      () =>
        shell(`(()=>{
      const c=document.querySelector('.simulatorContent')
      return document.querySelector('.zoomMenu > button').textContent.trim()==='${zoom}%' &&
        c.scrollHeight===c.clientHeight && c.scrollWidth===c.clientWidth
    })()`),
      'tablet fits on both axes'
    )
    assert.deepEqual(win.getContentSize(), before)
  }
  await tabletFit()
  await nav('updateMeta', { metas: [{ name: 'orientation', content: 'portrait' }] })
  await click('.rotateDevice')
  await until(
    () => page('innerWidth===1366 && innerHeight===960 && screen.orientation.angle===90'),
    'iPad ignores page locks'
  )
  await tabletFit(30)
  assert.equal((await shell("window.larto.invoke('devices:systemInfo')")).windowWidth, 1366)
  await click('.rotateDevice')
  await until(
    () => page('innerWidth===1024 && screen.orientation.angle===0'),
    'iPad returns to portrait'
  )
  await tabletFit()
  const tablet = await shell("window.larto.invoke('devices:systemInfo')")
  assert.deepEqual([tablet.windowWidth, tablet.windowHeight, tablet.pixelRatio], [1024, 1302, 2])
  assert.deepEqual(
    await page(`(()=>{
    const probe=document.createElement('div')
    probe.style.paddingBottom='env(safe-area-inset-bottom)'
    document.body.append(probe)
    const bottom=getComputedStyle(probe).paddingBottom
    probe.remove()
    return [innerWidth,innerHeight,screen.width,screen.height,devicePixelRatio,bottom]
  })()`),
    [1024, 1302, 1024, 1366, 2, '20px']
  )
  await verifyAutoFit({ win, guest, shell, page, click, set, until, profile })
  await set({ simulatorColumnWidth: 420 })
  assert.equal(await shell("window.larto.invoke('settings:get').then(s=>s.zoom)"), 38)
  assert.equal(JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).zoom, 75)
  await set({ showDevTools: false })
  await switchDevice('pc-mac')
  assert.equal(await shell("!!document.querySelector('.rotateDevice')"), false)
  await nav('updateMeta', { metas: [{ name: 'orientation', content: 'landscape' }] })
  await until(
    () => shell("document.querySelector('.zoomMenu > button').textContent.trim()==='75%'"),
    'manual zoom restored after tablet'
  )
  console.log('tablet-fit-verified')
  await page(`window.menuClicks=[]
    document.addEventListener('onMenuItemClick', e => menuClicks.push(e.detail))`)
  // An image-only sheet must also be reachable on the compact PC bar.
  const imageBase64 = await page("document.createElement('canvas').toDataURL()")
  const picture = { id: 'image', imageBase64 }
  await nav('biz.navigation.setMenu', { items: [picture] })
  await buttons('right', 1)
  await click('.navigator .right button')
  await until(
    () => shell("document.querySelector('.sheet img')?.naturalWidth===300"),
    'image-only menu'
  )
  await click('.sheet button')
  await until(() => page('menuClicks.length===1'), 'image-only menu selection')
  assert.deepEqual(await page('menuClicks.splice(0)'), [{ id: 'image', text: '' }])
  console.log('menu-image-verified')
  const action = { id: 'a', text: 'Action' }
  await nav('biz.navigation.setMenu', { items: [action] })
  await buttons('right', 1)
  const original = guest.getURL()
  const addresses = () => shell("window.larto.invoke('settings:get').then(s=>s.urlHistory)")
  const savedAddresses = await addresses()
  const historyAt = (url, forward) =>
    until(
      async () =>
        guest.getURL() === url &&
        !guest.isLoading() &&
        (await shell(`address.value===${JSON.stringify(url)} &&
      !document.querySelector('[data-history=back]').disabled &&
      document.querySelector('[data-history=forward]').disabled===${!forward}`)),
      'toolbar history at ' + new URL(url).pathname + new URL(url).hash
    )
  const samePage = new URL('#same-page', original).href
  // Model a user opening a route. Chromium may skip a gesture-free pushState on Back.
  await guest.executeJavaScript("history.pushState({}, '', '#same-page')", true)
  await historyAt(samePage, false)
  await click('[data-history=back]')
  await historyAt(original, true)
  await click('[data-history=forward]')
  await historyAt(samePage, false)
  await page("history.replaceState({}, '', '#renamed')")
  await historyAt(new URL('#renamed', original).href, false)
  const shortcut = (contents, back, extra = {}) => {
    const mac = process.platform === 'darwin'
    let used = false
    contents.emit(
      'before-input-event',
      {
        preventDefault() {
          used = true
        }
      },
      {
        type: 'keyDown',
        meta: mac,
        alt: !mac,
        code: (mac ? 'Bracket' : 'Arrow') + (back ? 'Left' : 'Right'),
        ...extra
      }
    )
    return used
  }
  assert.equal(shortcut(guest, true, { isComposing: true }), false)
  assert.equal(shortcut(win.webContents, true, { shift: true }), false)
  assert.equal(shortcut(guest, true), true)
  await historyAt(original, true)
  assert.equal(shortcut(win.webContents, false), true)
  await historyAt(new URL('#renamed', original).href, false)
  assert.deepEqual(await addresses(), savedAddresses)
  // Submitting just a new hash through the address bar also keeps the JSAPI menu.
  await shell(`focusAddress()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(address,${JSON.stringify(samePage)})
    address.dispatchEvent(new Event('input',{bubbles:true}))`)
  await until(async () => (await shell('address.value')) === samePage, 'hash address')
  await shell("press('Enter')")
  await historyAt(samePage, false)
  await click('.navigator .right button')
  await click('.sheet button')
  await until(() => page('menuClicks.length===1'), 'menu selection')
  assert.deepEqual(await page('menuClicks'), [action])
  await nav('setNavigationInfo', { showRight: false })
  await buttons('right', 0)
  await nav('setNavigationInfo', { showRight: true })
  await buttons('right', 1)
  await click('.navigator .right button')
  await click('.sheet .cancel')
  await until(() => shell("!document.querySelector('.sheet')"), 'menu cancelled')
  assert.deepEqual(await page('menuClicks'), [action])
  await set({ showDevTools: true, simulatorColumnWidth: 410 })
  await nav('biz.navigation.setLeft', { text: 'Page settings', isShowIcon: false, control: true })
  await nav('biz.navigation.setRight', { text: 'Save for later', show: true, control: true })
  await until(
    () =>
      shell(`(()=>{
    const bar=document.querySelector('.simulatorBar')
    const name=bar.querySelector('.deviceName')
    const items=[...bar.querySelectorAll('button')]
    return bar.clientWidth===410 && name.scrollWidth<=name.clientWidth &&
      bar.querySelectorAll('.navBtn').length===2 && items.every(b=>{
        const r=b.getBoundingClientRect()
        return r.width>20 && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===b
      })
  })()`),
    'compact PC controls and both page actions remain clickable'
  )
  await click('.toggleBackground')
  await until(
    () => shell("!!document.querySelector('.simulatorBar .navigator[inert]')"),
    'background locks PC page actions'
  )
  await click('.guestBackground button')
  await until(
    () =>
      shell(
        "document.activeElement.matches('.toggleBackground')&&!document.querySelector('.navigator[inert]')"
      ),
    'focus returns after restoring PC'
  )
  await set({ showDevTools: false, simulatorColumnWidth: 420 })
  // Closing the dock expands a responsive PC. The settings acknowledgement
  // can precede both the ResizeObserver and the guest's CDP update.
  await until(async () => {
    const width = await shell(`!document.querySelector('.debugWorkspace') &&
      document.querySelector('.simulatorContent').clientWidth - 40`)
    return (
      width > 0 &&
      page(`innerWidth===${width} && screen.width===innerWidth && screen.height===innerHeight`)
    )
  }, 'responsive PC fills the column before search')
  const responsiveSize = await page('[innerWidth,innerHeight,performance.timeOrigin]')
  await shell(`(()=>{
    const field=document.querySelector('.urlbox input')
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'https://draft.test/uncommitted')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  win.webContents.send('shell:command', { type: 'findInPage', action: 'open' })
  await until(
    () => shell("document.activeElement.matches('.pageFind input')"),
    'search in responsive PC'
  )
  assert.deepEqual(await page('[innerWidth,innerHeight,performance.timeOrigin]'), responsiveSize)
  await guest.loadURL(new URL('/redirect', original).href)
  await historyAt(new URL('/missing?private=redirect', original).href, false)
  await until(
    () => shell("!document.querySelector('.pageFind')"),
    'clear search on document change'
  )
  await buttons('right', 0)
  await click('[data-history=back]')
  await historyAt(samePage, true)
  await until(() => page('typeof window.network==="function"'), 'page restored after redirect')
  await buttons('right', 0)
  console.log('browser-history-verified')
  const matchesScreen = () => page('innerWidth===screen.width && innerHeight===screen.height')
  await until(matchesScreen, 'PC responsive metrics')
  const readSize = () => shell("window.larto.invoke('settings:get').then(s=>s.pcViewport)")
  const changeWidth = (value) =>
    shell(`{
    const field=document.querySelector('.pcSize input')
    field.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)})
    field.dispatchEvent(new Event('input',{bubbles:true}))
    field.dispatchEvent(new FocusEvent('focusout',{bubbles:true}))
  }`)
  await changeWidth(await shell("document.querySelector('.pcSize input').value"))
  await changeWidth('')
  await until(() => shell("!!document.querySelector('.pcSize input').value"), 'empty size restored')
  assert.equal(await readSize(), null)
  const width = await page('innerWidth')
  // In an occluded window Chromium can postpone a native widget resize indefinitely.
  // CDP, the actual page and getSystemInfo must still agree before it is shown again.
  win.hide()
  await changeWidth('640')
  await until(
    async () =>
      (await readSize())?.width === 640 && (await page('innerWidth===640 && screen.width===640')),
    'fixed PC width'
  )
  assert.equal((await shell("window.larto.invoke('devices:systemInfo')")).windowWidth, 640)
  win.showInactive()
  const fixed = await deviceInfo()
  assert.equal(fixed.screenWidth, 640)
  assert.equal(fixed.platform, 'darwin')
  assert.ok(!Object.hasOwn(fixed, 'statusBarHeight'))
  await click('.pcChrome button')
  await until(
    async () =>
      !(await readSize()) && (await page('innerWidth')) === width && (await matchesScreen()),
    'PC fit at 75%'
  )
  await until(
    async () => (await shell("window.larto.invoke('devices:systemInfo')")).windowWidth === width,
    'PC fit reflected in system info'
  )
  const responsive = await deviceInfo()
  assert.equal(responsive.windowWidth, width)
  assert.ok(!Object.hasOwn(responsive, 'safeArea'))
  console.log('device-info-verified')
  await click('.zoomMenu > button')
  await click('.zoomMenu [data-zoom="100"]')
  await until(
    () => shell("document.querySelector('.zoomMenu > button').textContent.trim()==='100%'"),
    '100% PC zoom'
  )
  await until(
    () =>
      shell(
        "document.querySelector('.gadgetBox').getBoundingClientRect().bottom<=document.querySelector('.pcChrome').getBoundingClientRect().top"
      ),
    'PC fields outside the page'
  )
  await verifyImages({ win, page, shell, until, profile, pc: true })
  await switchDevice('iphone-13')
  await click('.navigator .right button')
  await until(() => shell("!!document.querySelector('.sheet')"), 'fresh document menu')
  assert.equal(await shell("document.querySelectorAll('.sheet button:not(.cancel)').length"), 1)
  await click('.sheet .cancel')
  console.log('navigation-verified')
  await verifyImages({ win, page, shell, until, profile, pc: false })
}

async function verifyInspector(win, guest, shell, page, dismiss, readClipboard) {
  const click = (selector) => shell(`document.querySelector('${selector}').click()`)
  const match = (selector) =>
    until(() => shell(`!!document.querySelector('${selector}')`), selector)
  const settings = (patch) => shell(`window.larto.invoke('settings:set',${JSON.stringify(patch)})`)
  const nativeView = () =>
    win.contentView.children.find((view) => view.webContents?.getURL().startsWith('devtools:'))
  // isDevToolsOpened() stays false with a custom WebContentsView. Wait for
  // Chromium's event separately from the ordinary visibility deadline.
  let connected = false
  const onOpen = () => {
    connected = true
  }
  guest.once('devtools-opened', onOpen)
  try {
    await settings({ showDevTools: true })
    await until(() => connected, 'initial Chromium inspector startup', 90_000)
  } finally {
    guest.off('devtools-opened', onOpen)
  }
  const dt = await until(() => nativeView()?.getVisible() && nativeView(), 'initial DevTools')
  await click('#tab-jsapi')
  await until(() => !dt.getVisible(), 'native frontend out of the way')
  await match('.traceRows [data-route=fixed]')
  await match('.traceRows [data-route=files]')
  await click('.traceRows [data-route=files]')
  await match('.traceDetail[data-hint=filePath]')
  await settings({
    mockRules: [
      { apiName: 'getNetworkType', enable: false },
      { apiName: 'getNetworkType', response: { status: 'fail' } }
    ]
  })
  const targets = await shell("window.larto.invoke('jsapi:mockTargets')")
  assert.deepEqual(targets.ruleNumbers, [2])
  // Deliver a delayed diagnostic from a departed document, then a real current hit.
  await shell(`document.querySelector('webview').dispatchEvent(Object.assign(
    new Event('ipc-message'), {channel:'larto:jsapi',args:[{
      kind:'ruleHit',documentId:'departed-document',method:'oldDocumentRule',
      pageRule:false,ruleNumber:2,ruleRevision:${targets.revision},ok:true,errorCode:null
    }]})
  )`)
  await until(
    async () => (await page('network()')) === 'getNetworkType:fail',
    'rule after a disabled entry'
  )
  await match('.traceRows [data-route=rule]')
  assert.ok(
    await shell("document.querySelector('.traceRows [data-route=rule]').textContent.includes('#2')")
  )
  assert.equal(
    await shell("document.querySelector('.traceRows').textContent.includes('oldDocumentRule')"),
    false
  )
  await click('.traceRows [data-route=rule]')
  await match('.traceEditRule')
  assert.match(await shell("document.querySelector('.traceEditRule').textContent"), /#2/)
  await click('.traceEditRule')
  await match('.ruleEditor [data-result=fail][aria-pressed=true]')
  assert.equal(await shell("document.querySelector('#rule-method').value"), 'getNetworkType')
  await dismiss()
  await until(() => shell("!document.querySelector('.ruleEditor')"), 'back to the original hit')
  const engine = await until(
    () => shell("document.querySelector('.tracePanel')?.dataset.source"),
    'diagnostic engine'
  )
  if (process.env.LARTO_DISABLE_RUST_SIDECAR === '1') assert.equal(engine, 'TypeScript')
  const invoke = (name, args = {}) =>
    page(
      `new Promise(r=>WebViewJavascriptBridge.callHandler(${JSON.stringify(name)},${JSON.stringify(args)},r))`
    )
  await invoke('updateMeta', {
    metas: [
      { name: 'slideToClose', content: 'false' },
      { name: 'secret-sentinel', content: 'secret-sentinel' }
    ]
  })
  await invoke('pageshow', {
    persisted: false,
    navigationType: 1,
    meta: [],
    navigationBarConfig: { title: 'secret-sentinel' }
  })
  await invoke('visibilitychange', { visibilityState: 'hidden' })
  await click('[data-filter=pages]')
  await match('.traceLocate')
  assert.equal(await shell("!!document.querySelector('.traceDetail,.traceEditRule')"), false)
  await click('.traceLocate')
  await match('.traceEditRule')
  assert.ok(
    await shell("document.activeElement.matches('.traceRows [data-route=rule][aria-pressed=true]')")
  )
  await click('.traceLatest')
  await click('[data-filter=pages]')
  await until(
    () =>
      shell("document.querySelectorAll('.traceRows [data-route=page][data-state=ok]').length===3"),
    'three SDK events'
  )
  await match('.traceDetail[data-hint=page] [data-source=tag]')
  await match('.traceSummary:disabled')
  assert.equal(
    await shell("document.querySelector('.tracePanel').textContent.includes('secret-sentinel')"),
    false
  )
  await click('[data-filter=all]')
  for (const [name, args] of [
    ['pageshow', { persisted: 'false' }],
    ['visibilitychange', { visibilityState: 'invalid' }],
    ['updateMeta', { metas: [null] }],
    ['showActionSheet', { itemList: [{ text: 'invalid' }] }],
    ['showActionSheet', { itemList: Array(7).fill('test') }],
    ['device.notification.confirm', { buttonLabels: [{}] }],
    ['device.notification.prompt', { buttonLabels: [1] }],
    ['previewImage', { urls: ['/a'], current: 1 }],
    ['previewImage', { urls: [{}] }],
    ['previewImage', { urls: ['file:///unavailable.png'] }],
    ['previewImage', { urls: ['/a'], header: { Cookie: 'blocked' } }],
    ['previewImage', { urls: ['/a'], shouldShowSaveOption: 'false' }],
    ['showModal', {}]
  ])
    assert.equal((await invoke(name, args)).errorCode, 104, name)
  assert.equal((await invoke('config', { signature: 'secret-sentinel' })).errorCode, 99991691)
  await match('.configStatus[data-state=failed]')
  await click('.configStatus')
  await match('.traceDetail[data-hint=login]')
  await match('.traceAuthFields[data-issues=true]')
  await click('.traceCopyAuth')
  await until(() => readClipboard()?.includes('99991691'), 'safe config summary')
  assert.match(readClipboard(), /config.*99991691/)
  assert.match(readClipboard(), /appId, timestamp, nonceStr, jsApiList/)
  assert.doesNotMatch(readClipboard(), /secret-sentinel|signature|https?:/)
  await match('.traceLogin')
  assert.equal(await shell("!!document.querySelector('.traceMockRule, .traceEditRule')"), false)
  assert.equal(await shell("document.querySelectorAll('.traceRows button').length"), 1)
  await click('.traceLatest')
  await click('.traceFilters [data-filter=all]')
  await invoke('$syncMockList', {
    mockList: [
      {
        apiName: 'getNetworkType',
        response: {
          status: 'fail',
          data: [{ json: { errorCode: 99991691, token: 'secret-sentinel' } }]
        }
      }
    ]
  })
  assert.equal((await invoke('getNetworkType')).errorCode, 99991691)
  await match('.traceDetail[data-hint=pageRule]')
  assert.ok(
    await shell(
      "!document.querySelector('.traceCopyAuth,.traceLogin,.traceAuthFields,.traceEditRule')"
    )
  )
  assert.equal(
    await shell("document.querySelector('.tracePanel').textContent.includes('secret-sentinel')"),
    false
  )
  await shell(
    "document.querySelector('.traceRows button').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))"
  )
  await match('.traceDetail[data-hint=login]')
  const search = (term) =>
    shell(`{
    const el=document.querySelector('.traceActions input[type=search]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(term)})
    el.dispatchEvent(new Event('input',{bubbles:true}))
  }`)
  await search('99991691')
  await until(
    () => shell("document.querySelectorAll('.traceRows button').length===2"),
    'search by code'
  )
  const traceCounts = () =>
    shell(
      "[...document.querySelectorAll('.traceFilters [data-filter] span')].map(e=>Number(e.textContent))"
    )
  // The same code occurs in a page rule and real authentication.
  assert.deepEqual(await traceCounts(), [2, 2, 1, 1, 0, 0])
  await click('.traceActions button:first-of-type')
  const summary = '.callSummary[data-source=' + engine + ']'
  const configId = await shell(
    "document.querySelector('.traceRows [data-route=config]').dataset.id"
  )
  await click('.traceSummary')
  await match(summary + ' .callGroup')
  assert.equal(await shell("document.querySelectorAll('.callGroup').length"), 2)
  assert.equal(await shell("document.querySelectorAll('.callLongest').length"), 1)
  assert.doesNotMatch(
    await shell("document.querySelector('.callSummary').textContent"),
    /secret-sentinel/
  )

  await click('#tab-console')
  await match('#panel-console:not([hidden])')
  assert.equal(
    (
      await invoke('requestAccess', {
        appID: 'secret-sentinel',
        scopeList: [],
        state: 'secret-sentinel'
      })
    ).errorCode,
    99991691
  )
  await click('#tab-jsapi')
  await match(summary + ' .traceQueued')
  assert.equal(await shell("document.querySelectorAll('.callGroup').length"), 2)
  await click('.callLongest')
  await match('.traceRows [data-route=config][aria-pressed=true]')
  assert.equal(await shell('document.activeElement.dataset.id'), configId)
  await match('#panel-jsapi:not([hidden]) .traceActions button[aria-pressed=true]')
  assert.equal(
    await shell("document.querySelector('.traceActions input[type=search]').value"),
    '99991691'
  )
  assert.equal(await shell("document.querySelector('.traceDetail code').textContent"), 'config')
  assert.equal(await shell("document.querySelectorAll('.traceRows button').length"), 2)
  await click('.traceActions button:first-of-type')
  await match('.traceRows [data-route=auth]')
  await click('.traceRows [data-route=auth]')
  await match('.traceAuthFields[data-issues=false]')
  await click('.traceCopyAuth')
  await until(() => readClipboard()?.includes('requestAccess'), 'safe requestAccess summary')
  assert.match(readClipboard(), /appID, scopeList/)
  assert.doesNotMatch(readClipboard(), /secret-sentinel|https?:/)
  assert.deepEqual(await traceCounts(), [3, 3, 2, 1, 0, 0])
  const names = () =>
    shell("[...document.querySelectorAll('.traceRows button code')].map(e=>e.title)")
  await click('.traceContext')
  await match('.traceLoadAuth[aria-pressed=true]')
  assert.deepEqual(await names(), ['config', 'requestAccess'])
  assert.ok(
    await shell("document.activeElement.matches('.traceRows [data-route=auth][aria-pressed=true]')")
  )
  await click('.traceLoad')
  await match('.traceLoad[aria-pressed=true]')
  const order = await names()
  assert.ok(
    order.indexOf('config') < order.lastIndexOf('getNetworkType') &&
      order.lastIndexOf('getNetworkType') < order.indexOf('requestAccess')
  )
  assert.doesNotMatch(
    await shell("document.querySelector('.tracePanel').textContent"),
    /secret-sentinel/
  )
  await shell(
    "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))"
  )
  await match('.traceRows [data-route=auth][aria-pressed=true]')
  assert.equal(await shell("document.querySelector('.traceActions input').value"), '99991691')
  assert.deepEqual(await traceCounts(), [3, 3, 2, 1, 0, 0])
  await search('getnetworkTYPE')
  await match('.traceRows [data-route=rule]')
  await match('.traceLocate')
  assert.equal(
    await shell(
      "!!document.querySelector('.traceDetail,.traceCopyAuth,.traceEditRule,.traceRows [aria-pressed=true]')"
    ),
    false
  )
  await click('.traceLocate')
  await match('.traceRows [data-route=auth][aria-pressed=true]')
  assert.equal(
    await shell("document.querySelector('.traceDetail code').textContent"),
    'requestAccess'
  )
  assert.ok(await shell("document.activeElement.matches('.traceRows [data-route=auth]')"))
  await click('.configStatus')
  await search('requestAccess')
  await match('.traceLocate')
  assert.equal(await shell("!!document.querySelector('.traceCopyAuth')"), false)
  await search('')
  await match('.traceRows [data-route=config][aria-pressed=true]')
  await click('.traceCopyAuth')
  await until(() => readClipboard()?.startsWith('config '), 'restored original config')
  await click('.traceLatest')
  await click('.traceFilters [data-filter=all]')
  console.log('trace-restore-verified')
  await search('')
  await click('.traceRows [data-route=rule]')
  await match('.traceDetail[data-hint=rule] button')
  await verifyRuleEditor({
    win,
    holdNextSave: () => {
      pendingMockSave = { sent: Promise.withResolvers(), resume: Promise.withResolvers() }
      return pendingMockSave
    },
    failNextSave: () => {
      failMockSave = true
    },
    shell,
    page,
    click,
    match,
    dismiss,
    until,
    invoke,
    settings,
    profile
  })
  await match('#add-mock-rule')
  await dismiss()
  await until(() => shell("!document.querySelector('.modal')"), 'return from debug settings')
  await verifyMethodCatalog({
    shell,
    page,
    invoke,
    settings,
    until,
    match,
    click,
    dismiss,
    search,
    readClipboard
  })
  assert.equal(dt.getVisible(), false)
  await click('#tab-devtools')
  await until(() => dt.getVisible(), 'return to existing DevTools')
  assert.equal(nativeView(), dt)
  await until(async () => {
    try {
      return !(await dt.webContents.capturePage()).isEmpty()
    } catch {
      return false
    }
  }, 'painted native frontend')
  await shell(
    "document.querySelector('#tab-devtools').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))"
  )
  await match('.tracePanel')
  await until(() => !dt.getVisible(), 'keyboard switch to JSAPI')
  await settings({ simulatorColumnWidth: 2000 })
  await until(
    () => shell("document.querySelector('.tracePanel').clientWidth<=310"),
    'narrow inspector'
  )
  assert.ok(
    await shell(`(()=>{
    const items=[...document.querySelectorAll('.tracePanel .traceActions label,.tracePanel .traceActions button')]
    const top=items[0].getBoundingClientRect().top
    return items.every(el=>Math.abs(el.getBoundingClientRect().top-top)<8)
  })()`)
  )
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.tracePanel,.traceActions,.traceFilters,.traceRows')].every(e=>e.scrollWidth<=e.clientWidth)"
    )
  )
  await click('.traceLatest')
  await click('.traceFilters [data-filter=all]')
  assert.equal((await invoke('onNetworkStatusChange', {})).errMsg, 'onNetworkStatusChange:ok')
  await match('.traceNetwork [data-listening=true]')
  await click('.traceNetwork [data-profile="4g"]')
  await match('.traceNetwork [data-profile="4g"][aria-pressed=true]:enabled')
  assert.equal((await invoke('getConnectedWifi', {})).errno, 1506001)
  await match('.traceRows code[title=getConnectedWifi]')
  await click('.traceRows code[title=getConnectedWifi]')
  await match('[data-at-network="4g"]')
  await click('.traceNetwork [data-profile=normal]')
  await match('.traceNetwork [data-profile=normal][aria-pressed=true]:enabled')
  await match('[data-at-network="4g"]')
  // The pinned failure remains in view as fresh SDK calls are added.
  await page("Promise.all(Array.from({length:18},()=>callBridge('getWifiStatus',{})))")
  await until(
    () => shell("document.querySelectorAll('.traceRows code[title=getWifiStatus]').length>=18"),
    'network burst'
  )
  assert.ok(
    await shell(`(()=>{
    const list=document.querySelector('.traceRows'), bounds=list.getBoundingClientRect()
    const current=list.querySelector('[aria-pressed=true]').getBoundingClientRect()
    return current.top>=bounds.top-1 && current.bottom<=bounds.bottom+1 &&
     [...document.querySelectorAll('.traceDetail,.traceNetwork,.traceNetwork button')].every(e=>e.scrollWidth<=e.clientWidth)
  })()`)
  )
  await shell(
    "(()=>{const el=document.querySelector('.traceRows');el.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:-200}));el.scrollTop=0})()"
  )
  await invoke('offNetworkStatusChange', {})
  await match('.traceRows code[title=offNetworkStatusChange]')
  assert.equal(await shell("document.querySelector('.traceRows').scrollTop"), 0)
  await match('.traceNetwork [data-listening=false]')
  await click('.traceLatest')
  await click('.traceFilters [data-filter=all]')
  assert.equal(
    (await invoke('enableAccelerometer', { enable: true })).errMsg,
    'enableAccelerometer:ok'
  )
  await match('.traceDetail .accelHeader input:enabled')
  await click('.traceDetail .accelHeader input')
  await match('.traceDetail .accelControl[data-state=active]')
  await click('.traceDetail [data-motion=tilt]')
  await match('.traceDetail [data-motion=tilt][aria-pressed=true]')
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.traceDetail,.traceDetail .accelControl,.traceDetail .accelModes,.traceDetail .accelAxis')].every(el=>el.scrollWidth<=el.clientWidth)"
    )
  )
  await invoke('enableAccelerometer', { enable: false })
  await match('.traceDetail .accelControl[data-state=idle]')
  await click('.traceDetail .accelHeader input')
  await match('.traceDetail .accelHeader input:not(:checked)')
  // Operating the following live row should pin it, even in a narrow inspector.
  await click('.traceLatest')
  await click('.traceFilters [data-filter=all]')
  await invoke('startCompass', {})
  await match('.traceDetail .compassHeader input:enabled')
  await click('.traceDetail .compassHeader input')
  await match('.traceDetail .compassControl[data-state=active]')
  await invoke('stopCompass', {})
  await match('.traceRows code[title=stopCompass]')
  assert.equal(
    await shell("document.querySelector('.traceDetail code').textContent"),
    'startCompass'
  )
  await match('.traceDetail .compassControl[data-state=idle]')
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.traceDetail,.traceDetail .compassBody,.traceDetail .compassModes')].every(el=>el.scrollWidth<=el.clientWidth)"
    )
  )
  await click('.traceDetail .compassHeader input')
  await click('.traceLatest')
  await click('.traceFilters [data-filter=all]')
  // Compare the document and the calling URL at dispatch. Restore the URL
  // synchronously so reading webview.getURL() later cannot pass this check.
  await click('.traceFilters [data-filter=auth]')
  const address = await page('location.href')
  const authAt = (kind) =>
    page(`(()=>{
      const original=location.href
      const target=new URL(performance.getEntriesByType('navigation')[0].name)
      if ('${kind}'==='path') target.pathname+='/order'
      if ('${kind}'==='query') target.search+='&case=advice-sentinel&case=%23'
      target.hash='advice-sentinel'
      history.replaceState(history.state,'',target)
      try {
        return new Promise(resolve=>WebViewJavascriptBridge.callHandler('config',{
          appId:'advice-sentinel',signature:'advice-sentinel',nonceStr:'advice-sentinel',
          timestamp:'${kind}'==='path'?Math.trunc(Date.now()/1000):Date.now(),jsApiList:[]
        },resolve))
      } finally { history.replaceState(history.state,'',original) }
    })()`)
  const authNotes = () =>
    shell("[...document.querySelectorAll('[data-auth-note]')].map(e=>e.dataset.authNote)")
  assert.equal((await authAt('hash')).errorCode, 99991691)
  await match('.traceRows button:first-child[data-route=config][aria-pressed=true]')
  await match('.traceDetail[data-hint=login] .traceAuthFields[data-issues=false]')
  assert.deepEqual(await authNotes(), [])
  assert.equal((await authAt('query')).errorCode, 99991691)
  await match('[data-auth-note=routeQuery]')
  assert.deepEqual(await authNotes(), ['routeQuery'])
  assert.equal(
    (
      await invoke('requestAccess', {
        appID: 'advice-sentinel',
        scopeList: [],
        state: { private: 'advice-sentinel' }
      })
    ).errorCode,
    99991691
  )
  await match('.traceDetail[data-hint=login] [data-auth-note=ignoredState]')
  assert.deepEqual(await authNotes(), ['ignoredState'])
  assert.equal((await authAt('path')).errorCode, 99991691)
  await match('.traceDetail[data-hint=login] [data-auth-note=clockSeconds]')
  assert.deepEqual(await authNotes(), ['clockSeconds', 'routePath'])
  assert.equal(await page('location.href'), address)
  assert.equal(await shell("document.querySelector('.tracePanel').dataset.source"), engine)
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.traceDetail,.traceAuthNotes')].every(e=>e.scrollWidth<=e.clientWidth)"
    )
  )
  await click('.traceCopyAuth')
  await until(() => readClipboard()?.includes('milliseconds'), 'copy clock advice')
  assert.match(readClipboard(), /config.*99991691/)
  assert.match(readClipboard(), /path changed/)
  assert.doesNotMatch(readClipboard(), /advice-sentinel|https?:|\d{10,}/)
  await click('.traceFilters [data-filter=all]')
  await settings({ simulatorColumnWidth: null })
  const modal = invoke('showModal', { title: 'Confirm', confirmText: '', cancelText: '' })
  await match('.dlg .btns button')
  assert.deepEqual(
    await shell("[...document.querySelectorAll('.dlg .btns button')].map(b=>b.textContent)"),
    ['Cancel', 'OK']
  )
  await click('.dlg button:last-child')
  assert.equal((await modal).confirm, true)
  for (const accept of [false, true]) {
    const prompt = invoke('showPrompt', { title: 'Input', maxLength: 2 })
    await match('.dlg input')
    assert.equal(await shell("document.querySelector('.dlg input').maxLength"), 2)
    await shell(`{
      const el=document.querySelector('.dlg input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'QA')
      el.dispatchEvent(new Event('input',{bubbles:true}))
    }`)
    await click('.dlg button:' + (accept ? 'last' : 'first') + '-child')
    const answer = await prompt
    assert.equal(answer.confirm, accept)
    assert.equal(answer.inputValue, accept ? 'QA' : undefined)
  }
  const sheet = invoke('showActionSheet', { itemList: ['First', 'Second'] })
  await match('.sheet button')
  await click('.sheet button:nth-of-type(2)')
  assert.equal((await sheet).tapIndex, 1)
  await invoke('showToast', { title: 'Wait', icon: 'loading', duration: 450, mask: true })
  await match('.overlay.masked')
  assert.equal(
    await shell("getComputedStyle(document.querySelector('.overlay.masked')).pointerEvents"),
    'auto'
  )
  await until(() => shell("!document.querySelector('.overlay.masked')"), 'loading timeout')
  await verifyFeedback({ shell, page, until, invoke, click, match })
  await click('.traceActions input[type=checkbox]')
  await invoke('authorize', { scope: 'scope.record' })
  await page("void callBridge('showModal',{title:'Pending',showCancel:false})")
  // The preceding sheet can still be pending in the last 250 ms snapshot.
  // Freeze only once this dialog has actually reached the inspector.
  await match('.traceRows button:first-child[data-state=pending] code[title=showModal]')
  await click('.traceActions button:first-of-type')
  await match('.traceActions button[aria-pressed=true]')
  const oldDocument = authDocument
  assert.ok(oldDocument)
  guest.reload()
  await until(
    () => !guest.isLoading() && page("typeof network==='function'"),
    'navigation cancels pending dialog'
  )
  // An invocation queued by the previous document cannot use the replacement's account.
  for (const method of ['config', 'requestAuthCode', 'requestAccess']) {
    const request = { method, params: {}, url: guest.getURL(), documentId: oldDocument }
    const result = await shell(
      "window.larto.invoke('jsapi:backend'," + JSON.stringify(request) + ')'
    )
    assert.equal(result.data.errorCode, 20047, method)
    assert.equal(result.authStop, 'cancelled')
    assert.ok(!('authStop' in result.data))
  }
  const staleFiles = {
    method: 'getSavedFileList',
    params: {},
    url: guest.getURL(),
    documentId: oldDocument
  }
  const staleResult = await shell(
    "window.larto.invoke('jsapi:backend'," + JSON.stringify(staleFiles) + ')'
  )
  assert.equal(staleResult.data.errno, 109)
  assert.equal(staleResult.fileIssue, 'inactive')
  assert.ok(!('fileIssue' in staleResult.data))
  await match('.traceRows [data-state=interrupted][data-current=false] code[title=showModal]')
  assert.ok(await shell("document.querySelector('.configStatus').disabled"))
  // A paused snapshot is reclassified locally during navigation.
  await click('.traceRows [data-current=false] code[title=authorize]')
  await match('.accessDetails[data-source=fixed]')
  await click('.traceContext')
  await match('.traceLoadAccess[aria-pressed=true]')
  await match('.traceRows [data-current=false][aria-pressed=true] code[title=authorize]')
  await match('.traceRows [data-current=false] code[title=config]')
  await click('.traceBack')
  await match('.traceActions button[aria-pressed=true]')
  await click('.traceRows [data-route=config][data-current=false]')
  await match('.traceDetail[data-hint=login] .traceCopyAuth')
  assert.ok(await shell("!document.querySelector('.traceLogin')"))
  assert.deepEqual(await authNotes(), ['clockSeconds', 'routePath'])
  console.log('trace-input-notes-verified')
  const beforeLogReset = await shell("window.larto.invoke('jsapi:logRevision')")
  await click('.traceActions button:last-of-type')
  await match('.traceEmpty')
  assert.ok((await shell("window.larto.invoke('jsapi:logRevision')")) > beforeLogReset)
  assert.equal((await invoke('getNetworkType')).errMsg, 'getNetworkType:fail')
  await click('.traceActions button:first-of-type')
  await match('.traceRows [data-route=rule]')
  await click('.traceActions input[type=checkbox]')
  assert.equal((await invoke('config', {})).errorCode, 99991691)
  await match('.configStatus[data-state=failed]')
  await click('.traceActions button:first-of-type')
  await click('#tab-console')
  guest.reload()
  await until(
    () =>
      shell(
        "!document.querySelector('.traceRows button') && document.querySelector('.configStatus').disabled"
      ),
    'drop unpreserved auth even on a hidden paused tab'
  )
  await until(
    () => !guest.isLoading() && page("typeof network==='function'"),
    'new document after hidden reset'
  )
  await click('#tab-jsapi')
  await match('#panel-jsapi:not([hidden]) .traceEmpty')
  await click('.traceActions button:first-of-type')
  // Expire a real rule hit while paused. The stale edit button must retire
  // without changing the frozen details to one of the newer requests.
  assert.equal((await invoke('getNetworkType')).errMsg, 'getNetworkType:fail')
  // Both the startup call and our explicit probe must be displayed before
  // freezing. Otherwise the pending probe is also a new entry.
  await until(
    () =>
      shell(
        "document.querySelectorAll('.traceRows [data-route=rule] code[title=getNetworkType]').length === 2"
      ),
    'both initial network calls'
  )
  assert.equal((await invoke('config')).errorCode, 99991691)
  await match('.configStatus[data-state=failed]')
  await click('.traceRows [data-route=rule]')
  await match('.traceEditRule')
  await click('.traceActions button[aria-pressed=false]')
  await match('.traceActions button[aria-pressed=true]')
  await page('Promise.all(Array.from({length:301},()=>network())).then(r=>r.length)')
  await match('.traceStaleRule')
  await until(
    () =>
      shell(
        "document.querySelector('.traceQueued')?.textContent === '301 new entries · 1 no longer available'"
      ),
    '301 new calls while paused with one dropped'
  )
  console.log('trace-retention-verified')
  assert.equal(await shell("!!document.querySelector('.traceLoss')"), false)
  await match('.configStatus[data-state=failed]')
  assert.equal(await shell("!!document.querySelector('.traceEditRule')"), false)
  await click('.traceActions button[aria-pressed=true]')
  await match('.traceExpired button')
  assert.equal(
    await shell("!!document.querySelector('.traceDetail,.traceRows [aria-pressed=true]')"),
    false
  )
  await click('.traceExpired button')
  await match('.traceRows [aria-pressed=true]')
  assert.ok(
    await shell(
      "document.activeElement.matches('.traceRows button:first-child[aria-pressed=true]')"
    )
  )
  await match('.configStatus[data-state=evicted]:disabled')
  const losses = () => shell("[...document.querySelectorAll('.traceLoss>*')].map(e=>e.textContent)")
  const lost = await losses()
  assert.deepEqual(lost, ['4 no longer retained', 'Failed 4', 'Auth 1'])
  assert.equal(
    await shell('!!document.querySelector(\'.traceCodes option[value="code:99991691"]\')'),
    false
  )
  const readingPosition = () =>
    shell(`(()=>{
    const list=document.querySelector('.traceRows')
    const top=list.getBoundingClientRect().top
    const row=[...list.querySelectorAll('button[data-id]')].find(r=>r.getBoundingClientRect().bottom>top)
    return [row.dataset.id,Math.round(row.getBoundingClientRect().top-top)]
  })()`)
  await shell(`(()=>{
    const list=document.querySelector('.traceRows')
    list.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:1003}))
    list.scrollTop=1003
    list.dispatchEvent(new Event('scroll'))
  })()`)
  const reading = await readingPosition()
  assert.ok(reading[1] < 0)
  const summaryKey = (key) =>
    shell(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'${key}'}))`
    )
  await click('.traceSummary')
  await match(summary + ' .callInspect')
  await click('.callInspect')
  assert.deepEqual(await losses(), lost)
  await match('.callOccurrences button')
  assert.equal(await shell("document.querySelectorAll('.callOccurrences button').length"), 300)
  await shell("document.querySelector('.callOccurrences button').focus()")
  await summaryKey('End')
  assert.ok(await shell("document.activeElement.matches('.callOccurrences button:last-child')"))
  await summaryKey('ArrowUp')
  assert.ok(
    await shell("document.activeElement.matches('.callOccurrences button:nth-last-child(2)')")
  )
  await summaryKey('Escape')
  await until(() => shell("document.activeElement.matches('.callInspect')"), 'restore group focus')
  await summaryKey('Escape')
  await until(() => shell("document.activeElement.matches('.traceSummary')"), 'restore stats focus')
  assert.deepEqual(await readingPosition(), reading)
  console.log('call-summary-verified', engine)
  const followed = () =>
    shell("document.querySelector('.traceRows [aria-pressed=true]')?.dataset.id")
  const head = await followed()
  await click('#tab-console')
  await match('#panel-console:not([hidden])')
  await click('#tab-jsapi')
  await match('#panel-jsapi:not([hidden])')
  assert.deepEqual(await readingPosition(), reading)
  await invoke('getNetworkType')
  await until(async () => Number(await followed()) > Number(head), 'live call with manual scroll')
  assert.deepEqual(await readingPosition(), reading)
  await click('.traceContext')
  await match('.traceBack')
  const frozen = await followed()
  await invoke('getNetworkType')
  await match('.traceQueued')
  assert.equal(await followed(), frozen)
  await click('.traceBack')
  await until(
    async () => Number(await followed()) > Number(frozen),
    'follow restored after comparison'
  )
  console.log('trace-reading-verified', engine)
  await click('.traceContext')
  await match('.traceBack')
  await click('.traceActions button:last-of-type')
  await match('.traceEmpty')
  assert.equal(
    await shell("!!document.querySelector('.traceDetail,.traceExpired,.traceBack')"),
    false
  )
  console.log('trace-filter-verified', engine)
  console.log('auth-diagnostics-verified', engine)
  await verifyCallbackDiagnostics({ page, shell, until, click, match, engine, readClipboard })
  assert.deepEqual(await losses(), [])
  const picker = dialog.showOpenDialog
  try {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
    assert.equal((await invoke('notAWebApi')).errorCode, 1001)
    assert.equal((await invoke('chooseVideo')).errorCode, 1301001)
  } finally {
    dialog.showOpenDialog = picker
  }
  await match('.traceCodes option[value="code:1301001"]')
  await search('1001')
  await until(async () => (await names()).length === 1, 'exact unsupported code')
  assert.deepEqual(await names(), ['notAWebApi'])
  await search('chooseVideo')
  await until(
    () => shell("document.querySelectorAll('.traceCodes optgroup option').length===1"),
    'picker follows method'
  )
  await shell(`(()=>{
    const picker=document.querySelector('.traceCodes')
    picker.value='code:1301001'
    picker.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  await until(
    () => shell("document.querySelector('.traceActions input').value==='chooseVideo code:1301001'"),
    'combine error code and method'
  )
  await match('.traceFilters [data-filter=all][aria-pressed=true]')
  assert.deepEqual(await names(), ['chooseVideo'])
  await search('')
  await until(async () => (await names()).length === 2, 'cleared numeric search')
  await click('.traceActions button:last-of-type')
  await match('.traceEmpty')
  console.log('trace-codes-verified', engine)
  // A replacement list reuses slot 1. Keep the two versions separate even
  // when the method is identical. Mocked page notices are still notices.
  for (const status of ['success', 'fail']) {
    await invoke('$syncMockList', {
      mockList: [
        { apiName: 'getNetworkType', response: { status } },
        { apiName: 'pageshow', response: { status: 'success' } }
      ]
    })
    await invoke('getNetworkType')
  }
  await invoke('pageshow', { persisted: false })
  await until(
    () => shell("document.querySelectorAll('.traceRows [data-route=pageRule]').length===3"),
    'replaced page rules'
  )
  await click('.traceSummary')
  await match(summary + ' .callGroup')
  assert.deepEqual(
    await shell("[...document.querySelectorAll('.callName code')].map(c=>c.textContent)"),
    ['getNetworkType', 'getNetworkType']
  )
  assert.equal(
    await shell(
      "new Set([...document.querySelectorAll('.callName small')].map(e=>e.textContent)).size"
    ),
    2
  )
  await shell("window.larto.invoke('jsapi:clearLog')")
  await match('.traceEmpty')
  assert.ok(await shell("document.activeElement.matches('.traceActions input[type=search]')"))
  await verifyPreservedAuth({
    guest,
    shell,
    page,
    invoke,
    click,
    match,
    authNotes,
    readClipboard,
    engine
  })
  await verifyPreviewDiagnostics({
    settlePartial: (complete) => {
      if (complete) partialPreview.end('!')
      else partialPreview.destroy()
      partialPreview = undefined
    },
    win,
    guest,
    invoke,
    shell,
    click,
    match,
    dismiss,
    until,
    engine
  })
  win.webContents.send('shell:command', { type: 'selectDevTools' })
  await until(() => nativeView()?.getVisible(), 'explicit select from MCP')
  await verifyConsole({ win, guest, page, shell, until, readClipboard, engine, activityReads })
  await verifyNetworkDock({
    win,
    guest,
    polls: () => networkPolls,
    activityReads,
    page,
    shell,
    until,
    readClipboard,
    engine,
    nativeView,
    click,
    settings,
    match
  })
  await verifySockets({
    server,
    guest,
    page,
    shell,
    click,
    match,
    until,
    settings,
    nativeView,
    engine
  })
  await settings({ showDevTools: false })
  await until(() => !nativeView(), 'inspector closed')
  console.log('inspector-verified', engine)
}

// API results and page delivery are independent. These calls hit the same
// failing settings rule. Only the callback target changes between requests.
async function verifyCallbackDiagnostics({
  page,
  shell,
  until,
  click,
  match,
  engine,
  readClipboard
}) {
  await click('.traceFilters [data-filter=all]')
  await shell(`(()=>{
    window.deliveryEvents=[]
    window.captureDelivery=e=>{
      const m=e.args[0]
      if(e.channel==='larto:jsapi' && ['ruleHit','invoke','callbackIssue'].includes(m?.kind))
        deliveryEvents.push(m)
    }
    document.querySelector('webview').addEventListener('ipc-message',captureDelivery)
  })()`)
  const order = await page(`(async()=>{
    const order=[]
    const issue=(args)=>WebViewJavascriptBridge.invoke({method:'getNetworkType',args})
    Object.defineProperty(window,'callback_sentinel',{configurable:true,get(){
      order.push('read')
      return ()=>{order.push('shared');return document.body}
    }})
    window.throw_sentinel=()=>{order.push('threw');throw Error('exception_sentinel')}
    window.late_sentinel=()=>order.push('stale')
    const both={onSuccess:'callback_sentinel',onFailed:'callback_sentinel'}
    issue(both)
    issue({onFailed:'missing_sentinel'})
    issue({onFailed:'throw_sentinel'})
    issue({onFailed:'late_sentinel'})
    window.late_sentinel=()=>{order.push('replaced');return Promise.resolve(document.body)}
    WebViewJavascriptBridge.callHandler('getNetworkType',both,()=>order.push('direct'))
    order.push('returned')
    await Promise.resolve()
    order.push('microtask')
    await new Promise(resolve=>setTimeout(()=>{order.push('timer');resolve()},0))
    delete window.callback_sentinel
    delete window.throw_sentinel
    delete window.late_sentinel
    return order
  })()`)
  assert.deepEqual(order, [
    'returned',
    'microtask',
    'read',
    'shared',
    'threw',
    'replaced',
    'direct',
    'timer'
  ])
  await until(
    () => shell("document.querySelectorAll('.traceRows .traceCallbackFlag').length===3"),
    'three independent delivery observations'
  )
  await match('.tracePanel[data-source=' + engine + '] .traceFilters [data-filter=callbacks]')
  assert.equal(
    await shell(
      "document.querySelectorAll('.traceRows [data-route=rule][data-state=failed]').length"
    ),
    5
  )
  await click('.traceFilters [data-filter=callbacks]')
  await until(
    () => shell("document.querySelectorAll('.traceRows button').length===3"),
    'only affected rows'
  )
  const affected = await shell(
    "[...document.querySelectorAll('.traceRows button')].map(b=>b.dataset.id)"
  )
  await click('.traceSummary')
  await match('.callGroup .callIssues')
  await click('.callInspect')
  await match('.callSubsets [data-subset=callbacks]')
  await click('.callSubsets [data-subset=callbacks]')
  await match('.callSubsets [data-subset=callbacks][aria-pressed=true]')
  assert.deepEqual(
    await shell("[...document.querySelectorAll('.callOccurrences button')].map(b=>b.dataset.id)"),
    affected
  )
  await click('.callOccurrences button:nth-child(2)')
  await match('.traceDetail [data-callback=missingFailure]')
  assert.equal(await shell('document.activeElement.dataset.id'), affected[1])
  await click('.traceSummary')
  await match('.callFailure')
  await click('.callFailure')
  await match('.traceDetail [data-callback=failureException]')
  assert.equal(await shell('document.activeElement.dataset.id'), affected[0])
  for (const [index, note] of ['failureException', 'missingFailure', 'sharedName'].entries()) {
    await click('.traceRows button:nth-child(' + (index + 1) + ')')
    await match('.traceDetail[data-state=failed] [data-callback=' + note + ']')
    await match('.traceEditRule')
  }
  // Auth errors must still reach the real backend even with a bad callback.
  await page(
    `WebViewJavascriptBridge.invoke({method:'requestAuthCode',args:{appId:'cli_check',onFailed:'missing_sentinel',callback:'alias_sentinel',onProgress:'progress_sentinel'}})`
  )
  await until(
    () => shell("document.querySelectorAll('.traceRows button').length===4"),
    'auth delivery observed'
  )
  await click('.traceRows [data-route=auth]')
  await match('.traceDetail[data-hint=login] [data-callback=missingFailure]')
  await match('.traceCopyAuth + .traceLogin')
  await click('.traceDetail .activityLink')
  await match(
    '.activityList[data-source=' +
      engine +
      '] .activityRow[data-kind=jsapi][data-anchor][data-problem]'
  )
  assert.ok(
    await shell("document.querySelector('.activityDetail').textContent.includes('99991691')")
  )
  assert.equal(
    await shell("document.querySelector('.activityDetail').textContent.includes('sentinel')"),
    false
  )
  await shell(
    "document.querySelector('.activityRow[data-anchor]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))"
  )
  await match('.activityRecord .traceDetail[data-hint=login] [data-callback=missingFailure]')
  await match('.activityRecord .traceCopyAuth')
  await click('.activityRecord .traceCopyAuth')
  await until(
    () => readClipboard()?.includes('requestAuthCode'),
    'copy the selected auth diagnostic'
  )
  assert.match(readClipboard(), /99991691/)
  assert.doesNotMatch(readClipboard(), /sentinel|cli_check|https?:/)
  assert.ok(
    await shell(
      "!document.querySelector('.activityRecord .traceLogin,.activityRecord .traceMockRule,.activityRecord .activityLink')"
    )
  )
  assert.ok(
    await shell("!document.querySelector('.activityRecord').textContent.includes('sentinel')")
  )
  await click('.activityShareOpen')
  await match('.activityShare[data-source=' + engine + '] pre [data-anchor][data-selected]')
  const authPreview = await shell("document.querySelector('.activityShare pre').textContent")
  assert.match(authPreview, /99991691/)
  assert.doesNotMatch(authPreview, /sentinel|cli_check|https?:|requestAuthCode/)
  await click('.activityBack')
  await until(
    () => shell("document.activeElement.matches('.activityShareOpen')"),
    'restore the activity summary button'
  )
  const detail = { sent: Promise.withResolvers(), resume: Promise.withResolvers() }
  delayedTraceDetail = detail
  await click('.activityRead button')
  await until(() => !delayedTraceDetail, 'refresh only the selected auth diagnostic')
  assert.equal(await detail.sent.promise, 1)
  const delayedPreview = Promise.withResolvers()
  delayedActivitySummary = delayedPreview
  await click('.activityShareOpen')
  await until(() => !delayedActivitySummary, 'hold the summary until the snapshot expires')
  await shell("window.larto.invoke('network:clear')")
  await match('.activityPanel>.activityEmpty')
  delayedPreview.resolve()
  detail.resume.resolve()
  await shell(
    'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))'
  )
  assert.equal(
    await shell(
      "!!document.querySelector('.activityList,.activityDetail,.activityRecord,.activityShare')"
    ),
    false
  )
  await click('.activityBack')
  await match('.traceDetail[data-hint=login] [data-callback=missingFailure]')
  console.log('activity-jsapi-verified', engine)
  console.log('activity-summary-verified', engine)
  assert.ok(
    await shell(
      "document.querySelector('.traceDetail .traceStatus').textContent.includes('99991691')"
    )
  )
  const captured = await shell(`(()=>{
    document.querySelector('webview').removeEventListener('ipc-message',captureDelivery)
    const rows=deliveryEvents
    delete window.captureDelivery
    delete window.deliveryEvents
    return rows
  })()`)
  assert.doesNotMatch(JSON.stringify(captured), /_sentinel/)
  const reports = captured.filter((m) => m.kind === 'callbackIssue')
  assert.deepEqual(
    reports.map((m) => m.issue),
    ['sameName', 'nameMissing', 'exception', 'nameMissing']
  )
  for (const m of reports)
    assert.deepEqual(Object.keys(m).sort(), ['documentId', 'id', 'issue', 'kind'])
  assert.ok(
    await shell(
      `[...document.querySelectorAll('.tracePanel,.traceActions,.traceFilters,.traceRows,.traceCallback,.traceDetail')].every(e=>e.scrollWidth<=e.clientWidth)`
    )
  )
  await click('.traceActions button:last-of-type')
  await match('.traceEmpty')
  await match('.traceFilters [data-filter=all][aria-pressed=true]')
  assert.equal(
    await shell("!!document.querySelector('.traceFilters [data-filter=callbacks]')"),
    false
  )
  console.log('callback-diagnostics-verified', engine)
}

// A comparison is frozen, but navigation drops rows evicted from the live log.
// Reuse the exact same URL, so the URL alone cannot distinguish the two loads.
async function verifyPreservedAuth({
  guest,
  shell,
  page,
  invoke,
  click,
  match,
  authNotes,
  readClipboard,
  engine
}) {
  const selected = '.traceRows button[aria-pressed=true]'
  const visible = () =>
    shell("[...document.querySelectorAll('.traceRows button')].map(el=>Number(el.dataset.id))")
  const reload = async () => {
    const ready = new Promise((resolve) => guest.once('did-finish-load', resolve))
    guest.reload()
    await ready
    await until(() => page("typeof network==='function'"), 'same URL reloaded')
  }
  const auth = async (method, params) => {
    const result = await invoke(method, params)
    assert.equal(result.errorCode, 99991691)
    assert.ok(!('authStop' in result))
    await match(selected + '[data-state=failed] code[title=' + method + ']')
  }
  await click('.traceFilters [data-filter=auth]')
  await click('.traceActions input[type=checkbox]')
  await auth('config', { appID: 'case-sentinel' })
  assert.deepEqual(await authNotes(), ['configAppCase'])
  await auth('requestAccess', {
    appID: 'primary-sentinel',
    appId: 'ignored-sentinel',
    scopeList: []
  })
  assert.deepEqual(await authNotes(), ['accessAppConflict'])
  await auth('requestAuthCode', { appId: 'primary-sentinel', appid: 'ignored-sentinel' })
  assert.deepEqual(await authNotes(), ['codeAppConflict'])
  assert.equal(await shell("document.querySelector('.tracePanel').dataset.source"), engine)
  const [code, access, opening] = await visible()
  await reload()
  await auth('requestAccess', { appID: 'case-sentinel', scopeList: [] })
  const [latest] = await visible()
  await click('.traceRows [data-id="' + opening + '"]')
  await click('.traceContext')
  await match('.traceLoadAuth[aria-pressed=true]')
  await click('.traceRows [data-id="' + access + '"]')
  assert.deepEqual(await visible(), [opening, access, code])
  const count = 300 - (latest - opening)
  assert.ok(count > 0 && count < 300)
  await page('Promise.all(Array.from({length:' + count + '},()=>network())).then(r=>r.length)')
  await until(
    () =>
      shell(
        "document.querySelector('.traceQueued')?.textContent.includes('" + count + " new entries')"
      ),
    'fill log to the original comparison row'
  )
  await reload()
  await until(async () => (await visible()).length === 2, 'discard only the comparison opener')
  assert.deepEqual(await visible(), [access, code])
  await match(selected + '[data-id="' + access + '"]')
  assert.deepEqual(await authNotes(), ['accessAppConflict'])
  await click('.traceCopyAuth')
  await until(
    () => readClipboard()?.includes('ignores appId'),
    'copy conflict without app identity'
  )
  assert.doesNotMatch(readClipboard(), /sentinel|https?:/)
  await click('.traceLoad')
  assert.deepEqual(await visible(), [access, code])
  await click('.traceBack')
  await match('.traceExpired')
  await click('.traceLatest')
  await match(selected + '[data-id="' + latest + '"]')
  await click('.traceActions input[type=checkbox]')
  await click('.traceFilters [data-filter=all]')
  await click('.traceActions button:last-of-type')
  await match('.traceEmpty')
  console.log('trace-retained-load-verified', engine)
}

// Delay two real replies across a reload. The new preload starts counting from
// one again. Only the second document may settle its pending auth callback.
async function verifyDocumentReplies(shell, page, guest) {
  await shell(`window.heldReplies=[]
    window.bridgeView=document.querySelector('webview')
    window.bridgeSend=bridgeView.send.bind(bridgeView)
    bridgeView.send=(channel,msg,...rest)=>{
      if(channel==='larto:jsapi' && msg?.kind==='result'){
        heldReplies.push(msg)
        return Promise.resolve()
      }
      return bridgeSend(channel,msg,...rest)
    };void 0`)
  try {
    await page("WebViewJavascriptBridge.callHandler('getSystemInfo', {}, ()=>{});void 0")
    await until(() => shell('heldReplies.length===1'), 'first page result')
    await new Promise((resolve) => {
      guest.once('did-finish-load', resolve)
      guest.reload()
    })
    await until(() => page('window.firstOrder?.length===3'), 'reloaded bridge')
    await page(`window.authReplies=[]
      WebViewJavascriptBridge.callHandler('requestAuthCode', {}, r=>authReplies.push([r.errMsg,r.errorCode]));void 0`)
    await until(() => shell('heldReplies.length===2'), 'second page result')
    assert.equal(await shell('heldReplies[0].id===heldReplies[1].id'), true)
    await shell(`(async()=>{
      const [old,current]=heldReplies
      for (const reply of [old,current,current]) await bridgeSend('larto:jsapi',reply)
    })()`)
    await until(() => page('authReplies.length>0'), 'current auth callback')
    assert.deepEqual(await page('authReplies'), [['requestAuthCode:fail', 99991691]])
    assert.ok(
      await shell(
        '!!heldReplies[0].documentId && heldReplies[0].documentId!==heldReplies[1].documentId'
      )
    )
    console.log('document-replies-verified')
  } finally {
    await shell('bridgeView.send=bridgeSend;delete window.heldReplies;void 0')
  }
}

async function verify() {
  await app.whenReady()
  const guest = await until(
    () =>
      webContents
        .getAllWebContents()
        .find((w) => w.getType() === 'webview' && w.getURL() === lastUrl && !w.isLoading()),
    'isolated guest'
  )
  const win = BrowserWindow.getAllWindows()[0]
  ipcMain.handle = register
  assert.equal(statusQueries, 0)
  // Other Electron probes can own the foreground during CI. Keep React's render
  // checkpoints active without taking focus away from the user's window.
  win.webContents.setBackgroundThrottling(false)
  guest.setBackgroundThrottling(false)
  const shell = (code) => win.webContents.executeJavaScript(code)
  const page = (code) => guest.executeJavaScript(code)
  assert.deepEqual(
    guest.navigationHistory.getAllEntries().map((entry) => entry.url),
    [lastUrl]
  )
  await until(
    () =>
      shell(`
    document.querySelectorAll('[data-history]:disabled').length===2 &&
    document.querySelector('.zoomMenu > button').textContent.trim()==='90%' &&
    document.querySelector('.gadgetBox').getBoundingClientRect().width===351
  `),
    'no bootstrap history or rounded legacy zoom'
  )
  await until(
    () => shell("!!document.querySelector('[data-action=retry-restore]')"),
    'restore warning'
  )
  assert.deepEqual(await shell("window.larto.invoke('account:getState')"), {
    status: 'signedOut',
    restoreIssue: 'unreadable'
  })
  assert.equal(await shell("window.larto.invoke('account:retryRestore')"), 'failed')
  rmdirSync(record)
  await shell("document.querySelector('[data-action=retry-restore]').click()")
  await until(() => shell("!document.querySelector('.loginNotice')"), 'retry after file repair')
  assert.deepEqual(await shell("window.larto.invoke('account:getState')"), { status: 'signedOut' })
  assert.equal(await shell("window.larto.invoke('account:retryRestore')"), 'ignored')
  console.log('account-recovery-verified')
  assert.equal(await shell("window.larto.invoke('account:retrySave')"), 'ignored')
  assert.equal(await shell("window.larto.invoke('account:refreshTenants')"), 'ignored')
  await shell(`window.address = document.querySelector('input[role=combobox]')
    window.press = (key,isComposing=false) => address.dispatchEvent(new KeyboardEvent('keydown',{key,isComposing,bubbles:true,cancelable:true}))
    window.focusAddress = () => {
      address.focus()
      if (!document.hasFocus()) address.dispatchEvent(new FocusEvent('focusin',{bubbles:true}))
    }
    focusAddress()`)
  await until(
    () => shell("document.querySelectorAll('.history-item').length === 10"),
    'URL history'
  )
  await shell("press('ArrowUp')")
  await until(
    () =>
      shell(
        `document.querySelector('.history-item.active')?.getBoundingClientRect().bottom <= document.querySelector('.history').getBoundingClientRect().bottom + 1`
      ),
    'visible last option'
  )
  await shell("press('Escape')")
  await until(() => shell("address.getAttribute('aria-expanded') === 'false'"), 'history closed')
  await shell('focusAddress()')
  await until(() => shell("address.getAttribute('aria-expanded') === 'true'"), 'history reopened')
  assert.equal(await shell("address.getAttribute('aria-activedescendant')"), null)
  await shell("press('ArrowDown')")
  await shell("press('Enter',true)")
  assert.equal(
    await shell("document.activeElement === address && address.getAttribute('aria-expanded')"),
    'true'
  )
  await shell("document.querySelector('.urlbox .right').click()")
  await until(() => shell("address.getAttribute('aria-expanded') === 'false'"), 'history collapsed')
  assert.equal(await shell("address.getAttribute('aria-activedescendant')"), null)
  await shell(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(address,${JSON.stringify(target.slice(7))})
    address.dispatchEvent(new Event('input',{bubbles:true}))`)
  await until(
    async () =>
      (await shell(
        "document.querySelector('.historyOnce') && !document.querySelector('.history-item') && address.value"
      )) === target.slice(7),
    'typed address rendered'
  )
  await shell("press('Enter')")
  await until(() => guest.getURL() === target && !guest.isLoading(), 'address submission')
  await until(
    async () => (await shell('address.value')) === target,
    'normalized address after submission'
  )
  await until(
    async () => (await shell("window.larto.invoke('settings:get')")).urlHistory[0] === target,
    'ordered history'
  )
  const fail = 'getNetworkType:fail'
  const ok = 'getNetworkType:ok'
  await until(() => page('window.firstOrder?.length === 3'), 'initial bridge callback')
  assert.deepEqual(await page('window.firstOrder'), ['returned', 'microtask', fail])
  assert.equal(initialLanguage, 'en-US,en;q=0.9')
  assert.deepEqual(await page('window.firstLanguage'), ['en-US', 'en-US'])
  // A transparent guest over a white host can make CSS dark-scheme text
  // disappear. Check composited pixels, including the alpha of the guest PNG.
  const canvas = async (scheme, dark) => {
    await page('document.documentElement.style.colorScheme=' + JSON.stringify(scheme))
    await until(
      async () => {
        const view = await guest.capturePage({ x: 2, y: 2, width: 6, height: 6 })
        if (view.isEmpty()) return false
        const pixels = view.toBitmap()
        return pixels[3] === 255 && (dark ? pixels[1] < 85 : pixels[1] > 200)
      },
      'guest canvas ' + scheme + ' dark=' + dark
    )
  }
  await canvas('light dark', true)
  await canvas('only light', false)
  await canvas('', false)
  await verifyDocumentReplies(shell, page, guest)
  await verifyAddresses({ win, shell, guest, until, profile, target })
  assert.equal(await page('network()'), fail)
  assert.equal(await page("callBridge('$syncMockList',{mockList:[]})"), '$syncMockList:ok')
  assert.equal(await page('network()'), ok)
  await shell("window.larto.invoke('settings:set',{theme:'light'})")
  await until(() => shell("document.documentElement.dataset.theme === 'light'"), 'theme applied')
  await canvas('light dark', false)
  await canvas('only dark', true)
  await canvas('', false)
  console.log('guest-canvas-verified')
  assert.equal(await page('network()'), ok)
  await assert.rejects(
    shell("window.larto.invoke('larto:guest-mock-snapshot')"),
    /unknown ipc channel/
  )
  const dismiss = () => shell("document.querySelector('.modal-head button').click()")
  await verifyPreviewAdapters({
    deferCheck: () => {
      const gate = {
        sent: Promise.withResolvers(),
        resume: Promise.withResolvers(),
        done: Promise.withResolvers()
      }
      delayedLanCheck = gate
      return gate
    },
    checkCount: () => checkCount,
    shell,
    until,
    target,
    failOnce: () => {
      failPreview = true
    },
    open: () => {
      let intercepted = false
      guest.emit(
        'before-input-event',
        {
          preventDefault: () => {
            intercepted = true
          }
        },
        {
          type: 'keyDown',
          code: 'KeyP',
          shift: true,
          meta: process.platform === 'darwin',
          control: process.platform !== 'darwin'
        }
      )
      assert.ok(intercepted)
    }
  })
  await shell("document.querySelector('.previewLan input').click()")
  await until(
    async () => (await shell("document.querySelector('.previewTarget')?.value")) === target,
    'original QR target'
  )
  // Inspect both clipboard formats without reading or replacing the system clipboard.
  let copiedText
  ipcMain.removeHandler('app:copyText')
  ipcMain.handle('app:copyText', (_event, value) => {
    copiedText = value
  })
  await shell(`Object.defineProperty(navigator, 'clipboard', {value: {
    async write([item]) {
      const bytes = await (await item.getType('image/png')).arrayBuffer()
      window.previewBytes=Array.from(new Uint8Array(bytes))
      window.pngHeader = Array.from(new Uint8Array(bytes, 0, 8))
    }
  }})
  document.querySelector('.previewActions .primary').click()`)
  assert.deepEqual(
    await until(() => shell('window.pngHeader'), 'QR clipboard PNG'),
    [137, 80, 78, 71, 13, 10, 26, 10]
  )
  assert.equal(copiedText, undefined)
  await shell("document.querySelector('.previewActions button').click()")
  await until(() => copiedText === target, 'exact QR URL copy')
  await verifyPreview({ shell, page, until, target, copied: () => copiedText })
  await dismiss()
  await verifyAppearance({ guest, page, shell, until })
  await verifySiteData({ guest, page, shell, until })
  await shell(
    "[...document.querySelectorAll('button')].find(b=>b.textContent==='Settings').click()"
  )
  await until(() => shell("!!document.querySelector('#settings-tab-debug')"), 'settings')
  holdStatus = Promise.withResolvers()
  await shell("document.querySelector('#settings-tab-app').click()")
  await until(
    () =>
      statusQueries > 0 &&
      shell("document.querySelector('.mcpStatus span')?.textContent.includes('Checking')"),
    'pending MCP status'
  )
  await shell("document.querySelector('#settings-tab-general').click()")
  await until(() => shell("!document.querySelector('.mcpStatus')"), 'leave pending MCP status')
  const env = () => shell("window.larto.invoke('settings:get').then(s=>s.env)")
  const originalEnv = await env()
  await shell("document.querySelector('[aria-labelledby=set-env] [aria-checked=false]').click()")
  await until(
    () => shell("!!document.activeElement.closest('.environmentConfirm')"),
    'environment confirmation'
  )
  assert.equal(await env(), originalEnv)
  await shell("document.querySelector('.environmentConfirm button').click()")
  await until(() => shell("!document.querySelector('.environmentConfirm')"), 'cancel switch')
  assert.equal(await env(), originalEnv)
  holdStatus.resolve()
  holdStatus = null
  await shell("document.querySelector('#settings-tab-app').click()")
  await until(
    () => shell("document.querySelector('.mcpStatus span')?.textContent==='Not running'"),
    'MCP status when requested'
  )
  console.log('mcp-lazy-verified')
  await shell("document.querySelector('#settings-tab-debug').click()")
  await until(() => shell("!!document.querySelector('#toggle-mock-json')"), 'bulk rules')
  await shell("document.querySelector('#toggle-mock-json').click()")
  await until(() => shell("!!document.querySelector('#set-mock-rules')"), 'mock editor')
  const edit = async (value) => {
    await shell(`(() => {
    const box = document.querySelector('#set-mock-rules')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box, ${JSON.stringify(JSON.stringify(value))})
    box.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
    await until(
      () =>
        shell(
          "!!document.querySelector('#discard-mock-draft') && !document.querySelector('#mock-rules-error')"
        ),
      'edited rule rendered'
    )
  }
  const readRules = () => shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
  const saveDraft = async () => {
    await until(
      () => shell("!!document.querySelector('#apply-mock-draft:enabled')"),
      'batch preview ready'
    )
    const needsConfirmation = await shell("!!document.querySelector('.mockBatchReport details')")
    await shell("document.querySelector('#apply-mock-draft').click()")
    if (needsConfirmation) {
      await until(
        () => shell("!!document.querySelector('#confirm-replace-mocks')"),
        'confirm removals'
      )
      await shell("document.querySelector('#confirm-replace-mocks').click()")
    }
  }
  await edit([
    { apiName: 'getNetworkType', ruleName: 'Default' },
    {
      apiName: 'getNetworkType',
      ruleName: 'Offline',
      paramRules: [{ name: 'probe', regExp: '^h(?=it$)' }],
      response: { status: 'fail' }
    }
  ])
  await saveDraft()
  await until(
    () =>
      shell(
        `!!document.querySelector('.mockOrder [data-kind="shadowed"]') && !document.querySelector('#discard-mock-draft')`
      ),
    'unreachable rule'
  )
  assert.deepEqual(await shell("window.larto.invoke('jsapi:mockPlan')"), [
    { kind: 'candidate' },
    { kind: 'shadowed', by: 0 }
  ])
  await until(async () => (await page('network()')) === ok, 'saved rules pushed to guest')
  await shell("document.querySelectorAll('.mockMethod')[1].click()")
  await shell(`(() => {
    const params = document.querySelector('#mock-params')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(params,'{"probe":"hit"}')
    params.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  const testMatch = async (expected) => {
    await until(
      () => shell("!document.querySelector('.mockProbe button').disabled"),
      'match enabled'
    )
    await shell("document.querySelector('.mockProbe button').click()")
    await until(
      async () =>
        (await shell("document.querySelector('.mockProbe pre')?.textContent"))?.includes(expected),
      'visible matching result'
    )
  }
  await testMatch(ok)
  await shell("window.larto.invoke('settings:set',{theme:'dark'})")
  await until(
    () => shell("document.documentElement.dataset.theme === 'dark'"),
    'unrelated settings applied'
  )
  assert.ok(
    await shell(`(() => {
    const style = getComputedStyle(document.querySelector('.mockMove:enabled svg'))
    return style.fill === style.color
  })()`)
  )
  assert.ok((await shell("document.querySelector('.mockProbe pre')?.textContent"))?.includes(ok))
  await shell("document.querySelectorAll('.mockOrder li')[1].querySelector('.mockMove').click()")
  await until(async () => (await readRules())[0]?.ruleName === 'Offline', 'reordered rule saved')
  await until(async () => (await page('network()')) === fail, 'conditional rule now wins')
  await testMatch(fail)
  await shell("document.querySelector('.mockOrder input').click()")
  await until(async () => (await readRules())[0]?.enable === false, 'first rule disabled')
  await until(async () => (await page('network()')) === ok, 'disabled rule skipped')
  await until(() => shell("!document.querySelector('#discard-mock-draft')"), 'toggle saved')
  await edit([{ apiName: 'getNetworkType', enable: false }])
  await saveDraft()
  await until(async () => (await readRules()).length === 1, 'saved rule')
  await until(() => shell("!document.querySelector('#discard-mock-draft')"), 'saved rule rendered')
  for (const invalid of [
    [{ apiNam: 'getNetworkType' }],
    [{ apiName: 'getNetworkType', origin: 'https://mock.invalid/path' }],
    [{ apiName: 'requestAuthCode' }],
    [{ apiName: 'getNetworkType', paramRules: [{ name: 'value', regExp: '[' }] }]
  ]) {
    await edit(invalid)
    // Background test windows need not have OS focus. Deliver the same bubbling
    // focusout event that React uses for onBlur after the draft has rendered.
    await shell(
      "document.querySelector('#set-mock-rules').dispatchEvent(new FocusEvent('focusout',{bubbles:true}))"
    )
    await until(
      () => shell("!!document.querySelector('#mock-rules-error')"),
      'visible validation error'
    )
    assert.equal(
      await shell("document.querySelector('#set-mock-rules').value"),
      JSON.stringify(invalid)
    )
    assert.equal((await readRules())[0]?.enable, false)
  }
  await shell("document.querySelector('#discard-mock-draft').click()")
  await verifyMockSites({ guest, shell, page, until })
  await shell("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await until(() => shell("!document.querySelector('#settings-tab-debug')"), 'settings closed')
  // Drive Chromium's actual HTTP lifecycle, including a redirect sharing
  // the same Electron request ID, without requiring an external service.
  const readNetwork = () => shell("window.larto.invoke('network:read')")
  const foreign = new BrowserWindow({ show: false, webPreferences: { session: guest.session } })
  try {
    await foreign.loadURL(new URL('/other-window', target).href)
  } finally {
    foreign.destroy()
  }
  assert.equal(await page("fetch('/redirect?private=query').then(r=>r.status)"), 404)
  const log = await until(async () => {
    const report = await readNetwork()
    return report.rows.some((row) => row.path === '/missing' && row.issue === 'missing') && report
  }, 'failed page request')
  assert.equal(
    log.rows.filter((row) => row.path === '/redirect' && row.state === 'redirect').length,
    1
  )
  assert.equal(log.rows.filter((row) => row.path === '/missing').length, 1)
  const redirected = log.rows.find((r) => r.path === '/redirect')
  assert.ok(redirected.phases && !('receiveMs' in redirected.phases))
  assert.equal(redirected.phases.prepareMs + redirected.phases.waitMs, redirected.durationMs)
  assert.ok(log.rows.find((r) => r.path === '/missing').phases.receiveMs >= 0)
  assert.ok(
    !JSON.stringify(log).includes('private') && !JSON.stringify(log).includes('other-window')
  )
  await page("window.pendingRequest=fetch('/pending').then(r=>r.text());true")
  await until(
    async () =>
      finishRequest &&
      (await readNetwork()).rows.some((r) => r.path === '/pending' && r.state === 'pending'),
    'pending request'
  )
  await shell(`document.querySelector('button[title="Network diagnostics"]').click()`)
  await until(
    () => shell("!!document.querySelector('.networkRows [data-state=failed]')"),
    'request list'
  )
  await until(
    () => shell("!!document.querySelector('.networkRows [data-state=pending] [data-slow=true]')"),
    'slow pending request'
  )
  await shell("document.querySelector('.networkRows [data-state=pending]').click()")
  const activePhase = () =>
    shell("document.querySelector('.networkPhases li[data-active=true]')?.dataset.phase")
  await until(async () => (await activePhase()) === 'wait', 'waiting for headers')
  const liveDuration = () =>
    shell("document.querySelector('.networkPhases li[data-active=true] b')?.textContent")
  const waiting = await liveDuration()
  const initialTicks = networkTicks
  await until(
    async () => networkTicks > initialTicks && (await liveDuration()) !== waiting,
    'a clock tick advances header wait'
  )
  assert.equal(await activePhase(), 'wait')
  const pause = () => shell("document.querySelector('.networkActions button').click()")
  await pause()
  await until(
    () => shell("!!document.querySelector('.networkActions button[aria-pressed=true]')"),
    'pause during wait'
  )
  const snapshot = () => shell("document.querySelector('.networkPhases').textContent")
  const frozen = await snapshot()
  startResponse()
  await until(
    async () =>
      (await readNetwork()).rows.find((r) => r.path === '/pending')?.phases?.receiveMs >= 0,
    'collecting response while paused'
  )
  assert.equal(await snapshot(), frozen)
  assert.equal(await activePhase(), 'wait')
  await pause()
  await until(async () => (await activePhase()) === 'receive', 'resumed mid-response')
  await shell("document.querySelector('.networkTabs [data-filter=pending]').click()")
  await until(
    () => shell("!!document.querySelector('.networkSubset[data-source]')"),
    'pending filter analysis'
  )
  const filteredCalls = networkSelections
  const receiving = await liveDuration()
  const resumed = networkTicks
  await until(
    async () => networkTicks >= resumed + 2 && (await liveDuration()) !== receiving,
    'running response advances in a filtered list'
  )
  assert.equal(await activePhase(), 'receive')
  assert.equal(networkSelections, filteredCalls)
  await shell("document.querySelector('.networkTabs [data-filter=all]').click()")
  console.log('network-clock-verified')
  console.log('network-stream-phases-verified')
  await shell("document.querySelector('.networkHeader button').click()")
  await until(
    () => shell("document.querySelector('.networkRows button')?.dataset.state==='pending'"),
    'duration sort'
  )
  const search = (value) =>
    shell(`{
    const box = document.querySelector('.networkActions input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(box,${JSON.stringify(value)})
    box.dispatchEvent(new Event('input',{bubbles:true}))
  }`)
  await search('REDIRECT')
  await until(
    () =>
      shell(
        "!!document.querySelector('.networkMissing[data-reason=outside]') && !document.querySelector('.networkDetail,.copyRequest')"
      ),
    'hide filtered selection before choosing another request'
  )
  await shell("document.querySelector('.networkRows button').click()")
  await until(
    () =>
      shell(
        "document.querySelectorAll('.networkRows button').length===1 && document.querySelector('.networkDetail')?.textContent.includes('/redirect')"
      ),
    'request search'
  )
  await search('')
  await shell(`document.querySelector('.networkTabs [data-filter="failed"]').click()`)
  await until(
    () =>
      shell(
        "!!document.querySelector('.networkMissing[data-reason=outside]') && !document.querySelector('.copyRequest')"
      ),
    'preserve original request across tab filters'
  )
  await shell("document.querySelector('.networkRows button[data-state=failed]').click()")
  await until(
    () => shell("document.querySelector('.networkDetail')?.textContent.includes('/missing')"),
    'failed filter'
  )
  await shell("document.querySelector('.networkActions button').click()")
  await until(
    () =>
      shell(
        "document.querySelector('.networkActions button').getAttribute('aria-pressed')==='true'"
      ),
    'paused'
  )
  await shell("document.querySelector('.networkActions button:last-child').click()")
  await until(
    () => shell("!!document.querySelector('.networkEmpty')"),
    'network cleared while paused'
  )
  finishRequest()
  assert.equal(await page('pendingRequest'), 'done')
  assert.ok(!(await readNetwork()).rows.some((row) => row.path === '/pending'))
  await dismiss()
  // A long main-frame path is intentionally truncated in the log. Neither
  // this row nor a previous response is a safe automatic match.
  const longPage = new URL('/truncated/' + 'a'.repeat(520), target).href
  await guest.loadURL(longPage).catch(() => undefined)
  await until(
    () => shell("!!document.querySelector('.guestLoadError button')"),
    'truncated failed navigation'
  )
  await shell("document.querySelector('.guestLoadError button').click()")
  await until(
    () =>
      shell(
        "!!document.querySelector('.networkMissing[data-reason=lost]') && !!document.querySelector('.networkRows button')"
      ),
    'no implicit selection on truncated path'
  )
  assert.equal(
    await shell(
      "!!document.querySelector('.networkDetail,.copyRequest,.networkRows [aria-pressed=true]')"
    ),
    false
  )
  await shell("document.querySelector('.networkRows button').click()")
  await until(
    () => shell("!!document.querySelector('.networkDetail .copyRequest')"),
    'explicit selection remains available'
  )
  await dismiss()
  const failedAddress = new URL('/recover?private=value', target).href
  await guest.loadURL(failedAddress).catch(() => undefined)
  await until(
    () => shell("!!document.querySelector('.guestLoadError')"),
    'retry on main-frame network failure'
  )
  assert.equal(await shell('address.value'), failedAddress)
  const failedPage = await until(
    async () =>
      (await readNetwork()).rows.find(
        (row) => row.type === 'mainFrame' && row.path === '/recover' && row.state !== 'pending'
      ),
    'main frame error report'
  )
  assert.equal(failedPage?.cached, false)
  assert.equal(failedPage?.state, 'failed')
  assert.ok(
    !(await shell("document.querySelector('.guestLoadError').textContent")).includes('private')
  )
  await shell("document.querySelector('.guestLoadError button').click()")
  await until(
    () => shell("document.querySelector('.networkDetail')?.textContent.includes('ERR_')"),
    'transport failure details'
  )
  await dismiss()
  await shell("window.larto.invoke('network:clear')")
  await shell("document.querySelector('.guestLoadError button').click()")
  await until(
    () => shell("!!document.querySelector('.networkMissing[data-reason=lost]')"),
    'failed request no longer retained'
  )
  assert.equal(await shell("!!document.querySelector('.networkDetail,.copyRequest')"), false)
  await dismiss()
  console.log('missing-document-verified')
  let retrying = false
  interceptDocument = () => {
    retrying = true
  }
  await shell("document.querySelector('.guestLoadError .primary').click()")
  await until(
    () => retrying && shell("!!document.querySelector('[data-action=stop]')"),
    'pending error retry'
  )
  await shell("document.querySelector('[data-action=stop]').click()")
  await until(
    () => shell("!!document.querySelector('.guestLoadError .primary')"),
    'interrupted retry keeps original error'
  )
  recovered = true
  await shell("document.querySelector('.guestLoadError .primary').click()")
  await until(
    async () =>
      !guest.isLoading() &&
      guest.getURL() === failedAddress &&
      (await page('typeof window.network==="function"')),
    'recovered document'
  )
  assert.ok(await shell("!document.querySelector('.guestLoadError')"))
  await verifyCapture({ win, guest, page, shell, until, profile, dismiss })
  await verifyPermissions({ guest, page, shell, until, dismiss })
  await verifyScan({ guest, page, shell, until })
  await verifyWebPreview({ win, guest, page, shell, until, dismiss })
  await verifyWorkbench(win, guest, shell, page, dismiss, () => copiedText)
  await verifyFiles({ win, guest, page, shell, until, profile, readClipboard: () => copiedText })
  await verifyInspector(win, guest, shell, page, dismiss, () => copiedText)
  await verifyScreenRotation({
    win,
    guest,
    page,
    shell,
    until,
    intercept: (next) => {
      interceptDocument = next
    }
  })
  await verifyPageVisibility({ win, guest, page, shell, until })
  await verifyLocation({ win, guest, shell, page, until, dismiss })
  await verifyBacklight({ win, guest, shell, page, until })
  await verifyProxy({ guest, shell, page, until, profile })
  await verifyNetworkEmulation({
    win,
    guest,
    shell,
    page,
    until,
    dismiss,
    requests: () => networkRequests
  })
  await verifyPageExit({ guest, shell, page, until })
  await verifyClosedPage({ guest, shell, page, until })
  await verifyGuestTargets({ guest, shell, page, until, target })
  const bridge = await page(`(async () => {
    const android = window.LkWebViewJavascriptBridge
    android.init(() => {})
    const pc = window.__LarkPCSDK__.bridge
    const original = pc.invoke
    pc.on = () => {}
    pc.invoke = (...args) => original(...args)
    const androidError = new Promise(resolve =>
      android.callHandler('requestAuthCode', {}, undefined, false, {onFailed:r=>resolve(r.errorCode)}))
    const pcError = new Promise(resolve =>
      pc.invoke('requestAccess', {}, {onFail:r=>resolve(r.errorCode)}))
    window.clicks = []
    window.ttJSBridge = { subscribeHandler(name, data) { clicks.push([name, data.id]) } }
    const call = (name, args) => new Promise(r => window.WebViewJavascriptBridge.callHandler(name, args, r))
    const left = await call('setNavigationBar', { left: {items:[{id:'a',text:'Left'}]} })
    const right = await call('setNavigationBar', { right: {items:[{id:'b',text:'Right'}]} })
    const bad = await call('setNavigationBar', { left: {items:[null]} })
    return [typeof pc.on, pc.invoke !== original, await androidError, await pcError,
      left.errMsg, right.errMsg, bad.errorCode, typeof window.larto, typeof window.require]
  })()`)
  assert.deepEqual(bridge, [
    'function',
    true,
    99991691,
    99991691,
    'setNavigationBar:ok',
    'setNavigationBar:ok',
    104,
    'undefined',
    'undefined'
  ])
  await until(
    () =>
      shell(
        `[...document.querySelectorAll('.navigator .navBtn')].map(el => el.textContent).join(',') === 'Left,Right'`
      ),
    'both navigation buttons'
  )
  await shell("document.querySelectorAll('.navigator .navBtn').forEach(el => el.click())")
  await until(() => page('window.clicks.length >= 2'), 'navigation events')
  assert.deepEqual(await page('window.clicks'), [
    ['onLeftNavigationBarClick', 'a'],
    ['onRightNavigationBarClick', 'b']
  ])
  const pendingDialog = (method, args) =>
    page(
      `new Promise(r=>WebViewJavascriptBridge.callHandler('${method}',${JSON.stringify(args)},r))`
    )
  const realOpen = dialog.showOpenDialog
  let releasePicker
  dialog.showOpenDialog = () =>
    new Promise((resolve) => {
      releasePicker = resolve
    })
  const picking = pendingDialog('filePicker', {})
  await until(() => !!releasePicker, 'file prompt before simulator close')
  const busy = await pendingDialog('chooseImage', {})
  assert.equal(busy.errno, 107)
  assert.ok(!('fileIssue' in busy))
  assert.ok(fileDocument)
  const pendingDocument = fileDocument
  const beforeClose = authCancellations
  const prompt = pendingDialog('showPrompt', { title: 'Closing' })
  await until(() => shell("!!document.querySelector('.dlg input')"), 'pending close prompt')
  const sheet = pendingDialog('showActionSheet', { itemList: ['Choose'] })
  assert.equal(
    await page(
      `new Promise(r => window.WebViewJavascriptBridge.callHandler('closeWindow',{}, v=>r(v.errMsg)))`
    ),
    'closeWindow:ok'
  )
  await until(() => shell("!!document.querySelector('.closedPage')"), 'closed simulator')
  assert.equal((await prompt).errorCode, 1002)
  assert.equal((await sheet).errorCode, 1002)
  assert.equal((await pendingDialog('showPrompt', {})).errorCode, 1002)
  await until(() => authCancellations > beforeClose, 'closing cancels in-flight authentication')
  const beforeFiles = fileCalls
  dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
  try {
    const lateFile = join(profile, 'late-selection.txt')
    writeFileSync(lateFile, 'test fixture')
    releasePicker({ canceled: false, filePaths: [lateFile] })
    const late = await picking
    assert.equal(late.errno, 109)
    assert.ok(!('list' in late) && !('fileIssue' in late))
    for (const method of [
      'filePicker',
      'readFile',
      'getSavedFileList',
      'saveFile',
      'removeSavedFile',
      'chooseMedia',
      'saveImageToPhotosAlbum'
    ]) {
      const r = await pendingDialog(method, {})
      assert.equal(r.errno, 109, method)
      assert.equal(r.errorCode, 109)
      assert.ok(!('fileIssue' in r))
    }
    assert.equal(fileCalls, beforeFiles)
    const request = {
      method: 'getSavedFileList',
      params: {},
      url: guest.getURL(),
      documentId: pendingDocument
    }
    const retired = await shell(
      "window.larto.invoke('jsapi:backend'," + JSON.stringify(request) + ')'
    )
    assert.equal(retired.data.errno, 109)
    console.log('closed-files-verified')
  } finally {
    dialog.showOpenDialog = realOpen
  }
  const beforeAuth = authCalls
  for (const method of ['config', 'requestAuthCode', 'requestAccess'])
    assert.equal((await pendingDialog(method, {})).errorCode, 20047, method)
  assert.equal(authCalls, beforeAuth, 'covered document did not dispatch authentication')
  assert(await shell("document.querySelector('[data-tool=preview]')?.disabled ?? true"))
  guest.emit(
    'before-input-event',
    { preventDefault() {} },
    {
      type: 'keyDown',
      code: 'KeyP',
      shift: true,
      meta: process.platform === 'darwin',
      control: process.platform !== 'darwin'
    }
  )
  await shell('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))')
  assert.equal(await shell("!!document.querySelector('.previewDialog')"), false)
  console.log('closed-auth-verified')
  // Closing covers the webview without destroying the previous document.
  // A late update must not change metrics before returning a cancellation.
  const previousAngle = await page('screen.orientation.angle')
  const lateMeta = await pendingDialog('updateMeta', {
    metas: [{ name: 'orientation', content: previousAngle === 0 ? 'landscape' : 'portrait' }]
  })
  assert.equal(lateMeta.errorCode, 1002)
  assert.equal(await page('screen.orientation.angle'), previousAngle)
  assert.equal(await shell("!!document.querySelector('.dlg,.sheet')"), false)
  // The isolated profile has no account. A directory blocks replacement on
  // every supported OS, including runners where chmod is ineffective.
  mkdirSync(record)
  try {
    assert.deepEqual(await shell("window.larto.invoke('account:logout')"), {
      status: 'signedOut',
      cleanup: 'storage'
    })
    await until(
      () => shell("!!document.querySelector('[data-action=retry-cleanup]')"),
      'visible cleanup error'
    )
    assert(
      await shell(
        "document.querySelector('.loginNotice').getBoundingClientRect().top >= document.querySelector('.simulatorBar').getBoundingClientRect().bottom"
      )
    )
    await shell("document.querySelector('.loginNotice [aria-expanded=true]').click()")
    await until(
      () => shell("!!document.querySelector('.loginNotice.folded')"),
      'collapse cleanup warning'
    )
    await shell("document.querySelector('.loginNotice.folded').click()")
  } finally {
    rmdirSync(record)
  }
  await until(
    () => shell("!!document.querySelector('[data-action=retry-cleanup]')"),
    'restore cleanup warning'
  )
  await shell("document.querySelector('[data-action=retry-cleanup]').click()")
  await until(() => shell("!document.querySelector('.loginNotice')"), 'retry local cleanup')
  assert.deepEqual(await shell("window.larto.invoke('account:getState')"), { status: 'signedOut' })
  assert.equal(JSON.parse(readFileSync(record, 'utf8')).account, null)
  console.log('account-cleanup-verified')
  await shell(
    "[...document.querySelectorAll('button')].find(b=>b.textContent==='Settings').click()"
  )
  await until(() => shell("!!document.querySelector('#set-env')"), 'environment switch')
  for (const next of [originalEnv === 'feishu' ? 'lark' : 'feishu', originalEnv]) {
    await shell("document.querySelector('[aria-labelledby=set-env] [aria-checked=false]').click()")
    await until(
      () => shell("!!document.querySelector('.environmentConfirm .primary')"),
      'confirm switch'
    )
    await shell("document.querySelector('.environmentConfirm .primary').click()")
    await until(
      async () => (await env()) === next && shell("!document.querySelector('.environmentConfirm')"),
      'environment changed'
    )
    assert.equal(JSON.parse(readFileSync(record, 'utf8')).account, null)
  }
  console.log('environment-switch-verified')
  console.log('shell-verified')
}

verify().then(
  () => {
    server.close()
    app.quit()
  },
  (error) => {
    console.error(error)
    app.exit(1)
  }
)
