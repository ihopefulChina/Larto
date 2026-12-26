import assert from 'node:assert/strict'

export async function verifyMethodCatalog({
  shell,
  page,
  invoke,
  settings,
  until,
  match,
  click,
  dismiss,
  search,
  readClipboard
}) {
  const before = await shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
  const input = async (selector, value) => {
    await match(selector)
    await shell(
      '{const e=document.querySelector(' +
        JSON.stringify(selector) +
        ');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,' +
        JSON.stringify(value) +
        ');e.dispatchEvent(new Event("input",{bubbles:true}))}'
    )
  }
  const lookup = (value) => input('.methodsHeader input', value)
  const closed = () =>
    until(() => shell('!document.querySelector(".modal")'), 'method dialog closed')
  const waitForMethod = (method) =>
    until(
      () =>
        shell(
          "document.querySelector('.methodDetails')?.dataset.method===" + JSON.stringify(method)
        ),
      method
    )
  await page('window.catalogDraft="untouched";void 0')
  await click('.traceMethods')
  await match('#methodList')
  const source = await shell("document.querySelector('.methodsHeader').dataset.source")
  assert.equal(await shell("document.querySelectorAll('#methodList button').length"), 117)
  await click('[data-group=events]')
  await match('#methodList button[data-event=onMenuItemClick]')
  assert.equal(await shell("document.querySelectorAll('#methodList button').length"), 9)
  await lookup('tt.offLeftNavigationBarClick()')
  await match('.methodDetails[data-event=onLeftNavigationBarClick]')
  await click('[data-listener="tt.onLeftNavigationBarClick"]')
  await until(
    () => readClipboard() === 'tt.onLeftNavigationBarClick',
    'copy the listener name only'
  )
  await lookup('onMenuItemClick')
  await match('.methodDetails[data-event=onMenuItemClick]')
  assert.equal(await shell("!!document.querySelector('[data-listener]')"), false)
  await lookup('')
  await click('[data-group=auth]')
  await waitForMethod('config')
  assert.equal(await shell("document.querySelectorAll('#methodList button').length"), 3)
  assert.equal(await shell("!!document.querySelector('.methodActions .primary')"), false)
  await lookup('tt.requestAuthCode')
  await waitForMethod('requestAuthCode')
  await click('.methodLabel button')
  await until(() => readClipboard() === 'requestAuthCode', 'only copy the bridge method')
  await lookup('tt.getFileSystemManager().readFile()')
  await waitForMethod('readFile')
  await lookup('FileSystemManager.readFile')
  await waitForMethod('readFile')
  await lookup('readFileSync')
  await match('.methodsEmpty')
  for (const [feature, method, callbacks] of [
    ['navigation', 'biz.navigation.setRight', 'successFail'],
    ['location', 'device.geolocation.get', 'onSuccessFail'],
    ['dialog', 'device.notification.confirm', 'onSuccessOnly'],
    ['notification', 'device.notification.hidePreloader', 'none']
  ]) {
    await lookup(feature)
    await match('[data-bridge="' + method + '"]')
    await lookup('h5sdk.' + method + '()')
    await waitForMethod(method)
    await match('[data-call="h5sdk.' + method + '"][aria-pressed=true]')
    await match('.methodCallbacks[data-callbacks=' + callbacks + ']')
  }
  await lookup('h5sdk.device.screen.lockViewOrientation')
  await waitForMethod('device.screen.lockViewOrientation')
  await match('.methodDefault [data-path=shell]')
  assert.ok(await shell("document.querySelector('.methodDefault').innerText.includes('clockwise')"))
  await lookup('tt.onRightNav')
  await match('.methodDetails[data-event=onRightNavigationBarClick]')
  await lookup('tt.onRightNavigationBarClick')
  await match('.methodDetails[data-event=onRightNavigationBarClick]')
  await click('.methodActions button:first-child')
  await waitForMethod('setNavigationBar')
  await click('[data-event-link=onRightNavigationBarClick]')
  await match('.methodDetails[data-event=onRightNavigationBarClick]')
  const nav = await invoke('setNavigationBar', {
    right: { items: [{ id: 'private-event-id', text: 'Test' }] }
  })
  assert.equal(nav.errMsg, 'setNavigationBar:ok')
  await click('.methodActions .primary')
  await closed()
  await match('[data-filter=events][aria-pressed=true]')
  await click('.navigator .right button')
  await match('.traceRows [data-route=event] code[title=onRightNavigationBarClick]')
  await match('.traceDetail[data-hint=event] [data-event=onRightNavigationBarClick]')
  assert.equal(await shell("!!document.querySelector('.traceDetail .traceMockRule')"), false)
  assert.equal(
    await shell("document.querySelector('.tracePanel').textContent.includes('private-event-id')"),
    false
  )
  assert.match(
    await shell("document.querySelector('.traceDetail [data-event]').textContent"),
    /index = 0/
  )
  // A catalog link still targets dispatches when the category changes.
  await click('.traceFilters [data-filter=all]')
  await match('.traceRows [data-route=event] code[title=onRightNavigationBarClick]')
  assert.deepEqual(
    await shell(
      "[...document.querySelectorAll('.traceFilters [data-filter] span')].map(b=>Number(b.textContent))"
    ),
    [1, 0, 0, 0, 0, 1]
  )
  await click('.traceFilters [data-filter=failed]')
  await match('.traceEmpty')
  await click('.traceFilters [data-filter=events]')
  await match('.traceEventLink')
  await click('.traceEventLink')
  await match('.methodDetails[data-event=onRightNavigationBarClick]')
  await lookup('tt.onNetworkStatusChange')
  await waitForMethod('onNetworkStatusChange')
  await click('[data-event-link=onNetworkStatusChange]')
  await match('.methodDetails[data-event=onNetworkStatusChange]')
  await dismiss()
  await closed()
  await click('[data-filter=all]')
  await search('')
  await invoke('setNavigationBar', { right: { items: [] } })
  await click('.traceMethods')
  console.log('event-inspector-verified')
  await lookup('biz.util.scan')
  await waitForMethod('biz.util.scan')
  await match('.methodDefault [data-path=off]')
  await lookup('tt.scanCode')
  await match('.methodDefault [data-path=fixed]')
  await invoke('device.base.getSystemInfo', {})
  await invoke('getSystemInfo', {})
  await lookup('tt.getSystemInfo')
  await waitForMethod('getSystemInfo')
  await click('.methodActions button:first-child')
  await closed()
  await match('.traceRows code[title=getSystemInfo]')
  assert.equal(
    await shell(`!!document.querySelector('.traceRows code[title="device.base.getSystemInfo"]')`),
    false
  )
  await search('systeminfo')
  await match('.traceRows code[title="device.base.getSystemInfo"]')
  await search('')
  assert.deepEqual(await shell("window.larto.invoke('settings:get').then(s=>s.mockRules)"), before)
  for (const [prefix, target] of [
    ['授权设置', '[data-method=getSetting]'],
    ['device verification', '[data-method=startDeviceCredential]'],
    ['水印', '[data-method=checkWatermark]'],
    ['拨号', '[data-method=makePhoneCall]'],
    ['dial', '[data-method=makePhoneCall]'],
    ['邮箱', '[data-method=mailto]'],
    ['tt.onRightNav', '[data-event=onRightNavigationBarClick]'],
    ['tt.offCompass', '[data-event=onCompassChange]'],
    ['tt.getSystem', '[data-method=getSystemInfo]'],
    ['h5sdk.biz.util.sc', '[data-method="biz.util.scan"]']
  ]) {
    await click('.quickTrigger')
    await input('.quickField input', prefix)
    await match('#quick-methods[aria-selected=true]')
    await click('#quick-methods')
    await match('.methodDetails' + target)
    assert.equal(await shell("document.querySelector('.methodsHeader input').value"), prefix)
    await dismiss()
    await closed()
  }
  console.log('quick-prefix-verified')
  await click('.quickTrigger')
  await input('.quickField input', 'tt.stopAccelerometer')
  await match('#quick-methods[aria-selected=true]')
  await click('#quick-methods')
  await waitForMethod('enableAccelerometer')
  await match('[data-call="tt.stopAccelerometer"][aria-pressed=true]')
  await click('.methodActions .primary')
  await match('#rule-re-0')
  assert.deepEqual(
    await shell(
      "['rule-method','rule-key-0','rule-re-0','rule-sample'].map(id=>document.getElementById(id).value)"
    ),
    ['enableAccelerometer', 'enable', '^false$', '{"enable":false}']
  )
  await click('.ruleEditor .mockProbe button')
  await match('.ruleEditor output[data-kind=hit]')
  await click('[data-result=fail]')
  await click('#rule-save')
  await closed()
  try {
    await until(
      async () =>
        (await invoke('enableAccelerometer', { enable: false })).errMsg ===
        'enableAccelerometer:fail',
      'matching stop rule'
    )
    assert.equal(
      (await invoke('enableAccelerometer', { enable: true })).errMsg,
      'enableAccelerometer:ok'
    )
    await click('.traceMethods')
    await lookup('tt.stopAccelerometer')
    await waitForMethod('enableAccelerometer')
    await click('.methodActions button:first-child')
    await closed()
    await match('.traceRows [data-route=rule] code[title=enableAccelerometer]')
    assert.equal(
      await shell(
        "!!document.querySelector('.traceRows [data-route=shell] code[title=enableAccelerometer]')"
      ),
      false
    )
    await search('tt.startAccelerometer')
    await match('.traceRows [data-route=shell] code[title=enableAccelerometer]')
    assert.equal(
      await shell(
        "!!document.querySelector('.traceRows [data-route=rule] code[title=enableAccelerometer]')"
      ),
      false
    )
    await click('.traceMethods')
    await lookup('tt.showLoading')
    await waitForMethod('showToast')
    await match('[data-call="tt.showLoading"][aria-pressed=true]')
    await click('.methodActions .primary')
    await match('#rule-re-0')
    assert.deepEqual(
      await shell(
        "['rule-method','rule-key-0','rule-re-0','rule-sample'].map(id=>document.getElementById(id).value)"
      ),
      ['showToast', 'icon', '^loading$', '{"icon":"loading"}']
    )
    await click('[data-result=fail]')
    await click('#rule-save')
    await closed()
    assert.equal(
      (await invoke('showToast', { title: 'ok', icon: 'success', duration: 100 })).errMsg,
      'showToast:ok'
    )
    await until(
      async () =>
        (await invoke('showToast', { title: 'wait', icon: 'loading', duration: 100 })).errMsg ===
        'showToast:fail',
      'only intercept loading'
    )
    await search('tt.showLoading')
    await match('.traceRows [data-route=rule] code[title=showToast]')
    assert.equal(
      await shell(
        "!!document.querySelector('.traceRows [data-route=shell] code[title=showToast]')"
      ),
      false
    )
    await search('showToast')
    await match('.traceRows [data-route=shell] code[title=showToast]')
    await click('.quickTrigger')
    await click('#quick-mocks')
    await input('#mock-method', 'tt.requestAccess')
    await click('.mockProbe button')
    await match('.mockProbe output[data-kind=realAuth]')
    await input('#mock-method', 'tt.stopAccelerometer')
    await input('#mock-params', '{}')
    await click('.mockProbe button')
    await match('.mockProbe output[data-kind=hit]')
    await click('#add-mock-rule')
    await match('#mock-methods option[value="biz.util.scan"]')
    await match('#mock-methods option[value="h5sdk.biz.util.scan"]')
    assert.equal(
      await shell('!!document.querySelector(\'#mock-methods option[value="h5sdk.config"]\')'),
      false
    )
    await input('#rule-method', 'h5sdk.biz.util.scan')
    await match('.sdkMapping button')
    await click('.sdkMapping button')
    assert.equal(await shell("document.querySelector('#rule-method').value"), 'biz.util.scan')
    await input('#rule-method', 'h5sdk.config')
    await match('#rule-save:disabled')
    assert.equal(await shell("!!document.querySelector('.sdkMapping button')"), false)
    await input('#rule-method', 'tt.startAccelerometer')
    await match('.sdkMapping button')
    await click('.sdkMapping button')
    await match('#rule-re-0')
    assert.equal(await shell("document.querySelector('#rule-re-0').value"), '^true$')
    await input('#rule-method', 'tt.stopAccelerometer')
    await click('.sdkMapping button')
    assert.equal(await shell("document.querySelector('#rule-re-0').value"), '^false$')
    assert.deepEqual(await shell("JSON.parse(document.querySelector('#rule-sample').value)"), {
      enable: false
    })
    await input('#rule-re-0', '^custom$')
    await input('#rule-method', 'tt.startAccelerometer')
    await match('.mockReplace')
    assert.equal(await shell("document.querySelector('#rule-re-0').value"), '^custom$')
    await click('.sdkMapping button')
    assert.equal(await shell("document.querySelector('#rule-re-0').value"), '^true$')
    await input('#rule-method', 'tt.showLoading')
    await click('.sdkMapping button')
    assert.equal(await shell("document.querySelector('#rule-key-0').value"), 'icon')
    assert.deepEqual(await shell("JSON.parse(document.querySelector('#rule-sample').value)"), {
      icon: 'loading'
    })
    await click('#add-condition')
    await input('#rule-key-1', 'page')
    await input('#rule-re-1', '^home$')
    await input('#rule-sample', '{"icon":"loading","page":"home"}')
    await input('#rule-method', 'tt.offLocationChange')
    await match('.ruleEditor .mockListener button')
    await click('.ruleEditor .mockListener button')
    assert.deepEqual(
      await shell(
        "['rule-method','rule-key-0','rule-re-0','rule-key-1','rule-sample'].map(id=>document.getElementById(id)?.value??null)"
      ),
      ['startLocationUpdate', 'page', '^home$', null, '{"page":"home"}']
    )

    await dismiss()
    await match('#rule-confirm')
    await click('#rule-confirm')
    await match('#add-mock-rule')
    await dismiss()
    await closed()
    const name = 'device.notification.vibrate'
    const literal = 'h5sdk.' + name
    const pair = [literal, name].map((apiName, i) => ({
      apiName,
      response: { status: 'fail', data: [{ json: { row: i + 1 } }] }
    }))
    await settings({ mockRules: pair })
    await until(
      async () => (await invoke(literal)).row === 1 && (await invoke(name)).row === 2,
      'exact bridge names'
    )
    await click('.quickTrigger')
    await click('#quick-mocks')
    await match('#probe-methods option[value="h5sdk.biz.util.scan"]')
    await match('#probe-methods option[value="h5sdk.config"]')
    const checkMatch = async (row) => {
      await click('.mockProbe button[type=submit]')
      await match('.mockProbe output[data-kind=hit] pre')
      assert.equal(
        JSON.parse(await shell("document.querySelector('.mockProbe pre').textContent")).row,
        row
      )
    }
    await match('.mockOrder .mockMethod')
    await click('.mockOrder .mockMethod')
    await match('.sdkMapping[data-literal=true]')
    await checkMatch(1)
    await click('.sdkMapping button')
    await match('.sdkMapping[data-literal=false]')
    await checkMatch(2)
    await click('.sdkMapping button')
    await checkMatch(1)
    await settings({ mockRules: [pair[1]] })
    await match('.sdkMapping[data-literal=false]')
    await checkMatch(2)
    await settings({ mockRules: pair })
    await match('.mockOrder li:nth-child(2)')
    await input('#mock-method', 'tt.onAccelerometerChange')
    await match('.mockProbe .mockListener button')
    await match('.mockProbe button[type=submit]:disabled')
    await click('.mockProbe .mockListener button')
    assert.equal(await shell("document.querySelector('#mock-method').value"), 'enableAccelerometer')
    await input('#mock-method', '  ' + literal + '  ')
    await match('.sdkMapping button')
    await input('#mock-method', '')
    await input('#mock-method', literal)
    await checkMatch(2)
    await dismiss()
    await closed()
    const stored = await shell(
      "window.larto.invoke('settings:get').then(s=>s.mockRules.map(r=>r.apiName))"
    )
    assert.deepEqual(stored, [literal, name])
    console.log('mock-probe-verified', source)
    console.log('legacy-catalog-verified', source)
  } finally {
    await settings({ mockRules: before })
    await until(
      async () =>
        (await invoke('enableAccelerometer', { enable: false })).errMsg ===
        'enableAccelerometer:ok',
      'restore driver rules'
    )
    await search('')
  }
  assert.equal(await page('window.catalogDraft'), 'untouched')
  await verifyContactCalls({
    shell,
    page,
    invoke,
    settings,
    search,
    click,
    match,
    dismiss,
    closed,
    until,
    before,
    readClipboard
  })
  console.log('contact-fields-verified', source)
  await verifyAccessCalls({
    shell,
    page,
    invoke,
    settings,
    search,
    click,
    match,
    until,
    before,
    source
  })
  console.log('access-review-verified', source)
  console.log('method-catalog-verified', source)
}

