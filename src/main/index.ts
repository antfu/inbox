// @env node
import type { AuthStatus, ResolvedLocale } from '../shared/types'
import process from 'node:process'
import { app, BrowserWindow, Menu, session } from 'electron'
import { APP_TITLE, IPC_CHANNELS } from '../shared/constants'
import { createTranslator, resolveAppLocale } from '../shared/i18n'
import { classifyIncomingUrl, extractIncomingUrlFromArgv } from '../shared/url'
import { loadAppIcon } from './app-icon'
import { configureAppDataDir, migrateLegacyDatabaseIfNeeded } from './app-paths'
import { AuthManager, maskToken } from './auth'
import { GITHUB_PARTITION } from './browser-navigation'
import { AppDatabase, applySettingsPatch } from './database'
import { DefaultAppService } from './default-app'
import { createApplicationMenuTemplate } from './devtools'
import { ForgesGitHubClient } from './github-client'
import { registerIpcHandlers } from './ipc'
import { RefinedGitHubExtensionService } from './refined-github-extension'
import { createRefinedGitHubOptionsWindow } from './refined-github-options-window'
import { SummaryService } from './summary-service'
import { SyncService } from './sync-service'
import { UpdateService } from './updater'
import { WindowManager } from './window-manager'

app.setName(APP_TITLE)
const appDataPaths = configureAppDataDir(app)

let db: AppDatabase | null = null
let windowManager: WindowManager | null = null
let syncService: SyncService | null = null
let summaryService: SummaryService | null = null
let updateService: UpdateService | null = null
let refinedGitHubExtensionService: RefinedGitHubExtensionService | null = null
let defaultAppService: DefaultAppService | null = null
let currentClient: ForgesGitHubClient | null = null
let ipcRegistered = false
let rendererReady = false
const pendingIncomingUrls: string[] = []
let currentAuthStatus: AuthStatus = {
  configured: false,
  source: 'none',
  ghCliAvailable: false,
}

function sendToRenderer(channel: string, payload?: unknown): void {
  const wc = windowManager?.mainWindow.webContents
  if (wc && !wc.isDestroyed())
    wc.send(channel, payload)
}

function getSystemLocales(): string[] {
  const preferred = typeof app.getPreferredSystemLanguages === 'function'
    ? app.getPreferredSystemLanguages()
    : []
  const primary = typeof app.getLocale === 'function'
    ? app.getLocale()
    : ''
  return primary
    ? [...preferred, primary]
    : [...preferred]
}

function getResolvedLocale(): ResolvedLocale {
  const language = db?.getSettings().language ?? 'system'
  return resolveAppLocale(language, getSystemLocales())
}

function rebuildApplicationMenu(locale: ResolvedLocale): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(createApplicationMenuTemplate(
    {
      openSettings: () => openSettings(),
      toggleMainDevTools: () => windowManager?.toggleMainDevTools(),
      toggleBrowserDevTools: () => windowManager?.toggleBrowserDevTools(),
      checkForUpdates: () => {
        openSettings()
        void updateService?.checkForUpdates({ manual: true })
      },
    },
    process.platform,
    app.getName(),
    locale,
  )))
}

function syncResolvedLocale(): void {
  const locale = getResolvedLocale()
  rebuildApplicationMenu(locale)
  windowManager?.setLocale(locale)
  sendToRenderer(IPC_CHANNELS.eventLocaleResolved, locale)
}

function openSettings(): void {
  const win = windowManager?.mainWindow
  if (win && !win.isDestroyed()) {
    if (win.isMinimized())
      win.restore()
    win.focus()
    if (!win.webContents.isDestroyed() && !win.webContents.isFocused())
      win.webContents.focus()
  }
  sendToRenderer(IPC_CHANNELS.eventOpenSettings)
}

function updateDockBadge(unreadCount: number): void {
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setBadge(unreadCount > 0
      ? String(unreadCount)
      : '')
  }
}

function focusMainWindow(): void {
  if (windowManager?.mainWindow && !windowManager.mainWindow.isDestroyed()) {
    if (windowManager.mainWindow.isMinimized())
      windowManager.mainWindow.restore()
    windowManager.mainWindow.focus()
  }
}

function flushEarlyFallbackUrls(): void {
  if (!defaultAppService || pendingIncomingUrls.length === 0)
    return
  const remaining: string[] = []
  while (pendingIncomingUrls.length > 0) {
    const rawUrl = pendingIncomingUrls.shift()!
    const route = classifyIncomingUrl(rawUrl)
    if (route.action === 'open-fallback')
      void defaultAppService.openInFallbackBrowser(route.url)
    else if (route.action === 'open-in-inbox')
      remaining.push(rawUrl)
  }
  pendingIncomingUrls.push(...remaining)
}

