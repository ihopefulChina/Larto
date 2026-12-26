import assert from 'node:assert/strict'
import { createServer } from 'node:http'

// Same hostname and path, different ports. A substring search cannot separate
// a redirect's two origins or compute the retained activity of each one.
export async function verifyNetworkOrigins({
  page,
  shell,
  until,
  match,
  click,
  clear,
  readClipboard,
  engine
}) {
  const servers = []
  const serve = async (handler) => {
    const server = createServer((req, res) => {
      res.setHeader('access-control-allow-origin', '*')
      res.setHeader('cache-control', 'no-store')
      handler(req, res)
    })
    servers.push(server)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    return 'http://127.0.0.1:' + server.address().port
  }
  const read = () => shell("window.larto.invoke('network:read')")
  const key = (k) =>
    shell(
      "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:" +
        JSON.stringify(k) +
        ',bubbles:true,cancelable:true}))'
    )
  const search = (selector, text) =>
    shell(`(()=>{
    const el=document.querySelector(${JSON.stringify(selector)})
    el.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(text)})
    el.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  const rows = () =>
    shell("Array.from(document.querySelectorAll('.networkRows button'),b=>Number(b.dataset.id))")
  const origins = () =>
    shell("Array.from(document.querySelectorAll('.originRow'),b=>b.firstElementChild.textContent)")
  const first = '.originRow'
  try {
    const api = await serve((req, res) => res.writeHead(503).end('response-sentinel'))
    const site = await serve((req, res) => {
      if (req.url === '/jump')
        return res.writeHead(302, { location: api + '/stock?query-sentinel' }).end()
      res.end('ok')
    })
    const get = (url) => page('fetch(' + JSON.stringify(url) + ').then(r=>r.status)')
    await clear()
    await match('.networkEmpty')
    await click('.networkTabs [data-filter=all]')
    assert.equal(await get(site + '/stock'), 200)
    assert.equal(await get(site + '/jump'), 503)
    const report = await until(async () => {
      const report = await read()
      return report.rows.length === 3 && !report.summary.pending && report
    }, 'cross-origin redirect on two loopback ports')
    const failed = report.rows.find((r) => r.origin === api)
    assert.equal(failed.chain.count, 2)
    await search('.networkActions input', 'stock')
    await click('.networkTabs [data-filter=failed]')
    await match('.networkRows [data-id="' + failed.id + '"]')
    await click('.networkRows button')
    await click('.networkActions button[aria-pressed=false]')
    await match('.networkPaused')
    await click('.networkOriginsOpen')
    await match('.networkOrigins:not([hidden]) .originRow')
    assert.equal(await shell("document.querySelector('.networkOrigins').dataset.source"), engine)
    assert.deepEqual(await origins(), [api, site])
    assert.ok(
      await shell(
        "[...document.querySelectorAll('.originLine,.networkOrigins,.originTitle')].every(e=>e.scrollWidth<=e.clientWidth+1)"
      )
    )
    await click('.originHeader [data-sort=count]')
    await until(async () => (await origins())[0] === site, 'sort by count')
    await search('.originTitle input', new URL(api).port)
    await until(async () => (await origins()).length === 1, 'isolate origin by port')
    await click('#tab-console')
    assert.equal(await get(site + '/later'), 200)
    await click('#tab-network')
    await match('.networkOrigins:not([hidden]) .originRow')
    assert.deepEqual(await origins(), [api])
    await click(first)
    await match('.copyOrigin')
    assert.deepEqual(await rows(), [failed.id])
    await match('.networkRows [data-id="' + failed.id + '"][aria-pressed=true]')
    await click('.copyOrigin')
    await until(() => readClipboard()?.startsWith(api + ' · '), 'copy one origin')
    assert.doesNotMatch(readClipboard(), /stock|jump|sentinel/)
    assert.ok(!readClipboard().includes(site))
    await click('.networkHops button:first-child')
    await match('.networkRows [data-state=redirect][aria-pressed=true]')
    assert.deepEqual(await rows(), [failed.chain.firstId, failed.id])
    await key('Escape')
    await match('.copyOrigin')
    assert.deepEqual(await rows(), [failed.id])
    await key('Escape')
    await until(
      () => shell("document.activeElement.matches('.originRow')"),
      'focus original origin'
    )
    await key('Escape')
    await until(async () => (await origins()).length === 2, 'clear origin search')
    assert.deepEqual(await origins(), [site, api])
    await click(first)
    await match('.copyOrigin')
    assert.deepEqual(
      await rows(),
      report.rows
        .filter((r) => r.origin === site)
        .reverse()
        .map((r) => r.id)
    )
    await click('.seriesLongest')
    await key('Escape')
    await match('.networkOrigins:not([hidden])')
    await key('Escape')
    await match('.networkTabs [data-filter=failed][aria-pressed=true]')
    await match('.networkPaused')
    assert.equal(await shell("document.querySelector('.networkActions input').value"), 'stock')
    assert.deepEqual(await rows(), [failed.id])
    assert.equal(await shell("document.activeElement.matches('.networkOriginsOpen')"), true)
    await click('.networkActions button[aria-pressed=true]')
    await search('.networkActions input', '')
    await click('.networkTabs [data-filter=all]')
    await until(async () => (await rows()).length === 4, 'new requests after leaving snapshot')
    await click('.networkOriginsOpen')
    await match('.originRow')
    await click('#tab-console')
    await clear()
    await click('#tab-network')
    await match('.networkEmpty')
    assert.equal(await shell("!!document.querySelector('.networkOrigins,.copyOrigin')"), false)
    console.log('network-origins-verified', engine)
  } finally {
    for (const server of servers) {
      server.closeAllConnections()
      server.close()
    }
  }
}
