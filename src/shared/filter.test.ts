import type { NotificationItem, SubjectKind } from './types'
import { describe, expect, it } from 'vitest'
import {
  classifyNotificationCategory,
  countNotificationTabs,
  countSubjectTypes,
  filterNotifications,
  filterNotificationsByRepo,
  formatRelativeTime,
  groupNotificationsByRepo,
  matchesSubjectType,
  resolveRepoAvatarUrl,
  sortNotificationsByDate,
  sortPinnedNotifications,
  splitRepoFullName,
} from './filter'

const sampleItems: NotificationItem[] = [
  {
    id: '1',
    repoOwner: 'antfu',
    repoName: 'unocss',
    repoFullName: 'antfu/unocss',
    title: 'Support presetWind4',
    reason: 'mention',
    unread: true,
    subjectKind: 'pull_request',
    subjectNumber: 12,
    subjectUrl: 'https://github.com/antfu/unocss/pull/12',
    updatedAt: '2026-12-22T10:00:00.000Z',
    pinned: true,
  },
  {
    id: '2',
    repoOwner: 'vitejs',
    repoName: 'vite',
    repoFullName: 'vitejs/vite',
    title: 'Rolldown bundling bug',
    reason: 'subscribed',
    unread: false,
    subjectKind: 'issue',
    subjectNumber: 88,
    subjectUrl: 'https://github.com/vitejs/vite/issues/88',
    updatedAt: '2026-12-22T11:00:00.000Z',
    pinned: false,
  },
  {
    id: '3',
    repoOwner: 'antfu',
    repoName: 'unocss',
    repoFullName: 'antfu/unocss',
    title: 'Review dark mode tokens',
    reason: 'review_requested',
    unread: true,
    subjectKind: 'pull_request',
    subjectNumber: 19,
    subjectUrl: 'https://github.com/antfu/unocss/pull/19',
    updatedAt: '2026-12-22T09:00:00.000Z',
    pinned: false,
  },
]

