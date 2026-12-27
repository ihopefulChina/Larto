#!/usr/bin/env node
/**
 * End-to-end smoke test driven through the app's own MCP server.
 * Requires `pnpm build` first. Launches Electron, serves a tiny JSAPI test page,
 * then exercises navigation, emulation, DevTools docking, evaluate and console capture, and
 * finally runs one MCP session through the stdio bridge in packages/larto-mcp.
 *
 *   pnpm build && pnpm e2e
 *
 * Exit code 0 = all assertions passed. Screenshots land in the OS temp directory under
 * `larto-e2e/`.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { build } from 'vite'
import sharp from 'sharp'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const ELECTRON_PATH = require('electron')
const PORT = Number(process.env.LARTO_MCP_PORT ?? 17331)
const MCP = `http://127.0.0.1:${PORT}/mcp`
const OUT = resolve(tmpdir(), 'larto-e2e')
mkdirSync(OUT, { recursive: true })
// Scratch userData: the run must not leave its device/zoom/history in the real settings.json.
const USER_DATA = mkdtempSync(resolve(OUT, 'userdata-'))
const MCP_PACKAGE_DIR = mkdtempSync(resolve(OUT, 'mcp-package-'))

// Exercise the publishable npm artifact, not the repository's bin.mjs path. A local tarball keeps
// CI deterministic before the first registry publication while proving package files + bin entry.
let MCP_PACKAGE_ENTRY
try {
  execFileSync('npm', ['pack', '--silent', '--pack-destination', MCP_PACKAGE_DIR], {
    cwd: resolve(ROOT, 'packages/larto-mcp'),
    stdio: 'pipe'
  })
  const mcpPackage = resolve(
    MCP_PACKAGE_DIR,
    readdirSync(MCP_PACKAGE_DIR).find((name) => name.endsWith('.tgz')) ?? ''
  )
  if (!mcpPackage.endsWith('.tgz')) throw new Error('npm pack did not create an MCP package')
  const mcpPackageInstall = resolve(MCP_PACKAGE_DIR, 'install')
  execFileSync(
    'npm',
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      '--prefix',
      mcpPackageInstall,
      mcpPackage
    ],
    { stdio: 'pipe' }
  )
  // Execute the installed package entry with Node instead of relying on the platform-specific
  // `.bin` shim (`.cmd` on Windows, a symlink on Unix).
  MCP_PACKAGE_ENTRY = resolve(mcpPackageInstall, 'node_modules/larto-mcp/bin.mjs')
} catch (err) {
  rmSync(USER_DATA, { recursive: true, force: true })
  rmSync(MCP_PACKAGE_DIR, { recursive: true, force: true })
  throw err
}

const formBundle = await build({
  configFile: false,
  logLevel: 'silent',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    write: false,
    lib: {
      entry: resolve(ROOT, 'scripts/fixtures/controlled-form.jsx'),
      formats: ['iife'],
      name: 'LartoE2eForm'
    }
  }
})
const formScript = formBundle[0].output[0].code
const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>larto e2e</title></head><body style="font-family:-apple-system;padding:16px"><h3 id="h">JSAPI bridge test</h3>
<pre id="log" style="font-size:12px;white-space:pre-wrap;word-break:break-all"></pre>
<div id="inset" style="position:absolute;visibility:hidden;padding-bottom:env(safe-area-inset-bottom)"></div>
<script>
window.initialBottom=getComputedStyle(document.getElementById('inset')).paddingBottom
window.__lartoPageRequestId = __LARTO_PAGE_REQUEST_ID__
const log = (m) => { document.getElementById('log').textContent += m + '\\n'; console.info('[e2e] ' + m) }
log('ua=' + navigator.userAgent)
log('inner=' + innerWidth + 'x' + innerHeight + ' dpr=' + devicePixelRatio +
  ' screen=' + screen.width + 'x' + screen.height + ' touch=' + navigator.maxTouchPoints)
log('bridges: ios=' + !!window.WebViewJavascriptBridge + ' pc=' + !!window.__LarkPCSDK__)
if (window.WebViewJavascriptBridge) {
  window.firstSystem = new Promise(resolve=>WebViewJavascriptBridge.callHandler('getSystemInfo', {}, (r) => {
    log('getSystemInfo ' + JSON.stringify(r))
    resolve(r)
  }))
  WebViewJavascriptBridge.callHandler('biz.navigation.setTitle', { title: 'Bridge OK' }, (r) => log('setTitle ' + r.errMsg))
  WebViewJavascriptBridge.callHandler('device.notification.toast', { text: 'Hello from JSAPI', duration: 2 }, (r) => log('toast ' + r.errMsg))
}
</script><div id="form"></div><script src="/form.js"></script></body></html>`

let pageRequests = 0
// Keep the first navigation provisional long enough to catch premature readiness on about:blank.
let nextPageDelayMs = 450
let delayedPageResponses = 0
const srv = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
  if (path === '/private-network-probe') {
    req.resume()
    res.writeHead(503, { 'x-fixture': 'private-network-header' })
    res.end('private-network-response')
    return
  }
  if (path === '/form.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' })
    res.end(formScript)
    return
  }
  const isTestPage = path === '/e2e.html'
  const requestId = isTestPage ? ++pageRequests : 0
  const send = () => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    const html = page.replace('__LARTO_PAGE_REQUEST_ID__', String(requestId))
    if (requestId === 1) {
      // Commit the document before its response completes. Electron can
      // then omit webContentsId on the final mainFrame event.
      const split = html.indexOf('<script>')
      res.write(html.slice(0, split))
      setTimeout(() => res.end(html.slice(split)), 250)
    } else res.end(html)
  }
  if (isTestPage) {
    if (nextPageDelayMs > 0) {
      const delay = nextPageDelayMs
      nextPageDelayMs = 0
      delayedPageResponses++
      setTimeout(send, delay)
      return
    }
  }
  send()
}).listen(0, '127.0.0.1')
await new Promise((r) => srv.once('listening', r))
const PAGE_URL = `http://127.0.0.1:${srv.address().port}/e2e.html`
const customDevice = {
  id: 'custom-' + 'a'.repeat(32),
  name: 'QA-iPhone',
  baseId: 'nexus-5x',
  width: 421,
  height: 893,
  dpr: 2.625
}
// The protocol URL must win over this saved URL, with emulation already active on the first load.
writeFileSync(
  resolve(USER_DATA, 'settings.json'),
  JSON.stringify({
    version: 1,
    language: 'en-US',
    customDevices: [customDevice],
    lastUrl: PAGE_URL.replace('e2e.html', 'saved.html'),
    mcp: { enabled: true, port: PORT }
  })
)

// A previous instance would win the single-instance lock and answer our MCP calls instead.
try {
  await fetch(`http://127.0.0.1:${PORT}/health`)
  console.error(`another Larto instance is already serving MCP on port ${PORT}; quit it first`)
  process.exit(2)
} catch {
  /* port free */
}

const env = { ...process.env, LARTO_USER_DATA: USER_DATA }
delete env.ELECTRON_RUN_AS_NODE
const app = spawn(
  ELECTRON_PATH,
  [
    ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    '--user-data-dir=' + USER_DATA,
    '.',
    'opdev://open?url=' + encodeURIComponent(PAGE_URL)
  ],
  {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  }
)
const appExited = new Promise((resolve) => app.once('exit', () => resolve(true)))
if (process.env.LARTO_E2E_VERBOSE) app.stdout.on('data', (d) => process.stdout.write('[app] ' + d))
app.stderr.on('data', (d) => {
  const s = String(d)
  if (/\[(WARN|ERROR)\]/.test(s)) process.stdout.write('[app] ' + s)
})

let rpcId = 0
async function rpc(method, params) {
  const res = await fetch(MCP, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params })
  })
  const text = await res.text()
  const frames = text
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5)))
  return frames.find((f) => f.id === rpcId) ?? frames.at(-1) ?? JSON.parse(text)
}
async function tool(name, args = {}) {
  const r = await rpc('tools/call', { name, arguments: args })
  if (r.error || r.result?.isError)
    throw new Error(`${name}: ${JSON.stringify(r.error ?? r.result.content)}`)
  return r.result
}
const text = (r) => r.content.find((c) => c.type === 'text')?.text ?? ''
const json = (r) => JSON.parse(text(r))
const png = (r) => Buffer.from(r.content.find((c) => c.type === 'image').data, 'base64')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function checkSystem(platform, top, bottom, first = true) {
  const { modern, legacy, initial, css, metrics, firstInset } = json(
    await tool('evaluate', {
      expression: `(async()=>{
    const call=name=>new Promise(resolve=>WebViewJavascriptBridge.callHandler(name,{probe:'private-jsapi-info'},resolve))
    const modern=await call('getSystemInfo')
    const legacy=await call('device.base.getSystemInfo')
    delete legacy.deviceId
    return JSON.stringify({modern,legacy,initial:await window.firstSystem,firstInset:window.initialBottom,
    css:getComputedStyle(document.getElementById('inset')).paddingBottom,
    metrics:[innerWidth,innerHeight,screen.width,screen.height,devicePixelRatio]})
  })()`
    })
  )
  const [w, h, sw, sh, dpr] = metrics
  check(
    `system info, legacy bridge, screen and CSS safe area agree on ${platform} ${sw}×${sh}`,
    modern.platform === platform &&
      modern.language === 'en_US' &&
      modern.errMsg === 'getSystemInfo:ok' &&
      !Object.hasOwn(modern, 'deviceId') &&
      modern.statusBarHeight === top &&
      modern.windowWidth === w &&
      modern.windowHeight === h &&
      modern.screenWidth === sw &&
      modern.screenHeight === sh &&
      Math.abs(modern.pixelRatio - dpr) < 0.00001 &&
      !Object.hasOwn(modern, 'pageOrientation') &&
      (top === undefined
        ? !Object.hasOwn(modern, 'safeArea')
        : modern.safeArea?.top === top && modern.safeArea.bottom === sh - bottom) &&
      css === bottom + 'px' &&
      firstInset === css &&
      (!first || isDeepStrictEqual(initial, modern)) &&
      isDeepStrictEqual(legacy, {
        ...modern,
        language: 'en-US',
        errMsg: 'device.base.getSystemInfo:ok'
      }),
    JSON.stringify({ modern, metrics, css, firstInset, initial })
  )
}

