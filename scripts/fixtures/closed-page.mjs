import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

// Observe the server as well as the cover. A request from a hidden page
// would still be a side effect even if the shell kept its original URL.
export async function verifyClosedPage({ guest, shell, page, until }) {
  const requests = []
  let next = 'normal'
  let held
  const server = createServer((req, res) => {
    if (req.url === '/favicon.ico') return res.writeHead(204).end()
    requests.push(req.url)
    const action = next
    next = 'normal'
    if (action === 'empty') return res.writeHead(204).end()
    if (action === 'hold') {
      held = res
      res.setTimeout(12000, () => res.destroy())
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end('<title>Closed page probe</title><input value="draft">')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const root = 'http://127.0.0.1:' + server.address().port
  const url = root + '/b'
  const original = guest.getURL()
  const closed = () => shell("!!document.querySelector('.closedPage')")
  const press = () => shell("document.querySelector('.closedPage button').click()")
  const debug = () => shell("window.larto.invoke('settings:get').then(s=>s.guestDebugIdentity)")
  const invoke = (method, params = {}) =>
    page(
      'new Promise(r=>WebViewJavascriptBridge.callHandler(' +
        JSON.stringify(method) +
        ',' +
        JSON.stringify(params) +
        ',r))'
    )
  const close = async (method = 'closeWindow') => {
    assert.equal((await invoke(method)).errMsg, method + ':ok')
    await until(closed, 'page closed by ' + method)
  }
  const fresh = async (address, old) => {
    await until(
      async () =>
        guest.getURL() === address &&
        !guest.isLoading() &&
        !(await closed()) &&
        (await page('performance.timeOrigin')) !== old,
      'new document after reopen'
    )
    assert.equal(await page("document.querySelector('input').value"), 'draft')
    assert.equal(
      (await invoke('setNavigationBar', { title: 'Reopened' })).errMsg,
      'setNavigationBar:ok'
    )
  }
  try {
    await guest.loadURL(root + '/a')
    await guest.loadURL(url)
    await until(
      () => shell("document.querySelector('input[role=combobox]')?.value===" + JSON.stringify(url)),
      'page B'
    )
    await shell("document.querySelector('webview').focus()")
    await page("document.querySelector('input').focus()")
    const before = await page(
      "document.querySelector('input').value='closed draft';performance.timeOrigin"
    )
    const baseline = requests.length
    const previous = await debug()
    await close()
    const focusSafe = () =>
      shell(
        "document.querySelector('webview').inert && document.activeElement === document.querySelector('.closedPage .reopen')"
      )
    await until(focusSafe, 'focus moved from closed page to reopen')
    await shell("document.querySelector('webview').focus()")
    await until(focusSafe, 'closed page cannot reclaim focus')
    for (const method of [
      'navigateBack',
      'biz.navigation.goBack',
      'navigateClose',
      'closeWindow',
      'biz.navigation.close',
      'biz.util.openLink'
    ]) {
      const result = await invoke(method, { url: root + '/late' })
      assert.equal(result.errorCode, 1002, method)
    }
    for (const script of [
      "location.assign('/late')",
      'location.reload()',
      "window.open('/popup')",
      'history.back()'
    ]) {
      await guest.executeJavaScript('setTimeout(()=>{' + script + '},0);true', true)
      await sleep(100)
      assert.equal(await closed(), true, script)
      assert.equal(await page('performance.timeOrigin'), before)
      assert.equal(guest.getURL(), url)
      assert.equal(requests.length, baseline)
    }
    assert.equal(previous, false)
    await page("document.title='late';history.pushState({},'','/hidden#mode=debug')")
    await until(
      () => guest.getURL() === root + '/hidden#mode=debug',
      'hidden page changed its own URL'
    )
    await sleep(100)
    assert.equal(await debug(), false)
    assert.equal(await shell("document.querySelector('input[role=combobox]').value"), url)
    assert.equal(
      await shell("window.larto.invoke('guest:enableDebugIdentity').then(()=>true,()=>false)"),
      false
    )
    await press()
    await fresh(url, before)
    assert.deepEqual(requests.slice(baseline), ['/b'])

    // Clearing the cache also promises to reopen the address the user saw.
    const preClear = await page('performance.timeOrigin')
    await close()
    await page("history.pushState({},'','/hidden#mode=debug')")
    await until(() => guest.getURL() === root + '/hidden#mode=debug', 'hidden URL before clear')
    assert.equal(
      await shell("window.larto.invoke('guest:clearCache'," + guest.id + ",'cache',null)"),
      'cleared'
    )
    assert.equal(guest.getURL(), url)
    await fresh(url, preClear)
    assert.equal(await debug(), false)
    assert.deepEqual(requests.slice(baseline), ['/b', '/b'])

    // A pending navigation that began before closing must be stopped too.
    next = 'hold'
    await page("location.assign('/slow');true")
    await until(() => !!held, 'slow response pending')
    await shell("document.querySelector('.navigator .left button:nth-child(2)').click()")
    await until(closed, 'closed before slow navigation committed')
    await until(() => held.destroyed && !guest.isLoading(), 'pending load stopped on close')
    const old = await page('performance.timeOrigin')
    const count = requests.length
    next = 'empty'
    await press()
    await until(() => requests.length > count && !guest.isLoading(), '204 reopen finished')
    assert.equal(await closed(), true)
    assert.equal(await page('performance.timeOrigin'), old)
    assert.equal((await invoke('requestAuthCode', {})).errorCode, 20047)
    held = undefined
    next = 'hold'
    await press()
    await until(
      () =>
        held &&
        shell(
          "!!document.querySelector('.closedPage') && !!document.querySelector('[data-action=stop]')"
        ),
      'reopen can be stopped'
    )
    await press()
    await until(() => held.destroyed && !guest.isLoading(), 'interrupted reopen stopped')
    assert.equal(await closed(), true)
    assert.equal(await page('performance.timeOrigin'), old)
    assert.deepEqual(requests.slice(count), ['/b', '/b'])
    const navigate = (address) =>
      shell(
        "window.larto.invoke('guest:loadPage'," + guest.id + ',' + JSON.stringify(address) + ')'
      )
    assert.equal(await navigate(url + '#fresh'), 'loaded')
    await fresh(url + '#fresh', old)
    assert.equal(requests.length, count + 3)
    await close('biz.navigation.close')
    const from = await page('performance.timeOrigin')
    await shell("document.querySelector('.closedPage button:last-child').click()")
    await until(
      () => shell("document.activeElement === document.querySelector('input[role=combobox]')"),
      'change address from closed page'
    )
    await shell(
      "(()=>{const input=document.activeElement;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input," +
        JSON.stringify(root + '/new') +
        "); input.dispatchEvent(new Event('input',{bubbles:true}))})()"
    )
    await shell(
      "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))"
    )

    await fresh(root + '/new', from)
    assert.equal(requests.at(-1), '/new')
    // An active document still controls navigation. Returning to the exact
    // address through the toolbar after closing must also create a new page.
    const newOrigin = await page('performance.timeOrigin')
    await close('navigateClose')
    await shell("document.querySelector('[data-action=reload]').click()")
    await fresh(root + '/new', newOrigin)
    const open = await page('performance.timeOrigin')
    await page(
      "WebViewJavascriptBridge.callHandler('biz.util.openLink',{url:location.origin+'/active'},()=>{});true"
    )
    await fresh(root + '/active', open)
    await page("WebViewJavascriptBridge.callHandler('navigateBack',{},()=>{});true")
    await until(
      async () => guest.getURL() === root + '/new' && !guest.isLoading() && !(await closed()),
      'active JSAPI back'
    )
    console.log('closed-page-verified')
  } finally {
    held?.destroy()
    server.closeAllConnections()
    server.close()
    await guest.loadURL(original)
  }
}
