import type { GitHubReleaseAsset } from './update'
import { describe, expect, it } from 'vitest'
import {
  buildReleaseTagUrl,
  compareVersions,
  createInitialUpdateState,
  formatReleaseNotes,
  isNewerVersion,
  isUnsignedMacUpdateError,
  normalizeVersion,
  pickInstallerAsset,
  pickMacDmgAsset,
} from './update'

function makeAsset(name: string, url = `https://github.com/antfu/inbox/releases/download/v1.0.0/${name}`): GitHubReleaseAsset {
  return {
    name,
    browser_download_url: url,
  }
}

describe('normalizeVersion', () => {
  it('strips leading v prefix and whitespace', () => {
    expect(normalizeVersion('v1.2.3')).toBe('1.2.3')
    expect(normalizeVersion(' V0.2.0-beta.1 ')).toBe('0.2.0-beta.1')
    expect(normalizeVersion('1.0.0')).toBe('1.0.0')
  })
})

describe('compareVersions', () => {
  it('compares major, minor, and patch versions with or without v-prefix', () => {
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.0.1', '1.0.0')).toBeGreaterThan(0)
    expect(compareVersions('1.1.0', '1.0.9')).toBeGreaterThan(0)
    expect(compareVersions('2.0.0', '1.9.9')).toBeGreaterThan(0)
    expect(compareVersions('0.1.0', '0.2.0')).toBeLessThan(0)
    expect(compareVersions('v0.10.0', 'v0.2.0')).toBeGreaterThan(0)
  })

  it('orders prereleases below stable releases and compares identifiers numerically', () => {
    expect(compareVersions('1.0.0-alpha.1', '1.0.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10')).toBeLessThan(0)
    expect(compareVersions('1.0.0-alpha.1', '1.0.0-beta.1')).toBeLessThan(0)
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBeLessThan(0)
    expect(compareVersions('1.0.0-1', '1.0.0-alpha')).toBeLessThan(0)
    expect(compareVersions('1.0.0+build.1', '1.0.0+build.2')).toBe(0)
  })

  it('returns 0 for unparseable strings and isNewerVersion returns false', () => {
    expect(compareVersions('not-a-version', '1.0.0')).toBe(0)
    expect(isNewerVersion('not-a-version', '1.0.0')).toBe(false)
    expect(isNewerVersion('1.0.0', 'invalid')).toBe(false)
    expect(isNewerVersion('v0.2.0', '0.1.0')).toBe(true)
    expect(isNewerVersion('v0.1.0', '0.1.0')).toBe(false)
  })
})

describe('pickMacDmgAsset', () => {
  it('picks exact arch match for arm64 and x64 while ignoring non-dmg files', () => {
    const assets = [
      makeAsset('latest-mac.yml'),
      makeAsset('Inbox-1.0.0-arm64-mac.zip'),
      makeAsset('Inbox-1.0.0-arm64.dmg.blockmap'),
      makeAsset('Inbox-1.0.0-x64.dmg'),
      makeAsset('Inbox-1.0.0-arm64.dmg'),
    ]

    expect(pickMacDmgAsset(assets, 'arm64')?.name).toBe('Inbox-1.0.0-arm64.dmg')
    expect(pickMacDmgAsset(assets, 'x64')?.name).toBe('Inbox-1.0.0-x64.dmg')
  })

  it('prefers exact arch over universal, and falls back to universal or neutral dmg', () => {
    const withUniversal = [
      makeAsset('Inbox-1.0.0-universal.dmg'),
      makeAsset('Inbox-1.0.0-x64.dmg'),
    ]
    expect(pickMacDmgAsset(withUniversal, 'arm64')?.name).toBe('Inbox-1.0.0-universal.dmg')
    expect(pickMacDmgAsset(withUniversal, 'x64')?.name).toBe('Inbox-1.0.0-x64.dmg')

    const neutralOnly = [
      makeAsset('Inbox-1.0.0.dmg'),
    ]
    expect(pickMacDmgAsset(neutralOnly, 'arm64')?.name).toBe('Inbox-1.0.0.dmg')
    expect(pickMacDmgAsset(neutralOnly, 'x64')?.name).toBe('Inbox-1.0.0.dmg')
  })

  it('returns null when only an incompatible architecture or non-http asset exists', () => {
    expect(pickMacDmgAsset([
      makeAsset('Inbox-1.0.0-arm64.dmg'),
    ], 'x64')).toBeNull()
    expect(pickMacDmgAsset([
      makeAsset('Inbox-1.0.0-x64.dmg'),
    ], 'arm64')).toBeNull()
    expect(pickMacDmgAsset([
      makeAsset('Inbox-1.0.0-arm64.dmg', 'file:///tmp/a.dmg'),
    ], 'arm64')).toBeNull()
    expect(pickMacDmgAsset([], 'arm64')).toBeNull()
  })
})

