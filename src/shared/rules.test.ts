import type { AppSettings, BranchHeadInfo, CustomRule, NotificationItem } from './types'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, MS_PER_DAY } from './constants'
import {
  compareSemver,
  evaluateNotificationRules,
  evaluateOutdatedCiRuns,
  evaluateSupersededReleases,
  formatRuleActionLabel,
  formatRuleMatchName,
  getBranchHeadCacheKey,
  isCiRunOutdatedForBranchHead,
  parseCiRunTitle,
  parseReleaseTag,
} from './rules'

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
    ...overrides,
    presets: {
      ...DEFAULT_SETTINGS.presets,
      ...overrides.presets,
    },
  }
}

describe('evaluateNotificationRules', () => {
  it('bypasses all rules when pinned', () => {
    const item = createItem({
      pinned: true,
      unread: false,
      enrichment: {
        state: 'merged',
        participants: [],
        fetchedAt: NOW,
        updatedAt: new Date(NOW).toISOString(),
      },
    })
    expect(evaluateNotificationRules(item, createSettings(), [], NOW)).toBeNull()
  })

  it('bypasses all rules when autoDismissEnabled is false', () => {
    const item = createItem({
      unread: false,
      enrichment: {
        state: 'closed',
        participants: [],
        fetchedAt: NOW,
        updatedAt: new Date(NOW).toISOString(),
      },
    })
    expect(evaluateNotificationRules(item, createSettings({ autoDismissEnabled: false }), [], NOW)).toBeNull()
  })

  it('auto-dismisses closed/merged PRs and issues across reasons except unread direct mentions', () => {
    const createEnriched = (
      state: 'closed' | 'merged' | 'open' | 'draft',
      overrides: Partial<NotificationItem> = {},
    ): NotificationItem => createItem({
      ...overrides,
      enrichment: {
        state,
        participants: [],
        fetchedAt: NOW,
        updatedAt: new Date(NOW).toISOString(),
      },
    })

    const expectedMatch = {
      ruleId: 'preset:closed-or-merged',
      ruleName: 'Closed / merged',
      action: 'markDone',
    }

    const autoDismissReasons = [
      'subscribed',
      'comment',
      'author',
      'team_mention',
      'review_requested',
    ] as const

    // Merged & closed PRs and closed issues across subscribed, comment, author, team_mention, review_requested (read & unread)
    for (const reason of autoDismissReasons) {
      for (const unread of [true, false]) {
        expect(
          evaluateNotificationRules(createEnriched('merged', { subjectKind: 'pull_request', reason, unread }), createSettings(), [], NOW),
        ).toEqual(expectedMatch)
        expect(
          evaluateNotificationRules(createEnriched('closed', { subjectKind: 'pull_request', reason, unread }), createSettings(), [], NOW),
        ).toEqual(expectedMatch)
        expect(
          evaluateNotificationRules(createEnriched('closed', { subjectKind: 'issue', reason, unread }), createSettings(), [], NOW),
        ).toEqual(expectedMatch)
      }
    }

    // Already-read direct mention on closed/merged is auto-dismissed
    expect(
      evaluateNotificationRules(createEnriched('closed', { reason: 'mention', unread: false }), createSettings(), [], NOW),
    ).toEqual(expectedMatch)
    expect(
      evaluateNotificationRules(createEnriched('merged', { reason: 'mention', unread: false }), createSettings(), [], NOW),
    ).toEqual(expectedMatch)

    // Unread direct mention on closed/merged is preserved
    expect(
      evaluateNotificationRules(createEnriched('closed', { reason: 'mention', unread: true }), createSettings(), [], NOW),
    ).toBeNull()
    expect(
      evaluateNotificationRules(createEnriched('merged', { reason: 'mention', unread: true }), createSettings(), [], NOW),
    ).toBeNull()

    // Open / draft items are not dismissed by closedOrMerged
    expect(
      evaluateNotificationRules(createEnriched('open', { reason: 'author', unread: true }), createSettings(), [], NOW),
    ).toBeNull()
    expect(
      evaluateNotificationRules(createEnriched('draft', { reason: 'comment', unread: false }), createSettings(), [], NOW),
    ).toBeNull()

    // Respects pinned bypass, preset toggle, autoDismissEnabled, and dryRun
    const unreadMergedAuthor = createEnriched('merged', { reason: 'author', unread: true })
    expect(
      evaluateNotificationRules({ ...unreadMergedAuthor, pinned: true }, createSettings(), [], NOW),
    ).toBeNull()
    const presetDisabled = createSettings({
      presets: { closedOrMerged: false },
    })
    expect(
      evaluateNotificationRules(unreadMergedAuthor, presetDisabled, [], NOW),
    ).toBeNull()
    expect(
      evaluateNotificationRules(unreadMergedAuthor, createSettings({ autoDismissEnabled: false }), [], NOW),
    ).toBeNull()
    expect(
      evaluateNotificationRules(unreadMergedAuthor, createSettings({ dryRun: true }), [], NOW),
    ).toEqual(expectedMatch)
  })

  it('auto-dismisses Renovate and Dependabot PRs when not participating', () => {
    const renovateTitle = createItem({
      title: 'chore(deps): update dependency vite to v8.3.8',
      reason: 'subscribed',
    })
    expect(evaluateNotificationRules(renovateTitle, createSettings(), [], NOW)?.ruleId).toBe('preset:dependency-bots')

    const dependabotAuthor = createItem({
      title: 'Bump tar from 6 to 7',
      reason: 'subscribed',
      enrichment: {
        state: 'open',
        author: { login: 'dependabot[bot]', isBot: true },
        participants: [],
        fetchedAt: NOW,
        updatedAt: new Date(NOW).toISOString(),
      },
    })
    expect(evaluateNotificationRules(dependabotAuthor, createSettings(), [], NOW)?.ruleId).toBe('preset:dependency-bots')

    const participatingOnRenovate = createItem({
      title: 'chore(deps): update dependency vite to v8.3.8',
      reason: 'mention',
    })
    expect(evaluateNotificationRules(participatingOnRenovate, createSettings(), [], NOW)).toBeNull()
  })

  it('auto-dismisses PR commit push notifications', () => {
    const filesUrl = createItem({
      subjectUrl: 'https://github.com/antfu/eslint-config/pull/42/files/abc123',
    })
    expect(evaluateNotificationRules(filesUrl, createSettings(), [], NOW)?.ruleId).toBe('preset:pr-commit-pushed')

    const silentPush = createItem({
      reason: 'subscribed',
      lastReadAt: new Date(NOW - 1000 * 60 * 60).toISOString(),
      latestCommentUrl: undefined,
    })
    expect(evaluateNotificationRules(silentPush, createSettings(), [], NOW)?.ruleId).toBe('preset:pr-commit-pushed')
  })

  it('auto-dismisses cancelled CI workflow notifications', () => {
    const cancelled = createItem({
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'CI workflow run cancelled for main branch',
    })
    expect(evaluateNotificationRules(cancelled, createSettings(), [], NOW)?.ruleId).toBe('preset:cancelled-ci')
  })

  it('auto-dismisses CI activity and CheckSuite notifications regardless of read state or outcome', () => {
    const failedRead = createItem({
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'ecosystem-playground workflow run failed for main branch',
      unread: false,
      updatedAt: new Date(NOW - 1000 * 60 * 60 * 19).toISOString(),
    })
    expect(evaluateNotificationRules(failedRead, createSettings(), [], NOW)).toEqual({
      ruleId: 'preset:ci-activity',
      ruleName: 'CI activity',
      action: 'markDone',
    })

    const failedUnread = createItem({
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'CI workflow run failed for main branch',
      unread: true,
    })
    expect(evaluateNotificationRules(failedUnread, createSettings(), [], NOW)?.ruleId).toBe('preset:ci-activity')

    const succeeded = createItem({
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'CI workflow run succeeded for main branch',
      unread: true,
    })
    expect(evaluateNotificationRules(succeeded, createSettings(), [], NOW)?.ruleId).toBe('preset:ci-activity')

    const checkSuiteOnly = createItem({
      subjectKind: 'check_suite',
      reason: 'subscribed',
      title: 'Workflow run failed for main branch',
      unread: true,
    })
    expect(evaluateNotificationRules(checkSuiteOnly, createSettings(), [], NOW)?.ruleId).toBe('preset:ci-activity')

    const ciReasonOnly = createItem({
      subjectKind: 'other',
      reason: 'ci_activity',
      title: 'Build failed on main',
      unread: false,
    })
    expect(evaluateNotificationRules(ciReasonOnly, createSettings(), [], NOW)?.ruleId).toBe('preset:ci-activity')

    const cancelledWithCancelledPresetOff = createItem({
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'CI workflow run cancelled for main branch',
    })
    expect(
      evaluateNotificationRules(
        cancelledWithCancelledPresetOff,
        createSettings({
          presets: { cancelledCi: false },
        }),
        [],
        NOW,
      )?.ruleId,
    ).toBe('preset:ci-activity')

    const pinnedCi = createItem({
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'ecosystem-playground workflow run failed for main branch',
      pinned: true,
    })
    expect(evaluateNotificationRules(pinnedCi, createSettings(), [], NOW)).toBeNull()

    expect(
      evaluateNotificationRules(failedRead, createSettings({ autoDismissEnabled: false }), [], NOW),
    ).toBeNull()

    expect(
      evaluateNotificationRules(failedRead, createSettings({ dryRun: true }), [], NOW)?.ruleId,
    ).toBe('preset:ci-activity')
  })

  it('falls back to cancelledCi and staleReviewOrCi when ciActivity preset is disabled', () => {
    const ciDisabled = createSettings({
      presets: { ciActivity: false },
    })

    const cancelled = createItem({
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'CI workflow run cancelled for main branch',
    })
    expect(evaluateNotificationRules(cancelled, ciDisabled, [], NOW)?.ruleId).toBe('preset:cancelled-ci')

    const freshFailed = createItem({
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'ecosystem-playground workflow run failed for main branch',
      unread: false,
      updatedAt: new Date(NOW - 1000 * 60 * 60 * 19).toISOString(),
    })
    expect(evaluateNotificationRules(freshFailed, ciDisabled, [], NOW)).toBeNull()

    const staleFailed = createItem({
      subjectKind: 'check_suite',
      reason: 'ci_activity',
      title: 'ecosystem-playground workflow run failed for main branch',
      updatedAt: new Date(NOW - 3 * MS_PER_DAY).toISOString(),
    })
    expect(evaluateNotificationRules(staleFailed, ciDisabled, [], NOW)?.ruleId).toBe('preset:stale-review-or-ci')
  })

  it('auto-dismisses stale review requests and CI activity older than configured days', () => {
    const staleReview = createItem({
      reason: 'review_requested',
      updatedAt: new Date(NOW - 3 * MS_PER_DAY).toISOString(),
    })
    expect(evaluateNotificationRules(staleReview, createSettings(), [], NOW)?.ruleId).toBe('preset:stale-review-or-ci')

    const freshReview = createItem({
      reason: 'review_requested',
      updatedAt: new Date(NOW - 1 * MS_PER_DAY).toISOString(),
    })
    expect(evaluateNotificationRules(freshReview, createSettings(), [], NOW)).toBeNull()
  })

  it('auto-dismisses approval_requested notifications older than 24h (read & unread) or already resolved', () => {
    const staleUnreadApproval = createItem({
      repoOwner: 'vite-pwa',
      repoName: 'astro',
      repoFullName: 'vite-pwa/astro',
      title: 'github-actions[bot] requested your review to deploy to an environment',
      reason: 'approval_requested',
      unread: true,
      subjectKind: 'other',
      subjectNumber: undefined,
      subjectUrl: 'https://github.com/vite-pwa/astro/actions/runs/100',
      updatedAt: new Date(NOW - MS_PER_DAY).toISOString(),
    })
    expect(evaluateNotificationRules(staleUnreadApproval, createSettings(), [], NOW)).toEqual({
      ruleId: 'preset:stale-or-resolved-approval',
      ruleName: 'Stale approval request (>24h)',
      action: 'markDone',
    })

    const staleReadApproval = {
      ...staleUnreadApproval,
      unread: false,
      updatedAt: new Date(NOW - 30 * MS_PER_DAY).toISOString(),
    }
    expect(evaluateNotificationRules(staleReadApproval, createSettings(), [], NOW)?.ruleId).toBe('preset:stale-or-resolved-approval')

    const freshWaitingApproval = {
      ...staleUnreadApproval,
      updatedAt: new Date(NOW - 1000 * 60 * 60 * 12).toISOString(),
      enrichment: {
        state: 'unknown' as const,
        participants: [],
        approvalStatus: 'waiting' as const,
        fetchedAt: NOW,
        updatedAt: new Date(NOW - 1000 * 60 * 60 * 12).toISOString(),
      },
    }
    expect(evaluateNotificationRules(freshWaitingApproval, createSettings(), [], NOW)).toBeNull()

    // Even when subjectKind is check_suite, a fresh waiting approval request must NOT be dismissed by ciActivity
    const freshCheckSuiteApproval = {
      ...freshWaitingApproval,
      subjectKind: 'check_suite' as const,
    }
    expect(evaluateNotificationRules(freshCheckSuiteApproval, createSettings(), [], NOW)).toBeNull()

    // Fresh approval without enrichment (e.g. URL lacked run ID or API returned 403/404) stays in inbox
    const freshUnenrichedApproval = {
      ...freshWaitingApproval,
      enrichment: undefined,
    }
    expect(evaluateNotificationRules(freshUnenrichedApproval, createSettings(), [], NOW)).toBeNull()

    // Fresh approval already resolved / approved -> auto-dismissed
    const freshResolvedApproval = {
      ...freshWaitingApproval,
      enrichment: {
        ...freshWaitingApproval.enrichment,
        approvalStatus: 'resolved' as const,
      },
    }
    expect(evaluateNotificationRules(freshResolvedApproval, createSettings(), [], NOW)).toEqual({
      ruleId: 'preset:stale-or-resolved-approval',
      ruleName: 'Resolved approval request',
      action: 'markDone',
    })

    // Pinned, autoDismissEnabled: false, and preset disabled all bypass the rule
    expect(evaluateNotificationRules({ ...staleUnreadApproval, pinned: true }, createSettings(), [], NOW)).toBeNull()
    expect(evaluateNotificationRules({ ...freshResolvedApproval, pinned: true }, createSettings(), [], NOW)).toBeNull()
    expect(evaluateNotificationRules(staleUnreadApproval, createSettings({ autoDismissEnabled: false }), [], NOW)).toBeNull()
    expect(evaluateNotificationRules(freshResolvedApproval, createSettings({ autoDismissEnabled: false }), [], NOW)).toBeNull()
    expect(evaluateNotificationRules(
      staleUnreadApproval,
      createSettings({
        presets: { staleOrResolvedApprovals: false },
      }),
      [],
      NOW,
    )).toBeNull()
    expect(evaluateNotificationRules(
      freshResolvedApproval,
      createSettings({
        presets: { staleOrResolvedApprovals: false },
      }),
      [],
      NOW,
    )).toBeNull()

    // Dry-run still returns the match for badge rendering
    expect(evaluateNotificationRules(staleUnreadApproval, createSettings({ dryRun: true }), [], NOW)?.ruleId)
      .toBe('preset:stale-or-resolved-approval')
    expect(evaluateNotificationRules(freshResolvedApproval, createSettings({ dryRun: true }), [], NOW)?.ruleId)
      .toBe('preset:stale-or-resolved-approval')
  })

  it('evaluates custom rules with repo glob, bot flag, regex, and action', () => {
    const rules: CustomRule[] = [
      {
        id: 'mute-release-prs',
        name: 'Mute release-please',
        enabled: true,
        repoPattern: 'antfu/*',
        isBotAuthor: true,
        titleRegex: '^chore\\(main\\): release',
        action: 'unsubscribe',
      },
    ]

    const item = createItem({
      title: 'chore(main): release 1.2.0',
      reason: 'subscribed',
      enrichment: {
        state: 'open',
        author: { login: 'release-please[bot]', isBot: true },
        participants: [],
        fetchedAt: NOW,
        updatedAt: new Date(NOW).toISOString(),
      },
    })

    const match = evaluateNotificationRules(item, createSettings(), rules, NOW)
    expect(match).toEqual({
      ruleId: 'custom:mute-release-prs',
      ruleName: 'Mute release-please',
      action: 'unsubscribe',
    })
  })
})

