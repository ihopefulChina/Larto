import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('requires the current installer in updater files, even when release notes mention it', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  const root = mkdtempSync(join(tmpdir(), 'larto-metadata-'))
  const installer = 'Larto-' + version + '-windows-x64-setup.exe'
  const metadata = join(root, 'latest.yml')
  const verify = () =>
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./verify-release-assets.mjs', import.meta.url)), root, 'windows'],
      { stdio: 'pipe' }
    )
  try {
    for (const suffix of ['setup.exe', 'setup.exe.blockmap', 'portable.exe']) {
      writeFileSync(join(root, 'Larto-' + version + '-windows-x64-' + suffix), '')
    }
    writeFileSync(join(root, 'Larto-' + version + '-windows-x64.zip'), '')
    const yaml = (tag, url) =>
      [
        'version: ' + tag,
        'files:',
        '  - url: ' + url,
        'releaseNotes: |',
        '  ' + installer,
        ''
      ].join('\n')
    writeFileSync(metadata, yaml(version, installer + '.blockmap'))
    assert.throws(verify, /does not reference/)
    writeFileSync(metadata, yaml('0.0.0', installer))
    assert.throws(verify, /wrong version/)
    writeFileSync(metadata, yaml(version, installer))
    verify()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
