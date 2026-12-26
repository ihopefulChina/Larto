import assert from 'node:assert/strict'
import QRCode from 'qrcode'

// Real guest bridge and shell. The image is generated locally and never put on the OS clipboard.
export async function verifyScan({ guest, page, shell, until }) {
  const click = async (selector) => {
    const el = `document.querySelector('${selector}')`
    await until(() => shell(`!!${el} && !${el}.disabled`), selector)
    await shell(el + '.click()')
  }
  const open = () => until(() => shell("!!document.querySelector('.scanDialog')"), 'scanner')
  const closed = () =>
    until(() => shell("!document.querySelector('.scanDialog')"), 'scanner closed')
  const key = (selector, k, ime = false) =>
    shell(
      `document.querySelector('${selector}').dispatchEvent(new KeyboardEvent('keydown',{key:'${k}',isComposing:${ime},bubbles:true,cancelable:true}))`
    )
  const invoke = (method, params = {}) =>
    page(
      `new Promise(r=>WebViewJavascriptBridge.callHandler('${method}',${JSON.stringify(params)},r))`
    )
  const text = 'private-jsapi-scan-茶'
  const url = await QRCode.toDataURL(text, { width: 272 })
  const upload = async (mode = 'drop', image = url) =>
    shell(`(()=>{
    const dt=new DataTransfer()
    const bytes=Uint8Array.from(atob('${image.split(',')[1]}'),c=>c.charCodeAt(0))
    dt.items.add(new File([bytes],'private-path.png',{type:'image/png'}))
    const dialog=document.querySelector('.scanDialog')
    if('${mode}'==='pick'){
      const file=dialog.querySelector('input[type=file]')
      file.files=dt.files
      file.dispatchEvent(new Event('change',{bubbles:true}))
    }else{
      dialog.dispatchEvent('${mode}'==='drop'?new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}):new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
    }
  })()`)
  const engine = () =>
    until(() => shell("document.querySelector('.scanReview')?.dataset.engine"), 'decoded scan')
  const hasError = () =>
    until(() => shell("!!document.querySelector('.scanError')"), 'scan rejected')
  assert.equal((await invoke('scanCode')).result, 'https://open.feishu.cn')
  assert.equal((await invoke('biz.util.scan', { type: ['qrCode'] })).errorCode, 1001)
  await click('.scanToggle')
  await until(
    () => shell("document.querySelector('.scanToggle').getAttribute('aria-pressed')==='true'"),
    'scan enabled'
  )
  assert.equal((await invoke('scanCode', { scanType: ['other'] })).errno, 104)
  assert.equal((await invoke('biz.util.scan')).errno, 104)
  const mock = { apiName: 'scanCode', response: { data: [{ json: { result: 'fixture-rule' } }] } }
  await invoke('$syncMockList', { mockList: [mock] })
  assert.equal((await invoke('scanCode')).result, 'fixture-rule')
  await invoke('$mockListUpdated', { mockList: [] })
  await closed()
  const modern = invoke('scanCode', { scanType: ['qrCode'], barCodeInput: true })
  await open()
  assert.equal(
    await shell("document.querySelector('.scanSite bdi').textContent"),
    new URL(guest.getURL()).origin
  )
  assert.equal(await shell("!!document.querySelector('.scanManual')"), false)
  assert.equal((await invoke('scanCode')).errno, 1505001)
  await upload('pick')
  const source = await engine()
  assert.equal(await shell("document.querySelector('.scanReview pre').textContent"), text)
  await upload('drop', 'data:image/png;base64,YWJj')
  await hasError()
  assert.equal(
    await shell(
      "document.querySelector('.scanSend').disabled && !document.querySelector('.scanReview')"
    ),
    true
  )
  await upload('paste')
  assert.equal(await engine(), source)
  await click('.scanSend')
  assert.deepEqual(await modern, { errMsg: 'scanCode:ok', result: text })
  // This exact mask and URL reproduce a missed alignment pattern in the
  // fallback reader. Exercise the real worker with the native sidecar off.
  const link =
    'lark://client/web?' +
    new URLSearchParams({
      isDev: '1',
      url: 'http://127.0.0.1:61152/test?x=a+b%20&filter=' + 'a'.repeat(1430) + '#today'
    })
  const dense = await QRCode.toDataURL([{ mode: 'byte', data: Buffer.from(link) }], {
    errorCorrectionLevel: 'M',
    maskPattern: 2,
    margin: 4,
    scale: 6
  })
  const exported = invoke('scanCode', { scanType: ['qrCode'] })
  await open()
  await upload('paste', dense)
  assert.equal(await engine(), source)
  assert.equal(await shell("document.querySelector('.scanReview pre').textContent"), link)
  await click('.scanSend')
  assert.deepEqual(await exported, { errMsg: 'scanCode:ok', result: link })
  const legacy = invoke('biz.util.scan', { type: ['barCode'], barCodeInput: true })
  await open()
  await upload('paste', dense)
  await hasError()
  await upload()
  await hasError()
  await click('.scanManual')
  await until(() => shell("!!document.querySelector('.scanInput')"), 'manual barcode')
  await shell(`(()=>{
    const field=document.querySelector('.scanInput')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'001023')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  await key('.scanInput', 'Enter', true)
  await open()
  await key('.scanInput', 'Enter')
  assert.deepEqual(await legacy, { errMsg: 'biz.util.scan:ok', result: '001023' })
  const cancel = invoke('scanCode')
  await open()
  await upload()
  await engine()
  await key('.scanPick', 'Escape')
  const failure = await cancel
  assert.equal(failure.errno, 1505002)
  assert.ok(!JSON.stringify(failure).includes(text))
  const disable = invoke('scanCode')
  await open()
  await click('.scanToggle')
  assert.equal((await disable).errno, 1505002)
  assert.equal((await invoke('scanCode')).scanType, 'QR_CODE')
  await click('.scanToggle')
  const identity = invoke('scanCode')
  await open()
  await shell("window.larto.invoke('settings:set',{guestDebugIdentity:true})")
  assert.equal((await identity).errno, 1505002)
  await shell("window.larto.invoke('settings:set',{guestDebugIdentity:false})")
  await page("void callBridge('scanCode',{})")
  await open()
  await upload()
  const loaded = new Promise((resolve) => guest.once('did-finish-load', resolve))
  guest.reload()
  await loaded
  await closed()
  const next = invoke('scanCode')
  await open()
  assert.equal(
    await shell(
      "document.querySelector('.scanSend').disabled && !document.querySelector('.scanReview')"
    ),
    true
  )
  await click('.scanCancel')
  assert.equal((await next).errno, 1505002)
  await click('.scanToggle')
  console.log('scan-verified', source)
}
