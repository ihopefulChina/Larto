import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const html = readFileSync(new URL('../website/index.html', import.meta.url), 'utf8')
const script = readFileSync(new URL('../website/script.js', import.meta.url), 'utf8')
const links = new Map(
  [...html.matchAll(/data-asset="([^"]+)"\s+href="([^"]+)"/g)].map(([, key, href]) => [key, href])
)

async function offlineDownload(platform, architecture, bitness, userAgent = '') {
  const primary = {}
  runInNewContext(script, {
    navigator: {
      userAgent,
      userAgentData: {
        platform,
        getHighEntropyValues: async () => ({ platform, architecture, bitness })
      }
    },
    fetch: async () => {
      throw new Error('offline')
    },
    document: {
      querySelector: (selector) => ({ href: links.get(selector.match(/"([^"]+)"/)?.[1]) }),
      querySelectorAll: (selector) => (selector === '[data-primary-download]' ? [primary] : [])
    }
  })
  await new Promise((resolve) => setImmediate(resolve))
  return primary
}

for (const [platform, architecture, asset, suffix] of [
  ['Windows', 'x86', 'windows-x64-setup', '-windows-x64-setup.exe'],
  ['macOS', 'arm', 'mac-arm64-dmg', '-mac-arm64.dmg'],
  ['macOS', 'x86', 'mac-x64-dmg', '-mac-x64.dmg'],
  ['Linux', 'x86', 'linux-x64-appimage', '-linux-x64.AppImage']
]) {
  test('website falls back to the ' + asset + ' binary when release lookup fails', async () => {
    const primary = await offlineDownload(platform, architecture, '64')
    assert.equal(primary.href, links.get(asset))
    assert.match(primary.href, /\/releases\/download\//)
    assert.ok(primary.href.endsWith(suffix))
  })
}

test('detects Darwin and keeps ambiguous or unsupported architectures on the chooser', async () => {
  assert.equal((await offlineDownload('Darwin', 'arm64', '')).href, links.get('mac-arm64-dmg'))
  assert.equal((await offlineDownload('Windows', 'x86', '32', 'Win64')).href, '#downloads')
  assert.equal((await offlineDownload('Linux', 'arm', '')).href, '#downloads')
})
