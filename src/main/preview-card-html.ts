// @env node
import type { SemanticBadgeTone, VisibleReviewDecision } from '../shared/row-display'
import type {
  EnrichedState,
  NotificationItem,
  ResolvedLocale,
  SubjectKind,
  ThreadSummary,
} from '../shared/types'
import { getReasonLabel, REASON_META } from '../shared/constants'
import { formatRelativeTime } from '../shared/filter'
import { formatLabelColors, formatPreviewCardShadow } from '../shared/hover-preview'
import { createTranslator } from '../shared/i18n'
import {
  getReasonBadgeTone,
  getVisibleAuthorRoleLabel,
  getVisibleReviewDecision,
} from '../shared/row-display'
import { resolveSubjectNumber } from '../shared/url'

type PreviewIconKey
  = | 'pr-open'
    | 'pr-draft'
    | 'pr-merged'
    | 'pr-closed'
    | 'issue-open'
    | 'issue-closed'
    | 'discussion-open'
    | 'discussion-closed'
    | 'release'
    | 'commit'
    | 'check-suite'
    | 'security'
    | 'bell'
    | 'comment'
    | 'check'
    | 'file-diff'
    | 'pin'

type PreviewTone = 'emerald' | 'purple' | 'red' | 'neutral' | 'sky' | 'amber'

interface PreviewLabelModel {
  name: string
  background: string
  border: string
  color: string
}

interface PreviewLatestCommentModel {
  authorLogin?: string
  authorAvatarUrl?: string
  heading: string
  relativeTime?: string
  bodyExcerpt: string
}

interface PreviewCardModel {
  locale: ResolvedLocale
  theme: 'light' | 'dark'
  repoFullName: string
  subjectNumber?: number
  title: string
  iconKey: PreviewIconKey
  iconTone: PreviewTone
  stateLabel?: string
  stateTone?: PreviewTone
  reasonLabel?: string
  reasonTone?: SemanticBadgeTone
  relativeTime: string
  unread: boolean
  pinned: boolean
  pinnedLabel: string
  authorLogin?: string
  authorAvatarUrl?: string
  authorRole?: string
  openedLabel?: string
  commentCount?: number
  commentCountTitle?: string
  labels: PreviewLabelModel[]
  bodyExcerpt?: string
  additions?: number
  deletions?: number
  changedFiles?: number
  changedFilesLabel?: string
  review?: VisibleReviewDecision
  headRefName?: string
  baseRefName?: string
  latestComment?: PreviewLatestCommentModel
  loading: boolean
}

type StateLabelKey = 'open' | 'closed' | 'merged' | 'draft' | 'release' | 'commit' | 'workflow' | 'security' | 'discussion'

interface StateVisual {
  iconKey: PreviewIconKey
  iconTone: PreviewTone
  stateLabelKey?: StateLabelKey
  stateTone?: PreviewTone
}

const STATIC_KIND_VISUALS: Partial<Record<SubjectKind, StateVisual>> = {
  release: {
    iconKey: 'release',
    iconTone: 'sky',
    stateLabelKey: 'release',
    stateTone: 'sky',
  },
  commit: {
    iconKey: 'commit',
    iconTone: 'neutral',
    stateLabelKey: 'commit',
    stateTone: 'neutral',
  },
  check_suite: {
    iconKey: 'check-suite',
    iconTone: 'neutral',
    stateLabelKey: 'workflow',
    stateTone: 'neutral',
  },
  security_alert: {
    iconKey: 'security',
    iconTone: 'red',
    stateLabelKey: 'security',
    stateTone: 'red',
  },
}

const PR_STATE_VISUALS: Record<EnrichedState, StateVisual> = {
  merged: {
    iconKey: 'pr-merged',
    iconTone: 'purple',
    stateLabelKey: 'merged',
    stateTone: 'purple',
  },
  closed: {
    iconKey: 'pr-closed',
    iconTone: 'red',
    stateLabelKey: 'closed',
    stateTone: 'red',
  },
  draft: {
    iconKey: 'pr-draft',
    iconTone: 'neutral',
    stateLabelKey: 'draft',
    stateTone: 'neutral',
  },
  open: {
    iconKey: 'pr-open',
    iconTone: 'emerald',
    stateLabelKey: 'open',
    stateTone: 'emerald',
  },
  unknown: { iconKey: 'pr-open', iconTone: 'emerald' },
}

