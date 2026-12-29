<script setup lang="ts">
import type { SemanticBadgeTone } from '../../shared/row-display'
import type {
  AppSettings,
  CiRollupState,
  NotificationItem,
  PinPriority,
  ReactionCounts,
} from '../../shared/types'
import { computed, shallowRef, watch } from 'vue'
import { getReasonLabel, REACTION_EMOJI, REASON_META } from '../../shared/constants'
import { formatRelativeTime } from '../../shared/filter'
import { formatLabelColors } from '../../shared/hover-preview'
import {
  getReasonBadgeTone,
  getVisibleAuthorRoleLabel,
  getVisibleReviewDecision,
} from '../../shared/row-display'
import { formatRuleActionLabel, formatRuleMatchName } from '../../shared/rules'
import { resolveSubjectNumber } from '../../shared/url'
import { useI18n } from '../composables/useI18n'
import RepoAvatar from './RepoAvatar.vue'

interface Props {
  item: NotificationItem
  selected: boolean
  multiSelected?: boolean
  multiSelectActive?: boolean
  settings: AppSettings
  resolvedTheme: 'light' | 'dark'
  hideRepo?: boolean
}

interface Emits {
  (e: 'select', item: NotificationItem): void
  (e: 'toggleSelect', item: NotificationItem): void
  (e: 'rangeSelect', item: NotificationItem, additive: boolean): void
  (e: 'markDone', id: string): void
  (e: 'unsubscribe', id: string): void
  (e: 'togglePin', id: string): void
  (e: 'editPinNote', item: NotificationItem): void
  (e: 'contextmenu', item: NotificationItem, event: MouseEvent): void
  (e: 'hoverStart', item: NotificationItem, el: HTMLElement): void
  (e: 'hoverEnd', id: string): void
  (e: 'hoverCancel'): void
}

interface BadgeMeta {
  label: string
  className: string
  icon?: string
}

