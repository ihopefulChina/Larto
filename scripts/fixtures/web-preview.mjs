import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { app, BrowserWindow, dialog, session } from 'electron'

async function checkNavigation(wc, schema) {
  let requests = 0
  const other = createServer((_req, res) => {
    requests++
    res.end('wrong origin')
  }).listen(0, '127.0.0.1')
  await once(other, 'listening')
  try {
    const origin = 'http://127.0.0.1:' + other.address().port
    const navigate = once(wc, 'will-frame-navigate', { signal: AbortSignal.timeout(5000) })
    await wc.executeJavaScript(
      "const foreign = document.createElement('iframe');foreign.src='" +
        origin +
        "/frame';" +
        "document.body.appendChild(foreign);location.assign('" +
        origin +
        "/top')"
    )
    const [event] = await navigate
    assert.equal(event.defaultPrevented, true)
    await wc.executeJavaScript('new Promise(r=>setTimeout(r,100))')
    assert.equal(wc.getURL(), schema)
    assert.equal(requests, 0)
  } finally {
    other.close()
  }
}

// Confirm the failure came from the intended main-frame request. A rejected
// loadURL alone may also mean a blocked redirect or a destroyed window.
async function checkFailedLoad(win, open, until) {
  let socket, child
  const events = []
  let hits = 0
  const offline = createServer((req) => {
    hits++
    if (socket) req.socket.destroy()
    else socket = req.socket
  }).listen(0, '127.0.0.1')
  await once(offline, 'listening')
  const schema =
    'http://127.0.0.1:' + offline.address().port + '/schema-offline?key=preview-sentinel'
  const capture = (_event, w) => {
    if (w.getParentWindow() !== win) return
    child = w
    w.webContents.on('did-start-navigation', (e) => {
      if (e.isMainFrame && e.url === schema) events.push('start')
    })
    for (const name of ['did-fail-provisional-load', 'did-fail-load']) {
      w.webContents.on(name, (_e, number, code, url, main) => {
        if (main && url === schema) events.push([name, number, code === 'ERR_EMPTY_RESPONSE'])
      })
    }
  }
  const warnings = []
  const safe = 'Failed to load URL: [redacted] with error: ERR_EMPTY_RESPONSE'
  const record = (w) =>
    warnings.push({
      redacted: w.name === 'electron' && w.message === safe && w.stack === 'electron: ' + safe,
      leaked: String(w.stack).includes('preview-sentinel') || w.message.includes('preview-sentinel')
    })
  app.on('browser-window-created', capture)
  process.on('warning', record)
  try {
    const pending = open({ schema })
    await until(() => socket && events.includes('start'), 'preview main-frame request')
    socket.destroy()
    const result = await pending
    assert.equal(result.errorCode, 1014)
    assert.equal(result.errorMessage, 'preview unavailable')
    assert.ok(!('previewIssue' in result))
    await until(() => warnings.some((w) => w.redacted), 'failed preview warning')
    assert.ok(warnings.every((w) => !w.leaked))
    assert.ok(child.isDestroyed())
    assert.deepEqual(events, [
      'start',
      ['did-fail-provisional-load', -324, true],
      ['did-fail-load', -324, true]
    ])
  } catch (error) {
    console.error('Preview failure events', {
      hits,
      events,
      warnings,
      disposed: child?.isDestroyed()
    })
    throw error
  } finally {
    app.off('browser-window-created', capture)
    process.off('warning', record)
    offline.close()
    offline.closeAllConnections()
  }
}

