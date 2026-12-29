import type {
  BrowserPaneState,
  BulkActionResult,
  DismissedEntry,
  InitialStatePayload,
  NotificationItem,
  OpenNotificationsIn,
  SyncStatus,
} from '../../shared/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, defineComponent, h, nextTick } from 'vue'
import { DEFAULT_SETTINGS } from '../../shared/constants'
import { createInitialUpdateState } from '../../shared/update'
import { useNotifications } from './useNotifications'

function makeItem(id: string, overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id,
    repoOwner: 'antfu',
    repoName: 'inbox',
    repoFullName: 'antfu/inbox',
    title: `Notification ${id}`,
    reason: 'mention',
    unread: true,
    subjectKind: 'pull_request',
    subjectNumber: Number(id),
    subjectUrl: `https://github.com/antfu/inbox/pull/${id}`,
    updatedAt: '2026-12-29T00:00:00.000Z',
    pinned: false,
    ...overrides,
  }
}

function makeEmptyBrowserState(url = ''): BrowserPaneState {
  return {
    url,
    title: '',
    loading: false,
    transitioning: false,
    loadError: null,
    canGoBack: false,
    canGoForward: false,
  }
}

const noopRenderer = createRenderer<Record<string, unknown>, Record<string, unknown>>({
  patchProp: () => {},
  insert: () => {},
  remove: () => {},
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  setText: () => {},
  setElementText: () => {},
  parentNode: () => null,
  nextSibling: () => null,
})

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0)
    cleanups.pop()!()
  vi.unstubAllGlobals()
})

async function mountNotifications(options: {
  openNotificationsIn: OpenNotificationsIn
  notifications: NotificationItem[]
  browserUrl?: string
}) {
  let shortcutMarkDoneHandler: (() => void) | null = null
  let externalGitHubUrlOpenedHandler: ((url: string) => void) | null = null
  let syncStatusHandler: ((status: SyncStatus) => void) | null = null

  const api = {
    getInitialState: vi.fn<() => Promise<InitialStatePayload>>().mockResolvedValue({
      notifications: options.notifications,
      dismissed: [],
      settings: {
        ...DEFAULT_SETTINGS,
        openNotificationsIn: options.openNotificationsIn,
      },
      customRules: [],
      authStatus: { configured: true, source: 'manual', ghCliAvailable: false },
      syncStatus: {
        syncing: false,
        enriching: false,
        progressPages: 0,
        progressCount: 0,
        dismissedLastSync: 0,
      },
      updateState: createInitialUpdateState('0.2.2'),
      refinedGitHubExtensionState: { status: 'disabled', enabled: false },
      layout: { width: 1440, height: 900, sidebarWidth: 360 },
      browserState: makeEmptyBrowserState(options.browserUrl ?? ''),
      resolvedTheme: 'light',
      resolvedLocale: 'en',
      hasTrafficLights: false,
    }),
    openUrlInPane: vi.fn().mockResolvedValue(undefined),
    closeBrowserPage: vi.fn().mockResolvedValue(undefined),
    openExternalUrl: vi.fn().mockResolvedValue(undefined),
    markRead: vi.fn().mockResolvedValue(undefined),
    markDone: vi.fn().mockResolvedValue(undefined),
    markManyDone: vi.fn<(ids: string[]) => Promise<BulkActionResult>>().mockImplementation(async ids => ({
      confirmed: ids.length,
      failedIds: [],
    })),
    unsubscribe: vi.fn().mockResolvedValue(undefined),
    refreshItem: vi.fn().mockResolvedValue(undefined),
    setProtectedNotificationIds: vi.fn().mockResolvedValue(undefined),
    onNotificationsUpdated: vi.fn(() => () => {}),
    onDismissedUpdated: vi.fn(() => () => {}),
    onSyncStatus: vi.fn((cb: (status: SyncStatus) => void) => {
      syncStatusHandler = cb
      return () => {
        syncStatusHandler = null
      }
    }),
    onUpdateStateChanged: vi.fn(() => () => {}),
    onRefinedGitHubExtensionState: vi.fn(() => () => {}),
    onBrowserState: vi.fn(() => () => {}),
    onThemeResolved: vi.fn(() => () => {}),
    onShortcutMarkDone: vi.fn((cb: () => void) => {
      shortcutMarkDoneHandler = cb
      return () => {
        shortcutMarkDoneHandler = null
      }
    }),
    onTrafficLightsChanged: vi.fn(() => () => {}),
    onExternalGitHubUrlOpened: vi.fn((cb: (url: string) => void) => {
      externalGitHubUrlOpenedHandler = cb
      return () => {
        externalGitHubUrlOpenedHandler = null
      }
    }),
  }

  vi.stubGlobal('window', { api })
  vi.stubGlobal('document', {
    documentElement: {
      classList: {
        toggle: vi.fn(),
      },
    },
  })

  let state!: ReturnType<typeof useNotifications>
  const app = noopRenderer.createApp(defineComponent({
    setup() {
      state = useNotifications()
      return () => h('div')
    },
  }))
  app.mount({})
  cleanups.push(() => app.unmount())

  await vi.waitFor(() => {
    expect(state.ready.value).toBe(true)
  })
  // Switch to inbox tab so visibleItems lists notifications directly without repo grouping
  state.selectTab('inbox')

  return {
    state,
    api,
    triggerShortcutMarkDone: () => shortcutMarkDoneHandler?.(),
    triggerExternalGitHubUrlOpened: (url: string) => externalGitHubUrlOpenedHandler?.(url),
    emitSyncStatus: (status: SyncStatus) => syncStatusHandler?.(status),
  }
}

