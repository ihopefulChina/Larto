import { beforeEach, describe, expect, it, vi } from 'vitest'

const updater = vi.hoisted(() => {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>()
  const checkForUpdates = vi.fn<() => Promise<unknown>>()
  const autoUpdater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    logger: null as unknown,
    updateConfigPath: '',
    forceDevUpdateConfig: false,
    checkForUpdates,
    downloadUpdate: vi.fn(),
    quitAndInstall: vi.fn(),
    on(event: string, listener: (...args: unknown[]) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return autoUpdater
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args)
    }
  }
  return { autoUpdater, checkForUpdates, downloadUpdate: autoUpdater.downloadUpdate, listeners }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '1.0.0',
    getPath: () => '/tmp'
  }
}))
vi.mock('electron-updater', () => ({ default: { autoUpdater: updater.autoUpdater } }))

const { UpdaterService, hasDeveloperIdSignature, macBundlePath, resolveUpdateCapability } =
  await import('../src/main/updater')
const updatableRuntime = {
  platform: 'darwin' as const,
  isPackaged: true,
  macDeveloperIdSigned: true
}

beforeEach(() => {
  updater.listeners.clear()
  updater.checkForUpdates.mockReset()
  updater.downloadUpdate.mockReset()
  updater.autoUpdater.allowPrerelease = true
})

it('settles a manual check when the Linux updater is inactive', async () => {
  updater.checkForUpdates.mockResolvedValueOnce(null)
  const service = new UpdaterService({ get: () => ({}) } as never, {
    platform: 'linux',
    isPackaged: true
  })
  expect(await service.check()).toMatchObject({ status: 'unsupported', reason: 'linuxPackage' })
})

