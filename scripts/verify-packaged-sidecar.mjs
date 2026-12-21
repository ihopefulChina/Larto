import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const executable = process.argv[2]
if (!executable) throw new Error('usage: node scripts/verify-packaged-sidecar.mjs <executable>')

const dir = mkdtempSync(join(tmpdir(), 'larto-sidecar-'))
try {
  const contents = JSON.stringify({ theme: 'light', simulatorColumnWidth: 5000 }, null, 2)
  const line = 'Larto 存储 smoke\n'
  const cases = [
    ['url.normalize', { input: 'localhost:17331' }, { url: 'http://localhost:17331' }],
    ['settings.load', {}, { contents: null }],
    ['settings.save', { contents }, { ok: true }],
    ['settings.load', {}, { contents }],
    ['logs.append', { line }, { size: Buffer.byteLength(line) }]
  ]
  // Closing stdin lets the server flush and exit normally, including on Windows.
  const stdout = execFileSync(resolve(executable), [], {
    env: { ...process.env, LARTO_SIDECAR_DATA_DIR: dir },
    input: cases
      .map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      .join(''),
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true
  })
  assert.deepEqual(
    stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line)),
    cases.map(([, , result], id) => ({ jsonrpc: '2.0', id, result }))
  )
  assert.equal(readFileSync(join(dir, 'settings.json'), 'utf8'), contents)
  assert.equal(readFileSync(join(dir, 'logs', 'main.log'), 'utf8'), line)
  console.log(`Verified sidecar JSON-RPC and storage: ${executable}`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
