import type {
  AuthorAssociation,
  EnrichmentOptionalField,
  EnrichThreadsOptions,
  NotificationReason,
  ResolvedLocale,
  ReviewDecision,
  RowDisplayField,
  RowDisplaySettings,
  SubjectKind,
  ThreadEnrichment,
} from './types'
import { createTranslator } from './i18n'

export type SemanticBadgeTone
  = | 'amber'
    | 'emerald'
    | 'teal'
    | 'sky'
    | 'blue'
    | 'indigo'
    | 'violet'
    | 'purple'
    | 'fuchsia'
    | 'rose'
    | 'red'
    | 'orange'
    | 'yellow'
    | 'neutral'

type ReviewBadgeTone = 'emerald' | 'red'

export interface VisibleReviewDecision {
  label: string
  tone: ReviewBadgeTone
  iconKey: 'check' | 'file-diff'
}

export function getVisibleAuthorRoleLabel(
  association: AuthorAssociation | undefined,
  locale: ResolvedLocale = 'en',
): string | undefined {
  if (!association)
    return undefined
  const t = createTranslator(locale)
  switch (association) {
    case 'OWNER':
      return t('authorRole.owner')
    case 'MEMBER':
      return t('authorRole.member')
    case 'COLLABORATOR':
      return t('authorRole.collaborator')
    case 'FIRST_TIME_CONTRIBUTOR':
    case 'FIRST_TIMER':
      return t('authorRole.firstTime')
    default:
      return undefined
  }
}

export function getVisibleReviewDecision(
  decision: ReviewDecision | undefined,
  locale: ResolvedLocale = 'en',
): VisibleReviewDecision | undefined {
  if (!decision)
    return undefined
  const t = createTranslator(locale)
  if (decision === 'APPROVED') {
    return {
      label: t('reviewDecision.approved'),
      tone: 'emerald',
      iconKey: 'check',
    }
  }
  if (decision === 'CHANGES_REQUESTED') {
    return {
      label: t('reviewDecision.changesRequested'),
      tone: 'red',
      iconKey: 'file-diff',
    }
  }
  return undefined
}

const REASON_BADGE_TONES: Record<NotificationReason, SemanticBadgeTone> = {
  review_requested: 'amber',
  approval_requested: 'amber',
  access_requested: 'amber',
  mention: 'emerald',
  team_mention: 'teal',
  assigned: 'sky',
  author: 'violet',
  comment: 'indigo',
  review_submitted: 'purple',
  security_alert: 'red',
  merge_blocked: 'rose',
  ci_activity: 'orange',
  state_change: 'fuchsia',
  invitation: 'blue',
  starred: 'yellow',
  manual: 'neutral',
  followed: 'neutral',
  subscribed: 'neutral',
  unknown: 'neutral',
}

export function getReasonBadgeTone(reason: NotificationReason): SemanticBadgeTone {
  return REASON_BADGE_TONES[reason] ?? 'neutral'
}

interface RowDisplayOptionDescriptor {
  key: RowDisplayField
  label: string
  description: string
  icon: string
}

export const DEFAULT_ROW_DISPLAY_SETTINGS: RowDisplaySettings = {
  author: false,
  authorAssociation: false,
  labels: false,
  reactions: false,
  ciStatus: false,
  reviewStatus: false,
  diffStats: false,
  comments: false,
}

export const ROW_DISPLAY_OPTIONS: readonly RowDisplayOptionDescriptor[] = [
  {
    key: 'author',
    label: 'Author',
    description: 'Avatar & username',
    icon: 'i-lucide-user',
  },
  {
    key: 'authorAssociation',
    label: 'Author role',
    description: 'Owner, Member, Collaborator, First-time',
    icon: 'i-lucide-badge-check',
  },
  {
    key: 'labels',
    label: 'Labels',
    description: 'GitHub issue & PR labels',
    icon: 'i-lucide-tag',
  },
  {
    key: 'reactions',
    label: 'Reactions',
    description: 'Notable emoji reactions',
    icon: 'i-lucide-smile',
  },
  {
    key: 'ciStatus',
    label: 'CI status',
    description: 'PR check status',
    icon: 'i-lucide-circle-check-big',
  },
  {
    key: 'reviewStatus',
    label: 'Approval status',
    description: 'Approved or Changes requested',
    icon: 'i-lucide-git-pull-request',
  },
  {
    key: 'diffStats',
    label: 'Diff stats',
    description: 'PR +additions / -deletions',
    icon: 'i-lucide-file-diff',
  },
  {
    key: 'comments',
    label: 'Comments',
    description: 'Comment count',
    icon: 'i-lucide-message-square',
  },
] as const

const ROW_DISPLAY_KEYS = Object.keys(DEFAULT_ROW_DISPLAY_SETTINGS) as RowDisplayField[]

export function mergeRowDisplaySettings(
  partial?: Partial<RowDisplaySettings>,
  legacyShowReactions?: boolean,
): RowDisplaySettings {
  const resolved: RowDisplaySettings = {
    ...DEFAULT_ROW_DISPLAY_SETTINGS,
  }

  if (typeof legacyShowReactions === 'boolean')
    resolved.reactions = legacyShowReactions

  if (partial) {
    for (const key of ROW_DISPLAY_KEYS) {
      if (typeof partial[key] === 'boolean')
        resolved[key] = partial[key]
    }
  }

  return resolved
}

export function countEnabledRowDisplayFields(rowDisplay: RowDisplaySettings): number {
  let count = 0
  for (const key of ROW_DISPLAY_KEYS) {
    if (rowDisplay[key])
      count++
  }
  return count
}

