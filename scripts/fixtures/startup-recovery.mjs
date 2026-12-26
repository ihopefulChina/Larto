// Real isolated startup. Delay the empty jar read and the proxy write separately.
// Keep update metadata on loopback and never open Finder or restart the test runner.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { app, BrowserWindow, ipcMain, Menu, session, shell } from 'electron'

const profile = process.env.LARTO_STARTUP_TEST_PROFILE
assert.ok(profile && profile === process.env.LARTO_USER_DATA && !app.isPackaged)
const saved = join(profile, 'settings.json')
let feeds = 0,
  pages = 0,
  attempts = 0,
  restarts = 0
const server = createServer((req, res) => {
  if (req.url.startsWith('/feed/')) feeds++
  if (req.url === '/page') {
    pages++
    res.writeHead(200, { 'content-type': 'text/html' })
    return res.end('<title>Startup recovery</title>')
  }
  res.writeHead(404).end()
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port
process.env.LARTO_UPDATE_FEED = base + '/feed/'
writeFileSync(
  saved,
  JSON.stringify({
    lastUrl: base + '/page',
    showDevTools: false,
    startupPanel: 'jsapi',
    language: 'en-US',
    autoCheckUpdates: false,
    mcp: { enabled: false },
    proxy: { mode: 'none', url: '', bypass: '<local>' }
  }),
  { flag: 'wx' }
)

async function until(test, label) {
  const deadline = Date.now() + 20000
  do {
    if (await test()) return
    await sleep(50)
  } while (Date.now() < deadline)
  throw new Error('Timed out waiting for ' + label)
}

async function run() {
  const cookiesReady = Promise.withResolvers()
  const networkReady = Promise.withResolvers()
  const workspaceReady = Promise.withResolvers()
  const register = ipcMain.handle.bind(ipcMain)
  let first = true
  ipcMain.handle = (channel, fn) =>
    register(
      channel,
      channel !== 'devices:profiles'
        ? fn
        : async (...args) => {
            if (first) {
              first = false
              await workspaceReady.promise
              throw new Error('test snapshot unavailable')
            }
            return fn(...args)
          }
    )
  app.whenReady().then(() => {
    for (const name of ['persist:h5-guest', 'h5-guest-memory']) {
      const cookies = session.fromPartition(name).cookies
      const read = cookies.get.bind(cookies)
      cookies.get = async (...args) => {
        await cookiesReady.promise
        return read(...args)
      }
    }
    const images = session.fromPartition('h5-images', { cache: false })
    const set = images.setProxy.bind(images)
    images.setProxy = async (config) => {
      attempts++
      await networkReady.promise
      return set(config)
    }
  })
  const logPaths = []
  shell.openPath = async (path) => {
    logPaths.push(path)
    return logPaths.length === 1 ? 'private log path' : ''
  }
  app.relaunch = () => {
    restarts++
    throw new Error('private launch path')
  }
  await import('../../out/main/index.js')
  await app.whenReady()
  await until(() => BrowserWindow.getAllWindows().length, 'window')
  const win = BrowserWindow.getAllWindows()[0]
  win.webContents.setBackgroundThrottling(false)
  const evaluate = (code) => win.webContents.executeJavaScript(code)
  const has = (selector) => evaluate('!!document.querySelector(' + JSON.stringify(selector) + ')')
  const wait = (selector) => until(() => has(selector), selector)
  const click = (action) =>
    evaluate(`document.querySelector('.startup [data-action="${action}"]').click()`)
  const text = () => evaluate("document.querySelector('.startup').textContent")
  await wait('.startup[data-stage=session]')
  const items = Menu.getApplicationMenu().items.flatMap((menu) => menu.submenu?.items ?? [])
  items.find((item) => item.label === 'Check for Updates…').click()
  items.find((item) => item.label === 'Toggle Debugger').click()
  await wait('.startupHelp')
  assert.match(await text(), /keychain/)
  assert.equal(JSON.parse(readFileSync(saved, 'utf8')).showDevTools, true)
  assert.equal(await has('webview'), false)
  assert.deepEqual([attempts, pages, feeds], [0, 0, 0])
  await click('logs')
  await wait('.startupError')
  assert.doesNotMatch(await text(), /private/)
  await click('logs')
  await until(async () => logPaths.length === 2 && !(await has('.startupError')), 'log retry')
  assert.deepEqual(logPaths, [join(profile, 'logs'), join(profile, 'logs')])
  await click('restart')
  await wait('[data-action=confirm-restart]')
  assert.equal(await evaluate('document.activeElement.textContent'), 'Keep waiting')
  await evaluate(
    "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
  )
  await until(() => evaluate("document.activeElement.dataset.action==='restart'"), 'restore focus')
  assert.equal(restarts, 0)
  await click('restart')
  await wait('[data-action=confirm-restart]')
  cookiesReady.resolve()
  await wait('.startup[data-stage=network]')
  assert.equal(await has('.startupHelp'), false)
  await evaluate("window.larto.invoke('app:relaunch','session')")
  assert.equal(restarts, 0)
  await wait('.startupHelp')
  assert.match(await text(), /proxy or VPN/)
  assert.deepEqual([attempts, pages, feeds], [1, 0, 0])
  await click('restart')
  await wait('[data-action=confirm-restart]')
  await click('confirm-restart')
  await wait('.startupError')
  assert.equal(restarts, 1)
  assert.doesNotMatch(await text(), /private/)
  networkReady.resolve()
  await wait('.startup[data-stage=workspace]')
  assert.equal(await has('.startupHelp'), false)
  await until(() => feeds > 0, 'update check after proxy readiness')
  workspaceReady.resolve()
  await wait('.startup[data-stage=failed] [data-action=retry]')
  assert.equal(pages, 0)
  await click('retry')
  await until(() => pages === 1, 'page after retry')
  await sleep(250)
  assert.equal(await has('.startup'), false)
  assert.deepEqual([attempts, pages, feeds, restarts], [1, 1, 1, 1])
  console.log('startup-recovery-verified')
}
run()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
