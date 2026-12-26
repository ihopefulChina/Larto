/** Real guest + shell. The only intercepted OS operation is choosing a test destination. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { dialog } from 'electron'

const png = readFileSync(new URL('../../resources/icon-64.png', import.meta.url))
const requests = []
let destination
let retried = false
let aborted = 0

export function serveImage(req, res) {
  const path = req.url.split('?')[0]
  const key = req.headers['csrf-token']
  requests.push({
    path,
    key,
    cookie: req.headers.cookie,
    referrer: req.headers.referer,
    method: req.method
  })
  if (path === '/image/redirect' || path === '/image/cdn') {
    res.writeHead(302, {
      location: destination + (path === '/image/cdn' ? '/image/final' : '/image/unexpected')
    })
    return res.end()
  }
  if (path === '/image/cors') {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'csrf-token')
  }
  if (req.method === 'OPTIONS') return res.end()
  if (key === 'wait') {
    res.once('close', () => aborted++)
    return
  }
  if (path === '/image/retry' && !retried) {
    retried = true
    res.writeHead(503)
    return res.end()
  }
  res.writeHead(200, {
    'Content-Type': 'image/png',
    'Cache-Control': 'no-store',
    'Set-Cookie': 'returned=unexpected; SameSite=Lax'
  })
  res.end(path === '/image/corrupt' ? png.subarray(0, 12) : png)
}

export async function verifyImages({ win, page, shell, until, profile, pc }) {
  const showDialog = dialog.showSaveDialog
  const cross = createServer(serveImage).listen(0, '127.0.0.1')
  await new Promise((r) => cross.once('listening', r))
  destination = 'http://127.0.0.1:' + cross.address().port
  const headers = { 'csrf-token': 'image-test-only' }
  const urls = ['/image/one', '/image/two?private=test']
  let imageCalls = 0
  await page('window.imageReplies=[]')
  const preview = async (args) => {
    imageCalls++
    assert.equal(
      await page(`new Promise(resolve=>WebViewJavascriptBridge.callHandler('previewImage',${JSON.stringify(args)},v=>{
        window.imageReplies.push(v.errMsg)
        resolve(v.errMsg)
      }))`),
      'previewImage:ok'
    )
  }
  const click = (selector) => shell(`document.querySelector('${selector}').click()`)
  const key = (code) =>
    shell(
      `document.querySelector('.imgPreview').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'${code}'}))`
    )
  const loaded = () =>
    until(() => shell("document.querySelector('.imgPreview img')?.naturalWidth>0"), 'decoded image')
  const failed = () => until(() => shell("!!document.querySelector('.imageError')"), 'failed image')
  const close = async () => {
    await key('Escape')
    await until(() => shell("!document.querySelector('.imgPreview')"), 'closed image')
    assert.deepEqual(await page('window.imageReplies'), Array(imageCalls).fill('previewImage:ok'))
  }
  const context = () =>
    shell(
      "document.querySelector('.imageStage').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}))"
    )
  const saveVisible = () => shell("!!document.querySelector('.imageSave')")
  const hold = async (overSave) => {
    // A short display may scroll the bottom of a 100% phone out of view.
    const pos = await until(
      () =>
        shell(`(()=>{
      const viewer = document.querySelector('.imgPreview')
      viewer.scrollIntoView({block:'end',behavior:'instant'})
      const b=viewer.getBoundingClientRect()
      const x=Math.round(b.left+b.width/2)
      const y=Math.round(${overSave} ? b.bottom-80*b.height/viewer.offsetHeight : b.top+b.height/2)
      return document.elementFromPoint(x,y)?.closest('.imageStage') ? {x,y} : null
    })()`),
      'visible image stage'
    )
    const mouse = (type) =>
      win.webContents.sendInputEvent({ type, ...pos, button: 'left', clickCount: 1 })
    mouse('mouseDown')
    try {
      await until(saveVisible, 'long press opens menu')
      if (overSave)
        await until(
          () => shell(`document.elementFromPoint(${pos.x},${pos.y})?.matches('.imageSave')`),
          'release over save'
        )
    } finally {
      mouse('mouseUp')
    }
    await sleep(70)
    assert.ok(await saveVisible())
  }
  try {
    await page("document.cookie='image_user=private; SameSite=Lax; Path=/'")
    assert.equal(await page("document.cookie.includes('image_user=')"), true)
    const output = join(profile, pc ? 'pc.png' : 'mobile.png')
    let chosen
    let accept = false
    dialog.showSaveDialog = async (_parent, opts) => {
      chosen = opts.defaultPath
      return { filePath: output, canceled: !accept }
    }
    await preview({ urls, current: urls[1], header: headers })
    await loaded()
    const engine = await shell("document.querySelector('.imgPreview').dataset.source")
    assert.equal(
      await shell("document.querySelector('.imgPreview header span').textContent"),
      '2 / 2'
    )
    assert.deepEqual(requests.at(-1), {
      path: '/image/two',
      key: 'image-test-only',
      method: 'GET',
      cookie: undefined,
      referrer: undefined
    })
    if (!pc) {
      await hold(false)
      await key('Escape')
      await until(async () => !(await saveVisible()), 'dismiss first save sheet')
      await hold(true)
      assert.equal(chosen, undefined)
    }
    await until(saveVisible, 'save visible')
    await click('.imageSave')
    await until(() => chosen, 'native dialog')
    assert.equal(chosen, 'image.png')
    assert.ok(!existsSync(output))
    if (!pc) await context()
    await until(() => shell("!!document.querySelector('.imageSave:enabled')"), 'save enabled')
    accept = true
    await click('.imageSave')
    await until(() => existsSync(output) && readFileSync(output).equals(png), 'exact saved bytes')
    assert.equal(requests.filter((r) => r.path === '/image/two').length, pc ? 1 : 2)
    await key('ArrowRight')
    await until(
      () => shell("document.querySelector('.imgPreview header span').textContent==='1 / 2'"),
      'next image'
    )
    await loaded()
    assert.equal(requests.at(-1).path, '/image/one')
    assert.equal(requests.at(-1).key, 'image-test-only')
    await close()
    await preview({ urls: [destination + '/image/anonymous'], shouldShowSaveOption: false })
    await loaded()
    await context()
    await key('ContextMenu')
    assert.equal(await saveVisible(), false)
    assert.equal(requests.at(-1).cookie, undefined)
    assert.equal(await page("document.cookie.includes('returned=')"), false)
    await close()
    if (pc) return

    // Deliberately CORS-enabled and denied cross-origin requests.
    await preview({ urls: [destination + '/image/cors'], header: headers })
    await loaded()
    assert.ok(requests.some((r) => r.path === '/image/cors' && r.method === 'OPTIONS'))
    assert.equal(requests.at(-1).key, 'image-test-only')
    await close()
    await preview({ urls: [destination + '/image/denied'], header: headers })
    await failed()
    assert.ok(!requests.some((r) => r.path === '/image/denied' && r.key))
    await close()
    await preview({ urls: ['/image/redirect'], header: headers })
    await failed()
    assert.ok(!requests.some((r) => r.path === '/image/unexpected'))
    await close()
    await preview({ urls: ['/image/cdn'] })
    await loaded()
    assert.equal(requests.at(-1).path, '/image/final')
    assert.equal(requests.at(-1).cookie, undefined)
    assert.equal(requests.at(-1).key, undefined)
    await close()
    await preview({ urls: ['/image/retry'] })
    await failed()
    await click('.imageError button')
    await loaded()
    await close()
    await preview({ urls: ['/image/corrupt'] })
    await failed()
    await context()
    assert.equal(await saveVisible(), false)
    await close()
    const blob = await page(
      `URL.createObjectURL(new Blob([Uint8Array.from(atob('${png.toString('base64')}'),c=>c.charCodeAt(0))],{type:'image/png'}))`
    )
    await preview({ urls: [blob] })
    await loaded()
    await close()
    await page(`URL.revokeObjectURL(${JSON.stringify(blob)})`)
    await preview({ urls: ['/image/shared'], header: { 'csrf-token': 'wait' } })
    await until(() => requests.at(-1)?.key === 'wait', 'first pending image')
    await preview({ urls: ['/image/shared'], header: headers })
    await loaded()
    await until(() => aborted === 1, 'replaced image cancelled')
    assert.equal(requests.at(-1).key, 'image-test-only')
    await close()
    await preview({ urls: ['/image/pending'], header: { 'csrf-token': 'wait' } })
    await until(() => requests.at(-1)?.key === 'wait', 'pending before navigation')
    assert.deepEqual(await page('window.imageReplies'), Array(imageCalls).fill('previewImage:ok'))
    await page('setTimeout(()=>location.reload(),0);void 0')
    await until(() => aborted === 2, 'navigation abort')
    await until(() => shell("!document.querySelector('.imgPreview')"), 'old preview gone')
    await until(() => page("typeof network==='function'"), 'fresh image test document')
    console.log('images-verified', engine)
  } finally {
    dialog.showSaveDialog = showDialog
    cross.closeAllConnections()
    cross.close()
  }
}