interface CiStatusMeta {
  icon: string
  color: string
  title: string
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { locale, t } = useI18n()

const MAX_VISIBLE_LABELS = 4

const BADGE_TONE_CLASSES: Record<SemanticBadgeTone, string> = {
  amber: 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
  emerald: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  teal: 'bg-teal-500/12 text-teal-700 dark:text-teal-300',
  sky: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
  blue: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
  indigo: 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
  violet: 'bg-violet-500/12 text-violet-700 dark:text-violet-300',
  purple: 'bg-purple-500/12 text-purple-700 dark:text-purple-300',
  fuchsia: 'bg-fuchsia-500/12 text-fuchsia-700 dark:text-fuchsia-300',
  rose: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
  red: 'bg-red-500/12 text-red-700 dark:text-red-300',
  orange: 'bg-orange-500/12 text-orange-700 dark:text-orange-300',
  yellow: 'bg-yellow-500/14 text-yellow-800 dark:text-yellow-300',
  neutral: 'bg-neutral-500/12 text-neutral-600 dark:text-neutral-300',
}

const REVIEW_ICON_CLASSES: Record<'check' | 'file-diff', string> = {
  'check': 'i-octicon-check-16',
  'file-diff': 'i-octicon-file-diff-16',
}

const CI_STATUS_ICONS: Record<CiRollupState, { icon: string, color: string }> = {
  SUCCESS: {
    icon: 'i-octicon-check-16',
    color: 'text-emerald-600 dark:text-emerald-400',
  },
  FAILURE: {
    icon: 'i-octicon-x-16',
    color: 'text-red-600 dark:text-red-400',
  },
  ERROR: {
    icon: 'i-octicon-x-16',
    color: 'text-red-600 dark:text-red-400',
  },
  PENDING: {
    icon: 'i-octicon-dot-fill-16',
    color: 'text-amber-600 dark:text-amber-400',
  },
  EXPECTED: {
    icon: 'i-octicon-dot-fill-16',
    color: 'text-amber-600 dark:text-amber-400',
  },
}

const authorAvatarFailed = shallowRef(false)

watch(
  () => props.item.enrichment?.author?.avatarUrl,
  () => {
    authorAvatarFailed.value = false
  },
)

const stateIcon = computed(() => {
  const kind = props.item.subjectKind
  const state = props.item.enrichment?.state ?? 'unknown'

  if (kind === 'pull_request') {
    if (state === 'merged')
      return { icon: 'i-octicon-git-merge-16', color: 'text-purple-600 dark:text-purple-400' }
    if (state === 'closed')
      return { icon: 'i-octicon-git-pull-request-closed-16', color: 'text-red-600 dark:text-red-400' }
    if (state === 'draft')
      return { icon: 'i-octicon-git-pull-request-draft-16', color: 'text-neutral-500 dark:text-neutral-400' }
    return { icon: 'i-octicon-git-pull-request-16', color: 'text-emerald-600 dark:text-emerald-400' }
  }
  if (kind === 'issue') {
    if (state === 'closed')
      return { icon: 'i-octicon-issue-closed-16', color: 'text-purple-600 dark:text-purple-400' }
    return { icon: 'i-octicon-issue-opened-16', color: 'text-emerald-600 dark:text-emerald-400' }
  }
  if (kind === 'discussion') {
    return {
      icon: 'i-octicon-comment-discussion-16',
      color: state === 'closed'
        ? 'text-neutral-500 dark:text-neutral-400'
        : 'text-emerald-600 dark:text-emerald-400',
    }
  }
  if (kind === 'release')
    return { icon: 'i-octicon-tag-16', color: 'text-sky-600 dark:text-sky-400' }
  if (kind === 'commit')
    return { icon: 'i-octicon-git-commit-16', color: 'text-neutral-500 dark:text-neutral-400' }
  if (kind === 'check_suite')
    return { icon: 'i-octicon-workflow-16', color: 'text-neutral-500 dark:text-neutral-400' }
  if (kind === 'security_alert')
    return { icon: 'i-octicon-shield-16', color: 'text-red-600 dark:text-red-400' }
  return { icon: 'i-octicon-bell-16', color: 'text-neutral-500 dark:text-neutral-400' }
})

const rowDisplay = computed(() => props.settings.rowDisplay)
const reasonMeta = computed(() => REASON_META[props.item.reason] ?? REASON_META.unknown)
const reasonLabel = computed(() => getReasonLabel(props.item.reason, locale.value))
const reasonBadgeClass = computed(() => BADGE_TONE_CLASSES[getReasonBadgeTone(props.item.reason)])

const authorInfo = computed(() => {
  if (!rowDisplay.value.author)
    return null
  const author = props.item.enrichment?.author
  return author?.login ? author : null
})

const authorRoleLabel = computed<string | null>(() => {
  if (!rowDisplay.value.authorAssociation)
    return null
  return getVisibleAuthorRoleLabel(props.item.enrichment?.authorAssociation, locale.value) ?? null
})

const ciStatusMeta = computed<CiStatusMeta | null>(() => {
  if (!rowDisplay.value.ciStatus)
    return null
  const status = props.item.enrichment?.ciStatus
  if (!status)
    return null
  const visual = CI_STATUS_ICONS[status]
  if (!visual)
    return null
  return {
    ...visual,
    title: t(`ciStatus.${status}`),
  }
})

const reviewStatusMeta = computed<BadgeMeta | null>(() => {
  if (!rowDisplay.value.reviewStatus)
    return null
  const decision = getVisibleReviewDecision(props.item.enrichment?.reviewDecision, locale.value)
  if (!decision)
    return null
  return {
    label: decision.label,
    icon: REVIEW_ICON_CLASSES[decision.iconKey],
    className: BADGE_TONE_CLASSES[decision.tone],
  }
})

const diffStats = computed<{ additions: number, deletions: number } | null>(() => {
  if (!rowDisplay.value.diffStats)
    return null
  const additions = props.item.enrichment?.additions
  const deletions = props.item.enrichment?.deletions
  if (typeof additions !== 'number' || typeof deletions !== 'number')
    return null
  return { additions, deletions }
})

const commentCount = computed<number>(() => {
  if (!rowDisplay.value.comments)
    return 0
  const count = props.item.enrichment?.commentCount
  return typeof count === 'number' && count > 0
    ? count
    : 0
})

const visibleLabels = computed(() => {
  if (!rowDisplay.value.labels)
    return []
  const labels = props.item.enrichment?.labels
  if (!labels || labels.length === 0)
    return []
  return labels.slice(0, MAX_VISIBLE_LABELS).map(label => ({
    name: label.name,
    style: formatLabelColors(label.color, props.resolvedTheme),
  }))
})

const overflowLabelNames = computed<string[]>(() => {
  if (!rowDisplay.value.labels)
    return []
  const labels = props.item.enrichment?.labels
  if (!labels || labels.length <= MAX_VISIBLE_LABELS)
    return []
  return labels.slice(MAX_VISIBLE_LABELS).map(label => label.name)
})

const REACTION_KEYS = Object.keys(REACTION_EMOJI) as Array<keyof ReactionCounts>

const notableReactions = computed(() => {
  if (!rowDisplay.value.reactions || !props.item.enrichment?.reactions)
    return []
  const reactions = props.item.enrichment.reactions
  const result: Array<{ emoji: string, count: number }> = []
  for (let i = 0; i < REACTION_KEYS.length && result.length < 3; i++) {
    const key = REACTION_KEYS[i]
    const count = reactions[key]
    if (count >= 3)
      result.push({ emoji: REACTION_EMOJI[key], count })
  }
  return result
})

const subjectNumber = computed(() => resolveSubjectNumber(props.item))
const showInlineSubjectNumber = computed(() => Boolean(subjectNumber.value) && (props.hideRepo || !props.settings.hideIssueNumber))
const relativeTime = computed(() => formatRelativeTime(props.item.updatedAt, undefined, locale.value))

const dryRunDisplay = computed(() => {
  const match = props.item.dryRunMatch
  if (!match)
    return null
  return {
    ruleName: formatRuleMatchName(match.ruleId, match.ruleName, locale.value),
    action: formatRuleActionLabel(match.action, locale.value),
  }
})

const hasLeftMetadata = computed(() => {
  return !props.hideRepo
    || Boolean(authorInfo.value)
    || Boolean(authorRoleLabel.value)
    || Boolean(ciStatusMeta.value)
    || Boolean(reviewStatusMeta.value)
    || Boolean(diffStats.value)
    || commentCount.value > 0
    || notableReactions.value.length > 0
})

const hasStatusBadges = computed(() => {
  return !reasonMeta.value.hidden
    || props.item.pinned
    || Boolean(props.item.dryRunMatch)
})

const hasMetadataRow = computed(() => hasLeftMetadata.value || hasStatusBadges.value)
const hasLabelsRow = computed(() => visibleLabels.value.length > 0)

const isHighlighted = computed(() => (
  props.multiSelectActive
    ? Boolean(props.multiSelected)
    : props.selected
))

const ariaSelected = computed(() => {
  if (!props.multiSelectActive)
    return undefined
  return props.multiSelected
    ? 'true'
    : 'false'
})

const PIN_PRIORITY_BADGE_CLASSES: Record<Exclude<PinPriority, 'none'>, string> = {
  high: BADGE_TONE_CLASSES.rose,
  medium: BADGE_TONE_CLASSES.amber,
  low: BADGE_TONE_CLASSES.sky,
}

const pinBadgeMeta = computed<{ label: string, className: string } | null>(() => {
  if (!props.item.pinned)
    return null
  const priority = props.item.pinPriority
  if (priority && priority !== 'none') {
    return {
      label: t(`pin.badge.${priority}`),
      className: PIN_PRIORITY_BADGE_CLASSES[priority],
    }
  }
  return {
    label: t('pin.badge.pinned'),
    className: BADGE_TONE_CLASSES.amber,
  }
})

function onMouseEnter(event: MouseEvent): void {
  const el = event.currentTarget
  if (el instanceof HTMLElement)
    emit('hoverStart', props.item, el)
}

function onMouseDown(event: MouseEvent): void {
  emit('hoverCancel')
  if (event.shiftKey || event.metaKey || event.ctrlKey)
    event.preventDefault()
}

function onClick(event: MouseEvent): void {
  if (event.shiftKey) {
    emit('rangeSelect', props.item, event.metaKey || event.ctrlKey)
    return
  }
  if (event.metaKey || event.ctrlKey) {
    emit('toggleSelect', props.item)
    return
  }
  emit('select', props.item)
}

function onContextMenu(event: MouseEvent): void {
  emit('hoverCancel')
  emit('contextmenu', props.item, event)
}
</script>

<template>
  <div
    :data-notification-id="item.id"
    tabindex="0"
    :aria-current="selected ? 'true' : undefined"
    :aria-selected="ariaSelected"
    class="group px-4 py-2 border-b border-neutral-200/70 bg-[var(--row-bg)] flex gap-2.5 cursor-pointer transition-colors items-start relative focus-visible:outline-none dark:border-neutral-800/70 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-inset"
    :class="isHighlighted
      ? '[--row-bg:#e0f4fe] dark:[--row-bg:#0b2738]'
      : '[--row-bg:#fff] dark:[--row-bg:var(--colors-neutral-950)] hover:[--row-bg:var(--colors-neutral-50)] focus-within:[--row-bg:var(--colors-neutral-50)] dark:hover:[--row-bg:var(--colors-neutral-900)] dark:focus-within:[--row-bg:var(--colors-neutral-900)]'"
    @mouseenter="onMouseEnter"
    @mouseleave="emit('hoverEnd', item.id)"
    @mousedown="onMouseDown"
    @contextmenu.prevent.stop="onContextMenu"
    @click="onClick"
    @keydown.enter.self.prevent="emit('select', item)"
    @keydown.space.self.prevent="emit('select', item)"
  >
    <span
      v-if="item.unread"
      aria-hidden="true"
      class="rounded-full bg-sky-500 w-0.75 bottom-1.5 left-0.5 top-1.5 absolute"
    />

