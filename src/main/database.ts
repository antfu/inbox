// @env node
import type { StatementSync } from 'node:sqlite'
import type {
  AppSettings,
  BranchHeadInfo,
  CustomRule,
  DismissedEntry,
  NotificationItem,
  OpenNotificationsIn,
  PinMeta,
  PinMetaPatch,
  ThreadEnrichment,
  ThreadSummary,
  WindowLayoutState,
} from '../shared/types'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_SETTINGS } from '../shared/constants'
import { normalizeAppLanguage } from '../shared/i18n'
import { applyPinMeta, normalizePinNote, normalizePinPriority } from '../shared/pin'
import { mergeRefinedGitHubUserscriptSettings } from '../shared/refined-github-userscript'
import { mergeRowDisplaySettings } from '../shared/row-display'

const MAX_DISMISSED_LOG = 500

const DEFAULT_LAYOUT: WindowLayoutState = {
  width: 1440,
  height: 900,
  sidebarWidth: 360,
}

interface DismissedNotificationRecord {
  notificationId: string
  updatedAt: string | null
  dismissedAt: string
  apiConfirmed: boolean
}

function normalizeOpenNotificationsIn(value: unknown): OpenNotificationsIn {
  return value === 'system'
    ? 'system'
    : 'built-in'
}

function normalizeFallbackBrowser(value: unknown): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  return trimmed.length > 0
    ? trimmed
    : null
}

export function applySettingsPatch(
  current: AppSettings,
  partial: Partial<AppSettings>,
): AppSettings {
  const nextRowDisplay = partial.rowDisplay !== undefined || partial.showReactions !== undefined
    ? mergeRowDisplaySettings({
        ...current.rowDisplay,
        ...(partial.showReactions !== undefined
          ? { reactions: partial.showReactions }
          : undefined),
        ...partial.rowDisplay,
      })
    : current.rowDisplay
  return {
    ...current,
    ...partial,
    language: partial.language !== undefined
      ? normalizeAppLanguage(partial.language)
      : current.language,
    openNotificationsIn: partial.openNotificationsIn !== undefined
      ? normalizeOpenNotificationsIn(partial.openNotificationsIn)
      : current.openNotificationsIn,
    fallbackBrowser: partial.fallbackBrowser !== undefined
      ? normalizeFallbackBrowser(partial.fallbackBrowser)
      : current.fallbackBrowser,
    showReactions: nextRowDisplay.reactions,
    rowDisplay: nextRowDisplay,
    presets: partial.presets
      ? {
          ...current.presets,
          ...partial.presets,
          dependencyBotLogins: partial.presets.dependencyBotLogins
            ? [...partial.presets.dependencyBotLogins]
            : [...current.presets.dependencyBotLogins],
        }
      : current.presets,
    refinedGitHubUserscript: partial.refinedGitHubUserscript
      ? mergeRefinedGitHubUserscriptSettings({
          ...current.refinedGitHubUserscript,
          ...partial.refinedGitHubUserscript,
        })
      : current.refinedGitHubUserscript,
  }
}

function cloneSettings(settings: AppSettings): AppSettings {
  return {
    ...settings,
    rowDisplay: {
      ...settings.rowDisplay,
    },
    presets: {
      ...settings.presets,
      dependencyBotLogins: [...settings.presets.dependencyBotLogins],
    },
    refinedGitHubUserscript: {
      ...settings.refinedGitHubUserscript,
    },
  }
}

export class AppDatabase {
  private readonly db: DatabaseSync
  private readonly stmtGetKv: StatementSync
  private readonly stmtSetKv: StatementSync
  private readonly stmtDeleteKv: StatementSync
  private readonly stmtGetPins: StatementSync
  private readonly stmtInsertPin: StatementSync
  private readonly stmtUpsertPinMeta: StatementSync
  private readonly stmtDeletePin: StatementSync
  private readonly stmtGetNotifications: StatementSync
  private readonly stmtGetNotificationById: StatementSync
  private readonly stmtHasNotification: StatementSync
  private readonly stmtUpsertNotification: StatementSync
  private readonly stmtDeleteNotification: StatementSync
  private readonly stmtGetEnrichment: StatementSync
  private readonly stmtSetEnrichment: StatementSync
  private readonly stmtGetThreadSummary: StatementSync
  private readonly stmtSetThreadSummary: StatementSync
  private readonly stmtGetBranchHead: StatementSync
  private readonly stmtSetBranchHead: StatementSync
  private readonly stmtGetDismissedLog: StatementSync
  private readonly stmtHasDismissedLog: StatementSync
  private readonly stmtInsertDismissed: StatementSync
  private readonly stmtPruneDismissed: StatementSync
  private readonly stmtGetDismissedNotificationIds: StatementSync
  private readonly stmtUpsertDismissedNotificationId: StatementSync
  private readonly stmtConfirmDismissedNotificationId: StatementSync
  private readonly stmtDeleteDismissedNotificationId: StatementSync

