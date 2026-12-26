import { isDeepStrictEqual } from 'node:util'
import type { WebContents } from 'electron'
import type { PageBreakdown, PageMarks, PageTiming } from '@shared/network'
import type { RustSidecarClient } from './rust-sidecar'
import { isPrivateDiagnosticHost } from './network-log'

// Run only in a separate Chromium world. No callbacks in the page, URL,
// resource list, document content, wall clock or injected bridge required.
const readMarks = `(() => {
  const nav = performance.getEntriesByType('navigation')[0]
  if (!nav || !nav.loadEventEnd || nav.activationStart > 0) return null
  const fcp = performance.getEntriesByType('paint').find(p => p.name === 'first-contentful-paint')
  return {
    request: Math.round(nav.requestStart),
    response: Math.round(nav.responseStart),
    received: Math.round(nav.responseEnd),
    dom: Math.round(nav.domContentLoadedEventEnd),
    load: Math.round(nav.loadEventEnd),
    paint: fcp ? Math.round(fcp.startTime) : null
  }
})()`

type Client = Pick<RustSidecarClient, 'tryRequest'>

export async function analyzeTiming(
  raw: PageMarks | null,
  client?: Client
): Promise<PageTiming | null> {
  if (!raw) return null
  const { request, response, received, dom, load, paint } = raw
  if (paint !== null && (!Number.isSafeInteger(paint) || paint < response)) return null
  const marks = { request, response, received, dom, load, paint }
  const intervalsMs: number[] = []
  let last = 0
  let longest: number | null = null
  for (const end of [request, response, received, dom, load]) {
    if (!Number.isSafeInteger(end) || end < last) return null
    const elapsed = end - last
    if (elapsed > (longest === null ? 0 : intervalsMs[longest]!)) longest = intervalsMs.length
    intervalsMs.push(elapsed)
    last = end
  }
  const local: PageBreakdown = {
    intervalsMs,
    longest,
    toPaintMs: paint === null ? null : paint - response
  }
  const result = await client?.tryRequest<PageBreakdown>('network.timing', marks)
  if (result && isDeepStrictEqual(result, local)) return { ...result, marks, source: 'Rust' }
  return { ...local, marks, source: 'TypeScript' }
}

export async function pageTiming(
  guest: Pick<WebContents, 'isLoadingMainFrame' | 'executeJavaScriptInIsolatedWorld' | 'getURL'>,
  current: () => boolean,
  client?: Client
): Promise<PageTiming | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const valid = () => current() && !guest.isLoadingMainFrame()
    if (!valid()) return null
    const url = URL.parse(guest.getURL())
    if (!url || !['http:', 'https:'].includes(url.protocol) || isPrivateDiagnosticHost(url))
      return null
    // Never block the panel indefinitely while paused at a breakpoint.
    const raw = await Promise.race([
      guest.executeJavaScriptInIsolatedWorld(1001, [{ code: readMarks }]),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 1500)
      })
    ])
    if (!raw || !valid()) return null
    const result = await analyzeTiming(raw, client)
    return valid() ? result : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
