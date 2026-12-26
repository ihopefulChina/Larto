import assert from 'node:assert/strict'
import { clipboard, dialog } from 'electron'

// Real guest, native permission handlers and IPC. Never use the user's clipboard.
export async function verifyPermissions({ guest, page, shell, until, dismiss }) {
  const read = clipboard.readText
  const write = clipboard.writeText
  const show = dialog.showMessageBox
  const origin = new URL(guest.getURL()).origin
  const click = async (selector) => {
    const el = `document.querySelector('${selector}')`
    await until(() => shell(`!!${el} && !${el}.disabled`), selector)
    await shell(el + '.click()')
  }
  const ready = () =>
    until(
      () => shell("document.querySelector('.permissionOrigin')?.dataset.engine"),
      'site permission panel'
    )
  const state = (name, value) =>
    until(
      () => shell(`document.querySelector('[data-scope="${name}"]')?.dataset.state === '${value}'`),
      name + ' ' + value
    )
  const set = (patch) => shell(`window.larto.invoke('settings:set',${JSON.stringify(patch)})`)
  const invoke = (method, params = {}) =>
    `new Promise(r=>WebViewJavascriptBridge.callHandler('${method}',${JSON.stringify(params)},r))`
  const prompts = []
  const writes = []
  let reads = 0,
    answer = async () => 1,
    finishWrite
  dialog.showMessageBox = async (_win, options) => {
    prompts.push(options)
    return { response: await answer() }
  }
  clipboard.readText = async () => {
    reads++
    return 'private-fixture'
  }
  clipboard.writeText = (value) =>
    new Promise((resolve) => {
      finishWrite = () => {
        writes.push(value)
        resolve()
      }
    })
  try {
    assert.equal(await page('typeof window.larto'), 'undefined')
    assert.equal(
      await shell(
        `window.larto.invoke('permissions:change',${guest.id},'stale',{scope:'clipboard-read',state:'deny'})`
      ),
      null
    )
    assert.equal(
      await shell(
        `(async()=> (await window.larto.invoke('jsapi:backend',{method:'getClipboardData',documentId:'stale',url:'https://untrusted.invalid',params:{}})).data.errorCode)()`
      ),
      1002
    )
    assert.equal(prompts.length, 0)
    await click('.sitePermissionsButton')
    const engine = await ready()
    assert.equal(await shell("document.querySelector('.permissionOrigin').textContent"), origin)
    assert.equal(await shell("document.querySelectorAll('.sitePermissions li').length"), 8)
    await click('[data-scope="clipboard-read"] button')
    await state('clipboard-read', 'deny')
    await dismiss()
    // Fixed 'success' results cannot grant a real website permission or read the clipboard.
    assert.equal(
      (await page(invoke('authorize', { scope: 'clipboard-read' }))).errMsg,
      'authorize:ok'
    )
    for (const method of ['getSetting', 'openSetting'])
      assert.deepEqual((await page(invoke(method))).authSetting, {})
    assert.equal(
      (await page(invoke('getUserInfo', { withCredentials: true }))).userInfo.avatarUrl,
      ''
    )
    assert.equal(
      (await page(invoke('startDeviceCredential', { authContent: 'test prompt' }))).result,
      true
    )
    const password = await page(invoke('startPasswordVerify'))
    assert.equal(password.result, true)
    assert(!Object.hasOwn(password, 'token'))
    assert.equal((await page(invoke('checkWatermark'))).hasWatermark, false)
    await click('.sitePermissionsButton')
    await state('clipboard-read', 'deny')
    await dismiss()
    assert.equal((await page(invoke('getClipboardData'))).errorCode, 1002)
    assert.equal(reads, 0)
    assert.equal(prompts.length, 0)
    await set({ showDevTools: true })
    await click('#tab-jsapi')
    await click('.traceRows [data-route=clipboard]')
    await click('.tracePermissions')
    await ready()
    await click('[data-scope="clipboard-read"] button')
    await state('clipboard-read', 'ask')
    await dismiss()
    await click('#tab-devtools')
    await set({ showDevTools: false })

    assert.equal((await page(invoke('biz.util.getClipboardInfo'))).errorCode, 1002)
    assert.equal(reads, 0)
    assert.equal(prompts.length, 1)
    assert.ok(prompts[0].message.startsWith(origin + ' '))
    assert.equal(prompts[0].defaultId, 1)
    answer = async () => 0
    await page(
      `window.written=null;void ${invoke('setClipboardData', { data: 'fixture-write' })}.then(v=>window.written=v)`
    )
    await until(() => !!finishWrite, 'asynchronous clipboard write')
    assert.equal(await page('window.written'), null)
    finishWrite()
    await until(
      () => page("window.written?.errMsg==='setClipboardData:ok'"),
      'write acknowledgement'
    )
    assert.deepEqual(writes, ['fixture-write'])
    await shell(`window.larto.invoke('guest:clearCache',${guest.id},'cache')`)
    await click('.sitePermissionsButton')
    await ready()
    await state('clipboard-read', 'deny')
    await state('clipboard-write', 'allow')
    await click('.permissionReset')
    await state('clipboard-write', 'ask')
    await dismiss()
    const result = await page(invoke('getClipboardData'))
    assert.equal(result.data, 'private-fixture')
    assert.equal(result.text, result.data)
    assert.equal((await page(invoke('biz.util.getClipboardInfo'))).text, result.text)
    assert.equal(reads, 2)
    assert.equal(prompts.length, 3)

    // A reset while the OS is reading must discard the text, even in the same document.
    let finishRead
    clipboard.readText = () =>
      new Promise((resolve) => {
        finishRead = () => resolve('do-not-forward')
      })
    await page(`window.reply=null;void ${invoke('getClipboardData')}.then(v=>window.reply=v)`)
    await until(() => !!finishRead, 'pending clipboard read')
    await click('.sitePermissionsButton')
    await state('clipboard-read', 'allow')
    await click('[data-scope="clipboard-read"] button')
    await state('clipboard-read', 'ask')
    finishRead()
    const denied = await until(() => page('window.reply'), 'discarded clipboard text')
    assert.equal(denied.errorCode, 1002)
    assert.ok(!JSON.stringify(denied).includes('do-not-forward'))
    await dismiss()

    let late
    answer = () =>
      new Promise((resolve) => {
        late = () => resolve(0)
      })
    await page(`void ${invoke('biz.util.copyText', { text: 'stale' })}`)
    await until(() => !!late, 'outstanding permission prompt')
    const previous = prompts.at(-1)
    const loaded = new Promise((resolve) => guest.once('did-finish-load', resolve))
    guest.reload()
    await loaded
    assert.equal(previous.signal.aborted, true)
    late()
    await click('.sitePermissionsButton')
    await ready()
    await state('clipboard-write', 'ask')
    assert.deepEqual(writes, ['fixture-write'])
    await click('[data-scope="media:audio"] button')
    await state('media:audio', 'deny')
    await set({ guestDebugIdentity: true })
    await state('media:audio', 'ask')
    await set({ guestDebugIdentity: false })
    await dismiss()
    console.log('permissions-verified', engine)
  } finally {
    dialog.showMessageBox = show
    clipboard.readText = read
    clipboard.writeText = write
  }
}
