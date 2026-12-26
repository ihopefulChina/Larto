import assert from 'node:assert/strict'
import { app, nativeImage } from 'electron'
import {
  DecodeHintType,
  BinaryBitmap,
  RGBLuminanceSource,
  HybridBinarizer,
  QRCodeReader
} from '@zxing/library'

function decode(bytes, locate = false, quarterTurn = false) {
  const image = nativeImage.createFromBuffer(Buffer.from(bytes))
  const { width, height } = image.getSize()
  assert.equal(width, height)
  assert(width >= 240 && width <= 1110)
  const pixels = image.toBitmap()
  const gray = new Uint8ClampedArray(width * width)
  for (let i = 0; i < gray.length; i++) {
    assert.equal(pixels[i * 4 + 3], 255)
    const output = quarterTurn ? (i % width) * width + width - 1 - Math.floor(i / width) : i
    gray[output] = pixels[i * 4]
  }
  // Check the white border on the original export. Fixed regression cases
  // also run the detector without assuming the position of the symbol.
  assert.equal(width % 6, 0)
  const border = width === 240 ? 16 : 24
  for (let i = 0; i < gray.length; i++) {
    const x = i % width
    if (x < border || x >= width - border || i < width * border || i >= width * (height - border))
      assert.equal(gray[i], 255)
  }
  const frame = new RGBLuminanceSource(gray, width, height)
  return new QRCodeReader()
    .decode(
      new BinaryBitmap(new HybridBinarizer(frame)),
      locate ? new Map() : new Map([[DecodeHintType.PURE_BARCODE, true]])
    )
    .getText()
}

// Local interface snapshots only. The app still chooses the address, builds
// the link and renders the actual QR without requesting any network access.
export async function verifyPreviewAdapters({
  shell,
  until,
  target,
  open,
  failOnce,
  deferCheck,
  checkCount
}) {
  const { default: os } = await import('node:os')
  const { syncBuiltinESMExports } = await import('node:module')
  const original = os.networkInterfaces
  const ip = (address) => ({ family: 'IPv4', internal: false, address })
  const wifi = '192.168.44.10'
  const vpn = '10.50.0.1'
  let tunnel = true
  let wireless = true
  const pick = (address) =>
    shell(
      "(() => {const e=document.querySelector('.previewLan select');e.value=" +
        JSON.stringify(address) +
        ";e.dispatchEvent(new Event('change',{bubbles:true}))})()"
    )
  const expected = (address) => {
    const url = new URL(target)
    url.hostname = address
    return url.href
  }
  const wait = async (address) =>
    until(
      async () =>
        (await shell("document.querySelector('.previewTarget')?.value")) === expected(address) &&
        (await shell("document.querySelector('.previewLan select')?.value")) === address &&
        (await shell("!!document.querySelector('.qrWrap')")),
      'LAN target ' + address
    )
  try {
    os.networkInterfaces = () => ({
      ...(tunnel && { utun2: [ip(vpn)] }),
      'USB Ethernet': [ip('169.254.44.10')],
      ...(wireless && { 'Wi-Fi': [ip(wifi)], bridge0: [ip(wifi)] })
    })
    syncBuiltinESMExports()
    open()
    await wait(wifi)
    assert.deepEqual(
      await shell("Array.from(document.querySelectorAll('.previewLan option'),e=>e.textContent)"),
      [wifi + ' · Wi-Fi', vpn + ' · utun2', '169.254.44.10 · USB Ethernet']
    )
    const verifySymbol = async (address) => {
      const uri = await shell("document.querySelector('.previewSymbol img').src")
      const text =
        'lark://client/web?' + new URLSearchParams({ isDev: '1', url: expected(address) })
      assert.equal(decode(Buffer.from(uri.split(',')[1], 'base64')), text)
    }
    await verifySymbol(wifi)
    const startCheck = async (address) => {
      const gate = deferCheck()
      const count = checkCount()
      await shell(
        "(()=>{const check=document.querySelector('.previewLanCheck');check.click();check.click()})()"
      )
      await until(
        () => shell("!!document.querySelector('.previewLanCheck:disabled')"),
        'port check pending'
      )
      const req = await gate.sent.promise
      assert.equal(req.address, address)
      assert.equal(req.url, target)
      assert.equal(checkCount(), count + 1)
      return gate
    }
    assert.equal(checkCount(), 0)
    const first = await startCheck(wifi)
    await pick(vpn)
    await wait(vpn)
    await verifySymbol(vpn)
    wireless = false
    first.resume.resolve()
    assert.deepEqual(await first.done.promise, { state: 'missing' })
    await until(
      () => shell("!!document.querySelector('.previewLanCheck:enabled')"),
      'old check retired'
    )
    await wait(vpn)
    assert.equal(await shell("!!document.querySelector('.previewCheckResult')"), false)
    const second = await startCheck(vpn)
    wireless = true
    tunnel = false
    second.resume.resolve()
    assert.deepEqual(await second.done.promise, { state: 'missing' })
    await until(
      () =>
        shell(
          "!!document.querySelector('.previewLan option:disabled') && !document.querySelector('.qrWrap,.previewTarget,.previewActions button:enabled')"
        ),
      'missing adapter retires old symbol and copy actions'
    )
    await pick(wifi)
    await wait(wifi)
    failOnce()
    await shell("document.querySelector('.refreshLan').click()")
    await until(
      () =>
        shell("!!document.querySelector('.previewRetry') && !document.querySelector('.qrWrap')"),
      'generation error offers retry'
    )
    await shell("document.querySelector('.previewRetry').click()")
    await wait(wifi)
    assert.equal(checkCount(), 2)
    console.log('preview-local-check-verified')
    console.log('preview-adapters-verified')
  } finally {
    os.networkInterfaces = original
    syncBuiltinESMExports()
  }
}

