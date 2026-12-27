// Isolated Electron launches share only this fixture's disposable profile.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { app, BrowserWindow, ipcMain, webContents, shell as desktop } from 'electron'

const profile = process.env.LARTO_ENTRY_TEST_PROFILE
const openOnce = process.env.LARTO_ENTRY_RUN === 'once'
const damaged = process.env.LARTO_ENTRY_RUN === 'damaged'
const external = process.env.LARTO_ENTRY_RUN === 'external'
const sentinel = 'not an account'
const partial = '{"mockRules":[{"apiName":"scanCode","ruleName":"local-draft"'
const legacy = process.env.LARTO_ENTRY_RUN === 'login'
const restart = legacy || process.env.LARTO_ENTRY_RUN === 'restart'
assert.ok(profile && profile === process.env.LARTO_USER_DATA && !app.isPackaged)
const file = join(profile, 'settings.json')
const saved = () => JSON.parse(readFileSync(file, 'utf8'))
if (damaged) {
  writeFileSync(file, partial, { flag: 'wx' })
  writeFileSync(join(profile, 'account.json'), sentinel, { flag: 'wx' })
  mkdirSync(join(profile, 'h5-files'))
  writeFileSync(join(profile, 'h5-files', 'keep'), sentinel, { flag: 'wx' })
} else if (!restart)
  writeFileSync(
    file,
    JSON.stringify({
      theme: 'light',
      language: 'zh-CN',
      mcp: { enabled: false },
      autoCheckUpdates: false,
      autoFit: true,
      proxy: { mode: 'none', url: '', bypass: '<local>' }
    }),
    { flag: 'wx' }
  )
