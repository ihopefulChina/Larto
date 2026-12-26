// A throw-away profile and random storage probes only. No login state or network access.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { AccountStorage, hasSecureAccountStorage } from '../../src/main/account-storage'
import { resolveRustSidecarPath } from '../../src/main/rust-sidecar'

const profile = process.env.LARTO_ACCOUNT_TEST_PROFILE
assert(profile)
app.setPath('userData', profile)
app.setPath('sessionData', profile)

const fingerprint = (data: unknown) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex')
function probe(dir: string) {
  const writer = process.env.LARTO_ACCOUNT_TEST_STEP === 'write'
  const file = join(dir, 'account.json')
  const digest = join(dir, 'probe.sha256')
  const executable = resolveRustSidecarPath()
  const requireNative =
    process.env.LARTO_RUST_SIDECAR && process.env.LARTO_DISABLE_RUST_SIDECAR !== '1'
  if (requireNative) assert(executable, 'missing native storage probe executable')
  class Probe extends AccountStorage {
    checkTransport() {
      if (requireNative) assert(this.available, 'unexpected account fallback')
    }
  }
  const store = new Probe(dir, executable)
  const protectedStorage = hasSecureAccountStorage()
  if (!protectedStorage) assert.equal(process.platform, 'linux')
  if (writer) {
    const marker = () => randomBytes(16).toString('hex')
    const secrets = {
      session: marker(),
      sessionList: [marker(), marker()],
      extra: [
        {
          name: 'probe',
          value: marker(),
          domain: '.example.invalid',
          path: '/',
          secure: true,
          httpOnly: true
        }
      ]
    }
    const record = {
      env: 'feishu' as const,
      user: { id: '', name: '', displayName: '', avatar: '', loginCredentialId: '' },
      tenant: {
        id: '',
        name: '',
        avatar: '',
        brand: '',
        isLogin: false,
        userId: '',
        credentialId: ''
      },
      tenantList: []
    }
    store.save(record, secrets)
    store.checkTransport()
    const raw = readFileSync(file, 'utf8')
    for (const value of [secrets.session, ...secrets.sessionList, secrets.extra[0]!.value])
      assert(!raw.includes(value))
    if (protectedStorage) {
      assert(JSON.parse(raw).extraEnc)
      writeFileSync(digest, fingerprint(secrets))
    } else {
      const cleared = JSON.parse(raw)
      for (const key of ['account', 'sessionEnc', 'sessionListEnc', 'extraEnc'])
        assert.equal(cleared[key], null)
    }
  } else if (!protectedStorage) {
    assert.equal(store.restore('feishu'), null)
    store.checkTransport()
  } else {
    assert.equal(store.restore('lark'), null)
    const restored = store.restore('feishu')
    assert(restored, 'could not decrypt the previous process storage probe')
    assert.equal(fingerprint(restored.secrets), readFileSync(digest, 'utf8'))
    // Also read the previous on-disk layout through the same storage instance.
    // Only random storage markers are decrypted, no account is installed.
    const legacy = JSON.parse(readFileSync(file, 'utf8'))
    delete legacy.version
    const bytes = JSON.stringify(legacy)
    writeFileSync(file, bytes)
    assert.equal(fingerprint(store.restore('feishu')?.secrets), readFileSync(digest, 'utf8'))
    store.checkTransport()
    assert.equal(readFileSync(file, 'utf8'), bytes)
    store.clear()
    store.checkTransport()
    assert.equal(new AccountStorage(dir, null).restore('feishu'), null)
  }
  console.log(protectedStorage ? 'account-protected' : 'account-memory-only')
}
app
  .whenReady()
  .then(() => probe(profile))
  .then(
    () => app.exit(0),
    (error) => {
      console.error('Account storage probe failed', error instanceof Error ? error.name : 'error')
      app.exit(1)
    }
  )
