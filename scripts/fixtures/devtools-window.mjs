import assert from 'node:assert/strict'
import { BaseWindow, BrowserWindow } from 'electron'

// Use the same live Chromium frontend throughout. A replacement can look
// identical while silently losing console input and the request history.
export async function verifyDevToolsWindow({
  guest,
  page,
  shell,
  until,
  inspect,
  prompt,
  verifyLanguage
}) {
  const frontend = guest.devToolsWebContents
  const owns = (w) => w.contentView.children.some((v) => v.webContents === frontend)
  const owner = BrowserWindow.getAllWindows().find(owns)
  const view = owner.contentView.children.find((v) => v.webContents === frontend)
  const popup = () => BaseWindow.getAllWindows().find((w) => w !== owner && owns(w))
  const click = (selector) => shell(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const selected = (name) => shell(`!!document.querySelector('#tab-${name}[aria-selected="true"]')`)
  const request = async (name) => {
    await page(`fetch('/language?${name}').then(r=>r.text())`)
    await until(() => recorded(name), 'request ' + name)
  }
  const recorded = (name) =>
    inspect(`(async()=>{
    const Logs=await import('./models/logs/logs.js')
    return Logs.NetworkLog.NetworkLog.instance().requests().some(r=>r.url().endsWith('/language?${name}'))
  })()`)
  const documentStart = await page('performance.timeOrigin')
  const frontendStart = await inspect('performance.timeOrigin')
  const check = async () => {
    assert.equal(guest.devToolsWebContents, frontend)
    assert.equal(await inspect('performance.timeOrigin'), frontendStart)
    assert.equal(await page('performance.timeOrigin'), documentStart)
    assert.equal(await prompt('prompt.text()'), 'navigator.language')
    assert(await recorded('beforeDetach'))
    assert(await recorded('whileDetached'))
    assert(view.getVisible())
  }
  const docked = async (win) => {
    await until(
      async () =>
        win.isDestroyed() && owns(owner) && view.getVisible() && (await selected('devtools')),
      'returned inspector'
    )
    assert(frontend.getBackgroundThrottling())
    await check()
  }
  await request('beforeDetach')
  assert.equal(
    await shell(`window.larto.invoke('guest:devToolsWindow',{id:${guest.id + 1},action:'detach'})`),
    false
  )
  assert.equal(
    await shell(`window.larto.invoke('guest:devToolsWindow',{id:${guest.id},action:'other'})`),
    false
  )
  assert(!popup())
  await click('.debugPlacement')
  const detached = await until(popup, 'independent debugger')
  await until(() => selected('jsapi'), 'JSAPI alongside Chromium')
  assert(!owns(owner))
  assert.equal(await shell("window.larto.invoke('guest:snapshotDevTools')"), null)
  detached.setContentSize(720, 500)
  await until(() => {
    const { width, height } = detached.getContentBounds()
    const r = view.getBounds()
    return r.x === 0 && r.y === 0 && r.width === width && r.height === height
  }, 'independent debugger bounds')
  await request('whileDetached')
  await verifyLanguage('zh-CN')
  await check()
  let focused = 0
  const focus = detached.focus.bind(detached)
  detached.focus = () => {
    focused++
    focus()
  }
  await click('#tab-devtools')
  await until(() => shell("!!document.querySelector('.debugSeparate .primary')"), 'window controls')
  await until(() => focused === 1, 'selecting detached DevTools brings the original window forward')
  await click('#tab-jsapi')
  await until(() => selected('jsapi'), 'view JSAPI before explicit command')
  owner.webContents.send('shell:command', { type: 'selectDevTools' })
  await until(
    async () => focused === 2 && (await selected('devtools')),
    'MCP show focuses the separate window'
  )
  detached.focus = focus
  await click('.debugSeparate .primary')
  assert.equal(popup(), detached)
  const lastBounds = detached.getNormalBounds()
  detached.close()
  await docked(detached)
  await click('#tab-network')
  await until(() => selected('network'), 'network tab')
  await click('.debugPlacement')
  const again = await until(popup, 'detach from network')
  await until(() => {
    const bounds = again.getNormalBounds()
    return bounds.width === lastBounds.width && bounds.height === lastBounds.height
  }, 'restored inspector window size')
  console.log('devtools-size-verified')
  await until(
    () => shell("!!document.querySelector('.debugPlacement[data-detached=true]')"),
    'dock button'
  )
  assert(await selected('network'))
  await check()
  await click('.debugPlacement')
  await docked(again)
  console.log('devtools-window-verified')
}
