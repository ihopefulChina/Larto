import { isIPv4, Socket } from 'node:net'
import type { PreviewLanResult, PreviewLanTarget } from '@shared/ipc'
import { isLocalPreviewUrl, isPreviewableUrl } from '@shared/url'
import { RustSidecarClient } from './rust-sidecar'
import { previewLan } from './preview-lan'

type Outcome = Extract<PreviewLanResult, { source: string }>['state']
type Checker = Pick<RustSidecarClient, 'tryRequest' | 'close'>

// Bind both ends to the same local IPv4. No DNS, HTTP, TLS or data transfer.
function localConnect(address: string, port: number): Promise<Outcome> {
  return new Promise((resolve) => {
    const socket = new Socket()
    const finish = (result: Outcome) => {
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(1100)
    socket.once('timeout', () => finish('timeout'))
    socket.once('error', (error: NodeJS.ErrnoException) =>
      finish(
        error.code === 'ECONNREFUSED'
          ? 'refused'
          : error.code === 'ETIMEDOUT'
            ? 'timeout'
            : 'failed'
      )
    )
    socket.once('connect', () =>
      finish(
        socket.localAddress === address &&
          socket.remoteAddress === address &&
          socket.localPort !== port
          ? 'connected'
          : 'failed'
      )
    )
    try {
      socket.connect({ family: 4, host: address, localAddress: address, port })
    } catch {
      finish('failed')
    }
  })
}

/** The port comes solely from the committed local page, never a separate input.
 * Check the OS snapshot again after process startup and before using the result. */
export async function checkPreviewLan(
  request: PreviewLanTarget,
  current: () => boolean,
  createChecker?: () => Checker
): Promise<PreviewLanResult> {
  if (
    !request ||
    !isPreviewableUrl(request.url) ||
    !isLocalPreviewUrl(request.url) ||
    !isIPv4(request.address) ||
    typeof request.adapter !== 'string' ||
    !current()
  )
    return { state: 'changed' }
  const { address, adapter } = request
  const page = new URL(request.url)
  const port = Number(page.port || (page.protocol === 'https:' ? 443 : 80))
  if (!port) return { state: 'changed' }
  const stale = async (): Promise<PreviewLanResult | undefined> => {
    const { addresses, adapters } = await previewLan()
    if (!current()) return { state: 'changed' }
    if (adapters[addresses.indexOf(address)]?.name !== adapter) return { state: 'missing' }
  }
  const invalid = await stale()
  if (invalid) return invalid
  const checker = createChecker?.()
  let result: PreviewLanResult
  try {
    // Only the handshake can fall back. Once submitted a lost response must
    // not cause a second connection in the same click.
    const native = (await checker?.tryRequest('preview.lan_ready', {})) === true
    const staleBeforeConnect = await stale()
    if (staleBeforeConnect) return staleBeforeConnect
    if (native && checker) {
      const state = await checker.tryRequest('preview.check_lan', { address, port })
      result = {
        source: 'Rust',
        state:
          state === 'connected' || state === 'refused' || state === 'timeout' ? state : 'failed'
      }
    } else {
      result = { source: 'TypeScript', state: await localConnect(address, port) }
    }
  } finally {
    await checker?.close()
  }
  return (await stale()) ?? result
}

// Keep a slow connection off the shared RPC queue used by the simulator.
export function previewChecker() {
  return new RustSidecarClient({ mode: '--preview-check', timeoutMs: 2500 })
}
