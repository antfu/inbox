import type { UpdateState } from './types'
import { APP_REPO_NAME, APP_REPO_OWNER } from './constants'

export interface GitHubReleaseAsset {
  name: string
  browser_download_url: string
}

export interface GitHubReleasePayload {
  tag_name: string
  html_url: string
  body?: string | null
  draft?: boolean
  prerelease?: boolean
  assets?: GitHubReleaseAsset[]
}

interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: Array<string | number>
}

const SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?(?:-([0-9a-z-]+(?:\.[0-9a-z-]+)*))?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i
const NUMERIC_ID_RE = /^\d+$/
const DMG_EXT_RE = /\.dmg$/i
const ARM64_TOKEN_RE = /(?:^|[-_.])(?:arm64|aarch64|apple[-_]?silicon)[-_.]/i
const X64_TOKEN_RE = /(?:^|[-_.])(?:x64|x86_64|amd64|intel)[-_.]/i
const UNIVERSAL_TOKEN_RE = /(?:^|[-_.])universal[-_.]/i

const UNSIGNED_MAC_ERROR_PATTERNS: readonly RegExp[] = [
  /could not get code signature for running application/i,
  /code signature at url/i,
  /did not pass validation/i,
  /err_updater_invalid_signature/i,
  /secstaticcodecheckvalidity/i,
  /cssmerr_tp_not_trusted/i,
  /code signature.*(?:invalid|failed|missing|not signed|untrusted)/i,
  /shipit.*(?:signature|signed)/i,
  /app-update\.yml/i,
]

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '')
}

function parseVersion(raw: string): ParsedVersion | null {
  const match = SEMVER_RE.exec(raw.trim())
  if (!match)
    return null

  const prerelease = match[4]
    ? match[4].split('.').map(part => (NUMERIC_ID_RE.test(part)
        ? Number(part)
        : part.toLowerCase()))
    : []

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: match[3]
      ? Number(match[3])
      : 0,
    prerelease,
  }
}

function comparePrereleaseIdentifiers(a: string | number, b: string | number): number {
  if (a === b)
    return 0
  if (typeof a === 'number' && typeof b === 'number')
    return a - b
  if (typeof a === 'number')
    return -1
  if (typeof b === 'number')
    return 1
  return a < b
    ? -1
    : 1
}

function comparePrereleaseLists(
  a: ReadonlyArray<string | number>,
  b: ReadonlyArray<string | number>,
): number {
  if (a.length === 0 && b.length === 0)
    return 0
  if (a.length === 0)
    return 1
  if (b.length === 0)
    return -1

  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const diff = comparePrereleaseIdentifiers(a[i], b[i])
    if (diff !== 0)
      return diff
  }
  return a.length - b.length
}

export function compareVersions(a: string, b: string): number {
  const parsedA = parseVersion(a)
  const parsedB = parseVersion(b)
  if (!parsedA || !parsedB)
    return 0

  if (parsedA.major !== parsedB.major)
    return parsedA.major - parsedB.major
  if (parsedA.minor !== parsedB.minor)
    return parsedA.minor - parsedB.minor
  if (parsedA.patch !== parsedB.patch)
    return parsedA.patch - parsedB.patch

  return comparePrereleaseLists(parsedA.prerelease, parsedB.prerelease)
}

export function isNewerVersion(candidate: string, current: string): boolean {
  if (!parseVersion(candidate) || !parseVersion(current))
    return false
  return compareVersions(candidate, current) > 0
}

function isHttpUrl(url: string): boolean {
  return url.startsWith('https://') || url.startsWith('http://')
}

function isArchNeutralDmg(name: string): boolean {
  return !ARM64_TOKEN_RE.test(name) && !X64_TOKEN_RE.test(name) && !UNIVERSAL_TOKEN_RE.test(name)
}

function architectureMatcher(arch: string) {
  const normalizedArch = arch.toLowerCase()
  return normalizedArch === 'arm64' || normalizedArch === 'aarch64'
    ? ARM64_TOKEN_RE
    : normalizedArch === 'x64' || normalizedArch === 'x86_64' || normalizedArch === 'amd64'
      ? X64_TOKEN_RE
      : null
}

export function pickInstallerAsset(
  assets: readonly GitHubReleaseAsset[],
  platform: string,
  arch: string,
  linuxExtension: string | null = null,
): GitHubReleaseAsset | null {
  if (platform === 'darwin')
    return pickMacDmgAsset(assets, arch)

  let extension: string | null = null
  if (platform === 'win32')
    extension = 'exe'
  else if (platform === 'linux')
    extension = linuxExtension

  const matcher = architectureMatcher(arch)
  if (!matcher || !extension)
    return null

  const normalizedSuffix = `.${extension.toLowerCase()}`
  return assets.find(asset =>
    asset.name.toLowerCase().endsWith(normalizedSuffix)
    && matcher.test(asset.name)
    && isHttpUrl(asset.browser_download_url),
  ) ?? null
}

export function pickMacDmgAsset(
  assets: readonly GitHubReleaseAsset[],
  arch: string,
): GitHubReleaseAsset | null {
  const dmgs = assets.filter(asset =>
    DMG_EXT_RE.test(asset.name) && isHttpUrl(asset.browser_download_url),
  )
  if (dmgs.length === 0)
    return null

  const exactMatcher = architectureMatcher(arch)
  if (exactMatcher) {
    const exact = dmgs.find(asset => exactMatcher.test(asset.name))
    if (exact)
      return exact
  }

  const universal = dmgs.find(asset => UNIVERSAL_TOKEN_RE.test(asset.name))
  if (universal)
    return universal

  const neutral = dmgs.find(asset => isArchNeutralDmg(asset.name))
  return neutral ?? null
}

function extractErrorText(error: unknown): string {
  if (typeof error === 'string')
    return error
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code
    const cause = error.cause
      ? extractErrorText(error.cause)
      : ''
    return [
      typeof code === 'string'
        ? code
        : '',
      error.message,
      cause,
    ]
      .filter(Boolean)
      .join(' ')
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    return [record.code, record.message]
      .filter((v): v is string => typeof v === 'string')
      .join(' ')
  }
  return ''
}

export function isUnsignedMacUpdateError(error: unknown): boolean {
  const text = extractErrorText(error)
  if (!text)
    return false
  return UNSIGNED_MAC_ERROR_PATTERNS.some(pattern => pattern.test(text))
}

export function buildReleaseTagUrl(
  version: string,
  owner = APP_REPO_OWNER,
  repo = APP_REPO_NAME,
): string {
  const normalized = normalizeVersion(version)
  return `https://github.com/${owner}/${repo}/releases/tag/v${normalized}`
}

export function formatReleaseNotes(notes: unknown): string | undefined {
  if (typeof notes === 'string') {
    const trimmed = notes.trim()
    return trimmed || undefined
  }
  if (Array.isArray(notes)) {
    const joined = notes
      .map((entry) => {
        if (typeof entry === 'string')
          return entry.trim()
        if (entry && typeof entry === 'object' && 'note' in entry && typeof entry.note === 'string')
          return entry.note.trim()
        return ''
      })
      .filter(Boolean)
      .join('\n\n')
    return joined || undefined
  }
  return undefined
}

export function createInitialUpdateState(currentVersion: string): UpdateState {
  return {
    status: 'idle',
    currentVersion: normalizeVersion(currentVersion),
    canAutoInstall: false,
  }
}
