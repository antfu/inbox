// @env node
import type { IpcRendererEvent } from 'electron'
import type {
  AppSettings,
  BrowserBounds,
  BrowserPaneState,
  CustomRule,
  DefaultAppState,
  DismissedEntry,
  HoverPreviewShowPayload,
  IpcApi,
  NotificationContextMenuPayload,
  NotificationItem,
  PinMetaPatch,
  RefinedGitHubExtensionState,
  RepoContextMenuPayload,
  ResolvedLocale,
  SidebarContextMenuAction,
  SyncStatus,
  ThreadSummary,
  UpdateState,
} from '../shared/types'
import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS } from '../shared/constants'

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const api: IpcApi = {
  getInitialState: () => ipcRenderer.invoke(IPC_CHANNELS.getInitialState),
  syncNow: (force = false) => ipcRenderer.invoke(IPC_CHANNELS.syncNow, force),
  enrichItems: (ids: string[]) => ipcRenderer.invoke(IPC_CHANNELS.enrichItems, ids),
  refreshItem: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.refreshItem, id),
  fetchNotificationSummary: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.fetchSummary, id),
  showHoverPreview: (payload: HoverPreviewShowPayload) => ipcRenderer.invoke(IPC_CHANNELS.showHoverPreview, payload),
  updateHoverPreviewSummary: (itemId: string, summary: ThreadSummary | null) => ipcRenderer.invoke(IPC_CHANNELS.updateHoverPreviewSummary, itemId, summary),
  hideHoverPreview: () => ipcRenderer.invoke(IPC_CHANNELS.hideHoverPreview),
  markRead: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.markRead, id),
  markDone: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.markDone, id),
  markManyDone: (ids: string[]) => ipcRenderer.invoke(IPC_CHANNELS.markManyDone, ids),
  unsubscribe: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.unsubscribe, id),
  unsubscribeRepo: (repoFullName: string) => ipcRenderer.invoke(IPC_CHANNELS.unsubscribeRepo, repoFullName),
  togglePin: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.togglePin, id),
  setPinMeta: (id: string, patch: PinMetaPatch) => ipcRenderer.invoke(IPC_CHANNELS.setPinMeta, id, patch),
  setProtectedNotificationIds: (ids: string[]) => ipcRenderer.invoke(IPC_CHANNELS.setProtectedNotificationIds, ids),
  showNotificationContextMenu: (payload: NotificationContextMenuPayload) => ipcRenderer.invoke(IPC_CHANNELS.showNotificationContextMenu, payload),
  showRepoContextMenu: (payload: RepoContextMenuPayload) => ipcRenderer.invoke(IPC_CHANNELS.showRepoContextMenu, payload),
  clearDismissedLog: () => ipcRenderer.invoke(IPC_CHANNELS.clearDismissedLog),
  updateSettings: (partial: Partial<AppSettings>) => ipcRenderer.invoke(IPC_CHANNELS.updateSettings, partial),
  saveCustomRules: (rules: CustomRule[]) => ipcRenderer.invoke(IPC_CHANNELS.saveCustomRules, rules),
  setManualToken: (token: string | null) => ipcRenderer.invoke(IPC_CHANNELS.setManualToken, token),
  refreshAuth: () => ipcRenderer.invoke(IPC_CHANNELS.refreshAuth),
  openUrlInPane: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.openUrlInPane, url),
  closeBrowserPage: () => ipcRenderer.invoke(IPC_CHANNELS.closeBrowserPage),
  openExternalUrl: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.openExternalUrl, url),
  browserNavigate: (action: 'back' | 'forward' | 'reload') => ipcRenderer.invoke(IPC_CHANNELS.browserNavigate, action),
  setBrowserLayout: (bounds: BrowserBounds, visible: boolean) => ipcRenderer.invoke(IPC_CHANNELS.setBrowserLayout, bounds, visible),
  saveSidebarLayout: (sidebarWidth: number) => ipcRenderer.invoke(IPC_CHANNELS.saveSidebarLayout, sidebarWidth),
  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.getUpdateState),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.checkForUpdates),
  downloadUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.downloadUpdate),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.installUpdate),
  reinstallRefinedGitHubExtension: () => ipcRenderer.invoke(IPC_CHANNELS.reinstallRefinedGitHubExtension),
  openRefinedGitHubOptions: () => ipcRenderer.invoke(IPC_CHANNELS.openRefinedGitHubOptions),
  getDefaultAppState: () => ipcRenderer.invoke(IPC_CHANNELS.getDefaultAppState),
  registerAsDefaultGitHubApp: () => ipcRenderer.invoke(IPC_CHANNELS.registerAsDefaultGitHubApp),
  restoreFallbackBrowser: () => ipcRenderer.invoke(IPC_CHANNELS.restoreFallbackBrowser),
  onNotificationsUpdated: cb => subscribe<NotificationItem[]>(IPC_CHANNELS.eventNotificationsUpdated, cb),
  onDismissedUpdated: cb => subscribe<DismissedEntry[]>(IPC_CHANNELS.eventDismissedUpdated, cb),
  onSyncStatus: cb => subscribe<SyncStatus>(IPC_CHANNELS.eventSyncStatus, cb),
  onUpdateStateChanged: cb => subscribe<UpdateState>(IPC_CHANNELS.eventUpdateStateChanged, cb),
  onRefinedGitHubExtensionState: cb => subscribe<RefinedGitHubExtensionState>(IPC_CHANNELS.eventRefinedGitHubExtensionState, cb),
  onDefaultAppStateChanged: cb => subscribe<DefaultAppState>(IPC_CHANNELS.eventDefaultAppStateChanged, cb),
  onExternalGitHubUrlOpened: cb => subscribe<string>(IPC_CHANNELS.eventExternalGitHubUrlOpened, cb),
  onBrowserState: cb => subscribe<BrowserPaneState>(IPC_CHANNELS.eventBrowserState, cb),
  onThemeResolved: cb => subscribe<'light' | 'dark'>(IPC_CHANNELS.eventThemeResolved, cb),
  onLocaleResolved: cb => subscribe<ResolvedLocale>(IPC_CHANNELS.eventLocaleResolved, cb),
  onTrafficLightsChanged: cb => subscribe<boolean>(IPC_CHANNELS.eventTrafficLightsChanged, cb),
  onShortcutMarkDone: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on(IPC_CHANNELS.eventShortcutMarkDone, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.eventShortcutMarkDone, listener)
    }
  },
  onOpenSettings: (cb) => {
    const listener = (): void => cb()
    ipcRenderer.on(IPC_CHANNELS.eventOpenSettings, listener)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.eventOpenSettings, listener)
    }
  },
  onContextMenuAction: cb => subscribe<SidebarContextMenuAction>(IPC_CHANNELS.eventContextMenuAction, cb),
}

contextBridge.exposeInMainWorld('api', api)