    <button
      v-if="multiSelectActive"
      type="button"
      :aria-label="multiSelected ? t('row.deselectNotification') : t('row.selectNotification')"
      :aria-pressed="multiSelected"
      class="mt-0.5 border rounded-[3.5px] flex shrink-0 h-3.5 w-3.5 cursor-pointer transition-colors items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70"
      :class="multiSelected
        ? 'border-sky-600 bg-sky-600 text-white dark:border-sky-500 dark:bg-sky-500'
        : 'border-neutral-300 bg-transparent text-transparent hover:border-neutral-400 dark:border-neutral-600 dark:hover:border-neutral-500'"
      @click.stop="emit('toggleSelect', item)"
    >
      <span
        v-if="multiSelected"
        class="i-lucide-check text-[10px]"
        aria-hidden="true"
      />
    </button>

    <span
      class="text-sm mt-0.5 shrink-0"
      :class="[stateIcon.icon, stateIcon.color]"
      aria-hidden="true"
    />

    <div class="flex-1 min-w-0">
      <div class="flex gap-1.5 items-start justify-between relative">
        <p
          class="text-[12.5px] leading-snug m-0 break-words line-clamp-2"
          :class="item.unread ? 'font-semibold text-neutral-900 dark:text-neutral-50' : 'text-neutral-800 dark:text-neutral-200'"
        >
          <span>{{ item.title }}</span>
          <span
            v-if="showInlineSubjectNumber"
            class="text-[11px] font-normal ml-1 whitespace-nowrap tabular-nums"
            :class="isHighlighted ? 'text-neutral-600 dark:text-neutral-300' : 'text-neutral-500 dark:text-neutral-400'"
          >#{{ subjectNumber }}</span>
        </p>

