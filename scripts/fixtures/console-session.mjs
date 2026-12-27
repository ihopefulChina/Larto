import assert from 'node:assert/strict'

export async function verifyConsole({
  win,
  guest,
  page,
  shell,
  until,
  readClipboard,
  engine,
  activityReads
}) {
  const click = (selector) => shell(`document.querySelector('${selector}').click()`)
  const match = (selector) =>
    until(() => shell(`!!document.querySelector('${selector}')`), selector)
  const key = (selector, key) =>
    shell(
      `document.querySelector('${selector}').dispatchEvent(new KeyboardEvent('keydown',{key:'${key}',bubbles:true}))`
    )
  const set = (patch) => shell(`window.larto.invoke('settings:set',${JSON.stringify(patch)})`)
  const status = () => shell("window.larto.invoke('console:status')")
  const native = () =>
    win.contentView.children.find((v) => v.webContents?.getURL().startsWith('devtools:'))
  const filter = (value) =>
    shell(`(()=>{
    const el=document.querySelector('.consoleToolbar input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)})
    el.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  const selectLoad = (value) =>
    shell(`(()=>{
    const el=document.querySelector('.consoleOptions select')
    el.value=${JSON.stringify(String(value))}
    el.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  const scope = () => shell("document.querySelector('.consoleOptions select').value")
  const noSubstitution = async () => {
    await match('.consoleLocate')
    assert.equal(
      await shell("!!document.querySelector('.consoleDetail,.consoleRow[aria-selected=true]')"),
      false
    )
  }
  const rows = () =>
    shell("Array.from(document.querySelectorAll('.consoleRow'),el=>el.textContent)")
  const log = (message) => page(`console.warn(${JSON.stringify(message)})`)
  const contains = (text) =>
    until(async () => (await rows()).some((row) => row.includes(text)), text)
  const dock = await until(() => native()?.getVisible() && native(), 'native inspector before logs')
  await set({ simulatorColumnWidth: 2000 })
  await shell("window.larto.invoke('console:clear')")
  await page(`(async()=>{
    console.debug('trace-day')
    console.info('inventory ready')
    for(let i=0;i<3;i++) {
      console.error('no stock')
      await new Promise(resolve=>setTimeout(resolve,20))
    }
    console.warn('stale cache')
  })()
    //# sourceURL=https://dev.test/preload.js?probe=hidden-sentinel#hidden-sentinel`)
  await until(
    () => shell("document.querySelector('#tab-console .errorCount')?.textContent==='3'"),
    'error count before opening'
  )
  await key('#tab-devtools', 'End')
  await match('.consolePanel[data-source=' + engine + ']')
  await contains('no stock')
  await until(() => !dock.getVisible(), 'native hidden for logs')
  assert.equal(await shell('document.activeElement.id'), 'tab-console')
  await until(
    () => shell("document.querySelector('.consolePanel').clientWidth<=310"),
    'narrow logs'
  )
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.debugTabs,.consolePanel,.consoleToolbar,.consoleFilters,.consoleList,.consoleDetail')].every(el=>el.scrollWidth<=el.clientWidth)"
    )
  )
  assert.equal(await shell("document.querySelector('.consoleRepeat').textContent"), '×3')
  await key('.consoleRow', 'ArrowDown')
  await until(
    () => shell("document.querySelector('.consoleDetail pre')?.textContent==='no stock'"),
    'log keyboard selection'
  )
  await click('.consoleDetail button')
  await until(() => readClipboard()?.includes('no stock'), 'entry copied')
  assert.match(readClipboard(), /dev.test\/preload.js:\d+$/)
  assert.ok(!readClipboard().includes('hidden-sentinel'))
  const selected = '.consoleRow[aria-selected=true]'
  const selection = () => shell(`document.querySelector('${selected}')?.dataset.id`)
  const step = (index) =>
    until(
      () => shell(`document.querySelector('.consoleStep span')?.textContent==='${index} / 3'`),
      'log occurrence ' + index
    )
  const counts = () =>
    shell(
      "Array.from(document.querySelectorAll('.consoleFilters span'),el=>Number(el.textContent))"
    )
  await step(3)
  const last = await selection()
  await click('.consoleOptions input')
  await until(async () => (await rows()).length === 6, 'unfold logs')
  assert.equal(await selection(), last)
  await click('.consoleRow:nth-child(3)')
  const middle = await selection()
  assert.notEqual(middle, last)
  const timestamp = await shell("document.querySelector('.consoleDetail time').textContent")
  await click('.consoleOptions input')
  await step(2)
  assert.equal(await selection(), middle)
  await key(selected, 'ArrowLeft')
  await step(1)
  await match('.consoleStep button:first-child:disabled')
  await key(selected, 'ArrowRight')
  await step(2)
  await click('.consoleStep button:last-child')
  await step(3)
  assert.equal(await selection(), last)
  await click('.consoleStep button:first-child')
  await step(2)
  await filter('NO STOCK')
  await click('.consoleFilters [data-level=error]')
  await until(async () => (await rows()).length === 1, 'filter repeats')
  // A synthetic click does not transfer focus from the guest or native
  // DevTools. Establish keyboard focus before checking the context handoff.
  win.focus()
  win.webContents.focus()
  await until(() => shell('document.hasFocus()'), 'keyboard focus in the log panel')
  assert.deepEqual(await counts(), [3, 3, 0, 0, 0])
  await click('.consoleShowContext')
  await match('.consoleRow[data-anchor=true]:focus')
  assert.equal((await rows()).length, 6)
  await key(selected, 'Home')
  await until(
    () => shell("document.querySelector('.consoleDetail pre')?.textContent==='stale cache'"),
    'look at surrounding entries'
  )
  await click('.consoleContext button')
  await match('.consoleRow[data-anchor=true]:focus')
  assert.equal(await selection(), middle)
  await key(selected, 'Escape')
  await match('.consoleFilters [data-level=error][aria-pressed=true]')
  await match(selected + ':focus')
  assert.equal(await shell("document.querySelector('.consoleToolbar input').value"), 'NO STOCK')
  assert.equal(await selection(), middle)
  await step(2)
  await click('.consoleDetail button')
  await until(
    () => readClipboard()?.startsWith(timestamp + ' error no stock'),
    'copy exact occurrence'
  )
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.consoleDetail,.consoleStep,.consoleNavigation')].every(el=>el.scrollWidth<=el.clientWidth)"
    )
  )
  await click('.consoleDetail .activityLink')
  await match(
    '.activityList[data-source=' + engine + '] .activityRow[data-anchor][data-kind=console]'
  )
  assert.equal(
    await shell("document.querySelector('.activityAnchor strong').textContent"),
    timestamp
  )
  assert.equal(
    await shell("document.querySelector('.activityRow[data-anchor] time').textContent"),
    '0 ms'
  )
  assert.equal(
    await shell("document.querySelector('.activityPanel').textContent.includes('hidden-sentinel')"),
    false
  )
  await click('.activityFilters [data-filter=console]')
  const beforeDetail = activityReads.length
  await key('.activityList', 'Enter')
  await match('.activityRecord[data-kind=console][data-id="' + middle + '"] .consoleDetail')
  assert.equal(await shell("document.querySelector('.activityRecord time').textContent"), timestamp)
  assert.equal(await shell("document.querySelector('.activityRecord pre').textContent"), 'no stock')
  assert.ok(
    await shell(
      "!document.querySelector('.activityRecord .activityLink') && !document.querySelector('.activityRecord').textContent.includes('hidden-sentinel')"
    )
  )
  await shell("document.querySelector('.activityRead button').focus()")
  await click('.activityRead button')
  await match('.activityRecord .consoleDetail')
  await match('.activityList:focus')
  const previousCopy = readClipboard()
  await click('.activityShareOpen')
  await match('.activityShare[data-source=' + engine + '] pre [data-anchor][data-selected]')
  const preview = await shell("document.querySelector('.activityShare pre').textContent")
  assert.doesNotMatch(
    preview,
    /no stock|hidden-sentinel|dev\.test|preload\.js|\d\d:\d\d|Network|JSAPI/
  )
  assert.match(preview, /Logs · Error · Anchor · Selected/)
  assert.equal(readClipboard(), previousCopy)
  await click('.activityShare .primary')
  await until(() => readClipboard() === preview, 'copy exactly the activity preview')
  await key('.activityShare pre', 'Escape')
  await until(
    () => shell("document.activeElement.matches('.activityShareOpen')"),
    'restore the activity summary button'
  )
  await match('.activityRecord[data-kind=console][data-id="' + middle + '"] .consoleDetail')
  assert.deepEqual(activityReads.slice(beforeDetail), [
    ['console:record', Number(middle)],
    ['console:record', Number(middle)]
  ])
  await key('.activityList', 'Escape')
  await match('.activityOpen[aria-expanded=false]')
  await match('.activityFilters [data-filter=console][aria-pressed=true]')
  assert.ok(await shell("!document.querySelector('.activityRecord')"))
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.activityPanel,.activityHead,.activityList,.activityRow,.activityDetail')].every(el=>el.scrollWidth<=el.clientWidth+1)"
    )
  )
  await key('.activityList', 'Home')
  await match('.activityRow:first-child[aria-selected=true]')
  await key('.activityList', 'Escape')
  await until(
    () => shell("document.activeElement.matches('.consoleDetail .activityLink')"),
    'return to exact log'
  )
  assert.equal(await selection(), middle)
  assert.equal(await shell("document.querySelector('.consoleToolbar input').value"), 'NO STOCK')
  await step(2)
  console.log('activity-console-verified', engine)
  await filter('')
  console.log('console-occurrences-verified')
  await click('.consoleOptions input')
  await click('.consoleFilters [data-level=error]')
  await until(async () => (await rows()).length === 3, 'ungrouped errors')
  await click('.consoleFilters [data-level=all]')
  await filter('PRELOAD.JS')
  await until(async () => (await rows()).length === 6, 'source filter')
  await filter('inventory')
  await until(async () => (await rows()).length === 1, 'message filter')
  assert.deepEqual(await counts(), [1, 0, 0, 1, 0])
  await noSubstitution()
  await click('.consoleLocate')
  await match(selected + ':focus')
  assert.equal(await selection(), middle)
  await filter('inventory')
  await noSubstitution()
  await click('.consolePause')
  await click('#tab-jsapi')
  await match('#panel-jsapi:not([hidden])')
  await log('while paused')
  await until(async () => (await status()).size >= 7, 'capture during pause')
  await click('#tab-console')
  await match('#panel-console:not([hidden]) .consolePause[aria-pressed=true]')
  assert.equal(await shell("document.querySelector('.consoleToolbar input').value"), 'inventory')
  assert.equal((await rows()).length, 1)
  await filter('')
  await until(async () => (await rows()).length === 6, 'pause retained while hidden')
  assert.ok(!(await rows()).some((row) => row.includes('while paused')))
  await click('.consolePause')
  await contains('while paused')
  await page("history.replaceState({},'', '#still-here')")
  await contains('no stock')
  const document = (await status()).document
  guest.reload()
  await until(
    async () => !guest.isLoading() && (await status()).document !== document,
    'new console document'
  )
  await until(
    async () => !(await rows()).some((row) => row.includes('no stock')),
    'hide earlier logs'
  )
  await page("console.error('fresh load')")
  await contains('fresh load')
  await noSubstitution()
  await click('.consoleOptions input')
  await noSubstitution()
  await click('.consoleLocate')
  await match(selected + ':focus')
  assert.equal(await scope(), String(document))
  assert.equal(await selection(), middle)
  assert.deepEqual(await counts(), [7, 3, 2, 1, 1])
  assert.ok(!(await rows()).some((row) => row.includes('fresh load')))
  await click('.consoleDetail button')
  await until(
    () => readClipboard()?.startsWith(timestamp + ' error no stock'),
    'original occurrence after reload'
  )
  await click('.consoleFirstError')
  await step(1)
  await match(selected + ':focus')
  const earliest = await selection()
  assert.ok(Number(earliest) < Number(middle))
  await selectLoad('current')
  await noSubstitution()
  await click('.consoleLatest')
  await until(
    () => shell("document.querySelector('.consoleDetail pre')?.textContent==='fresh load'"),
    'explicit switch to latest'
  )
  await click('.consoleRow')
  const fresh = await selection()
  await click('.consolePause')
  const newer = (await status()).document
  guest.reload()
  await until(
    async () => !guest.isLoading() && (await status()).document !== newer,
    'reload during pause'
  )
  await noSubstitution()
  assert.deepEqual(await counts(), [0, 0, 0, 0, 0])
  await click('.consoleLocate')
  await match(selected + ':focus')
  assert.equal(await scope(), String(newer))
  assert.equal(await selection(), fresh)
  await selectLoad('all')
  await contains('no stock')
  await filter('no stock')
  await noSubstitution()
  await click('.consoleFirstError')
  await step(1)
  assert.equal(await selection(), earliest)
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.consoleOptions,.consolePanel,.consoleRow')].every(el=>el.scrollWidth<=el.clientWidth)"
    )
  )
  console.log('console-loads-verified')
  await match('.consoleShowContext')
  await click('.consoleShowContext')
  await match('.consoleRow[data-anchor=true][data-current=false]')
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.consoleRow')].every(el=>el.dataset.current==='false')"
    )
  )
  const revision = () => shell("window.larto.invoke('jsapi:logRevision')")
  const initialRevision = await revision()
  await set({ guestDebugIdentity: true })
  assert.ok((await revision()) > initialRevision)
  await until(async () => !(await rows()).length, 'identity drops paused snapshot')
  await match('.consoleToolbar input')
  assert.equal(await scope(), 'current')
  assert.equal(await shell("document.querySelector('.consoleToolbar input').value"), '')
  assert.equal(await shell("document.querySelector('.consoleOptions select').length"), 2)
  await filter('')
  await set({ guestDebugIdentity: false })
  await click('.consolePause')
  await log('before site clear')
  await contains('before site clear')
  const beforeClear = await revision()
  await shell(`window.larto.invoke('guest:clearCache',${guest.id},'all')`)
  assert.ok((await revision()) > beforeClear)
  await until(
    async () => !(await rows()).some((row) => row.includes('before site clear')),
    'site data reset'
  )
  await log('after site clear')
  await contains('after site clear')
  await click('.consoleClear')
  await match('.consoleEmpty')
  assert.equal((await status()).size, 0)
  if (!(await shell("document.querySelector('.consoleOptions input').checked")))
    await click('.consoleOptions input')
  const errorAt = (n) =>
    until(
      () => shell(`document.querySelector('.consoleErrorNav span')?.textContent==='${n} / 3'`),
      'error occurrence ' + n
    )
  await page("for (let i=0;i<3;i++) console.error(i===1?'dns error':'request error')")
  await errorAt(3)
  assert.equal(await shell("document.querySelector('.consoleRepeat').textContent"), '×2')
  const repeated = await selection()
  const { epoch } = await status()
  await click('.consoleShowContext')
  await match('.consoleBack')
  await click('.consoleBack')
  await log('service restarted')
  await until(
    () => shell("document.querySelector('.consoleDetail pre')?.textContent==='service restarted'"),
    'automatic follow after context'
  )
  const update = await shell(
    `window.larto.invoke('console:changes',{epoch:${epoch},lastId:${Number(repeated)}})`
  )
  assert.equal(update.source, engine)
  assert.deepEqual(update.errorRows, [0, 1, 2])
  assert.equal(update.reuse.count, 3)
  assert.deepEqual(
    update.rows.map((row) => row.message),
    ['service restarted']
  )
  await click('.consoleFirstError')
  await errorAt(1)
  await match('.consolePrevError:disabled')
  assert.ok(Number(await selection()) < Number(repeated))
  assert.equal(await shell("document.querySelector('.consoleStep span').textContent"), '1 / 2')
  await click('.consoleNextError')
  await errorAt(2)
  const dns = await selection()
  await click('.consoleNextError')
  await errorAt(3)
  assert.equal(await selection(), repeated)
  await match('.consoleNextError:disabled')
  await click('.consolePrevError')
  await errorAt(2)
  assert.equal(await selection(), dns)
  await click('.consoleDetail button')
  await until(() => readClipboard()?.includes('error dns error'), 'copy intervening error')
  await click('.consolePause')
  await match('.consolePause[aria-pressed=true]')
  await page(
    "console.error('missed on pause'); for(let i=0;i<500;i++) console.info('still retained')"
  )
  await until(
    () => shell("document.querySelector('.consoleArrivals')?.textContent.includes('501 unseen')"),
    'paused arrivals including evicted entry'
  )
  assert.match(
    await shell("document.querySelector('.consoleArrivals').textContent"),
    /Error 1.*no longer retained/
  )
  assert.equal((await status()).errors, 0)
  assert.equal(await selection(), dns)
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.consolePanel,.consoleOptions,.consoleErrorNav,.consolePanel footer')].every(el=>el.scrollWidth<=el.clientWidth)"
    )
  )
  await click('.consolePause')
  await match('.consoleContext[role=status]')
  await contains('still retained')
  // Four earlier entries plus the first entry produced during the pause.
  await match('.consoleOmitted')
  assert.match(
    await shell("document.querySelector('.consoleOmitted').textContent"),
    /Removed 5.*4 errors$/
  )
  assert.equal(await shell("!!document.querySelector('.consoleFirstError')"), false)
  assert.equal(await shell("!!document.querySelector('.consoleDetail,.consoleArrivals')"), false)
  await click('.consoleClear')
  await match('.consoleEmpty')
  assert.equal(await shell("!!document.querySelector('.consoleOmitted')"), false)
  console.log('console-navigation-verified', engine)
  // Rollover changes a repeated row's first index while its selected member
  // remains in the buffer. Only the second eviction removes that member.
  if (!(await shell("document.querySelector('.consoleOptions input').checked")))
    await click('.consoleOptions input')
  await page("for(let i=0;i<3;i++) console.error('overflow target')")
  await contains('overflow target')
  await shell("document.querySelector('.consoleRow').focus()")
  await key('.consoleRow', 'ArrowLeft')
  await step(2)
  const pinned = await selection()
  await page("for(let i=0;i<498;i++) console.debug('surrounding logs')")
  await until(
    () => shell("document.querySelector('.consoleStep span')?.textContent==='1 / 2'"),
    'first occurrence evicted'
  )
  assert.equal(
    await shell("document.querySelector('.consoleFirstError').textContent"),
    'Earliest retained error'
  )
  assert.equal(await shell("document.querySelector('.consolePanel').dataset.source"), engine)
  assert.match(
    await shell("document.querySelector('.consoleOmitted').textContent"),
    /Removed 1.*1 error$/
  )
  assert.equal(await selection(), pinned)
  assert.ok(await shell("document.activeElement.matches('.consoleRow[aria-selected=true]')"))
  await click('.consoleShowContext')
  await match('.consoleRow[data-anchor=true]')
  assert.equal((await rows()).length, 500)
  assert.ok(
    await shell(`(()=>{
    const row=document.querySelector('.consoleRow[data-anchor=true]').getBoundingClientRect()
    const box=document.querySelector('.consoleList').getBoundingClientRect()
    return row.top>=box.top && row.bottom<=box.bottom
  })()`)
  )
  await log('newest entry')
  await match('.consoleContext[role=status]')
  assert.equal(await shell("!!document.querySelector('.consoleDetail')"), false)
  await click('.consoleContext[role=status] button')
  await until(
    () => shell("document.querySelector('.consoleDetail pre')?.textContent==='newest entry'"),
    'resume from latest entry'
  )
  await click('.consoleClear')
  await match('.consoleEmpty')
  console.log('console-rollover-verified')
  await key('#tab-console', 'ArrowRight')
  await until(() => dock.getVisible(), 'tab wraps back to DevTools')
  assert.equal(native(), dock)
  await set({ simulatorColumnWidth: null })
  console.log('page-console-verified', engine)
}
