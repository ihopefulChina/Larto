// Slow down the initial attach only. Chromium, JSAPI, the inspector and settings are real.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { app, BrowserWindow, ipcMain, webContents } from 'electron'
import { mcpImport } from './mcp-imports.mjs'

const profile = process.env.LARTO_PANEL_TEST_PROFILE
assert.ok(profile && profile === process.env.LARTO_USER_DATA && !app.isPackaged)
const file = join(profile, 'settings.json')
const settings = () => JSON.parse(readFileSync(file, 'utf8'))
const restart = process.env.LARTO_PANEL_RUN === 'restart'
const hits = []
const server = createServer((req, res) => {
  if (req.url === '/favicon.ico') return res.writeHead(404).end()
  hits.push(req.url)
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Local</title>
    <style>html{padding-bottom:env(safe-area-inset-bottom)}body{font:16px system-ui;padding:18px}input{padding:8px;max-width:80%;font:inherit}</style>
    <h2>Orders</h2><input id="draft" value="A1027">
    <button id="confirm" style="position:fixed;bottom:env(safe-area-inset-bottom);left:16px;right:16px;height:44px;background:#008050;color:white">Confirm</button>
    <script>
      window.taps=[]
      document.querySelector('#confirm').onclick=e=>taps.push(e.isTrusted)
      window.first=[innerWidth,innerHeight,devicePixelRatio,getComputedStyle(document.documentElement).paddingBottom]
      window.network=new Promise(r=>WebViewJavascriptBridge.callHandler('getNetworkType',{},v=>r(v.networkType||v.netType)))
      console.log('Orders loaded')
    </script>`)
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
if (!restart)
  writeFileSync(
    file,
    JSON.stringify({
      lastUrl: origin + '/previous',
      theme: 'light',
      language: 'zh-CN',
      autoCheckUpdates: false,
      mcp: { enabled: false },
      proxy: { mode: 'none', url: '', bypass: '<local>' }
    }),
    { flag: 'wx' }
  )
else assert.equal(settings().startupPanel, 'jsapi')

async function until(check, label) {
  const end = Date.now() + 20000
  do {
    if (await check()) return
    await sleep(40)
  } while (Date.now() < end)
  throw Error('Timed out waiting for ' + label)
}
async function run() {
  const { promise: hold, resolve: resume } = Promise.withResolvers()
  const fit = Promise.withResolvers()
  let requestedFit = false
  let opens = 0
  const register = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, fn) =>
    register(channel, async (event, ...args) => {
      if (restart && channel === 'devices:fitSteps') {
        requestedFit = true
        await fit.promise
      }
      if (channel === 'guest:attach') await hold
      if (channel === 'guest:openDevTools') opens++
      return fn(event, ...args)
    })
  // Observe the real production bundle. A disabled feature should not load
  // the MCP SDK, updater or QR encoder on the way to the first page.
  const imported = new Set()
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'zod' || name === 'qrcode' || name === 'electron-updater' || mcpImport(name))
        imported.add(name)
      return next(name, context)
    }
  })
  await import('../../out/main/index.js')
  await app.whenReady()
  await until(() => BrowserWindow.getAllWindows().length, 'window')
  const win = BrowserWindow.getAllWindows()[0]
  win.setContentSize(960, 640)
  win.webContents.setBackgroundThrottling(false)
  const shell = (code) => win.webContents.executeJavaScript(code)
  const selector = (sel) => 'document.querySelector(' + JSON.stringify(sel) + ')'
  const wait = (sel) => until(() => shell('!!' + selector(sel)), sel)
  const click = async (sel) => {
    await wait(sel)
    await shell(selector(sel) + '.click()')
  }
  const selected = (tab) => wait('#tab-' + tab + '[aria-selected=true]')
  await wait('.preparingPage')
  const checkFit = async () => {
    await until(
      () =>
        shell(`(()=>{
          const canvas=document.querySelector('.simulatorContent')
          const home=document.querySelector('.homeIndicator')
          const zoom=document.querySelector('.zoomMenu > button')
          if (!canvas || !home || !zoom?.dataset.auto) return false
          const usable=canvas.clientHeight-24
          return zoom.textContent.trim()===Math.min(100, Math.floor(usable*100/874))+'%' &&
            canvas.scrollHeight===canvas.clientHeight && canvas.scrollWidth===canvas.clientWidth &&
            home.getBoundingClientRect().bottom<=canvas.getBoundingClientRect().bottom-11
        })()`),
      'default phone and home indicator fit without scrolling'
    )
  }
  await checkFit()
  const checkAction = async (sel) => {
    await wait(sel)
    assert.ok(
      await shell(`(()=>{
        const button=${selector(sel)}, page=button.closest('section')
        const {x,y,width,height}=button.getBoundingClientRect()
        return height>=40 && page.scrollWidth<=page.clientWidth &&
          button.contains(document.elementFromPoint(x+width/2,y+height/2))
      })()`),
      sel + ' remains readable and clickable on a scaled device'
    )
  }
  assert.deepEqual([...imported], [])
  hooks.deregister()
  console.log('startup-imports-verified')
  ipcMain.handle = register
  assert.ok(await shell("document.querySelector('webview').inert"))
  await selected(restart ? 'jsapi' : 'devtools')
  if (!restart) await wait('.debugStartup[data-phase=waiting] button')
  const link = (path) =>
    app.emit(
      'open-url',
      { preventDefault() {} },
      'opdev://open?url=' + encodeURIComponent(origin + path)
    )
  const address = () => shell("document.querySelector('.urlbox input').value")
  link('/cancelled?key=private-value')
  await checkAction('[data-prepare=cancel]')
  assert.equal(
    await shell("document.querySelector('.preparingPage').outerHTML.includes('private-value')"),
    false
  )
  assert.deepEqual(hits, [])
  await click(restart ? '.urlbox [data-action=stop]:enabled' : '[data-prepare=cancel]')
  await until(async () => (await address()) === '', 'cancelled URL')
  if (!restart) {
    await click('.debugStartup button')
    await selected('console')
    resume()
    await checkAction('.localStart [data-start=address]')
    assert.equal(settings().lastUrl, origin + '/previous')
    assert.deepEqual(hits, [])
    await click('.toolBar-account > button.text')
    await wait('#set-startup-panel')
    await shell(`(()=>{
      const control=document.querySelector('#set-startup-panel')
      control.value='jsapi'
      control.dispatchEvent(new Event('change',{bubbles:true}))
    })()`)
    await until(() => settings().startupPanel === 'jsapi', 'saved JSAPI preference')
    await selected('console')
    assert.equal(opens, 0)
    return
  }
  link('/orders')
  await until(async () => (await address()) === origin + '/orders', 'new link')
  resume()
  await wait('.traceRows code[title=getNetworkType]')
  assert.ok(requestedFit)
  fit.resolve()

  const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview')
  const page = (code) => guest.executeJavaScript(code)
  assert.deepEqual(await page('window.first'), [402, 771, 3, '20px'])
  assert.equal(await page('window.network'), 'wifi')
  const start = await page("document.querySelector('#draft').value='Edited';performance.timeOrigin")
  await click('#tab-network')
  await wait('.networkRows button')
  await click('#tab-console')
  await until(
    () => shell("document.querySelector('.consoleList').innerText.includes('Orders loaded')"),
    'first log'
  )
  assert.equal(opens, 0)
  // isDevToolsOpened() can stay false for an embedded WebContentsView.
  const inspectors = () =>
    win.contentView.children.filter((view) => view.webContents?.getURL().startsWith('devtools://'))
  assert.equal(inspectors().length, 0)
  await click('#tab-devtools')
  await wait('.debugPlacement:enabled')
  await until(() => inspectors().some((view) => view.getVisible()), 'visible inspector')
  const native = inspectors()[0]
  await click('#tab-jsapi')
  await until(() => !native.getVisible(), 'hidden inspector')
  await click('#tab-devtools')
  await wait('.debugPlacement:enabled')
  assert.equal(opens, 1)
  await until(() => native.getVisible(), 'restored inspector')
  assert.equal(inspectors().length, 1)
  assert.equal(inspectors()[0], native)
  win.setContentSize(1008, 655)
  await checkFit()
  assert.deepEqual([settings().autoFit, settings().zoom], [true, 100])
  // Feed a touch into the outer window. Clicking the DOM button directly
  // would not check hit testing through the scaled guest or its safe area.
  const [u, v] = await page(`(()=>{
    const r=document.querySelector('#confirm').getBoundingClientRect()
    return [(r.left+r.width/4)/innerWidth,(r.top+r.height/2)/innerHeight]
  })()`)
  const point = await shell(`(()=>{
    const view=document.querySelector('webview'), r=view.getBoundingClientRect()
    const x=Math.round(r.left+r.width*${u}), y=Math.round(r.top+r.height*${v})
    return document.elementFromPoint(x,y)===view ? {x,y} : null
  })()`)
  assert.ok(point, 'the bottom button is visible in the shell')
  // The DOM can report the new bounds before Chromium presents the resized
  // guest. Wait for the green button under the tap, away from the label.
  await until(async () => {
    const image = await win.webContents.capturePage({
      x: point.x - 2,
      y: point.y - 2,
      width: 4,
      height: 4
    })
    if (image.isEmpty()) return false
    const [blue, green, red] = image.resize({ width: 1, height: 1 }).toBitmap()
    return green > red + 50 && green > blue + 20
  }, 'composited bottom button at the new scale')
  const dbg = win.webContents.debugger
  dbg.attach('1.3')
  try {
    await dbg.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await dbg.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await until(() => page('window.taps.length'), 'tap through the scaled webview')
    assert.deepEqual(await page('window.taps'), [true])
  } finally {
    dbg.detach()
  }
  await click('.zoomMenu > button')
  await click('.zoomMenu [data-zoom="50"]')
  await wait('.fitToggle[aria-pressed=false]')
  await click('.fitToggle')
  await checkFit()
  assert.deepEqual([settings().autoFit, settings().zoom], [true, 50])
  await click('.fitToggle')
  await wait('.fitToggle[aria-pressed=false]')
  assert.equal(
    await shell("document.querySelector('.zoomMenu > button').textContent.trim()"),
    '50%'
  )
  assert.deepEqual([settings().autoFit, settings().zoom], [false, 50])
  console.log('startup-fit-verified')
  assert.deepEqual(
    await page(
      "[performance.timeOrigin,document.querySelector('#draft').value,getComputedStyle(document.documentElement).paddingBottom]"
    ),
    [start, 'Edited', '20px']
  )
  assert.deepEqual(hits, ['/orders'])
  await until(() => settings().lastUrl === origin + '/orders', 'latest link persisted')
  assert.deepEqual(settings().urlHistory, [origin + '/orders'])
}
run()
  .then(() => {
    console.log('startup-panel-verified')
    app.exit(0)
  })
  .catch((err) => {
    console.error(err)
    app.exit(1)
  })