describe('filter & grouping helpers', () => {
  it('filters by tab (including repos) and multi-token search query', () => {
    expect(filterNotifications(sampleItems, 'repos', '').map(i => i.id)).toEqual(['1', '2', '3'])
    expect(filterNotifications(sampleItems, 'repos', 'unocss').map(i => i.id)).toEqual(['1', '3'])
    expect(filterNotifications(sampleItems, 'unread', '').map(i => i.id)).toEqual(['1', '3'])
    expect(filterNotifications(sampleItems, 'mentions', '').map(i => i.id)).toEqual(['1', '3'])
    expect(filterNotifications(sampleItems, 'pinned', '').map(i => i.id)).toEqual(['1'])
    expect(filterNotifications(sampleItems, 'inbox', 'vite #88').map(i => i.id)).toEqual(['2'])
  })

  it('sorts newest first and groups by repository sorted by count descending', () => {
    const sorted = sortNotificationsByDate(sampleItems)
    expect(sorted.map(i => i.id)).toEqual(['2', '1', '3'])

    const groups = groupNotificationsByRepo(sorted)
    expect(groups.map(g => `${g.repoFullName}:${g.unreadCount}/${g.items.length}`)).toEqual([
      'antfu/unocss:2/2',
      'vitejs/vite:0/1',
    ])
    expect(groups[0]?.repoOwnerAvatarUrl).toBe('https://github.com/antfu.png?size=40')
    expect(groups[1]?.repoOwnerAvatarUrl).toBe('https://github.com/vitejs.png?size=40')
    expect(groups[0]?.categoryCounts).toEqual({
      prs: 2,
      issues: 0,
      security: 0,
      others: 0,
    })
    expect(groups[1]?.categoryCounts).toEqual({
      prs: 0,
      issues: 1,
      security: 0,
      others: 0,
    })
  })

  it('tracks 4-bucket categoryCounts per repository group', () => {
    const items: NotificationItem[] = [
      { ...sampleItems[0], id: 'p1', subjectKind: 'pull_request' },
      { ...sampleItems[0], id: 'p2', subjectKind: 'pull_request' },
      { ...sampleItems[0], id: 'i1', subjectKind: 'issue' },
      { ...sampleItems[0], id: 'd1', subjectKind: 'discussion' },
      { ...sampleItems[0], id: 'r1', subjectKind: 'release' },
      { ...sampleItems[0], id: 'c1', subjectKind: 'commit' },
      {
        ...sampleItems[0],
        id: 'cs1',
        subjectKind: 'check_suite',
        reason: 'ci_activity',
      },
      {
        ...sampleItems[0],
        id: 'cs2',
        subjectKind: 'other',
        reason: 'approval_requested',
      },
      {
        ...sampleItems[0],
        id: 's1',
        subjectKind: 'security_alert',
        reason: 'security_alert',
      },
      {
        ...sampleItems[0],
        id: 's2',
        subjectKind: 'other',
        reason: 'security_alert',
      },
      {
        ...sampleItems[0],
        id: 'o1',
        subjectKind: 'other',
        reason: 'subscribed',
      },
      { ...sampleItems[1], id: 'v1', subjectKind: 'discussion' },
    ]

    const groups = groupNotificationsByRepo(items)
    expect(groups).toHaveLength(2)
    expect(groups[0]).toMatchObject({
      repoFullName: 'antfu/unocss',
      categoryCounts: {
        prs: 2,
        issues: 1,
        security: 2,
        others: 6,
      },
    })
    expect(groups[0]?.items).toHaveLength(11)
    expect(groups[1]).toMatchObject({
      repoFullName: 'vitejs/vite',
      categoryCounts: {
        prs: 0,
        issues: 0,
        security: 0,
        others: 1,
      },
    })
    expect(groups[1]?.items).toHaveLength(1)
  })

  it('prefers explicit repo owner avatar URL and breaks group count ties by latest activity', () => {
    const items: NotificationItem[] = [
      {
        ...sampleItems[0],
        id: 'a1',
        repoOwner: 'nuxt',
        repoName: 'nuxt',
        repoFullName: 'nuxt/nuxt',
        repoOwnerAvatarUrl: 'https://avatars.githubusercontent.com/u/23360933?v=4',
        updatedAt: '2026-12-22T08:00:00.000Z',
      },
      {
        ...sampleItems[1],
        id: 'b1',
        repoOwner: 'vueuse',
        repoName: 'vueuse',
        repoFullName: 'vueuse/vueuse',
        updatedAt: '2026-12-22T11:30:00.000Z',
      },
    ]

    const groups = groupNotificationsByRepo(items)
    expect(groups.map(g => g.repoFullName)).toEqual(['vueuse/vueuse', 'nuxt/nuxt'])
    expect(groups[0]?.repoOwnerAvatarUrl).toBe('https://github.com/vueuse.png?size=40')
    expect(groups[1]?.repoOwnerAvatarUrl).toBe('https://avatars.githubusercontent.com/u/23360933?v=4')
    expect(resolveRepoAvatarUrl('')).toBeUndefined()
  })

  it('formats compact relative timestamps', () => {
    const now = Date.parse('2026-12-22T12:00:00.000Z')
    expect(formatRelativeTime('2026-12-22T11:59:30.000Z', now)).toBe('now')
    expect(formatRelativeTime('2026-12-22T11:45:00.000Z', now)).toBe('15m')
    expect(formatRelativeTime('2026-12-22T09:00:00.000Z', now)).toBe('3h')
    expect(formatRelativeTime('2026-12-19T12:00:00.000Z', now)).toBe('3d')
  })

  it('computes all tab counts (including unique repos) in a single pass', () => {
    const counts = countNotificationTabs(sampleItems)
    expect(counts).toEqual({
      repos: 2,
      inbox: 3,
      unread: 2,
      participating: 2,
      mentions: 2,
      pinned: 1,
    })

    const largeList: NotificationItem[] = Array.from({ length: 1000 }, (_, i) => ({
      id: `bulk-${i}`,
      repoOwner: 'org',
      repoName: `repo-${i % 10}`,
      repoFullName: `org/repo-${i % 10}`,
      title: `Fix issue ${i}`,
      reason: i % 4 === 0
        ? 'mention'
        : 'subscribed',
      unread: i % 2 === 0,
      subjectKind: 'issue',
      subjectNumber: i + 1,
      subjectUrl: `https://github.com/org/repo-${i % 10}/issues/${i + 1}`,
      updatedAt: new Date(Date.parse('2026-12-22T00:00:00.000Z') + i * 1000).toISOString(),
      pinned: i % 10 === 0,
    }))

    expect(countNotificationTabs(largeList)).toEqual({
      repos: 10,
      inbox: 1000,
      unread: 500,
      participating: 250,
      mentions: 250,
      pinned: 100,
    })

    const sorted = sortNotificationsByDate(largeList)
    expect(sorted[0]?.id).toBe('bulk-999')
    expect(sorted[999]?.id).toBe('bulk-0')

    const groups = groupNotificationsByRepo(sorted)
    expect(groups).toHaveLength(10)
    expect(groups[0]?.items).toHaveLength(100)

    const matched = filterNotifications(sorted, 'mentions', 'repo-0 #101')
    expect(matched.map(i => i.id)).toEqual(['bulk-100'])
  })

  it('classifies every SubjectKind and security reason into the 4 canonical categories', () => {
    expect(classifyNotificationCategory({ subjectKind: 'pull_request' })).toBe('prs')
    expect(classifyNotificationCategory({ subjectKind: 'issue' })).toBe('issues')
    expect(classifyNotificationCategory({ subjectKind: 'security_alert' })).toBe('security')
    expect(classifyNotificationCategory({ subjectKind: 'other', reason: 'security_alert' })).toBe('security')

    const otherKinds: SubjectKind[] = [
      'discussion',
      'release',
      'check_suite',
      'commit',
      'repo',
      'other',
    ]
    for (const kind of otherKinds) {
      expect(classifyNotificationCategory({ subjectKind: kind, reason: 'subscribed' })).toBe('others')
      expect(matchesSubjectType({ subjectKind: kind, reason: 'subscribed' }, 'all')).toBe(true)
      expect(matchesSubjectType({ subjectKind: kind, reason: 'subscribed' }, 'others')).toBe(true)
      expect(matchesSubjectType({ subjectKind: kind, reason: 'subscribed' }, 'prs')).toBe(false)
    }

    expect(classifyNotificationCategory({ subjectKind: 'other', reason: 'ci_activity' })).toBe('others')
    expect(classifyNotificationCategory({ subjectKind: 'other', reason: 'approval_requested' })).toBe('others')
    expect(matchesSubjectType({ subjectKind: 'security_alert', reason: 'security_alert' }, 'security')).toBe(true)
    expect(matchesSubjectType({ subjectKind: 'check_suite', reason: 'ci_activity' }, 'others')).toBe(true)
    expect(matchesSubjectType({ subjectKind: 'discussion' }, 'others')).toBe(true)
    expect(matchesSubjectType({ subjectKind: 'release' }, 'others')).toBe(true)
  })

  it('filters by 4 categories alongside status tabs, search queries, and repo grouping', () => {
    const mixedItems: NotificationItem[] = [
      ...sampleItems,
      {
        id: '4',
        repoOwner: 'vitejs',
        repoName: 'vite',
        repoFullName: 'vitejs/vite',
        title: 'v8.0.0 release notes',
        reason: 'subscribed',
        unread: true,
        subjectKind: 'release',
        subjectUrl: 'https://github.com/vitejs/vite/releases/tag/v8.0.0',
        updatedAt: '2026-12-22T11:30:00.000Z',
        pinned: false,
      },
      {
        id: '5',
        repoOwner: 'nuxt',
        repoName: 'nuxt',
        repoFullName: 'nuxt/nuxt',
        title: 'RFC: Server islands discussion',
        reason: 'comment',
        unread: true,
        subjectKind: 'discussion',
        subjectNumber: 42,
        subjectUrl: 'https://github.com/nuxt/nuxt/discussions/42',
        updatedAt: '2026-12-22T11:45:00.000Z',
        pinned: true,
      },
      {
        id: '6',
        repoOwner: 'nuxt',
        repoName: 'nuxt',
        repoFullName: 'nuxt/nuxt',
        title: 'Security alert in dependency',
        reason: 'security_alert',
        unread: false,
        subjectKind: 'security_alert',
        subjectUrl: 'https://github.com/nuxt/nuxt/security/dependabot/1',
        updatedAt: '2026-12-22T08:00:00.000Z',
        pinned: false,
      },
      {
        id: '7',
        repoOwner: 'nuxt',
        repoName: 'nuxt',
        repoFullName: 'nuxt/nuxt',
        title: 'CI workflow failed on main',
        reason: 'ci_activity',
        unread: true,
        subjectKind: 'check_suite',
        subjectUrl: 'https://github.com/nuxt/nuxt/actions/runs/99',
        updatedAt: '2026-12-22T07:00:00.000Z',
        pinned: false,
      },
      {
        id: '8',
        repoOwner: 'antfu',
        repoName: 'unocss',
        repoFullName: 'antfu/unocss',
        title: 'Commit comment on refactor',
        reason: 'comment',
        unread: false,
        subjectKind: 'commit',
        subjectUrl: 'https://github.com/antfu/unocss/commit/abc123',
        updatedAt: '2026-12-22T06:00:00.000Z',
        pinned: false,
      },
    ]

    expect(filterNotifications(mixedItems, 'repos', '', 'all').map(i => i.id)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
    expect(filterNotifications(mixedItems, 'inbox', '', 'issues').map(i => i.id)).toEqual(['2'])
    expect(filterNotifications(mixedItems, 'inbox', '', 'prs').map(i => i.id)).toEqual(['1', '3'])
    expect(filterNotifications(mixedItems, 'inbox', '', 'security').map(i => i.id)).toEqual(['6'])
    expect(filterNotifications(mixedItems, 'inbox', '', 'others').map(i => i.id)).toEqual(['4', '5', '7', '8'])

    // Combine category with status tabs and search queries
    expect(filterNotifications(mixedItems, 'unread', '', 'others').map(i => i.id)).toEqual(['4', '5', '7'])
    expect(filterNotifications(mixedItems, 'pinned', '', 'others').map(i => i.id)).toEqual(['5'])
    expect(filterNotifications(mixedItems, 'mentions', '', 'prs').map(i => i.id)).toEqual(['1', '3'])
    expect(filterNotifications(mixedItems, 'mentions', '', 'issues')).toEqual([])
    expect(filterNotifications(mixedItems, 'inbox', 'nuxt rfc', 'others').map(i => i.id)).toEqual(['5'])
    expect(filterNotifications(mixedItems, 'inbox', 'nuxt rfc', 'issues')).toEqual([])

    // Repo grouping hides repos with 0 matching items and updates repo counts
    const issueGroups = groupNotificationsByRepo(filterNotifications(mixedItems, 'repos', '', 'issues'))
    expect(issueGroups.map(g => `${g.repoFullName}:${g.unreadCount}/${g.items.length}`)).toEqual([
      'vitejs/vite:0/1',
    ])

    const securityGroups = groupNotificationsByRepo(filterNotifications(mixedItems, 'repos', '', 'security'))
    expect(securityGroups.map(g => `${g.repoFullName}:${g.categoryCounts.security}`)).toEqual([
      'nuxt/nuxt:1',
    ])

    // Subject type counts and category-scoped tab counts
    expect(countSubjectTypes(mixedItems)).toEqual({
      all: 8,
      prs: 2,
      issues: 1,
      security: 1,
      others: 4,
    })
    expect(countSubjectTypes([])).toEqual({
      all: 0,
      prs: 0,
      issues: 0,
      security: 0,
      others: 0,
    })
    expect(countNotificationTabs(mixedItems, 'issues')).toEqual({
      repos: 1,
      inbox: 1,
      unread: 0,
      participating: 0,
      mentions: 0,
      pinned: 0,
    })
    expect(countNotificationTabs(mixedItems, 'prs')).toEqual({
      repos: 1,
      inbox: 2,
      unread: 2,
      participating: 2,
      mentions: 2,
      pinned: 1,
    })
    expect(countNotificationTabs(mixedItems, 'others')).toEqual({
      repos: 3,
      inbox: 4,
      unread: 3,
      participating: 2,
      mentions: 0,
      pinned: 1,
    })

    // Repo-scoped category counts and filtering when drilled into a specific repository
    const nuxtItems = filterNotificationsByRepo(mixedItems, 'nuxt/nuxt')
    expect(nuxtItems.map(i => i.id)).toEqual(['5', '6', '7'])
    expect(countSubjectTypes(nuxtItems)).toEqual({
      all: 3,
      prs: 0,
      issues: 0,
      security: 1,
      others: 2,
    })
    expect(filterNotifications(nuxtItems, 'repos', '', 'security').map(i => i.id)).toEqual(['6'])
    expect(filterNotifications(nuxtItems, 'repos', '', 'others').map(i => i.id)).toEqual(['5', '7'])
    expect(filterNotifications(nuxtItems, 'repos', '', 'prs')).toEqual([])
  })

  it('splits owner/repo full names safely with fallback for strings without a valid slash', () => {
    expect(splitRepoFullName('antfu/unocss')).toEqual({ owner: 'antfu', name: 'unocss' })
    expect(splitRepoFullName('made-in-common/taze')).toEqual({ owner: 'made-in-common', name: 'taze' })
    expect(splitRepoFullName('antfu/nested/name')).toEqual({ owner: 'antfu', name: 'nested/name' })
    expect(splitRepoFullName('unocss')).toBeNull()
    expect(splitRepoFullName('/unocss')).toBeNull()
    expect(splitRepoFullName('antfu/')).toBeNull()
    expect(splitRepoFullName('')).toBeNull()
  })

  it('sorts pinned notifications by priority (high > medium > low > none) with recency tie-break', () => {
    const base = sampleItems[0]
    const items: NotificationItem[] = [
      {
        ...base,
        id: 'none-new',
        updatedAt: '2026-12-25T12:00:00.000Z',
        pinned: true,
      },
      {
        ...base,
        id: 'low-old',
        updatedAt: '2026-12-22T12:00:00.000Z',
        pinned: true,
        pinPriority: 'low',
      },
      {
        ...base,
        id: 'high-old',
        updatedAt: '2026-12-21T12:00:00.000Z',
        pinned: true,
        pinPriority: 'high',
      },
      {
        ...base,
        id: 'med-item',
        updatedAt: '2026-12-24T12:00:00.000Z',
        pinned: true,
        pinPriority: 'medium',
        pinNote: 'Check compatibility',
      },
      {
        ...base,
        id: 'high-new',
        updatedAt: '2026-12-23T12:00:00.000Z',
        pinned: true,
        pinPriority: 'high',
      },
      {
        ...base,
        id: 'none-explicit',
        updatedAt: '2026-12-20T12:00:00.000Z',
        pinned: true,
        pinPriority: 'none',
      },
    ]

    expect(sortPinnedNotifications(items).map(i => i.id)).toEqual([
      'high-new',
      'high-old',
      'med-item',
      'low-old',
      'none-new',
      'none-explicit',
    ])

    // Private pin notes are searchable in filterNotifications
    expect(filterNotifications(items, 'pinned', 'compatibility').map(i => i.id)).toEqual(['med-item'])
  })
})
