import type { BrowserNavigationSnapshot, TrackedNotificationItem } from './leave-refetch'
import { describe, expect, it } from 'vitest'
import {
  canMarkSelectedItemDone,
  doesBrowserRouteMatchItem,
  isEnrichableSubject,
  isUrlForNotificationItem,
  ITEM_LOADED_DWELL_MS,
  ITEM_VIEW_DWELL_MS,
  LeaveRefetchTracker,
} from './leave-refetch'

function makeItem(overrides: Partial<TrackedNotificationItem> = {}): TrackedNotificationItem {
  return {
    id: 'n1',
    repoOwner: 'antfu',
    repoName: 'unocss',
    subjectKind: 'pull_request',
    subjectNumber: 10,
    subjectUrl: 'https://github.com/antfu/unocss/pull/10',
    ...overrides,
  }
}

function makeBrowser(overrides: Partial<BrowserNavigationSnapshot> = {}): BrowserNavigationSnapshot {
  return {
    url: '',
    transitioning: false,
    loadError: null,
    ...overrides,
  }
}

describe('isEnrichableSubject', () => {
  it('accepts numbered issues, pull requests, and discussions', () => {
    expect(isEnrichableSubject({ subjectKind: 'pull_request', subjectNumber: 1 })).toBe(true)
    expect(isEnrichableSubject({ subjectKind: 'issue', subjectNumber: 42 })).toBe(true)
    expect(isEnrichableSubject({ subjectKind: 'discussion', subjectNumber: 7 })).toBe(true)
  })

  it('rejects unnumbered or non-thread subjects', () => {
    expect(isEnrichableSubject({ subjectKind: 'pull_request', subjectNumber: undefined })).toBe(false)
    expect(isEnrichableSubject({ subjectKind: 'issue', subjectNumber: 0 })).toBe(false)
    expect(isEnrichableSubject({ subjectKind: 'commit', subjectNumber: 1 })).toBe(false)
    expect(isEnrichableSubject({ subjectKind: 'release', subjectNumber: 1 })).toBe(false)
    expect(isEnrichableSubject({ subjectKind: 'check_suite', subjectNumber: 1 })).toBe(false)
    expect(isEnrichableSubject({ subjectKind: 'security_alert', subjectNumber: 1 })).toBe(false)
    expect(isEnrichableSubject({ subjectKind: 'repo', subjectNumber: undefined })).toBe(false)
    expect(isEnrichableSubject({
      subjectKind: 'other',
      subjectNumber: undefined,
      reason: 'approval_requested',
      subjectUrl: 'https://github.com/vite-pwa/astro/actions',
    })).toBe(false)
  })

  it('accepts approval_requested subjects when a workflow run URL is present', () => {
    expect(isEnrichableSubject({
      subjectKind: 'other',
      subjectNumber: undefined,
      reason: 'approval_requested',
      subjectUrl: 'https://github.com/vite-pwa/astro/actions/runs/424242',
    })).toBe(true)
    expect(isEnrichableSubject({
      subjectKind: 'check_suite',
      subjectNumber: undefined,
      reason: 'approval_requested',
      apiSubjectUrl: 'https://api.github.com/repos/vite-pwa/astro/actions/runs/424242',
    })).toBe(true)
  })
})

