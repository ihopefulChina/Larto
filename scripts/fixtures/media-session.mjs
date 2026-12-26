import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, dialog } from 'electron'

// A self-generated solid teal frame, no sound or private data. Recreate with
// ffmpeg -f lavfi -i color=c=teal:size=32x24:rate=12:duration=2 -c:v libx264
// -pix_fmt yuv420p -bsf:v filter_units=remove_types=6 -movflags +faststart
// -fflags +bitexact -flags:v +bitexact two-seconds.mp4
const sample = readFileSync(new URL('./two-seconds.mp4', import.meta.url))

export async function verifyMedia({ profile, win, picture, invoke, origin, until, reload, page }) {
  const clip = join(profile, 'selection.MP4')
  const dest = join(profile, 'export.mp4')
  let paths = [clip],
    output = dest,
    opens = 0,
    saves = 0
  writeFileSync(clip, sample)
  dialog.showOpenDialog = async (parent, options) => {
    opens++
    assert.equal(parent, win)
    assert.ok(options.message.includes(origin))
    assert.ok(options.filters[0].extensions.includes('mp4'))
    assert.equal(options.properties.includes('multiSelections'), paths.length > 1)
    return { canceled: !paths.length, filePaths: paths }
  }
  dialog.showSaveDialog = async (parent, options) => {
    saves++
    assert.equal(parent, win)
    assert.ok(options.message.includes(origin))
    assert.deepEqual(options.filters[0].extensions, ['mp4'])
    return { canceled: !output, filePath: output }
  }
  await invoke('$syncMockList', {
    mockList: [
      { apiName: 'chooseVideo', response: { status: 'fail', data: [{ json: { errorCode: 987 } }] } }
    ]
  })
  assert.equal((await invoke('chooseVideo')).errorCode, 987)
  await invoke('$syncMockList', { mockList: [] })
  assert.equal((await invoke('chooseMedia', { sourceType: ['camera'] })).errno, 103)
  assert.equal(opens, 0)
  paths = []
  assert.equal((await invoke('chooseVideo')).errno, 1301001)
  paths = [clip]
  assert.equal((await invoke('chooseVideo', { maxDuration: 1 })).errno, 1301004)
  const legacy = await invoke('chooseVideo', { maxDuration: 2, compressed: false })
  const { tempFilePath } = legacy
  assert.match(tempFilePath, /^ttfile:\/\/temp\/[a-f0-9-]+\.mp4$/)
  assert.deepEqual(legacy, {
    errMsg: 'chooseVideo:ok',
    tempFilePath,
    size: sample.length,
    width: 32,
    height: 24,
    duration: 2
  })
  paths = [picture, clip]
  const { tempFiles } = await invoke('chooseMedia', {
    sourceType: ['album'],
    count: 2,
    sizeType: ['original']
  })
  const [image, video] = tempFiles
  assert.deepEqual(image, {
    type: 'image',
    tempFilePath: image.tempFilePath,
    size: readFileSync(picture).length
  })
  assert.deepEqual(video, {
    type: 'video',
    tempFilePath: video.tempFilePath,
    size: sample.length,
    width: 32,
    height: 24,
    duration: 2
  })
  writeFileSync(clip, sample.subarray(0, 28))
  paths = [clip]
  assert.equal((await invoke('chooseMedia', { count: 1 })).errno, 1301011)
  assert.equal((await invoke('getFileInfo', { filePath: video.tempFilePath })).size, sample.length)
  const [first, second] = await Promise.all([
    invoke('getVideoInfo', { src: tempFilePath }),
    invoke('getVideoInfo', { src: video.tempFilePath })
  ])
  assert.deepEqual(first, { ...second, path: tempFilePath })
  assert.deepEqual(second, {
    errMsg: 'getVideoInfo:ok',
    path: video.tempFilePath,
    type: 'video/mp4',
    size: sample.length / 1024,
    width: 32,
    height: 24,
    duration: 2
  })
  assert.equal(
    (
      await invoke('readFile', {
        filePath: video.tempFilePath,
        position: 4,
        length: 4,
        encoding: 'hex'
      })
    ).data,
    '66747970'
  )
  const save = (filePath) => invoke('saveVideoToPhotosAlbum', { filePath })
  assert.equal((await save(image.tempFilePath)).errno, 1301011)
  assert.equal((await save('https://example.invalid/sample.mp4')).errno, 213)
  assert.equal(saves, 0)
  output = ''
  assert.equal((await save(tempFilePath)).errno, 1301001)
  output = dest + '.html'
  assert.equal((await save(tempFilePath)).errno, 1301012)
  assert(!existsSync(output))
  output = dest
  const saved = (await invoke('saveFile', { tempFilePath })).savedFilePath
  await reload()
  assert.equal((await save(video.tempFilePath)).errno, 203)
  assert.equal((await invoke('getVideoInfo', { src: saved })).duration, 2)
  assert.equal((await save(saved)).errMsg, 'saveVideoToPhotosAlbum:ok')
  assert.deepEqual(readFileSync(dest), sample)
  assert.equal((await invoke('removeSavedFile', { filePath: saved })).errMsg, 'removeSavedFile:ok')
  // Padding inside a valid free box makes this file exceed the transcode
  // budget. Exercise cancellation and verify no pending result can reach a new page.
  const padding = Buffer.alloc(65536)
  padding.writeUInt32BE(padding.length)
  padding.write('free', 4)
  writeFileSync(clip, Buffer.concat([sample, padding]))
  const converting = () =>
    BrowserWindow.getAllWindows().find(
      (w) => w !== win && w.isVisible() && w.webContents.getURL().startsWith('native-resource:')
    )
  await page(
    "window.clipResult=null;WebViewJavascriptBridge.callHandler('chooseVideo',{compressed:true},r=>{window.clipResult=r});void 0"
  )
  const progress = await until(converting, 'isolated video conversion')
  assert.deepEqual(
    await progress.webContents.executeJavaScript(
      '[typeof require,typeof larto,typeof WebViewJavascriptBridge]'
    ),
    ['undefined', 'undefined', 'undefined']
  )
  await progress.webContents.executeJavaScript("document.querySelector('button').click()")
  assert.equal(await until(() => page('window.clipResult?.errno'), 'video cancellation'), 1301001)
  const compressed = await invoke('chooseVideo', { compressed: true })
  assert.equal(compressed.errMsg, 'chooseVideo:ok')
  assert.ok(compressed.size > 0 && compressed.size < sample.length + padding.length)
  assert.equal(compressed.width, 32)
  assert.equal(compressed.height, 24)
  assert.ok(Math.abs(compressed.duration - 2) <= 0.5)
  const metadata = await invoke('getVideoInfo', { src: compressed.tempFilePath })
  assert.equal(metadata.duration, compressed.duration)
  assert.equal(metadata.size * 1024, compressed.size)
  // Corrupt only the encoder output. The original selection must survive.
  await page(
    "window.clipResult=null;WebViewJavascriptBridge.callHandler('chooseVideo',{compressed:true},r=>{window.clipResult=r});void 0"
  )
  const faulty = await until(converting, 'encoder output validation')
  await faulty.webContents.executeJavaScript(`
    const createURL = URL.createObjectURL.bind(URL)
    URL.createObjectURL = () => createURL(new Blob(['bad'], { type: 'video/mp4' }))
    void 0
  `)
  const original = await until(() => page('window.clipResult'), 'keep original video')
  assert.equal(original.errMsg, 'chooseVideo:ok')
  assert.equal(original.size, sample.length + padding.length)
  assert.equal((await save(original.tempFilePath)).errMsg, 'saveVideoToPhotosAlbum:ok')
  assert.deepEqual(readFileSync(dest), readFileSync(clip))
  await page("WebViewJavascriptBridge.callHandler('chooseVideo',{compressed:true},()=>{});void 0")
  const pending = await until(converting, 'video conversion before reload')
  await reload()
  await until(() => pending.isDestroyed(), 'decoder released on navigation')
  assert.equal((await invoke('getFileInfo', { filePath: saved })).errno, 203)
  console.log('media-verified')
}