  private cachedSettings: AppSettings | null = null
  private cachedCustomRules: CustomRule[] | null = null
  private cachedPins: Map<string, PinMeta> | null = null
  private cachedDismissedNotificationIds: Map<string, DismissedNotificationRecord> | null = null

  constructor(filename: string) {
    this.db = new DatabaseSync(filename)
    if (filename !== ':memory:') {
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -8000;
      `)
    }
    this.initSchema()

    this.stmtGetKv = this.db.prepare('SELECT value FROM kv WHERE key = ?')
    this.stmtSetKv = this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    this.stmtDeleteKv = this.db.prepare('DELETE FROM kv WHERE key = ?')
    this.stmtGetPins = this.db.prepare('SELECT notification_id, priority, note FROM pins')
    this.stmtInsertPin = this.db.prepare('INSERT INTO pins (notification_id, pinned_at, priority, note) VALUES (?, ?, ?, ?) ON CONFLICT(notification_id) DO NOTHING')
    this.stmtUpsertPinMeta = this.db.prepare('INSERT INTO pins (notification_id, pinned_at, priority, note) VALUES (?, ?, ?, ?) ON CONFLICT(notification_id) DO UPDATE SET priority = excluded.priority, note = excluded.note')
    this.stmtDeletePin = this.db.prepare('DELETE FROM pins WHERE notification_id = ?')
    this.stmtGetNotifications = this.db.prepare('SELECT payload FROM notifications ORDER BY updated_at DESC')
    this.stmtGetNotificationById = this.db.prepare('SELECT payload FROM notifications WHERE id = ?')
    this.stmtHasNotification = this.db.prepare('SELECT 1 AS found FROM notifications WHERE id = ?')
    this.stmtUpsertNotification = this.db.prepare('INSERT INTO notifications (id, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at')
    this.stmtDeleteNotification = this.db.prepare('DELETE FROM notifications WHERE id = ?')
    this.stmtGetEnrichment = this.db.prepare('SELECT payload FROM thread_enrichment WHERE cache_key = ?')
    this.stmtSetEnrichment = this.db.prepare('INSERT INTO thread_enrichment (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at')
    this.stmtGetThreadSummary = this.db.prepare('SELECT payload FROM thread_summary WHERE cache_key = ?')
    this.stmtSetThreadSummary = this.db.prepare('INSERT INTO thread_summary (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at')
    this.stmtGetBranchHead = this.db.prepare('SELECT payload FROM branch_heads WHERE cache_key = ?')
    this.stmtSetBranchHead = this.db.prepare('INSERT INTO branch_heads (cache_key, payload, fetched_at) VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at')
    this.stmtGetDismissedLog = this.db.prepare('SELECT payload FROM dismissed_log ORDER BY dismissed_at DESC LIMIT ?')
    this.stmtHasDismissedLog = this.db.prepare('SELECT 1 AS found FROM dismissed_log WHERE notification_id = ? LIMIT 1')
    this.stmtInsertDismissed = this.db.prepare('INSERT INTO dismissed_log (id, notification_id, payload, dismissed_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, dismissed_at = excluded.dismissed_at')
    this.stmtPruneDismissed = this.db.prepare(`
      DELETE FROM dismissed_log
      WHERE id NOT IN (
        SELECT id FROM dismissed_log ORDER BY dismissed_at DESC LIMIT ?
      )
    `)
    this.stmtGetDismissedNotificationIds = this.db.prepare('SELECT notification_id, updated_at, dismissed_at, api_confirmed FROM dismissed_notification_ids')
    this.stmtUpsertDismissedNotificationId = this.db.prepare(`
      INSERT INTO dismissed_notification_ids (notification_id, updated_at, dismissed_at, api_confirmed)
      VALUES (?, ?, ?, 0)
      ON CONFLICT(notification_id) DO UPDATE SET
        updated_at = COALESCE(excluded.updated_at, dismissed_notification_ids.updated_at),
        dismissed_at = excluded.dismissed_at,
        api_confirmed = 0
    `)
    this.stmtConfirmDismissedNotificationId = this.db.prepare('UPDATE dismissed_notification_ids SET api_confirmed = 1 WHERE notification_id = ?')
    this.stmtDeleteDismissedNotificationId = this.db.prepare('DELETE FROM dismissed_notification_ids WHERE notification_id = ?')
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_notifications_updated_at ON notifications (updated_at DESC);

      CREATE TABLE IF NOT EXISTS thread_enrichment (
        cache_key TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS thread_summary (
        cache_key TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS branch_heads (
        cache_key TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pins (
        notification_id TEXT PRIMARY KEY,
        pinned_at TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'none',
        note TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS dismissed_log (
        id TEXT PRIMARY KEY,
        notification_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        dismissed_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_dismissed_at ON dismissed_log (dismissed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_dismissed_log_notification_id ON dismissed_log (notification_id);

      CREATE TABLE IF NOT EXISTS dismissed_notification_ids (
        notification_id TEXT PRIMARY KEY,
        updated_at TEXT,
        dismissed_at TEXT NOT NULL,
        api_confirmed INTEGER NOT NULL DEFAULT 0
      );
    `)
    this.migratePinsSchema()
  }

