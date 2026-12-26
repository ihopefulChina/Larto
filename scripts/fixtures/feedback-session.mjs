import assert from 'node:assert/strict'

async function verifyVibration({ shell, page, until, invoke, click, match }) {
  const gone = () =>
    until(
      () => shell("!document.querySelector('.vibrationBadge,.vibrationEdges i')"),
      'no vibration'
    )
  const geometry = () =>
    shell(`['.simulatorContent','.gadgetBox','.gadget','.deviceMetrics','webview'].map(s=>{
    const el=document.querySelector(s), r=el.getBoundingClientRect()
    return [r.x,r.y,r.width,r.height,el.scrollWidth,el.scrollHeight]
  })`)
  const rules = await shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
  const legacy = 'device.notification.vibrate'
  const before = await geometry()
  await invoke('showLoading', { title: 'Sending' })
  await match('.toast .spinner')
  assert.equal((await invoke('vibrateShort')).errMsg, 'vibrateShort:ok')
  await match('.vibrationBadge[data-kind=short]')
  await match('.vibrationEdges i')
  assert.equal(
    await shell("getComputedStyle(document.querySelector('.vibrationEdges')).pointerEvents"),
    'none'
  )
  assert.deepEqual(await geometry(), before)
  assert.equal((await invoke(legacy, { duration: 900000 })).errMsg, legacy + ':ok')
  await match('.vibrationBadge[data-kind=legacy]')
  // Keep this burst in one guest task. The compact English label and its
  // capped counter must fit without changing metrics or moving the phone.
  assert.equal(
    await page(`Promise.all(Array.from({length:101}, () =>
    new Promise(r => WebViewJavascriptBridge.callHandler('device.notification.vibrate',{},r))
  )).then(replies => replies.filter(r=>r.errMsg==='device.notification.vibrate:ok').length)`),
    101
  )
  await until(
    () => shell("document.querySelector('.vibrationBadge b')?.textContent==='×99+'"),
    'capped vibration counter'
  )
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.deviceMetrics,.vibrationBadge')].every(el=>el.scrollWidth<=el.clientWidth)"
    )
  )
  assert.deepEqual(await geometry(), before)
  await Promise.all([invoke('vibrateLong'), invoke('vibrateLong')])
  await until(
    () => shell("document.querySelector('.vibrationBadge b')?.textContent==='×2'"),
    'consecutive vibration requests'
  )
  assert.ok(await shell("document.querySelector('.toast .spinner')!==null"))
  await invoke('hideToast')
  const line = '.traceRows [data-route=fixed] code[title=vibrateLong]'
  await until(
    () => shell("document.querySelectorAll('" + line + "').length===2"),
    'both vibration requests'
  )
  await click(line)
  await match('.vibrationDetail[data-state=shown] .vibrationReplay')
  await click('.vibrationReplay')
  await match('.vibrationBadge[data-replay=true]')
  await click('.toggleBackground')
  await match('.guestBackground')
  await gone()
  assert.equal((await invoke('vibrateShort')).errMsg, 'vibrateShort:ok')
  await match('.traceRows button:first-child code[title=vibrateShort]')
  await click('.traceRows button:first-child')
  await match('.vibrationDetail[data-state=background]')
  assert.equal(await shell("document.querySelectorAll('" + line + "').length"), 2)
  await click('.toggleBackground')
  await until(
    () => shell("!document.querySelector('.guestBackground')"),
    'foreground after vibration'
  )
  await gone()
  const seq = await page(`(async()=>{
    const order=[]
    const call=(method,p={})=>new Promise(r=>WebViewJavascriptBridge.callHandler(method,p,res=>{order.push(res.errMsg);r()}))
    const sync=call('$syncMockList',{mockList:[{apiName:'vibrateLong',response:{status:'fail'}}]})
    const vibration=call('vibrateLong')
    order.push('returned')
    await Promise.resolve()
    order.push('microtask')
    await Promise.all([sync,vibration])
    return order
  })()`)
  assert.deepEqual(seq, ['returned', 'microtask', '$syncMockList:ok', 'vibrateLong:fail'])
  await match('.traceRows [data-route=pageRule] code[title=vibrateLong]')
  await gone()
  await invoke('$syncMockList', { mockList: rules })
  assert.equal((await invoke('vibrateLong')).errMsg, 'vibrateLong:ok')
  await match('.vibrationBadge[data-kind=long]')
  await gone()
  console.log('vibration-verified')
}