describe('isUnsignedMacUpdateError', () => {
  it('detects macOS Squirrel and electron-updater signature or missing config errors', () => {
    expect(isUnsignedMacUpdateError(new Error('Could not get code signature for running application'))).toBe(true)
    expect(isUnsignedMacUpdateError(new Error('Code signature at URL file:///tmp/Inbox.app did not pass validation'))).toBe(true)
    expect(isUnsignedMacUpdateError(Object.assign(new Error('invalid'), { code: 'ERR_UPDATER_INVALID_SIGNATURE' }))).toBe(true)
    expect(isUnsignedMacUpdateError(new Error('ENOENT: no such file or directory, open .../app-update.yml'))).toBe(true)
    expect(isUnsignedMacUpdateError('SecStaticCodeCheckValidity failed (CSSMERR_TP_NOT_TRUSTED)')).toBe(true)
  })

  it('does not misclassify ordinary network or server errors', () => {
    expect(isUnsignedMacUpdateError(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe(false)
    expect(isUnsignedMacUpdateError(new Error('HTTP 503 Service Unavailable'))).toBe(false)
    expect(isUnsignedMacUpdateError(null)).toBe(false)
  })
})

describe('buildReleaseTagUrl, formatReleaseNotes, and createInitialUpdateState', () => {
  it('builds GitHub release URLs and normalizes notes and initial state', () => {
    expect(buildReleaseTagUrl('0.2.0')).toBe('https://github.com/antfu/inbox/releases/tag/v0.2.0')
    expect(buildReleaseTagUrl('v0.2.0', 'owner', 'repo')).toBe('https://github.com/owner/repo/releases/tag/v0.2.0')

    expect(formatReleaseNotes('  Hello world  ')).toBe('Hello world')
    expect(formatReleaseNotes([
      { version: '0.2.0', note: 'Fix bug' },
      { version: '0.2.1', note: 'Add feature' },
    ])).toBe('Fix bug\n\nAdd feature')
    expect(formatReleaseNotes('   ')).toBeUndefined()
    expect(formatReleaseNotes(null)).toBeUndefined()

    expect(createInitialUpdateState('v0.1.0')).toEqual({
      status: 'idle',
      currentVersion: '0.1.0',
      canAutoInstall: false,
    })
  })
})

describe('pickInstallerAsset', () => {
  const assets = [
    'arm64.dmg',
    'win-arm64.exe.blockmap',
    'win-x64.exe.blockmap',
    'win-x64.exe',
    'win-arm64.exe',
    'linux-x86_64.AppImage',
    'linux-arm64.AppImage',
    'linux-amd64.deb',
    'linux-arm64.deb',
    'linux-x86_64.rpm',
    'linux-aarch64.rpm',
  ].map(name => makeAsset(`Inbox-1.0.0-${name}`))

  it('delegates macOS selection to DMG matching', () => {
    expect(pickInstallerAsset(assets, 'darwin', 'arm64')).toBe(assets[0])
  })

  it('selects the Windows EXE for the current architecture and skips blockmaps', () => {
    expect(pickInstallerAsset(assets, 'win32', 'x64')).toBe(assets[3])
    expect(pickInstallerAsset(assets, 'win32', 'arm64')).toBe(assets[4])
  })

  it('preserves the Linux package type and architecture', () => {
    expect(pickInstallerAsset(assets, 'linux', 'x64', 'AppImage')).toBe(assets[5])
    expect(pickInstallerAsset(assets, 'linux', 'arm64', 'AppImage')).toBe(assets[6])
    expect(pickInstallerAsset(assets, 'linux', 'x64', 'deb')).toBe(assets[7])
    expect(pickInstallerAsset(assets, 'linux', 'arm64', 'deb')).toBe(assets[8])
    expect(pickInstallerAsset(assets, 'linux', 'x64', 'rpm')).toBe(assets[9])
    expect(pickInstallerAsset(assets, 'linux', 'arm64', 'rpm')).toBe(assets[10])
    expect(pickInstallerAsset(assets, 'linux', 'arm64', null)).toBeNull()
  })

  it('matches extensions case-insensitively and rejects unsupported platforms or non-http URLs', () => {
    const upperCaseExe = makeAsset('Inbox-1.0.0-win-x64.EXE')
    const fileUrlExe = makeAsset('Inbox-1.0.0-win-arm64.exe', 'file:///tmp/Inbox.exe')

    expect(pickInstallerAsset([upperCaseExe], 'win32', 'x64')).toBe(upperCaseExe)
    expect(pickInstallerAsset([fileUrlExe], 'win32', 'arm64')).toBeNull()
    expect(pickInstallerAsset(assets, 'freebsd', 'x64', 'AppImage')).toBeNull()
  })
})
