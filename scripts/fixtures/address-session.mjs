import assert from 'node:assert/strict'
import { Menu } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export async function verifyAddresses({ win, shell, guest, until, profile, target }) {
  const state = () => shell("window.larto.invoke('settings:get')")
  const saved = () => JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8'))
  const click = async (selector) => {
    await until(() => shell(`!!document.querySelector('${selector}')`), selector)
    await shell(`document.querySelector('${selector}').click()`)
  }
  const type = (selector, value) =>
    shell(`(()=>{
    const el=document.querySelector('${selector}')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)})
    el.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  const focus = async () => {
    await shell('focusAddress()')
    await until(() => shell("!!document.querySelector('.history')"), 'address list')
  }
  const closed = () =>
    until(() => shell("!document.querySelector('.modal,.history')"), 'address dialog closed')
  const before = await state()
  for (const raw of [
    '/127.0.0.1:5173/orders',
    'https/localhost:5173/demo',
    'http:///localhost:5173/demo',
    'opdev://open?url=http:/localhost:5173',
    'https:/localhost:5173/demo',
    'http//localhost:5173',
    'opdev://open?url=file:///blocked'
  ]) {
    await focus()
    await type('.urlbox input', raw)
    await shell("press('Enter')")
    await until(() => shell("address.getAttribute('aria-invalid')==='true'"), 'invalid scheme')
    assert.equal(await shell('address.value'), raw)
    await shell("press('Escape')")
    await closed()
    assert.equal(guest.getURL(), target)
    assert.equal((await state()).lastUrl, before.lastUrl)
  }
  await focus()
  const path = '/orders?tab=2#recent'
  await type('.urlbox input', path)
  await shell("press('Enter')")
  await click('.completePath')
  await until(() => shell("!document.querySelector('.addressIssue')"), 'filled local path')
  assert.equal(await shell('address.value'), new URL(path, target).href)
  assert.ok(await shell('document.activeElement===address'))
  assert.equal(guest.getURL(), target)
  assert.deepEqual((await state()).urlHistory, before.urlHistory)
  await shell("press('Escape')")
  await closed()
  console.log('address-path-verified')
  const invalid = 'http://localhost:99x0/deep?tab=orders'
  const oversized = target + 'x'.repeat(2048)
  await focus()
  await type('.urlbox input', invalid)
  await shell("address.setSelectionRange(18,19);press('Enter')")
  await until(() => shell("address.getAttribute('aria-invalid')==='true'"), 'invalid port')
  assert.equal(await shell('address.value'), invalid)
  assert.deepEqual(
    await shell('[document.activeElement===address,address.selectionStart,address.selectionEnd]'),
    [true, 18, 19]
  )
  assert.match(
    await shell("document.getElementById(address.getAttribute('aria-describedby')).textContent"),
    /65535/
  )
  await shell(
    `address.select(); document.execCommand('insertText',false,${JSON.stringify(oversized)})`
  )
  assert.equal(await shell('address.value'), oversized)
  await shell("press('Enter')")
  await until(
    () => shell("document.querySelector('.addressIssue')?.innerText.includes('2048')"),
    'full URL length'
  )
  await shell("press('Escape')")
  await closed()
  assert.equal(await shell('address.value'), target)
  // A valid IPC reply must not navigate after another edit or Escape on the same turn.
  const stale = new URL('/obsolete', target).href
  await focus()
  await type('.urlbox input', stale)
  await shell(`press('Enter')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(address,'localhost:33')
    address.dispatchEvent(new Event('input',{bubbles:true}))`)
  await shell("window.larto.invoke('url:inspect','localhost:44')")
  assert.equal(await shell('address.value'), 'localhost:33')
  await type('.urlbox input', stale)
  await shell("press('Enter');press('Escape')")
  await shell("window.larto.invoke('url:inspect','localhost:44')")
  await closed()
  assert.equal(guest.getURL(), target)
  assert.deepEqual((await state()).urlHistory, before.urlHistory)
  await focus()
  assert.equal(await shell("document.querySelector('.history').outerHTML.includes('x=a+b')"), false)
  await shell("press('ArrowDown')")
  const active = () => shell("document.querySelector('.history-item.active')?.innerText")
  const firstLabel = await active()
  assert.ok(firstLabel?.includes('127.0.0.1'))
  await shell("window.larto.invoke('settings:pushHistory','https://other.test/')")
  await until(
    () => shell("document.querySelector('.history-target').innerText.includes('other.test')"),
    'recent reordered'
  )
  assert.equal(await active(), firstLabel)
  await shell(
    "address.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',shiftKey:true,bubbles:true,cancelable:true}))"
  )
  await until(async () => !(await state()).urlHistory.includes(target), 'selected recent deleted')
  assert.equal(saved().lastUrl, 'https://other.test/')
  // A removed choice must not become the active webpage on Enter.
  await until(
    () => shell("!!document.querySelector('.history-hints [role=status]')"),
    'removed suggestion'
  )
  await shell("press('Enter')")
  await shell("window.larto.invoke('url:inspect','localhost:44')")
  assert.equal((await state()).lastUrl, 'https://other.test/')
  assert.equal(await shell("address.getAttribute('aria-expanded')"), 'true')
  await click('.history-remove')
  await until(async () => !(await state()).lastUrl, 'last address removed')
  await click('.bookmarkCurrent')
  await until(() => shell("!!document.querySelector('#bookmark-name')"), 'bookmark editor')
  assert.equal(await shell("document.querySelector('#bookmark-url').value"), target)
  await shell("document.querySelector('#bookmark-name').focus()")
  const hiddenPrompt = guest.executeJavaScript(
    "new Promise(r=>WebViewJavascriptBridge.callHandler('showPrompt',{title:'Behind editor'},r))"
  )
  await until(() => shell("!!document.querySelector('.dlg input')"), 'background guest prompt')
  assert.equal(await shell('document.activeElement.id'), 'bookmark-name')
  await shell("document.execCommand('insertText', false, 'Focus')")
  assert.equal(await shell("document.querySelector('.dlg input').value"), '')
  assert.ok(await shell("document.querySelector('#bookmark-name').value.includes('Focus')"))
  await type('#bookmark-name', '库存')
  await type('#bookmark-url', oversized)
  await click('.bookmarkModal .primary')
  await until(
    () => shell("document.querySelector('.addressError')?.textContent.includes('2048')"),
    'long bookmark'
  )
  assert.equal((await state()).bookmarks.length, 0)
  await shell("document.querySelector('#bookmark-url').focus()")
  win.webContents.send('update:state', {
    status: 'available',
    info: { version: '0.3.1', releaseNotes: '', releaseDate: '' }
  })
  win.webContents.send('shell:command', { type: 'openAbout' })
  await until(() => shell("!!document.querySelector('.about')"), 'about over bookmark')
  assert.ok(await shell("!!document.querySelector('.overlay[inert] .dlg input')"))
  assert.equal(await shell("document.querySelectorAll('.modalMask [role=dialog]').length"), 1)
  await shell("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await until(
    () => shell("!!document.querySelector('.bookmarkModal .addressError')"),
    'restored bookmark error'
  )
  await until(() => shell("document.activeElement.id==='bookmark-url'"), 'restored bookmark field')
  assert.equal(await shell("document.querySelector('#bookmark-url').value"), oversized)
  assert.equal(await shell("document.querySelector('#bookmark-name').value"), '库存')
  await type('#bookmark-url', target)
  win.webContents.send('update:state', { status: 'idle' })
  console.log('address-draft-verified')
  await shell(
    "document.querySelector('#bookmark-name').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}))"
  )
  assert.equal((await state()).bookmarks.length, 0)
  await click('.bookmarkModal .primary')
  await until(() => shell("!document.querySelector('.bookmarkModal')"), 'bookmark saved')
  await click('.dlg button:first-child')
  assert.equal((await hiddenPrompt).cancel, true)
  await closed()
  assert.deepEqual(saved().bookmarks, [{ url: target, name: '库存' }])
  const bookmark = Menu.getApplicationMenu()
    ?.items.flatMap((item) => item.submenu?.items ?? [])
    .find((item) => item.accelerator === 'CmdOrCtrl+D')
  assert.ok(bookmark)
  await focus()
  await click('.clearHistory')
  await until(() => shell("!!document.querySelector('.confirmText')"), 'history confirmation')
  bookmark.click()
  await click('.modal .primary')
  await closed()
  assert.equal(guest.getURL(), target)
  assert.deepEqual(saved().urlHistory, [])
  assert.equal(saved().lastUrl, '')
  assert.equal(saved().bookmarks[0].url, target)
  bookmark.click()
  await until(() => shell("!!document.querySelector('.bookmarkRemove')"), 'bookmark menu')
  await type('#bookmark-name', '联调')
  win.webContents.send('shell:command', { type: 'openAbout' })
  await until(() => shell("!!document.querySelector('.about')"), 'about over bookmark edit')
  await shell("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await until(
    () =>
      shell(
        "document.querySelector('#bookmark-name')?.value==='联调' && !!document.querySelector('.bookmarkRemove')"
      ),
    'original and edited bookmark'
  )

  await click('.bookmarkModal .primary')
  await closed()
  await guest.executeJavaScript("history.replaceState({},'','#elsewhere')")
  await until(() => shell("address.value.endsWith('#elsewhere')"), 'page navigated')
  await focus()
  await type('input[role=combobox]', '联调')
  await until(
    () => shell("document.querySelector('.history-target')?.textContent.includes('联调')"),
    'search bookmark'
  )
  await shell("press('ArrowDown')")
  await shell("press('Enter')")
  await until(
    async () => guest.getURL() === target && (await state()).lastUrl === target,
    'exact saved query and fragment'
  )
  await focus()
  assert.equal(await shell("document.querySelectorAll('.history-item').length"), 1)
  const shiftDelete = () =>
    shell(
      "address.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',shiftKey:true,bubbles:true,cancelable:true}))"
    )
  await shell("press('ArrowDown')")
  await shiftDelete()
  await until(
    () =>
      shell(
        "!!document.querySelector('.history-hints [role=status]') && !document.querySelector('.history-remove') && !!document.querySelector('.history-star')"
      ),
    'bookmark remains after removing the recent URL'
  )
  await shell("press('Enter')")
  assert.equal(await shell("address.getAttribute('aria-expanded')"), 'true')
  assert.equal(saved().lastUrl, '')
  assert.deepEqual(saved().urlHistory, [])
  assert.deepEqual(saved().bookmarks, [{ name: '联调', url: target }])
  await guest.executeJavaScript("history.replaceState({},'','#return')")
  await until(
    () => shell("address.value.endsWith('#return')"),
    'same-page change before reselection'
  )
  await shell("press('ArrowDown')")
  await until(
    () => shell("!!document.querySelector('.history-item.active .history-star')"),
    'reselected after removal'
  )
  await shell("press('Enter')")
  await until(
    async () => guest.getURL() === target && (await state()).lastUrl === target,
    'reselect the bookmarked URL explicitly'
  )
  await focus()
  await click('.history-remove')
  await until(async () => (await state()).lastUrl === '', 'remove shared row by mouse')
  assert.equal(saved().bookmarks.length, 1)
  await shell("window.larto.invoke('settings:pushHistory'," + JSON.stringify(target) + ')')
  await until(() => shell("!!document.querySelector('.history-remove')"), 'recent restored')
  await click('.history-item .history-star')
  await click('.bookmarkRemove')
  await closed()
  assert.deepEqual(saved().bookmarks, [])
  assert.deepEqual(saved().urlHistory, [target])
  await guest.executeJavaScript("history.replaceState({},'','#before-paste')")
  await until(() => shell("address.value.endsWith('#before-paste')"), 'deep link start')
  await focus()
  await type('.urlbox input', 'opdev://open?url=' + encodeURIComponent(target))
  await shell("press('Enter')")
  await closed()
  await until(
    async () => guest.getURL() === target && (await state()).lastUrl === target,
    'pasted opdev target'
  )
  assert.deepEqual(saved().urlHistory, [target])
  console.log('address-deep-link-verified')
  for (const method of ['button', 'key']) {
    const temporary = target.split('#')[0] + '#/detail?code=' + method
    await focus()
    await type('.urlbox input', temporary)
    if (method === 'button') await click('.historyOnce')
    else
      await shell(
        "address.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true,cancelable:true}))"
      )
    await until(() => guest.getURL() === temporary && !guest.isLoading(), 'open once by ' + method)
    assert.deepEqual((await state()).urlHistory, [target])
    assert.equal(saved().lastUrl, target)
  }
  await guest.executeJavaScript("history.replaceState({},''," + JSON.stringify(target) + ')')
  await until(() => shell('address.value===' + JSON.stringify(target)), 'return after open once')
  // Fragment-only navigation exercises the actual guest without sending even
  // the inert login markers to the local web server.
  const cleanLink = target.split('#')[0] + '#/orders?tab=a+b&x=%2f'
  const loginLink = cleanLink + '&access_token=local-marker'
  const deep = 'opdev://open?url=' + encodeURIComponent(loginLink)
  await focus()
  await type('.urlbox input', deep)
  await click('.history .addressPrivacy button')
  assert.equal(await shell('address.value'), cleanLink)
  assert.equal(guest.getURL(), target)
  await type('.urlbox input', deep)
  await shell("press('Enter')")
  await until(
    async () => guest.getURL() === loginLink && (await shell('address.value')) === loginLink,
    'exact one-shot link'
  )
  await shell("window.larto.invoke('settings:pushHistory'," + JSON.stringify(loginLink) + ')')
  assert.deepEqual(saved().urlHistory, [target])
  assert.equal(saved().lastUrl, target)
  bookmark.click()
  await until(
    () => shell("!!document.querySelector('.bookmarkModal .addressPrivacy button')"),
    'bookmark login warning'
  )
  await shell(
    "document.querySelector('#bookmark-name').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))"
  )
  assert.equal(saved().bookmarks.length, 0)
  await click('.bookmarkModal .addressPrivacy button')
  assert.equal(await shell("document.querySelector('#bookmark-url').value"), cleanLink)
  await click('.bookmarkModal .primary')
  await closed()
  assert.equal(saved().bookmarks[0].url, cleanLink)
  assert.equal(guest.getURL(), loginLink)
  win.webContents.send('shell:command', { type: 'openPreview' })
  await until(
    () => shell("!!document.querySelector('.previewAddress .addressPrivacy')"),
    'mobile sharing warning'
  )
  await click('.previewDialog .tabs button:last-child')
  await until(
    () =>
      shell(
        "!!document.querySelector('.previewAccount') || !!document.querySelector('[data-action=login]')"
      ),
    'desktop target'
  )
  assert.ok(await shell("!!document.querySelector('.previewAddress .addressPrivacy')"))
  assert.equal(await shell("document.querySelector('.previewTarget').value"), loginLink)
  await shell("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await closed()
  assert.ok(!readFileSync(join(profile, 'settings.json'), 'utf8').includes('local-marker'))
  await focus()
  await click('.history-item .history-star')
  await click('.bookmarkRemove')
  await closed()
  await guest.executeJavaScript("history.replaceState({},''," + JSON.stringify(target) + ')')
  await until(
    () => shell('address.value===' + JSON.stringify(target)),
    'original address after private edit'
  )
  console.log('address-login-verified')
  // Exercise the actual address field without sending form drafts to the guest.
  const first = new URL('/orders?variant=one', target).href
  const second = new URL('/orders?variant=two', target).href
  const secure = second.replace('http://', 'https://')
  const nested = new URL('/orders#/detail#opaque-value', target).href
  const push = (url) => shell(`window.larto.invoke('settings:pushHistory',${JSON.stringify(url)})`)
  const fillKey = () =>
    shell(
      "address.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',altKey:true,bubbles:true,cancelable:true}))"
    )
  const labels = () =>
    shell("[...document.querySelectorAll('.history-target')].map(e=>e.textContent)")
  const assertDraft = async (expected) => {
    await closed()
    assert.equal(await shell('address.value'), expected)
    assert.ok(await shell('document.activeElement===address'))
    assert.equal(guest.getURL(), target)
    assert.equal(await guest.executeJavaScript('window.addressForm'), 42)
  }
  await guest.executeJavaScript('window.addressForm=42')
  for (const url of [nested, secure, second, first]) await push(url)
  const history = (await state()).urlHistory
  await focus()
  await until(async () => (await labels()).length === 5, 'distinct history rows')
  assert.equal(new Set(await labels()).size, 5)
  assert.doesNotMatch(
    await shell("document.querySelector('.history').outerHTML"),
    /variant=|opaque-value|x=a\+b/
  )
  await type('.urlbox input', 'variant=two')
  await until(async () => (await labels()).length === 2, 'filter by hidden query')
  assert.match((await labels())[0], /2 \/ 2/)
  await fillKey()
  assert.equal(await shell('address.value'), 'variant=two')
  await shell("press('ArrowDown')")
  await shell(
    "address.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',altKey:true,isComposing:true,bubbles:true}))"
  )
  assert.equal(await shell('address.value'), 'variant=two')
  await fillKey()
  await assertDraft(second)
  assert.deepEqual((await state()).urlHistory, history)
  await shell("press('Escape')")
  await focus()
  await shell("press('ArrowDown')")
  await shell(`{
    const action=document.querySelectorAll('.history-fill')[2]
    action.focus()
    if(!document.hasFocus()) action.dispatchEvent(new FocusEvent('focusin',{bubbles:true}))
  }`)
  await until(
    () => shell("document.activeElement.closest('.history-item')?.matches('.active')"),
    'focus matches filled row'
  )
  await click('.history-item.active .history-fill')
  await assertDraft(secure)
  await shell("press('Escape')")
  await focus()
  await type('.urlbox input', 'orders')
  await shell("press('ArrowDown')")
  await shell(
    "address.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',shiftKey:true,bubbles:true,cancelable:true}))"
  )
  await until(
    async () => !(await state()).urlHistory.includes(first),
    'only the exact history target is removed'
  )
  await shell("press('Enter')")
  await shell("window.larto.invoke('url:inspect','localhost:44')")
  assert.equal(await shell('address.value'), 'orders')
  assert.deepEqual((await state()).urlHistory, [second, secure, nested, target])
  await shell("press('ArrowDown')")
  await fillKey()
  await assertDraft(second)
  await shell("press('Escape')")
  await focus()
  await shell("press('Enter');press('ArrowDown')")
  await shell("window.larto.invoke('url:inspect','localhost:44')")
  assert.ok(await shell("!!document.querySelector('.history-item.active')"))
  await fillKey()
  await assertDraft(second)
  await shell("press('Escape')")
  await shell("window.larto.invoke('settings:clearHistory')")
  await push(target)
  assert.deepEqual(saved().urlHistory, [target])
  console.log('address-fill-verified')
  console.log('address-verified')
}
