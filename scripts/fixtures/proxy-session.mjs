import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { session } from 'electron'

// Local proxy sink never forwards, stores credentials or handles a real login.
export async function verifyProxy({ guest, shell, page, until, profile }) {
  const origin = new URL(guest.getURL()).origin
  const probe = origin + '/test-network'
  let hits = 0
  const server = createServer((req, res) => {
    if (req.url !== probe) return res.writeHead(404).end()
    hits++
    res.writeHead(200, { 'cache-control': 'no-store' }).end('via proxy')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + server.address().port
  const rule = 'http=' + host
  const bypass = '<local>,*.example.test,<-loopback>'
  const click = async (selector) => {
    await until(() => shell(`!!document.querySelector('${selector}')`), selector)
    await shell(`document.querySelector('${selector}').click()`)
  }
  const saved = () => shell("window.larto.invoke('settings:get').then(s=>s.proxy)")
  const set = (patch) => shell(`window.larto.invoke('settings:set',${JSON.stringify(patch)})`)
  const open = async () => {
    await shell(
      "[...document.querySelectorAll('button')].find(b=>b.textContent==='Settings').click()"
    )
    await click('#settings-tab-network')
  }
  const edit = (field, value) =>
    shell(`(()=>{
    const el=document.getElementById('set-proxy-${field}')
    el.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)})
    el.dispatchEvent(new Event('input',{bubbles:true}))
 })()`)
  const enter = (composing) =>
    shell(
      `document.getElementById('set-proxy-bypass').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:${composing},bubbles:true}))`
    )
  const close = () =>
    shell("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  const sessions = [
    guest.session,
    session.defaultSession,
    session.fromPartition('h5-images', { cache: false }),
    session.fromPartition('electron-updater', { cache: false })
  ]
  const verifyPaths = async (proxied) => {
    const expected = proxied ? 'PROXY ' + host : 'DIRECT'
    assert.deepEqual(await shell("window.larto.invoke('proxy:resolve')"), {
      origin,
      routes: [expected]
    })
    const before = hits
    assert.equal(
      await page(
        "fetch('/test-network',{cache:'no-store'}).then(r=>r.text()).then(v=>v==='via proxy')"
      ),
      proxied
    )
    for (const target of sessions) {
      assert.equal(await target.resolveProxy(probe), expected)
      const result = await target.fetch(probe, { cache: 'no-store', credentials: 'omit' })
      assert.equal((await result.text()) === 'via proxy', proxied)
    }
    assert.equal(hits - before, proxied ? 5 : 0)
  }
  const original = await saved()
  const direct = { mode: 'none', url: '', bypass: '<local>' }
  const filename = join(profile, 'settings.json')
  try {
    await set({ proxy: direct })
    await verifyPaths(false)
    await open()
    await click('[aria-labelledby=set-proxy] button:last-child')
    await until(() => shell("!!document.querySelector('#set-proxy-url')"), 'manual proxy draft')
    await edit('url', 'http://localhost:65536')
    await close()
    await until(
      () =>
        shell(
          "document.activeElement?.id==='set-proxy-url' && document.querySelector('#apply-proxy:disabled')!==null"
        ),
      'invalid proxy focus'
    )
    assert.deepEqual(await saved(), direct)
    await edit('url', 'http://proxy-user:private-value@localhost:8888')
    assert.ok(await shell("!!document.querySelector('#set-proxy-url[aria-invalid=true]')"))
    await click('[aria-labelledby=set-proxy] button:first-child')
    await click('#discard-proxy')
    assert.deepEqual(await saved(), direct)
    assert.ok(!readFileSync(filename, 'utf8').includes('private-value'))
    await click('[aria-labelledby=set-proxy] button:last-child')
    await until(() => shell("!!document.querySelector('#set-proxy-url')"), 'edit proxy')
    await edit('url', rule)
    await shell(
      "document.querySelector('#set-proxy-url').dispatchEvent(new FocusEvent('focusout',{bubbles:true}))"
    )
    await edit('bypass', bypass)
    await click('[aria-labelledby=set-proxy] button:nth-child(2)')
    await click('[aria-labelledby=set-proxy] button:last-child')
    await until(() => shell("!!document.querySelector('#set-proxy-url')"), 'return to manual')
    assert.equal(await shell("document.querySelector('#set-proxy-url').value"), rule)
    assert.equal(await shell("document.querySelector('#set-proxy-bypass').value"), bypass)
    await click('#settings-tab-general')
    const theme = await shell("window.larto.invoke('settings:get').then(s=>s.theme)")
    await set({ theme: theme === 'dark' ? 'light' : 'dark' })
    await set({ theme })
    await click('#settings-tab-network')
    await until(
      () => shell("!!document.querySelector('#set-proxy-bypass')"),
      'draft kept after theme change'
    )
    assert.equal(await shell("document.querySelector('#set-proxy-bypass').value"), bypass)
    await enter(true)
    assert.deepEqual(await saved(), direct)
    await enter(false)
    await until(
      () =>
        shell(
          `document.querySelector('.proxyResult strong')?.textContent==='HTTP ${host}'&&!document.querySelector('#apply-proxy')`
        ),
      'applied route'
    )
    const manual = { mode: 'manual', url: rule, bypass }
    assert.deepEqual(await saved(), manual)
    assert.deepEqual(JSON.parse(readFileSync(filename, 'utf8')).proxy, manual)
    await verifyPaths(true)
    await edit('bypass', '<local>')
    await close()
    await until(() => shell("!document.querySelector('#set-proxy')"), 'commit on close')
    await verifyPaths(false)
    // Simulate a single Chromium partition rejecting a policy change. The
    // others must have restored their previous bypass before the IPC returns.
    const images = sessions[2],
      real = images.setProxy
    let injected = false
    images.setProxy = async function (config) {
      if (!injected) {
        injected = true
        throw new Error('injected partition failure')
      }
      return real.call(this, config)
    }
    try {
      await assert.rejects(set({ proxy: manual }))
      assert.ok(injected)
    } finally {
      images.setProxy = real
    }
    assert.deepEqual(await saved(), { ...manual, bypass: '<local>' })
    assert.deepEqual(JSON.parse(readFileSync(filename, 'utf8')).proxy, await saved())
    await verifyPaths(false)
    await set({ proxy: manual })
    await verifyPaths(true)
    await set({ proxy: direct })
    await verifyPaths(false)
    console.log('proxy-verified')
    // Leave the guest on the new route while rollback succeeds everywhere else.
    await open()
    await click('[aria-labelledby=set-proxy] button:last-child')
    await until(() => shell("!!document.querySelector('#set-proxy-url')"), 'edit new proxy')
    await edit('url', rule)
    await edit('bypass', bypass)
    const simulator = sessions[0]
    const originalGuest = simulator.setProxy
    images.setProxy = async function (config) {
      if (config.mode === 'fixed_servers') throw new Error('image session unavailable')
      return real.call(this, config)
    }
    simulator.setProxy = async function (config) {
      if (config.mode === 'direct') throw new Error('guest rollback failed')
      return originalGuest.call(this, config)
    }
    try {
      await click('#apply-proxy:enabled')
      await until(
        () => shell("!!document.querySelector('#restore-proxy:enabled')"),
        'offer recovery'
      )
    } finally {
      images.setProxy = real
      simulator.setProxy = originalGuest
    }
    assert.deepEqual(await saved(), direct)
    assert.deepEqual(JSON.parse(readFileSync(filename, 'utf8')).proxy, direct)
    assert.equal(await shell("window.larto.invoke('proxy:resolve')"), null)
    assert.deepEqual(await Promise.all(sessions.map((s) => s.resolveProxy(probe))), [
      'PROXY ' + host,
      'DIRECT',
      'DIRECT',
      'DIRECT'
    ])
    await click('#discard-proxy')
    await close()
    await until(() => shell("!document.querySelector('#set-proxy')"), 'discard proxy')
    await open()
    await until(
      () => shell("!!document.querySelector('#restore-proxy:enabled')"),
      'reopen recovery'
    )
    assert.ok(await shell("!document.querySelector('.proxyResult strong')"))
    const count = hits
    await click('#compare-proxy:enabled')
    await until(
      () => shell("!!document.querySelector('[data-consistency=different]')"),
      'split routes'
    )
    assert.ok((await shell("document.querySelector('.proxyGroups').textContent")).includes(host))
    assert.equal(hits, count)
    await click('#restore-proxy:enabled')
    await until(
      () =>
        shell(
          "document.querySelector('.proxyResult strong')?.textContent==='Direct' && !document.querySelector('#restore-proxy')"
        ),
      'recovered saved policy'
    )
    await verifyPaths(false)
    await close()
    await until(() => shell("!document.querySelector('#set-proxy')"), 'close recovery')
    console.log('proxy-recovery-verified')
  } finally {
    await set({ proxy: original })
    server.closeAllConnections()
    server.close()
  }
}