describe('useNotifications system browser mode', () => {
  it('moves selection without opening external browser or calling closeBrowserPage when pane is empty', async () => {
    const first = makeItem('1')
    const second = makeItem('2')
    const { state, api } = await mountNotifications({
      openNotificationsIn: 'system',
      notifications: [first, second],
    })

    await state.selectNotification(first, { openExternal: false })
    expect(state.selectedId.value).toBe(first.id)
    expect(api.openExternalUrl).not.toHaveBeenCalled()
    expect(api.openUrlInPane).not.toHaveBeenCalled()
    expect(api.closeBrowserPage).not.toHaveBeenCalled()
    expect(api.markRead).not.toHaveBeenCalled()

    await state.selectNotification(first)
    expect(api.openExternalUrl).toHaveBeenCalledWith(first.subjectUrl)
    expect(api.closeBrowserPage).not.toHaveBeenCalled()
    expect(api.markRead).toHaveBeenCalledWith(first.id)
  })

  it('closes an already-open embedded page before opening externally and supports Alt+X + auto-advance without stealing focus', async () => {
    const first = makeItem('1')
    const second = makeItem('2')
    const { state, api, triggerShortcutMarkDone } = await mountNotifications({
      openNotificationsIn: 'system',
      notifications: [first, second],
      browserUrl: 'https://github.com/antfu/inbox',
    })

    await state.selectNotification(first)
    expect(api.closeBrowserPage).toHaveBeenCalledTimes(1)
    expect(api.openExternalUrl).toHaveBeenCalledTimes(1)
    expect(api.openExternalUrl).toHaveBeenCalledWith(first.subjectUrl)
    expect(state.browserState.value.url).toBe('')
    expect(state.canMarkDoneChord.value).toBe(true)

    triggerShortcutMarkDone()
    await vi.waitFor(() => {
      expect(api.markDone).toHaveBeenCalledWith(first.id)
      expect(state.selectedId.value).toBe(second.id)
    })

    // Advancing to second after markDone must NOT open it externally or call closeBrowserPage again
    expect(api.openExternalUrl).toHaveBeenCalledTimes(1)
    expect(api.closeBrowserPage).toHaveBeenCalledTimes(1)
    expect(api.refreshItem).not.toHaveBeenCalled()
  })

  it('opens dismissed entries externally in system mode without redundant closeBrowserPage', async () => {
    const { state, api } = await mountNotifications({
      openNotificationsIn: 'system',
      notifications: [],
    })

    const entry: DismissedEntry = {
      id: 'd1',
      notificationId: 'n99',
      repoFullName: 'antfu/inbox',
      title: 'Merged PR',
      subjectKind: 'pull_request',
      subjectUrl: 'https://github.com/antfu/inbox/pull/99',
      reason: 'subscribed',
      ruleId: 'preset:closed-or-merged',
      ruleName: 'Closed or merged',
      action: 'markDone',
      dismissedAt: '2026-12-29T00:00:00.000Z',
      dryRun: false,
    }

    await state.openDismissedEntry(entry)
    expect(api.openExternalUrl).toHaveBeenCalledWith(entry.subjectUrl)
    expect(api.closeBrowserPage).not.toHaveBeenCalled()
    expect(api.openUrlInPane).not.toHaveBeenCalled()
  })

  it('clears stale notification selection when an external GitHub URL opens in the pane', async () => {
    const first = makeItem('1')
    const { state, api, triggerExternalGitHubUrlOpened, triggerShortcutMarkDone } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications: [first],
    })

    await state.selectNotification(first)
    expect(state.selectedId.value).toBe(first.id)

    triggerExternalGitHubUrlOpened('https://github.com/antfu/unocss/issues/42')
    expect(state.selectedId.value).toBeNull()
    expect(state.browserState.value.url).toBe('https://github.com/antfu/unocss/issues/42')

    triggerShortcutMarkDone()
    expect(api.markDone).not.toHaveBeenCalled()
  })
})

