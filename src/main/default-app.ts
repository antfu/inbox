// @env node
import type { DefaultAppState, InstalledBrowser, ResolvedLocale } from '../shared/types'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { app, shell } from 'electron'
import { APP_BUNDLE_ID, APP_IDENTIFIER, APP_TITLE, INBOX_PROTOCOL } from '../shared/constants'
import { createTranslator } from '../shared/i18n'
import { classifyIncomingUrl, isHttpUrl } from '../shared/url'

const execFileAsync = promisify(execFile)

const COMMAND_TIMEOUT_MS = 5_000
const MAC_BUNDLE_ID_RE = /^[\w.-]+$/
const LINUX_DESKTOP_ID_RE = /^[\w.-]+\.desktop$/i
const LINUX_INBOX_DESKTOP_ID = `${APP_IDENTIFIER}.desktop`
const WINDOWS_URL_PROG_ID = `${APP_IDENTIFIER}.URL`

interface CommandResult {
  stdout: string
  stderr: string
}

export interface DefaultAppServiceOptions {
  platform?: NodeJS.Platform
  isPackaged?: boolean
  appBundleId?: string
  execPath?: string
  homeDir?: string
  env?: NodeJS.ProcessEnv
  getFallbackBrowser: () => string | null
  setFallbackBrowser: (browserId: string | null) => void
  isDefaultProtocolClient?: (protocol: string) => boolean
  setAsDefaultProtocolClient?: (protocol: string) => boolean
  openExternalRaw?: (url: string) => Promise<void>
  runCommand?: (command: string, args: string[]) => Promise<CommandResult>
  spawnDetached?: (command: string, args: string[]) => void
  pathExists?: (filePath: string) => boolean
  getLocale?: () => ResolvedLocale
  onStateChange?: (state: DefaultAppState) => void
}

interface KnownMacBrowser {
  id: string
  name: string
  appNames: string[]
}

const KNOWN_MAC_BROWSERS: KnownMacBrowser[] = [
  {
    id: 'com.apple.Safari',
    name: 'Safari',
    appNames: ['Safari.app'],
  },
  {
    id: 'com.google.Chrome',
    name: 'Google Chrome',
    appNames: ['Google Chrome.app'],
  },
  {
    id: 'company.thebrowser.Browser',
    name: 'Arc',
    appNames: ['Arc.app'],
  },
  {
    id: 'company.thebrowser.dia',
    name: 'Dia',
    appNames: ['Dia.app'],
  },
  {
    id: 'com.brave.Browser',
    name: 'Brave Browser',
    appNames: ['Brave Browser.app'],
  },
  {
    id: 'org.mozilla.firefox',
    name: 'Firefox',
    appNames: ['Firefox.app'],
  },
  {
    id: 'app.zen-browser.zen',
    name: 'Zen Browser',
    appNames: ['Zen.app', 'Zen Browser.app'],
  },
  {
    id: 'com.microsoft.edgemac',
    name: 'Microsoft Edge',
    appNames: ['Microsoft Edge.app'],
  },
  {
    id: 'com.vivaldi.Vivaldi',
    name: 'Vivaldi',
    appNames: ['Vivaldi.app'],
  },
  {
    id: 'com.operasoftware.Opera',
    name: 'Opera',
    appNames: ['Opera.app'],
  },
  {
    id: 'com.kagi.kagimacOS',
    name: 'Orion',
    appNames: ['Orion.app'],
  },
  {
    id: 'org.chromium.Chromium',
    name: 'Chromium',
    appNames: ['Chromium.app'],
  },
]

interface KnownLinuxBrowser {
  id: string
  name: string
}

const KNOWN_LINUX_BROWSERS: KnownLinuxBrowser[] = [
  { id: 'firefox.desktop', name: 'Firefox' },
  { id: 'google-chrome.desktop', name: 'Google Chrome' },
  { id: 'chromium.desktop', name: 'Chromium' },
  { id: 'chromium-browser.desktop', name: 'Chromium' },
  { id: 'brave-browser.desktop', name: 'Brave Browser' },
  { id: 'microsoft-edge.desktop', name: 'Microsoft Edge' },
  { id: 'vivaldi-stable.desktop', name: 'Vivaldi' },
  { id: 'zen.desktop', name: 'Zen Browser' },
  { id: 'org.gnome.Epiphany.desktop', name: 'GNOME Web' },
]

