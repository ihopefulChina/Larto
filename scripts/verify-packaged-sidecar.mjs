import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const executable = process.argv[2]
if (!executable) throw new Error('usage: node scripts/verify-packaged-sidecar.mjs <executable>')

// Closing stdin after the request lets the line-based server flush and exit normally.
// Require both a valid JSON-RPC reply and a clean exit, including on Windows.
const request = {
  jsonrpc: '2.0',
  id: 1,
  method: 'url.normalize',
  params: { input: 'localhost:17331' }
}
const stdout = execFileSync(resolve(executable), [], {
  input: JSON.stringify(request) + '\n',
  encoding: 'utf8',
  timeout: 10000,
  windowsHide: true
})
assert.deepEqual(JSON.parse(stdout), {
  jsonrpc: '2.0',
  id: request.id,
  result: { url: 'http://localhost:17331' }
})
console.log(`Verified sidecar JSON-RPC: ${executable}`)
