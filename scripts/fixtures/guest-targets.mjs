import assert from 'node:assert/strict'
import { verifyGuestRoutes } from './guest-routes.mjs'
import { BrowserWindow } from 'electron'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

// Count requests in the local server so a silent GET, duplicate or extra
// BrowserWindow cannot pass just because the address bar changed.
export async function verifyGuestTargets({ guest, shell, page, until, target }) {
  const received = []
  const server = createServer(async (req, res) => {
    if (req.url === '/lost') return req.socket.destroy()
    if (req.url === '/received') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      received.push({
        method: req.method,
        ref: req.headers.referer,
        origin: req.headers.origin,
        contentType: req.headers['content-type'],
        body: Buffer.concat(chunks).toString()
      })
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(
      '<!doctype html><form method="post" target="_blank" action="/received"><input name="x" value="case+表单"><input name="x" value="two"><button>submit</button></form>'
    )
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const origin = 'http://127.0.0.1:' + server.address().port
  const start = origin + '/start'
  const windows = BrowserWindow.getAllWindows().length
  const go = async (script) => {
    await guest.loadURL(start)
    const n = received.length
    await guest.executeJavaScript('(()=>{const f=document.forms[0];' + script + '})()', true)
    await until(
      () => received.length > n && !guest.isLoading() && guest.getURL() === origin + '/received',
      'single-window navigation'
    )
    assert.equal(received.length, n + 1)
    assert.equal(BrowserWindow.getAllWindows().length, windows)
    return received[n]
  }
  try {
    assert.ok(await shell("document.querySelector('webview').allowpopups"))
    const encoded = await go('f.requestSubmit()')
    assert.equal(encoded.method, 'POST')
    assert.equal(encoded.origin, origin)
    assert.equal(encoded.ref, start)
    assert.equal(encoded.body, 'x=case%2B%E8%A1%A8%E5%8D%95&x=two')
    const native = await go(
      "f.enctype='text/plain';f.target='_self';const b=f.querySelector('button');b.formTarget='_blank';b.click()"
    )
    assert.equal(native.contentType, 'text/plain')
    assert.equal(native.origin, origin)
    assert.equal(native.body, 'x=case+表单\r\nx=two\r\n')
    const scripted = await go('f.submit()')
    assert.equal(scripted.method, 'POST')
    assert.equal(scripted.body, encoded.body)
    assert.equal(scripted.ref, start)
    const empty = await go("f.innerHTML='';f.submit()")
    assert.equal(empty.method, 'POST')
    assert.equal(empty.body, '')
    const multi = await go("f.enctype='multipart/form-data';f.submit()")
    assert.equal(multi.method, 'POST')
    const boundary = /^multipart\/form-data; boundary=([\w-]+)$/.exec(multi.contentType)?.[1]
    assert.ok(boundary)
    assert.equal(multi.body.split('--' + boundary).length, 4)
    assert.ok(multi.body.includes('case+表单'))
    const link = await go(
      "const a=document.createElement('a');a.href='/received';a.target='_blank';a.rel='noreferrer';a.click()"
    )
    assert.equal(link.ref, undefined)
    assert.equal(link.method, 'GET')
    const opened = await go("window.open('/received','_blank')")
    assert.equal(opened.ref, start)
    const rules = await shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
    await verifyGuestRoutes(page, rules)
    await shell("document.querySelector('[data-history=back]').click()")
    await until(() => guest.getURL() === start && !guest.isLoading(), 'back after window.open')
    await page(
      "document.forms[0].addEventListener('submit',e=>e.preventDefault());document.forms[0].requestSubmit()"
    )
    await sleep(60)
    assert.equal(await page('document.forms[0].target'), '_blank')
    await guest.executeJavaScript("void window.open('larto-unsupported://blocked','_blank')", true)
    await sleep(60)
    assert.equal(guest.getURL(), start)
    await verifyGuestRoutes(page, rules)
    assert.equal(received.length, 7)
    const report = await shell("window.larto.invoke('network:read')")
    assert.ok(report.rows.some((r) => r.path === '/received' && r.method === 'POST'))
    assert.doesNotMatch(JSON.stringify(report), /case%2B|case\+表单|WebKitFormBoundary/)
    await guest.executeJavaScript("void window.open('/lost','_blank')", true)
    await until(() => shell("!!document.querySelector('.guestLoadError')"), 'failed guest popup')
    assert.equal(BrowserWindow.getAllWindows().length, windows)
    await until(
      () => shell("!!document.querySelector('[data-history=back]:enabled')"),
      'history on failure'
    )
    await shell("document.querySelector('[data-history=back]').click()")
    await until(() => guest.getURL() === start && !guest.isLoading(), 'return after failure')
    await until(() => shell("!document.querySelector('.guestLoadError')"), 'dismiss guest failure')
    await verifyGuestRoutes(page, rules)

    // Named controls must not shadow the method or target. A submit button
    // can override both attributes without changing the form defaults.
    const names = await go(
      "f.insertAdjacentHTML('beforeend','<input name=target value=x><input name=method value=y>');f.requestSubmit()"
    )
    assert.equal(names.method, 'POST')
    assert.equal(names.origin, origin)
    assert.equal(names.body, encoded.body + '&target=x&method=y')
    const click = await go(
      "f.method='get';f.target='_self';const b=f.querySelector('button');b.formMethod='post';b.formTarget='_blank';b.click()"
    )
    assert.equal(click.origin, origin)
    assert.equal(click.body, encoded.body)
    await verifyGuestRoutes(page, rules)
    console.log('guest-targets-verified')
  } finally {
    server.close()
    await guest.loadURL(target)
  }
}
