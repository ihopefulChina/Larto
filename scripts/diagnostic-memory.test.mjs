import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('diagnostic buffers release omitted text before the user clears them', () => {
  const probe = fileURLToPath(new URL('./fixtures/diagnostic-memory.mjs', import.meta.url))
  execFileSync(process.execPath, ['--expose-gc', probe], { timeout: 30000 })
})
