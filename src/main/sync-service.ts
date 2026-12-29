// @env node
import type {
  AppSettings,
  BranchHeadInfo,
  BulkActionResult,
  CustomRule,
  DismissedEntry,
  EnrichThreadsOptions,
  NotificationItem,
  PinMeta,
  PinMetaPatch,
  RuleAction,
  RuleMatch,
  SubjectKind,
  SyncStatus,
  ThreadEnrichment,
} from '../shared/types'
import type { AppDatabase } from './database'
import type { BranchHeadTarget, GitHubGateway, RateLimitSnapshot } from './github-client'
import { NotFoundError } from 'forges'
import {
  APPROVAL_WAITING_TTL_MS,
  BRANCH_HEAD_TTL_MS,
  DEFAULT_POLL_INTERVAL_MS,
  DELETE_PACING_DELAY_MS,
  ENRICHMENT_CLOSED_TTL_MS,
  ENRICHMENT_TTL_MS,
  FOCUS_SYNC_MIN_INTERVAL_MS,
  FULL_RECONCILE_INTERVAL_MS,
  GRAPHQL_BATCH_SIZE,
  ITEM_REFRESH_COOLDOWN_MS,
  LOW_QUOTA_POLL_INTERVAL_MS,
  MS_PER_DAY,
  RATE_LIMIT_CRITICAL_THRESHOLD,
  RATE_LIMIT_LOW_THRESHOLD,
  REFRESH_BATCH_DEBOUNCE_MS,
  REFRESH_BATCH_MAX_SIZE,
} from '../shared/constants'
import { getUpdatedAtMs, sortNotificationsByDate } from '../shared/filter'
import { applyPinMeta } from '../shared/pin'
import { extractRateLimitResetAt, isRateLimitError } from '../shared/rate-limit'
import {
  hasRequiredEnrichmentFields,
  mergeThreadEnrichment,
  rowDisplayToEnrichOptions,
} from '../shared/row-display'
import {
  evaluateNotificationRules,
  evaluateOutdatedCiRuns,
  evaluateSupersededReleases,
  getBranchHeadCacheKey,
  isCiActivityNotification,
  parseCiRunTitle,
} from '../shared/rules'
import { stripNotificationReferrer } from '../shared/url'
import { getEnrichmentCacheKey } from './github-client'

const BRANCH_CHECK_CONCURRENCY = 2
const AUTO_DISMISS_CONCURRENCY = 2
const SYNC_EMIT_THROTTLE_MS = 100
const DEFAULT_RATE_LIMIT_FALLBACK_MS = 1000 * 60
const KV_NOTIFICATIONS_ETAG = 'notifications_etag'
const KV_LAST_FULL_SYNC_AT = 'last_full_sync_at'
const KV_RATE_LIMITED_UNTIL = 'rate_limited_until'
const REPO_DISMISS_REPLAY_MATCH: RuleMatch = {
  ruleId: 'manual:repo-dismiss-replay',
  ruleName: 'Repo dismiss',
  action: 'markDone',
}

export interface SyncServiceOptions {
  mutationPacingMs?: number
  refreshBatchDebounceMs?: number
}

export interface SyncOptions {
  bypassThrottle?: boolean
}

export interface SyncEvents {
  onNotifications: (items: NotificationItem[]) => void
  onDismissed: (entries: DismissedEntry[]) => void
  onSyncStatus: (status: SyncStatus) => void
  onUnreadCount: (count: number) => void
}

export function isEnrichmentCacheFresh(
  cached: ThreadEnrichment | null | undefined,
  itemUpdatedAt: string,
  now: number,
  subjectKind?: SubjectKind,
  requiredOptions?: EnrichThreadsOptions,
): boolean {
  if (!cached)
    return false
  if (subjectKind && requiredOptions && !hasRequiredEnrichmentFields(cached, subjectKind, requiredOptions))
    return false
  if (cached.state === 'merged' || cached.approvalStatus === 'resolved')
    return true
  if (cached.updatedAt !== itemUpdatedAt)
    return false
  let ttl = ENRICHMENT_TTL_MS
  if (cached.approvalStatus === 'waiting')
    ttl = APPROVAL_WAITING_TTL_MS
  else if (cached.state === 'closed')
    ttl = ENRICHMENT_CLOSED_TTL_MS
  return now - cached.fetchedAt < ttl
}

export function isBranchHeadCacheFresh(
  cached: BranchHeadInfo | null | undefined,
  now: number,
): boolean {
  if (!cached)
    return false
  return now - cached.fetchedAt < BRANCH_HEAD_TTL_MS
}

function collectCiBranchKeys(items: Iterable<NotificationItem>): string[] {
  const keys: string[] = []
  for (const item of items) {
    if (!isCiActivityNotification(item))
      continue
    const parsed = parseCiRunTitle(item.title)
    if (parsed)
      keys.push(getBranchHeadCacheKey(item.repoFullName, parsed.branch))
  }
  return keys
}

export function shouldStopIncrementalPagination(
  pageItems: NotificationItem[],
  cachedById: ReadonlyMap<string, NotificationItem>,
  watermarkMs: number,
): boolean {
  if (pageItems.length === 0 || cachedById.size === 0)
    return false

  let trailingUnchanged = 0
  for (let i = pageItems.length - 1; i >= 0; i--) {
    const item = pageItems[i]
    const prev = cachedById.get(item.id)
    const unchanged = Boolean(
      prev
      && prev.updatedAt === item.updatedAt
      && prev.unread === item.unread
      && prev.reason === item.reason
      && prev.title === item.title,
    )
    if (!unchanged)
      break
    trailingUnchanged++
  }

  const minStreak = Math.min(3, cachedById.size, pageItems.length)
  if (trailingUnchanged < minStreak)
    return false

  const oldestOnPageMs = getUpdatedAtMs(pageItems[pageItems.length - 1])
  if (Number.isNaN(oldestOnPageMs) || Number.isNaN(watermarkMs))
    return trailingUnchanged === pageItems.length

  return oldestOnPageMs <= watermarkMs
}

export function computeNextPollDelayMs(options: {
  now: number
  nextPollAtIso?: string
  rateLimits?: RateLimitSnapshot
}): number {
  const { now, nextPollAtIso, rateLimits } = options
  let delay = DEFAULT_POLL_INTERVAL_MS

  if (nextPollAtIso) {
    const target = Date.parse(nextPollAtIso)
    if (!Number.isNaN(target))
      delay = Math.max(15_000, target - now + 1000)
  }

  if (rateLimits?.rateLimitedUntil && rateLimits.rateLimitedUntil > now)
    delay = Math.max(delay, rateLimits.rateLimitedUntil - now + 1000)

  const core = rateLimits?.core
  if (core && core.remaining !== undefined) {
    if (core.remaining <= RATE_LIMIT_CRITICAL_THRESHOLD && core.resetAt && core.resetAt > now)
      delay = Math.max(delay, core.resetAt - now + 1000)
    else if (core.remaining <= RATE_LIMIT_LOW_THRESHOLD)
      delay = Math.max(delay, LOW_QUOTA_POLL_INTERVAL_MS)
  }

  return delay
}

function isRateLimitBudgetCritical(
  rateLimits: RateLimitSnapshot | undefined,
  resource: 'graphql' | 'core',
  now: number,
): boolean {
  if (!rateLimits)
    return false
  if (rateLimits.rateLimitedUntil && rateLimits.rateLimitedUntil > now)
    return true
  const budget = rateLimits[resource]
  return Boolean(
    budget
    && budget.remaining !== undefined
    && budget.remaining <= RATE_LIMIT_CRITICAL_THRESHOLD
    && (!budget.resetAt || budget.resetAt > now),
  )
}

function isApprovalEnrichmentItem(
  item: Pick<NotificationItem, 'reason' | 'subjectKind' | 'subjectNumber'>,
): boolean {
  if (item.reason !== 'approval_requested')
    return false
  const isThreadSubject = Boolean(
    item.subjectNumber
    && (item.subjectKind === 'issue' || item.subjectKind === 'pull_request' || item.subjectKind === 'discussion'),
  )
  return !isThreadSubject
}

function shouldSkipApprovalFetch(
  item: NotificationItem,
  settings: AppSettings,
  now: number,
): boolean {
  if (!isApprovalEnrichmentItem(item))
    return false
  if (!settings.autoDismissEnabled || !settings.presets.staleOrResolvedApprovals || item.pinned)
    return true
  const updatedMs = getUpdatedAtMs(item)
  return !Number.isNaN(updatedMs) && now - updatedMs >= MS_PER_DAY
}

class MutationPacer {
  private nextSlotAt = 0

  constructor(private readonly spacingMs: number) {}

  async waitTurn(): Promise<void> {
    if (this.spacingMs <= 0)
      return
    const now = Date.now()
    const target = Math.max(now, this.nextSlotAt)
    this.nextSlotAt = target + this.spacingMs
    const waitMs = target - now
    if (waitMs > 0)
      await new Promise(resolve => setTimeout(resolve, waitMs))
  }
}

async function runPacedMutations<T>(options: {
  items: T[]
  concurrency: number
  pacer: MutationPacer
  worker: (item: T) => Promise<void>
  onRateLimit: (error: unknown) => Promise<void>
  abortOnAnyError?: boolean
}): Promise<void> {
  const { items, concurrency, pacer, worker, onRateLimit, abortOnAnyError = false } = options
  if (items.length === 0)
    return
  let index = 0
  let aborted = false
  let reportedRateLimit = false

  const reportRateLimitOnce = async (error: unknown): Promise<void> => {
    if (reportedRateLimit)
      return
    reportedRateLimit = true
    await onRateLimit(error)
  }

  const runner = async (): Promise<void> => {
    while (!aborted && index < items.length) {
      const current = items[index++]
      await pacer.waitTurn()
      if (aborted)
        return
      try {
        await worker(current)
      }
      catch (error) {
        if (isRateLimitError(error)) {
          aborted = true
          await reportRateLimitOnce(error)
        }
        else if (abortOnAnyError) {
          aborted = true
        }
      }
    }
  }

  const workerCount = Math.min(concurrency, items.length)
  await Promise.all(Array.from({ length: workerCount }, () => runner()))
}

class AsyncWorkQueue {
  private readonly queue: Array<() => Promise<void>> = []
  private active = 0
  private cancelled = false
  private idleResolvers: Array<() => void> = []

  constructor(
    private readonly concurrency: number,
    private readonly onIdle?: () => void,
  ) {}

  get pendingCount(): number {
    return this.active + this.queue.length
  }

  get isCancelled(): boolean {
    return this.cancelled
  }

  enqueue(task: () => Promise<void>): void {
    if (this.cancelled)
      return
    this.queue.push(task)
    this.pump()
  }

  cancel(): void {
    this.cancelled = true
    this.queue.length = 0
    this.notifyIfIdle()
  }

  drain(): Promise<void> {
    if (this.active === 0 && (this.cancelled || this.queue.length === 0))
      return Promise.resolve()
    return new Promise((resolve) => {
      this.idleResolvers.push(resolve)
    })
  }

  private pump(): void {
    while (!this.cancelled && this.active < this.concurrency && this.queue.length > 0) {
      const task = this.queue.shift()!
      this.active++
      void task()
        .catch(() => {})
        .finally(() => {
          this.active--
          this.pump()
          this.notifyIfIdle()
        })
    }
  }

