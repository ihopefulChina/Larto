// Exercise a real startup with both the saved proxy and the system fallback
// unavailable. Only one Chromium partition fails, never a Feishu endpoint.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { app, BrowserWindow, dialog, ipcMain, Menu, session, webContents } from 'electron'

const profile = process.env.LARTO_STARTUP_TEST_PROFILE
assert.ok(profile && profile === process.env.LARTO_USER_DATA && !app.isPackaged)
const scenario = process.env.LARTO_STARTUP_DESTINATION || 'saved'
const requested = []
const started = []
let hits = 0
const server = createServer((req, res) => {
  if (req.url === '/favicon.ico') return res.writeHead(404).end()
  requested.push(req.url)
  hits++
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
  res.end(
    '<!doctype html><meta name="viewport" content="width=device-width"><script>window.first=[innerWidth,innerHeight,devicePixelRatio]</script>'
  )
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const proxy = { mode: 'none', url: '', bypass: '<local>' }
const lastUrl = 'http://127.0.0.1:' + server.address().port + '/page'
if (scenario === 'saved') process.env.LARTO_UPDATE_FEED = new URL('/feed/', lastUrl).href
const typed = new URL('/typed', lastUrl).href
const external = new URL('/external', lastUrl).href
const target = scenario === 'saved' ? lastUrl : scenario === 'external' ? external : typed
const wrap = (url) => 'opdev://open?url=' + encodeURIComponent(url)
const file = join(profile, 'settings.json')
writeFileSync(
  file,
  JSON.stringify({
    proxy,
    lastUrl,
    reopenLastUrl: scenario !== 'external',
    language: 'en-US',
    theme: 'dark',
    zoom: 150,
    mcp: { enabled: false },
    autoCheckUpdates: false
  })
)
async function until(read, label) {
  const deadline = Date.now() + 15000
  do {
    if (await read()) return
    await sleep(40)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for ' + label)
}
async function run() {
  let attaches = 0,
    blanks = 0,
    dialogs = 0
  const attempts = []
  const register = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, fn) =>
    register(
      channel,
      channel !== 'guest:attach'
        ? fn
        : (...args) => {
            attaches++
            return fn(...args)
          }
    )
  dialog.showMessageBox = async () => {
    dialogs++
    return { response: 0, checkboxChecked: false }
  }
  app.on('web-contents-created', (_, contents) => {
    if (contents.getType() !== 'webview') return
    contents.on('did-start-navigation', (e) => {
      if (e.isMainFrame && /^https?:/.test(e.url)) started.push(e.url)
    })
    contents.on('did-navigate', (_, url) => {
      if (url === 'about:blank') blanks++
    })
  })
  let release,
    failed = true
  const held = new Promise((resolve) => {
    release = resolve
  })
  app.whenReady().then(() => {
    const images = session.fromPartition('h5-images', { cache: false })
    const set = images.setProxy.bind(images)
    images.setProxy = async (config) => {
      attempts.push(config.mode)
      await held
      if (failed) throw new Error('injected image partition failure')
      return set(config)
    }
  })
  await import('../../out/main/index.js')
  await until(() => attempts.length > 0, 'proxy activation')
  const win = BrowserWindow.getAllWindows()[0]
  win.webContents.setBackgroundThrottling(false)
  const shell = (code) => win.webContents.executeJavaScript(code)
  const wait = (selector) =>
    until(() => shell('!!document.querySelector(' + JSON.stringify(selector) + ')'), selector)
  const click = async (selector) => {
    await wait(selector)
    await shell('document.querySelector(' + JSON.stringify(selector) + ').click()')
  }
  await wait('.startup[data-stage=network]')
  await until(
    () =>
      shell(
        "document.documentElement.lang==='en-US' && document.documentElement.dataset.theme==='dark'"
      ),
    'startup language and theme'
  )
  assert.equal(await shell("!!document.querySelector('webview')"), false)
  assert.equal(hits, 0)
  release()
  await wait('.guestAttachError[data-issue=proxy]')
  await wait('.debugStartup[data-phase=waiting]')
  win.setContentSize(960, 640)
  await sleep(250)
  assert.ok(
    await shell(
      "(()=>{const b=document.querySelector('.guestAttachError button'),r=b.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b&&r.bottom<=innerHeight})()"
    )
  )
  assert.deepEqual(attempts, ['direct', 'system'])
  assert.equal(dialogs, 0)
  assert.equal(attaches, 1)
  assert.equal(hits, 0)
  assert.ok(blanks <= 1)
  const heldCommands = []
  if (scenario !== 'saved') {
    const address = () => shell("document.querySelector('.urlbox input').value")
    app.emit('open-url', { preventDefault() {} }, wrap(external))
    await until(async () => (await address()) === external, 'queued OS link')
    await shell(`(()=>{
      const input=document.querySelector('.urlbox input')
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(typed)})
      input.dispatchEvent(new Event('input',{bubbles:true}))
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
    })()`)
    await until(
      async () =>
        (await address()) === typed &&
        (await shell("document.activeElement!==document.querySelector('.urlbox input')")),
      'submitted replacement'
    )
    const pending = await shell("window.larto.invoke('settings:get')")
    assert.equal(pending.lastUrl, lastUrl)
    assert.deepEqual(pending.urlHistory, [])
    if (scenario === 'cleared') await shell("window.larto.invoke('settings:clearHistory')")
    // Simulate a busy shell. Delivery of the display notification must not be
    // required for the first request and cannot replay a navigation afterwards.
    const send = win.webContents.send.bind(win.webContents)
    win.webContents.send = (channel, ...args) => {
      if (channel === 'shell:command' && ['startupLink', 'navigate'].includes(args[0]?.type)) {
        heldCommands.push(() => send(channel, ...args))
        return
      }
      return send(channel, ...args)
    }
    if (scenario === 'external') app.emit('second-instance', {}, ['Larto', wrap(external)], '', {})
    app.emit(
      'open-url',
      { preventDefault() {} },
      'opdev://user@open?url=' + encodeURIComponent(lastUrl)
    )
    app.emit('open-url', { preventDefault() {} }, wrap('file:///blocked'))
    assert.equal(await address(), typed)
    assert.equal(await shell("document.querySelector('.sitePermissionsButton').disabled"), true)
    assert.deepEqual(started, [])
  }
  if (scenario === 'saved') {
    const items = Menu.getApplicationMenu().items.flatMap((menu) => menu.submenu?.items ?? [])
    items.find((item) => item.label === 'Check for Updates…').click()
    await wait('.update .btn.primary')
    const state = await shell("window.larto.invoke('update:getState')")
    assert.equal(state.reason, 'proxy')
    assert.equal(hits, 0)
    assert.match(
      await shell("document.querySelector('.update .btn.primary').textContent"),
      /network settings/i
    )
    await click('.update .btn.primary')
  } else await click('.guestAttachError button')
  await click('#restore-proxy:enabled')
  await until(() => attempts.length === 3, 'failed retry')
  await wait('#restore-proxy:enabled')
  assert.equal(hits, 0)
  assert.equal(attaches, 1)
  failed = false
  await click('#restore-proxy:enabled')
  await until(() => shell("!document.querySelector('#restore-proxy')"), 'restored settings')
  await shell("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await until(() => hits > 0, 'restored page')
  const guest = webContents.getAllWebContents().find((c) => c.getType() === 'webview')
  await until(() => guest.getURL() === target && !guest.isLoading(), 'first document')
  await until(
    () => shell("!document.querySelector('.guestAttachError,.debugStartup,#set-proxy')"),
    'workspace ready'
  )
  assert.deepEqual(await guest.executeJavaScript('window.first'), [402, 771, 3])
  if (scenario !== 'saved') {
    assert.equal(heldCommands.length, scenario === 'external' ? 1 : 0)
    for (const send of heldCommands) send()
    await shell(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))'
    )
    await until(
      async () =>
        (await shell("window.larto.invoke('settings:get')")).lastUrl ===
        (scenario === 'cleared' ? '' : target),
      'selected address persisted'
    )
    const entries = (await shell("window.larto.invoke('settings:get')")).urlHistory
    assert.deepEqual(entries, scenario === 'cleared' ? [] : [target])
    assert.equal(await shell("document.querySelector('.urlbox input').value"), target)
  }
  assert.deepEqual(started, [target])
  assert.deepEqual(requested, [new URL(target).pathname])
  assert.equal(attaches, 2)
  assert.equal(hits, 1)
  assert.deepEqual(attempts, ['direct', 'system', 'direct', 'direct'])
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).proxy, proxy)
  console.log('startup-proxy-verified')
}
run()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
