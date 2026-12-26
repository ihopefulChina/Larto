import type { JsapiLogEntry } from '@shared/ipc'
import { JSAPI_LOG_BATCH, JSAPI_LOG_LIMIT, jsapiLogEntry } from '@shared/jsapi'
import { invoke } from '@/lib/bridge'

/** Keep one write in flight per revision. The first entry needs no timer,
 * and entries arriving during the round trip travel together, in reply order. */
export class JsapiLogWriter {
  private readonly pending: JsapiLogEntry[] = []
  private writing = false
  private retired = false

  constructor(private readonly revision: Promise<number>) {}

  retire() {
    this.retired = true
    this.pending.length = 0
  }

  record(entry: JsapiLogEntry) {
    if (this.retired) return
    this.pending.push(jsapiLogEntry(entry))
    if (this.pending.length > JSAPI_LOG_LIMIT) this.pending.shift()
    if (!this.writing) void this.drain()
  }

  private async drain() {
    this.writing = true
    try {
      const revision = await this.revision
      if (revision < 0) return this.retire()
      while (this.pending.length) {
        const rows = this.pending.splice(0, JSAPI_LOG_BATCH)
        // Never retry a failed write. The main process may already have stored it.
        await invoke('jsapi:log', rows.length === 1 ? rows[0]! : rows, revision).catch(
          () => undefined
        )
      }
    } finally {
      this.writing = false
    }
  }
}
