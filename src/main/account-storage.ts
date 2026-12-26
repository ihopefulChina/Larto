import { lstatSync, readFileSync } from 'node:fs'
import { safeStorage } from 'electron'
import { z } from 'zod'
import type { AccountInfo, AccountRestoreIssue, AccountSaveIssue } from '@shared/account'
import type { FeishuEnv } from '@shared/settings'
import type { AdoptCookieSpec, Secrets } from './account'
import { RustProfileFile } from './rust-sidecar'
import { consistentIdentity, restoredTenants } from './passport'
import { writeProfileJson } from './store'
import { createLogger } from './logger'
import { summarizeErrorForLog } from './log-summary'

const log = createLogger('account')

/** Encrypted-at-rest persisted form. Secrets are `safeStorage` ciphertext (base64). */
const TenantSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  avatar: z.string().default(''),
  brand: z.string().default(''),
  isLogin: z.boolean().default(false),
  userId: z.string(),
  credentialId: z.string().default('')
})
const AccountSchema = z
  .strictObject({
    env: z.enum(['feishu', 'lark']),
    user: z.strictObject({
      id: z.string(),
      name: z.string(),
      displayName: z.string().default(''),
      avatar: z.string().default(''),
      loginCredentialId: z.string().default('')
    }),
    tenant: TenantSchema,
    tenantList: z.array(TenantSchema).default([])
  })
  .refine(consistentIdentity)
const encrypted = z.base64().min(1)
const PersistedSchema = z.strictObject({
  version: z.literal(1),
  env: z.enum(['feishu', 'lark']),
  sessionEnc: encrypted,
  sessionListEnc: encrypted,
  extraEnc: encrypted.nullable().default(null),
  account: AccountSchema
})

// A physical empty v1 record also prevents re-import of the pre-rename profile.
const cleared = {
  version: 1,
  env: null,
  sessionEnc: null,
  sessionListEnc: null,
  extraEnc: null,
  account: null
}
const clearedContents = JSON.stringify(cleared, null, 2)
const readable = z.union([
  z
    .strictObject({
      version: z.literal(1),
      env: z.null(),
      sessionEnc: z.null(),
      sessionListEnc: z.null(),
      extraEnc: z.null().optional(),
      account: z.null()
    })
    .transform(() => null),
  // Legacy records may omit the version or contain unusable optional device cookies.
  PersistedSchema.extend({
    version: z.literal(1).default(1),
    extraEnc: encrypted.nullable().catch(null)
  }).refine((record) => record.env === record.account.env)
])

/**
 * Electron's Linux `basic_text` backend reports encryption as available even though it only
 * obfuscates the value. Never persist a Feishu session unless the selected OS backend actually
 * protects it; an unsupported Linux desktop can still stay signed in for the current process.
 */
export function hasSecureAccountStorage(platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false
    if (platform !== 'linux') return true
    const backend = safeStorage.getSelectedStorageBackend()
    return backend !== 'basic_text' && backend !== 'unknown'
  } catch {
    return false
  }
}

function validateAccount(account: AccountInfo) {
  if (!AccountSchema.safeParse(account).success) throw new Error('inconsistent account metadata')
}

export type AccountPersistence = Pick<AccountStorage, 'restore' | 'save' | 'clear'>

// When the environment configuration is unknown, never open or clear the regular account file.
// Explicit logins still go through the normal passport flow and stay in AccountService.
export const temporaryAccountStorage: AccountPersistence = {
  restore: () => null,
  save(account) {
    validateAccount(account)
    return undefined
  },
  clear: () => undefined
}

/** The account pipe receives v1 metadata and sealed cookie fields only. */
export class AccountStorage extends RustProfileFile {
  protected readonly kind = 'account'
  private warnedMemoryOnly = false