export function getRowDisplaySignature(rowDisplay: RowDisplaySettings): string {
  let mask = 0
  for (let i = 0; i < ROW_DISPLAY_KEYS.length; i++) {
    if (rowDisplay[ROW_DISPLAY_KEYS[i]])
      mask |= 1 << i
  }
  return String(mask)
}

export function rowDisplayToEnrichOptions(rowDisplay: RowDisplaySettings): EnrichThreadsOptions {
  return {
    includeAuthorAvatar: rowDisplay.author,
    includeAuthorAssociation: rowDisplay.authorAssociation,
    includeLabels: rowDisplay.labels,
    includeReactions: rowDisplay.reactions,
    includeCiStatus: rowDisplay.ciStatus,
    includeReviewDecision: rowDisplay.reviewStatus,
    includeDiffStats: rowDisplay.diffStats,
    includeComments: rowDisplay.comments,
  }
}

export function getRequiredEnrichmentFields(
  subjectKind: SubjectKind,
  options?: EnrichThreadsOptions,
): EnrichmentOptionalField[] {
  if (!options)
    return []
  if (subjectKind !== 'issue' && subjectKind !== 'pull_request' && subjectKind !== 'discussion')
    return []

  const fields: EnrichmentOptionalField[] = []
  if (options.includeAuthorAvatar)
    fields.push('authorAvatar')
  if (options.includeAuthorAssociation)
    fields.push('authorAssociation')
  if (options.includeLabels)
    fields.push('labels')
  if (options.includeReactions)
    fields.push('reactions')
  if (options.includeComments)
    fields.push('comments')

  if (subjectKind === 'pull_request') {
    if (options.includeCiStatus)
      fields.push('ciStatus')
    if (options.includeReviewDecision)
      fields.push('reviewDecision')
    if (options.includeDiffStats)
      fields.push('diffStats')
  }

  return fields
}

function hasLegacyFieldValue(
  enrichment: ThreadEnrichment,
  field: EnrichmentOptionalField,
): boolean {
  switch (field) {
    case 'authorAvatar':
      return Boolean(enrichment.author?.avatarUrl)
    case 'authorAssociation':
      return enrichment.authorAssociation !== undefined
    case 'labels':
      return enrichment.labels !== undefined
    case 'reactions':
      return enrichment.reactions !== undefined
    case 'ciStatus':
      return enrichment.ciStatus !== undefined
    case 'reviewDecision':
      return enrichment.reviewDecision !== undefined
    case 'diffStats':
      return enrichment.additions !== undefined && enrichment.deletions !== undefined
    case 'comments':
      return enrichment.commentCount !== undefined
  }
}

export function hasRequiredEnrichmentFields(
  enrichment: ThreadEnrichment | null | undefined,
  subjectKind: SubjectKind,
  options?: EnrichThreadsOptions,
): boolean {
  const required = getRequiredEnrichmentFields(subjectKind, options)
  if (required.length === 0)
    return true
  if (!enrichment)
    return false

  const fetched = enrichment.fetchedOptionalFields
  for (const field of required) {
    if (fetched?.includes(field) || hasLegacyFieldValue(enrichment, field))
      continue
    return false
  }
  return true
}

function mergeAuthorInfo(
  previous: ThreadEnrichment['author'],
  fresh: ThreadEnrichment['author'],
  freshFetched: ReadonlySet<EnrichmentOptionalField>,
): ThreadEnrichment['author'] {
  if (!fresh)
    return fresh
  if (freshFetched.has('authorAvatar') || fresh.avatarUrl || !previous?.avatarUrl)
    return fresh
  if (previous.login !== fresh.login)
    return fresh
  return { ...fresh, avatarUrl: previous.avatarUrl }
}

export function mergeThreadEnrichment(
  previous: ThreadEnrichment | null | undefined,
  fresh: ThreadEnrichment,
): ThreadEnrichment {
  if (!previous)
    return fresh

  const sameVersion = previous.updatedAt === fresh.updatedAt
    || (previous.state === 'merged' && fresh.state === 'merged')
  if (!sameVersion)
    return fresh

  const freshFetched = new Set(fresh.fetchedOptionalFields ?? [])
  const mergedFields = new Set<EnrichmentOptionalField>([
    ...(previous.fetchedOptionalFields ?? []),
    ...freshFetched,
  ])

  const merged: ThreadEnrichment = {
    ...fresh,
    author: mergeAuthorInfo(previous.author, fresh.author, freshFetched),
    authorAssociation: freshFetched.has('authorAssociation')
      ? fresh.authorAssociation
      : (fresh.authorAssociation ?? previous.authorAssociation),
    labels: freshFetched.has('labels')
      ? fresh.labels
      : (fresh.labels ?? previous.labels),
    reactions: freshFetched.has('reactions')
      ? fresh.reactions
      : (fresh.reactions ?? previous.reactions),
    ciStatus: freshFetched.has('ciStatus')
      ? fresh.ciStatus
      : (fresh.ciStatus ?? previous.ciStatus),
    reviewDecision: freshFetched.has('reviewDecision')
      ? fresh.reviewDecision
      : (fresh.reviewDecision ?? previous.reviewDecision),
    additions: freshFetched.has('diffStats')
      ? fresh.additions
      : (fresh.additions ?? previous.additions),
    deletions: freshFetched.has('diffStats')
      ? fresh.deletions
      : (fresh.deletions ?? previous.deletions),
    commentCount: freshFetched.has('comments')
      ? fresh.commentCount
      : (fresh.commentCount ?? previous.commentCount),
  }

  if (mergedFields.size > 0)
    merged.fetchedOptionalFields = Array.from(mergedFields)
  else
    delete merged.fetchedOptionalFields

  return merged
}