// Only substitute the native dialog response. The bridge, routing, sandbox and
// navigation are exercised in Electron against the local test server.
export async function verifyWebPreview({ win, guest, page, shell, until, dismiss }) {
  const original = guest.getURL()
  const origin = new URL(original).origin
  const schema = origin + '/schema?key=preview-sentinel#fragment'
  const windows = () => BrowserWindow.getAllWindows().filter((w) => w.getParentWindow() === win)
  const call = (method, params) =>
    page(
      'new Promise(r=>WebViewJavascriptBridge.callHandler(' +
        JSON.stringify(method) +
        ',' +
        JSON.stringify(params) +
        ',r))'
    )
  const open = (extra = {}) => call('openSchema', { schema, ...extra })
  const toggle = async (enabled) => {
    await shell(
      "[...document.querySelectorAll('button')].find(b=>b.textContent==='Settings').click()"
    )
    await until(() => shell("!!document.querySelector('#settings-tab-debug')"), 'settings')
    await shell("document.querySelector('#settings-tab-debug').click()")
    const checkbox = "document.querySelector('#set-web-preview')"
    await until(() => shell('!!' + checkbox), 'web preview setting')
    assert.equal(await shell(checkbox + '.checked'), !enabled)
    await shell(checkbox + '.click()')
    await until(() => shell(checkbox + '.checked===' + enabled), 'preview toggled')
    await dismiss()
  }
  const show = dialog.showMessageBox
  const prompts = []
  let answer = () => 0
  dialog.showMessageBox = async (parent, options) => {
    prompts.push({ parent, options })
    return { response: await answer() }
  }
  try {
    assert.equal((await open()).errMsg, 'openSchema:ok')
    await toggle(true)
    for (const invalid of [
      'file:///tmp/test',
      'javascript:void(0)',
      'https://me:password@example.test',
      'lark://test'
    ])
      assert.equal((await open({ schema: invalid })).errorCode, 104)
    assert.equal((await open({ external: true })).errorCode, 1001)
    const rule = { apiName: 'openSchema', response: { data: [{ json: { from: 'page' } }] } }
    await call('$syncMockList', { mockList: [rule] })
    assert.equal((await open()).from, 'page')
    await call('$mockListUpdated', { mockList: [] })
    assert.equal(prompts.length, 0)
    assert.equal((await open()).errorCode, 1002)
    assert.equal(prompts.length, 1)
    assert.equal(prompts[0].parent, win)
    const { detail, cancelId, defaultId } = prompts[0].options
    assert.ok(detail.includes(origin) && !detail.includes('preview-sentinel'))
    assert.equal(cancelId, 0)
    assert.equal(defaultId, 0)
    answer = () => 1
    await page("localStorage.setItem('preview-test','draft')")
    assert.equal((await open()).errMsg, 'openSchema:ok')
    const child = windows().find((w) => w.webContents.getURL() === schema)
    assert.ok(child && child.isVisible())
    const wc = child.webContents
    assert.notEqual(wc.session, guest.session)
    assert.equal(wc.session.isPersistent(), false)
    assert.deepEqual(
      await wc.executeJavaScript(`document.title = "other origin";
      [typeof process,typeof require,typeof window.larto,typeof window.WebViewJavascriptBridge,
       localStorage.getItem('preview-test'),window.open('/test')===null]`),
      ['undefined', 'undefined', 'undefined', 'undefined', null, true]
    )
    assert.equal((await open()).errorCode, 1001)
    assert.equal(prompts.length, 2)
    assert.ok(child.getTitle().includes(origin))
    await checkNavigation(wc, schema)
    assert.equal(guest.getURL(), original)
    assert.equal(await page("localStorage.getItem('preview-test')"), 'draft')
    await page("localStorage.removeItem('preview-test')")
    await toggle(false)
    await until(() => child.isDestroyed(), 'preview disposed')
    assert.equal((await open()).errMsg, 'openSchema:ok')
    assert.equal(prompts.length, 2)
    await toggle(true)
    assert.equal((await open({ schema: origin + '/schema-other' })).errorCode, 1014)
    await checkFailedLoad(win, open, until)
    let late
    answer = () =>
      new Promise((resolve) => {
        late = () => resolve(1)
      })
    const stale = open()
    await until(() => !!late, 'pending confirmation')
    await shell("window.larto.invoke('settings:set',{guestDebugIdentity:true})")
    assert.equal(prompts.at(-1).options.signal.aborted, true)
    late()
    assert.equal((await stale).errorCode, 1002)
    await shell("window.larto.invoke('settings:set',{guestDebugIdentity:false})")
    assert.equal((await open()).errMsg, 'openSchema:ok')
    await toggle(true)
    late = undefined
    await page("void callBridge('openSchema'," + JSON.stringify({ schema }) + ')')
    await until(() => !!late, 'confirmation before reload')
    const ready = once(guest, 'did-finish-load')
    guest.reload()
    await ready
    assert.equal(prompts.at(-1).options.signal.aborted, true)
    late()
    await toggle(false)
    assert.ok(!windows().some((w) => w.webContents.getURL() === schema))
    console.log('web-preview-verified')
  } finally {
    dialog.showMessageBox = show
  }
}

// Record only event kinds and numeric failure codes. Never log the preview URL or payload.
async function observePreview(win, run) {
  const events = []
  const capture = (_event, child) => {
    if (child.getParentWindow() !== win) return
    const wc = child.webContents
    wc.on('did-start-navigation', (e) => {
      if (e.isMainFrame && !e.isSameDocument) events.push('start')
    })
    wc.on('did-navigate-in-page', (_e, _url, main) => {
      if (!main) events.push('frame-history')
    })
    for (const name of ['did-fail-provisional-load', 'did-fail-load']) {
      wc.on(name, (_e, code, _description, _url, main) => {
        if (main) events.push(name + '/' + code)
      })
    }
    for (const name of ['did-navigate', 'did-finish-load', 'did-stop-loading', 'destroyed']) {
      wc.on(name, () => events.push(name))
    }
    child.on('show', () => events.push('show'))
  }
  app.on('browser-window-created', capture)
  try {
    await run(events)
  } catch (error) {
    console.error('Preview event order', events)
    throw error
  } finally {
    app.off('browser-window-created', capture)
  }
}

