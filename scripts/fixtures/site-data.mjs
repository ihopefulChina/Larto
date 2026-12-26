import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { verifyWebStorage } from './web-storage.mjs'

async function serve() {
  const server = createServer((req, res) => {
    if (req.url === '/sw.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' })
      return res.end("self.addEventListener('install', () => self.skipWaiting())")
    }
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
    res.end('<title>Site data</title>')
  }).listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  return server
}

// Exercise one Chromium partition, two origins and one shared, non-auth cookie.
export async function verifySiteData({ guest, page, shell, until }) {
  const original = guest.getURL()
  const servers = await Promise.all([serve(), serve()])
  const [a, b] = servers.map((server) => 'http://127.0.0.1:' + server.address().port)
  const go = async (origin) => {
    await guest.loadURL(origin + '/data?private=hidden')
    await until(
      () => shell('!!document.querySelector(".sitePermissionsButton:not(:disabled)")'),
      'site data document ready'
    )
  }
  const seed = () =>
    page(`(async()=>{
    localStorage.fixture='test'
    sessionStorage.fixture='test'
    document.cookie='storageProbe=1; Path=/'
    await new Promise((resolve,reject)=>{
      const request=indexedDB.open('fixture')
      request.onsuccess=()=>{request.result.close();resolve()}
      request.onerror=reject
    })
    await (await caches.open('fixture')).put('/file',new Response('data'.repeat(4096)))
    await navigator.serviceWorker.register('/sw.js')
    await navigator.serviceWorker.ready
    await (await navigator.storage.getDirectory()).getFileHandle('fixture',{create:true})
  })()`)
  const read = () =>
    page(`(async()=>[
    !!localStorage.fixture, !!sessionStorage.fixture,
    (await indexedDB.databases()).some(db=>db.name==='fixture'),
    await caches.has('fixture'),
    !!(await navigator.serviceWorker.getRegistrations()).length,
    await (await navigator.storage.getDirectory()).getFileHandle('fixture').then(()=>true,()=>false),
    document.cookie.includes('storageProbe=1')
  ])()`)
  const click = async (selector) => {
    const el = `document.querySelector('${selector}')`
    await until(() => shell(`!!${el} && !${el}.disabled`), selector)
    await shell(el + '.click()')
  }
  const open = async (scope) => {
    await click('button[title="Clear Cache"]')
    await until(
      () => shell("document.querySelector('[name=cacheScope]:checked')?.value==='cache'"),
      'safe default'
    )
    if (scope !== 'cache') await click('[name=cacheScope][value=' + scope + ']')
    if (scope === 'origin') {
      await until(
        () => shell(`document.querySelector('.clearOrigin')?.textContent==='${a}'`),
        'confirmed origin'
      )
      assert.equal(
        await shell("document.querySelector('.siteData').textContent.includes('hidden')"),
        false
      )
      assert.equal(await shell("document.querySelectorAll('.clearTypes input:checked').length"), 5)
    }
  }
  const closed = () =>
    until(() => shell("!document.querySelector('.siteData')"), 'cache dialog dismissed', 30000)
  const confirm = async () => {
    await page('window.oldDocument=true')
    await click('.siteData .modal-foot button:last-child')
    await closed()
    assert.equal(await page('!!window.oldDocument'), false)
  }
  const full = Array(7).fill(true)
  const permission = async (block = false) => {
    await click('.sitePermissionsButton')
    const row = '[data-scope="clipboard-read"]'
    if (block) await click(row + ' button')
    await until(
      () => shell(`document.querySelector('${row}')?.dataset.state==='deny'`),
      'origin permission kept'
    )
    await click('.sitePermissions .modal-head button')
  }
  try {
    await go(b)
    await seed()
    await go(a)
    await seed()
    // Switching identity in the inspector test revokes origin permissions.
    // Establish the permission under test after that transition.
    await open('origin')
    await verifyWebStorage({ guest, page, shell, until, click, a })
    await permission(true)
    assert.deepEqual(await read(), full)
    await open('cache')
    await confirm()
    assert.deepEqual(await read(), full)
    await open('origin')
    assert.match(
      await shell(
        "document.querySelector('.clearTypes input[value=cacheStorage]').parentElement.innerText"
      ),
      /KiB/
    )
    await click('.clearTarget button')
    assert.equal(await shell("document.querySelector('.siteData .primary').disabled"), true)
    await click('.clearTarget button')
    assert.equal(await shell("document.querySelectorAll('.clearTypes input:checked').length"), 5)
    await click('.clearTarget button')
    await click('.clearTypes input[value=cacheStorage]')
    await confirm()
    assert.deepEqual(await read(), [true, true, true, false, true, true, true])

    await open('origin')
    await go(b)
    await closed()
    assert.deepEqual(await read(), full)

    // Pause after the first native deletion. Navigation invalidates the rest,
    // including the queued reload. No new document may consume the old action.
    await go(a)
    await seed()
    await open('origin')
    const ses = guest.session
    const clear = ses.clearData
    let resume
    try {
      ses.clearData = async (options) => {
        await clear.call(ses, options)
        await new Promise((resolve) => {
          resume = resolve
        })
      }
      await click('.siteData .primary')
      await until(() => !!resume, 'first site deletion')
      await go(b)
      await page('window.keptDocument=true')
      resume()
      await closed()
      await until(
        () => shell("document.body.innerText.includes('Some data may have been cleared.')"),
        'interrupted cleanup warning'
      )
      assert.equal(await page('!!window.keptDocument'), true)
      assert.deepEqual(await read(), full)
    } finally {
      ses.clearData = clear
      resume?.()
    }
    await go(a)
    assert.deepEqual(await read(), [false, false, false, true, false, false, true])
    await seed()
    await open('origin')
    await confirm()
    assert.deepEqual(await read(), [false, false, false, false, false, false, true])
    await permission()
    await go(b)
    assert.deepEqual(await read(), full)
    await open('all')
    await confirm()
    assert.deepEqual(await read(), Array(7).fill(false))
    await guest.loadURL(original)
    console.log('site-data-verified')
  } finally {
    for (const server of servers) server.close()
  }
}