describe('useNotifications repository category badge filtering', () => {
  it('opens a repository with a category filter while keeping full repo category counts for the header', async () => {
    const notifications = [
      makeItem('1', { subjectKind: 'pull_request', title: 'PR 1' }),
      makeItem('2', { subjectKind: 'pull_request', title: 'PR 2' }),
      makeItem('3', { subjectKind: 'issue', title: 'Issue 1' }),
      makeItem('4', { subjectKind: 'release', title: 'Release v1' }),
      makeItem('5', {
        repoOwner: 'vuejs',
        repoName: 'core',
        repoFullName: 'vuejs/core',
        subjectKind: 'issue',
        title: 'Vue issue',
      }),
    ]
    const { state } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications,
    })

    state.selectTab('repos')
    state.openRepo('antfu/inbox', 'issues')

    expect(state.subjectType.value).toBe('issues')
    expect(state.activeRepoGroup.value?.repoFullName).toBe('antfu/inbox')
    expect(state.activeRepoGroup.value?.items.map(item => item.id)).toEqual(['3'])
    expect(state.visibleItems.value.map(item => item.id)).toEqual(['3'])
    expect(state.activeRepoGroup.value?.categoryCounts).toEqual({
      prs: 2,
      issues: 1,
      security: 0,
      others: 1,
    })
  })

  it('opens a repository normally without changing subjectType when no category is provided', async () => {
    const notifications = [
      makeItem('1', { subjectKind: 'pull_request' }),
      makeItem('2', { subjectKind: 'issue' }),
    ]
    const { state } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications,
    })

    state.selectTab('repos')
    state.openRepo('antfu/inbox')

    expect(state.subjectType.value).toBe('all')
    expect(state.activeRepoGroup.value?.repoFullName).toBe('antfu/inbox')
    expect(state.activeRepoGroup.value?.items.map(item => item.id)).toEqual(['1', '2'])
  })

  it('toggles category filters in an opened repository and keeps remaining counts when the active category becomes empty', async () => {
    const notifications = [
      makeItem('1', { subjectKind: 'pull_request', title: 'PR fix' }),
      makeItem('2', { subjectKind: 'issue', title: 'Issue bug' }),
      makeItem('3', { subjectKind: 'security_alert', reason: 'security_alert', title: 'CVE alert' }),
    ]
    const { state } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications,
    })

    state.selectTab('repos')
    state.openRepo('antfu/inbox')

    state.toggleSubjectType('issues')
    expect(state.subjectType.value).toBe('issues')
    expect(state.activeRepoGroup.value?.items.map(item => item.id)).toEqual(['2'])
    expect(state.activeRepoGroup.value?.categoryCounts).toEqual({
      prs: 1,
      issues: 1,
      security: 1,
      others: 0,
    })

    // Switching to another category activates it
    state.toggleSubjectType('prs')
    expect(state.subjectType.value).toBe('prs')
    expect(state.activeRepoGroup.value?.items.map(item => item.id)).toEqual(['1'])

    // Clicking the already-active category clears back to 'all'
    state.toggleSubjectType('prs')
    expect(state.subjectType.value).toBe('all')
    expect(state.activeRepoGroup.value?.items.map(item => item.id)).toEqual(['1', '2', '3'])

    // Search query scopes header counts while still exposing non-active matching categories
    state.searchQuery.value = 'fix'
    state.toggleSubjectType('issues')
    expect(state.activeRepoGroup.value?.items).toEqual([])
    expect(state.activeRepoGroup.value?.categoryCounts).toEqual({
      prs: 1,
      issues: 0,
      security: 0,
      others: 0,
    })
  })
})