        <span
          class="text-[11px] mt-0.5 shrink-0 tabular-nums group-focus-within:opacity-0 group-hover:opacity-0"
          :class="isHighlighted ? 'text-neutral-600 dark:text-neutral-300' : 'text-neutral-500 dark:text-neutral-400'"
        >
          {{ relativeTime }}
        </span>

        <div class="pl-6 bg-[linear-gradient(to_right,transparent,var(--row-bg)_24px)] opacity-0 flex pointer-events-none items-center right-0 absolute group-focus-within:opacity-100 group-hover:opacity-100 -top-0.5">
          <div
            class="flex gap-0.5 items-center group-focus-within:pointer-events-auto group-hover:pointer-events-auto"
            @click.stop
          >
            <button
              type="button"
              class="icon-btn p-1!"
              :title="t('row.unsubscribeAndMuteTitle')"
              :aria-label="t('row.unsubscribeAndMuteAria')"
              @click="emit('unsubscribe', item.id)"
            >
              <span class="i-lucide-bell-off text-xs" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="icon-btn p-1!"
              :class="item.pinned ? 'text-amber-600! dark:text-amber-400!' : ''"
              :title="item.pinned ? t('row.unpinWithNoteHint') : t('row.pinWithNoteHint')"
              :aria-label="item.pinned ? t('row.unpinAria') : t('row.pinAria')"
              :aria-pressed="item.pinned"
              @click="emit('togglePin', item.id)"
              @contextmenu.prevent.stop="emit('hoverCancel'); emit('editPinNote', item)"
            >
              <span class="i-lucide-pin text-xs" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="icon-btn p-1! hover:text-emerald-700! dark:hover:text-emerald-400!"
              :title="t('row.markDoneTitle')"
              :aria-label="t('row.markDoneAria')"
              @click="emit('markDone', item.id)"
            >
              <span class="i-lucide-check text-xs" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div
        v-if="hasMetadataRow"
        class="text-[11px] text-neutral-600 mt-1 flex gap-1.5 items-center dark:text-neutral-400"
      >
        <div
          v-if="hasLeftMetadata"
          class="flex flex-1 flex-wrap gap-x-2 gap-y-1 min-w-0 items-center"
        >
          <span
            v-if="!hideRepo"
            class="flex gap-1.5 min-w-0 items-center"
          >
            <RepoAvatar
              :repo-full-name="item.repoFullName"
              :repo-owner="item.repoOwner"
              :avatar-url="item.repoOwnerAvatarUrl"
            />
            <span class="truncate">{{ item.repoFullName }}</span>
          </span>