  private read() {
    const contents = this.loadNative()
    if (contents === null) return null
    if (contents !== undefined) {
      try {
        return readable.parse(JSON.parse(contents))
      } catch {
        // A broken reply is not evidence that the local account was cleared.
        this.available = false
      }
    }
    try {
      if (!lstatSync(this.file).isFile()) return undefined
      return readable.parse(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      log.warn('unreadable account record', summarizeErrorForLog(err))
      return undefined
    }
  }

  /** Called only after Electron is ready and the OS storage backend has been selected. */
  restore(
    env: FeishuEnv,
    report?: (issue: AccountRestoreIssue | 'cleanup') => void
  ): { account: AccountInfo; secrets: Secrets } | null {
    const record = this.read()
    if (record === undefined) report?.('unreadable')
    if (!record || record.env !== env) return null
    if (!hasSecureAccountStorage()) {
      log.warn('secure credential storage unavailable; discarding persisted session')
      const cleared = this.clearBestEffort()
      report?.(cleared ? 'unprotected' : 'cleanup')
      return null
    }
    try {
      const session = decrypt(record.sessionEnc)
      const sessionList = decrypt(record.sessionListEnc).split('_').filter(Boolean)
      if (!session) {
        report?.('locked')
        return null
      }
      return {
        account: { ...record.account, tenantList: restoredTenants(record.account) },
        secrets: { session, sessionList, extra: parseExtra(record.extraEnc) }
      }
    } catch (err) {
      // A temporary Keychain denial must not erase a session usable on the next launch.
      log.warn(
        'could not decrypt stored session; signed out for this session',
        summarizeErrorForLog(err)
      )
      report?.('locked')
      return null
    }
  }

  save(account: AccountInfo, secrets: Secrets): AccountSaveIssue | undefined {
    // A bad profile is not a keyring failure. Reject it before any write,
    // including the clearing write made when credentials cannot be protected.
    validateAccount(account)
    if (!hasSecureAccountStorage()) {
      if (!this.warnedMemoryOnly) {
        this.warnedMemoryOnly = true
        log.warn('secure credential storage unavailable; keeping session in memory only')
      }
      return this.clearBestEffort() ? 'memoryOnly' : 'stale'
    }
    let contents: string
    try {
      const record = PersistedSchema.parse({
        version: 1,
        env: account.env,
        sessionEnc: encrypt(secrets.session),
        sessionListEnc: encrypt(secrets.sessionList.join('_')),
        extraEnc: secrets.extra.length ? encrypt(JSON.stringify(secrets.extra)) : null,
        account
      })
      contents = JSON.stringify(record, null, 2)
    } catch (err) {
      log.warn(
        'could not protect account session; keeping session in memory only',
        summarizeErrorForLog(err)
      )
      return this.clearBestEffort() ? 'memoryOnly' : 'stale'
    }
    try {
      if (!this.commit(contents)) writeProfileJson(this.file, contents)
    } catch (cause) {
      throw Object.assign(new Error('could not write account record', { cause }), {
        code: 'ACCOUNT_WRITE_FAILED'
      })
    }
  }

  clear(): void {
    if (!this.commit(clearedContents, true)) writeProfileJson(this.file, clearedContents)
  }

  private clearBestEffort(): boolean {
    try {
      this.clear()
      return true
    } catch (err) {
      log.warn('could not clear persisted account session', summarizeErrorForLog(err))
      return false
    }
  }
}

/** Tolerant decode of the persisted extra-cookie blob (old accounts have none). */
function parseExtra(enc: string | null): AdoptCookieSpec[] {
  if (!enc) return []
  try {
    const parsed: unknown = JSON.parse(decrypt(enc))
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (c): c is AdoptCookieSpec =>
        !!c &&
        typeof c === 'object' &&
        typeof (c as AdoptCookieSpec).name === 'string' &&
        typeof (c as AdoptCookieSpec).value === 'string' &&
        typeof (c as AdoptCookieSpec).domain === 'string'
    )
  } catch {
    return []
  }
}

function encrypt(plain: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('safeStorage unavailable')
  return safeStorage.encryptString(plain).toString('base64')
}

function decrypt(b64: string): string {
  return safeStorage.decryptString(Buffer.from(b64, 'base64'))
}
