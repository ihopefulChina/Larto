/**
 * Serial CDP work with latest-wins skipping. A newer enqueue makes any still-queued
 * predecessor a no-op so out-of-order `Emulation.*` replies cannot restore stale metrics.
 */
export function createLatestWinsQueue(): {
  enqueue: <T>(work: (isLatest: () => boolean) => Promise<T>) => Promise<T | undefined>
  ordered: <T>(work: () => Promise<T>) => Promise<T>
} {
  let tail: Promise<void> = Promise.resolve()
  let ticket = 0
  // Session changes must follow pending writes without superseding them, and
  // must run even if a device switch arrives while the session is queued.
  function ordered<T>(work: () => Promise<T>): Promise<T> {
    const run = tail.then(work)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
  return {
    ordered,
    enqueue<T>(work: (isLatest: () => boolean) => Promise<T>): Promise<T | undefined> {
      const mine = ++ticket
      const isLatest = () => mine === ticket
      return ordered(async () => (isLatest() ? work(isLatest) : undefined))
    }
  }
}