          <span
            v-if="authorInfo"
            class="inline-flex gap-1.25 min-w-0 items-center"
            :title="t('row.authorTitle', { login: authorInfo.login })"
          >
            <img
              v-if="authorInfo.avatarUrl && !authorAvatarFailed"
              :src="authorInfo.avatarUrl"
              alt=""
              aria-hidden="true"
              loading="lazy"
              decoding="async"
              class="rounded-full bg-neutral-100 shrink-0 h-4 w-4 ring-1 ring-black/10 object-cover dark:bg-neutral-800 dark:ring-white/12"
              @error="authorAvatarFailed = true"
            >
            <span class="max-w-28 truncate">{{ authorInfo.login }}</span>
          </span>

          <span
            v-if="authorRoleLabel"
            class="text-[10px] text-neutral-600 leading-tight font-medium px-1.25 py-px border border-neutral-300/80 rounded shrink-0 dark:text-neutral-400 dark:border-neutral-700"
            :title="t('row.authorRoleTitle', { role: authorRoleLabel })"
          >
            {{ authorRoleLabel }}
          </span>

          <span
            v-if="ciStatusMeta"
            class="inline-flex shrink-0 items-center"
            :title="ciStatusMeta.title"
            :aria-label="ciStatusMeta.title"
          >
            <span
              class="text-xs"
              :class="[ciStatusMeta.icon, ciStatusMeta.color]"
              aria-hidden="true"
            />
          </span>