function flushPendingIncomingUrls(): void {
  if (!defaultAppService || pendingIncomingUrls.length === 0)
    return
  const queued = pendingIncomingUrls.splice(0, pendingIncomingUrls.length)
  for (const rawUrl of queued)
    handleIncomingUrl(rawUrl)
}

async function openExternalGitHubUrlInApp(url: string): Promise<void> {
  if (!windowManager || windowManager.mainWindow.isDestroyed()) {
    if (db && syncService && defaultAppService) {
      rendererReady = false
      pendingIncomingUrls.push(url)
      windowManager = createWindow(db, syncService, defaultAppService)
      await windowManager.loadRenderer()
      rendererReady = true
      flushPendingIncomingUrls()
      return
    }
    pendingIncomingUrls.push(url)
    return
  }

  if (!rendererReady) {
    pendingIncomingUrls.push(url)
    return
  }

  focusMainWindow()
  sendToRenderer(IPC_CHANNELS.eventExternalGitHubUrlOpened, url)
  windowManager.openUrl(url)
}

function handleIncomingUrl(rawUrl: string): void {
  if (!defaultAppService) {
    pendingIncomingUrls.push(rawUrl)
    return
  }
  void defaultAppService.routeIncomingUrl(rawUrl, (url) => {
    void openExternalGitHubUrlInApp(url)
  })
}

function createWindow(
  database: AppDatabase,
  service: SyncService,
  defaultApp: DefaultAppService,
): WindowManager {
  const settings = database.getSettings()
  const layout = database.getWindowLayout()

  const manager = new WindowManager(
    layout,
    settings.theme,
    getResolvedLocale(),
    settings.injectMinimalCss,
    settings.refinedGitHubUserscript,
    {
      onBrowserState: state => sendToRenderer(IPC_CHANNELS.eventBrowserState, state),
      onThemeResolved: theme => sendToRenderer(IPC_CHANNELS.eventThemeResolved, theme),
      onTrafficLightsChanged: visible => sendToRenderer(IPC_CHANNELS.eventTrafficLightsChanged, visible),
      onShortcutMarkDone: () => sendToRenderer(IPC_CHANNELS.eventShortcutMarkDone),
      onShortcutOpenSettings: () => openSettings(),
      onOpenExternalUrl: url => void defaultApp.openExternalUrl(url),
      onWindowFocus: () => {
        void service.syncOnFocus()
        void defaultApp.refreshState()
      },
      onWindowBlur: () => {
        void service.flushPendingRefreshes()
      },
      onWindowResize: (width, height) => {
        const prev = database.getWindowLayout()
        database.saveWindowLayout({ ...prev, width, height })
      },
    },
  )

  manager.mainWindow.on('closed', () => {
    rendererReady = false
    refinedGitHubExtensionService?.closeOptionsWindow()
  })

  return manager
}