interface KnownWindowsBrowser {
  name: string
  relPaths: Array<{ root: 'programFiles' | 'programFilesX86' | 'localAppData', subpath: string }>
}

const KNOWN_WINDOWS_BROWSERS: KnownWindowsBrowser[] = [
  {
    name: 'Microsoft Edge',
    relPaths: [
      { root: 'programFilesX86', subpath: 'Microsoft\\Edge\\Application\\msedge.exe' },
      { root: 'programFiles', subpath: 'Microsoft\\Edge\\Application\\msedge.exe' },
    ],
  },
  {
    name: 'Google Chrome',
    relPaths: [
      { root: 'programFiles', subpath: 'Google\\Chrome\\Application\\chrome.exe' },
      { root: 'programFilesX86', subpath: 'Google\\Chrome\\Application\\chrome.exe' },
      { root: 'localAppData', subpath: 'Google\\Chrome\\Application\\chrome.exe' },
    ],
  },
  {
    name: 'Firefox',
    relPaths: [
      { root: 'programFiles', subpath: 'Mozilla Firefox\\firefox.exe' },
      { root: 'programFilesX86', subpath: 'Mozilla Firefox\\firefox.exe' },
    ],
  },
  {
    name: 'Brave Browser',
    relPaths: [
      { root: 'programFiles', subpath: 'BraveSoftware\\Brave-Browser\\Application\\brave.exe' },
      { root: 'localAppData', subpath: 'BraveSoftware\\Brave-Browser\\Application\\brave.exe' },
    ],
  },
  {
    name: 'Vivaldi',
    relPaths: [
      { root: 'localAppData', subpath: 'Vivaldi\\Application\\vivaldi.exe' },
      { root: 'programFiles', subpath: 'Vivaldi\\Application\\vivaldi.exe' },
    ],
  },
  {
    name: 'Zen Browser',
    relPaths: [
      { root: 'programFiles', subpath: 'Zen Browser\\zen.exe' },
      { root: 'localAppData', subpath: 'Zen Browser\\zen.exe' },
    ],
  },
]

function normalizePlatform(platform: NodeJS.Platform): DefaultAppState['platform'] {
  if (platform === 'darwin' || platform === 'win32' || platform === 'linux')
    return platform
  return 'other'
}

function defaultRunCommand(command: string, args: string[]): Promise<CommandResult> {
  return execFileAsync(command, args, {
    timeout: COMMAND_TIMEOUT_MS,
    encoding: 'utf8',
    windowsHide: true,
  })
}

function defaultSpawnDetached(command: string, args: string[]): void {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
}

function formatFriendlyMacBundleName(bundleId: string): string {
  const known = KNOWN_MAC_BROWSERS.find(browser => browser.id.toLowerCase() === bundleId.toLowerCase())
  if (known)
    return known.name
  const tail = bundleId.split('.').pop() || bundleId
  return tail.charAt(0).toUpperCase() + tail.slice(1)
}

function formatFriendlyLinuxDesktopName(desktopId: string): string {
  const known = KNOWN_LINUX_BROWSERS.find(browser => browser.id.toLowerCase() === desktopId.toLowerCase())
  if (known)
    return known.name
  const stem = desktopId.replace(/\.desktop$/i, '').replace(/[-_]+/g, ' ')
  return stem.charAt(0).toUpperCase() + stem.slice(1)
}

function extractWindowsExecutableFromCommand(commandLine: string): string | null {
  const trimmed = commandLine.trim()
  if (!trimmed)
    return null
  if (trimmed.startsWith('"')) {
    const closeQuote = trimmed.indexOf('"', 1)
    if (closeQuote > 1) {
      const candidate = trimmed.slice(1, closeQuote)
      return candidate.toLowerCase().endsWith('.exe')
        ? candidate
        : null
    }
    return null
  }
  const firstToken = trimmed.split(/\s+/)[0] ?? ''
  return firstToken.toLowerCase().endsWith('.exe')
    ? firstToken
    : null
}

