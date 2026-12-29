export type NotificationReason
  = | 'access_requested'
    | 'approval_requested'
    | 'assigned'
    | 'author'
    | 'ci_activity'
    | 'comment'
    | 'followed'
    | 'invitation'
    | 'manual'
    | 'mention'
    | 'merge_blocked'
    | 'review_requested'
    | 'review_submitted'
    | 'security_alert'
    | 'starred'
    | 'state_change'
    | 'subscribed'
    | 'team_mention'
    | 'unknown'

export type SubjectKind
  = | 'issue'
    | 'pull_request'
    | 'discussion'
    | 'commit'
    | 'release'
    | 'security_alert'
    | 'check_suite'
    | 'repo'
    | 'other'

export type EnrichedState = 'open' | 'closed' | 'merged' | 'draft' | 'unknown'

export type ApprovalStatus = 'waiting' | 'resolved'

export type AuthorAssociation
  = | 'OWNER'
    | 'MEMBER'
    | 'COLLABORATOR'
    | 'CONTRIBUTOR'
    | 'FIRST_TIME_CONTRIBUTOR'
    | 'FIRST_TIMER'
    | 'MANNEQUIN'
    | 'NONE'

export type CiRollupState = 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED'

export type RowDisplayField
  = | 'author'
    | 'authorAssociation'
    | 'labels'
    | 'reactions'
    | 'ciStatus'
    | 'reviewStatus'
    | 'diffStats'
    | 'comments'

export interface RowDisplaySettings {
  author: boolean
  authorAssociation: boolean
  labels: boolean
  reactions: boolean
  ciStatus: boolean
  reviewStatus: boolean
  diffStats: boolean
  comments: boolean
}

export type EnrichmentOptionalField
  = | 'authorAvatar'
    | 'authorAssociation'
    | 'labels'
    | 'reactions'
    | 'ciStatus'
    | 'reviewDecision'
    | 'diffStats'
    | 'comments'

export interface EnrichThreadsOptions {
  includeAuthorAvatar?: boolean
  includeAuthorAssociation?: boolean
  includeLabels?: boolean
  includeReactions?: boolean
  includeCiStatus?: boolean
  includeReviewDecision?: boolean
  includeDiffStats?: boolean
  includeComments?: boolean
}

export type RuleAction = 'markDone' | 'markRead' | 'unsubscribe'

export type PinPriority = 'none' | 'low' | 'medium' | 'high'

export interface PinMeta {
  priority: PinPriority
  note: string
}

export interface PinMetaPatch {
  priority?: PinPriority
  note?: string
}

export type ThemeMode = 'system' | 'light' | 'dark'

export type AppLanguage = 'system' | 'en' | 'zh-CN' | 'zh-TW'

export type ResolvedLocale = 'en' | 'zh-CN' | 'zh-TW'

export type OpenNotificationsIn = 'built-in' | 'system'

type GroupingMode = 'flat' | 'repo'

export type FilterTab = 'repos' | 'inbox' | 'unread' | 'participating' | 'mentions' | 'pinned' | 'dismissed'

export type NotificationCategory
  = | 'prs'
    | 'issues'
    | 'security'
    | 'others'

export type SubjectTypeFilter = 'all' | NotificationCategory

export type CategoryCounts = Record<NotificationCategory, number>

export interface ReactionCounts {
  thumbsUp: number
  thumbsDown: number
  laugh: number
  hooray: number
  confused: number
  heart: number
  rocket: number
  eyes: number
}

export interface ActorInfo {
  login: string
  avatarUrl?: string
  isBot: boolean
}

export interface ThreadEnrichment {
  state: EnrichedState
  author?: ActorInfo
  authorAssociation?: AuthorAssociation
  participants?: ActorInfo[]
  labels?: ThreadLabel[]
  reactions?: ReactionCounts
  ciStatus?: CiRollupState
  reviewDecision?: ReviewDecision
  additions?: number
  deletions?: number
  commentCount?: number
  canonicalUrl?: string
  approvalStatus?: ApprovalStatus
  fetchedOptionalFields?: EnrichmentOptionalField[]
  fetchedAt: number
  updatedAt: string
}

