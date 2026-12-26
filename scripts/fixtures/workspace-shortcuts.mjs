import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { verifyGuestRoutes } from './guest-routes.mjs'

export async function verifyWorkspaceShortcuts({
  win,
  guest,
  shell,
  page,
  click,
  until,
  dismiss,
  profile
}) {
  const mac = process.platform === 'darwin'
  const mod = mac ? 'Meta+' : 'Control+'
  const mods = [mac ? 'meta' : 'control']
  const initial = await page('performance.timeOrigin')
  const prefs = () => shell("window.larto.invoke('settings:get').then(s=>s.shortcutOverrides)")
  const disk = () =>
    JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).shortcutOverrides
  const send = (to, keyCode, modifiers = mods) => {
    for (const type of ['keyDown', 'keyUp']) to.sendInputEvent({ type, keyCode, modifiers })
  }
  const open = async () => {
    await click('.quickTrigger')
    await click('#quick-shortcuts')
    await until(
      () => shell("!!document.querySelector('#settings-panel-shortcuts')"),
      'open shortcut settings'
    )
  }
  const returnToGuest = async () => {
    await dismiss()
    // A synthetic before-input-event does not wait for the modal to restore focus.
    await until(
      () =>
        shell(
          "!document.querySelector('.settings') && !document.documentElement.dataset.popoverOpen"
        ),
      'close shortcut settings'
    )
    win.focus()
    await shell("document.querySelector('webview').focus()")
    await until(() => page('document.hasFocus()'), 'keyboard focus in the guest')
  }
  const start = async (id) => {
    await click('[data-binding=' + id + ']')
    await until(() => shell("document.activeElement.matches('.keyRecorder')"), 'record ' + id)
    // Wait for the main process to receive the focus notification.
    await prefs()
  }
  const saved = async (value) => {
    await click('.keySave')
    await until(() => shell("!document.querySelector('.keyRecorder')"), 'save shortcut')
    const expected = { [process.platform]: value }
    assert.deepEqual(await prefs(), expected)
    assert.deepEqual(disk(), expected)
  }
  const editorText = () => shell("document.querySelector('.keyRecorder').textContent")
  win.focus()
  await open()
  assert.deepEqual(await prefs(), {})
  await start('find')
  send(win.webContents, 'R')
  await until(
    () =>
      shell(
        "document.querySelector('#binding-hint').textContent.includes('Reserved') && document.querySelector('.keySave').disabled"
      ),
    'reserved reload'
  )
  assert.equal(await page('performance.timeOrigin'), initial)
  send(win.webContents, 'G')
  await until(
    () => shell("document.querySelector('.keySave').textContent==='Swap'"),
    'detect conflict with next result'
  )
  assert.deepEqual(await prefs(), {})
  send(win.webContents, 'Escape', [])
  await until(
    () => shell("!!document.querySelector('.keyEditor') && !document.querySelector('.keyEdit')"),
    'escape only cancels key recording'
  )
  await start('find')
  send(win.webContents, 'G')
  await until(() => shell("document.querySelector('.keySave').textContent==='Swap'"), 'swap find')
  await shell('new Promise(r=>requestAnimationFrame(()=>r(true)))')
  assert(await shell("document.activeElement.matches('.keyRecorder')"))
  const swapped = { find: mod + 'KeyG', findNext: mod + 'KeyF' }
  await saved(swapped)
  await start('findNextAlt')
  await click('.keyClear')
  await until(async () => (await editorText()) === 'Unbound', 'unassign F3')
  await saved({ ...swapped, findNextAlt: null })
  await start('openPreview')
  await click('.keyClear')
  await saved({ ...swapped, findNextAlt: null, openPreview: null })
  await until(
    () => shell("!document.querySelector('[data-tool=preview][aria-keyshortcuts]')"),
    'update key hints'
  )
  await returnToGuest()
  const used = (wc, code, primary = true, shift = false) => {
    let blocked = false
    wc.emit(
      'before-input-event',
      {
        preventDefault() {
          blocked = true
        }
      },
      { type: 'keyDown', code, meta: primary && mac, control: primary && !mac, shift }
    )
    return blocked
  }
  for (const target of [guest, win.webContents]) {
    assert.equal(used(target, 'KeyP', true, true), false)
    assert.equal(used(target, 'F3', false), false)
  }
  assert.equal(used(guest, 'KeyG'), true)
  await until(() => shell("document.activeElement.matches('.pageFind input')"), 'new guest binding')
  assert.equal(await shell("document.activeElement.getAttribute('aria-keyshortcuts')"), mod + 'G')
  assert.equal(
    await shell(
      "document.querySelector('.pageFind [data-step=next]').getAttribute('aria-keyshortcuts')"
    ),
    mod + 'F'
  )
  await click('.pageFindClose')
  await open()
  await start('find')
  send(win.webContents, 'F', [...mods, 'shift'])
  await until(
    async () => (await editorText()) === (mac ? '⇧⌘F' : 'Ctrl+Shift+F'),
    'custom combination'
  )
  await saved({ ...swapped, find: mod + 'Shift+KeyF', findNextAlt: null, openPreview: null })
  await start('quickActions')
  await click('#settings-tab-general')
  await until(() => shell("!document.querySelector('.keyRecorder')"), 'leave recording')
  await prefs()
  assert.equal(used(win.webContents, 'KeyF', true, true), true)
  await click('#settings-tab-shortcuts')
  await click('.keyReset')
  await click('.keyResetPrompt button:not(.primary)')
  assert((await prefs())[process.platform])
  await click('.keyReset')
  await click('.keyResetPrompt .primary')
  await until(
    () =>
      shell(
        "document.querySelector('.keyReset').disabled && !document.querySelector('.keyResetPrompt')"
      ),
    'restore shortcuts'
  )
  assert.deepEqual(await prefs(), {})
  assert.deepEqual(disk(), {})
  await returnToGuest()
  assert.equal(used(win.webContents, 'KeyF', true, true), false)
  assert.equal(used(guest, 'KeyF'), true)
  await until(
    () => shell("document.activeElement.matches('.pageFind input')"),
    'default find after restore'
  )
  await click('.pageFindClose')
  assert.equal(await page('performance.timeOrigin'), initial)
  const rules = await shell("window.larto.invoke('settings:get').then(s=>s.mockRules)")
  await verifyGuestRoutes(page, rules)
  console.log('shortcut-settings-verified')
}