describe('UpdaterService.check', () => {
  it('enables only package formats that can update in place', () => {
    expect(resolveUpdateCapability({ platform: 'darwin', isPackaged: true })).toEqual({
      enabled: false,
      unsupportedReason: 'macUnsigned'
    })
    expect(
      resolveUpdateCapability({
        platform: 'darwin',
        isPackaged: true,
        macDeveloperIdSigned: true
      }).enabled
    ).toBe(true)
    expect(resolveUpdateCapability({ platform: 'win32', isPackaged: true }).enabled).toBe(true)
    expect(
      resolveUpdateCapability({
        platform: 'win32',
        isPackaged: true,
        portableExecutable: 'Larto.exe'
      })
    ).toEqual({ enabled: false, unsupportedReason: 'windowsPortable' })
    expect(
      resolveUpdateCapability({
        platform: 'linux',
        isPackaged: true,
        appImage: '/tmp/Larto.AppImage'
      }).enabled
    ).toBe(true)
    expect(resolveUpdateCapability({ platform: 'linux', isPackaged: true })).toMatchObject({
      enabled: false,
      unsupportedReason: 'linuxPackage'
    })
    expect(resolveUpdateCapability({ platform: 'linux', isPackaged: false }).enabled).toBe(false)
    expect(
      resolveUpdateCapability({
        platform: 'linux',
        isPackaged: false,
        testFeed: 'http://127.0.0.1:1234/'
      }).enabled
    ).toBe(true)
    expect(
      resolveUpdateCapability({
        platform: 'linux',
        isPackaged: true,
        testFeed: 'http://127.0.0.1:1234/'
      }).enabled
    ).toBe(false)
  })

  it('reads a Developer ID authority and the outer app bundle', () => {
    expect(
      hasDeveloperIdSignature(
        'Authority=Developer ID Application: Example (TEAMID)\nAuthority=Apple Root CA\n'
      )
    ).toBe(true)
    expect(hasDeveloperIdSignature('Signature=adhoc\nTeamIdentifier=not set\n')).toBe(false)
    expect(macBundlePath('/Applications/Larto.app/Contents/MacOS/Larto')).toBe(
      '/Applications/Larto.app'
    )
    expect(
      macBundlePath(
        '/Applications/Larto.app/Contents/Frameworks/Larto Helper.app/Contents/MacOS/Larto Helper'
      )
    ).toBe('/Applications/Larto.app/Contents/Frameworks/Larto Helper.app')
    expect(macBundlePath('/usr/local/bin/node')).toBeNull()
  })

  it('answers unsupported without the network for a silent check on an ad-hoc macOS package', async () => {
    const settings = { get: () => ({ skippedUpdateVersion: null }), patch: vi.fn() }
    const service = new UpdaterService(settings as never, {
      platform: 'darwin',
      isPackaged: true,
      macDeveloperIdSigned: false
    })
    const state = await service.check({ manual: false })
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
    expect(state).toMatchObject({
      status: 'unsupported',
      currentVersion: '1.0.0',
      reason: 'macUnsigned'
    })
  })

  it('compares versions for a manual check on an ad-hoc macOS package', async () => {
    const settings = { get: () => ({ skippedUpdateVersion: null }), patch: vi.fn() }
    const service = new UpdaterService(settings as never, {
      platform: 'darwin',
      isPackaged: true,
      macDeveloperIdSigned: false
    })

    // Up to date: the manual check still reports "already the latest".
    updater.checkForUpdates.mockResolvedValueOnce(null)
    const current = service.check()
    updater.autoUpdater.emit('update-not-available')
    await current
    expect(service.getState()).toMatchObject({ status: 'notAvailable', currentVersion: '1.0.0' })

    // Newer version: reported as available, but flagged so the dialog sends the user to the
    // releases page instead of the in-app download.
    updater.checkForUpdates.mockResolvedValueOnce(null)
    const newer = service.check()
    updater.autoUpdater.emit('update-available', {
      version: '2.0.0',
      releaseDate: '2026-10-13',
      releaseNotes: 'notes'
    })
    await newer
    expect(service.getState()).toEqual({
      status: 'available',
      manualInstall: 'macUnsigned',
      info: { version: '2.0.0', releaseDate: '2026-10-13', releaseNotes: 'notes' }
    })

    // Download and install are main-side guarded no-ops for unsupported installs.
    await service.download()
    expect(updater.downloadUpdate).not.toHaveBeenCalled()
    expect(service.getState().status).toBe('available')
    service.install()
    expect(updater.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('compares versions for a manual check on a non-AppImage Linux package too', async () => {
    const settings = { get: () => ({ skippedUpdateVersion: null }), patch: vi.fn() }
    const service = new UpdaterService(settings as never, {
      platform: 'linux',
      isPackaged: true
    })
    updater.checkForUpdates.mockResolvedValueOnce(null)
    const check = service.check()
    updater.autoUpdater.emit('update-available', {
      version: '2.0.0',
      releaseDate: '2026-10-13',
      releaseNotes: 'notes'
    })
    await check
    expect(service.getState()).toMatchObject({
      status: 'available',
      manualInstall: 'linuxPackage'
    })
  })

  it('preserves electron-updater prerelease channel selection', () => {
    const settings = { get: () => ({ skippedUpdateVersion: null }), patch: vi.fn() }
    new UpdaterService(settings as never)
    expect(updater.autoUpdater.allowPrerelease).toBe(true)
  })

  it('shares one in-flight check and lets a manual caller override silent semantics', async () => {
    let finish!: () => void
    updater.checkForUpdates.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(null)))
    )
    const settings = {
      get: () => ({ skippedUpdateVersion: '2.0.0' }),
      patch: vi.fn()
    }
    const service = new UpdaterService(settings as never, updatableRuntime)

    const manual = service.check({ manual: true })
    const silentJoiner = service.check({ manual: false })
    expect(silentJoiner).toBe(manual)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)

    updater.autoUpdater.emit('update-available', {
      version: '2.0.0',
      releaseDate: '2026-09-04',
      releaseNotes: 'notes'
    })
    expect(service.getState().status).toBe('available')
    finish()
    await manual
    service.skip()
    expect(service.getState().status).toBe('notAvailable')

    updater.checkForUpdates.mockResolvedValueOnce(null)
    const silent = service.check({ manual: false })
    updater.autoUpdater.emit('update-available', {
      version: '2.0.0',
      releaseDate: '2026-09-04',
      releaseNotes: 'notes'
    })
    expect(service.getState().status).toBe('notAvailable')
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    await silent

    let finishJoined!: () => void
    updater.checkForUpdates.mockImplementationOnce(
      () => new Promise((resolve) => (finishJoined = () => resolve(null)))
    )
    const silentFirst = service.check({ manual: false })
    const manualJoiner = service.check({ manual: true })
    expect(manualJoiner).toBe(silentFirst)
    updater.autoUpdater.emit('update-available', {
      version: '2.0.0',
      releaseDate: '2026-09-04',
      releaseNotes: 'notes'
    })
    expect(service.getState().status).toBe('available')
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3)
    finishJoined()
    await silentFirst
  })

  it('locks the state while downloading and does not let checks or skip overwrite it', async () => {
    let finishDownload!: () => void
    updater.downloadUpdate.mockImplementationOnce(
      () => new Promise((resolve) => (finishDownload = () => resolve(undefined)))
    )
    const settings = {
      get: () => ({ skippedUpdateVersion: null }),
      patch: vi.fn()
    }
    const service = new UpdaterService(settings as never, updatableRuntime)
    updater.autoUpdater.emit('update-available', {
      version: '2.0.0',
      releaseDate: '2026-09-04',
      releaseNotes: 'notes'
    })

    const download = service.download()
    expect(service.getState()).toMatchObject({ status: 'downloading', percent: 0 })
    await service.check({ manual: true })
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
    service.skip()
    expect(service.getState().status).toBe('downloading')
    expect(settings.patch).not.toHaveBeenCalled()

    updater.autoUpdater.emit('update-downloaded', {
      version: '2.0.0',
      releaseDate: '2026-09-04',
      releaseNotes: 'notes'
    })
    finishDownload()
    await download
    expect(service.getState().status).toBe('downloaded')
    await service.check({ manual: true })
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
  })
})