describe('isUrlForNotificationItem', () => {
  it('matches PR main page, sub-tabs, anchors, query params, and case variations', () => {
    const pr = makeItem()
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/pull/10', pr)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/Antfu/UnoCSS/pull/10/files', pr)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/pull/10/commits/abc123', pr)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/pull/10/checks', pr)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/pull/10/changes', pr)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/pull/10#issuecomment-99', pr)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/pull/10?w=1', pr)).toBe(true)
  })

  it('rejects other pages, repos, PR numbers, and non-GitHub URLs', () => {
    const pr = makeItem()
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss', pr)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/pulls', pr)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/pull/11', pr)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/pull/100', pr)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/issues/10', pr)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/other/unocss/pull/10', pr)).toBe(false)
    expect(isUrlForNotificationItem('https://example.com/antfu/unocss/pull/10', pr)).toBe(false)
    expect(isUrlForNotificationItem('not-a-url', pr)).toBe(false)
  })

  it('matches issues, discussions, and transferred canonical subject URLs', () => {
    const issue = makeItem({
      subjectKind: 'issue',
      subjectNumber: 5,
      subjectUrl: 'https://github.com/other/repo/issues/99',
    })
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/issues/5', issue)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/other/repo/issues/99#issuecomment-1', issue)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/other/repo/issues/100', issue)).toBe(false)

    const discussion = makeItem({
      subjectKind: 'discussion',
      subjectNumber: 12,
      subjectUrl: 'https://github.com/antfu/unocss/discussions/12',
    })
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/discussions/12#discussioncomment-1', discussion)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/discussions', discussion)).toBe(false)
  })

  it('matches release, commit, security alert, check suite, and workflow run notifications', () => {
    const taggedRelease = makeItem({
      subjectKind: 'release',
      subjectNumber: undefined,
      subjectUrl: 'https://github.com/antfu/unocss/releases/tag/%40unocss%2Fcore%401.0.0',
    })
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/releases/tag/%40unocss%2Fcore%401.0.0', taggedRelease)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/releases/tag/@unocss/core@1.0.0#assets', taggedRelease)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/releases/tag/v2.0.0', taggedRelease)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/releases', taggedRelease)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss', taggedRelease)).toBe(false)

    const fallbackRelease = makeItem({
      subjectKind: 'release',
      subjectNumber: undefined,
      subjectUrl: 'https://github.com/antfu/unocss/releases',
    })
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/releases', fallbackRelease)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/releases/tag/v1.0.0', fallbackRelease)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss', fallbackRelease)).toBe(false)

    const commit = makeItem({
      subjectKind: 'commit',
      subjectNumber: undefined,
      subjectUrl: 'https://github.com/antfu/unocss/commit/deadbeef1234567890abcdef1234567890abcdef',
    })
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/commit/deadbeef1234567890abcdef1234567890abcdef#commitcomment-1', commit)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/commit/deadbee', commit)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/commit/cafebabe', commit)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/commits/main', commit)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss', commit)).toBe(false)

    const workflowRun = makeItem({
      repoOwner: 'vite-pwa',
      repoName: 'astro',
      subjectKind: 'other',
      subjectNumber: undefined,
      subjectUrl: 'https://github.com/vite-pwa/astro/actions/runs/555',
    })
    expect(isUrlForNotificationItem('https://github.com/vite-pwa/astro/actions/runs/555', workflowRun)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/vite-pwa/astro/actions/runs/555/job/99', workflowRun)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/vite-pwa/astro/actions/runs/556', workflowRun)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/vite-pwa/astro/actions', workflowRun)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/vite-pwa/astro', workflowRun)).toBe(false)

    const checkSuite = makeItem({
      subjectKind: 'check_suite',
      subjectNumber: undefined,
      subjectUrl: 'https://github.com/antfu/unocss/actions',
    })
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/actions', checkSuite)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/actions/runs/12345', checkSuite)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss', checkSuite)).toBe(false)

    const security = makeItem({
      subjectKind: 'security_alert',
      subjectNumber: undefined,
      subjectUrl: 'https://github.com/antfu/unocss/security',
    })
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/security', security)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/security/dependabot/12', security)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss/security/advisories/GHSA-1234', security)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/antfu/unocss', security)).toBe(false)
  })

  it('handles repo-root subjectUrl fallbacks without matching unrelated repo subpages', () => {
    const repoInvitation = makeItem({
      repoOwner: 'made-in-common',
      repoName: 'taze',
      subjectKind: 'repo',
      subjectNumber: undefined,
      subjectUrl: 'https://github.com/made-in-common/taze',
    })
    expect(isUrlForNotificationItem('https://github.com/made-in-common/taze', repoInvitation)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/made-in-common/taze/?tab=readme', repoInvitation)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/made-in-common/taze/invitations', repoInvitation)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/made-in-common/taze/pull/99', repoInvitation)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/made-in-common/taze/issues', repoInvitation)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/made-in-common', repoInvitation)).toBe(false)

    // Numbered PR must NOT match repo root even if subjectUrl fell back to repo URL
    const prWithRepoFallback = makeItem({
      repoOwner: 'made-in-common',
      repoName: 'taze',
      subjectKind: 'pull_request',
      subjectNumber: 42,
      subjectUrl: 'https://github.com/made-in-common/taze',
    })
    expect(isUrlForNotificationItem('https://github.com/made-in-common/taze/pull/42', prWithRepoFallback)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/made-in-common/taze', prWithRepoFallback)).toBe(false)
    expect(isUrlForNotificationItem('https://github.com/made-in-common/taze/pull/999', prWithRepoFallback)).toBe(false)
  })

  it('matches enriched canonicalUrl for transferred subjects', () => {
    const transferred = makeItem({
      subjectKind: 'issue',
      subjectNumber: 5,
      subjectUrl: 'https://github.com/antfu/unocss/issues/5',
      enrichment: {
        state: 'open',
        canonicalUrl: 'https://github.com/other/repo/issues/99',
        fetchedAt: 1,
        updatedAt: '2026-12-22T00:00:00.000Z',
      },
    })
    expect(isUrlForNotificationItem('https://github.com/other/repo/issues/99#issuecomment-1', transferred)).toBe(true)
    expect(isUrlForNotificationItem('https://github.com/other/repo', transferred)).toBe(false)
  })
})