  private notifyIfIdle(): void {
    if (this.active === 0 && (this.cancelled || this.queue.length === 0)) {
      const resolvers = this.idleResolvers.splice(0)
      for (const resolve of resolvers)
        resolve()
      this.onIdle?.()
    }
  }
}

function hydrateItemEnrichment(
  rawItem: NotificationItem,
  cachedMap: ReadonlyMap<string, ThreadEnrichment>,
  pinsMap: ReadonlyMap<string, PinMeta>,
  now: number,
): { item: NotificationItem, needsFetch: boolean } {
  const item: NotificationItem = applyPinMeta(rawItem, pinsMap.get(rawItem.id))
  const cacheKey = getEnrichmentCacheKey(item)
  if (!cacheKey)
    return { item, needsFetch: false }

  const cached = cachedMap.get(cacheKey) ?? null
  const isFresh = isEnrichmentCacheFresh(cached, item.updatedAt, now)

  if (cached) {
    item.enrichment = cached
    if (isFresh && cached.canonicalUrl)
      item.subjectUrl = stripNotificationReferrer(cached.canonicalUrl)
  }

  return { item, needsFetch: !isFresh }
}

function mergePageWithCached(
  pageItems: NotificationItem[],
  cachedItems: NotificationItem[],
  seenIds?: ReadonlySet<string>,
  partialStopBoundaryMs?: number | null,
): NotificationItem[] {
  if (cachedItems.length === 0)
    return pageItems

  const merged = new Map<string, NotificationItem>()
  for (const item of pageItems)
    merged.set(item.id, item)
  for (const item of cachedItems) {
    if (merged.has(item.id) || seenIds?.has(item.id))
      continue
    if (partialStopBoundaryMs !== null && partialStopBoundaryMs !== undefined) {
      const ts = getUpdatedAtMs(item)
      if (!Number.isNaN(ts) && ts > partialStopBoundaryMs)
        continue
    }
    merged.set(item.id, item)
  }
  return Array.from(merged.values())
}

function chunkItems<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size)
    chunks.push(items.slice(i, i + size))
  return chunks
}

function ruleMatchesEqual(a: RuleMatch | undefined, b: RuleMatch | undefined): boolean {
  if (a === b)
    return true
  if (!a || !b)
    return false
  return a.ruleId === b.ruleId && a.ruleName === b.ruleName && a.action === b.action
}

function createDismissedEntry(
  item: NotificationItem,
  match: RuleMatch,
  now: number,
  nowIso: string,
): DismissedEntry {
  return {
    id: `${item.id}:${now}`,
    notificationId: item.id,
    repoFullName: item.repoFullName,
    title: item.title,
    reason: item.reason,
    subjectKind: item.subjectKind,
    subjectNumber: item.subjectNumber,
    subjectUrl: item.subjectUrl,
    ruleId: match.ruleId,
    ruleName: match.ruleName,
    action: match.action,
    dismissedAt: nowIso,
    dryRun: false,
  }
}

interface SyncPipelineHost {
  readonly db: AppDatabase
  readonly gateway: GitHubGateway
  readonly syncRemovedIds: Set<string>
  readonly syncReadAt: Map<string, string>
  applyLocalSyncMutations: (items: NotificationItem[]) => NotificationItem[]
  applySingleLocalMutation: (item: NotificationItem, pinnedIds: ReadonlySet<string>) => NotificationItem
  waitMutationTurn: () => Promise<void>
  executeRuleAction: (id: string, action: RuleAction) => Promise<boolean>
  setInFlightItems: (items: NotificationItem[]) => void
  isAutoDismissProtected: (id: string) => boolean
  emitNotifications: (items: NotificationItem[], alreadySorted?: boolean) => void
  emitDismissed: (entries: DismissedEntry[]) => void
  emitStatus: (patch: Partial<SyncStatus>) => void
  onRateLimitError: (error: unknown) => Promise<void>
}

interface CollectionRuleMatches {
  supersededReleases?: ReadonlyMap<string, RuleMatch>
  outdatedCi?: ReadonlyMap<string, RuleMatch>
}

class SyncPipeline {
  readonly fetchedById = new Map<string, NotificationItem>()
  private readonly seenIds = new Set<string>()
  private readonly returnedFromGitHubIds = new Set<string>()
  private readonly enqueuedBranchKeys = new Set<string>()
  private readonly enqueuedDismissIds = new Set<string>()
  private readonly loggedReplayDismissIds = new Set<string>()
  private dismissRateLimited = false
  private listFinished = false
  private partialStopBoundaryMs: number | null = null
  private oldestFetchedMs = Number.POSITIVE_INFINITY
  private readonly branchCheckQueue: AsyncWorkQueue
  private readonly dismissQueue: AsyncWorkQueue
  private readonly pendingRemovedIds: string[] = []
  private readonly pendingDismissedEntries: DismissedEntry[] = []
  private readonly pendingReadItems: NotificationItem[] = []
  private dismissedTotal = 0
  private dirtyNotifications = false
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private lastFlushAt = 0

  constructor(
    private readonly host: SyncPipelineHost,
    private readonly cachedItems: NotificationItem[],
  ) {
    const onIdle = (): void => {
      if (!this.hasPendingWork())
        this.flush()
    }
    this.branchCheckQueue = new AsyncWorkQueue(BRANCH_CHECK_CONCURRENCY, onIdle)
    this.dismissQueue = new AsyncWorkQueue(AUTO_DISMISS_CONCURRENCY, onIdle)
  }

  get dismissedCount(): number {
    return this.dismissedTotal
  }

  getReturnedFromGitHubIds(): ReadonlySet<string> {
    return this.returnedFromGitHubIds
  }

  hasPendingWork(): boolean {
    return this.branchCheckQueue.pendingCount > 0 || this.dismissQueue.pendingCount > 0
  }

  markListFinished(partial = false): void {
    this.listFinished = true
    this.partialStopBoundaryMs = partial && Number.isFinite(this.oldestFetchedMs)
      ? this.oldestFetchedMs
      : null
  }

  buildVisibleItems(): NotificationItem[] {
    const fetched = Array.from(this.fetchedById.values())
    const combined = this.listFinished && this.partialStopBoundaryMs === null
      ? fetched
      : mergePageWithCached(
          fetched,
          this.cachedItems,
          this.seenIds,
          this.listFinished
            ? this.partialStopBoundaryMs
            : null,
        )
    return sortNotificationsByDate(this.host.applyLocalSyncMutations(combined))
  }

  private collectNewItems(
    rawItems: NotificationItem[],
    pinnedIds: ReadonlySet<string>,
  ): { freshItems: NotificationItem[], cacheKeys: string[], replayedItems: NotificationItem[] } {
    const dismissedIds = this.host.db.getDismissedNotificationIds()
    const freshItems: NotificationItem[] = []
    const cacheKeys: string[] = []
    const replayedItems: NotificationItem[] = []

    for (const rawItem of rawItems) {
      this.returnedFromGitHubIds.add(rawItem.id)
      if (this.seenIds.has(rawItem.id))
        continue
      this.seenIds.add(rawItem.id)
      const ts = getUpdatedAtMs(rawItem)
      if (!Number.isNaN(ts) && ts < this.oldestFetchedMs)
        this.oldestFetchedMs = ts
      if (this.host.syncRemovedIds.has(rawItem.id))
        continue
      if (!pinnedIds.has(rawItem.id) && dismissedIds.has(rawItem.id)) {
        this.host.syncRemovedIds.add(rawItem.id)
        replayedItems.push(rawItem)
        continue
      }
      freshItems.push(rawItem)
      const cacheKey = getEnrichmentCacheKey(rawItem)
      if (cacheKey)
        cacheKeys.push(cacheKey)
    }

    return { freshItems, cacheKeys, replayedItems }
  }

  private enqueueDismissedReplay(id: string, item?: NotificationItem): void {
    if (this.dismissRateLimited || this.enqueuedDismissIds.has(id))
      return
    this.enqueuedDismissIds.add(id)
    this.dismissQueue.enqueue(() => this.runDismissedReplay(id, item))
  }

  private async runDismissedReplay(id: string, item?: NotificationItem): Promise<void> {
    try {
      await this.host.waitMutationTurn()
      if (this.dismissQueue.isCancelled || this.dismissRateLimited || this.host.db.getPinnedIds().has(id))
        return

      try {
        await this.host.gateway.markDone(id)
      }
      catch (error) {
        if (!(error instanceof NotFoundError))
          throw error
      }
      this.host.db.markDismissedNotificationIdConfirmed(id)

      if (item && !this.loggedReplayDismissIds.has(id) && !this.host.db.hasDismissedLogForNotification(id)) {
        const now = Date.now()
        this.loggedReplayDismissIds.add(id)
        this.dismissedTotal++
        this.pendingDismissedEntries.push(
          createDismissedEntry(item, REPO_DISMISS_REPLAY_MATCH, now, new Date(now).toISOString()),
        )
        this.scheduleFlush()
      }
    }
    catch (error) {
      if (isRateLimitError(error)) {
        this.dismissQueue.cancel()
        if (!this.dismissRateLimited) {
          this.dismissRateLimited = true
          await this.host.onRateLimitError(error)
        }
      }
    }
    finally {
      this.enqueuedDismissIds.delete(id)
    }
  }

  private computeSupersededReleases(pinnedIds: ReadonlySet<string>): Map<string, RuleMatch> {
    const settings = this.host.db.getSettings()
    if (!settings.autoDismissEnabled || !settings.presets.olderReleases)
      return new Map()

    const releases: NotificationItem[] = []
    for (const candidate of this.fetchedById.values()) {
      if (candidate.subjectKind !== 'release' || this.host.syncRemovedIds.has(candidate.id))
        continue
      releases.push(this.host.applySingleLocalMutation(candidate, pinnedIds))
    }
    return evaluateSupersededReleases(releases, settings)
  }

  private computeOutdatedCi(pinnedIds: ReadonlySet<string>): Map<string, RuleMatch> {
    const settings = this.host.db.getSettings()
    if (!settings.autoDismissEnabled || !settings.presets.outdatedCi || settings.presets.ciActivity)
      return new Map()

    const ciItems: NotificationItem[] = []
    for (const candidate of this.fetchedById.values()) {
      if (!isCiActivityNotification(candidate) || this.host.syncRemovedIds.has(candidate.id))
        continue
      ciItems.push(this.host.applySingleLocalMutation(candidate, pinnedIds))
    }
    if (ciItems.length === 0)
      return new Map()

    const branchKeys = collectCiBranchKeys(ciItems)
    const branchHeads = branchKeys.length > 0
      ? this.host.db.getBranchHeads(branchKeys)
      : undefined
    return evaluateOutdatedCiRuns(ciItems, settings, branchHeads)
  }

  private reEvaluateExistingReleases(
    newIds: ReadonlySet<string>,
    supersededReleases: ReadonlyMap<string, RuleMatch>,
  ): void {
    for (const existing of this.fetchedById.values()) {
      if (existing.subjectKind !== 'release' || newIds.has(existing.id) || this.host.syncRemovedIds.has(existing.id))
        continue
      this.evaluateAndEnqueueItem(existing, false, { supersededReleases })
    }
  }