function parseRegQueryValue(stdout: string, valueName?: string): string | null {
  const lines = stdout.split(/\r?\n/)
  const expectedKey = (valueName ?? '(Default)').toLowerCase()
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed)
      continue
    const match = /^(\S+)\s+REG_\w+\s+(\S.*)$/i.exec(trimmed)
    if (match?.[1]?.toLowerCase() === expectedKey && match[2])
      return match[2].trim()
  }
  return null
}

function parseMacLaunchServicesDefaultBundleId(jsonText: string): string | null {
  try {
    const parsed = JSON.parse(jsonText) as {
      LSHandlers?: Array<{
        LSHandlerURLScheme?: string
        LSHandlerRoleAll?: string
      }>
    }
    const handlers = parsed.LSHandlers
    if (!Array.isArray(handlers))
      return null

    for (const scheme of ['https', 'http']) {
      const entry = handlers.find(
        item => item.LSHandlerURLScheme?.toLowerCase() === scheme && typeof item.LSHandlerRoleAll === 'string',
      )
      if (entry?.LSHandlerRoleAll)
        return entry.LSHandlerRoleAll
    }
    return null
  }
  catch {
    return null
  }
}

export class DefaultAppService {
  private readonly platform: NodeJS.Platform
  private readonly isPackaged: boolean
  private readonly appBundleId: string
  private readonly execPath: string
  private readonly homeDir: string
  private readonly env: NodeJS.ProcessEnv
  private readonly getFallbackBrowserSetting: () => string | null
  private readonly setFallbackBrowserSetting: (browserId: string | null) => void
  private readonly isDefaultProtocolClientFn: (protocol: string) => boolean
  private readonly setAsDefaultProtocolClientFn: (protocol: string) => boolean
  private readonly openExternalRawFn: (url: string) => Promise<void>
  private readonly runCommandFn: (command: string, args: string[]) => Promise<CommandResult>
  private readonly spawnDetachedFn: (command: string, args: string[]) => void
  private readonly pathExistsFn: (filePath: string) => boolean
  private readonly getLocale: () => ResolvedLocale
  private readonly onStateChange?: (state: DefaultAppState) => void

  private cachedBrowsers: InstalledBrowser[] = []

  constructor(options: DefaultAppServiceOptions) {
    this.platform = options.platform ?? process.platform
    this.isPackaged = options.isPackaged ?? app.isPackaged
    this.appBundleId = options.appBundleId ?? APP_BUNDLE_ID
    this.execPath = options.execPath ?? process.execPath
    this.homeDir = options.homeDir ?? homedir()
    this.env = options.env ?? process.env
    this.getFallbackBrowserSetting = options.getFallbackBrowser
    this.setFallbackBrowserSetting = options.setFallbackBrowser
    this.isDefaultProtocolClientFn = options.isDefaultProtocolClient ?? ((protocol) => {
      if (process.defaultApp && process.argv.length >= 2 && process.argv[1]) {
        return app.isDefaultProtocolClient(protocol, process.execPath, [
          resolve(process.argv[1]),
        ])
      }
      return app.isDefaultProtocolClient(protocol)
    })
    this.setAsDefaultProtocolClientFn = options.setAsDefaultProtocolClient ?? ((protocol) => {
      if (process.defaultApp && process.argv.length >= 2 && process.argv[1]) {
        return app.setAsDefaultProtocolClient(protocol, process.execPath, [
          resolve(process.argv[1]),
        ])
      }
      return app.setAsDefaultProtocolClient(protocol)
    })
    this.openExternalRawFn = options.openExternalRaw ?? (url => shell.openExternal(url))
    this.runCommandFn = options.runCommand ?? defaultRunCommand
    this.spawnDetachedFn = options.spawnDetached ?? defaultSpawnDetached
    this.pathExistsFn = options.pathExists ?? existsSync
    this.getLocale = options.getLocale ?? (() => 'en')
    this.onStateChange = options.onStateChange
  }

  private isSelfBrowserId(browserId: string | null | undefined): boolean {
    if (!browserId)
      return false
    const lower = browserId.trim().toLowerCase()
    if (!lower)
      return false
    if (this.platform === 'darwin')
      return lower === this.appBundleId.toLowerCase()
    if (this.platform === 'linux')
      return lower === LINUX_INBOX_DESKTOP_ID.toLowerCase()
    if (this.platform === 'win32')
      return lower === this.execPath.toLowerCase() || lower === WINDOWS_URL_PROG_ID.toLowerCase()
    return false
  }

