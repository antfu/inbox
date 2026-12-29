// @env node
import type { ResolvedLocale, UpdateState } from '../shared/types'
import type { GitHubReleasePayload } from '../shared/update'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import {
  APP_REPO_NAME,
  APP_REPO_OWNER,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_INITIAL_CHECK_DELAY_MS,
} from '../shared/constants'
import { createTranslator } from '../shared/i18n'
import {
  buildReleaseTagUrl,
  createInitialUpdateState,
  formatReleaseNotes,
  isNewerVersion,
  isUnsignedMacUpdateError,
  normalizeVersion,
  pickInstallerAsset,
  pickMacDmgAsset,
} from '../shared/update'

interface AutoUpdaterUpdateInfo {
  version: string
  releaseNotes?: string | Array<{ version?: string, note?: string | null }> | null
}

interface AutoUpdaterProgressInfo {
  percent: number
  transferred: number
  total: number
}

export interface AutoUpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  setFeedURL: (options: { provider: 'github', owner: string, repo: string }) => void
  checkForUpdates: () => Promise<{ updateInfo?: AutoUpdaterUpdateInfo } | null>
  downloadUpdate: () => Promise<string[]>
  quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void
  on: {
    (event: 'download-progress', listener: (info: AutoUpdaterProgressInfo) => void): unknown
    (event: 'update-downloaded', listener: (info: AutoUpdaterUpdateInfo) => void): unknown
    (event: 'error', listener: (error: Error) => void): unknown
  }
}

export interface UpdateServiceOptions {
  currentVersion: string
  isPackaged: boolean
  platform?: NodeJS.Platform
  arch?: string
  resourcesPath?: string
  repoOwner?: string
  repoName?: string
  autoCheck?: boolean
  initialCheckDelayMs?: number
  checkIntervalMs?: number
  fetchFn?: typeof fetch
  loadAutoUpdater?: () => Promise<AutoUpdaterLike | null>
  getLocale?: () => ResolvedLocale
  onStateChange?: (state: UpdateState) => void
}

// Match electron-updater's package-type marker written by electron-builder.
function linuxInstallerExtension(resourcesPath?: string): 'AppImage' | 'deb' | 'rpm' | null {
  if (process.env.APPIMAGE)
    return 'AppImage'
  if (!resourcesPath)
    return null
  try {
    const type = readFileSync(join(resourcesPath, 'package-type'), 'utf8').trim()
    return type === 'deb' || type === 'rpm'
      ? type
      : null
  }
  catch {
    return null
  }
}

async function defaultLoadAutoUpdater(): Promise<AutoUpdaterLike | null> {
  const mod = await import('electron-updater')
  const maybeDefault = (mod as { default?: { autoUpdater?: AutoUpdaterLike } }).default
  return (mod.autoUpdater as AutoUpdaterLike | undefined) ?? maybeDefault?.autoUpdater ?? null
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim())
    return error.message.trim()
  const str = String(error ?? '').trim()
  return str || 'Failed to check for updates.'
}

function cloneState(state: UpdateState): UpdateState {
  return state.progress
    ? {
        ...state,
        progress: { ...state.progress },
      }
    : { ...state }
}

export class UpdateService {
  private readonly currentVersion: string
  private readonly isPackaged: boolean
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly resourcesPath?: string
  private readonly repoOwner: string
  private readonly repoName: string
  private readonly autoCheck: boolean
  private readonly initialCheckDelayMs: number
  private readonly checkIntervalMs: number
  private readonly fetchFn: typeof fetch
  private readonly loadAutoUpdaterFn: () => Promise<AutoUpdaterLike | null>
  private readonly getLocale: () => ResolvedLocale
  private readonly onStateChange?: (state: UpdateState) => void

  private state: UpdateState
  private autoUpdater: AutoUpdaterLike | null = null
  private autoUpdaterConfigured = false
  private cachedEtag: string | null = null
  private cachedRelease: GitHubReleasePayload | null = null
  private inFlightCheck: Promise<UpdateState> | null = null
  private inFlightManual = false
  private inFlightDownload: Promise<UpdateState> | null = null
  private initialTimer: ReturnType<typeof setTimeout> | null = null
  private intervalTimer: ReturnType<typeof setInterval> | null = null
  private started = false

  constructor(options: UpdateServiceOptions) {
    this.currentVersion = normalizeVersion(options.currentVersion)
    this.isPackaged = options.isPackaged
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.resourcesPath = 'resourcesPath' in options
      ? options.resourcesPath
      : process.resourcesPath
    this.repoOwner = options.repoOwner ?? APP_REPO_OWNER
    this.repoName = options.repoName ?? APP_REPO_NAME
    this.autoCheck = options.autoCheck ?? options.isPackaged
    this.initialCheckDelayMs = options.initialCheckDelayMs ?? UPDATE_INITIAL_CHECK_DELAY_MS
    this.checkIntervalMs = options.checkIntervalMs ?? UPDATE_CHECK_INTERVAL_MS
    this.fetchFn = options.fetchFn ?? fetch
    this.loadAutoUpdaterFn = options.loadAutoUpdater ?? defaultLoadAutoUpdater
    this.getLocale = options.getLocale ?? (() => 'en')
    this.onStateChange = options.onStateChange
    this.state = createInitialUpdateState(this.currentVersion)
  }