function createReleaseItem(
  id: string,
  title: string,
  overrides: Partial<NotificationItem> = {},
): NotificationItem {
  return createItem({
    id,
    title,
    reason: 'subscribed',
    subjectKind: 'release',
    subjectNumber: undefined,
    subjectUrl: `https://github.com/antfu/eslint-config/releases`,
    ...overrides,
  })
}

describe('parseReleaseTag & compareSemver', () => {
  it('parses standard, prerelease, release-prefixed, and monorepo scoped tags', () => {
    expect(parseReleaseTag('v0.9.2')).toEqual({
      packageScope: '',
      major: 0,
      minor: 9,
      patch: 2,
      prerelease: [],
      displayVersion: 'v0.9.2',
    })
    expect(parseReleaseTag('0.9.2')?.packageScope).toBe('')
    expect(parseReleaseTag('v1.2.3-beta.1')).toMatchObject({
      packageScope: '',
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', 1],
    })
    expect(parseReleaseTag('@scope/a@1.2.0')).toMatchObject({
      packageScope: '@scope/a',
      major: 1,
      minor: 2,
      patch: 0,
    })
    expect(parseReleaseTag('pkg-a-v1.2.0')).toMatchObject({
      packageScope: 'pkg-a',
      major: 1,
      minor: 2,
      patch: 0,
    })
    expect(parseReleaseTag('pkg-a/v1.2.0')).toMatchObject({
      packageScope: 'pkg-a',
      major: 1,
      minor: 2,
      patch: 0,
    })
    expect(parseReleaseTag('Release v1.2.3', true)).toMatchObject({
      packageScope: '',
      major: 1,
      minor: 2,
      patch: 3,
    })
    expect(parseReleaseTag('v1.2.3 - Big update', true)).toMatchObject({
      packageScope: '',
      major: 1,
      minor: 2,
      patch: 3,
    })
    expect(parseReleaseTag('Nightly build 2026-12-22', true)).toBeNull()
    expect(parseReleaseTag('Migrating from v1.0.0 to v2.0.0', true)).toBeNull()
  })

  it('compares semver precedence accurately including numeric and prerelease identifiers', () => {
    const v = (tag: string) => parseReleaseTag(tag)!
    expect(compareSemver(v('v0.10.0'), v('v0.9.9'))).toBeGreaterThan(0)
    expect(compareSemver(v('v0.9.2'), v('v0.9.1'))).toBeGreaterThan(0)
    expect(compareSemver(v('v1.0.0'), v('v1.0.0-beta.2'))).toBeGreaterThan(0)
    expect(compareSemver(v('v1.0.0-beta.10'), v('v1.0.0-beta.2'))).toBeGreaterThan(0)
    expect(compareSemver(v('v1.0.0-alpha.1'), v('v1.0.0-alpha'))).toBeGreaterThan(0)
    expect(compareSemver(v('v1.0.0-alpha'), v('v1.0.0-1'))).toBeGreaterThan(0)
    expect(compareSemver(v('v1.0.0+build.1'), v('v1.0.0+build.2'))).toBe(0)
  })
})