describe('useNotifications action feedback toasts', () => {
  it('shows a transient toast after auto-dismissal completes without re-triggering on repeated idle status updates', async () => {
    const { state, emitSyncStatus } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications: [],
    })

    vi.useFakeTimers()
    try {
      // Repeated idle status update with dismissedLastSync > 0 must NOT trigger spuriously
      emitSyncStatus({
        syncing: false,
        enriching: false,
        progressPages: 0,
        progressCount: 0,
        dismissedLastSync: 4,
      })
      expect(state.actionToast.value).toBeNull()

      // Active -> idle transition with dismissedLastSync > 0 triggers once with View action
      emitSyncStatus({
        syncing: true,
        enriching: false,
        progressPages: 1,
        progressCount: 50,
        dismissedLastSync: 2,
      })
      expect(state.actionToast.value).toBeNull()

      emitSyncStatus({
        syncing: false,
        enriching: false,
        progressPages: 1,
        progressCount: 50,
        dismissedLastSync: 4,
      })
      expect(state.actionToast.value?.kind).toBe('info')
      expect(state.actionToast.value?.message).toBe('Auto-dismissed 4 notifications')
      expect(state.actionToast.value?.action).toEqual({ label: 'View', type: 'view-dismissed' })

      // Clicking View switches to the dismissed tab and dismisses the toast
      state.runActionToastAction()
      expect(state.activeTab.value).toBe('dismissed')
      expect(state.actionToast.value).toBeNull()

      // Another active -> idle completion auto-hides after the timeout
      state.selectTab('inbox')
      emitSyncStatus({
        syncing: false,
        enriching: true,
        progressPages: 0,
        progressCount: 0,
        dismissedLastSync: 0,
      })
      emitSyncStatus({
        syncing: false,
        enriching: false,
        progressPages: 0,
        progressCount: 0,
        dismissedLastSync: 1,
      })
      expect(state.actionToast.value?.message).toBe('Auto-dismissed 1 notification')

      vi.advanceTimersByTime(5_000)
      expect(state.actionToast.value).toBeNull()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('shows bulk markRepoDone confirmation and supports retrying failedIds on partial failure', async () => {
    const items = [
      makeItem('1'),
      makeItem('2'),
      makeItem('3'),
    ]
    const { state, api } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications: items,
    })

    // Partial failure keeps a sticky warning toast with Retry
    api.markManyDone
      .mockResolvedValueOnce({
        confirmed: 1,
        failedIds: ['2', '3'],
      })
      .mockResolvedValueOnce({ confirmed: 2, failedIds: [] })

    await state.markRepoDone('antfu/inbox')
    expect(api.markManyDone).toHaveBeenNthCalledWith(1, ['1', '2', '3'])
    expect(state.actionToast.value?.kind).toBe('warning')
    expect(state.actionToast.value?.message).toBe('Marked 1 done, 2 failed')
    expect(state.actionToast.value?.action).toEqual({ label: 'Retry', type: 'retry-mark-done' })
    expect(state.actionToast.value?.failedIds).toEqual(['2', '3'])

    // Clicking Retry retries only failedIds and transitions to a transient success toast
    state.runActionToastAction()
    await vi.waitFor(() => {
      expect(api.markManyDone).toHaveBeenNthCalledWith(2, ['2', '3'])
      expect(state.actionToast.value?.kind).toBe('info')
      expect(state.actionToast.value?.message).toBe('Marked 2 notifications as done')
      expect(state.actionToast.value?.action).toBeUndefined()
    })
  })
})