  ensureDeepLinkProtocolRegistered(): boolean {
    if ((this.platform === 'darwin' || this.platform === 'linux') && !this.isPackaged)
      return false
    try {
      return this.setAsDefaultProtocolClientFn(INBOX_PROTOCOL)
    }
    catch {
      return false
    }
  }

  isDefaultForHttp(): boolean {
    try {
      return this.isDefaultProtocolClientFn('https') || this.isDefaultProtocolClientFn('http')
    }
    catch {
      return false
    }
  }

  private async detectCurrentMacBrowser(): Promise<InstalledBrowser | null> {
    const plistPath = join(
      this.homeDir,
      'Library',
      'Preferences',
      'com.apple.LaunchServices',
      'com.apple.launchservices.secure.plist',
    )
    let bundleId: string | null = null
    try {
      const { stdout } = await this.runCommandFn('plutil', [
        '-convert',
        'json',
        '-o',
        '-',
        plistPath,
      ])
      bundleId = parseMacLaunchServicesDefaultBundleId(stdout)
    }
    catch {
      bundleId = null
    }

    if (!bundleId)
      bundleId = 'com.apple.Safari'

    if (this.isSelfBrowserId(bundleId))
      return null

    const known = KNOWN_MAC_BROWSERS.find(browser => browser.id.toLowerCase() === bundleId.toLowerCase())
    return {
      id: known?.id ?? bundleId,
      name: known?.name ?? formatFriendlyMacBundleName(bundleId),
    }
  }

  private discoverMacBrowsers(current: InstalledBrowser | null): InstalledBrowser[] {
    const searchRoots = [
      '/Applications',
      join(this.homeDir, 'Applications'),
      '/System/Applications',
      '/System/Volumes/Preboot/Cryptexes/App/System/Applications',
    ]
    const seen = new Map<string, InstalledBrowser>()

    for (const browser of KNOWN_MAC_BROWSERS) {
      if (this.isSelfBrowserId(browser.id))
        continue
      for (const root of searchRoots) {
        const appPath = browser.appNames
          .map(name => join(root, name))
          .find(candidate => this.pathExistsFn(candidate))
        if (appPath) {
          seen.set(browser.id.toLowerCase(), {
            id: browser.id,
            name: browser.name,
            path: appPath,
          })
          break
        }
      }
    }

    if (current && !this.isSelfBrowserId(current.id) && !seen.has(current.id.toLowerCase()))
      seen.set(current.id.toLowerCase(), current)

    return Array.from(seen.values())
  }

  private async detectCurrentLinuxBrowser(): Promise<InstalledBrowser | null> {
    let desktopId: string | null = null
    try {
      const { stdout } = await this.runCommandFn('xdg-settings', ['get', 'default-web-browser'])
      const trimmed = stdout.trim()
      if (LINUX_DESKTOP_ID_RE.test(trimmed))
        desktopId = trimmed
    }
    catch {
      desktopId = null
    }

    if (!desktopId) {
      try {
        const { stdout } = await this.runCommandFn('xdg-mime', ['query', 'default', 'x-scheme-handler/https'])
        const trimmed = stdout.trim()
        if (LINUX_DESKTOP_ID_RE.test(trimmed))
          desktopId = trimmed
      }
      catch {
        desktopId = null
      }
    }

    if (!desktopId || this.isSelfBrowserId(desktopId))
      return null

    const known = KNOWN_LINUX_BROWSERS.find(browser => browser.id.toLowerCase() === desktopId.toLowerCase())
    return {
      id: known?.id ?? desktopId,
      name: known?.name ?? formatFriendlyLinuxDesktopName(desktopId),
    }
  }

  private discoverLinuxBrowsers(current: InstalledBrowser | null): InstalledBrowser[] {
    const searchRoots = [
      join(this.homeDir, '.local', 'share', 'applications'),
      '/usr/share/applications',
      '/usr/local/share/applications',
      '/var/lib/flatpak/exports/share/applications',
    ]
    const seen = new Map<string, InstalledBrowser>()

    for (const browser of KNOWN_LINUX_BROWSERS) {
      if (this.isSelfBrowserId(browser.id))
        continue
      const desktopPath = searchRoots
        .map(root => join(root, browser.id))
        .find(candidate => this.pathExistsFn(candidate))
      if (desktopPath) {
        seen.set(browser.id.toLowerCase(), {
          id: browser.id,
          name: browser.name,
          path: desktopPath,
        })
      }
    }

    if (current && !this.isSelfBrowserId(current.id) && !seen.has(current.id.toLowerCase()))
      seen.set(current.id.toLowerCase(), current)

    return Array.from(seen.values())
  }

