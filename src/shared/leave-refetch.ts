import type { BrowserPaneState, NotificationItem, OpenNotificationsIn, SubjectKind } from './types'
import { extractWorkflowRunRef } from './url'

export const ITEM_VIEW_DWELL_MS = 800
export const ITEM_LOADED_DWELL_MS = 300

const GITHUB_ROOT_AUTH_SEGMENTS = new Set(['login', 'session', 'sessions', 'saml'])
const GITHUB_SCOPED_AUTH_ROOTS = new Set(['orgs', 'enterprises', 'businesses'])
const GITHUB_SCOPED_AUTH_SEGMENTS = new Set(['sso', 'saml'])

const SUBJECT_KIND_PATH_SEGMENT: Partial<Record<SubjectKind, string>> = {
  pull_request: 'pull',
  issue: 'issues',
  discussion: 'discussions',
}

const HEX_COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/

type NotificationRouteTarget = Pick<
  NotificationItem,
  'repoOwner' | 'repoName' | 'subjectKind' | 'subjectNumber' | 'subjectUrl'
> & Partial<Pick<NotificationItem, 'apiSubjectUrl' | 'enrichment'>>

export type TrackedNotificationItem = NotificationRouteTarget
  & Pick<NotificationItem, 'id'>
  & Partial<Pick<NotificationItem, 'reason'>>

export type BrowserNavigationSnapshot = Pick<
  BrowserPaneState,
  'url' | 'transitioning' | 'loadError'
>

interface ActiveViewSession {
  item: TrackedNotificationItem
  openedAt: number
  hasLanded: boolean
  sawTransition: boolean
  pageLoaded: boolean
  landedUrl: string | null
  leftPage: boolean
}

export function isEnrichableSubject(
  item: Pick<NotificationItem, 'subjectKind' | 'subjectNumber'>
    & Partial<Pick<NotificationItem, 'reason' | 'subjectUrl' | 'apiSubjectUrl'>>,
): boolean {
  if (item.reason === 'approval_requested' && extractWorkflowRunRef(item) !== null)
    return true
  if (!item.subjectNumber || item.subjectNumber <= 0)
    return false
  return item.subjectKind === 'issue'
    || item.subjectKind === 'pull_request'
    || item.subjectKind === 'discussion'
}

function parseHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return null
    return parsed
  }
  catch {
    return null
  }
}

function decodePathnameSafely(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  }
  catch {
    return pathname
  }
}

function splitPathSegments(pathname: string): string[] {
  return decodePathnameSafely(pathname)
    .split('/')
    .filter(Boolean)
    .map(segment => segment.toLowerCase())
}

function matchesCommitShaPrefix(a: string, b: string): boolean {
  if (!HEX_COMMIT_SHA_RE.test(a) || !HEX_COMMIT_SHA_RE.test(b))
    return false
  return a.startsWith(b) || b.startsWith(a)
}

function isAuthOrNonHttpUrl(rawUrl: string): boolean {
  const parsed = parseHttpUrl(rawUrl)
  if (!parsed)
    return true

  const host = parsed.hostname.toLowerCase()
  if (host !== 'github.com' && !host.endsWith('.github.com'))
    return false

  const segments = splitPathSegments(parsed.pathname)
  if (segments.length === 0)
    return false

  if (GITHUB_ROOT_AUTH_SEGMENTS.has(segments[0]))
    return true

  return GITHUB_SCOPED_AUTH_ROOTS.has(segments[0])
    && segments.length >= 3
    && GITHUB_SCOPED_AUTH_SEGMENTS.has(segments[2])
}

function matchesUrlPathPrefix(
  candidate: URL,
  baseUrl: string,
  allowShallowGitHubRoot = true,
): boolean {
  const base = parseHttpUrl(baseUrl)
  if (!base || candidate.hostname.toLowerCase() !== base.hostname.toLowerCase())
    return false

  const candidateSegments = splitPathSegments(candidate.pathname)
  const baseSegments = splitPathSegments(base.pathname)
  if (baseSegments.length === 0 || candidateSegments.length < baseSegments.length)
    return false

  if (base.hostname.toLowerCase() === 'github.com') {
    if (baseSegments.length <= 2) {
      if (!allowShallowGitHubRoot || candidateSegments.length !== baseSegments.length)
        return false
      return baseSegments.every((segment, index) => candidateSegments[index] === segment)
    }

    if (
      baseSegments.length === 4
      && baseSegments[2] === 'commit'
      && candidateSegments[0] === baseSegments[0]
      && candidateSegments[1] === baseSegments[1]
      && candidateSegments[2] === 'commit'
      && matchesCommitShaPrefix(candidateSegments[3], baseSegments[3])
    ) {
      return true
    }
  }

  return baseSegments.every((segment, index) => candidateSegments[index] === segment)
}