describe('evaluateSupersededReleases', () => {
  it('dismisses older releases (v0.9.1, v0.9.0) while keeping latest (v0.9.2)', () => {
    const items = [
      createReleaseItem('r2', 'v0.9.2'),
      createReleaseItem('r1', 'v0.9.1'),
      createReleaseItem('r0', 'v0.9.0'),
    ]

    const matches = evaluateSupersededReleases(items, createSettings())
    expect(Array.from(matches.keys()).sort()).toEqual(['r0', 'r1'])
    expect(matches.get('r1')).toEqual({
      ruleId: 'preset:older-releases',
      ruleName: 'Superseded by v0.9.2',
      action: 'markDone',
    })
    expect(matches.get('r0')).toEqual({
      ruleId: 'preset:older-releases',
      ruleName: 'Superseded by v0.9.2',
      action: 'markDone',
    })
  })

  it('orders multi-digit minor versions correctly (v0.10.0 > v0.9.2)', () => {
    const items = [
      createReleaseItem('r1', 'v0.9.2'),
      createReleaseItem('r2', 'v0.10.0'),
    ]

    const matches = evaluateSupersededReleases(items, createSettings())
    expect(Array.from(matches.keys())).toEqual(['r1'])
    expect(matches.get('r1')?.ruleName).toBe('Superseded by v0.10.0')
  })

  it('groups monorepo package tags separately so unrelated packages do not dismiss each other', () => {
    const items = [
      createReleaseItem('a-new', '@scope/a@1.2.0'),
      createReleaseItem('a-old', '@scope/a@1.1.0'),
      createReleaseItem('b-only', '@scope/b@0.5.0'),
      createReleaseItem('dash-a-new', 'pkg-a-v1.2.0'),
      createReleaseItem('dash-a-old', 'pkg-a-v1.1.0'),
      createReleaseItem('dash-b-only', 'pkg-b-v0.5.0'),
      createReleaseItem('slash-a-new', 'pkg-c/v2.0.0'),
      createReleaseItem('slash-a-old', 'pkg-c/v1.9.0'),
      createReleaseItem('slash-b-only', 'pkg-d/v0.1.0'),
    ]

    const matches = evaluateSupersededReleases(items, createSettings())
    expect(Array.from(matches.keys()).sort()).toEqual(['a-old', 'dash-a-old', 'slash-a-old'])
  })

  it('extracts canonical tag from subjectUrl when title differs from tag', () => {
    const items = [
      createReleaseItem('new', 'Autumn Update', {
        subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v1.2.0',
      }),
      createReleaseItem('old', 'Summer Update', {
        subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/v1.1.0',
      }),
      createReleaseItem('scoped-new', 'Scoped Release A', {
        subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/%40scope%2Fpkg%402.0.0',
      }),
      createReleaseItem('scoped-old', 'Scoped Release A Old', {
        subjectUrl: 'https://github.com/antfu/eslint-config/releases/tag/%40scope%2Fpkg%401.9.0',
      }),
    ]

    const matches = evaluateSupersededReleases(items, createSettings())
    expect(Array.from(matches.keys()).sort()).toEqual(['old', 'scoped-old'])
    expect(matches.get('old')?.ruleName).toBe('Superseded by v1.2.0')
    expect(matches.get('scoped-old')?.ruleName).toBe('Superseded by 2.0.0')
  })

  it('keeps latest stable safe from newer prereleases while superseding older prereleases', () => {
    const items = [
      createReleaseItem('alpha2', 'v2.0.0-alpha.2'),
      createReleaseItem('alpha1', 'v2.0.0-alpha.1'),
      createReleaseItem('stable-latest', 'v1.9.0'),
      createReleaseItem('stable-old', 'v1.8.0'),
    ]

    const matches = evaluateSupersededReleases(items, createSettings())
    expect(Array.from(matches.keys()).sort()).toEqual(['alpha1', 'stable-old'])
    expect(matches.get('alpha1')?.ruleName).toBe('Superseded by v2.0.0-alpha.2')
    expect(matches.get('stable-old')?.ruleName).toBe('Superseded by v1.9.0')

    // Once stable v2.0.0 ships, it supersedes both v2.0.0-alpha.2 and v1.9.0
    const withStable2 = [
      createReleaseItem('stable2', 'v2.0.0'),
      ...items,
    ]
    const matches2 = evaluateSupersededReleases(withStable2, createSettings())
    expect(Array.from(matches2.keys()).sort()).toEqual([
      'alpha1',
      'alpha2',
      'stable-latest',
      'stable-old',
    ])
    expect(matches2.get('alpha2')?.ruleName).toBe('Superseded by v2.0.0')
    expect(matches2.get('stable-latest')?.ruleName).toBe('Superseded by v2.0.0')
  })

  it('respects pinned bypass while allowing a pinned newer release to supersede unpinned older releases', () => {
    const items = [
      createReleaseItem('latest-pinned', 'v0.9.2', { pinned: true }),
      createReleaseItem('mid-pinned', 'v0.9.1', { pinned: true }),
      createReleaseItem('old-unpinned', 'v0.9.0', { pinned: false }),
    ]

    const matches = evaluateSupersededReleases(items, createSettings())
    expect(Array.from(matches.keys())).toEqual(['old-unpinned'])
    expect(matches.get('old-unpinned')?.ruleName).toBe('Superseded by v0.9.2')
  })

  it('ignores non-release items, different repos, non-semver releases, and disabled settings', () => {
    const items = [
      createReleaseItem('r-other-repo', 'v0.9.2', { repoFullName: 'antfu/unocss', repoName: 'unocss' }),
      createReleaseItem('r-main', 'v0.9.1'),
      createReleaseItem('r-non-semver-1', 'Autumn Release'),
      createReleaseItem('r-non-semver-2', 'Nightly build 2026-12-22'),
      createItem({ id: 'issue-old', title: 'v0.9.0', subjectKind: 'issue' }),
      createItem({ id: 'issue-new', title: 'v0.9.9', subjectKind: 'issue' }),
    ]

    expect(evaluateSupersededReleases(items, createSettings()).size).toBe(0)

    const comparable = [
      createReleaseItem('r2', 'v0.9.2'),
      createReleaseItem('r1', 'v0.9.1'),
    ]
    expect(evaluateSupersededReleases(comparable, createSettings({ autoDismissEnabled: false })).size).toBe(0)
    expect(evaluateSupersededReleases(comparable, createSettings({
      presets: { ...DEFAULT_SETTINGS.presets, olderReleases: false },
    })).size).toBe(0)
  })
})

