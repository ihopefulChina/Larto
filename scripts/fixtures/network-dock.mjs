import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { verifyNetworkOrigins } from './network-origins.mjs'

export async function verifyNetworkDock({
  win,
  guest,
  polls,
  activityReads,
  page,
  shell,
  until,
  readClipboard,
  engine,
  nativeView,
  click,
  settings,
  match
}) {
  const count = () => shell("document.querySelectorAll('.networkRows button').length")
  const input = () => shell("document.querySelector('.networkActions input').value")
  const clear = () => shell("window.larto.invoke('network:clear')")
  const dock = nativeView()
  await settings({ simulatorColumnWidth: 2000 })
  await click('button[data-network]')
  await match('#panel-network:not([hidden]) .networkActions')
  await until(() => !dock.getVisible(), 'native inspector hidden for network')
  assert.ok(
    await shell(
      "!document.querySelector('.modalMask') && getComputedStyle(document.querySelector('webview')).pointerEvents !== 'none'"
    )
  )
  await verifyPageTiming({ page, shell, until, click, match, readClipboard, engine })
  win.webContents.send('shell:command', { type: 'openAbout' })
  await match('.about')
  const covered = polls()
  await page("fetch('/parallel/stock').then(r=>r.status)")
  await sleep(900)
  assert.equal(polls(), covered)
  await click('.modal-head button')
  await until(() => polls() > covered, 'network resumes when modal closes')
  await match('.networkRows button[data-state=failed]')
  console.log('network-modal-verified')
  await verifyNavigations({ guest, page, shell, until, click, match, clear, engine })
  await verifyNetworkOrigins({ page, shell, until, click, match, clear, readClipboard, engine })
  await verifyComparison({ page, shell, until, click, match, clear, engine })
  await verifyRequestSelection({ page, shell, until, click, match, clear, readClipboard, engine })
  await clear()
  await page(
    `Promise.all(['stock','stores'].map(name=>fetch('/parallel/'+name+'?query-sentinel',{headers:{'X-Test':'header-sentinel'}}).then(r=>r.text())))`
  )
  const report = await until(async () => {
    const r = await shell("window.larto.invoke('network:read')")
    return r.rows.length === 2 && !r.summary.pending && r
  }, 'two concurrent fetches')
  assert.equal(report.source, engine)
  assert.equal(report.timeline.peak, 2)
  assert.equal(report.timeline.busyMs, report.timeline.spanMs)
  assert.doesNotMatch(JSON.stringify(report), /sentinel/)
  const stock = report.rows.find((row) => row.path === '/parallel/stock')
  const stores = report.rows.find((row) => row.path === '/parallel/stores')
  assert.ok(stock.phases.waitMs >= 100, JSON.stringify(stock.phases))
  assert.ok(stores.phases.receiveMs >= 100, JSON.stringify(stores.phases))
  for (const { phases, durationMs } of report.rows) {
    assert.equal(phases.prepareMs + phases.waitMs + phases.receiveMs, durationMs)
  }
  await match(
    '.networkView[data-source=' + engine + '] .networkRows [data-state=failed] .waterfall i'
  )
  await until(
    () => shell("document.querySelector('.networkView').clientWidth<=310"),
    'narrow network tab'
  )
  assert.ok(
    await shell(`[...document.querySelectorAll('.debugTabs,.networkView,.networkTable,.networkActions,.networkHeader,.networkDetail,.networkTotals')]
    .every(el=>el.scrollWidth<=el.clientWidth) && [...document.querySelectorAll('.waterfall i')].every(el=>el.offsetWidth>0)`)
  )
  const setFilterText = (value) =>
    shell(`(()=>{
    const el=document.querySelector('.networkActions input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)})
    el.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  const pick = (selector, value) =>
    shell(`(()=>{
    const el=document.querySelector(${JSON.stringify(selector)})
    el.value=${JSON.stringify(value)}
    el.dispatchEvent(new Event('change',{bubbles:true}))
  })()`)
  const escape = (selector) =>
    shell(`(()=>{
    const el=document.querySelector(${JSON.stringify(selector)})
    el.focus()
    el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))
  })()`)
  await click('.netToggle')
  await match('.networkBuilder .netValue option[value="503"]')
  await pick('.netValue', '503')
  await match('.networkSubset[data-source=' + engine + ']')
  assert.equal(await input(), 'status-code:503')
  assert.equal(await count(), 1)
  await match('.networkRows button[data-id="' + stock.id + '"]')
  await pick('.networkBuilder select:first-child', 'exclude')
  await pick('.netValue', '503')
  await match('.networkRows button[data-id="' + stores.id + '"]')
  assert.equal(await input(), '-status-code:503')
  assert.equal(await count(), 1)
  await click('.subsetToggle')
  await match('.subsetStats')
  assert.ok(
    await shell(
      `[...document.querySelectorAll('.networkBuilder,.networkSubset,.networkTabs,.networkTable,.networkView')].every(el=>el.scrollWidth<=el.clientWidth)`
    )
  )
  await escape('.netField')
  await until(
    () => shell("document.activeElement.matches('.netToggle[aria-expanded=false]')"),
    'close builder and return focus'
  )
  const query = 'type:xhr method:GET'
  await setFilterText(query)
  await match('.networkSubset[data-source=' + engine + '] .subsetPeak')
  assert.equal(await shell("document.querySelector('.subsetPeak b').textContent"), '2')
  await click('.subsetPeak')
  await match('.peakIntervals')
  assert.equal(await count(), 2)
  await click('.copyPeak')
  await until(() => readClipboard()?.startsWith('Filtered peak 2 ·'), 'copy the scoped peak')
  assert.doesNotMatch(readClipboard(), /method:GET|type:xhr|parallel|sentinel/)
  await click('.networkBack')
  await match('.networkActions input')
  assert.equal(await input(), query)
  await escape('.networkActions input')
  await until(async () => (await input()) === '', 'clear query with Escape')
  console.log('network-filter-verified', engine)
  await click('.networkRows button[data-id="' + stores.id + '"]')
  await match('.networkRows button[aria-pressed=true] .waterfall .phaseBar [data-phase=receive]')
  assert.ok(
    await shell(
      "document.querySelector('.networkRows button[aria-pressed=true] [data-phase=receive]').getBoundingClientRect().width>0"
    )
  )
  await match('.networkPhases li[data-phase=receive]')
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.networkPhases,.networkDetail')].every(el=>el.scrollWidth<=el.clientWidth)"
    )
  )
  await click('.networkRows button:first-child')
  await shell(
    `document.querySelector('.networkRows button').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))`
  )
  await until(
    () =>
      shell("document.activeElement.matches('.networkRows button:last-child[aria-pressed=true]')"),
    'second row by keyboard'
  )
  await click('.networkRows button[data-id="' + stores.id + '"]')
  await click('.networkTabs [data-filter=all]')
  await match('.networkRows button[data-id="' + stores.id + '"][aria-pressed=true]')
  await click('.networkTabs [data-filter=failed]')
  await match('.networkMissing[data-reason=outside]')
  assert.ok(!(await shell("!!document.querySelector('.networkDetail,.copyRequest')")))
  await click('.networkMissing button')
  await match('.networkRows button[data-id="' + stores.id + '"][aria-pressed=true]')
  await click('.networkRows button[data-id="' + stock.id + '"]')
  await click('.networkTabs [data-filter=failed]')
  await match('.networkRows button[data-state=failed][aria-pressed=true]')
  assert.equal(await count(), 1)
  await click('.copyRequest')
  await until(() => readClipboard()?.includes('503'), 'copy failure summary')
  assert.doesNotMatch(readClipboard(), /parallel|stock|sentinel/)
  assert.ok(readClipboard().includes('Waiting ' + stock.phases.waitMs + ' ms'))
  assert.ok(readClipboard().includes('Receiving ' + stock.phases.receiveMs + ' ms'))
  console.log('network-dock-phases-verified')
  await click('.networkDetail .activityLink')
  await match(
    '.activityList[data-source=' +
      engine +
      '] .activityRow[data-anchor][data-kind=network][data-problem]'
  )
  await click('.activityFilters [data-filter=problems]')
  await match('.activityRow[data-anchor][data-kind=network]')
  const beforeDetail = activityReads.length
  await click('.activityOpen')
  await match('.activityRecord[data-kind=network][data-id="' + stock.id + '"] .networkPhases')
  assert.deepEqual(activityReads.slice(beforeDetail), [['network:record', stock.id]])
  assert.equal(
    await shell("document.querySelector('.activityRecord [data-phase=wait] b').textContent"),
    await shell(
      "document.querySelector('.activityOriginal .networkDetail [data-phase=wait] b').textContent"
    )
  )
  const summary = readClipboard()
  await shell("window.larto.invoke('app:copyText','before activity copy')")
  await click('.activityRecord .copyRequest')
  await until(() => readClipboard() === summary, 'same redacted network summary')
  await click('.activityShareOpen')
  await match('.activityShare[data-source=' + engine + '] pre [data-anchor][data-problem]')
  const preview = await shell("document.querySelector('.activityShare pre').textContent")
  assert.match(preview, /Issues/)
  assert.match(preview, /HTTP 503/)
  assert.doesNotMatch(preview, /parallel|stock|sentinel|https?:|127\.0\.0\.1/)
  assert.equal(readClipboard(), summary)
  await click('.activityBack')
  await until(
    () => shell("document.activeElement.matches('.activityShareOpen')"),
    'restore the activity summary button'
  )
  assert.deepEqual(activityReads.slice(beforeDetail), [['network:record', stock.id]])
  await click('.activityOpen')
  await match('.activityFilters [data-filter=problems][aria-pressed=true]')
  await click('.activityBack')
  await match('.networkRows button[data-id="' + stock.id + '"][aria-pressed=true]')
  await match('.networkTabs [data-filter=failed][aria-pressed=true]')
  console.log('activity-network-verified', engine)
  await setFilterText('stock')
  await click('.networkActions button')
  // Pausing network updates must not defer inline rule replacement or auth dispatch.
  const result = await page(`(async()=>{
    const order=[]
    const auth=['config','requestAuthCode','requestAccess']
    const call=(name,params,local=false)=>new Promise(resolve=>WebViewJavascriptBridge.callHandler(name,params,r=>{
      if(local)order.push(r.errMsg)
      resolve(r.errorCode)
    }))
    const rules=[...auth,'getNetworkType'].map(apiName=>({apiName,response:{status:'fail'}}))
    const apply=call('$syncMockList',{mockList:rules},true)
    const hit=call('getNetworkType',{},true)
    const denied=auth.map(name=>call(name,{}))
    const clear=call('$mockListUpdated',{mockList:[]},true)
    const tick=new Promise(resolve=>setTimeout(()=>{order.push('timer');resolve()},0))
    order.push('returned')
    await Promise.resolve()
    order.push('microtask')
    await Promise.all([apply,hit,clear,tick])
    return [order,await Promise.all(denied)]
  })()`)
  assert.deepEqual(result, [
    [
      'returned',
      'microtask',
      '$syncMockList:ok',
      'getNetworkType:fail',
      '$mockListUpdated:ok',
      'timer'
    ],
    [99991691, 99991691, 99991691]
  ])
  await click('#tab-jsapi')
  await page("fetch('/parallel/stock').then(r=>r.status)")
  await click('#tab-network')
  await match('.networkActions button[aria-pressed=true]')
  assert.equal(await input(), 'stock')
  assert.equal(await count(), 1)
  await click('.networkActions button')
  await until(async () => (await count()) === 2, 'show requests collected while paused')
  await click('.networkActions button')
  await click('#tab-console')
  await clear()
  await click('#tab-network')
  await match('.networkEmpty')
  assert.equal(await input(), 'stock')
  await click('.networkActions button')
  await page("fetch('/parallel/stock').then(r=>r.status)")
  await until(async () => (await count()) === 1, 'request after clear')
  await verifyPeaks({ page, shell, until, match, click, clear, readClipboard, engine })
  await click('#tab-jsapi')
  await settings({ guestDebugIdentity: true })
  await click('#tab-network')
  await match('.networkActions button[aria-pressed=false]')
  await match('.networkTabs [data-filter=all][aria-pressed=true]')
  assert.equal(await input(), '')
  assert.equal(await count(), 0)
  assert.equal(await shell("document.querySelector('.networkHeader button').ariaPressed"), 'false')
  assert.equal(await shell("document.querySelectorAll('.networkBack,.networkPeakBand').length"), 0)
  assert.equal(await shell("!!document.querySelector('.diffOpen,.networkDiff')"), false)
  assert.equal(await shell("window.larto.invoke('network:poll').then(r=>r.baseline)"), undefined)
  await verifyRedirects({ page, shell, until, match, click, clear, readClipboard, engine })
  await settings({ guestDebugIdentity: false, simulatorColumnWidth: null })
  await click('#tab-devtools')
  await until(() => dock.getVisible(), 'restore original DevTools after network')
  assert.equal(nativeView(), dock)
  console.log('network-dock-verified', engine)
}

async function verifyNavigations({ guest, page, shell, until, click, match, clear, engine }) {
  const read = () => shell("window.larto.invoke('network:read')")
  const choose = (value) =>
    shell(`(()=>{
   const el=document.querySelector('.networkLoads')
   el.value=${JSON.stringify(String(value))}
   el.dispatchEvent(new Event('change',{bubbles:true}))
 })()`)
  const showing = (id) =>
    until(
      () => shell(`document.querySelector('.networkLoadBar strong')?.textContent==='#${id}'`),
      'navigation ' + id
    )
  const visible = () =>
    shell(
      "[...document.querySelectorAll('.networkRows button')].map(el=>Number(el.dataset.navigation))"
    )
  const reload = async () => {
    const before = await page('performance.timeOrigin')
    guest.reload()
    await until(
      async () =>
        !guest.isLoading() &&
        (await page("document.readyState==='complete'&&performance.timeOrigin!==" + before).catch(
          () => false
        )),
      'reload network sample'
    )
  }
  await clear()
  await reload()
  await page("fetch('/parallel/stock?navigation-sentinel').then(r=>r.text())")
  const first = await until(async () => {
    const r = await read()
    return r.navigations?.[0]?.firstFailure && r.navigations[0]
  }, 'first navigation failure')
  await match('.networkRows [data-id="' + first.firstFailure + '"][data-state=failed]')
  await choose('latest')
  await showing(first.id)
  await click('.networkLoadFailure')
  await match('.networkRows [aria-pressed=true][data-id="' + first.firstFailure + '"]')
  await click('.networkActions button[aria-pressed=false]')
  await reload()
  await page("fetch('/parallel/redirect').then(r=>r.text())")
  const report = await until(async () => {
    const r = await read()
    return (
      r.navigations?.length === 2 &&
      r.rows.some((row) => row.path === '/parallel/stores' && row.status === 200) &&
      r
    )
  }, 'second navigation with redirect')
  assert.equal(report.source, engine)
  const current = report.navigations[0]
  assert.notEqual(first.id, current.id)
  assert.equal(current.failed, 0)
  assert.doesNotMatch(JSON.stringify(report), /navigation-sentinel|redirect-sentinel/)
  assert.ok((await visible()).every((id) => id === first.id))
  await click('.networkActions button[aria-pressed=true]')
  await showing(current.id)
  await match('.networkMissing[data-reason=outside]')
  await click('.netFollow')
  await match('.networkRows [aria-pressed=true]')
  assert.ok((await visible()).every((id) => id === current.id))
  await click('.networkTabs [data-filter=redirect]')
  await until(async () => (await visible()).length === 2, 'only current redirect chain')
  await click('.networkRows [data-state=redirect]')
  await click('.chainSummary')
  await match('.chainSummary:disabled')
  await click('.networkBack')
  await showing(current.id)
  await match('.networkTabs [data-filter=redirect][aria-pressed=true]')
  await click('.networkTabs [data-filter=all]')
  const focusAndClick = (selector) =>
    shell(`(()=>{
    const button=document.querySelector('${selector}')
    button.focus()
    button.click()
  })()`)
  const returned = () =>
    until(
      () => shell("document.activeElement.matches('.networkRows [aria-pressed=true]')"),
      'focus returns to a selected request'
    )
  await focusAndClick('.networkLoadPin')
  await returned()
  await shell(
    "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
  )
  await until(
    () => shell("document.querySelector('.networkLoads').value==='all'"),
    'Escape returns to all navigations'
  )
  await returned()
  await focusAndClick('.networkLoadPin')
  await returned()
  await focusAndClick('.networkLoadReset')
  await returned()
  await focusAndClick('.networkLoadPin')
  await returned()
  await until(
    () => shell("document.querySelector('.networkLoads').value==='" + current.id + "'"),
    'pin navigation'
  )
  await reload()
  await until(
    () => shell("document.querySelectorAll('.networkLoads option').length>=5"),
    'third navigation recorded'
  )
  await showing(current.id)
  assert.ok((await visible()).every((id) => id === current.id))
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.networkView,.networkTabs,.networkLoadBar,.networkTable,.networkDetail')].every(el=>el.scrollWidth<=el.clientWidth+1)"
    )
  )
  await clear()
  await until(
    () => shell("!document.querySelector('.networkLoads,.networkLoadBar')"),
    'navigation reset'
  )
  console.log('network-navigation-verified', engine)
}

async function verifyPageTiming({ page, shell, until, click, match, readClipboard, engine }) {
  const timing = '.pageTiming[data-source=' + engine + ']'
  const marks = await page(`(()=>{
    const n=performance.getEntriesByType('navigation')[0]
    const p=performance.getEntriesByType('paint').find(e=>e.name==='first-contentful-paint')
    return [Math.round(n.responseStart), p ? Math.round(p.startTime) : null, Math.round(n.domContentLoadedEventEnd),Math.round(n.loadEventEnd)]
  })()`)
  assert.equal(await shell("window.larto.invoke('network:timing',-1,'unknown')"), null)
  // Changing the page's own methods must not affect inspection, and the
  // inspector must never need to patch them back.
  await page(
    'window.originalEntries = performance.getEntriesByType; performance.getEntriesByType=()=>[]; true'
  )
  try {
    await click('.timingOpen')
    await match(timing)
    const read = () =>
      shell("Array.from(document.querySelectorAll('.timingMarks dd'),el=>el.textContent)")
    const values = await read()
    for (const [i, ms] of marks.entries()) if (ms !== null) assert.equal(values[i], ms + ' ms')
    assert.equal(
      await shell(
        "Array.from(document.querySelectorAll('.timingStages b'),e=>parseInt(e.textContent)).reduce((a,b)=>a+b)"
      ),
      marks[3]
    )
    assert.ok(
      await shell(
        "Array.from(document.querySelectorAll('.pageTiming,.timingBody,.timingMarks,.timingStages')).every(e=>e.scrollWidth<=e.clientWidth+1)"
      )
    )
    await click('.timingCopy')
    await until(() => readClipboard()?.includes('TTFB'), 'navigation timing summary')
    assert.ok(readClipboard().includes('DOMContentLoaded'))
    assert.doesNotMatch(readClipboard(), /127\.0\.0\.1|sentinel|https?:/)
    await click('.timingRefresh')
    await match(timing)
    assert.equal((await read())[0], values[0])
    assert.equal(await page("performance.getEntriesByType('navigation').length"), 0)
    await shell(
      "document.querySelector('.timingRefresh').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))"
    )
    await until(
      () => shell("document.activeElement.matches('.timingOpen')"),
      'return focus to timing'
    )
  } finally {
    await page(
      'performance.getEntriesByType = window.originalEntries; delete window.originalEntries'
    )
  }
  console.log('page-timing-verified', engine)
}

async function verifyComparison({ page, shell, until, click, match, clear, engine }) {
  const fetchRows = (...paths) =>
    page(
      'Promise.all(' +
        JSON.stringify(paths) +
        '.map(p=>fetch("/parallel/"+p+"?test-sentinel").then(r=>r.text())))'
    )
  const waitFor = (count) =>
    until(async () => {
      const r = await shell("window.larto.invoke('network:read')")
      return r.rows.length === count && !r.summary.pending && r
    }, 'network comparison sample ' + count)
  await clear()
  await fetchRows('stock', 'stores')
  await waitFor(2)
  await match('.diffMark:enabled')
  await click('.networkTabs [data-filter=failed]')
  await click('.diffMark')
  await match('.diffOpen:enabled')
  const id = await shell("window.larto.invoke('network:poll').then(r=>r.baseline.id)")
  await click('#tab-console')
  await fetchRows('stock', 'stock', 'next')
  const sample = await waitFor(5)
  const latest = sample.rows.find((r) => r.path === '/parallel/stock')
  await click('#tab-network')
  await click('.diffOpen:enabled')
  await match('.networkDiff[data-source=' + engine + '] .diffRows')
  const count = () => shell("document.querySelectorAll('.diffRows details').length")
  assert.equal(await count(), 3)
  assert.ok(
    await shell(
      "document.querySelector('.diffRows summary').textContent.includes('/parallel/stock')"
    )
  )
  assert.ok(
    await shell(
      "document.querySelector('.diffRows summary [data-up=true]').textContent.includes('1 → 2')"
    )
  )
  assert.doesNotMatch(await shell("document.querySelector('.networkDiff').textContent"), /sentinel/)
  await click('[data-diff=absent]')
  assert.equal(await count(), 1)
  await click('[data-diff=errors]')
  await click('.diffRows summary')
  assert.ok(
    await shell(
      "Array.from(document.querySelectorAll('.networkDiff,.diffColumns,.diffDetails')).every(el=>el.scrollWidth<=el.clientWidth+1)"
    )
  )
  const search = (value) =>
    shell(`(()=>{
    const el=document.querySelector('.networkDiff input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)})
    el.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  await search('stock')
  await click('#tab-jsapi')
  await match('#panel-jsapi:not([hidden])')
  await shell("document.querySelector('#tab-network').focus()")
  await click('#tab-network')
  const kept = async () => {
    await match('.networkDiff:not([hidden]) [data-diff=errors][aria-pressed=true]')
    assert.equal(await shell("document.querySelector('.networkDiff input').value"), 'stock')
    assert.equal(await count(), 1)
    assert.ok(await shell("!!document.querySelector('.diffRows details[open] .diffSamples')"))
  }
  await kept()
  assert.equal(await shell('document.activeElement.id'), 'tab-network')
  await click('.quickTrigger')
  await match('#quick-sockets')
  await click('#quick-sockets')
  await match('.socketView .networkBack')
  await click('.socketView .networkBack')
  await kept()
  await until(
    () => shell("document.activeElement.matches('.networkDiff .networkBack')"),
    'restore comparison after WebSocket'
  )
  await click('.diffSamples section:nth-child(2) .diffSample')
  await match('.networkRows [data-id="' + latest.id + '"][aria-pressed=true]')
  await match('.diffReturn:enabled')
  assert.ok(
    await shell("document.querySelector('.diffVisit').textContent.includes('#" + latest.id + "')")
  )
  await shell(
    "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"
  )
  await kept()
  assert.equal(await shell('Number(document.activeElement.dataset.sample)'), latest.id)
  await fetchRows('stores')
  await waitFor(6)
  const second = () => shell("document.querySelector('.diffRange span:last-child b')?.textContent")
  assert.equal(await second(), '3')
  await click('.diffRefresh')
  await until(async () => (await second()) === '4', 'comparison refresh')
  await kept()
  await click('.networkBack')
  await match('.networkRows [data-id="' + latest.id + '"][aria-pressed=true]')
  await click('.diffOpen:enabled')
  await match('.diffRows')
  await search('stores')
  await until(async () => (await count()) === 1, 'filter comparison by complete path')
  await click('.diffRows summary')
  await match('details[open] .diffContributors button')
  assert.equal(
    await shell("document.querySelectorAll('details[open] [data-median=true]').length"),
    2
  )
  await click('details[open] .diffContributors button')
  assert.ok(await shell("document.activeElement.matches('.diffSample[data-median=true]')"))
  const median = await shell('document.activeElement.dataset.sample')
  await click('.diffSample[data-sample="' + median + '"]')
  await match('.networkRows [data-id="' + median + '"][aria-pressed=true]')
  await click('.diffOpen:enabled')
  await match('.networkDiff:not([hidden])')
  await match('.diffRows details[open]')
  assert.equal(await shell("document.querySelector('.networkDiff input').value"), 'stores')
  assert.equal(await shell('document.activeElement.dataset.sample'), median)
  console.log('network-comparison-return-verified', engine)
  await clear()
  await match('.diffMark:disabled')
  assert.equal(await shell("window.larto.invoke('network:compare'," + id + ')'), null)
  assert.equal(await shell("!!document.querySelector('.networkDiff,.networkDetail')"), false)
  console.log('network-comparison-verified', engine)
}

async function verifyRequestSelection({
  page,
  shell,
  until,
  click,
  match,
  clear,
  readClipboard,
  engine
}) {
  const read = () => shell("window.larto.invoke('network:read')")
  const pressed = () =>
    shell("document.querySelector('.networkRows [aria-pressed=true]')?.dataset.id")
  const byId = (id) => '.networkRows [data-id="' + id + '"]'
  const escape = () =>
    shell(
      "document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))"
    )
  await clear()
  await match('.networkEmpty')
  await page(`{
    window.pendingPair=[new AbortController(),new AbortController()]
    window.waitPair=pendingPair.map((c,i)=>fetch('/overlap/'+i+'?query-sentinel',{signal:c.signal}).then(r=>r.text()).catch(()=>null))
    void 0
  }`)
  try {
    await click('.networkTabs [data-filter=pending]')
    const pair = await until(async () => {
      const group = await read()
      return (
        group.summary.pending === 2 && group.rows.every((row) => row.overlap?.count === 1) && group
      )
    }, 'two open requests')
    const first = pair.rows.find((r) => r.path === '/overlap/0')
    const second = pair.rows.find((r) => r.path === '/overlap/1')
    await match(byId(second.id))
    await match(byId(first.id))
    await click(byId(first.id))
    await page('pendingPair[0].abort(); waitPair[0]')
    await match('.networkMissing[data-reason=outside]')
    assert.equal(await pressed(), undefined)
    assert.ok(!(await shell("!!document.querySelector('.networkDetail,.copyRequest')")))
    await match(byId(second.id))
    await click('.networkMissing button')
    await match(byId(first.id) + '[aria-pressed=true]')
    await match('.networkTabs [data-filter=all][aria-pressed=true]')
    await click('.copyRequest')
    await until(
      () => readClipboard()?.startsWith('#' + first.id + ' ·'),
      'copy the original request'
    )
    await click('.networkOverlapOpen')
    await match('.overlapSummary[data-anchor="' + first.id + '"]')
    assert.equal(await shell("document.querySelectorAll('.networkRows button').length"), 2)
    await click(byId(second.id))
    await match('.networkPair')
    await click('.copyOverlap')
    await until(
      () =>
        readClipboard()?.startsWith('#' + first.id + ' ·') &&
        readClipboard()?.includes('#' + second.id + ' ·'),
      'copy overlap'
    )
    assert.equal(readClipboard().split('\n').length, 3)
    assert.doesNotMatch(readClipboard(), /\/overlap|sentinel/)
    await click('.overlapSummary button')
    assert.equal(await pressed(), String(first.id))
    await page('pendingPair[1].abort(); waitPair[1]')
    await until(async () => !(await read()).summary.pending, 'both requests settled')
    await match(byId(second.id) + '[data-state=pending]')
    assert.ok(
      await shell(
        "[...document.querySelectorAll('.networkView,.networkActions,.overlapSummary,.networkTable,.networkTabs,.networkDetail')].every(el=>el.scrollWidth<=el.clientWidth)"
      )
    )
    await escape()
    await match(byId(second.id) + ':not([data-state=pending])')
    assert.equal(await pressed(), String(first.id))
    // Keep a real comparison open while the live buffer evicts the original.
    await click('.networkOverlapOpen')
    await match('.overlapSummary')
    await page(`(async()=>{
      for(let wave=0;wave<15;wave++){
        await Promise.all(Array.from({length:20},(_,n)=>fetch('/language?n='+(wave*20+n)).then(r=>r.text())))
      }
    })()`)
    await until(async () => {
      const r = await read()
      return r.rows.length === 300 && !r.summary.pending
    }, 'evict 300 rows')
    assert.equal(await shell("!!document.querySelector('.networkOmitted')"), false)
    assert.equal(await pressed(), String(first.id))
    await escape()
    await match('.networkMissing[data-reason=expired]')
    await match('.networkOmitted')
    assert.ok(
      !(await shell("!!document.querySelector('.copyRequest,.networkDetail,.networkBack')"))
    )
    await click('.networkMissing button')
    await match('.networkRows button:first-child[aria-pressed=true]')
    assert.notEqual(await pressed(), String(first.id))
    // The cap is already reached. Neither length nor total changes on the next batch.
    await verifyNetworkReading({ page, shell, until, click, match, engine })
  } finally {
    await page('pendingPair.forEach(c=>c.abort());Promise.all(waitPair)')
    await clear()
    await match('.networkEmpty')
  }
  console.log('network-overlap-verified', engine)
}

async function verifyNetworkReading({ page, shell, until, click, match, engine }) {
  const poll = (revision) => shell("window.larto.invoke('network:poll'," + revision + ')')
  const before = await poll(undefined)
  assert.equal(before.report.rows.length, 300)
  assert.equal(await poll(before.revision), null)
  await click('.networkRows button:last-child')
  await match('.networkRows button:last-child[aria-pressed=true]')
  await click('.netFollow')
  await until(
    () =>
      shell(
        "document.activeElement.matches('.networkRows button:first-child[aria-pressed=true]') && document.querySelector('.networkTable').scrollTop===0"
      ),
    'return to latest after reading older requests'
  )
  await click('.networkSeriesOpen')
  await match('.networkBack')
  await click('.networkBack')
  await until(
    () =>
      shell(
        "document.activeElement.matches('.networkRows button:first-child[aria-pressed=true]') && document.querySelector('.networkTable').scrollTop===0 && !document.querySelector('.netFollow')"
      ),
    'keep latest visible on return from series'
  )
  const table = "document.querySelector('.networkTable')"
  const position = () =>
    shell(`(()=>{
    const top=document.querySelector('.networkHeader').getBoundingClientRect().bottom
    const el=[...document.querySelectorAll('.networkRows button')].find(row=>row.getBoundingClientRect().bottom>top)
    return [el.dataset.id,Math.round(el.getBoundingClientRect().top-top)]
  })()`)
  await shell(`{
    const table=${table}
    table.dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:1060}))
    table.scrollTop=1060
    table.dispatchEvent(new Event('scroll'))
  }`)
  const initial = await position()
  assert.ok(initial[1] < 0)
  await page(
    "Promise.all(Array.from({length:10},(_,i)=>fetch('/language?new='+i).then(r=>r.text())))"
  )
  const next = await until(async () => {
    const change = await poll(before.revision)
    return change && !change.report.summary.pending && change
  }, 'refresh a full buffer')
  assert.equal(next.report.rows.length, 300)
  assert.equal(next.report.omitted, before.report.omitted + 10)
  assert.equal(next.report.source, engine)
  await match(
    '.networkRows button:first-child[data-id="' +
      next.report.rows[0].id +
      '"]:not([data-state=pending])'
  )
  assert.equal(
    await shell("document.querySelector('.networkOmitted').textContent"),
    `Latest 300 requests · ${next.report.omitted} removed`
  )
  assert.match(await shell("document.querySelector('.networkOmitted').title"), /Query strings/)
  assert.deepEqual(await position(), initial)
  await click('.networkActions button[aria-pressed=false]')
  await click('#tab-console')
  await click('#tab-network')
  await match('.networkActions button[aria-pressed=true]')
  assert.deepEqual(await position(), initial)
  await click('.networkActions button[aria-pressed=true]')
  console.log('network-reading-verified', engine)
}

// Start with an active "stock" search and failed-only filter. Leave a paused
// peak open offscreen for the identity change in the caller.
async function verifyPeaks({ page, shell, until, match, click, clear, readClipboard, engine }) {
  await clear()
  await match('.networkEmpty')
  const wave = (paths) =>
    page(
      `Promise.all(${JSON.stringify(paths)}.map(p=>fetch('/parallel/'+p+'?query-sentinel').then(r=>r.text())))`
    )
  const visible = () =>
    shell("[...document.querySelectorAll('.networkRows button')].map(b=>Number(b.dataset.id))")
  const key = (key) =>
    shell(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'${key}',bubbles:true,cancelable:true}))`
    )
  const read = () => shell("window.larto.invoke('network:read')")
  await wave(['stock', 'stores'])
  await wave(['stock', 'stores'])
  const report = await until(async () => {
    const value = await read()
    return value.rows.length === 4 && !value.summary.pending && value
  }, 'two parallel waves')
  assert.equal(report.source, engine)
  assert.equal(report.peaks.length, 2)
  const [first, last] = report.rows
    .slice()
    .reverse()
    .filter((r) => r.status === 503)
  await match('.networkRows [data-id="' + last.id + '"][data-state=failed]')
  await click('.networkHeader button')
  await click('.networkRows [data-id="' + first.id + '"]')
  await click('.networkOverlapOpen')
  await match('.overlapSummary[data-anchor="' + first.id + '"]')
  assert.equal((await visible()).length, 2)
  assert.ok(!(await visible()).includes(last.id))
  await key('Escape')
  await match('.networkTabs [data-filter=failed][aria-pressed=true]')
  assert.equal(await shell("document.querySelector('.networkActions input').value"), 'stock')
  await match('.networkHeader button[aria-pressed=true]')
  await match('.networkRows [aria-pressed=true][data-id="' + first.id + '"]')
  const series = report.series.find((group) => group.members.includes(first.id))
  assert.deepEqual(series.members, [first.id, last.id])
  assert.equal(series.firstFailure, first.id)
  assert.equal(series.failed, 2)
  await click('.networkSeriesOpen')
  await match('.seriesSummary')
  assert.deepEqual(await visible(), series.members)
  await click('.seriesLongest')
  await match('.networkRows [aria-pressed=true][data-id="' + series.longest + '"]')
  await click('.seriesFailed')
  await match('.networkRows [aria-pressed=true][data-id="' + first.id + '"]')
  await key('ArrowDown')
  await match('.networkRows [aria-pressed=true][data-id="' + last.id + '"]')
  await match('.seriesGap')
  assert.ok(await shell("document.querySelector('.seriesGap').textContent.includes('2 / 2')"))
  await click('.copySeries')
  await until(
    () => readClipboard()?.includes('Same path') && readClipboard()?.includes('#' + last.id + ' ·'),
    'copy path series'
  )
  assert.doesNotMatch(readClipboard(), /stock|parallel|sentinel/)
  assert.equal(readClipboard().split('\n').length, 3)
  assert.ok(
    await shell(
      "[...document.querySelectorAll('.networkView,.networkActions,.seriesSummary,.networkTabs,.networkDetail')].every(el=>el.scrollWidth<=el.clientWidth)"
    )
  )
  await click('.seriesOriginal')
  await key('Escape')
  await match('.networkTabs [data-filter=failed][aria-pressed=true]')
  await match('.networkHeader button[aria-pressed=true]')
  await match('.networkRows [aria-pressed=true][data-id="' + first.id + '"]')
  assert.equal(await shell("document.querySelector('.networkActions input').value"), 'stock')
  console.log('network-series-verified', engine)
  await click('.networkPeakOpen')
  const checkInterval = async (i) => {
    const rows = report.rows
      .slice()
      .reverse()
      .slice(i * 2, i * 2 + 2)
    const start = Math.max(...rows.map((r) => r.offsetMs))
    const end = Math.min(...rows.map((r) => r.offsetMs + r.durationMs))
    assert.deepEqual(report.peaks[i], { offsetMs: start, durationMs: end - start })
    await until(
      () =>
        shell(
          `document.querySelector('.peakIntervals select')?.selectedIndex===${i} && document.activeElement.matches('.networkRows [aria-pressed=true]')`
        ),
      'peak selection ' + i
    )
    assert.deepEqual(
      await visible(),
      rows.map((r) => r.id)
    )
    assert.ok(
      await shell(`document.querySelectorAll('.networkPeakBand').length===2 && [...document.querySelectorAll('.networkPeakBand')].every(e=>e.offsetWidth>0)
      && [...document.querySelectorAll('.networkView,.networkActions,.peakIntervals,.networkTable,.networkTotals')].every(el=>el.scrollWidth<=el.clientWidth)`)
    )
  }
  await checkInterval(0)
  await match('.networkRows [aria-pressed=true][data-id="' + first.id + '"]')
  await key('ArrowRight')
  await checkInterval(1)
  await click('.copyPeak')
  await until(() => readClipboard()?.includes('#' + last.id + ' ·'), 'copy peak')
  assert.deepEqual(
    [...readClipboard().matchAll(/#(\d+) ·/g)].map((m) => Number(m[1])),
    await visible()
  )
  assert.doesNotMatch(readClipboard(), /\/parallel|stock|stores|sentinel/i)
  await click('.peakIntervals button:first-of-type')
  await checkInterval(0)
  await wave(['redirect', 'orders', 'payments'])
  const updated = await until(async () => {
    const value = await read()
    return value.rows.length === 8 && !value.summary.pending && value
  }, 'higher peak including a redirect')
  assert.equal(updated.timeline.peak, 3)
  await click('#tab-console')
  await click('#tab-network')
  await match('.peakIntervals')
  assert.equal(await shell("document.querySelector('.networkTotals b').textContent"), '4')
  await click('.networkRows button')
  await shell("document.querySelector('.networkRows button').focus()")
  await key('Escape')
  await match('.networkHeader button[aria-pressed=true]')
  await match('.networkTabs [data-filter=failed][aria-pressed=true]')
  await match('.networkRows [aria-pressed=true][data-id="' + first.id + '"]')
  assert.equal(await shell("document.querySelector('.networkActions input').value"), 'stock')
  await until(
    () =>
      shell(
        "document.querySelector('.networkPeakOpen b')?.textContent==='3' && !document.querySelector('.networkRows [data-state=pending]')"
      ),
    'refresh after frozen peak'
  )
  await click('.diffMark:enabled')
  await match('.diffOpen:enabled')
  await click('.networkActions button[aria-pressed=false]')
  await click('.networkPeakOpen')
  await match('.networkPeakBand')
  const ids = await visible()
  const chain = updated.rows.filter((r) => r.chain).reverse()
  const hop = chain.find((r) => ids.includes(r.id))
  await click('.networkRows [data-id="' + hop.id + '"]')
  await match('.chainSummary')
  await click('.chainSummary')
  await match('.chainSummary:disabled')
  assert.deepEqual(
    await visible(),
    chain.map((r) => r.id)
  )
  await key('Escape')
  await match('.networkPeakBand')
  assert.deepEqual(await visible(), ids)
  await match('.networkRows [aria-pressed=true][data-id="' + hop.id + '"]')
  await click('.networkBack')
  await match('.networkActions button[aria-pressed=true]')
  await click('.networkPeakOpen')
  await match('.networkPeakBand')
  console.log('network-peaks-verified', engine)
}

async function verifyRedirects({ page, shell, until, match, click, clear, readClipboard, engine }) {
  const read = () => shell("window.larto.invoke('network:read')")
  const visibleIds = () =>
    shell("[...document.querySelectorAll('.networkRows button')].map(b=>Number(b.dataset.id))")
  const hops = () =>
    shell("[...document.querySelectorAll('.networkHops button')].map(b=>Number(b.dataset.hop))")
  const loaded = await page('performance.timeOrigin')
  assert.deepEqual(
    await page(`Promise.all([
    fetch('/chain/create?token=query-sentinel',{method:'POST',body:'body-sentinel'}),
    fetch('/chain/list')
  ].map(p=>p.then(r=>r.text())))`),
    ['GET', 'GET']
  )
  const report = await until(async () => {
    const value = await read()
    return value.rows.length === 5 && !value.summary.pending && value
  }, 'redirected POST and concurrent GET')
  assert.equal(report.source, engine)
  assert.doesNotMatch(JSON.stringify(report), /sentinel/)
  const chain = report.rows.filter((r) => r.chain?.count === 3).reverse()
  assert.deepEqual(
    chain.map((r) => [r.method, r.status, r.chain.index]),
    [
      ['POST', 307, 0],
      ['POST', 303, 1],
      ['GET', 404, 2]
    ]
  )
  const ids = chain.map((r) => r.id)
  assert.equal(chain[2].chain.spanMs, chain[2].startMs + chain[2].durationMs - chain[0].startMs)
  // Either concurrent fetch can own the newest row. Check the default
  // selection first, then explicitly inspect each chain by its final ID.
  await match('.networkRows button[data-id="' + report.rows[0].id + '"][aria-pressed=true]')
  const pair = report.rows.filter((r) => r.chain?.count === 2).reverse()
  assert.deepEqual(
    pair.map((r) => r.status),
    [302, 200]
  )
  for (const group of [pair, chain]) {
    const final = group.at(-1).id
    const row = '.networkRows button[data-id="' + final + '"]'
    await match(row)
    await click(row)
    await match('.networkHops button[data-hop="' + final + '"][aria-current=step]')
    assert.deepEqual(
      await hops(),
      group.map((r) => r.id)
    )
  }
  await click('.networkHeader button')
  await click('.networkTabs [data-filter=failed]')
  await match('.networkRows [data-state=failed][aria-pressed=true]')
  assert.deepEqual(await visibleIds(), [ids[2]])
  assert.deepEqual(await hops(), ids)
  await click('.networkHops button:first-child')
  await match('.networkBack')
  assert.deepEqual(await visibleIds(), ids)
  await match('.networkHops button:first-child[aria-current=step]')
  await click('.networkHops button:nth-child(2)')
  await match('.networkHops button:nth-child(2)[aria-current=step]')
  assert.ok(
    await shell(
      "document.querySelector('.networkDetail code').textContent.includes('/chain/validate')"
    )
  )
  await click('.copyChain')
  await until(
    () => readClipboard()?.includes('307') && readClipboard().includes('303'),
    'chain clipboard'
  )
  assert.deepEqual(
    readClipboard()
      .split('\n')
      .map((line) => Number(line.match(/^#(\d+)/)[1])),
    ids
  )
  assert.doesNotMatch(readClipboard(), /sentinel|chain|validate|unavailable/)
  await click('.networkBack')
  await match('.networkTabs [data-filter=failed][aria-pressed=true]')
  await match('.networkHeader button[aria-pressed=true]')
  assert.deepEqual(await visibleIds(), [ids[2]])
  await click('.networkTabs [data-filter=redirect]')
  await until(async () => (await visibleIds()).length === 5, 'redirects include final requests')
  await clear()
  await match('.networkEmpty')
  await page("fetch('/chain/loop').catch(()=>false)")
  const loop = await until(async () => {
    const current = await read()
    return current.rows.find((r) => r.error === 'ERR_TOO_MANY_REDIRECTS')
  }, 'Chromium redirect limit')
  assert.equal(loop.issue, 'redirectLimit')
  await click('.networkTabs [data-filter=failed]')
  await match('.networkHops button[data-state=failed][aria-current=step]')
  assert.ok(loop.chain.count > 3)
  assert.equal((await hops()).length, loop.chain.count)
  assert.ok(
    await shell(`(() => {
    const track=document.querySelector('.networkHops')
    const current=track.querySelector('[aria-current]').getBoundingClientRect()
    return current.right<=track.getBoundingClientRect().right+1 &&
      [...document.querySelectorAll('.networkView,.networkDetail,.networkChain,.networkTabs')].every(e=>e.scrollWidth<=e.clientWidth)
  })()`)
  )
  await click('.networkHops button:first-child')
  await match('.networkBack')
  await click('.networkActions button')
  await clear()
  await match('.networkEmpty')
  assert.ok(await shell("!document.querySelector('.networkHops,.networkBack')"))
  assert.equal(await page('performance.timeOrigin'), loaded)
  console.log('network-redirects-verified', engine)
}