function matchesSpecificGitHubSubject(
  parsed: URL,
  item: NotificationRouteTarget,
): { matched: boolean, hasSpecificIdentity: boolean } {
  const kindSegment = SUBJECT_KIND_PATH_SEGMENT[item.subjectKind]
  const workflowRunRef = extractWorkflowRunRef(item)
  const hasSpecificIdentity = Boolean((kindSegment && item.subjectNumber) || workflowRunRef)

  if (parsed.hostname.toLowerCase() !== 'github.com')
    return { matched: false, hasSpecificIdentity }

  const segments = splitPathSegments(parsed.pathname)
  const owner = item.repoOwner.toLowerCase()
  const repo = item.repoName.toLowerCase()

  if (
    kindSegment
    && item.subjectNumber
    && segments.length >= 4
    && segments[0] === owner
    && segments[1] === repo
    && segments[2] === kindSegment
    && segments[3] === String(item.subjectNumber)
  ) {
    return { matched: true, hasSpecificIdentity }
  }

  if (
    workflowRunRef
    && segments.length >= 5
    && segments[0] === workflowRunRef.owner.toLowerCase()
    && segments[1] === workflowRunRef.repo.toLowerCase()
    && segments[2] === 'actions'
    && segments[3] === 'runs'
    && segments[4] === workflowRunRef.runId
  ) {
    return { matched: true, hasSpecificIdentity }
  }

  if (
    item.subjectKind === 'repo'
    && segments.length === 3
    && segments[0] === owner
    && segments[1] === repo
    && segments[2] === 'invitations'
  ) {
    return { matched: true, hasSpecificIdentity }
  }

  return { matched: false, hasSpecificIdentity }
}

export function isUrlForNotificationItem(
  rawUrl: string,
  item: NotificationRouteTarget,
): boolean {
  const parsed = parseHttpUrl(rawUrl)
  if (!parsed)
    return false

  const { matched, hasSpecificIdentity } = matchesSpecificGitHubSubject(parsed, item)
  if (matched)
    return true

  const allowShallowGitHubRoot = !hasSpecificIdentity
  if (matchesUrlPathPrefix(parsed, item.subjectUrl, allowShallowGitHubRoot))
    return true

  const canonicalUrl = item.enrichment?.canonicalUrl
  return Boolean(canonicalUrl && matchesUrlPathPrefix(parsed, canonicalUrl, allowShallowGitHubRoot))
}

export function doesBrowserRouteMatchItem(
  browserState: Pick<BrowserPaneState, 'url'> | null | undefined,
  activeItem: NotificationRouteTarget | null | undefined,
): boolean {
  if (!activeItem || !browserState?.url)
    return false
  return isUrlForNotificationItem(browserState.url, activeItem)
}

export function canMarkSelectedItemDone(
  openNotificationsIn: OpenNotificationsIn,
  browserState: Pick<BrowserPaneState, 'url'> | null | undefined,
  activeItem: NotificationRouteTarget | null | undefined,
): boolean {
  if (!activeItem)
    return false
  if (openNotificationsIn === 'system' && !browserState?.url)
    return true
  return doesBrowserRouteMatchItem(browserState, activeItem)
}

function isUrlMatchingSession(rawUrl: string, session: ActiveViewSession): boolean {
  if (isUrlForNotificationItem(rawUrl, session.item))
    return true
  if (!session.landedUrl)
    return false
  const parsed = parseHttpUrl(rawUrl)
  return parsed !== null && matchesUrlPathPrefix(parsed, session.landedUrl)
}

export class LeaveRefetchTracker {
  private session: ActiveViewSession | null = null

  constructor(
    private readonly dwellMs = ITEM_VIEW_DWELL_MS,
    private readonly loadedDwellMs = ITEM_LOADED_DWELL_MS,
  ) {}

  selectItem(
    item: TrackedNotificationItem,
    browserState: BrowserNavigationSnapshot,
    now = Date.now(),
  ): string | null {
    if (this.session && this.session.item.id === item.id) {
      if (this.session.leftPage)
        this.startSession(item, browserState, now)
      return null
    }

    const idToRefresh = this.consumeLeave(now)
    this.startSession(item, browserState, now)
    return idToRefresh
  }

  leaveCurrent(now = Date.now()): string | null {
    return this.consumeLeave(now)
  }

  cancelItem(id: string): void {
    if (this.session?.item.id === id)
      this.session = null
  }

  cancelItems(ids: Iterable<string>): void {
    if (!this.session)
      return
    const currentId = this.session.item.id
    for (const id of ids) {
      if (id === currentId) {
        this.session = null
        return
      }
    }
  }

  onBrowserState(state: BrowserNavigationSnapshot, now = Date.now()): string | null {
    const session = this.session
    if (!session)
      return null

    if (state.transitioning) {
      session.sawTransition = true
      return null
    }

    if (!state.url || state.loadError !== null || isAuthOrNonHttpUrl(state.url))
      return null

    if (!session.hasLanded) {
      if (isUrlForNotificationItem(state.url, session.item) || session.sawTransition) {
        session.hasLanded = true
        session.pageLoaded = true
        session.landedUrl = state.url
        session.leftPage = false
      }
      return null
    }

    if (isUrlMatchingSession(state.url, session)) {
      if (session.leftPage) {
        session.leftPage = false
        session.openedAt = now
      }
      session.pageLoaded = true
      return null
    }

    if (session.leftPage)
      return null

    session.leftPage = true
    return session.item.id
  }

  private startSession(
    item: TrackedNotificationItem,
    browserState: BrowserNavigationSnapshot,
    now: number,
  ): void {
    if (!isEnrichableSubject(item)) {
      this.session = null
      return
    }

    const alreadyOnItem = !browserState.transitioning
      && browserState.loadError === null
      && isUrlForNotificationItem(browserState.url, item)

    this.session = {
      item,
      openedAt: now,
      hasLanded: alreadyOnItem,
      sawTransition: false,
      pageLoaded: alreadyOnItem,
      landedUrl: alreadyOnItem ? browserState.url : null,
      leftPage: false,
    }
  }

  private consumeLeave(now: number): string | null {
    const current = this.session
    this.session = null
    if (!current || current.leftPage)
      return null

    const elapsed = now - current.openedAt
    const viewed = elapsed >= this.dwellMs
      || (current.pageLoaded && elapsed >= this.loadedDwellMs)
    return viewed
      ? current.item.id
      : null
  }
}