  private migratePinsSchema(): void {
    const columns = this.db.prepare('PRAGMA table_info(pins)').all() as Array<{ name: string }>
    const columnNames = new Set(columns.map(col => col.name))
    if (!columnNames.has('priority'))
      this.db.exec(`ALTER TABLE pins ADD COLUMN priority TEXT NOT NULL DEFAULT 'none'`)
    if (!columnNames.has('note'))
      this.db.exec(`ALTER TABLE pins ADD COLUMN note TEXT NOT NULL DEFAULT ''`)
  }

  private runInTransaction(work: () => void): void {
    this.db.exec('BEGIN')
    try {
      work()
      this.db.exec('COMMIT')
    }
    catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    this.db.close()
  }

  getKv(key: string): string | null {
    const row = this.stmtGetKv.get(key) as { value: string } | undefined
    return row ? row.value : null
  }

  setKv(key: string, value: string): void {
    this.stmtSetKv.run(key, value)
    if (key === 'settings')
      this.cachedSettings = null
    else if (key === 'custom_rules')
      this.cachedCustomRules = null
  }

  deleteKv(key: string): void {
    this.stmtDeleteKv.run(key)
    if (key === 'settings')
      this.cachedSettings = null
    else if (key === 'custom_rules')
      this.cachedCustomRules = null
  }

  getSettings(): AppSettings {
    if (this.cachedSettings)
      return cloneSettings(this.cachedSettings)

    const raw = this.getKv('settings')
    let resolved: AppSettings
    if (!raw) {
      resolved = cloneSettings(DEFAULT_SETTINGS)
    }
    else {
      try {
        const parsed = JSON.parse(raw) as Partial<AppSettings>
        const rowDisplay = mergeRowDisplaySettings(parsed.rowDisplay, parsed.showReactions)
        resolved = {
          ...DEFAULT_SETTINGS,
          ...parsed,
          dryRun: typeof parsed.dryRun === 'boolean'
            ? parsed.dryRun
            : false,
          language: normalizeAppLanguage(parsed.language),
          openNotificationsIn: normalizeOpenNotificationsIn(parsed.openNotificationsIn),
          fallbackBrowser: normalizeFallbackBrowser(parsed.fallbackBrowser),
          showReactions: rowDisplay.reactions,
          rowDisplay,
          presets: {
            ...DEFAULT_SETTINGS.presets,
            ...parsed.presets,
            dependencyBotLogins: parsed.presets?.dependencyBotLogins
              ? [...parsed.presets.dependencyBotLogins]
              : [...DEFAULT_SETTINGS.presets.dependencyBotLogins],
          },
          refinedGitHubUserscript: mergeRefinedGitHubUserscriptSettings(parsed.refinedGitHubUserscript),
        }
      }
      catch {
        resolved = cloneSettings(DEFAULT_SETTINGS)
      }
    }

    this.cachedSettings = resolved
    return cloneSettings(resolved)
  }

