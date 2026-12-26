import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'

// Exercise the very first inline call, before the renderer can answer ready.
// Both projects run on the same loopback address with different ports.
export async function verifyMockSites({ guest, shell, page, until }) {
  const previous = guest.getURL()
  const read = () => shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
  const save = (rules) =>
    shell(
      "window.larto.invoke('settings:set',{mockRules:" + JSON.stringify(rules) + '}).then(()=>true)'
    )
  const initial = await read()
  const call =
    "new Promise(resolve=>WebViewJavascriptBridge.callHandler('getNetworkType',{},r=>resolve(r.marker||'live')))"
  const servers = []
  const start = async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
      res.end('<script>window.first=' + call + '</script><title>Mock</title>')
    }).listen(0, '127.0.0.1')
    servers.push(server)
    await once(server, 'listening')
    return 'http://127.0.0.1:' + server.address().port
  }
  const click = async (selector) => {
    await until(
      () => shell(`!!document.querySelector('${selector}:enabled')`),
      'enabled ' + selector
    )
    await shell(`document.querySelector('${selector}').click()`)
  }
  const select = (id, value) =>
    shell(`(()=>{
    const field=document.getElementById('${id}')
    field.value=${JSON.stringify(value)}
    field.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  const row = (marker) => ({
    apiName: 'getNetworkType',
    ruleName: marker,
    response: { data: [{ json: { marker } }] }
  })
  try {
    const a = await start(),
      b = await start()
    await save([{ ...row('Service B'), origin: b }, row('Service A')])
    await guest.loadURL(a + '/home?private#tab')
    assert.equal(await page('window.first'), 'Service A')
    await until(
      () => shell("document.querySelector('#mock-test-origin')?.value===" + JSON.stringify(a)),
      'current origin without path'
    )
    await click('.mockOrder li:nth-child(2) .mockEdit')
    await until(() => shell("!!document.querySelector('#rule-origin')"), 'scope editor')
    assert.equal(await shell("document.querySelector('#rule-origin').value"), '')
    await select('rule-origin', a)
    const source = await until(
      () => shell("document.querySelector('.ruleEditor [data-source]')?.dataset.source"),
      'scoped plan source'
    )
    await guest.loadURL(b + '/home')
    assert.equal(await page('window.first'), 'Service B')
    await until(
      () =>
        shell(
          "Array.from(document.querySelector('#rule-origin').options).some(o=>o.value===" +
            JSON.stringify(b) +
            ')'
        ),
      'new site in editor'
    )
    assert.equal(await shell("document.querySelector('#rule-origin').value"), a)
    await click('.ruleEditor .mockProbe button')
    await until(
      () => shell("document.querySelector('.ruleEditor output')?.textContent.includes('#2')"),
      'draft origin and row'
    )
    await select('rule-test-origin', b)
    await until(() => shell("!document.querySelector('.ruleEditor output')"), 'retire draft result')
    await click('.ruleEditor .mockProbe button')
    await until(
      () =>
        shell("!!document.querySelector('.ruleEditor [data-step=notReached][data-draft=true]')"),
      'earlier rule wins on B'
    )
    assert.equal(await shell("document.querySelector('#rule-origin').value"), a)
    await click('#rule-save')
    await until(async () => (await read())[1]?.origin === a, 'save pinned site')
    await until(
      () => shell("document.querySelectorAll('.mockOrder .mockSite').length===2"),
      'both sites listed'
    )
    await click('.mockOrder li:nth-child(2) .mockMethod')
    await click('.mockProbe button[type=submit]')
    await until(
      () => shell("document.querySelector('.mockProbe pre')?.textContent.includes('Service A')"),
      'try A from B'
    )
    await select('mock-test-origin', b)
    await until(() => shell("!document.querySelector('.mockProbe pre')"), 'retire old test result')
    await click('.mockProbe button[type=submit]')
    await until(
      () => shell("document.querySelector('.mockProbe pre')?.textContent.includes('Service B')"),
      'try B'
    )
    const saved = await read()
    await save([saved[1]])
    await until(
      () =>
        shell(
          "document.querySelectorAll('.mockOrder li').length===1 && !document.querySelector('.mockSteps') && !!document.querySelector('webview')"
        ),
      'retire old row numbers before rendering the shorter list'
    )
    await until(async () => (await page(call)) === 'live', 'empty hot update on B')
    await guest.loadURL(a + '/again')
    assert.equal(await page('window.first'), 'Service A')
    await save([{ ...saved[0], origin: a }])
    await until(async () => (await page(call)) === 'Service B', 'site changed on A')
    await guest.loadURL(b + '/again')
    assert.equal(await page('window.first'), 'live')
    await assert.rejects(save([{ ...saved[0], origin: b + '/path' }]), /Invalid mock rule origin/)
    assert.equal((await read())[0].origin, a)
    console.log('mock-sites-verified ' + source)
  } finally {
    for (const server of servers) server.close()
    await save(initial)
    await guest.loadURL(previous)
  }
}
