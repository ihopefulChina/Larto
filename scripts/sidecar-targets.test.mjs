import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sidecarTargets, addTarget } from './sidecar-targets.mjs'

test('each CI job builds only its own architecture, without fetching a Rust target', () => {
  for (const [platform, arch, target] of [
    ['mac', 'arm64', 'aarch64-apple-darwin'],
    ['mac', 'x64', 'x86_64-apple-darwin'],
    ['win', 'x64', 'x86_64-pc-windows-msvc'],
    ['linux', 'x64', 'x86_64-unknown-linux-gnu']
  ]) {
    assert.deepEqual(sidecarTargets(platform, arch, '--native'), [{ arch, target, install: false }])
  }
})

test('packaging still stages both Mac binaries and rejects mismatched runners', () => {
  const pair = [
    { arch: 'arm64', target: 'aarch64-apple-darwin', install: true },
    { arch: 'x64', target: 'x86_64-apple-darwin', install: true }
  ]
  assert.deepEqual(sidecarTargets('mac', 'arm64'), pair)
  assert.deepEqual(sidecarTargets('mac', 'x64', 'mac'), pair)
  assert.equal(sidecarTargets('win', 'x64', 'win').length, 1)
  assert.equal(sidecarTargets('linux', 'x64')[0].install, false)
  assert.throws(() => sidecarTargets('mac', 'arm64', 'win'), /matching native runner/)
  assert.throws(() => sidecarTargets('win', 'arm64', '--native'), /matching native runner/)
  assert.throws(() => sidecarTargets(undefined, 'x64'), /matching native runner/)
})

test('rustup can resume a failed download, with a bounded number of attempts', async () => {
  const failure = Object.assign(new Error('download interrupted'), { status: 1 })
  let count = 0
  const delays = []
  const wait = async (ms) => delays.push(ms)
  await addTarget(() => {
    if (++count < 3) throw failure
  }, wait)
  assert.equal(count, 3)
  assert.deepEqual(delays, [2000, 5000])
  count = 0
  await assert.rejects(
    addTarget(() => {
      count++
      throw failure
    }, wait),
    failure
  )
  assert.equal(count, 3)
  count = 0
  await assert.rejects(
    addTarget(() => {
      count++
      throw new Error('missing executable')
    }, wait),
    /missing executable/
  )
  assert.equal(count, 1)
})