describe('useNotifications multi-select', () => {
  it('toggles items via Cmd/Ctrl-click without navigating or marking read, and includes visible active selection', async () => {
    const first = makeItem('1')
    const second = makeItem('2')
    const third = makeItem('3')
    const { state, api } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications: [first, second, third],
    })

    await state.selectNotification(first)
    api.openUrlInPane.mockClear()
    api.markRead.mockClear()

    // First Cmd/Ctrl-click on another row includes the currently visible selectedId
    state.toggleMultiSelect(third)
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['1', '3'])
    expect(api.openUrlInPane).not.toHaveBeenCalled()
    expect(api.openExternalUrl).not.toHaveBeenCalled()
    expect(api.markRead).not.toHaveBeenCalled()

    // Toggling an already selected item removes it
    state.toggleMultiSelect(first)
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['3'])

    // Normal click clears multi-select and opens the clicked item
    await state.selectNotification(second)
    expect(state.multiSelectedIds.value.size).toBe(0)
    expect(state.selectedId.value).toBe('2')
    expect(api.openUrlInPane).toHaveBeenCalledWith(second.subjectUrl)
  })

  it('supports Shift-click forward, reverse, and additive range selection from anchor without browser navigation', async () => {
    const items = [
      makeItem('1'),
      makeItem('2'),
      makeItem('3'),
      makeItem('4'),
      makeItem('5'),
    ]
    const { state, api } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications: items,
    })

    // Without any active selection or anchor, Shift-click selects the clicked item and anchors on it
    state.selectMultiRange(items[2])
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['3'])

    // Forward range from anchor (index 2 -> 4)
    state.selectMultiRange(items[4])
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['3', '4', '5'])

    // Reverse range keeps original anchor (index 2 -> 0)
    state.selectMultiRange(items[0])
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['1', '2', '3'])

    // Additive range adds to existing selection
    state.toggleMultiSelect(items[4])
    state.selectMultiRange(items[3], true)
    expect(Array.from(state.multiSelectedIds.value).sort()).toEqual(['1', '2', '3', '4', '5'])

    expect(api.openUrlInPane).not.toHaveBeenCalled()
    expect(api.openExternalUrl).not.toHaveBeenCalled()
    expect(api.markRead).not.toHaveBeenCalled()
  })

  it('selects all visible items, marks selected done with toast/retry feedback, and closes stale browser page', async () => {
    const items = [
      makeItem('1', { title: 'PR one' }),
      makeItem('2', { title: 'PR two' }),
      makeItem('3', { title: 'PR three' }),
    ]
    const { state, api } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications: items,
      browserUrl: items[0].subjectUrl,
    })

    await state.selectNotification(items[0])
    api.closeBrowserPage.mockClear()

    // Multi-select #2 and #3 (NOT currently viewed #1): browser page stays open, partial failure shows Retry toast
    state.toggleMultiSelect(items[1])
    state.toggleMultiSelect(items[0])
    state.toggleMultiSelect(items[2])
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['2', '3'])

    api.markManyDone
      .mockResolvedValueOnce({
        confirmed: 1,
        failedIds: ['3'],
      })
      .mockResolvedValueOnce({ confirmed: 1, failedIds: [] })

    await state.markSelectedDone()
    expect(api.markManyDone).toHaveBeenNthCalledWith(1, ['2', '3'])
    expect(state.multiSelectedIds.value.size).toBe(0)
    expect(state.visibleItems.value.map(item => item.id)).toEqual(['1'])
    expect(state.selectedId.value).toBe('1')
    expect(api.closeBrowserPage).not.toHaveBeenCalled()
    expect(state.actionToast.value?.kind).toBe('warning')
    expect(state.actionToast.value?.message).toBe('Marked 1 done, 1 failed')
    expect(state.actionToast.value?.action).toEqual({ label: 'Retry', type: 'retry-mark-done' })
    expect(state.actionToast.value?.failedIds).toEqual(['3'])

    state.runActionToastAction()
    await vi.waitFor(() => {
      expect(api.markManyDone).toHaveBeenNthCalledWith(2, ['3'])
      expect(state.actionToast.value?.kind).toBe('info')
      expect(state.actionToast.value?.message).toBe('Marked 1 notification as done')
    })

    // Now select remaining visible item (#1, currently viewed) and mark done -> closes browser pane & shows toast
    state.selectAllVisible()
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['1'])

    await state.markSelectedDone()
    expect(api.markManyDone).toHaveBeenLastCalledWith(['1'])
    expect(state.visibleItems.value).toEqual([])
    expect(state.selectedId.value).toBeNull()
    expect(state.browserState.value.url).toBe('')
    expect(api.closeBrowserPage).toHaveBeenCalledTimes(1)
    expect(state.actionToast.value?.kind).toBe('info')
    expect(state.actionToast.value?.message).toBe('Marked 1 notification as done')
  })

  it('prunes multi-selection when items leave the visible list and clears on tab, repo, or external URL changes', async () => {
    const items = [
      makeItem('1', { subjectKind: 'pull_request', title: 'Alpha PR' }),
      makeItem('2', { subjectKind: 'issue', title: 'Beta issue' }),
      makeItem('3', { subjectKind: 'issue', title: 'Gamma issue' }),
    ]
    const { state, triggerExternalGitHubUrlOpened } = await mountNotifications({
      openNotificationsIn: 'built-in',
      notifications: items,
    })

    state.selectAllVisible()
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['1', '2', '3'])

    // Filtering out PRs prunes '1' automatically
    state.subjectType.value = 'issues'
    await nextTick()
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['2', '3'])

    // Search query further prunes '3'
    state.searchQuery.value = 'beta'
    await nextTick()
    expect(Array.from(state.multiSelectedIds.value)).toEqual(['2'])

    // Switching tabs clears multi-selection
    state.selectTab('unread')
    expect(state.multiSelectedIds.value.size).toBe(0)

    // Opening and closing a repo clears multi-selection
    state.searchQuery.value = ''
    state.subjectType.value = 'all'
    state.selectTab('repos')
    state.openRepo('antfu/inbox')
    state.selectAllVisible()
    expect(state.multiSelectedIds.value.size).toBe(3)

    state.closeRepo()
    expect(state.multiSelectedIds.value.size).toBe(0)

    // Opening an external GitHub URL clears multi-selection
    state.selectTab('inbox')
    state.selectAllVisible()
    expect(state.multiSelectedIds.value.size).toBe(3)
    triggerExternalGitHubUrlOpened('https://github.com/antfu/inbox/issues/9')
    expect(state.multiSelectedIds.value.size).toBe(0)
  })
})
