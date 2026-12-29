import type { AppSettings, CustomRule, NotificationItem } from './types'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from './constants'
import { applyOptimisticRules } from './optimistic-rules'

const NOW = Date.parse('2026-12-22T12:00:00.000Z')

function createItem(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: '1001',
    repoOwner: 'antfu',
    repoName: 'eslint-config',
    repoFullName: 'antfu/eslint-config',
    title: 'Fix lint rule',
    reason: 'subscribed',
    unread: true,
    subjectKind: 'pull_request',
    subjectNumber: 42,
    subjectUrl: 'https://github.com/antfu/eslint-config/pull/42',
    updatedAt: new Date(NOW - 1000 * 60 * 30).toISOString(),
    pinned: false,
    ...overrides,
  }
}

type SettingsOverrides = Omit<Partial<AppSettings>, 'presets'> & {
  presets?: Partial<AppSettings['presets']>
}

function createSettings(overrides: SettingsOverrides = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    dryRun: false,
    ...overrides,
    presets: {
      ...DEFAULT_SETTINGS.presets,
      ...overrides.presets,
    },
  }
}

describe('applyOptimisticRules', () => {
  it('returns an empty array for empty input', () => {
    expect(applyOptimisticRules([], createSettings(), [], NOW)).toEqual([])
  })

  it('optimistically hides items matched by markDone and unsubscribe rules', () => {
    const kept = createItem({ id: 'open-pr', title: 'Open feature PR' })
    const mergedPr = createItem({
      id: 'merged-pr',
      enrichment: {
        state: 'merged',
        participants: [],
        fetchedAt: NOW,
        updatedAt: new Date(NOW - 1000 * 60 * 30).toISOString(),
      },
    })
    const renovatePr = createItem({
      id: 'renovate-pr',
      title: 'chore(deps): update dependency vite to v8.3.8',
    })
    const unsubTarget = createItem({
      id: 'unsub-pr',
      repoFullName: 'noisy/repo',
      title: 'Auto-generated report',
    })

    const customRules: CustomRule[] = [
      {
        id: 'r-unsub',
        name: 'Mute noisy repo',
        enabled: true,
        repoPattern: 'noisy/*',
        action: 'unsubscribe',
      },
    ]

    const result = applyOptimisticRules(
      [
        kept,
        mergedPr,
        renovatePr,
        unsubTarget,
      ],
      createSettings(),
      customRules,
      NOW,
    )

    expect(result.map(item => item.id)).toEqual(['open-pr'])
    expect(result[0]).toBe(kept)
  })

  it('keeps protected repo items visible without applying auto-dismiss or markRead rules', () => {
    const protectedMerged = createItem({
      id: 'protected-merged',
      enrichment: {
        state: 'merged',
        participants: [],
        fetchedAt: NOW,
        updatedAt: new Date(NOW - 1000 * 60 * 30).toISOString(),
      },
    })
    const protectedUnread = createItem({
      id: 'protected-unread',
      repoFullName: 'docs/site',
      unread: true,
    })
    const otherMerged = createItem({
      ...protectedMerged,
      id: 'other-merged',
    })
    const customRules: CustomRule[] = [
      {
        id: 'r-read',
        name: 'Read docs updates',
        enabled: true,
        repoPattern: 'docs/*',
        action: 'markRead',
      },
    ]
    const protectedIds = new Set(['protected-merged', 'protected-unread'])

    const result = applyOptimisticRules(
      [protectedMerged, protectedUnread, otherMerged],
      createSettings(),
      customRules,
      NOW,
      protectedIds,
    )

    expect(result.map(item => item.id)).toEqual(['protected-merged', 'protected-unread'])
    expect(result[1].unread).toBe(true)
  })

  it('optimistically marks items read for custom markRead rules without mutating inputs', () => {
    const unreadMatch = Object.freeze(createItem({
      id: 'read-me',
      repoFullName: 'docs/site',
      unread: true,
      dryRunMatch: {
        ruleId: 'custom:r-read',
        ruleName: 'Read docs updates',
        action: 'markRead',
      },
    }))
    const alreadyReadMatch = Object.freeze(createItem({
      id: 'already-read',
      repoFullName: 'docs/site',
      unread: false,
    }))
    const untouched = Object.freeze(createItem({
      id: 'untouched',
      repoFullName: 'antfu/eslint-config',
      unread: true,
    }))

    const customRules: CustomRule[] = [
      {
        id: 'r-read',
        name: 'Read docs updates',
        enabled: true,
        repoPattern: 'docs/*',
        action: 'markRead',
      },
    ]

    const input = Object.freeze([unreadMatch, alreadyReadMatch, untouched])
    const result = applyOptimisticRules(input, createSettings(), customRules, NOW)

    expect(result.map(item => item.id)).toEqual(['read-me', 'already-read', 'untouched'])
    expect(result[0].unread).toBe(false)
    expect(result[0].dryRunMatch).toBeUndefined()
    expect(unreadMatch.unread).toBe(true)
    expect(unreadMatch.dryRunMatch).toBeDefined()
    expect(result[1]).toBe(alreadyReadMatch)
    expect(result[2]).toBe(untouched)
  })

  it('optimistically hides superseded releases while respecting pinned bypass and pinned superseders', () => {
    const olderUnpinned = createItem({
      id: 'rel-1',
      subjectKind: 'release',
      title: 'v1.0.0',
      subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v1.0.0',
    })
    const olderPinned = createItem({
      id: 'rel-2-pinned',
      subjectKind: 'release',
      title: 'v1.1.0',
      subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v1.1.0',
      pinned: true,
    })
    const latestPinned = createItem({
      id: 'rel-3-pinned',
      subjectKind: 'release',
      title: 'v2.0.0',
      subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v2.0.0',
      pinned: true,
    })

    const result = applyOptimisticRules(
      [olderUnpinned, olderPinned, latestPinned],
      createSettings(),
      [],
      NOW,
    )

    expect(result.map(item => item.id)).toEqual(['rel-2-pinned', 'rel-3-pinned'])
    expect(result[0]).toBe(olderPinned)
    expect(result[1]).toBe(latestPinned)
  })

  it('optimistically hides superseded CI runs while respecting pinned bypass and pinned superseders', () => {
    const olderCi = createItem({
      id: 'ci-old',
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'CI workflow run failed for main branch',
      updatedAt: new Date(NOW - 1000 * 60 * 60).toISOString(),
    })
    const olderPinnedCi = createItem({
      id: 'ci-old-pinned',
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'CI workflow run failed for main branch',
      updatedAt: new Date(NOW - 1000 * 60 * 30).toISOString(),
      pinned: true,
    })
    const latestPinnedCi = createItem({
      id: 'ci-latest-pinned',
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'CI workflow run succeeded for main branch',
      updatedAt: new Date(NOW - 1000 * 60 * 5).toISOString(),
      pinned: true,
    })

    const settings = createSettings({
      presets: {
        ciActivity: false,
        cancelledCi: false,
        staleReviewOrCi: false,
        outdatedCi: true,
      },
    })

    const result = applyOptimisticRules(
      [olderCi, olderPinnedCi, latestPinnedCi],
      settings,
      [],
      NOW,
    )

    expect(result.map(item => item.id)).toEqual(['ci-old-pinned', 'ci-latest-pinned'])
  })

  it('respects pinned bypass for single-item presets and custom rules', () => {
    const pinnedMerged = createItem({
      id: 'pinned-merged',
      pinned: true,
      unread: true,
      enrichment: {
        state: 'merged',
        participants: [],
        fetchedAt: NOW,
        updatedAt: new Date(NOW).toISOString(),
      },
      dryRunMatch: {
        ruleId: 'preset:closed-or-merged',
        ruleName: 'Closed / merged',
        action: 'markDone',
      },
    })
    const pinnedCustomRead = createItem({
      id: 'pinned-read',
      repoFullName: 'docs/site',
      pinned: true,
      unread: true,
    })

    const customRules: CustomRule[] = [
      {
        id: 'r-read',
        name: 'Read docs',
        enabled: true,
        repoPattern: 'docs/*',
        action: 'markRead',
      },
    ]

    const result = applyOptimisticRules(
      [pinnedMerged, pinnedCustomRead],
      createSettings(),
      customRules,
      NOW,
    )

    expect(result.map(item => item.id)).toEqual(['pinned-merged', 'pinned-read'])
    expect(result[0].unread).toBe(true)
    expect(result[0].dryRunMatch).toBeUndefined()
    expect(result[1].unread).toBe(true)
    expect(result[1]).toBe(pinnedCustomRead)
  })

  it('keeps all items and updates dryRunMatch immediately in dry-run mode', () => {
    const botPr = createItem({
      id: 'bot-pr',
      title: 'chore(deps): update dependency vite to v8.3.8',
    })
    const readTarget = createItem({
      id: 'read-target',
      repoFullName: 'docs/site',
      unread: true,
    })
    const staleBadge = createItem({
      id: 'stale-badge',
      title: 'Regular open PR',
      dryRunMatch: {
        ruleId: 'preset:dependency-bots',
        ruleName: 'Renovate / Dependabot PR',
        action: 'markDone',
      },
    })
    const olderRel = createItem({
      id: 'rel-1',
      subjectKind: 'release',
      title: 'v1.0.0',
      subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v1.0.0',
    })
    const newerRel = createItem({
      id: 'rel-2',
      subjectKind: 'release',
      title: 'v2.0.0',
      subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v2.0.0',
    })

    const customRules: CustomRule[] = [
      {
        id: 'r-read',
        name: 'Read docs',
        enabled: true,
        repoPattern: 'docs/*',
        action: 'markRead',
      },
    ]

    const result = applyOptimisticRules(
      [
        botPr,
        readTarget,
        staleBadge,
        olderRel,
        newerRel,
      ],
      createSettings({ dryRun: true }),
      customRules,
      NOW,
    )

    expect(result).toHaveLength(5)
    expect(result[0].dryRunMatch).toEqual({
      ruleId: 'preset:dependency-bots',
      ruleName: 'Renovate / Dependabot PR',
      action: 'markDone',
    })
    expect(result[1].unread).toBe(true)
    expect(result[1].dryRunMatch).toEqual({
      ruleId: 'custom:r-read',
      ruleName: 'Read docs',
      action: 'markRead',
    })
    expect(result[2].dryRunMatch).toBeUndefined()
    expect(result[3].dryRunMatch).toEqual({
      ruleId: 'preset:older-releases',
      ruleName: 'Superseded by v2.0.0',
      action: 'markDone',
    })
    expect(result[4].dryRunMatch).toBeUndefined()
    expect(result[4]).toBe(newerRel)
  })

  it('preserves server branch-head outdated-ci dryRunMatch only while outdatedCi is active and item is unpinned', () => {
    const branchHeadOutdated = createItem({
      id: 'ci-branch-head',
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'CI workflow run failed for main branch',
      dryRunMatch: {
        ruleId: 'preset:outdated-ci',
        ruleName: 'Outdated CI run (main)',
        action: 'markDone',
      },
    })

    const activeSettings = createSettings({
      dryRun: true,
      presets: {
        ciActivity: false,
        cancelledCi: false,
        staleReviewOrCi: false,
        outdatedCi: true,
      },
    })
    expect(applyOptimisticRules([branchHeadOutdated], activeSettings, [], NOW)[0]).toBe(branchHeadOutdated)

    const disabledSettings = createSettings({
      dryRun: true,
      presets: {
        ciActivity: false,
        cancelledCi: false,
        staleReviewOrCi: false,
        outdatedCi: false,
      },
    })
    expect(applyOptimisticRules([branchHeadOutdated], disabledSettings, [], NOW)[0].dryRunMatch).toBeUndefined()

    const pinnedItem = { ...branchHeadOutdated, pinned: true }
    expect(applyOptimisticRules([pinnedItem], activeSettings, [], NOW)[0].dryRunMatch).toBeUndefined()
  })

  it('passes items through unchanged and clears stale dryRunMatch when autoDismissEnabled is false', () => {
    const clean = Object.freeze(createItem({ id: 'clean' }))
    const withStaleDryRun = Object.freeze(createItem({
      id: 'with-stale',
      title: 'chore(deps): update dependency vite to v8.3.8',
      dryRunMatch: {
        ruleId: 'preset:dependency-bots',
        ruleName: 'Renovate / Dependabot PR',
        action: 'markDone',
      },
    }))

    const disabled = createSettings({ autoDismissEnabled: false })
    const result = applyOptimisticRules([clean, withStaleDryRun], disabled, [], NOW)

    expect(result).toHaveLength(2)
    expect(result[0]).toBe(clean)
    expect(result[1].dryRunMatch).toBeUndefined()
    expect(withStaleDryRun.dryRunMatch).toBeDefined()
  })

  it('defaults DEFAULT_SETTINGS to dry-run preview without hiding items', () => {
    const botPr = createItem({
      id: 'bot-default',
      title: 'chore(deps): update dependency vite to v8.3.8',
    })

    const result = applyOptimisticRules([botPr], DEFAULT_SETTINGS, [], NOW)
    expect(result).toHaveLength(1)
    expect(result[0].dryRunMatch?.ruleId).toBe('preset:dependency-bots')
  })

  it('handles 1,500 notifications cleanly in a single pass', () => {
    const items: NotificationItem[] = Array.from({ length: 1500 }, (_, i) =>
      createItem({
        id: `n-${i}`,
        title: i % 3 === 0
          ? 'chore(deps): update dependency vite to v8.3.8'
          : `Feature PR #${i}`,
      }))

    const result = applyOptimisticRules(items, createSettings(), [], NOW)
    expect(result).toHaveLength(1000)
  })
})
