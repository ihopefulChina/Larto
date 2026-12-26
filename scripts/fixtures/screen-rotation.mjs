import assert from 'node:assert/strict'

// The URL, mock management and JSAPI calls all use the normal guest bridge.
// Inspect Chromium, both system info APIs and the shell independently.
export async function verifyScreenRotation({ win, guest, page, shell, until, intercept }) {
  const original = guest.getURL()
  const contentSize = win.getContentSize()
  const locationFor = (value) => {
    const url = new URL('/screen', original)
    if (value)
      url.searchParams.set('lk_meta', JSON.stringify({ 'page-meta': { orientation: value } }))
    return url.href
  }
  const update = async (value) => {
    const metas = value ? [{ name: 'orientation', content: value }] : []
    return page(`callBridge('updateMeta',${JSON.stringify({ metas })})`)
  }
  const rotate = () => shell("document.querySelector('.rotateDevice').click()")
  const check = async (landscape, locked, angle = landscape ? 90 : 0) => {
    const [w, h, v, top, side] = landscape ? [844, 390, 346, 0, 47] : [390, 844, 753, 47, 0]
    const type =
      angle === 270 ? 'landscape-secondary' : landscape ? 'landscape-primary' : 'portrait-primary'
    await until(
      async () =>
        (await page(
          `innerWidth===${w} && innerHeight===${v} && screen.orientation.type==='${type}'`
        )) &&
        (await shell(`(()=>{
        const b=document.querySelector('.rotateDevice')
        const g=document.querySelector('.gadget')
        const frame=document.querySelector('webview')
        return b.dataset.landscape==='${landscape}' && b.getAttribute('aria-disabled')==='${locked}' &&
          !!g.querySelector('.sideNotch.reverse')===${angle === 270} &&
          g.clientWidth===${w} && g.clientHeight===${h} &&
          frame.clientWidth===${w} && frame.clientHeight===${v}
      })()`)),
      'iPhone dimensions and ' + type + ' lock=' + locked
    )
    const [metrics, modern, legacy] = await page(`(async()=>{
      const probe=document.createElement('div')
      probe.style.padding='env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)'
      document.body.append(probe)
      const css=getComputedStyle(probe)
      const metrics=[screen.width,screen.height,devicePixelRatio,
        screen.orientation.angle,matchMedia('(orientation:landscape)').matches,
        css.paddingRight,css.paddingBottom,css.paddingLeft]
      probe.remove()
      const read=name=>new Promise(resolve=>WebViewJavascriptBridge.callHandler(name,{},resolve))
      return [metrics,await read('getSystemInfo'),await read('device.base.getSystemInfo')]
    })()`)
    assert.deepEqual(metrics, [w, h, 3, angle, landscape, side + 'px', '20px', side + 'px'])
    const panel = await shell("window.larto.invoke('devices:systemInfo')")
    for (const data of [modern, legacy, panel]) {
      assert.deepEqual(
        [
          data.screenWidth,
          data.screenHeight,
          data.windowWidth,
          data.windowHeight,
          data.statusBarHeight
        ],
        [w, h, w, v, top]
      )
      assert.deepEqual(data.safeArea, {
        top,
        left: side,
        right: w - side,
        width: w - side * 2,
        bottom: h - 20,
        height: h - 20 - top
      })
    }
    assert.deepEqual(win.getContentSize(), contentSize)
  }

  // Metrics can succeed before the insets command fails. Reject one
  // write, allow the rollback and verify that the same request can retry.
  const failInsets = async (call) => {
    const dbg = guest.debugger
    const send = dbg.sendCommand
    let failed = false
    try {
      dbg.sendCommand = function (name, ...args) {
        if (!failed && name === 'Emulation.setSafeAreaInsetsOverride') {
          failed = true
          return Promise.reject(new Error('insets failed'))
        }
        return send.call(this, name, ...args)
      }
      assert.match(await call(), /:fail/)
      assert.equal(failed, true)
    } finally {
      dbg.sendCommand = send
    }
  }
  await guest.loadURL(locationFor('landscape'))
  await check(true, true)
  assert.deepEqual(await page('firstScreen'), [844, 390, 844, 346, 'landscape-primary'])
  await rotate()
  await check(true, true)
  assert.equal(await update('portrait'), 'updateMeta:ok')
  await check(false, true)
  await failInsets(() => update(null))
  await check(false, true)
  assert.equal(await update(null), 'updateMeta:ok')
  await check(true, true)
  await guest.loadURL(locationFor())
  await check(false, false)
  await update('landscape')
  await check(true, true)
  assert.equal(
    await page(`(()=>{
    const pending = callBridge('updateMeta',{metas:[]})
    history.replaceState({},'', '#same-turn')
    return pending
  })()`),
    'updateMeta:ok'
  )
  await check(false, false)
  const mark = await page(
    `window.mark=performance.timeOrigin;window.resizes=0;window.addEventListener('resize',()=>resizes++);mark`
  )
  await rotate()
  await check(true, false)
  const lock = 'device.screen.lockViewOrientation'
  const unlock = 'device.screen.unlockViewOrientation'
  // Read inside the callback, before waiting for any shell repaint.
  const sdk = async (params, angle) => {
    const name = params === null ? unlock : lock
    const result = await page(`new Promise(resolve => WebViewJavascriptBridge.callHandler(
      ${JSON.stringify(name)}, ${JSON.stringify(params ?? {})},
      data => resolve([data.errMsg, innerWidth, innerHeight, screen.orientation.angle])))`)
    assert.deepEqual(result, [name + ':ok', angle ? 844 : 390, angle ? 346 : 753, angle])
  }
  await sdk({ toHorizontal: false }, 0)
  await check(false, true)
  await sdk(null, 90)
  await check(true, false)
  await sdk({ toHorizontal: true, clockwise: false }, 270)
  await check(true, true, 270)
  await rotate()
  await page("history.replaceState({},'', '#direction')")
  await update('portrait')
  await check(true, true, 270)
  assert.equal(
    await page(
      `new Promise(r=>WebViewJavascriptBridge.callHandler('${lock}',{toHorizontal:'true'},x=>r(x.errorCode)))`
    ),
    104
  )
  await check(true, true, 270)
  await sdk({ toHorizontal: true }, 90)
  await check(true, true)
  await failInsets(() => page("callBridge('device.screen.unlockViewOrientation',{})"))
  await check(true, true)
  await sdk(null, 0)
  await check(false, true)
  for (const status of ['success', 'fail']) {
    await page(
      `callBridge('$syncMockList',{mockList:[{apiName:'${lock}',response:{status:'${status}',data:[{json:{}}]}}]})`
    )
    const reply = await page(`callBridge('${lock}',{toHorizontal:true})`)
    assert.ok(reply.startsWith(lock + (status === 'success' ? ':ok' : ':fail')))
    await check(false, true)
  }
  await page("callBridge('$syncMockList',{mockList:[]})")
  await update('default')
  await check(false, true)
  await update(null)
  await check(true, false)
  await page(`history.replaceState({},'',${JSON.stringify(locationFor('portrait'))})`)
  await check(false, true)
  await page(`history.replaceState({},'',${JSON.stringify(locationFor())})`)
  await check(true, false)
  await page(
    `callBridge('$syncMockList',{mockList:[{apiName:'updateMeta',response:{status:'fail',data:[{json:{errorCode:123}}]}}]})`
  )
  assert.match(await update('portrait'), /^updateMeta:fail/)
  await check(true, false)
  await page(`callBridge('$syncMockList',{mockList:[]})`)
  // The first and third rotations have the same dimensions. Wait for all
  // three commits before comparing the browser and shell snapshots.
  await shell(`{
    window.rotationAngles=[]
    const off=window.larto.on('guest:display',({angle})=>{
      window.rotationAngles.push(angle)
      if (window.rotationAngles.length===3) off()
    })
    for(let i=0;i<3;i++)document.querySelector('.rotateDevice').click()
  }`)
  await until(() => shell('window.rotationAngles.length===3'), 'three committed rotations')
  assert.deepEqual(await shell('window.rotationAngles'), [0, 90, 0])
  await check(false, false)
  assert.equal(await page('window.mark'), mark)
  assert.ok(await page('window.resizes>0'))
  await sdk({ toHorizontal: true, clockwise: false }, 270)
  let cancelled = false
  intercept((res) => {
    cancelled = true
    res.writeHead(204).end()
  })
  guest.reload()
  await until(() => cancelled && !guest.isLoading(), 'reload with no new document')
  await check(true, true, 270)
  assert.equal(await page('window.mark'), mark)
  await guest.loadURL(original)
  await check(false, false)
  console.log('screen-rotation-verified')
  console.log('sdk-orientation-verified')
}
