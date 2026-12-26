import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { clipboard, dialog, nativeImage } from 'electron'

export async function verifyCapture({ win, guest, shell, page, until, profile, dismiss }) {
  const click = (selector) => shell(`document.querySelector('${selector}').click()`)
  const ready = () =>
    until(
      () => shell("document.querySelector('.captureInfo [data-engine]')?.dataset.engine"),
      'screenshot bytes'
    )
  const write = clipboard.write
  const save = dialog.showSaveDialog
  const copies = []
  const filePath = join(profile, 'snapshot.png')
  const invalid = filePath + '.txt'
  const stale = join(profile, 'stale.png')
  const checkPng = (bytes, colors) => {
    const image = nativeImage.createFromBuffer(bytes)
    const { width, height } = image.getSize()
    assert.equal(bytes.readUInt32BE(16), width)
    assert.equal(bytes.readUInt32BE(20), height)
    const pixels = image.toBitmap()
    for (const [i, channel] of colors.entries()) {
      for (const x of [0.05, 0.5, 0.95]) {
        const offset =
          (Math.floor((height * (i + 0.5)) / colors.length) * width + Math.floor(x * width)) * 4
        const rgb = [pixels[offset + 2], pixels[offset + 1], pixels[offset]]
        assert.ok(
          rgb[channel] > 200 && rgb.every((v, c) => c === channel || v < 52),
          'unexpected stripe ' + i + ' at ' + x + ' ' + rgb
        )
      }
    }
    return [width, height]
  }
  // Use real Electron ClipboardItem payloads. Never touch the user's clipboard.
  clipboard.write = async ([item]) => {
    assert.deepEqual(item.types, ['image/png'])
    copies.push(Buffer.from(await (await item.getType('image/png')).arrayBuffer()))
  }
  try {
    const [w, h] = await page(`(async()=>{
      const h=innerHeight
      document.body.style='padding:0;margin:0'
      document.body.replaceChildren(...['red','lime','blue'].map(color=>{
        const row=document.createElement('div')
        row.style.height=h+'px'
        row.style.background=color
        return row
      }))
      scrollTo(0,h)
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))
      return [innerWidth,innerHeight]
    })()`)
    const state = () =>
      page('[innerWidth,innerHeight,scrollY,devicePixelRatio,navigator.onLine,document.hidden]')
    const before = await state()
    assert.equal(before[2], h)
    assert.equal(await page('typeof window.larto'), 'undefined')
    await until(() => shell("!document.querySelector('.capturePage').disabled"), 'capture enabled')
    await click('.capturePage')
    const engine = await ready()
    const copy = async () => {
      const i = copies.length
      await click('.captureCopy')
      await until(() => copies.length > i, 'image clipboard')
      await until(() => shell("!document.querySelector('.captureSave').disabled"), 'copy finished')
      return copies[i]
    }
    const visible = await copy()
    const [vw, vh] = checkPng(visible, [1, 1, 1])
    assert.ok(Math.abs(vw / vh - w / h) < 0.01)
    await click('[data-mode=full]')
    assert.equal(await ready(), engine)
    const full = await copy()
    const [width, height] = checkPng(full, [0, 1, 2])
    assert.ok([1, 2].includes(width / w))
    assert.equal(height, h * 3 * (width / w))
    assert.deepEqual(await state(), before)
    assert.ok(guest.debugger.isAttached())
    await click('.captureFit')
    await until(
      () => shell("document.querySelector('.captureCanvas').dataset.fit==='true'"),
      'fit long page'
    )
    let calls = 0
    dialog.showSaveDialog = async (parent, opts) => {
      assert.equal(parent, win)
      assert.match(opts.defaultPath, /^Larto-[0-9TZ-]+\.png$/)
      assert.deepEqual(opts.filters[0].extensions, ['png'])
      calls++
      if (calls === 1) return { canceled: true, filePath }
      return { canceled: false, filePath: calls === 2 ? invalid : filePath }
    }
    const saveOnce = async (count) => {
      await click('.captureSave')
      await until(
        () => calls === count && shell("!document.querySelector('.captureSave').disabled"),
        'save ' + count
      )
    }
    await saveOnce(1)
    assert.ok(!existsSync(filePath))
    await saveOnce(2)
    assert.ok(!existsSync(invalid))
    await saveOnce(3)
    assert.deepEqual(readFileSync(filePath), full)
    await page("document.body.style.height='20000px'")
    await click('.captureAgain')
    await until(
      () =>
        shell(
          "!!document.querySelector('.captureCanvas[aria-busy=false] span') && document.querySelector('.captureCopy').disabled && document.querySelector('.captureSave').disabled"
        ),
      'long page limit'
    )
    await dismiss()
    await until(() => shell("!document.querySelector('.pageCapture')"), 'escape screenshot')
    // Pin a known handle so we can await the exact save IPC past unmount.
    await shell(
      "window.originalUUID=crypto.randomUUID;crypto.randomUUID=()=> 'stale-export';void 0"
    )
    win.webContents.send('shell:command', { type: 'capture' })
    await ready()
    await shell('crypto.randomUUID=window.originalUUID;delete window.originalUUID')
    let finish
    dialog.showSaveDialog = () =>
      new Promise((resolve) => {
        finish = resolve
      })
    const exporting = shell("window.larto.invoke('capture:save','stale-export')")
    await until(() => !!finish, 'pending export')
    const loaded = new Promise((resolve) => guest.once('did-finish-load', resolve))
    guest.reload()
    await loaded
    await until(() => shell("!document.querySelector('.pageCapture')"), 'discard after navigation')
    finish({ canceled: false, filePath: stale })
    assert.equal(await exporting, 'cancelled')
    assert.equal(await shell("window.larto.invoke('capture:copy','stale-export')"), false)
    await until(() => shell("!document.querySelector('.capturePage').disabled"), 'next document')
    assert.ok(!existsSync(stale))
    console.log('capture-verified', engine)
  } finally {
    dialog.showSaveDialog = save
    clipboard.write = write
  }
}