async function bootstrap(): Promise<void> {
  if (!db) {
    migrateLegacyDatabaseIfNeeded(appDataPaths)
    db = new AppDatabase(appDataPaths.databasePath)
  }

  const database = db
  const auth = new AuthManager(database, getResolvedLocale)

  if (!defaultAppService) {
    defaultAppService = new DefaultAppService({
      getFallbackBrowser: () => database.getSettings().fallbackBrowser,
      setFallbackBrowser: (browserId) => {
        const next = applySettingsPatch(database.getSettings(), { fallbackBrowser: browserId })
        database.saveSettings(next)
      },
      getLocale: getResolvedLocale,
      onStateChange: state => sendToRenderer(IPC_CHANNELS.eventDefaultAppStateChanged, state),
    })
    defaultAppService.ensureDeepLinkProtocolRegistered()
  }

  flushEarlyFallbackUrls()

  if (!syncService) {
    syncService = new SyncService(database, {
      onNotifications: items => sendToRenderer(IPC_CHANNELS.eventNotificationsUpdated, items),
      onDismissed: entries => sendToRenderer(IPC_CHANNELS.eventDismissedUpdated, entries),
      onSyncStatus: status => sendToRenderer(IPC_CHANNELS.eventSyncStatus, status),
      onUnreadCount: count => updateDockBadge(count),
    })
  }

  if (!summaryService) {
    summaryService = new SummaryService({
      store: database,
      getExternalRateLimits: () => currentClient?.getRateLimitSnapshot(),
    })
  }

  if (!updateService) {
    updateService = new UpdateService({
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      getLocale: getResolvedLocale,
      onStateChange: state => sendToRenderer(IPC_CHANNELS.eventUpdateStateChanged, state),
    })
  }

  if (!refinedGitHubExtensionService) {
    const defaultApp = defaultAppService
    refinedGitHubExtensionService = new RefinedGitHubExtensionService({
      userDataDir: app.getPath('userData'),
      getSession: () => session.fromPartition(GITHUB_PARTITION),
      createOptionsWindow: extensionId => createRefinedGitHubOptionsWindow(
        extensionId,
        url => void defaultApp.openExternalUrl(url),
        getResolvedLocale,
      ),
      onStateChange: state => sendToRenderer(IPC_CHANNELS.eventRefinedGitHubExtensionState, state),
    })
  }

  const service = syncService
  const summaries = summaryService
  const updater = updateService
  const extensionService = refinedGitHubExtensionService
  const defaultApp = defaultAppService
  rendererReady = false
  windowManager = createWindow(database, service, defaultApp)

  // Non-blocking startup install/load of Refined GitHub into persist:github
  void extensionService.syncEnabled(database.getSettings().refinedGitHubExtension)

  const refreshAuthAndGateway = async (): Promise<AuthStatus> => {
    const resolved = await auth.resolveToken()
    if (!resolved.token || resolved.error) {
      currentAuthStatus = {
        configured: false,
        source: resolved.source,
        maskedToken: resolved.token
          ? maskToken(resolved.token)
          : undefined,
        error: resolved.error,
        ghCliAvailable: resolved.ghCliAvailable,
      }
      currentClient = null
      service.setGateway(null)
      summaries.setToken(null)
      return currentAuthStatus
    }

    const client = new ForgesGitHubClient(resolved.token)
    try {
      const viewer = await client.getViewer()
      currentAuthStatus = {
        configured: true,
        source: resolved.source,
        maskedToken: maskToken(resolved.token),
        login: viewer.login,
        avatarUrl: viewer.avatarUrl,
        ghCliAvailable: resolved.ghCliAvailable,
      }
      currentClient = client
      service.setGateway(client)
      summaries.setToken(resolved.token)
      return currentAuthStatus
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      const t = createTranslator(getResolvedLocale())
      currentAuthStatus = {
        configured: false,
        source: resolved.source,
        maskedToken: maskToken(resolved.token),
        error: t('auth.authFailed', { message }),
        ghCliAvailable: resolved.ghCliAvailable,
      }
      currentClient = null
      service.setGateway(null)
      summaries.setToken(null)
      return currentAuthStatus
    }
  }

  if (!ipcRegistered) {
    registerIpcHandlers({
      db: database,
      auth,
      syncService: service,
      summaryService: summaries,
      updateService: updater,
      refinedGitHubExtensionService: extensionService,
      defaultAppService: defaultApp,
      getWindowManager: () => windowManager!,
      refreshAuthAndGateway,
      getAuthStatus: () => ({ ...currentAuthStatus }),
      getResolvedLocale,
      onLanguageChanged: () => syncResolvedLocale(),
    })
    ipcRegistered = true
  }

  rebuildApplicationMenu(getResolvedLocale())

  await refreshAuthAndGateway()
  await windowManager.loadRenderer()
  rendererReady = true
  flushPendingIncomingUrls()
  updater.start()

  const cachedUnread = database.getNotifications().filter(item => item.unread).length
  updateDockBadge(cachedUnread)

  if (currentAuthStatus.configured)
    void service.sync(false)
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
}
else {
  const initialArgvUrl = extractIncomingUrlFromArgv(process.argv)
  if (initialArgvUrl)
    pendingIncomingUrls.push(initialArgvUrl)

  app.on('open-url', (event, url) => {
    event.preventDefault()
    handleIncomingUrl(url)
  })

  app.on('second-instance', (_event, argv) => {
    const incomingUrl = extractIncomingUrlFromArgv(argv)
    if (incomingUrl) {
      handleIncomingUrl(incomingUrl)
      return
    }
    focusMainWindow()
  })

  void app.whenReady().then(async () => {
    if (process.platform === 'darwin') {
      const icon = loadAppIcon()
      if (icon)
        app.dock?.setIcon(icon)
    }

    await bootstrap()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && db && syncService && defaultAppService) {
        rendererReady = false
        windowManager = createWindow(db, syncService, defaultAppService)
        void windowManager.loadRenderer().then(() => {
          rendererReady = true
          flushPendingIncomingUrls()
        })
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin')
      app.quit()
  })

  app.on('before-quit', () => {
    refinedGitHubExtensionService?.closeOptionsWindow()
    updateService?.stop()
    syncService?.stopPolling()
    db?.close()
    db = null
  })
}
