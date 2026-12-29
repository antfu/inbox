import type {
  CategoryCounts,
  FilterTab,
  NotificationCategory,
  NotificationItem,
  NotificationReason,
  RepoGroup,
  ResolvedLocale,
  SubjectTypeFilter,
} from './types'
import { MENTION_REVIEW_REASONS, PARTICIPATING_REASONS } from './constants'
import { createTranslator } from './i18n'
import { getPinPriorityRank } from './pin'

const updatedAtMsCache = new WeakMap<NotificationItem, number>()
const searchHaystackCache = new WeakMap<NotificationItem, string>()

export interface NotificationTabCounts {
  repos: number
  inbox: number
  unread: number
  participating: number
  mentions: number
  pinned: number
}

export interface SubjectTypeCounts extends CategoryCounts {
  all: number
}

export interface RepoNameParts {
  owner: string
  name: string
}

export function splitRepoFullName(repoFullName: string): RepoNameParts | null {
  const slashIndex = repoFullName.indexOf('/')
  if (slashIndex <= 0 || slashIndex === repoFullName.length - 1)
    return null
  return {
    owner: repoFullName.slice(0, slashIndex),
    name: repoFullName.slice(slashIndex + 1),
  }
}

type CategoryClassifiable = Pick<NotificationItem, 'subjectKind'> & {
  reason?: NotificationReason
}

function createEmptyCategoryCounts(): CategoryCounts {
  return {
    prs: 0,
    issues: 0,
    security: 0,
    others: 0,
  }
}

export function getUpdatedAtMs(item: NotificationItem): number {
  const cached = updatedAtMsCache.get(item)
  if (cached !== undefined)
    return cached
  const parsed = Date.parse(item.updatedAt)
  updatedAtMsCache.set(item, parsed)
  return parsed
}

function getSearchHaystack(item: NotificationItem): string {
  const cached = searchHaystackCache.get(item)
  if (cached !== undefined)
    return cached
  const numberPart = item.subjectNumber
    ? ` #${item.subjectNumber}`
    : ''
  const authorPart = item.enrichment?.author?.login
    ? ` ${item.enrichment.author.login}`
    : ''
  const notePart = item.pinNote
    ? ` ${item.pinNote}`
    : ''
  const haystack = `${item.title} ${item.repoFullName} ${item.reason}${numberPart}${authorPart}${notePart}`.toLowerCase()
  searchHaystackCache.set(item, haystack)
  return haystack
}

export function classifyNotificationCategory(item: CategoryClassifiable): NotificationCategory {
  if (item.subjectKind === 'security_alert' || item.reason === 'security_alert')
    return 'security'
  if (item.subjectKind === 'pull_request')
    return 'prs'
  if (item.subjectKind === 'issue')
    return 'issues'
  return 'others'
}

export function matchesSubjectType(
  item: CategoryClassifiable,
  subjectType: SubjectTypeFilter,
): boolean {
  if (subjectType === 'all')
    return true
  return classifyNotificationCategory(item) === subjectType
}

function matchesTab(item: NotificationItem, tab: Exclude<FilterTab, 'dismissed'>): boolean {
  if (tab === 'repos' || tab === 'inbox')
    return true
  if (tab === 'unread')
    return item.unread
  if (tab === 'participating')
    return PARTICIPATING_REASONS.has(item.reason)
  if (tab === 'mentions')
    return MENTION_REVIEW_REASONS.has(item.reason)
  return item.pinned
}

function matchesAllTokens(haystack: string, tokens: string[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    if (!haystack.includes(tokens[i]))
      return false
  }
  return true
}

export function filterNotifications(
  items: NotificationItem[],
  tab: Exclude<FilterTab, 'dismissed'>,
  query: string,
  subjectType: SubjectTypeFilter = 'all',
): NotificationItem[] {
  const normalizedQuery = query.trim().toLowerCase()
  if ((tab === 'repos' || tab === 'inbox') && subjectType === 'all' && !normalizedQuery)
    return items.slice()

  const tokens = normalizedQuery
    ? normalizedQuery.split(/\s+/)
    : null
  const result: NotificationItem[] = []

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!matchesTab(item, tab))
      continue
    if (!matchesSubjectType(item, subjectType))
      continue
    if (tokens && !matchesAllTokens(getSearchHaystack(item), tokens))
      continue
    result.push(item)
  }

  return result
}

export function filterNotificationsByRepo(
  items: NotificationItem[],
  repoFullName: string,
): NotificationItem[] {
  const result: NotificationItem[] = []
  for (let i = 0; i < items.length; i++) {
    if (items[i].repoFullName === repoFullName)
      result.push(items[i])
  }
  return result
}