  private async detectCurrentWindowsBrowser(): Promise<InstalledBrowser | null> {
    try {
      const { stdout } = await this.runCommandFn('reg', [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice',
        '/v',
        'ProgId',
      ])
      const progId = parseRegQueryValue(stdout, 'ProgId')
      if (!progId || this.isSelfBrowserId(progId))
        return null

      const cmdQuery = await this.runCommandFn('reg', [
        'query',
        `HKCR\\${progId}\\shell\\open\\command`,
        '/ve',
      ])
      const rawCommand = parseRegQueryValue(cmdQuery.stdout)
      const exePath = rawCommand
        ? extractWindowsExecutableFromCommand(rawCommand)
        : null
      if (!exePath || this.isSelfBrowserId(exePath))
        return null

      const name = basename(exePath).replace(/\.exe$/i, '')
      return {
        id: exePath,
        name: name.charAt(0).toUpperCase() + name.slice(1),
        path: exePath,
      }
    }
    catch {
      return null
    }
  }

  private discoverWindowsBrowsers(current: InstalledBrowser | null): InstalledBrowser[] {
    const roots = {
      programFiles: this.env.ProgramFiles || 'C:\\Program Files',
      programFilesX86: this.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      localAppData: this.env.LOCALAPPDATA || join(this.homeDir, 'AppData', 'Local'),
    }
    const seen = new Map<string, InstalledBrowser>()

    for (const browser of KNOWN_WINDOWS_BROWSERS) {
      for (const rel of browser.relPaths) {
        const candidate = `${roots[rel.root]}\\${rel.subpath}`
        if (this.isSelfBrowserId(candidate))
          continue
        if (this.pathExistsFn(candidate)) {
          seen.set(candidate.toLowerCase(), {
            id: candidate,
            name: browser.name,
            path: candidate,
          })
          break
        }
      }
    }

    if (current && !this.isSelfBrowserId(current.id) && !seen.has(current.id.toLowerCase()))
      seen.set(current.id.toLowerCase(), current)

    return Array.from(seen.values())
  }

  private async detectBrowsers(): Promise<{
    currentSystemBrowser: InstalledBrowser | null
    installedBrowsers: InstalledBrowser[]
  }> {
    if (this.platform === 'darwin') {
      const currentSystemBrowser = await this.detectCurrentMacBrowser()
      const installedBrowsers = this.discoverMacBrowsers(currentSystemBrowser)
      this.cachedBrowsers = installedBrowsers
      return { currentSystemBrowser, installedBrowsers }
    }

    if (this.platform === 'linux') {
      const currentSystemBrowser = await this.detectCurrentLinuxBrowser()
      const installedBrowsers = this.discoverLinuxBrowsers(currentSystemBrowser)
      this.cachedBrowsers = installedBrowsers
      return { currentSystemBrowser, installedBrowsers }
    }

    if (this.platform === 'win32') {
      const currentSystemBrowser = await this.detectCurrentWindowsBrowser()
      const installedBrowsers = this.discoverWindowsBrowsers(currentSystemBrowser)
      this.cachedBrowsers = installedBrowsers
      return { currentSystemBrowser, installedBrowsers }
    }

    return { currentSystemBrowser: null, installedBrowsers: [] }
  }

  private resolveSavedOrSuggestedFallback(
    currentSystemBrowser: InstalledBrowser | null,
    installedBrowsers: InstalledBrowser[],
  ): string | null {
    const saved = this.getFallbackBrowserSetting()
    if (saved && !this.isSelfBrowserId(saved))
      return saved
    if (currentSystemBrowser && !this.isSelfBrowserId(currentSystemBrowser.id))
      return currentSystemBrowser.id
    return installedBrowsers[0]?.id ?? null
  }

