import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export async function verifyRuleEditor({
  win,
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
  await type('#rule-sample', '{"probe":"hit"}')
  await click('.ruleEditor .mockProbe button')
  await match('.ruleEditor output[data-kind=hit]')
  assert.match(
    await shell("document.querySelector('.ruleEditor output').textContent"),
    /#2.*Filtered/
  )
  const source = await until(
    () => shell("document.querySelector('.ruleEditor [data-source]')?.dataset.source"),
    'edit engine'
  )
  assert.equal(await shell("!!document.querySelector('.ruleWarning')"), false)
  assert.equal((await invoke('getNetworkType', { probe: 'hit' })).errorCode, 99991691)
  await click('#rule-save')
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
  await settings({ mockRules: base })
  console.log('rule-editor-verified', source)
}
