import { isDeepStrictEqual } from 'node:util'
import { canRecordHistory, withoutLoginParameters } from '@shared/addresses'
import { MAX_URL_LENGTH } from '@shared/settings'
import {
  hasUnpairedSurrogate,
  inspectAddress,
  isPreviewableUrl,
  normalizeUrl,
  parseOpdevDeepLink,
  type AddressInspection
} from '@shared/url'
import type { RustSidecarClient } from './rust-sidecar'

export async function inspectNavigationAddress(
  input: string,
  client?: Pick<RustSidecarClient, 'tryRequest'>
): Promise<AddressInspection> {
  if (typeof input !== 'string') return { error: 'invalidUrl' }
  const local = inspectAddress(input)
  // An unpaired UTF-16 surrogate has no representation in a Rust String.
  if (
    !client ||
    input.length > MAX_URL_LENGTH ||
    hasUnpairedSurrogate(input) ||
    withoutLoginParameters(input) !== input ||
    ('url' in local && !canRecordHistory(local.url))
  )
    return local
  const reply = await client.tryRequest<AddressInspection>('url.inspect', { input })
  return reply && isDeepStrictEqual(reply, local) ? reply : local
}

/** Reject invalid links synchronously, before assigning an order or sending to Rust.
 * A stale binary must never change the target accepted by the Chromium parser. */
export function resolveNavigationUrl(
  kind: 'address' | 'opdev',
  input: string,
  client?: Pick<RustSidecarClient, 'tryRequest'>
): Promise<string> | null {
  const local = kind === 'opdev' ? parseOpdevDeepLink(input) : normalizeUrl(input)
  if (!local || (kind === 'opdev' && (local.length > MAX_URL_LENGTH || !isPreviewableUrl(local))))
    return null
  if (!client || !canRecordHistory(local) || withoutLoginParameters(input) !== input)
    return Promise.resolve(local)
  const reply =
    kind === 'opdev'
      ? client.tryRequest<{ url: string | null }>('url.parse_opdev', { url: input })
      : client.tryRequest<{ url: string | null }>('url.normalize', { input })
  return reply.then((result) => (result?.url === local ? result.url : local))
}
