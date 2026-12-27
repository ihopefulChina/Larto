import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

// This fixture accepts a single local upgrade at a time. Chromium supplies
// masked client frames. No parsing or feedback loop is needed on the server.
export async function verifySockets({
  server,
  guest,
  page,
  shell,
  click,
  match,
  until,
  settings,
  nativeView,
  engine
}) {
  const connections = new Set()
  const upgrade = (req, socket) => {
    connections.add(socket)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => connections.delete(socket))
    if (!req.url.startsWith('/events?'))
      return socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
        accept +
        '\r\nX-Test: header-sentinel\r\n\r\n'
    )
    socket.once('data', () => {
      const body = Buffer.from('消息-preview')
      socket.write(
        Buffer.concat([Buffer.from([129, body.length]), body, Buffer.from([130, 3, 9, 8, 7])])
      )
    })
  }
  const read = () => shell("window.larto.invoke('sockets:read')")
  const connect = () =>
    page(`new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('local socket timed out')),8000)
    const ws=window.previewSocket=new WebSocket('ws://127.0.0.1:${server.address().port}/events?token=query-sentinel')
    ws.binaryType='arraybuffer'
    ws.onopen=()=>{ws.send('发送');ws.send(new Uint8Array([1,2]))}
    ws.onerror=()=>{clearTimeout(timer);reject(Error('local socket failed'))}
    ws.onclose=()=>{clearTimeout(timer);reject(Error('early socket close'))}
    const replies=[]
    ws.onmessage=e=>{replies.push(typeof e.data==='string'?e.data:[...new Uint8Array(e.data)]);if(replies.length===2){clearTimeout(timer);resolve(replies)}}
  })`)
  const close = async () => {
    await page('window.previewSocket?.close()')
    for (const peer of connections) peer.end(Buffer.from([136, 2, 3, 232]))
  }
  const start = async () => {
    await match('.socketRecord:enabled[aria-pressed=false]')
    await click('.socketRecord')
    await match('.socketView[data-recording=true]')
  }
  const dock = nativeView()
  server.on('upgrade', upgrade)
  try {
    await click('#tab-network')
    await match('.socketOpen')
    await click('.socketOpen')
    await match('.socketOption input:enabled')
    assert.equal((await read()).recording, false)
    assert.equal(await shell("window.larto.invoke('sockets:start',-1,'stale',true)"), false)
    const reload = async () => {
      const before = await page('performance.timeOrigin')
      guest.reload()
      await until(
        async () =>
          !guest.isLoading() &&
          (await page("document.readyState==='complete'&&performance.timeOrigin!==" + before).catch(
            () => false
          )),
        'socket reload'
      )
    }
    const inset = () =>
      page(`(()=>{const probe=document.createElement('div')
      probe.style.paddingBottom='env(safe-area-inset-bottom)';document.body.append(probe)
      const value=getComputedStyle(probe).paddingBottom;probe.remove();return value})()`)
    await click('.socketOption input')
    await reload()
    await match('.socketOption input:enabled:not(:checked)')
    assert.equal(await inset(), '20px')
    await start()
    await reload()
    assert.equal(await inset(), '20px')
    const profile = (name) =>
      shell("window.larto.invoke('network:setProfile'," + guest.id + ",'" + name + "')")
    assert.equal(await profile('4g'), true)
    assert.equal(await profile('normal'), true)
    assert.equal(await inset(), '20px')
    await click('#tab-devtools')
    await until(() => dock.getVisible(), 'native inspector alongside socket capture')
    assert.deepEqual(await connect(), ['消息-preview', [9, 8, 7]])
    const data = await until(async () => {
      const r = await read()
      return r?.frames.length === 4 && r
    }, 'socket exchange')
    assert.equal(data.connections[0].status, 101)
    assert.equal(data.source, engine)
    assert.equal(data.streams[0].sentBytes, 8)
    assert.equal(data.streams[0].receivedBytes, Buffer.byteLength('消息-preview') + 3)
    assert.doesNotMatch(JSON.stringify(data), /query-sentinel|header-sentinel|消息-preview|发送/)
    assert.equal(
      await shell("window.larto.invoke('sockets:preview'," + data.frames[0].id + ')'),
      null
    )
    await close()
    await until(async () => (await read())?.connections[0]?.state === 'closed', 'normal close')
    await page(
      `new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('denied upgrade timed out')),8000);new WebSocket('ws://127.0.0.1:${server.address().port}/deny?token=query-sentinel').onclose=()=>{clearTimeout(timer);resolve(true)}})`
    )
    // Chromium may omit the reason when multiple inspectors are attached.
    await until(async () => (await read())?.connections[1]?.state === 'error', 'denied upgrade')
    const denied = (await read()).connections[1]
    if (denied.status !== undefined) assert.equal(denied.status, 403)
    assert.doesNotMatch(JSON.stringify(await read()), /query-sentinel|header-sentinel/)
    await click('#tab-network')
    await match('.socketStats [data-state=error]')
    await match('.socketQuery:disabled')
    await click('.socketRecord')
    await match('.socketOption input:enabled')
    await click('.socketOption input')
    await start()
    await connect()
    await match('.socketRows button:nth-child(4)')
    await click('.socketRows [data-direction=received]')
    await match('.socketPreview pre')
    assert.equal(
      await shell("document.querySelector('.socketPreview pre').textContent"),
      '消息-preview'
    )
    const record = await read()
    assert.doesNotMatch(JSON.stringify(record), /query-sentinel|header-sentinel|消息-preview|发送/)
    assert.ok(
      await shell(
        "[...document.querySelectorAll('.socketView,.socketBody,.socketStream,.socketRows')].every(el=>el.scrollWidth<=el.clientWidth+1)"
      )
    )
    const frame = record.frames.find((f) => f.preview && !f.sent)
    await click('#tab-devtools')
    await until(() => dock.getVisible(), 'inspect selected socket')
    await click('.toolBar-actions [data-network]')
    await until(
      () => shell("document.activeElement.matches('.socketView .networkBack')"),
      'recording button focuses the socket panel'
    )
    await match('.socketRows [data-direction=received][aria-pressed=true]')
    await match('.socketPreview pre')
    const fill = (selector, value) =>
      shell(`(()=>{
      const input=document.querySelector('${selector}')
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)})
      input.dispatchEvent(new Event('input',{bubbles:true}))
    })()`)
    const key = (key, shiftKey = false) =>
      shell(
        `document.querySelector('.socketQuery').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'${key}',shiftKey:${shiftKey}}))`
      )
    const rows = (n) =>
      until(
        () =>
          shell(
            "document.querySelectorAll('.socketRows button').length===" +
              n +
              " && !document.querySelector('.socketMatches[aria-busy=true]')"
          ),
        'socket filter with ' + n + ' matches'
      )
    await fill('.socketQuery', 'PREVIEW')
    await rows(1)
    await match('.socketPreview mark')
    assert.equal(
      await shell("document.querySelector('.socketPreview mark').textContent"),
      'preview'
    )
    await match('.socketView[data-source=' + engine + ']')
    await fill('.socketMin', '99')
    await rows(0)
    assert.equal(await shell("!!document.querySelector('.socketPreview')"), false)
    await key('Escape')
    await rows(4)
    await match('.socketPreview pre')
    await click('.socketStream .networkTabs button:nth-child(2)')
    await rows(2)
    await fill('.socketQuery', '发送')
    await key('Enter')
    await rows(1)
    await match('.socketPreview mark')
    assert.equal(await shell("document.querySelector('.socketPreview pre').textContent"), '发送')
    await click('#tab-devtools')
    await until(() => dock.getVisible(), 'inspect during socket search')
    await click('#tab-network')
    await match('.socketPreview mark')
    assert.equal(await shell("document.querySelector('.socketQuery').value"), '发送')
    await click('.socketReset')
    await rows(4)
    await match('.socketRows [data-direction=sent][aria-pressed=true]')
    await shell(
      "(()=>{const s=document.querySelector('.socketKind');s.value='binary';s.dispatchEvent(new Event('change',{bubbles:true}))})()"
    )
    await rows(2)
    await fill('.socketMin', '3')
    await rows(1)
    await match('.socketRows [data-direction=received]')
    await key('Escape')
    await rows(4)
    console.log('socket-search-verified', engine)
    await click('.socketView .networkBack')
    await until(
      () => shell("document.activeElement.matches('.socketOpen')"),
      'socket back restores focus'
    )
    // Switching identities must clear opt-in bodies even if the same guest and socket stay alive.
    await settings({ guestDebugIdentity: true })
    await until(async () => !(await read())?.recording, 'identity revoked socket listener')
    await page("previewSocket.send('after-revoke')")
    await close()
    assert.equal(await shell("window.larto.invoke('sockets:preview'," + frame.id + ')'), null)
    assert.equal((await read()).frames.length, 0)
    await settings({ guestDebugIdentity: false })
    await match('.socketOpen')
    await click('.socketOpen')
    await start()
    await connect()
    await match('.socketRows button:nth-child(4)')
    await click('.socketRows button:nth-child(4)')
    await fill('.socketMin', '3')
    await rows(3)
    await click('.socketRecord')
    await match('.socketOption input:enabled')
    await match('.socketRows button:nth-child(3)[aria-pressed=true]')
    assert.equal(await shell("document.querySelector('.socketMin').value"), '3')
    await close()
    await click('.socketClear')
    await match('.socketEmpty')
    assert.equal((await read()).connections.length, 0)
    await click('.socketView .networkBack')
    await click('#tab-devtools')
    await until(() => dock.getVisible(), 'inspector preserved after socket capture')
    assert.equal(nativeView(), dock)
    assert.ok(guest.debugger.isAttached())
    console.log('socket-verified', engine)
  } finally {
    server.off('upgrade', upgrade)
    for (const peer of connections) peer.destroy()
  }
}