export interface BranchHeadInfo {
  oid: string
  committedDate: string
  pushedDate?: string
  fetchedAt: number
}

export interface RuleMatch {
  ruleId: string
  ruleName: string
  action: RuleAction
}

export interface NotificationItem {
  id: string
  repoOwner: string
  repoName: string
  repoFullName: string
  repoOwnerAvatarUrl?: string
  title: string
  reason: NotificationReason
  unread: boolean
  subjectKind: SubjectKind
  subjectNumber?: number
  subjectUrl: string
  apiSubjectUrl?: string
  latestCommentUrl?: string
  updatedAt: string
  lastReadAt?: string
  pinned: boolean
  pinPriority?: PinPriority
  pinNote?: string
  enrichment?: ThreadEnrichment
  dryRunMatch?: RuleMatch
}

interface PresetRulesConfig {
  closedOrMerged: boolean
  dependencyBots: boolean
  dependencyBotLogins: string[]
  prCommitPushed: boolean
  ciActivity: boolean
  cancelledCi: boolean
  outdatedCi: boolean
  staleReviewOrCi: boolean
  staleDays: number
  olderReleases: boolean
  staleOrResolvedApprovals: boolean
}

export interface CustomRule {
  id: string
  name: string
  enabled: boolean
  repoPattern?: string
  reasons?: NotificationReason[]
  authorPattern?: string
  isBotAuthor?: boolean
  titleRegex?: string
  states?: EnrichedState[]
  olderThanDays?: number
  readState?: 'any' | 'unread' | 'read'
  action: RuleAction
}

export interface DismissedEntry {
  id: string
  notificationId: string
  repoFullName: string
  title: string
  reason: NotificationReason
  subjectKind: SubjectKind
  subjectNumber?: number
  subjectUrl: string
  ruleId: string
  ruleName: string
  action: RuleAction
  dismissedAt: string
  dryRun: boolean
}

export interface RefinedGitHubUserscriptSettings {
  imageLightbox: boolean
  lastRead: boolean
  lastReadAutoScroll: boolean
  notifications: boolean
  notificationsAutoMarkDone: boolean
  notificationsHideCheckbox: boolean
  notificationsHideIssueNumber: boolean
  notificationsHideEmptyInboxImage: boolean
  notificationsEnhanceShelf: boolean
  notificationsShowDetails: boolean
  notificationsShowReactions: boolean
}

export interface AppSettings {
  autoDismissEnabled: boolean
  dryRun: boolean
  theme: ThemeMode
  language: AppLanguage
  openNotificationsIn: OpenNotificationsIn
  fallbackBrowser: string | null
  grouping: GroupingMode
  hideIssueNumber: boolean
  injectMinimalCss: boolean
  showReactions: boolean
  rowDisplay: RowDisplaySettings
  presets: PresetRulesConfig
  refinedGitHubExtension: boolean
  refinedGitHubUserscript: RefinedGitHubUserscriptSettings
}

export interface InstalledBrowser {
  id: string
  name: string
  path?: string
}

export interface DefaultAppState {
  platform: 'darwin' | 'win32' | 'linux' | 'other'
  isPackaged: boolean
  isDefaultForHttp: boolean
  currentSystemBrowser: InstalledBrowser | null
  installedBrowsers: InstalledBrowser[]
  fallbackBrowser: string | null
  message?: string
  error?: string
}

type RefinedGitHubExtensionStatus
  = | 'disabled'
    | 'installing'
    | 'installed'
    | 'error'

export interface RefinedGitHubExtensionState {
  status: RefinedGitHubExtensionStatus
  enabled: boolean
  version?: string
  extensionId?: string
  hasOptionsPage?: boolean
  error?: string
  updatedAt?: string
}