export async function verifyPreview({ shell, page, until, target, copied }) {
  const click = (selector) => shell(`document.querySelector('${selector}').click()`)
  const change = async (url) => {
    await page(`history.replaceState({},'',${JSON.stringify(url)});void 0`)
    await until(
      async () => (await shell("document.querySelector('.previewTarget')?.value")) === url,
      'preview follows same-document change'
    )
  }
  const link = (url) => 'lark://client/web?' + new URLSearchParams({ isDev: '1', url })
  // These data patterns produced extra finder candidates. No navigation,
  // login, network request or change to the OS clipboard is needed.
  for (const [base, counts] of [
    ['https://a.cn/', [0, 4, 8, 26, 60]],
    ['http://10.64.0.5:3000/', [16, 40, 82]],
    ['https://127.0.0.1:5173/apps/?page=', [45, 61]],
    [
      'http://192.168.1.1:8080/_Z7sosq9n5p09td5p_qtxwCd-t7h23sfjCcbpAAqu033t1h5vaakevwf_hAim_hm',
      [0]
    ],
    ['http://192.168.1.136:6467/p?01z-10.0z--1809_z--.-aZ.Z81aa.az-Z-180ZZ10_._z9._a8', [0]]
  ]) {
    for (const count of counts) {
      const url = base + 'a'.repeat(count)
      const qr = await shell(
        `window.larto.invoke('preview:mobileQr', {url:${JSON.stringify(url)}})`
      )
      const png = Buffer.from(qr.dataUrl.split(',')[1], 'base64')
      assert.equal(decode(png, true), link(url))
      assert.equal(decode(png, true, true), link(url))
      assert.equal(decode(png), link(url))
    }
  }
  // A numeric port can split an otherwise byte-encoded URL. Include
  // collisions both with and without that optimization and at version 40.
  for (const [port, count] of [
    [51817, 960],
    [51819, 1650],
    [51812, 2220]
  ]) {
    const url = 'http://127.0.0.1:' + port + '/api?q=' + 'a'.repeat(count)
    const qr = await shell(`window.larto.invoke('preview:mobileQr',{url:${JSON.stringify(url)}})`)
    if (count === 2220) assert.equal(qr.modules, 177)
    assert.equal(decode(Buffer.from(qr.dataUrl.split(',')[1], 'base64'), true), link(url))
  }
  console.log('preview-finders-verified')
  await click('.previewSymbol')
  await until(
    () => shell("!!document.querySelector('.previewExpanded .qrWrap')"),
    'larger short code'
  )
  const shortZoom = await shell(`(() => {
    const img = document.querySelector('.qrWrap')
    return [Math.round(img.getBoundingClientRect().width*devicePixelRatio),img.naturalWidth]
  })()`)
  assert.equal(shortZoom[1], 240)
  assert.ok(shortZoom[0] >= 480 && shortZoom[0] % 240 === 0)
  await click('.previewSymbol')
  await until(() => shell("!!document.querySelector('.previewLead')"), 'show options again')
  const original = await shell("document.querySelector('.qrWrap').src")
  assert.deepEqual(
    Buffer.from(await shell('window.previewBytes')),
    Buffer.from(original.split(',')[1], 'base64')
  )
  assert.equal(
    await shell("document.querySelector('.previewLead').textContent"),
    'Scan with Feishu to preview this page'
  )
  await shell(`window.savePreviewImage = navigator.clipboard.write
    navigator.clipboard.write=()=>Promise.reject(new Error('image write unavailable'))
    document.querySelector('.previewActions .primary').click()`)
  await until(() => copied() === link(target), 'fall back to the exact deep link')
  await until(
    () =>
      shell(
        "document.querySelector('.previewImageFallback[role=status]')?.textContent.includes('Feishu link')"
      ),
    'visible clipboard fallback'
  )
  await click('.previewActions button')
  await until(() => copied() === target, 'copy original URL again')
  await shell(`navigator.clipboard.write=()=>new Promise((_,reject)=>{window.rejectImage=reject})
    document.querySelector('.previewActions .primary').click()`)
  await until(() => shell("typeof window.rejectImage==='function'"), 'pending image write')
  const dense = target.split('?')[0] + '?x=a+b%20&filter=' + 'a'.repeat(1430) + '#today'
  await change(dense)
  await shell(`window.rejectImage(new Error('late rejection'))
    navigator.clipboard.write=window.savePreviewImage
    delete window.rejectImage
    delete window.savePreviewImage`)
  assert.equal(await shell("!!document.querySelector('.previewImageFallback')"), false)
  const source = await until(
    () => shell("document.querySelector('.previewSymbol')?.dataset.source"),
    'dense QR ready'
  )
  await shell("window.previewBytes=null;document.querySelector('.previewActions .primary').click()")
  const bytes = await until(() => shell('window.previewBytes'), 'clipboard receives dense PNG')
  assert.equal(decode(bytes), link(dense))
  assert.equal(copied(), target, 'old PNG failure must not copy the previous link')
  const normalWidth = await shell("document.querySelector('.qrWrap').clientWidth")
  await click('.previewSymbol')
  await until(
    () => shell("document.querySelector('.previewSymbol')?.getAttribute('aria-expanded')==='true'"),
    'enlarged QR'
  )
  const expanded = await shell(`(() => {
    const img = document.querySelector('.qrWrap')
    const body = document.querySelector('.previewDialog .modal-body')
    return [img.clientWidth, img.clientHeight, body.scrollHeight - body.clientHeight]
  })()`)
  assert.ok(expanded[0] > normalWidth && expanded[0] === expanded[1] && expanded[2] <= 1)
  await shell("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await until(
    async () =>
      (await shell("document.querySelector('.previewSplit .qrWrap')?.clientWidth")) === normalWidth,
    'Esc returns to mobile preview'
  )
  await click('.previewSymbol')
  console.log('preview-copy-zoom-verified')
  const huge = target.split('?')[0] + '?q=' + 'a=b&'.repeat(380) + '#tab'
  await change(huge)
  assert(
    await shell(
      "!!document.querySelector('.previewIssue[role=alert]') && !document.querySelector('.qrWrap') && document.querySelector('.previewActions .primary').disabled"
    )
  )
  await click('.previewActions button')
  await until(() => copied() === huge, 'full URL remains available beyond QR capacity')
  await click('.previewActions button:nth-child(2)')
  await until(() => copied() === link(huge), 'deep link retains escaping, query and fragment')
  await change(target)
  await click('.previewLan input')
  await until(() => shell("!!document.querySelector('.refreshLan')"), 'refresh LAN choices')
  await click('.refreshLan')
  await click('.previewDialog .tabs button:last-child')
  assert.equal(await shell("document.querySelector('.previewTarget').value"), target)
  await click('.previewActions button')
  await until(() => copied() === target, 'copy original desktop URL without signing in')
  await verifyDesktopSignIn({ shell, page, until, target })
  console.log('preview-verified', source)
}

