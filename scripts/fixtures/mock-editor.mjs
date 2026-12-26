import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export async function verifyRuleEditor({
  win,
  holdNextSave,
  failNextSave,
  shell,
  page,
  click,
  match,
  dismiss,
  until,
  invoke,
  settings,
  profile
}) {
  const read = () => shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
  const stored = () => JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).mockRules
  const type = async (selector, value) => {
    await match(selector)
    await shell(`(()=>{
      const field=document.querySelector('${selector}')
      field.focus()
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,${JSON.stringify(value)})
      field.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
  }
  const closeForm = () =>
    until(() => shell("!document.querySelector('.ruleEditor')"), 'rule form closed')
  const base = await read()
  await click('.traceMockRule')
  await match('#rule-method')
  assert.equal(await shell("document.querySelector('#rule-method').value"), 'getNetworkType')
  assert.equal(await shell("document.querySelector('#rule-body').value"), '{}')
  await match('.ruleWarning')
  for (const method of [
    'config',
    'requestAccess',
    'requestAuthCode',
    '$syncMockList',
    '$mockListUpdated'
  ]) {
    await type('#rule-method', method)
    await click('#rule-save')
    await match('#rule-method[aria-invalid=true]')
    assert.deepEqual(await read(), base)
  }
  await type('#rule-method', 'tt.onLocationChange()')
  await match('.ruleEditor .mockListener button')
  await match('#rule-save:disabled')
  await click('.ruleEditor .mockListener button')
  assert.equal(await shell("document.querySelector('#rule-method').value"), 'startLocationUpdate')
  await type('#rule-method', 'tt.onNetworkStatusChange')
  await match('.ruleEditor .sdkMapping:not(.mockListener) button')
  await type('#rule-method', 'getNetworkType')
  await type('#rule-name', 'Filtered')
  await shell(
    "document.querySelector('#rule-name').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,isComposing:true}))"
  )
  assert.equal(await shell("!!document.querySelector('#rule-confirm')"), false)
  await click('#add-condition')
  await type('#rule-key-0', 'probe')
  await type('#rule-re-0', '[')
  await click('#rule-save')
  await match('#rule-re-0[aria-invalid=true]')
  await type('#rule-re-0', '^h(?=it$)')
  await type('#rule-body', '{"nested":{"v":1e400}}')
  await click('#rule-save')
  await match('#rule-body[aria-invalid=true]')
  assert.deepEqual(stored(), base)
  await type('#rule-body', '{"z":1,"a":2}')
  for (const [sample, kind] of [
    ['{"probe":1,"probe":2}', 'duplicateKey'],
    ['{"id":9007199254740993}', 'precision']
  ]) {
    await type('#rule-sample', sample)
    await click('.ruleEditor .mockProbe button')
    await match('.ruleEditor output[data-kind=' + kind + ']')
    await match('#rule-sample[aria-invalid=true]')
  }
  await type('#rule-sample', '{}')
  await click('.ruleEditor .mockProbe button')
  await match('.ruleEditor [data-step=missing][data-draft=true]')
  await type('#rule-sample', '{"probe":"hit"}')
  await click('.ruleEditor .mockProbe button')
  await match('.ruleEditor output[data-kind=hit]')
  assert.match(
    await shell("document.querySelector('.ruleEditor output').textContent"),
    /#2.*Filtered/
  )
  await match('.ruleEditor [data-step=hit][data-draft=true]')
  await match('.ruleEditor [data-step=notReached]')
  const source = await until(
    () => shell("document.querySelector('.ruleEditor [data-source]')?.dataset.source"),
    'edit engine'
  )
  assert.equal(await shell("!!document.querySelector('.ruleWarning')"), false)
  assert.equal((await invoke('getNetworkType', { probe: 'hit' })).errorCode, 99991691)
  for (const interrupted of [true, false]) {
    const gate = holdNextSave()
    if (interrupted) failNextSave()
    await click('#rule-save')
    await gate.sent.promise
    win.webContents.send('shell:command', { type: 'openAbout' })
    await closeForm()
    win.webContents.send('shell:command', { type: 'openSettings' })
    await match('#rule-name:disabled')
    await match('#rule-save:disabled')
    assert.equal(await shell("document.querySelector('#rule-name').value"), 'Filtered')
    gate.resume.resolve()
    if (interrupted) {
      await match('#rule-name:enabled')
      await match('.ruleEditor .fieldValidation')
      assert.deepEqual(await read(), base)
      assert.deepEqual(stored(), base)
      assert.equal(await shell("document.querySelector('#rule-body').value"), '{"z":1,"a":2}')
    }
  }
  await closeForm()
  const order = () =>
    page(
      "new Promise(r=>WebViewJavascriptBridge.callHandler('getNetworkType',{probe:'hit'},v=>r(Object.keys(v).join(','))))"
    )
  const checkOrder = async (expected) => {
    await until(async () => (await order()) === expected + ',errMsg', 'updated keys in guest')
    for (const snapshot of [await read(), stored()])
      assert.equal(Object.keys(snapshot[1].response.data[0].json).join(','), expected)
  }
  // The old #2 moved to #3. Never open the newly inserted same-name rule from that hit.
  await match('.traceStaleRule')
  assert.equal(await shell("!!document.querySelector('.traceEditRule')"), false)
  await checkOrder('z,a')
  await match('.traceRows [data-route=rule][data-state=ok]')
  await click('.traceRows [data-route=rule][data-state=ok]')
  await match('.traceEditRule')
  await click('.traceEditRule')
  await match('#rule-name')
  assert.deepEqual(
    await shell(
      "['name','method','key-0','re-0','sample'].map(k=>document.querySelector('#rule-'+k).value)"
    ),
    ['Filtered', 'getNetworkType', 'probe', '^h(?=it$)', '']
  )
  assert.equal(
    await shell("Object.keys(JSON.parse(document.querySelector('#rule-body').value)).join(',')"),
    'z,a'
  )
  await type('#rule-body', '{"a":2,"z":1}')
  await click('#rule-save')
  await closeForm()
  await match('.traceStaleRule')
  await checkOrder('a,z')
  assert.deepEqual((await read()).slice(2), base.slice(1))
  assert.equal((await invoke('getNetworkType', { probe: 'miss' })).errMsg, 'getNetworkType:fail')
  console.log('trace-rule-target-verified')
  await match('.traceDebug')
  await click('.traceDebug')
  const edit = async () => {
    await match('.mockOrder li:nth-child(2) .mockEdit')
    await click('.mockOrder li:nth-child(2) .mockEdit')
    await match('#rule-name')
  }
  await edit()
  await type('#rule-name', 'Not committed')
  win.webContents.send('shell:command', { type: 'openAbout' })
  await closeForm()
  win.webContents.send('shell:command', { type: 'openSettings' })
  await match('#rule-name')
  assert.equal(await shell("document.querySelector('#rule-name').value"), 'Not committed')
  assert.equal((await read())[1].ruleName, 'Filtered')
  await dismiss()
  await match('#rule-confirm')
  await click('#rule-confirm')
  await closeForm()
  assert.equal((await read())[1].ruleName, 'Filtered')
  await edit()
  await click('#rule-remove')
  await match('#rule-confirm')
  await click('#rule-confirm')
  await closeForm()
  assert.deepEqual(await read(), base)
  assert.deepEqual(stored(), base)
  await click('#add-mock-rule')
  await type('#rule-method', 'getNetworkType')
  const external = [...base, { apiName: 'localTest' }]
  await settings({ mockRules: external })
  await match('#rule-save:disabled')
  await dismiss()
  await match('#rule-confirm')
  await click('#rule-confirm')
  await closeForm()
  assert.equal((await read()).at(-1).apiName, 'localTest')
  const bad = { apiName: 'oldRule', paramRules: [{ name: 'p', regExp: '[' }] }
  await settings({ mockRules: [bad] })
  await until(
    () => shell("document.querySelector('.mockMethod')?.textContent.includes('oldRule')"),
    'legacy rule'
  )
  await click('.mockOrder input')
  await until(async () => (await read())[0].enable === false, 'disable invalid legacy filter')
  await match('.mockEdit:enabled')
  await click('.mockEdit')
  await type('#rule-re-0', '^ok$')
  await click('#rule-save')
  await closeForm()
  assert.equal((await read())[0].paramRules[0].regExp, '^ok$')
  const select = { apiName: 'getNetworkType', paramRules: [{ name: 'page', regExp: '^order$' }] }
  await settings({
    mockRules: [
      { ...select, ruleName: 'Online' },
      { apiName: 'scanCode', ruleName: 'Keep this row' },
      {
        ...select,
        ruleName: 'Offline',
        response: { status: 'fail', data: [{ json: { errorCode: 1014 } }] }
      },
      {
        apiName: 'getNetworkType',
        ruleName: 'Other pages',
        response: { data: [{ json: { other: true } }] }
      }
    ]
  })
  await match('.mockOrder li:nth-child(3)[data-kind=shadowed] .mockPrefer:enabled')
  const call = () => invoke('getNetworkType', { page: 'order' })
  assert.equal((await call()).errMsg, 'getNetworkType:ok')
  const prefer = '.mockOrder li:nth-child(3) .mockPrefer'
  await click(prefer)
  await until(async () => (await call()).errorCode === 1014, 'priority exchanged')
  assert.deepEqual(
    stored().map((r) => r.ruleName),
    ['Offline', 'Keep this row', 'Online', 'Other pages']
  )
  assert.equal((await invoke('getNetworkType', { page: 'search' })).other, true)
  await match('.mockDuplicate:enabled')
  await click('.mockDuplicate')
  await match('#rule-name')
  assert.equal(await shell("document.querySelector('#rule-re-0').value"), '^order$')
  await type('#rule-name', 'Timeout')
  await type('#rule-body', '{"errorCode":408}')
  await type('#rule-sample', '{"page":"order"}')
  await click('.ruleEditor .mockProbe button')
  await match('.ruleEditor output[data-kind=hit]')
  assert.match(
    await shell("document.querySelector('.ruleEditor output').textContent"),
    /#1.*Timeout/
  )
  assert.equal((await call()).errorCode, 1014)
  const planner = await until(
    () => shell("document.querySelector('.ruleEditor [data-source]')?.dataset.source"),
    'matching conditions'
  )
  await click('#rule-save')
  await closeForm()
  await until(async () => (await call()).errorCode === 408, 'active variant')
  assert.equal(stored()[1].response.data[0].json.errorCode, 1014)
  // The bulk JSON panel was never opened. A failed preference swap must
  // retain a visible, editable draft and leave live rules alone.
  const next = '.mockOrder li:nth-child(4) .mockPrefer'
  await match(next + ':enabled')
  failNextSave()
  await click(next)
  await match('#mock-rules-error')
  assert.equal((await call()).errorCode, 408)
  const pending = await shell("document.querySelector('#set-mock-rules').value")
  assert.equal(JSON.parse(pending)[0].ruleName, 'Online')
  await type('#set-mock-rules', pending + ' ')
  await match('#set-mock-rules:not([aria-invalid=true])')
  await match('#apply-mock-draft:enabled')
  await click('#apply-mock-draft')
  await until(async () => (await call()).errMsg === 'getNetworkType:ok', 'retry variant')
  assert.equal(stored()[0].ruleName, 'Online')
  await match('#toggle-mock-json:enabled')
  await click('#toggle-mock-json')
  await match(next + ':enabled')
  failNextSave()
  await click(next)
  await match('#mock-rules-error')
  await click('#discard-mock-draft')
  await match('#add-mock-rule:enabled')
  assert.equal((await call()).errMsg, 'getNetworkType:ok')
  assert.deepEqual(await read(), stored())
  console.log('mock-cases-verified', planner)
  const original = await read()
  const testRule = {
    apiName: 'getNetworkType',
    ruleName: 'Batch only',
    response: { status: 'fail', data: [{ json: { errorCode: 709 } }] }
  }
  const incoming = JSON.stringify([original[0], testRule, testRule])
  const apply = '#apply-mock-draft:enabled'
  if (!(await shell("!!document.querySelector('#set-mock-rules')")))
    await click('#toggle-mock-json')
  await type('#set-mock-rules', '[]')
  await shell(
    "document.querySelector('#set-mock-rules').dispatchEvent(new FocusEvent('focusout',{bubbles:true}))"
  )
  await match(apply)
  await click(apply)
  await match('#confirm-replace-mocks')
  assert.deepEqual(await read(), original)
  assert.equal((await call()).errMsg, 'getNetworkType:ok')
  await click('#cancel-replace-mocks')
  await type('#set-mock-rules', incoming)
  await match(apply)
  const sourceBatch = await shell("document.querySelector('.mockBatchReport').dataset.source")
  await click('[data-mode=append]')
  await match('[data-mode=append][aria-pressed=true]')
  await match('.mockBatchReport .mockLoss')
  await click('#settings-tab-general')
  await match('#settings-panel-general')
  await dismiss()
  await until(() => shell("!document.querySelector('.modal')"), 'keep JSON when settings close')
  assert.deepEqual(await read(), original)
  assert.deepEqual(stored(), original)
  win.webContents.send('shell:command', { type: 'openSettings' })
  await match('[data-mode=append][aria-pressed=true]')
  await match(apply)
  assert.equal(await shell("document.querySelector('#set-mock-rules').value"), incoming)
  const gate = holdNextSave()
  failNextSave()
  await click(apply)
  await gate.sent.promise
  win.webContents.send('shell:command', { type: 'openAbout' })
  await match('.about')
  win.webContents.send('shell:command', { type: 'openSettings' })
  await match('#set-mock-rules:read-only')
  await match('#discard-mock-draft:disabled')
  await match('#apply-mock-draft:disabled')
  gate.resume.resolve()
  await match('#mock-rules-error')
  await match(apply)
  assert.deepEqual(stored(), original)
  await click(apply)
  await match('#add-mock-rule:enabled')
  const appended = await read()
  assert.equal(appended.length, original.length + 1)
  assert.deepEqual(appended.slice(0, -1), original)
  assert.equal(appended.at(-1).ruleName, testRule.ruleName)
  assert.deepEqual(stored(), appended)
  assert.equal((await call()).errMsg, 'getNetworkType:ok')
  console.log('batch-editor-verified', sourceBatch)
  await settings({ mockRules: base })
  console.log('rule-editor-verified', source)
}
