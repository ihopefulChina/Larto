import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const executable = process.argv[2]
if (!executable) throw new Error('usage: node scripts/verify-packaged-sidecar.mjs <executable>')

// Exercise the real packaged HTTP listener, independent of any Electron fallback.
async function verifyMcp() {
  const child = spawn(resolve(executable), ['--mcp', '0', 'test'], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true
  })
  const lines = createInterface({ input: child.stdout })
  const exited = once(child, 'close')
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000)
  try {
    const [line] = await Promise.race([
      once(lines, 'line'),
      exited.then(() => {
        throw new Error('MCP listener exited before ready')
      })
    ])
    const ready = JSON.parse(line)
    assert.equal(ready.method, 'mcp.ready')
    const port = ready.params.port
    assert(Number.isInteger(port) && port > 0 && port <= 65535)
    const send = async (method, params) => {
      const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 'probe', method, params }),
        signal: AbortSignal.timeout(5000)
      })
      assert.equal(response.status, 200)
      const data = (await response.text()).split(/\r?\n/).find((s) => s.startsWith('data:'))
      assert(data)
      return JSON.parse(data.slice(5))
    }
    const catalog = JSON.parse(
      readFileSync(new URL('../packages/larto-mcp/src/tools.json', import.meta.url), 'utf8')
    )
    assert.deepEqual(await send('tools/list'), { jsonrpc: '2.0', id: 'probe', result: catalog })
    assert.deepEqual(ready.params.catalog, catalog)
    // Inspect the packaged listener's private requests before the host can
    // apply any defaults. Reply with an empty buffer, as on a fresh page.
    const result = { content: [{ type: 'text', text: '[]' }] }
    for (const [name, args] of [
      ['network_log', { limit: 50, filter: 'all' }],
      ['get_console', { limit: 100 }],
      ['get_jsapi_log', { limit: 100 }]
    ]) {
      const received = once(lines, 'line').then(([line]) => {
        const call = JSON.parse(line)
        assert.equal(call.method, 'mcp.tool')
        assert.deepEqual(call.params, { name, arguments: args })
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: call.id, result }) + '\n')
      })
      const [reply] = await Promise.all([send('tools/call', { name, arguments: {} }), received])
      assert.deepEqual(reply, { jsonrpc: '2.0', id: 'probe', result })
    }
    child.stdin.end()
    assert.deepEqual(await exited, [0, null])
    console.log(`Verified MCP listener, log queries and ${catalog.tools.length} tools on loopback`)
  } finally {
    clearTimeout(timer)
    lines.close()
    if (child.exitCode === null) child.kill('SIGKILL')
  }
}

function callRpc(args, cases) {
  // Closing stdin lets the server flush and exit normally, including on Windows.
  const stdout = execFileSync(resolve(executable), args, {
    env: { ...process.env, LARTO_SIDECAR_DATA_DIR: dir },
    input: cases
      .map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      .join(''),
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true
  })
  return stdout
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
}

function verifyRpc(args, cases) {
  assert.deepEqual(
    callRpc(args, cases),
    cases.map(([, , result], id) => ({ jsonrpc: '2.0', id, result }))
  )
}

function verifyPreviewCheck() {
  const args = ['--preview-check']
  verifyRpc(args, [['preview.lan_ready', {}, true]])
  const denied = callRpc(args, [
    ['settings.load', {}],
    ['preview.check_lan', { address: 'localhost', port: 3000 }],
    ['preview.check_lan', { address: '192.0.2.1', port: 0 }],
    ['preview.check_lan', { address: '192.0.2.1', port: 3000, url: '/' }]
  ])
  assert.deepEqual(
    denied.map((r) => r.error.code),
    [-32601, -32602, -32602, -32602]
  )
  assert.equal(callRpc([], [['preview.check_lan', {}]])[0].error.code, -32601)
  console.log('Verified isolated local preview check and invalid targets')
}

function verifyFileCatalog() {
  const scope = 'a'.repeat(64)
  const folder = join(dir, 'h5-files', scope)
  mkdirSync(folder, { recursive: true })
  const key = Buffer.from('报告.txt').toString('hex') + '.bin'
  const file = join(folder, key)
  writeFileSync(file, 'hello')
  writeFileSync(join(folder, 'ff.bin'), 'invalid name')
  const modifiedNs = statSync(file, { bigint: true }).mtimeNs.toString()
  verifyRpc(
    ['--saved-files'],
    [
      ['files.catalog', { scope }, { entries: [{ key, size: 5, modifiedNs }], used: 5 }],
      ['files.catalog', { scope: 'b'.repeat(64) }, { entries: [], used: 0 }]
    ]
  )
  for (const args of [[], ['--account']])
    assert.equal(callRpc(args, [['files.catalog', { scope }]])[0].error.code, -32601)
  const denied = callRpc(
    ['--saved-files'],
    [
      ['settings.load', {}],
      ['files.remove', { scope }],
      ['files.catalog', { scope, path: file }]
    ]
  )
  assert.deepEqual(
    denied.map((r) => r.error.code),
    [-32601, -32601, -32602]
  )
  assert.equal(readFileSync(file, 'utf8'), 'hello')
  console.log('Verified read-only virtual file catalog and isolated scope')
}

function verifyLoginRoutes() {
  const [routes, invalid] = callRpc(
    [],
    [
      ['passport.login_routes', {}],
      ['passport.login_routes', { redirect_uri: 'private' }]
    ]
  )
  assert.equal(invalid.error.code, -32602)
  assert(!JSON.stringify(invalid).includes('private'))
  for (const [brand, domain, language] of [
    ['feishu', 'feishu.cn', 'zh-CN'],
    ['lark', 'larksuite.com', 'en-US']
  ]) {
    for (const locale of ['zh-CN', 'en-US']) {
      const success =
        'https://open.' +
        domain +
        '/miniprogram/api/v4/opdev_ide/pages/success.html?lang=' +
        language
      const query = new URLSearchParams({ app_id: '7', redirect_uri: success, lang: locale })
      assert.equal(
        routes.result[brand][locale],
        'https://passport.' + domain + '/accounts/page/login?' + query
      )
    }
  }
  console.log('Verified four fixed passport login URLs without opening a session')
  const [selection, rejected] = callRpc(
    [],
    [
      [
        'passport.tenant_plan',
        {
          rows: [
            [1, 1, 0],
            [2, 1, 0],
            [1, 2, 1],
            [1, 1, 2],
            [2, 1, 2],
            [2, 1, 3]
          ]
        }
      ],
      ['passport.tenant_plan', { rows: [], credential: 'private' }]
    ]
  )
  assert.deepEqual(selection.result, [
    { row: 0, credential: 3 },
    { row: 1, credential: null }
  ])
  assert.equal(rejected.error.code, -32602)
  assert.ok(!JSON.stringify(rejected).includes('private'))
  console.log('Verified tenant selection by ordinal without identifiers')
}

function verifyScan() {
  const text = 'Larto-扫码-smoke'
  // Intel smoke runs in a clean checkout without node_modules. Fixed UTF-8
  // reference from qrcode.create(text), independent of the bundled encoder.
  const symbol = [
    '1111111011011110001111111',
    '1000001010100100101000001',
    '1011101010010110101011101',
    '1011101001010011101011101',
    '1011101010000110101011101',
    '1000001001000110001000001',
    '1111111010101010101111111',
    '0000000001010011100000000',
    '1001111110001110110010111',
    '0010000000111011000100110',
    '1110111110101011101101101',
    '0111110100010010000011101',
    '1111101100110110110100011',
    '1011100110101001100101000',
    '1100011101100011001001111',
    '1010100111001111101001101',
    '1011101000111001111111100',
    '0000000011110001100011011',
    '1111111011001110101010001',
    '1000001010110101100010000',
    '1011101010010101111111001',
    '1011101011101101100011011',
    '1011101001110100111000011',
    '1000001001111100011011011',
    '1111111010011101101011001'
  ]
  const width = (symbol.length + 8) * 4
  const frame = Buffer.alloc(width * width, 255)
  for (let y = 16; y < width - 16; y++)
    for (let x = 16; x < width - 16; x++) {
      if (symbol[(y >> 2) - 4][(x >> 2) - 4] === '1') frame[y * width + x] = 0
    }
  const input = { width, height: width, pixels: frame.toString('base64') }
  verifyRpc(
    [],
    [
      ['scan.decode', { ...input, kinds: ['qrCode'] }, { kind: 'qrCode', text }],
      ['scan.decode', { ...input, kinds: ['barCode'] }, null]
    ]
  )
  console.log('Verified scanning UTF-8 QR codes and filtering by format')
  for (const [url, short] of [
    ['https://a.cn/', true],
    ['https://example.org/reports?q=' + 'a'.repeat(1430) + '#demo', false]
  ]) {
    const schema = 'lark://client/web?' + new URLSearchParams({ isDev: '1', url })
    const [{ result: qr }] = callRpc([], [['preview.qr', { schema }]])
    const cells = Buffer.from(qr.modules, 'base64')
    assert.equal(cells.length, qr.size ** 2)
    if (short) {
      // This exact byte stream with mask 2 creates an extra finder at
      // (16,18). The native decoder alone also reads the old, ambiguous PNG.
      assert.equal(qr.size, 33)
      assert.ok(Number.isInteger(qr.mask) && qr.mask >= 0 && qr.mask <= 7 && qr.mask !== 2)
    } else {
      assert.ok(qr.size > 100 && qr.size <= 177)
    }
    const side = short ? 240 : (qr.size + 8) * 6
    const scale = Math.floor(side / (qr.size + 8))
    const border = Math.ceil((side - qr.size * scale) / 2)
    const data = Buffer.alloc(side ** 2, 255)
    for (let y = 0; y < qr.size * scale; y++) {
      for (let x = 0; x < qr.size * scale; x++) {
        const cell = Math.floor(y / scale) * qr.size + Math.floor(x / scale)
        if (cells[cell]) data[(y + border) * side + x + border] = 0
      }
    }
    verifyRpc(
      [],
      [
        [
          'scan.decode',
          { width: side, height: side, pixels: data.toString('base64'), kinds: ['qrCode'] },
          { kind: 'qrCode', text: schema }
        ]
      ]
    )
  }
  console.log('Verified short QR finder selection and dense mobile QR round trips')
}