  private reEvaluateExistingCiRuns(
    newIds: ReadonlySet<string>,
    outdatedCi: ReadonlyMap<string, RuleMatch>,
  ): void {
    for (const existing of this.fetchedById.values()) {
      if (!isCiActivityNotification(existing) || newIds.has(existing.id) || this.host.syncRemovedIds.has(existing.id))
        continue
      this.evaluateAndEnqueueItem(existing, false, { outdatedCi })
    }
  }

  private computeCollectionMatches(
    hasRelease: boolean,
    hasCi: boolean,
    pinnedIds: ReadonlySet<string>,
  ): CollectionRuleMatches {
    return {
      supersededReleases: hasRelease
        ? this.computeSupersededReleases(pinnedIds)
        : undefined,
      outdatedCi: hasCi
        ? this.computeOutdatedCi(pinnedIds)
        : undefined,
    }
  }

  private reEvaluateCollectionItems(
    excludeIds: ReadonlySet<string>,
    collectionMatches: CollectionRuleMatches,
  ): void {
    if (collectionMatches.supersededReleases)
      this.reEvaluateExistingReleases(excludeIds, collectionMatches.supersededReleases)
    if (collectionMatches.outdatedCi)
      this.reEvaluateExistingCiRuns(excludeIds, collectionMatches.outdatedCi)
  }

  private dispatchIngestedItems(
    readyForRules: Array<{ item: NotificationItem, skippedEnrichment: boolean }>,
    newIds: ReadonlySet<string>,
    hasNewRelease: boolean,
    hasNewCi: boolean,
    pinnedIds: ReadonlySet<string>,
  ): void {
    const collectionMatches = this.computeCollectionMatches(hasNewRelease, hasNewCi, pinnedIds)
    for (const entry of readyForRules)
      this.evaluateAndEnqueueItem(entry.item, entry.skippedEnrichment, collectionMatches)
    this.reEvaluateCollectionItems(newIds, collectionMatches)
  }

  private collectPreservedCachedCandidates(): NotificationItem[] {
    const boundaryMs = this.partialStopBoundaryMs!
    const candidates: NotificationItem[] = []
    for (const cached of this.cachedItems) {
      if (this.seenIds.has(cached.id) || this.host.syncRemovedIds.has(cached.id))
        continue
      const ts = getUpdatedAtMs(cached)
      if (!Number.isNaN(ts) && ts > boundaryMs)
        continue
      candidates.push(cached)
    }
    return candidates
  }

  private hydrateCachedCandidates(
    candidates: NotificationItem[],
    pinnedIds: ReadonlySet<string>,
    dismissedIds: ReadonlyMap<string, { notificationId: string, apiConfirmed: boolean }>,
    now: number,
  ): {
    ready: Array<{ item: NotificationItem, skippedEnrichment: boolean }>
    replayedIds: Set<string>
    hasRelease: boolean
    hasCi: boolean
  } {
    const cachedEnrichments = this.loadCachedEnrichments(candidates)
    const ready: Array<{ item: NotificationItem, skippedEnrichment: boolean }> = []
    const replayedIds = new Set<string>()
    let hasRelease = false
    let hasCi = false

    for (const rawItem of candidates) {
      if (this.seenIds.has(rawItem.id) || this.host.syncRemovedIds.has(rawItem.id))
        continue
      this.seenIds.add(rawItem.id)
      if (!pinnedIds.has(rawItem.id) && dismissedIds.has(rawItem.id)) {
        replayedIds.add(rawItem.id)
        this.host.syncRemovedIds.add(rawItem.id)
        this.pendingRemovedIds.push(rawItem.id)
        this.dirtyNotifications = true
        this.enqueueDismissedReplay(rawItem.id, rawItem)
        continue
      }
      const { item, needsFetch } = hydrateItemEnrichment(rawItem, cachedEnrichments, this.host.db.getPinsMap(), now)
      const hasFreshInline = isEnrichmentCacheFresh(rawItem.enrichment, rawItem.updatedAt, now)
      this.fetchedById.set(item.id, item)
      hasRelease ||= item.subjectKind === 'release'
      hasCi ||= isCiActivityNotification(item)
      ready.push({ item, skippedEnrichment: needsFetch && !hasFreshInline })
    }

    return {
      ready,
      replayedIds,
      hasRelease,
      hasCi,
    }
  }

  evaluatePreservedCachedItems(): void {
    if (this.partialStopBoundaryMs === null)
      return

    const candidates = this.collectPreservedCachedCandidates()
    if (candidates.length === 0)
      return

    const now = Date.now()
    const pinnedIds = this.host.db.getPinnedIds()
    const dismissedIds = this.host.db.getDismissedNotificationIds()
    const { ready, hasRelease, hasCi } = this.hydrateCachedCandidates(candidates, pinnedIds, dismissedIds, now)
    if (this.dirtyNotifications)
      this.scheduleFlush()
    if (ready.length === 0)
      return

    const collectionMatches = this.computeCollectionMatches(hasRelease, hasCi, pinnedIds)
    const promotedIds = new Set(ready.map(entry => entry.item.id))
    for (const entry of ready)
      this.evaluateAndEnqueueItem(entry.item, entry.skippedEnrichment, collectionMatches)
    this.reEvaluateCollectionItems(promotedIds, collectionMatches)
  }

  private resolveBranchHeadTarget(
    item: NotificationItem,
    ctx: {
      pinnedIds: ReadonlySet<string>
      settings: AppSettings
      customRules: CustomRule[]
      outdatedCi: ReadonlyMap<string, RuleMatch>
      now: number
    },
  ): { cacheKey: string, target: BranchHeadTarget } | null {
    if (!isCiActivityNotification(item) || this.host.syncRemovedIds.has(item.id))
      return null
    const current = this.host.applySingleLocalMutation(item, ctx.pinnedIds)
    if (current.pinned || ctx.outdatedCi.has(current.id))
      return null
    if (evaluateNotificationRules(current, ctx.settings, ctx.customRules, ctx.now))
      return null
    const parsed = parseCiRunTitle(current.title)
    if (!parsed || !current.repoOwner || !current.repoName)
      return null
    const cacheKey = getBranchHeadCacheKey(current.repoFullName, parsed.branch)
    if (this.enqueuedBranchKeys.has(cacheKey))
      return null
    return {
      cacheKey,
      target: {
        repoOwner: current.repoOwner,
        repoName: current.repoName,
        repoFullName: current.repoFullName,
        branch: parsed.branch,
      },
    }
  }

  private collectStaleBranchTargets(now: number): BranchHeadTarget[] {
    const settings = this.host.db.getSettings()
    if (!settings.autoDismissEnabled || !settings.presets.outdatedCi || settings.presets.ciActivity)
      return []

    const pinnedIds = this.host.db.getPinnedIds()
    const customRules = this.host.db.getCustomRules()
    const outdatedCi = this.computeOutdatedCi(pinnedIds)
    const ctx = {
      pinnedIds,
      settings,
      customRules,
      outdatedCi,
      now,
    }
    const candidateTargets = new Map<string, BranchHeadTarget>()

    for (const item of this.fetchedById.values()) {
      const resolved = this.resolveBranchHeadTarget(item, ctx)
      if (resolved && !candidateTargets.has(resolved.cacheKey))
        candidateTargets.set(resolved.cacheKey, resolved.target)
    }

    if (candidateTargets.size === 0)
      return []

    const cached = this.host.db.getBranchHeads(candidateTargets.keys())
    const stale: BranchHeadTarget[] = []
    for (const [cacheKey, target] of candidateTargets.entries()) {
      if (!isBranchHeadCacheFresh(cached.get(cacheKey), now)) {
        this.enqueuedBranchKeys.add(cacheKey)
        stale.push(target)
      }
    }
    return stale
  }

  enqueueOutdatedCiBranchChecks(): void {
    if (!this.host.gateway.fetchBranchHeads)
      return
    const now = Date.now()
    if (isRateLimitBudgetCritical(this.host.gateway.getRateLimitSnapshot?.(), 'graphql', now))
      return

    const staleTargets = this.collectStaleBranchTargets(now)
    if (staleTargets.length === 0)
      return

    for (const chunk of chunkItems(staleTargets, GRAPHQL_BATCH_SIZE))
      this.branchCheckQueue.enqueue(() => this.runBranchHeadChunk(chunk))
  }

  private async runBranchHeadChunk(chunk: BranchHeadTarget[]): Promise<void> {
    const fetchBranchHeads = this.host.gateway.fetchBranchHeads
    if (!fetchBranchHeads || isRateLimitBudgetCritical(this.host.gateway.getRateLimitSnapshot?.(), 'graphql', Date.now()))
      return

    let fetched: Map<string, BranchHeadInfo>
    try {
      fetched = await fetchBranchHeads(chunk)
    }
    catch (error) {
      if (isRateLimitError(error)) {
        this.branchCheckQueue.cancel()
        await this.host.onRateLimitError(error)
      }
      return
    }

    if (fetched.size === 0)
      return

    this.host.db.setBranchHeads(fetched.entries())
    const pinnedIds = this.host.db.getPinnedIds()
    const outdatedCi = this.computeOutdatedCi(pinnedIds)
    for (const item of this.fetchedById.values()) {
      if (!isCiActivityNotification(item) || this.host.syncRemovedIds.has(item.id))
        continue
      this.evaluateAndEnqueueItem(item, false, { outdatedCi })
    }
    if (this.dirtyNotifications)
      this.scheduleFlush()
  }

  ingest(rawItems: NotificationItem[], emitImmediately: boolean): void {
    const now = Date.now()
    const pinnedIds = this.host.db.getPinnedIds()
    const { freshItems, cacheKeys, replayedItems } = this.collectNewItems(rawItems, pinnedIds)
    const cachedEnrichments = cacheKeys.length > 0
      ? this.host.db.getEnrichments(cacheKeys)
      : new Map<string, ThreadEnrichment>()

    const pinsMap = this.host.db.getPinsMap()
    const readyForRules: Array<{ item: NotificationItem, skippedEnrichment: boolean }> = []
    const newIds = new Set<string>()
    let hasNewRelease = false
    let hasNewCi = false

    for (const rawItem of freshItems) {
      const { item, needsFetch } = hydrateItemEnrichment(rawItem, cachedEnrichments, pinsMap, now)
      this.fetchedById.set(item.id, item)
      newIds.add(item.id)
      if (item.subjectKind === 'release')
        hasNewRelease = true
      if (isCiActivityNotification(item))
        hasNewCi = true

      // Sync is strictly zero-GraphQL for thread enrichment: use fresh cache if available,
      // otherwise evaluate zero-API rules only and defer enrichment until opened/viewed.
      readyForRules.push({ item, skippedEnrichment: needsFetch })
    }

    if (replayedItems.length > 0)
      this.host.db.removeNotifications(replayedItems.map(item => item.id))

    if (emitImmediately) {
      this.dirtyNotifications = false
      const visible = this.buildVisibleItems()
      this.host.setInFlightItems(visible)
      this.host.emitNotifications(visible, true)
    }
    else if (replayedItems.length > 0) {
      this.dirtyNotifications = true
    }

    for (const item of replayedItems)
      this.enqueueDismissedReplay(item.id, item)

    this.dispatchIngestedItems(readyForRules, newIds, hasNewRelease, hasNewCi, pinnedIds)
  }

  private loadCachedEnrichments(items: NotificationItem[]): Map<string, ThreadEnrichment> {
    const cacheKeys: string[] = []
    for (const rawItem of items) {
      const key = getEnrichmentCacheKey(rawItem)
      if (key)
        cacheKeys.push(key)
    }
    return cacheKeys.length > 0
      ? this.host.db.getEnrichments(cacheKeys)
      : new Map<string, ThreadEnrichment>()
  }