const ISSUE_STATE_VISUALS: Record<EnrichedState, StateVisual> = {
  closed: {
    iconKey: 'issue-closed',
    iconTone: 'purple',
    stateLabelKey: 'closed',
    stateTone: 'purple',
  },
  open: {
    iconKey: 'issue-open',
    iconTone: 'emerald',
    stateLabelKey: 'open',
    stateTone: 'emerald',
  },
  merged: { iconKey: 'issue-open', iconTone: 'emerald' },
  draft: { iconKey: 'issue-open', iconTone: 'emerald' },
  unknown: { iconKey: 'issue-open', iconTone: 'emerald' },
}

const DISCUSSION_STATE_VISUALS: Record<EnrichedState, StateVisual> = {
  closed: {
    iconKey: 'discussion-closed',
    iconTone: 'neutral',
    stateLabelKey: 'closed',
    stateTone: 'neutral',
  },
  open: {
    iconKey: 'discussion-open',
    iconTone: 'emerald',
    stateLabelKey: 'open',
    stateTone: 'emerald',
  },
  merged: {
    iconKey: 'discussion-open',
    iconTone: 'emerald',
    stateLabelKey: 'discussion',
    stateTone: 'emerald',
  },
  draft: {
    iconKey: 'discussion-open',
    iconTone: 'emerald',
    stateLabelKey: 'discussion',
    stateTone: 'emerald',
  },
  unknown: {
    iconKey: 'discussion-open',
    iconTone: 'emerald',
    stateLabelKey: 'discussion',
    stateTone: 'emerald',
  },
}

function resolveStateVisual(kind: SubjectKind, state: EnrichedState): StateVisual {
  if (kind === 'pull_request')
    return PR_STATE_VISUALS[state]
  if (kind === 'issue')
    return ISSUE_STATE_VISUALS[state]
  if (kind === 'discussion')
    return DISCUSSION_STATE_VISUALS[state]
  return STATIC_KIND_VISUALS[kind] ?? { iconKey: 'bell', iconTone: 'neutral' }
}

function sanitizeImageUrl(url: string | undefined): string | undefined {
  if (!url)
    return undefined
  return url.startsWith('https://')
    ? url
    : undefined
}

function buildLatestCommentModel(
  latestComment: ThreadSummary['latestComment'],
  now: number,
  locale: ResolvedLocale,
): PreviewLatestCommentModel | undefined {
  if (!latestComment)
    return undefined
  const t = createTranslator(locale)
  return {
    authorLogin: latestComment.author?.login,
    authorAvatarUrl: sanitizeImageUrl(latestComment.author?.avatarUrl),
    heading: latestComment.author?.login
      ? t('preview.latestBy', { author: latestComment.author.login })
      : t('preview.latestComment'),
    relativeTime: latestComment.createdAt
      ? formatRelativeTime(latestComment.createdAt, now, locale)
      : undefined,
    bodyExcerpt: latestComment.bodyExcerpt,
  }
}

export function buildPreviewCardModel(
  item: NotificationItem,
  summary: ThreadSummary | null,
  loading: boolean,
  theme: 'light' | 'dark',
  now = Date.now(),
  locale: ResolvedLocale = 'en',
): PreviewCardModel {
  const t = createTranslator(locale)
  const effectiveState = summary?.state ?? item.enrichment?.state ?? 'unknown'
  const visual = resolveStateVisual(item.subjectKind, effectiveState)
  const reasonMeta = REASON_META[item.reason] ?? REASON_META.unknown
  const author = summary?.author ?? item.enrichment?.author
  const authorRole = getVisibleAuthorRoleLabel(summary?.authorAssociation ?? item.enrichment?.authorAssociation, locale)
  const commentCount = summary?.commentCount ?? item.enrichment?.commentCount
  const createdRelativeTime = summary?.createdAt
    ? formatRelativeTime(summary.createdAt, now, locale)
    : undefined

  const labels: PreviewLabelModel[] = (summary?.labels ?? []).slice(0, 5).map(label => ({
    name: label.name,
    ...formatLabelColors(label.color, theme),
  }))

  const commentCountTitle = typeof commentCount === 'number' && commentCount > 0
    ? (commentCount === 1
        ? t('row.commentOne', { count: commentCount })
        : t('row.commentOther', { count: commentCount }))
    : undefined

  const changedFilesLabel = typeof summary?.changedFiles === 'number'
    ? (summary.changedFiles === 1
        ? t('preview.fileOne', { count: summary.changedFiles })
        : t('preview.fileOther', { count: summary.changedFiles }))
    : undefined

  return {
    locale,
    theme,
    repoFullName: item.repoFullName,
    subjectNumber: resolveSubjectNumber(item),
    title: item.title,
    iconKey: visual.iconKey,
    iconTone: visual.iconTone,
    stateLabel: visual.stateLabelKey
      ? t(`state.${visual.stateLabelKey}`)
      : undefined,
    stateTone: visual.stateTone,
    reasonLabel: reasonMeta.hidden
      ? undefined
      : getReasonLabel(item.reason, locale),
    reasonTone: reasonMeta.hidden
      ? undefined
      : getReasonBadgeTone(item.reason),
    relativeTime: formatRelativeTime(item.updatedAt, now, locale),
    unread: item.unread,
    pinned: item.pinned,
    pinnedLabel: t('preview.pinned'),
    authorLogin: author?.login,
    authorAvatarUrl: sanitizeImageUrl(author?.avatarUrl),
    authorRole,
    openedLabel: createdRelativeTime
      ? t('preview.opened', { time: createdRelativeTime })
      : undefined,
    commentCount,
    commentCountTitle,
    labels,
    bodyExcerpt: summary?.bodyExcerpt,
    additions: summary?.additions ?? item.enrichment?.additions,
    deletions: summary?.deletions ?? item.enrichment?.deletions,
    changedFiles: summary?.changedFiles,
    changedFilesLabel,
    review: getVisibleReviewDecision(summary?.reviewDecision ?? item.enrichment?.reviewDecision, locale),
    headRefName: summary?.headRefName,
    baseRefName: summary?.baseRefName,
    latestComment: buildLatestCommentModel(summary?.latestComment, now, locale),
    loading,
  }
}