function verifyShortcuts() {
  const { mac, other } = callRpc([], [['window.shortcuts', {}]])[0].result
  for (const [table, primary, back] of [
    [mac, 'Meta', 'Meta+BracketLeft'],
    [other, 'Control', 'Alt+ArrowLeft']
  ]) {
    assert.deepEqual(table.find, [primary + '+KeyF'])
    assert.deepEqual(table.findNext, [primary + '+KeyG', 'F3'])
    assert.deepEqual(table.findPrevious, [primary + '+Shift+KeyG', 'Shift+F3'])
    assert.deepEqual(table.back, [back])
    assert.equal(new Set(Object.values(table).flat()).size, 9)
  }
  const swaps = {
    darwin: { find: 'Meta+KeyG', findNext: 'Meta+KeyF' },
    linux: { find: 'F3', findNextAlt: null }
  }
  const overrides = { ...swaps, win32: { find: 'Control+KeyR' } }
  const [reply] = callRpc(
    [],
    [['settings.normalize', { settings: { shortcutOverrides: overrides } }]]
  )
  assert.deepEqual(reply.result.shortcutOverrides, swaps)
  console.log('Verified workbench shortcut bindings for macOS, Windows and Linux')
}

function verifyJsapiRoutes() {
  const actions = ['jsapi', 'console', 'debugger', 'capture', 'preview', 'cache', 'mocks']
  const toolbar = callRpc([], [['window.toolbar', { actions }]])[0].result
  assert.deepEqual(toolbar.normal[0], ['jsapi', 'console', 'capture', 'preview'])
  assert.deepEqual(toolbar.limited[0], ['jsapi', 'network', 'capture', 'preview'])
  assert.deepEqual(toolbar.normal[4], actions)
  console.log('Verified toolbar order, overflow and offline controls')
  const [catalog, refused] = callRpc(
    [],
    [
      ['jsapi.catalog', {}],
      ['jsapi.catalog', { query: 'x' }]
    ]
  )
  assert.equal(refused.error.code, -32602)
  const entries = catalog.result
  const methods = new Map(entries.map((entry) => [entry.method, entry]))
  assert.equal(entries.length, 117)
  assert.equal(methods.size, 117)
  for (const [name, topic] of Object.entries({
    getUserInfo: 'userInfo',
    authorize: 'grant',
    openSetting: 'openGrants',
    getSetting: 'readGrants',
    startDeviceCredential: 'unlock',
    startPasswordVerify: 'password',
    checkWatermark: 'watermark'
  })) {
    assert.equal(methods.get(name).topic, topic)
    assert.equal(methods.get(name).group, 'fixed')
  }
  const contacts = entries.filter((entry) => entry.contact)
  assert.deepEqual(
    contacts.map((item) => item.method),
    ['mailto', 'makePhoneCall']
  )
  for (const { method, topic, contact, group } of contacts) {
    const phone = method === 'makePhoneCall'
    assert.equal(topic, phone ? 'phone' : 'mail')
    assert.equal(group, 'fixed')
    assert.deepEqual(contact, {
      mobileSince: '3.44',
      harmonySince: '7.35',
      fields: phone
        ? [['phoneNumber', 'requiredText']]
        : [
            ['to', 'textList'],
            ['cc', 'textList'],
            ['bcc', 'textList'],
            ['subject', 'text'],
            ['body', 'text']
          ]
    })
  }
  const sdk = entries.flatMap((entry) => entry.sdk)
  assert.equal(sdk.length, 110)
  assert.equal(new Set(sdk).size, 110)
  const events = entries.flatMap((e) => e.events ?? [])
  assert.equal(events.length, 9)
  assert.equal(new Set(events.map((e) => e.name)).size, 9)
  assert.deepEqual(methods.get('biz.navigation.setMenu').events, [{ name: 'onMenuItemClick' }])
  assert.deepEqual(
    methods.get('setNavigationBar').events,
    ['Left', 'Right'].map((side) => ({
      name: 'on' + side + 'NavigationBarClick',
      listen: 'tt.on' + side + 'NavigationBarClick',
      remove: 'tt.off' + side + 'NavigationBarClick'
    }))
  )
  const legacyCallbacks = {
    successFail: [
      'biz.navigation.setRight',
      'biz.navigation.setTitle',
      'biz.util.copyText',
      'device.notification.alert',
      'device.notification.showPreloader',
      'device.notification.toast'
    ],
    onSuccessFail: [
      'biz.util.getClipboardInfo',
      'biz.util.openLink',
      'device.connection.getGatewayIP',
      'device.geolocation.get',
      'device.geolocation.start',
      'device.geolocation.stop',
      'device.screen.lockViewOrientation',
      'device.screen.unlockViewOrientation'
    ],
    onSuccessOnly: [
      'biz.navigation.close',
      'biz.navigation.goBack',
      'biz.navigation.setLeft',
      'biz.navigation.setMenu',
      'biz.util.getAppLanguage',
      'biz.util.scan',
      'device.notification.confirm',
      'device.notification.prompt'
    ],
    none: ['device.notification.hidePreloader']
  }
  assert.equal(entries.filter((e) => e.callbacks !== undefined).length, 23)
  for (const [callbacks, names] of Object.entries(legacyCallbacks)) {
    for (const name of names) {
      assert.deepEqual(methods.get(name)?.sdk, ['h5sdk.' + name])
      assert.equal(methods.get(name)?.callbacks, callbacks, name)
    }
  }
  assert.equal(methods.get('biz.util.scan').group, 'scan')
  assert.equal(methods.get('getSetting').group, 'fixed')
  assert.deepEqual(methods.get('enableAccelerometer').sdk, [
    'tt.startAccelerometer',
    'tt.stopAccelerometer'
  ])
  assert.deepEqual(methods.get('showToast').sdk, ['tt.showToast', 'tt.showLoading'])
  assert.deepEqual(methods.get('hideToast').sdk, ['tt.hideToast', 'tt.hideLoading'])
  assert.deepEqual(methods.get('enableLeaveConfirm').sdk, ['tt.enableLeaveConfirm'])
  assert.deepEqual(methods.get('device.notification.vibrate').sdk, [
    'h5sdk.device.notification.vibrate'
  ])
  assert.deepEqual(methods.get('readFile').sdk, ['tt.getFileSystemManager().readFile'])
  assert.deepEqual(
    entries.filter((row) => row.group === 'auth').map((row) => row.method),
    ['config', 'requestAccess', 'requestAuthCode']
  )
  const replies = callRpc([], [['jsapi.routes', {}]])
  const routes = replies[0]?.result
  assert.deepEqual(replies, [{ jsonrpc: '2.0', id: 0, result: routes }])
  const { main, shell, realAuth, ...groups } = routes
  const withNavigation = callRpc([], [['jsapi.routes', { navigation: true }]])[0]?.result
  assert.deepEqual(withNavigation, {
    ...routes,
    pageBack: ['navigateBack', 'biz.navigation.goBack'],
    pageClose: ['closeWindow', 'navigateClose', 'biz.navigation.close'],
    pageOpen: ['biz.util.openLink']
  })
  assert.equal(main.length, 35)
  assert.equal(shell.length, 34)
  assert.deepEqual(routes.network, [
    'getNetworkType',
    'device.connection.getNetworkType',
    'getConnectedWifi',
    'device.connection.getConnectedWifi',
    'getWifiStatus'
  ])
  assert.deepEqual(routes.scan, ['scanCode', 'biz.util.scan'])
  assert.deepEqual(routes.webPreview, ['openSchema'])
  assert.deepEqual(routes.locationUpdates, ['startLocationUpdate', 'stopLocationUpdate'])
  assert.deepEqual(routes.compass, ['startCompass', 'stopCompass'])
  assert.deepEqual(routes.accelerometer, ['startAccelerometer', 'stopAccelerometer'])
  assert.deepEqual(routes.orientation, [
    'device.screen.lockViewOrientation',
    'device.screen.unlockViewOrientation'
  ])
  assert.deepEqual(routes.backlight, [
    'getScreenBrightness',
    'setScreenBrightness',
    'setKeepScreenOn'
  ])
  for (const name of [
    'onNetworkStatusChange',
    'offNetworkStatusChange',
    'enableAccelerometer',
    'showLoading',
    'hideLoading',
    'updateMeta',
    'pageshow',
    'visibilitychange',
    'enableLeaveConfirm',
    'disableLeaveConfirm'
  ])
    assert.ok(shell.includes(name))
  const fixed = [...main, ...shell]
  const optional = Object.values(groups).flat()
  for (const name of [...fixed, ...optional]) assert.ok(methods.has(name))
  assert.equal(optional.length, 19)
  assert.equal(new Set([...fixed, ...optional]).size, fixed.length + optional.length)
  assert.deepEqual(realAuth, ['config', 'requestAuthCode', 'requestAccess'])
  for (const method of [
    ...realAuth,
    'getIp',
    'loadLocation',
    'getSystemInfo',
    'device.base.getSystemInfo',
    'filePicker',
    'chooseImage',
    'chooseVideo',
    'chooseMedia',
    'saveVideoToPhotosAlbum',
    'getVideoInfo',
    'getFileInfo',
    'readFile',
    'stat',
    'access',
    'saveFile',
    'getSavedFileInfo',
    'getSavedFileList',
    'removeSavedFile',
    'unlink',
    'compressImage',
    'getImageInfo',
    'saveImageToPhotosAlbum'
  ])
    assert.ok(main.includes(method))
  assert.ok(shell.includes('setNavigationInfo'))
  assert.ok(shell.includes('closeWindow'))
  assert.ok(shell.includes('previewImage'))
  verifyRpc(
    [],
    [
      [
        'jsapi.preview_size',
        {
          platform: 'pc',
          defaultSize: { width: 1200, height: 900 },
          workArea: { width: 1440, height: 768 },
          width: 320
        },
        { width: 640, height: 768 }
      ]
    ]
  )
  const formats = callRpc([], [['jsapi.image_formats', {}]])[0]?.result
  assert.deepEqual(
    formats.map((row) => row.extension),
    ['png', 'jpg', 'gif', 'webp', 'bmp']
  )
  assert.deepEqual(formats[3].platforms, ['android', 'pc'])
  assert.deepEqual(formats[4].platforms, ['pc'])
  const conditional = { apiName: 'getNetworkType', enable: true, filtered: true }
  const filtered = {
    apiName: conditional.apiName,
    ruleName: 'filtered',
    enable: true,
    paramRules: [
      { name: 'tags', regExp: '^a(?=,b)' },
      { name: 'item', regExp: '^\\[object Object\\]$' },
      { name: 'id', regExp: '^\\d+$' }
    ],
    response: { status: 'success', data: [{ type: 'json', json: {} }] }
  }
  const testFilters = (id) => ({
    rules: [filtered],
    method: filtered.apiName,
    params: { tags: ['a', 'b'], item: {}, id }
  })
  const reserved = [...realAuth, '$syncMockList', '$mockListUpdated']
  verifyRpc(
    [],
    [
      ['mock.match', testFilters('１２３'), null],
      [
        'mock.match',
        testFilters('123'),
        { rule: filtered, ok: true, payload: { errMsg: filtered.apiName + ':ok' } }
      ],
      ...reserved.map((method) => [
        'mock.match',
        { rules: [{ apiName: method }], method, params: {} },
        null
      ]),
      [
        'files.plan',
        {
          operation: 'read',
          platform: 'pc',
          size: 8,
          position: 2,
          length: 7,
          encoding: 'utf-8',
          active: 0
        },
        { offset: 2, bytes: 6, encoding: 'utf8' }
      ],
      ['files.plan', { operation: 'store', used: 209715200, size: 1 }, { errno: 208 }],
      [
        'jsapi.exit_plan',
        {
          platform: 'ios',
          trigger: 'back',
          canGoBack: true,
          tag: false,
          page: true,
          view: true,
          confirmBack: true,
          confirmClose: false
        },
        { action: 'back', confirm: true }
      ],
      [
        'files.plan',
        {
          operation: 'media',
          platform: 'ios',
          legacy: false,
          images: true,
          videos: true,
          album: true,
          original: false,
          compressed: true
        },
        { max: 9, seconds: null, metadata: true, compressImages: true, compressVideo: true }
      ],
      [
        'files.plan',
        {
          operation: 'video',
          width: 320,
          height: 180,
          millis: 2200,
          size: 900000,
          seconds: 2,
          compress: true
        },
        { errno: 1301004 }
      ],
      [
        'mock.match',
        {
          rules: [{ apiName: conditional.apiName, origin: 'http://localhost:3010' }],
          method: conditional.apiName,
          params: {},
          origin: 'http://localhost:3011'
        },
        null
      ],
      [
        'jsapi.mock_plan',
        {
          rules: [
            { ...conditional, filtered: false, scope: 1 },
            { ...conditional, scope: 2 },
            conditional,
            { ...conditional, scope: 1 }
          ]
        },
        [
          { kind: 'candidate' },
          { kind: 'candidate' },
          { kind: 'candidate' },
          { kind: 'shadowed', by: 0 }
        ]
      ],
      [
        'jsapi.mock_batch',
        {
          saved: [
            [1, 1],
            [1, 2],
            [2, 3]
          ],
          draft: [
            [1, 4],
            [1, 1],
            [3, 5]
          ]
        },
        { added: [2], updated: [0], removed: [2], reordered: true, append: [0, 2] }
      ],
      [
        'jsapi.mock_edit',
        {
          rules: [
            { ...conditional, filtered: false, scope: 1 },
            { ...conditional, filtered: false }
          ],
          draft: { ...conditional, scope: 2 },
          index: null
        },
        { index: 1, blockedBy: null, hides: [] }
      ],
      [
        'jsapi.mock_edit',
        {
          rules: [conditional, { ...conditional, filtered: false }, conditional],
          index: null,
          draft: conditional
        },
        { index: 1, blockedBy: null, hides: [] }
      ],
      [
        'jsapi.mock_plan',
        {
          rules: [
            { ...conditional, condition: 1 },
            { ...conditional, condition: 2 },
            { ...conditional, condition: 1, scope: 1 }
          ]
        },
        [{ kind: 'candidate' }, { kind: 'candidate' }, { kind: 'shadowed', by: 0 }]
      ],
      [
        'jsapi.mock_edit',
        {
          rules: [{ ...conditional, condition: 1 }],
          draft: { ...conditional, condition: 1 },
          index: null
        },
        { index: 0, blockedBy: null, hides: [0] }
      ],
      [
        'jsapi.mock_plan',
        {
          rules: [
            ...reserved.map((apiName) => ({ ...conditional, apiName })),
            { ...conditional, enable: false },
            conditional,
            { ...conditional, filtered: false },
            conditional
          ]
        },
        [
          ...reserved.map(() => ({ kind: 'reserved' })),
          { kind: 'disabled' },
          { kind: 'candidate' },
          { kind: 'candidate' },
          { kind: 'shadowed', by: reserved.length + 2 }
        ]
      ]
    ]
  )
  console.log(
    `Verified ${fixed.length} JSAPI routes plus ${optional.length} conditional methods, ${realAuth.length} real authentication methods, media and page exit plans`
  )
}

