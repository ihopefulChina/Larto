// Run in a separate Electron profile. This loopback server never handles a Feishu login.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { app, session } from 'electron'
import { HttpError, requestJson, setHttpSidecar } from '../../src/main/http'
import { applyProxyToSession } from '../../src/main/proxy'
import { RustSidecarClient, resolveRustSidecarPath } from '../../src/main/rust-sidecar'

const profile = process.env.LARTO_HTTP_TEST_PROFILE
assert(profile)
app.setPath('userData', profile)
app.setPath('sessionData', profile)

async function probe(): Promise<void> {
  const requests: { path?: string; cookie?: string; method?: string }[] = []
  const server = createServer((req, res) => {
    requests.push({ path: req.url, cookie: req.headers.cookie, method: req.method })
    req.resume()
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/never' }).end()
    } else if (req.url === '/unauthorized') {
      res.writeHead(401).end('denied')
    } else {
      res.writeHead(200, { 'Set-Cookie': ['first=a; Path=/', 'second=b; Path=/'] }).end('probe')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const target = session.defaultSession
  const client = resolveRustSidecarPath() ? new RustSidecarClient() : undefined
  setHttpSidecar(client)
  try {
    await applyProxyToSession(target, { mode: 'none', url: '', bypass: '' })
    await target.cookies.set({ url: origin, name: 'unrelated', value: 'jar' })
    const { headers } = await requestJson(origin + '/direct', {
      method: 'POST',
      cookie: 'probe=explicit',
      body: { sample: true }
    })
    // Electron can combine repeated headers. Both values must survive for tenant switching.
    assert.match(headers.getSetCookie().join(', '), /first=a.*second=b/)
    assert.deepEqual(
      (await target.cookies.get({ url: origin })).map((c) => c.name),
      ['unrelated']
    )
    await assert.rejects(
      requestJson(origin + '/unauthorized'),
      (err: unknown) => err instanceof HttpError && err.status === 401 && err.bodyText === 'denied'
    )
    await assert.rejects(requestJson(origin + '/redirect'))
    await applyProxyToSession(target, {
      mode: 'manual',
      url: 'http=127.0.0.1:' + address.port,
      bypass: '<-loopback>'
    })
    await requestJson(origin + '/proxy', { method: 'PUT', body: 'local' })
    assert.deepEqual(requests, [
      { path: '/direct', cookie: 'probe=explicit', method: 'POST' },
      { path: '/unauthorized', cookie: undefined, method: 'GET' },
      { path: '/redirect', cookie: undefined, method: 'GET' },
      { path: origin + '/proxy', cookie: undefined, method: 'PUT' }
    ])
  } finally {
    await client?.close()
    server.closeAllConnections()
    server.close()
  }
}

app
  .whenReady()
  .then(probe)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error)
      app.exit(1)
    }
  )