  async getState(extra: { message?: string, error?: string } = {}): Promise<DefaultAppState> {
    const { currentSystemBrowser, installedBrowsers } = await this.detectBrowsers()
    const isDefaultForHttp = this.isDefaultForHttp()
    const saved = this.getFallbackBrowserSetting()
    const matchedSaved = saved && !this.isSelfBrowserId(saved)
      ? installedBrowsers.find(browser => browser.id.toLowerCase() === saved.toLowerCase())?.id ?? saved
      : null
    const fallbackBrowser = matchedSaved
      ?? (!isDefaultForHttp && currentSystemBrowser
        ? currentSystemBrowser.id
        : null)

    return {
      platform: normalizePlatform(this.platform),
      isPackaged: this.isPackaged,
      isDefaultForHttp,
      currentSystemBrowser,
      installedBrowsers,
      fallbackBrowser,
      ...extra,
    }
  }

  async refreshState(): Promise<DefaultAppState> {
    const state = await this.getState()
    this.onStateChange?.(state)
    return state
  }

  private async registerWindowsCapabilities(): Promise<void> {
    const baseKey = `HKCU\\Software\\Clients\\StartMenuInternet\\${APP_IDENTIFIER}`
    const commandValue = `"${this.execPath}" "%1"`
    const commands: string[][] = [
      [
        'add',
        baseKey,
        '/ve',
        '/t',
        'REG_SZ',
        '/d',
        APP_TITLE,
        '/f',
      ],
      [
        'add',
        `${baseKey}\\Capabilities`,
        '/v',
        'ApplicationName',
        '/t',
        'REG_SZ',
        '/d',
        APP_TITLE,
        '/f',
      ],
      [
        'add',
        `${baseKey}\\Capabilities`,
        '/v',
        'ApplicationDescription',
        '/t',
        'REG_SZ',
        '/d',
        'Desktop manager for GitHub Notifications',
        '/f',
      ],
      [
        'add',
        `${baseKey}\\Capabilities\\URLAssociations`,
        '/v',
        'http',
        '/t',
        'REG_SZ',
        '/d',
        WINDOWS_URL_PROG_ID,
        '/f',
      ],
      [
        'add',
        `${baseKey}\\Capabilities\\URLAssociations`,
        '/v',
        'https',
        '/t',
        'REG_SZ',
        '/d',
        WINDOWS_URL_PROG_ID,
        '/f',
      ],
      [
        'add',
        `${baseKey}\\shell\\open\\command`,
        '/ve',
        '/t',
        'REG_SZ',
        '/d',
        commandValue,
        '/f',
      ],
      [
        'add',
        `HKCU\\Software\\Classes\\${WINDOWS_URL_PROG_ID}`,
        '/ve',
        '/t',
        'REG_SZ',
        '/d',
        `${APP_TITLE} URL`,
        '/f',
      ],
      [
        'add',
        `HKCU\\Software\\Classes\\${WINDOWS_URL_PROG_ID}`,
        '/v',
        'URL Protocol',
        '/t',
        'REG_SZ',
        '/d',
        '',
        '/f',
      ],
      [
        'add',
        `HKCU\\Software\\Classes\\${WINDOWS_URL_PROG_ID}\\shell\\open\\command`,
        '/ve',
        '/t',
        'REG_SZ',
        '/d',
        commandValue,
        '/f',
      ],
      [
        'add',
        'HKCU\\Software\\RegisteredApplications',
        '/v',
        APP_IDENTIFIER,
        '/t',
        'REG_SZ',
        '/d',
        `Software\\Clients\\StartMenuInternet\\${APP_IDENTIFIER}\\Capabilities`,
        '/f',
      ],
    ]

    for (const args of commands)
      await this.runCommandFn('reg', args)
  }

  private async emitState(extra: { message?: string, error?: string } = {}): Promise<DefaultAppState> {
    const state = await this.getState(extra)
    this.onStateChange?.(state)
    return state
  }

  private async registerMacDefaultBrowser(): Promise<DefaultAppState> {
    const t = createTranslator(this.getLocale())
    const httpOk = this.setAsDefaultProtocolClientFn('http')
    // macOS updates both http and https when the user confirms the http prompt;
    // calling https right after can return -54 while the dialog is open.
    try {
      this.setAsDefaultProtocolClientFn('https')
    }
    catch {
      // ignore concurrent LaunchServices prompt error
    }
    return this.emitState(
      httpOk
        ? {
            message: t('settings.defaultApp.msgMacConfirm'),
          }
        : {
            error: t('settings.defaultApp.errMacRequest'),
          },
    )
  }

