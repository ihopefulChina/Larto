import { afterEach, expect, it, vi } from 'vitest'
import { InitialNavigation } from '../src/main/initial-navigation'

afterEach(() => {
  vi.useRealTimers()
})

it('dispatches immediately without a device change or while another request is loading', async () => {
  const gate = new InitialNavigation()
  const first = Promise.withResolvers<number>()
  const open = vi.fn(() => first.promise)
  const blocked = gate.run(open)
  expect(open).toHaveBeenCalledOnce()
  await expect(gate.run(() => 'next')).resolves.toBe('next')
  first.resolve(1)
  await expect(blocked).resolves.toBe(1)
})

it('opens only the most recent address after the final device is ready', async () => {
  const gate = new InitialNavigation()
  const open = vi.fn(() => 'done')
  gate.begin('shell-1', 5000)
  const old = gate.run(open)
  gate.begin('mcp-1', 5000)
  const latest = gate.run(open)
  gate.end('shell-1', false)
  await Promise.resolve()
  expect(open).not.toHaveBeenCalled()
  gate.end('mcp-1', true)
  await expect(old).rejects.toMatchObject({ code: 'ERR_ABORTED' })
  await expect(latest).resolves.toBe('done')
  expect(open).toHaveBeenCalledOnce()
})

it('cancels only the specified request while keeping later requests behind the device change', async () => {
  const gate = new InitialNavigation()
  const waiting = vi.fn()
  const open = vi.fn()
  gate.begin('device', 5000)
  const first = expect(gate.run(open, waiting)).rejects.toMatchObject({ code: 'ERR_ABORTED' })
  gate.stop(1)
  await first
  expect(waiting.mock.calls).toEqual([
    [1, true],
    [1, false]
  ])
  const second = expect(gate.run(open, waiting)).rejects.toMatchObject({ code: 'ERR_ABORTED' })
  const stale = waiting.mock.lastCall![0]
  const latest = gate.run(open, waiting)
  const current = waiting.mock.lastCall![0]
  expect(current).toBeGreaterThan(stale)
  await second
  gate.stop(stale)
  expect(open).not.toHaveBeenCalled()
  gate.end('device', true)
  await latest
  expect(waiting).toHaveBeenLastCalledWith(current, false)
  expect(open).toHaveBeenCalledOnce()
})

it('rechecks the barrier when a new selection starts in the same turn as an acknowledgement', async () => {
  const gate = new InitialNavigation()
  const open = vi.fn()
  gate.begin('one', 5000)
  const task = gate.run(open)
  gate.end('one', true)
  gate.begin('two', 5000)
  await Promise.resolve()
  expect(open).not.toHaveBeenCalled()
  gate.end('two', true)
  await task
  expect(open).toHaveBeenCalledOnce()
})

it.each(['timeout', 'detached', 'failed'])('discards a waiting request on %s', async (why) => {
  vi.useFakeTimers()
  const gate = new InitialNavigation()
  const open = vi.fn()
  gate.begin('device', 4000)
  const aborted = expect(gate.run(open)).rejects.toMatchObject({ code: 'ERR_ABORTED' })
  if (why === 'timeout') await vi.advanceTimersByTimeAsync(4000)
  else if (why === 'detached') gate.cancel()
  else gate.end('device', false)
  await aborted
  gate.end('device', true)
  expect(open).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  await gate.run(open)
  expect(open).toHaveBeenCalledOnce()
})
