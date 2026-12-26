// Keep GC and memory measurements in a dedicated Node process. Measure V8
// allocations, not RSS: the allocator may keep freed pages for reuse.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../../', import.meta.url))
const vite = await createServer({
  root,
  configFile: false,
  resolve: { alias: { '@shared': fileURLToPath(new URL('../../src/shared', import.meta.url)) } },
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true }
})
const { PageConsole } = await vite.ssrLoadModule('/src/main/page-console.ts')
const { NetworkLog } = await vite.ssrLoadModule('/src/main/network-log.ts')
await vite.close()

const mib = 1024 * 1024
function retained() {
  // V8 can account for large strings as external memory one GC later.
  for (let i = 0; i < 3; i++) global.gc()
  const { heapUsed, external } = process.memoryUsage()
  return heapUsed + external
}
const log = new PageConsole(() => {})
const net = new NetworkLog(() => 1)
const before = retained()
for (let i = 0; i < 24; i++) {
  log.append({
    level: 'info',
    line: 1,
    ts: i,
    message: i + 'x'.repeat(mib),
    source: 'long-script-name.js?key=' + i + 's'.repeat(mib)
  })
}
function record(prefix, i) {
  net.start({
    webContentsId: 1,
    id: i,
    timestamp: i,
    method: 'GET',
    resourceType: 'xhr',
    url: 'https://long-application-host.example.test/' + prefix + i + 'q'.repeat(mib)
  })
  net.finish({ id: i, timestamp: i + 1, statusCode: 200 })
}
for (let i = 0; i < 24; i++) record('application/orders?key=', i)
net.setBaseline()
for (let i = 24; i < 48; i++) record('items/', i)
await net.read()
const increase = retained() - before
// Each unintentional backing-store reference costs at least 24 MiB here.
// Allow plenty of room for module caches, JIT and the retained prefixes.
assert.ok(increase < 10 * mib, `Retained ${(increase / mib).toFixed(1)} MiB`)
assert.equal(log.recent().length, 24)
assert.equal((await net.read()).rows.length, 48)
log.clear()
net.clear()