  private async registerWindowsDefaultBrowser(): Promise<DefaultAppState> {
    const t = createTranslator(this.getLocale())
    try {
      await this.registerWindowsCapabilities()
    }
    catch {
      // continue opening Default Apps settings even if registry write partially fails
    }
    try {
      await this.openExternalRawFn('ms-settings:defaultapps')
    }
    catch {
      // ignore settings launch failure
    }
    return this.emitState({
      message: t('settings.defaultApp.msgWinOpened'),
    })
  }

  private async registerLinuxDefaultBrowser(): Promise<DefaultAppState> {
    const t = createTranslator(this.getLocale())
    const httpOk = this.setAsDefaultProtocolClientFn('http')
    const httpsOk = this.setAsDefaultProtocolClientFn('https')
    if (!httpOk || !httpsOk) {
      try {
        await this.runCommandFn('xdg-settings', ['set', 'default-web-browser', LINUX_INBOX_DESKTOP_ID])
      }
      catch {
        // handled below by checking resulting default status
      }
    }
    return this.emitState(
      this.isDefaultForHttp()
        ? {
            message: t('settings.defaultApp.msgLinuxRegistered'),
          }
        : {
            error: t('settings.defaultApp.errLinuxRegister'),
          },
    )
  }

  async registerAsDefaultGitHubApp(): Promise<DefaultAppState> {
    const t = createTranslator(this.getLocale())
    const { currentSystemBrowser, installedBrowsers } = await this.detectBrowsers()
    const fallback = this.resolveSavedOrSuggestedFallback(currentSystemBrowser, installedBrowsers)
    if (fallback && this.getFallbackBrowserSetting() !== fallback)
      this.setFallbackBrowserSetting(fallback)

    if ((this.platform === 'darwin' || this.platform === 'linux') && !this.isPackaged) {
      return this.emitState({
        error: t('settings.defaultApp.errPackagedRequired'),
      })
    }

    this.ensureDeepLinkProtocolRegistered()

    if (this.platform === 'darwin')
      return this.registerMacDefaultBrowser()
    if (this.platform === 'win32')
      return this.registerWindowsDefaultBrowser()
    if (this.platform === 'linux')
      return this.registerLinuxDefaultBrowser()

    return this.emitState({
      error: t('settings.defaultApp.errUnsupportedPlatform'),
    })
  }

  private async restoreMacFallbackBrowser(targetId: string): Promise<DefaultAppState> {
    const t = createTranslator(this.getLocale())
    if (MAC_BUNDLE_ID_RE.test(targetId) && !this.isSelfBrowserId(targetId)) {
      try {
        await this.runCommandFn('osascript', [
          '-l',
          'JavaScript',
          '-e',
          'ObjC.import("CoreServices"); function run(argv) { return $.LSSetDefaultHandlerForURLScheme("http", argv[0]); }',
          '--',
          targetId,
        ])
        return this.emitState({
          message: t('settings.defaultApp.msgMacRestoreConfirm', {
            browser: formatFriendlyMacBundleName(targetId),
          }),
        })
      }
      catch {
        // Fall back to opening macOS Desktop & Dock settings
      }
    }
    try {
      await this.openExternalRawFn('x-apple.systempreferences:com.apple.Desktop-Settings.extension')
    }
    catch {
      // ignore
    }
    return this.emitState({
      message: t('settings.defaultApp.msgMacSettingsOpened'),
    })
  }

  private async restoreLinuxFallbackBrowser(targetId: string): Promise<DefaultAppState> {
    const t = createTranslator(this.getLocale())
    if (!LINUX_DESKTOP_ID_RE.test(targetId) || this.isSelfBrowserId(targetId)) {
      return this.emitState({
        error: t('settings.defaultApp.errLinuxInvalidDesktop'),
      })
    }
    try {
      await this.runCommandFn('xdg-settings', ['set', 'default-web-browser', targetId])
      await this.runCommandFn('xdg-mime', [
        'default',
        targetId,
        'x-scheme-handler/http',
        'x-scheme-handler/https',
      ])
      return this.emitState({
        message: t('settings.defaultApp.msgLinuxRestored', {
          browser: formatFriendlyLinuxDesktopName(targetId),
        }),
      })
    }
    catch {
      return this.emitState({
        error: t('settings.defaultApp.errLinuxRestore'),
      })
    }
  }

