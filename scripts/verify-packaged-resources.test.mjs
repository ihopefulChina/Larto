import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { afterPack } from './after-pack.mjs'
import { verifyPackagedResources } from './verify-packaged-resources.mjs'

for (const platform of ['darwin', 'linux', 'win32']) {
  test(
    platform + ' packages require both locale files and the complete scanner notices',
    async (t) => {
      const app = mkdtempSync(join(tmpdir(), 'larto-resource-check-'))
      t.after(() => rmSync(app, { force: true, recursive: true }))
      const mac = platform === 'darwin'
      const notices = join(app, mac ? 'Contents/Resources' : 'resources', 'scan-notices.txt')
      const locales = mac
        ? ['zh_CN', 'en'].map((id) =>
            join(
              app,
              'Contents/Frameworks/Electron Framework.framework/Resources',
              id + '.lproj',
              'locale.pak'
            )
          )
        : ['zh-CN', 'en-US'].map((id) => join(app, 'locales', id + '.pak'))
      const check = () => verifyPackagedResources(app, platform)
      mkdirSync(dirname(notices), { recursive: true })
      for (const locale of locales) {
        mkdirSync(dirname(locale), { recursive: true })
        assert.throws(check, /Missing or empty/)
        writeFileSync(locale, '')
        assert.throws(check, /Missing or empty/)
        writeFileSync(locale, 'test locale')
      }
      assert.throws(check, /scan-notices/)
      writeFileSync(notices, 'truncated')
      assert.throws(check, /differ from source/)
      copyFileSync(new URL('../resources/scan-notices.txt', import.meta.url), notices)
      check()
      if (!mac) {
        const pack = () => afterPack({ appOutDir: app, electronPlatformName: platform })
        await pack()
        rmSync(locales[0])
        await assert.rejects(pack, /zh-CN.pak/)
      }
    }
  )
}
