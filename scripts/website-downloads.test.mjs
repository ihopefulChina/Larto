import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const html = readFileSync(new URL('../website/index.html', import.meta.url), 'utf8')
const script = readFileSync(new URL('../website/script.js', import.meta.url), 'utf8')
const links = new Map(
  [...html.matchAll(/data-asset="([^"]+)"\s+href="([^"]+)"/g)].map(([, key, href]) => [key, href])
)

test('website downloads match the desktop version and the MCP installer uses the stable channel', () => {
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version
  const bridge = JSON.parse(
    readFileSync(new URL('../packages/larto-mcp/package.json', import.meta.url))
  )
  assert.equal(bridge.version, version)
  assert.ok(script.includes(`var SITE_VERSION = '${version}'`))
  assert.ok(html.includes(`script.js?v=${version}`))
  assert.ok(html.includes('npx --yes larto-mcp@latest install cursor'))
  const releases = 'https://github.com/ihopefulChina/Larto/releases'
  assert.ok(html.includes(`href="${releases}/tag/v${version}"`))
  const expected = {
    'mac-arm64-dmg': 'mac-arm64.dmg',
    'mac-arm64-zip': 'mac-arm64.zip',
    'mac-x64-dmg': 'mac-x64.dmg',
    'mac-x64-zip': 'mac-x64.zip',
    'windows-x64-setup': 'windows-x64-setup.exe',
    'windows-x64-portable': 'windows-x64-portable.exe',
    'windows-x64-zip': 'windows-x64.zip',
    'linux-x64-appimage': 'linux-x64.AppImage',
    'linux-x64-deb': 'linux-x64.deb',
    'linux-x64-rpm': 'linux-x64.rpm',
    'linux-x64-targz': 'linux-x64.tar.gz'
  }
  const base = `${releases}/download/v${version}`
  assert.equal(links.size, Object.keys(expected).length + 1)
  for (const [key, suffix] of Object.entries(expected)) {
    assert.equal(links.get(key), `${base}/Larto-${version}-${suffix}`)
  }
  assert.equal(links.get('checksums'), `${base}/SHA256SUMS.txt`)
})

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

async function macRecommendation({
  platform = 'MacIntel',
  userAgent = '',
  architecture,
  query = '?download=mac-arm64',
  release
} = {}) {
  const primary = {},
    note = {},
    groups = ['arm64', 'x64'].map((arch) => ({
      dataset: { macArch: arch },
      classList: {
        toggle(key, on) {
          if (key === 'is-recommended') this.selected = on
        }
      }
    }))
  runInNewContext(script, {
    location: { search: query },
    navigator: {
      platform,
      userAgent,
      ...(architecture
        ? {
            userAgentData: {
              platform,
              getHighEntropyValues: async () => ({ platform, architecture, bitness: '64' })
            }
          }
        : {})
    },
    fetch: async () => ({ ok: !!release, json: async () => release }),
    document: {
      querySelector: (selector) => ({ href: links.get(selector.match(/"([^"]+)"/)?.[1]) }),
      querySelectorAll: (selector) =>
        ({
          '[data-primary-download]': [primary],
          '[data-platform-note]': [note],
          '[data-mac-arch]': groups
        })[selector] ?? []
    }
  })
  await new Promise((resolve) => setImmediate(resolve))
  return {
    primary,
    note: note.textContent,
    highlighted: groups.filter((g) => g.classList.selected).map((g) => g.dataset.macArch)
  }
}

test('the desktop Apple Silicon link survives missing or conflicting browser architecture and release refresh', async () => {
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version
  const release = {
    tag_name: 'v' + version,
    assets: ['arm64', 'x64'].map((arch) => ({
      name: 'Larto-' + version + '-mac-' + arch + '.dmg',
      browser_download_url: links.get('mac-' + arch + '-dmg')
    }))
  }
  for (const options of [
    {},
    { architecture: 'x86' },
    { architecture: 'arm', release },
    { architecture: 'x86', release }
  ]) {
    const result = await macRecommendation(options)
    assert.equal(result.primary.href, links.get('mac-arm64-dmg'))
    assert.match(result.note, /Apple Silicon/)
    assert.deepEqual(result.highlighted, ['arm64'])
  }
  for (const arch of ['Apple Silicon', 'Intel'])
    for (const format of ['DMG', 'ZIP']) {
      assert.ok(html.includes('aria-label="下载 macOS ' + arch + ' ' + format + '"'))
    }
})

test('the Mac suggestion never overrides Windows, mobile devices or an ordinary Mac visit', async () => {
  assert.equal(
    (await macRecommendation({ platform: 'Win32', architecture: 'x86' })).primary.href,
    links.get('windows-x64-setup')
  )
  assert.equal((await macRecommendation({ userAgent: 'iPhone' })).primary.href, '#downloads')
  assert.equal((await macRecommendation({ query: '' })).primary.href, '#downloads')
  for (const query of [
    '',
    '?download=https://example.invalid/',
    '?download=mac-arm64&download=mac-x64'
  ]) {
    const result = await macRecommendation({ query, architecture: 'x86' })
    assert.equal(result.primary.href, links.get('mac-x64-dmg'))
    assert.deepEqual(result.highlighted, ['x64'])
  }
})
