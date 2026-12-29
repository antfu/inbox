// @env node
import type {
  AppSettings,
  AuthStatus,
  BrowserBounds,
  CustomRule,
  HoverPreviewShowPayload,
  HoverPreviewShowStatus,
  InitialStatePayload,
  NotificationContextMenuPayload,
  PinMetaPatch,
  RepoContextMenuPayload,
  ResolvedLocale,
  SidebarContextMenuAction,
  ThreadSummary,
} from '../shared/types'
import type { AuthManager } from './auth'
import type { AppDatabase } from './database'
import type { DefaultAppService } from './default-app'
import type { RefinedGitHubExtensionService } from './refined-github-extension'
import type { SummaryService } from './summary-service'
import type { SyncService } from './sync-service'
import type { UpdateService } from './updater'
import type { WindowManager } from './window-manager'
import { clipboard, ipcMain } from 'electron'
import { IPC_CHANNELS } from '../shared/constants'
import { getSummaryCacheKey } from '../shared/hover-preview'
import { isHttpUrl } from '../shared/url'
import { createItemContextMenuTemplate, createRepoContextMenuTemplate } from './context-menus'
import { applySettingsPatch } from './database'

export interface IpcDependencies {
  db: AppDatabase
  auth: AuthManager
  syncService: SyncService
  summaryService: SummaryService
  updateService: UpdateService
  refinedGitHubExtensionService: RefinedGitHubExtensionService
  defaultAppService: DefaultAppService
  getWindowManager: () => WindowManager
  refreshAuthAndGateway: () => Promise<AuthStatus>
  getAuthStatus: () => AuthStatus
  getResolvedLocale: () => ResolvedLocale
  onLanguageChanged: () => void
}