export async function verifyFeedback({ shell, page, until, invoke, click, match }) {
  const key = (selector, name, composing = false) =>
    shell(`document.querySelector('${selector}').dispatchEvent(new KeyboardEvent('keydown',
      { key:'${name}', isComposing:${composing}, bubbles:true, cancelable:true }))`)
  for (const [name, args] of [
    ['showLoading', {}],
    ['showToast', { title: 'Wait', duration: -1 }],
    ['showPrompt', { title: '中'.repeat(16) }],
    ['showPrompt', { confirmText: '中'.repeat(4) + 'a' }],
    ['showPrompt', { cancelText: 1 }],
    ['showPrompt', { maxLength: -2 }]
  ])
    assert.equal((await invoke(name, args)).errorCode, 104, name)

  await invoke('device.notification.showPreloader', { text: 'Legacy' })
  await match('.toast .spinner')
  await invoke('showToast', { title: 'Done', duration: 10000 })
  await match('.toast[data-icon=success]')
  assert.equal(await shell("document.querySelectorAll('.toast').length"), 1)
  assert.equal((await invoke('hideLoading')).errMsg, 'hideLoading:ok')
  await until(() => shell("!document.querySelector('.toast')"), 'hideLoading clears toast')
  assert.equal(
    (await invoke('showLoading', { title: 'Wait', mask: true })).errMsg,
    'showLoading:ok'
  )
  await match('.masked .toast .spinner')
  await invoke('hideToast')
  await until(() => shell("!document.querySelector('.masked,.toast')"), 'hideToast clears loading')

  await page(`{
    window.feedbackResults = []
    const record = result => window.feedbackResults.push(result)
    WebViewJavascriptBridge.callHandler('showPrompt',{title:'中'.repeat(15),confirmText:'确认输入'},record)
    WebViewJavascriptBridge.callHandler('showActionSheet',{itemList:['One','Two']},record)
    void 0
  }`)
  await match('.dlg input')
  assert.deepEqual(
    await shell(`(()=>{
    const input=document.querySelector('.dlg input')
    input.focus()
    return [input.maxLength, !!input.placeholder, !!document.querySelector('.sheet')]
  })()`),
    [140, true, false]
  )
  await key('.dlg input', 'Enter', true)
  assert.equal(await page('feedbackResults.length'), 0)
  await key('.dlg input', 'Enter')
  await match('.sheet button')
  assert.ok(
    await shell(`(()=>{
    const indicator = document.querySelector('.homeIndicator')
    const cancel = document.querySelector('.sheet .cancel')
    return parseFloat(getComputedStyle(cancel).paddingBottom) === (indicator?.offsetHeight ?? 0)
  })()`)
  )
  await key('.sheet button', 'ArrowDown')
  assert.equal(await shell('document.activeElement.textContent'), 'Two')
  await shell('document.activeElement.click()')
  await until(() => page('feedbackResults.length>=2'), 'prompt then sheet')
  assert.deepEqual(await page('feedbackResults.map(r=>[r.errMsg,r.inputValue??r.tapIndex])'), [
    ['showPrompt:ok', ''],
    ['showActionSheet:ok', 1]
  ])
  const prompt = invoke('showPrompt', { maxLength: -1 })
  await match('.dlg input')
  assert.equal(await shell("document.querySelector('.dlg input').hasAttribute('maxlength')"), false)
  await key('.dlg input', 'Escape')
  assert.equal((await prompt).cancel, true)
  for (const backdrop of [true, false]) {
    const sheet = invoke('showActionSheet', { itemList: ['Choose'] })
    await match('.sheet button')
    if (backdrop) await click('.overlay.bottom')
    else await key('.sheet button', 'Escape')
    assert.equal((await sheet).errorCode, 1002)
  }
  assert.equal(await page('feedbackResults.length'), 2)
  await verifyVibration({ shell, page, until, invoke, click, match })
  console.log('feedback-verified')
}
