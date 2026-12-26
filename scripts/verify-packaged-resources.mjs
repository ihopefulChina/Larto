import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Run both after electron-builder prunes languages and on the extracted archive. */
export function verifyPackagedResources(app, platform) {
  if (!['darwin', 'win32', 'linux'].includes(platform))
    throw new Error('Unknown platform ' + platform)
  const mac = platform === 'darwin'
  const resources = mac ? join(app, 'Contents/Resources') : join(app, 'resources')
  const locales = mac
    ? ['zh_CN', 'en'].map((language) =>
        join(
          app,
          'Contents/Frameworks/Electron Framework.framework/Resources',
          language + '.lproj/locale.pak'
        )
      )
    : ['zh-CN', 'en-US'].map((language) => join(app, 'locales', language + '.pak'))
  const notice = join(resources, 'scan-notices.txt')
  for (const file of [...locales, notice]) {
    const info = statSync(file, { throwIfNoEntry: false })
    if (!info?.isFile() || info.size === 0)
      throw new Error('Missing or empty packaged resource: ' + file)
  }
  if (
    !readFileSync(notice).equals(
      readFileSync(new URL('../resources/scan-notices.txt', import.meta.url))
    )
  )
    throw new Error('Packaged scan notices differ from source: ' + notice)
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [app, platform = process.platform] = process.argv.slice(2)
  if (!app) throw new Error('Expected an extracted application path')
  verifyPackagedResources(app, platform)
  console.log('Verified Chinese and English Chromium resources and scanner notices on ' + platform)
}
