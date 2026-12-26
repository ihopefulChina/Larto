import { screen as desktop } from 'electron'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

async function loopbackPort() {
  const probe = createServer()
  await new Promise((resolve, reject) =>
    probe.once('error', reject).listen(0, '127.0.0.1', resolve)
  )
  const { port } = probe.address()
  await new Promise((r) => probe.close(r))
  return port
}

async function command(url, name, args = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args }
    }),
    signal: AbortSignal.timeout(4000)
  })
  const text = await response.text()
  const reply = JSON.parse(
    text
      .split('\n')
      .find((line) => line.startsWith('data:'))
      ?.slice(5) ?? text
  )
  assert.ok(!reply.error && !reply.result.isError)
  return JSON.parse(reply.result.content[0].text)
}

// Keep the real pointer still. Route presses through the native view and
// release a rapid drag in the very same turn, before the 16 ms polling tick.
async function verifySplit({ win, shell, set, until, saved, waitZoom }) {
  const strip = () =>
    win.contentView.children.find(
      (v) => v.getBounds().width === 10 && v.webContents?.getURL().includes('col-resize')
    )
  const key = (key) =>
    shell(
      "document.querySelector('.resizer').dispatchEvent(new KeyboardEvent('keydown',{key:" +
        JSON.stringify(key) +
        ',bubbles:true}))'
    )
  const settled = (width, desired, active = false) =>
    until(
      async () =>
        saved().simulatorColumnWidth === desired &&
        (await shell(
          "document.querySelector('.resizer')?.ariaValueNow === '" +
            width +
            "' && document.body.classList.contains('ide-resizing') === " +
            active
        )),
      'simulator column ' + width + ' saved ' + desired + ' active ' + active
    )
  await until(() => strip()?.getBounds().x === 650, 'native divider at constrained width')
  const wc = strip().webContents
  const down = (button = 'left', clickCount = 1) =>
    wc.emit('input-event', {}, { type: 'mouseDown', button, clickCount })
  const up = (button = 'left') => wc.emit('input-event', {}, { type: 'mouseUp', button })
  const original = desktop.getCursorScreenPoint
  let x = 520
  desktop.getCursorScreenPoint = () => ({ x, y: 220 })
  try {
    down()
    up()
    assert.equal(saved().simulatorColumnWidth, null)
    await key('ArrowRight')
    await key('End')
    await settled(650, null)
    // 1024 minus the inspector (300) and sash (10) leaves 714 for the tablet.
    win.setContentSize(1024, 660)
    await waitZoom(52)
    await settled(714, null)
    await until(() => strip()?.getBounds().x === 714, 'expanded native divider')
    down()
    x -= 80
    up()
    await settled(634, 634)
    await waitZoom(46)
    assert.equal(
      await wc.executeJavaScript('document.body.title'),
      await shell("document.querySelector('.resizer').title")
    )
    down()
    x += 20
    await settled(654, 634, true)
    let cancelled = false
    wc.emit(
      'before-input-event',
      {
        preventDefault: () => {
          cancelled = true
        }
      },
      { type: 'keyDown', key: 'Escape' }
    )
    assert.ok(cancelled)
    up()
    await settled(634, 634)
    await until(() => strip()?.getBounds().x === 634, 'native divider after Escape')
    for (const button of ['right', 'middle']) {
      down(button, 2)
      up(button)
      assert.equal(saved().simulatorColumnWidth, 634)
    }
    down()
    x -= 40
    up('right')
    await settled(594, 634, true)
    await set({ showDevTools: false })
    await until(
      () => !strip() && shell("!document.body.classList.contains('ide-resizing')"),
      'cancel drag on hide'
    )
    await set({ showDevTools: true })
    await settled(634, 634)
    await until(() => strip()?.getBounds().x === 634, 'restored native divider')
    down('left', 2)
    up()
    await settled(714, null)
    await key('Home')
    await settled(410, 410)
    await shell(
      "document.querySelector('.resizer').dispatchEvent(new MouseEvent('dblclick',{button:0,bubbles:true}))"
    )
    await settled(714, null)
    await key('Home')
    await settled(410, 410)
    await key('End')
    await settled(714, 714)
    win.setContentSize(960, 640)
    await settled(650, 714)
    await until(() => strip()?.getBounds().x === 650, 'clamped saved divider')
    // Press Enter at the input boundary, before React can paint a new frame.
    // A held divider must ignore it, and the first key after release must work.
    await shell(`(() => {
      const keys = window.splitEnter = []
      const off = window.larto.on('split:changed', ({dragging}) => {
        if (!dragging) off()
        const event = new KeyboardEvent('keydown', {key:'Enter',bubbles:true,cancelable:true})
        document.querySelector('.resizer').dispatchEvent(event)
        keys.push([dragging,event.defaultPrevented])
      })
    })()`)
    down()
    await until(() => shell('window.splitEnter.length === 1'), 'native divider pressed')
    assert.deepEqual(await shell('window.splitEnter'), [[true, false]])
    await settled(650, 714, true)
    up()
    assert.equal(saved().simulatorColumnWidth, 714)
    await until(() => shell('window.splitEnter.length === 2'), 'native divider released')
    assert.deepEqual(await shell('window.splitEnter.splice(0)'), [
      [true, false],
      [false, true]
    ])
    await shell('delete window.splitEnter')
    await settled(650, null)
    await waitZoom(47)
    console.log('split-resize-verified')
  } finally {
    desktop.getCursorScreenPoint = original
  }
}

