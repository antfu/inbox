import type { SubjectKind } from './types'
import { INBOX_PROTOCOL } from './constants'

export interface SubjectUrlInput {
  repoOwner: string
  repoName: string
  subjectKind: SubjectKind
  subjectNumber?: number
  apiUrl?: string
  commitSha?: string
  releaseTag?: string
}

const API_REPO_PREFIX = 'https://api.github.com/repos/'
const GITHUB_ORIGIN = 'https://github.com'
const API_SUBJECT_NUMBER_RE = /^\/repos\/[^/]+\/[^/]+\/(?:issues|pulls|discussions)\/(\d+)(?:\/|$)/
const WEB_SUBJECT_NUMBER_RE = /^\/[^/]+\/[^/]+\/(?:issues|pull|discussions)\/(\d+)(?:\/|$)/
const API_WORKFLOW_RUN_RE = /^\/repos\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)(?:\/|$)/
const WEB_WORKFLOW_RUN_RE = /^\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)(?:\/|$)/

interface WorkflowRunRef {
  owner: string
  repo: string
  runId: string
}

export function extractWorkflowRunRef(input: {
  subjectUrl?: string
  apiSubjectUrl?: string
}): WorkflowRunRef | null {
  for (const rawUrl of [input.apiSubjectUrl, input.subjectUrl]) {
    if (!rawUrl)
      continue
    try {
      const { hostname, pathname } = new URL(rawUrl)
      const host = hostname.toLowerCase()
      let match: RegExpExecArray | null = null
      if (host === 'api.github.com')
        match = API_WORKFLOW_RUN_RE.exec(pathname)
      else if (host === 'github.com')
        match = WEB_WORKFLOW_RUN_RE.exec(pathname)
      if (match) {
        return {
          owner: match[1],
          repo: match[2],
          runId: match[3],
        }
      }
    }
    catch {
      // ignore invalid URLs
    }
  }

  return null
}

export function resolveSubjectNumber(input: {
  subjectNumber?: number
  subjectUrl?: string
  apiSubjectUrl?: string
}): number | undefined {
  if (typeof input.subjectNumber === 'number' && Number.isInteger(input.subjectNumber) && input.subjectNumber > 0)
    return input.subjectNumber

  for (const rawUrl of [input.subjectUrl, input.apiSubjectUrl]) {
    if (!rawUrl)
      continue
    try {
      const { pathname } = new URL(rawUrl)
      const match = API_SUBJECT_NUMBER_RE.exec(pathname) ?? WEB_SUBJECT_NUMBER_RE.exec(pathname)
      if (match) {
        const parsed = Number.parseInt(match[1], 10)
        if (parsed > 0)
          return parsed
      }
    }
    catch {
      // ignore invalid URLs
    }
  }

  return undefined
}

export function stripNotificationReferrer(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    parsed.searchParams.delete('notification_referrer_id')
    return parsed.toString()
  }
  catch {
    return rawUrl
  }
}

export function apiUrlToWebUrl(apiUrl: string): string {
  if (!apiUrl.startsWith(API_REPO_PREFIX))
    return stripNotificationReferrer(apiUrl)

  const path = apiUrl.slice(API_REPO_PREFIX.length)
  const webPath = path
    .replace(/^([^/]+\/[^/]+)\/pulls\/(\d+)(?:\/(.*))?$/, (_m, repo: string, num: string, rest?: string) => rest
      ? `${repo}/pull/${num}/${rest}`
      : `${repo}/pull/${num}`)
    .replace(/^([^/]+\/[^/]+)\/commits\/([0-9a-f]+)(?:\/(.*))?$/i, (_m, repo: string, sha: string, rest?: string) => rest
      ? `${repo}/commit/${sha}/${rest}`
      : `${repo}/commit/${sha}`)
    .replace(/^([^/]+\/[^/]+)\/releases\/\d+$/, '$1/releases')

  return stripNotificationReferrer(`${GITHUB_ORIGIN}/${webPath}`)
}

export function resolveNotificationWebUrl(input: SubjectUrlInput): string {
  const repoBase = `${GITHUB_ORIGIN}/${input.repoOwner}/${input.repoName}`

  if (input.subjectKind === 'issue' && input.subjectNumber)
    return `${repoBase}/issues/${input.subjectNumber}`

  if (input.subjectKind === 'pull_request' && input.subjectNumber)
    return `${repoBase}/pull/${input.subjectNumber}`

  if (input.subjectKind === 'discussion') {
    return input.subjectNumber
      ? `${repoBase}/discussions/${input.subjectNumber}`
      : `${repoBase}/discussions`
  }

  if (input.subjectKind === 'commit' && input.commitSha)
    return `${repoBase}/commit/${input.commitSha}`

  if (input.subjectKind === 'release') {
    return input.releaseTag
      ? `${repoBase}/releases/tag/${encodeURIComponent(input.releaseTag)}`
      : `${repoBase}/releases`
  }

  if (input.subjectKind === 'check_suite')
    return `${repoBase}/actions`

  if (input.subjectKind === 'security_alert')
    return `${repoBase}/security`

  if (input.apiUrl)
    return apiUrlToWebUrl(input.apiUrl)

  return repoBase
}

