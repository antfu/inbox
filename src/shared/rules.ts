import type { AppSettings, CustomRule, NotificationItem, ResolvedLocale, RuleAction, RuleMatch } from './types'
import {
  CANCELLED_CI_TITLE_RE,
  DEPENDENCY_PR_TITLE_RE,
  MS_PER_DAY,
  PARTICIPATING_REASONS,
} from './constants'
import { getUpdatedAtMs } from './filter'
import { createTranslator } from './i18n'

const MAX_REGEX_CACHE_SIZE = 256
const globRegexCache = new Map<string, RegExp>()
const titleRegexCache = new Map<string, RegExp | null>()
const PR_FILES_URL_RE = /\/pull\/\d+\/files\//

function getCachedGlobRegex(normalizedPattern: string): RegExp {
  const cached = globRegexCache.get(normalizedPattern)
  if (cached)
    return cached

  if (globRegexCache.size >= MAX_REGEX_CACHE_SIZE)
    globRegexCache.clear()

  const escaped = normalizedPattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
  const regex = new RegExp(`^${escaped}$`, 'i')
  globRegexCache.set(normalizedPattern, regex)
  return regex
}

function getCachedTitleRegex(trimmed: string): RegExp | null {
  if (titleRegexCache.has(trimmed))
    return titleRegexCache.get(trimmed) ?? null

  if (titleRegexCache.size >= MAX_REGEX_CACHE_SIZE)
    titleRegexCache.clear()

  try {
    const regex = new RegExp(trimmed, 'i')
    titleRegexCache.set(trimmed, regex)
    return regex
  }
  catch {
    titleRegexCache.set(trimmed, null)
    return null
  }
}

function matchesGlobOrSubstring(value: string, pattern: string): boolean {
  const normalizedPattern = pattern.trim().toLowerCase()
  if (!normalizedPattern)
    return true

  const normalizedValue = value.toLowerCase()
  if (!normalizedPattern.includes('*'))
    return normalizedValue.includes(normalizedPattern)

  return getCachedGlobRegex(normalizedPattern).test(normalizedValue)
}

function matchesTitleRegex(title: string, pattern: string): boolean {
  const trimmed = pattern.trim()
  if (!trimmed)
    return true
  const regex = getCachedTitleRegex(trimmed)
  return regex
    ? regex.test(title)
    : false
}

function matchClosedOrMerged(item: NotificationItem, enabled: boolean): RuleMatch | null {
  if (!enabled)
    return null
  const state = item.enrichment?.state ?? 'unknown'
  const isClosedOrMerged = state === 'closed' || state === 'merged'
  if (isClosedOrMerged && (!item.unread || item.reason !== 'mention')) {
    return {
      ruleId: 'preset:closed-or-merged',
      ruleName: 'Closed / merged',
      action: 'markDone',
    }
  }
  return null
}

function matchDependencyBot(item: NotificationItem, settings: AppSettings): RuleMatch | null {
  const { presets } = settings
  if (!presets.dependencyBots || item.subjectKind !== 'pull_request')
    return null
  if (PARTICIPATING_REASONS.has(item.reason))
    return null

  const authorLogin = item.enrichment?.author?.login.toLowerCase()
  const isBotLogin = Boolean(
    authorLogin && presets.dependencyBotLogins.some(login => login.toLowerCase() === authorLogin),
  )
  if (isBotLogin || DEPENDENCY_PR_TITLE_RE.test(item.title)) {
    return {
      ruleId: 'preset:dependency-bots',
      ruleName: 'Renovate / Dependabot PR',
      action: 'markDone',
    }
  }
  return null
}

function matchPrCommitPushed(item: NotificationItem, enabled: boolean): RuleMatch | null {
  if (!enabled || item.subjectKind !== 'pull_request')
    return null
  const hasFilesUrl = PR_FILES_URL_RE.test(item.subjectUrl)
  const isSilentPushAfterRead = item.reason === 'subscribed' && Boolean(item.lastReadAt) && !item.latestCommentUrl
  if (hasFilesUrl || isSilentPushAfterRead) {
    return {
      ruleId: 'preset:pr-commit-pushed',
      ruleName: 'New commit pushed to PR',
      action: 'markDone',
    }
  }
  return null
}

