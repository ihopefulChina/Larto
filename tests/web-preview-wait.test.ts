import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { WebPreview } from '../src/main/web-preview'

const state = vi.hoisted(() => ({
  consent: vi.fn(),
  setProxy: vi.fn(),
  closeConnections: vi.fn(),
  createWindow: vi.fn()
}))
vi.mock('electron', () => ({
  BrowserWindow: state.createWindow,
  screen: { getDisplayMatching: () => ({ workArea: { width: 1280, height: 900 } }) },
  dialog: { showMessageBox: state.consent },
  session: {
    fromPartition: () => ({
      setProxy: state.setProxy,
      closeAllConnections: state.closeConnections,
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      setDisplayMediaRequestHandler: vi.fn(),
      on: vi.fn()
    })
  }
}))
vi.mock('../src/main/guest', () => ({
  guestManager: {
    contents: {
      id: 1,
      getURL: () => 'https://example.test/',
      isDestroyed: () => false,
      isLoadingMainFrame: () => false
    },
    currentDevice: { platform: 'ios' },
    currentViewport: { width: 390, height: 844 },
    isCurrentDocument: () => true
  }
}))
const parent = {
  getBounds: () => ({ width: 1024, height: 768 }),
  isDestroyed: () => false
} as BrowserWindow
const open = (preview: WebPreview) =>
  preview.open(
    parent,
    {
      method: 'openSchema',
      params: { schema: 'https://example.test/?private' },
      url: 'https://example.test/',
      documentId: 'current'
    },
    'zh-CN',
    { mode: 'none', url: '', bypass: '' }
  )

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('does not charge the native confirmation against the preview deadline or wait for a stale answer', async () => {
  vi.useFakeTimers()
  const preview = new WebPreview()
  let answer!: () => void
  state.consent.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = () => resolve({ response: 1 })
    })
  )
  const first = open(preview)
  await vi.advanceTimersByTimeAsync(20000)
  expect(state.consent).toHaveBeenCalledOnce()
  expect((await open(preview)).previewIssue).toBe('busy')
  preview.close()
  await expect(first).resolves.toMatchObject({ ok: false, data: { errorCode: 1002 } })
  answer()
  await vi.advanceTimersByTimeAsync(1)
  expect(state.setProxy).not.toHaveBeenCalled()
})

it.each(['setProxy', 'closeConnections'] as const)(
  'retires a stalled %s without starting a late navigation or resetting a retry',
  async (stage) => {
    vi.useFakeTimers()
    const preview = new WebPreview()
    state.consent.mockResolvedValue({ response: 1 })
    let release!: () => void
    state[stage].mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve
      })
    )
    const first = open(preview)
    await vi.advanceTimersByTimeAsync(14999)
    expect(state[stage]).toHaveBeenCalledOnce()
    expect((await open(preview)).previewIssue).toBe('busy')
    await vi.advanceTimersByTimeAsync(1)
    const result = await first
    expect(result).toMatchObject({
      ok: false,
      previewIssue: 'proxyTimeout',
      data: { errorCode: 1014 }
    })
    expect(result.data).not.toHaveProperty('previewIssue')
    expect(JSON.stringify(result)).not.toContain('private')
    state.consent.mockReturnValueOnce(new Promise(() => {}))
    const active = open(preview)
    release()
    await vi.advanceTimersByTimeAsync(5)
    expect(state.consent).toHaveBeenCalledTimes(2)
    expect(state.createWindow).not.toHaveBeenCalled()
    expect((await open(preview)).previewIssue).toBe('busy')
    preview.close()
    await expect(active).resolves.toMatchObject({ data: { errorCode: 1002 } })
    expect(vi.getTimerCount()).toBe(0)
  }
)