// Exercise the real account IPC and isolated window, stopping before any
// external navigation. There are no network responses or session fixtures.
async function verifyDesktopSignIn({ shell, page, until, target }) {
  const action = '.previewActions [data-action=login]'
  const login = () => shell("document.querySelector('.previewActions .primary').click()")
  const state = () => shell("window.larto.invoke('account:getState').then(s=>s.status)")
  const waiting = () => shell("!!document.querySelector('.previewActions .spinner')")
  const stage = () => shell("window.larto.invoke('account:getState').then(s=>s.stage)")
  const disabled = () => shell("document.querySelector('.previewActions .primary').disabled")
  const hint = () => shell("document.querySelector('.previewAccount [role=status]').textContent")
  assert.equal(await state(), 'signedOut')
  assert.ok(await shell('!!document.querySelector(' + JSON.stringify(action) + ')'))
  assert(
    await shell(`(() => {
      const icon = document.querySelector('.previewAccount svg')
      return getComputedStyle(icon.querySelector('path')).fill === getComputedStyle(icon).color
    })()`),
    'account glyph follows the theme in desktop preview'
  )
  const env = await shell("window.larto.invoke('settings:get').then(s=>s.env)")
  const domain = env === 'lark' ? 'larksuite.com' : 'feishu.cn'
  const windows = []
  const requests = []
  const revision = () => shell("window.larto.invoke('jsapi:logRevision')")
  const saved = () =>
    page(
      "new Promise(r=>WebViewJavascriptBridge.callHandler('getSavedFileList',{},v=>r(Array.isArray(v.fileList))))"
    )
  const record = () =>
    shell(`Promise.all([window.larto.invoke('console:status').then(s=>s.epoch),
    window.larto.invoke('network:read').then(r=>r.rows.some(row=>row.path==='/login-witness'))])`)
  await page(
    "console.log('login witness');fetch('/login-witness').then(r=>r.text()).then(()=>true)"
  )
  await until(async () => (await record())[1], 'login network witness')
  const before = await record()
  const rev = await revision()
  assert.equal(await saved(), true)

  let focuses = 0
  const observe = (_event, child) => {
    windows.push(child)
    child.loadURL = async (url) => {
      requests.push(new URL(url))
      if (windows.length === 2)
        throw Object.assign(new Error('private-login-url'), { code: 'ERR_PROXY_CONNECTION_FAILED' })
      if (windows.length === 3) return new Promise(() => {})
    }
    const focus = child.focus.bind(child)
    child.focus = () => {
      focuses++
      focus()
    }
  }
  app.on('browser-window-created', observe)
  try {
    await login()
    await until(async () => requests.length && (await waiting()), 'return to sign-in')
    assert.equal(await state(), 'signingIn')
    assert.equal(requests[0].origin, 'https://passport.' + domain)
    assert.equal(requests[0].pathname, '/accounts/page/login')
    assert.equal(
      new URL(requests[0].searchParams.get('redirect_uri')).origin,
      'https://open.' + domain
    )
    assert.equal(windows[0].webContents.session.isPersistent(), false)
    assert.equal(await stage(), 'preparing')
    assert.equal(await disabled(), true)
    assert.match(await hint(), /opening/i)
    // Paint only a blank document. No Passport navigation or simulated login.
    await windows[0].webContents.loadURL('about:blank')
    await until(async () => windows[0].isVisible() && !(await disabled()), 'visible sign-in window')
    assert.equal(await stage(), 'waiting')
    assert.match(await hint(), /other window/i)
    const initial = focuses
    await login()
    await until(() => focuses > initial, 'focus the existing sign-in window')
    assert.equal(windows.length, 1)
    assert.equal(requests.length, 1)
    const updated = target + '#pc-checked'
    await page('history.replaceState({}, "", ' + JSON.stringify(updated) + ');void 0')
    await until(
      async () => (await shell("document.querySelector('.previewTarget')?.value")) === updated,
      'update the desktop target during sign-in'
    )
    windows[0].close()
    await until(async () => (await state()) === 'signedOut' && !(await waiting()), 'cancel sign-in')
    assert(
      await shell(
        "!!document.querySelector('.previewDialog .tabs button:last-child.active') && !!document.querySelector('.previewActions [data-action=login]')"
      )
    )
    assert.equal(await shell("document.querySelector('.previewTarget').value"), updated)
    assert.deepEqual(
      await shell("window.larto.invoke('preview:pushPc',{url:" + JSON.stringify(updated) + '})'),
      { ok: false, reason: 'signedOut' }
    )
    assert.equal(await revision(), rev)
    assert.equal(await saved(), true)
    assert.deepEqual(await record(), before)
    await login()
    await until(
      () => shell("!!document.querySelector('.previewAccount .loginError[role=alert]')"),
      'visible sign-in error'
    )
    const text = await shell("document.querySelector('.previewAccount .loginError').textContent")
    assert.match(text, /proxy/i)
    assert.doesNotMatch(text, /private-login-url/)
    assert.equal(await state(), 'signedOut')
    await login()
    await until(
      async () => requests.length === 3 && (await waiting()),
      'retry with a fresh sign-in window'
    )
    assert.notEqual(windows[1], windows[2])
    assert.equal(await stage(), 'preparing')
    assert.equal(await disabled(), true)
    assert.equal(await shell("!!document.querySelector('.previewAccount .loginError')"), false)
    await shell("document.querySelector('[data-action=cancel-login]').click()")
    await until(
      async () => windows[2].isDestroyed() && (await state()) === 'signedOut' && !(await waiting()),
      'cancel before first paint'
    )
    assert.equal(await shell("document.querySelector('.previewTarget').value"), updated)
    assert.equal(await revision(), rev)
    assert.equal(await saved(), true)
    assert.deepEqual(await record(), before)
    assert.equal(await shell("!!document.querySelector('.previewAccount .loginError')"), false)
    console.log('sign-in-continuity-verified')
    await page('history.replaceState({}, "", ' + JSON.stringify(target) + ');void 0')
    console.log('desktop-sign-in-verified')
  } finally {
    app.off('browser-window-created', observe)
    for (const win of windows) if (!win.isDestroyed()) win.close()
  }
}