function createCiItem(
  id: string,
  title: string,
  updatedAt: string,
  overrides: Partial<NotificationItem> = {},
): NotificationItem {
  return createItem({
    id,
    title,
    reason: 'ci_activity',
    subjectKind: 'check_suite',
    subjectNumber: undefined,
    subjectUrl: 'https://github.com/antfu/eslint-config/actions',
    updatedAt,
    ...overrides,
  })
}

describe('parseCiRunTitle & isCiRunOutdatedForBranchHead', () => {
  it('parses standard GitHub Actions workflow run titles including slashed branch names', () => {
    expect(parseCiRunTitle('CI workflow run failed for main branch')).toEqual({
      workflowName: 'CI',
      status: 'failed',
      branch: 'main',
    })
    expect(parseCiRunTitle('ecosystem-playground workflow run failed for feat/foo branch')).toEqual({
      workflowName: 'ecosystem-playground',
      status: 'failed',
      branch: 'feat/foo',
    })
    expect(parseCiRunTitle('Build & Test workflow run timed out for release/v1.2.3 branch')).toEqual({
      workflowName: 'Build & Test',
      status: 'timed out',
      branch: 'release/v1.2.3',
    })
    expect(parseCiRunTitle('Deploy (prod) workflow run action required for dependabot/npm_and_yarn/vite-8 branch')).toEqual({
      workflowName: 'Deploy (prod)',
      status: 'action required',
      branch: 'dependabot/npm_and_yarn/vite-8',
    })
    expect(parseCiRunTitle('pulls.review workflow run failed at startup for feat/plugins-ui-sdk branch')).toEqual({
      workflowName: 'pulls.review',
      status: 'failed at startup',
      branch: 'feat/plugins-ui-sdk',
    })
    expect(parseCiRunTitle('Workflow run failed for main branch')).toEqual({
      workflowName: '',
      status: 'failed',
      branch: 'main',
    })
  })

  it('returns null for tag runs and non-matching titles', () => {
    expect(parseCiRunTitle('Release workflow run succeeded for v1.0.0 tag')).toBeNull()
    expect(parseCiRunTitle('Build failed on main')).toBeNull()
    expect(parseCiRunTitle('My workflow run for main branch')).toBeNull()
    expect(parseCiRunTitle('CI workflow run failed for my branch name branch')).toBeNull()
    expect(parseCiRunTitle('')).toBeNull()
  })

  it('compares commit SHA when present in URL and falls back to branch head timestamps', () => {
    const head: BranchHeadInfo = {
      oid: 'abcdef1234567890abcdef1234567890abcdef12',
      committedDate: '2026-12-22T11:00:00.000Z',
      pushedDate: '2026-12-22T11:05:00.000Z',
      fetchedAt: NOW,
    }

    // Mismatched SHA is outdated even if item.updatedAt is newer than head timestamp
    expect(isCiRunOutdatedForBranchHead({
      updatedAt: '2026-12-22T11:10:00.000Z',
      subjectUrl: 'https://github.com/antfu/eslint-config/commit/11111112222222',
    }, head)).toBe(true)

    // Matching short SHA is NOT outdated even if head timestamp is newer
    expect(isCiRunOutdatedForBranchHead({
      updatedAt: '2026-12-22T10:00:00.000Z',
      apiSubjectUrl: 'https://api.github.com/repos/antfu/eslint-config/commits/abcdef1234',
      subjectUrl: 'https://github.com/antfu/eslint-config/actions',
    }, head)).toBe(false)

    // Without SHA, prefers pushedDate > updatedAt + skew buffer
    expect(isCiRunOutdatedForBranchHead({
      updatedAt: '2026-12-22T11:02:00.000Z',
      subjectUrl: 'https://github.com/antfu/eslint-config/actions',
    }, head)).toBe(true)

    // Within skew buffer (5s) -> not considered outdated
    expect(isCiRunOutdatedForBranchHead({
      updatedAt: '2026-12-22T11:04:55.000Z',
      subjectUrl: 'https://github.com/antfu/eslint-config/actions',
    }, head)).toBe(false)

    // Falls back to committedDate when pushedDate is absent
    expect(isCiRunOutdatedForBranchHead({
      updatedAt: '2026-12-22T10:55:00.000Z',
      subjectUrl: 'https://github.com/antfu/eslint-config/actions',
    }, {
      oid: head.oid,
      committedDate: '2026-12-22T11:00:00.000Z',
      fetchedAt: NOW,
    })).toBe(true)

    // Run after latest commit push -> NOT outdated
    expect(isCiRunOutdatedForBranchHead({
      updatedAt: '2026-12-22T11:06:00.000Z',
      subjectUrl: 'https://github.com/antfu/eslint-config/actions',
    }, head)).toBe(false)
  })
})

