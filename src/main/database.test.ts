import type { DismissedEntry, NotificationItem, OpenNotificationsIn, PinPriority } from '../shared/types'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { AppDatabase, applySettingsPatch } from './database'

const databases: AppDatabase[] = []
const tempDirs: string[] = []

function createDb(): AppDatabase {
  const db = new AppDatabase(':memory:')
  databases.push(db)
  return db
}

afterEach(() => {
  while (databases.length > 0)
    databases.pop()!.close()
  while (tempDirs.length > 0)
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('appDatabase', () => {
  it('persists settings, pins, notifications, enrichment, and dismissed log', () => {
    const db = createDb()

    const initial = db.getSettings()
    expect(initial.autoDismissEnabled).toBe(true)
    expect(initial.dryRun).toBe(true)
    db.saveSettings({ ...initial, dryRun: false })
    expect(db.getSettings().dryRun).toBe(false)

    const item: NotificationItem = {
      id: 'n1',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Test item',
      reason: 'mention',
      unread: true,
      subjectKind: 'pull_request',
      subjectNumber: 7,
      subjectUrl: 'https://github.com/antfu/unocss/pull/7',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }

    db.replaceNotifications([item])
    db.setPinned('n1', true)
    expect(db.getNotifications()[0]?.pinned).toBe(true)

    db.setEnrichment('antfu/unocss#pull_request#7', {
      state: 'open',
      participants: [],
      fetchedAt: 123,
      updatedAt: item.updatedAt,
    })
    expect(db.getEnrichment('antfu/unocss#pull_request#7')?.state).toBe('open')

    db.setThreadSummary('antfu/unocss#pull_request#7', {
      state: 'open',
      updatedAt: item.updatedAt,
      bodyExcerpt: 'Summary excerpt',
      labels: [
        { name: 'feat', color: '0075ca' },
      ],
      commentCount: 2,
      additions: 12,
      deletions: 3,
      changedFiles: 2,
      fetchedAt: 456,
    })
    expect(db.getThreadSummary('antfu/unocss#pull_request#7')?.bodyExcerpt).toBe('Summary excerpt')

    const entry: DismissedEntry = {
      id: 'n1:1',
      notificationId: 'n1',
      repoFullName: 'antfu/unocss',
      title: 'Test item',
      reason: 'subscribed',
      subjectKind: 'pull_request',
      subjectNumber: 7,
      subjectUrl: item.subjectUrl,
      ruleId: 'preset:closed-or-merged',
      ruleName: 'Closed / merged',
      action: 'markDone',
      dismissedAt: '2026-12-22T10:05:00.000Z',
      dryRun: false,
    }
    db.addDismissedEntries([entry])
    expect(db.getDismissedLog()).toHaveLength(1)

    db.clearDismissedLog()
    expect(db.getDismissedLog()).toHaveLength(0)
  })

  it('deduplicates duplicate notification IDs during replaceNotifications without failing', () => {
    const db = createDb()
    const item: NotificationItem = {
      id: 'dup-1',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Original title',
      reason: 'mention',
      unread: true,
      subjectKind: 'issue',
      subjectNumber: 1,
      subjectUrl: 'https://github.com/antfu/unocss/issues/1',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }

    db.replaceNotifications([
      item,
      { ...item, title: 'Updated title' },
    ])
    const stored = db.getNotifications()
    expect(stored).toHaveLength(1)
    expect(stored[0]?.title).toBe('Updated title')
  })

  it('merges missing preset defaults into existing persisted settings', () => {
    const db = createDb()
    db.setKv('settings', JSON.stringify({
      autoDismissEnabled: true,
      presets: {
        closedOrMerged: false,
        dependencyBots: true,
        prCommitPushed: true,
        cancelledCi: false,
        staleReviewOrCi: true,
        staleDays: 5,
      },
    }))

    const loaded = db.getSettings()
    expect(loaded.presets.closedOrMerged).toBe(false)
    expect(loaded.presets.ciActivity).toBe(true)
    expect(loaded.presets.outdatedCi).toBe(true)
    expect(loaded.presets.olderReleases).toBe(true)
    expect(loaded.presets.staleOrResolvedApprovals).toBe(true)
    expect(loaded.presets.cancelledCi).toBe(false)
    expect(loaded.presets.staleDays).toBe(5)
    expect(loaded.refinedGitHubExtension).toBe(true)
    expect(loaded.refinedGitHubUserscript.imageLightbox).toBe(true)
    expect(loaded.refinedGitHubUserscript.lastRead).toBe(true)
    expect(loaded.refinedGitHubUserscript.lastReadAutoScroll).toBe(true)
    expect(loaded.refinedGitHubUserscript.notifications).toBe(false)
    expect(loaded.refinedGitHubUserscript.notificationsAutoMarkDone).toBe(true)
    expect(loaded.refinedGitHubUserscript.notificationsHideCheckbox).toBe(true)
    expect(loaded.refinedGitHubUserscript.notificationsHideIssueNumber).toBe(true)
    expect(loaded.refinedGitHubUserscript.notificationsHideEmptyInboxImage).toBe(true)
    expect(loaded.refinedGitHubUserscript.notificationsEnhanceShelf).toBe(true)
    expect(loaded.refinedGitHubUserscript.notificationsShowDetails).toBe(false)
    expect(loaded.refinedGitHubUserscript.notificationsShowReactions).toBe(false)
  })

  it('merges partial refinedGitHubUserscript settings and isolates cached mutations', () => {
    const db = createDb()
    db.setKv('settings', JSON.stringify({
      autoDismissEnabled: true,
      refinedGitHubUserscript: {
        imageLightbox: false,
        notificationsShowDetails: true,
      },
    }))

    const loaded = db.getSettings()
    expect(loaded.refinedGitHubExtension).toBe(true)
    expect(loaded.refinedGitHubUserscript.imageLightbox).toBe(false)
    expect(loaded.refinedGitHubUserscript.lastRead).toBe(true)
    expect(loaded.refinedGitHubUserscript.notifications).toBe(false)
    expect(loaded.refinedGitHubUserscript.notificationsShowDetails).toBe(true)
    expect(loaded.refinedGitHubUserscript.notificationsShowReactions).toBe(false)

    loaded.refinedGitHubUserscript.lastRead = false
    expect(db.getSettings().refinedGitHubUserscript.lastRead).toBe(true)

    db.saveSettings({ ...loaded, refinedGitHubExtension: false })
    expect(db.getSettings().refinedGitHubExtension).toBe(false)
  })

  it('persists and batches branch head cache entries', () => {
    const db = createDb()
    db.setBranchHeads([
      [
        'antfu/unocss#branch#main',
        {
          oid: 'abc1234',
          committedDate: '2026-12-22T10:00:00.000Z',
          pushedDate: '2026-12-22T10:01:00.000Z',
          fetchedAt: 1000,
        },
      ],
      [
        'antfu/unocss#branch#feat/foo',
        {
          oid: 'def5678',
          committedDate: '2026-12-22T11:00:00.000Z',
          fetchedAt: 2000,
        },
      ],
    ])

    expect(db.getBranchHead('antfu/unocss#branch#main')?.oid).toBe('abc1234')
    expect(db.getBranchHead('antfu/unocss#branch#missing')).toBeNull()

    const batch = db.getBranchHeads([
      'antfu/unocss#branch#main',
      'antfu/unocss#branch#feat/foo',
      'antfu/unocss#branch#missing',
    ])
    expect(batch.size).toBe(2)
    expect(batch.get('antfu/unocss#branch#feat/foo')?.committedDate).toBe('2026-12-22T11:00:00.000Z')
  })

  it('supports single-row lookups, batch enrichment/notification transactions, and cache invalidation', () => {
    const db = createDb()
    const itemA: NotificationItem = {
      id: 'a',
      repoOwner: 'antfu',
      repoName: 'unocss',
      repoFullName: 'antfu/unocss',
      title: 'Item A',
      reason: 'mention',
      unread: true,
      subjectKind: 'pull_request',
      subjectNumber: 1,
      subjectUrl: 'https://github.com/antfu/unocss/pull/1',
      updatedAt: '2026-12-22T10:00:00.000Z',
      pinned: false,
    }
    const itemB: NotificationItem = {
      ...itemA,
      id: 'b',
      title: 'Item B',
      subjectNumber: 2,
      subjectUrl: 'https://github.com/antfu/unocss/pull/2',
    }

    db.upsertNotifications([itemA, itemB])
    expect(db.hasNotification('a')).toBe(true)
    expect(db.hasNotification('missing')).toBe(false)
    expect(db.getNotification('b')?.title).toBe('Item B')
    expect(db.getNotification('missing')).toBeNull()

    db.setPinned('a', true)
    expect(db.getNotification('a')?.pinned).toBe(true)
    db.setPinned('a', false)
    expect(db.getNotification('a')?.pinned).toBe(false)

    db.setEnrichments([
      [
        'antfu/unocss#pull_request#1',
        {
          state: 'merged',
          participants: [],
          fetchedAt: 10,
          updatedAt: itemA.updatedAt,
        },
      ],
      [
        'antfu/unocss#pull_request#2',
        {
          state: 'open',
          participants: [],
          fetchedAt: 20,
          updatedAt: itemB.updatedAt,
        },
      ],
    ])
    const batch = db.getEnrichments([
      'antfu/unocss#pull_request#1',
      'antfu/unocss#pull_request#2',
      'antfu/unocss#pull_request#999',
    ])
    expect(batch.size).toBe(2)
    expect(batch.get('antfu/unocss#pull_request#1')?.state).toBe('merged')
    expect(batch.get('antfu/unocss#pull_request#2')?.state).toBe('open')

    // Mutating returned settings/rules must not corrupt the internal cache
    const settings = db.getSettings()
    settings.dryRun = false
    expect(db.getSettings().dryRun).toBe(true)

    db.saveCustomRules([
      {
        id: 'r1',
        name: 'Rule 1',
        enabled: true,
        action: 'markDone',
        repoPattern: 'antfu/*',
      },
    ])
    expect(db.getCustomRules()).toHaveLength(1)
    db.deleteKv('custom_rules')
    expect(db.getCustomRules()).toHaveLength(0)
  })

  it('persists dismissed notification IDs across reload and prunes only confirmed absent entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-notif-db-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'state.sqlite')

    const db1 = new AppDatabase(dbPath)
    db1.addDismissedNotificationIds(
      [
        { id: 'notif-1', updatedAt: '2026-12-22T10:00:00.000Z' },
        { id: 'notif-2', updatedAt: '2026-12-22T10:05:00.000Z' },
        { id: 'notif-3', updatedAt: null },
      ],
      '2026-12-22T10:10:00.000Z',
    )
    expect(db1.hasUnconfirmedDismissedNotificationIds()).toBe(true)

    db1.markDismissedNotificationIdConfirmed('notif-1')
    db1.markDismissedNotificationIdConfirmed('notif-2')

    // Mutating returned Map / record must not corrupt the internal write-through cache
    const snapshot = db1.getDismissedNotificationIds()
    snapshot.get('notif-3')!.apiConfirmed = true
    snapshot.delete('notif-1')
    expect(db1.getDismissedNotificationIds().get('notif-3')?.apiConfirmed).toBe(false)
    expect(db1.getDismissedNotificationIds().has('notif-1')).toBe(true)

    db1.close()

    // Reopen from disk to verify SQLite persistence
    const db2 = new AppDatabase(dbPath)
    databases.push(db2)

    const reloaded = db2.getDismissedNotificationIds()
    expect(reloaded.size).toBe(3)
    expect(reloaded.get('notif-1')).toEqual({
      notificationId: 'notif-1',
      updatedAt: '2026-12-22T10:00:00.000Z',
      dismissedAt: '2026-12-22T10:10:00.000Z',
      apiConfirmed: true,
    })
    expect(reloaded.get('notif-2')?.apiConfirmed).toBe(true)
    expect(reloaded.get('notif-3')?.apiConfirmed).toBe(false)
    expect(db2.hasUnconfirmedDismissedNotificationIds()).toBe(true)

    // Full sync returned notif-2 (still lingering) but not notif-1 or notif-3:
    // - notif-1 (confirmed + absent) is pruned
    // - notif-2 (confirmed + still returned) is kept
    // - notif-3 (unconfirmed + absent) is NEVER pruned early
    const pruned = db2.pruneDismissedNotificationIds(new Set(['notif-2']))
    expect(pruned).toBe(1)

    const afterPrune = db2.getDismissedNotificationIds()
    expect(Array.from(afterPrune.keys()).sort()).toEqual(['notif-2', 'notif-3'])

    db2.removeDismissedNotificationId('notif-3')
    expect(db2.hasUnconfirmedDismissedNotificationIds()).toBe(false)
    expect(Array.from(db2.getDismissedNotificationIds().keys())).toEqual(['notif-2'])

    // Verify dismissed_log lookup by notification_id
    expect(db2.hasDismissedLogForNotification('notif-2')).toBe(false)
    db2.addDismissedEntries([
      {
        id: 'notif-2:1',
        notificationId: 'notif-2',
        repoFullName: 'antfu/unocss',
        title: 'Repo item',
        reason: 'subscribed',
        subjectKind: 'pull_request',
        subjectNumber: 42,
        subjectUrl: 'https://github.com/antfu/unocss/pull/42',
        ruleId: 'manual:repo-dismiss-replay',
        ruleName: 'Repo dismiss',
        action: 'markDone',
        dismissedAt: '2026-12-22T10:12:00.000Z',
        dryRun: false,
      },
    ])
    expect(db2.hasDismissedLogForNotification('notif-2')).toBe(true)
    expect(db2.hasDismissedLogForNotification('notif-other')).toBe(false)
  })

  it('reads window layout cleanly and drops legacy browserCollapsed field', () => {
    const db = createDb()
    db.setKv('window_layout', JSON.stringify({
      width: 1280,
      height: 800,
      sidebarWidth: 410,
      browserCollapsed: true,
    }))

    expect(db.getWindowLayout()).toEqual({
      width: 1280,
      height: 800,
      sidebarWidth: 410,
    })
  })

  it('defaults rowDisplay fields to false and migrates legacy showReactions cleanly', () => {
    const db = createDb()
    const fresh = db.getSettings()
    expect(fresh.showReactions).toBe(false)
    expect(fresh.rowDisplay).toEqual({
      author: false,
      authorAssociation: false,
      labels: false,
      reactions: false,
      ciStatus: false,
      reviewStatus: false,
      diffStats: false,
      comments: false,
    })

    // Legacy persisted settings with showReactions: true and no rowDisplay object
    db.setKv('settings', JSON.stringify({
      autoDismissEnabled: true,
      showReactions: true,
    }))
    const migratedTrue = db.getSettings()
    expect(migratedTrue.showReactions).toBe(true)
    expect(migratedTrue.rowDisplay).toEqual({
      author: false,
      authorAssociation: false,
      labels: false,
      reactions: true,
      ciStatus: false,
      reviewStatus: false,
      diffStats: false,
      comments: false,
    })

    // Legacy persisted settings with showReactions: false and no rowDisplay object
    db.setKv('settings', JSON.stringify({
      autoDismissEnabled: true,
      showReactions: false,
    }))
    const migratedFalse = db.getSettings()
    expect(migratedFalse.showReactions).toBe(false)
    expect(migratedFalse.rowDisplay.reactions).toBe(false)

    // Partial rowDisplay deep-merges missing fields, overrides legacy showReactions, and isolates cache mutations
    db.setKv('settings', JSON.stringify({
      showReactions: false,
      rowDisplay: {
        author: true,
        labels: true,
        reactions: true,
        ciStatus: true,
      },
    }))
    const merged = db.getSettings()
    expect(merged.showReactions).toBe(true)
    expect(merged.rowDisplay).toEqual({
      author: true,
      authorAssociation: false,
      labels: true,
      reactions: true,
      ciStatus: true,
      reviewStatus: false,
      diffStats: false,
      comments: false,
    })

    merged.rowDisplay.author = false
    expect(db.getSettings().rowDisplay.author).toBe(true)
  })

  it('defaults openNotificationsIn to built-in and persists/normalizes on read and write', () => {
    const db = createDb()
    expect(db.getSettings().openNotificationsIn).toBe('built-in')

    db.setKv('settings', JSON.stringify({ openNotificationsIn: 'system' }))
    expect(db.getSettings().openNotificationsIn).toBe('system')

    db.setKv('settings', JSON.stringify({ openNotificationsIn: 'elsewhere' }))
    expect(db.getSettings().openNotificationsIn).toBe('built-in')

    const withSystem = applySettingsPatch(db.getSettings(), { openNotificationsIn: 'system' })
    expect(withSystem.openNotificationsIn).toBe('system')

    const preserved = applySettingsPatch(withSystem, { dryRun: true })
    expect(preserved.openNotificationsIn).toBe('system')

    const invalidPatch = applySettingsPatch(withSystem, {
      openNotificationsIn: 'elsewhere' as OpenNotificationsIn,
    })
    expect(invalidPatch.openNotificationsIn).toBe('built-in')

    db.saveSettings({
      ...withSystem,
      openNotificationsIn: 'elsewhere' as OpenNotificationsIn,
    })
    expect(db.getSettings().openNotificationsIn).toBe('built-in')
  })

  it('defaults fresh installs to dry-run mode while preserving existing persisted dryRun preferences', () => {
    const db = createDb()

    // Fresh install (no persisted settings row in kv) defaults to dry-run preview
    const fresh = db.getSettings()
    expect(fresh.autoDismissEnabled).toBe(true)
    expect(fresh.dryRun).toBe(true)

    // Existing persisted settings with explicit dryRun: false stay live
    db.saveSettings({ ...fresh, dryRun: false })
    expect(db.getSettings().dryRun).toBe(false)

    // Existing persisted settings with explicit dryRun: true stay in dry-run
    db.saveSettings({ ...fresh, dryRun: true })
    expect(db.getSettings().dryRun).toBe(true)

    // Legacy/partial persisted settings without an explicit dryRun key preserve the pre-change live default
    db.setKv('settings', JSON.stringify({
      autoDismissEnabled: true,
      theme: 'dark',
    }))
    const legacy = db.getSettings()
    expect(legacy.autoDismissEnabled).toBe(true)
    expect(legacy.theme).toBe('dark')
    expect(legacy.dryRun).toBe(false)

    // Corrupted JSON falls back safely to dry-run mode
    db.setKv('settings', '{not-valid-json')
    expect(db.getSettings().dryRun).toBe(true)
  })

  it('defaults fallbackBrowser to null and persists/normalizes on read and write', () => {
    const db = createDb()
    expect(db.getSettings().fallbackBrowser).toBeNull()

    db.setKv('settings', JSON.stringify({ fallbackBrowser: '  com.google.Chrome  ' }))
    expect(db.getSettings().fallbackBrowser).toBe('com.google.Chrome')

    db.setKv('settings', JSON.stringify({ fallbackBrowser: '   ' }))
    expect(db.getSettings().fallbackBrowser).toBeNull()

    db.setKv('settings', JSON.stringify({ fallbackBrowser: 123 }))
    expect(db.getSettings().fallbackBrowser).toBeNull()

    const withChrome = applySettingsPatch(db.getSettings(), { fallbackBrowser: 'com.google.Chrome' })
    expect(withChrome.fallbackBrowser).toBe('com.google.Chrome')

    const preserved = applySettingsPatch(withChrome, { dryRun: true })
    expect(preserved.fallbackBrowser).toBe('com.google.Chrome')

    const cleared = applySettingsPatch(withChrome, { fallbackBrowser: '   ' })
    expect(cleared.fallbackBrowser).toBeNull()

    db.saveSettings({ ...withChrome, fallbackBrowser: '  com.apple.Safari  ' })
    expect(db.getSettings().fallbackBrowser).toBe('com.apple.Safari')

    db.saveSettings({ ...withChrome, fallbackBrowser: '' })
    expect(db.getSettings().fallbackBrowser).toBeNull()
  })

  it('migrates legacy 2-column pins tables without losing existing pins', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inbox-pins-migration-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'legacy.sqlite')

    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE pins (
        notification_id TEXT PRIMARY KEY,
        pinned_at TEXT NOT NULL
      );
      INSERT INTO pins (notification_id, pinned_at) VALUES ('legacy-1', '2026-12-20T00:00:00.000Z');
    `)
    legacy.close()

    const db = new AppDatabase(dbPath)
    databases.push(db)

    expect(db.getPinnedIds().has('legacy-1')).toBe(true)
    expect(db.getPinMeta('legacy-1')).toEqual({
      priority: 'none',
      note: '',
    })

    const updated = db.setPinMeta('legacy-1', {
      priority: 'high',
      note: 'Review before release',
    })
    expect(updated).toEqual({
      priority: 'high',
      note: 'Review before release',
    })
    expect(db.getPinMeta('legacy-1')).toEqual({
      priority: 'high',
      note: 'Review before release',
    })
  })

  it('stores, normalizes, hydrates, and cleans up pin priorities and notes', () => {
    const db = createDb()
    const item: NotificationItem = {
      id: 'pin-item-1',
      repoOwner: 'antfu',
      repoName: 'inbox',
      repoFullName: 'antfu/inbox',
      title: 'Important PR',
      reason: 'review_requested',
      unread: true,
      subjectKind: 'pull_request',
      subjectNumber: 15,
      subjectUrl: 'https://github.com/antfu/inbox/pull/15',
      updatedAt: '2026-12-25T10:00:00.000Z',
      pinned: false,
    }
    db.replaceNotifications([item])

    // setPinMeta auto-pins and normalizes invalid priority + whitespace/CRLF in note
    const created = db.setPinMeta('pin-item-1', {
      priority: 'urgent' as PinPriority,
      note: '  Check API\r\ncompatibility  ',
    })
    expect(created).toEqual({
      priority: 'none',
      note: 'Check API\ncompatibility',
    })

    // Updating priority preserves existing note and hydrates onto loaded notifications
    db.setPinMeta('pin-item-1', { priority: 'high' })
    const loaded = db.getNotification('pin-item-1')
    expect(loaded?.pinned).toBe(true)
    expect(loaded?.pinPriority).toBe('high')
    expect(loaded?.pinNote).toBe('Check API\ncompatibility')
    expect(db.getNotifications()[0]?.pinPriority).toBe('high')
    expect(db.getNotifications()[0]?.pinNote).toBe('Check API\ncompatibility')

    // Re-asserting setPinned(id, true) keeps existing priority & note intact
    db.setPinned('pin-item-1', true)
    expect(db.getPinMeta('pin-item-1')).toEqual({
      priority: 'high',
      note: 'Check API\ncompatibility',
    })

    // Unpinning removes priority & note completely
    db.setPinned('pin-item-1', false)
    expect(db.getPinMeta('pin-item-1')).toBeNull()
    const afterUnpin = db.getNotification('pin-item-1')
    expect(afterUnpin?.pinned).toBe(false)
    expect(afterUnpin?.pinPriority).toBeUndefined()
    expect(afterUnpin?.pinNote).toBeUndefined()

    // removePins clears metadata in batch (used on markDone/unsubscribe)
    db.setPinMeta('pin-item-1', {
      priority: 'medium',
      note: 'Waiting for repro',
    })
    db.removePins(['pin-item-1'])
    expect(db.getPinMeta('pin-item-1')).toBeNull()
    expect(db.getPinnedIds().has('pin-item-1')).toBe(false)
  })

  it('persists and normalizes the language setting with system default', () => {
    const db = new AppDatabase(':memory:')
    expect(db.getSettings().language).toBe('system')

    db.saveSettings({
      ...db.getSettings(),
      language: 'zh-CN',
    })
    expect(db.getSettings().language).toBe('zh-CN')

    db.setKv('settings', JSON.stringify({ language: 'invalid-locale' }))
    expect(db.getSettings().language).toBe('system')
  })
})
