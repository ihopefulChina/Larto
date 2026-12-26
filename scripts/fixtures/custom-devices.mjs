import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { verifyGuestRoutes } from './guest-routes.mjs'

export async function verifyCustomDevices({ win, guest, shell, page, click, until, profile }) {
  const size = win.getContentSize()
  const saved = () => JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8'))
  const input = (selector, value) =>
    shell(`(()=>{
    const el=document.querySelector('${selector}')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)})
    el.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  const field = (name, value) => input('#device-form [name=' + name + ']', value)
  const open = async () => {
    await click('.devicePicker>button')
    await click('.customEntry')
    await until(() => shell("!!document.querySelector('#device-form')"), 'device editor')
  }
  const closed = () =>
    until(() => shell("!document.querySelector('.customDevices')"), 'device editor closed')
  const ready = async (w, h, dpr) => {
    await until(
      async () =>
        !guest.isLoading() &&
        (await shell(
          `document.querySelector('.gadget')?.offsetWidth===${w} && document.querySelector('.gadget')?.offsetHeight===${h}`
        )) &&
        (await page(
          `screen.width===${w} && screen.height===${h} && typeof callBridge==='function'`
        ).catch(() => false)),
      'custom frame and viewport ' + w + 'x' + h
    )
    const [info, legacy] = await page(
      "Promise.all(['getSystemInfo','device.base.getSystemInfo'].map(method=>new Promise(resolve=>WebViewJavascriptBridge.callHandler(method,{},resolve))))"
    )
    const metrics = await page('[innerWidth,innerHeight,devicePixelRatio]')
    assert.deepEqual(metrics, [w, info.windowHeight, dpr])
    for (const result of [info, legacy]) {
      assert.deepEqual(
        [
          result.screenWidth,
          result.screenHeight,
          result.windowWidth,
          result.windowHeight,
          result.pixelRatio
        ],
        [w, h, w, metrics[1], dpr]
      )
      assert.equal(result.model, 'iPhone 13/13 Pro/14')
    }
    assert.ok(
      await page("navigator.userAgent.includes('iPhone') && !navigator.userAgent.includes('QA-')")
    )
  }
  const doc = await page('performance.timeOrigin')
  await open()
  await field('name', 'QA-private')
  await field('width', 407)
  await field('height', 899)
  await field('dpr', 4.5)
  assert.ok(await shell("document.querySelector('.customDevices .primary').disabled"))
  await field('dpr', 2.75)
  await click('.saveOnly:enabled')
  await closed()
  const [row] = saved().customDevices
  assert.equal(row.baseId, 'iphone-13')
  assert.equal(saved().deviceId, 'iphone-13')
  assert.equal(await page('performance.timeOrigin'), doc)
  await click('.devicePicker>button')
  await input('.devicePicker input', '407x899')
  await until(
    () => shell("document.querySelectorAll('.devicePicker [data-device]').length===1"),
    'search custom dimensions'
  )
  await click('[data-device=' + row.id + ']')
  await ready(407, 899, 2.75)
  await open()
  const rules = await shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
  await verifyGuestRoutes(page, rules)
  await field('width', 448)
  await click('.customDevices .primary:enabled')
  await closed()
  await ready(448, 899, 2.75)
  assert.equal(saved().deviceId, row.id)
  await verifyGuestRoutes(page, rules)
  await open()
  await click('.removeDevice')
  assert.equal(saved().deviceId, row.id)
  await click('[data-remove]')
  await closed()
  await ready(390, 844, 3)
  assert.deepEqual(saved().customDevices, [])
  assert.equal(saved().deviceId, 'iphone-13')
  // Switching to a taller device may have grown the native window.
  win.setContentSize(...size)
  await until(
    () => shell(`innerWidth===${size[0]} && innerHeight===${size[1]}`),
    'restore workbench bounds'
  )
  console.log('custom-devices-verified')
}
