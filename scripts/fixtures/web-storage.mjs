import assert from 'node:assert/strict'
import { ipcMain } from 'electron'

// A local page in the same isolated partition as the site-data tests. Don't print
// keys/values, even from this fixture, when reporting successful probes.
export async function verifyWebStorage({ guest, page, shell, until, click, a }) {
  const find = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')'
  const visible = (selector) => until(() => shell('!!' + find(selector)), selector)
  const input = async (selector, value) => {
    await visible(selector)
    await shell(
      '(()=>{const e=' +
        find(selector) +
        ';Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set.call(e,' +
        JSON.stringify(value) +
        ');e.dispatchEvent(new Event("input",{bubbles:true}))})()'
    )
  }
  const select = async (key) => {
    await input('.storageTools input:enabled', key)
    await until(
      () => shell(find('.storageKey') + '?.textContent===' + JSON.stringify(key)),
      'storage selection'
    )
  }
  const submit = '.storageDetail [type=submit]'
  const cancel = '.storageDetail form [type=button]'
  const confirm = '.storageConfirm .danger'
  const warning = '.storageWarning'
  const saved = () => visible('.storageSuccess')
  const inspect = async () => {
    await click('.storageLink')
    await visible('.storageList button:enabled')
    assert.equal(await shell(find('.storageTop strong') + '.textContent'), a)
  }
  await page(
    'window.draft="untouched";localStorage.setItem("getItem","local draft");sessionStorage.setItem("getItem","session draft");localStorage.setItem("__proto__","other");localStorage.setItem("long","L".repeat(131073))'
  )
  await click('.clearTypes [value=indexedDB]')
  await inspect()
  const source = await shell(find('.storageAreas') + '.dataset.source')
  // Same 512-unit preview, different keys. Reordering or deleting one must
  // never expose a different row's value or make a truncated key writable.
  const refresh = async () => {
    await click('.storageRefresh:enabled')
    await visible('.storageRefresh:enabled')
  }
  const counts = () =>
    shell("Array.from(document.querySelectorAll('.storageDiff b'), b => +b.textContent)")
  await page(`(() => {
    const key = 'a'.repeat(512)
    localStorage.setItem(key,'p'.repeat(128))
    localStorage.setItem(key+'b','one')
    localStorage.setItem(key+'c','two')
    localStorage.setItem('gone','hidden')
    sessionStorage.setItem('gone','stay')
  })()`)
  await refresh()
  await visible('.storageDiff [data-change=added]:enabled')
  assert.deepEqual(await counts(), [4, 0, 0])
  await click('.storageDiff [data-change=added]')
  await click('.storageList button:nth-child(3)')
  await click('.storageReveal button')
  await visible('.storageRemove:disabled')
  await visible('.storageDetail pre')
  const pick = await shell(find('.storageDetail pre') + '.textContent')
  assert.ok(['one', 'two'].includes(pick))
  await click('.storageInteract')
  await visible('.storageResume')
  await until(
    () =>
      shell(`(() => {
    const r = document.querySelector('webview').getBoundingClientRect()
    const bar = document.querySelector('.storageSession').getBoundingClientRect()
    return !document.querySelector('.simulatorContent').inert &&
      !document.querySelector('.modalMask,.storageDetail') && bar.bottom <= r.top &&
      getComputedStyle(document.querySelector('webview')).pointerEvents==='auto' &&
      document.elementFromPoint(r.left+15,r.top+15)?.tagName === 'WEBVIEW'
  })()`),
    'web storage comparison leaves the page interactive'
  )
  await page(`WebViewJavascriptBridge.callHandler('showPrompt',{title:'Edit draft'},result=>{
    if(result.errMsg==='showPrompt:ok'){
      localStorage.setItem('a'.repeat(512)+'${pick === 'one' ? 'b' : 'c'}',result.inputValue)
      localStorage.removeItem('gone')
    }
  });void 0`)
  await visible('.storageResume:disabled')
  await visible('.dlg input')
  assert.equal(await shell("!!document.querySelector('.dlg').closest('[inert]')"), false)
  await input('.dlg input', 'new')
  await click('.dlg button:last-child')
  await until(() => page("localStorage.getItem('gone')===null"), 'same document JSAPI writes')
  await click('.storageResume:enabled')
  await visible('.storageDelta')
  assert.equal(await shell("document.querySelectorAll('.storageChanged').length"), 1)
  assert.equal(await shell(find('.storageAreas') + '.dataset.source'), source)
  assert.deepEqual(await counts(), [0, 1, 1])
  assert.equal(await shell("document.querySelector('.storageDetail pre')===null"), true)
  await visible('.storageRemove:disabled')
  await click('.storageReveal button')
  await visible('.storageDetail pre')
  assert.equal(await shell(find('.storageDetail pre') + '.textContent'), 'new')
  await click('.storageDiff [data-change=removed]')
  await visible('.storageGone')
  assert.equal(await shell("document.querySelectorAll('.storageList button').length"), 1)
  assert.equal(await shell(find('.storageKey') + '.textContent'), 'gone')
  await shell(
    find('.storageList button') +
      ".dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true}))"
  )
  assert.equal(
    await shell(
      "!!document.querySelector('.storageConfirm,.storageRemove,.storageDetail pre,.storageReveal button')"
    ),
    false
  )
  await click('.storageAreas [data-area=session]')
  assert.deepEqual(await counts(), [])
  await select('gone')
  await click('.storageReveal button')
  await visible('.storageDetail pre')
  assert.equal(await shell(find('.storageDetail pre') + '.textContent'), 'stay')
  await click('.storageAreas [data-area=local]')
  await select('__proto__')
  await page("localStorage.removeItem('__proto__')")
  await refresh()
  await visible('.storageGone')
  assert.equal(await shell(find('.storageKey') + '.textContent'), '__proto__')
  await page(`(() => {
    const k='a'.repeat(512)
    for(const suffix of ['', 'b','c'])localStorage.removeItem(k+suffix)
    sessionStorage.removeItem('gone')
    localStorage.setItem('__proto__','other')
  })()`)
  await refresh()
  await visible('.storageGone')
  assert.equal(
    await shell("!!document.querySelector('.storageKey,.storageRemove,.storageReveal button')"),
    false
  )
  await refresh()
  assert.equal(
    await shell("!!document.querySelector('.storageRemove,.storageReveal button')"),
    false
  )
  console.log('storage-refresh-verified', source)
  await select('long')
  await click('.storageReveal button')
  await visible('.storageEdit:disabled')
  assert.equal(await shell(find('.storageDetail pre') + '.textContent.length'), 131072)
  await select('getItem')
  assert.equal(await shell('document.body.innerText.includes("local draft")'), false)
  await click('.storageReveal button')
  await visible('.storageDetail pre')
  assert.equal(await shell(find('.storageDetail pre') + '.textContent'), 'local draft')
  await click('.storageEdit')
  await input('.storageDetail textarea', 'pending')
  await page('localStorage.setItem("getItem","changed by page")')
  await click(submit)
  await visible(warning)
  await visible(submit + ':disabled')
  assert.equal(await shell(find('.storageDetail textarea') + '.value'), 'pending')
  assert.equal(await page('localStorage.getItem("getItem")'), 'changed by page')
  await click(cancel)
  await click(confirm)
  await visible('.storageRefresh:enabled')
  await click('.storageRemove')
  await visible('.storageConfirm button:first-child')
  assert.equal(
    await shell('document.activeElement === ' + find('.storageConfirm button:first-child')),
    true
  )
  await click('.storageConfirm button:first-child')
  await click('.storageRemove')
  await page('localStorage.setItem("getItem","new")')
  await click(confirm)
  await visible(warning)
  assert.equal(await page('localStorage.getItem("getItem")'), 'new')
  await click('.storageRefresh')
  await click('.storageRemove')
  await click(confirm)
  await saved()
  assert.deepEqual(
    await page(
      '[localStorage.getItem("getItem"),sessionStorage.getItem("getItem"),localStorage.getItem("__proto__"),window.draft]'
    ),
    [null, 'session draft', 'other', 'untouched']
  )
  await click('.storageAreas [data-area=session]')
  await select('getItem')
  await click('.storageReveal button')
  await click('.storageEdit')
  await input('.storageDetail textarea', 'edited')
  await click(submit)
  await saved()
  assert.equal(await page('sessionStorage.getItem("getItem")'), 'edited')
  await click('.storageAdd')
  await input('.storageDetail form input', 'k'.repeat(513))
  await input('.storageDetail textarea', 'draft')
  await click(submit)
  await visible(warning)
  assert.equal(await shell(find('.storageDetail form input') + '.value.length'), 513)
  assert.equal(await shell(find('.storageDetail textarea') + '.value'), 'draft')
  assert.match(await shell(find(warning) + '.textContent'), /too large/)
  assert.equal(await page('sessionStorage.length'), 2)
  await input('.storageDetail form input', 'getItem')
  await input('.storageDetail textarea', 'added')
  await click(submit)
  await until(
    () => shell(find(warning) + '?.textContent.includes("already exists")'),
    'duplicate key'
  )
  assert.equal(await page('sessionStorage.getItem("getItem")'), 'edited')
  await input('.storageDetail form input', 'new-key')
  await click(submit)
  await saved()
  assert.equal(await shell(find('.storageKey') + '.textContent'), 'new-key')
  assert.equal(await page('sessionStorage.getItem("new-key")'), 'added')
  await click('.storageExit')
  await visible('.clearTypes')
  assert.equal(await shell('document.querySelectorAll(".clearTypes input:checked").length'), 4)

  // Delay delivery of the write and the forget message in FIFO order as on a
  // stalled guest. Revoke the request before either reaches the isolated world.
  await inspect()
  await select('__proto__')
  await click('.storageRemove')
  const frame = guest.mainFrame
  const send = frame.send
  const delayed = []
  const queue = []
  let approvals = 0
  const count = () => {
    approvals++
  }
  const identity = (enabled) =>
    shell("window.larto.invoke('settings:set',{guestDebugIdentity:" + enabled + '})')
  try {
    frame.send = function (channel, ...args) {
      if (channel === 'larto:inspect-web-storage') {
        queue.push(args[0].command.op)
        delayed.push(() => send.call(frame, channel, ...args))
        return
      }
      return send.call(this, channel, ...args)
    }
    ipcMain.on('larto:authorize-web-storage-write', count)
    await click(confirm)
    await until(() => queue[0] === 'delete', 'queued delete')
    await identity(true)
    await until(() => queue.includes('forget'), 'inspector invalidated')
    for (const deliver of delayed) deliver()
    await until(() => approvals > 0, 'delayed write rechecked')
    await until(() => shell('!document.querySelector(".webStorage")'), 'storage dialog expired')
    assert.equal(await page('localStorage.getItem("__proto__")'), 'other')
  } finally {
    frame.send = send
    ipcMain.off('larto:authorize-web-storage-write', count)
    await identity(false)
  }
  await page(
    'localStorage.removeItem("long");localStorage.removeItem("__proto__");sessionStorage.removeItem("new-key");sessionStorage.removeItem("getItem")'
  )
  assert.deepEqual(await page('[localStorage.length,sessionStorage.length,window.draft]'), [
    1,
    1,
    'untouched'
  ])
  console.log('web-storage-verified', source)
}
