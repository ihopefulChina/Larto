#!/usr/bin/env node
/**
 * Capture the six product screenshots used by README.md and website/.
 *
 * Use an anonymous localhost page and a throwaway profile. Derive both detail
 * images from the same workspace frame, including the native inspector.
 *
 *   pnpm screenshots
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PUBLIC = resolve(ROOT, 'website/public')
const require = createRequire(import.meta.url)
const ELECTRON_PATH = require('electron')
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const showcase = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <title>H5 设备诊断</title>
  <style>
    :root { color-scheme: light dark; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; color: #1f2329; background: #f4f6f8; }
    main { padding: 22px 18px calc(26px + env(safe-area-inset-bottom)); }
    .eyebrow { margin: 0 0 8px; color: #3370ff; font-size: 11px; font-weight: 750; letter-spacing: .12em; }
    h1 { margin: 0; font-size: 26px; letter-spacing: -.03em; }
    .lead { margin: 10px 0 18px; color: #646a73; font-size: 14px; line-height: 1.55; }
    .metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .metric, .checks { border: 1px solid #e5e6eb; border-radius: 14px; background: #fff; box-shadow: 0 4px 18px rgba(31,35,41,.05); }
    .metric { padding: 14px; }
    .metric span { display: block; color: #8f959e; font-size: 11px; }
    .metric strong { display: block; margin-top: 6px; font-size: 17px; }
    .checks { margin-top: 12px; padding: 5px 14px; }
    .check { display: flex; align-items: center; gap: 10px; min-height: 43px; border-bottom: 1px solid #eff0f1; font-size: 13px; }
    .check:last-child { border: 0; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #34c759; box-shadow: 0 0 0 4px rgba(52,199,89,.12); }
    button { width: 100%; height: 46px; margin-top: 14px; border: 0; border-radius: 12px; color: #fff; background: #3370ff; font: inherit; font-weight: 650; }
    @media (prefers-color-scheme: dark) {
      body { color: #f5f6f7; background: #20242b; }
      .lead { color: #aeb4bc; }
      .metric, .checks { border-color: #41464d; background: #2b3037; box-shadow: none; }
      .metric span { color: #aeb4bc; }
      .check { border-color: #3b4047; }
    }
  </style>
</head>
<body>
  <main>
    <p class="eyebrow">LIVE DEVICE PROFILE</p>
    <h1>H5 兼容性检查</h1>
    <p class="lead">当前页面正在设备预设与受限网页容器中运行。视口、像素密度、触摸事件和 JSAPI 桥会随机型同步。</p>
    <section class="metrics" aria-label="设备指标">
      <div class="metric"><span>视口</span><strong id="viewport">—</strong></div>
      <div class="metric"><span>像素密度</span><strong id="dpr">—</strong></div>
      <div class="metric"><span>触摸点</span><strong id="touch">—</strong></div>
      <div class="metric"><span>安全区</span><strong>已注入</strong></div>
    </section>
    <section class="checks" aria-label="运行状态">
      <div class="check"><i class="dot"></i><span>设备模拟已就绪</span></div>
      <div class="check"><i class="dot"></i><span id="bridge">JSAPI 桥检测中</span></div>
      <div class="check"><i class="dot"></i><span>网页隔离与沙箱已启用</span></div>
    </section>
    <button type="button">运行页面诊断</button>
  </main>
  <script>
    document.querySelector('#viewport').textContent = innerWidth + ' × ' + innerHeight
    document.querySelector('#dpr').textContent = devicePixelRatio + '×'
    document.querySelector('#touch').textContent = navigator.maxTouchPoints
    document.querySelector('#bridge').textContent = window.WebViewJavascriptBridge ? 'JSAPI 桥已连接' : '标准 Web 环境'
    window.WebViewJavascriptBridge?.callHandler('biz.navigation.setTitle', { title: '设备诊断' }, () => {})
  </script>
</body>
</html>`

async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise((done) => server.close(done))
  return port
}

const pageServer = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(showcase)
})
pageServer.listen(0, '127.0.0.1')
await new Promise((done) => pageServer.once('listening', done))
const pageAddress = pageServer.address()
const pagePort = typeof pageAddress === 'object' && pageAddress ? pageAddress.port : 0
const pageUrl = `http://localhost:${pagePort}/device-check`

const mcpPort = await freePort()
mkdirSync(PUBLIC, { recursive: true })

let rpcId = 0
async function rpc(method, params) {
  const response = await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    signal: AbortSignal.timeout(10000)
  })
  const body = await response.text()
  const frames = body
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5)))
  return frames.find((frame) => frame.id === rpcId) ?? frames.at(-1) ?? JSON.parse(body)
}

async function tool(name, args = {}) {
  const result = await rpc('tools/call', { name, arguments: args })
  if (result.error || result.result?.isError) {
    throw new Error(`${name}: ${JSON.stringify(result.error ?? result.result.content)}`)
  }
  return result.result
}

function png(result) {
  const image = result.content.find((item) => item.type === 'image')
  if (!image) throw new Error('screenshot did not return an image')
  return Buffer.from(image.data, 'base64')
}

// Fresh profiles already select the desired language. No remote debugging
// port, inspector preference edits or synthetic clicks on Chromium controls.
async function readyFrame(theme) {
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    await sleep(250)
    const status = await tool('get_state').catch(() => null)
    if (!status) continue
    const state = JSON.parse(status.content[0].text)
    if (
      !state.guest.attached ||
      state.guest.url !== pageUrl ||
      state.guest.loading ||
      !state.devtools.targetOpen ||
      !state.devtools.visible ||
      state.theme !== theme
    )
      continue
    const frame = await tool('screenshot', { target: 'workspace' })
    const dock = frame._meta?.['larto/dock']
    if (!dock) continue
    const workspace = png(frame)
    // A connected frontend can still be blank or showing its previous
    // appearance. Inspect the native toolbar in this anonymous test page.
    const strip = await sharp(workspace)
      .extract({ left: dock.x, top: dock.y, width: dock.width, height: Math.min(dock.height, 56) })
      .greyscale()
      .png()
      .toBuffer()
    const { mean, stdev } = (await sharp(strip).stats()).channels[0]
    if (stdev > 10 && (theme === 'dark' ? mean < 110 : mean > 160)) return { workspace, dock }
  }
  throw new Error('Timed out waiting for the ' + theme + ' workspace and inspector')
}

async function saveWorkspace(theme, { workspace, dock }) {
  const { x: left, y: top, width, height } = dock
  const save = (image, name) =>
    image.webp({ quality: 86, effort: 6 }).toFile(resolve(PUBLIC, name + '-' + theme + '.webp'))
  const hero = await save(sharp(workspace), 'hero')
  await save(
    sharp(workspace).extract({ left: 0, top, width: left, height: hero.height - top }),
    'simulator'
  )
  await save(sharp(workspace).extract({ left, top, width, height }), 'devtools')
  console.log(`captured ${theme}: ${hero.width}x${hero.height}`)
}

async function capture(theme) {
  const scratch = mkdtempSync(resolve(tmpdir(), 'larto-site-capture-'))
  let app
  try {
    writeFileSync(
      resolve(scratch, 'settings.json'),
      JSON.stringify({
        version: 1,
        theme,
        language: 'zh-CN',
        deviceId: 'iphone-17-pro',
        zoom: 100,
        showDevTools: true,
        lastUrl: pageUrl,
        autoCheckUpdates: false,
        mcp: { enabled: true, port: mcpPort }
      })
    )
    const env = { ...process.env, LARTO_USER_DATA: scratch }
    delete env.ELECTRON_RUN_AS_NODE
    app = spawn(
      ELECTRON_PATH,
      [
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        '--user-data-dir=' + scratch,
        '.'
      ],
      { cwd: ROOT, env, stdio: ['ignore', 'ignore', 'inherit'] }
    )
    await saveWorkspace(theme, await readyFrame(theme))
  } finally {
    if (app && app.exitCode === null && app.signalCode === null) {
      const closed = new Promise((resolve) => app.once('close', resolve))
      app.kill('SIGTERM')
      await closed
    }
    rmSync(scratch, { recursive: true, force: true })
  }
}

try {
  await capture('dark')
  await capture('light')
} finally {
  pageServer.close()
}