const OCTICON_PATHS: Record<PreviewIconKey, string> = {
  'pr-open': '<path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"/>',
  'pr-draft': '<path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 14a2.25 2.25 0 1 1 0-4.5 2.25 2.25 0 0 1 0 4.5ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM14 7.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0-4.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z"/>',
  'pr-merged': '<path d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Z"/>',
  'pr-closed': '<path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.28a.75.75 0 0 1 1.06 0l.97.97.97-.97a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734l-.97.97.97.97a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215l-.97-.97-.97.97a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM3.25 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z"/>',
  'issue-open': '<path d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z"/><path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z"/>',
  'issue-closed': '<path d="M11.28 6.78a.75.75 0 0 0-1.06-1.06L7.25 8.69 5.78 7.22a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0l3.5-3.5Z"/><path d="M16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0Zm-1.5 0a6.5 6.5 0 1 0-13 0 6.5 6.5 0 0 0 13 0Z"/>',
  'discussion-open': '<path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Zm13 2a.25.25 0 0 0-.25-.25h-.5a.75.75 0 0 1 0-1.5h.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 14.25 12H14v1.543a1.458 1.458 0 0 1-2.487 1.03L9.22 12.28a.749.749 0 0 1 .326-1.275.749.749 0 0 1 .734.215l2.22 2.22v-2.19a.75.75 0 0 1 .75-.75h1a.25.25 0 0 0 .25-.25Z"/>',
  'discussion-closed': '<path d="M1.75 1h8.5c.966 0 1.75.784 1.75 1.75v5.5A1.75 1.75 0 0 1 10.25 10H7.061l-2.574 2.573A1.458 1.458 0 0 1 2 11.543V10h-.25A1.75 1.75 0 0 1 0 8.25v-5.5C0 1.784.784 1 1.75 1ZM1.5 2.75v5.5c0 .138.112.25.25.25h1a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h3.5a.25.25 0 0 0 .25-.25v-5.5a.25.25 0 0 0-.25-.25h-8.5a.25.25 0 0 0-.25.25Z"/>',
  'release': '<path d="M1 7.775V2.75C1 1.784 1.784 1 2.75 1h5.025c.464 0 .91.184 1.238.513l6.25 6.25a1.75 1.75 0 0 1 0 2.474l-5.026 5.026a1.75 1.75 0 0 1-2.474 0l-6.25-6.25A1.752 1.752 0 0 1 1 7.775Zm1.5 0c0 .066.026.13.073.177l6.25 6.25a.25.25 0 0 0 .354 0l5.025-5.025a.25.25 0 0 0 0-.354l-6.25-6.25a.25.25 0 0 0-.177-.073H2.75a.25.25 0 0 0-.25.25ZM6 5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/>',
  'commit': '<path d="M11.93 8.5a4.002 4.002 0 0 1-7.86 0H.75a.75.75 0 0 1 0-1.5h3.32a4.002 4.002 0 0 1 7.86 0h3.32a.75.75 0 0 1 0 1.5Zm-1.43-.75a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z"/>',
  'check-suite': '<path d="M0 1.75C0 .784.784 0 1.75 0h3.5C6.216 0 7 .784 7 1.75v3.5A1.75 1.75 0 0 1 5.25 7H4v4a1 1 0 0 0 1 1h4v-1.25C9 9.784 9.784 9 10.75 9h3.5c.966 0 1.75.784 1.75 1.75v3.5A1.75 1.75 0 0 1 14.25 16h-3.5A1.75 1.75 0 0 1 9 14.25v-.75H5A2.5 2.5 0 0 1 2.5 11V7h-.75A1.75 1.75 0 0 1 0 5.25Zm1.75-.25a.25.25 0 0 0-.25.25v3.5c0 .138.112.25.25.25h3.5a.25.25 0 0 0 .25-.25v-3.5a.25.25 0 0 0-.25-.25Zm9 9a.25.25 0 0 0-.25.25v3.5c0 .138.112.25.25.25h3.5a.25.25 0 0 0 .25-.25v-3.5a.25.25 0 0 0-.25-.25Z"/>',
  'security': '<path d="M7.467.133a1.748 1.748 0 0 1 1.066 0l5.25 1.68A1.75 1.75 0 0 1 15 3.48V7c0 1.566-.32 3.182-1.303 4.682-.983 1.498-2.585 2.813-5.032 3.855a1.697 1.697 0 0 1-1.33 0c-2.447-1.042-4.049-2.357-5.032-3.855C1.32 10.182 1 8.566 1 7V3.48a1.75 1.75 0 0 1 1.217-1.667Zm.61 1.429a.25.25 0 0 0-.153 0l-5.25 1.68a.25.25 0 0 0-.174.238V7c0 1.358.275 2.666 1.057 3.86.784 1.194 2.121 2.34 4.366 3.297a.196.196 0 0 0 .154 0c2.245-.956 3.582-2.104 4.366-3.298C13.225 9.666 13.5 8.36 13.5 7V3.48a.251.251 0 0 0-.174-.237l-5.25-1.68Z"/>',
  'bell': '<path d="M8 16a2 2 0 0 0 1.985-1.75c.017-.137-.097-.25-.235-.25h-3.5c-.138 0-.252.113-.235.25A2 2 0 0 0 8 16ZM3 5a5 5 0 0 1 10 0v2.947c0 .05.015.098.042.139l1.703 2.555A1.519 1.519 0 0 1 13.482 13H2.518a1.516 1.516 0 0 1-1.263-2.36l1.703-2.554A.255.255 0 0 0 3 7.947Zm5-3.5A3.5 3.5 0 0 0 4.5 5v2.947c0 .346-.102.683-.294.97l-1.703 2.556a.017.017 0 0 0-.003.01l.001.006c0 .002.002.004.004.006l.006.004.007.001h10.964l.007-.001.006-.004.004-.006.001-.007a.017.017 0 0 0-.003-.01l-1.703-2.554a1.745 1.745 0 0 1-.294-.97V5A3.5 3.5 0 0 0 8 1.5Z"/>',
  'comment': '<path d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h4.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"/>',
  'check': '<path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.75.75 0 0 1 .018-1.042a.75.75 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0"/>',
  'file-diff': '<path d="M1 1.75C1 .784 1.784 0 2.75 0h7.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V4.664a.25.25 0 0 0-.073-.177l-2.914-2.914a.25.25 0 0 0-.177-.073ZM8 3.25a.75.75 0 0 1 .75.75v1.5h1.5a.75.75 0 0 1 0 1.5h-1.5v1.5a.75.75 0 0 1-1.5 0V7h-1.5a.75.75 0 0 1 0-1.5h1.5V4A.75.75 0 0 1 8 3.25m-3 8a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75"/>',
  'pin': '<path d="m11.294.984l3.722 3.722a1.75 1.75 0 0 1-.504 2.826l-1.327.613a3.09 3.09 0 0 0-1.707 2.084l-.584 2.454c-.317 1.332-1.972 1.8-2.94.832L5.75 11.311L1.78 15.28a.749.749 0 1 1-1.06-1.06l3.969-3.97l-2.204-2.204c-.968-.968-.5-2.623.832-2.94l2.454-.584a3.08 3.08 0 0 0 2.084-1.707l.613-1.327a1.75 1.75 0 0 1 2.826-.504M6.283 9.723l2.732 2.731a.25.25 0 0 0 .42-.119l.584-2.454a4.59 4.59 0 0 1 2.537-3.098l1.328-.613a.25.25 0 0 0 .072-.404l-3.722-3.722a.25.25 0 0 0-.404.072l-.613 1.328a4.58 4.58 0 0 1-3.098 2.537l-2.454.584a.25.25 0 0 0-.119.42l2.731 2.732Z"/>',
}