else assert.equal(saved().reopenLastUrl, false)
const starts = []
const hits = []
let deviceReady = false
let saving = false
let submitted = 0
const { promise: savingDevice, resolve: release } = Promise.withResolvers()
const server = createServer((req, res) => {
  if (req.url === '/favicon.ico') return res.writeHead(404).end()
  hits.push(req.url)
  if (!deviceReady || !req.headers['user-agent'].includes('Android')) hits.push('wrong-device')
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
  res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Local</title>
    <script>window.first=[innerWidth,innerHeight,devicePixelRatio,navigator.userAgent.includes('Android')]
    window.bridge=new Promise(r=>WebViewJavascriptBridge.callHandler('getNetworkType',{},v=>r(v.networkType||v.netType)))</script>`)
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const target = 'http://127.0.0.1:' + server.address().port + '/orders?id=private-value'
if (legacy) {
  // A previous version wrote an authorization callback as the startup page.
  const callback = new URL('/callback?code=local-marker&state=local', target).href
  writeFileSync(
    file,
    JSON.stringify({
      ...saved(),
      reopenLastUrl: true,
      lastUrl: callback,
      urlHistory: [callback, target + '#access_token=local-marker', target]
    })
  )
}
app.on('web-contents-created', (_, c) => {
  if (c.getType() === 'webview')
    c.on('did-start-navigation', (e) => {
      if (e.isMainFrame && e.url !== 'about:blank') starts.push(e.url)
    })
})
async function until(fn, name) {
  const deadline = Date.now() + 15000
  do {
    if (await fn()) return
    await sleep(40)
  } while (Date.now() < deadline)
  throw Error('Timed out waiting for ' + name)
}
async function run() {
  // Enter must also work before the settings write and the layout frames
  // complete. Holding the save ensures the request actually overlaps them.
  const register = ipcMain.handle.bind(ipcMain)
  let readyGuest
  ipcMain.handle = (channel, handle) =>
    register(channel, async (event, ...args) => {
      if (channel === 'settings:set' && args[0].deviceId === 'nexus-5') {
        saving = true
        await savingDevice
      }
      if (channel === 'guest:loadPage') submitted++
      const value = await handle(event, ...args)
      if (channel === 'guest:ready') readyGuest = args[0]
      if (channel === 'guest:setDevice' && args[0].reload) deviceReady = true
      return value
    })
  await import('../../out/main/index.js')
  await app.whenReady()
  await until(() => BrowserWindow.getAllWindows().length, 'window')
  const win = BrowserWindow.getAllWindows()[0]
  win.setContentSize(960, 640)
  win.webContents.setBackgroundThrottling(false)
  const shell = (code) => win.webContents.executeJavaScript(code)
  const query = (sel) => 'document.querySelector(' + JSON.stringify(sel) + ')'
  const wait = (sel) => until(() => shell('!!' + query(sel)), sel)
  const click = async (sel) => {
    await wait(sel)
    await shell(query(sel) + '.click()')
  }
  await wait('.localStart [data-start=address]')
  ipcMain.handle = register
  const guest = webContents.getAllWebContents().find((w) => w.getType() === 'webview')
  // The shell draws the start page before Chromium commits its initial blank document.
  await until(
    () => readyGuest === guest.id && !guest.isLoadingMainFrame() && guest.getURL() !== '',
    'initial guest navigation'
  )
  if (damaged) {
    await wait('.settingsRecovery')
    const state = await shell("window.larto.invoke('account:getState')")
    assert.equal(state.status, 'signedOut')
    assert.equal(state.restoreIssue, undefined)
    assert.equal(guest.session.isPersistent(), false)
    const initial = await shell("window.larto.invoke('settings:get')")
    assert.equal(initial.mcp.enabled, false)
    assert.equal(initial.autoCheckUpdates, false)
    assert.equal(await shell("window.larto.invoke('mcp:getStatus').then(s=>s.running)"), false)
    assert.equal(await shell("window.larto.invoke('settings:checkFile')"), 'invalid')
    await shell("window.larto.invoke('settings:set',{env:'lark'})")
    assert.equal(readFileSync(join(profile, 'account.json'), 'utf8'), sentinel)
    assert.equal(readFileSync(join(profile, 'h5-files', 'keep'), 'utf8'), sentinel)
    assert.equal(
      await shell("window.larto.invoke('app:getInfo').then(i=>i.settingsMemoryOnly)"),
      true
    )
    assert.ok(await shell('document.documentElement.scrollWidth<=innerWidth'))
    let selected
    desktop.openPath = async (folder) => {
      selected = folder
      return 'failure'
    }
    await click('.settingsRecovery button')
    await wait('.settingsRecovery code')
    assert.equal(selected, profile)
    await shell(
      "window.larto.invoke('settings:set',{theme:'dark',mockRules:[{apiName:'getNetworkType'}]})"
    )
    assert.equal(
      await shell("window.larto.invoke('settings:get').then(s=>s.mockRules[0].apiName)"),
      'getNetworkType'
    )
    assert.equal(readFileSync(file, 'utf8'), partial)
    assert.equal(guest.getURL(), 'about:blank')
    await click('.toolBar-account > button.text')
    await wait('.settingsStorageWarning')
    return
  }
  assert.equal(await shell("!!document.querySelector('.settingsRecovery')"), false)
  if (external) {
    let attempts = 0
    app.relaunch = () => {
      attempts++
      throw new Error('test never launches a child')
    }
    const incoming = '{"theme":"dark","mcp":{"enabled":false},"zoom":85}'
    writeFileSync(file, incoming)
    await shell("window.larto.invoke('settings:set',{theme:'dark'})")
    await wait('.settingsRecovery')
    assert.equal(readFileSync(file, 'utf8'), incoming)
    assert.equal(
      await shell("window.larto.invoke('app:getInfo').then(i=>i.settingsIssue)"),
      'changed'
    )
    assert.equal(await shell("window.larto.invoke('settings:get').then(s=>s.theme)"), 'dark')
    const check = '[data-recovery=check]:enabled'
    const restart = '[data-recovery=restart]:enabled'
    const point = await shell(
      "(()=>{const r=document.querySelector('[data-recovery=check]').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()"
    )
    await click(check)
    await wait(restart)
    assert.notEqual(
      await shell(`document.elementFromPoint(${point.join(',')})?.dataset.recovery`),
      'restart'
    )
    await click('[data-recovery=cancel]')
    await wait(check)
    await click(check)
    await wait(restart)
    writeFileSync(file, '{"version":2}')
    await click(restart)
    await wait(check)
    assert.equal(attempts, 0)
    assert.equal(await shell("window.larto.invoke('settings:checkFile')"), 'version')
    writeFileSync(file, incoming)
    await click(check)
    await click(restart)
    await wait(check)
    assert.equal(attempts, 1)
    assert.equal(readFileSync(file, 'utf8'), incoming)
    return
  }
  assert.equal(guest.getURL(), 'about:blank')
  assert.deepEqual(starts, [])
  assert.equal(await shell("document.querySelector('.urlbox input').value"), '')
  assert.ok(
    await shell(
      "document.querySelector('webview').inert && document.querySelector('.urlbox [data-action=reload]').disabled && document.querySelector('.sitePermissionsButton').disabled"
    )
  )
  assert.equal(
    await shell("document.querySelector('.localStart').outerHTML.includes('private-value')"),
    false
  )
  if (legacy) {
    const restored = await shell("window.larto.invoke('settings:get')")
    assert.equal(restored.reopenLastUrl, true)
    assert.equal(restored.lastUrl, '')
    assert.deepEqual(restored.urlHistory, [target])
    await shell("window.larto.invoke('settings:set',{theme:'dark'})")
    assert.ok(!readFileSync(file, 'utf8').includes('local-marker'))
    assert.deepEqual(starts, [])
    assert.deepEqual(hits, [])
    return
  }
  if (restart) {
    assert.ok(saved().lastUrl.endsWith('/orders?id=private-value'))
    await click('[data-start=address]')
    await wait('.history-item')
    assert.equal(
      await shell("document.querySelector('.history').outerHTML.includes('private-value')"),
      false
    )
    assert.deepEqual(starts, [])
    return
  }
  let blankReloads = 0
  guest.on('did-start-navigation', (e) => {
    if (e.isMainFrame && e.url === 'about:blank') blankReloads++
  })
  await click('[data-start=quick]')
  await click('#quick-devices')
  await click('#quick-nexus-5')
  await until(() => saving, 'pending device setting')
  const submit = async (url) => {
    const before = submitted
    await click('[data-start=address]')
    await until(
      () => shell("document.activeElement===document.querySelector('.urlbox input')"),
      'address focus'
    )
    await shell(`(()=>{
    const input=document.activeElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(url)})
    input.dispatchEvent(new Event('input',{bubbles:true}))
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:${openOnce && url === target},bubbles:true}))
  })()`)
    await until(() => submitted > before, 'address submitted while changing device')
    await wait('[data-start=cancel]')
    assert.ok(
      await shell(
        "(()=>{const icon = document.querySelector('[data-start=cancel] svg');return getComputedStyle(icon).fill===getComputedStyle(icon).color})()"
      )
    )

    await until(
      async () => (await shell("document.querySelector('.urlbox input').value")) === url,
      'waiting URL'
    )
    assert.ok(
      await shell(
        "document.querySelector('.sitePermissionsButton').disabled && !document.querySelector('.urlbox [data-action=stop]').disabled"
      )
    )
    assert.ok(!saved().lastUrl)
    assert.deepEqual(saved().urlHistory ?? [], [])
  }
  const cancelled = new URL('/cancelled', target).href
  await submit(cancelled)
  await click('[data-start=cancel]')
  await wait('[data-start=quick]')
  await submit(cancelled)
  await click('.urlbox [data-action=stop]')
  await wait('[data-start=quick]')
  await submit(new URL('/superseded', target).href)
  await submit(target)
  assert.equal(
    await shell("document.querySelector('.localStart').outerHTML.includes('private-value')"),
    false
  )
  assert.deepEqual(starts, [])
  assert.deepEqual(hits, [])
  release()
  await until(
    () =>
      shell(
        "document.querySelector('.deviceName')?.textContent==='Nexus 5' && !document.querySelector('.modal')"
      ),
    'device'
  )
  await until(() => guest.getUserAgent().includes('Android') && !guest.isLoading(), 'Android guest')
  await until(() => guest.getURL() === target && !guest.isLoading(), 'typed address')
  await until(
    () =>
      shell("!document.querySelector('.localStart') && !document.querySelector('webview').inert"),
    'active page'
  )
  assert.deepEqual(await guest.executeJavaScript('window.first'), [360, 576, 3, true])
  assert.equal(await guest.executeJavaScript('window.bridge'), 'wifi')
  assert.equal(blankReloads, 0)
  assert.deepEqual(starts, [target])
  assert.deepEqual(hits, ['/orders?id=private-value'])
  assert.deepEqual(
    guest.navigationHistory.getAllEntries().map((e) => e.url),
    [target]
  )
  if (openOnce) {
    const state = await shell("window.larto.invoke('settings:get')")
    assert.equal(state.lastUrl, '')
    assert.deepEqual(state.urlHistory, [])
    assert.ok(!readFileSync(file, 'utf8').includes('private-value'))
    return
  }
  await until(() => saved().lastUrl === target, 'only dispatched page saved')
  assert.deepEqual(saved().urlHistory, [target])
  await click('.toolBar-account > button.text')
  await wait('#set-reopen:checked')
  await click('#set-reopen')
  await until(
    () => saved().reopenLastUrl === false && saved().lastUrl === target,
    'saved launch preference'
  )
  assert.equal(guest.getURL(), target)
  assert.deepEqual(starts, [target])
}
run()
  .then(() => {
    console.log('start-page-verified')
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