  saveSettings(settings: AppSettings): void {
    const normalized: AppSettings = {
      ...settings,
      openNotificationsIn: normalizeOpenNotificationsIn(settings.openNotificationsIn),
      fallbackBrowser: normalizeFallbackBrowser(settings.fallbackBrowser),
    }
    this.stmtSetKv.run('settings', JSON.stringify(normalized))
    this.cachedSettings = cloneSettings(normalized)
  }

  getCustomRules(): CustomRule[] {
    if (this.cachedCustomRules)
      return this.cachedCustomRules.map(rule => ({ ...rule }))

    const raw = this.getKv('custom_rules')
    if (!raw) {
      this.cachedCustomRules = []
      return []
    }
    try {
      const parsed = JSON.parse(raw) as CustomRule[]
      this.cachedCustomRules = parsed
      return parsed.map(rule => ({ ...rule }))
    }
    catch {
      this.cachedCustomRules = []
      return []
    }
  }

  saveCustomRules(rules: CustomRule[]): void {
    this.stmtSetKv.run('custom_rules', JSON.stringify(rules))
    this.cachedCustomRules = rules.map(rule => ({ ...rule }))
  }

  getWindowLayout(): WindowLayoutState {
    const raw = this.getKv('window_layout')
    if (!raw)
      return { ...DEFAULT_LAYOUT }
    try {
      const parsed = JSON.parse(raw) as Partial<WindowLayoutState>
      return {
        width: typeof parsed.width === 'number'
          ? parsed.width
          : DEFAULT_LAYOUT.width,
        height: typeof parsed.height === 'number'
          ? parsed.height
          : DEFAULT_LAYOUT.height,
        sidebarWidth: typeof parsed.sidebarWidth === 'number'
          ? parsed.sidebarWidth
          : DEFAULT_LAYOUT.sidebarWidth,
      }
    }
    catch {
      return { ...DEFAULT_LAYOUT }
    }
  }

  saveWindowLayout(layout: WindowLayoutState): void {
    this.setKv('window_layout', JSON.stringify(layout))
  }

  private ensurePinsCache(): Map<string, PinMeta> {
    if (!this.cachedPins) {
      const rows = this.stmtGetPins.all() as Array<{
        notification_id: string
        priority: string
        note: string
      }>
      const map = new Map<string, PinMeta>()
      for (const row of rows) {
        map.set(row.notification_id, {
          priority: normalizePinPriority(row.priority),
          note: normalizePinNote(row.note),
        })
      }
      this.cachedPins = map
    }
    return this.cachedPins
  }

  getPinsMap(): Map<string, PinMeta> {
    const map = new Map<string, PinMeta>()
    for (const [id, meta] of this.ensurePinsCache().entries())
      map.set(id, { ...meta })
    return map
  }

  getPinnedIds(): Set<string> {
    return new Set(this.ensurePinsCache().keys())
  }

  getPinMeta(notificationId: string): PinMeta | null {
    const meta = this.ensurePinsCache().get(notificationId)
    return meta
      ? { ...meta }
      : null
  }

  setPinned(notificationId: string, pinned: boolean): void {
    const cache = this.ensurePinsCache()
    if (pinned) {
      this.stmtInsertPin.run(notificationId, new Date().toISOString(), 'none', '')
      if (!cache.has(notificationId))
        cache.set(notificationId, { priority: 'none', note: '' })
    }
    else {
      this.stmtDeletePin.run(notificationId)
      cache.delete(notificationId)
    }
  }

  setPinMeta(notificationId: string, patch: PinMetaPatch): PinMeta {
    const cache = this.ensurePinsCache()
    const current = cache.get(notificationId) ?? { priority: 'none', note: '' }
    const next: PinMeta = {
      priority: patch.priority !== undefined
        ? normalizePinPriority(patch.priority)
        : current.priority,
      note: patch.note !== undefined
        ? normalizePinNote(patch.note)
        : current.note,
    }
    this.stmtUpsertPinMeta.run(notificationId, new Date().toISOString(), next.priority, next.note)
    cache.set(notificationId, next)
    return { ...next }
  }

  removePins(notificationIds: string[]): void {
    if (notificationIds.length === 0)
      return
    const cache = this.ensurePinsCache()
    this.runInTransaction(() => {
      for (const id of notificationIds) {
        this.stmtDeletePin.run(id)
        cache.delete(id)
      }
    })
  }

