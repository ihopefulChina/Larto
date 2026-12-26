import assert from 'node:assert/strict'

export async function verifyPageFind({ win, guest, shell, page, click, until, tablet = false }) {
  const chord = (wc, code, shift = false, mod = true) => {
    let handled = false
    wc.emit(
      'before-input-event',
      {
        preventDefault() {
          handled = true
        }
      },
      {
        type: 'keyDown',
        code,
        shift,
        meta: mod && process.platform === 'darwin',
        control: mod && process.platform !== 'darwin'
      }
    )
    return handled
  }
  const shown = () =>
    until(() => shell("document.activeElement.matches('.pageFind input')"), 'focus page search')
  const closed = () =>
    until(() => shell("!document.querySelector('.pageFind')"), 'close page search')
  const type = (value, selector = '.pageFind input') =>
    shell(`(()=>{
    const input=document.querySelector('${selector}')
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)})
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })()`)
  const key = (key, shift = false, ime = false) =>
    shell(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{
    key:'${key}',shiftKey:${shift},isComposing:${ime},bubbles:true,cancelable:true
  }))`)
  const status = (expected) =>
    until(
      () => shell(`document.querySelector('.pageFind output')?.textContent==='${expected}'`),
      'find result ' + expected
    )
  const size = () =>
    page('[innerWidth,innerHeight,screen.width,screen.height,performance.timeOrigin]')
  const before = await size()
  const term = 'LartoFindRow'
  await page(`(()=>{
    const block=document.createElement('div')
    block.id='find-test'
    block.innerHTML='<input value="keep-page-draft"><p>LartoFindRow</p><p>lartofindrow</p><p>LartoFindRow</p><span style="position:absolute;right:22px;bottom:50px">findBottomCell</span>'
    document.body.append(block)
  })()`)
  if (tablet) {
    const inspector = await until(
      () =>
        win.contentView.children.find((v) => v.webContents?.getURL().startsWith('devtools:'))
          ?.webContents,
      'DevTools frontend for shortcut isolation'
    )
    assert.equal(chord(inspector, 'KeyF'), false)
    assert.equal(chord(inspector, 'KeyG'), false)
    assert.ok(chord(guest, 'KeyF'))
    await shown()
    await type('findBottomCell')
    await status('1 / 1')
    const target = await page(
      "document.querySelector('#find-test span').getBoundingClientRect().toJSON()"
    )
    await until(
      () =>
        shell(`(()=>{
      const port=document.querySelector('.simulatorContent')
      const p=port.getBoundingClientRect()
      const w=port.querySelector('webview')
      const r=w.getBoundingClientRect()
      const t=${JSON.stringify(target)}
      return port.scrollLeft>0 && port.scrollTop>0 && r.x+t.right*r.width/w.offsetWidth<=p.right+1 &&
      r.y+t.bottom*r.height/w.offsetHeight<=p.bottom+1
    })()`),
      'reveal match on both tablet axes'
    )
    await click('.pageFindClose')
    await closed()
    await shell("document.querySelector('.simulatorContent').scrollTo(0,0)")
    console.log('find-tablet-verified')
  } else {
    await type('https://draft.local/keep', '.urlbox input')
    assert.ok(chord(win.webContents, 'KeyF'))
    await shown()
    await type(term)
    await status('1 / 3')
    await key('Enter', false, true)
    await key('Escape', false, true)
    await status('1 / 3')
    await key('Enter')
    await status('2 / 3')
    await key('Enter', true)
    await status('1 / 3')
    assert.ok(chord(guest, 'KeyG', true))
    await status('3 / 3')
    assert.ok(chord(win.webContents, 'F3', false, false))
    await status('1 / 3')
    await click('.pageFind [aria-pressed=false]')
    await status('1 / 2')
    await click('.pageFind [data-step=previous]')
    await status('2 / 2')
    await click('.pageFind [data-step=next]')
    await status('1 / 2')
    assert.ok(chord(guest, 'KeyF'))
    await until(
      () => shell('document.activeElement.selectionEnd-document.activeElement.selectionStart===12'),
      'select current query'
    )
    await type('missing-search-needle')
    await status('No matches')
    await type('')
    await status('')
    await key('Escape')
    await closed()
    assert.ok(
      await shell(
        "document.activeElement.matches('.urlbox input') && document.activeElement.value==='https://draft.local/keep'"
      )
    )
    await key('Escape')
    await click('.quickTrigger')
    await type(process.platform === 'darwin' ? 'Cmd + F' : 'Ctrl + F', '.quickField input')
    await click('#quick-find')
    await shown()
    await type(term)
    await status('1 / 3')
    win.webContents.send('shell:command', { type: 'openSettings' })
    await closed()
    await until(() => shell("!!document.querySelector('.settings')"), 'settings replace search')
    chord(guest, 'KeyF')
    await shell('new Promise(resolve=>requestAnimationFrame(()=>resolve(true)))')
    assert.equal(await shell("!!document.querySelector('.pageFind')"), false)
    await click('.modal-head button')
    await until(() => shell("!document.querySelector('.modal')"), 'close settings after search')
    await click('.toolbarMore > button')
    await click('[data-page-find]')
    await shown()
    assert.equal(await shell('document.activeElement.value'), '')
    await type(term)
    await status('1 / 3')
    win.webContents.send('guest:identityChanged')
    await closed()
    console.log('find-page-verified')
  }
  assert.deepEqual(await size(), before)
  assert.equal(await page("document.querySelector('#find-test input').value"), 'keep-page-draft')
  await page("document.querySelector('#find-test').remove()")
}
