import { validFrame, validCode, type ScanFrame, type ScanCode } from '@shared/scan'
import { RustSidecarClient } from './rust-sidecar'

// User-selected images can be expensive. Decode on demand with a disposable process,
// separate from the one serving auth, settings and network calls. No profile or logging.
export async function decodeScan(
  frame: ScanFrame,
  executablePath?: string
): Promise<ScanCode | null> {
  if (!validFrame(frame)) return null
  const client = new RustSidecarClient({
    timeoutMs: 5000,
    ...(executablePath ? { executablePath } : {})
  })
  try {
    const code = await client.tryRequest<unknown>('scan.decode', {
      width: frame.width,
      height: frame.height,
      kinds: frame.kinds,
      pixels: Buffer.from(frame.pixels).toString('base64')
    })
    return validCode(code, frame.kinds) ? { kind: code.kind, text: code.text } : null
  } finally {
    await client.close()
  }
}