          <span
            v-if="reviewStatusMeta"
            class="text-[10.5px] leading-tight font-medium px-1.5 py-px rounded inline-flex shrink-0 gap-1 items-center"
            :class="reviewStatusMeta.className"
            :title="t('row.reviewStatusTitle', { status: reviewStatusMeta.label })"
          >
            <span
              v-if="reviewStatusMeta.icon"
              class="text-[10.5px]"
              :class="reviewStatusMeta.icon"
              aria-hidden="true"
            />
            {{ reviewStatusMeta.label }}
          </span>

          <span
            v-if="diffStats"
            class="text-[10.5px] font-medium inline-flex shrink-0 gap-1 items-center tabular-nums"
            :title="t('row.diffStatsTitle', { additions: diffStats.additions, deletions: diffStats.deletions })"
          >
            <span class="text-emerald-700 dark:text-emerald-400">+{{ diffStats.additions }}</span>
            <span class="text-red-700 dark:text-red-400">-{{ diffStats.deletions }}</span>
          </span>

          <span
            v-if="commentCount > 0"
            class="text-[10.5px] text-neutral-600 inline-flex shrink-0 gap-0.5 items-center tabular-nums dark:text-neutral-400"
            :title="commentCount === 1 ? t('row.commentOne', { count: commentCount }) : t('row.commentOther', { count: commentCount })"
          >
            <span class="i-octicon-comment-16 text-[11px]" aria-hidden="true" />
            {{ commentCount }}
          </span>

          <span
            v-for="reaction in notableReactions"
            :key="reaction.emoji"
            class="text-[10.5px] text-neutral-600 shrink-0 tabular-nums dark:text-neutral-400"
          >
            {{ reaction.emoji }} {{ reaction.count }}
          </span>
        </div>

        <div
          v-if="hasStatusBadges"
          class="ml-auto flex shrink-0 gap-1.5 items-center"
        >
          <span
            v-if="pinBadgeMeta"
            class="text-[10.5px] leading-tight font-medium px-1.5 py-px rounded inline-flex gap-0.5 items-center"
            :class="pinBadgeMeta.className"
          >
            <span class="i-lucide-pin text-[10px]" aria-hidden="true" />
            {{ pinBadgeMeta.label }}
          </span>

          <span
            v-if="!reasonMeta.hidden"
            class="text-[10.5px] leading-tight font-medium px-1.5 py-px rounded"
            :class="reasonBadgeClass"
          >
            {{ reasonLabel }}
          </span>

          <span
            v-if="dryRunDisplay"
            class="text-[10.5px] text-orange-700 leading-tight font-medium px-1.5 py-px rounded bg-orange-500/15 dark:text-orange-300"
            :title="t('row.dryRunMatchTitle', { ruleName: dryRunDisplay.ruleName, action: dryRunDisplay.action })"
          >
            {{ t('row.noiseBadge', { ruleName: dryRunDisplay.ruleName }) }}
          </span>
        </div>
      </div>

      <div
        v-if="hasLabelsRow"
        class="mt-1 flex flex-wrap gap-1 items-center"
      >
        <span
          v-for="label in visibleLabels"
          :key="label.name"
          class="text-[10px] leading-tight font-medium px-1.5 py-px border rounded-full max-w-[140px] truncate"
          :style="{
            backgroundColor: label.style.background,
            borderColor: label.style.border,
            color: label.style.color,
          }"
          :title="label.name"
        >
          {{ label.name }}
        </span>
        <span
          v-if="overflowLabelNames.length > 0"
          class="text-[10px] text-neutral-600 leading-tight font-medium px-1.25 py-px rounded-full bg-neutral-500/12 tabular-nums dark:text-neutral-300"
          :title="overflowLabelNames.join(', ')"
        >
          +{{ overflowLabelNames.length }}
        </span>
      </div>

      <div
        v-if="item.pinned && item.pinNote"
        class="text-[11px] text-amber-800/90 mt-1 flex gap-1 min-w-0 items-center dark:text-amber-200/80"
        :title="item.pinNote"
      >
        <span class="i-lucide-sticky-note text-[10.5px] opacity-75 shrink-0" aria-hidden="true" />
        <span class="truncate">{{ item.pinNote }}</span>
      </div>
    </div>
  </div>
</template>
