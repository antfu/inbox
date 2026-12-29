import type {
  BrowserPaneState,
  DismissedEntry,
  InitialStatePayload,
  NotificationItem,
  OpenNotificationsIn,
} from '../../shared/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, defineComponent, h } from 'vue'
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
      hasTrafficLights: false,
    }),
    openUrlInPane: vi.fn().mockResolvedValue(undefined),
    closeBrowserPage: vi.fn().mockResolvedValue(undefined),
    openExternalUrl: vi.fn().mockResolvedValue(undefined),
    markRead: vi.fn().mockResolvedValue(undefined),
    markDone: vi.fn().mockResolvedValue(undefined),
    unsubscribe: vi.fn().mockResolvedValue(undefined),
    refreshItem: vi.fn().mockResolvedValue(undefined),
    setProtectedNotificationIds: vi.fn().mockResolvedValue(undefined),
    onNotificationsUpdated: vi.fn(() => () => {}),
    onDismissedUpdated: vi.fn(() => () => {}),
    onSyncStatus: vi.fn(() => () => {}),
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
})
