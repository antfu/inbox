import type { DefaultAppServiceOptions } from './default-app'
import { describe, expect, it, vi } from 'vitest'
import { DefaultAppService } from './default-app'

function createMacHarness(overrides: Partial<DefaultAppServiceOptions> = {}) {
  let savedFallback: string | null = null
  const protocols = new Set<string>()
  const spawnDetached = vi.fn()
  const openExternalRaw = vi.fn().mockResolvedValue(undefined)
  const runCommand = vi.fn().mockImplementation(async (cmd: string) => {
    if (cmd === 'plutil') {
      return {
        stdout: JSON.stringify({
          LSHandlers: [
            { LSHandlerURLScheme: 'https', LSHandlerRoleAll: 'com.google.chrome' },
          ],
        }),
        stderr: '',
      }
    }
    return { stdout: '', stderr: '' }
  })

  const service = new DefaultAppService({
    platform: 'darwin',
    isPackaged: true,
    homeDir: '/Users/tester',
    getFallbackBrowser: () => savedFallback,
    setFallbackBrowser: (id) => {
      savedFallback = id
    },
    isDefaultProtocolClient: protocol => protocols.has(protocol),
    setAsDefaultProtocolClient: (protocol) => {
      protocols.add(protocol)
      return true
    },
    openExternalRaw,
    runCommand,
    spawnDetached,
    pathExists: p => p === '/System/Applications/Safari.app' || p === '/Applications/Google Chrome.app',
    ...overrides,
  })

  return {
    service,
    protocols,
    spawnDetached,
    openExternalRaw,
    runCommand,
    getSavedFallback: () => savedFallback,
    setSavedFallback: (id: string | null) => {
      savedFallback = id
    },
  }
}

