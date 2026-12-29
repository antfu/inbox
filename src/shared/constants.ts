import type { AppSettings, NotificationReason, ReactionCounts, ResolvedLocale } from './types'
import { createTranslator } from './i18n'
import { DEFAULT_REFINED_GITHUB_USERSCRIPT_SETTINGS } from './refined-github-userscript'
import { DEFAULT_ROW_DISPLAY_SETTINGS } from './row-display'

export const APP_TITLE = 'Inbox'
export const APP_IDENTIFIER = 'antfu-inbox'
export const APP_BUNDLE_ID = 'me.antfu.inbox'
export const INBOX_PROTOCOL = 'antfu-inbox'
export const APP_DATA_DIR_NAME = '.antfu-inbox'
export const APP_REPO_OWNER = 'antfu'
export const APP_REPO_NAME = 'inbox'
export const REFINED_GITHUB_EXTENSION_REPO_URL = 'https://github.com/refined-github/refined-github'

const DEFAULT_DEPENDENCY_BOT_LOGINS: string[] = [
  'renovate',
  'renovate[bot]',
  'dependabot',
  'dependabot[bot]',
  'dependabot-preview[bot]',
]

export const DEFAULT_SETTINGS: AppSettings = {
  autoDismissEnabled: true,
  dryRun: true,
  theme: 'system',
  language: 'system',
  openNotificationsIn: 'built-in',
  fallbackBrowser: null,
  grouping: 'repo',
  hideIssueNumber: true,
  injectMinimalCss: true,
  showReactions: false,
  rowDisplay: {
    ...DEFAULT_ROW_DISPLAY_SETTINGS,
  },
  presets: {
    closedOrMerged: true,
    dependencyBots: true,
    dependencyBotLogins: [...DEFAULT_DEPENDENCY_BOT_LOGINS],
    prCommitPushed: true,
    ciActivity: true,
    cancelledCi: true,
    outdatedCi: true,
    staleReviewOrCi: true,
    staleDays: 2,
    olderReleases: true,
    staleOrResolvedApprovals: true,
  },
  refinedGitHubExtension: true,
  refinedGitHubUserscript: {
    ...DEFAULT_REFINED_GITHUB_USERSCRIPT_SETTINGS,
  },
}

export const DEPENDENCY_PR_TITLE_RE = /(?:chore|build)\((?:deps|deps-dev)\): (?:update|bump)/i
export const CANCELLED_CI_TITLE_RE = /workflow run cancell?ed/i

export const PARTICIPATING_REASONS: ReadonlySet<NotificationReason> = new Set([
  'assigned',
  'author',
  'comment',
  'mention',
  'review_requested',
  'approval_requested',
  'team_mention',
])

export const MENTION_REVIEW_REASONS: ReadonlySet<NotificationReason> = new Set([
  'mention',
  'team_mention',
  'review_requested',
  'approval_requested',
  'assigned',
])

export interface ReasonMeta {
  label: string
  colorClass: string
  hidden?: boolean
}