function matchCiActivity(item: NotificationItem, enabled: boolean): RuleMatch | null {
  if (enabled && (item.reason === 'ci_activity' || (item.subjectKind === 'check_suite' && item.reason !== 'approval_requested'))) {
    return {
      ruleId: 'preset:ci-activity',
      ruleName: 'CI activity',
      action: 'markDone',
    }
  }
  return null
}

function matchStaleOrResolvedApproval(item: NotificationItem, enabled: boolean, now: number): RuleMatch | null {
  if (!enabled || item.reason !== 'approval_requested')
    return null

  const updatedMs = getUpdatedAtMs(item)
  if (!Number.isNaN(updatedMs) && now - updatedMs >= MS_PER_DAY) {
    return {
      ruleId: 'preset:stale-or-resolved-approval',
      ruleName: 'Stale approval request (>24h)',
      action: 'markDone',
    }
  }

  if (item.enrichment?.approvalStatus === 'resolved') {
    return {
      ruleId: 'preset:stale-or-resolved-approval',
      ruleName: 'Resolved approval request',
      action: 'markDone',
    }
  }

  return null
}

function matchCancelledCi(item: NotificationItem, enabled: boolean): RuleMatch | null {
  if (enabled && item.reason === 'ci_activity' && CANCELLED_CI_TITLE_RE.test(item.title)) {
    return {
      ruleId: 'preset:cancelled-ci',
      ruleName: 'Cancelled CI workflow',
      action: 'markDone',
    }
  }
  return null
}

function matchStaleReviewOrCi(item: NotificationItem, settings: AppSettings, now: number): RuleMatch | null {
  const { presets } = settings
  if (!presets.staleReviewOrCi)
    return null
  if (item.reason !== 'review_requested' && item.reason !== 'ci_activity')
    return null

  const updatedMs = getUpdatedAtMs(item)
  const thresholdMs = Math.max(1, presets.staleDays) * MS_PER_DAY
  if (Number.isNaN(updatedMs) || now - updatedMs <= thresholdMs)
    return null

  const kindLabel = item.reason === 'review_requested'
    ? 'review request'
    : 'CI activity'
  return {
    ruleId: 'preset:stale-review-or-ci',
    ruleName: `Stale ${kindLabel} (>${presets.staleDays}d)`,
    action: 'markDone',
  }
}

function evaluatePresets(item: NotificationItem, settings: AppSettings, now: number): RuleMatch | null {
  return matchClosedOrMerged(item, settings.presets.closedOrMerged)
    ?? matchDependencyBot(item, settings)
    ?? matchPrCommitPushed(item, settings.presets.prCommitPushed)
    ?? matchStaleOrResolvedApproval(item, settings.presets.staleOrResolvedApprovals, now)
    ?? matchCancelledCi(item, settings.presets.cancelledCi)
    ?? matchCiActivity(item, settings.presets.ciActivity)
    ?? matchStaleReviewOrCi(item, settings, now)
}

function hasAnyCondition(rule: CustomRule): boolean {
  return Boolean(
    rule.repoPattern?.trim()
    || (rule.reasons && rule.reasons.length > 0)
    || rule.authorPattern?.trim()
    || rule.isBotAuthor !== undefined
    || rule.titleRegex?.trim()
    || (rule.states && rule.states.length > 0)
    || (rule.olderThanDays !== undefined && rule.olderThanDays > 0)
    || (rule.readState && rule.readState !== 'any'),
  )
}

function matchesActorConditions(item: NotificationItem, rule: CustomRule): boolean {
  const author = item.enrichment?.author
  if (rule.isBotAuthor !== undefined && (!author || author.isBot !== rule.isBotAuthor))
    return false
  if (rule.authorPattern?.trim() && (!author || !matchesGlobOrSubstring(author.login, rule.authorPattern)))
    return false
  return true
}

function matchesAgeCondition(item: NotificationItem, olderThanDays: number | undefined, now: number): boolean {
  if (olderThanDays === undefined || olderThanDays <= 0)
    return true
  const updatedMs = getUpdatedAtMs(item)
  return !Number.isNaN(updatedMs) && now - updatedMs > olderThanDays * MS_PER_DAY
}