export function isHttpUrl(rawUrl: string): boolean {
  try {
    const { protocol } = new URL(rawUrl)
    return protocol === 'https:' || protocol === 'http:'
  }
  catch {
    return false
  }
}

export function isGitHubUrl(rawUrl: string): boolean {
  try {
    const { hostname, protocol } = new URL(rawUrl)
    if (protocol !== 'https:' && protocol !== 'http:')
      return false
    const host = hostname.toLowerCase()
    return host === 'github.com'
      || host.endsWith('.github.com')
      || host === 'gist.github.com'
  }
  catch {
    return false
  }
}

const INTERCEPTABLE_GITHUB_HOSTS = new Set([
  'github.com',
  'www.github.com',
  'gist.github.com',
])

const EXCLUDED_GITHUB_ROOT_SEGMENTS = new Set([
  'login',
  'logout',
  'session',
  'sessions',
  'signup',
  'join',
  'password_reset',
])

const EXCLUDED_GITHUB_SCOPED_ROOTS = new Set([
  'orgs',
  'enterprises',
  'businesses',
])

const EXCLUDED_GITHUB_SCOPED_SEGMENTS = new Set([
  'sso',
  'saml',
])

type IncomingUrlRoute
  = | { action: 'open-in-inbox', url: string, source: 'deep-link' | 'web' }
    | { action: 'open-fallback', url: string }
    | { action: 'ignore' }

function isExcludedGitHubAuthOrOAuthUrl(parsed: URL): boolean {
  const { pathname, searchParams } = parsed
  if (searchParams.has('SAMLRequest') || searchParams.has('SAMLResponse'))
    return true
  if (searchParams.has('client_id') && searchParams.has('redirect_uri'))
    return true

  const segments = pathname
    .split('/')
    .filter(Boolean)
    .map(segment => segment.toLowerCase())

  if (segments.length === 0)
    return false

  if (EXCLUDED_GITHUB_ROOT_SEGMENTS.has(segments[0]))
    return true

  return EXCLUDED_GITHUB_SCOPED_ROOTS.has(segments[0])
    && segments.length >= 3
    && EXCLUDED_GITHUB_SCOPED_SEGMENTS.has(segments[2])
}

function shouldOpenWebUrlInInbox(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
      return false
    const host = parsed.hostname.toLowerCase()
    if (!INTERCEPTABLE_GITHUB_HOSTS.has(host))
      return false
    if (host !== 'gist.github.com' && isExcludedGitHubAuthOrOAuthUrl(parsed))
      return false
    return true
  }
  catch {
    return false
  }
}

function unwrapInboxDeepLink(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol.toLowerCase() !== `${INBOX_PROTOCOL}:`)
      return null

    const host = parsed.hostname.toLowerCase()
    const pathSegments = parsed.pathname.split('/').filter(Boolean)
    const isOpenCommand = host === 'open' || (host === '' && pathSegments[0]?.toLowerCase() === 'open')

    if (isOpenCommand) {
      const target = parsed.searchParams.get('url')?.trim()
      if (!target || !isHttpUrl(target))
        return null
      return new URL(target).toString()
    }

    if (host && host.includes('.')) {
      const candidate = `https://${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`
      if (!isHttpUrl(candidate))
        return null
      return new URL(candidate).toString()
    }

    return null
  }
  catch {
    return null
  }
}

export function classifyIncomingUrl(rawUrl: string): IncomingUrlRoute {
  const trimmed = rawUrl.trim()
  if (!trimmed)
    return { action: 'ignore' }

  if (trimmed.toLowerCase().startsWith(`${INBOX_PROTOCOL}:`)) {
    const unwrapped = unwrapInboxDeepLink(trimmed)
    if (!unwrapped)
      return { action: 'ignore' }
    if (shouldOpenWebUrlInInbox(unwrapped))
      return { action: 'open-in-inbox', url: unwrapped, source: 'deep-link' }
    return { action: 'open-fallback', url: unwrapped }
  }

  if (!isHttpUrl(trimmed))
    return { action: 'ignore' }

  if (shouldOpenWebUrlInInbox(trimmed))
    return { action: 'open-in-inbox', url: trimmed, source: 'web' }

  return { action: 'open-fallback', url: trimmed }
}

export function extractIncomingUrlFromArgv(argv: readonly string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]?.trim()
    if (!arg || arg.startsWith('-'))
      continue
    const lower = arg.toLowerCase()
    const hasSupportedScheme = lower.startsWith(`${INBOX_PROTOCOL}:`)
      || lower.startsWith('https://')
      || lower.startsWith('http://')
    if (hasSupportedScheme && classifyIncomingUrl(arg).action !== 'ignore')
      return arg
  }
  return null
}