export function registerIpcHandlers(deps: IpcDependencies): void {
  const {
    db,
    auth,
    syncService,
    summaryService,
    updateService,
    refinedGitHubExtensionService,
    defaultAppService,
    getWindowManager,
  } = deps

  ipcMain.handle(IPC_CHANNELS.getInitialState, (): InitialStatePayload => {
    const windowManager = getWindowManager()
    return {
      notifications: syncService.getNotifications(),
      dismissed: db.getDismissedLog(),
      settings: db.getSettings(),
      customRules: db.getCustomRules(),
      authStatus: deps.getAuthStatus(),
      syncStatus: syncService.getStatus(),
      updateState: updateService.getState(),
      refinedGitHubExtensionState: refinedGitHubExtensionService.getState(),
      layout: db.getWindowLayout(),
      browserState: windowManager.getBrowserState(),
      resolvedTheme: windowManager.getResolvedTheme(),
      resolvedLocale: deps.getResolvedLocale(),
      hasTrafficLights: windowManager.hasTrafficLights(),
    }
  })

  ipcMain.handle(IPC_CHANNELS.syncNow, async (_event, force = false) => {
    await syncService.sync(Boolean(force), { bypassThrottle: true })
  })

  ipcMain.handle(IPC_CHANNELS.enrichItems, async (_event, ids: string[]) => {
    if (Array.isArray(ids) && ids.length > 0)
      await syncService.enrichItems(ids)
  })

  ipcMain.handle(IPC_CHANNELS.setProtectedNotificationIds, (_event, ids: string[]) => {
    if (!Array.isArray(ids)) {
      syncService.setProtectedNotificationIds([])
      return
    }
    syncService.setProtectedNotificationIds(ids)
  })

  ipcMain.handle(IPC_CHANNELS.refreshItem, (_event, id: string) => {
    syncService.queueRefreshItem(id)
  })

  ipcMain.handle(IPC_CHANNELS.fetchSummary, async (_event, id: string): Promise<ThreadSummary | null> => {
    const item = syncService.getNotifications().find(n => n.id === id) ?? db.getNotification(id)
    if (!item)
      return null
    return summaryService.fetchSummary(item)
  })

  ipcMain.handle(IPC_CHANNELS.showHoverPreview, async (_event, payload: HoverPreviewShowPayload): Promise<HoverPreviewShowStatus> => {
    const windowManager = getWindowManager()
    const { item, anchor } = payload
    const cacheKey = getSummaryCacheKey(item)
    if (!cacheKey) {
      await windowManager.showHoverPreview(item, anchor, null, false)
      return 'not-enrichable'
    }

    const cached = summaryService.getCachedSummary(item)
    if (cached) {
      await windowManager.showHoverPreview(item, anchor, cached, false)
      return 'cached'
    }

    const canFetch = summaryService.canFetchSummary(item)
    await windowManager.showHoverPreview(item, anchor, null, canFetch)
    return canFetch ? 'needs-fetch' : 'unavailable'
  })

  ipcMain.handle(IPC_CHANNELS.updateHoverPreviewSummary, async (_event, itemId: string, summary: ThreadSummary | null) => {
    await getWindowManager().updateHoverPreviewSummary(itemId, summary)
  })

  ipcMain.handle(IPC_CHANNELS.hideHoverPreview, () => {
    getWindowManager().hideHoverPreview()
  })

  ipcMain.handle(IPC_CHANNELS.markRead, async (_event, id: string) => {
    await syncService.markRead(id)
  })

  ipcMain.handle(IPC_CHANNELS.markDone, async (_event, id: string) => {
    await syncService.markDone(id)
  })

  ipcMain.handle(IPC_CHANNELS.markManyDone, async (_event, ids: string[]) => {
    return syncService.markManyDone(ids)
  })

  ipcMain.handle(IPC_CHANNELS.unsubscribe, async (_event, id: string) => {
    await syncService.unsubscribe(id)
  })

  ipcMain.handle(IPC_CHANNELS.unsubscribeRepo, async (_event, repoFullName: string) => {
    await syncService.unsubscribeRepo(repoFullName)
  })

  ipcMain.handle(IPC_CHANNELS.togglePin, (_event, id: string) => {
    const nextPinned = syncService.togglePin(id)
    const settings = db.getSettings()
    if (settings.autoDismissEnabled) {
      if (settings.dryRun)
        syncService.reEvaluateDryRunBadges()
      else if (!nextPinned)
        void syncService.autoDismissCached()
    }
    return nextPinned
  })

  ipcMain.handle(IPC_CHANNELS.setPinMeta, (_event, id: string, patch: PinMetaPatch) => {
    const meta = syncService.setPinMeta(id, patch ?? {})
    const settings = db.getSettings()
    if (settings.autoDismissEnabled && settings.dryRun)
      syncService.reEvaluateDryRunBadges()
    return meta
  })

  const sendContextMenuAction = (action: SidebarContextMenuAction): void => {
    const wc = getWindowManager().mainWindow.webContents
    if (!wc.isDestroyed())
      wc.send(IPC_CHANNELS.eventContextMenuAction, action)
  }

  const openSafeExternalUrl = (url: string): void => {
    if (isHttpUrl(url))
      void defaultAppService.openExternalUrl(url)
  }

  ipcMain.handle(IPC_CHANNELS.showNotificationContextMenu, (_event, payload: NotificationContextMenuPayload) => {
    const windowManager = getWindowManager()
    const template = createItemContextMenuTemplate(payload, {
      markDone: id => sendContextMenuAction({ type: 'mark-done', id }),
      togglePin: id => sendContextMenuAction({ type: 'toggle-pin', id }),
      setPinPriority: (id, priority) => sendContextMenuAction({ type: 'set-pin-priority', id, priority }),
      editPinNote: id => sendContextMenuAction({ type: 'edit-pin-note', id }),
      unsubscribe: id => sendContextMenuAction({ type: 'unsubscribe', id }),
      openExternal: openSafeExternalUrl,
      copyUrl: url => clipboard.writeText(url),
      inspectElement: (x, y) => windowManager.inspectElement(x, y),
    }, deps.getResolvedLocale())
    windowManager.showContextMenu(template)
  })

  ipcMain.handle(IPC_CHANNELS.showRepoContextMenu, (_event, payload: RepoContextMenuPayload) => {
    const windowManager = getWindowManager()
    const template = createRepoContextMenuTemplate(payload, {
      openRepository: repoFullName => sendContextMenuAction({ type: 'open-repo', repoFullName }),
      openExternal: openSafeExternalUrl,
      copyUrl: url => clipboard.writeText(url),
      markAllDone: repoFullName => sendContextMenuAction({ type: 'mark-repo-done', repoFullName }),
      unsubscribeRepo: repoFullName => sendContextMenuAction({ type: 'unsubscribe-repo', repoFullName }),
      inspectElement: (x, y) => windowManager.inspectElement(x, y),
    }, deps.getResolvedLocale())
    windowManager.showContextMenu(template)
  })

  ipcMain.handle(IPC_CHANNELS.clearDismissedLog, () => {
    db.clearDismissedLog()
    getWindowManager().mainWindow.webContents.send(IPC_CHANNELS.eventDismissedUpdated, [])
  })

  ipcMain.handle(IPC_CHANNELS.updateSettings, (_event, partial: Partial<AppSettings>): AppSettings => {
    const next = applySettingsPatch(db.getSettings(), partial)
    db.saveSettings(next)

    const windowManager = getWindowManager()
    if (partial.theme !== undefined)
      windowManager.setThemeMode(next.theme)
    if (partial.language !== undefined)
      deps.onLanguageChanged()
    if (partial.injectMinimalCss !== undefined)
      windowManager.setInjectMinimalCss(next.injectMinimalCss)
    if (partial.refinedGitHubExtension !== undefined)
      void refinedGitHubExtensionService.syncEnabled(next.refinedGitHubExtension)
    if (partial.refinedGitHubUserscript !== undefined)
      windowManager.setRefinedGitHubUserscript(next.refinedGitHubUserscript)
    if (partial.fallbackBrowser !== undefined)
      void defaultAppService.refreshState()

    if (partial.autoDismissEnabled !== undefined || partial.dryRun !== undefined || partial.presets !== undefined) {
      syncService.reEvaluateDryRunBadges()
      if (next.autoDismissEnabled && !next.dryRun)
        void syncService.autoDismissCached()
    }
    return next
  })

  ipcMain.handle(IPC_CHANNELS.saveCustomRules, (_event, rules: CustomRule[]): CustomRule[] => {
    db.saveCustomRules(rules)
    syncService.reEvaluateDryRunBadges()
    const settings = db.getSettings()
    if (settings.autoDismissEnabled && !settings.dryRun)
      void syncService.autoDismissCached()
    return rules
  })

  ipcMain.handle(IPC_CHANNELS.setManualToken, async (_event, token: string | null): Promise<AuthStatus> => {
    auth.saveManualToken(token)
    const status = await deps.refreshAuthAndGateway()
    if (status.configured)
      void syncService.sync(true)
    return status
  })

  ipcMain.handle(IPC_CHANNELS.refreshAuth, async (): Promise<AuthStatus> => {
    const status = await deps.refreshAuthAndGateway()
    if (status.configured)
      void syncService.sync(true)
    return status
  })

  ipcMain.handle(IPC_CHANNELS.openUrlInPane, (_event, url: string) => {
    getWindowManager().openUrl(url)
  })

  ipcMain.handle(IPC_CHANNELS.closeBrowserPage, () => {
    getWindowManager().closePage()
  })

  ipcMain.handle(IPC_CHANNELS.openExternalUrl, async (_event, url: string) => {
    if (isHttpUrl(url))
      await defaultAppService.openExternalUrl(url)
  })

  ipcMain.handle(IPC_CHANNELS.browserNavigate, (_event, action: 'back' | 'forward' | 'reload') => {
    getWindowManager().navigate(action)
  })

  ipcMain.handle(IPC_CHANNELS.setBrowserLayout, (_event, bounds: BrowserBounds, visible: boolean) => {
    getWindowManager().setBrowserLayout(bounds, visible)
  })

  ipcMain.handle(IPC_CHANNELS.saveSidebarLayout, (_event, sidebarWidth: number) => {
    const current = db.getWindowLayout()
    db.saveWindowLayout({
      ...current,
      sidebarWidth: Math.round(sidebarWidth),
    })
  })

  ipcMain.handle(IPC_CHANNELS.getUpdateState, () => {
    return updateService.getState()
  })

  ipcMain.handle(IPC_CHANNELS.checkForUpdates, async () => {
    return updateService.checkForUpdates({ manual: true })
  })

  ipcMain.handle(IPC_CHANNELS.downloadUpdate, async () => {
    return updateService.downloadUpdate()
  })

  ipcMain.handle(IPC_CHANNELS.installUpdate, () => {
    updateService.installUpdate()
  })

  ipcMain.handle(IPC_CHANNELS.reinstallRefinedGitHubExtension, async () => {
    if (!db.getSettings().refinedGitHubExtension)
      return refinedGitHubExtensionService.getState()
    return refinedGitHubExtensionService.reinstall()
  })

  ipcMain.handle(IPC_CHANNELS.openRefinedGitHubOptions, async () => {
    return refinedGitHubExtensionService.openOptions()
  })

  ipcMain.handle(IPC_CHANNELS.getDefaultAppState, async () => {
    return defaultAppService.getState()
  })

  ipcMain.handle(IPC_CHANNELS.registerAsDefaultGitHubApp, async () => {
    return defaultAppService.registerAsDefaultGitHubApp()
  })

  ipcMain.handle(IPC_CHANNELS.restoreFallbackBrowser, async () => {
    return defaultAppService.restoreFallbackBrowser()
  })
}