describe('defaultAppService', () => {
  it('detects installed macOS browsers, canonicalizes LaunchServices IDs, and excludes Inbox itself', async () => {
    const { service } = createMacHarness()
    const state = await service.getState()

    expect(state.platform).toBe('darwin')
    expect(state.isDefaultForHttp).toBe(false)
    expect(state.currentSystemBrowser).toEqual({
      id: 'com.google.Chrome',
      name: 'Google Chrome',
    })
    expect(state.fallbackBrowser).toBe('com.google.Chrome')
    expect(state.installedBrowsers.map(b => b.id)).toEqual([
      'com.apple.Safari',
      'com.google.Chrome',
    ])
  })

  it('auto-captures the previous default browser as fallback when registering on macOS', async () => {
    const { service, protocols, getSavedFallback } = createMacHarness()

    const state = await service.registerAsDefaultGitHubApp()

    expect(getSavedFallback()).toBe('com.google.Chrome')
    expect(protocols.has('antfu-inbox')).toBe(true)
    expect(protocols.has('http')).toBe(true)
    expect(state.isDefaultForHttp).toBe(true)
    expect(state.fallbackBrowser).toBe('com.google.Chrome')
    expect(state.message).toContain('macOS prompt')
  })

  it('guards unpackaged builds cleanly on macOS without calling OS protocol registration', async () => {
    const setAsDefaultProtocolClient = vi.fn(() => true)
    const { service } = createMacHarness({
      isPackaged: false,
      setAsDefaultProtocolClient,
    })

    const state = await service.registerAsDefaultGitHubApp()

    expect(setAsDefaultProtocolClient).not.toHaveBeenCalled()
    expect(state.isPackaged).toBe(false)
    expect(state.error).toContain('packaged build')
  })

  it('prevents infinite loops by routing openExternalUrl to fallback browser when Inbox is default for HTTP(S)', async () => {
    const { service, protocols, openExternalRaw, spawnDetached, setSavedFallback } = createMacHarness()
    setSavedFallback('com.google.Chrome')

    // When Inbox is NOT default for HTTP(S), shell.openExternal is used directly.
    await service.openExternalUrl('https://github.com/antfu/inbox/pull/5')
    expect(openExternalRaw).toHaveBeenCalledWith('https://github.com/antfu/inbox/pull/5')
    expect(spawnDetached).not.toHaveBeenCalled()

    openExternalRaw.mockClear()
    protocols.add('https')

    // When Inbox IS default for HTTP(S), shell.openExternal MUST NOT be called.
    await service.openExternalUrl('https://github.com/antfu/inbox/pull/5')
    expect(openExternalRaw).not.toHaveBeenCalled()
    expect(spawnDetached).toHaveBeenCalledWith('open', ['-b', 'com.google.Chrome', 'https://github.com/antfu/inbox/pull/5'])

    // Refuses to route back to Inbox itself even if fallbackBrowser was somehow set to Inbox.
    spawnDetached.mockClear()
    setSavedFallback('me.antfu.inbox')
    await service.openExternalUrl('https://example.com')
    expect(openExternalRaw).not.toHaveBeenCalled()
    expect(spawnDetached).toHaveBeenCalledWith('open', ['-b', 'com.google.Chrome', 'https://example.com'])

    // Rejects unsafe non-HTTP(S) schemes.
    spawnDetached.mockClear()
    await service.openExternalUrl('javascript:alert(1)')
    expect(spawnDetached).not.toHaveBeenCalled()
    expect(openExternalRaw).not.toHaveBeenCalled()
  })

  it('routes incoming GitHub links and deep links into Inbox, and forwards non-GitHub/OAuth links to fallback browser', async () => {
    const { service, openExternalRaw, spawnDetached, setSavedFallback } = createMacHarness()
    setSavedFallback('com.google.Chrome')
    const openInInbox = vi.fn()

    expect(
      await service.routeIncomingUrl('https://github.com/antfu/inbox/issues/10', openInInbox),
    ).toBe('opened-in-inbox')
    expect(openInInbox).toHaveBeenCalledWith('https://github.com/antfu/inbox/issues/10')
    expect(spawnDetached).not.toHaveBeenCalled()

    openInInbox.mockClear()
    expect(
      await service.routeIncomingUrl('antfu-inbox://open?url=https%3A%2F%2Fgithub.com%2Fantfu%2Finbox%2Fpull%2F2', openInInbox),
    ).toBe('opened-in-inbox')
    expect(openInInbox).toHaveBeenCalledWith('https://github.com/antfu/inbox/pull/2')

    openInInbox.mockClear()
    expect(
      await service.routeIncomingUrl('https://github.com/login/oauth/authorize?client_id=123&redirect_uri=http://localhost', openInInbox),
    ).toBe('opened-fallback')
    expect(openInInbox).not.toHaveBeenCalled()
    expect(openExternalRaw).not.toHaveBeenCalled()
    expect(spawnDetached).toHaveBeenCalledWith('open', [
      '-b',
      'com.google.Chrome',
      'https://github.com/login/oauth/authorize?client_id=123&redirect_uri=http://localhost',
    ])

    spawnDetached.mockClear()
    expect(
      await service.routeIncomingUrl('antfu-inbox://open?url=javascript:alert(1)', openInInbox),
    ).toBe('ignored')
    expect(openInInbox).not.toHaveBeenCalled()
    expect(spawnDetached).not.toHaveBeenCalled()
  })

  it('restores the fallback browser on macOS via LaunchServices and falls back to System Settings on error', async () => {
    const { service, runCommand, openExternalRaw, setSavedFallback } = createMacHarness()
    setSavedFallback('com.google.Chrome')

    const okState = await service.restoreFallbackBrowser()
    expect(runCommand).toHaveBeenCalledWith(
      'osascript',
      expect.arrayContaining([
        '-l',
        'JavaScript',
        '--',
        'com.google.Chrome',
      ]),
    )
    expect(okState.message).toContain('Google Chrome')

    runCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'osascript')
        throw new Error('osascript failed')
      return { stdout: '', stderr: '' }
    })
    const fallbackState = await service.restoreFallbackBrowser()
    expect(openExternalRaw).toHaveBeenCalledWith('x-apple.systempreferences:com.apple.Desktop-Settings.extension')
    expect(fallbackState.message).toContain('System Settings')
  })

  it('registers capabilities and opens Windows Default Apps settings without looping', async () => {
    let savedFallback: string | null = null
    const runCommand = vi.fn().mockImplementation(async (cmd: string, args: string[]) => {
      if (cmd === 'reg' && args[0] === 'query' && args[1].includes('UserChoice'))
        return { stdout: '    ProgId    REG_SZ    ChromeHTML\r\n', stderr: '' }
      if (cmd === 'reg' && args[0] === 'query' && args[1].includes('ChromeHTML'))
        return { stdout: '    (Default)    REG_SZ    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" -- "%1"\r\n', stderr: '' }
      return { stdout: '', stderr: '' }
    })
    const openExternalRaw = vi.fn().mockResolvedValue(undefined)
    const spawnDetached = vi.fn()
    const protocols = new Set<string>()

    const service = new DefaultAppService({
      platform: 'win32',
      isPackaged: true,
      execPath: 'C:\\Users\\tester\\AppData\\Local\\Programs\\Inbox\\Inbox.exe',
      env: {
        'ProgramFiles': 'C:\\Program Files',
        'ProgramFiles(x86)': 'C:\\Program Files (x86)',
        'LOCALAPPDATA': 'C:\\Users\\tester\\AppData\\Local',
      },
      getFallbackBrowser: () => savedFallback,
      setFallbackBrowser: (id) => {
        savedFallback = id
      },
      isDefaultProtocolClient: p => protocols.has(p),
      setAsDefaultProtocolClient: (p) => {
        protocols.add(p)
        return true
      },
      openExternalRaw,
      runCommand,
      spawnDetached,
      pathExists: p => p === 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    })

    const state = await service.registerAsDefaultGitHubApp()
    expect(savedFallback).toBe('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    expect(protocols.has('antfu-inbox')).toBe(true)
    expect(openExternalRaw).toHaveBeenCalledWith('ms-settings:defaultapps')
    expect(state.platform).toBe('win32')
    expect(state.message).toContain('Windows Default Apps')

    protocols.add('https')
    openExternalRaw.mockClear()
    await service.openExternalUrl('https://github.com/antfu/inbox')
    expect(openExternalRaw).not.toHaveBeenCalled()
    expect(spawnDetached).toHaveBeenCalledWith(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      ['https://github.com/antfu/inbox'],
    )
  })

  it('registers, forwards, and restores default browsers cleanly on Linux', async () => {
    let savedFallback: string | null = null
    const protocols = new Set<string>()
    const spawnDetached = vi.fn()
    const openExternalRaw = vi.fn().mockResolvedValue(undefined)
    const runCommand = vi.fn().mockImplementation(async (cmd: string, args: string[]) => {
      if (cmd === 'xdg-settings' && args[0] === 'get')
        return { stdout: 'firefox.desktop\n', stderr: '' }
      return { stdout: '', stderr: '' }
    })

    const service = new DefaultAppService({
      platform: 'linux',
      isPackaged: true,
      homeDir: '/home/tester',
      getFallbackBrowser: () => savedFallback,
      setFallbackBrowser: (id) => {
        savedFallback = id
      },
      isDefaultProtocolClient: p => protocols.has(p),
      setAsDefaultProtocolClient: (p) => {
        protocols.add(p)
        return true
      },
      openExternalRaw,
      runCommand,
      spawnDetached,
      pathExists: p => p === '/usr/share/applications/firefox.desktop',
    })

    const registered = await service.registerAsDefaultGitHubApp()
    expect(savedFallback).toBe('firefox.desktop')
    expect(registered.isDefaultForHttp).toBe(true)

    await service.openExternalUrl('https://example.com')
    expect(openExternalRaw).not.toHaveBeenCalled()
    expect(spawnDetached).toHaveBeenCalledWith('gtk-launch', ['firefox.desktop', 'https://example.com'])

    const restored = await service.restoreFallbackBrowser()
    expect(runCommand).toHaveBeenCalledWith('xdg-settings', ['set', 'default-web-browser', 'firefox.desktop'])
    expect(runCommand).toHaveBeenCalledWith('xdg-mime', [
      'default',
      'firefox.desktop',
      'x-scheme-handler/http',
      'x-scheme-handler/https',
    ])
    expect(restored.message).toContain('Firefox')
  })
})
