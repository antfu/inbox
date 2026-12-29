import type { UpdateState } from '../shared/types'
import type { AutoUpdaterLike } from './updater'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpdateService } from './updater'

class FakeAutoUpdater extends EventEmitter implements AutoUpdaterLike {
  autoDownload = true
  autoInstallOnAppQuit = false
  setFeedURL = vi.fn()
  checkForUpdates = vi.fn()
  downloadUpdate = vi.fn()
  quitAndInstall = vi.fn()
}

function makeJsonResponse(
  body: unknown,
  options: { status?: number, etag?: string } = {},
): Response {
  const headers = new Headers()
  if (options.etag)
    headers.set('etag', options.etag)
  if (options.status === 304)
    return new Response(null, { status: 304, headers })

  headers.set('content-type', 'application/json')
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers,
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('updateService', () => {
  it.each(['darwin', 'win32', 'linux'] as const)('runs the packaged update lifecycle on %s', async (platform) => {
    const fakeUpdater = new FakeAutoUpdater()
    fakeUpdater.checkForUpdates.mockResolvedValue({
      updateInfo: {
        version: '0.2.0',
        releaseNotes: 'Bug fixes and polish',
      },
    })
    fakeUpdater.downloadUpdate.mockImplementation(async () => {
      fakeUpdater.emit('download-progress', { percent: 42.4, transferred: 4200, total: 10000 })
      fakeUpdater.emit('update-downloaded', { version: '0.2.0', releaseNotes: 'Bug fixes and polish' })
      return ['/tmp/Inbox-0.2.0.zip']
    })

    const states: UpdateState[] = []
    const service = new UpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform,
      arch: 'arm64',
      loadAutoUpdater: async () => fakeUpdater,
      onStateChange: state => states.push(state),
    })

    expect(service.getState().status).toBe('idle')

    const available = await service.checkForUpdates({ manual: true })
    expect(fakeUpdater.autoDownload).toBe(false)
    expect(fakeUpdater.autoInstallOnAppQuit).toBe(true)
    expect(fakeUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: 'github',
      owner: 'antfu',
      repo: 'inbox',
    })
    expect(available).toMatchObject({
      status: 'available',
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      releaseUrl: 'https://github.com/antfu/inbox/releases/tag/v0.2.0',
      releaseNotes: 'Bug fixes and polish',
      canAutoInstall: true,
    })

    const downloaded = await service.downloadUpdate()
    expect(downloaded).toMatchObject({
      status: 'downloaded',
      latestVersion: '0.2.0',
      canAutoInstall: true,
    })

    expect(states.map(s => s.status)).toEqual([
      'checking',
      'available',
      'downloading',
      'downloading',
      'downloaded',
    ])
    expect(states[3].progress).toEqual({
      percent: 42,
      transferred: 4200,
      total: 10000,
    })

    service.installUpdate()
    expect(fakeUpdater.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('reports up-to-date when packaged autoUpdater returns current or older version', async () => {
    const fakeUpdater = new FakeAutoUpdater()
    fakeUpdater.checkForUpdates.mockResolvedValue({
      updateInfo: { version: '0.1.0' },
    })

    const service = new UpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      loadAutoUpdater: async () => fakeUpdater,
    })

    const state = await service.checkForUpdates({ manual: true })
    expect(state.status).toBe('up-to-date')
    expect(state.latestVersion).toBe('0.1.0')
    expect(state.canAutoInstall).toBe(false)
  })

  it('falls back to GitHub Releases API in dev builds and caches ETag for 304 responses', async () => {
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(makeJsonResponse({
        tag_name: 'v0.3.0',
        html_url: 'https://github.com/antfu/inbox/releases/tag/v0.3.0',
        body: 'Release 0.3.0 notes',
        assets: [
          {
            name: 'Inbox-0.3.0-x64.dmg',
            browser_download_url: 'https://github.com/antfu/inbox/releases/download/v0.3.0/Inbox-0.3.0-x64.dmg',
          },
          {
            name: 'Inbox-0.3.0-arm64.dmg',
            browser_download_url: 'https://github.com/antfu/inbox/releases/download/v0.3.0/Inbox-0.3.0-arm64.dmg',
          },
        ],
      }, { etag: '"v0.3.0-etag"' }))
      .mockResolvedValueOnce(makeJsonResponse(null, { status: 304 }))

    const service = new UpdateService({
      currentVersion: '0.1.0',
      isPackaged: false,
      platform: 'darwin',
      arch: 'arm64',
      fetchFn,
    })

    const first = await service.checkForUpdates({ manual: true })
    expect(first).toMatchObject({
      status: 'available',
      latestVersion: '0.3.0',
      releaseUrl: 'https://github.com/antfu/inbox/releases/tag/v0.3.0',
      releaseNotes: 'Release 0.3.0 notes',
      downloadUrl: 'https://github.com/antfu/inbox/releases/download/v0.3.0/Inbox-0.3.0-arm64.dmg',
      canAutoInstall: false,
    })

    const second = await service.checkForUpdates({ manual: true })
    expect(second).toMatchObject({
      status: 'available',
      latestVersion: '0.3.0',
      downloadUrl: 'https://github.com/antfu/inbox/releases/download/v0.3.0/Inbox-0.3.0-arm64.dmg',
      canAutoInstall: false,
    })

    const secondCallInit = fetchFn.mock.calls[1]?.[1]
    expect(secondCallInit?.headers).toMatchObject({
      'Accept': 'application/vnd.github+json',
      'If-None-Match': '"v0.3.0-etag"',
    })
  })

  it('falls back to GitHub Releases when packaged autoUpdater check or download hits unsigned macOS error', async () => {
    const fakeUpdater = new FakeAutoUpdater()
    fakeUpdater.checkForUpdates.mockRejectedValueOnce(new Error('Could not get code signature for running application'))

    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => makeJsonResponse({
      tag_name: 'v0.2.0',
      html_url: 'https://github.com/antfu/inbox/releases/tag/v0.2.0',
      assets: [
        {
          name: 'Inbox-0.2.0-arm64.dmg',
          browser_download_url: 'https://github.com/antfu/inbox/releases/download/v0.2.0/Inbox-0.2.0-arm64.dmg',
        },
      ],
    }))

    const service = new UpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform: 'darwin',
      arch: 'arm64',
      fetchFn,
      loadAutoUpdater: async () => fakeUpdater,
    })

    const fallbackCheck = await service.checkForUpdates({ manual: true })
    expect(fallbackCheck).toMatchObject({
      status: 'available',
      latestVersion: '0.2.0',
      downloadUrl: 'https://github.com/antfu/inbox/releases/download/v0.2.0/Inbox-0.2.0-arm64.dmg',
      canAutoInstall: false,
    })

    // Also test unsigned error occurring during downloadUpdate
    fakeUpdater.checkForUpdates.mockResolvedValueOnce({
      updateInfo: { version: '0.2.0' },
    })
    fakeUpdater.downloadUpdate.mockRejectedValueOnce(
      new Error('Could not get code signature for running application'),
    )

    const availableAgain = await service.checkForUpdates({ manual: true })
    expect(availableAgain.canAutoInstall).toBe(true)

    const afterUnsignedDownload = await service.downloadUpdate()
    expect(afterUnsignedDownload).toMatchObject({
      status: 'available',
      canAutoInstall: false,
      downloadUrl: 'https://github.com/antfu/inbox/releases/download/v0.2.0/Inbox-0.2.0-arm64.dmg',
    })
    expect(afterUnsignedDownload.error).toContain('unsigned')
  })

  it.each([
    ['win32', 'Inbox-0.2.0-win-arm64.exe'],
    ['linux', 'Inbox-0.2.0-linux-arm64.AppImage'],
  ] as const)('offers a matching installer when the %s updater is unavailable', async (platform, name) => {
    if (platform === 'linux')
      vi.stubEnv('APPIMAGE', '/tmp/Inbox.AppImage')
    const url = `https://github.com/antfu/inbox/releases/download/v0.2.0/${name}`
    const service = new UpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform,
      arch: 'arm64',
      loadAutoUpdater: async () => null,
      fetchFn: async () => makeJsonResponse({
        tag_name: 'v0.2.0',
        assets: [
          { name, browser_download_url: url },
        ],
      }),
    })

    expect(await service.checkForUpdates()).toMatchObject({
      status: 'available',
      canAutoInstall: false,
      downloadUrl: url,
    })
  })

  it.each([
    ['deb', 'x64', 'Inbox-0.2.0-linux-amd64.deb'],
    ['rpm', 'arm64', 'Inbox-0.2.0-linux-aarch64.rpm'],
  ] as const)('detects Linux %s package-type for fallback downloads and disables autoInstallOnAppQuit', async (packageType, arch, name) => {
    vi.stubEnv('APPIMAGE', '')
    const dir = mkdtempSync(join(tmpdir(), 'inbox-updater-test-'))
    try {
      writeFileSync(join(dir, 'package-type'), `${packageType}\n`, 'utf8')
      const url = `https://github.com/antfu/inbox/releases/download/v0.2.0/${name}`

      const fakeUpdater = new FakeAutoUpdater()
      fakeUpdater.checkForUpdates.mockResolvedValue({
        updateInfo: { version: '0.2.0' },
      })

      const autoService = new UpdateService({
        currentVersion: '0.1.0',
        isPackaged: true,
        platform: 'linux',
        arch,
        resourcesPath: dir,
        loadAutoUpdater: async () => fakeUpdater,
      })

      await autoService.checkForUpdates({ manual: true })
      expect(fakeUpdater.autoInstallOnAppQuit).toBe(false)

      const fallbackService = new UpdateService({
        currentVersion: '0.1.0',
        isPackaged: true,
        platform: 'linux',
        arch,
        resourcesPath: dir,
        loadAutoUpdater: async () => null,
        fetchFn: async () => makeJsonResponse({
          tag_name: 'v0.2.0',
          assets: [
            { name, browser_download_url: url },
          ],
        }),
      })

      expect(await fallbackService.checkForUpdates()).toMatchObject({
        status: 'available',
        canAutoInstall: false,
        downloadUrl: url,
      })
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('handles missing resourcesPath on Linux without selecting an installer', async () => {
    vi.stubEnv('APPIMAGE', '')
    const service = new UpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform: 'linux',
      arch: 'x64',
      resourcesPath: undefined,
      loadAutoUpdater: async () => null,
      fetchFn: async () => makeJsonResponse({
        tag_name: 'v0.2.0',
        assets: [
          {
            name: 'Inbox-0.2.0-linux-amd64.deb',
            browser_download_url: 'https://github.com/antfu/inbox/releases/download/v0.2.0/Inbox-0.2.0-linux-amd64.deb',
          },
        ],
      }),
    })

    const state = await service.checkForUpdates()
    expect(state).toMatchObject({
      status: 'available',
      canAutoInstall: false,
    })
    expect(state.downloadUrl).toBeUndefined()
  })

  it.each(['win32', 'linux'] as const)('surfaces download errors on %s without triggering macOS unsigned fallback', async (platform) => {
    const fakeUpdater = new FakeAutoUpdater()
    fakeUpdater.checkForUpdates.mockResolvedValue({
      updateInfo: { version: '0.2.0' },
    })
    fakeUpdater.downloadUpdate.mockRejectedValue(
      new Error('ENOENT: no such file or directory, open .../app-update.yml'),
    )

    const fetchFn = vi.fn<typeof fetch>()
    const service = new UpdateService({
      currentVersion: '0.1.0',
      isPackaged: true,
      platform,
      arch: 'x64',
      fetchFn,
      loadAutoUpdater: async () => fakeUpdater,
    })

    await service.checkForUpdates({ manual: true })
    const failed = await service.downloadUpdate()
    expect(failed.status).toBe('error')
    expect(failed.error).toContain('app-update.yml')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('keeps background check errors silent while surfacing manual check errors', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'))

    const service = new UpdateService({
      currentVersion: '0.1.0',
      isPackaged: false,
      fetchFn,
    })

    const background = await service.checkForUpdates({ manual: false })
    expect(background.status).toBe('idle')
    expect(background.error).toBeUndefined()

    const manual = await service.checkForUpdates({ manual: true })
    expect(manual.status).toBe('error')
    expect(manual.error).toBe('offline')
  })

  it('treats 404 from GitHub Releases as up-to-date and runs scheduled background checks', async () => {
    vi.useFakeTimers()

    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, { status: 404 }),
    )

    const service = new UpdateService({
      currentVersion: '0.1.0',
      isPackaged: false,
      autoCheck: true,
      initialCheckDelayMs: 1000,
      checkIntervalMs: 5000,
      fetchFn,
    })

    service.start()
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    expect(service.getState().status).toBe('up-to-date')

    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchFn).toHaveBeenCalledTimes(2)

    service.stop()
    await vi.advanceTimersByTimeAsync(10000)
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })
})