function matchesMetadataConditions(item: NotificationItem, rule: CustomRule, now: number): boolean {
  if (rule.repoPattern?.trim() && !matchesGlobOrSubstring(item.repoFullName, rule.repoPattern))
    return false
  if (rule.reasons?.length && !rule.reasons.includes(item.reason))
    return false
  if (rule.readState === 'unread' && !item.unread)
    return false
  if (rule.readState === 'read' && item.unread)
    return false

  const state = item.enrichment?.state ?? 'unknown'
  if (rule.states?.length && !rule.states.includes(state))
    return false
  if (rule.titleRegex?.trim() && !matchesTitleRegex(item.title, rule.titleRegex))
    return false

  return matchesAgeCondition(item, rule.olderThanDays, now)
}

function matchesCustomRule(item: NotificationItem, rule: CustomRule, now: number): boolean {
  if (!rule.enabled || !hasAnyCondition(rule))
    return false
  return matchesMetadataConditions(item, rule, now) && matchesActorConditions(item, rule)
}

export function evaluateNotificationRules(
  item: NotificationItem,
  settings: AppSettings,
  customRules: CustomRule[],
  now = Date.now(),
): RuleMatch | null {
  if (!settings.autoDismissEnabled || item.pinned)
    return null

  const presetMatch = evaluatePresets(item, settings, now)
  if (presetMatch)
    return presetMatch

  for (const rule of customRules) {
    if (matchesCustomRule(item, rule, now)) {
      return {
        ruleId: `custom:${rule.id}`,
        ruleName: rule.name,
        action: rule.action,
      }
    }
  }

  return null
}

const STALE_REVIEW_OR_CI_RE = /^Stale (review request|CI activity) \(>(\d+)d\)$/
const OUTDATED_CI_RE = /^(Superseded|Outdated) CI run \((.+)\)$/
const SUPERSEDED_RELEASE_RE = /^Superseded by (.+)$/

export function formatRuleActionLabel(action: RuleAction, locale: ResolvedLocale = 'en'): string {
  const t = createTranslator(locale)
  return t(`ruleAction.${action}`)
}

export function formatRuleMatchName(
  ruleId: string,
  ruleName: string,
  locale: ResolvedLocale = 'en',
): string {
  if (!ruleId.startsWith('preset:'))
    return ruleName

  const t = createTranslator(locale)
  switch (ruleId) {
    case 'preset:closed-or-merged':
      return t('presetRule.closedOrMerged')
    case 'preset:dependency-bots':
      return t('presetRule.dependencyBots')
    case 'preset:pr-commit-pushed':
      return t('presetRule.prCommitPushed')
    case 'preset:ci-activity':
      return t('presetRule.ciActivity')
    case 'preset:cancelled-ci':
      return t('presetRule.cancelledCi')
    case 'preset:stale-or-resolved-approval':
      return ruleName.includes('24h')
        ? t('presetRule.staleApproval')
        : t('presetRule.resolvedApproval')
    case 'preset:stale-review-or-ci': {
      const match = STALE_REVIEW_OR_CI_RE.exec(ruleName)
      if (!match)
        return ruleName
      return match[1] === 'review request'
        ? t('presetRule.staleReview', { days: match[2] })
        : t('presetRule.staleCi', { days: match[2] })
    }
    case 'preset:outdated-ci': {
      const match = OUTDATED_CI_RE.exec(ruleName)
      if (!match)
        return ruleName
      return match[1] === 'Superseded'
        ? t('presetRule.supersededCi', { branch: match[2] })
        : t('presetRule.outdatedCi', { branch: match[2] })
    }
    case 'preset:older-releases': {
      const match = SUPERSEDED_RELEASE_RE.exec(ruleName)
      return match
        ? t('presetRule.olderReleases', { version: match[1] })
        : ruleName
    }
    default:
      return ruleName
  }
}

export {
  evaluateOutdatedCiRuns,
  getBranchHeadCacheKey,
  isCiActivityNotification,
  isCiRunOutdatedForBranchHead,
  parseCiRunTitle,
} from './ci-runs'
export { compareSemver, evaluateSupersededReleases, parseReleaseTag } from './release-tags'