describe('doesBrowserRouteMatchItem', () => {
  it('returns true while viewing or transitioning to the active item and its sub-tabs', () => {
    const pr = makeItem({
      repoOwner: 'made-in-common',
      repoName: 'taze',
      subjectKind: 'pull_request',
      subjectNumber: 42,
      subjectUrl: 'https://github.com/made-in-common/taze/pull/42',
    })

    expect(doesBrowserRouteMatchItem(makeBrowser({ url: pr.subjectUrl, transitioning: true }), pr)).toBe(true)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: pr.subjectUrl, transitioning: false }), pr)).toBe(true)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: `${pr.subjectUrl}/files` }), pr)).toBe(true)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: `${pr.subjectUrl}/commits` }), pr)).toBe(true)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: `${pr.subjectUrl}/checks` }), pr)).toBe(true)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: `${pr.subjectUrl}?w=1#discussion_r1` }), pr)).toBe(true)
  })

  it('returns false when navigating away to repo homepage, another PR/repo, user profile, auth, or empty state', () => {
    const pr = makeItem({
      repoOwner: 'made-in-common',
      repoName: 'taze',
      subjectKind: 'pull_request',
      subjectNumber: 42,
      subjectUrl: 'https://github.com/made-in-common/taze/pull/42',
    })

    expect(doesBrowserRouteMatchItem(makeBrowser({ url: 'https://github.com/made-in-common/taze' }), pr)).toBe(false)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: 'https://github.com/made-in-common/taze/pull/999' }), pr)).toBe(false)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: 'https://github.com/antfu/unocss/pull/42' }), pr)).toBe(false)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: 'https://github.com/antfu' }), pr)).toBe(false)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: 'https://github.com/login' }), pr)).toBe(false)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: '' }), pr)).toBe(false)
    expect(doesBrowserRouteMatchItem(makeBrowser({ url: pr.subjectUrl }), null)).toBe(false)
  })
})

describe('canMarkSelectedItemDone', () => {
  it('allows Alt+X in system mode when no embedded page is open, and guards mismatched pages', () => {
    const pr = makeItem({
      repoOwner: 'made-in-common',
      repoName: 'taze',
      subjectKind: 'pull_request',
      subjectNumber: 42,
      subjectUrl: 'https://github.com/made-in-common/taze/pull/42',
    })

    expect(canMarkSelectedItemDone('system', makeBrowser({ url: '' }), pr)).toBe(true)
    expect(canMarkSelectedItemDone('system', makeBrowser({ url: '' }), null)).toBe(false)
    expect(canMarkSelectedItemDone('system', makeBrowser({ url: pr.subjectUrl }), pr)).toBe(true)
    expect(canMarkSelectedItemDone('system', makeBrowser({ url: 'https://github.com/made-in-common/taze' }), pr)).toBe(false)

    expect(canMarkSelectedItemDone('built-in', makeBrowser({ url: '' }), pr)).toBe(false)
    expect(canMarkSelectedItemDone('built-in', makeBrowser({ url: pr.subjectUrl }), pr)).toBe(true)
  })
})