export interface AuthStatus {
  configured: boolean
  source: 'manual' | 'env' | 'gh-cli' | 'none'
  maskedToken?: string
  login?: string
  avatarUrl?: string
  error?: string
  ghCliAvailable: boolean
}

export interface SyncStatus {
  syncing: boolean
  enriching: boolean
  progressPages: number
  progressCount: number
  lastSyncedAt?: string
  nextPollAt?: string
  error?: string
  rateLimitResetAt?: number | null
  dismissedLastSync: number
}

export interface BulkActionResult {
  confirmed: number
  failedIds: string[]
}

export interface BrowserLoadError {
  url: string
  code: number
  description: string
}

type UpdateStatus
  = | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'downloaded'
    | 'up-to-date'
    | 'error'

interface UpdateDownloadProgress {
  percent: number
  transferred: number
  total: number
}

export interface UpdateState {
  status: UpdateStatus
  currentVersion: string
  latestVersion?: string
  releaseUrl?: string
  releaseNotes?: string
  downloadUrl?: string
  progress?: UpdateDownloadProgress
  canAutoInstall: boolean
  error?: string
  checkedAt?: string
}

export interface BrowserPaneState {
  url: string
  title: string
  loading: boolean
  transitioning: boolean
  loadError: BrowserLoadError | null
  canGoBack: boolean
  canGoForward: boolean
}

export interface WindowLayoutState {
  width: number
  height: number
  sidebarWidth: number
}

export interface RepoGroup {
  repoFullName: string
  repoOwner: string
  repoName: string
  repoOwnerAvatarUrl?: string
  items: NotificationItem[]
  unreadCount: number
  categoryCounts: CategoryCounts
}

export interface InitialStatePayload {
  notifications: NotificationItem[]
  dismissed: DismissedEntry[]
  settings: AppSettings
  customRules: CustomRule[]
  authStatus: AuthStatus
  syncStatus: SyncStatus
  updateState: UpdateState
  refinedGitHubExtensionState: RefinedGitHubExtensionState
  layout: WindowLayoutState
  browserState: BrowserPaneState
  resolvedTheme: 'light' | 'dark'
  resolvedLocale: ResolvedLocale
  hasTrafficLights: boolean
}

export type ReviewDecision = 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED'

export interface ThreadLabel {
  name: string
  color: string
}

export interface ThreadLatestComment {
  author?: ActorInfo
  bodyExcerpt: string
  createdAt: string
}

export interface ThreadSummary {
  state: EnrichedState
  author?: ActorInfo
  authorAssociation?: AuthorAssociation
  createdAt?: string
  updatedAt: string
  bodyExcerpt?: string
  labels: ThreadLabel[]
  commentCount: number
  additions?: number
  deletions?: number
  changedFiles?: number
  reviewDecision?: ReviewDecision
  headRefName?: string
  baseRefName?: string
  latestComment?: ThreadLatestComment
  fetchedAt: number
}

export interface HoverPreviewAnchor {
  rowTop: number
  rowHeight: number
  sidebarWidth: number
  viewportWidth: number
  viewportHeight: number
}

export interface HoverPreviewShowPayload {
  item: NotificationItem
  anchor: HoverPreviewAnchor
}

export type HoverPreviewShowStatus = 'cached' | 'needs-fetch' | 'not-enrichable' | 'unavailable'

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface NotificationContextMenuPayload {
  id: string
  url: string
  pinned: boolean
  pinPriority?: PinPriority
  pinNote?: string
  x: number
  y: number
}

export interface RepoContextMenuPayload {
  repoFullName: string
  itemCount: number
  x: number
  y: number
}

export type SidebarContextMenuAction
  = | { type: 'mark-done', id: string }
    | { type: 'toggle-pin', id: string }
    | { type: 'set-pin-priority', id: string, priority: PinPriority }
    | { type: 'edit-pin-note', id: string }
    | { type: 'unsubscribe', id: string }
    | { type: 'open-repo', repoFullName: string }
    | { type: 'mark-repo-done', repoFullName: string }
    | { type: 'unsubscribe-repo', repoFullName: string }

