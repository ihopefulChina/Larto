import assert from 'node:assert/strict'
import { Menu } from 'electron'
import { once } from 'node:events'

export async function verifyNavigation({ guest, shell, page, until, intercept }) {
  const items = [
    { id: 'save', text: 'Save' },
    { id: 'share', text: 'Share' }
  ]
  const call = (params) =>
    page(
      `new Promise(r=>WebViewJavascriptBridge.callHandler('setNavigationBar',${JSON.stringify(params)},r))`
    )
  const order = (expected) =>
    until(
      () =>
        shell(
          `[...document.querySelectorAll('.navigator .right button')].map(b=>b.textContent).join(',')===${JSON.stringify(expected)}`
        ),
      'right button order ' + expected
    )
  const listen = () =>
    page(`window.clicks=[]
    window.ttJSBridge = { subscribeHandler(name, data){clicks.push([name,data.id,data.index])} }
    document.addEventListener('onRightNavigationBarClick',e=>clicks.push(['dom',e.detail.id,e.detail.index]))
    void 0`)
  const click = () => shell("document.querySelector('.navigator .right button').click()")
  const check = async (id, index) => {
    await until(() => page('clicks.length>=2'), 'right click')
    assert.deepEqual(await page('clicks.splice(0)'), [
      ['onRightNavigationBarClick', id, index],
      ['dom', id, index]
    ])
  }
  const reload = async () => {
    const done = once(guest, 'did-finish-load')
    guest.reload()
    await done
    await until(() => page('window.firstOrder?.length===3'), 'new page bridge')
  }

  await listen()
  assert.equal((await call({ right: { items } })).errMsg, 'setNavigationBar:ok')
  await order('Share,Save')
  await click()
  await check('share', 1)
  assert.equal((await call({ right: { items: [{ id: 'blank' }] } })).errorCode, 104)
  assert.equal((await call({ right: { items }, iosRightItemsFlipped: 'false' })).errorCode, 104)
  await order('Share,Save')
  // No new preload is installed for a 204 or a stopped provisional load.
  // Exercise live JSAPI callbacks after both cancellation paths.
  for (const stop of [false, true]) {
    let received = false
    intercept((res) => {
      received = true
      if (!stop) res.writeHead(204).end()
    })
    await shell("document.querySelector('.urlbox [data-action=reload]').click()")
    await until(() => received, 'intercepted main frame')
    if (stop) {
      await until(
        () => shell("!!document.querySelector('.urlbox [data-action=stop]')"),
        'stop action'
      )
      await shell("document.querySelector('.urlbox [data-action=stop]').click()")
    }
    await until(
      async () =>
        !guest.isLoading() &&
        (await shell("!!document.querySelector('.urlbox [data-action=reload]')")),
      'reload interrupted'
    )
    await order('Share,Save')
    await click()
    await check('share', 1)
    assert.deepEqual(
      await page(`(async()=>{
        const order=[]
        const auth=['config','requestAuthCode','requestAccess']
        const mockList=[...auth,'getNetworkType'].map(apiName=>({apiName,response:{status:'fail'}}))
        const sync = callBridge('$syncMockList',{mockList}).then(msg=>order.push(msg))
        const hit = network().then(msg=>order.push(msg))
        const timer = new Promise(resolve=>setTimeout(()=>{order.push('timer');resolve()},0))
        order.push('returned')
        queueMicrotask(()=>order.push('microtask'))
        await Promise.all([sync,hit,timer])
        const errors=await Promise.all(auth.map(method=>new Promise(resolve=>
          WebViewJavascriptBridge.callHandler(method,{},v=>resolve(v.errorCode)))))
        return {order,errors}
      })()`),
      {
        order: ['returned', 'microtask', '$syncMockList:ok', 'getNetworkType:fail', 'timer'],
        errors: [99991691, 99991691, 99991691]
      }
    )
  }
  const bypass = Menu.getApplicationMenu()
    ?.items.flatMap((item) => item.submenu?.items ?? [])
    .find((item) => item.accelerator === 'CmdOrCtrl+Shift+R')
  assert.ok(bypass)
  const loaded = once(guest, 'did-finish-load')
  bypass.click()
  await loaded
  await until(() => page('window.firstOrder?.length===3'), 'fresh bridge after cache bypass')
  console.log('reload-jsapi-verified')
  await order('More')
  await call({ right: { items }, iosRightItemsFlipped: true, autoResetNavigationBar: false })
  await order('Save,Share')
  // Delay a real click in transit. Reusing the buttons must not also
  // replay the first document's event into the new subscription.
  await shell(`window.navView=document.querySelector('webview')
    window.navSend=navView.send.bind(navView)
    navView.send=(channel,msg,...rest)=>{
      if(channel==='larto:jsapi' && msg?.name==='onRightNavigationBarClick'){
        window.navHeld=msg
        return Promise.resolve()
      }
      return navSend(channel,msg,...rest)
    };void 0`)
  try {
    await click()
    await until(() => shell('!!window.navHeld?.documentId'), 'document-bound click')
    await reload()
    await order('Save,Share')
    await listen()
    await shell(`navView.send=navSend;navSend('larto:jsapi',navHeld)`)
    await shell("document.querySelectorAll('.navigator .right button')[1].click()")
    await check('share', 1)
  } finally {
    await shell('navView.send=navSend;delete window.navHeld;void 0')
  }
  // The following device switch is same-origin and must still drop the buttons.
}