// Executed as a single guest-page task. Rule replacement and matching must happen in
// this stack, while their callbacks run after the microtask checkpoint. Host IPC replies
// have no ordering guarantee relative to these timers.
async function probeJsapiRoutes() {
  const auth = ['config', 'requestAuthCode', 'requestAccess']
  const order = []
  const call = (name, args, local = false) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ errMsg: 'timeout' }), 5000)
      window.WebViewJavascriptBridge.callHandler(name, args, (result) => {
        clearTimeout(timer)
        if (local) order.push(result.errMsg)
        resolve(result)
      })
    })
  const mockList = [
    {
      apiName: 'getNetworkType',
      paramRules: [{ name: 'probe', regex: '^wrong$' }],
      response: { status: 'fail' }
    },
    {
      apiName: 'getNetworkType',
      paramRules: [{ name: 'probe', regExp: '^h(?=it$)' }],
      response: { data: [{ json: { networkType: 'wifi', networkAvailable: true } }] }
    },
    ...['getSystemInfo', 'device.base.getSystemInfo'].map((apiName) => ({
      apiName,
      paramRules: [{ name: 'probe', regExp: '^override$' }],
      response: { status: 'fail' }
    })),
    {
      apiName: 'device.base.getSystemInfo',
      paramRules: [{ name: 'probe', regExp: '' }],
      response: { status: 'fail' }
    },
    { apiName: 'device.base.getSystemInfo' },
    ...[...auth, '$syncMockList', '$mockListUpdated'].map((apiName) => ({
      apiName,
      response: { status: 'fail' }
    }))
  ]
  const sync = call('$syncMockList', { mockList }, true)
  const hit = call('getNetworkType', { probe: 'hit' }, true)
  // A lookup deferred to a microtask would enqueue the hit after this page timer.
  setTimeout(() => order.push('page timer'), 0)
  const miss = call('getNetworkType', { probe: 'miss' })
  const overrides = ['getSystemInfo', 'device.base.getSystemInfo'].map((method) =>
    call(method, { probe: 'override' }, true)
  )
  const legacy = call('device.base.getSystemInfo', { probe: { toString: false } }, true)
  const missSystem = call('getSystemInfo', { probe: 'miss' })
  const signedOut = auth.map((method) => call(method, { probe: 'private' }))
  const clear = call('$mockListUpdated', { mockList: [] }, true)
  const after = call('getNetworkType', {
    probe: 'hit',
    afterClear: true,
    callback: 'private-callback',
    onProgress: 'private-progress'
  })
  const unknown = call('constructor', { probe: 'private-jsapi-input' })
  const preview = call('previewImage', { urls: [], header: { token: 'private-jsapi-header' } })
  const missing = call('readFile', { filePath: 'ttfile://user/private-jsapi-file' })
  order.push('returned')
  await Promise.resolve()
  order.push('microtask')
  await Promise.all([sync, clear])
  for (const method of [
    'vibrateShort',
    'vibrateLong',
    'device.notification.vibrate',
    'makePhoneCall',
    'biz.util.getAppLanguage',
    'device.screen.lockViewOrientation',
    'device.screen.unlockViewOrientation',
    'mailto',
    'getConnectedWifi',
    'device.connection.getConnectedWifi',
    'getWifiStatus'
  ]) {
    await call(method, {
      ...(method === 'device.screen.lockViewOrientation' ? { toHorizontal: false } : {}),
      phoneNumber: 'private-jsapi-phone',
      body: 'private-jsapi-body',
      ssid: 'private-jsapi-ssid'
    })
  }
  const link = await call('openSchema', {
    schema: 'https://example.invalid/?code=private-jsapi-url#fragment'
  })
  const place = await call('chooseLocation', { name: 'private-jsapi-place' })
  const notices = []
  const tags = [{ name: 'token', content: 'private-jsapi-page', 'lk-config': 'private-jsapi-tag' }]
  for (const [name, params] of [
    ['updateMeta', { metas: tags }],
    ['pageshow', { persisted: false, navigationType: 0, meta: tags }],
    [
      'visibilitychange',
      {
        visibilityState: 'visible',
        meta: tags,
        leaveConfirmConfig: { title: 'private-jsapi-edit' }
      }
    ],
    ['enableLeaveConfirm', { effect: ['back'], content: 'private-jsapi-prompt' }],
    ['disableLeaveConfirm', {}]
  ])
    notices.push((await call(name, params)).errMsg)
  return JSON.stringify({
    notices,
    link: link.errMsg,
    place: typeof place.latitude === 'number' && typeof place.longitude === 'number',
    scan: (await call('scanCode', { private: 'private-jsapi-scan' })).result,
    order,
    legacy: (await legacy).errMsg,
    networks: (await Promise.all([hit, miss, after])).map((r) => r.networkType),
    system: [
      (await missSystem).platform,
      ...(await Promise.all(overrides)).map((r) => r.errMsg),
      (await call('getSystemInfo', { probe: 'override' })).platform
    ],
    authErrors: (await Promise.all(signedOut)).map((r) => r.errorCode),
    previewError: (await preview).errorCode,
    fileError: (await missing).errno,
    unknown: (await unknown).errorCode
  })
}