  private enqueueUnconfirmedDismissedIds(
    dismissedIds: ReadonlyMap<string, { notificationId: string, apiConfirmed: boolean }>,
    replayedIds: ReadonlySet<string>,
    pinnedIds: ReadonlySet<string>,
  ): void {
    for (const record of dismissedIds.values()) {
      if (!record.apiConfirmed && !replayedIds.has(record.notificationId) && !pinnedIds.has(record.notificationId))
        this.enqueueDismissedReplay(record.notificationId)
    }
  }

  async autoDismissCached(): Promise<void> {
    const dismissedIds = this.host.db.getDismissedNotificationIds()
    const hasUnconfirmed = this.host.db.hasUnconfirmedDismissedNotificationIds()
    if (this.cachedItems.length === 0 && !hasUnconfirmed)
      return

    const now = Date.now()
    const pinnedIds = this.host.db.getPinnedIds()
    this.listFinished = true
    this.partialStopBoundaryMs = null

    const { ready, replayedIds, hasRelease, hasCi } = this.hydrateCachedCandidates(
      this.cachedItems,
      pinnedIds,
      dismissedIds,
      now,
    )

    this.enqueueUnconfirmedDismissedIds(dismissedIds, replayedIds, pinnedIds)
    if (this.dirtyNotifications)
      this.flush()

    const collectionMatches = this.computeCollectionMatches(hasRelease, hasCi, pinnedIds)
    for (const entry of ready)
      this.evaluateAndEnqueueItem(entry.item, entry.skippedEnrichment, collectionMatches)

    if (hasCi)
      this.enqueueOutdatedCiBranchChecks()

    if (this.hasPendingWork()) {
      this.host.emitStatus({ enriching: true })
      await this.drainAll()
    }
    this.flush()
  }

  private evaluateItem(
    item: NotificationItem,
    skippedEnrichment: boolean,
    now: number,
    collectionMatches?: CollectionRuleMatches,
  ): { match: RuleMatch | null, dryRun: boolean } {
    const pinnedIds = this.host.db.getPinnedIds()
    const current = this.host.applySingleLocalMutation(item, pinnedIds)
    const settings = this.host.db.getSettings()
    const customRules = this.host.db.getCustomRules()
    const evalTarget = skippedEnrichment
      ? { ...current, enrichment: undefined }
      : current
    let match = evaluateNotificationRules(evalTarget, settings, customRules, now)
    if (!match && current.subjectKind === 'release') {
      const releaseMatches = collectionMatches?.supersededReleases ?? this.computeSupersededReleases(pinnedIds)
      match = releaseMatches.get(current.id) ?? null
    }
    if (!match && isCiActivityNotification(current)) {
      const ciMatches = collectionMatches?.outdatedCi ?? this.computeOutdatedCi(pinnedIds)
      match = ciMatches.get(current.id) ?? null
    }
    return {
      match,
      dryRun: settings.dryRun,
    }
  }

  private applyNonDismissOutcome(
    item: NotificationItem,
    match: RuleMatch | null,
    dryRun: boolean,
  ): void {
    const nextDryRunMatch = dryRun
      ? (match ?? undefined)
      : undefined
    if (!ruleMatchesEqual(item.dryRunMatch, nextDryRunMatch)) {
      item.dryRunMatch = nextDryRunMatch
      this.dirtyNotifications = true
      this.scheduleFlush()
    }
  }

  private resolveAutoDismissMatch(id: string, match: RuleMatch | null, dryRun: boolean): RuleMatch | null {
    if (dryRun || !match)
      return match
    return this.host.isAutoDismissProtected(id)
      ? null
      : match
  }

  private evaluateAndEnqueueItem(
    item: NotificationItem,
    skippedEnrichment: boolean,
    collectionMatches?: CollectionRuleMatches,
  ): void {
    if (this.host.syncRemovedIds.has(item.id))
      return

    const { match: rawMatch, dryRun } = this.evaluateItem(item, skippedEnrichment, Date.now(), collectionMatches)
    const match = this.resolveAutoDismissMatch(item.id, rawMatch, dryRun)
    if (!match || dryRun) {
      this.applyNonDismissOutcome(item, match, dryRun)
      return
    }
    if (match.action === 'markRead' && !item.unread)
      return

    if (this.enqueuedDismissIds.has(item.id))
      return
    this.enqueuedDismissIds.add(item.id)
    this.dismissQueue.enqueue(() => this.runAutoDismiss(item.id, skippedEnrichment))
  }

  private async runAutoDismiss(itemId: string, skippedEnrichment: boolean): Promise<void> {
    try {
      await this.host.waitMutationTurn()
      if (this.dismissQueue.isCancelled)
        return

      const latest = this.fetchedById.get(itemId)
      if (!latest || this.host.syncRemovedIds.has(itemId))
        return

      const now = Date.now()
      const { match: rawMatch, dryRun } = this.evaluateItem(latest, skippedEnrichment, now)
      const match = this.resolveAutoDismissMatch(itemId, rawMatch, dryRun)
      if (!match || dryRun) {
        this.applyNonDismissOutcome(latest, match, dryRun)
        return
      }
      if (match.action === 'markRead' && !latest.unread)
        return

      let succeeded: boolean
      try {
        succeeded = await this.host.executeRuleAction(itemId, match.action)
      }
      catch (error) {
        if (isRateLimitError(error)) {
          this.dismissQueue.cancel()
          if (!this.dismissRateLimited) {
            this.dismissRateLimited = true
            await this.host.onRateLimitError(error)
          }
        }
        return
      }
      if (!succeeded)
        return

      if (this.host.syncRemovedIds.has(itemId))
        return

      const nowIso = new Date(now).toISOString()
      this.dismissedTotal++
      this.pendingDismissedEntries.push(createDismissedEntry(latest, match, now, nowIso))

      if (match.action === 'markRead') {
        this.host.syncReadAt.set(itemId, nowIso)
        latest.unread = false
        latest.lastReadAt = nowIso
        latest.dryRunMatch = undefined
        this.pendingReadItems.push({ ...latest })
      }
      else {
        this.host.syncRemovedIds.add(itemId)
        this.fetchedById.delete(itemId)
        this.pendingRemovedIds.push(itemId)
      }

      this.dirtyNotifications = true
      this.scheduleFlush()
    }
    finally {
      this.enqueuedDismissIds.delete(itemId)
    }
  }

  private scheduleFlush(): void {
    const elapsed = Date.now() - this.lastFlushAt
    if (!this.hasPendingWork() || elapsed >= SYNC_EMIT_THROTTLE_MS) {
      this.flush()
      return
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flush()
      }, Math.max(0, SYNC_EMIT_THROTTLE_MS - elapsed))
    }
  }

  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    const hasPending = this.dirtyNotifications
      || this.pendingRemovedIds.length > 0
      || this.pendingReadItems.length > 0
      || this.pendingDismissedEntries.length > 0
    if (!hasPending)
      return

    this.lastFlushAt = Date.now()

    if (this.pendingRemovedIds.length > 0) {
      const ids = this.pendingRemovedIds.splice(0)
      this.host.db.removeNotifications(ids)
    }
    if (this.pendingReadItems.length > 0) {
      const readItems = this.pendingReadItems.splice(0)
      const existingToUpdate = readItems.filter(item => this.host.db.hasNotification(item.id))
      if (existingToUpdate.length > 0)
        this.host.db.upsertNotifications(existingToUpdate)
    }
    if (this.pendingDismissedEntries.length > 0) {
      const entries = this.pendingDismissedEntries.splice(0)
      this.host.db.addDismissedEntries(entries)
      this.host.emitDismissed(this.host.db.getDismissedLog())
      this.host.emitStatus({ dismissedLastSync: this.dismissedTotal })
    }
    if (this.dirtyNotifications) {
      this.dirtyNotifications = false
      const visible = this.buildVisibleItems()
      this.host.setInFlightItems(visible)
      this.host.emitNotifications(visible, true)
    }
  }

  cancel(): void {
    this.enqueuedDismissIds.clear()
    this.branchCheckQueue.cancel()
    this.dismissQueue.cancel()
  }

  async drainAll(): Promise<void> {
    while (this.hasPendingWork()) {
      await this.branchCheckQueue.drain()
      await this.dismissQueue.drain()
    }
  }

  dispose(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
  }
}

export class SyncService {
  private gateway: GitHubGateway | null = null
  private pollTimer: ReturnType<typeof setTimeout> | null = null
  private refreshBatchTimer: ReturnType<typeof setTimeout> | null = null
  private syncing = false
  private syncHitRateLimit = false
  private pendingCachedAutoDismiss = false
  private lastSyncAtMs = 0
  private persistedRateLimitedUntil: number | null = null
  private inFlightItems: NotificationItem[] | null = null
  private syncItemsById: Map<string, NotificationItem> | null = null
  private syncRemovedIds = new Set<string>()
  private syncReadAt = new Map<string, string>()
  private syncRefreshedEnrichment = new Map<string, ThreadEnrichment>()
  private enrichingIds = new Set<string>()
  private refreshingIds = new Set<string>()
  private protectedNotificationIds = new Set<string>()
  private releasedProtectedNotificationIds = new Set<string>()
  private pendingRefreshIds = new Set<string>()
  private lastRefreshedAt = new Map<string, number>()
  private readonly mutationPacer: MutationPacer
  private readonly refreshBatchDebounceMs: number
  private status: SyncStatus = {
    syncing: false,
    enriching: false,
    progressPages: 0,
    progressCount: 0,
    dismissedLastSync: 0,
  }

  constructor(
    private readonly db: AppDatabase,
    private readonly events: SyncEvents,
    options: SyncServiceOptions = {},
  ) {
    this.mutationPacer = new MutationPacer(options.mutationPacingMs ?? DELETE_PACING_DELAY_MS)
    this.refreshBatchDebounceMs = options.refreshBatchDebounceMs ?? REFRESH_BATCH_DEBOUNCE_MS

    const lastSynced = this.db.getKv('last_synced_at')
    if (lastSynced) {
      this.status.lastSyncedAt = lastSynced
      const parsed = Date.parse(lastSynced)
      if (!Number.isNaN(parsed))
        this.lastSyncAtMs = parsed
    }

    const storedRateLimit = this.db.getKv(KV_RATE_LIMITED_UNTIL)
    if (storedRateLimit) {
      const parsed = Number(storedRateLimit)
      if (Number.isFinite(parsed) && parsed > Date.now()) {
        this.persistedRateLimitedUntil = parsed
        this.status.rateLimitResetAt = parsed
        this.status.error = 'Rate limited by GitHub'
      }
      else {
        this.db.deleteKv(KV_RATE_LIMITED_UNTIL)
      }
    }
  }

  setGateway(gateway: GitHubGateway | null): void {
    this.gateway = gateway
    this.stopPolling()
    if (gateway)
      this.scheduleNextPoll()
  }

  getStatus(): SyncStatus {
    return { ...this.status }
  }

  getNotifications(): NotificationItem[] {
    return this.inFlightItems
      ? [...this.inFlightItems]
      : this.db.getNotifications()
  }

  private getNotificationById(id: string): NotificationItem | null {
    if (this.inFlightItems !== null)
      return this.inFlightItems.find(item => item.id === id) ?? null
    return this.db.getNotification(id)
  }