function verifyDeviceProfiles() {
  const zoomProfiles = callRpc(
    [],
    [
      ['settings.defaults', {}],
      ['settings.normalize', { settings: { zoom: 100 } }],
      ['settings.normalize', { settings: { zoom: 75, autoFit: true } }],
      ['settings.normalize', { settings: { zoom: 38 } }]
    ]
  )
  assert.deepEqual(
    zoomProfiles.slice(0, 3).map(({ result }) => [result.zoom, result.autoFit]),
    [
      [100, true],
      [100, false],
      [75, true]
    ]
  )
  assert.equal(zoomProfiles[3]?.error?.code, -32602)
  console.log('Verified new and legacy mobile zoom preferences and temporary zoom rejection')
  const replies = callRpc(
    [],
    [
      ['devices.profiles', {}],
      ['window.sizes', {}],
      ['devices.system_info', {}],
      ['devices.fit_zoom', { deviceId: 'ipad-pro', width: 410, height: 530 }],
      ['devices.fit_zoom', { deviceId: 'iphone-13', width: 410, height: 670 }],
      ['devices.orientations', {}],
      ['devices.search_index', {}],
      ['window.fit_steps', {}]
    ]
  )
  const profiles = replies[0]?.result
  const sizes = replies[1]?.result
  const systems = replies[2]?.result
  const rotations = replies[5]?.result
  const index = replies[6]?.result
  const steps = replies[7]?.result
  assert.deepEqual(replies, [
    { jsonrpc: '2.0', id: 0, result: profiles },
    { jsonrpc: '2.0', id: 1, result: sizes },
    { jsonrpc: '2.0', id: 2, result: systems },
    { jsonrpc: '2.0', id: 3, result: 38 },
    { jsonrpc: '2.0', id: 4, result: 75 },
    { jsonrpc: '2.0', id: 5, result: rotations },
    { jsonrpc: '2.0', id: 6, result: index },
    { jsonrpc: '2.0', id: 7, result: steps }
  ])
  assert.equal(profiles.length, 28)
  assert.deepEqual(
    index.map((r) => r.id),
    profiles.map((p) => p.device.id)
  )
  assert.deepEqual(index.find((r) => r.id === 'iphone-13-pro-max').models, [
    'iphone13promax',
    'iphone14plus'
  ])
  assert.ok(index.find((r) => r.id === 'nexus-5x').tags.includes('dpr2.6'))
  console.log('Verified model search, aliases and density for all 28 presets')
  assert.equal(Object.keys(rotations).length, 26)
  for (const { device: d } of profiles) {
    const row = rotations[d.id]
    if (d.platform === 'pc') {
      assert.equal(row, undefined)
      continue
    }
    for (const edge of [d.width, d.height]) {
      assert.equal(steps[edge].length, 100)
      for (let percent = 1; percent <= 100; percent++) {
        const size = Math.ceil((edge * percent) / 100)
        assert.deepEqual(steps[edge][percent - 1], [size, Math.max(410, size + 32)])
      }
    }
    const pad = d.id.startsWith('ipad'),
      iphone = !pad && d.platform === 'ios'
    assert.deepEqual(row, {
      width: d.height,
      height: d.width,
      sideInset: d.notch ? d.statusBarHeight : 0,
      viewport: { width: d.height, height: d.width - 44 - (iphone ? 0 : 20) },
      sdk: pad ? null : { portrait: 0, clockwise: 90, counterclockwise: 270 },
      locks: {
        portrait: pad ? null : false,
        landscape: pad ? null : true,
        default: iphone ? false : null
      }
    })
  }
  console.log('Verified 26 mobile landscape profiles and web orientation rules')
  console.log('Verified 100 automatic zoom levels for all mobile screen edges')
  const byId = new Map(profiles.map((p) => [p.device.id, p]))
  assert.equal(byId.size, profiles.length)
  assert.deepEqual(Object.keys(sizes).sort(), [...byId.keys()].sort())
  assert.deepEqual(Object.keys(systems).sort(), [...byId.keys()].sort())
  for (const { device, viewport } of profiles) {
    const info = systems[device.id]
    assert.deepEqual(
      [info.screenWidth, info.screenHeight, info.windowWidth, info.windowHeight, info.pixelRatio],
      [device.width, device.height, viewport.width, viewport.height, device.dpr]
    )
    if (device.platform === 'pc') assert.equal(info.safeArea, undefined)
    else assert.equal(info.safeArea.bottom, device.height - (device.homeIndicator ? 20 : 0))
  }
  assert.equal(systems['iphone-17-pro'].statusBarHeight, 59)
  assert.equal(systems['nexus-5x'].platform, 'android')
  assert.equal(systems['ipad-pro'].safeArea.bottom, 1346)
  assert.equal(systems['pc-windows'].platform, 'windows_nt')
  console.log('Verified device system info for 28 devices')
  for (const row of Object.values(sizes)) {
    assert.deepEqual(Object.keys(row), ['50', '75', '85', '100', '125', '150'])
  }
  assert.deepEqual(sizes['iphone-17-pro'][85], {
    width: 1180,
    height: 853,
    minWidth: 959,
    minHeight: 640
  })
  assert.deepEqual(sizes['ipad-pro'][150], {
    width: 1878,
    height: 2159,
    minWidth: 1581,
    minHeight: 640
  })
  assert.deepEqual(sizes['pc-windows'][50], {
    width: 1180,
    height: 845,
    minWidth: 909,
    minHeight: 640
  })
  console.log('Verified window sizes for 28 devices and 6 zoom levels')
  const area = { x: -1680, y: 32, width: 1680, height: 933 }
  const popup = { x: -1000, y: 44, width: 720, height: 480 }
  const placements = callRpc(
    [],
    [
      ['window.devtools_bounds', { area, previous: null }],
      ['window.devtools_bounds', { area, previous: popup }],
      [
        'window.devtools_bounds',
        { area: { x: 0, y: 30, width: 429, height: 311 }, previous: popup }
      ]
    ]
  )
  assert.deepEqual(
    placements.map((r) => r.result),
    [
      { x: -960, y: 118, width: 960, height: 760, minWidth: 460, minHeight: 320 },
      { ...popup, minWidth: 460, minHeight: 320 },
      { x: 0, y: 30, width: 429, height: 311, minWidth: 429, minHeight: 311 }
    ]
  )
  console.log('Verified DevTools placement and display limits')
  const phone = byId.get('iphone-17-pro')
  assert.deepEqual(phone.viewport, { width: 402, height: 771 })
  assert.match(phone.userAgents['zh-CN'], /iPhone OS 26_0 .*Version\/26\.0 .*LarkLocale\/zh_CN/)
  assert.match(byId.get('pc-windows').userAgents['en-US'], /Windows NT .*LarkLocale\/en_US/)
  assert.equal(byId.get('nexus-5x').device.dpr, 2.6)
  console.log('Verified 28 device profiles, localized user agents and fractional DPR')
  const device = {
    id: 'custom-' + 'a'.repeat(32),
    name: 'QA-iPhone',
    baseId: 'nexus-5x',
    width: 421,
    height: 893,
    dpr: 2.625
  }
  const [custom, fit, invalid] = callRpc(
    [],
    [
      ['devices.custom', { devices: [device] }],
      ['devices.custom_fit', { device, width: 410, height: 530 }],
      ['devices.custom', { devices: [{ ...device, baseId: 'pc-mac' }] }]
    ]
  )
  const [profile] = custom.result
  assert.deepEqual(profile.viewport, { width: 421, height: 829 })
  assert.deepEqual(profile.userAgents, byId.get(device.baseId).userAgents)
  assert.deepEqual(profile.device, { ...byId.get(device.baseId).device, ...device })
  assert.equal(fit.result, 50)
  assert.equal(invalid.error.code, -32602)
  console.log('Verified custom viewport, inherited UA, fit and template validation')
}