export interface IpcApi {
  getInitialState: () => Promise<InitialStatePayload>
  syncNow: (force?: boolean) => Promise<void>
  enrichItems: (ids: string[]) => Promise<void>
  refreshItem: (id: string) => Promise<void>
  fetchNotificationSummary: (id: string) => Promise<ThreadSummary | null>
  showHoverPreview: (payload: HoverPreviewShowPayload) => Promise<HoverPreviewShowStatus>
  updateHoverPreviewSummary: (itemId: string, summary: ThreadSummary | null) => Promise<void>
  hideHoverPreview: () => Promise<void>
  markRead: (id: string) => Promise<void>
  markDone: (id: string) => Promise<void>
  markManyDone: (ids: string[]) => Promise<BulkActionResult>
  unsubscribe: (id: string) => Promise<void>
  unsubscribeRepo: (repoFullName: string) => Promise<void>
  togglePin: (id: string) => Promise<boolean>
  setPinMeta: (id: string, patch: PinMetaPatch) => Promise<PinMeta>
  setProtectedNotificationIds: (ids: string[]) => Promise<void>
  showNotificationContextMenu: (payload: NotificationContextMenuPayload) => Promise<void>
  showRepoContextMenu: (payload: RepoContextMenuPayload) => Promise<void>
  clearDismissedLog: () => Promise<void>
  updateSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>
  saveCustomRules: (rules: CustomRule[]) => Promise<CustomRule[]>
  setManualToken: (token: string | null) => Promise<AuthStatus>
  refreshAuth: () => Promise<AuthStatus>
  openUrlInPane: (url: string) => Promise<void>
  closeBrowserPage: () => Promise<void>
  openExternalUrl: (url: string) => Promise<void>
  browserNavigate: (action: 'back' | 'forward' | 'reload') => Promise<void>
  setBrowserLayout: (bounds: BrowserBounds, visible: boolean) => Promise<void>
  saveSidebarLayout: (sidebarWidth: number) => Promise<void>
  getUpdateState: () => Promise<UpdateState>
  checkForUpdates: () => Promise<UpdateState>
  downloadUpdate: () => Promise<UpdateState>
  installUpdate: () => Promise<void>
  reinstallRefinedGitHubExtension: () => Promise<RefinedGitHubExtensionState>
  openRefinedGitHubOptions: () => Promise<boolean>
  getDefaultAppState: () => Promise<DefaultAppState>
  registerAsDefaultGitHubApp: () => Promise<DefaultAppState>
  restoreFallbackBrowser: () => Promise<DefaultAppState>
  onNotificationsUpdated: (cb: (items: NotificationItem[]) => void) => () => void
  onDismissedUpdated: (cb: (entries: DismissedEntry[]) => void) => () => void
  onSyncStatus: (cb: (status: SyncStatus) => void) => () => void
  onUpdateStateChanged: (cb: (state: UpdateState) => void) => () => void
  onRefinedGitHubExtensionState: (cb: (state: RefinedGitHubExtensionState) => void) => () => void
  onDefaultAppStateChanged: (cb: (state: DefaultAppState) => void) => () => void
  onExternalGitHubUrlOpened: (cb: (url: string) => void) => () => void
  onBrowserState: (cb: (state: BrowserPaneState) => void) => () => void
  onThemeResolved: (cb: (theme: 'light' | 'dark') => void) => () => void
  onLocaleResolved: (cb: (locale: ResolvedLocale) => void) => () => void
  onTrafficLightsChanged: (cb: (visible: boolean) => void) => () => void
  onShortcutMarkDone: (cb: () => void) => () => void
  onOpenSettings: (cb: () => void) => () => void
  onContextMenuAction: (cb: (action: SidebarContextMenuAction) => void) => () => void
}