async function verifyContactCalls({
  shell,
  page,
  invoke,
  settings,
  search,
  click,
  match,
  dismiss,
  closed,
  until,
  before,
  readClipboard
}) {
  await shell(`{
    window.contactPackets=[]
    window.collectContact=e=>{
      const msg=e.args[0]
      if (['makePhoneCall','mailto'].includes(msg?.method)) contactPackets.push(msg)
    }
    document.querySelector('webview').addEventListener('ipc-message',collectContact)
  }`)
  try {
    const data = {
      to: 'private-contact',
      cc: ['private-contact', 3],
      subject: 'private-contact',
      body: 123,
      custom: 'private-contact'
    }
    assert.equal((await invoke('mailto', data)).errMsg, 'mailto:ok')
    await search('邮件')
    await match('.traceRows code[title=mailto]')
    await click('.traceRows code[title=mailto]')
    await match('.contactCheck [data-field=to][data-issue=list]')
    await match('.contactCheck [data-field=cc][data-issue=list]')
    await match('.contactCheck [data-field=body][data-issue=text]')
    assert(
      !(await shell(
        "document.querySelector('.traceDetail').textContent.includes('private-contact')"
      ))
    )
    await click('.contactCheck button')
    await match('.methodDetails[data-method=mailto] .contactCopy')
    await click('.contactCopy')
    await until(() => readClipboard()?.includes('"bcc"'), 'copy mail template')
    assert.deepEqual(JSON.parse(readClipboard()), {
      to: [],
      cc: [],
      bcc: [],
      subject: '',
      body: ''
    })
    await dismiss()
    await closed()
    assert.equal((await invoke('makePhoneCall')).errMsg, 'makePhoneCall:ok')
    await search('拨号')
    await match('.traceRows code[title=makePhoneCall]')
    await click('.traceRows code[title=makePhoneCall]')
    await match('.contactCheck [data-field=phoneNumber][data-issue=missing]')
    const fixed = await shell('contactPackets.splice(0)')
    assert.deepEqual(
      fixed.map((m) => [m.method, m.params, m.url, m.contact]),
      [
        ['mailto', {}, '', ['text', 'other', 'missing', 'text', 'other']],
        ['makePhoneCall', {}, '', ['missing']]
      ]
    )
    assert(!JSON.stringify(fixed).includes('private-contact'))
    const rule = {
      apiName: 'makePhoneCall',
      enable: true,
      paramRules: [{ name: 'phoneNumber', regExp: '^private-' }],
      response: { status: 'fail', data: [] }
    }
    await settings({ mockRules: [rule] })
    await until(
      async () =>
        (await invoke('makePhoneCall', { phoneNumber: 'private-contact' })).errMsg ===
        'makePhoneCall:fail',
      'saved phone rule'
    )
    await match('.traceRows [data-route=rule] code[title=makePhoneCall]')
    await click('.traceRows [data-route=rule] code[title=makePhoneCall]')
    await match('.contactCheck[data-issues=false]')
    await match('.traceEditRule')
    assert.equal(
      (await invoke('makePhoneCall', { phoneNumber: 'different' })).errMsg,
      'makePhoneCall:ok'
    )
    const order = await page(`(async()=>{
      const out=[]
      const call=(name,params)=>WebViewJavascriptBridge.callHandler(name,params,r=>out.push(r.errMsg))
      call('$syncMockList',{mockList:[{apiName:'mailto',paramRules:[{name:'body',regExp:'^private-'}],response:{status:'fail'}}]})
      call('mailto',{to:['private-contact'],body:'private-contact'})
      call('$mockListUpdated',{mockList:[]})
      out.push('returned')
      await Promise.resolve()
      out.push('microtask')
      await new Promise(resolve=>setTimeout(resolve,0))
      return out
    })()`)
    assert.deepEqual(order, [
      'returned',
      'microtask',
      '$syncMockList:ok',
      'mailto:fail',
      '$mockListUpdated:ok'
    ])
    await search('email')
    await match('.traceRows [data-route=pageRule] code[title=mailto]')
    await click('.traceRows [data-route=pageRule] code[title=mailto]')
    await match('.contactCheck[data-issues=false]')
    assert(!(await shell("!!document.querySelector('.traceEditRule')")))
    const packets = await shell('contactPackets')
    assert(!JSON.stringify(packets).includes('private-contact'))
    assert(packets.some((m) => m.kind === 'ruleHit' && !m.pageRule && m.contact[0] === 'text'))
    assert.deepEqual(packets.find((m) => m.kind === 'ruleHit' && m.pageRule)?.contact, [
      'strings',
      'missing',
      'missing',
      'missing',
      'text'
    ])
  } finally {
    await shell(
      "document.querySelector('webview').removeEventListener('ipc-message',collectContact);delete window.collectContact;delete window.contactPackets;void 0"
    )
    await settings({ mockRules: before })
    await search('')
  }
}

