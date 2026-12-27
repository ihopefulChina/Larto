// Run only in a disposable Electron instance. Use a real guest, its own
// loopback MCP listener and a development server that initially withholds headers.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { app, BrowserWindow, ipcMain, webContents } from 'electron'
import { mcpImport } from './mcp-imports.mjs'

const profile = process.env.LARTO_RECOVERY_TEST_PROFILE
assert.ok(profile && profile === process.env.LARTO_USER_DATA && !app.isPackaged)
let retried = 0
let attempts = 0
let savedRequests = 0
let opened = false
const server = createServer((req, res) => {
  if (req.url.startsWith('/retry') && ++retried === 1) return
  if (req.url.startsWith('/saved')) {
    savedRequests++
    return
  }
  if (req.url.startsWith('/start')) {
    opened = true
    return
  }
  if (req.url.startsWith('/second') && ++attempts <= 3) return
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
  res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Recovery test</title><script>
    window.reading = new Promise(r=> WebViewJavascriptBridge.callHandler('getNetworkType',{},v=>
      r([innerWidth,devicePixelRatio,navigator.maxTouchPoints,v.networkType||v.netType])))
    </script>`)
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port
const first = base + '/start?private=one#first'
const second = base + '/second?private=two#next'
const slot = createServer().listen(0, '127.0.0.1')
await once(slot, 'listening')
const port = slot.address().port
await new Promise((resolve) => slot.close(resolve))
const endpoint = 'http://127.0.0.1:' + port + '/mcp'
writeFileSync(
  join(profile, 'settings.json'),
  JSON.stringify({
    lastUrl: base + '/saved',
    deviceId: 'iphone-13',
    language: 'en-US',
    theme: 'light',
    autoCheckUpdates: false,
    showDevTools: false,
    mcp: { enabled: true, port }
  }),
  { flag: 'wx' }
)

async function until(read, label) {
  const deadline = Date.now() + 15000
  do {
    const value = await read()
    if (value) return value
    await sleep(40)
  } while (Date.now() < deadline)
  throw Error('Timed out waiting for ' + label)
}
let id = 0
async function tool(name, args = {}) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name, arguments: args }
    }),
    signal: AbortSignal.timeout(6000)
  })
  const raw = await response.text()
  const message = raw.split(/\r?\n/).find((s) => s.startsWith('data:'))
  const result = JSON.parse(message ? message.slice(5) : raw).result
  if (result.isError) throw Error(result.content[0].text)
  return JSON.parse(result.content[0].text)
}
async function run() {
  // Hold the first log acknowledgement. Even with IPC backpressure all
  // callbacks must arrive, and later records must wait in bounded batches.
  const register = ipcMain.handle.bind(ipcMain)
  const batches = []
  let release
  const barrier = new Promise((resolve) => {
    release = resolve
  })
  ipcMain.handle = (channel, callback) =>
    register(
      channel,
      channel !== 'jsapi:log'
        ? callback
        : async (event, entry, revision) => {
            const rows = Array.isArray(entry) ? entry : [entry]
            if (rows.some((row) => row.method === 'getBluetoothDevices')) {
              batches.push(rows)
              if (batches.length === 1) await barrier
            }
            return callback(event, entry, revision)
          }
    )
  // The window exists, but there is no attached guest yet. A pending link
  // must supersede the unresponsive saved page, not a later user navigation.
  app.once('browser-window-created', () => {
    app.emit('open-url', { preventDefault() {} }, 'opdev://open?url=' + encodeURIComponent(first))
  })
  const imported = new Set()
  const hooks = registerHooks({
    resolve(name, context, next) {
      const part = mcpImport(name)
      if (part) imported.add(part)
      return next(name, context)
    }
  })
  await import('../../out/main/index.js')
  await app.whenReady()
  const guest = await until(
    () => opened && webContents.getAllWebContents().find((w) => w.getType() === 'webview'),
    'first request'
  )
  ipcMain.handle = register
  const win = BrowserWindow.getAllWindows()[0]
  win.webContents.setBackgroundThrottling(false)
  const shell = (code) => win.webContents.executeJavaScript(code)
  const click = (selector) =>
    shell('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const state = () => tool('get_state').then((s) => s.guest)
  const address = () => shell("document.querySelector('.urlbox input').value")
  const panel = (phase) =>
    until(() => shell(`!!document.querySelector('.guestLoadError[data-state="${phase}"]')`), phase)
  await panel('waiting')
  assert.equal(savedRequests, 0, 'the saved page must never receive a request')
  assert.equal(await address(), first)
  assert(
    await shell(`document.querySelector('.sitePermissionsButton').disabled &&
    !!document.querySelector('.urlbox [data-action=stop]:enabled') &&
    !document.querySelector('.guestLoadError').textContent.includes('private')`)
  )
  await until(
    async () => (await shell("window.larto.invoke('mcp:getStatus')")).url === endpoint,
    'isolated listener'
  )
  assert.equal(imported.size, 0)
  const pending = await state()
  assert.equal(pending.attached, false)
  assert.equal(pending.url, 'about:blank')
  const devices = await tool('list_devices')
  assert.ok(devices.some((d) => d.id === 'nexus-5'))
  // Read all three live buffers before a mutating tool needs the SDK. A
  // pending navigation must remain visible without leaking its private URL.
  const [requests, messages, calls] = await Promise.all([
    tool('network_log', { filter: 'pending', limit: 1 }),
    tool('get_console', { level: 'warning' }),
    tool('get_jsapi_log')
  ])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].origin, base)
  assert.equal('path' in requests[0], false)
  assert.ok(!JSON.stringify(requests).includes('private'))
  assert.ok(messages.every((row) => row.level === 'warning'))
  assert.deepEqual(calls, [])
  const early = [...imported].sort()
  // A newer address must supersede a blocked startup. It must not inherit the
  // initial URL on stop, and the bootstrap document must not become a bookmark.
  const navigation = tool('navigate', { url: second }).catch(() => null)
  await until(
    async () => attempts === 1 && (await address()) === second,
    'replace a pending startup'
  )
  await click('.urlbox [data-action=stop]')
  await panel('stopped')
  await navigation
  assert.equal(await address(), second)
  hooks.deregister()
  const fallback = imported.has('streamableHttp')
  const sdk = fallback ? ['mcp', 'streamableHttp'] : ['inMemory', 'mcp']
  assert.deepEqual([...imported].sort(), sdk)
  if (process.env.LARTO_DISABLE_RUST_SIDECAR === '1') assert.ok(fallback)
  else if (process.env.LARTO_RUST_SIDECAR) assert.ok(!fallback)
  // A previous local binary can still forward unnormalized calls to the SDK.
  if (fallback || process.env.LARTO_RUST_SIDECAR) assert.deepEqual(early, fallback ? sdk : [])
  console.log('mcp-imports-verified')
  assert.equal(guest.getURL(), 'about:blank')
  await until(async () => (await state()).attached, 'startup released after stop')
  await tool('set_device', { deviceId: 'nexus-5' })
  await tool('set_device', { deviceId: 'iphone-13' })
  assert.equal(attempts, 1)
  assert.equal(await address(), second)
  await click('.urlbox [data-action=reload]')
  await until(() => attempts === 2, 'retry via toolbar')
  await panel('waiting')
  await click('.guestLoadError button')
  await panel('stopped')
  await click('.guestLoadError .primary')
  await until(() => attempts === 3, 'retry via simulator')
  await until(
    () => shell("!!document.querySelector('.urlbox [data-action=stop]')"),
    'stop third attempt'
  )
  await click('.urlbox [data-action=stop]')
  await panel('stopped')
  await tool('reload')
  const loaded = async (url) =>
    until(
      async () =>
        guest.getURL() === url &&
        !guest.isLoading() &&
        (await state()).attached &&
        (await shell("!document.querySelector('.guestAttachError')")),
      'usable current document'
    )
  await loaded(second)
  assert.equal(attempts, 4)
  assert.deepEqual(
    guest.navigationHistory.getAllEntries().map((e) => e.url),
    [second]
  )
  const reading = () => guest.executeJavaScript('window.reading')
  assert.deepEqual(await reading(), [390, 3, 5, 'wifi'])
  console.log('first-request-verified')

  // A late native frame must not block the next device command after
  // the user has closed the screenshot preview.
  const snapshot = guest.capturePage
  let releaseFrame
  guest.capturePage = () =>
    new Promise((resolve) => {
      releaseFrame = resolve
    })
  try {
    await click('.capturePage')
    await until(() => releaseFrame, 'pending native frame')
    await click('.pageCapture .modal-head button')
    await until(() => shell("!document.querySelector('.pageCapture')"), 'closed preview')
    await tool('set_device', { deviceId: 'nexus-5' })
    assert.equal((await state()).deviceId, 'nexus-5')
  } finally {
    guest.capturePage = snapshot
    releaseFrame?.(undefined)
  }
  await tool('set_device', { deviceId: 'iphone-13' })
  await loaded(second)
  assert.deepEqual(await reading(), [390, 3, 5, 'wifi'])
  console.log('cancelled-frame-verified')

  const replies =
    await guest.executeJavaScript(`Promise.all(Array.from({length:66},(_,index)=>new Promise(r=>
    WebViewJavascriptBridge.callHandler('getBluetoothDevices',index===0?{debug:'x'.repeat(65536)}:{index},
    v=>r([v.errMsg,v.devices.length])))))`)
  assert.deepEqual(replies, Array(66).fill(['getBluetoothDevices:ok', 0]))
  await until(() => batches.length > 0, 'first diagnostic write')
  assert.equal(batches.length, 1)
  release()
  const rows = await until(async () => {
    const log = (await tool('get_jsapi_log')).filter((r) => r.method === 'getBluetoothDevices')
    return log.length === 66 && log
  }, 'logged burst')
  assert.ok(batches.length <= 4 && batches.every((batch) => batch.length <= 32))
  assert.deepEqual(
    batches.flat().filter((row) => row.method === 'getBluetoothDevices'),
    rows
  )
  assert.equal(rows[0].payloadOmitted, true)
  assert.deepEqual(rows[0].params, {})
  assert.deepEqual(
    rows.slice(1).map((r) => r.params.index),
    Array.from({ length: 65 }, (_, i) => i + 1)
  )
  console.log('jsapi-backpressure-verified')

  for (const method of ['button', 'reload', 'navigate']) {
    guest.forcefullyCrashRenderer()
    await panel('gone')
    const gone = await state()
    assert.equal(gone.error, 'RENDERER_GONE')
    assert.equal(gone.attached, false)
    assert.equal(gone.attaching, false)
    assert.equal(guest.isCrashed(), true)
    await assert.rejects(tool('evaluate', { expression: 'document.title' }), /renderer exited/)
    if (method === 'button') await click('.guestLoadError .primary')
    else if (method === 'reload') await tool('reload')
    else await tool('navigate', { url: base + '/next' })
    await loaded(method === 'navigate' ? base + '/next' : second)
    assert.equal((await state()).error, null)
    assert.deepEqual(await reading(), [390, 3, 5, 'wifi'])
  }
  console.log('renderer-recovery-verified')

  // A user can explicitly choose about:blank after loading a real site.
  // Only the original bootstrap document should disappear from history.
  await tool('navigate', { url: 'about:blank' })
  const retry = base + '/retry#preserve'
  const wrapped = 'opdev://open?url=' + encodeURIComponent(retry)
  const planned = tool('navigate', { url: wrapped }).catch(() => null)
  await until(() => retried === 1, 'MCP decoded the debug link')
  await until(
    () => shell("!!document.querySelector('.urlbox [data-action=stop]')"),
    'stop after blank'
  )
  await click('.urlbox [data-action=stop]')
  await panel('stopped')
  await planned
  assert.equal(await address(), retry)
  await tool('reload')
  await loaded(retry)
  assert.equal(retried, 2)
  assert.equal(guest.navigationHistory.getEntryAtIndex(0).url, second)
  assert.equal(guest.navigationHistory.getAllEntries().at(-2).url, 'about:blank')
  const settings = () => shell("window.larto.invoke('settings:get')")
  await until(async () => (await settings()).lastUrl === retry, 'stored resolved URL')
  assert.equal((await settings()).urlHistory.includes(wrapped), false)
  const before = await settings()
  for (const invalid of [
    base.replace('://', ':/') + '/orders',
    '/orders',
    'opdev://open?url=http://user@localhost/'
  ]) {
    await assert.rejects(tool('navigate', { url: invalid }))
  }
  assert.equal(guest.getURL(), retry)
  assert.deepEqual((await settings()).urlHistory, before.urlHistory)
  const bare = base.slice('http://'.length) + '/orders'
  assert.deepEqual(await tool('navigate', { url: bare }), { ok: true, url: 'http://' + bare })
  await loaded('http://' + bare)
  const callback = base + '/orders#/account?code=local-marker&state=test'
  const callbackLink = 'opdev://open?url=' + encodeURIComponent(callback)
  await until(async () => (await settings()).lastUrl === 'http://' + bare, 'MCP recent address')
  const remembered = (await settings()).urlHistory
  assert.deepEqual(await tool('navigate', { url: callbackLink }), { ok: true, url: callback })
  await loaded(callback)
  assert.deepEqual((await settings()).urlHistory, remembered)
  assert.equal((await settings()).lastUrl, 'http://' + bare)
  console.log('mcp-address-verified')

  const restricted = 'http://127.0.0.1:6000/demo?private=one#tab'
  await assert.rejects(guest.loadURL(restricted), { code: 'ERR_UNSAFE_PORT' })
  await panel('network')
  await until(
    () => shell("document.querySelector('.guestLoadError .primary')?.textContent==='Edit address'"),
    'port diagnosis'
  )
  const text = await shell("document.querySelector('.guestLoadError').innerText")
  assert.match(text, /ERR_UNSAFE_PORT/)
  assert.match(text, /blocks this port/)
  assert.doesNotMatch(text, /private|demo/)
  await click('.guestLoadError .primary')
  await until(
    () => shell("document.activeElement.matches('.urlbox input')"),
    'edit blocked address'
  )
  assert.equal(await address(), restricted)
  assert.deepEqual(
    await shell('[document.activeElement.selectionStart,document.activeElement.selectionEnd]'),
    [0, restricted.length]
  )
  console.log('restricted-port-verified')
}
run()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