export function countNotificationTabs(
  items: NotificationItem[],
  subjectType: SubjectTypeFilter = 'all',
): NotificationTabCounts {
  const repos = new Set<string>()
  let inbox = 0
  let unread = 0
  let participating = 0
  let mentions = 0
  let pinned = 0

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (!matchesSubjectType(item, subjectType))
      continue
    repos.add(item.repoFullName)
    inbox++
    if (item.unread)
      unread++
    if (PARTICIPATING_REASONS.has(item.reason))
      participating++
    if (MENTION_REVIEW_REASONS.has(item.reason))
      mentions++
    if (item.pinned)
      pinned++
  }

  return {
    repos: repos.size,
    inbox,
    unread,
    participating,
    mentions,
    pinned,
  }
}

export function countSubjectTypes(
  items: ReadonlyArray<CategoryClassifiable>,
): SubjectTypeCounts {
  const counts = createEmptyCategoryCounts()

  for (let i = 0; i < items.length; i++) {
    counts[classifyNotificationCategory(items[i])]++
  }

  return {
    all: items.length,
    ...counts,
  }
}

export function sortNotificationsByDate(items: NotificationItem[]): NotificationItem[] {
  if (items.length <= 1)
    return items.slice()

  for (let i = 0; i < items.length; i++)
    getUpdatedAtMs(items[i])

  return items.slice().sort((a, b) => getUpdatedAtMs(b) - getUpdatedAtMs(a))
}

export function sortPinnedNotifications(items: NotificationItem[]): NotificationItem[] {
  if (items.length <= 1)
    return items.slice()

  for (let i = 0; i < items.length; i++)
    getUpdatedAtMs(items[i])

  return items.slice().sort((a, b) => {
    const rankDiff = getPinPriorityRank(b.pinPriority) - getPinPriorityRank(a.pinPriority)
    if (rankDiff !== 0)
      return rankDiff
    return getUpdatedAtMs(b) - getUpdatedAtMs(a)
  })
}

export function resolveRepoAvatarUrl(repoOwner: string, avatarUrl?: string): string | undefined {
  if (avatarUrl)
    return avatarUrl
  const owner = repoOwner.trim()
  return owner
    ? `https://github.com/${encodeURIComponent(owner)}.png?size=40`
    : undefined
}

function incrementGroupCounts(group: RepoGroup, item: NotificationItem): void {
  if (item.unread)
    group.unreadCount++
  group.categoryCounts[classifyNotificationCategory(item)]++
}

export function groupNotificationsByRepo(items: NotificationItem[]): RepoGroup[] {
  const groups = new Map<string, { group: RepoGroup, latestUpdatedAt: number }>()

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    let entry = groups.get(item.repoFullName)
    if (!entry) {
      entry = {
        group: {
          repoFullName: item.repoFullName,
          repoOwner: item.repoOwner,
          repoName: item.repoName,
          repoOwnerAvatarUrl: item.repoOwnerAvatarUrl,
          items: [],
          unreadCount: 0,
          categoryCounts: createEmptyCategoryCounts(),
        },
        latestUpdatedAt: Number.NEGATIVE_INFINITY,
      }
      groups.set(item.repoFullName, entry)
    }
    if (!entry.group.repoOwnerAvatarUrl && item.repoOwnerAvatarUrl)
      entry.group.repoOwnerAvatarUrl = item.repoOwnerAvatarUrl
    entry.group.items.push(item)
    incrementGroupCounts(entry.group, item)
    const ts = getUpdatedAtMs(item)
    if (!Number.isNaN(ts) && ts > entry.latestUpdatedAt)
      entry.latestUpdatedAt = ts
  }

  const sorted = Array.from(groups.values()).sort((a, b) => {
    if (b.group.items.length !== a.group.items.length)
      return b.group.items.length - a.group.items.length
    if (b.latestUpdatedAt !== a.latestUpdatedAt)
      return b.latestUpdatedAt - a.latestUpdatedAt
    return a.group.repoFullName.localeCompare(b.group.repoFullName)
  })

  const result: RepoGroup[] = []
  for (let i = 0; i < sorted.length; i++) {
    const { group } = sorted[i]
    group.repoOwnerAvatarUrl = resolveRepoAvatarUrl(group.repoOwner, group.repoOwnerAvatarUrl)
    result.push(group)
  }
  return result
}

export function formatRelativeTime(isoDate: string, now = Date.now(), locale: ResolvedLocale = 'en'): string {
  const ts = Date.parse(isoDate)
  if (Number.isNaN(ts))
    return ''

  const t = createTranslator(locale)
  const diffSeconds = Math.max(0, Math.floor((now - ts) / 1000))
  if (diffSeconds < 60)
    return t('time.now')
  const diffMinutes = Math.floor(diffSeconds / 60)
  if (diffMinutes < 60)
    return t('time.minutes', { count: diffMinutes })
  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24)
    return t('time.hours', { count: diffHours })
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 30)
    return t('time.days', { count: diffDays })
  const diffMonths = Math.floor(diffDays / 30)
  if (diffMonths < 12)
    return t('time.months', { count: diffMonths })
  return t('time.years', {
    count: Math.floor(diffMonths / 12),
  })
}