  getState(): UpdateState {
    return cloneState(this.state)
  }

  start(): void {
    if (!this.autoCheck || this.started)
      return

    this.started = true
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null
      void this.checkForUpdates({ manual: false })
      this.intervalTimer = setInterval(() => {
        void this.checkForUpdates({ manual: false })
      }, this.checkIntervalMs)
    }, this.initialCheckDelayMs)
  }

  stop(): void {
    this.started = false
    if (this.initialTimer !== null) {
      clearTimeout(this.initialTimer)
      this.initialTimer = null
    }
    if (this.intervalTimer !== null) {
      clearInterval(this.intervalTimer)
      this.intervalTimer = null
    }
  }

  async checkForUpdates(options?: { manual?: boolean }): Promise<UpdateState> {
    const manual = options?.manual ?? true
    if (this.state.status === 'downloading' || this.state.status === 'downloaded')
      return this.getState()

    if (this.inFlightCheck) {
      if (manual)
        this.inFlightManual = true
      return this.inFlightCheck
    }

    this.inFlightManual = manual
    const promise = this.runCheck().finally(() => {
      this.inFlightCheck = null
      this.inFlightManual = false
    })
    this.inFlightCheck = promise
    return promise
  }

  async downloadUpdate(): Promise<UpdateState> {
    if (this.inFlightDownload)
      return this.inFlightDownload
    if (this.state.status === 'downloaded')
      return this.getState()
    if (this.state.status !== 'available' || !this.state.canAutoInstall || !this.autoUpdater)
      return this.getState()

    const promise = this.runDownload(this.autoUpdater).finally(() => {
      this.inFlightDownload = null
    })
    this.inFlightDownload = promise
    return promise
  }

  installUpdate(): void {
    if (this.state.status !== 'downloaded' || !this.autoUpdater)
      return
    this.autoUpdater.quitAndInstall(false, true)
  }

  private setState(next: UpdateState): UpdateState {
    this.state = cloneState(next)
    this.onStateChange?.(this.getState())
    return this.getState()
  }

  private async ensureAutoUpdater(): Promise<AutoUpdaterLike | null> {
    if (this.autoUpdaterConfigured)
      return this.autoUpdater

    const updater = await this.loadAutoUpdaterFn()
    this.autoUpdaterConfigured = true
    if (!updater)
      return null

    const linuxPackageType = this.platform === 'linux'
      ? linuxInstallerExtension(this.resourcesPath)
      : null
    updater.autoDownload = false
    // DEB/RPM installs invoke pkexec/sudo; require explicit "Restart to update" rather than prompting on normal quit.
    updater.autoInstallOnAppQuit = linuxPackageType !== 'deb' && linuxPackageType !== 'rpm'
    updater.setFeedURL({
      provider: 'github',
      owner: this.repoOwner,
      repo: this.repoName,
    })

    updater.on('download-progress', (info) => {
      if (this.state.status !== 'downloading')
        return
      const percent = Number.isFinite(info.percent)
        ? Math.max(0, Math.min(100, Math.round(info.percent)))
        : 0
      this.setState({
        ...this.state,
        status: 'downloading',
        progress: {
          percent,
          transferred: Math.max(0, info.transferred || 0),
          total: Math.max(0, info.total || 0),
        },
      })
    })

    updater.on('update-downloaded', (info) => {
      const version = info.version
        ? normalizeVersion(info.version)
        : this.state.latestVersion
      this.setState({
        ...this.state,
        status: 'downloaded',
        latestVersion: version,
        releaseNotes: formatReleaseNotes(info.releaseNotes) ?? this.state.releaseNotes,
        progress: undefined,
        canAutoInstall: true,
        error: undefined,
      })
    })

    // Attach an error listener so EventEmitter never throws an uncaught error;
    // active promises handle errors via try/catch in runCheck / runDownload.
    updater.on('error', () => {})

    this.autoUpdater = updater
    return updater
  }

  private async runCheck(): Promise<UpdateState> {
    const previousState = this.getState()
    this.setState({
      ...previousState,
      status: 'checking',
      error: undefined,
    })

    if (this.isPackaged) {
      const autoResult = await this.tryAutoUpdaterCheck()
      if (autoResult)
        return autoResult
    }

    return this.checkViaGitHubReleases(previousState)
  }

  private async tryAutoUpdaterCheck(): Promise<UpdateState | null> {
    try {
      const updater = await this.ensureAutoUpdater()
      if (!updater)
        return null

      const result = await updater.checkForUpdates()
      const version = result?.updateInfo?.version
      if (!version)
        return null

      const latestVersion = normalizeVersion(version)
      const checkedAt = new Date().toISOString()
      const releaseUrl = buildReleaseTagUrl(latestVersion, this.repoOwner, this.repoName)

      if (isNewerVersion(latestVersion, this.currentVersion)) {
        return this.setState({
          status: 'available',
          currentVersion: this.currentVersion,
          latestVersion,
          releaseUrl,
          releaseNotes: formatReleaseNotes(result.updateInfo?.releaseNotes),
          canAutoInstall: true,
          checkedAt,
        })
      }

      return this.setState({
        status: 'up-to-date',
        currentVersion: this.currentVersion,
        latestVersion,
        releaseUrl,
        canAutoInstall: false,
        checkedAt,
      })
    }
    catch {
      return null
    }
  }

  private async fetchLatestReleaseFromGitHub(): Promise<GitHubReleasePayload | null> {
    const url = `https://api.github.com/repos/${this.repoOwner}/${this.repoName}/releases/latest`
    const headers: Record<string, string> = {
      'Accept': 'application/vnd.github+json',
      'User-Agent': `Inbox/${this.currentVersion}`,
    }
    if (this.cachedEtag)
      headers['If-None-Match'] = this.cachedEtag

    const response = await this.fetchFn(url, { headers })

    if (response.status === 304)
      return this.cachedRelease

    if (response.status === 404)
      return null

    if (!response.ok)
      throw new Error(`GitHub Releases request failed (${response.status})`)

    const etag = response.headers.get('etag')
    if (etag)
      this.cachedEtag = etag

    const payload = await response.json() as GitHubReleasePayload
    this.cachedRelease = payload
    return payload
  }

  private buildStateFromGitHubRelease(
    release: GitHubReleasePayload | null,
    checkedAt: string,
  ): UpdateState {
    if (!release?.tag_name) {
      return {
        status: 'up-to-date',
        currentVersion: this.currentVersion,
        canAutoInstall: false,
        checkedAt,
      }
    }

    const latestVersion = normalizeVersion(release.tag_name)
    const releaseUrl = release.html_url || buildReleaseTagUrl(latestVersion, this.repoOwner, this.repoName)
    const extension = this.platform === 'linux'
      ? linuxInstallerExtension(this.resourcesPath)
      : null
    const downloadAsset = pickInstallerAsset(release.assets ?? [], this.platform, this.arch, extension)

    if (isNewerVersion(latestVersion, this.currentVersion)) {
      return {
        status: 'available',
        currentVersion: this.currentVersion,
        latestVersion,
        releaseUrl,
        releaseNotes: formatReleaseNotes(release.body),
        downloadUrl: downloadAsset?.browser_download_url,
        canAutoInstall: false,
        checkedAt,
      }
    }

    return {
      status: 'up-to-date',
      currentVersion: this.currentVersion,
      latestVersion,
      releaseUrl,
      canAutoInstall: false,
      checkedAt,
    }
  }

  private async checkViaGitHubReleases(previousState: UpdateState): Promise<UpdateState> {
    try {
      const release = await this.fetchLatestReleaseFromGitHub()
      const checkedAt = new Date().toISOString()
      return this.setState(this.buildStateFromGitHubRelease(release, checkedAt))
    }
    catch (error) {
      if (!this.inFlightManual)
        return this.setState(previousState)

      return this.setState({
        status: 'error',
        currentVersion: this.currentVersion,
        canAutoInstall: false,
        error: formatErrorMessage(error),
        checkedAt: new Date().toISOString(),
      })
    }
  }

  private async runDownload(updater: AutoUpdaterLike): Promise<UpdateState> {
    const beforeDownload = this.getState()
    this.setState({
      ...beforeDownload,
      status: 'downloading',
      progress: {
        percent: 0,
        transferred: 0,
        total: 0,
      },
      error: undefined,
    })

    try {
      await updater.downloadUpdate()
      if (this.state.status !== 'downloaded') {
        return this.setState({
          ...this.state,
          status: 'downloaded',
          progress: undefined,
          canAutoInstall: true,
          error: undefined,
        })
      }
      return this.getState()
    }
    catch (error) {
      if (this.platform === 'darwin' && isUnsignedMacUpdateError(error))
        return this.fallbackAfterUnsignedDownload(beforeDownload)

      return this.setState({
        ...beforeDownload,
        status: 'error',
        progress: undefined,
        error: formatErrorMessage(error),
      })
    }
  }

  private async fallbackAfterUnsignedDownload(beforeDownload: UpdateState): Promise<UpdateState> {
    let downloadUrl = beforeDownload.downloadUrl
    let releaseUrl = beforeDownload.releaseUrl

    try {
      const release = await this.fetchLatestReleaseFromGitHub()
      if (release) {
        releaseUrl = release.html_url || releaseUrl
        if (this.platform === 'darwin')
          downloadUrl = pickMacDmgAsset(release.assets ?? [], this.arch)?.browser_download_url ?? downloadUrl
      }
    }
    catch {
      // Preserve existing release URL even if GitHub Releases lookup fails.
    }

    const t = createTranslator(this.getLocale())
    return this.setState({
      ...beforeDownload,
      status: 'available',
      releaseUrl,
      downloadUrl,
      progress: undefined,
      canAutoInstall: false,
      error: t('settings.updates.unsignedError'),
    })
  }
}
