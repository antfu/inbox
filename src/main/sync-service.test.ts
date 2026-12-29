import type { BranchHeadInfo, NotificationItem, ThreadEnrichment } from '../shared/types'
import type { BranchHeadTarget, GitHubGateway } from './github-client'
import { NotFoundError, RateLimitedError } from 'forges'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getBranchHeadCacheKey } from '../shared/ci-runs'
import { APPROVAL_WAITING_TTL_MS, MS_PER_DAY } from '../shared/constants'
import { AppDatabase } from './database'
import { getEnrichmentCacheKey } from './github-client'
import {
  computeNextPollDelayMs,
  isBranchHeadCacheFresh,
  isEnrichmentCacheFresh,
  shouldStopIncrementalPagination,
  SyncService,
} from './sync-service'

const openDbs: AppDatabase[] = []

function makeFreshDb(): AppDatabase {
  const db = new AppDatabase(':memory:')
  openDbs.push(db)
  return db
}

function makeDb(): AppDatabase {
  const db = makeFreshDb()
  db.saveSettings({
    ...db.getSettings(),
    dryRun: false,
  })
  return db
}

afterEach(() => {
  while (openDbs.length > 0)
    openDbs.pop()!.close()
})

function makeItem(overrides: Partial<NotificationItem> & { id: string, subjectNumber: number }): NotificationItem {
  const { id, subjectNumber, ...rest } = overrides
  return {
    id,
    repoOwner: 'made-in-common',
    repoName: 'icones',
    repoFullName: 'made-in-common/icones',
    title: `Notification ${id}`,
    reason: 'subscribed',
    unread: false,
    subjectKind: 'pull_request',
    subjectNumber,
    subjectUrl: `https://github.com/made-in-common/icones/pull/${subjectNumber}`,
    updatedAt: '2026-12-22T10:00:00.000Z',
    pinned: false,
    ...rest,
  }
}

function makeRelease(id: string, tag: string, updatedAt: string): NotificationItem {
  return {
    id,
    repoOwner: 'antfu',
    repoName: 'eslint-config',
    repoFullName: 'antfu/eslint-config',
    title: tag,
    reason: 'subscribed',
    unread: true,
    subjectKind: 'release',
    subjectUrl: `https://github.com/antfu/eslint-config/releases/tag/${encodeURIComponent(tag)}`,
    updatedAt,
    pinned: false,
  }
}

async function waitForCondition(check: () => boolean, maxTicks = 50): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (check())
      return
    await new Promise(resolve => setTimeout(resolve, 1))
  }
}