async function verifyAccessCalls({
  shell,
  page,
  invoke,
  settings,
  search,
  click,
  match,
  until,
  before,
  source
}) {
  const names = () =>
    shell("[...document.querySelectorAll('.traceRows button code')].map(e=>e.title)")
  await click('.traceActions button:last-child')
  await match('.traceEmpty')
  await shell(`{
    window.accessPackets=[]
    window.collectAccess=e=>{
      const msg=e.args[0]
      if (['authorize','startDeviceCredential','getUserInfo','getSetting','openSetting'].includes(msg?.method)) accessPackets.push(msg)
    }
    document.querySelector('webview').addEventListener('ipc-message',collectAccess)
  }`)
  try {
    assert.equal(
      (await invoke('authorize', { scope: ' ', unknown: 'private-access' })).errMsg,
      'authorize:ok'
    )
    await match('.traceRows code[title=authorize]')
    await click('.traceRows code[title=authorize]')
    await match('.traceDetail [data-simulated=true]')
    await match('.accessDetails[data-source=fixed] [data-field=scope]')
    await click('.traceContext')
    await match('.traceLoadAccess[aria-pressed=true]')
    await match('.traceLoadAuth:disabled')
    await match('.accessNoAuth')
    await click('.traceBack')
    await match('.traceActions input[type=search]')
    assert.equal((await invoke('config')).errorCode, 99991691)
    await invoke('getNetworkType')
    await invoke('getUserInfo', { withCredentials: false, custom: 'private-access' })
    await invoke('getSetting')
    assert.equal((await invoke('requestAuthCode')).errorCode, 99991691)
    await invoke('openSetting')
    assert.equal((await invoke('requestAccess')).errorCode, 99991691)
    await match('.traceRows code[title=requestAccess]')
    await match('.tracePanel[data-source=' + source + ']')
    await click('.traceRows code[title=getUserInfo]')
    await match('.accessDetails .accessWarning')
    await search('授权设置')
    await until(async () => (await names()).length === 2, 'both permission settings calls')
    assert.deepEqual(await names(), ['openSetting', 'getSetting'])
    await click('.traceRows code[title=getSetting]')
    await click('.traceContext')
    await match('.traceLoadAccess[aria-pressed=true]')
    assert.deepEqual(await names(), [
      'authorize',
      'config',
      'getUserInfo',
      'getSetting',
      'requestAuthCode',
      'openSetting',
      'requestAccess'
    ])
    await click('.traceLoadAuth')
    await match('.traceLoadAuth[aria-pressed=true]')
    assert.deepEqual(await names(), ['config', 'requestAuthCode', 'requestAccess'])
    await match('.traceRows [aria-pressed=true] code[title=requestAuthCode]')
    await shell(
      "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))"
    )
    await match('.traceRows [aria-pressed=true] code[title=getSetting]')
    assert.equal(await shell("document.querySelector('.traceActions input').value"), '授权设置')
    const fixed = await shell('accessPackets.splice(0)')
    assert.deepEqual(
      fixed.map((m) => [m.method, m.params, m.url, m.accessInput]),
      [
        ['authorize', {}, '', 'blank'],
        ['getUserInfo', {}, '', 'supplied'],
        ['getSetting', {}, '', 'none'],
        ['openSetting', {}, '', 'none']
      ]
    )
    assert(!JSON.stringify(fixed).includes('private-access'))
    await search('设备验证')
    const rule = {
      apiName: 'startDeviceCredential',
      enable: true,
      paramRules: [{ name: 'authContent', regExp: '^private-' }],
      response: { status: 'fail', data: [] }
    }
    await settings({ mockRules: [rule] })
    await until(
      async () =>
        (await invoke('startDeviceCredential', { authContent: 'private-access' })).errMsg ===
        'startDeviceCredential:fail',
      'saved credential rule'
    )
    await match('.traceRows [data-route=rule] code[title=startDeviceCredential]')
    await click('.traceRows [data-route=rule] code[title=startDeviceCredential]')
    await match('.accessDetails[data-source=rule]')
    await match('.traceEditRule')
    assert.equal((await invoke('startDeviceCredential')).result, true)
    await match('.traceRows [data-route=fixed] code[title=startDeviceCredential]')
    await click('.traceRows [data-route=fixed] code[title=startDeviceCredential]')
    await match('.accessDetails [data-field=authContent]')
    const order = await page(`(async()=>{
      const out=[]
      const call=(name,params)=>WebViewJavascriptBridge.callHandler(name,params,r=>out.push(r.errMsg))
      call('$syncMockList',{mockList:[{apiName:'authorize',paramRules:[{name:'scope',regExp:'^private-'}],response:{status:'fail'}}]})
      call('authorize',{scope:'private-access'})
      call('$mockListUpdated',{mockList:[]})
      out.push('returned')
      await Promise.resolve()
      out.push('microtask')
      await new Promise(resolve=>setTimeout(resolve,0))
      return out
    })()`)
    assert.deepEqual(order, [
      'returned',
      'microtask',
      '$syncMockList:ok',
      'authorize:fail',
      '$mockListUpdated:ok'
    ])
    await search('申请权限')
    await match('.traceRows [data-route=pageRule] code[title=authorize]')
    await click('.traceRows [data-route=pageRule] code[title=authorize]')
    await match('.accessDetails[data-source=pageRule]')
    assert(!(await shell("!!document.querySelector('.traceEditRule')")))
    const packets = await shell('accessPackets')
    assert(!JSON.stringify(packets).includes('private-access'))
    assert.deepEqual(
      packets.filter((m) => m.kind === 'ruleHit').map((m) => [m.method, m.accessInput]),
      [
        ['startDeviceCredential', 'text'],
        ['authorize', 'text']
      ]
    )
  } finally {
    await shell(
      "document.querySelector('webview').removeEventListener('ipc-message',collectAccess);delete window.collectAccess;delete window.accessPackets;void 0"
    )
    await settings({ mockRules: before })
    await search('')
  }
}