  async restoreFallbackBrowser(): Promise<DefaultAppState> {
    const t = createTranslator(this.getLocale())
    const { currentSystemBrowser, installedBrowsers } = await this.detectBrowsers()
    const targetId = this.resolveSavedOrSuggestedFallback(currentSystemBrowser, installedBrowsers)

    if (this.platform === 'win32') {
      try {
        await this.openExternalRawFn('ms-settings:defaultapps')
      }
      catch {
        // ignore
      }
      return this.emitState({
        message: t('settings.defaultApp.msgWinRestoreOpened'),
      })
    }

    if (!targetId) {
      return this.emitState({
        error: t('settings.defaultApp.errSelectFallbackFirst'),
      })
    }

    if (this.platform === 'darwin')
      return this.restoreMacFallbackBrowser(targetId)
    if (this.platform === 'linux')
      return this.restoreLinuxFallbackBrowser(targetId)

    return this.emitState({
      error: t('settings.defaultApp.errRestoreUnsupported'),
    })
  }

  private async resolveFallbackTarget(): Promise<InstalledBrowser | null> {
    const saved = this.getFallbackBrowserSetting()
    if (saved && !this.isSelfBrowserId(saved)) {
      const cached = this.cachedBrowsers.find(browser => browser.id.toLowerCase() === saved.toLowerCase())
      if (cached)
        return cached
      return {
        id: saved,
        name: saved,
        path: this.platform === 'win32'
          ? saved
          : undefined,
      }
    }

    const { currentSystemBrowser, installedBrowsers } = await this.detectBrowsers()
    if (currentSystemBrowser && !this.isSelfBrowserId(currentSystemBrowser.id))
      return currentSystemBrowser
    const first = installedBrowsers.find(browser => !this.isSelfBrowserId(browser.id))
    return first ?? null
  }

  private buildFallbackLaunchCommand(target: InstalledBrowser | null, url: string): [string, string[]] | null {
    if (this.platform === 'darwin') {
      const bundleId = target && !this.isSelfBrowserId(target.id) && MAC_BUNDLE_ID_RE.test(target.id)
        ? target.id
        : 'com.apple.Safari'
      return [
        'open',
        ['-b', bundleId, url],
      ]
    }

    if (this.platform === 'win32') {
      const exePath = target?.path ?? target?.id
      if (!exePath || this.isSelfBrowserId(exePath))
        return null
      return [
        exePath,
        [url],
      ]
    }

    if (this.platform === 'linux') {
      const desktopId = target?.id
      if (!desktopId || !LINUX_DESKTOP_ID_RE.test(desktopId) || this.isSelfBrowserId(desktopId))
        return null
      return [
        'gtk-launch',
        [desktopId, url],
      ]
    }

    return null
  }

  async openInFallbackBrowser(url: string): Promise<boolean> {
    if (!isHttpUrl(url))
      return false

    const target = await this.resolveFallbackTarget()
    const command = this.buildFallbackLaunchCommand(target, url)
    if (!command)
      return false

    try {
      this.spawnDetachedFn(command[0], command[1])
      return true
    }
    catch {
      return false
    }
  }

  /**
   * Opens an external HTTP(S) URL safely without looping back into Inbox when
   * Inbox is currently registered as the system default HTTP(S) handler.
   */
  async openExternalUrl(url: string): Promise<void> {
    if (!isHttpUrl(url))
      return

    if (this.isDefaultForHttp()) {
      await this.openInFallbackBrowser(url)
      return
    }

    await this.openExternalRawFn(url)
  }

  async routeIncomingUrl(
    rawUrl: string,
    openInInbox: (url: string) => void,
  ): Promise<'opened-in-inbox' | 'opened-fallback' | 'ignored'> {
    const decision = classifyIncomingUrl(rawUrl)
    if (decision.action === 'ignore')
      return 'ignored'

    if (decision.action === 'open-in-inbox') {
      openInInbox(decision.url)
      return 'opened-in-inbox'
    }

    await this.openInFallbackBrowser(decision.url)
    return 'opened-fallback'
  }
}
