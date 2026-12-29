// @env browser
import type {
  AppSettings,
  AuthStatus,
  BrowserPaneState,
  BulkActionResult,
  CategoryCounts,
  CustomRule,
  DefaultAppState,
  DismissedEntry,
  FilterTab,
  NotificationCategory,
  NotificationItem,
  PinMeta,
  PinMetaPatch,
  RefinedGitHubExtensionState,
  RepoGroup,
  SubjectTypeFilter,
  SyncStatus,
  ThemeMode,
  UpdateState,
} from '../../shared/types'
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { DEFAULT_SETTINGS, GRAPHQL_BATCH_SIZE } from '../../shared/constants'
import {
  countNotificationTabs,
  countSubjectTypes,
  filterNotifications,
  filterNotificationsByRepo,
  groupNotificationsByRepo,
  matchesSubjectType,
  resolveRepoAvatarUrl,
  sortPinnedNotifications,
} from '../../shared/filter'
import { canMarkSelectedItemDone, LeaveRefetchTracker } from '../../shared/leave-refetch'
import { applyOptimisticRules } from '../../shared/optimistic-rules'
import { applyPinMeta } from '../../shared/pin'
import { getRowDisplaySignature } from '../../shared/row-display'
import { createInitialUpdateState } from '../../shared/update'
import { setRendererLocale, useI18n } from './useI18n'

export interface ActionToast {
  id: number
  kind: 'info' | 'warning'
  message: string
  action?: {
    label: string
    type: 'view-dismissed' | 'retry-mark-done'
  }
  failedIds?: string[]
  retrying?: boolean
}

const ACTION_TOAST_AUTO_DISMISS_MS = 5_000

const EMPTY_BROWSER_STATE: BrowserPaneState = {
  url: '',
  title: '',
  loading: false,
  transitioning: false,
  loadError: null,
  canGoBack: false,
  canGoForward: false,
}

function detectMacPlatform(): boolean {
  if (typeof navigator === 'undefined')
    return false
  return /mac/i.test(navigator.platform || navigator.userAgent)
}

function extractCategoryCounts(items: readonly NotificationItem[]): CategoryCounts {
  const counts = countSubjectTypes(items)
  return {
    prs: counts.prs,
    issues: counts.issues,
    security: counts.security,
    others: counts.others,
  }
}

