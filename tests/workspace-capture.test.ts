import { expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import { captureWorkspace, inspectorPainted } from '../src/main/workspace-capture'
import { storageAccess } from '../src/main/web-storage'

const { panel } = vi.hoisted(() => ({ panel: vi.fn() }))
vi.mock('../src/main/devtools-dock', () => ({ devToolsDock: { workspacePanel: panel } }))
vi.mock('electron', () => ({
  nativeImage: { createFromBitmap: (pixels: Buffer) => ({ toBitmap: () => pixels }) }
}))

function setup() {
  const surface = (width: number, height: number, byte: number) => ({
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    toBitmap: () => Buffer.alloc(width * height * 4, byte)
  })
  const shell = surface(6, 4, 1)
  const overlay = surface(3, 2, 2)
  const host = {
    getContentSize: () => [6, 4],
    isDestroyed: () => false,
    webContents: { capturePage: vi.fn().mockResolvedValue(shell) }
  }
  const dock = {
    bounds: { x: 2, y: 1, width: 3, height: 2 },
    contents: { capturePage: vi.fn().mockResolvedValue(overlay) }
  }
  panel.mockReturnValue(dock)
  return { win: host as unknown as BrowserWindow, host, dock, overlay, shell }
}

it('preserves shell rows and respects the returned horizontal and vertical offsets', async () => {
  const { win, dock, shell } = setup()
  const frame = await captureWorkspace(win)
  expect(frame?.dock).toEqual({ source: 'TypeScript', rect: dock.bounds })
  const buffer = frame!.image.toBitmap()
  expect([...buffer].filter((_, i) => i % 4 === 0).join('')).toBe(
    '111111' + '112221' + '112221' + '111111'
  )
  panel.mockReturnValue(null)
  expect(await captureWorkspace(win)).toEqual({ image: shell })
  expect(dock.contents.capturePage).toHaveBeenCalledTimes(1)
})

it.each(['replace', 'hide', 'resize', 'move'])('rejects a late panel after %s', async (change) => {
  const { win, host, dock } = setup()
  const request = vi.fn(async () => {
    if (change === 'replace') panel.mockReturnValue({ ...dock, contents: {} })
    if (change === 'hide') panel.mockReturnValue(null)
    if (change === 'resize') host.getContentSize = () => [7, 4]
    if (change === 'move') panel.mockReturnValue({ ...dock, bounds: { ...dock.bounds, x: 1 } })
    return dock.bounds
  })
  expect(await captureWorkspace(win, { request })).toBeNull()
  expect(request).toHaveBeenCalledOnce()
})

it('discards the composite if a storage inspection started during geometry planning', async () => {
  const { win, host, dock } = setup()
  const target = {
    guest: { mainFrame: { send: vi.fn() } } as unknown as WebContents,
    origin: 'https://example.org',
    documentId: 'one',
    owner: 'inspector'
  }
  const request = vi.fn(async () => {
    void storageAccess.request(target, { op: 'list' }, () => true)
    return dock.bounds
  })
  try {
    expect(await captureWorkspace(win, { request })).toBeNull()
    expect(request).toHaveBeenCalledOnce()
    expect(await captureWorkspace(win)).toBeNull()
    expect(host.webContents.capturePage).toHaveBeenCalledTimes(1)
  } finally {
    storageAccess.release(target.owner)
  }
})
it('rejects a blank inspector even if the rest of the screenshot is populated', () => {
  const dock = { rect: { x: 450, y: 60, width: 480, height: 640 }, source: 'Rust' as const }
  const buf = Buffer.alloc(480 * 64 * 4, 255)
  const crop = vi.fn(() => ({ toBitmap: () => buf }))
  const image = { crop } as unknown as Electron.NativeImage
  expect(inspectorPainted({ image, dock })).toBe(false)
  expect(crop).toHaveBeenCalledWith({ ...dock.rect, height: 64 })
  buf[1] = 0
  buf[3] = 0
  expect(inspectorPainted({ image, dock })).toBe(false)
  buf[3] = 255
  expect(inspectorPainted({ image, dock })).toBe(false)
  for (let i = 1; i < buf.length; i += 36) buf[i] = 12
  expect(inspectorPainted({ image, dock })).toBe(true)
})