  getNotification(id: string): NotificationItem | null {
    const row = this.stmtGetNotificationById.get(id) as { payload: string } | undefined
    if (!row)
      return null
    try {
      const parsed = JSON.parse(row.payload) as NotificationItem
      return applyPinMeta(parsed, this.ensurePinsCache().get(parsed.id))
    }
    catch {
      return null
    }
  }

  hasNotification(id: string): boolean {
    return this.stmtHasNotification.get(id) !== undefined
  }

  getNotifications(): NotificationItem[] {
    const pins = this.ensurePinsCache()
    const rows = this.stmtGetNotifications.all() as Array<{ payload: string }>
    const items: NotificationItem[] = []
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.payload) as NotificationItem
        items.push(applyPinMeta(parsed, pins.get(parsed.id)))
      }
      catch {
        // skip corrupted row
      }
    }
    return items
  }

  replaceNotifications(items: NotificationItem[]): void {
    this.runInTransaction(() => {
      this.db.exec('DELETE FROM notifications')
      for (const item of items)
        this.stmtUpsertNotification.run(item.id, JSON.stringify(item), item.updatedAt)
    })
  }

  upsertNotification(item: NotificationItem): void {
    this.stmtUpsertNotification.run(item.id, JSON.stringify(item), item.updatedAt)
  }

  upsertNotifications(items: NotificationItem[]): void {
    if (items.length === 0)
      return
    this.runInTransaction(() => {
      for (const item of items)
        this.stmtUpsertNotification.run(item.id, JSON.stringify(item), item.updatedAt)
    })
  }

  removeNotifications(ids: string[]): void {
    if (ids.length === 0)
      return
    this.runInTransaction(() => {
      for (const id of ids)
        this.stmtDeleteNotification.run(id)
    })
  }

  getEnrichment(cacheKey: string): ThreadEnrichment | null {
    const row = this.stmtGetEnrichment.get(cacheKey) as { payload: string } | undefined
    if (!row)
      return null
    try {
      return JSON.parse(row.payload) as ThreadEnrichment
    }
    catch {
      return null
    }
  }

  getEnrichments(cacheKeys: Iterable<string>): Map<string, ThreadEnrichment> {
    const results = new Map<string, ThreadEnrichment>()
    for (const key of cacheKeys) {
      if (results.has(key))
        continue
      const cached = this.getEnrichment(key)
      if (cached)
        results.set(key, cached)
    }
    return results
  }

  setEnrichment(cacheKey: string, enrichment: ThreadEnrichment): void {
    this.stmtSetEnrichment.run(cacheKey, JSON.stringify(enrichment), enrichment.fetchedAt)
  }

  setEnrichments(entries: Iterable<[string, ThreadEnrichment]>): void {
    const list = Array.isArray(entries)
      ? entries
      : Array.from(entries)
    if (list.length === 0)
      return
    this.runInTransaction(() => {
      for (const [cacheKey, enrichment] of list)
        this.stmtSetEnrichment.run(cacheKey, JSON.stringify(enrichment), enrichment.fetchedAt)
    })
  }

  getThreadSummary(cacheKey: string): ThreadSummary | null {
    const row = this.stmtGetThreadSummary.get(cacheKey) as { payload: string } | undefined
    if (!row)
      return null
    try {
      return JSON.parse(row.payload) as ThreadSummary
    }
    catch {
      return null
    }
  }

  setThreadSummary(cacheKey: string, summary: ThreadSummary): void {
    this.stmtSetThreadSummary.run(cacheKey, JSON.stringify(summary), summary.fetchedAt)
  }

  getBranchHead(cacheKey: string): BranchHeadInfo | null {
    const row = this.stmtGetBranchHead.get(cacheKey) as { payload: string } | undefined
    if (!row)
      return null
    try {
      return JSON.parse(row.payload) as BranchHeadInfo
    }
    catch {
      return null
    }
  }

  getBranchHeads(cacheKeys: Iterable<string>): Map<string, BranchHeadInfo> {
    const results = new Map<string, BranchHeadInfo>()
    for (const key of cacheKeys) {
      if (results.has(key))
        continue
      const cached = this.getBranchHead(key)
      if (cached)
        results.set(key, cached)
    }
    return results
  }

  setBranchHeads(entries: Iterable<[string, BranchHeadInfo]>): void {
    const list = Array.isArray(entries)
      ? entries
      : Array.from(entries)
    if (list.length === 0)
      return
    this.runInTransaction(() => {
      for (const [cacheKey, head] of list)
        this.stmtSetBranchHead.run(cacheKey, JSON.stringify(head), head.fetchedAt)
    })
  }

  getDismissedLog(): DismissedEntry[] {
    const rows = this.stmtGetDismissedLog.all(MAX_DISMISSED_LOG) as Array<{ payload: string }>
    const entries: DismissedEntry[] = []
    for (const row of rows) {
      try {
        entries.push(JSON.parse(row.payload) as DismissedEntry)
      }
      catch {
        // skip corrupted row
      }
    }
    return entries
  }

  addDismissedEntries(entries: DismissedEntry[]): void {
    if (entries.length === 0)
      return
    this.runInTransaction(() => {
      for (const entry of entries)
        this.stmtInsertDismissed.run(entry.id, entry.notificationId, JSON.stringify(entry), entry.dismissedAt)
      this.stmtPruneDismissed.run(MAX_DISMISSED_LOG)
    })
  }

  hasDismissedLogForNotification(notificationId: string): boolean {
    return this.stmtHasDismissedLog.get(notificationId) !== undefined
  }

  clearDismissedLog(): void {
    this.db.exec('DELETE FROM dismissed_log')
  }

  private ensureDismissedNotificationIdsCache(): Map<string, DismissedNotificationRecord> {
    if (!this.cachedDismissedNotificationIds) {
      const rows = this.stmtGetDismissedNotificationIds.all() as Array<{
        notification_id: string
        updated_at: string | null
        dismissed_at: string
        api_confirmed: number
      }>
      const map = new Map<string, DismissedNotificationRecord>()
      for (const row of rows) {
        map.set(row.notification_id, {
          notificationId: row.notification_id,
          updatedAt: row.updated_at ?? null,
          dismissedAt: row.dismissed_at,
          apiConfirmed: row.api_confirmed === 1,
        })
      }
      this.cachedDismissedNotificationIds = map
    }
    return this.cachedDismissedNotificationIds
  }

  getDismissedNotificationIds(): Map<string, DismissedNotificationRecord> {
    const cache = this.ensureDismissedNotificationIdsCache()
    const copy = new Map<string, DismissedNotificationRecord>()
    for (const [id, record] of cache.entries())
      copy.set(id, { ...record })
    return copy
  }

  hasUnconfirmedDismissedNotificationIds(): boolean {
    const cache = this.ensureDismissedNotificationIdsCache()
    for (const record of cache.values()) {
      if (!record.apiConfirmed)
        return true
    }
    return false
  }

  addDismissedNotificationIds(
    entries: ReadonlyArray<{ id: string, updatedAt?: string | null }>,
    dismissedAt = new Date().toISOString(),
  ): void {
    if (entries.length === 0)
      return
    const cache = this.ensureDismissedNotificationIdsCache()
    const nextRecords: DismissedNotificationRecord[] = []
    this.runInTransaction(() => {
      for (const entry of entries) {
        const updatedAt = entry.updatedAt ?? null
        this.stmtUpsertDismissedNotificationId.run(entry.id, updatedAt, dismissedAt)
        const prev = cache.get(entry.id)
        nextRecords.push({
          notificationId: entry.id,
          updatedAt: updatedAt ?? prev?.updatedAt ?? null,
          dismissedAt,
          apiConfirmed: false,
        })
      }
    })
    for (const record of nextRecords)
      cache.set(record.notificationId, record)
  }

  markDismissedNotificationIdConfirmed(notificationId: string): void {
    this.stmtConfirmDismissedNotificationId.run(notificationId)
    const existing = this.cachedDismissedNotificationIds?.get(notificationId)
    if (existing)
      existing.apiConfirmed = true
  }

  removeDismissedNotificationId(notificationId: string): void {
    this.stmtDeleteDismissedNotificationId.run(notificationId)
    this.cachedDismissedNotificationIds?.delete(notificationId)
  }

  pruneDismissedNotificationIds(activeNotificationIds: ReadonlySet<string>): number {
    const cache = this.ensureDismissedNotificationIdsCache()
    const toPrune: string[] = []
    for (const [id, record] of cache.entries()) {
      if (record.apiConfirmed && !activeNotificationIds.has(id))
        toPrune.push(id)
    }
    if (toPrune.length === 0)
      return 0
    this.runInTransaction(() => {
      for (const id of toPrune)
        this.stmtDeleteDismissedNotificationId.run(id)
    })
    for (const id of toPrune)
      cache.delete(id)
    return toPrune.length
  }
}