describe('leaveRefetchTracker', () => {
  it('suppresses refetches during rapid j/k flicking and refetches once user pauses and leaves', () => {
    const tracker = new LeaveRefetchTracker()
    const items = Array.from({ length: 11 }, (_, idx) => makeItem({
      id: `item-${idx}`,
      subjectNumber: idx + 1,
      subjectUrl: `https://github.com/antfu/unocss/pull/${idx + 1}`,
    }))

    // Rapidly flick through 10 items in 500ms (50ms each, pages never finish loading)
    const triggered: Array<string | null> = []
    for (let i = 0; i < 10; i++)
      triggered.push(tracker.selectItem(items[i], makeBrowser({ transitioning: true }), i * 50))
    expect(triggered.every(id => id === null)).toBe(true)

    // Dwell on item-9 for 1.5s, then move to item-10 -> must refetch item-9
    const afterPause = tracker.selectItem(items[10], makeBrowser(), 9 * 50 + 1500)
    expect(afterPause).toBe('item-9')
  })

  it('refetches quickly when the page finished loading before switching items', () => {
    const tracker = new LeaveRefetchTracker()
    const pr10 = makeItem({ id: 'pr-10', subjectNumber: 10, subjectUrl: 'https://github.com/antfu/unocss/pull/10' })
    const pr11 = makeItem({ id: 'pr-11', subjectNumber: 11, subjectUrl: 'https://github.com/antfu/unocss/pull/11' })

    expect(tracker.selectItem(pr10, makeBrowser(), 1000)).toBeNull()
    expect(tracker.onBrowserState(makeBrowser({ url: pr10.subjectUrl, transitioning: true }), 1050)).toBeNull()
    expect(tracker.onBrowserState(makeBrowser({ url: pr10.subjectUrl, transitioning: false }), 1200)).toBeNull()

    // Switching before loadedDwellMs is still suppressed
    expect(tracker.selectItem(pr11, makeBrowser({ url: pr10.subjectUrl }), 1000 + ITEM_LOADED_DWELL_MS - 50)).toBeNull()

    // Land on pr-11 and switch after loadedDwellMs (< full dwellMs) -> refetches pr-11
    expect(tracker.onBrowserState(makeBrowser({ url: pr11.subjectUrl, transitioning: false }), 1400)).toBeNull()
    const pr12 = makeItem({ id: 'pr-12', subjectNumber: 12, subjectUrl: 'https://github.com/antfu/unocss/pull/12' })
    const elapsedBetweenLoadedAndFull = Math.min(ITEM_VIEW_DWELL_MS - 100, ITEM_LOADED_DWELL_MS + 100)
    expect(tracker.selectItem(pr12, makeBrowser({ url: pr11.subjectUrl }), 1000 + ITEM_LOADED_DWELL_MS - 50 + elapsedBetweenLoadedAndFull)).toBe('pr-11')
  })

  it('triggers refetch on navigating away in the embedded pane without double-refetching', () => {
    const tracker = new LeaveRefetchTracker()
    const pr10 = makeItem({ id: 'pr-10', subjectNumber: 10, subjectUrl: 'https://github.com/antfu/unocss/pull/10' })
    const pr11 = makeItem({ id: 'pr-11', subjectNumber: 11, subjectUrl: 'https://github.com/antfu/unocss/pull/11' })

    tracker.selectItem(pr10, makeBrowser(), 1000)
    tracker.onBrowserState(makeBrowser({ url: pr10.subjectUrl, transitioning: true }), 1020)
    tracker.onBrowserState(makeBrowser({ url: pr10.subjectUrl, transitioning: false }), 1300)

    // Navigating within the same PR sub-tabs must NOT trigger refetch
    expect(tracker.onBrowserState(makeBrowser({ url: `${pr10.subjectUrl}/files` }), 1400)).toBeNull()
    expect(tracker.onBrowserState(makeBrowser({ url: `${pr10.subjectUrl}/commits` }), 1500)).toBeNull()

    // Navigating away to repo home triggers refetch once
    expect(tracker.onBrowserState(makeBrowser({ url: 'https://github.com/antfu/unocss' }), 1600)).toBe('pr-10')
    // Further browsing off-item must NOT re-trigger
    expect(tracker.onBrowserState(makeBrowser({ url: 'https://github.com/antfu/unocss/issues' }), 1700)).toBeNull()
    // Selecting another notification after already navigating away must NOT double-refetch pr-10
    expect(tracker.selectItem(pr11, makeBrowser({ url: 'https://github.com/antfu/unocss/issues' }), 3000)).toBeNull()
  })

  it('re-arms tracking when navigating back to the selected item via browser history', () => {
    const tracker = new LeaveRefetchTracker()
    const pr10 = makeItem({ id: 'pr-10', subjectNumber: 10, subjectUrl: 'https://github.com/antfu/unocss/pull/10' })

    tracker.selectItem(pr10, makeBrowser(), 1000)
    tracker.onBrowserState(makeBrowser({ url: pr10.subjectUrl }), 1200)
    expect(tracker.onBrowserState(makeBrowser({ url: 'https://github.com/antfu/unocss' }), 1500)).toBe('pr-10')

    // User clicks Back to return to pr-10, then navigates away again
    expect(tracker.onBrowserState(makeBrowser({ url: pr10.subjectUrl }), 2000)).toBeNull()
    expect(tracker.onBrowserState(makeBrowser({ url: 'https://github.com/antfu/unocss/pulls' }), 2500)).toBe('pr-10')
  })

  it('ignores initial redirect landing, auth URLs, load errors, and stale previous-page events', () => {
    const tracker = new LeaveRefetchTracker()
    const pr10 = makeItem({ id: 'pr-10', subjectNumber: 10, subjectUrl: 'https://github.com/antfu/unocss/pull/10' })
    const transferred = makeItem({
      id: 'issue-5',
      subjectKind: 'issue',
      subjectNumber: 5,
      subjectUrl: 'https://github.com/antfu/old/issues/5',
    })

    // Select transferred issue while browser was previously showing pr-10
    tracker.selectItem(transferred, makeBrowser({ url: pr10.subjectUrl }), 1000)
    // Stale non-transitioning event from pr-10 before transition begins must be ignored
    expect(tracker.onBrowserState(makeBrowser({ url: pr10.subjectUrl, transitioning: false }), 1010)).toBeNull()
    // Transition starts and lands on transferred destination URL -> landing, NOT leaving
    expect(tracker.onBrowserState(makeBrowser({ url: transferred.subjectUrl, transitioning: true }), 1050)).toBeNull()
    expect(tracker.onBrowserState(makeBrowser({ url: 'https://github.com/antfu/new/issues/99', transitioning: false }), 1300)).toBeNull()
    // Auth URL or load error must NOT trigger leave
    expect(tracker.onBrowserState(makeBrowser({ url: 'https://github.com/login' }), 1400)).toBeNull()
    expect(tracker.onBrowserState(makeBrowser({
      url: 'https://github.com/antfu/new',
      loadError: { url: 'https://github.com/antfu/new', code: -106, description: 'ERR_INTERNET_DISCONNECTED' },
    }), 1450)).toBeNull()
    // Subsequent navigation away from redirected destination DOES trigger refetch
    expect(tracker.onBrowserState(makeBrowser({ url: 'https://github.com/antfu/new' }), 1600)).toBe('issue-5')
  })

  it('refetches on leaveCurrent and cancels cleanly when an item is explicitly dismissed', () => {
    const tracker = new LeaveRefetchTracker()
    const pr10 = makeItem({ id: 'pr-10', subjectNumber: 10, subjectUrl: 'https://github.com/antfu/unocss/pull/10' })
    const pr11 = makeItem({ id: 'pr-11', subjectNumber: 11, subjectUrl: 'https://github.com/antfu/unocss/pull/11' })

    tracker.selectItem(pr10, makeBrowser(), 1000)
    expect(tracker.leaveCurrent(1000 + ITEM_VIEW_DWELL_MS)).toBe('pr-10')
    expect(tracker.leaveCurrent(3000)).toBeNull()

    // Explicit markDone cancels tracking before advancing to pr-11
    tracker.selectItem(pr10, makeBrowser(), 4000)
    tracker.cancelItem('pr-10')
    expect(tracker.selectItem(pr11, makeBrowser(), 6000)).toBeNull()

    // Batch cancel (markRepoDone)
    tracker.cancelItems(['other', 'pr-11'])
    expect(tracker.leaveCurrent(9000)).toBeNull()
  })

  it('skips non-enrichable notification items', () => {
    const tracker = new LeaveRefetchTracker()
    const release = makeItem({
      id: 'rel-1',
      subjectKind: 'release',
      subjectNumber: undefined,
      subjectUrl: 'https://github.com/antfu/unocss/releases/tag/v1.0.0',
    })
    tracker.selectItem(release, makeBrowser(), 1000)
    expect(tracker.leaveCurrent(5000)).toBeNull()
  })

  it('tracks approval_requested workflow runs and triggers refetch when navigating away', () => {
    const tracker = new LeaveRefetchTracker()
    const approval = makeItem({
      id: 'approval-1',
      repoOwner: 'vite-pwa',
      repoName: 'astro',
      subjectKind: 'other',
      subjectNumber: undefined,
      reason: 'approval_requested',
      subjectUrl: 'https://github.com/vite-pwa/astro/actions/runs/555',
    })

    tracker.selectItem(approval, makeBrowser(), 1000)
    expect(tracker.onBrowserState(makeBrowser({ url: approval.subjectUrl, transitioning: false }), 1200)).toBeNull()
    // Sub-page within the same workflow run does not trigger refetch
    expect(tracker.onBrowserState(makeBrowser({ url: `${approval.subjectUrl}/job/99` }), 1400)).toBeNull()
    // Navigating away after approving triggers refetch once
    expect(tracker.onBrowserState(makeBrowser({ url: 'https://github.com/vite-pwa/astro/actions' }), 1600)).toBe('approval-1')
    expect(tracker.leaveCurrent(3000)).toBeNull()
  })
})