describe('syncService', () => {
  it('enriches threads, auto-dismisses matching noise, respects pins, and logs dismissed entries', async () => {
    const db = makeDb()
    const noiseItem: NotificationItem = {
      id: 'noise-1',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Merged PR',
      reason: 'subscribed',
      unread: true,
      subjectKind: 'pull_request',
      subjectNumber: 10,
      subjectUrl: 'https://github.com/antfu/unocss/pull/10',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }
    const pinnedNoise: NotificationItem = {
      ...noiseItem,
      id: 'pinned-1',
      subjectNumber: 11,
      subjectUrl: 'https://github.com/antfu/unocss/pull/11',
    }
    const mentionItem: NotificationItem = {
      ...noiseItem,
      id: 'keep-1',
      reason: 'mention',
      subjectNumber: 12,
      subjectUrl: 'https://github.com/antfu/unocss/pull/12',
    }

    db.setPinned('pinned-1', true)

    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [noiseItem, pinnedNoise, mentionItem],
        throttled: false,
      }),
      enrichThreads: vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
        const map = new Map<string, ThreadEnrichment>()
        for (const t of targets) {
          const key = getEnrichmentCacheKey(t)!
          map.set(key, {
            state: t.id === 'keep-1'
              ? 'open'
              : 'merged',
            participants: [],
            fetchedAt: Date.now(),
            updatedAt: t.updatedAt,
          })
        }
        return map
      }),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const onNotifications = vi.fn()
    const onDismissed = vi.fn()
    const onUnreadCount = vi.fn()

    const service = new SyncService(db, {
      onNotifications,
      onDismissed,
      onSyncStatus: vi.fn(),
      onUnreadCount,
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    // sync() runs 0 GraphQL enrichment calls
    await service.sync(true)
    expect(gateway.enrichThreads).not.toHaveBeenCalled()
    expect(markDone).not.toHaveBeenCalled()
    expect(db.getNotifications().map(i => i.id).sort()).toEqual(['keep-1', 'noise-1', 'pinned-1'])

    // Opening the repo lazily enriches those items and applies closedOrMerged + pin protection
    await service.enrichItems(['noise-1', 'pinned-1', 'keep-1'])
    service.stopPolling()

    expect(gateway.enrichThreads).toHaveBeenCalledTimes(1)
    expect(markDone).toHaveBeenCalledTimes(1)
    expect(markDone).toHaveBeenCalledWith('noise-1')
    expect(db.getNotifications().map(i => i.id).sort()).toEqual(['keep-1', 'pinned-1'])
    expect(db.getDismissedLog()).toHaveLength(1)
    expect(db.getDismissedLog()[0]?.ruleId).toBe('preset:closed-or-merged')
    expect(onUnreadCount).toHaveBeenLastCalledWith(2)
  })

  it('keeps items and attaches dryRunMatch when dryRun is enabled', async () => {
    const db = makeDb()
    db.saveSettings({
      ...db.getSettings(),
      dryRun: true,
    })

    const botPr: NotificationItem = {
      id: 'bot-1',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'chore(deps): update dependency vite to v8',
      reason: 'subscribed',
      unread: true,
      subjectKind: 'pull_request',
      subjectNumber: 99,
      subjectUrl: 'https://github.com/antfu/unocss/pull/99',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }

    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [botPr],
        throttled: false,
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)
    service.stopPolling()

    expect(markDone).not.toHaveBeenCalled()
    expect(db.getNotifications()[0]?.dryRunMatch?.ruleId).toBe('preset:dependency-bots')
  })

  it('defaults fresh installs to dry-run on first sync without mutating GitHub until live mode is enabled', async () => {
    const db = makeFreshDb()
    expect(db.getKv('settings')).toBeNull()
    expect(db.getSettings().dryRun).toBe(true)

    const botPr: NotificationItem = {
      id: 'fresh-bot-1',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'chore(deps): update dependency vite to v8',
      reason: 'subscribed',
      unread: true,
      subjectKind: 'pull_request',
      subjectNumber: 101,
      subjectUrl: 'https://github.com/antfu/unocss/pull/101',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }
    const mergedPr: NotificationItem = {
      id: 'fresh-merged-1',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Fix typo',
      reason: 'subscribed',
      unread: true,
      subjectKind: 'pull_request',
      subjectNumber: 102,
      subjectUrl: 'https://github.com/antfu/unocss/pull/102',
      updatedAt: '2026-12-22T10:01:00.000Z',
      pinned: false,
    }

    const markDone = vi.fn().mockResolvedValue(undefined)
    const markRead = vi.fn().mockResolvedValue(undefined)
    const unsubscribe = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [botPr, mergedPr],
        throttled: false,
      }),
      enrichThreads: vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
        const map = new Map<string, ThreadEnrichment>()
        for (const t of targets) {
          const key = getEnrichmentCacheKey(t)!
          map.set(key, {
            state: t.id === 'fresh-merged-1'
              ? 'merged'
              : 'open',
            participants: [],
            fetchedAt: Date.now(),
            updatedAt: t.updatedAt,
          })
        }
        return map
      }),
      markRead,
      markDone,
      unsubscribe,
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    // Initial sync and lazy enrichment MUST NOT call GitHub mutations on a fresh install
    await service.sync(true)
    await service.enrichItems(['fresh-bot-1', 'fresh-merged-1'])

    expect(markDone).not.toHaveBeenCalled()
    expect(markRead).not.toHaveBeenCalled()
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(db.getDismissedLog()).toHaveLength(0)

    const previewed = db.getNotifications()
    expect(previewed).toHaveLength(2)
    expect(previewed.find(item => item.id === 'fresh-bot-1')?.dryRunMatch?.ruleId).toBe('preset:dependency-bots')
    expect(previewed.find(item => item.id === 'fresh-merged-1')?.dryRunMatch?.ruleId).toBe('preset:closed-or-merged')

    // Opting into live auto-dismiss clears preview badges and dismisses matched notifications
    db.saveSettings({
      ...db.getSettings(),
      dryRun: false,
    })
    service.reEvaluateDryRunBadges()
    await service.autoDismissCached()
    service.stopPolling()

    expect(markDone).toHaveBeenCalledTimes(2)
    expect(markDone).toHaveBeenCalledWith('fresh-bot-1')
    expect(markDone).toHaveBeenCalledWith('fresh-merged-1')
    expect(db.getNotifications()).toHaveLength(0)
    expect(db.getDismissedLog()).toHaveLength(2)
  })

  it('preserves streamed notifications when actions run during initial sync pagination and enrichment', async () => {
    const db = makeDb()
    const items: NotificationItem[] = [
      {
        id: 'n1',
        repoOwner: 'antfu',
        repoName: 'unocss',
        repoFullName: 'antfu/unocss',
        title: 'First notification',
        reason: 'mention',
        unread: true,
        subjectKind: 'pull_request',
        subjectNumber: 1,
        subjectUrl: 'https://github.com/antfu/unocss/pull/1',
        updatedAt: '2026-12-22T12:00:00.000Z',
        pinned: false,
      },
      {
        id: 'n2',
        repoOwner: 'antfu',
        repoName: 'unocss',
        repoFullName: 'antfu/unocss',
        title: 'Second notification',
        reason: 'subscribed',
        unread: true,
        subjectKind: 'pull_request',
        subjectNumber: 2,
        subjectUrl: 'https://github.com/antfu/unocss/pull/2',
        updatedAt: '2026-12-22T11:00:00.000Z',
        pinned: false,
      },
      {
        id: 'n3',
        repoOwner: 'antfu',
        repoName: 'unocss',
        repoFullName: 'antfu/unocss',
        title: 'Third notification',
        reason: 'mention',
        unread: true,
        subjectKind: 'issue',
        subjectNumber: 3,
        subjectUrl: 'https://github.com/antfu/unocss/issues/3',
        updatedAt: '2026-12-22T10:00:00.000Z',
        pinned: false,
      },
      {
        id: 'n4',
        repoOwner: 'antfu',
        repoName: 'unocss',
        repoFullName: 'antfu/unocss',
        title: 'Fourth notification',
        reason: 'mention',
        unread: true,
        subjectKind: 'issue',
        subjectNumber: 4,
        subjectUrl: 'https://github.com/antfu/unocss/issues/4',
        updatedAt: '2026-12-22T09:00:00.000Z',
        pinned: false,
      },
    ]

    let resolvePage2!: () => void
    const page2Gate = new Promise<void>((resolve) => {
      resolvePage2 = resolve
    })

    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        options?.onPage?.(items.slice(0, 3), 1)
        await page2Gate
        options?.onPage?.(items, 2)
        return { items, throttled: false }
      }),
      enrichThreads: vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
        const map = new Map<string, ThreadEnrichment>()
        for (const t of targets) {
          const key = getEnrichmentCacheKey(t)!
          map.set(key, {
            state: t.id === 'n2'
              ? 'merged'
              : 'open',
            fetchedAt: Date.now(),
            updatedAt: t.updatedAt,
          })
        }
        return map
      }),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    let latestEmitted: NotificationItem[] = []
    const service = new SyncService(db, {
      onNotifications: (emitted) => {
        latestEmitted = emitted
      },
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    const syncPromise = service.sync(true)
    await Promise.resolve()

    // While DB is still empty after page 1, user actions MUST NOT wipe the streamed list
    expect(latestEmitted.map(i => i.id)).toEqual(['n1', 'n2', 'n3'])
    await service.markDone('n1')
    expect(latestEmitted.map(i => i.id)).toEqual(['n2', 'n3'])
    expect(service.getNotifications().map(i => i.id)).toEqual(['n2', 'n3'])

    service.reEvaluateDryRunBadges()
    expect(latestEmitted.map(i => i.id)).toEqual(['n2', 'n3'])

    // Pin n2, mark n3 read, and unsubscribe n4 while page 2 streams
    expect(service.togglePin('n2')).toBe(true)
    await service.markRead('n3')
    await service.unsubscribe('n4')

    resolvePage2()
    await syncPromise

    // Lazy enrichment respects the pin on n2 and never auto-dismisses it
    await service.enrichItems(['n2', 'n3'])
    service.stopPolling()

    // n1 & n4 must stay gone; n2 must stay pinned & protected from auto-dismiss; n3 must stay read
    expect(latestEmitted.map(i => i.id)).toEqual(['n2', 'n3'])
    expect(db.getNotifications().map(i => i.id)).toEqual(['n2', 'n3'])
    expect(db.getNotifications().find(i => i.id === 'n2')?.pinned).toBe(true)
    expect(db.getNotifications().find(i => i.id === 'n3')?.unread).toBe(false)
    // Auto-dismiss should NOT have dismissed pinned n2
    expect(db.getDismissedLog()).toHaveLength(0)
  })

  it('keeps cached notifications visible during multi-page sync and when response is notModified', async () => {
    const db = makeDb()
    const itemA: NotificationItem = {
      id: 'a',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Page 1 item',
      reason: 'mention',
      unread: true,
      subjectKind: 'issue',
      subjectNumber: 1,
      subjectUrl: 'https://github.com/antfu/unocss/issues/1',
      updatedAt: '2026-12-22T12:00:00.000Z',
      pinned: false,
    }
    const itemB: NotificationItem = {
      ...itemA,
      id: 'b',
      title: 'Page 2 item',
      subjectNumber: 2,
      subjectUrl: 'https://github.com/antfu/unocss/issues/2',
      updatedAt: '2026-12-22T11:00:00.000Z',
    }
    db.replaceNotifications([itemA, itemB])

    const snapshots: string[][] = []
    let mode: 'paged' | 'notModified' = 'paged'
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        if (mode === 'notModified') {
          return { items: [], throttled: false, notModified: true }
        }
        options?.onPage?.([itemA], 1)
        options?.onPage?.([itemA, itemB], 2)
        return {
          items: [itemA, itemB],
          throttled: false,
        }
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: items => snapshots.push(items.map(i => i.id)),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)
    // Page 1 must NOT temporarily truncate cached item 'b'
    expect(snapshots.every(ids => ids.includes('a') && ids.includes('b'))).toBe(true)

    mode = 'notModified'
    await service.sync(false)
    service.stopPolling()

    expect(db.getNotifications().map(i => i.id)).toEqual(['a', 'b'])
  })

  it('enriches and auto-dismisses page-1 items in parallel before page-2 finishes fetching', async () => {
    const db = makeDb()
    const p1Merged = makeItem({
      id: 'p1-merged',
      subjectNumber: 101,
      title: 'style: avoid home card actions overlapping',
      updatedAt: '2026-12-22T12:00:00.000Z',
    })
    const p1Bot = makeItem({
      id: 'p1-bot',
      subjectNumber: 102,
      title: 'chore(deps): update dependency @iconify/json to ^2.2.572',
      updatedAt: '2026-12-22T11:50:00.000Z',
    })
    const p1Keep = makeItem({
      id: 'p1-keep',
      subjectNumber: 103,
      reason: 'mention',
      unread: true,
      title: 'perf(search): prefilter multi-word queries',
      updatedAt: '2026-12-22T11:40:00.000Z',
    })
    const p2Closed = makeItem({
      id: 'p2-closed',
      subjectNumber: 104,
      subjectKind: 'issue',
      title: 'UI design on touch/mobile/tablet',
      updatedAt: '2026-12-22T11:00:00.000Z',
    })
    const p2Keep = makeItem({
      id: 'p2-keep',
      subjectNumber: 105,
      reason: 'mention',
      unread: true,
      title: 'Open issue on page 2',
      updatedAt: '2026-12-22T10:50:00.000Z',
    })

    // Seed fresh cached enrichment for p2-closed so page 2 dismisses it immediately without GraphQL
    db.setEnrichment(getEnrichmentCacheKey(p2Closed)!, {
      state: 'closed',
      participants: [],
      fetchedAt: Date.now(),
      updatedAt: p2Closed.updatedAt,
    })

    let resolvePage2!: () => void
    const page2Gate = new Promise<void>((resolve) => {
      resolvePage2 = resolve
    })

    const enrichedIds: string[] = []
    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        const page1 = [p1Merged, p1Bot, p1Keep]
        options?.onPage?.(page1, 1)
        await page2Gate
        const all = [...page1, p2Closed, p2Keep]
        options?.onPage?.(all, 2)
        return { items: all, throttled: false }
      }),
      enrichThreads: vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
        const map = new Map<string, ThreadEnrichment>()
        for (const t of targets) {
          enrichedIds.push(t.id)
          map.set(getEnrichmentCacheKey(t)!, {
            state: t.id === 'p1-merged'
              ? 'merged'
              : 'open',
            participants: [],
            fetchedAt: Date.now(),
            updatedAt: t.updatedAt,
          })
        }
        return map
      }),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    let latestEmitted: NotificationItem[] = []
    const onDismissed = vi.fn()
    const service = new SyncService(db, {
      onNotifications: (items) => {
        latestEmitted = items
      },
      onDismissed,
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    const syncPromise = service.sync(true)
    await waitForCondition(() => db.getDismissedLog().length === 1)

    // BEFORE page 2 resolves, zero-API page-1 bot PR is auto-dismissed with 0 GraphQL calls
    expect(markDone).toHaveBeenCalledTimes(1)
    expect(markDone).toHaveBeenCalledWith('p1-bot')
    expect(enrichedIds).toEqual([])
    expect(latestEmitted.map(i => i.id)).toEqual(['p1-merged', 'p1-keep'])
    expect(service.getNotifications().map(i => i.id)).toEqual(['p1-merged', 'p1-keep'])
    expect(onDismissed).toHaveBeenCalled()

    // Now release page 2; cached p2-closed dismisses immediately without GraphQL, cumulative onPage doesn't re-dismiss p1-bot
    resolvePage2()
    await syncPromise

    expect(markDone).toHaveBeenCalledTimes(2)
    expect(markDone).toHaveBeenCalledWith('p2-closed')
    expect(enrichedIds).toEqual([])
    expect(db.getNotifications().map(i => i.id)).toEqual(['p1-merged', 'p1-keep', 'p2-keep'])
    expect(db.getDismissedLog().map(e => e.notificationId).sort()).toEqual(['p1-bot', 'p2-closed'])
    expect(service.getStatus().dismissedLastSync).toBe(2)

    // Opening the repo lazily enriches p1-merged & p1-keep, auto-dismissing p1-merged
    await service.enrichItems(['p1-merged', 'p1-keep'])
    service.stopPolling()

    expect(enrichedIds).toEqual(['p1-merged', 'p1-keep'])
    expect(markDone).toHaveBeenCalledWith('p1-merged')
    expect(db.getNotifications().map(i => i.id)).toEqual(['p1-keep', 'p2-keep'])
    expect(db.getDismissedLog().map(e => e.notificationId).sort()).toEqual(['p1-bot', 'p1-merged', 'p2-closed'])
  })

  it('bounds auto-done concurrency and respects mid-sync pins and manual removals while queued', async () => {
    const db = makeDb()
    const items = Array.from({ length: 10 }, (_, idx) => makeItem({
      id: `m-${idx}`,
      subjectNumber: 200 + idx,
      updatedAt: `2026-12-22T10:${String(10 + idx).padStart(2, '0')}:00.000Z`,
    }))
    for (const item of items) {
      db.setEnrichment(getEnrichmentCacheKey(item)!, {
        state: 'merged',
        participants: [],
        fetchedAt: Date.now(),
        updatedAt: item.updatedAt,
      })
    }

    let inFlight = 0
    let maxConcurrent = 0
    const pendingResolvers: Array<() => void> = []
    let firstWaveReady!: () => void
    const firstWavePromise = new Promise<void>((resolve) => {
      firstWaveReady = resolve
    })

    const markDone = vi.fn().mockImplementation((id: string) => {
      // Allow manual markDone for m-7 to resolve immediately without blocking the auto-dismiss wave
      if (id === 'm-7')
        return Promise.resolve()
      inFlight++
      maxConcurrent = Math.max(maxConcurrent, inFlight)
      if (pendingResolvers.length === 1)
        firstWaveReady()
      return new Promise<void>((resolve) => {
        pendingResolvers.push(() => {
          inFlight--
          resolve()
        })
      })
    })

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        options?.onPage?.(items, 1)
        return { items, throttled: false }
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    const syncPromise = service.sync(true)
    await firstWavePromise

    // 2 concurrent auto-dismisses active; m-6 and m-7 are still waiting in queue
    expect(maxConcurrent).toBe(2)
    expect(service.togglePin('m-6')).toBe(true)
    await service.markDone('m-7')

    // Release all waves until sync finishes
    const drainInterval = setInterval(() => {
      while (pendingResolvers.length > 0)
        pendingResolvers.shift()!()
    }, 1)

    await syncPromise
    clearInterval(drainInterval)
    service.stopPolling()

    expect(maxConcurrent).toBe(2)
    // m-6 was pinned while queued so it must stay kept and never be auto-dismissed
    expect(db.getNotifications().map(i => i.id)).toEqual(['m-6'])
    expect(db.getNotifications()[0]?.pinned).toBe(true)
    // m-7 was manually dismissed, so only the other 8 items are in the auto-dismiss log
    const dismissedIds = db.getDismissedLog().map(e => e.notificationId)
    expect(dismissedIds).toHaveLength(8)
    expect(dismissedIds).not.toContain('m-6')
    expect(dismissedIds).not.toContain('m-7')
    // markDone called once for m-7 (manual) + 8 auto-dismisses = 9 total, never for m-6
    expect(markDone).toHaveBeenCalledTimes(9)
    expect(markDone).not.toHaveBeenCalledWith('m-6')
  })

  it('does not auto-dismiss reopened threads based on stale cached enrichment before fresh enrichment', async () => {
    const db = makeDb()
    const reopened = makeItem({
      id: 'reopened-1',
      subjectNumber: 301,
      updatedAt: '2026-12-22T12:00:00.000Z',
    })
    // Stale enrichment from an earlier updatedAt says 'closed'
    db.setEnrichment(getEnrichmentCacheKey(reopened)!, {
      state: 'closed',
      participants: [],
      fetchedAt: Date.now(),
      updatedAt: '2026-12-21T10:00:00.000Z',
    })

    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        options?.onPage?.([reopened], 1)
        return {
          items: [reopened],
          throttled: false,
        }
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map([
        [
          getEnrichmentCacheKey(reopened)!,
          {
            state: 'open',
            participants: [],
            fetchedAt: Date.now(),
            updatedAt: reopened.updatedAt,
          },
        ],
      ])),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)

    // Stale closed cache must NOT auto-dismiss the reopened thread during sync (0 GraphQL calls)
    expect(markDone).not.toHaveBeenCalled()
    expect(gateway.enrichThreads).not.toHaveBeenCalled()
    expect(db.getNotifications().map(i => i.id)).toEqual(['reopened-1'])

    // Lazy enrichment refreshes the stale state to 'open'
    await service.enrichItems(['reopened-1'])
    service.stopPolling()

    expect(markDone).not.toHaveBeenCalled()
    expect(db.getNotifications().map(i => i.id)).toEqual(['reopened-1'])
    expect(db.getNotifications()[0]?.enrichment?.state).toBe('open')
  })

  it('preserves completed page-1 dismissals when a later page errors and cleans up on notModified', async () => {
    const db = makeDb()
    const p1Merged = makeItem({
      id: 'err-merged',
      subjectNumber: 401,
      updatedAt: '2026-12-22T12:00:00.000Z',
    })
    const p1Keep = makeItem({
      id: 'err-keep',
      subjectNumber: 402,
      reason: 'mention',
      unread: true,
      updatedAt: '2026-12-22T11:00:00.000Z',
    })
    db.setEnrichment(getEnrichmentCacheKey(p1Merged)!, {
      state: 'merged',
      participants: [],
      fetchedAt: Date.now(),
      updatedAt: p1Merged.updatedAt,
    })
    db.setEnrichment(getEnrichmentCacheKey(p1Keep)!, {
      state: 'open',
      participants: [],
      fetchedAt: Date.now(),
      updatedAt: p1Keep.updatedAt,
    })

    const markDone = vi.fn().mockResolvedValue(undefined)
    let mode: 'failPage2' | 'notModified' = 'failPage2'
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        if (mode === 'notModified')
          return { items: [], throttled: false, notModified: true }
        options?.onPage?.([p1Merged, p1Keep], 1)
        await waitForCondition(() => markDone.mock.calls.length === 1)
        throw new Error('network down')
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)

    expect(service.getStatus().error).toBe('network down')
    expect(service.getStatus().syncing).toBe(false)
    expect(db.getNotifications().map(i => i.id)).toEqual(['err-keep'])
    expect(db.getDismissedLog().map(e => e.notificationId)).toEqual(['err-merged'])

    // Seed a leftover cached merged item and verify a 304 notModified poll still auto-dismisses it
    const leftover = makeItem({
      id: 'cached-merged',
      subjectNumber: 403,
      updatedAt: '2026-12-22T10:30:00.000Z',
    })
    db.setEnrichment(getEnrichmentCacheKey(leftover)!, {
      state: 'merged',
      participants: [],
      fetchedAt: Date.now(),
      updatedAt: leftover.updatedAt,
    })
    db.replaceNotifications([p1Keep, leftover])

    mode = 'notModified'
    await service.sync(false)
    service.stopPolling()

    expect(markDone).toHaveBeenCalledWith('cached-merged')
    expect(gateway.enrichThreads).not.toHaveBeenCalled()
    expect(db.getNotifications().map(i => i.id)).toEqual(['err-keep'])
    expect(db.getDismissedLog().map(e => e.notificationId).sort()).toEqual(['cached-merged', 'err-merged'])
  })

  it('refreshes an open PR that became merged, auto-dismisses it, and respects pinned and dryRun settings', async () => {
    const db = makeDb()
    const baseItem: NotificationItem = {
      id: 'pr-10',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Feature PR',
      reason: 'mention',
      unread: false,
      subjectKind: 'pull_request',
      subjectNumber: 10,
      subjectUrl: 'https://github.com/antfu/unocss/pull/10',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
      enrichment: {
        state: 'open',
        participants: [],
        fetchedAt: Date.now(),
        updatedAt: '2026-12-22T10:00:00.000Z',
      },
    }
    const pinnedItem: NotificationItem = {
      ...baseItem,
      id: 'pr-11',
      subjectNumber: 11,
      subjectUrl: 'https://github.com/antfu/unocss/pull/11',
      pinned: true,
    }
    db.setPinned('pr-11', true)
    db.replaceNotifications([baseItem, pinnedItem])
    // Seed stale 'open' cache in SQLite to verify refreshItem bypasses cache
    db.setEnrichment(getEnrichmentCacheKey(baseItem)!, baseItem.enrichment!)
    db.setEnrichment(getEnrichmentCacheKey(pinnedItem)!, pinnedItem.enrichment!)

    const markDone = vi.fn().mockResolvedValue(undefined)
    const enrichThreads = vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
      const map = new Map<string, ThreadEnrichment>()
      for (const t of targets) {
        map.set(getEnrichmentCacheKey(t)!, {
          state: 'merged',
          participants: [],
          fetchedAt: Date.now(),
          updatedAt: t.updatedAt,
        })
      }
      return map
    })
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const onNotifications = vi.fn()
    const onDismissed = vi.fn()
    const service = new SyncService(db, {
      onNotifications,
      onDismissed,
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)
    service.stopPolling()

    // Unpinned read PR becomes merged -> auto-dismissed via preset:closed-or-merged
    await service.refreshItem('pr-10')
    expect(markDone).toHaveBeenCalledTimes(1)
    expect(markDone).toHaveBeenCalledWith('pr-10')
    expect(db.getNotifications().map(i => i.id)).toEqual(['pr-11'])
    expect(db.getDismissedLog()).toHaveLength(1)
    expect(db.getDismissedLog()[0]?.notificationId).toBe('pr-10')
    expect(db.getEnrichment(getEnrichmentCacheKey(baseItem)!)?.state).toBe('merged')
    expect(onDismissed).toHaveBeenCalledTimes(1)

    // Pinned PR becomes merged -> updated in place, NOT dismissed
    await service.refreshItem('pr-11')
    expect(markDone).toHaveBeenCalledTimes(1)
    expect(db.getNotifications()).toHaveLength(1)
    expect(db.getNotifications()[0]?.enrichment?.state).toBe('merged')

    // Dry-run mode -> updated in place with dryRunMatch, NOT dismissed
    const dryRunItem: NotificationItem = {
      ...baseItem,
      id: 'pr-12',
      subjectNumber: 12,
      subjectUrl: 'https://github.com/antfu/unocss/pull/12',
    }
    db.saveSettings({
      ...db.getSettings(),
      dryRun: true,
    })
    db.upsertNotification(dryRunItem)
    await service.refreshItem('pr-12')
    expect(markDone).toHaveBeenCalledTimes(1)
    const refreshedDryRun = db.getNotifications().find(i => i.id === 'pr-12')
    expect(refreshedDryRun?.enrichment?.state).toBe('merged')
    expect(refreshedDryRun?.dryRunMatch?.ruleId).toBe('preset:closed-or-merged')
  })

  it('updates item state in place when refreshed state does not trigger auto-dismiss', async () => {
    const db = makeDb()
    const updatedAt = new Date().toISOString()
    const draftPr: NotificationItem = {
      id: 'pr-20',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Draft PR',
      reason: 'review_requested',
      unread: false,
      subjectKind: 'pull_request',
      subjectNumber: 20,
      subjectUrl: 'https://github.com/antfu/unocss/pull/20',
      updatedAt,
      pinned: false,
      enrichment: {
        state: 'draft',
        participants: [],
        fetchedAt: Date.now(),
        updatedAt,
      },
    }
    db.replaceNotifications([draftPr])

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads: vi.fn().mockResolvedValue(new Map([
        [
          getEnrichmentCacheKey(draftPr)!,
          {
            state: 'open',
            participants: [
              { login: 'antfu', isBot: false },
            ],
            commentCount: 3,
            fetchedAt: Date.now(),
            updatedAt: draftPr.updatedAt,
          },
        ],
      ])),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    let latestEmitted: NotificationItem[] = []
    const service = new SyncService(db, {
      onNotifications: (items) => {
        latestEmitted = items
      },
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)
    service.stopPolling()

    await service.refreshItem('pr-20')

    expect(db.getNotifications()[0]?.enrichment?.state).toBe('open')
    expect(db.getNotifications()[0]?.enrichment?.commentCount).toBe(3)
    expect(latestEmitted[0]?.enrichment?.state).toBe('open')
    expect(gateway.markDone).not.toHaveBeenCalled()
  })

  it('safely coordinates refreshItem with an active sync (inFlightItems, syncRemovedIds, and refreshed enrichment)', async () => {
    const db = makeDb()
    const prMerged: NotificationItem = {
      id: 'sync-pr-1',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Will be merged during sync',
      reason: 'subscribed',
      unread: false,
      subjectKind: 'pull_request',
      subjectNumber: 101,
      subjectUrl: 'https://github.com/antfu/unocss/pull/101',
      updatedAt: '2026-12-22T12:00:00.000Z',
      pinned: false,
    }
    const prOpened: NotificationItem = {
      ...prMerged,
      id: 'sync-pr-2',
      title: 'Will become open during sync',
      reason: 'mention',
      subjectNumber: 102,
      subjectUrl: 'https://github.com/antfu/unocss/pull/102',
      updatedAt: '2026-12-22T11:00:00.000Z',
    }
    // Pre-cache both as draft so sync() skips enriching them in enrichMissingThreads
    const freshNow = Date.now()
    db.setEnrichment(getEnrichmentCacheKey(prMerged)!, {
      state: 'open',
      participants: [],
      fetchedAt: freshNow,
      updatedAt: prMerged.updatedAt,
    })
    db.setEnrichment(getEnrichmentCacheKey(prOpened)!, {
      state: 'draft',
      participants: [],
      fetchedAt: freshNow,
      updatedAt: prOpened.updatedAt,
    })
    const extraToEnrich: NotificationItem = {
      ...prOpened,
      id: 'sync-pr-3',
      title: 'Uncached item to pause sync in enrichment',
      subjectNumber: 103,
      subjectUrl: 'https://github.com/antfu/unocss/pull/103',
      updatedAt: '2026-12-22T10:00:00.000Z',
    }

    let releasePage2!: () => void
    const page2Gate = new Promise<void>((resolve) => {
      releasePage2 = resolve
    })
    let notifyPage1Ready!: () => void
    const page1Ready = new Promise<void>((resolve) => {
      notifyPage1Ready = resolve
    })

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        options?.onPage?.([prMerged, prOpened], 1)
        notifyPage1Ready()
        await page2Gate
        options?.onPage?.([prMerged, prOpened, extraToEnrich], 2)
        return {
          items: [prMerged, prOpened, extraToEnrich],
          throttled: false,
        }
      }),
      enrichThreads: vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
        const map = new Map<string, ThreadEnrichment>()
        for (const t of targets) {
          map.set(getEnrichmentCacheKey(t)!, {
            state: t.id === 'sync-pr-1'
              ? 'merged'
              : 'open',
            fetchedAt: Date.now(),
            updatedAt: t.updatedAt,
          })
        }
        return map
      }),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    let latestEmitted: NotificationItem[] = []
    const service = new SyncService(db, {
      onNotifications: (items) => {
        latestEmitted = items
      },
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    const syncPromise = service.sync(true)
    await page1Ready

    // While sync() is paused between pages, refresh both items
    await service.refreshItem('sync-pr-1')
    await service.refreshItem('sync-pr-2')

    expect(latestEmitted.map(i => i.id)).toEqual(['sync-pr-2'])
    expect(latestEmitted.find(i => i.id === 'sync-pr-2')?.enrichment?.state).toBe('open')

    releasePage2()
    await syncPromise
    service.stopPolling()

    // sync-pr-1 must NOT be resurrected by sync() finishing; sync-pr-2 must retain its refreshed 'open' state
    expect(db.getNotifications().map(i => i.id)).toEqual(['sync-pr-2', 'sync-pr-3'])
    expect(db.getNotifications().find(i => i.id === 'sync-pr-2')?.enrichment?.state).toBe('open')
  })

  it('deduplicates in-flight refreshes, enforces cooldown, and fails silently on errors or non-enrichable items', async () => {
    vi.useFakeTimers()
    try {
      const db = makeDb()
      const pr: NotificationItem = {
        id: 'pr-30',
        repoOwner: 'antfu',
        repoName: 'unocss',
        repoFullName: 'antfu/unocss',
        title: 'Rate-limited PR',
        reason: 'mention',
        unread: false,
        subjectKind: 'pull_request',
        subjectNumber: 30,
        subjectUrl: 'https://github.com/antfu/unocss/pull/30',
        updatedAt: '2026-12-22T10:00:00.000Z',
        pinned: false,
      }
      const commitItem: NotificationItem = {
        ...pr,
        id: 'commit-1',
        subjectKind: 'commit',
        subjectNumber: undefined,
        subjectUrl: 'https://github.com/antfu/unocss/commit/abc123',
      }
      db.replaceNotifications([pr, commitItem])

      let resolveEnrich!: () => void
      const enrichGate = new Promise<void>((resolve) => {
        resolveEnrich = resolve
      })
      let callCount = 0
      const enrichThreads = vi.fn().mockImplementation(async () => {
        callCount++
        if (callCount === 1) {
          await enrichGate
          return new Map([
            [
              getEnrichmentCacheKey(pr)!,
              {
                state: 'open',
                participants: [],
                fetchedAt: Date.now(),
                updatedAt: pr.updatedAt,
              },
            ],
          ])
        }
        throw new Error('API rate limit exceeded')
      })

      const gateway: GitHubGateway = {
        getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
        listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
        enrichThreads,
        markRead: vi.fn().mockResolvedValue(undefined),
        markDone: vi.fn().mockResolvedValue(undefined),
        unsubscribe: vi.fn().mockResolvedValue(undefined),
      }

      const service = new SyncService(db, {
        onNotifications: vi.fn(),
        onDismissed: vi.fn(),
        onSyncStatus: vi.fn(),
        onUnreadCount: vi.fn(),
      })

      // Unauthenticated (no gateway) is a silent no-op
      await service.refreshItem('pr-30')
      expect(enrichThreads).not.toHaveBeenCalled()

      service.setGateway(gateway)
      service.stopPolling()

      // Non-enrichable or missing items do not hit GitHub
      await service.refreshItem('commit-1')
      await service.refreshItem('does-not-exist')
      expect(enrichThreads).not.toHaveBeenCalled()

      // Concurrent calls for the same ID deduplicate to 1 API call
      const first = service.refreshItem('pr-30')
      const second = service.refreshItem('pr-30')
      resolveEnrich()
      await Promise.all([first, second])
      expect(enrichThreads).toHaveBeenCalledTimes(1)

      // Immediate retry within cooldown is suppressed
      await service.refreshItem('pr-30')
      expect(enrichThreads).toHaveBeenCalledTimes(1)

      // After cooldown expires, errors fail silently without wiping stored items
      vi.advanceTimersByTime(3_000)
      await service.refreshItem('pr-30')
      expect(enrichThreads).toHaveBeenCalledTimes(2)
      expect(db.getNotifications().map(i => i.id)).toEqual(['pr-30', 'commit-1'])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('does not resurrect an item that was manually marked done while refreshItem was in flight', async () => {
    const db = makeDb()
    const pr: NotificationItem = {
      id: 'pr-40',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Race PR',
      reason: 'mention',
      unread: false,
      subjectKind: 'pull_request',
      subjectNumber: 40,
      subjectUrl: 'https://github.com/antfu/unocss/pull/40',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }
    db.replaceNotifications([pr])

    let resolveEnrich!: () => void
    const enrichGate = new Promise<void>((resolve) => {
      resolveEnrich = resolve
    })
    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads: vi.fn().mockImplementation(async () => {
        await enrichGate
        return new Map([
          [
            getEnrichmentCacheKey(pr)!,
            {
              state: 'open',
              participants: [],
              fetchedAt: Date.now(),
              updatedAt: pr.updatedAt,
            },
          ],
        ])
      }),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)
    service.stopPolling()

    const refreshPromise = service.refreshItem('pr-40')
    await service.markDone('pr-40')
    resolveEnrich()
    await refreshPromise

    expect(db.getNotifications()).toHaveLength(0)
    expect(markDone).toHaveBeenCalledTimes(1)
  })

  it('coordinates refreshItem with parallel multi-page sync without overwriting fresh enrichment or duplicating auto-dismiss', async () => {
    const db = makeDb()
    const draftToOpen = makeItem({
      id: 'par-1',
      subjectNumber: 501,
      reason: 'mention',
      unread: true,
      updatedAt: '2026-12-22T12:00:00.000Z',
    })
    const refreshDismissed = makeItem({
      id: 'par-2',
      subjectNumber: 502,
      updatedAt: '2026-12-22T11:50:00.000Z',
    })
    const pipelineDismissed = makeItem({
      id: 'par-3',
      subjectNumber: 503,
      updatedAt: '2026-12-22T11:40:00.000Z',
    })
    const page2Keep = makeItem({
      id: 'par-4',
      subjectNumber: 504,
      reason: 'mention',
      unread: true,
      updatedAt: '2026-12-22T11:00:00.000Z',
    })

    const freshNow = Date.now()
    // Seed cached enrichments: par-1 is 'draft', par-2 is 'open', par-3 is 'merged' (auto-dismissed by pipeline on page 1)
    db.setEnrichment(getEnrichmentCacheKey(draftToOpen)!, {
      state: 'draft',
      participants: [],
      fetchedAt: freshNow,
      updatedAt: draftToOpen.updatedAt,
    })
    db.setEnrichment(getEnrichmentCacheKey(refreshDismissed)!, {
      state: 'open',
      participants: [],
      fetchedAt: freshNow,
      updatedAt: refreshDismissed.updatedAt,
    })
    db.setEnrichment(getEnrichmentCacheKey(pipelineDismissed)!, {
      state: 'merged',
      participants: [],
      fetchedAt: freshNow,
      updatedAt: pipelineDismissed.updatedAt,
    })

    let resolvePage2!: () => void
    const page2Gate = new Promise<void>((resolve) => {
      resolvePage2 = resolve
    })

    const markDone = vi.fn().mockResolvedValue(undefined)
    const enrichThreads = vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
      const map = new Map<string, ThreadEnrichment>()
      for (const t of targets) {
        map.set(getEnrichmentCacheKey(t)!, {
          state: t.id === 'par-2'
            ? 'merged'
            : 'open',
          participants: [],
          fetchedAt: Date.now(),
          updatedAt: t.updatedAt,
        })
      }
      return map
    })

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        const page1 = [draftToOpen, refreshDismissed, pipelineDismissed]
        options?.onPage?.(page1, 1)
        await page2Gate
        const all = [...page1, page2Keep]
        options?.onPage?.(all, 2)
        return { items: all, throttled: false }
      }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    let latestEmitted: NotificationItem[] = []
    const service = new SyncService(db, {
      onNotifications: (items) => {
        latestEmitted = items
      },
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    const syncPromise = service.sync(true)
    // Wait until parallel pipeline finishes auto-dismissing par-3 during page 1
    await waitForCondition(() => db.getDismissedLog().some(e => e.notificationId === 'par-3'))

    // Calling refreshItem on par-3 (already dismissed by pipeline) must be a clean no-op
    await service.refreshItem('par-3')
    expect(enrichThreads).not.toHaveBeenCalled()

    // Refresh par-1 (draft -> open) and par-2 (open -> merged -> auto-dismissed) while page 2 is still pending
    await service.refreshItem('par-1')
    await service.refreshItem('par-2')

    expect(latestEmitted.map(i => i.id)).toEqual(['par-1'])
    expect(latestEmitted[0]?.enrichment?.state).toBe('open')

    // Release page 2 (cumulative itemsSoFar still contains par-1, par-2, par-3)
    resolvePage2()
    await syncPromise
    service.stopPolling()

    // par-1 retains refreshed 'open' state; par-2 & par-3 are not resurrected or duplicate-dismissed
    expect(db.getNotifications().map(i => i.id)).toEqual(['par-1', 'par-4'])
    expect(db.getNotifications().find(i => i.id === 'par-1')?.enrichment?.state).toBe('open')
    expect(markDone).toHaveBeenCalledTimes(2)
    expect(db.getDismissedLog().map(e => e.notificationId).sort()).toEqual(['par-2', 'par-3'])
  })

  it('auto-dismisses older release tags across multi-page streaming sync in both arrival orders', async () => {
    // Case 1: v0.9.2 on page 1, v0.9.1 & v0.9.0 on page 2
    const db1 = makeDb()
    const r2 = makeRelease('rel-092', 'v0.9.2', '2026-12-12T10:00:00.000Z')
    const r1 = makeRelease('rel-091', 'v0.9.1', '2026-12-03T10:00:00.000Z')
    const r0 = makeRelease('rel-090', 'v0.9.0', '2026-12-02T10:00:00.000Z')
    const markDone1 = vi.fn().mockResolvedValue(undefined)
    const gateway1: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        options?.onPage?.([r2], 1)
        await Promise.resolve()
        options?.onPage?.([r2, r1, r0], 2)
        return {
          items: [r2, r1, r0],
          throttled: false,
        }
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: markDone1,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }
    const service1 = new SyncService(db1, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service1.setGateway(gateway1)
    await service1.sync(true)
    service1.stopPolling()

    expect(markDone1).toHaveBeenCalledTimes(2)
    expect(db1.getNotifications().map(i => i.id)).toEqual(['rel-092'])
    expect(db1.getDismissedLog().map(e => e.notificationId).sort()).toEqual(['rel-090', 'rel-091'])
    expect(db1.getDismissedLog().every(e => e.ruleId === 'preset:older-releases')).toBe(true)

    // Case 2: reverse order (v0.9.1 & v0.9.0 on page 1, v0.9.2 on page 2)
    const db2 = makeDb()
    const markDone2 = vi.fn().mockResolvedValue(undefined)
    const gateway2: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        options?.onPage?.([r1, r0], 1)
        await Promise.resolve()
        options?.onPage?.([r1, r0, r2], 2)
        return {
          items: [r1, r0, r2],
          throttled: false,
        }
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: markDone2,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }
    const service2 = new SyncService(db2, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service2.setGateway(gateway2)
    await service2.sync(true)
    service2.stopPolling()

    expect(markDone2).toHaveBeenCalledTimes(2)
    expect(db2.getNotifications().map(i => i.id)).toEqual(['rel-092'])
    expect(db2.getDismissedLog().map(e => e.notificationId).sort()).toEqual(['rel-090', 'rel-091'])
  })

  it('applies dryRun badges on superseded releases and updates them on reEvaluateDryRunBadges', async () => {
    const db = makeDb()
    db.saveSettings({
      ...db.getSettings(),
      dryRun: true,
    })

    const releases: NotificationItem[] = [
      {
        id: 'rel-2',
        repoOwner: 'antfu',
        repoName: 'eslint-config',
        repoFullName: 'antfu/eslint-config',
        title: 'v0.9.2',
        reason: 'subscribed',
        unread: true,
        subjectKind: 'release',
        subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v0.9.2',
        updatedAt: '2026-12-12T10:00:00.000Z',
        pinned: false,
      },
      {
        id: 'rel-1',
        repoOwner: 'antfu',
        repoName: 'eslint-config',
        repoFullName: 'antfu/eslint-config',
        title: 'v0.9.1',
        reason: 'subscribed',
        unread: true,
        subjectKind: 'release',
        subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v0.9.1',
        updatedAt: '2026-12-03T10:00:00.000Z',
        pinned: false,
      },
      {
        id: 'rel-0',
        repoOwner: 'antfu',
        repoName: 'eslint-config',
        repoFullName: 'antfu/eslint-config',
        title: 'v0.9.0',
        reason: 'subscribed',
        unread: true,
        subjectKind: 'release',
        subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v0.9.0',
        updatedAt: '2026-12-02T10:00:00.000Z',
        pinned: false,
      },
    ]

    db.setPinned('rel-1', true)

    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: releases,
        throttled: false,
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)
    service.stopPolling()

    expect(markDone).not.toHaveBeenCalled()
    const afterSync = db.getNotifications()
    expect(afterSync.find(i => i.id === 'rel-2')?.dryRunMatch).toBeUndefined()
    expect(afterSync.find(i => i.id === 'rel-1')?.dryRunMatch).toBeUndefined()
    expect(afterSync.find(i => i.id === 'rel-0')?.dryRunMatch).toEqual({
      ruleId: 'preset:older-releases',
      ruleName: 'Superseded by v0.9.2',
      action: 'markDone',
    })

    // Disabling olderReleases clears the dryRun badge
    const settings = db.getSettings()
    db.saveSettings({
      ...settings,
      presets: { ...settings.presets, olderReleases: false },
    })
    service.reEvaluateDryRunBadges()
    expect(db.getNotifications().find(i => i.id === 'rel-0')?.dryRunMatch).toBeUndefined()

    // Re-enabling olderReleases restores the dryRun badge
    db.saveSettings({
      ...settings,
      presets: { ...settings.presets, olderReleases: true },
    })
    service.reEvaluateDryRunBadges()
    expect(db.getNotifications().find(i => i.id === 'rel-0')?.dryRunMatch?.ruleId).toBe('preset:older-releases')
  })

  it('auto-dismisses cached older releases when sync receives notModified', async () => {
    const db = makeDb()
    const cachedReleases: NotificationItem[] = [
      {
        id: 'c-old',
        repoOwner: 'antfu',
        repoName: 'eslint-config',
        repoFullName: 'antfu/eslint-config',
        title: 'v0.9.0',
        reason: 'subscribed',
        unread: true,
        subjectKind: 'release',
        subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v0.9.0',
        updatedAt: '2026-12-02T10:00:00.000Z',
        pinned: false,
      },
      {
        id: 'c-new',
        repoOwner: 'antfu',
        repoName: 'eslint-config',
        repoFullName: 'antfu/eslint-config',
        title: 'v0.9.2',
        reason: 'subscribed',
        unread: true,
        subjectKind: 'release',
        subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v0.9.2',
        updatedAt: '2026-12-12T10:00:00.000Z',
        pinned: false,
      },
    ]
    db.replaceNotifications(cachedReleases)

    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [],
        throttled: false,
        notModified: true,
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(false)
    service.stopPolling()

    expect(markDone).toHaveBeenCalledTimes(1)
    expect(markDone).toHaveBeenCalledWith('c-old')
    expect(db.getNotifications().map(i => i.id)).toEqual(['c-new'])
    expect(db.getDismissedLog()[0]?.ruleId).toBe('preset:older-releases')
  })

  it('propagates rateLimitResetAt from REST and GraphQL rate-limit errors and clears it on next successful sync', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-22T13:00:00.000Z'))
      const db = makeDb()
      const restResetAt = new Date('2026-12-22T13:45:00.000Z')
      const fallbackResetMs = Date.parse('2026-12-22T14:00:00.000Z')
      const gqlResetAt = new Date('2026-12-22T14:15:00.000Z')

      let attempt = 0
      const listAllNotifications = vi.fn().mockImplementation(async () => {
        attempt++
        if (attempt === 1)
          throw new RateLimitedError('Rate limited by the forge', 403, '', { resetAt: restResetAt })
        if (attempt === 2)
          throw new RateLimitedError('Rate limited by the forge', 403, '')
        return {
          items: [
            makeItem({ id: 'rl-1', subjectNumber: 42 }),
          ],
          throttled: false,
        }
      })
      const resolveRateLimitResetAt = vi.fn().mockResolvedValue(fallbackResetMs)
      const enrichThreads = vi.fn()
        .mockRejectedValueOnce(new RateLimitedError('GraphQL request failed: API rate limit already exceeded', 200, '', { resetAt: gqlResetAt }))
        .mockResolvedValueOnce(new Map())

      const gateway: GitHubGateway = {
        getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
        listAllNotifications,
        enrichThreads,
        markRead: vi.fn().mockResolvedValue(undefined),
        markDone: vi.fn().mockResolvedValue(undefined),
        unsubscribe: vi.fn().mockResolvedValue(undefined),
        resolveRateLimitResetAt,
      }

      const service = new SyncService(db, {
        onNotifications: vi.fn(),
        onDismissed: vi.fn(),
        onSyncStatus: vi.fn(),
        onUnreadCount: vi.fn(),
      }, { mutationPacingMs: 0 })
      service.setGateway(gateway)

      // 1. REST rate limit with resetAt on error persists and gates immediate re-sync
      await service.sync(true)
      expect(service.getStatus().error).toBe('Rate limited by the forge')
      expect(service.getStatus().rateLimitResetAt).toBe(restResetAt.getTime())
      expect(resolveRateLimitResetAt).not.toHaveBeenCalled()

      // While rate-limited, another sync attempt makes 0 API calls
      await service.sync(true)
      expect(listAllNotifications).toHaveBeenCalledTimes(1)

      // 2. After reset window passes, REST rate limit without resetAt falls back to gateway.resolveRateLimitResetAt
      vi.setSystemTime(new Date(restResetAt.getTime() + 1000))
      await service.sync(true)
      expect(resolveRateLimitResetAt).toHaveBeenCalledTimes(1)
      expect(service.getStatus().rateLimitResetAt).toBe(fallbackResetMs)

      // 3. After fallback reset, sync succeeds (0 GraphQL), then lazy enrichItems hits GraphQL rate limit
      vi.setSystemTime(new Date(fallbackResetMs + 1000))
      await service.sync(true)
      expect(db.getNotifications().map(i => i.id)).toEqual(['rl-1'])
      await service.enrichItems(['rl-1'])
      expect(service.getStatus().error).toContain('rate limit')
      expect(service.getStatus().rateLimitResetAt).toBe(gqlResetAt.getTime())

      // 4. After GraphQL reset window passes, subsequent successful sync clears error and rateLimitResetAt
      vi.setSystemTime(new Date(gqlResetAt.getTime() + 1000))
      await service.sync(true)
      service.stopPolling()
      expect(service.getStatus().error).toBeUndefined()
      expect(service.getStatus().rateLimitResetAt).toBeNull()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('caches merged PRs permanently and reuses unchanged closed/open enrichments with 0 GraphQL calls', async () => {
    const db = makeDb()
    const now = Date.parse('2026-12-22T12:00:00.000Z')
    const thirtyDaysAgo = now - 1000 * 60 * 60 * 24 * 30
    const threeDaysAgo = now - 1000 * 60 * 60 * 24 * 3
    const twelveHoursAgo = now - 1000 * 60 * 60 * 12

    // Unit-check freshness helper directly
    expect(isEnrichmentCacheFresh({
      state: 'merged',
      participants: [],
      fetchedAt: thirtyDaysAgo,
      updatedAt: '2026-11-01T00:00:00.000Z',
    }, '2026-12-22T11:00:00.000Z', now)).toBe(true)

    expect(isEnrichmentCacheFresh({
      state: 'closed',
      participants: [],
      fetchedAt: threeDaysAgo,
      updatedAt: '2026-12-19T00:00:00.000Z',
    }, '2026-12-19T00:00:00.000Z', now)).toBe(true)

    expect(isEnrichmentCacheFresh({
      state: 'open',
      participants: [],
      fetchedAt: twelveHoursAgo,
      updatedAt: '2026-12-22T00:00:00.000Z',
    }, '2026-12-22T00:00:00.000Z', now)).toBe(true)

    // Changed updatedAt immediately invalidates non-merged cache
    expect(isEnrichmentCacheFresh({
      state: 'open',
      participants: [],
      fetchedAt: now - 1000,
      updatedAt: '2026-12-22T00:00:00.000Z',
    }, '2026-12-22T01:00:00.000Z', now)).toBe(false)

    // End-to-end sync check: 0 GraphQL calls for merged (30d old), unchanged closed (3d old), unchanged open (12h old)
    const mergedPinned = makeItem({
      id: 'cache-merged',
      subjectNumber: 601,
      reason: 'mention',
      unread: true,
      updatedAt: '2026-12-22T11:00:00.000Z',
    })
    const closedUnreadMention = makeItem({
      id: 'cache-closed',
      subjectNumber: 602,
      subjectKind: 'issue',
      reason: 'mention',
      unread: true,
      updatedAt: '2026-12-19T00:00:00.000Z',
    })
    const openMention = makeItem({
      id: 'cache-open',
      subjectNumber: 603,
      reason: 'mention',
      unread: true,
      updatedAt: '2026-12-22T00:00:00.000Z',
    })
    db.setPinned('cache-merged', true)
    db.setEnrichments([
      [
        getEnrichmentCacheKey(mergedPinned)!,
        {
          state: 'merged',
          participants: [],
          fetchedAt: thirtyDaysAgo,
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      [
        getEnrichmentCacheKey(closedUnreadMention)!,
        {
          state: 'closed',
          participants: [],
          fetchedAt: Date.now() - 1000 * 60 * 60 * 24 * 3,
          updatedAt: closedUnreadMention.updatedAt,
        },
      ],
      [
        getEnrichmentCacheKey(openMention)!,
        {
          state: 'open',
          participants: [],
          fetchedAt: Date.now() - 1000 * 60 * 60 * 12,
          updatedAt: openMention.updatedAt,
        },
      ],
    ])

    const enrichThreads = vi.fn().mockResolvedValue(new Map())
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [mergedPinned, closedUnreadMention, openMention],
        throttled: false,
      }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)
    expect(enrichThreads).not.toHaveBeenCalled()

    // refreshItem also skips already-merged PRs with 0 GraphQL calls
    await service.refreshItem('cache-merged')
    expect(enrichThreads).not.toHaveBeenCalled()
    service.stopPolling()
  })

  it('persists ETag, runs incremental delta sync with early pagination stop, and preserves deeper cached items', async () => {
    const db = makeDb()
    const baseItems = [
      makeItem({
        id: 'i1',
        subjectNumber: 701,
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T12:00:00.000Z',
      }),
      makeItem({
        id: 'i2',
        subjectNumber: 702,
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T11:50:00.000Z',
      }),
      makeItem({
        id: 'i3',
        subjectNumber: 703,
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T11:40:00.000Z',
      }),
      makeItem({
        id: 'i4',
        subjectNumber: 704,
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T11:30:00.000Z',
      }),
      makeItem({
        id: 'deep-1',
        subjectNumber: 705,
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T10:00:00.000Z',
      }),
    ]
    for (const item of baseItems) {
      db.setEnrichment(getEnrichmentCacheKey(item)!, {
        state: 'open',
        participants: [],
        fetchedAt: Date.now(),
        updatedAt: item.updatedAt,
      })
    }

    const newItem = makeItem({
      id: 'new-top',
      subjectNumber: 706,
      reason: 'mention',
      unread: true,
      updatedAt: '2026-12-22T12:05:00.000Z',
    })

    const receivedCalls: Array<{ force?: boolean, etag?: string, hasStopCb: boolean }> = []
    let syncStep = 0
    const enrichThreads = vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
      const map = new Map<string, ThreadEnrichment>()
      for (const t of targets) {
        map.set(getEnrichmentCacheKey(t)!, {
          state: 'open',
          participants: [],
          fetchedAt: Date.now(),
          updatedAt: t.updatedAt,
        })
      }
      return map
    })

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        syncStep++
        receivedCalls.push({
          force: options?.force,
          etag: options?.etag,
          hasStopCb: Boolean(options?.shouldStopAfterPage),
        })

        if (syncStep === 1) {
          options?.onPage?.(baseItems, 1)
          return {
            items: baseItems,
            throttled: false,
            partial: false,
            etag: '"etag-v1"',
          }
        }

        // Incremental poll: i1 was deleted on GitHub (above stop boundary), new-top arrived, i2/i3/i4 unchanged
        const deltaPage = [
          newItem,
          baseItems[1],
          baseItems[2],
          baseItems[3],
        ]
        options?.onPage?.(deltaPage, 1)
        const stopped = options?.shouldStopAfterPage?.(deltaPage, 1) ?? false
        expect(stopped).toBe(true)
        return {
          items: deltaPage,
          throttled: false,
          partial: true,
          etag: '"etag-v2"',
        }
      }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    // 1. Initial full sync stores baseline + etag
    await service.sync(true)
    expect(db.getKv('notifications_etag')).toBe('"etag-v1"')
    expect(db.getNotifications().map(i => i.id)).toEqual(['i1', 'i2', 'i3', 'i4', 'deep-1'])

    // 2. Background incremental poll sends persisted etag + early-stop callback
    await service.sync(false)
    service.stopPolling()

    expect(receivedCalls[1]).toEqual({
      force: false,
      etag: '"etag-v1"',
      hasStopCb: true,
    })
    expect(db.getKv('notifications_etag')).toBe('"etag-v2"')
    // sync() makes 0 GraphQL calls even for brand-new notifications until viewed
    expect(enrichThreads).not.toHaveBeenCalled()
    // new-top added, i1 pruned (missing above boundary), i2..i4 kept, deep-1 preserved below boundary!
    expect(db.getNotifications().map(i => i.id)).toEqual(['new-top', 'i2', 'i3', 'i4', 'deep-1'])

    // Direct helper check: does NOT stop when tail has new/changed items
    const cachedById = new Map(baseItems.map(i => [i.id, i]))
    expect(shouldStopIncrementalPagination([newItem], cachedById, Date.parse('2026-12-22T12:00:00.000Z'))).toBe(false)
  })

  it('backs off polling and skips non-essential GraphQL work when rate limit quota is low', async () => {
    const now = Date.parse('2026-12-22T12:00:00.000Z')
    expect(computeNextPollDelayMs({ now })).toBe(60_000)
    expect(computeNextPollDelayMs({
      now,
      rateLimits: {
        core: { limit: 5000, remaining: 100, resetAt: now + 600_000 },
      },
    })).toBe(180_000)
    expect(computeNextPollDelayMs({
      now,
      rateLimits: {
        core: { limit: 5000, remaining: 10, resetAt: now + 600_000 },
      },
    })).toBe(601_000)
    expect(computeNextPollDelayMs({
      now,
      rateLimits: { rateLimitedUntil: now + 300_000 },
    })).toBe(301_000)

    const db = makeDb()
    const item = makeItem({
      id: 'rl-1',
      subjectNumber: 801,
      reason: 'mention',
      unread: true,
    })
    db.replaceNotifications([item])

    const enrichThreads = vi.fn().mockResolvedValue(new Map())
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [item],
        throttled: false,
      }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      getRateLimitSnapshot: () => ({
        graphql: { limit: 5000, remaining: 15, resetAt: Date.now() + 600_000 },
      }),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)
    await service.refreshItem('rl-1')
    service.stopPolling()

    expect(enrichThreads).not.toHaveBeenCalled()
  })

  it('skips redundant markRead API calls for already-read notifications and bounds markManyDone concurrency', async () => {
    const db = makeDb()
    const readItem = makeItem({ id: 'already-read', subjectNumber: 901, unread: false })
    const unreadItem = makeItem({ id: 'still-unread', subjectNumber: 902, unread: true })
    db.replaceNotifications([readItem, unreadItem])

    const markRead = vi.fn().mockResolvedValue(undefined)
    let inFlight = 0
    let maxConcurrent = 0
    const markDone = vi.fn().mockImplementation(async () => {
      inFlight++
      maxConcurrent = Math.max(maxConcurrent, inFlight)
      await new Promise(resolve => setTimeout(resolve, 5))
      inFlight--
    })

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead,
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)
    service.stopPolling()

    // Already-read item skips network request completely
    await service.markRead('already-read')
    expect(markRead).not.toHaveBeenCalled()

    // Unread item calls markRead once, and second call is skipped
    await service.markRead('still-unread')
    await service.markRead('still-unread')
    expect(markRead).toHaveBeenCalledTimes(1)

    // Bulk markManyDone bounds concurrency to 2 instead of firing all 12 concurrently
    const bulkIds = Array.from({ length: 12 }, (_, idx) => `bulk-${idx}`)
    await service.markManyDone(bulkIds)
    expect(markDone).toHaveBeenCalledTimes(12)
    expect(maxConcurrent).toBeLessThanOrEqual(2)
  })

  it('auto-dismisses cached older releases below the stop boundary during incremental partial sync', async () => {
    const db = makeDb()

    const unchangedTail = [
      makeItem({
        id: 't1',
        subjectNumber: 951,
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T11:50:00.000Z',
      }),
      makeItem({
        id: 't2',
        subjectNumber: 952,
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T11:40:00.000Z',
      }),
      makeItem({
        id: 't3',
        subjectNumber: 953,
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T11:30:00.000Z',
      }),
    ]
    for (const item of unchangedTail) {
      db.setEnrichment(getEnrichmentCacheKey(item)!, {
        state: 'open',
        participants: [],
        fetchedAt: Date.now(),
        updatedAt: item.updatedAt,
      })
    }

    const oldCachedRelease = makeRelease('rel-old-deep', 'v0.9.0', '2026-12-22T10:00:00.000Z')
    const newTopRelease = makeRelease('rel-new-top', 'v0.9.2', '2026-12-22T12:00:00.000Z')
    const initialBaseline = [...unchangedTail, oldCachedRelease]

    const markDone = vi.fn().mockResolvedValue(undefined)
    let syncStep = 0
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        syncStep++
        if (syncStep === 1) {
          options?.onPage?.(initialBaseline, 1)
          return {
            items: initialBaseline,
            throttled: false,
            partial: false,
            etag: '"rel-etag-1"',
          }
        }
        // Incremental poll: page 1 has new v0.9.2 + unchanged tail, stops before deeper oldCachedRelease
        const deltaPage = [newTopRelease, ...unchangedTail]
        options?.onPage?.(deltaPage, 1)
        expect(options?.shouldStopAfterPage?.(deltaPage, 1)).toBe(true)
        return {
          items: deltaPage,
          throttled: false,
          partial: true,
          etag: '"rel-etag-2"',
        }
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)
    expect(db.getNotifications().map(i => i.id)).toEqual(['t1', 't2', 't3', 'rel-old-deep'])

    // Incremental sync sees new v0.9.2 on page 1 and still supersedes cached v0.9.0 below the stop boundary
    await service.sync(false)
    service.stopPolling()

    expect(markDone).toHaveBeenCalledTimes(1)
    expect(markDone).toHaveBeenCalledWith('rel-old-deep')
    expect(db.getNotifications().map(i => i.id)).toEqual(['rel-new-top', 't1', 't2', 't3'])
    expect(db.getDismissedLog()[0]?.ruleId).toBe('preset:older-releases')
  })

  it('caches approvalStatus permanently once resolved and with short TTL while waiting', () => {
    const now = Date.parse('2026-12-22T12:00:00.000Z')
    const updatedAt = '2026-12-22T11:00:00.000Z'

    const resolved: ThreadEnrichment = {
      state: 'unknown',
      participants: [],
      approvalStatus: 'resolved',
      fetchedAt: now - 1000 * 60 * 60 * 24 * 30,
      updatedAt: '2026-11-01T00:00:00.000Z',
    }
    expect(isEnrichmentCacheFresh(resolved, updatedAt, now)).toBe(true)

    const waitingFresh: ThreadEnrichment = {
      state: 'unknown',
      participants: [],
      approvalStatus: 'waiting',
      fetchedAt: now - (APPROVAL_WAITING_TTL_MS - 1000),
      updatedAt,
    }
    expect(isEnrichmentCacheFresh(waitingFresh, updatedAt, now)).toBe(true)

    const waitingExpired: ThreadEnrichment = {
      ...waitingFresh,
      fetchedAt: now - APPROVAL_WAITING_TTL_MS,
    }
    expect(isEnrichmentCacheFresh(waitingExpired, updatedAt, now)).toBe(false)
    expect(isEnrichmentCacheFresh(waitingFresh, '2026-12-22T11:30:00.000Z', now)).toBe(false)
  })

  it('auto-dismisses stale (>24h) approval requests with 0 API calls and enriches <24h approvals with caching and graceful fallback', async () => {
    const db = makeDb()
    const now = Date.now()
    const makeApproval = (
      id: string,
      ageMs: number,
      runId?: string,
      overrides: Partial<NotificationItem> = {},
    ): NotificationItem => ({
      id,
      repoOwner: 'vite-pwa',
      repoName: 'astro',
      repoFullName: 'vite-pwa/astro',
      title: 'github-actions[bot] requested your review to deploy to an environment',
      reason: 'approval_requested',
      unread: true,
      subjectKind: 'other',
      subjectUrl: runId
        ? `https://github.com/vite-pwa/astro/actions/runs/${runId}`
        : 'https://github.com/vite-pwa/astro/actions',
      apiSubjectUrl: runId
        ? `https://api.github.com/repos/vite-pwa/astro/actions/runs/${runId}`
        : undefined,
      updatedAt: new Date(now - ageMs).toISOString(),
      pinned: false,
      ...overrides,
    })

    const staleUnread = makeApproval('stale-unread', MS_PER_DAY + 60_000, '1001', { unread: true })
    const staleRead = makeApproval('stale-read', MS_PER_DAY * 30, '1002', { unread: false })
    const stalePinned = makeApproval('stale-pinned', MS_PER_DAY * 5, '1003')
    const freshWaiting = makeApproval('fresh-waiting', 1000 * 60 * 60, '2001')
    const freshResolved = makeApproval('fresh-resolved', 1000 * 60 * 30, '2002')
    const freshNoRunId = makeApproval('fresh-no-run', 1000 * 60 * 20)
    const freshForbidden = makeApproval('fresh-403', 1000 * 60 * 15, '2403')

    db.setPinned('stale-pinned', true)

    const markDone = vi.fn().mockResolvedValue(undefined)
    const enrichThreads = vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
      const map = new Map<string, ThreadEnrichment>()
      for (const item of targets) {
        const key = getEnrichmentCacheKey(item)!
        if (item.id === 'fresh-waiting') {
          map.set(key, {
            state: 'unknown',
            participants: [],
            approvalStatus: 'waiting',
            fetchedAt: Date.now(),
            updatedAt: item.updatedAt,
          })
        }
        else if (item.id === 'fresh-resolved') {
          map.set(key, {
            state: 'unknown',
            participants: [],
            approvalStatus: 'resolved',
            fetchedAt: Date.now(),
            updatedAt: item.updatedAt,
          })
        }
        // fresh-403 returns nothing (graceful 403/404 skip)
      }
      return map
    })

    const allItems = [
      staleUnread,
      staleRead,
      stalePinned,
      freshWaiting,
      freshResolved,
      freshNoRunId,
      freshForbidden,
    ]
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: allItems,
        throttled: false,
      }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    // sync() dismisses >=24h approvals immediately with 0 API calls and defers <24h approvals until viewed
    await service.sync(true)
    expect(enrichThreads).not.toHaveBeenCalled()
    expect(markDone.mock.calls.map(c => c[0]).sort()).toEqual([
      'stale-read',
      'stale-unread',
    ])

    // Lazily enriching visible items checks only <24h unpinned approvals with a workflow run ID
    await service.enrichItems(allItems.map(i => i.id))
    const enrichedIds = enrichThreads.mock.calls.flatMap(call => (call[0] as NotificationItem[]).map(i => i.id))
    expect(enrichedIds.sort()).toEqual(['fresh-403', 'fresh-resolved', 'fresh-waiting'])

    // staleUnread, staleRead, and freshResolved were auto-dismissed
    expect(markDone.mock.calls.map(c => c[0]).sort()).toEqual([
      'fresh-resolved',
      'stale-read',
      'stale-unread',
    ])
    expect(db.getNotifications().map(i => i.id).sort()).toEqual([
      'fresh-403',
      'fresh-no-run',
      'fresh-waiting',
      'stale-pinned',
    ])

    // Resolved status is permanently cached in SQLite; waiting status is cached within short TTL
    expect(db.getEnrichment(getEnrichmentCacheKey(freshResolved)!)?.approvalStatus).toBe('resolved')
    expect(db.getEnrichment(getEnrichmentCacheKey(freshWaiting)!)?.approvalStatus).toBe('waiting')

    // Re-syncing and re-opening within 5m TTL makes 0 enrichment calls for fresh-waiting
    enrichThreads.mockClear()
    vi.mocked(gateway.listAllNotifications).mockResolvedValue({
      items: [freshWaiting, stalePinned],
      throttled: false,
    })
    await service.sync(true)
    await service.enrichItems(['fresh-waiting', 'stale-pinned'])
    service.stopPolling()
    expect(enrichThreads).not.toHaveBeenCalled()
  })

  it('respects dryRun, preset toggle, and refreshItem for approval_requested notifications', async () => {
    const db = makeDb()
    const now = Date.now()
    const staleApproval: NotificationItem = {
      id: 'app-stale',
      repoOwner: 'vite-pwa',
      repoName: 'astro',
      repoFullName: 'vite-pwa/astro',
      title: 'github-actions[bot] requested your review to deploy to an environment',
      reason: 'approval_requested',
      unread: true,
      subjectKind: 'other',
      subjectUrl: 'https://github.com/vite-pwa/astro/actions/runs/3001',
      apiSubjectUrl: 'https://api.github.com/repos/vite-pwa/astro/actions/runs/3001',
      updatedAt: new Date(now - MS_PER_DAY * 2).toISOString(),
      pinned: false,
    }
    const freshApproval: NotificationItem = {
      ...staleApproval,
      id: 'app-fresh',
      subjectUrl: 'https://github.com/vite-pwa/astro/actions/runs/3002',
      apiSubjectUrl: 'https://api.github.com/repos/vite-pwa/astro/actions/runs/3002',
      updatedAt: new Date(now - 1000 * 60 * 10).toISOString(),
    }

    // Dry-run mode: stale >=24h gets badge with 0 API calls; fresh <24h checks API and gets waiting/resolved badge
    db.saveSettings({
      ...db.getSettings(),
      dryRun: true,
    })

    const markDone = vi.fn().mockResolvedValue(undefined)
    let freshApprovalStatus: 'waiting' | 'resolved' = 'waiting'
    const enrichThreads = vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
      const map = new Map<string, ThreadEnrichment>()
      for (const item of targets) {
        map.set(getEnrichmentCacheKey(item)!, {
          state: 'unknown',
          participants: [],
          approvalStatus: freshApprovalStatus,
          fetchedAt: Date.now(),
          updatedAt: item.updatedAt,
        })
      }
      return map
    })

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [staleApproval, freshApproval],
        throttled: false,
      }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    await service.sync(true)
    expect(markDone).not.toHaveBeenCalled()
    expect(enrichThreads).not.toHaveBeenCalled()
    expect(db.getNotification('app-stale')?.dryRunMatch?.ruleId).toBe('preset:stale-or-resolved-approval')

    // Even in dryRun mode, lazy enrichItems skips >=24h approval and checks only <24h app-fresh
    await service.enrichItems(['app-stale', 'app-fresh'])
    expect(enrichThreads).toHaveBeenCalledTimes(1)
    expect((enrichThreads.mock.calls[0]?.[0] as NotificationItem[]).map(i => i.id)).toEqual(['app-fresh'])
    expect(db.getNotification('app-stale')?.dryRunMatch?.ruleId).toBe('preset:stale-or-resolved-approval')
    expect(db.getNotification('app-fresh')?.dryRunMatch).toBeUndefined()

    // Now disable dryRun, simulate user approving in web pane and leaving -> refreshItem auto-dismisses app-fresh
    db.saveSettings({
      ...db.getSettings(),
      dryRun: false,
    })
    freshApprovalStatus = 'resolved'
    enrichThreads.mockClear()

    await service.refreshItem('app-fresh')
    expect(enrichThreads).toHaveBeenCalledTimes(1)
    expect(markDone).toHaveBeenCalledWith('app-fresh')
    expect(db.getNotification('app-fresh')).toBeNull()
    expect(db.getEnrichment(getEnrichmentCacheKey(freshApproval)!)?.approvalStatus).toBe('resolved')

    // When preset is disabled, 0 API calls are made for <24h approvals
    db.saveSettings({
      ...db.getSettings(),
      presets: {
        ...db.getSettings().presets,
        staleOrResolvedApprovals: false,
      },
    })
    const anotherFresh: NotificationItem = {
      ...freshApproval,
      id: 'app-fresh-2',
      subjectUrl: 'https://github.com/vite-pwa/astro/actions/runs/3003',
      apiSubjectUrl: 'https://api.github.com/repos/vite-pwa/astro/actions/runs/3003',
    }
    vi.mocked(gateway.listAllNotifications).mockResolvedValue({
      items: [anotherFresh],
      throttled: false,
    })
    enrichThreads.mockClear()
    markDone.mockClear()

    await service.sync(true)
    service.stopPolling()

    expect(enrichThreads).not.toHaveBeenCalled()
    expect(markDone).not.toHaveBeenCalled()
    expect(db.getNotification('app-fresh-2')).not.toBeNull()
  })

  it('makes zero branch HEAD API calls when presets.ciActivity is enabled', async () => {
    const db = makeDb()
    const ciRun: NotificationItem = {
      id: 'ci-1',
      repoOwner: 'antfu',
      repoName: 'eslint-config',
      repoFullName: 'antfu/eslint-config',
      title: 'CI workflow run failed for main branch',
      reason: 'ci_activity',
      unread: true,
      subjectKind: 'check_suite',
      subjectUrl: 'https://github.com/antfu/eslint-config/actions',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }

    const markDone = vi.fn().mockResolvedValue(undefined)
    const fetchBranchHeads = vi.fn().mockResolvedValue(new Map())
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [ciRun],
        throttled: false,
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      fetchBranchHeads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)
    service.stopPolling()

    expect(fetchBranchHeads).not.toHaveBeenCalled()
    expect(markDone).toHaveBeenCalledWith('ci-1')
    expect(db.getDismissedLog()[0]?.ruleId).toBe('preset:ci-activity')
  })

  it('dismisses superseded and outdated-commit CI runs with cached branch HEAD checks when ciActivity is disabled', async () => {
    const db = makeDb()
    const baseSettings = db.getSettings()
    db.saveSettings({
      ...baseSettings,
      presets: {
        ...baseSettings.presets,
        ciActivity: false,
        outdatedCi: true,
        staleReviewOrCi: false,
      },
    })

    const ciItems: NotificationItem[] = [
      {
        id: 'ci-main-old',
        repoOwner: 'antfu',
        repoName: 'eslint-config',
        repoFullName: 'antfu/eslint-config',
        title: 'CI workflow run failed for main branch',
        reason: 'ci_activity',
        unread: true,
        subjectKind: 'check_suite',
        subjectUrl: 'https://github.com/antfu/eslint-config/actions',
        updatedAt: '2026-12-22T10:00:00.000Z',
        pinned: false,
      },
      {
        id: 'ci-main-new',
        repoOwner: 'antfu',
        repoName: 'eslint-config',
        repoFullName: 'antfu/eslint-config',
        title: 'CI workflow run failed for main branch',
        reason: 'ci_activity',
        unread: true,
        subjectKind: 'check_suite',
        subjectUrl: 'https://github.com/antfu/eslint-config/actions',
        updatedAt: '2026-12-22T10:30:00.000Z',
        pinned: false,
      },
      {
        id: 'ci-feat-latest',
        repoOwner: 'antfu',
        repoName: 'eslint-config',
        repoFullName: 'antfu/eslint-config',
        title: 'CI workflow run failed for feat/foo branch',
        reason: 'ci_activity',
        unread: true,
        subjectKind: 'check_suite',
        subjectUrl: 'https://github.com/antfu/eslint-config/actions',
        updatedAt: '2026-12-22T11:05:00.000Z',
        pinned: false,
      },
      {
        id: 'ci-pinned',
        repoOwner: 'antfu',
        repoName: 'eslint-config',
        repoFullName: 'antfu/eslint-config',
        title: 'CI workflow run failed for pinned/branch branch',
        reason: 'ci_activity',
        unread: true,
        subjectKind: 'check_suite',
        subjectUrl: 'https://github.com/antfu/eslint-config/actions',
        updatedAt: '2026-12-22T09:00:00.000Z',
        pinned: false,
      },
    ]
    db.setPinned('ci-pinned', true)

    const markDone = vi.fn().mockResolvedValue(undefined)
    const fetchBranchHeads = vi.fn().mockImplementation(async (targets: BranchHeadTarget[]) => {
      const map = new Map<string, BranchHeadInfo>()
      const now = Date.now()
      for (const target of targets) {
        const key = getBranchHeadCacheKey(target.repoFullName, target.branch)
        if (target.branch === 'main') {
          map.set(key, {
            oid: 'newcommit111',
            committedDate: '2026-12-22T10:45:00.000Z',
            fetchedAt: now,
          })
        }
        else if (target.branch === 'feat/foo') {
          map.set(key, {
            oid: 'samecommit222',
            committedDate: '2026-12-22T11:00:00.000Z',
            fetchedAt: now,
          })
        }
      }
      return map
    })

    let remainingItems = [...ciItems]
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async () => ({
        items: remainingItems,
        throttled: false,
      })),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      fetchBranchHeads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(true)

    // Only main and feat/foo were checked (pinned/branch skipped!)
    expect(fetchBranchHeads).toHaveBeenCalledTimes(1)
    const requestedBranches = fetchBranchHeads.mock.calls[0][0].map((t: BranchHeadTarget) => t.branch).sort()
    expect(requestedBranches).toEqual(['feat/foo', 'main'])

    // ci-main-old dismissed via Layer 1, ci-main-new dismissed via Layer 2 (newer commit on main)
    expect(markDone).toHaveBeenCalledTimes(2)
    expect(db.getNotifications().map(i => i.id).sort()).toEqual(['ci-feat-latest', 'ci-pinned'])
    expect(db.getDismissedLog().every(e => e.ruleId === 'preset:outdated-ci')).toBe(true)

    // Second sync within TTL reuses SQLite branch HEAD cache (0 extra fetchBranchHeads calls)
    remainingItems = [ciItems[2], ciItems[3]]
    await service.sync(true)
    service.stopPolling()

    expect(fetchBranchHeads).toHaveBeenCalledTimes(1)
    expect(isBranchHeadCacheFresh(db.getBranchHead(getBranchHeadCacheKey('antfu/eslint-config', 'feat/foo')), Date.now())).toBe(true)
  })

  it('applies dryRun badges for outdated CI runs, respects rate-limit guard, and updates on reEvaluateDryRunBadges', async () => {
    const db = makeDb()
    const baseSettings = db.getSettings()
    db.saveSettings({
      ...baseSettings,
      dryRun: true,
      presets: {
        ...baseSettings.presets,
        ciActivity: false,
        outdatedCi: true,
        staleReviewOrCi: false,
      },
    })

    const ciRun: NotificationItem = {
      id: 'ci-dry-1',
      repoOwner: 'antfu',
      repoName: 'eslint-config',
      repoFullName: 'antfu/eslint-config',
      title: 'CI workflow run failed for main branch',
      reason: 'ci_activity',
      unread: true,
      subjectKind: 'check_suite',
      subjectUrl: 'https://github.com/antfu/eslint-config/actions',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }

    const markDone = vi.fn().mockResolvedValue(undefined)
    const fetchBranchHeads = vi.fn().mockResolvedValue(new Map<string, BranchHeadInfo>([
      [
        getBranchHeadCacheKey('antfu/eslint-config', 'main'),
        {
          oid: 'newer123',
          committedDate: '2026-12-22T10:20:00.000Z',
          fetchedAt: Date.now(),
        },
      ],
    ]))

    let graphqlRemaining = 10
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [ciRun],
        throttled: false,
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      fetchBranchHeads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      getRateLimitSnapshot: () => ({
        graphql: {
          limit: 5000,
          remaining: graphqlRemaining,
          resetAt: Date.now() + 60_000,
        },
      }),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    // Critical GraphQL budget skips branch HEAD fetch
    await service.sync(true)
    expect(fetchBranchHeads).not.toHaveBeenCalled()
    expect(db.getNotifications()[0]?.dryRunMatch).toBeUndefined()

    // Once budget is healthy, dryRun attaches outdated-ci badge without calling markDone
    graphqlRemaining = 4500
    await service.sync(true)
    service.stopPolling()

    expect(fetchBranchHeads).toHaveBeenCalledTimes(1)
    expect(markDone).not.toHaveBeenCalled()
    expect(db.getNotifications()[0]?.dryRunMatch).toEqual({
      ruleId: 'preset:outdated-ci',
      ruleName: 'Outdated CI run (main)',
      action: 'markDone',
    })

    // Disabling outdatedCi clears badge; re-enabling restores it from SQLite cache
    const current = db.getSettings()
    db.saveSettings({
      ...current,
      presets: { ...current.presets, outdatedCi: false },
    })
    service.reEvaluateDryRunBadges()
    expect(db.getNotifications()[0]?.dryRunMatch).toBeUndefined()

    db.saveSettings({
      ...current,
      presets: { ...current.presets, outdatedCi: true },
    })
    service.reEvaluateDryRunBadges()
    expect(db.getNotifications()[0]?.dryRunMatch?.ruleId).toBe('preset:outdated-ci')
  })

  it('auto-dismisses cached outdated CI runs on 304 notModified when branch HEAD advances', async () => {
    const db = makeDb()
    const baseSettings = db.getSettings()
    db.saveSettings({
      ...baseSettings,
      presets: {
        ...baseSettings.presets,
        ciActivity: false,
        outdatedCi: true,
        staleReviewOrCi: false,
      },
    })

    const cachedCi: NotificationItem = {
      id: 'ci-cached-1',
      repoOwner: 'antfu',
      repoName: 'eslint-config',
      repoFullName: 'antfu/eslint-config',
      title: 'CI workflow run failed for main branch',
      reason: 'ci_activity',
      unread: true,
      subjectKind: 'check_suite',
      subjectUrl: 'https://github.com/antfu/eslint-config/actions',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }
    db.replaceNotifications([cachedCi])

    const markDone = vi.fn().mockResolvedValue(undefined)
    const fetchBranchHeads = vi.fn().mockResolvedValue(new Map<string, BranchHeadInfo>([
      [
        getBranchHeadCacheKey('antfu/eslint-config', 'main'),
        {
          oid: 'fresh999',
          committedDate: '2026-12-22T10:15:00.000Z',
          fetchedAt: Date.now(),
        },
      ],
    ]))
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [],
        throttled: false,
        notModified: true,
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      fetchBranchHeads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)

    await service.sync(false)
    service.stopPolling()

    expect(fetchBranchHeads).toHaveBeenCalledTimes(1)
    expect(markDone).toHaveBeenCalledWith('ci-cached-1')
    expect(db.getNotifications()).toHaveLength(0)
    expect(db.getDismissedLog()[0]?.ruleId).toBe('preset:outdated-ci')
  })

  it('runs 0 GraphQL calls on sync and lazily enriches only opened-repo items with showReactions flag & in-flight deduplication', async () => {
    const db = makeDb()
    db.saveSettings({
      ...db.getSettings(),
      showReactions: false,
    })

    const repoAOpen = makeItem({
      id: 'a-open',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      subjectNumber: 1,
      reason: 'mention',
    })
    const repoAMerged = makeItem({
      id: 'a-merged',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      subjectNumber: 2,
      reason: 'subscribed',
    })
    const repoBUnopened = makeItem({
      id: 'b-unopened',
      repoOwner: 'vitejs',
      repoName: 'vite',
      repoFullName: 'vitejs/vite',
      subjectNumber: 3,
      reason: 'subscribed',
    })

    let releaseFirstEnrich!: () => void
    const firstEnrichGate = new Promise<void>((resolve) => {
      releaseFirstEnrich = resolve
    })
    const enrichThreads = vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
      await firstEnrichGate
      const map = new Map<string, ThreadEnrichment>()
      for (const item of targets) {
        map.set(getEnrichmentCacheKey(item)!, {
          state: item.id === 'a-merged'
            ? 'merged'
            : 'open',
          fetchedAt: Date.now(),
          updatedAt: item.updatedAt,
        })
      }
      return map
    })
    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [repoAOpen, repoAMerged, repoBUnopened],
        throttled: false,
      }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    await service.sync(true)
    expect(enrichThreads).not.toHaveBeenCalled()
    expect(db.getNotifications().map(i => i.id).sort()).toEqual(['a-merged', 'a-open', 'b-unopened'])

    // Two concurrent lazy calls for repo A deduplicate to 1 GraphQL call (repo B stays unenriched)
    const p1 = service.enrichItems(['a-open', 'a-merged'])
    const p2 = service.enrichItems(['a-open', 'a-merged'])
    releaseFirstEnrich()
    await Promise.all([p1, p2])

    expect(enrichThreads).toHaveBeenCalledTimes(1)
    expect(enrichThreads.mock.calls[0]?.[0].map((i: NotificationItem) => i.id)).toEqual(['a-open', 'a-merged'])
    expect(enrichThreads.mock.calls[0]?.[1]).toEqual({
      includeAuthorAvatar: false,
      includeAuthorAssociation: false,
      includeLabels: false,
      includeReactions: false,
      includeCiStatus: false,
      includeReviewDecision: false,
      includeDiffStats: false,
      includeComments: false,
    })
    expect(markDone).toHaveBeenCalledTimes(1)
    expect(markDone).toHaveBeenCalledWith('a-merged')
    expect(db.getNotifications().map(i => i.id).sort()).toEqual(['a-open', 'b-unopened'])
    expect(db.getNotification('a-open')?.enrichment?.state).toBe('open')
    expect(db.getNotification('b-unopened')?.enrichment).toBeUndefined()

    // Re-opening repo A uses SQLite cache (0 extra GraphQL calls)
    await service.enrichItems(['a-open'])
    expect(enrichThreads).toHaveBeenCalledTimes(1)

    // Enabling rowDisplay.reactions passes includeReactions: true for repo B
    const currentSettings = db.getSettings()
    db.saveSettings({
      ...currentSettings,
      showReactions: true,
      rowDisplay: {
        ...currentSettings.rowDisplay,
        reactions: true,
      },
    })
    await service.enrichItems(['b-unopened'])
    service.stopPolling()

    expect(enrichThreads).toHaveBeenCalledTimes(2)
    expect(enrichThreads.mock.calls[1]?.[0].map((i: NotificationItem) => i.id)).toEqual(['b-unopened'])
    expect(enrichThreads.mock.calls[1]?.[1]).toEqual({
      includeAuthorAvatar: false,
      includeAuthorAssociation: false,
      includeLabels: false,
      includeReactions: true,
      includeCiStatus: false,
      includeReviewDecision: false,
      includeDiffStats: false,
      includeComments: false,
    })
  })

  it('holds protected opened-repo items from lazy auto-dismiss until the repo is released', async () => {
    const db = makeDb()
    const item = makeItem({
      id: 'protected-1',
      subjectNumber: 777,
      reason: 'comment',
      unread: true,
    })
    db.replaceNotifications([item])

    const markDone = vi.fn().mockResolvedValue(undefined)
    const enrichThreads = vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
      const map = new Map<string, ThreadEnrichment>()
      for (const target of targets) {
        map.set(getEnrichmentCacheKey(target)!, {
          state: 'merged',
          fetchedAt: Date.now(),
          updatedAt: target.updatedAt,
        })
      }
      return map
    })
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }
    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)
    service.stopPolling()

    service.setProtectedNotificationIds(['protected-1'])
    await service.enrichItems(['protected-1'])

    expect(enrichThreads).toHaveBeenCalledTimes(1)
    expect(markDone).not.toHaveBeenCalled()
    expect(db.getNotification('protected-1')?.enrichment?.state).toBe('merged')
    expect(db.getNotifications().map(i => i.id)).toEqual(['protected-1'])

    service.setProtectedNotificationIds([])
    await waitForCondition(() => markDone.mock.calls.length > 0)

    expect(markDone).toHaveBeenCalledWith('protected-1')
    expect(db.getNotifications()).toEqual([])
    expect(db.getDismissedLog()).toHaveLength(1)
  })

  it('skips protected items during cached auto-dismiss and dismisses them after release', async () => {
    const db = makeDb()
    const item = makeItem({
      id: 'protected-cached-1',
      subjectNumber: 778,
      reason: 'comment',
      unread: true,
    })
    db.setEnrichment(getEnrichmentCacheKey(item)!, {
      state: 'merged',
      fetchedAt: Date.now(),
      updatedAt: item.updatedAt,
    })
    db.replaceNotifications([item])

    const markDone = vi.fn().mockResolvedValue(undefined)
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }
    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)
    service.stopPolling()

    service.setProtectedNotificationIds(['protected-cached-1'])
    await service.autoDismissCached()

    expect(markDone).not.toHaveBeenCalled()
    expect(db.getNotifications().map(i => i.id)).toEqual(['protected-cached-1'])

    service.setProtectedNotificationIds([])
    await waitForCondition(() => markDone.mock.calls.length > 0)

    expect(markDone).toHaveBeenCalledWith('protected-cached-1')
    expect(db.getNotifications()).toEqual([])
    expect(db.getDismissedLog()).toHaveLength(1)
  })

  it('persists markManyDone IDs, aborts cleanly on RateLimitedError, and suppresses + retries returning IDs on subsequent syncs', async () => {
    vi.useFakeTimers()
    try {
      const start = Date.parse('2026-12-22T12:00:00.000Z')
      vi.setSystemTime(start)
      const db = makeDb()
      const repoItems = Array.from({ length: 8 }, (_, idx) => makeItem({
        id: `repo-n-${idx + 1}`,
        subjectNumber: 100 + idx,
        reason: 'mention',
        unread: true,
        updatedAt: `2026-12-22T10:0${idx}:00.000Z`,
      }))
      const otherRepoItem = makeItem({
        id: 'other-keep',
        repoOwner: 'antfu',
        repoName: 'unocss',
        repoFullName: 'antfu/unocss',
        subjectNumber: 200,
        subjectUrl: 'https://github.com/antfu/unocss/pull/200',
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T11:00:00.000Z',
      })
      db.replaceNotifications([...repoItems, otherRepoItem])

      const resetAt = new Date(start + 60_000)
      let phase: 'bulk-rl' | 'replay-rl' | 'replay-ok' = 'bulk-rl'
      const markDone = vi.fn().mockImplementation(async (id: string) => {
        if (phase === 'bulk-rl') {
          if (id === 'repo-n-1' || id === 'repo-n-2')
            return
          throw new RateLimitedError('API rate limit exceeded', 403, '', { resetAt })
        }
        if (phase === 'replay-rl') {
          if (id === 'repo-n-3')
            return
          throw new RateLimitedError('API rate limit exceeded', 403, '', {
            resetAt: new Date(Date.now() + 60_000),
          })
        }
      })

      let syncItems: NotificationItem[] = []
      const emittedSnapshots: string[][] = []
      const statuses: Array<{ error?: string, rateLimitResetAt?: number | null }> = []

      const gateway: GitHubGateway = {
        getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
        listAllNotifications: vi.fn().mockImplementation(async (options) => {
          options?.onPage?.(syncItems, 1)
          return { items: syncItems, throttled: false, partial: false }
        }),
        enrichThreads: vi.fn().mockResolvedValue(new Map()),
        markRead: vi.fn().mockResolvedValue(undefined),
        markDone,
        unsubscribe: vi.fn().mockResolvedValue(undefined),
      }

      const service = new SyncService(db, {
        onNotifications: (items) => {
          emittedSnapshots.push(items.map(i => i.id))
        },
        onDismissed: vi.fn(),
        onSyncStatus: (status) => {
          statuses.push({ error: status.error, rateLimitResetAt: status.rateLimitResetAt })
        },
        onUnreadCount: vi.fn(),
      }, { mutationPacingMs: 0 })
      service.setGateway(gateway)
      service.stopPolling()

      await service.markManyDone(repoItems.map(i => i.id))

      expect(db.getNotifications().map(i => i.id)).toEqual(['other-keep'])
      expect(markDone.mock.calls.length).toBeLessThan(repoItems.length)
      expect(markDone).not.toHaveBeenCalledWith('repo-n-8')

      const persistedAfterBulk = db.getDismissedNotificationIds()
      expect(persistedAfterBulk.size).toBe(8)
      expect(persistedAfterBulk.get('repo-n-1')?.apiConfirmed).toBe(true)
      expect(persistedAfterBulk.get('repo-n-1')?.updatedAt).toBe('2026-12-22T10:00:00.000Z')
      expect(persistedAfterBulk.get('repo-n-2')?.apiConfirmed).toBe(true)
      expect(persistedAfterBulk.get('repo-n-3')?.apiConfirmed).toBe(false)
      expect(persistedAfterBulk.get('repo-n-8')?.apiConfirmed).toBe(false)
      expect(statuses.some(s => s.rateLimitResetAt === resetAt.getTime())).toBe(true)

      vi.setSystemTime(resetAt.getTime() + 1000)
      phase = 'replay-rl'
      emittedSnapshots.length = 0
      syncItems = [
        ...repoItems.slice(2),
        otherRepoItem,
      ]
      await service.sync(false)
      service.stopPolling()

      expect(emittedSnapshots.length).toBeGreaterThan(0)
      for (const ids of emittedSnapshots) {
        expect(ids).toEqual(['other-keep'])
      }
      expect(db.getNotifications().map(i => i.id)).toEqual(['other-keep'])
      expect(db.getDismissedNotificationIds().get('repo-n-3')?.apiConfirmed).toBe(true)
      expect(db.getDismissedNotificationIds().get('repo-n-8')?.apiConfirmed).toBe(false)
      expect(db.getDismissedNotificationIds().has('repo-n-1')).toBe(false)
      expect(db.getDismissedNotificationIds().has('repo-n-2')).toBe(false)

      vi.setSystemTime(Date.now() + 61_000)
      phase = 'replay-ok'
      emittedSnapshots.length = 0
      syncItems = [
        ...repoItems.slice(3),
        otherRepoItem,
      ]
      await service.sync(false)
      service.stopPolling()

      for (const ids of emittedSnapshots) {
        expect(ids).toEqual(['other-keep'])
      }
      expect(db.getNotifications().map(i => i.id)).toEqual(['other-keep'])
      for (let idx = 4; idx <= 8; idx++) {
        expect(db.getDismissedNotificationIds().get(`repo-n-${idx}`)?.apiConfirmed).toBe(true)
      }
      const replayLogIds = db.getDismissedLog()
        .filter(e => e.ruleId === 'manual:repo-dismiss-replay' && e.ruleName === 'Repo dismiss')
        .map(e => e.notificationId)
        .sort()
      expect(replayLogIds).toEqual([
        'repo-n-3',
        'repo-n-4',
        'repo-n-5',
        'repo-n-6',
        'repo-n-7',
        'repo-n-8',
      ])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('suppresses eventual-consistency returning IDs after confirmed markManyDone, avoids duplicate logs, and prunes once full sync confirms gone', async () => {
    const db = makeDb()
    // Disable auto-dismiss rules & enable dryRun to verify manual repo dismiss replay is unaffected
    const baseSettings = db.getSettings()
    db.saveSettings({
      ...baseSettings,
      autoDismissEnabled: false,
      dryRun: true,
    })

    const ec1 = makeItem({
      id: 'ec-1',
      subjectNumber: 301,
      reason: 'mention',
      unread: true,
    })
    const ec2 = makeItem({
      id: 'ec-2',
      subjectNumber: 302,
      reason: 'mention',
      unread: true,
    })
    const keep = makeItem({
      id: 'keep-other',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      subjectNumber: 303,
      subjectUrl: 'https://github.com/antfu/unocss/pull/303',
      reason: 'mention',
      unread: true,
    })
    db.replaceNotifications([ec1, ec2, keep])

    const markDone = vi.fn().mockResolvedValue(undefined)
    let syncResponse: { items: NotificationItem[], partial?: boolean, notModified?: boolean } = { items: [] }
    const emittedSnapshots: string[][] = []

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        if (!syncResponse.notModified)
          options?.onPage?.(syncResponse.items, 1)
        return {
          items: syncResponse.items,
          throttled: false,
          partial: syncResponse.partial ?? false,
          notModified: syncResponse.notModified ?? false,
        }
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: (items) => {
        emittedSnapshots.push(items.map(i => i.id))
      },
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    })
    service.setGateway(gateway)
    service.stopPolling()

    // Initial bulk dismiss succeeds for both ec-1 and ec-2
    await service.markManyDone(['ec-1', 'ec-2'])
    expect(markDone).toHaveBeenCalledTimes(2)
    expect(db.getDismissedNotificationIds().get('ec-1')?.apiConfirmed).toBe(true)
    expect(db.getDismissedNotificationIds().get('ec-2')?.apiConfirmed).toBe(true)

    // Partial sync does NOT prune ec-2 even though it wasn't returned
    syncResponse = {
      items: [keep],
      partial: true,
    }
    await service.sync(false)
    service.stopPolling()
    expect(db.getDismissedNotificationIds().has('ec-1')).toBe(true)
    expect(db.getDismissedNotificationIds().has('ec-2')).toBe(true)

    // Full sync 1: GitHub eventual consistency STILL returns ec-1 (while ec-2 is gone)
    emittedSnapshots.length = 0
    syncResponse = {
      items: [ec1, keep],
      partial: false,
    }
    await service.sync(true)
    service.stopPolling()

    // ec-1 suppressed with zero flicker, re-dismissed via API, logged once, and NOT pruned yet; ec-2 IS pruned
    for (const ids of emittedSnapshots) {
      expect(ids).toEqual(['keep-other'])
    }
    expect(db.getNotifications().map(i => i.id)).toEqual(['keep-other'])
    expect(markDone).toHaveBeenCalledTimes(3)
    expect(markDone).toHaveBeenLastCalledWith('ec-1')
    expect(db.getDismissedLog().filter(e => e.notificationId === 'ec-1')).toHaveLength(1)
    expect(db.getDismissedNotificationIds().has('ec-1')).toBe(true)
    expect(db.getDismissedNotificationIds().has('ec-2')).toBe(false)

    // Full sync 2: GitHub STILL returns ec-1 once more -> suppressed again, NO duplicate dismissed_log row
    syncResponse = {
      items: [ec1, keep],
      partial: false,
    }
    await service.sync(true)
    service.stopPolling()
    expect(markDone).toHaveBeenCalledTimes(4)
    expect(db.getDismissedLog().filter(e => e.notificationId === 'ec-1')).toHaveLength(1)
    expect(db.getDismissedNotificationIds().has('ec-1')).toBe(true)

    // Full sync 3: GitHub finally stops returning ec-1 -> ec-1 is pruned!
    syncResponse = {
      items: [keep],
      partial: false,
    }
    await service.sync(true)
    service.stopPolling()
    expect(db.getDismissedNotificationIds().size).toBe(0)
  })

  it('matches dismissed IDs strictly by notification id (not issue/PR number), respects pins, and cleans up on notModified', async () => {
    const db = makeDb()
    const dismissedItem = makeItem({
      id: 'notif-pr42-old',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Important PR #42',
      subjectKind: 'pull_request',
      subjectNumber: 42,
      subjectUrl: 'https://github.com/antfu/unocss/pull/42',
      reason: 'mention',
      unread: true,
    })
    const newNotificationForSamePr: NotificationItem = {
      ...dismissedItem,
      id: 'notif-pr42-new',
      updatedAt: '2026-12-22T12:00:00.000Z',
    }
    const pinnedDismissedItem = makeItem({
      id: 'notif-pinned',
      subjectNumber: 43,
      reason: 'mention',
      unread: true,
    })
    const cachedDismissedItem = makeItem({
      id: 'notif-cached-304',
      subjectNumber: 44,
      reason: 'mention',
      unread: true,
    })

    db.replaceNotifications([dismissedItem, pinnedDismissedItem])

    const markDone = vi.fn().mockResolvedValue(undefined)
    let mode: 'full' | 'notModified' = 'full'
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        if (mode === 'notModified')
          return { items: [], throttled: false, notModified: true }
        const items = [dismissedItem, newNotificationForSamePr, pinnedDismissedItem]
        options?.onPage?.(items, 1)
        return { items, throttled: false, partial: false }
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)
    service.stopPolling()

    await service.markManyDone(['notif-pr42-old', 'notif-pinned'])
    db.setPinned('notif-pinned', true)

    await service.sync(true)
    service.stopPolling()

    expect(db.getNotifications().map(i => i.id).sort()).toEqual(['notif-pinned', 'notif-pr42-new'])
    expect(markDone).toHaveBeenCalledWith('notif-pr42-old')
    expect(markDone).not.toHaveBeenCalledWith('notif-pr42-new')

    db.replaceNotifications([newNotificationForSamePr, cachedDismissedItem])
    db.addDismissedNotificationIds([
      { id: 'notif-cached-304', updatedAt: cachedDismissedItem.updatedAt },
    ])
    mode = 'notModified'

    await service.sync(false)
    service.stopPolling()

    expect(db.getNotifications().map(i => i.id)).toEqual(['notif-pr42-new'])
    expect(markDone).toHaveBeenCalledWith('notif-cached-304')
    expect(db.getDismissedNotificationIds().get('notif-cached-304')?.apiConfirmed).toBe(true)
  })

  it('aborts auto-dismiss and markManyDone immediately on RateLimitedError and persists rate_limited_until', async () => {
    const db = makeDb()
    const resetAt = new Date(Date.now() + 1000 * 60 * 30)
    const items = Array.from({ length: 6 }, (_, idx) => makeItem({
      id: `rl-del-${idx}`,
      subjectNumber: 500 + idx,
      title: 'chore(deps): update dependency vite to v8',
      reason: 'subscribed',
    }))

    let calls = 0
    const markDone = vi.fn().mockImplementation(async () => {
      calls++
      if (calls === 1)
        throw new RateLimitedError('Secondary rate limit', 403, '', { resetAt })
    })
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockImplementation(async (options) => {
        options?.onPage?.(items, 1)
        return { items, throttled: false }
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)

    await service.sync(true)
    expect(markDone.mock.calls.length).toBeLessThanOrEqual(2)
    expect(service.getStatus().rateLimitResetAt).toBe(resetAt.getTime())
    expect(Number(db.getKv('rate_limited_until'))).toBe(resetAt.getTime())

    markDone.mockClear()
    calls = 0
    await service.markManyDone(['x1', 'x2', 'x3', 'x4', 'x5'])
    service.stopPolling()
    expect(markDone.mock.calls.length).toBeLessThanOrEqual(2)
  })

  it('restores persisted rate_limited_until across restarts and debounces syncOnFocus within 2 minutes', async () => {
    vi.useFakeTimers()
    try {
      const start = Date.parse('2026-12-22T12:00:00.000Z')
      vi.setSystemTime(start)
      const db = makeDb()
      const resetAtMs = start + 1000 * 60 * 32
      db.setKv('rate_limited_until', String(resetAtMs))

      const listAllNotifications = vi.fn().mockResolvedValue({ items: [], throttled: false })
      const gateway: GitHubGateway = {
        getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
        listAllNotifications,
        enrichThreads: vi.fn().mockResolvedValue(new Map()),
        markRead: vi.fn().mockResolvedValue(undefined),
        markDone: vi.fn().mockResolvedValue(undefined),
        unsubscribe: vi.fn().mockResolvedValue(undefined),
      }

      const service = new SyncService(db, {
        onNotifications: vi.fn(),
        onDismissed: vi.fn(),
        onSyncStatus: vi.fn(),
        onUnreadCount: vi.fn(),
      }, { mutationPacingMs: 0 })
      service.setGateway(gateway)

      expect(service.getStatus().rateLimitResetAt).toBe(resetAtMs)
      await service.sync(false)
      await service.syncOnFocus()
      expect(listAllNotifications).not.toHaveBeenCalled()

      vi.setSystemTime(resetAtMs + 1000)
      await service.sync(false)
      service.stopPolling()
      expect(listAllNotifications).toHaveBeenCalledTimes(1)
      expect(db.getKv('rate_limited_until')).toBeNull()

      vi.setSystemTime(resetAtMs + 1000 + 60_000)
      await service.syncOnFocus()
      expect(listAllNotifications).toHaveBeenCalledTimes(1)

      vi.setSystemTime(resetAtMs + 1000 + 121_000)
      await service.syncOnFocus()
      service.stopPolling()
      expect(listAllNotifications).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('batches queueRefreshItem calls into a single GraphQL request on debounce or flushPendingRefreshes', async () => {
    vi.useFakeTimers()
    try {
      const db = makeDb()
      const items = [
        makeItem({ id: 'q-1', subjectNumber: 11, reason: 'mention' }),
        makeItem({ id: 'q-2', subjectNumber: 12, reason: 'mention' }),
        makeItem({ id: 'q-3', subjectNumber: 13, reason: 'mention' }),
      ]
      db.replaceNotifications(items)

      const enrichThreads = vi.fn().mockImplementation(async (targets: NotificationItem[]) => {
        const map = new Map<string, ThreadEnrichment>()
        for (const t of targets) {
          map.set(getEnrichmentCacheKey(t)!, {
            state: 'open',
            fetchedAt: Date.now(),
            updatedAt: t.updatedAt,
          })
        }
        return map
      })
      const gateway: GitHubGateway = {
        getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
        listAllNotifications: vi.fn().mockResolvedValue({ items, throttled: false }),
        enrichThreads,
        markRead: vi.fn().mockResolvedValue(undefined),
        markDone: vi.fn().mockResolvedValue(undefined),
        unsubscribe: vi.fn().mockResolvedValue(undefined),
      }

      const service = new SyncService(db, {
        onNotifications: vi.fn(),
        onDismissed: vi.fn(),
        onSyncStatus: vi.fn(),
        onUnreadCount: vi.fn(),
      }, { mutationPacingMs: 0, refreshBatchDebounceMs: 5_000 })
      service.setGateway(gateway)
      service.stopPolling()

      service.queueRefreshItem('q-1')
      service.queueRefreshItem('q-2')
      service.queueRefreshItem('q-3')
      expect(enrichThreads).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(5_000)
      expect(enrichThreads).toHaveBeenCalledTimes(1)
      expect(enrichThreads.mock.calls[0]?.[0].map((i: NotificationItem) => i.id)).toEqual(['q-1', 'q-2', 'q-3'])

      vi.advanceTimersByTime(3_000)
      service.queueRefreshItem('q-1')
      await service.flushPendingRefreshes()
      expect(enrichThreads).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('auto-dismisses cached 6d-old ci_activity, stale review, and stale approval items below incremental partial sync stop boundary while keeping unread merged mentions', async () => {
    vi.useFakeTimers()
    try {
      const now = Date.parse('2026-12-22T12:00:00.000Z')
      vi.setSystemTime(now)
      const db = makeDb()
      const sixDaysAgo = new Date(now - 6 * MS_PER_DAY).toISOString()

      const unchangedTail = [
        makeItem({
          id: 'tail-1',
          subjectNumber: 601,
          reason: 'mention',
          unread: true,
          updatedAt: '2026-12-22T11:50:00.000Z',
        }),
        makeItem({
          id: 'tail-2',
          subjectNumber: 602,
          reason: 'mention',
          unread: true,
          updatedAt: '2026-12-22T11:40:00.000Z',
        }),
        makeItem({
          id: 'tail-3',
          subjectNumber: 603,
          reason: 'mention',
          unread: true,
          updatedAt: '2026-12-22T11:30:00.000Z',
        }),
      ]
      const newTop = makeItem({
        id: 'new-top',
        subjectNumber: 604,
        reason: 'mention',
        unread: true,
        updatedAt: '2026-12-22T12:00:00.000Z',
      })

      const cachedCiRows: NotificationItem[] = Array.from({ length: 5 }, (_, idx) => ({
        id: `ci-startup-${idx + 1}`,
        repoOwner: 'antfu',
        repoName: 'json-render-ui',
        repoFullName: 'antfu/json-render-ui',
        title: 'pulls.review workflow run failed at startup for feat/plugins-ui-sdk branch',
        reason: 'ci_activity',
        unread: false,
        subjectKind: 'check_suite',
        subjectUrl: 'https://github.com/antfu/json-render-ui/actions',
        updatedAt: new Date(now - 6 * MS_PER_DAY - idx * 60_000).toISOString(),
        pinned: false,
      }))
      const staleReview = makeItem({
        id: 'stale-review-deep',
        subjectNumber: 520,
        reason: 'review_requested',
        unread: true,
        updatedAt: sixDaysAgo,
      })
      const staleApproval: NotificationItem = {
        id: 'stale-approval-deep',
        repoOwner: 'antfu',
        repoName: 'json-render-ui',
        repoFullName: 'antfu/json-render-ui',
        title: 'github-actions[bot] requested your review to deploy to production',
        reason: 'approval_requested',
        unread: true,
        subjectKind: 'other',
        subjectUrl: 'https://github.com/antfu/json-render-ui/actions/runs/999',
        updatedAt: sixDaysAgo,
        pinned: false,
      }
      const unreadMergedMention = makeItem({
        id: 'pr-527',
        repoOwner: 'antfu',
        repoName: 'json-render-ui',
        repoFullName: 'antfu/json-render-ui',
        title: 'fix(json-render-ui): avoid writing the view index on startup',
        reason: 'mention',
        unread: true,
        subjectKind: 'pull_request',
        subjectNumber: 527,
        subjectUrl: 'https://github.com/antfu/json-render-ui/pull/527',
        updatedAt: sixDaysAgo,
        enrichment: {
          state: 'merged',
          fetchedAt: now,
          updatedAt: sixDaysAgo,
        },
      })

      // Seed SQLite as if these old items were left cached from before a rule was enabled or after a prior rate limit
      db.replaceNotifications([
        ...unchangedTail,
        ...cachedCiRows,
        staleReview,
        staleApproval,
        unreadMergedMention,
      ])
      db.setKv('last_full_sync_at', new Date(now - 10 * 60_000).toISOString())
      db.setKv('notifications_etag', '"etag-1"')

      const markDone = vi.fn().mockResolvedValue(undefined)
      const enrichThreads = vi.fn().mockResolvedValue(new Map())
      const gateway: GitHubGateway = {
        getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
        listAllNotifications: vi.fn().mockImplementation(async (options) => {
          const deltaPage = [newTop, ...unchangedTail]
          options?.onPage?.(deltaPage, 1)
          expect(options?.shouldStopAfterPage?.(deltaPage, 1)).toBe(true)
          return {
            items: deltaPage,
            throttled: false,
            partial: true,
            etag: '"etag-2"',
          }
        }),
        enrichThreads,
        markRead: vi.fn().mockResolvedValue(undefined),
        markDone,
        unsubscribe: vi.fn().mockResolvedValue(undefined),
      }

      const service = new SyncService(db, {
        onNotifications: vi.fn(),
        onDismissed: vi.fn(),
        onSyncStatus: vi.fn(),
        onUnreadCount: vi.fn(),
      }, { mutationPacingMs: 0 })
      service.setGateway(gateway)

      await service.sync(false)
      service.stopPolling()

      expect(enrichThreads).not.toHaveBeenCalled()
      expect(markDone.mock.calls.map(c => c[0]).sort()).toEqual([
        'ci-startup-1',
        'ci-startup-2',
        'ci-startup-3',
        'ci-startup-4',
        'ci-startup-5',
        'stale-approval-deep',
        'stale-review-deep',
      ])
      expect(db.getNotifications().map(i => i.id)).toEqual([
        'new-top',
        'tail-1',
        'tail-2',
        'tail-3',
        'pr-527',
      ])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('auto-dismisses cached ci_activity items on throttled sync, after rate-limit recovery, and on autoDismissCached rule toggle', async () => {
    vi.useFakeTimers()
    try {
      const now = Date.parse('2026-12-22T12:00:00.000Z')
      vi.setSystemTime(now)
      const db = makeDb()
      const sixDaysAgo = new Date(now - 6 * MS_PER_DAY).toISOString()

      // Start with ciActivity and staleReviewOrCi disabled so cached CI items stay in SQLite
      const baseSettings = db.getSettings()
      db.saveSettings({
        ...baseSettings,
        presets: {
          ...baseSettings.presets,
          ciActivity: false,
          outdatedCi: false,
          staleReviewOrCi: false,
        },
      })

      const ci1: NotificationItem = {
        id: 'ci-toggle-1',
        repoOwner: 'antfu',
        repoName: 'json-render-ui',
        repoFullName: 'antfu/json-render-ui',
        title: 'pulls.review workflow run failed at startup for feat/plugins-ui-sdk branch',
        reason: 'ci_activity',
        unread: false,
        subjectKind: 'check_suite',
        subjectUrl: 'https://github.com/antfu/json-render-ui/actions',
        updatedAt: sixDaysAgo,
        pinned: false,
      }
      const ci2: NotificationItem = {
        ...ci1,
        id: 'ci-toggle-2',
      }
      const ciPinned: NotificationItem = {
        ...ci1,
        id: 'ci-toggle-pinned',
      }
      db.setPinned('ci-toggle-pinned', true)
      db.replaceNotifications([ci1, ci2, ciPinned])

      const resetAt = new Date(now + 60_000)
      let failWithRateLimit = true
      const markDone = vi.fn().mockImplementation(async (id: string) => {
        if (failWithRateLimit && id === 'ci-toggle-2')
          throw new RateLimitedError('API rate limit exceeded', 403, '', { resetAt })
      })
      const gateway: GitHubGateway = {
        getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
        listAllNotifications: vi.fn().mockResolvedValue({
          items: [],
          throttled: true,
          nextPollAt: new Date(now + 120_000).toISOString(),
        }),
        enrichThreads: vi.fn().mockResolvedValue(new Map()),
        markRead: vi.fn().mockResolvedValue(undefined),
        markDone,
        unsubscribe: vi.fn().mockResolvedValue(undefined),
      }

      const service = new SyncService(db, {
        onNotifications: vi.fn(),
        onDismissed: vi.fn(),
        onSyncStatus: vi.fn(),
        onUnreadCount: vi.fn(),
      }, { mutationPacingMs: 0 })
      service.setGateway(gateway)
      service.stopPolling()

      // User enables ciActivity in Settings -> autoDismissCached() runs immediately
      db.saveSettings({
        ...db.getSettings(),
        presets: {
          ...db.getSettings().presets,
          ciActivity: true,
        },
      })
      await service.autoDismissCached()

      // ci-toggle-1 dismissed, ci-toggle-2 hit rate limit, ci-toggle-pinned protected
      expect(db.getNotifications().map(i => i.id).sort()).toEqual(['ci-toggle-2', 'ci-toggle-pinned'])

      // While rate-limited, autoDismissCached() and enrichItems() make 0 API calls
      markDone.mockClear()
      await service.autoDismissCached()
      await service.enrichItems(['ci-toggle-2'])
      expect(markDone).not.toHaveBeenCalled()

      // After rate limit expires, even a throttled sync drains remaining cached ci_activity items
      vi.setSystemTime(resetAt.getTime() + 1000)
      failWithRateLimit = false
      await service.sync(false)
      service.stopPolling()

      expect(markDone).toHaveBeenCalledTimes(1)
      expect(markDone).toHaveBeenCalledWith('ci-toggle-2')
      expect(db.getNotifications().map(i => i.id)).toEqual(['ci-toggle-pinned'])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('evaluates non-enrichable cached ci_activity items in enrichItems with 0 GraphQL calls and treats 404 markDone as already done', async () => {
    const db = makeDb()
    const now = Date.now()
    const sixDaysAgo = new Date(now - 6 * MS_PER_DAY).toISOString()

    const ciLive: NotificationItem = {
      id: 'ci-lazy-1',
      repoOwner: 'antfu',
      repoName: 'json-render-ui',
      repoFullName: 'antfu/json-render-ui',
      title: 'pulls.review workflow run failed at startup for feat/plugins-ui-sdk branch',
      reason: 'ci_activity',
      unread: false,
      subjectKind: 'check_suite',
      subjectUrl: 'https://github.com/antfu/json-render-ui/actions',
      updatedAt: sixDaysAgo,
      pinned: false,
    }
    const ciAlreadyGone: NotificationItem = {
      ...ciLive,
      id: 'ci-lazy-404',
    }
    const unreadMergedMention = makeItem({
      id: 'pr-527-lazy',
      repoOwner: 'antfu',
      repoName: 'json-render-ui',
      repoFullName: 'antfu/json-render-ui',
      title: 'fix(json-render-ui): avoid writing the view index on startup',
      reason: 'mention',
      unread: true,
      subjectKind: 'pull_request',
      subjectNumber: 527,
      subjectUrl: 'https://github.com/antfu/json-render-ui/pull/527',
      updatedAt: sixDaysAgo,
      enrichment: {
        state: 'merged',
        fetchedAt: now,
        updatedAt: sixDaysAgo,
      },
    })
    db.setEnrichment(getEnrichmentCacheKey(unreadMergedMention)!, unreadMergedMention.enrichment!)
    db.replaceNotifications([ciLive, ciAlreadyGone, unreadMergedMention])

    const markDone = vi.fn().mockImplementation(async (id: string) => {
      if (id === 'ci-lazy-404')
        throw new NotFoundError('Not Found', 404, '')
    })
    const enrichThreads = vi.fn().mockResolvedValue(new Map())
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)
    service.stopPolling()

    await service.enrichItems(['ci-lazy-1', 'ci-lazy-404', 'pr-527-lazy'])

    expect(enrichThreads).not.toHaveBeenCalled()
    expect(markDone.mock.calls.map(c => c[0]).sort()).toEqual(['ci-lazy-1', 'ci-lazy-404'])
    expect(db.getNotifications().map(i => i.id)).toEqual(['pr-527-lazy'])
  })

  it('unsubscribeRepo unwatches the repo on GitHub and dismisses + persists all its notification IDs', async () => {
    const db = makeDb()
    const repoItem1 = makeItem({
      id: 'repo-u-1',
      subjectNumber: 101,
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Issue 1',
    })
    const repoItem2 = makeItem({
      id: 'repo-u-2',
      subjectNumber: 102,
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/UnoCSS',
      title: 'Issue 2',
    })
    const otherRepoItem = makeItem({
      id: 'other-1',
      subjectNumber: 103,
      repoOwner: 'vitejs',
      repoName: 'vite',
      repoFullName: 'vitejs/vite',
      title: 'Other repo issue',
    })
    db.replaceNotifications([repoItem1, repoItem2, otherRepoItem])

    const callOrder: string[] = []
    const unsubscribeRepo = vi.fn(async (repo: string) => {
      callOrder.push(`unsubscribeRepo:${repo}`)
    })
    const markDone = vi.fn(async (id: string) => {
      callOrder.push(`markDone:${id}`)
    })
    const onNotifications = vi.fn()

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      unsubscribeRepo,
    }

    const service = new SyncService(db, {
      onNotifications,
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)
    service.stopPolling()

    await service.unsubscribeRepo('antfu/unocss')

    // Unwatches the repository before marking its notifications done
    expect(unsubscribeRepo).toHaveBeenCalledTimes(1)
    expect(unsubscribeRepo).toHaveBeenCalledWith('antfu/unocss')
    expect(callOrder[0]).toBe('unsubscribeRepo:antfu/unocss')

    // Marks both matching notifications (case-insensitive) done and keeps other repos intact
    expect(markDone.mock.calls.map(c => c[0]).sort()).toEqual(['repo-u-1', 'repo-u-2'])
    expect(db.getNotifications().map(i => i.id)).toEqual(['other-1'])
    expect(onNotifications).toHaveBeenLastCalledWith([otherRepoItem])

    // Dismissed notification IDs are persisted and marked confirmed in DB
    const dismissedMap = db.getDismissedNotificationIds()
    expect(dismissedMap.get('repo-u-1')?.apiConfirmed).toBe(true)
    expect(dismissedMap.get('repo-u-2')?.apiConfirmed).toBe(true)
    expect(dismissedMap.has('other-1')).toBe(false)
  })

  it('unsubscribeRepo handles repos with zero notifications and rate-limit errors cleanly', async () => {
    const db = makeDb()
    const repoItem = makeItem({
      id: 'rl-repo-1',
      subjectNumber: 201,
      repoOwner: 'antfu',
      repoName: 'inbox',
      repoFullName: 'antfu/inbox',
    })
    db.replaceNotifications([repoItem])

    const futureReset = Date.now() + 60_000
    const resetAt = new Date(futureReset)
    const unsubscribeRepo = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new RateLimitedError('rate limited', 403, '', { resetAt }))
    const markDone = vi.fn().mockResolvedValue(undefined)

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
      unsubscribeRepo,
      resolveRateLimitResetAt: vi.fn().mockResolvedValue(futureReset),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)
    service.stopPolling()

    // Repo with zero notifications still calls gateway.unsubscribeRepo cleanly
    await service.unsubscribeRepo('empty/repo')
    expect(unsubscribeRepo).toHaveBeenCalledWith('empty/repo')
    expect(markDone).not.toHaveBeenCalled()

    // RateLimitedError is recorded cleanly and local items are still dismissed & persisted
    await service.unsubscribeRepo('antfu/inbox')
    expect(db.getNotifications()).toEqual([])
    expect(db.getDismissedNotificationIds().has('rl-repo-1')).toBe(true)
    expect(service.getStatus().rateLimitResetAt).toBe(futureReset)
  })

  it('lazily re-enriches cached items (including merged PRs) only when newly enabled rowDisplay fields are missing and skips PR-only fields on issues', async () => {
    const db = makeDb()
    db.saveSettings({
      ...db.getSettings(),
      autoDismissEnabled: false,
    })

    const prMerged = makeItem({
      id: 'pr-merged',
      subjectKind: 'pull_request',
      subjectNumber: 10,
      reason: 'mention',
      updatedAt: '2026-12-22T10:00:00.000Z',
    })
    const issueOpen = makeItem({
      id: 'issue-open',
      subjectKind: 'issue',
      subjectNumber: 11,
      reason: 'mention',
      updatedAt: '2026-12-22T10:00:00.000Z',
    })
    db.replaceNotifications([prMerged, issueOpen])

    const buildMockEnrichment = (
      item: NotificationItem,
      options?: {
        includeLabels?: boolean
        includeCiStatus?: boolean
        includeDiffStats?: boolean
      },
    ): ThreadEnrichment => {
      const isPr = item.subjectKind === 'pull_request'
      const fetchedOptionalFields: NonNullable<ThreadEnrichment['fetchedOptionalFields']> = []
      if (options?.includeLabels)
        fetchedOptionalFields.push('labels')
      if (isPr && options?.includeCiStatus)
        fetchedOptionalFields.push('ciStatus')
      if (isPr && options?.includeDiffStats)
        fetchedOptionalFields.push('diffStats')

      const enrichment: ThreadEnrichment = {
        state: item.id === 'pr-merged'
          ? 'merged'
          : 'open',
        author: { login: 'antfu', isBot: false },
        fetchedAt: Date.now(),
        updatedAt: item.updatedAt,
      }
      if (options?.includeLabels) {
        enrichment.labels = [
          { name: 'feat', color: '0075ca' },
        ]
      }
      if (isPr && options?.includeDiffStats) {
        enrichment.additions = 24
        enrichment.deletions = 6
      }
      if (fetchedOptionalFields.length > 0)
        enrichment.fetchedOptionalFields = fetchedOptionalFields
      return enrichment
    }

    const enrichThreads = vi.fn().mockImplementation(async (targets: NotificationItem[], options?: {
      includeLabels?: boolean
      includeCiStatus?: boolean
      includeDiffStats?: boolean
    }) => {
      const map = new Map<string, ThreadEnrichment>()
      for (const item of targets)
        map.set(getEnrichmentCacheKey(item)!, buildMockEnrichment(item, options))
      return map
    })

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [prMerged, issueOpen],
        throttled: false,
      }),
      enrichThreads,
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)
    service.stopPolling()

    // 1. Initial lazy enrichment with all rowDisplay fields disabled
    await service.enrichItems(['pr-merged', 'issue-open'])
    expect(enrichThreads).toHaveBeenCalledTimes(1)

    // 2. Repeated call with no fields enabled makes 0 extra GraphQL queries
    await service.enrichItems(['pr-merged', 'issue-open'])
    expect(enrichThreads).toHaveBeenCalledTimes(1)

    // 3. Toggling labels ON lazily re-fetches both the merged PR and the open issue in 1 batch
    db.saveSettings({
      ...db.getSettings(),
      rowDisplay: {
        ...db.getSettings().rowDisplay,
        labels: true,
      },
    })
    await service.enrichItems(['pr-merged', 'issue-open'])
    expect(enrichThreads).toHaveBeenCalledTimes(2)
    expect(enrichThreads.mock.calls[1]?.[0].map((i: NotificationItem) => i.id)).toEqual(['pr-merged', 'issue-open'])
    expect(db.getNotification('pr-merged')?.enrichment?.labels).toEqual([
      { name: 'feat', color: '0075ca' },
    ])

    // 4. Subsequent call with labels still enabled makes 0 extra queries (merged PR cached permanently again)
    await service.enrichItems(['pr-merged', 'issue-open'])
    expect(enrichThreads).toHaveBeenCalledTimes(2)

    // 5. Toggling PR-only fields (ciStatus + diffStats) ON only fetches the PR, NEVER the already-cached issue
    db.saveSettings({
      ...db.getSettings(),
      rowDisplay: {
        ...db.getSettings().rowDisplay,
        labels: false,
        ciStatus: true,
        diffStats: true,
      },
    })
    await service.enrichItems(['pr-merged', 'issue-open'])
    expect(enrichThreads).toHaveBeenCalledTimes(3)
    expect(enrichThreads.mock.calls[2]?.[0].map((i: NotificationItem) => i.id)).toEqual(['pr-merged'])

    // Merged enrichment preserves previously cached labels AND records ciStatus/diffStats even though ciStatus was null
    const updatedPr = db.getNotification('pr-merged')?.enrichment
    expect(updatedPr?.additions).toBe(24)
    expect(updatedPr?.deletions).toBe(6)
    expect(updatedPr?.labels).toEqual([
      { name: 'feat', color: '0075ca' },
    ])
    expect(updatedPr?.fetchedOptionalFields).toEqual(expect.arrayContaining(['labels', 'ciStatus', 'diffStats']))

    // 6. Calling again makes 0 queries (even though ciStatus was undefined, fetchedOptionalFields recorded it!)
    await service.enrichItems(['pr-merged', 'issue-open'])
    expect(enrichThreads).toHaveBeenCalledTimes(3)

    // 7. Turning labels back ON makes 0 queries because labels were preserved in the merged cache entry!
    db.saveSettings({
      ...db.getSettings(),
      rowDisplay: {
        ...db.getSettings().rowDisplay,
        labels: true,
        ciStatus: true,
        diffStats: true,
      },
    })
    await service.enrichItems(['pr-merged', 'issue-open'])
    expect(enrichThreads).toHaveBeenCalledTimes(3)

    // Direct unit check on isEnrichmentCacheFresh for merged PR with missing vs present optional fields
    expect(isEnrichmentCacheFresh(
      { state: 'merged', fetchedAt: 1, updatedAt: prMerged.updatedAt },
      prMerged.updatedAt,
      Date.now(),
      'pull_request',
      { includeCiStatus: true },
    )).toBe(false)
    expect(isEnrichmentCacheFresh(
      {
        state: 'merged',
        fetchedOptionalFields: ['ciStatus'],
        fetchedAt: 1,
        updatedAt: prMerged.updatedAt,
      },
      prMerged.updatedAt,
      Date.now(),
      'pull_request',
      { includeCiStatus: true },
    )).toBe(true)
  })

  it('reports confirmed and failedIds from markManyDone and supports retrying failedIds', async () => {
    const db = makeDb()
    const items = [
      makeItem({ id: 'b1', subjectNumber: 1, updatedAt: '2026-12-22T10:01:00.000Z' }),
      makeItem({ id: 'b2', subjectNumber: 2, updatedAt: '2026-12-22T10:02:00.000Z' }),
      makeItem({ id: 'b3', subjectNumber: 3, updatedAt: '2026-12-22T10:03:00.000Z' }),
      makeItem({ id: 'b4', subjectNumber: 4, updatedAt: '2026-12-22T10:04:00.000Z' }),
    ]
    db.replaceNotifications(items)

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })

    // Empty input is a clean no-op
    expect(await service.markManyDone([])).toEqual({ confirmed: 0, failedIds: [] })

    // Without a gateway, all IDs are reported as failedIds and queued unconfirmed
    expect(await service.markManyDone(['b1', 'b2'])).toEqual({
      confirmed: 0,
      failedIds: ['b1', 'b2'],
    })
    expect(db.getDismissedNotificationIds().get('b1')?.apiConfirmed).toBe(false)
    expect(db.getDismissedNotificationIds().get('b2')?.updatedAt).toBe('2026-12-22T10:02:00.000Z')

    // Re-seed all 4 items and simulate partial failure after b1 (with 404 treated as confirmed on b1)
    db.replaceNotifications(items)
    let shouldFail = true
    const markDone = vi.fn().mockImplementation(async (id: string) => {
      if (id === 'b1')
        throw new NotFoundError('Already done', 404, '')
      if (shouldFail)
        throw new Error('502 Bad Gateway')
    })
    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({ items: [], throttled: false }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone,
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }
    service.setGateway(gateway)
    service.stopPolling()

    const partial = await service.markManyDone(['b1', 'b2', 'b3', 'b4'])
    expect(partial.confirmed).toBe(1)
    expect(partial.failedIds).toEqual(['b2', 'b3', 'b4'])
    expect(db.getDismissedNotificationIds().get('b1')?.apiConfirmed).toBe(true)
    expect(db.getDismissedNotificationIds().get('b2')?.apiConfirmed).toBe(false)
    expect(db.getDismissedNotificationIds().get('b4')?.apiConfirmed).toBe(false)

    // Retrying failedIds once GitHub recovers confirms them and preserves original updatedAt
    shouldFail = false
    const retried = await service.markManyDone(partial.failedIds)
    expect(retried).toEqual({ confirmed: 3, failedIds: [] })
    for (const id of ['b1', 'b2', 'b3', 'b4'])
      expect(db.getDismissedNotificationIds().get(id)?.apiConfirmed).toBe(true)
    expect(db.getDismissedNotificationIds().get('b2')?.updatedAt).toBe('2026-12-22T10:02:00.000Z')
  })

  it('preserves pin priority and note across sync for closed/merged threads and clears metadata only on explicit unpin/done/unsubscribe', async () => {
    const db = makeDb()
    db.saveSettings({
      ...db.getSettings(),
      autoDismissEnabled: true,
      dryRun: false,
    })

    const item: NotificationItem = {
      id: 'pinned-closed-1',
      repoOwner: 'antfu',
      repoName: 'inbox',
      repoFullName: 'antfu/inbox',
      title: 'Merged PR with user note',
      reason: 'subscribed',
      unread: false,
      subjectKind: 'pull_request',
      subjectNumber: 99,
      subjectUrl: 'https://github.com/antfu/inbox/pull/99',
      updatedAt: '2026-12-25T10:00:00.000Z',
      pinned: false,
    }
    db.replaceNotifications([item])
    db.setEnrichment(getEnrichmentCacheKey(item)!, {
      state: 'merged',
      fetchedAt: Date.now(),
      updatedAt: item.updatedAt,
    })

    const gateway: GitHubGateway = {
      getViewer: vi.fn().mockResolvedValue({ login: 'antfu' }),
      listAllNotifications: vi.fn().mockResolvedValue({
        items: [item],
        throttled: false,
      }),
      enrichThreads: vi.fn().mockResolvedValue(new Map()),
      markRead: vi.fn().mockResolvedValue(undefined),
      markDone: vi.fn().mockResolvedValue(undefined),
      unsubscribe: vi.fn().mockResolvedValue(undefined),
    }

    const service = new SyncService(db, {
      onNotifications: vi.fn(),
      onDismissed: vi.fn(),
      onSyncStatus: vi.fn(),
      onUnreadCount: vi.fn(),
    }, { mutationPacingMs: 0 })
    service.setGateway(gateway)
    service.stopPolling()

    // setPinMeta auto-pins with priority and note
    service.setPinMeta('pinned-closed-1', {
      priority: 'high',
      note: 'Do not lose this follow-up note',
    })

    // Syncing a merged pinned PR must NOT auto-dismiss or erase its note
    await service.sync(true)
    expect(gateway.markDone).not.toHaveBeenCalled()
    const afterSync = db.getNotification('pinned-closed-1')
    expect(afterSync?.pinned).toBe(true)
    expect(afterSync?.pinPriority).toBe('high')
    expect(afterSync?.pinNote).toBe('Do not lose this follow-up note')

    // Explicit markDone removes the pin and its metadata
    await service.markDone('pinned-closed-1')
    expect(db.getPinMeta('pinned-closed-1')).toBeNull()
    expect(db.getPinnedIds().has('pinned-closed-1')).toBe(false)

    // Explicit unsubscribe also removes pin metadata
    db.replaceNotifications([item])
    service.setPinMeta('pinned-closed-1', {
      priority: 'low',
      note: 'Muted later',
    })
    await service.unsubscribe('pinned-closed-1')
    expect(db.getPinMeta('pinned-closed-1')).toBeNull()
    expect(db.getPinnedIds().has('pinned-closed-1')).toBe(false)
  })
})