/** Spawn the npm stdio bridge against this app instance and run one MCP session through it. */
async function runBridge() {
  const proc = spawn(process.execPath, [MCP_PACKAGE_ENTRY, '--port', String(PORT), '--no-launch'], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const byId = new Map()
  let buf = ''
  proc.stdout.setEncoding('utf8').on('data', (d) => {
    buf += d
    let nl
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (!line.trim()) continue
      const msg = JSON.parse(line)
      if (msg.id !== undefined) byId.set(msg.id, msg)
    }
  })
  proc.stderr.on('data', (d) => {
    if (!/connected to Larto/.test(String(d))) process.stdout.write('[bridge] ' + d)
  })
  const send = (m) => proc.stdin.write(JSON.stringify(m) + '\n')
  const waitId = async (id, ms = 15000) => {
    const t0 = Date.now()
    while (!byId.has(id) && Date.now() - t0 < ms) await sleep(50)
    return byId.get(id)
  }
  send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'larto-e2e', version: '0' }
    }
  })
  const init = await waitId(1)
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  send({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_state', arguments: {} }
  })
  send({
    jsonrpc: '2.0',
    id: '3',
    method: 'tools/call',
    params: { name: 'get_dom', arguments: { selector: '#h' } }
  })
  send({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'set_zoom', arguments: { zoom: 'invalid' } }
  })
  send({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'network_log', arguments: { filter: 'failed', limit: 1 } }
  })
  const [list, call, dom, invalid, network] = await Promise.all([
    waitId(2),
    waitId(3),
    waitId('3'),
    waitId(4),
    waitId(5)
  ])
  proc.stdin.end()
  const exitCode = await new Promise((r) => {
    const t = setTimeout(() => {
      proc.kill()
      r('timeout')
    }, 5000)
    proc.on('exit', (code) => {
      clearTimeout(t)
      r(code)
    })
  })
  return { init, list, call, dom, invalid, network, exitCode }
}
let failures = 0
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? '  ' + extra : ''}`)
  if (!ok) failures++
}

try {
  let ready = false
  for (let i = 0; i < 60 && !ready; i++) {
    try {
      const h = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json()
      ready = !!h.guest?.attached
    } catch {}
    if (!ready) await sleep(500)
  }
  check('app started and MCP reachable', ready)
  if (!ready) throw new Error('app did not become ready')

  const fresh = json(await tool('get_state'))
  // The guest can attach before the first navigation has finished loading.
  let firstLoadComplete = false
  let firstRequests = []
  for (let attempt = 0; attempt < 60 && !firstLoadComplete; attempt++) {
    firstRequests = json(await tool('network_log'))
    firstLoadComplete = ['mainFrame', 'script'].every((type) =>
      firstRequests.some(
        (row) => row.type === type && row.status === 200 && row.origin === new URL(PAGE_URL).origin
      )
    )
    if (!firstLoadComplete) await sleep(50)
  }
  check(
    'network_log captured first page and external script with DevTools open',
    firstLoadComplete,
    JSON.stringify(firstRequests.map(({ type, status, state }) => [type, status, state]))
  )
  const devices = json(await tool('list_devices'))
  check(
    'MCP lists saved custom devices',
    devices.some(
      (d) =>
        d.id === customDevice.id &&
        d.name === customDevice.name &&
        d.platform === 'android' &&
        d.dpr === customDevice.dpr
    )
  )
  check(
    'device catalog includes the active simulator',
    devices.some((d) => d.id === fresh.guest.deviceId)
  )
  check(
    'focus_window reports window focus',
    typeof json(await tool('focus_window')).focused === 'boolean'
  )
  check(
    'cold-start protocol URL takes precedence over the saved page',
    fresh.guest.url === PAGE_URL,
    JSON.stringify({ expected: PAGE_URL, actual: fresh.guest.url })
  )
  check(
    'fresh profile defaults: iPhone 17 Pro + debugger docked',
    fresh.guest?.deviceId === 'iphone-17-pro' && fresh.showDevTools === true,
    JSON.stringify({ deviceId: fresh.guest?.deviceId, showDevTools: fresh.showDevTools })
  )
  await sleep(1000)
  await checkSystem('ios', 59, 20)
  const startupLogs = json(await tool('get_console', { limit: 50 }))
  const firstLoad = startupLogs.find((e) => /\[e2e\] inner=/.test(e.message))
  const firstAgent = startupLogs.find((e) => /\[e2e\] ua=/.test(e.message))
  check(
    'first navigation uses the iPhone 17 Pro UA with Safari minor and Lark locale',
    /iPhone OS 26_0 like .*Version\/26\.0 Mobile.*LarkLocale\/en_US/.test(
      firstAgent?.message ?? ''
    ),
    firstAgent?.message ?? 'no first-load UA'
  )
  check(
    'first page load already emulated and its console captured',
    !!firstLoad && /inner=402x771 dpr=3 screen=402x874 touch=5/.test(firstLoad.message),
    firstLoad?.message ?? 'no first-load console entry'
  )

  await tool('toggle_devtools', { show: false })
  await tool('set_zoom', { zoom: 100 })
  const requestsBeforeDeviceReload = pageRequests
  nextPageDelayMs = 650
  const deviceReloadStartedAt = Date.now()
  await tool('set_device', { deviceId: 'iphone-13' })
  check(
    'set_device waits for its correlated page reload',
    pageRequests > requestsBeforeDeviceReload && Date.now() - deviceReloadStartedAt >= 600,
    JSON.stringify({ pageRequests, elapsed: Date.now() - deviceReloadStartedAt })
  )
  await sleep(1000)
  const target = PAGE_URL + '?controlled#mode=debug'
  nextPageDelayMs = 500
  await tool('navigate', { url: target })
  check(
    'navigate resolves after the target document loads',
    json(await tool('get_state')).guest.url === target &&
      text(await tool('evaluate', { expression: 'location.href' })) === target
  )
  const debugEnabled = () =>
    JSON.parse(readFileSync(resolve(USER_DATA, 'settings.json'), 'utf8')).guestDebugIdentity ===
    true
  for (let attempt = 0; attempt < 50 && !debugEnabled(); attempt++) await sleep(20)
  check(
    'full-document debug hash reaches the main process through the shell bridge',
    debugEnabled()
  )
  await tool('fill', { selector: '#controlled-input', value: 'review' })
  await tool('click', { selector: '#submit-form' })
  check(
    'fill updates the value submitted by a React controlled form',
    text(await tool('evaluate', { expression: 'document.querySelector("output").textContent' })) ===
      'review'
  )
  for (const [selector, value] of [
    ['#disabled-input', 'new'],
    ['#quantity', 'abc']
  ]) {
    const rejected = await rpc('tools/call', { name: 'fill', arguments: { selector, value } })
    check('fill rejects editing ' + selector, rejected.result?.isError === true)
  }
  check(
    'rejected numeric fill preserves the previous value',
    text(await tool('evaluate', { expression: 'document.querySelector("#quantity").value' })) ===
      '7'
  )
  const beforeReload = pageRequests
  nextPageDelayMs = 350
  await tool('reload')
  check(
    'reload returns with the fresh document available',
    pageRequests > beforeReload &&
      Number(text(await tool('evaluate', { expression: 'window.__lartoPageRequestId' }))) ===
        pageRequests
  )
  const failedNavigation = await rpc('tools/call', {
    name: 'navigate',
    arguments: { url: 'http://127.0.0.1:1/' }
  })
  check(
    'failed navigation returns an MCP error',
    !!failedNavigation.result?.isError || !!failedNavigation.error
  )
  await tool('navigate', { url: PAGE_URL })

  const metrics = json(
    await tool('evaluate', {
      expression:
        'JSON.stringify({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,sw:screen.width,sh:screen.height,ua:navigator.userAgent})'
    })
  )
  check(
    'iphone-13 emulation (390 wide, dpr 3, screen 390x844)',
    metrics.w === 390 && metrics.dpr === 3 && metrics.sw === 390 && metrics.sh === 844,
    JSON.stringify(metrics)
  )
  check('Lark UA injected', /Lark\/\d/.test(metrics.ua))
  await checkSystem('ios', 47, 20)

  const logs = json(await tool('get_console', { limit: 50 }))
  check(
    'console captured JSAPI test lines',
    logs.some((l) => /\[e2e\] getSystemInfo/.test(l.message))
  )
  check(
    'JSAPI callbacks answered with :ok',
    logs.some((l) => /getSystemInfo .*"errMsg":"getSystemInfo:ok"/.test(l.message)) &&
      logs.some((l) => /setTitle biz\.navigation\.setTitle:ok/.test(l.message)) &&
      logs.some((l) => /toast device\.notification\.toast:ok/.test(l.message))
  )
  const probe = json(await tool('evaluate', { expression: `(${probeJsapiRoutes})()` }))
  check(
    'preload replaces and matches rules synchronously, then delivers callbacks in timer order',
    isDeepStrictEqual(probe.order, [
      'returned',
      'microtask',
      '$syncMockList:ok',
      'getNetworkType:ok',
      'page timer',
      'getSystemInfo:fail',
      'device.base.getSystemInfo:fail',
      'device.base.getSystemInfo:fail',
      '$mockListUpdated:ok'
    ]) && isDeepStrictEqual(probe.networks, ['wifi', 'wifi', 'wifi']),
    JSON.stringify(probe.order)
  )
  check(
    'empty legacy filters retain priority for JSON objects that shadow toString',
    probe.legacy === 'device.base.getSystemInfo:fail'
  )
  check(
    'rules override both system info methods only on a match and before clear',
    isDeepStrictEqual(probe.system, [
      'ios',
      'getSystemInfo:fail',
      'device.base.getSystemInfo:fail',
      'ios'
    ])
  )
  check('prototype properties are not fixed JSAPI mocks', probe.unknown === 1001)
  const pageMethods = [
    'updateMeta',
    'pageshow',
    'visibilitychange',
    'enableLeaveConfirm',
    'disableLeaveConfirm'
  ]
  check(
    'SDK page events and leave confirmation are handled',
    isDeepStrictEqual(
      probe.notices,
      pageMethods.map((name) => name + ':ok')
    )
  )
  check(
    'signed-out config, requestAuthCode and requestAccess ignore guest mock rules',
    isDeepStrictEqual(probe.authErrors, [99991691, 99991691, 99991691])
  )
  // The renderer sends the response before recording the call over IPC.
  const expectedRoutes = [
    ...pageMethods.map((name) => [name, 'shell']),
    ['config', 'main'],
    ['requestAuthCode', 'main'],
    ['requestAccess', 'main'],
    ['biz.navigation.setTitle', 'shell'],
    ['device.notification.toast', 'shell'],
    ['getSystemInfo', 'main'],
    ['device.base.getSystemInfo', 'main'],
    ['openSchema', 'mock'],
    ['chooseLocation', 'mock'],
    ['makePhoneCall', 'mock'],
    ['mailto', 'mock'],
    ['getConnectedWifi', 'mock'],
    ['device.connection.getConnectedWifi', 'mock'],
    ['getWifiStatus', 'mock'],
    ['getNetworkType', 'mock'],
    ['previewImage', 'shell'],
    ['readFile', 'main'],
    ['scanCode', 'mock'],
    ['constructor', 'mock']
  ]
  let jsapi
  let routed
  for (let i = 0; i < 50; i++) {
    jsapi = json(await tool('get_jsapi_log', { limit: 50 }))
    routed = expectedRoutes.every(([method, handler]) =>
      jsapi.some((e) => e.method === method && e.handler === handler)
    )
    if (routed && jsapi.some((e) => e.params?.afterClear)) break
    await sleep(40)
  }
  check('JSAPI log identifies main, shell and fixed mock handlers', routed)
  check(
    'link and location mocks still answer the page without sharing their data with MCP',
    probe.link === 'openSchema:ok' &&
      probe.place &&
      ['openSchema', 'chooseLocation'].every((method) =>
        jsapi.some(
          (e) =>
            e.method === method &&
            e.ok &&
            isDeepStrictEqual(e.params, {}) &&
            isDeepStrictEqual(e.result, {})
        )
      ) &&
      !JSON.stringify(jsapi).includes('private-jsapi-')
  )
  check(
    'MCP redacts legacy language and orientation, vibration, Wi-Fi, phone and email payloads',
    [
      'vibrateShort',
      'vibrateLong',
      'device.notification.vibrate',
      'makePhoneCall',
      'biz.util.getAppLanguage',
      'device.screen.lockViewOrientation',
      'device.screen.unlockViewOrientation',
      'mailto',
      'getConnectedWifi',
      'device.connection.getConnectedWifi',
      'getWifiStatus'
    ].every((method) =>
      jsapi.some(
        (e) =>
          e.method === method &&
          e.ok &&
          isDeepStrictEqual(e.params, {}) &&
          isDeepStrictEqual(e.result, {})
      )
    ) && !JSON.stringify(jsapi).includes('Feishu H5 MOCK')
  )
  check(
    'MCP omits page metadata, cached navigation and confirmation text',
    pageMethods.every((method) =>
      jsapi.some(
        (e) =>
          e.method === method &&
          e.ok &&
          isDeepStrictEqual(e.params, {}) &&
          isDeepStrictEqual(e.result, {})
      )
    ) && !JSON.stringify(jsapi).includes('private-jsapi-')
  )
  check(
    'default QR result stays compatible and scan content stays out of MCP',
    probe.scan === 'https://open.feishu.cn' &&
      jsapi.some(
        (e) =>
          e.method === 'scanCode' &&
          isDeepStrictEqual(e.params, {}) &&
          isDeepStrictEqual(e.result, {})
      )
  )
  check(
    'system info log omits screen data and identifiers',
    routed &&
      jsapi
        .filter((e) => ['getSystemInfo', 'device.base.getSystemInfo'].includes(e.method))
        .every((e) => isDeepStrictEqual(e.params, {}) && isDeepStrictEqual(e.result, {}))
  )
  check(
    'file, invalid preview and unknown JSAPI keep sensitive input out of MCP',
    probe.previewError === 104 &&
      probe.fileError === 203 &&
      jsapi.some((e) => e.method === 'readFile' && e.result?.errorCode === 203) &&
      !JSON.stringify(jsapi).includes('private-jsapi-') &&
      jsapi.some((e) => e.method === 'previewImage' && e.result?.errorCode === 104)
  )
  check(
    'MCP retains authentication error codes without recording request or response data',
    ['config', 'requestAuthCode', 'requestAccess'].every((method) =>
      jsapi.some(
        (e) =>
          e.method === method &&
          e.ok === false &&
          isDeepStrictEqual(e.params, {}) &&
          isDeepStrictEqual(e.result, { errorCode: 99991691 })
      )
    )
  )
  check(
    'only a regex miss and a post-clear call reach the fixed network mock',
    isDeepStrictEqual(
      jsapi.filter((e) => e.method === 'getNetworkType').map((e) => [e.handler, e.params]),
      [
        ['mock', { probe: 'miss' }],
        ['mock', { probe: 'hit', afterClear: true }]
      ]
    ) && !jsapi.some((e) => ['$syncMockList', '$mockListUpdated'].includes(e.method))
  )

  const rapidSwitchStartedAt = Date.now()
  const delayedResponsesBeforeRapidSwitch = delayedPageResponses
  const pageRequestsBeforeRapidSwitch = pageRequests
  nextPageDelayMs = 650
  const firstRapidSwitch = tool('set_device', { deviceId: 'nexus-5' })
  // Start the newer command only after the older command's deliberately slow reload began.
  for (let i = 0; i < 500 && delayedPageResponses === delayedResponsesBeforeRapidSwitch; i++) {
    await sleep(10)
  }
  if (delayedPageResponses === delayedResponsesBeforeRapidSwitch) {
    throw new Error('rapid-switch setup did not observe the first reload within 5 seconds')
  }
  const secondRapidSwitch = tool('set_device', { deviceId: 'iphone-13' })
  const rapidSwitches = await Promise.allSettled([firstRapidSwitch, secondRapidSwitch])
  // Let the intentionally delayed, now-aborted response arrive. It must not replace the newer
  // page that the second command loaded and acknowledged.
  await sleep(800)
  const committedRapidRequest = Number(
    text(await tool('evaluate', { expression: 'window.__lartoPageRequestId' }))
  )
  const rapidState = json(await tool('get_state'))
  check(
    'rapid device commands correlate or reject without a stale reload',
    delayedPageResponses > delayedResponsesBeforeRapidSwitch &&
      rapidSwitches[0]?.status === 'rejected' &&
      rapidSwitches[1]?.status === 'fulfilled' &&
      pageRequests >= pageRequestsBeforeRapidSwitch + 2 &&
      committedRapidRequest === pageRequests &&
      rapidState.guest?.deviceId === 'iphone-13' &&
      Date.now() - rapidSwitchStartedAt < 10_000,
    JSON.stringify({
      results: rapidSwitches.map((result) => result.status),
      deviceId: rapidState.guest?.deviceId,
      pageRequests,
      committedRapidRequest,
      delayedPageResponses,
      elapsed: Date.now() - rapidSwitchStartedAt
    })
  )

  await tool('set_device', { deviceId: 'nexus-5' })
  await sleep(1500)
  const android = json(
    await tool('evaluate', {
      expression: 'JSON.stringify({w:innerWidth,dpr:devicePixelRatio,ua:navigator.userAgent})'
    })
  )
  check(
    'android device switch applies UA + width',
    /Android/.test(android.ua) && android.w === 360,
    JSON.stringify(android)
  )

  await tool('set_device', { deviceId: 'nexus-5x' })
  await checkSystem('android', 20, 0)
  const fractional = json(
    await tool('evaluate', {
      expression:
        'JSON.stringify({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,ua:navigator.userAgent})'
    })
  )
  check(
    'Nexus 5x uses its fractional DPR and mobile viewport',
    fractional.w === 411 &&
      fractional.h === 667 &&
      Math.abs(fractional.dpr - 2.6) < 0.00001 &&
      /Android 10; Nexus 5x.*LarkLocale\/en_US/.test(fractional.ua),
    JSON.stringify(fractional)
  )

  await tool('toggle_devtools', { show: true })
  await sleep(500)
  nextPageDelayMs = 1200
  const pcResizeStartedAt = Date.now()
  const pcSwitch = tool('set_device', { deviceId: 'pc-mac' })
  await sleep(250)
  await tool('toggle_devtools', { show: false })
  await pcSwitch
  check(
    'PC resize observer does not steal a slow set_device acknowledgement',
    Date.now() - pcResizeStartedAt >= 1100 && Date.now() - pcResizeStartedAt < 10_000,
    `${Date.now() - pcResizeStartedAt}ms`
  )
  await sleep(300)
  await checkSystem('darwin', undefined, 0, false)
  const adaptivePc = json(
    await tool('evaluate', {
      expression:
        'JSON.stringify({w:innerWidth,h:innerHeight,sw:screen.width,sh:screen.height,ua:navigator.userAgent})'
    })
  )
  check(
    'PC fit mode keeps viewport and screen metrics aligned',
    adaptivePc.w === adaptivePc.sw &&
      adaptivePc.h === adaptivePc.sh &&
      /Macintosh/.test(adaptivePc.ua),
    JSON.stringify(adaptivePc)
  )
  await tool('set_device', { deviceId: 'nexus-5' })
  await sleep(1000)

  await tool('set_zoom', { zoom: 75 })
  await sleep(500)
  await checkSystem('android', 20, 0)
  const zoomed = json(
    await tool('evaluate', { expression: 'JSON.stringify({w:innerWidth,dpr:devicePixelRatio})' })
  )
  check(
    'zoom keeps CSS viewport stable',
    zoomed.w === 360 && zoomed.dpr === 3,
    JSON.stringify(zoomed)
  )
  await tool('set_zoom', { zoom: 100 })
  // Return to the product default for final visual QA and the stdio bridge assertion below.
  await tool('set_device', { deviceId: 'iphone-17-pro' })
  await sleep(1000)

  await tool('toggle_devtools', { show: true })
  const startupDeadline = Date.now() + 90_000
  let st = json(await tool('get_state'))
  while (
    !(st.devtools?.open && st.devtools?.targetOpen && st.devtools?.visible) &&
    Date.now() < startupDeadline
  ) {
    await sleep(150)
    st = json(await tool('get_state'))
  }
  check(
    'DevTools docked (devtools:// frontend loaded)',
    st.devtools?.open === true &&
      st.devtools?.visible === true &&
      /^devtools:\/\//.test(st.devtools.url ?? ''),
    JSON.stringify({ bounds: st.devtools?.bounds, visible: st.devtools?.visible })
  )
  check('MCP reports the live custom inspector connection', st.devtools?.targetOpen === true)
  await tool('reload')
  await checkSystem('ios', 59, 20)
  await tool('set_device', { deviceId: 'nexus-5x' })
  await checkSystem('android', 20, 0)
  await tool('set_device', { deviceId: customDevice.id })
  await checkSystem('android', 20, 0)
  const customMetrics = json(
    await tool('evaluate', {
      expression:
        'JSON.stringify([screen.width,screen.height,innerWidth,innerHeight,devicePixelRatio,navigator.userAgent])'
    })
  )
  check(
    'custom name cannot spoof Android UA',
    isDeepStrictEqual(customMetrics.slice(0, 5), [421, 893, 421, 829, 2.625]) &&
      customMetrics[5].includes('Nexus 5x') &&
      !customMetrics[5].includes('iPhone')
  )
  const unknown = await rpc('tools/call', {
    name: 'set_device',
    arguments: { deviceId: 'custom-' + 'b'.repeat(32) }
  })
  check(
    'unknown MCP device cannot change emulation',
    !!(unknown.error || unknown.result?.isError) &&
      json(await tool('get_state')).guest.deviceId === customDevice.id
  )
  await tool('set_device', { deviceId: 'iphone-17-pro' })
  await checkSystem('ios', 59, 20)
  const dt = png(await tool('screenshot', { target: 'devtools' }))
  writeFileSync(`${OUT}/devtools.png`, dt)
  check('DevTools screenshot captured', dt.length > 10_000, `${dt.length} bytes`)
  // Existing window clients still receive the unmodified shell.
  const shellWithDevTools = png(await tool('screenshot', { target: 'window' }))
  writeFileSync(`${OUT}/shell-with-devtools.png`, shellWithDevTools)
  check('shell frame with DevTools layout captured', shellWithDevTools.length > 10_000)
  const workspace = await tool('screenshot', { target: 'workspace' })
  const pixels = png(workspace)
  writeFileSync(`${OUT}/workspace.png`, pixels)
  const dock = workspace._meta?.['larto/dock']
  const shellSize = await sharp(shellWithDevTools).metadata()
  const size = await sharp(pixels).metadata()
  const inspector = await sharp(dt).metadata()
  check(
    'workspace preserves the toolbar and places the native inspector inside the shell',
    dock &&
      dock.x > 0 &&
      dock.y > 0 &&
      size.width === shellSize.width &&
      size.height === shellSize.height &&
      dock.width + dock.x <= size.width &&
      dock.height + dock.y <= size.height &&
      Math.abs(inspector.width - dock.width) <= 2 &&
      Math.abs(inspector.height - dock.height) <= 2
  )
  // A file-size test alone accepts an empty native view. Match actual tabs
  // against an independent DevTools capture, without assuming theme or DPI.
  const strip = async (image, left, top, width) =>
    sharp(image)
      .extract({ left, top, width, height: 40 })
      .resize(120, 10, { fit: 'fill' })
      .greyscale()
      .raw()
      .toBuffer()
  const a = await strip(pixels, dock.x, dock.y, dock.width)
  const b = await strip(dt, 0, 0, inspector.width)
  const distance = a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length
  check(
    'workspace displays the same DevTools tabs',
    Math.max(...a) - Math.min(...a) > 16 && distance < 10,
    'mean pixel difference ' + distance.toFixed(2)
  )

  await tool('toggle_devtools', { show: false })
  await sleep(500)
  const closedInspector = json(await tool('get_state')).devtools
  check('DevTools closed', closedInspector?.open === false && closedInspector.targetOpen === false)

  const win = png(await tool('screenshot', { target: 'window' }))
  writeFileSync(`${OUT}/window.png`, win)
  check('window screenshot captured', win.length > 10_000, `${win.length} bytes`)
  const closedWorkspace = await tool('screenshot', { target: 'workspace' })
  check(
    'workspace excludes closed DevTools',
    closedWorkspace._meta?.['larto/dock'] === null && png(closedWorkspace).length > 10_000
  )

  await tool('set_theme', { mode: 'light' })
  await sleep(300)
  check('theme switch reflected in state', json(await tool('get_state')).theme === 'light')
  await tool('set_theme', { mode: 'system' })

  await tool('evaluate', {
    expression:
      'localStorage.setItem("larto-check", "before");sessionStorage.setItem("larto-check","before")'
  })
  const beforeClear = pageRequests
  nextPageDelayMs = 350
  await tool('clear_cache')
  check(
    'clear_cache waits for cleared storage and the new document',
    pageRequests > beforeClear &&
      text(
        await tool('evaluate', {
          expression:
            'localStorage.getItem("larto-check") === null && sessionStorage.getItem("larto-check") === null && window.__lartoPageRequestId === ' +
            pageRequests
        })
      ) === 'true'
  )
  check(
    'clear_cache keeps page alive',
    /larto e2e|Bridge OK/.test(text(await tool('evaluate', { expression: 'document.title' })))
  )
  await tool('evaluate', {
    expression: `for(let i=0;i<3;i++)console.warn('[repeat] same line');console.debug('[repeat] debug')
    //# sourceURL=https://dev.test/stock.js?code=hidden-sentinel#token`
  })
  const warnings = json(await tool('get_console', { level: 'warning', limit: 2 }))
  const debug = json(await tool('get_console', { level: 'verbose', limit: 1 }))
  check(
    'console MCP keeps chronological individual entries, filtered limits and clean sources',
    warnings.length === 2 &&
      warnings.every(
        (row) =>
          row.message === '[repeat] same line' &&
          row.source === 'https://dev.test/stock.js' &&
          Object.keys(row).sort().join(',') === 'level,line,message,source,ts'
      ) &&
      debug[0]?.message === '[repeat] debug'
  )
  await tool('clear_console')
  check(
    'clear_console discards page logs',
    !json(await tool('get_console')).some((e) => e.message.includes('[e2e]'))
  )

  // packages/larto-mcp: the stdio bridge must expose the same server to stdio-only
  // clients. Drive a full initialize → tools/list → tools/call round trip through it.
  await tool('evaluate', {
    expression: `fetch('/private-network-probe?token=private-network-query',{
    method:'POST',headers:{'x-test':'private-network-request'},body:'private-network-body'
  }).then(r=>r.text())`
  })
  let failuresOnly = []
  for (let i = 0; i < 50; i++) {
    failuresOnly = json(await tool('network_log', { filter: 'failed', limit: 1 }))
    if (failuresOnly[0]?.status === 503) break
    await sleep(40)
  }
  const failed = failuresOnly[0]
  check(
    'network_log reports the failed POST without paths, query, headers or body',
    failed?.method === 'POST' &&
      failed.type === 'xhr' &&
      failed.issue === 'server' &&
      failed.status === 503 &&
      failed.durationMs >= 0 &&
      isDeepStrictEqual(
        Object.keys(failed).sort(),
        [
          'id',
          'startMs',
          'origin',
          'method',
          'type',
          'status',
          'error',
          'cached',
          'durationMs',
          'slow',
          'state',
          'issue'
        ].sort()
      ) &&
      !JSON.stringify(failuresOnly).includes('private-network') &&
      !('path' in failed) &&
      !('url' in failed)
  )
  const bridge = await runBridge()
  check(
    'stdio bridge: initialize answered locally without launching the app',
    bridge.init?.result?.serverInfo?.name === 'larto',
    JSON.stringify(bridge.init?.result?.serverInfo ?? bridge.init?.error)
  )
  const bridgeTools = bridge.list?.result?.tools?.map((t) => t.name) ?? []
  check(
    'stdio bridge: tools/list matches HTTP tools/list',
    bridgeTools.length === 19 &&
      isDeepStrictEqual(bridge.list.result, (await rpc('tools/list', {})).result),
    `${bridgeTools.length} tools`
  )
  check(
    'stdio bridge: network_log returns the same filtered request as HTTP',
    bridgeTools.includes('network_log') &&
      isDeepStrictEqual(json(bridge.network.result), failuresOnly)
  )
  const bridgeState = JSON.parse(
    bridge.call?.result?.content?.find((c) => c.type === 'text')?.text ?? 'null'
  )
  check(
    'stdio bridge: tools/call get_state round trip',
    bridgeState?.guest?.deviceId === 'iphone-17-pro' && bridge.exitCode === 0,
    JSON.stringify({ deviceId: bridgeState?.guest?.deviceId, exit: bridge.exitCode })
  )
  check(
    'stdio bridge: concurrent string ID and tool validation error',
    bridge.dom?.result?.content?.[0]?.text?.includes('<h3 id="h">') &&
      bridge.invalid?.result?.isError === true
  )
  for (const scenario of ['recovery', 'saved', 'typed', 'external', 'cleared']) {
    const startupProfile = resolve(MCP_PACKAGE_DIR, 'startup-profile-' + scenario)
    mkdirSync(startupProfile)
    const startupTest = execFileSync(
      ELECTRON_PATH,
      [
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        '--user-data-dir=' + startupProfile,
        '--disable-gpu',
        resolve(
          ROOT,
          scenario === 'recovery'
            ? 'scripts/fixtures/startup-recovery.mjs'
            : 'scripts/fixtures/startup-proxy.mjs'
        )
      ],
      {
        cwd: ROOT,
        env: {
          ...env,
          LARTO_STARTUP_DESTINATION: scenario,
          LARTO_USER_DATA: startupProfile,
          LARTO_STARTUP_TEST_PROFILE: startupProfile
        },
        timeout: 60000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    if (scenario === 'recovery') {
      check(
        'slow startup recovery, guarded restart and first update after proxy readiness',
        startupTest.includes('startup-recovery-verified')
      )
      continue
    }
    check(
      scenario === 'cleared'
        ? 'clearing history during proxy recovery prevents a deferred write'
        : scenario === 'typed'
          ? 'a submitted address supersedes a queued startup link'
          : scenario === 'external'
            ? 'a subsequent OS link wins even with a delayed shell notification'
            : 'startup proxy failure stops on blank, recovers the simulator and opens one emulated document',
      startupTest.includes('startup-proxy-verified')
    )
  }
  const entryCases = {
    fresh: 'local start page opens the first emulated address without a CDN',
    restart: 'manual startup keeps recent addresses without requesting them',
    login: 'startup ignores legacy sign-in callbacks and retains other recent pages',
    once: 'one-time navigation queued during a device change leaves no recent or startup address',
    external: 'external edits stop writes and require a fresh check before a confirmed restart',
    damaged: 'a truncated settings file survives startup, preference changes and window persistence'
  }
  for (const [run, description] of Object.entries(entryCases)) {
    const separate = ['once', 'damaged', 'external'].includes(run)
    const entryProfile = resolve(MCP_PACKAGE_DIR, separate ? 'start-' + run : 'start-page')
    if (separate || run === 'fresh') mkdirSync(entryProfile)
    const result = execFileSync(
      ELECTRON_PATH,
      [
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        '--user-data-dir=' + entryProfile,
        '--disable-gpu',
        resolve(ROOT, 'scripts/fixtures/start-page.mjs')
      ],
      {
        cwd: ROOT,
        env: {
          ...env,
          LARTO_USER_DATA: entryProfile,
          LARTO_ENTRY_TEST_PROFILE: entryProfile,
          LARTO_ENTRY_RUN: run
        },
        timeout: 60000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    check(
      description,
      result.includes('start-page-verified') &&
        (run !== 'damaged' ||
          readFileSync(resolve(entryProfile, 'settings.json'), 'utf8').endsWith('"local-draft"'))
    )
  }
  const panelProfile = resolve(MCP_PACKAGE_DIR, 'startup-panel')
  mkdirSync(panelProfile)
  for (const run of ['fresh', 'restart']) {
    const result = execFileSync(
      ELECTRON_PATH,
      [
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        '--user-data-dir=' + panelProfile,
        '--disable-gpu',
        resolve(ROOT, 'scripts/fixtures/startup-panel.mjs')
      ],
      {
        cwd: ROOT,
        env: {
          ...env,
          LARTO_USER_DATA: panelProfile,
          LARTO_PANEL_TEST_PROFILE: panelProfile,
          LARTO_PANEL_RUN: run
        },
        timeout: 60000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    if (run === 'restart') {
      check(
        'returning to a saved workspace does not initialize unused MCP, updater or QR modules',
        result.includes('startup-imports-verified')
      )
      check(
        'mobile first paint fits before Rust is ready, bottom taps reach the page and manual zoom is retained',
        result.includes('startup-fit-verified')
      )
    }
    check(
      run === 'fresh'
        ? 'cancel a queued link before attach without reopening a stale address'
        : 'first JSAPI, network and console data precede on-demand DevTools without a reload',
      result.includes('startup-panel-verified')
    )
  }
  const recoveryProfile = resolve(MCP_PACKAGE_DIR, 'recovery-profile')
  mkdirSync(recoveryProfile)
  const recoveryTest = spawnSync(
    ELECTRON_PATH,
    [
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      '--user-data-dir=' + recoveryProfile,
      '--disable-gpu',
      resolve(ROOT, 'scripts/fixtures/page-recovery.mjs')
    ],
    {
      cwd: ROOT,
      env: {
        ...env,
        LARTO_USER_DATA: recoveryProfile,
        LARTO_RECOVERY_TEST_PROFILE: recoveryProfile
      },
      timeout: 60000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )
  if (recoveryTest.error) throw recoveryTest.error
  if (recoveryTest.status !== 0)
    throw new Error('Page recovery failed: ' + recoveryTest.stderr.slice(-2000))
  const recovery = recoveryTest.stdout
  check(
    'aborted navigation excludes address parameters from terminal and file logs',
    ![
      recovery,
      recoveryTest.stderr,
      readFileSync(resolve(recoveryProfile, 'logs/main.log'), 'utf8')
    ].some((log) => log.includes('private='))
  )
  check(
    'blocked startup can be replaced, stopped and retried before first commit',
    recovery.includes('first-request-verified')
  )
  check(
    'MCP reads devices and all three logs before Rust needs the SDK for navigation',
    recovery.includes('mcp-imports-verified')
  )
  check(
    'MCP resolves local and opdev targets and retries after an explicit blank page',
    recovery.includes('mcp-address-verified')
  )
  check(
    'closing a stalled screenshot releases the device queue',
    recovery.includes('cancelled-frame-verified')
  )
  check(
    'guest process loss, MCP state, page reload and JSAPI recovery',
    recovery.includes('renderer-recovery-verified')
  )
  check(
    'browser port rejection returns the full address for editing',
    recovery.includes('restricted-port-verified')
  )
  check(
    'JSAPI callbacks continue during a stalled log write and diagnostics arrive in order',
    recovery.includes('jsapi-backpressure-verified')
  )
  const shellProfile = resolve(MCP_PACKAGE_DIR, 'shell-profile')
  mkdirSync(shellProfile)
  const shellTest = execFileSync(
    ELECTRON_PATH,
    [
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      '--user-data-dir=' + shellProfile,
      '--disable-gpu',
      resolve(ROOT, 'scripts/fixtures/shell-session.mjs')
    ],
    {
      cwd: ROOT,
      env: { ...env, LARTO_USER_DATA: shellProfile, LARTO_SHELL_TEST_PROFILE: shellProfile },
      // The shell suite includes several separate DevTools cold starts.
      // Keep each operation's own deadline, including the 90 s startup bound.
      timeout: 300_000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit']
    }
  )
  check(
    'isolated shell, PC and Android callbacks, SDK navigation and closeWindow',
    shellTest.includes('shell-verified')
  )
  check(
    'closing a simulator cancels pending authentication and blocks new calls from its webview',
    shellTest.includes('closed-auth-verified')
  )
  check(
    'closing a simulator invalidates pending file dialogs, reads and writes until the next document',
    shellTest.includes('closed-files-verified')
  )
  check(
    'late replies cannot settle another document’s auth callback',
    shellTest.includes('document-replies-verified')
  )
  check(
    'HTTP 204 and stopped reload preserve JSAPI buttons, real auth routing and preload callback order',
    shellTest.includes('reload-jsapi-verified')
  )
  check(
    'invalid schemes stay editable, pasted opdev navigates and saves only the target',
    shellTest.includes('address-deep-link-verified')
  )
  check(
    'paused JSAPI counts include evicted new entries',
    shellTest.includes('trace-retention-verified')
  )
  check(
    'invalid and superseded URL submissions, bookmark draft restoration',
    shellTest.includes('address-draft-verified')
  )
  check(
    'relative paths use the current site only after explicit editing',
    shellTest.includes('address-path-verified')
  )
  check(
    'masked addresses, editing before navigation and deletion without unintended reload',
    shellTest.includes('address-fill-verified')
  )
  check(
    'one-time sign-in URLs remain navigable, editable and separate from bookmarks and history',
    shellTest.includes('address-login-verified')
  )
  check(
    'named bookmarks, selected recent deletion and startup history privacy',
    shellTest.includes('address-verified')
  )
  check(
    'automatic zoom tracks both axes, orientation, sash and MCP without reloading',
    shellTest.includes('auto-fit-verified')
  )
  check(
    'native and keyboard resizing preserve automatic width, final drag position and cancellation',
    shellTest.includes('split-resize-verified')
  )
  check(
    'toolbar editing, overflow, cancel, pin order and network recovery',
    shellTest.includes('toolbar-verified')
  )
  check(
    'custom devices: edit, first metrics, callback order, auth and removal',
    shellTest.includes('custom-devices-verified')
  )
  check(
    'guest link targets, POST bodies, referrers, history and failure recovery',
    shellTest.includes('guest-targets-verified')
  )
  check(
    'quick actions, device aliases, saved draft, auth bypasses Mock, callback timing and dock shortcuts',
    shellTest.includes('quick-actions-verified')
  )
  check(
    'workbench shortcut recording, native reservations, swaps, disabling, reset and guest callbacks',
    shellTest.includes('shortcut-settings-verified')
  )
  check(
    'page search, case, reverse, IME, draft retention and document isolation',
    shellTest.includes('find-page-verified')
  )
  check(
    'page matches outside the scaled tablet canvas and native DevTools shortcuts',
    shellTest.includes('find-tablet-verified')
  )
  check(
    'device panel, copy JSON, keyboard focus and live PC viewport at 75%',
    shellTest.includes('device-info-verified')
  )
  check(
    'legacy 90% zoom, tablet fit below 50%, unchanged CSS metrics and restored PC zoom',
    shellTest.includes('tablet-fit-verified')
  )
  check(
    'workspace back/forward, SPA menu lifetime, shortcuts and redirects',
    shellTest.includes('browser-history-verified')
  )
  check(
    'navigation visibility, iOS system back, PC menu selection and document reset',
    shellTest.includes('navigation-verified')
  )
  check(
    'iOS paired buttons, same-origin retention, stale click isolation and device reset',
    shellTest.includes('navigation-policy-verified')
  )
  const engine =
    process.env.LARTO_DISABLE_RUST_SIDECAR === '1'
      ? 'TypeScript'
      : process.env.LARTO_RUST_SIDECAR
        ? 'Rust'
        : ''
  check(
    'preview port check is manual, retires late results and revokes a removed adapter',
    shellTest.includes('preview-local-check-verified')
  )
  check(
    'LAN adapter priority, explicit choice, removal and QR recovery',
    shellTest.includes('preview-adapters-verified')
  )
  check(
    'short and dense QR exports locate without fixed positions and preserve the complete deep link',
    shellTest.includes('preview-finders-verified')
  )
  check(
    'QR zoom, Escape, clipboard fallback and stale image rejection',
    shellTest.includes('preview-copy-zoom-verified')
  )
  check(
    'mobile preview PNG decodes to the exact deep link, oversize copy and original PC target',
    shellTest.includes(('preview-verified ' + engine).trim())
  )
  check(
    'damaged local session offers a retry, recovery clears the warning and later retries are ignored',
    shellTest.includes('account-recovery-verified')
  )
  check(
    'an environment change waits for confirmation and can be cancelled or switched back',
    shellTest.includes('environment-switch-verified')
  )
  check(
    'sign-out reports a failed local cleanup and retries after storage recovers',
    shellTest.includes('account-cleanup-verified')
  )
  check(
    'cancel, failed navigation and retry preserve diagnostic history and file access',
    shellTest.includes('sign-in-continuity-verified')
  )
  check(
    'desktop preview signs in from the dialog, reuses one window and retains the latest URL on cancellation',
    shellTest.includes('desktop-sign-in-verified') &&
      (!engine ||
        readFileSync(resolve(shellProfile, 'logs/main.log'), 'utf8').includes(
          'passport login routes: ' + engine
        ))
  )
  check(
    'MCP status loads on demand and does not block the first page or settings',
    shellTest.includes('mcp-lazy-verified')
  )
  check(
    'DevTools restores the size of the previous separate window',
    shellTest.includes('devtools-size-verified') &&
      (!engine ||
        readFileSync(resolve(shellProfile, 'logs/main.log'), 'utf8').includes(
          'DevTools window placement: ' + engine
        ))
  )
  check(
    'page logs remain usable while Chromium starts',
    shellTest.includes('cold-inspector-verified')
  )
  check(
    'reconnecting an interrupted inspector preserves the page and offline state',
    shellTest.includes('inspector-recovery-verified')
  )
  check(
    'DevTools reports background connection and rejects stale detach without leaving page logs',
    shellTest.includes('inspector-background-verified')
  )
  check(
    'reloading only DevTools restores element selection, touch and offline simulation',
    shellTest.includes('inspector-connecting-verified') &&
      shellTest.includes('inspector-reload-verified')
  )
  check(
    'no unexpected page retries or SDK notifications on offline inspector recovery',
    shellTest.includes('inspector-network-events-verified')
  )
  check(
    'simulator locale, JSAPI and UA agree, inspector retains draft, preferences and offline state',
    shellTest.includes('devtools-window-verified') &&
      shellTest.includes('appearance-verified') &&
      (!engine ||
        readFileSync(resolve(shellProfile, 'logs/main.log'), 'utf8').includes(
          'device languages: ' + engine
        ))
  )
  check(
    'Web Storage refresh tracks full keys, same-size edits and read-only removed entries',
    shellTest.includes(('storage-refresh-verified ' + engine).trim())
  )
  check(
    'Web Storage protects same-name entries, unsaved edits, conflicts and delayed writes',
    shellTest.includes(('web-storage-verified ' + engine).trim())
  )
  check(
    'per-origin Web Storage, IndexedDB, Cache Storage, Service Workers and files keep shared cookies',
    shellTest.includes('site-data-verified') &&
      (!engine ||
        readFileSync(resolve(shellProfile, 'logs/main.log'), 'utf8').includes(
          'guest data cleared using ' + engine + ' plan'
        ))
  )
  check(
    'viewport and full-page PNG pixels, copy, save, size limits and stale document cancellation',
    shellTest.includes(('capture-verified ' + engine).trim())
  )
  check(
    'scan images, barcode input, Mock priority, confirmation and late result cancellation',
    shellTest.includes(('scan-verified ' + engine).trim())
  )
  check(
    'site permission controls, clipboard completion and navigation cancellation',
    shellTest.includes(('permissions-verified ' + engine).trim())
  )
  check(
    'openSchema preview consent, isolation, rule priority and expired document',
    shellTest.includes('web-preview-verified')
  )
  check(
    'openSchema proxy cancellation, same-origin replacement, network diagnostics and attachment blocking',
    shellTest.includes(('preview-diagnostics-verified ' + engine).trim())
  )
  check(
    'openSchema waits for the main document after subframe history changes and rejects truncated HTML',
    shellTest.includes('preview-frame-verified ' + engine)
  )
  check(
    'JSAPI search counts, event tabs, ordered auth context, expired rule hits and keyboard return',
    shellTest.includes('trace-filter-verified ' + engine)
  )
  check(
    'callback diagnostics preserve timer order, auth errors and log privacy',
    shellTest.includes('callback-diagnostics-verified ' + engine)
  )
  check(
    'H5 auth fields, safe diagnostic copy, paused and hidden document changes',
    shellTest.includes(('auth-diagnostics-verified ' + engine).trim())
  )
  check(
    'JSAPI inspector, rule origins, interrupted dialogs and native DevTools tab switching',
    shellTest.includes(('inspector-verified ' + engine).trim())
  )
  check(
    'edit the original matched rule and reject stale or page-owned targets',
    shellTest.includes('trace-rule-target-verified')
  )
  check(
    'event listener lookup, outbound event filters and image-only menus',
    shellTest.includes('event-inspector-verified') && shellTest.includes('menu-image-verified')
  )
  check(
    'JSAPI catalog matches SDK aliases, reserved calls, trace direction and mock conditions',
    shellTest.includes(('method-catalog-verified ' + engine).trim())
  )
  check(
    'phone and mail field diagnostics, blank templates, private bridge messages and local rule timing',
    shellTest.includes('contact-fields-verified ' + engine)
  )
  check(
    'permission mocks, private field checks, real authentication order and page rule timing',
    shellTest.includes('access-review-verified ' + engine)
  )
  check(
    'legacy SDK callback hints and exact matching of saved literal bridge rules',
    shellTest.includes(('legacy-catalog-verified ' + engine).trim())
  )
  check(
    'mock scope on first script, navigation during edit, test site and empty hot update',
    shellTest.includes(('mock-sites-verified ' + engine).trim())
  )
  check(
    'mock rule form, protected methods, preview, conflicts and ordered guest callbacks',
    shellTest.includes(('rule-editor-verified ' + engine).trim())
  )
  check(
    'mock probe recovers after a literal rule is removed and distinguishes event listeners',
    shellTest.includes(('mock-probe-verified ' + engine).trim())
  )
  check(
    'bulk JSON preview, append without duplicates, protected removals and delayed retry',
    shellTest.includes(('batch-editor-verified ' + engine).trim())
  )
  check(
    'matching Mock cases, switching, copying, failed save recovery and live callbacks',
    shellTest.includes(('mock-cases-verified ' + engine).trim())
  )
  check(
    'dialog order, keyboard, focus isolation and shared loading state',
    shellTest.includes('feedback-verified')
  )
  check(
    'vibration badge, burst count, layout stability, toast, replay, background and synchronous mock priority',
    shellTest.includes('vibration-verified')
  )
  check(
    'JSAPI exact codes, scoped error options, evicted authentication and retained totals',
    shellTest.includes('trace-codes-verified ' + engine)
  )
  check(
    'JSAPI call statistics respect filters and pause, locate precise records and restore reading position',
    shellTest.includes('call-summary-verified ' + engine)
  )
  check(
    'nearby activity retains the occurrence, restores request filters and invalidates on clear',
    ['console', 'network', 'jsapi'].every((source) =>
      shellTest.includes('activity-' + source + '-verified ' + engine)
    )
  )
  check(
    'nearby activity copies only the filtered redacted preview and drops late results on clear',
    shellTest.includes('activity-summary-verified ' + engine)
  )
  check(
    'repeat log navigation, context, search counts and exact clipboard timestamp',
    shellTest.includes('console-occurrences-verified')
  )
  check(
    'partial SDK and listener names in Quick Actions',
    shellTest.includes('quick-prefix-verified')
  )
  check(
    'JSAPI call-time clock, SPA address and optional state diagnostics survive paused reloads',
    shellTest.includes('trace-input-notes-verified')
  )
  check(
    'JSAPI keeps the selected load and app key diagnostics when the comparison opener expires',
    shellTest.includes(('trace-retained-load-verified ' + engine).trim())
  )
  check(
    'JSAPI restores filtered auth calls and mock hits before copy or edit',
    shellTest.includes('trace-restore-verified')
  )
  check(
    'console hidden selections, load history, pause across reloads and first matching error',
    shellTest.includes('console-loads-verified')
  )
  check(
    'console delta reads, chronological error navigation, follow and pause overflow',
    shellTest.includes('console-navigation-verified ' + engine)
  )
  check(
    'JSAPI reading position, queued calls and automatic follow after comparison',
    shellTest.includes('trace-reading-verified ' + engine)
  )
  check(
    'console keyboard focus and safe selection after 500-entry rollover',
    shellTest.includes('console-rollover-verified')
  )
  check(
    'page log grouping, filtering, clipboard, identity and storage reset',
    shellTest.includes('page-console-verified ' + engine)
  )
  check(
    'per-request overlap, copy isolation, pending filter recovery and selection after eviction',
    shellTest.includes('network-overlap-verified ' + engine)
  )
  check(
    'covered network panel pauses reads, then displays requests captured during the dialog',
    shellTest.includes('network-modal-verified')
  )
  check(
    'isolated navigation and paint timing, copy and keyboard return',
    shellTest.includes('page-timing-verified ' + engine)
  )
  check(
    'per-action request counts, failures, snapshot refresh, selection and clear',
    shellTest.includes('network-comparison-verified ' + engine)
  )
  check(
    'network comparison retains filters and open samples across tab switches and live request visits',
    shellTest.includes('network-comparison-return-verified ' + engine)
  )
  check(
    'missing navigation does not substitute an unrelated request',
    shellTest.includes('missing-document-verified')
  )
  check(
    'opaque guest canvas honors light, dark and default document color schemes',
    shellTest.includes('guest-canvas-verified')
  )
  check(
    'network full-buffer refresh, unchanged polls and scroll position across panels',
    shellTest.includes('network-reading-verified ' + engine)
  )
  check(
    'network navigation scope, redirect chain, paused reload, first failure and fixed selection',
    shellTest.includes('network-navigation-verified ' + engine)
  )
  check(
    'combined network filters, scoped timing, peak summary privacy and keyboard navigation',
    shellTest.includes('network-filter-verified ' + engine)
  )
  check(
    'origin activity across ports, nested redirects, private summaries and paused filters',
    shellTest.includes('network-origins-verified ' + engine)
  )
  check(
    'same path timings, first failure, slowest request, private summary and restored selection',
    shellTest.includes('network-series-verified ' + engine)
  )
  check(
    'peak concurrency intervals, frozen capture, nested chains, clipboard and restored filters',
    shellTest.includes('network-peaks-verified ' + engine)
  )
  check(
    'concurrent redirect chains, POST method changes, privacy, filter restoration and redirect loops',
    shellTest.includes('network-redirects-verified ' + engine)
  )
  check(
    'request timing distinguishes header delays, slow bodies, redirects and paused streams',
    shellTest.includes('network-dock-phases-verified') &&
      shellTest.includes('network-stream-phases-verified')
  )
  check(
    'pending requests update wait and receive times without resending the waterfall or repeating filtered analysis',
    shellTest.includes('network-clock-verified')
  )
  check(
    'WebSocket recording isolates message previews, measures text and binary traffic and coexists with DevTools',
    shellTest.includes('socket-verified ' + engine)
  )
  check(
    'WebSocket search, retained selection, type and minimum size filters',
    shellTest.includes('socket-search-verified ' + engine)
  )
  check(
    'network waterfall, keyboard navigation, hidden snapshots and identity isolation',
    shellTest.includes('network-dock-verified ' + engine)
  )
  check(
    'leaving element selection restores the first trusted touch in all dock tabs',
    shellTest.includes('selection-touch-verified')
  )
  check(
    'JSAPI image preview, browser headers and CORS, cancellation and desktop/mobile saves',
    shellTest.includes(('images-verified ' + engine).trim())
  )
  check(
    'JSAPI file access, picker mock timing, binary callbacks, save, reload and local image preview',
    shellTest.includes('files-verified')
  )
  check(
    'quota failures open the right storage group with larger files first',
    shellTest.includes('file-recovery-verified')
  )
  check(
    'virtual file quotas, original preservation, replacement, navigation and scoped deletion',
    shellTest.includes(('catalog-verified ' + engine).trim())
  )
  check(
    'mixed media, video metadata, original bytes, cancellation and decoder release',
    shellTest.includes('media-verified')
  )
  check(
    'legacy SDK orientation callbacks, reverse rotation, unlock, rules and cancelled navigation',
    shellTest.includes('sdk-orientation-verified')
  )
  check(
    'mobile rotation, responsive CSS, SDK metadata, tablet fit and PC isolation',
    shellTest.includes('screen-rotation-verified')
  )
  check(
    'simulator foreground, background, input shielding, prompt continuity and document reset',
    shellTest.includes('page-visibility-verified')
  )
  check(
    'location drafts, coordinate precision, clear, stop and continued callbacks',
    shellTest.split(/\r?\n/).includes('location-verified')
  )
  check(
    'simulated brightness, guest capture isolation, standby, wake and identity reset',
    shellTest.includes('backlight-verified')
  )
  check(
    'accelerometer SDK channel, named event order, manual axes, tilt, shake, mock priority and lifecycle',
    shellTest.includes('accelerometer-verified')
  )
  check(
    'compass event order, manual and rotating headings, pause, mock rules and document isolation',
    shellTest.includes('compass-verified')
  )
  check(
    'Feishu location events, foreground resume, rule precedence, identity and document isolation',
    shellTest.includes('location-updates-verified')
  )
  check(
    'browser location honors permission, precision, watch updates, insets, clear and release on reload',
    shellTest.includes('browser-location-verified')
  )
  check(
    'proxy draft, Chromium routes, four live sessions and rollback',
    shellTest.includes('proxy-verified')
  )
  check(
    'proxy draft survives mode switches, split routes remain visible after reopening and recover',
    shellTest.includes('proxy-recovery-verified')
  )
  check(
    'Wi-Fi diagnostics, network listener isolation, status bar and failed profile rollback',
    shellTest.includes('wifi-verified')
  )
  check(
    'cold network preparation can be cancelled without blocking rotation or interrupting traffic',
    shellTest.includes('cold-network-verified')
  )
  check(
    '3G, 4G and Wi-Fi draft presets, manual edits, undo and network isolation',
    shellTest.includes('limit-presets-verified')
  )
  check(
    'custom upload and download speeds, latency, per-request history and SDK event isolation',
    shellTest.includes('custom-network-verified')
  )
  check(
    'network toolbar, modern and legacy JSAPI status, distinct user overrides',
    shellTest.includes('network-aliases-verified')
  )
  check(
    'retry a partial network reset without dropping browser location',
    shellTest.includes('network-recovery-verified')
  )
  check(
    'simulator throttling, offline events, request isolation and reconnect',
    shellTest.includes('network-emulation-verified')
  )
  check(
    'page event diagnostics, leave guard, edge swipes and reopen',
    shellTest.includes('page-exit-verified')
  )
  check(
    'closed documents cannot navigate, adopt an identity or reappear after interrupted reopen',
    shellTest.includes('closed-page-verified')
  )

  // Use isolated profiles for the network and credential-storage probes.
  for (const name of ['http', 'account']) {
    const probe = resolve(MCP_PACKAGE_DIR, name + '-probe')
    await build({
      configFile: false,
      logLevel: 'silent',
      resolve: { alias: { '@shared': resolve(ROOT, 'src/shared') } },
      ssr: { noExternal: ['zod'] },
      build: {
        ssr: resolve(ROOT, 'scripts/fixtures', name + '-session.ts'),
        outDir: probe,
        rollupOptions: {
          external: ['electron'],
          output: { entryFileNames: 'probe.mjs', format: 'es' }
        }
      }
    })
    const profile = resolve(probe, 'profile')
    mkdirSync(profile)
    const runProbe = (vars) =>
      execFileSync(
        ELECTRON_PATH,
        [
          ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
          '--user-data-dir=' + profile,
          resolve(probe, 'probe.mjs')
        ],
        {
          cwd: ROOT,
          env: { ...env, LARTO_USER_DATA: profile, ...vars },
          timeout: 30000,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'inherit']
        }
      )
    if (name === 'http') {
      const result = runProbe({ LARTO_HTTP_TEST_PROFILE: profile })
      check(
        'auth diagnostics distinguish HTTP errors and request deadlines',
        result.includes('auth-network-verified')
      )
      check(
        'PC preview respects the proxy, isolates cookies and avoids replay on a reused HTTP 408 connection',
        result.includes('preview-transport-verified')
      )
      check('Electron HTTP cookie isolation, response headers, redirects and manual proxy', true)
    } else {
      const results = ['write', 'read'].map((step) =>
        runProbe({ LARTO_ACCOUNT_TEST_PROFILE: profile, LARTO_ACCOUNT_TEST_STEP: step })
      )
      if (results.every((s) => s.includes('account-memory-only'))) {
        check('Electron account storage remains memory-only without a protected keyring', true)
      } else {
        check(
          'Electron safeStorage survives process restart and clears encrypted cookies',
          results.every((s) => s.includes('account-protected'))
        )
      }
    }
  }
} catch (err) {
  failures++
  console.error('E2E ERROR', err)
} finally {
  app.kill('SIGTERM')
  srv.close()
  const exited = await Promise.race([appExited, sleep(8000).then(() => false)])
  check('Electron exits after draining file logs', exited)
  if (!exited) {
    app.kill('SIGKILL')
    await appExited
  }
  // Windows terminates processes directly on SIGTERM, bypassing window close handlers.
  if (!failures && process.platform !== 'win32') {
    try {
      const saved = JSON.parse(readFileSync(resolve(USER_DATA, 'settings.json'), 'utf8'))
      const logs = readFileSync(resolve(USER_DATA, 'logs/main.log'), 'utf8')
      if (process.env.LARTO_DISABLE_RUST_SIDECAR === '1') {
        check(
          'TypeScript location policy used when disabled',
          logs.includes('location policy: TypeScript')
        )
        check(
          'TypeScript backlight policy used when disabled',
          logs.includes('backlight simulation: TypeScript')
        )
        check(
          'TypeScript accelerometer used when disabled',
          logs.includes('accelerometer simulation: TypeScript')
        )
        check(
          'TypeScript compass used when disabled',
          logs.includes('compass simulation: TypeScript')
        )
        check(
          'TypeScript location updates used when disabled',
          logs.includes('JSAPI location updates: TypeScript')
        )
        check('TypeScript proxy policy used when disabled', logs.includes('proxy plan: TypeScript'))
        check(
          'TypeScript connectivity used when disabled',
          logs.includes('network connectivity: TypeScript')
        )
        check(
          'TypeScript editor defaults when disabled',
          logs.includes('network limit presets: TypeScript')
        )
        check(
          'TypeScript network profiles used when disabled',
          logs.includes('network profiles: TypeScript')
        )
        check(
          'TypeScript JSAPI routes used when disabled',
          logs.includes('JSAPI routes: TypeScript') &&
            logs.includes('JSAPI mock plan: TypeScript') &&
            logs.includes('JSAPI feedback: TypeScript')
        )
        check(
          'TypeScript workbench shortcuts used when disabled',
          logs.includes('workbench shortcuts: TypeScript')
        )
        check(
          'TypeScript window sizes used when disabled',
          logs.includes('window sizes: TypeScript')
        )
        check('TypeScript auto fit used when disabled', logs.includes('auto fit: TypeScript'))
        check(
          'TypeScript device search index used when disabled',
          logs.includes('device search: TypeScript')
        )
        check(
          'TypeScript device profiles used when disabled',
          logs.includes('device profiles: TypeScript (28)') &&
            logs.includes('device system info: TypeScript')
        )
        check(
          'MCP served through TypeScript fallback',
          logs.includes('MCP TypeScript listening on')
        )
      } else if (process.env.LARTO_RUST_SIDECAR) {
        check(
          'Rust location policy loaded once',
          logs.includes('location policy: Rust') &&
            logs.split('rust sidecar request: location.policy#').length === 2
        )
        check(
          'Rust backlight policy loaded once',
          logs.includes('backlight simulation: Rust') &&
            logs.split('rust sidecar request: devices.backlight#').length === 2
        )
        check(
          'Rust accelerometer profile loaded once',
          logs.includes('accelerometer simulation: Rust') &&
            logs.split('rust sidecar request: devices.accelerometer#').length === 2
        )
        check(
          'Rust compass profiles loaded once',
          logs.includes('compass simulation: Rust') &&
            logs.split('rust sidecar request: devices.compass#').length === 2
        )
        check(
          'Rust location updates loaded once',
          logs.includes('JSAPI location updates: Rust') &&
            logs.split('rust sidecar request: location.updates#').length === 2
        )
        check('Rust proxy plan used at startup', logs.includes('proxy plan: Rust'))
        check(
          'Rust connectivity loaded once',
          logs.includes('network connectivity: Rust') &&
            logs.split('rust sidecar request: network.connectivity#').length === 2
        )
        check(
          'Rust editor defaults loaded once',
          logs.includes('network limit presets: Rust') &&
            logs.split('rust sidecar request: network.limit_presets#').length === 2
        )
        check(
          'Rust network profiles loaded once',
          logs.includes('network profiles: Rust') &&
            logs.split('rust sidecar request: network.profiles#').length === 2
        )
        check(
          'Rust JSAPI routes loaded once without per-invocation RPC',
          logs.includes('JSAPI routes: Rust') &&
            logs.split('rust sidecar request: jsapi.routes#').length === 2 &&
            logs.includes('JSAPI feedback: Rust') &&
            logs.split('rust sidecar request: jsapi.feedback#').length === 2 &&
            logs.includes('JSAPI mock plan: Rust') &&
            logs.split('rust sidecar request: jsapi.mock_plan#').length === 2 &&
            !logs.includes('rust sidecar request: jsapi.classify#')
        )
        check(
          'Rust workbench shortcuts loaded once without sending keystrokes',
          logs.includes('workbench shortcuts: Rust') &&
            logs.split('rust sidecar request: window.shortcuts#').length === 2
        )
        check(
          'Rust window sizes loaded once for device and zoom changes',
          logs.includes('window sizes: Rust') &&
            logs.split('rust sidecar request: window.sizes#').length === 2
        )
        check(
          'Rust automatic zoom thresholds loaded once after the JSAPI and orientation presets',
          logs.includes('auto fit: Rust') &&
            logs.includes('device orientations: Rust (26)') &&
            logs.indexOf('rust sidecar request: window.fit_steps#') >
              logs.indexOf('JSAPI mock plan: Rust') &&
            logs.split('rust sidecar request: window.fit_steps#').length === 2
        )
        check(
          'Rust device search index loaded once without forwarding searches',
          logs.includes('device search: Rust') &&
            logs.split('rust sidecar request: devices.search_index#').length === 2
        )
        check(
          'Rust device profiles accepted at startup',
          logs.includes('device profiles: Rust (28)') &&
            logs.includes('device system info: Rust') &&
            logs.split('rust sidecar request: devices.system_info#').length === 2
        )
        check(
          'MCP served through the Rust listener throughout',
          logs.includes('MCP Rust sidecar listening on') &&
            !logs.includes('MCP TypeScript listening on')
        )
      }
      check(
        'window bounds persisted on close',
        saved.windowBounds?.width > 0 && saved.windowBounds?.height > 0
      )
      check(
        'main log contains one startup and guest activity',
        logs.split('[main] starting ').length === 2 && logs.includes('[guest] guest ready:')
      )
    } catch (err) {
      check('shutdown files readable', false, String(err))
    }
  }
  if (process.env.LARTO_E2E_KEEP_USER_DATA) console.log(`kept E2E userData: ${USER_DATA}`)
  else rmSync(USER_DATA, { recursive: true, force: true })
  rmSync(MCP_PACKAGE_DIR, { recursive: true, force: true })
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
