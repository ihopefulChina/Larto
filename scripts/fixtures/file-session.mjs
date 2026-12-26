/** Use a fresh profile and substitute only the native dialog selections. */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, truncateSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { dialog } from 'electron'
import { verifyMedia } from './media-session.mjs'

export async function verifyFiles({ win, guest, page, shell, until, profile, readClipboard }) {
  const { showOpenDialog, showSaveDialog } = dialog
  const origin = new URL(guest.getURL()).origin
  const file = join(profile, 'desktop.bin')
  const dest = join(profile, 'export.png')
  const picture = join(profile, 'selected.png')
  const png = readFileSync(new URL('../../resources/icon-64.png', import.meta.url))
  const bytes = Buffer.from([9, 0, 1, 255, 33])
  writeFileSync(file, bytes)
  writeFileSync(picture, png)
  const invoke = (method, args = {}) =>
    page(
      `new Promise(r=>WebViewJavascriptBridge.callHandler(${JSON.stringify(method)},${JSON.stringify(args)},r))`
    )
  let count = 0
  const reload = async () => {
    const next = new Promise((r) => guest.once('did-finish-load', () => r(true)))
    guest.reload()
    await next
    await until(() => page("typeof network==='function'"), 'reloaded file page')
  }
  try {
    dialog.showOpenDialog = async (parent, options) => {
      assert.equal(parent, win)
      assert.ok(options.message.includes(origin))
      return { canceled: false, filePaths: [count++ === 0 ? file : picture] }
    }
    dialog.showSaveDialog = async (parent, options) => {
      assert.equal(parent, win)
      assert.ok(options.message.includes(origin))
      return { canceled: false, filePath: dest }
    }
    await invoke('$syncMockList', {
      mockList: [
        {
          apiName: 'filePicker',
          response: { status: 'fail', data: [{ json: { errorCode: 987 } }] }
        }
      ]
    })
    assert.deepEqual(
      await page(`new Promise(resolve=>{
      const order=[]
      WebViewJavascriptBridge.callHandler('filePicker',{},r=>resolve([...order,r.errorCode]))
      order.push('returned')
      queueMicrotask(()=>order.push('microtask'))
    })`),
      ['returned', 'microtask', 987]
    )
    assert.equal(count, 0)
    await invoke('$syncMockList', { mockList: [] })
    const picked = await invoke('filePicker', { maxNum: 1 })
    const item = picked.list[0]
    assert.equal(item.name, 'desktop.bin')
    assert.equal(item.size, 5)
    assert.ok(!JSON.stringify(picked).includes(profile))
    assert.match(item.path, /^ttfile:\/\/temp\//)
    const filePath = item.path
    assert.deepEqual(
      await page(
        `new Promise(r=>WebViewJavascriptBridge.callHandler('readFile',{filePath:${JSON.stringify(filePath)},position:1,length:3},result=>r([result.data instanceof ArrayBuffer,...new Uint8Array(result.data)])))`
      ),
      [true, 0, 1, 255]
    )
    assert.deepEqual(
      await page(`new Promise(r=>{
      window.ttJSBridge={invokeHandler(id,result){
        const entry=result.__nativeBuffers__[0]
        r([id,entry.key,entry.value instanceof ArrayBuffer,...new Uint8Array(entry.value)])
      }}
      WebViewJavascriptBridge.invoke({method:'readFile',args:{filePath:${JSON.stringify(filePath)},callbackId:0}})
    })`),
      [0, 'data', true, ...bytes]
    )
    assert.equal((await invoke('readFile', { filePath: file })).errno, 213)
    assert.equal((await invoke('stat', { path: filePath })).stat.size, 5)
    const saved = (await invoke('saveFile', { tempFilePath: filePath })).savedFilePath
    assert.match(saved, /^ttfile:\/\/user\//)
    assert.equal((await invoke('readFile', { filePath })).errno, 203)
    const image = await invoke('chooseImage', { sourceType: ['album'], sizeType: ['original'] })
    const src = image.tempFilePaths[0]
    assert.deepEqual(image.tempFiles, [{ path: src, size: png.length }])
    assert.equal((await invoke('getImageInfo', { src })).width, 64)
    const compressed = (await invoke('compressImage', { src, quality: 75 })).tempFilePath
    assert.equal((await invoke('getImageInfo', { src: compressed })).type, 'jpg')
    assert.equal(
      (await invoke('saveImageToPhotosAlbum', { filePath: src })).errMsg,
      'saveImageToPhotosAlbum:ok'
    )
    assert.deepEqual(readFileSync(dest), png)
    assert.equal((await invoke('previewImage', { urls: [src] })).errMsg, 'previewImage:ok')
    await until(
      () => shell("document.querySelector('.imgPreview img')?.naturalWidth===64"),
      'virtual image preview'
    )
    await shell("document.querySelector('.imageClose').click()")
    let release
    dialog.showOpenDialog = () =>
      new Promise((r) => {
        release = r
      })
    await page("WebViewJavascriptBridge.callHandler('filePicker',{},()=>{});void 0")
    await until(() => release, 'pending file dialog')
    await reload()
    release({ canceled: false, filePaths: [file] })
    assert.equal(
      (await invoke('readFile', { filePath: saved, encoding: 'hex' })).data,
      bytes.toString('hex')
    )
    assert.equal((await invoke('getSavedFileList')).fileList[0].filePath, saved)
    assert.equal((await invoke('getSavedFileInfo', { filePath: saved })).size, 5)
    assert.equal(
      (await invoke('removeSavedFile', { filePath: saved })).errMsg,
      'removeSavedFile:ok'
    )
    assert.equal((await invoke('access', { path: src })).errno, 203)
    assert.deepEqual(readFileSync(file), bytes)
    assert.deepEqual(readFileSync(picture), png)
    assert.equal(count, 2)
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    await verifyCatalog({ invoke, guest, shell, until, origin, profile, readClipboard, reload })
    assert.deepEqual(readFileSync(file), bytes)
    await verifyMedia({ profile, win, picture, invoke, origin, until, reload, page })
    console.log('files-verified')
  } finally {
    dialog.showOpenDialog = showOpenDialog
    dialog.showSaveDialog = showSaveDialog
  }
}

async function verifyCatalog({
  invoke,
  guest,
  shell,
  until,
  origin,
  profile,
  readClipboard,
  reload
}) {
  const click = async (selector) => {
    const node = `document.querySelector('${selector}')`
    await until(() => shell(`!!${node} && !${node}.disabled`), selector)
    await shell(node + '.click()')
  }
  const shown = (path) =>
    until(
      () =>
        shell(
          `document.querySelector('.fileRows code')?.textContent===${JSON.stringify(path)} && !document.querySelector('.fileRemove')?.disabled`
        ),
      'virtual file row'
    )
  const pick = async () => (await invoke('filePicker', { maxNum: 1 })).list[0].path
  const path = 'ttfile://user/示例报表.csv'
  const save = async () =>
    assert.equal(
      (await invoke('saveFile', { tempFilePath: await pick(), filePath: path })).savedFilePath,
      path
    )
  await save()
  const temp = await pick()
  const dock = (showDevTools) =>
    shell(`window.larto.invoke('settings:set',{showDevTools:${showDevTools}})`)
  assert.equal(await shell(`window.larto.invoke('files:inspect',${guest.id},'wrong')`), null)
  assert.equal(
    await shell(`window.larto.invoke('files:remove',${guest.id},'wrong','${path}')`),
    'changed'
  )
  await dock(true)
  await click('#tab-jsapi')
  const large = join(profile, 'large-selection.bin')
  const originalPicker = dialog.showOpenDialog
  writeFileSync(large, 'second temporary selection')
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [large] })
  try {
    const second = await pick()
    // A sparse file would fill the whole quota even before counting the two existing files.
    truncateSync(large, 200 * 1024 * 1024)
    const over = await invoke('filePicker', { maxNum: 1 })
    assert.equal(over.errno, 208)
    assert.ok(!('fileIssue' in over))
    await click('.traceRows button:first-child[data-state=failed] code[title=filePicker]')
    await click('.traceDetail[data-hint=tempQuota] .traceFileDetails')
    await shown(second)
    assert.ok(await shell("!!document.querySelector('[data-files=temporary][aria-pressed=true]')"))
    await click('.fileTools button[aria-pressed=true]')
    await shown(temp)
    await click('.virtualFiles .modal-head button')
    assert.equal((await invoke('unlink', { filePath: second })).errMsg, 'unlink:ok')
    console.log('file-recovery-verified')
  } finally {
    dialog.showOpenDialog = originalPicker
    unlinkSync(large)
  }
  await click('.traceFiles')
  await shown(path)
  const source = await shell("document.querySelector('.fileOrigin strong').dataset.engine")
  assert.equal(await shell("document.querySelector('.fileOrigin strong').textContent"), origin)
  assert.equal(
    await shell(
      `document.querySelector('.virtualFiles').textContent.includes(${JSON.stringify(profile)})`
    ),
    false
  )
  assert.deepEqual(
    await shell("Array.from(document.querySelectorAll('.fileGroups progress'),p=>[p.value,p.max])"),
    [
      [5, 209715200],
      [5, 209715200]
    ]
  )
  await click('.fileCopy')
  await until(() => readClipboard() === path, 'copy virtual path')
  await click('.fileRemove')
  await until(
    () => shell("document.activeElement?.textContent==='Cancel'"),
    'confirmation focuses cancel'
  )
  await click('.virtualFiles .modal-foot button:first-child')
  await until(
    () => shell("document.activeElement.matches('.fileRemove')"),
    'focus returns to the original row'
  )
  assert.equal((await invoke('access', { path })).errMsg, 'access:ok')
  await click('.fileRemove')
  await invoke('removeSavedFile', { filePath: path })
  await save()
  await shown(path)
  assert.equal(await shell("!!document.querySelector('.confirmRemove')"), false)
  await until(
    () => shell("document.activeElement.matches('.virtualFiles input[type=search]')"),
    'replacement requires a fresh selection'
  )
  await click('[data-files=temporary]')
  await shown(temp)
  await click('.fileRemove')
  await click('.confirmRemove')
  await until(() => shell("!!document.querySelector('.fileEmpty')"), 'temporary copy deleted')
  assert.equal((await invoke('access', { path: temp })).errno, 203)
  assert.equal((await invoke('access', { path })).errMsg, 'access:ok')
  await click('[data-files=saved]')
  await click('.fileRemove')
  await reload()
  await until(
    () => shell("!document.querySelector('.virtualFiles')"),
    'navigation closes delete confirmation'
  )
  await click('button[title="Clear Cache"]')
  await click('[name=cacheScope][value=origin]')
  await click('.catalogLink')
  await shown(path)
  await click('.fileRemove')
  await click('.confirmRemove')
  await until(() => shell("!!document.querySelector('.fileEmpty')"), 'saved copy deleted')
  assert.deepEqual((await invoke('getSavedFileList')).fileList, [])
  await click('.virtualFiles .modal-head button')
  await dock(false)
  await until(() => shell("!document.querySelector('#tab-jsapi')"), 'close files inspector')
  console.log('catalog-verified', source)
}
