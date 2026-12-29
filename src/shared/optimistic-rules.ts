import type { AppSettings, CustomRule, NotificationItem, RuleMatch } from './types'
import {
  evaluateNotificationRules,
  evaluateOutdatedCiRuns,
  evaluateSupersededReleases,
  isCiActivityNotification,
} from './rules'

function ruleMatchesEqual(a: RuleMatch | undefined, b: RuleMatch | undefined): boolean {
  if (a === b)
    return true
  if (!a || !b)
    return false
  return a.ruleId === b.ruleId && a.ruleName === b.ruleName && a.action === b.action
}

function clearStaleDryRunMatches(items: readonly NotificationItem[]): NotificationItem[] {
  let hasStale = false
  for (const item of items) {
    if (item.dryRunMatch !== undefined) {
      hasStale = true
      break
    }
  }
  if (!hasStale)
    return [...items]
  return items.map(item => (item.dryRunMatch !== undefined
    ? { ...item, dryRunMatch: undefined }
    : item))
}

function shouldPreserveBranchHeadDryRunMatch(
  item: NotificationItem,
  settings: AppSettings,
): boolean {
  return Boolean(
    !item.pinned
    && settings.presets.outdatedCi
    && !settings.presets.ciActivity
    && isCiActivityNotification(item)
    && item.dryRunMatch?.ruleId === 'preset:outdated-ci'
    && item.dryRunMatch.ruleName.startsWith('Outdated CI run ('),
  )
}

function applyDryRunItem(
  item: NotificationItem,
  match: RuleMatch | null,
  settings: AppSettings,
): NotificationItem {
  const nextDryRunMatch = match
    ?? (shouldPreserveBranchHeadDryRunMatch(item, settings)
      ? item.dryRunMatch
      : undefined)
  if (ruleMatchesEqual(item.dryRunMatch, nextDryRunMatch))
    return item
  return { ...item, dryRunMatch: nextDryRunMatch }
}

function applyLiveItem(
  item: NotificationItem,
  match: RuleMatch | null,
): NotificationItem | null {
  if (match && (match.action === 'markDone' || match.action === 'unsubscribe'))
    return null

  const nextUnread = match?.action === 'markRead'
    ? false
    : item.unread
  if (nextUnread === item.unread && item.dryRunMatch === undefined)
    return item
  return {
    ...item,
    unread: nextUnread,
    dryRunMatch: undefined,
  }
}

export function applyOptimisticRules(
  items: readonly NotificationItem[],
  settings: AppSettings,
  customRules: CustomRule[],
  now = Date.now(),
  protectedItemIds?: ReadonlySet<string>,
): NotificationItem[] {
  if (items.length === 0)
    return []

  if (!settings.autoDismissEnabled)
    return clearStaleDryRunMatches(items)

  const supersededReleases = settings.presets.olderReleases
    ? evaluateSupersededReleases(items, settings)
    : undefined
  const outdatedCi = settings.presets.outdatedCi && !settings.presets.ciActivity
    ? evaluateOutdatedCiRuns(items, settings)
    : undefined

  const result: NotificationItem[] = []
  for (const item of items) {
    const rawMatch = item.pinned
      ? null
      : (
          evaluateNotificationRules(item, settings, customRules, now)
          ?? supersededReleases?.get(item.id)
          ?? outdatedCi?.get(item.id)
          ?? null
        )
    const match = !settings.dryRun && protectedItemIds?.has(item.id)
      ? null
      : rawMatch

    if (settings.dryRun) {
      result.push(applyDryRunItem(item, match, settings))
      continue
    }

    const nextItem = applyLiveItem(item, match)
    if (nextItem)
      result.push(nextItem)
  }

  return result
}