// Exercise the real JSAPI inspector after the preservation test has cleared its log.
export async function verifyPreviewDiagnostics({
  settlePartial,
  win,
  guest,
  invoke,
  shell,
  click,
  match,
  dismiss,
  until,
  engine
}) {
  const show = dialog.showMessageBox
  const partition = session.fromPartition
  let next,
    release,
    finished = false
  const children = () => BrowserWindow.getAllWindows().filter((w) => w.getParentWindow() === win)
  const origin = new URL(guest.getURL()).origin
  const open = (path, extra = {}) => invoke('openSchema', { schema: origin + path, ...extra })
  const check = async (path, hint, code = 1014, extra) => {
    const result = await open(path, extra)
    assert.equal(result.errorCode, code)
    assert.ok(!('previewIssue' in result))
    await match('.traceDetail[data-hint=' + hint + ']')
    assert.equal(await shell("document.querySelector('.tracePanel').dataset.source"), engine)
    assert.ok(
      !(await shell(
        "document.querySelector('.traceDetail').textContent.includes('preview-sentinel')"
      ))
    )
  }
  dialog.showMessageBox = async () => ({ response: 1 })
  session.fromPartition = function (name, ...args) {
    const current = partition.call(this, name, ...args)
    if (name.startsWith('preview-') && next) {
      const mode = next
      next = undefined
      const set = current.setProxy.bind(current)
      current.setProxy = async (config) => {
        if (mode === 'fail') throw new Error('preview-sentinel')
        await new Promise((r) => {
          release = r
        })
        await set(config)
        finished = true
      }
    }
    return current
  }
  try {
    assert.equal((await open('/schema')).errMsg, 'openSchema:ok')
    await match('.traceWebPreview[aria-pressed=false]')
    await click('.traceWebPreview')
    await check('/schema', 'previewExternal', 1001, { external: true })
    next = 'fail'
    await check('/schema', 'previewSetup')
    await click('.tracePreviewNetwork')
    await match('#settings-tab-network[aria-selected=true]')
    await dismiss()
    next = 'hold'
    let response
    const pending = open('/schema-deferred').then((value) => {
      response = value
    })
    await until(() => !!release, 'preview proxy started')
    await check('/schema', 'previewBusy', 1001)
    await click('.traceWebPreview[aria-pressed=true]')
    await until(() => response, 'cancel while preview proxy is still pending')
    await pending
    assert.equal(response.errorCode, 1002)
    assert.equal(children().length, 0)
    await click('.traceWebPreview[aria-pressed=false]')
    await observePreview(win, async (events) => {
      const result = await open('/schema-replace')
      events.push(result.errorCode ?? 'callback')
      assert.equal(result.errMsg, 'openSchema:ok')
    })
    const [child] = children()
    assert.equal(child.webContents.getURL(), origin + '/schema')
    assert.equal(
      await child.webContents.executeJavaScript("document.querySelector('p').textContent"),
      'Preview'
    )
    release()
    await until(() => finished, 'stale preview proxy settled')
    await check('/schema', 'previewBusy', 1001)
    assert.deepEqual(
      children().map((w) => w.id),
      [child.id]
    )
    child.destroy()
    await check('/schema-other', 'previewRedirect')
    await check('/schema-empty', 'previewEmpty')
    await check('/schema-attachment', 'previewDownload')
    await check('/schema-replace-offline', 'previewConnection')
    const partial = open('/schema-replace-partial')
    await until(
      () => children().some((w) => w.webContents.getURL() === origin + '/schema-partial'),
      'replacement document committed'
    )
    settlePartial(false)
    assert.equal((await partial).errorCode, 1014)
    await match('.traceDetail[data-hint=previewPartial]')
    assert.equal(await shell("document.querySelector('.tracePanel').dataset.source"), engine)
    assert.equal(children().length, 0)
    for (const complete of [true, false]) {
      await observePreview(win, async (events) => {
        const pending = open('/schema-frame').then((result) => {
          events.push(result.errorCode ?? 'callback')
          return result
        })
        await until(() => events.includes('frame-history'), 'subframe changed its fragment')
        const [preview] = children()
        assert.equal(preview.isVisible(), false)
        assert.ok(!events.includes('did-finish-load'))
        settlePartial(complete)
        const result = await pending
        if (complete) {
          assert.equal(result.errMsg, 'openSchema:ok')
          assert.ok(events.indexOf('did-finish-load') >= 0)
          assert.ok(events.indexOf('did-finish-load') < events.indexOf('callback'))
          assert.ok(preview.isVisible())
          preview.destroy()
        } else {
          assert.equal(result.errorCode, 1014)
          assert.ok(!events.includes('show'))
          assert.ok(preview.isDestroyed())
          await match('.traceDetail[data-hint=previewPartial]')
        }
      })
    }
    console.log('preview-frame-verified', engine)
    await click('.traceWebPreview[aria-pressed=true]')
    await click('.traceActions button:last-of-type')
    await match('.traceEmpty')
    console.log('preview-diagnostics-verified', engine)
  } finally {
    release?.()
    session.fromPartition = partition
    dialog.showMessageBox = show
  }
}