export function buildPreviewOverlayHtml(): string {
  const iconPathsJson = JSON.stringify(OCTICON_PATHS)
  const lightShadow = formatPreviewCardShadow('light')
  const darkShadow = formatPreviewCardShadow('dark')
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
<meta charset="UTF-8">
<style>
  :root {
    --card-bg: #ffffff;
    --card-border: rgba(22, 27, 34, 0.12);
    --card-shadow: ${lightShadow};
    --text-primary: #161b22;
    --text-secondary: #424a53;
    --text-muted: #59636e;
    --divider: rgba(22, 27, 34, 0.08);
    --pill-bg: rgba(89, 99, 110, 0.1);
    --avatar-ring: rgba(22, 27, 34, 0.1);
    --role-border: rgba(22, 27, 34, 0.18);
    --role-text: #424a53;
    --diff-add: #047857;
    --diff-del: #b91c1c;
    --comment-bg: rgba(22, 27, 34, 0.03);
    --comment-border: rgba(22, 27, 34, 0.14);
    --skeleton-base: rgba(89, 99, 110, 0.12);
    --skeleton-shine: rgba(89, 99, 110, 0.22);
    --tone-emerald: #047857;
    --tone-emerald-bg: rgba(16, 185, 129, 0.12);
    --tone-teal: #0f766e;
    --tone-teal-bg: rgba(20, 184, 166, 0.12);
    --tone-sky: #0369a1;
    --tone-sky-bg: rgba(14, 165, 233, 0.12);
    --tone-blue: #1d4ed8;
    --tone-blue-bg: rgba(59, 130, 246, 0.12);
    --tone-indigo: #4338ca;
    --tone-indigo-bg: rgba(99, 102, 241, 0.12);
    --tone-violet: #6d28d9;
    --tone-violet-bg: rgba(139, 92, 246, 0.12);
    --tone-purple: #7e22ce;
    --tone-purple-bg: rgba(168, 85, 247, 0.12);
    --tone-fuchsia: #a21caf;
    --tone-fuchsia-bg: rgba(217, 70, 239, 0.12);
    --tone-rose: #be123c;
    --tone-rose-bg: rgba(244, 63, 94, 0.12);
    --tone-red: #b91c1c;
    --tone-red-bg: rgba(239, 68, 68, 0.12);
    --tone-orange: #c2410c;
    --tone-orange-bg: rgba(249, 115, 22, 0.12);
    --tone-amber: #b45309;
    --tone-amber-bg: rgba(245, 158, 11, 0.12);
    --tone-yellow: #854d0e;
    --tone-yellow-bg: rgba(234, 179, 8, 0.14);
    --tone-neutral: #424a53;
    --tone-neutral-bg: rgba(89, 99, 110, 0.12);
  }
  html[data-theme="dark"] {
    --card-bg: #161b22;
    --card-border: rgba(246, 248, 250, 0.12);
    --card-shadow: ${darkShadow};
    --text-primary: #f6f8fa;
    --text-secondary: #cfd7df;
    --text-muted: #959da5;
    --divider: rgba(246, 248, 250, 0.08);
    --pill-bg: rgba(149, 157, 165, 0.15);
    --avatar-ring: rgba(246, 248, 250, 0.12);
    --role-border: rgba(246, 248, 250, 0.18);
    --role-text: #959da5;
    --diff-add: #34d399;
    --diff-del: #f87171;
    --comment-bg: rgba(246, 248, 250, 0.04);
    --comment-border: rgba(246, 248, 250, 0.16);
    --skeleton-base: rgba(149, 157, 165, 0.14);
    --skeleton-shine: rgba(149, 157, 165, 0.28);
    --tone-emerald: #6ee7b7;
    --tone-emerald-bg: rgba(16, 185, 129, 0.14);
    --tone-teal: #5eead4;
    --tone-teal-bg: rgba(20, 184, 166, 0.14);
    --tone-sky: #7dd3fc;
    --tone-sky-bg: rgba(14, 165, 233, 0.14);
    --tone-blue: #93c5fd;
    --tone-blue-bg: rgba(59, 130, 246, 0.14);
    --tone-indigo: #a5b4fc;
    --tone-indigo-bg: rgba(99, 102, 241, 0.14);
    --tone-violet: #c4b5fd;
    --tone-violet-bg: rgba(139, 92, 246, 0.14);
    --tone-purple: #d8b4fe;
    --tone-purple-bg: rgba(168, 85, 247, 0.14);
    --tone-fuchsia: #f0abfc;
    --tone-fuchsia-bg: rgba(217, 70, 239, 0.14);
    --tone-rose: #fda4af;
    --tone-rose-bg: rgba(244, 63, 94, 0.14);
    --tone-red: #fca5a5;
    --tone-red-bg: rgba(239, 68, 68, 0.14);
    --tone-orange: #fdba74;
    --tone-orange-bg: rgba(249, 115, 22, 0.14);
    --tone-amber: #fcd34d;
    --tone-amber-bg: rgba(245, 158, 11, 0.14);
    --tone-yellow: #fde047;
    --tone-yellow-bg: rgba(234, 179, 8, 0.14);
    --tone-neutral: #cfd7df;
    --tone-neutral-bg: rgba(149, 157, 165, 0.16);
  }
  * { box-sizing: border-box; }
  html, body {
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    background: transparent !important;
    color-scheme: normal;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--text-primary);
    -webkit-font-smoothing: antialiased;
    user-select: none;
    pointer-events: none;
  }
  #root {
    display: inline-block;
  }
  .card {
    background: var(--card-bg);
    border: 1px solid var(--card-border);
    border-radius: 11px;
    box-shadow: var(--card-shadow);
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: hidden;
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 11.5px;
    color: var(--text-muted);
  }
  .header-left {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .state-icon {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .state-icon svg {
    width: 14px;
    height: 14px;
    fill: currentColor;
  }
  .repo {
    font-weight: 500;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .number {
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .header-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .unread-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--tone-sky);
    flex-shrink: 0;
  }
  .time {
    font-size: 11px;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 10.5px;
    font-weight: 500;
    line-height: 1.35;
    white-space: nowrap;
  }
  .chip-icon {
    width: 11px;
    height: 11px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .chip-icon svg {
    width: 11px;
    height: 11px;
    fill: currentColor;
  }
  .role-chip {
    display: inline-flex;
    align-items: center;
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid var(--role-border);
    background: transparent;
    color: var(--role-text);
    font-size: 10px;
    font-weight: 500;
    line-height: 1.3;
    white-space: nowrap;
  }
  .comment-count {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 10.5px;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .comment-count svg {
    width: 11.5px;
    height: 11.5px;
    fill: currentColor;
    flex-shrink: 0;
  }
  .title {
    margin: 0;
    font-size: 13.5px;
    font-weight: 600;
    line-height: 1.35;
    color: var(--text-primary);
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .meta-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--text-muted);
  }
  .author {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-secondary);
    font-weight: 500;
    min-width: 0;
  }
  .avatar {
    width: 16px;
    height: 16px;
    border-radius: 999px;
    object-fit: cover;
    flex-shrink: 0;
    background: var(--pill-bg);
    box-shadow: 0 0 0 1px var(--avatar-ring);
  }
  .avatar-fallback {
    width: 16px;
    height: 16px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 9.5px;
    font-weight: 600;
    text-transform: uppercase;
    background: var(--pill-bg);
    color: var(--text-secondary);
    flex-shrink: 0;
    box-shadow: 0 0 0 1px var(--avatar-ring);
  }
  .pr-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    padding-top: 6px;
    border-top: 1px solid var(--divider);
    font-size: 11px;
  }
  .diff-stats {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10.5px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .diff-add { color: var(--diff-add); }
  .diff-del { color: var(--diff-del); }
  .diff-files { color: var(--text-muted); font-weight: 500; }
  .branch-row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    max-width: 100%;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 10.5px;
    color: var(--text-muted);
  }
  .branch-name {
    background: var(--pill-bg);
    color: var(--text-secondary);
    padding: 0 5px;
    border-radius: 4px;
    max-width: 145px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .labels {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .label-pill {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 10.5px;
    font-weight: 500;
    line-height: 1.4;
    border: 1px solid transparent;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .body {
    margin: 0;
    padding-top: 6px;
    border-top: 1px solid var(--divider);
    font-size: 12px;
    line-height: 1.48;
    color: var(--text-secondary);
    white-space: pre-line;
    display: -webkit-box;
    -webkit-line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .comment-box {
    background: var(--comment-bg);
    border-left: 2px solid var(--comment-border);
    border-radius: 0 6px 6px 0;
    padding: 6px 8px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .comment-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 10.5px;
    color: var(--text-muted);
  }
  .comment-author {
    font-weight: 600;
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .comment-body {
    margin: 0;
    font-size: 11.5px;
    line-height: 1.4;
    color: var(--text-secondary);
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .skeleton-group {
    padding-top: 6px;
    border-top: 1px solid var(--divider);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .skeleton-line {
    height: 10px;
    border-radius: 5px;
    background: linear-gradient(90deg, var(--skeleton-base) 25%, var(--skeleton-shine) 50%, var(--skeleton-base) 75%);
    background-size: 200% 100%;
    animation: shimmer 1.25s ease-in-out infinite;
  }
  @keyframes shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    .skeleton-line {
      animation: none;
      background: var(--skeleton-base);
    }
  }
  .tone-emerald { color: var(--tone-emerald); }
  .tone-purple { color: var(--tone-purple); }
  .tone-red { color: var(--tone-red); }
  .tone-sky { color: var(--tone-sky); }
  .tone-amber { color: var(--tone-amber); }
  .tone-neutral { color: var(--tone-neutral); }
  .chip-emerald { color: var(--tone-emerald); background: var(--tone-emerald-bg); }
  .chip-teal { color: var(--tone-teal); background: var(--tone-teal-bg); }
  .chip-sky { color: var(--tone-sky); background: var(--tone-sky-bg); }
  .chip-blue { color: var(--tone-blue); background: var(--tone-blue-bg); }
  .chip-indigo { color: var(--tone-indigo); background: var(--tone-indigo-bg); }
  .chip-violet { color: var(--tone-violet); background: var(--tone-violet-bg); }
  .chip-purple { color: var(--tone-purple); background: var(--tone-purple-bg); }
  .chip-fuchsia { color: var(--tone-fuchsia); background: var(--tone-fuchsia-bg); }
  .chip-rose { color: var(--tone-rose); background: var(--tone-rose-bg); }
  .chip-red { color: var(--tone-red); background: var(--tone-red-bg); }
  .chip-orange { color: var(--tone-orange); background: var(--tone-orange-bg); }
  .chip-amber { color: var(--tone-amber); background: var(--tone-amber-bg); }
  .chip-yellow { color: var(--tone-yellow); background: var(--tone-yellow-bg); }
  .chip-neutral { color: var(--tone-neutral); background: var(--tone-neutral-bg); }
</style>
</head>
<body>
<div id="root"><article id="card" class="card"></article></div>
<script>
(() => {
  const ICONS = ${iconPathsJson};
  const root = document.getElementById('root');
  const card = document.getElementById('card');

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function makeIcon(iconKey, className) {
    const wrap = el('span', className);
    const svgPath = ICONS[iconKey] || ICONS.bell;
    wrap.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true">' + svgPath + '</svg>';
    return wrap;
  }

  function makeChip(label, tone, iconKey) {
    const chip = el('span', 'chip chip-' + (tone || 'neutral'));
    if (iconKey) chip.appendChild(makeIcon(iconKey, 'chip-icon'));
    chip.appendChild(document.createTextNode(label));
    return chip;
  }

  function makeAvatar(login, url) {
    const fallback = el('span', 'avatar-fallback', (login || '?').slice(0, 1));
    if (!url) return fallback;
    const img = document.createElement('img');
    img.className = 'avatar';
    img.referrerPolicy = 'no-referrer';
    img.alt = login || '';
    img.src = url;
    img.onerror = () => img.replaceWith(fallback);
    return img;
  }

  function renderHeader(model) {
    const header = el('div', 'header');
    const left = el('div', 'header-left');
    left.appendChild(makeIcon(model.iconKey, 'state-icon tone-' + model.iconTone));
    left.appendChild(el('span', 'repo', model.repoFullName));
    if (model.subjectNumber) left.appendChild(el('span', 'number', '#' + model.subjectNumber));
    header.appendChild(left);

    const right = el('div', 'header-right');
    if (model.unread) right.appendChild(el('span', 'unread-dot'));
    if (model.stateLabel && model.stateTone) {
      right.appendChild(makeChip(model.stateLabel, model.stateTone));
    }
    if (model.relativeTime) right.appendChild(el('span', 'time', model.relativeTime));
    header.appendChild(right);
    return header;
  }

  function renderMetaRow(model) {
    const meta = el('div', 'meta-row');
    if (model.authorLogin) {
      const author = el('span', 'author');
      author.appendChild(makeAvatar(model.authorLogin, model.authorAvatarUrl));
      author.appendChild(el('span', '', model.authorLogin));
      meta.appendChild(author);
    }
    if (model.authorRole) {
      meta.appendChild(el('span', 'role-chip', model.authorRole));
    }
    if (model.openedLabel) {
      meta.appendChild(el('span', 'time', model.openedLabel));
    }
    if (model.reasonLabel) {
      meta.appendChild(makeChip(model.reasonLabel, model.reasonTone));
    }
    if (model.pinned) {
      meta.appendChild(makeChip(model.pinnedLabel, 'amber', 'pin'));
    }
    if (typeof model.commentCount === 'number' && model.commentCount > 0) {
      const count = el('span', 'comment-count');
      if (model.commentCountTitle) count.title = model.commentCountTitle;
      count.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true">' + ICONS.comment + '</svg>';
      count.appendChild(document.createTextNode(String(model.commentCount)));
      meta.appendChild(count);
    }
    return meta.childNodes.length > 0 ? meta : null;
  }

  function renderPrBar(model) {
    const hasDiff = typeof model.additions === 'number' || typeof model.deletions === 'number';
    const hasBranch = Boolean(model.headRefName && model.baseRefName);
    if (!hasDiff && !model.review && !hasBranch) return null;

    const bar = el('div', 'pr-bar');
    if (hasDiff) {
      const diff = el('span', 'diff-stats');
      if (typeof model.additions === 'number') diff.appendChild(el('span', 'diff-add', '+' + model.additions));
      if (typeof model.deletions === 'number') diff.appendChild(el('span', 'diff-del', '-' + model.deletions));
      if (model.changedFilesLabel) {
        diff.appendChild(el('span', 'diff-files', model.changedFilesLabel));
      }
      bar.appendChild(diff);
    }
    if (model.review) {
      bar.appendChild(makeChip(model.review.label, model.review.tone, model.review.iconKey));
    }
    if (hasBranch) {
      const branch = el('div', 'branch-row');
      branch.appendChild(el('span', 'branch-name', model.headRefName));
      branch.appendChild(el('span', '', '→'));
      branch.appendChild(el('span', 'branch-name', model.baseRefName));
      bar.appendChild(branch);
    }
    return bar;
  }

  function renderLabels(model) {
    if (!model.labels || model.labels.length === 0) return null;
    const row = el('div', 'labels');
    for (const label of model.labels) {
      const pill = el('span', 'label-pill', label.name);
      pill.style.background = label.background;
      pill.style.borderColor = label.border;
      pill.style.color = label.color;
      row.appendChild(pill);
    }
    return row;
  }

  function renderLatestComment(comment) {
    const box = el('div', 'comment-box');
    const head = el('div', 'comment-header');
    head.appendChild(el('span', 'comment-author', comment.heading));
    if (comment.relativeTime) head.appendChild(el('span', 'time', comment.relativeTime));
    box.appendChild(head);
    box.appendChild(el('p', 'comment-body', comment.bodyExcerpt));
    return box;
  }

  function renderSkeleton() {
    const group = el('div', 'skeleton-group');
    for (const width of ['92%', '78%', '56%']) {
      const line = el('div', 'skeleton-line');
      line.style.width = width;
      group.appendChild(line);
    }
    return group;
  }

  window.__renderPreview = (model, cardWidth, padding) => {
    document.documentElement.lang = model.locale || 'en';
    document.documentElement.dataset.theme = model.theme === 'dark' ? 'dark' : 'light';
    root.style.padding = padding.top + 'px ' + padding.right + 'px ' + padding.bottom + 'px ' + padding.left + 'px';
    card.style.width = cardWidth + 'px';
    card.replaceChildren();

    card.appendChild(renderHeader(model));
    card.appendChild(el('h3', 'title', model.title));

    const meta = renderMetaRow(model);
    if (meta) card.appendChild(meta);

    const prBar = renderPrBar(model);
    if (prBar) card.appendChild(prBar);

    const labels = renderLabels(model);
    if (labels) card.appendChild(labels);

    if (model.bodyExcerpt) {
      card.appendChild(el('p', 'body', model.bodyExcerpt));
    }
    if (model.latestComment) {
      card.appendChild(renderLatestComment(model.latestComment));
    }
    if (model.loading) {
      card.appendChild(renderSkeleton());
    }

    return Math.ceil(card.getBoundingClientRect().height || card.scrollHeight || 160);
  };
})();
</script>
</body>
</html>`
}
