import assert from 'node:assert/strict'
import { verifyGuestRoutes } from './guest-routes.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export async function verifyToolbar({ win, guest, shell, page, click, until, dismiss, profile }) {
  const expectEngine =
    process.env.LARTO_DISABLE_RUST_SIDECAR === '1'
      ? 'TypeScript'
      : process.env.LARTO_RUST_SIDECAR
        ? 'Rust'
        : undefined
  const controls = () =>
    shell(
      "[...document.querySelectorAll('.toolBar-actions button[data-tool]')].map(b=>b.dataset.tool)"
    )
  const saved = () => JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).toolbar
  const ready = () =>
    until(async () => {
      const engine = await shell("document.querySelector('.toolPanel').dataset.toolbarSource")
      return expectEngine ? engine === expectEngine : !!engine
    }, 'toolbar layout source')
  const isOpen = () => shell("!!document.querySelector('.toolbarEditor')")
  const more = () => click('.toolbarMore > button')
  const edit = async () => {
    await more()
    await click('[data-customize]')
    await until(isOpen, 'toolbar from More')
  }
  const save = async () => {
    await click('.toolbarEditor .primary')
    await until(async () => !(await isOpen()), 'save toolbar')
    await ready()
  }
  const original = ['debugger', 'network', 'preview', 'cache']
  await ready()
  assert.deepEqual(await controls(), original)
  const doc = await page('performance.timeOrigin')
  const size = win.getContentSize()
  const rightClick = (selector) =>
    shell(
      `document.querySelector('${selector}').dispatchEvent(new MouseEvent('contextmenu',{button:2,bubbles:true,cancelable:true}))`
    )
  assert.equal(await rightClick('.urlbox input'), true)
  assert.equal(await rightClick('[data-tool=debugger]'), false)
  await until(isOpen, 'toolbar context menu')
  const rules = await shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
  await verifyGuestRoutes(page, rules)
  assert.ok(await isOpen())
  await click('[data-item=cache] input')
  await dismiss()
  assert.deepEqual(await controls(), original)
  await edit()
  for (const id of ['jsapi', 'console', 'capture', 'mocks'])
    await click('[data-item=' + id + '] input')
  await click('[data-item=jsapi] [data-move="-1"]')
  await click('[data-item=jsapi] [data-move="-1"]')
  await save()
  const custom = ['jsapi', 'debugger', 'network', 'console', 'preview', 'cache', 'capture', 'mocks']
  assert.deepEqual(saved(), custom)
  const shown = await controls()
  assert.equal(shown[0], 'jsapi')
  assert.ok(await shell("document.querySelector('.urlbox input').clientWidth>=140"))
  await more()
  const overflow = await shell(
    "[...document.querySelectorAll('.toolbarMore [data-tool]')].map(b=>b.dataset.tool)"
  )
  assert.deepEqual([...shown, ...overflow].sort(), [...custom].sort())
  await click('.toolbarMore > button')
  await click('[data-tool=jsapi]')
  await until(
    () => shell("document.querySelector('#tab-jsapi')?.getAttribute('aria-selected')==='true'"),
    'toolbar restores JSAPI'
  )
  await click('[data-tool=debugger]')
  await until(() => shell("!document.querySelector('#tab-jsapi')"), 'close dock')
  await edit()
  await click('[data-item=network] input')
  await save()
  assert.ok(!saved().includes('network'))
  assert.ok(!(await controls()).includes('network'))
  await shell(`window.larto.invoke('network:setProfile',${guest.id},'3g')`)
  await until(
    () => shell('!!document.querySelector(\'.toolBar-actions [data-network="3g"]\')'),
    'limited network stays visible'
  )
  assert.ok(!saved().includes('network'))
  await click('.networkMenu > button:enabled')
  await click('.networkMenu [data-profile=normal]')
  await until(async () => !(await controls()).includes('network'), 'hidden network after recovery')
  await click('.quickTrigger')
  await click('#quick-sockets')
  await click('.socketRecord:enabled')
  await until(
    () => shell("!!document.querySelector('.socketView[data-recording=true]')"),
    'record from quick actions'
  )
  await dismiss()
  await until(
    () =>
      shell(
        "document.querySelector('.toolBar-actions [data-network] .socketDot')?.getBoundingClientRect().height>0 && !document.querySelector('.socketView')"
      ),
    'visible recording with closed inspector'
  )
  assert.ok(!saved().includes('network'))
  await click('.toolBar-actions [data-network]')
  await until(
    () => shell("!!document.querySelector('.socketView[data-recording=true]')"),
    'reopen the recording'
  )
  await dismiss()
  await click('.networkMenu > button:enabled')
  await click('.networkMenu .socketStop')
  await until(
    async () => !(await controls()).includes('network'),
    'stop from unpinned network toolbar'
  )
  assert.equal(await shell("window.larto.invoke('sockets:read').then(r=>r.recording)"), false)
  await shell("window.larto.invoke('sockets:clear')")
  await click('.quickTrigger')
  await click('#quick-toolbar')
  await until(isOpen, 'customize via quick actions')
  await click('.toolbarEditor .restore')
  await save()
  assert.deepEqual(saved(), original)
  assert.deepEqual(await controls(), original)
  win.setContentSize(...size)
  assert.equal(await page('performance.timeOrigin'), doc)
  console.log('toolbar-verified')
}