describe('evaluateOutdatedCiRuns', () => {
  const ciOnlySettings = createSettings({
    presets: { ciActivity: false, outdatedCi: true },
  })

  it('dismisses older runs for the same (repo, workflow, branch) while keeping latest and distinct workflows/branches', () => {
    const items = [
      createCiItem('ci-main-old', 'CI workflow run failed for main branch', '2026-12-22T10:00:00.000Z'),
      createCiItem('ci-main-mid', 'CI workflow run failed for main branch', '2026-12-22T10:30:00.000Z'),
      createCiItem('ci-main-new', 'CI workflow run failed for main branch', '2026-12-22T11:00:00.000Z'),
      // Different workflow on same branch -> kept
      createCiItem('release-main', 'Release workflow run failed for main branch', '2026-12-22T09:00:00.000Z'),
      // Same workflow on different branch -> kept
      createCiItem('ci-feat', 'CI workflow run failed for feat/foo branch', '2026-12-22T09:00:00.000Z'),
      // Different repo -> kept
      createCiItem('ci-other-repo', 'CI workflow run failed for main branch', '2026-12-22T09:00:00.000Z', {
        repoName: 'unocss',
        repoFullName: 'antfu/unocss',
      }),
    ]

    const matches = evaluateOutdatedCiRuns(items, ciOnlySettings)
    expect(Array.from(matches.keys()).sort()).toEqual(['ci-main-mid', 'ci-main-old'])
    expect(matches.get('ci-main-old')).toEqual({
      ruleId: 'preset:outdated-ci',
      ruleName: 'Superseded CI run (main)',
      action: 'markDone',
    })
  })

  it('dismisses surviving CI runs whose branch HEAD has a newer commit while keeping runs on the latest commit', () => {
    const outdatedRun = createCiItem('ci-outdated', 'CI workflow run failed for main branch', '2026-12-22T10:00:00.000Z')
    const latestRun = createCiItem('ci-latest', 'CI workflow run failed for feat/foo branch', '2026-12-22T11:05:00.000Z')
    const branchHeads = new Map<string, BranchHeadInfo>([
      [
        getBranchHeadCacheKey('antfu/eslint-config', 'main'),
        {
          oid: 'aaa1111',
          committedDate: '2026-12-22T10:30:00.000Z',
          fetchedAt: NOW,
        },
      ],
      [
        getBranchHeadCacheKey('antfu/eslint-config', 'feat/foo'),
        {
          oid: 'bbb2222',
          committedDate: '2026-12-22T11:00:00.000Z',
          fetchedAt: NOW,
        },
      ],
    ])

    const matches = evaluateOutdatedCiRuns([outdatedRun, latestRun], ciOnlySettings, branchHeads)
    expect(Array.from(matches.keys())).toEqual(['ci-outdated'])
    expect(matches.get('ci-outdated')).toEqual({
      ruleId: 'preset:outdated-ci',
      ruleName: 'Outdated CI run (main)',
      action: 'markDone',
    })
  })

  it('respects pinned bypass, autoDismissEnabled, outdatedCi preset toggle, and dryRun', () => {
    const items = [
      createCiItem('new-pinned', 'CI workflow run failed for main branch', '2026-12-22T11:00:00.000Z', { pinned: true }),
      createCiItem('mid-pinned', 'CI workflow run failed for main branch', '2026-12-22T10:30:00.000Z', { pinned: true }),
      createCiItem('old-unpinned', 'CI workflow run failed for main branch', '2026-12-22T10:00:00.000Z', { pinned: false }),
    ]

    // Pinned mid is bypassed; pinned newest still supersedes unpinned oldest
    const matches = evaluateOutdatedCiRuns(items, ciOnlySettings)
    expect(Array.from(matches.keys())).toEqual(['old-unpinned'])

    // Disabled when autoDismissEnabled is false or presets.outdatedCi is false
    expect(evaluateOutdatedCiRuns(items, createSettings({ autoDismissEnabled: false })).size).toBe(0)
    expect(evaluateOutdatedCiRuns(items, createSettings({
      presets: { outdatedCi: false },
    })).size).toBe(0)

    // Still returns matches in dryRun mode
    expect(evaluateOutdatedCiRuns(items, createSettings({
      dryRun: true,
      presets: { ciActivity: false },
    })).has('old-unpinned')).toBe(true)
  })
})

describe('formatRuleMatchName & formatRuleActionLabel', () => {
  it('localizes preset rule names and actions while preserving custom rule names', () => {
    expect(formatRuleMatchName('preset:closed-or-merged', 'Closed / merged', 'zh-CN')).toBe('已关闭 / 已合并')
    expect(formatRuleMatchName('preset:stale-review-or-ci', 'Stale review request (>3d)', 'zh-CN')).toBe('过期审查请求 (>3天)')
    expect(formatRuleMatchName('preset:outdated-ci', 'Outdated CI run (main)', 'zh-TW')).toBe('過時的 CI 執行 (main)')
    expect(formatRuleMatchName('preset:older-releases', 'Superseded by v2.0.0', 'zh-CN')).toBe('已被 v2.0.0 替代')
    expect(formatRuleMatchName('custom:abc', 'My custom rule', 'zh-CN')).toBe('My custom rule')

    expect(formatRuleActionLabel('markDone', 'zh-CN')).toBe('标记完成')
    expect(formatRuleActionLabel('unsubscribe', 'zh-TW')).toBe('取消訂閱並完成')
  })
})