// Starts and ends in the existing 38% one-shot fit. Use the real isolated
// listener to check the displayed zoom, including equal-value manual commands.
export async function verifyAutoFit({ win, guest, shell, page, click, set, until, profile }) {
  const settings = () => shell("window.larto.invoke('settings:get')")
  const saved = () => JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8'))
  const initial = await settings()
  assert.equal(initial.zoom, 38)
  assert.equal(initial.autoFit, false)
  const startSize = win.getContentSize()
  const loaded = []
  const reload = () => loaded.push(true)
  guest.on('did-start-navigation', reload)
  const port = await loopbackPort()
  const url = 'http://127.0.0.1:' + port + '/mcp'
  const toggle = async () => {
    await click('.zoomMenu > button')
    await click('.autoFitOption')
  }
  const waitZoom = async (zoom, automatic = true) => {
    await until(
      () =>
        shell(`(()=>{
      const b=document.querySelector('.zoomMenu > button')
      const c=document.querySelector('.simulatorContent')
      return b.textContent.trim()==='${zoom}%' && !!b.dataset.auto===${automatic} &&
        c.scrollWidth===c.clientWidth && c.scrollHeight===c.clientHeight
    })()`),
      'automatic fit ' + zoom
    )
    await until(
      async () => (await command(url, 'get_state')).zoom === zoom,
      'MCP reports visual scale ' + zoom
    )
  }
  const screen = () => page('[screen.width,screen.height,innerWidth,innerHeight,devicePixelRatio]')
  try {
    await set({ mcp: { enabled: true, port } })
    await until(
      () => shell(`window.larto.invoke('mcp:getStatus').then(s=>s.running && s.url==='${url}')`),
      'isolated auto fit listener'
    )
    await toggle()
    await waitZoom(38)
    assert.deepEqual(await screen(), [1024, 1366, 1024, 1302, 2])
    win.setContentSize(1024, 640)
    await click('.rotateDevice')
    await waitZoom(30)
    assert.deepEqual(await screen(), [1366, 1024, 1366, 960, 2])
    await shell(
      "document.querySelector('.resizer').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true}))"
    )
    await waitZoom(33)
    // The same landscape display fits 51% at 530 px high and 52% at 550 px.
    await set({ simulatorColumnWidth: 714 })
    await waitZoom(51)
    win.setContentSize(1024, 660)
    await waitZoom(52)
    await set({ simulatorColumnWidth: null })
    await waitZoom(52)
    win.setContentSize(960, 640)
    await waitZoom(47)
    await verifySplit({ win, shell, set, until, saved, waitZoom })
    win.setContentSize(1024, 660)
    await waitZoom(52)
    await set({ simulatorColumnWidth: 410 })
    await waitZoom(30)
    assert.deepEqual(await screen(), [1366, 1024, 1366, 960, 2])
    await click('.rotateDevice')
    await waitZoom(40)
    win.setContentSize(1024, 640)
    await waitZoom(38)
    assert.deepEqual(win.getContentSize(), [1024, 640])
    assert.deepEqual(await screen(), [1024, 1366, 1024, 1302, 2])
    assert.deepEqual([saved().zoom, saved().autoFit], [50, true])
    await click('.zoomMenu > button')
    assert.equal(await shell("document.querySelectorAll('.zoomMenu .checked').length"), 1)
    await click('.zoomMenu [role=menuitem]')
    await waitZoom(38, false)
    assert.deepEqual([saved().zoom, saved().autoFit], [50, false])
    await click('.quickTrigger')
    await click('#quick-autoFit')
    await waitZoom(38)
    assert.deepEqual(await command(url, 'set_zoom', { zoom: 75 }), { ok: true, zoom: 75 })
    await until(
      () =>
        shell(
          "!document.querySelector('.zoomMenu [data-auto]') && document.querySelector('.zoomMenu > button').textContent.trim()==='75%'"
        ),
      'MCP exits continuous mode'
    )
    assert.deepEqual([saved().zoom, saved().autoFit], [75, false])
    // Allow completion of the host's existing manual zoom animation.
    await sleep(450)
    win.setContentSize(...startSize)
    await click('.zoomMenu > button')
    await click('.zoomMenu [role=menuitem]')
    await waitZoom(38, false)
    assert.deepEqual(loaded, [])
    console.log('auto-fit-verified')
  } finally {
    guest.off('did-start-navigation', reload)
    await set({ mcp: initial.mcp })
    await until(
      () => shell("window.larto.invoke('mcp:getStatus').then(s=>!s.running)"),
      'stop auto fit listener'
    )
  }
}
