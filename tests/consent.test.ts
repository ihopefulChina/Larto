import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const windowMock = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const win = {
    once(event: string, listener: (...args: unknown[]) => void) {
      handlers.set(event, listener)
      return win
    },
    off(event: string) {
      handlers.delete(event)
      return win
    }
  }
  return {
    handlers,
    win,
    sendToRenderer: vi.fn(),
    getMainWindow: vi.fn(() => win)
  }
})

vi.mock('../src/main/window', () => ({
  getMainWindow: () => windowMock.getMainWindow(),
  sendToRenderer: windowMock.sendToRenderer
}))
vi.mock('../src/main/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))

const { ConsentBroker, CONSENT_TIMEOUT_MS } = await import('../src/main/consent')

beforeEach(() => {
  windowMock.sendToRenderer.mockClear()
  windowMock.getMainWindow.mockImplementation(() => windowMock.win)
  windowMock.handlers.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

const info = {
  appName: 'App',
  appIconUrl: '',
  suiteIconUrl: '',
  userName: 'User',
  tenantIconUrl: '',
  scopes: []
}

function latest() {
  return windowMock.sendToRenderer.mock.calls
    .filter(([name]) => name === 'jsapi:consent')
    .at(-1)?.[1] as { id: string; expiresAt: number }
}

describe('ConsentBroker', () => {
  it('orders requests before network replies and keeps other auth operations current', async () => {
    const broker = new ConsentBroker()
    const revision = broker.revision
    const first = broker.beginAccess()
    const second = broker.beginAccess()
    const pending = broker.ask(info, second, 'https://example.test')
    expect(first()).toBe(false)
    expect(await broker.ask(info, first)).toBe('superseded')
    expect(windowMock.sendToRenderer).toHaveBeenCalledTimes(1)
    expect(latest()).toMatchObject({ origin: 'https://example.test' })
    broker.decide(latest().id, true)
    expect(await pending).toBe('accepted')
    expect(second()).toBe(true)
    const third = broker.beginAccess()
    expect(second()).toBe(false)
    expect(broker.revision).toBe(revision)
    broker.cancelAll()
    expect(third()).toBe(false)
    expect(await broker.ask(info, third)).toBe('superseded')
    expect(broker.hasPending).toBe(false)
  })

  it('supersedes the prompt immediately, even while the next request is still waiting', async () => {
    const broker = new ConsentBroker()
    const pending = broker.ask(info)
    const old = latest()
    const next = broker.beginAccess()
    expect(await pending).toBe('superseded')
    const current = broker.ask(info, next)
    broker.decide(old.id, true)
    expect(broker.hasPending).toBe(true)
    broker.decide(latest().id, 'false' as unknown as boolean)
    expect(await current).toBe('refused')
  })

  it.each(['timer', 'wake'])('refuses late acceptance after timeout (%s)', async (mode) => {
    vi.useFakeTimers()
    const broker = new ConsentBroker()
    const pending = broker.ask(info)
    const { id, expiresAt } = latest()
    expect(expiresAt - Date.now()).toBe(CONSENT_TIMEOUT_MS)
    if (mode === 'timer') vi.advanceTimersByTime(CONSENT_TIMEOUT_MS)
    else vi.setSystemTime(expiresAt)
    broker.decide(id, true)
    expect(await pending).toBe('timeout')
    expect(windowMock.sendToRenderer).toHaveBeenLastCalledWith('jsapi:consentClosed', {
      id,
      reason: 'timeout'
    })
    expect(windowMock.handlers.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('settles immediately when the window closes or cannot receive the prompt', async () => {
    vi.useFakeTimers()
    const broker = new ConsentBroker()
    const pending = broker.ask(info)
    windowMock.handlers.get('closed')?.()
    expect(await pending).toBe('closed')
    const unavailable = () => {
      throw new Error('window closed')
    }
    windowMock.sendToRenderer
      .mockImplementationOnce(unavailable)
      .mockImplementationOnce(unavailable)
    expect(await broker.ask(info)).toBe('closed')
    expect(broker.hasPending).toBe(false)
    expect(windowMock.handlers.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('notifies the renderer when a newer prompt supersedes an open one', async () => {
    const broker = new ConsentBroker()
    const first = broker.ask({
      appName: 'A',
      appIconUrl: '',
      suiteIconUrl: '',
      userName: 'u',
      tenantIconUrl: '',
      scopes: []
    })
    const firstId = (windowMock.sendToRenderer.mock.calls[0]?.[1] as { id: string }).id

    const second = broker.ask({
      appName: 'B',
      appIconUrl: '',
      suiteIconUrl: '',
      userName: 'u',
      tenantIconUrl: '',
      scopes: []
    })
    expect(await first).toBe('superseded')
    expect(windowMock.sendToRenderer).toHaveBeenCalledWith('jsapi:consentClosed', {
      id: firstId,
      reason: 'superseded'
    })

    const secondPrompt = windowMock.sendToRenderer.mock.calls
      .filter((call) => call[0] === 'jsapi:consent')
      .at(-1)?.[1] as { id: string }
    broker.decide(secondPrompt.id, true)
    expect(await second).toBe('accepted')
  })

  it('cancels every pending prompt when the guest document changes', async () => {
    const broker = new ConsentBroker()
    const pending = broker.ask({
      appName: 'A',
      appIconUrl: '',
      suiteIconUrl: '',
      userName: 'u',
      tenantIconUrl: '',
      scopes: []
    })
    const id = (windowMock.sendToRenderer.mock.calls[0]?.[1] as { id: string }).id
    const before = broker.revision
    broker.cancelAll()
    expect(broker.revision).toBeGreaterThan(before)
    expect(await pending).toBe('cancelled')
    expect(windowMock.sendToRenderer).toHaveBeenCalledWith('jsapi:consentClosed', {
      id,
      reason: 'cancelled'
    })
  })
})