  private getActiveRateLimitedUntil(now = Date.now()): number | null {
    const gatewayUntil = this.gateway?.getRateLimitSnapshot?.().rateLimitedUntil ?? 0
    const persisted = this.persistedRateLimitedUntil ?? 0
    const until = Math.max(gatewayUntil, persisted)
    if (until > now)
      return until
    if (this.persistedRateLimitedUntil !== null) {
      this.persistedRateLimitedUntil = null
      this.db.deleteKv(KV_RATE_LIMITED_UNTIL)
    }
    return null
  }

  private persistRateLimitedUntil(resetAtMs: number | null | undefined, now = Date.now()): number | null {
    if (typeof resetAtMs !== 'number' || !Number.isFinite(resetAtMs) || resetAtMs <= now)
      return this.getActiveRateLimitedUntil(now)
    const next = Math.max(this.persistedRateLimitedUntil ?? 0, Math.round(resetAtMs))
    this.persistedRateLimitedUntil = next
    this.db.setKv(KV_RATE_LIMITED_UNTIL, String(next))
    return next
  }

  private clearPersistedRateLimit(): void {
    if (this.persistedRateLimitedUntil !== null) {
      this.persistedRateLimitedUntil = null
      this.db.deleteKv(KV_RATE_LIMITED_UNTIL)
    }
  }

  private getMergedRateLimitSnapshot(now = Date.now()): RateLimitSnapshot | undefined {
    const base = this.gateway?.getRateLimitSnapshot?.()
    const until = this.getActiveRateLimitedUntil(now)
    if (!base && until === null)
      return undefined
    return {
      ...base,
      rateLimitedUntil: until ?? base?.rateLimitedUntil,
    }
  }

  private applySingleLocalMutation(item: NotificationItem, pinnedIds: ReadonlySet<string>): NotificationItem {
    const readAt = this.syncReadAt.get(item.id)
    const refreshed = this.syncRefreshedEnrichment.get(item.id)
    const pinMeta = pinnedIds.has(item.id)
      ? (this.db.getPinMeta(item.id) ?? { priority: 'none' as const, note: '' })
      : undefined
    return applyPinMeta({
      ...item,
      unread: readAt ? false : item.unread,
      lastReadAt: readAt ?? item.lastReadAt,
      enrichment: refreshed ?? item.enrichment,
      subjectUrl: refreshed?.canonicalUrl
        ? stripNotificationReferrer(refreshed.canonicalUrl)
        : item.subjectUrl,
    }, pinMeta)
  }

  private applyLocalSyncMutations(items: NotificationItem[]): NotificationItem[] {
    const pinnedIds = this.db.getPinnedIds()
    const next: NotificationItem[] = []
    for (const item of items) {
      if (this.syncRemovedIds.has(item.id))
        continue
      next.push(this.applySingleLocalMutation(item, pinnedIds))
    }
    return next
  }

  private emitStatus(patch: Partial<SyncStatus>): void {
    this.status = {
      ...this.status,
      ...patch,
    }
    this.events.onSyncStatus({ ...this.status })
  }

