import { afterEach, expect, it, vi } from 'vitest'
import type { WebContents, BrowserWindow } from 'electron'
import { PageCapture } from '../src/main/page-capture'

const mocks = vi.hoisted(() => ({
  frame: vi.fn(),
  frontend: vi.fn(async (_script: string) => {}),
  send: vi.fn(),
  save: vi.fn(),
  current: vi.fn(() => true)
}))
vi.mock('electron', () => ({}))
vi.mock('../src/main/image-preview', () => ({ exportMedia: mocks.save }))
vi.mock('../src/main/guest', () => ({
  guestManager: {
    contents: {
      isLoadingMainFrame: () => false,
      capturePage: mocks.frame,
      devToolsWebContents: {
        getURL: () => 'devtools://devtools',
        isDestroyed: () => false,
        executeJavaScript: mocks.frontend
      }
    },
    queueCapture: (task: () => Promise<unknown>) => task(),
    isCurrentDocument: mocks.current
  }
}))
const host = { isDestroyed: () => false, send: mocks.send } as unknown as WebContents
const req = { mode: 'viewport' as const, id: 'first', documentId: 'one', guestId: 3 }
const frame = {
  isEmpty: () => false,
  getSize: () => ({ width: 3, height: 5 }),
  toPNG: () => Buffer.from('bytes')
}
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('ignores a foreign document and never starts capture or exposes an old handle', async () => {
  const capture = new PageCapture()
  mocks.current.mockReturnValueOnce(false)
  await expect(capture.page(host, req)).resolves.toEqual({ status: 'changed' })
  expect(mocks.frame).not.toHaveBeenCalled()
  expect(mocks.frontend).not.toHaveBeenCalled()
  await expect(capture.copy(req.id)).resolves.toBe(false)
})

it('rejects frames finishing after an identity change and restores DevTools highlighting', async () => {
  const capture = new PageCapture()
  mocks.frame.mockImplementationOnce(async () => {
    capture.expire()
    return frame
  })
  await expect(capture.page(host, req)).resolves.toEqual({ status: 'changed' })
  expect(mocks.send).toHaveBeenCalledWith('capture:expired', req.id)
  expect(mocks.frontend.mock.calls.map(([script]) => script.includes('.unmuteHighlight('))).toEqual(
    [false, true]
  )
  await expect(capture.copy(req.id)).resolves.toBe(false)
})

it('expires pending exports on identity change even when the same page remains open', async () => {
  const capture = new PageCapture()
  mocks.frame.mockResolvedValue(frame)
  await capture.page(host, req)
  await capture.page(host, { ...req, id: 'second' })
  capture.clear(req.id)
  await expect(capture.copy(req.id)).resolves.toBe(false)
  mocks.save.mockImplementationOnce(async (_w, _bytes, _type, current) => {
    expect(current()).toBe(true)
    capture.expire()
    return current() ? 'saved' : 'cancelled'
  })
  await expect(capture.save('second', {} as BrowserWindow, 'save')).resolves.toBe('cancelled')
  expect(mocks.save).toHaveBeenCalledTimes(1)
  await expect(capture.copy('second')).resolves.toBe(false)
})

it('waits for a cold inspector and a compositor frame without exporting a blank image', async () => {
  vi.useFakeTimers()
  const capture = new PageCapture()
  mocks.frontend.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 4000)))
  mocks.frame
    .mockRejectedValueOnce(Error('surface unavailable'))
    .mockResolvedValueOnce({ isEmpty: () => true })
    .mockResolvedValueOnce(frame)
  const result = capture.page(host, req)
  await vi.advanceTimersByTimeAsync(4501)
  await expect(result).resolves.toMatchObject({ status: 'ready' })
  expect(mocks.frame).toHaveBeenCalledTimes(3)
})

it('bounds stalled captures and restores the inspector before another request', async () => {
  vi.useFakeTimers()
  const capture = new PageCapture()
  mocks.frame.mockImplementationOnce(() => new Promise(() => {}))
  const pending = capture.page(host, req)
  await vi.advanceTimersByTimeAsync(16000)
  await expect(pending).resolves.toEqual({ status: 'failed' })
  expect(mocks.frontend).toHaveBeenLastCalledWith(expect.stringContaining('.unmuteHighlight('))
  mocks.frame.mockResolvedValueOnce(frame)
  await expect(capture.page(host, { ...req, id: 'next' })).resolves.toMatchObject({
    status: 'ready'
  })
})

it.each(['frame', 'plan'])('releases a cancelled %s before its late response', async (stage) => {
  vi.useFakeTimers()
  let resume!: (v: unknown) => void
  const pending = new Promise((resolve) => {
    resume = resolve
  })
  const request = vi.fn().mockReturnValue(pending)
  const capture = new PageCapture({ request })
  mocks.frame.mockResolvedValueOnce(stage === 'frame' ? pending : frame)
  const result = capture.page(host, req)
  await vi.advanceTimersByTimeAsync(0)
  expect(mocks.frame).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledTimes(stage === 'plan' ? 1 : 0)
  capture.clear('unrelated')
  expect(mocks.frontend).toHaveBeenCalledTimes(1)
  capture.clear(req.id)
  await vi.advanceTimersByTimeAsync(0)
  expect(mocks.frontend).toHaveBeenLastCalledWith(expect.stringContaining('.unmuteHighlight('))
  expect(await result).toEqual({ status: 'changed' })
  expect(vi.getTimerCount()).toBe(0)
  resume(frame)
  await vi.advanceTimersByTimeAsync(0)
  expect(await capture.copy(req.id)).toBe(false)
  expect(mocks.frame).toHaveBeenCalledTimes(1)
})