const dir = mkdtempSync(join(tmpdir(), 'larto-sidecar-'))
try {
  verifyDeviceProfiles()
  verifyPreviewCheck()
  verifyRpc(
    [],
    [
      [
        'devices.languages',
        { systemLocale: 'zh-Hans-CN' },
        {
          system: { language: 'zh-CN', locale: '', acceptLanguage: '', devTools: 'zh' },
          'zh-CN': {
            language: 'zh-CN',
            locale: 'zh-CN',
            acceptLanguage: 'zh-CN,zh',
            devTools: 'zh'
          },
          'en-US': {
            language: 'en-US',
            locale: 'en-US',
            acceptLanguage: 'en-US,en',
            devTools: 'en-US'
          }
        }
      ]
    ]
  )
  console.log('Verified language profiles for the guest, shell and bundled inspector')
  verifyShortcuts()
  verifyJsapiRoutes()
  verifyLoginRoutes()
  verifyScan()
  verifyFileCatalog()
  verifyRpc(
    [],
    [
      [
        'site_data.inventory',
        {
          local: [
            [1, 2],
            [5, 1],
            [4, 2]
          ],
          session: [[0, 0]]
        },
        {
          bytes: 30,
          local: { bytes: 30, sizes: [6, 12, 12], largestFirst: [1, 2, 0] },
          session: { bytes: 0, sizes: [0], largestFirst: [0] }
        }
      ],
      [
        'site_data.inventory',
        {
          local: [
            [3, 4],
            [1, 2]
          ],
          session: [],
          comparison: {
            local: { previousCount: 2, links: [null, [1, true]], complete: true },
            session: { previousCount: 1, links: [], complete: false }
          }
        },
        {
          bytes: 20,
          local: {
            bytes: 20,
            sizes: [14, 6],
            largestFirst: [0, 1],
            changes: {
              current: [null, 1],
              added: [0],
              modified: [1],
              removed: [0],
              complete: true
            }
          },
          session: {
            bytes: 0,
            sizes: [],
            largestFirst: [],
            changes: {
              current: [null],
              added: [],
              modified: [],
              removed: [],
              complete: false
            }
          }
        }
      ],
      [
        'site_data.plan',
        { scope: 'origin', kinds: ['cacheStorage', 'indexedDB', 'webStorage'] },
        {
          caches: false,
          partition: false,
          dataTypes: ['localStorage', 'indexedDB'],
          cacheStorage: true
        }
      ]
    ]
  )
  console.log('Verified origin storage selection without cookies or partition reset')
  const viewport = { width: 390, height: 753 }
  verifyRpc(
    [],
    [
      [
        'permissions.policy',
        {},
        {
          automatic: ['clipboard-sanitized-write'],
          prompt: [
            'clipboard-read',
            'clipboard-write',
            'geolocation',
            'notifications',
            'fullscreen',
            'pointerLock',
            'media'
          ],
          media: ['audio', 'video'],
          plans: {
            ask: [0],
            allow: [],
            deny: null,
            'ask,ask': [0, 1],
            'allow,ask': [1],
            'ask,allow': [0],
            'allow,allow': [],
            'ask,deny': null,
            'deny,ask': null,
            'deny,deny': null,
            'allow,deny': null,
            'deny,allow': null
          }
        }
      ],
      [
        'capture.workspace',
        {
          content: { width: 1180, height: 984 },
          surface: { width: 1475, height: 1230 },
          bounds: { x: 443, y: 86, width: 737, height: 898 },
          panel: { width: 921, height: 1123 }
        },
        { x: 554, y: 108, width: 921, height: 1122 }
      ],
      [
        'capture.plan',
        {
          mode: 'full',
          size: { width: 390, height: 2200 },
          viewport,
          surface: { width: 780, height: 1506 }
        },
        {
          density: 2,
          tiles: [
            { x: 0, y: 0, width: 390, height: 734 },
            { x: 0, y: 734, width: 390, height: 734 },
            { x: 0, y: 1468, width: 390, height: 732 }
          ]
        }
      ]
    ]
  )
  const contents = JSON.stringify({ theme: 'light', simulatorColumnWidth: 5000 }, null, 2)
  const line = 'Larto 存储 smoke\n'
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'opdev-ide/test Larto',
    'X-Device-Info': 'platform=websdk'
  }
  const cases = [
    ['url.inspect', { input: '[::1]:17331/a?x=+#tab' }, { url: 'http://[::1]:17331/a?x=+#tab' }],
    [
      'url.inspect',
      { input: 'opdev://open?url=http%3A%2F%2Flocalhost%3A5173%2Fdemo' },
      { url: 'http://localhost:5173/demo' }
    ],
    ['url.parse_opdev', { url: 'opdev://user@open?url=https://example.org/' }, { url: null }],
    ['url.inspect', { input: '/127.0.0.1:5173/orders' }, { error: 'relativePath' }],
    ['url.inspect', { input: '//localhost:5173/a' }, { url: 'http://localhost:5173/a' }],
    ['url.inspect', { input: 'opdev://open?url=http:/localhost/' }, { error: 'invalidUrl' }],
    ['url.inspect', { input: 'https:/localhost:5173/demo' }, { error: 'invalidUrl' }],
    ['url.inspect', { input: 'localhost:65536' }, { error: 'invalidPort' }],
    ['url.inspect', { input: 'localhost/' + '🍎'.repeat(1016) }, { error: 'tooLong' }],
    ['url.normalize', { input: 'localhost:17331' }, { url: 'http://localhost:17331' }],
    [
      'preview.pc_failure',
      { issue: 401 },
      { reason: 'rejected', hint: 'account', httpStatus: 401 }
    ],
    [
      'preview.pc_failure',
      { issue: 503 },
      { reason: 'unconfirmed', hint: 'server', httpStatus: 503 }
    ],
    ['preview.pc_failure', { issue: 'proxySetup' }, { reason: 'rejected', hint: 'proxySetup' }],
    [
      'preview.lan_plan',
      {
        rows: [
          [43518, false],
          [44048, true],
          [49320, false],
          [32512, false],
          [2560, false]
        ]
      },
      [
        [2, 'private'],
        [4, 'private'],
        [1, 'virtual'],
        [0, 'linkLocal']
      ]
    ],
    [
      'preview.mobile',
      { url: 'http://[::ffff:127.1.2.3]:5173/demo?x=1+2#tab', useLanIp: true, lanIp: '192.0.2.10' },
      {
        schema:
          'lark://client/web?isDev=1&url=http%3A%2F%2F192.0.2.10%3A5173%2Fdemo%3Fx%3D1%2B2%23tab',
        warnings: []
      }
    ],
    [
      'preview.mobile',
      {
        url: 'http://[::1]:5173/demo?x=1+2#tab',
        useLanIp: true,
        lanIp: '192.0.2.10',
        appId: 'cli_preview'
      },
      {
        schema:
          'lark://client/web?isDev=1&url=http%3A%2F%2F192.0.2.10%3A5173%2Fdemo%3Fx%3D1%2B2%23tab&app_id=cli_preview',
        warnings: []
      }
    ],
    [
      'http.prepare',
      {
        version: 'test',
        method: 'GET',
        hasBody: false,
        passport: { env: 'feishu', locale: 'zh-CN', operation: 'user' }
      },
      {
        method: 'GET',
        url: 'https://passport.feishu.cn/accounts/web/user?app_id=7',
        timeoutMs: 15000,
        headers: {
          ...headers,
          'X-Api-Version': '1.0.0',
          'X-App-Id': '7',
          'X-Locale': 'zh-CN',
          'X-Terminal-Type': '2',
          'Accept-Language': 'zh-CN'
        }
      }
    ],
    [
      'openapi.prepare',
      {
        version: 'test',
        env: 'lark',
        action: { operation: 'requestAccess', appId: 'example', scopeList: ['a', 'b'] }
      },
      {
        method: 'POST',
        url: 'https://open.larksuite.com/authen/v1/get_auth_info_inner',
        timeoutMs: 15000,
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: { app_id: 'example', scope: 'a b', open_app_type: 2 }
      }
    ],
    [
      'settings.edit_address',
      { action: 'save', name: ' Dev ', url: 'https://dev.test/?q=a+b#tab', bookmarks: [] },
      { bookmarks: [{ name: 'Dev', url: 'https://dev.test/?q=a+b#tab' }] }
    ],
    [
      'settings.edit_address',
      {
        action: 'remove',
        url: 'https://dev.test',
        urlHistory: ['https://dev.test/'],
        lastUrl: 'https://dev.test/'
      },
      { urlHistory: [], lastUrl: '' }
    ],
    [
      'proxy.compare',
      { routes: [0, 1, 1, null] },
      { status: 'different', groups: [[0], [1, 2]], missing: [3] }
    ],
    [
      'proxy.compare',
      { routes: [0, 0, 0, 0] },
      { status: 'same', groups: [[0, 1, 2, 3]], missing: [] }
    ],
    ['proxy.startup', { mode: 'system', url: '', bypass: '' }, [{ mode: 'system' }]],
    [
      'proxy.startup',
      { mode: 'manual', url: '127.0.0.1:8080', bypass: '<local>' },
      [
        { mode: 'fixed_servers', proxyRules: '127.0.0.1:8080', proxyBypassRules: '<local>' },
        { mode: 'system' }
      ]
    ],
    [
      'proxy.plan',
      {
        mode: 'manual',
        url: 'http=localhost:8899; https=socks5://[::1]:1080',
        bypass: '<local>, *.example.test'
      },
      {
        mode: 'fixed_servers',
        proxyRules: 'http=localhost:8899;https=socks5://[::1]:1080',
        proxyBypassRules: '<local>,*.example.test'
      }
    ],
    ['system.ping', {}, 'pong'],
    [
      'jsapi.feedback',
      {},
      {
        vibration: {
          platforms: ['ios', 'android'],
          holdMs: 1600,
          patterns: {
            vibrateShort: { kind: 'short', pulses: 1 },
            vibrateLong: { kind: 'long', pulses: 3 },
            'device.notification.vibrate': { kind: 'legacy', pulses: 2 }
          }
        },
        toastMs: 1500,
        loadingMs: 86400000,
        mobileIcons: ['success', 'loading', 'none'],
        pcIcons: ['success', 'loading', 'info', 'warning', 'error'],
        maskPlatforms: ['ios', 'android'],
        sheetItems: 6,
        promptTitleUnits: 30,
        promptButtonUnits: 8,
        promptLength: 140,
        navigation: {
          maxItems: 2,
          imageUnits: 10240,
          imagePrefixes: [
            'data:image/png;base64,',
            'data:image/jpg;base64,',
            'data:image/x-icon;base64,'
          ],
          ios: { right: [1, 0], flipped: [0, 1], emptyLeftBack: true, imageText: true },
          android: { right: [0, 1], flipped: [0, 1], emptyLeftBack: false, imageText: true },
          pc: { right: [0, 1], flipped: [0, 1], emptyLeftBack: false, imageText: false }
        }
      }
    ],
    [
      'console.analyze',
      {
        rows: [
          { key: 0, current: true, level: 'error' },
          { key: 1, current: true, level: 'info' },
          { key: 0, current: true, level: 'error' }
        ]
      },
      {
        groups: [
          { first: 0, last: 2, count: 2, members: [0, 2] },
          { first: 1, last: 1, count: 1 }
        ],
        current: { error: 2, warning: 0, verbose: 0, info: 1 },
        all: { error: 2, warning: 0, verbose: 0, info: 1 }
      }
    ],
    [
      'console.analyze',
      {
        includeErrors: true,
        history: { received: { total: 81, errors: 9 }, earlier: { total: 7, errors: 1 } },
        starts: [0, 1],
        rows: [
          { key: 0, current: false, level: 'info' },
          { key: 1, current: true, level: 'error' },
          { key: 1, current: true, level: 'error' }
        ]
      },
      {
        errorRows: [1, 2],
        omitted: { total: 78, errors: 7 },
        groups: [
          { first: 1, last: 2, count: 2, members: [1, 2] },
          { first: 0, last: 0, count: 1 }
        ],
        loads: [
          {
            first: 0,
            last: 0,
            firstError: null,
            omitted: { total: 71, errors: 6 },
            counts: { error: 0, warning: 0, verbose: 0, info: 1 }
          },
          {
            first: 1,
            last: 2,
            firstError: 1,
            counts: { error: 2, warning: 0, verbose: 0, info: 0 }
          }
        ],
        current: { error: 2, warning: 0, verbose: 0, info: 0 },
        all: { error: 2, warning: 0, verbose: 0, info: 1 }
      }
    ],
    [
      'devices.backlight',
      {},
      {
        gains: Array.from({ length: 101 }, (_, i) =>
          Math.round(1000 * (1.055 * (0.02 + (0.98 * i) / 100) ** (1 / 2.4) - 0.055))
        ),
        retainOnNavigation: ['ios']
      }
    ],
    [
      'devices.accelerometer',
      {},
      {
        intervalMs: 100,
        tilt: Array.from({ length: 40 }, (_, i) => {
          const angle = (Math.PI / 3) * Math.sin((2 * Math.PI * i) / 40)
          return [Math.round(Math.sin(angle) * 1000) || 0, Math.round(-Math.cos(angle) * 1000)]
        }),
        shake: [1800, 0, -1800, 0, 1250, 0, -1250, 0, 600, 0, -600, 0]
      }
    ],
    [
      'devices.compass',
      {},
      {
        intervalMs: 200,
        turn: Array.from({ length: 60 }, (_, i) => i * 60),
        sweep: Array.from(
          { length: 40 },
          (_, i) => Math.round(450 * Math.sin((2 * Math.PI * i) / 40)) || 0
        )
      }
    ],
    [
      'location.updates',
      {},
      {
        intervalMs: 5000,
        idle: {
          start: 'publish',
          startHidden: 'pause',
          show: 'ignore',
          hide: 'ignore',
          move: 'ignore',
          tick: 'ignore',
          clear: 'ignore',
          stop: 'ignore'
        },
        active: {
          start: 'ignore',
          startHidden: 'ignore',
          show: 'ignore',
          hide: 'pause',
          move: 'publish',
          tick: 'publish',
          clear: 'unavailable',
          stop: 'end'
        },
        paused: {
          start: 'ignore',
          startHidden: 'ignore',
          show: 'publish',
          hide: 'ignore',
          move: 'ignore',
          tick: 'ignore',
          clear: 'end',
          stop: 'end'
        }
      }
    ],
    [
      'location.policy',
      {},
      {
        native: { set: 'point', clear: 'unavailable', disable: 'native', navigate: 'native' },
        point: { set: 'point', clear: 'unavailable', disable: 'releasing', navigate: 'point' },
        unavailable: {
          set: 'point',
          clear: 'unavailable',
          disable: 'releasing',
          navigate: 'unavailable'
        },
        releasing: { set: 'point', clear: 'unavailable', disable: 'releasing', navigate: 'native' }
      }
    ],
    [
      'network.connectivity',
      {},
      {
        normal: { networkType: 'wifi', pcType: 'connected', isConnected: true, wifi: 'connected' },
        '4g': { networkType: '4g', pcType: 'connected', isConnected: true, wifi: 'disconnected' },
        '3g': { networkType: '3g', pcType: 'connected', isConnected: true, wifi: 'disconnected' },
        offline: { networkType: 'none', pcType: 'none', isConnected: false, wifi: 'off' }
      }
    ],
    [
      'network.custom',
      { profile: 'normal', downloadKbps: 0, uploadKbps: 96, latencyMs: 80 },
      {
        offline: false,
        latency: 80,
        downloadThroughput: -1,
        uploadThroughput: 12000,
        connectionType: 'wifi'
      }
    ],
    [
      'network.limit_presets',
      {},
      {
        normal: { downloadKbps: 2000, uploadKbps: 256, latencyMs: 120 },
        '4g': { downloadKbps: 4000, uploadKbps: 2000, latencyMs: 100 },
        '3g': { downloadKbps: 400, uploadKbps: 200, latencyMs: 400 }
      }
    ],
    [
      'network.profiles',
      {},
      {
        normal: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
        '4g': {
          offline: false,
          latency: 100,
          downloadThroughput: 500000,
          uploadThroughput: 250000,
          connectionType: 'cellular4g'
        },
        '3g': {
          offline: false,
          latency: 400,
          downloadThroughput: 50000,
          uploadThroughput: 25000,
          connectionType: 'cellular3g'
        },
        offline: {
          offline: true,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
          connectionType: 'none'
        }
      }
    ],
    [
      'network.timing',
      { request: 5, response: 110, received: 172, dom: 217, load: 220, paint: 138 },
      { intervalsMs: [5, 105, 62, 45, 3], longest: 1, toPaintMs: 28 }
    ],
    [
      'network.sockets',
      {
        connections: 1,
        frames: [
          { slot: 0, offsetMs: 10, sent: true, bytes: 3 },
          { slot: 0, offsetMs: 32, sent: false, bytes: 2 }
        ]
      },
      {
        streams: [{ sent: 1, received: 1, sentBytes: 3, receivedBytes: 2, longestGapMs: 22 }],
        gapsMs: [null, 22]
      }
    ],
    [
      'network.sockets',
      {
        connections: 1,
        filter: {
          direction: 'received',
          kind: 'binary',
          minBytes: 2,
          opcodes: [1, 2],
          eligible: [true, true]
        },
        frames: [
          { slot: 0, offsetMs: 10, sent: true, bytes: 3 },
          { slot: 0, offsetMs: 32, sent: false, bytes: 2 }
        ]
      },
      {
        streams: [{ sent: 1, received: 1, sentBytes: 3, receivedBytes: 2, longestGapMs: 22 }],
        gapsMs: [null, 22],
        selection: [{ rows: [1], bytes: 2 }]
      }
    ],
    [
      'activity.summary',
      {
        events: [
          { source: 'network', offsetMs: -3000, durationMs: 3060, problem: false },
          { source: 'console', offsetMs: 0, durationMs: 0, problem: true },
          { source: 'jsapi', offsetMs: 900, durationMs: 10, problem: true }
        ],
        selected: 2,
        reference: 1
      },
      { keyRows: [0, 1, 2], problems: 2, crossing: 1, counts: [1, 1, 1] }
    ],
    [
      'activity.timeline',
      {
        events: [
          { source: 'console', offsetMs: 0, durationMs: 0, problem: true },
          { source: 'network', offsetMs: -3000, durationMs: 3060, problem: false },
          { source: 'jsapi', offsetMs: 900, durationMs: 10, problem: true }
        ]
      },
      {
        crossing: [1],
        windows: [
          { radiusMs: 500, rows: [1, 0], counts: [1, 1, 0], problems: [0] },
          { radiusMs: 2000, rows: [1, 0, 2], counts: [1, 1, 1], problems: [0, 2] },
          { radiusMs: 10000, rows: [1, 0, 2], counts: [1, 1, 1], problems: [0, 2] }
        ]
      }
    ],
    [
      'network.selection',
      {
        rows: [
          { state: 'complete', offsetMs: 40, durationMs: 9 },
          { state: 'pending', offsetMs: 18, durationMs: 6 },
          { state: 'complete', offsetMs: 10, durationMs: 10 },
          { state: 'failed', offsetMs: 20, durationMs: 3 }
        ]
      },
      {
        timeline: { spanMs: 39, busyMs: 23, peak: 2 },
        peaks: [
          { offsetMs: 18, durationMs: 2 },
          { offsetMs: 20, durationMs: 3 }
        ],
        complete: 2,
        failed: 1,
        pending: 1,
        medianMs: 10,
        p95Ms: 10
      }
    ],
    [
      'network.origins',
      {
        groups: [
          [
            { state: 'failed', offsetMs: 3, durationMs: 45 },
            { state: 'complete', offsetMs: 13, durationMs: 60 }
          ],
          [{ state: 'pending', offsetMs: 9, durationMs: 12 }]
        ]
      },
      [
        { failed: 1, firstFailure: 0, pending: 0, longest: 1, busyMs: 70 },
        { failed: 0, pending: 1, busyMs: 12 }
      ]
    ],
    [
      'network.compare',
      {
        groups: [
          {
            before: [{ state: 'complete', durationMs: 34, cached: true }],
            after: [
              { state: 'complete', durationMs: 26, cached: false },
              { state: 'failed', durationMs: 510, cached: false }
            ]
          }
        ]
      },
      [
        {
          before: {
            total: 1,
            failed: 0,
            pending: 0,
            cancelled: 0,
            redirects: 0,
            cached: 1,
            medianAt: [0],
            medianMs: 34
          },
          after: {
            total: 2,
            failed: 1,
            pending: 0,
            cancelled: 0,
            redirects: 0,
            cached: 0,
            medianAt: [0],
            medianMs: 26
          },
          rank: 0,
          filters: ['errors'],
          deltaMs: -8
        }
      ]
    ],
    [
      'network.analyze',
      {
        nowMs: 5,
        observations: [
          {
            navigationFrom: 0,
            startMs: 1,
            endMs: 1,
            status: 200,
            error: null,
            redirect: false,
            cached: false
          },
          {
            navigationFrom: 0,
            startMs: 2,
            endMs: 2,
            status: 503,
            error: null,
            redirect: false,
            cached: false
          },
          {
            navigationFrom: 2,
            startMs: 5,
            endMs: null,
            status: null,
            error: null,
            redirect: false,
            cached: false
          }
        ]
      },
      {
        navigations: [
          { members: [0, 1], failed: 1, pending: 0, firstFailure: 1 },
          { members: [2], failed: 0, pending: 1 }
        ],
        timeline: { spanMs: 4, busyMs: 0, peak: 0 },
        summary: { total: 3, pending: 1, failed: 1, slow: 0, cached: 0 },
        rows: [
          { state: 'complete', issue: null, offsetMs: 0, durationMs: 0, slow: false },
          { state: 'failed', issue: 'server', offsetMs: 1, durationMs: 0, slow: false },
          { state: 'pending', issue: null, offsetMs: 4, durationMs: 0, slow: false }
        ]
      }
    ],
    [
      'network.analyze',
      {
        nowMs: 0,
        observations: [
          {
            startMs: 0,
            endMs: 0,
            error: 'ERR_PROXY_CONNECTION_FAILED',
            status: null,
            cached: false,
            redirect: false
          }
        ]
      },
      {
        timeline: { spanMs: 0, busyMs: 0, peak: 0 },
        summary: { total: 1, pending: 0, failed: 1, slow: 0, cached: 0 },
        rows: [{ state: 'failed', issue: 'proxy', offsetMs: 0, durationMs: 0, slow: false }]
      }
    ],
    [
      'network.analyze',
      {
        nowMs: 0,
        observations: [
          {
            startMs: 0,
            endMs: 0,
            error: 'ERR_UNSAFE_PORT',
            status: null,
            cached: false,
            redirect: false
          }
        ]
      },
      {
        timeline: { spanMs: 0, busyMs: 0, peak: 0 },
        summary: { total: 1, pending: 0, failed: 1, slow: 0, cached: 0 },
        rows: [
          { state: 'failed', issue: 'restrictedPort', offsetMs: 0, durationMs: 0, slow: false }
        ]
      }
    ],
    [
      'network.analyze',
      {
        nowMs: 25,
        observations: [
          { startMs: 1, endMs: 5, status: 307, redirect: true, cached: false },
          { startMs: 6, endMs: 10, status: 200, redirect: false, cached: false },
          { startMs: 8, endMs: 14, status: 303, redirect: true, redirectFrom: 0, cached: false },
          {
            startMs: 16,
            endMs: 24,
            error: 'ERR_TOO_MANY_REDIRECTS',
            redirect: false,
            redirectFrom: 2,
            seriesFrom: 1,
            cached: false
          }
        ]
      },
      {
        series: [{ members: [1, 3], failed: 1, firstFailure: 3, longest: 3 }],
        chains: [{ members: [0, 2, 3], spanMs: 23 }],
        timeline: { spanMs: 23, busyMs: 20, peak: 2 },
        peaks: [{ offsetMs: 7, durationMs: 2 }],
        summary: { total: 4, pending: 0, failed: 1, slow: 0, cached: 0 },
        rows: [
          { state: 'redirect', issue: null, offsetMs: 0, slow: false, durationMs: 4 },
          {
            state: 'complete',
            issue: null,
            offsetMs: 5,
            slow: false,
            durationMs: 4,
            overlap: { count: 1, sharedMs: 2 }
          },
          {
            state: 'redirect',
            issue: null,
            offsetMs: 7,
            slow: false,
            durationMs: 6,
            overlap: { count: 1, sharedMs: 2 }
          },
          { state: 'failed', issue: 'redirectLimit', offsetMs: 15, slow: false, durationMs: 8 }
        ]
      }
    ],
    [
      'network.analyze',
      {
        nowMs: 2000,
        includeClock: true,
        observations: [
          {
            startMs: 1,
            endMs: 2,
            status: null,
            error: 'ERR_INTERNET_DISCONNECTED',
            cached: false,
            redirect: false,
            simulatedOffline: true
          },
          {
            startMs: 1,
            sentMs: 6,
            responseMs: 1051,
            endMs: 1101,
            status: 503,
            error: null,
            cached: false,
            redirect: false
          },
          {
            startMs: 1900,
            sentMs: 1900,
            endMs: null,
            status: null,
            error: null,
            cached: false,
            redirect: false
          }
        ]
      },
      {
        clock: { atMs: 2000, pending: [2], chainRows: [], extendPeak: false },
        timeline: { spanMs: 1999, busyMs: 1200, peak: 2 },
        peaks: [{ offsetMs: 0, durationMs: 1 }],
        summary: { total: 3, pending: 1, failed: 2, slow: 1, cached: 0 },
        rows: [
          {
            state: 'failed',
            issue: 'simulatedOffline',
            offsetMs: 0,
            slow: false,
            durationMs: 1,
            overlap: { count: 1, sharedMs: 1 }
          },
          {
            state: 'failed',
            issue: 'server',
            offsetMs: 0,
            slow: true,
            durationMs: 1100,
            overlap: { count: 1, sharedMs: 1 },
            phases: { prepareMs: 5, waitMs: 1045, receiveMs: 50 }
          },
          {
            state: 'pending',
            issue: null,
            offsetMs: 1899,
            slow: false,
            durationMs: 100,
            phases: { prepareMs: 0, waitMs: 100 }
          }
        ]
      }
    ],
    [
      'jsapi.summary',
      {
        calls: [
          { group: 0, state: 'ok', durationMs: 0, callback: false },
          { group: 1, state: 'pending', durationMs: null, callback: false },
          { group: 0, state: 'failed', durationMs: 30, callback: true },
          { group: 0, state: 'ok', durationMs: 7, callback: false }
        ]
      },
      [
        {
          members: [0, 2, 3],
          failed: 1,
          pending: 0,
          interrupted: 0,
          callbacks: 1,
          timed: 2,
          medianMs: 4,
          p95Ms: 7,
          longest: 2
        },
        {
          members: [1],
          failed: 0,
          pending: 1,
          interrupted: 0,
          callbacks: 0,
          timed: 0,
          medianMs: null,
          p95Ms: null,
          longest: null
        }
      ]
    ],
    [
      'jsapi.analyze',
      {
        calls: [
          { route: 'config', state: 'failed', errorCode: 99991691, current: true },
          {
            route: 'pageRule',
            state: 'failed',
            errorCode: 99991691,
            current: true,
            accessMock: true,
            callbackIssue: 'nameMissing'
          },
          { route: 'shell', state: 'interrupted', errorCode: null, current: false },
          { route: 'page', state: 'ok', errorCode: null, current: true, visibility: 'hidden' },
          { route: 'page', state: 'ok', errorCode: null, current: true, visibility: 'visible' },
          { route: 'auth', authFlow: 'code', state: 'failed', errorCode: 10236, current: true },
          {
            route: 'auth',
            authFlow: 'access',
            state: 'failed',
            errorCode: 10236,
            current: true,
            appKeyIssue: 'conflict',
            nonTextState: true
          },
          {
            route: 'config',
            state: 'failed',
            errorCode: 333441,
            current: false,
            signClock: 10,
            signChange: 'path'
          },
          { route: 'event', state: 'ok', errorCode: null, current: true },
          { route: 'event', state: 'failed', errorCode: null, current: true },
          {
            route: 'auth',
            authFlow: 'access',
            state: 'failed',
            errorCode: 20047,
            current: true,
            authStop: 'timeout'
          },
          { route: 'files', state: 'failed', current: true, errorCode: 107, fileIssue: 'busy' },
          { route: 'files', state: 'failed', current: true, errorCode: 107 },
          {
            route: 'files',
            state: 'failed',
            current: true,
            errorCode: 208,
            fileIssue: 'temporary'
          },
          { route: 'files', state: 'failed', current: true, errorCode: 1300012 },
          {
            route: 'main',
            state: 'failed',
            current: true,
            errorCode: 1014,
            previewIssue: 'redirect'
          },
          {
            route: 'main',
            state: 'failed',
            current: true,
            errorCode: 1014,
            previewIssue: 'proxyTimeout'
          }
        ]
      },
      {
        failed: 13,
        auth: 5,
        mocked: 1,
        byCode: {
          107: [11, 12],
          208: [13],
          1014: [15, 16],
          10236: [5, 6],
          20047: [10],
          333441: [7],
          1300012: [14],
          99991691: [0, 1]
        },
        accessReview: [0, 1, 5, 6, 7, 10],
        callbackNotes: [[1, 'missingFailure']],
        authNotes: [
          [6, 'accessAppConflict'],
          [6, 'ignoredState'],
          [7, 'checkAge'],
          [7, 'routePath']
        ],
        configIndex: 0,
        byFilter: {
          failed: [0, 1, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16],
          auth: [0, 5, 6, 7, 10],
          mocked: [1],
          pages: [3, 4],
          events: [8, 9]
        },
        hints: [
          'login',
          'pageRule',
          'interrupted',
          'page',
          'page',
          'redirectMismatch',
          'auth',
          'signature',
          'event',
          'eventFailed',
          'accessTimeout',
          'fileBusy',
          'cancel',
          'tempQuota',
          'imageSave',
          'previewRedirect',
          'previewSetupTimeout'
        ],
        resumes: [[3, 4]]
      }
    ],
    ['settings.load', {}, { contents: null }],
    ['settings.save', { contents }, { ok: true }],
    ['settings.save_checked', { contents: '{}', expected: null }, { changed: true }],
    ['settings.save_checked', { contents: '{}', expected: 'different' }, { changed: true }],
    ['settings.save_checked', { contents, expected: contents }, { ok: true }],
    ['settings.load', {}, { contents }],
    ['logs.append', { line }, { size: Buffer.byteLength(line) }]
  ]
  verifyRpc([], cases)
  const mockLocation = { latitude: 31.23043, longitude: 121.47372999999999, accuracy: 7.5 }
  const saved = 'https://DEV.test:443/orders/..'
  const recent = Array.from({ length: 9 }, (_, i) => 'https://dev.test/orders?ref=' + i)
  const [history] = callRpc(
    [],
    [
      [
        'settings.push_history',
        {
          settings: { urlHistory: ['https://dev.test/', null, 'https://dev.test', ...recent] },
          url: saved
        }
      ]
    ]
  )
  assert.equal(history.result.lastUrl, saved)
  assert.deepEqual(history.result.urlHistory, [saved, ...recent])
  const callback = 'https://dev.test/callback?code=test&state=s'
  const identity = 'https://dev.test/#mode=debug'
  const [filtered, refused, chosen] = callRpc(
    [],
    [
      [
        'settings.normalize',
        {
          settings: {
            lastUrl: callback,
            urlHistory: [callback, 'https://dev.test/#/route?access_token=test', saved]
          }
        }
      ],
      ['settings.push_history', { settings: {}, url: callback }],
      ['settings.push_history', { settings: {}, url: identity }]
    ]
  )
  assert.deepEqual(filtered.result.urlHistory, [saved])
  assert.equal(filtered.result.lastUrl, '')
  assert.equal(refused.error.code, -32602)
  assert.deepEqual(chosen.result.urlHistory, [identity])
  assert.equal(chosen.result.lastUrl, '')
  const [normalized] = callRpc(
    [],
    [
      [
        'settings.normalize',
        {
          settings: {
            mockLocation,
            syncBrowserLocation: true,
            simulateLocationUpdates: true,
            reopenLastUrl: false,
            startupPanel: 'jsapi'
          }
        }
      ]
    ]
  )
  assert.deepEqual(normalized.result.mockLocation, mockLocation)
  assert.equal(normalized.result.syncBrowserLocation, true)
  assert.equal(normalized.result.simulateLocationUpdates, true)
  assert.equal(normalized.result.reopenLastUrl, false)
  assert.equal(history.result.reopenLastUrl, true)
  assert.equal(normalized.result.startupPanel, 'jsapi')
  assert.equal(history.result.startupPanel, 'devtools')
  // Opaque byte markers, never used for login or passed to a guest.
  const account = JSON.stringify({
    version: 1,
    env: 'feishu',
    sessionEnc: 'AQI=',
    sessionListEnc: 'AwQ=',
    extraEnc: 'BQY=',
    account: { env: 'feishu', user: { id: '', name: '' }, tenant: { id: '', name: '', userId: '' } }
  })
  const empty = JSON.stringify(
    {
      version: 1,
      env: null,
      sessionEnc: null,
      sessionListEnc: null,
      extraEnc: null,
      account: null
    },
    null,
    2
  )
  const conflict = JSON.parse(account)
  conflict.account.tenant.userId = 'conflict'
  assert.equal(
    callRpc(['--account'], [['account.save', { contents: JSON.stringify(conflict) }]])[0].error
      .code,
    -32602
  )
  verifyRpc(
    ['--account'],
    [
      ['account.load', {}, { contents: null }],
      ['account.save', { contents: account }, { ok: true }],
      ['account.load', {}, { contents: account }],
      ['account.clear', {}, { ok: true }],
      ['account.load', {}, { contents: empty }]
    ]
  )
  assert.equal(readFileSync(join(dir, 'account.json'), 'utf8'), empty)
  const legacy = JSON.parse(account)
  delete legacy.version
  legacy.extraEnc = 'unreadable optional field'
  const path = join(dir, 'account.json')
  writeFileSync(path, JSON.stringify(legacy))
  const loaded = callRpc(['--account'], [['account.load', {}]])[0].result
  assert.deepEqual(JSON.parse(loaded.contents), { ...legacy, version: 1, extraEnc: null })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), legacy)
  const oldProfile = JSON.parse(account)
  const primary = { id: 'a', userId: 'primary', name: 'A' }
  const available = { id: 'b', userId: 'secondary', name: 'B', isLogin: false }
  oldProfile.account.user.id = primary.userId
  oldProfile.account.tenant = primary
  oldProfile.account.tenantList = [
    { ...available, brand: 'lark' },
    available,
    { ...available, isLogin: true }
  ]
  oldProfile.extraEnc = { invalid: 'not-sealed' }
  writeFileSync(path, JSON.stringify(oldProfile))
  const recovered = callRpc(['--account'], [['account.load', {}]])[0].result
  const restored = JSON.parse(recovered.contents)
  assert.deepEqual(restored.account.tenantList, [primary, available])
  assert.equal(restored.extraEnc, null)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), oldProfile)
  verifyRpc(['--account'], [['account.clear', {}, { ok: true }]])
  console.log('Verified isolated account save, load, legacy restore and clear')
  assert.equal(readFileSync(join(dir, 'settings.json'), 'utf8'), contents)
  assert.equal(readFileSync(join(dir, 'logs', 'main.log'), 'utf8'), line)
  console.log(`Verified sidecar JSON-RPC, mobile preview, HTTP/OpenAPI and storage: ${executable}`)
  await verifyMcp()
} finally {
  rmSync(dir, { recursive: true, force: true })
}