  private emitNotifications(items: NotificationItem[], alreadySorted = false): void {
    const sorted = alreadySorted
      ? items
      : sortNotificationsByDate(items)
    this.events.onNotifications(sorted)
    let unread = 0
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].unread)
        unread++
    }
    this.events.onUnreadCount(unread)
  }

  stopPolling(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
    if (this.refreshBatchTimer) {
      clearTimeout(this.refreshBatchTimer)
      this.refreshBatchTimer = null
    }
  }

  scheduleNextPoll(nextPollAtIso?: string): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
    if (!this.gateway)
      return

    const now = Date.now()
    const delay = computeNextPollDelayMs({
      now,
      nextPollAtIso,
      rateLimits: this.getMergedRateLimitSnapshot(now),
    })

    this.pollTimer = setTimeout(() => {
      void this.sync(false)
    }, delay)
  }

  private async buildErrorStatusPatch(
    gateway: GitHubGateway,
    error: unknown,
  ): Promise<Pick<SyncStatus, 'error' | 'rateLimitResetAt'>> {
    const message = error instanceof Error
      ? error.message
      : String(error)
    if (!isRateLimitError(error)) {
      return {
        error: message,
        rateLimitResetAt: null,
      }
    }
    const directResetAt = extractRateLimitResetAt(error)
    const resetAt = directResetAt ?? await gateway.resolveRateLimitResetAt?.(error).catch(() => undefined)
    const now = Date.now()
    const effectiveResetAt = resetAt
      ?? gateway.getRateLimitSnapshot?.().rateLimitedUntil
      ?? (now + DEFAULT_RATE_LIMIT_FALLBACK_MS)
    const persisted = this.persistRateLimitedUntil(effectiveResetAt, now)
    return {
      error: message,
      rateLimitResetAt: resetAt ?? persisted,
    }
  }

  private async handleRateLimitError(gateway: GitHubGateway, error: unknown): Promise<void> {
    if (this.syncing)
      this.syncHitRateLimit = true
    const errorPatch = await this.buildErrorStatusPatch(gateway, error)
    this.emitStatus(errorPatch)
    this.scheduleNextPoll()
  }

  private createPipeline(gateway: GitHubGateway, cachedItems: NotificationItem[]): SyncPipeline {
    return new SyncPipeline({
      db: this.db,
      gateway,
      syncRemovedIds: this.syncRemovedIds,
      syncReadAt: this.syncReadAt,
      applyLocalSyncMutations: items => this.applyLocalSyncMutations(items),
      applySingleLocalMutation: (item, pinnedIds) => this.applySingleLocalMutation(item, pinnedIds),
      waitMutationTurn: () => this.mutationPacer.waitTurn(),
      executeRuleAction: (id, action) => this.executeRuleAction(id, action),
      setInFlightItems: (items) => {
        this.inFlightItems = items
      },
      isAutoDismissProtected: id => this.protectedNotificationIds.has(id),
      emitNotifications: (items, alreadySorted) => this.emitNotifications(items, alreadySorted),
      emitDismissed: entries => this.events.onDismissed(entries),
      emitStatus: patch => this.emitStatus(patch),
      onRateLimitError: error => this.handleRateLimitError(gateway, error),
    }, cachedItems)
  }

  private shouldUseIncrementalStop(force: boolean, cachedItems: NotificationItem[], now: number): boolean {
    if (force || cachedItems.length === 0 || this.db.hasUnconfirmedDismissedNotificationIds())
      return false
    const lastFullSync = this.db.getKv(KV_LAST_FULL_SYNC_AT)
    if (!lastFullSync)
      return false
    const lastFullMs = Date.parse(lastFullSync)
    if (Number.isNaN(lastFullMs))
      return false
    return now - lastFullMs < FULL_RECONCILE_INTERVAL_MS
  }

  private buildIncrementalStopChecker(
    force: boolean,
    cachedItems: NotificationItem[],
    now: number,
  ): ((pageItems: NotificationItem[]) => boolean) | undefined {
    if (!this.shouldUseIncrementalStop(force, cachedItems, now))
      return undefined

    const cachedById = new Map(cachedItems.map(item => [item.id, item]))
    let watermarkMs = Number.NEGATIVE_INFINITY
    for (const item of cachedItems) {
      const ts = getUpdatedAtMs(item)
      if (!Number.isNaN(ts) && ts > watermarkMs)
        watermarkMs = ts
    }

    return pageItems => shouldStopIncrementalPagination(pageItems, cachedById, watermarkMs)
  }

  private async finalizeSyncPipeline(
    pipeline: SyncPipeline,
    partial: boolean,
    nextPollAt: string | undefined,
  ): Promise<void> {
    if (pipeline.hasPendingWork()) {
      const preDrain = pipeline.buildVisibleItems()
      this.inFlightItems = preDrain
      this.db.replaceNotifications(preDrain)
      this.emitNotifications(preDrain, true)
      this.emitStatus({ enriching: true })
      await pipeline.drainAll()
    }

    pipeline.flush()
    const finalKept = pipeline.buildVisibleItems()
    this.db.replaceNotifications(finalKept)
    this.inFlightItems = null

    const syncedAt = new Date().toISOString()
    this.lastSyncAtMs = Date.now()
    this.db.setKv('last_synced_at', syncedAt)
    if (!partial) {
      this.db.pruneDismissedNotificationIds(pipeline.getReturnedFromGitHubIds())
      this.db.setKv(KV_LAST_FULL_SYNC_AT, syncedAt)
    }
    if (!this.syncHitRateLimit)
      this.clearPersistedRateLimit()

    this.emitNotifications(finalKept, true)
    this.emitStatus({
      syncing: false,
      enriching: false,
      lastSyncedAt: syncedAt,
      nextPollAt,
      dismissedLastSync: pipeline.dismissedCount,
    })
  }

  async syncOnFocus(): Promise<void> {
    if (!this.gateway || this.syncing)
      return
    const now = Date.now()
    if (this.lastSyncAtMs > 0 && now - this.lastSyncAtMs < FOCUS_SYNC_MIN_INTERVAL_MS)
      return
    await this.sync(false)
  }

  private beginSyncSession(gateway: GitHubGateway, cachedItems: NotificationItem[]): SyncPipeline {
    this.syncing = true
    this.syncHitRateLimit = false
    this.syncRemovedIds.clear()
    this.syncReadAt.clear()
    this.syncRefreshedEnrichment.clear()
    this.inFlightItems = sortNotificationsByDate(cachedItems)
    const pipeline = this.createPipeline(gateway, cachedItems)
    this.syncItemsById = pipeline.fetchedById
    return pipeline
  }

  private endSyncSession(pipeline: SyncPipeline): { hitRateLimit: boolean, dismissedCount: number } {
    pipeline.dispose()
    const hitRateLimit = this.syncHitRateLimit
    const dismissedCount = pipeline.dismissedCount
    this.syncing = false
    this.syncItemsById = null
    this.inFlightItems = null
    this.syncRemovedIds.clear()
    this.syncReadAt.clear()
    this.syncRefreshedEnrichment.clear()
    return { hitRateLimit, dismissedCount }
  }

  private async finishCachedOnlySync(
    pipeline: SyncPipeline,
    notModified: boolean,
    nextPollAt: string | undefined,
  ): Promise<void> {
    if (notModified)
      this.lastSyncAtMs = Date.now()
    await pipeline.autoDismissCached()
    if (notModified && !this.syncHitRateLimit)
      this.clearPersistedRateLimit()
    this.inFlightItems = null
    this.emitStatus({
      syncing: false,
      enriching: false,
      nextPollAt,
      dismissedLastSync: pipeline.dismissedCount,
    })
  }

  async sync(force = false, options: SyncOptions = {}): Promise<void> {
    const gateway = this.gateway
    if (!gateway || this.syncing)
      return

    const now = Date.now()
    const rateLimitedUntil = this.getActiveRateLimitedUntil(now)
    if (rateLimitedUntil !== null) {
      this.emitStatus({
        syncing: false,
        enriching: false,
        error: this.status.error || 'Rate limited by GitHub',
        rateLimitResetAt: rateLimitedUntil,
      })
      this.scheduleNextPoll()
      return
    }

    const cachedItems = this.db.getNotifications()
    const hasPendingDismissedRetries = this.db.hasUnconfirmedDismissedNotificationIds()
    const shouldStopAfterPage = this.buildIncrementalStopChecker(force, cachedItems, now)
    const savedEtag = !force && !hasPendingDismissedRetries && cachedItems.length > 0
      ? (this.db.getKv(KV_NOTIFICATIONS_ETAG) ?? undefined)
      : undefined

    const pipeline = this.beginSyncSession(gateway, cachedItems)
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
    this.emitStatus({
      syncing: true,
      enriching: false,
      progressPages: 0,
      progressCount: 0,
      error: undefined,
      rateLimitResetAt: null,
      dismissedLastSync: 0,
    })

    let nextPollAt: string | undefined
    let receivedAnyPage = false

    try {
      const listResult = await gateway.listAllNotifications({
        force: force || Boolean(options.bypassThrottle),
        etag: savedEtag,
        shouldStopAfterPage,
        onPage: (itemsSoFar, page) => {
          receivedAnyPage = true
          this.emitStatus({
            progressPages: page,
            progressCount: itemsSoFar.length,
          })
          pipeline.ingest(itemsSoFar, true)
        },
      })

      nextPollAt = listResult.nextPollAt
      if (listResult.etag)
        this.db.setKv(KV_NOTIFICATIONS_ETAG, listResult.etag)

      if (listResult.throttled || listResult.notModified) {
        await this.finishCachedOnlySync(pipeline, Boolean(listResult.notModified), nextPollAt)
        return
      }

      pipeline.ingest(listResult.items, false)
      pipeline.markListFinished(Boolean(listResult.partial))
      pipeline.evaluatePreservedCachedItems()
      pipeline.enqueueOutdatedCiBranchChecks()
      await this.finalizeSyncPipeline(pipeline, Boolean(listResult.partial), nextPollAt)
    }
    catch (error) {
      pipeline.cancel()
      await pipeline.drainAll()
      pipeline.flush()
      if (receivedAnyPage && this.inFlightItems)
        this.db.replaceNotifications(this.applyLocalSyncMutations(this.inFlightItems))
      const errorPatch = await this.buildErrorStatusPatch(gateway, error)
      this.emitStatus({
        syncing: false,
        enriching: false,
        ...errorPatch,
      })
    }
    finally {
      const { hitRateLimit } = this.endSyncSession(pipeline)
      this.scheduleNextPoll(nextPollAt)
      this.flushPendingCachedAutoDismiss(hitRateLimit)
    }
  }

  private flushPendingCachedAutoDismiss(hitRateLimit: boolean): void {
    if (!this.pendingCachedAutoDismiss)
      return
    this.pendingCachedAutoDismiss = false
    if (!hitRateLimit && this.getActiveRateLimitedUntil(Date.now()) === null)
      void this.autoDismissCached()
  }

  async autoDismissCached(): Promise<void> {
    const gateway = this.gateway
    if (!gateway)
      return

    const settings = this.db.getSettings()
    if (!settings.autoDismissEnabled || settings.dryRun)
      return

    if (this.getActiveRateLimitedUntil(Date.now()) !== null)
      return

    if (this.syncing) {
      this.pendingCachedAutoDismiss = true
      return
    }

    const cachedItems = this.db.getNotifications()
    const hasUnconfirmed = this.db.hasUnconfirmedDismissedNotificationIds()
    if (cachedItems.length === 0 && !hasUnconfirmed)
      return

    const pipeline = this.beginSyncSession(gateway, cachedItems)

    try {
      await pipeline.autoDismissCached()
    }
    finally {
      const { hitRateLimit, dismissedCount } = this.endSyncSession(pipeline)
      if (this.status.enriching || dismissedCount > 0) {
        this.emitStatus({
          enriching: false,
          dismissedLastSync: dismissedCount,
        })
      }
      this.flushPendingCachedAutoDismiss(hitRateLimit)
    }
  }

  private async executeRuleAction(id: string, action: RuleAction): Promise<boolean> {
    if (!this.gateway)
      return false
    try {
      if (action === 'markDone') {
        await this.gateway.markDone(id)
      }
      else if (action === 'markRead') {
        await this.gateway.markRead(id)
      }
      else if (action === 'unsubscribe') {
        await this.gateway.unsubscribe(id)
        await this.gateway.markDone(id)
      }
      return true
    }
    catch (error) {
      if (isRateLimitError(error))
        throw error
      return error instanceof NotFoundError && (action === 'markDone' || action === 'unsubscribe')
    }
  }

  reEvaluateDryRunBadges(): void {
    const settings = this.db.getSettings()
    const customRules = this.db.getCustomRules()
    const now = Date.now()
    const evaluateCollection = (items: NotificationItem[]): NotificationItem[] => {
      if (!settings.dryRun || !settings.autoDismissEnabled)
        return items.map(item => ({ ...item, dryRunMatch: undefined }))
      const supersededReleases = evaluateSupersededReleases(items, settings)
      const branchKeys = settings.presets.outdatedCi && !settings.presets.ciActivity
        ? collectCiBranchKeys(items)
        : []
      const branchHeads = branchKeys.length > 0
        ? this.db.getBranchHeads(branchKeys)
        : undefined
      const outdatedCi = evaluateOutdatedCiRuns(items, settings, branchHeads)
      return items.map((item) => {
        const match = evaluateNotificationRules(item, settings, customRules, now)
          ?? supersededReleases.get(item.id)
          ?? outdatedCi.get(item.id)
          ?? null
        return { ...item, dryRunMatch: match ?? undefined }
      })
    }

    if (this.syncItemsById) {
      const evaluated = evaluateCollection(Array.from(this.syncItemsById.values()))
      for (const item of evaluated)
        this.syncItemsById.set(item.id, item)
    }
    const source = this.inFlightItems ?? this.db.getNotifications()
    const current = evaluateCollection(source)
    if (this.inFlightItems !== null)
      this.inFlightItems = current
    else
      this.db.replaceNotifications(current)
    this.emitNotifications(current)
  }

  async markRead(id: string): Promise<void> {
    const dbTarget = this.db.getNotification(id)
    const inFlightTarget = this.inFlightItems?.find(item => item.id === id) ?? null
    const knownTarget = inFlightTarget ?? dbTarget
    if (knownTarget && !knownTarget.unread)
      return

    const lastReadAt = new Date().toISOString()
    if (this.syncing)
      this.syncReadAt.set(id, lastReadAt)

    if (dbTarget && dbTarget.unread) {
      this.db.upsertNotification({
        ...dbTarget,
        unread: false,
        lastReadAt,
      })
    }

    if (this.inFlightItems !== null) {
      let changed = false
      this.inFlightItems = this.inFlightItems.map((item) => {
        if (item.id !== id || !item.unread)
          return item
        changed = true
        return { ...item, unread: false, lastReadAt }
      })
      if (changed)
        this.emitNotifications(this.inFlightItems)
    }
    else if (dbTarget && dbTarget.unread) {
      this.emitNotifications(this.db.getNotifications())
    }

    if (this.gateway)
      await this.gateway.markRead(id).catch(() => {})
  }

  private collectDismissRecords(ids: string[]): Array<{ id: string, updatedAt: string | null }> {
    const inFlightById = this.inFlightItems !== null
      ? new Map(this.inFlightItems.map(item => [item.id, item]))
      : null
    return ids.map((id) => {
      const item = inFlightById?.get(id) ?? this.db.getNotification(id)
      return {
        id,
        updatedAt: item?.updatedAt ?? null,
      }
    })
  }

  private async confirmDismissedIdsWithGateway(gateway: GitHubGateway, uniqueIds: string[]): Promise<BulkActionResult> {
    const confirmedIds = new Set<string>()
    await runPacedMutations({
      items: uniqueIds,
      concurrency: AUTO_DISMISS_CONCURRENCY,
      pacer: this.mutationPacer,
      worker: async (id) => {
        try {
          await gateway.markDone(id)
        }
        catch (error) {
          if (!(error instanceof NotFoundError))
            throw error
        }
        this.db.markDismissedNotificationIdConfirmed(id)
        confirmedIds.add(id)
      },
      onRateLimit: error => this.handleRateLimitError(gateway, error),
      abortOnAnyError: true,
    })
    return {
      confirmed: confirmedIds.size,
      failedIds: uniqueIds.filter(id => !confirmedIds.has(id)),
    }
  }

  async markDone(id: string): Promise<void> {
    await this.markManyDone([id])
  }

  async markManyDone(ids: string[]): Promise<BulkActionResult> {
    if (ids.length === 0)
      return { confirmed: 0, failedIds: [] }
    const uniqueIds = Array.from(new Set(ids))
    const idSet = new Set(uniqueIds)

    this.db.addDismissedNotificationIds(this.collectDismissRecords(uniqueIds))

    if (this.syncing) {
      for (const id of uniqueIds)
        this.syncRemovedIds.add(id)
    }
    this.db.removeNotifications(uniqueIds)
    this.db.removePins(uniqueIds)

    if (this.inFlightItems !== null) {
      this.inFlightItems = this.inFlightItems.filter(item => !idSet.has(item.id))
      this.emitNotifications(this.inFlightItems)
    }
    else {
      this.emitNotifications(this.db.getNotifications())
    }

    if (!this.gateway)
      return { confirmed: 0, failedIds: uniqueIds }

    return this.confirmDismissedIdsWithGateway(this.gateway, uniqueIds)
  }

  async unsubscribe(id: string): Promise<void> {
    if (this.syncing)
      this.syncRemovedIds.add(id)
    this.db.removeNotifications([id])
    this.db.removePins([id])

    if (this.inFlightItems !== null) {
      this.inFlightItems = this.inFlightItems.filter(item => item.id !== id)
      this.emitNotifications(this.inFlightItems)
    }
    else {
      this.emitNotifications(this.db.getNotifications())
    }

    if (this.gateway) {
      await this.gateway.unsubscribe(id).catch(() => {})
      await this.gateway.markDone(id).catch(() => {})
    }
  }

  private collectNotificationIdsForRepo(normalizedRepo: string): string[] {
    const ids = new Set<string>()
    const dbItems = this.db.getNotifications()
    const sources = this.inFlightItems !== null
      ? [this.inFlightItems, dbItems]
      : [dbItems]

    for (const list of sources) {
      for (const item of list) {
        if (item.repoFullName.toLowerCase() === normalizedRepo)
          ids.add(item.id)
      }
    }
    return Array.from(ids)
  }

  async unsubscribeRepo(repoFullName: string): Promise<void> {
    const normalized = repoFullName.trim().toLowerCase()
    if (!normalized)
      return

    if (this.gateway?.unsubscribeRepo) {
      try {
        await this.gateway.unsubscribeRepo(repoFullName)
      }
      catch (error) {
        if (isRateLimitError(error))
          await this.handleRateLimitError(this.gateway, error)
      }
    }

    const repoIds = this.collectNotificationIdsForRepo(normalized)
    if (repoIds.length > 0)
      await this.markManyDone(repoIds)
  }

  private applyPinMetaToState(id: string, meta: PinMeta | undefined): void {
    const dbTarget = this.db.getNotification(id)
    if (dbTarget)
      this.db.upsertNotification(applyPinMeta(dbTarget, meta))

    if (this.inFlightItems !== null) {
      this.inFlightItems = this.inFlightItems.map(item => (item.id === id
        ? applyPinMeta(item, meta)
        : item))
      this.emitNotifications(this.inFlightItems)
    }
    else {
      this.emitNotifications(this.db.getNotifications())
    }
  }

  togglePin(id: string): boolean {
    const pinnedIds = this.db.getPinnedIds()
    const nextPinned = !pinnedIds.has(id)
    this.db.setPinned(id, nextPinned)
    if (nextPinned)
      this.db.removeDismissedNotificationId(id)

    const nextMeta = nextPinned
      ? (this.db.getPinMeta(id) ?? { priority: 'none' as const, note: '' })
      : undefined
    this.applyPinMetaToState(id, nextMeta)
    return nextPinned
  }

  setPinMeta(id: string, patch: PinMetaPatch): PinMeta {
    const meta = this.db.setPinMeta(id, patch)
    this.db.removeDismissedNotificationId(id)
    this.applyPinMetaToState(id, meta)
    return meta
  }

  private persistUpdatedItems(updatedItems: NotificationItem[]): void {
    if (updatedItems.length === 0)
      return
    const byId = new Map<string, NotificationItem>()
    const toUpsert: NotificationItem[] = []
    for (const updated of updatedItems) {
      byId.set(updated.id, updated)
      if (this.syncItemsById?.has(updated.id))
        this.syncItemsById.set(updated.id, updated)
      if (this.db.hasNotification(updated.id))
        toUpsert.push(updated)
    }

    if (toUpsert.length > 0)
      this.db.upsertNotifications(toUpsert)

    if (this.inFlightItems !== null) {
      this.inFlightItems = this.inFlightItems.map(item => byId.get(item.id) ?? item)
      this.emitNotifications(this.inFlightItems)
    }
    else if (toUpsert.length > 0) {
      this.emitNotifications(this.db.getNotifications())
    }
  }

  private removeRefreshedItem(id: string): void {
    if (this.syncing)
      this.syncRemovedIds.add(id)
    this.syncItemsById?.delete(id)
    this.db.removeNotifications([id])

    if (this.inFlightItems !== null) {
      this.inFlightItems = this.inFlightItems.filter(item => item.id !== id)
      this.emitNotifications(this.inFlightItems)
    }
    else {
      this.emitNotifications(this.db.getNotifications())
    }
  }

  private async executeEnrichedRuleMatch(
    updatedItem: NotificationItem,
    match: RuleMatch,
    now: number,
  ): Promise<void> {
    if (this.syncing && this.syncRemovedIds.has(updatedItem.id))
      return
    if (this.protectedNotificationIds.has(updatedItem.id))
      return

    const succeeded = await this.executeRuleAction(updatedItem.id, match.action)
    if (!succeeded)
      return

    if ((this.syncing && this.syncRemovedIds.has(updatedItem.id)) || !this.getNotificationById(updatedItem.id))
      return

    const nowIso = new Date(now).toISOString()
    this.db.addDismissedEntries([
      createDismissedEntry(updatedItem, match, now, nowIso),
    ])
    this.events.onDismissed(this.db.getDismissedLog())

    if (match.action === 'markRead') {
      if (this.syncing)
        this.syncReadAt.set(updatedItem.id, nowIso)
      this.persistUpdatedItems([
        {
          ...updatedItem,
          unread: false,
          lastReadAt: nowIso,
          dryRunMatch: undefined,
        },
      ])
      return
    }

    this.removeRefreshedItem(updatedItem.id)
  }

  private resolveEnrichedUpdate(
    target: NotificationItem,
    fresh: ThreadEnrichment,
    pinnedIds: ReadonlySet<string>,
  ): NotificationItem | null {
    if (this.syncing)
      this.syncRefreshedEnrichment.set(target.id, fresh)
    if (this.syncing && this.syncRemovedIds.has(target.id))
      return null

    const latest = this.getNotificationById(target.id)
    if (!latest)
      return null

    const pinMeta = pinnedIds.has(target.id)
      ? (this.db.getPinMeta(target.id) ?? { priority: 'none' as const, note: '' })
      : undefined
    return applyPinMeta({
      ...latest,
      enrichment: fresh,
      subjectUrl: fresh.canonicalUrl
        ? stripNotificationReferrer(fresh.canonicalUrl)
        : latest.subjectUrl,
    }, pinMeta)
  }

  private suppressProtectedMatch(id: string, match: RuleMatch | null, dryRun: boolean): RuleMatch | null {
    if (dryRun || !match)
      return match
    return this.protectedNotificationIds.has(id)
      ? null
      : match
  }

  private async applyEnrichedResults(
    gateway: GitHubGateway,
    targets: NotificationItem[],
    fetched: Map<string, ThreadEnrichment>,
  ): Promise<void> {
    if (fetched.size === 0)
      return

    const cachedMap = this.db.getEnrichments(Array.from(fetched.keys()))
    const mergedFetched = new Map<string, ThreadEnrichment>()
    for (const [key, fresh] of fetched.entries())
      mergedFetched.set(key, mergeThreadEnrichment(cachedMap.get(key), fresh))

    this.db.setEnrichments(mergedFetched.entries())

    const settings = this.db.getSettings()
    const customRules = this.db.getCustomRules()
    const pinnedIds = this.db.getPinnedIds()
    const now = Date.now()
    const toPersist: NotificationItem[] = []
    const toDismiss: Array<{ item: NotificationItem, match: RuleMatch }> = []

    for (const target of targets) {
      const cacheKey = getEnrichmentCacheKey(target)
      const fresh = cacheKey
        ? mergedFetched.get(cacheKey)
        : undefined
      if (!fresh)
        continue

      const updatedItem = this.resolveEnrichedUpdate(target, fresh, pinnedIds)
      if (!updatedItem)
        continue

      const rawMatch = evaluateNotificationRules(updatedItem, settings, customRules, now)
      const match = this.suppressProtectedMatch(updatedItem.id, rawMatch, settings.dryRun)
      if (!match || (match.action === 'markRead' && !updatedItem.unread)) {
        toPersist.push({ ...updatedItem, dryRunMatch: undefined })
      }
      else if (settings.dryRun) {
        toPersist.push({ ...updatedItem, dryRunMatch: match })
      }
      else {
        toPersist.push({ ...updatedItem, dryRunMatch: undefined })
        toDismiss.push({ item: updatedItem, match })
      }
    }

    this.persistUpdatedItems(toPersist)

    if (toDismiss.length > 0) {
      await runPacedMutations({
        items: toDismiss,
        concurrency: AUTO_DISMISS_CONCURRENCY,
        pacer: this.mutationPacer,
        worker: ({ item, match }) => this.executeEnrichedRuleMatch(item, match, now),
        onRateLimit: error => this.handleRateLimitError(gateway, error),
      })
    }
  }

  private canRunEnrichmentResource(resource: 'core' | 'graphql', now: number): boolean {
    if (!this.gateway || this.getActiveRateLimitedUntil(now) !== null)
      return false
    return !isRateLimitBudgetCritical(this.getMergedRateLimitSnapshot(now), resource, now)
  }

  private async fetchEnrichmentChunks(
    gateway: GitHubGateway,
    uniqueForFetch: NotificationItem[],
  ): Promise<Map<string, ThreadEnrichment>> {
    const enrichOptions = rowDisplayToEnrichOptions(this.db.getSettings().rowDisplay)
    const fetched = new Map<string, ThreadEnrichment>()

    for (const chunk of chunkItems(uniqueForFetch, GRAPHQL_BATCH_SIZE)) {
      const now = Date.now()
      const gqlOk = this.canRunEnrichmentResource('graphql', now)
      const coreOk = this.canRunEnrichmentResource('core', now)
      const eligible = chunk.filter(item => (isApprovalEnrichmentItem(item)
        ? coreOk
        : gqlOk))
      if (eligible.length === 0)
        continue
      try {
        const batch = await gateway.enrichThreads(eligible, enrichOptions)
        for (const [key, value] of batch.entries())
          fetched.set(key, value)
      }
      catch (error) {
        if (isRateLimitError(error)) {
          await this.handleRateLimitError(gateway, error)
          break
        }
      }
    }

    return fetched
  }

  private isIdEligibleForLazyEnrich(id: string): boolean {
    if (!id || this.enrichingIds.has(id) || this.refreshingIds.has(id))
      return false
    return !(this.syncing && this.syncRemovedIds.has(id))
  }

  private splitLazyCandidatesByCache(
    candidates: Array<{ item: NotificationItem, cacheKey: string }>,
    readyForRuleEval: NotificationItem[],
    enrichOptions: EnrichThreadsOptions,
    now: number,
  ): { allAffected: NotificationItem[], uniqueForFetch: NotificationItem[] } {
    const cachedMap = this.db.getEnrichments(candidates.map(c => c.cacheKey))
    const allAffected: NotificationItem[] = []
    const uniqueForFetch: NotificationItem[] = []
    const seenKeys = new Set<string>()

    for (const { item, cacheKey } of candidates) {
      const cached = cachedMap.get(cacheKey)
      if (isEnrichmentCacheFresh(cached, item.updatedAt, now, item.subjectKind, enrichOptions)) {
        readyForRuleEval.push({
          ...item,
          enrichment: cached ?? item.enrichment,
          subjectUrl: cached?.canonicalUrl
            ? stripNotificationReferrer(cached.canonicalUrl)
            : item.subjectUrl,
        })
        continue
      }
      allAffected.push(item)
      if (!seenKeys.has(cacheKey)) {
        seenKeys.add(cacheKey)
        uniqueForFetch.push(item)
      }
    }

    return { allAffected, uniqueForFetch }
  }

  private collectLazyEnrichmentTargets(ids: string[], now: number): {
    allAffected: NotificationItem[]
    uniqueForFetch: NotificationItem[]
    readyForRuleEval: NotificationItem[]
  } {
    const settings = this.db.getSettings()
    const enrichOptions = rowDisplayToEnrichOptions(settings.rowDisplay)
    const seenIds = new Set<string>()
    const candidates: Array<{ item: NotificationItem, cacheKey: string }> = []
    const readyForRuleEval: NotificationItem[] = []

    for (const id of ids) {
      if (seenIds.has(id) || !this.isIdEligibleForLazyEnrich(id))
        continue
      seenIds.add(id)
      const item = this.getNotificationById(id)
      if (!item)
        continue
      const cacheKey = getEnrichmentCacheKey(item)
      if (cacheKey && !shouldSkipApprovalFetch(item, settings, now))
        candidates.push({ item, cacheKey })
      else
        readyForRuleEval.push(item)
    }

    if (candidates.length === 0)
      return { allAffected: [], uniqueForFetch: [], readyForRuleEval }

    const { allAffected, uniqueForFetch } = this.splitLazyCandidatesByCache(candidates, readyForRuleEval, enrichOptions, now)
    return { allAffected, uniqueForFetch, readyForRuleEval }
  }

  private computeLazyCollectionMatches(
    targets: NotificationItem[],
    settings: AppSettings,
  ): CollectionRuleMatches {
    const hasRelease = targets.some(item => item.subjectKind === 'release')
    const hasCi = targets.some(item => isCiActivityNotification(item))
    if (!hasRelease && !hasCi)
      return {}

    const allCurrent = this.getNotifications()
    const supersededReleases = hasRelease && settings.presets.olderReleases
      ? evaluateSupersededReleases(allCurrent, settings)
      : undefined
    let outdatedCi: Map<string, RuleMatch> | undefined
    if (hasCi && settings.presets.outdatedCi && !settings.presets.ciActivity) {
      const branchKeys = collectCiBranchKeys(allCurrent)
      const branchHeads = branchKeys.length > 0
        ? this.db.getBranchHeads(branchKeys)
        : undefined
      outdatedCi = evaluateOutdatedCiRuns(allCurrent, settings, branchHeads)
    }
    return { supersededReleases, outdatedCi }
  }

  private collectCachedLazyOutcome(
    target: NotificationItem,
    ctx: {
      settings: AppSettings
      customRules: CustomRule[]
      pinnedIds: ReadonlySet<string>
      collectionMatches: CollectionRuleMatches
      now: number
    },
    toPersist: NotificationItem[],
    toDismiss: Array<{ item: NotificationItem, match: RuleMatch }>,
  ): void {
    if (this.syncing && this.syncRemovedIds.has(target.id))
      return
    const latest = this.getNotificationById(target.id)
    if (!latest)
      return

    const pinMeta = ctx.pinnedIds.has(target.id)
      ? (this.db.getPinMeta(target.id) ?? { priority: 'none' as const, note: '' })
      : undefined
    const current: NotificationItem = applyPinMeta({
      ...latest,
      enrichment: target.enrichment ?? latest.enrichment,
      subjectUrl: target.subjectUrl,
    }, pinMeta)
    const enrichmentHydrated = Boolean(
      current.enrichment
      && (!latest.enrichment || current.enrichment.fetchedAt !== latest.enrichment.fetchedAt),
    )
    const rawMatch = evaluateNotificationRules(current, ctx.settings, ctx.customRules, ctx.now)
      ?? ctx.collectionMatches.supersededReleases?.get(current.id)
      ?? ctx.collectionMatches.outdatedCi?.get(current.id)
      ?? null
    const ruleMatch = this.suppressProtectedMatch(current.id, rawMatch, ctx.settings.dryRun)
    const match = ruleMatch && !(ruleMatch.action === 'markRead' && !current.unread)
      ? ruleMatch
      : null

    const nextDryRunMatch = match && ctx.settings.dryRun
      ? match
      : undefined
    if (enrichmentHydrated || !ruleMatchesEqual(current.dryRunMatch, nextDryRunMatch))
      toPersist.push({ ...current, dryRunMatch: nextDryRunMatch })
    if (match && !ctx.settings.dryRun)
      toDismiss.push({ item: current, match })
  }

  private async evaluateCachedLazyTargets(
    gateway: GitHubGateway,
    targets: NotificationItem[],
    now: number,
  ): Promise<void> {
    if (targets.length === 0)
      return

    const settings = this.db.getSettings()
    if (!settings.autoDismissEnabled)
      return

    const ctx = {
      settings,
      customRules: this.db.getCustomRules(),
      pinnedIds: this.db.getPinnedIds(),
      collectionMatches: this.computeLazyCollectionMatches(targets, settings),
      now,
    }
    const toPersist: NotificationItem[] = []
    const toDismiss: Array<{ item: NotificationItem, match: RuleMatch }> = []

    for (const target of targets)
      this.collectCachedLazyOutcome(target, ctx, toPersist, toDismiss)

    if (toPersist.length > 0)
      this.persistUpdatedItems(toPersist)

    if (toDismiss.length > 0) {
      await runPacedMutations({
        items: toDismiss,
        concurrency: AUTO_DISMISS_CONCURRENCY,
        pacer: this.mutationPacer,
        worker: ({ item, match }) => this.executeEnrichedRuleMatch(item, match, now),
        onRateLimit: error => this.handleRateLimitError(gateway, error),
      })
    }
  }

  setProtectedNotificationIds(ids: string[]): void {
    const next = new Set(ids.filter(id => typeof id === 'string' && id.length > 0))
    const released: string[] = []
    for (const id of this.protectedNotificationIds) {
      if (!next.has(id))
        released.push(id)
    }
    for (const id of next)
      this.releasedProtectedNotificationIds.delete(id)
    this.protectedNotificationIds = next
    for (const id of released)
      this.releasedProtectedNotificationIds.add(id)
    if (released.length > 0 || this.releasedProtectedNotificationIds.size > 0)
      this.flushReleasedProtectedNotificationIds()
  }

  private flushReleasedProtectedNotificationIds(): void {
    const ready: string[] = []
    for (const id of this.releasedProtectedNotificationIds) {
      if (this.protectedNotificationIds.has(id)) {
        this.releasedProtectedNotificationIds.delete(id)
        continue
      }
      if (this.enrichingIds.has(id) || this.refreshingIds.has(id))
        continue
      ready.push(id)
      this.releasedProtectedNotificationIds.delete(id)
    }
    if (ready.length > 0)
      void this.processReleasedProtectedNotificationIds(ready).catch(() => {})
  }

  private async processReleasedProtectedNotificationIds(ids: string[]): Promise<void> {
    const gateway = this.gateway
    if (!gateway || ids.length === 0 || this.getActiveRateLimitedUntil(Date.now()) !== null)
      return
    const settings = this.db.getSettings()
    if (!settings.autoDismissEnabled)
      return

    const now = Date.now()
    const enrichOptions = rowDisplayToEnrichOptions(settings.rowDisplay)
    const readyForRuleEval: NotificationItem[] = []
    const candidates: Array<{ item: NotificationItem, cacheKey: string }> = []
    const seenIds = new Set<string>()

    for (const id of ids) {
      if (seenIds.has(id) || this.protectedNotificationIds.has(id))
        continue
      seenIds.add(id)
      const item = this.getNotificationById(id)
      if (!item)
        continue
      const cacheKey = getEnrichmentCacheKey(item)
      if (cacheKey && !shouldSkipApprovalFetch(item, settings, now))
        candidates.push({ item, cacheKey })
      else
        readyForRuleEval.push(item)
    }

    if (candidates.length > 0) {
      this.splitLazyCandidatesByCache(candidates, readyForRuleEval, enrichOptions, now)
    }

    if (readyForRuleEval.length > 0)
      await this.evaluateCachedLazyTargets(gateway, readyForRuleEval, now)
  }

  async enrichItems(ids: string[]): Promise<void> {
    const gateway = this.gateway
    const now = Date.now()
    if (!gateway || ids.length === 0 || this.getActiveRateLimitedUntil(now) !== null)
      return

    const { allAffected, uniqueForFetch, readyForRuleEval } = this.collectLazyEnrichmentTargets(ids, now)
    if (uniqueForFetch.length === 0 && readyForRuleEval.length === 0)
      return

    const trackedIds = [
      ...allAffected.map(item => item.id),
      ...readyForRuleEval.map(item => item.id),
    ]
    for (const id of trackedIds)
      this.enrichingIds.add(id)

    try {
      if (readyForRuleEval.length > 0)
        await this.evaluateCachedLazyTargets(gateway, readyForRuleEval, now)

      if (uniqueForFetch.length > 0 && this.getActiveRateLimitedUntil(Date.now()) === null) {
        const fetched = await this.fetchEnrichmentChunks(gateway, uniqueForFetch)
        if (fetched.size > 0)
          await this.applyEnrichedResults(gateway, allAffected, fetched)
      }
    }
    finally {
      for (const id of trackedIds)
        this.enrichingIds.delete(id)
      this.flushReleasedProtectedNotificationIds()
    }
  }

  private isTargetRefreshBlocked(target: NotificationItem, cacheKey: string, now: number): boolean {
    const isApproval = isApprovalEnrichmentItem(target)
    const resource = isApproval
      ? 'core'
      : 'graphql'
    if (!this.canRunEnrichmentResource(resource, now))
      return true

    const cached = this.db.getEnrichment(cacheKey)
    if (target.enrichment?.state === 'merged' || cached?.state === 'merged')
      return true

    if (!isApproval)
      return false
    if (target.enrichment?.approvalStatus === 'resolved' || cached?.approvalStatus === 'resolved')
      return true
    return shouldSkipApprovalFetch(target, this.db.getSettings(), now)
  }

  private resolveRefreshTarget(id: string, now: number): { target: NotificationItem, cacheKey: string } | null {
    if (!this.gateway || this.refreshingIds.has(id) || this.enrichingIds.has(id))
      return null
    if (this.syncing && this.syncRemovedIds.has(id))
      return null

    const lastRefreshed = this.lastRefreshedAt.get(id)
    if (lastRefreshed !== undefined && now - lastRefreshed < ITEM_REFRESH_COOLDOWN_MS)
      return null

    const target = this.getNotificationById(id)
    if (!target)
      return null

    const cacheKey = getEnrichmentCacheKey(target)
    if (!cacheKey || this.isTargetRefreshBlocked(target, cacheKey, now))
      return null

    return { target, cacheKey }
  }

  queueRefreshItem(id: string): void {
    if (!id || !this.gateway)
      return
    this.pendingRefreshIds.add(id)
    if (this.pendingRefreshIds.size >= REFRESH_BATCH_MAX_SIZE || this.refreshBatchDebounceMs <= 0) {
      void this.flushPendingRefreshes()
      return
    }
    if (this.refreshBatchTimer)
      clearTimeout(this.refreshBatchTimer)
    this.refreshBatchTimer = setTimeout(() => {
      void this.flushPendingRefreshes()
    }, this.refreshBatchDebounceMs)
  }

  async flushPendingRefreshes(): Promise<void> {
    if (this.refreshBatchTimer) {
      clearTimeout(this.refreshBatchTimer)
      this.refreshBatchTimer = null
    }
    if (this.pendingRefreshIds.size === 0)
      return
    const ids = Array.from(this.pendingRefreshIds)
    this.pendingRefreshIds.clear()
    await this.refreshItems(ids)
  }

  private collectRefreshTargets(ids: string[], now: number): {
    resolvedTargets: NotificationItem[]
    uniqueForFetch: NotificationItem[]
  } {
    const resolvedTargets: NotificationItem[] = []
    const uniqueForFetch: NotificationItem[] = []
    const seenIds = new Set<string>()
    const seenKeys = new Set<string>()

    for (const id of ids) {
      if (seenIds.has(id))
        continue
      seenIds.add(id)
      const resolved = this.resolveRefreshTarget(id, now)
      if (!resolved)
        continue
      resolvedTargets.push(resolved.target)
      if (!seenKeys.has(resolved.cacheKey)) {
        seenKeys.add(resolved.cacheKey)
        uniqueForFetch.push(resolved.target)
      }
    }

    return { resolvedTargets, uniqueForFetch }
  }

  async refreshItems(ids: string[]): Promise<void> {
    const gateway = this.gateway
    const now = Date.now()
    if (!gateway || ids.length === 0 || this.getActiveRateLimitedUntil(now) !== null)
      return

    const { resolvedTargets, uniqueForFetch } = this.collectRefreshTargets(ids, now)
    if (resolvedTargets.length === 0)
      return

    const targetIds = resolvedTargets.map(item => item.id)
    for (const id of targetIds) {
      this.refreshingIds.add(id)
      this.lastRefreshedAt.set(id, now)
    }

    try {
      const fetched = await this.fetchEnrichmentChunks(gateway, uniqueForFetch)
      if (fetched.size > 0)
        await this.applyEnrichedResults(gateway, resolvedTargets, fetched)
    }
    finally {
      for (const id of targetIds)
        this.refreshingIds.delete(id)
      this.flushReleasedProtectedNotificationIds()
    }
  }

  async refreshItem(id: string): Promise<void> {
    await this.refreshItems([id])
  }
}