export const REASON_META: Record<NotificationReason, ReasonMeta> = {
  mention: { label: 'mention', colorClass: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10' },
  team_mention: { label: 'team mention', colorClass: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10' },
  author: { label: 'author', colorClass: 'text-green-600 dark:text-green-400 bg-green-500/10' },
  review_requested: { label: 'review requested', colorClass: 'text-purple-600 dark:text-purple-400 bg-purple-500/10' },
  approval_requested: { label: 'approval', colorClass: 'text-purple-600 dark:text-purple-400 bg-purple-500/10' },
  review_submitted: { label: 'reviewed', colorClass: 'text-purple-600 dark:text-purple-400 bg-purple-500/10' },
  comment: { label: 'commented', colorClass: 'text-sky-600 dark:text-sky-400 bg-sky-500/10' },
  assigned: { label: 'assigned', colorClass: 'text-amber-600 dark:text-amber-400 bg-amber-500/10' },
  security_alert: { label: 'security', colorClass: 'text-red-600 dark:text-red-400 bg-red-500/10' },
  ci_activity: { label: 'ci activity', colorClass: 'text-neutral-500 dark:text-neutral-400 bg-neutral-500/10' },
  state_change: { label: 'state change', colorClass: 'text-neutral-500 dark:text-neutral-400 bg-neutral-500/10' },
  subscribed: { label: 'subscribed', colorClass: 'text-neutral-400', hidden: true },
  invitation: { label: 'invitation', colorClass: 'text-indigo-600 dark:text-indigo-400 bg-indigo-500/10' },
  manual: { label: 'manual', colorClass: 'text-neutral-500 dark:text-neutral-400 bg-neutral-500/10' },
  access_requested: { label: 'access', colorClass: 'text-amber-600 dark:text-amber-400 bg-amber-500/10' },
  merge_blocked: { label: 'merge blocked', colorClass: 'text-orange-600 dark:text-orange-400 bg-orange-500/10' },
  followed: { label: 'followed', colorClass: 'text-neutral-500 dark:text-neutral-400 bg-neutral-500/10' },
  starred: { label: 'starred', colorClass: 'text-amber-600 dark:text-amber-400 bg-amber-500/10' },
  unknown: { label: 'activity', colorClass: 'text-neutral-500 dark:text-neutral-400 bg-neutral-500/10' },
}

export function getReasonLabel(reason: NotificationReason, locale: ResolvedLocale = 'en'): string {
  const t = createTranslator(locale)
  return t(`reason.${reason}`)
}

export const REACTION_EMOJI: Record<keyof ReactionCounts, string> = {
  thumbsUp: '👍',
  thumbsDown: '👎',
  laugh: '😄',
  hooray: '🎉',
  confused: '😕',
  heart: '❤️',
  rocket: '🚀',
  eyes: '👀',
}

export const MINIMAL_GITHUB_CSS = `
.js-notification-shelf {
  display: none !important;
}
.mail-status.unread,
.AppHeader .AppHeader-button.AppHeader-button--hasIndicator::before,
[class*="notificationIndicator"]::before {
  display: none !important;
}
`

export const IPC_CHANNELS = {
  getInitialState: 'app:get-initial-state',
  syncNow: 'notifications:sync-now',
  enrichItems: 'notifications:enrich-items',
  refreshItem: 'notifications:refresh-item',
  fetchSummary: 'notifications:fetch-summary',
  showHoverPreview: 'preview:show',
  updateHoverPreviewSummary: 'preview:update-summary',
  hideHoverPreview: 'preview:hide',
  markRead: 'notifications:mark-read',
  markDone: 'notifications:mark-done',
  markManyDone: 'notifications:mark-many-done',
  unsubscribe: 'notifications:unsubscribe',
  unsubscribeRepo: 'notifications:unsubscribe-repo',
  togglePin: 'notifications:toggle-pin',
  setPinMeta: 'notifications:set-pin-meta',
  setProtectedNotificationIds: 'notifications:set-protected-ids',
  showNotificationContextMenu: 'context-menu:notification',
  showRepoContextMenu: 'context-menu:repo',
  clearDismissedLog: 'notifications:clear-dismissed-log',
  updateSettings: 'settings:update',
  saveCustomRules: 'rules:save',
  setManualToken: 'auth:set-manual-token',
  refreshAuth: 'auth:refresh',
  openUrlInPane: 'browser:open-url',
  closeBrowserPage: 'browser:close-page',
  openExternalUrl: 'browser:open-external',
  browserNavigate: 'browser:navigate',
  setBrowserLayout: 'browser:set-layout',
  saveSidebarLayout: 'window:save-layout',
  getUpdateState: 'updater:get-state',
  checkForUpdates: 'updater:check',
  downloadUpdate: 'updater:download',
  installUpdate: 'updater:install',
  reinstallRefinedGitHubExtension: 'extension:refined-github:reinstall',
  openRefinedGitHubOptions: 'extensions:open-refined-github-options',
  getDefaultAppState: 'default-app:get-state',
  registerAsDefaultGitHubApp: 'default-app:register',
  restoreFallbackBrowser: 'default-app:restore',
  eventNotificationsUpdated: 'event:notifications-updated',
  eventDismissedUpdated: 'event:dismissed-updated',
  eventSyncStatus: 'event:sync-status',
  eventUpdateStateChanged: 'event:update-state-changed',
  eventRefinedGitHubExtensionState: 'event:refined-github-extension-state',
  eventDefaultAppStateChanged: 'event:default-app-state-changed',
  eventExternalGitHubUrlOpened: 'event:external-github-url-opened',
  eventBrowserState: 'event:browser-state',
  eventThemeResolved: 'event:theme-resolved',
  eventLocaleResolved: 'event:locale-resolved',
  eventTrafficLightsChanged: 'event:traffic-lights-changed',
  eventShortcutMarkDone: 'event:shortcut-mark-done',
  eventOpenSettings: 'event:open-settings',
  eventContextMenuAction: 'event:context-menu-action',
} as const

export const DEFAULT_POLL_INTERVAL_MS = 60_000
export const GRAPHQL_BATCH_SIZE = 100
export const MS_PER_DAY = 1000 * 60 * 60 * 24
export const APPROVAL_WAITING_TTL_MS = 1000 * 60 * 5
export const ENRICHMENT_TTL_MS = 1000 * 60 * 60 * 24
export const ENRICHMENT_CLOSED_TTL_MS = 1000 * 60 * 60 * 24 * 7
export const BRANCH_HEAD_TTL_MS = 1000 * 60 * 5
export const CI_HEAD_SKEW_BUFFER_MS = 10_000
export const FULL_RECONCILE_INTERVAL_MS = 1000 * 60 * 60 * 3
export const FOCUS_SYNC_MIN_INTERVAL_MS = 1000 * 60 * 2
export const ITEM_REFRESH_COOLDOWN_MS = 2_000
export const DELETE_PACING_DELAY_MS = 350
export const REFRESH_BATCH_DEBOUNCE_MS = 5_000
export const REFRESH_BATCH_MAX_SIZE = 10
export const RATE_LIMIT_LOW_THRESHOLD = 150
export const RATE_LIMIT_CRITICAL_THRESHOLD = 30
export const LOW_QUOTA_POLL_INTERVAL_MS = 1000 * 60 * 3
export const HOVER_INTENT_DELAY_MS = 380
export const SUMMARY_TTL_MS = 1000 * 60 * 15
export const SUMMARY_INACCESSIBLE_TTL_MS = 1000 * 60 * 15
export const SUMMARY_MEMORY_CACHE_MAX = 200
export const UPDATE_INITIAL_CHECK_DELAY_MS = 15_000
export const UPDATE_CHECK_INTERVAL_MS = 1000 * 60 * 60 * 6
