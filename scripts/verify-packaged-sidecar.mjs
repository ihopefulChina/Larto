import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'probe', method: 'tools/list' }),
      signal: AbortSignal.timeout(5000)
    })
    assert.equal(response.status, 200)
    const data = (await response.text()).split(/\r?\n/).find((s) => s.startsWith('data:'))
    assert(data)
    const catalog = JSON.parse(
      readFileSync(new URL('../packages/larto-mcp/src/tools.json', import.meta.url), 'utf8')
    )
    assert.deepEqual(JSON.parse(data.slice(5)), { jsonrpc: '2.0', id: 'probe', result: catalog })
    child.stdin.end()
    assert.deepEqual(await exited, [0, null])
    console.log(`Verified MCP listener and ${catalog.tools.length} tools on loopback`)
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

function verifyDeviceProfiles() {
  const replies = callRpc(
    [],
    [
      ['devices.profiles', {}],
      ['window.sizes', {}]
    ]
  )
  const profiles = replies[0]?.result
  const sizes = replies[1]?.result
  assert.deepEqual(replies, [
    { jsonrpc: '2.0', id: 0, result: profiles },
    { jsonrpc: '2.0', id: 1, result: sizes }
  ])
  assert.equal(profiles.length, 28)
  const byId = new Map(profiles.map((p) => [p.device.id, p]))
  assert.equal(byId.size, profiles.length)
  assert.deepEqual(Object.keys(sizes).sort(), [...byId.keys()].sort())
  for (const row of Object.values(sizes)) {
    assert.deepEqual(Object.keys(row), ['50', '75', '85', '100', '125', '150'])
  }
  assert.deepEqual(sizes['iphone-17-pro'][85], {
    width: 1180,
    height: 823,
    minWidth: 959,
    minHeight: 640
  })
  assert.deepEqual(sizes['ipad-pro'][150], {
    width: 1868,
    height: 2129,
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
  const phone = byId.get('iphone-17-pro')
  assert.deepEqual(phone.viewport, { width: 402, height: 771 })
  assert.match(phone.userAgents['zh-CN'], /iPhone OS 26_0 .*Version\/26\.0 .*LarkLocale\/zh_CN/)
  assert.match(byId.get('pc-windows').userAgents['en-US'], /Windows NT .*LarkLocale\/en_US/)
  assert.equal(byId.get('nexus-5x').device.dpr, 2.6)
  console.log('Verified 28 device profiles, localized user agents and fractional DPR')
}

const dir = mkdtempSync(join(tmpdir(), 'larto-sidecar-'))
try {
  verifyDeviceProfiles()
  const contents = JSON.stringify({ theme: 'light', simulatorColumnWidth: 5000 }, null, 2)
  const line = 'Larto 存储 smoke\n'
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'opdev-ide/test Larto',
    'X-Device-Info': 'platform=websdk'
  }
  const cases = [
    ['url.normalize', { input: 'localhost:17331' }, { url: 'http://localhost:17331' }],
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
    ['settings.load', {}, { contents: null }],
    ['settings.save', { contents }, { ok: true }],
    ['settings.load', {}, { contents }],
    ['logs.append', { line }, { size: Buffer.byteLength(line) }]
  ]
  verifyRpc([], cases)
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
  console.log('Verified isolated account record save, load and clear')
  assert.equal(readFileSync(join(dir, 'settings.json'), 'utf8'), contents)
  assert.equal(readFileSync(join(dir, 'logs', 'main.log'), 'utf8'), line)
  console.log(`Verified sidecar JSON-RPC, mobile preview, HTTP/OpenAPI and storage: ${executable}`)
  await verifyMcp()
} finally {
  rmSync(dir, { recursive: true, force: true })
}