export function useNotifications() {
  const { t } = useI18n()
  const rawNotifications = shallowRef<NotificationItem[]>([])
  const dismissed = shallowRef<DismissedEntry[]>([])
  const settings = shallowRef<AppSettings>({
    ...DEFAULT_SETTINGS,
    rowDisplay: { ...DEFAULT_SETTINGS.rowDisplay },
    presets: { ...DEFAULT_SETTINGS.presets },
    refinedGitHubUserscript: { ...DEFAULT_SETTINGS.refinedGitHubUserscript },
  })
  const customRules = shallowRef<CustomRule[]>([])
  const authStatus = shallowRef<AuthStatus>({ configured: false, source: 'none', ghCliAvailable: false })
  const syncStatus = shallowRef<SyncStatus>({
    syncing: false,
    enriching: false,
    progressPages: 0,
    progressCount: 0,
    dismissedLastSync: 0,
  })
  const updateState = shallowRef<UpdateState>(createInitialUpdateState(''))
  const refinedGitHubExtensionState = shallowRef<RefinedGitHubExtensionState>({
    status: 'disabled',
    enabled: DEFAULT_SETTINGS.refinedGitHubExtension,
  })
  const defaultAppState = shallowRef<DefaultAppState | null>(null)
  const defaultAppBusy = shallowRef(false)
  const browserState = shallowRef<BrowserPaneState>({ ...EMPTY_BROWSER_STATE })
  const resolvedTheme = shallowRef<'light' | 'dark'>('light')
  const lastKnownSystemTheme = shallowRef<'light' | 'dark' | null>(null)
  const defaultHasTrafficLights = detectMacPlatform()
  const hasTrafficLights = shallowRef(defaultHasTrafficLights)

  const activeTab = shallowRef<FilterTab>('repos')
  const subjectType = shallowRef<SubjectTypeFilter>('all')
  const searchQuery = shallowRef('')
  const selectedId = shallowRef<string | null>(null)
  const multiSelectedIds = shallowRef<ReadonlySet<string>>(new Set())
  const multiSelectAnchorId = shallowRef<string | null>(null)
  const selectedDismissedEntry = shallowRef<DismissedEntry | null>(null)
  const selectedBrowserRepo = shallowRef<string | null>(null)
  const selectedRepo = shallowRef<string | null>(null)
  const protectedItemIds = shallowRef<ReadonlySet<string>>(new Set())
  const focusedRepo = shallowRef<string | null>(null)
  const sidebarWidth = shallowRef(360)
  const ready = shallowRef(false)
  const actionToast = shallowRef<ActionToast | null>(null)
  const leaveTracker = new LeaveRefetchTracker()
  const advancingIds = new Set<string>()
  const recentEnrichRequests = new Map<string, number>()
  const LAZY_ENRICH_CLIENT_COOLDOWN_MS = 30_000
  let nextActionToastId = 0
  let actionToastTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  function clearActionToastTimer(): void {
    if (actionToastTimer !== null) {
      clearTimeout(actionToastTimer)
      actionToastTimer = null
    }
  }

  function dismissActionToast(): void {
    clearActionToastTimer()
    actionToast.value = null
  }

  function showActionToast(toast: Omit<ActionToast, 'id'>, autoDismissMs?: number): void {
    clearActionToastTimer()
    const id = ++nextActionToastId
    actionToast.value = { id, ...toast }
    if (autoDismissMs && autoDismissMs > 0) {
      actionToastTimer = setTimeout(() => {
        if (actionToast.value?.id === id)
          actionToast.value = null
        actionToastTimer = null
      }, autoDismissMs)
    }
  }

  function formatNotificationCount(count: number): string {
    return count === 1
      ? t('toast.notificationOne')
      : t('toast.notificationOther', { count })
  }

  function showBulkMarkDoneToast(result: BulkActionResult): void {
    const failedCount = result.failedIds.length
    if (failedCount > 0) {
      const message = result.confirmed > 0
        ? t('toast.markedDonePartial', { confirmed: result.confirmed, failed: failedCount })
        : t('toast.failedMarkDone', {
            notifications: formatNotificationCount(failedCount),
          })
      showActionToast({
        kind: 'warning',
        message,
        action: {
          label: t('toast.retry'),
          type: 'retry-mark-done',
        },
        failedIds: [...result.failedIds],
      })
      return
    }
    if (result.confirmed > 0) {
      showActionToast({
        kind: 'info',
        message: t('toast.markedDone', {
          notifications: formatNotificationCount(result.confirmed),
        }),
      }, ACTION_TOAST_AUTO_DISMISS_MS)
    }
  }

  function triggerRefreshItem(id: string | null): void {
    if (id)
      void window.api.refreshItem(id).catch(() => {})
  }

  const notifications = computed<NotificationItem[]>(() => {
    return applyOptimisticRules(
      rawNotifications.value,
      settings.value,
      customRules.value,
      Date.now(),
      protectedItemIds.value,
    )
  })

  const rawNotificationsById = computed<Map<string, NotificationItem>>(() => {
    const map = new Map<string, NotificationItem>()
    for (const item of rawNotifications.value)
      map.set(item.id, item)
    return map
  })

  const notificationsById = computed<Map<string, NotificationItem>>(() => {
    const map = new Map<string, NotificationItem>()
    for (const item of notifications.value)
      map.set(item.id, item)
    return map
  })

  function enrichVisibleItems(ids: string[]): void {
    if (!authStatus.value.configured || ids.length === 0)
      return
    const now = Date.now()
    const displaySig = getRowDisplaySignature(settings.value.rowDisplay)
    const pending: string[] = []
    for (const id of ids) {
      const item = rawNotificationsById.value.get(id)
      if (!item)
        continue
      const requestKey = `${id}:${item.updatedAt}:${displaySig}`
      const lastSent = recentEnrichRequests.get(requestKey)
      if (lastSent !== undefined && now - lastSent < LAZY_ENRICH_CLIENT_COOLDOWN_MS)
        continue
      recentEnrichRequests.set(requestKey, now)
      pending.push(id)
    }
    if (pending.length === 0)
      return
    if (recentEnrichRequests.size > 1000) {
      for (const [key, ts] of recentEnrichRequests.entries()) {
        if (now - ts >= LAZY_ENRICH_CLIENT_COOLDOWN_MS)
          recentEnrichRequests.delete(key)
      }
    }
    void window.api.enrichItems(pending).catch(() => {})
  }

  function setProtectedItemIds(ids: Iterable<string>): void {
    const next = new Set(ids)
    const previous = protectedItemIds.value
    let unchanged = previous.size === next.size
    if (unchanged) {
      for (const id of next) {
        if (!previous.has(id)) {
          unchanged = false
          break
        }
      }
    }
    if (unchanged)
      return
    protectedItemIds.value = next
    void window.api.setProtectedNotificationIds(Array.from(next)).catch(() => {})
  }

  function clearProtectedItemIds(): void {
    setProtectedItemIds([])
  }

  function collectPendingOptimisticIdsForRepo(repoFullName: string): string[] {
    if (
      !settings.value.autoDismissEnabled
      || settings.value.dryRun
      || syncStatus.value.syncing
      || syncStatus.value.enriching
    ) {
      return []
    }

    const effectiveById = notificationsById.value
    const ids: string[] = []
    for (const raw of rawNotifications.value) {
      if (raw.repoFullName !== repoFullName)
        continue
      const effective = effectiveById.get(raw.id)
      if (!effective || (raw.unread && !effective.unread)) {
        ids.push(raw.id)
        if (ids.length >= GRAPHQL_BATCH_SIZE)
          break
      }
    }
    return ids
  }

  const tabOnlyItems = computed<NotificationItem[]>(() => {
    if (activeTab.value === 'dismissed')
      return []
    const matched = filterNotifications(notifications.value, activeTab.value, '')
    return activeTab.value === 'pinned'
      ? sortPinnedNotifications(matched)
      : matched
  })

  const scopedItems = computed<NotificationItem[]>(() => {
    if (activeTab.value === 'dismissed')
      return []
    if (subjectType.value === 'all')
      return tabOnlyItems.value
    return filterNotifications(tabOnlyItems.value, 'inbox', '', subjectType.value)
  })

  const filteredItems = computed<NotificationItem[]>(() => {
    if (activeTab.value === 'dismissed')
      return []
    if (!searchQuery.value.trim())
      return scopedItems.value
    return filterNotifications(scopedItems.value, 'inbox', searchQuery.value)
  })

  const filteredDismissed = computed<DismissedEntry[]>(() => {
    if (subjectType.value === 'all')
      return dismissed.value
    return dismissed.value.filter(entry => matchesSubjectType(entry, subjectType.value))
  })

  const selectedRepoItems = computed<NotificationItem[]>(() => {
    if (activeTab.value !== 'repos' || !selectedRepo.value)
      return []
    return filterNotificationsByRepo(tabOnlyItems.value, selectedRepo.value)
  })

  const selectedRepoSearchItems = computed<NotificationItem[]>(() => {
    if (selectedRepoItems.value.length === 0)
      return []
    if (!searchQuery.value.trim())
      return selectedRepoItems.value
    return filterNotifications(selectedRepoItems.value, 'inbox', searchQuery.value)
  })

  const repoGroups = computed<RepoGroup[]>(() => {
    if (activeTab.value !== 'repos')
      return []
    return groupNotificationsByRepo(filteredItems.value)
  })

  const activeRepoGroup = computed<RepoGroup | null>(() => {
    if (activeTab.value !== 'repos' || !selectedRepo.value)
      return null
    const existing = repoGroups.value.find(group => group.repoFullName === selectedRepo.value)
    if (existing && subjectType.value === 'all')
      return existing
    if (existing) {
      return {
        ...existing,
        categoryCounts: extractCategoryCounts(selectedRepoSearchItems.value),
      }
    }
    const fallbackItem = selectedRepoItems.value[0]
    if (!fallbackItem)
      return null
    return {
      repoFullName: fallbackItem.repoFullName,
      repoOwner: fallbackItem.repoOwner,
      repoName: fallbackItem.repoName,
      repoOwnerAvatarUrl: resolveRepoAvatarUrl(fallbackItem.repoOwner, fallbackItem.repoOwnerAvatarUrl),
      items: [],
      unreadCount: 0,
      categoryCounts: extractCategoryCounts(selectedRepoSearchItems.value),
    }
  })

  const isRepoListView = computed<boolean>(() => {
    return activeTab.value === 'repos'
      && activeRepoGroup.value === null
  })

  const visibleItems = computed<NotificationItem[]>(() => {
    if (activeTab.value === 'dismissed')
      return []
    if (activeTab.value === 'repos')
      return activeRepoGroup.value?.items ?? []
    return filteredItems.value
  })

  const selectedNotification = computed<NotificationItem | null>(() => {
    if (!selectedId.value)
      return null
    return notificationsById.value.get(selectedId.value) ?? null
  })

  const canMarkDoneChord = computed<boolean>(() => {
    return canMarkSelectedItemDone(
      settings.value.openNotificationsIn,
      browserState.value,
      selectedNotification.value,
    )
  })

  const activeBrowserTarget = computed(() => {
    const item = selectedNotification.value
    if (item) {
      return {
        title: item.title,
        repoFullName: item.repoFullName,
        subjectKind: item.subjectKind,
        subjectNumber: item.subjectNumber,
        state: item.enrichment?.state,
        url: item.subjectUrl,
      }
    }
    const entry = selectedDismissedEntry.value
    if (entry) {
      return {
        title: entry.title,
        repoFullName: entry.repoFullName,
        subjectKind: entry.subjectKind,
        subjectNumber: entry.subjectNumber,
        url: entry.subjectUrl,
      }
    }
    const repo = selectedBrowserRepo.value
    if (repo) {
      return {
        title: repo,
        repoFullName: repo,
        subjectKind: 'repo' as const,
        url: `https://github.com/${repo}`,
      }
    }
    return null
  })

  const highlightedRepo = computed<string | null>(() => {
    const groups = repoGroups.value
    if (groups.length === 0)
      return null
    if (focusedRepo.value && groups.some(group => group.repoFullName === focusedRepo.value))
      return focusedRepo.value
    const activeNotificationRepo = selectedNotification.value?.repoFullName
    if (activeNotificationRepo && groups.some(group => group.repoFullName === activeNotificationRepo))
      return activeNotificationRepo
    return null
  })

  function clearMultiSelect(): void {
    if (multiSelectedIds.value.size > 0)
      multiSelectedIds.value = new Set()
    multiSelectAnchorId.value = null
  }

  watch(activeTab, (tab) => {
    clearMultiSelect()
    if (tab !== 'repos')
      selectedRepo.value = null
  })

  watch(selectedRepo, (repo) => {
    clearMultiSelect()
    if (!repo)
      clearProtectedItemIds()
  })

  watch(visibleItems, (items) => {
    if (multiSelectedIds.value.size === 0)
      return
    const visibleSet = new Set(items.map(item => item.id))
    let changed = false
    const next = new Set<string>()
    for (const id of multiSelectedIds.value) {
      if (visibleSet.has(id))
        next.add(id)
      else
        changed = true
    }
    if (changed)
      multiSelectedIds.value = next
    if (next.size === 0 || (multiSelectAnchorId.value && !visibleSet.has(multiSelectAnchorId.value)))
      multiSelectAnchorId.value = null
  })

  watch([activeTab, subjectType], () => {
    triggerRefreshItem(leaveTracker.leaveCurrent())
  })

  watch([
    tabOnlyItems,
    () => syncStatus.value.syncing,
  ], () => {
    if (!selectedRepo.value || activeTab.value !== 'repos' || syncStatus.value.syncing)
      return
    if (!tabOnlyItems.value.some(item => item.repoFullName === selectedRepo.value))
      selectedRepo.value = null
  })

  watch(notificationsById, (byId) => {
    if (selectedId.value && !advancingIds.has(selectedId.value) && !byId.has(selectedId.value)) {
      leaveTracker.cancelItem(selectedId.value)
      selectedId.value = null
    }
  })

  const counts = computed(() => {
    const tabCounts = countNotificationTabs(notifications.value, subjectType.value)
    return {
      ...tabCounts,
      dismissed: filteredDismissed.value.length,
    }
  })

  const subjectTypeCounts = computed(() => {
    if (activeTab.value === 'dismissed')
      return countSubjectTypes(dismissed.value)
    if (activeTab.value === 'repos' && selectedRepo.value)
      return countSubjectTypes(selectedRepoItems.value)
    return countSubjectTypes(tabOnlyItems.value)
  })

  function applyDocumentTheme(theme: 'light' | 'dark'): void {
    resolvedTheme.value = theme
    document.documentElement.classList.toggle('dark', theme === 'dark')
  }

  watch(
    [
      ready,
      () => settings.value.theme,
      resolvedTheme,
    ],
    ([isReady, theme, resolved]) => {
      if (isReady && theme === 'system')
        lastKnownSystemTheme.value = resolved
    },
  )

  function getSystemTheme(): 'light' | 'dark' {
    if (lastKnownSystemTheme.value !== null)
      return lastKnownSystemTheme.value
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
    }
    return 'light'
  }

  function toggleTheme(): void {
    const nextTheme: 'light' | 'dark' = resolvedTheme.value === 'dark'
      ? 'light'
      : 'dark'
    const target: ThemeMode = nextTheme === getSystemTheme()
      ? 'system'
      : nextTheme
    void updateSettings({ theme: target })
  }

  function selectTab(tab: FilterTab): void {
    clearMultiSelect()
    if (tab === 'repos' && activeTab.value === 'repos' && selectedRepo.value) {
      closeRepo()
      return
    }
    activeTab.value = tab
  }

  function focusRepo(repoFullName: string): void {
    focusedRepo.value = repoFullName
  }

  function openRepo(repoFullName: string, category?: NotificationCategory): void {
    clearMultiSelect()
    if (selectedNotification.value && selectedNotification.value.repoFullName !== repoFullName)
      triggerRefreshItem(leaveTracker.leaveCurrent())
    focusedRepo.value = repoFullName
    const visibleRepoIds = new Set<string>()
    for (const item of notifications.value) {
      if (item.repoFullName === repoFullName)
        visibleRepoIds.add(item.id)
    }
    setProtectedItemIds(visibleRepoIds)
    if (category)
      subjectType.value = category
    selectedRepo.value = repoFullName
    const pendingIds = collectPendingOptimisticIdsForRepo(repoFullName)
    if (pendingIds.length > 0)
      enrichVisibleItems(pendingIds)
  }

  function toggleSubjectType(category: NotificationCategory): void {
    subjectType.value = subjectType.value === category
      ? 'all'
      : category
  }

  function closeRepo(): void {
    clearMultiSelect()
    triggerRefreshItem(leaveTracker.leaveCurrent())
    if (selectedRepo.value)
      focusedRepo.value = selectedRepo.value
    selectedRepo.value = null
  }

  function beginOptimisticTransition(url: string): void {
    const currentUrl = browserState.value.url
    const sameDocument = Boolean(currentUrl) && currentUrl.split('#')[0] === url.split('#')[0]
    if (!sameDocument || browserState.value.loadError !== null) {
      browserState.value = {
        ...browserState.value,
        url,
        loading: true,
        transitioning: true,
        loadError: null,
      }
    }
  }

  async function openInBrowserPane(url: string): Promise<void> {
    beginOptimisticTransition(url)
    await window.api.openUrlInPane(url)
  }

  async function clearBrowserPaneIfOpen(): Promise<void> {
    if (!browserState.value.url)
      return
    browserState.value = { ...EMPTY_BROWSER_STATE }
    await window.api.closeBrowserPage()
  }

  async function openNotificationUrl(url: string): Promise<void> {
    if (settings.value.openNotificationsIn === 'system') {
      await clearBrowserPaneIfOpen()
      await window.api.openExternalUrl(url)
      return
    }
    await openInBrowserPane(url)
  }

  async function closeBrowserPage(): Promise<void> {
    triggerRefreshItem(leaveTracker.leaveCurrent())
    selectedId.value = null
    selectedDismissedEntry.value = null
    selectedBrowserRepo.value = null
    browserState.value = { ...EMPTY_BROWSER_STATE }
    await window.api.closeBrowserPage()
  }

  async function selectNotification(
    item: NotificationItem,
    options: { openExternal?: boolean } = {},
  ): Promise<void> {
    clearMultiSelect()
    const useSystemBrowser = settings.value.openNotificationsIn === 'system'
    triggerRefreshItem(useSystemBrowser
      ? leaveTracker.leaveCurrent()
      : leaveTracker.selectItem(item, browserState.value))
    selectedId.value = item.id
    selectedDismissedEntry.value = null
    selectedBrowserRepo.value = null
    focusedRepo.value = item.repoFullName

    if (useSystemBrowser && options.openExternal === false) {
      await clearBrowserPaneIfOpen()
      return
    }

    await openNotificationUrl(item.subjectUrl)
    if (item.unread) {
      rawNotifications.value = rawNotifications.value.map(n => (n.id === item.id
        ? { ...n, unread: false }
        : n))
      void window.api.markRead(item.id)
    }
  }

  async function openDismissedEntry(entry: DismissedEntry): Promise<void> {
    triggerRefreshItem(leaveTracker.leaveCurrent())
    selectedId.value = null
    selectedDismissedEntry.value = entry
    selectedBrowserRepo.value = null
    await openNotificationUrl(entry.subjectUrl)
  }

  async function openRepoHomepage(repoFullName: string): Promise<void> {
    triggerRefreshItem(leaveTracker.leaveCurrent())
    selectedId.value = null
    selectedDismissedEntry.value = null
    selectedBrowserRepo.value = repoFullName
    await openInBrowserPane(`https://github.com/${repoFullName}`)
  }

  function findNextAfter(id: string): NotificationItem | null {
    const list = visibleItems.value
    const idx = list.findIndex(item => item.id === id)
    if (idx === -1)
      return list[0] ?? null
    return list[idx + 1] ?? list[idx - 1] ?? null
  }

  function clearSelectedRepoIfEmpty(repoFullName: string | undefined): void {
    if (!repoFullName || selectedRepo.value !== repoFullName)
      return
    if (!tabOnlyItems.value.some(item => item.repoFullName === repoFullName))
      selectedRepo.value = null
  }

  async function removeAndAdvance(
    id: string,
    advance: boolean,
    persist: (id: string) => Promise<void>,
  ): Promise<void> {
    leaveTracker.cancelItem(id)
    const nextItem = advance && selectedId.value === id
      ? findNextAfter(id)
      : null
    const removedRepo = notificationsById.value.get(id)?.repoFullName
      ?? rawNotificationsById.value.get(id)?.repoFullName
    if (selectedId.value === id)
      advancingIds.add(id)
    try {
      rawNotifications.value = rawNotifications.value.filter(n => n.id !== id)
      clearSelectedRepoIfEmpty(removedRepo)
      await persist(id)

      if (selectedId.value === id) {
        if (nextItem && notificationsById.value.has(nextItem.id))
          await selectNotification(nextItem, { openExternal: false })
        else
          selectedId.value = null
      }
    }
    finally {
      advancingIds.delete(id)
      if (selectedId.value === id && !notificationsById.value.has(id))
        selectedId.value = null
    }
  }

  function toggleMultiSelect(item: NotificationItem): void {
    const list = visibleItems.value
    if (!list.some(entry => entry.id === item.id))
      return

    const current = multiSelectedIds.value
    if (current.size === 0) {
      const next = new Set<string>()
      const activeId = selectedId.value
      if (activeId && activeId !== item.id && list.some(entry => entry.id === activeId))
        next.add(activeId)
      next.add(item.id)
      multiSelectedIds.value = next
      multiSelectAnchorId.value = item.id
      return
    }

    const next = new Set(current)
    if (next.has(item.id)) {
      next.delete(item.id)
      if (next.size === 0) {
        multiSelectAnchorId.value = null
      }
      else if (multiSelectAnchorId.value === item.id) {
        let lastId: string | null = null
        for (const id of next)
          lastId = id
        multiSelectAnchorId.value = lastId
      }
    }
    else {
      next.add(item.id)
      multiSelectAnchorId.value = item.id
    }
    multiSelectedIds.value = next
  }

  function selectMultiRange(item: NotificationItem, additive = false): void {
    const list = visibleItems.value
    const targetIndex = list.findIndex(entry => entry.id === item.id)
    if (targetIndex === -1)
      return

    const anchorId = multiSelectAnchorId.value ?? selectedId.value
    const anchorIndex = anchorId
      ? list.findIndex(entry => entry.id === anchorId)
      : -1

    if (anchorIndex === -1) {
      const next = additive
        ? new Set(multiSelectedIds.value)
        : new Set<string>()
      next.add(item.id)
      multiSelectedIds.value = next
      multiSelectAnchorId.value = item.id
      return
    }

    const start = Math.min(anchorIndex, targetIndex)
    const end = Math.max(anchorIndex, targetIndex)
    const next = additive
      ? new Set(multiSelectedIds.value)
      : new Set<string>()
    for (let i = start; i <= end; i++)
      next.add(list[i].id)
    multiSelectedIds.value = next
    multiSelectAnchorId.value = anchorId
  }

  function selectAllVisible(): void {
    const list = visibleItems.value
    if (list.length === 0) {
      clearMultiSelect()
      return
    }
    multiSelectedIds.value = new Set(list.map(item => item.id))
    if (!multiSelectAnchorId.value || !list.some(item => item.id === multiSelectAnchorId.value))
      multiSelectAnchorId.value = list[0].id
  }

  async function persistMarkManyDone(ids: string[]): Promise<BulkActionResult> {
    try {
      return await window.api.markManyDone(ids)
    }
    catch {
      return { confirmed: 0, failedIds: ids }
    }
  }

  async function markSelectedDone(): Promise<void> {
    const selected = multiSelectedIds.value
    if (selected.size === 0)
      return

    const ids = visibleItems.value
      .filter(item => selected.has(item.id))
      .map(item => item.id)
    clearMultiSelect()
    if (ids.length === 0)
      return

    leaveTracker.cancelItems(ids)
    const idSet = new Set(ids)
    const clearingSelected = selectedId.value !== null && idSet.has(selectedId.value)
    rawNotifications.value = rawNotifications.value.filter(n => !idSet.has(n.id))
    if (selectedRepo.value)
      clearSelectedRepoIfEmpty(selectedRepo.value)

    if (clearingSelected) {
      selectedId.value = null
      await clearBrowserPaneIfOpen()
    }

    const result = await persistMarkManyDone(ids)
    if (!disposed)
      showBulkMarkDoneToast(result)
  }

  async function markDone(id: string, advance = true): Promise<void> {
    await removeAndAdvance(id, advance, targetId => window.api.markDone(targetId))
  }

  async function markRepoDone(repoFullName: string): Promise<void> {
    const ids = filteredItems.value
      .filter(i => i.repoFullName === repoFullName)
      .map(i => i.id)
    if (ids.length === 0)
      return

    leaveTracker.cancelItems(ids)
    const idSet = new Set(ids)
    const clearingSelected = selectedId.value !== null && idSet.has(selectedId.value)
    rawNotifications.value = rawNotifications.value.filter(n => !idSet.has(n.id))
    clearSelectedRepoIfEmpty(repoFullName)

    const result = await persistMarkManyDone(ids)

    if (clearingSelected)
      selectedId.value = null
    if (!disposed)
      showBulkMarkDoneToast(result)
  }

  async function retryMarkDone(failedIds: string[]): Promise<void> {
    if (failedIds.length === 0)
      return
    const current = actionToast.value
    if (!current || current.retrying)
      return
    actionToast.value = { ...current, retrying: true }

    const result = await persistMarkManyDone(failedIds)

    if (!disposed)
      showBulkMarkDoneToast(result)
  }

  function runActionToastAction(): void {
    const current = actionToast.value
    if (!current?.action)
      return
    if (current.action.type === 'view-dismissed') {
      selectTab('dismissed')
      dismissActionToast()
      return
    }
    if (current.action.type === 'retry-mark-done' && current.failedIds?.length)
      void retryMarkDone(current.failedIds)
  }

  async function unsubscribe(id: string, advance = true): Promise<void> {
    await removeAndAdvance(id, advance, targetId => window.api.unsubscribe(targetId))
  }

  async function unsubscribeRepo(repoFullName: string): Promise<void> {
    const normalized = repoFullName.trim().toLowerCase()
    if (!normalized)
      return

    const ids = rawNotifications.value
      .filter(item => item.repoFullName.toLowerCase() === normalized)
      .map(item => item.id)

    if (ids.length > 0) {
      leaveTracker.cancelItems(ids)
      const idSet = new Set(ids)
      const clearingSelected = selectedId.value !== null && idSet.has(selectedId.value)
      rawNotifications.value = rawNotifications.value.filter(n => !idSet.has(n.id))
      if (clearingSelected)
        selectedId.value = null
    }
    if (selectedRepo.value?.toLowerCase() === normalized)
      selectedRepo.value = null

    await window.api.unsubscribeRepo(repoFullName)
  }

  async function togglePin(id: string): Promise<void> {
    const nextPinned = await window.api.togglePin(id)
    rawNotifications.value = rawNotifications.value.map(n => (n.id === id
      ? applyPinMeta(n, nextPinned
          ? { priority: n.pinPriority ?? 'none', note: n.pinNote ?? '' }
          : undefined)
      : n))
  }

  async function setPinMeta(id: string, patch: PinMetaPatch): Promise<PinMeta> {
    const meta = await window.api.setPinMeta(id, patch)
    rawNotifications.value = rawNotifications.value.map(n => (n.id === id
      ? applyPinMeta(n, meta)
      : n))
    return meta
  }

  async function syncNow(force = false): Promise<void> {
    await window.api.syncNow(force)
  }

  async function updateSettings(partial: Partial<AppSettings>): Promise<void> {
    settings.value = await window.api.updateSettings(partial)
  }

  async function saveCustomRules(rules: CustomRule[]): Promise<void> {
    customRules.value = await window.api.saveCustomRules(rules)
  }

  async function setManualToken(token: string | null): Promise<void> {
    authStatus.value = await window.api.setManualToken(token)
  }

  async function refreshAuth(): Promise<void> {
    authStatus.value = await window.api.refreshAuth()
  }

  async function clearDismissedLog(): Promise<void> {
    await window.api.clearDismissedLog()
    dismissed.value = []
  }

  async function checkForUpdates(): Promise<void> {
    updateState.value = await window.api.checkForUpdates()
  }

  async function downloadUpdate(): Promise<void> {
    updateState.value = await window.api.downloadUpdate()
  }

  async function installUpdate(): Promise<void> {
    await window.api.installUpdate()
  }

  async function reinstallRefinedGitHubExtension(): Promise<void> {
    refinedGitHubExtensionState.value = await window.api.reinstallRefinedGitHubExtension()
  }

  async function openRefinedGitHubOptions(): Promise<void> {
    await window.api.openRefinedGitHubOptions()
  }

  function applyDefaultAppState(state: DefaultAppState): void {
    defaultAppState.value = state
    if (state.fallbackBrowser !== settings.value.fallbackBrowser && state.fallbackBrowser !== null) {
      settings.value = {
        ...settings.value,
        fallbackBrowser: state.fallbackBrowser,
      }
    }
  }

  async function refreshDefaultAppState(): Promise<void> {
    if (typeof window.api.getDefaultAppState !== 'function')
      return
    try {
      applyDefaultAppState(await window.api.getDefaultAppState())
    }
    catch {
      // ignore transient IPC errors
    }
  }

  async function registerAsDefaultGitHubApp(): Promise<void> {
    if (defaultAppBusy.value || typeof window.api.registerAsDefaultGitHubApp !== 'function')
      return
    defaultAppBusy.value = true
    try {
      applyDefaultAppState(await window.api.registerAsDefaultGitHubApp())
    }
    finally {
      defaultAppBusy.value = false
    }
  }

  async function restoreFallbackBrowser(): Promise<void> {
    if (defaultAppBusy.value || typeof window.api.restoreFallbackBrowser !== 'function')
      return
    defaultAppBusy.value = true
    try {
      applyDefaultAppState(await window.api.restoreFallbackBrowser())
    }
    finally {
      defaultAppBusy.value = false
    }
  }

  const unsubscribers: Array<() => void> = []

  function subscribeOptionalEvents(live: Set<string>): void {
    if (typeof window.api.onLocaleResolved === 'function') {
      unsubscribers.push(
        window.api.onLocaleResolved((locale) => {
          live.add('locale')
          setRendererLocale(locale)
        }),
      )
    }

    if (typeof window.api.onTrafficLightsChanged === 'function') {
      unsubscribers.push(
        window.api.onTrafficLightsChanged((visible) => {
          live.add('trafficLights')
          hasTrafficLights.value = visible
        }),
      )
    }

    if (typeof window.api.onDefaultAppStateChanged === 'function') {
      unsubscribers.push(
        window.api.onDefaultAppStateChanged((state) => {
          applyDefaultAppState(state)
        }),
      )
    }

    if (typeof window.api.onExternalGitHubUrlOpened === 'function') {
      unsubscribers.push(
        window.api.onExternalGitHubUrlOpened((url) => {
          clearMultiSelect()
          triggerRefreshItem(leaveTracker.leaveCurrent())
          selectedId.value = null
          selectedDismissedEntry.value = null
          selectedBrowserRepo.value = null
          beginOptimisticTransition(url)
        }),
      )
    }
  }

  onMounted(async () => {
    void window.api.setProtectedNotificationIds([]).catch(() => {})
    const live = new Set<string>()

    unsubscribers.push(
      window.api.onNotificationsUpdated((items) => {
        live.add('notifications')
        rawNotifications.value = items
      }),
      window.api.onDismissedUpdated((entries) => {
        live.add('dismissed')
        dismissed.value = entries
      }),
      window.api.onSyncStatus((status) => {
        const wasActive = syncStatus.value.syncing || syncStatus.value.enriching
        const isActive = status.syncing || status.enriching
        live.add('syncStatus')
        syncStatus.value = status
        if (wasActive && !isActive && status.dismissedLastSync > 0) {
          showActionToast({
            kind: 'info',
            message: t('toast.autoDismissed', {
              notifications: formatNotificationCount(status.dismissedLastSync),
            }),
            action: activeTab.value !== 'dismissed'
              ? {
                  label: t('toast.view'),
                  type: 'view-dismissed',
                }
              : undefined,
          }, ACTION_TOAST_AUTO_DISMISS_MS)
        }
      }),
      window.api.onUpdateStateChanged((state) => {
        live.add('updateState')
        updateState.value = state
      }),
      window.api.onRefinedGitHubExtensionState((state) => {
        live.add('refinedGitHubExtensionState')
        refinedGitHubExtensionState.value = state
      }),
      window.api.onBrowserState((state) => {
        live.add('browserState')
        browserState.value = state
        triggerRefreshItem(leaveTracker.onBrowserState(state))
      }),
      window.api.onThemeResolved((theme) => {
        live.add('theme')
        applyDocumentTheme(theme)
      }),
      window.api.onShortcutMarkDone(() => {
        const item = selectedNotification.value
        if (item && canMarkDoneChord.value)
          void markDone(item.id, true)
      }),
    )

    subscribeOptionalEvents(live)

    const initial = await window.api.getInitialState()
    if (disposed)
      return

    if (!live.has('notifications'))
      rawNotifications.value = initial.notifications
    if (!live.has('dismissed'))
      dismissed.value = initial.dismissed
    settings.value = initial.settings
    customRules.value = initial.customRules
    authStatus.value = initial.authStatus
    if (!live.has('syncStatus'))
      syncStatus.value = initial.syncStatus
    if (!live.has('updateState'))
      updateState.value = initial.updateState ?? await window.api.getUpdateState()
    if (!live.has('refinedGitHubExtensionState') && initial.refinedGitHubExtensionState)
      refinedGitHubExtensionState.value = initial.refinedGitHubExtensionState
    if (!live.has('browserState'))
      browserState.value = initial.browserState
    sidebarWidth.value = initial.layout.sidebarWidth
    if (!live.has('trafficLights')) {
      hasTrafficLights.value = typeof initial.hasTrafficLights === 'boolean'
        ? initial.hasTrafficLights
        : defaultHasTrafficLights
    }
    if (!live.has('theme'))
      applyDocumentTheme(initial.resolvedTheme)
    if (!live.has('locale') && initial.resolvedLocale)
      setRendererLocale(initial.resolvedLocale)
    ready.value = true
  })

  onBeforeUnmount(() => {
    disposed = true
    clearActionToastTimer()
    protectedItemIds.value = new Set()
    void window.api.setProtectedNotificationIds([]).catch(() => {})
    for (const off of unsubscribers)
      off()
  })

  return {
    ready,
    actionToast,
    notifications,
    dismissed,
    settings,
    customRules,
    authStatus,
    syncStatus,
    updateState,
    refinedGitHubExtensionState,
    defaultAppState,
    defaultAppBusy,
    browserState,
    resolvedTheme,
    hasTrafficLights,
    activeTab,
    subjectType,
    searchQuery,
    selectedId,
    multiSelectedIds,
    selectedNotification,
    canMarkDoneChord,
    activeBrowserTarget,
    sidebarWidth,
    filteredItems,
    filteredDismissed,
    visibleItems,
    repoGroups,
    activeRepoGroup,
    isRepoListView,
    highlightedRepo,
    counts,
    subjectTypeCounts,
    selectTab,
    focusRepo,
    openRepo,
    toggleSubjectType,
    openRepoHomepage,
    closeRepo,
    closeBrowserPage,
    selectNotification,
    toggleMultiSelect,
    selectMultiRange,
    selectAllVisible,
    clearMultiSelect,
    openDismissedEntry,
    markDone,
    markSelectedDone,
    markRepoDone,
    unsubscribe,
    unsubscribeRepo,
    togglePin,
    setPinMeta,
    syncNow,
    enrichVisibleItems,
    updateSettings,
    toggleTheme,
    saveCustomRules,
    setManualToken,
    refreshAuth,
    clearDismissedLog,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    reinstallRefinedGitHubExtension,
    openRefinedGitHubOptions,
    refreshDefaultAppState,
    registerAsDefaultGitHubApp,
    restoreFallbackBrowser,
    dismissActionToast,
    runActionToastAction,
  }
}
