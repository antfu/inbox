<script setup lang="ts">
import type { SubjectTypeCounts } from '../../shared/filter'
import type {
  AppSettings,
  AuthStatus,
  FilterTab,
  RowDisplaySettings,
  SubjectTypeFilter,
  SyncStatus,
  UpdateState,
} from '../../shared/types'
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { APP_TITLE } from '../../shared/constants'
import { formatRateLimitResetLabel, formatResetCountdown, isRateLimitError } from '../../shared/rate-limit'
import { useI18n } from '../composables/useI18n'
import {
  estimateFilterButtonWidth,
  shouldShowFilterLabels,
  splitIntoBalancedRows,
  TRAY_HORIZONTAL_INSET,
  TRAY_ITEM_GAP,
} from '../utils/balanced-rows'
import { getCategoryLabel, getCategoryTitle, NOTIFICATION_CATEGORIES } from '../utils/categories'
import RowDisplayMenu from './RowDisplayMenu.vue'

interface TabCounts {
  repos: number
  inbox: number
  unread: number
  participating: number
  mentions: number
  pinned: number
  dismissed: number
}

interface SubjectTypeOption {
  id: SubjectTypeFilter
  label: string
  title: string
  icon: string
  iconClass: string
}

interface FilterTabOption {
  id: FilterTab
  label: string
  title: string
  icon: string
  activeIconClass: string
}

interface Props {
  activeTab: FilterTab
  subjectType: SubjectTypeFilter
  searchQuery: string
  settings: AppSettings
  resolvedTheme: 'light' | 'dark'
  authStatus: AuthStatus
  syncStatus: SyncStatus
  updateState: UpdateState
  counts: TabCounts
  subjectTypeCounts: SubjectTypeCounts
  hasTrafficLights: boolean
}

interface Emits {
  (e: 'update:activeTab', tab: FilterTab): void
  (e: 'update:subjectType', type: SubjectTypeFilter): void
  (e: 'update:searchQuery', query: string): void
  (e: 'updateRowDisplay', rowDisplay: RowDisplaySettings): void
  (e: 'displayMenuOpenChange', open: boolean): void
  (e: 'sync', force?: boolean): void
  (e: 'toggleTheme'): void
  (e: 'openSettings'): void
  (e: 'installUpdate'): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { locale, t } = useI18n()

const ALWAYS_VISIBLE_SUBJECT_TYPES: ReadonlySet<SubjectTypeFilter> = new Set([
  'all',
  'prs',
  'issues',
])

const FILTER_TAB_ICONS: ReadonlyArray<{ id: FilterTab, icon: string, activeIconClass: string }> = [
  {
    id: 'repos',
    icon: 'i-lucide-folder-tree',
    activeIconClass: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    id: 'inbox',
    icon: 'i-lucide-inbox',
    activeIconClass: '',
  },
  {
    id: 'unread',
    icon: 'i-lucide-bell-dot',
    activeIconClass: 'text-sky-600 dark:text-sky-400',
  },
  {
    id: 'mentions',
    icon: 'i-lucide-at-sign',
    activeIconClass: 'text-violet-600 dark:text-violet-400',
  },
  {
    id: 'participating',
    icon: 'i-lucide-flame',
    activeIconClass: 'text-orange-600 dark:text-orange-400',
  },
  {
    id: 'pinned',
    icon: 'i-lucide-pin',
    activeIconClass: 'text-amber-600 dark:text-amber-400',
  },
  {
    id: 'dismissed',
    icon: 'i-lucide-archive',
    activeIconClass: '',
  },
]

const subjectTypeOptions = computed<SubjectTypeOption[]>(() => [
  {
    id: 'all',
    label: t('category.all.label'),
    title: t('category.all.title'),
    icon: 'i-lucide-layers',
    iconClass: 'text-neutral-800 dark:text-neutral-100',
  },
  ...NOTIFICATION_CATEGORIES.map(category => ({
    id: category.id,
    label: getCategoryLabel(category.id, locale.value),
    title: getCategoryTitle(category.id, locale.value),
    icon: category.icon,
    iconClass: category.iconClass,
  })),
])

const filterTabs = computed<FilterTabOption[]>(() => FILTER_TAB_ICONS.map(tab => ({
  ...tab,
  label: t(`sidebar.tabs.${tab.id}.label`),
  title: t(`sidebar.tabs.${tab.id}.title`),
})))

const headerRef = useTemplateRef<HTMLElement>('headerRef')
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
const headerWidth = shallowRef(0)

let headerResizeObserver: ResizeObserver | null = null

function updateHeaderWidth(width: number): void {
  if (width > 0 && width !== headerWidth.value)
    headerWidth.value = width
}

onMounted(() => {
  const el = headerRef.value
  if (!el)
    return
  updateHeaderWidth(el.getBoundingClientRect().width || el.clientWidth)
  if (typeof ResizeObserver !== 'undefined') {
    headerResizeObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth
      updateHeaderWidth(width)
    })
    headerResizeObserver.observe(el)
  }
})

const visibleSubjectOptions = computed<SubjectTypeOption[]>(() => {
  return subjectTypeOptions.value.filter(option =>
    ALWAYS_VISIBLE_SUBJECT_TYPES.has(option.id)
    || props.subjectType === option.id
    || props.subjectTypeCounts[option.id] > 0,
  )
})

const trayInnerWidth = computed(() => Math.max(0, headerWidth.value - TRAY_HORIZONTAL_INSET))

const showFilterTabLabels = computed(() => {
  const items = filterTabs.value.map(tab => ({
    label: tab.label,
    count: props.counts[tab.id],
  }))
  return shouldShowFilterLabels(items, trayInnerWidth.value, TRAY_ITEM_GAP)
})

const showSubjectLabels = computed(() => {
  const items = visibleSubjectOptions.value.map(option => ({
    label: option.label,
    count: props.subjectTypeCounts[option.id],
  }))
  return shouldShowFilterLabels(items, trayInnerWidth.value, TRAY_ITEM_GAP)
})

const filterTabRows = computed<FilterTabOption[][]>(() => {
  const tabs = filterTabs.value
  const widths = tabs.map(tab =>
    estimateFilterButtonWidth(tab.label, props.counts[tab.id], showFilterTabLabels.value),
  )
  return splitIntoBalancedRows(tabs, widths, trayInnerWidth.value, TRAY_ITEM_GAP)
})

const subjectOptionRows = computed<SubjectTypeOption[][]>(() => {
  const options = visibleSubjectOptions.value
  const widths = options.map(option =>
    estimateFilterButtonWidth(option.label, props.subjectTypeCounts[option.id], showSubjectLabels.value),
  )
  return splitIntoBalancedRows(options, widths, trayInnerWidth.value, TRAY_ITEM_GAP)
})

const themeIcon = computed(() => {
  return props.resolvedTheme === 'dark'
    ? 'i-lucide-moon'
    : 'i-lucide-sun'
})

const themeTooltip = computed(() => {
  const action = props.resolvedTheme === 'dark'
    ? t('sidebar.switchToLight')
    : t('sidebar.switchToDark')
  return props.settings.theme === 'system'
    ? t('sidebar.followsSystem', { action })
    : action
})

const isSyncActive = computed(() => props.syncStatus.syncing || props.syncStatus.enriching)

const syncStatusText = computed(() => {
  if (props.syncStatus.enriching) {
    return props.settings.dryRun
      ? t('sidebar.checkingRules')
      : t('sidebar.autoDismissing')
  }
  if (!props.syncStatus.syncing)
    return ''
  if (props.syncStatus.progressPages > 0)
    return t('sidebar.syncingCount', { count: props.syncStatus.progressCount })
  return t('sidebar.syncing')
})

const syncStatusTooltip = computed(() => {
  if (props.syncStatus.enriching) {
    return props.settings.dryRun
      ? t('sidebar.checkingRulesTooltip')
      : t('sidebar.autoDismissingTooltip')
  }
  if (!props.syncStatus.syncing)
    return ''
  if (props.syncStatus.progressPages > 0)
    return t('sidebar.fetchingInboxTooltip', { pages: props.syncStatus.progressPages, count: props.syncStatus.progressCount })
  return t('sidebar.syncingTooltip')
})

const now = shallowRef(Date.now())
let countdownTimer: ReturnType<typeof setInterval> | null = null

function clearCountdownTimer(): void {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
}

const activeResetAt = computed<number | null>(() => {
  const resetAt = props.syncStatus.rateLimitResetAt
  return typeof resetAt === 'number' && Number.isFinite(resetAt)
    ? resetAt
    : null
})

watch(
  activeResetAt,
  (resetAt) => {
    clearCountdownTimer()
    if (resetAt === null)
      return

    now.value = Date.now()
    if (now.value >= resetAt)
      return

    countdownTimer = setInterval(() => {
      const current = Date.now()
      now.value = current
      if (current >= resetAt)
        clearCountdownTimer()
    }, 1000)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  clearCountdownTimer()
  headerResizeObserver?.disconnect()
  headerResizeObserver = null
})

const hasSyncError = computed(() => !isSyncActive.value && Boolean(props.syncStatus.error))

const isRateLimited = computed(() => activeResetAt.value !== null || isRateLimitError(props.syncStatus.error))

const resetCountdownLabel = computed(() => {
  return activeResetAt.value !== null
    ? formatRateLimitResetLabel(activeResetAt.value, now.value, locale.value)
    : ''
})

const compactResetCountdown = computed(() => {
  if (activeResetAt.value === null)
    return ''
  if (activeResetAt.value - now.value <= 0)
    return t('rateLimit.soon')
  return formatResetCountdown(activeResetAt.value, now.value, locale.value)
})

const inlineErrorLabel = computed(() => {
  if (isRateLimited.value)
    return t('rateLimit.rateLimited')
  return props.syncStatus.error?.trim() || t('sidebar.syncError')
})

const errorTooltip = computed(() => {
  const error = props.syncStatus.error
  if (!error)
    return ''
  if (activeResetAt.value !== null && resetCountdownLabel.value) {
    const resetTime = new Date(activeResetAt.value).toLocaleTimeString(locale.value, { hour: 'numeric', minute: '2-digit' })
    return t('rateLimit.tooltip', { countdown: resetCountdownLabel.value, resetTime })
  }
  return error
})

const syncButtonTooltip = computed(() => {
  if (isSyncActive.value)
    return syncStatusTooltip.value
  if (hasSyncError.value)
    return t('sidebar.clickToRetry', { error: errorTooltip.value })
  return t('sidebar.refreshTooltip')
})

const hasUpdateIndicator = computed(() => {
  return props.updateState.status === 'available' || props.updateState.status === 'downloaded'
})

const updatePillTooltip = computed(() => {
  const version = props.updateState.latestVersion
    ? `v${props.updateState.latestVersion}`
    : t('sidebar.newVersion')
  if (props.updateState.status === 'downloaded')
    return t('sidebar.updateReadyTooltip', { version })
  return t('sidebar.updateAvailableTooltip', { version })
})

function onUpdatePillClick(): void {
  if (props.updateState.status === 'downloaded') {
    emit('installUpdate')
    return
  }
  emit('openSettings')
}

function getTabTooltip(tab: FilterTabOption): string {
  if (tab.id === 'repos') {
    const repos = props.counts.repos === 1
      ? t('sidebar.repoOne', { count: props.counts.repos })
      : t('sidebar.repoOther', { count: props.counts.repos })
    const notifications = props.counts.inbox === 1
      ? t('sidebar.notificationOne', { count: props.counts.inbox })
      : t('sidebar.notificationOther', { count: props.counts.inbox })
    return t('sidebar.reposTooltip', { repos, notifications })
  }
  return t('sidebar.countTitle', { title: tab.title, count: props.counts[tab.id] })
}

function onSearchEscape(): void {
  if (props.searchQuery) {
    emit('update:searchQuery', '')
    return
  }
  searchInput.value?.blur()
}

function focusSearch(): void {
  searchInput.value?.focus()
  searchInput.value?.select()
}

defineExpose({ focusSearch })
</script>

<template>
  <header ref="headerRef" class="border-b panel-border bg-neutral-50/70 @container shrink-0 dark:bg-neutral-950">
    <div
      class="app-drag pr-2.5 flex gap-2 h-[38px] select-none items-center justify-between"
      :class="hasTrafficLights ? 'pl-[88px]' : 'pl-4'"
    >
      <div class="flex gap-1.5 min-w-0 items-center">
        <img
          v-if="authStatus.avatarUrl"
          :src="authStatus.avatarUrl"
          :alt="authStatus.login"
          class="rounded-full shrink-0 h-4.5 w-4.5"
        >
        <span
          v-else
          aria-hidden="true"
          class="i-octicon-bell-16 text-sm text-neutral-600 shrink-0 dark:text-neutral-400"
        />
        <span class="text-xs text-neutral-800 tracking-tight font-semibold truncate dark:text-neutral-100">
          {{ authStatus.login ? authStatus.login : APP_TITLE }}
        </span>
        <button
          v-if="settings.autoDismissEnabled && settings.dryRun"
          type="button"
          :title="t('sidebar.dryRunBadgeTooltip')"
          class="app-no-drag text-[9.5px] text-orange-700 font-medium px-1.25 py-0.25 border-0 rounded bg-orange-500/15 shrink-0 cursor-pointer transition-colors dark:text-orange-300 focus-visible:outline-none hover:bg-orange-500/25 focus-visible:ring-2 focus-visible:ring-sky-500/70"
          @click="emit('openSettings')"
        >
          {{ t('sidebar.dryRunBadge') }}
        </button>
      </div>

      <div class="app-no-drag flex shrink-0 gap-0.5 items-center">
        <button
          v-if="hasUpdateIndicator && !syncStatusText && !hasSyncError"
          type="button"
          class="text-[11px] text-emerald-700 leading-tight font-medium mr-1 px-1.5 py-0.5 border-0 rounded-full bg-emerald-500/12 gap-1 hidden cursor-pointer transition-colors items-center dark:text-emerald-300 focus-visible:outline-none dark:bg-emerald-400/15 hover:bg-emerald-500/20 @[340px]:inline-flex focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-emerald-400/25"
          :title="updatePillTooltip"
          :aria-label="updatePillTooltip"
          @click="onUpdatePillClick"
        >
          <span
            class="text-xs shrink-0"
            :class="updateState.status === 'downloaded' ? 'i-lucide-rotate-ccw' : 'i-lucide-arrow-up-circle'"
            aria-hidden="true"
          />
          <span>{{ updateState.status === 'downloaded' ? t('sidebar.restart') : t('sidebar.update') }}</span>
        </button>

        <button
          v-if="syncStatusText"
          type="button"
          class="text-[11px] text-sky-700 leading-tight font-medium px-1.5 border-0 rounded-full bg-sky-500/8 inline-flex h-6 transition-colors items-center tabular-nums dark:text-sky-300 @[320px]:pl-2 @[320px]:pr-1.5 focus-visible:outline-none dark:bg-sky-400/10 @[320px]:gap-1.25 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70"
          :class="!syncStatus.syncing && authStatus.configured
            ? 'cursor-pointer hover:bg-sky-500/14 dark:hover:bg-sky-400/16'
            : ''"
          :title="syncButtonTooltip"
          :aria-label="syncButtonTooltip"
          :disabled="syncStatus.syncing || !authStatus.configured"
          @click="emit('sync', $event.shiftKey)"
        >
          <span
            role="status"
            aria-live="polite"
            class="max-w-[100px] hidden truncate @[360px]:max-w-[130px] @[420px]:max-w-[180px] @[320px]:inline"
          >
            {{ syncStatusText }}
          </span>
          <span
            class="i-lucide-refresh-cw text-xs shrink-0 animate-spin"
            aria-hidden="true"
          />
        </button>

        <button
          v-else-if="hasSyncError"
          type="button"
          class="text-[11px] text-red-700 leading-tight font-medium px-1.5 border-0 rounded-full bg-red-500/8 inline-flex h-6 cursor-pointer transition-colors items-center tabular-nums dark:text-red-300 @[300px]:pl-2 @[300px]:pr-1.5 focus-visible:outline-none dark:bg-red-400/10 hover:bg-red-500/14 disabled:opacity-40 @[300px]:gap-1.25 disabled:pointer-events-none focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-red-400/16"
          :title="syncButtonTooltip"
          :aria-label="syncButtonTooltip"
          :disabled="syncStatus.syncing || !authStatus.configured"
          @click="emit('sync', $event.shiftKey)"
        >
          <span
            role="alert"
            class="gap-1 max-w-[84px] hidden items-center @[300px]:inline-flex @[360px]:max-w-[130px] @[420px]:max-w-[180px]"
          >
            <span class="i-lucide-alert-circle text-xs shrink-0" aria-hidden="true" />
            <template v-if="resetCountdownLabel">
              <span class="truncate @[360px]:hidden">{{ compactResetCountdown }}</span>
              <span class="hidden truncate @[360px]:inline">{{ resetCountdownLabel }}</span>
            </template>
            <span v-else class="truncate">{{ inlineErrorLabel }}</span>
          </span>
          <span
            class="i-lucide-refresh-cw text-xs shrink-0"
            aria-hidden="true"
          />
        </button>

        <button
          v-else
          type="button"
          class="icon-btn"
          :title="syncButtonTooltip"
          :aria-label="syncButtonTooltip"
          :disabled="syncStatus.syncing || !authStatus.configured"
          @click="emit('sync', $event.shiftKey)"
        >
          <span class="i-lucide-refresh-cw text-xs" aria-hidden="true" />
        </button>

        <button
          type="button"
          class="icon-btn"
          :title="themeTooltip"
          :aria-label="themeTooltip"
          @click="emit('toggleTheme')"
        >
          <span class="text-xs" :class="themeIcon" aria-hidden="true" />
        </button>

        <RowDisplayMenu
          :row-display="settings.rowDisplay"
          @update="emit('updateRowDisplay', $event)"
          @open-change="emit('displayMenuOpenChange', $event)"
        />

        <button
          type="button"
          class="icon-btn relative"
          :title="hasUpdateIndicator ? t('sidebar.settingsWithUpdateTooltip', { tooltip: updatePillTooltip }) : t('sidebar.settingsTooltip')"
          :aria-label="hasUpdateIndicator ? t('sidebar.settingsWithUpdateTooltip', { tooltip: updatePillTooltip }) : t('sidebar.settingsTooltip')"
          @click="emit('openSettings')"
        >
          <span class="i-lucide-sliders-horizontal text-xs" aria-hidden="true" />
          <span
            v-if="hasUpdateIndicator"
            class="rounded-full bg-emerald-500 h-1.5 w-1.5 right-1 top-1 absolute"
            :class="!syncStatusText && !hasSyncError ? '@[340px]:hidden' : ''"
            aria-hidden="true"
          />
        </button>
      </div>
    </div>

    <div class="px-4 pb-2">
      <div class="flex items-center relative">
        <span class="i-lucide-search text-xs text-neutral-500 pointer-events-none left-2.5 absolute dark:text-neutral-400" aria-hidden="true" />
        <input
          ref="searchInput"
          :value="searchQuery"
          type="text"
          :aria-label="t('sidebar.filterAriaLabel')"
          :placeholder="t('sidebar.filterPlaceholder')"
          class="text-xs text-neutral-800 py-1 pl-7.5 pr-6 outline-none border panel-border rounded-md bg-white w-full dark:text-neutral-100 placeholder:text-neutral-500 focus:border-sky-500 dark:bg-neutral-900 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-400"
          @input="emit('update:searchQuery', ($event.target as HTMLInputElement).value)"
          @keydown.escape="onSearchEscape"
        >
        <button
          v-if="searchQuery"
          type="button"
          class="icon-btn right-1 absolute p-0.5!"
          :aria-label="t('sidebar.clearSearch')"
          :title="t('sidebar.clearSearchTooltip')"
          @click="emit('update:searchQuery', '')"
        >
          <span class="i-lucide-x text-xs" aria-hidden="true" />
        </button>
      </div>

      <div
        role="group"
        :aria-label="t('sidebar.filterByMode')"
        class="mt-2 p-0.5 border border-neutral-200/80 rounded-lg bg-neutral-200/50 flex flex-col gap-0.5 dark:border-neutral-800 dark:bg-neutral-900/90"
      >
        <div
          v-for="(row, rowIndex) in filterTabRows"
          :key="rowIndex"
          class="flex flex-nowrap gap-0.5 items-center"
        >
          <button
            v-for="tab in row"
            :key="tab.id"
            type="button"
            class="text-[11px] font-medium border-0 rounded-md flex flex-auto h-5.5 min-w-0 cursor-pointer transition-colors items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70"
            :class="[
              showFilterTabLabels ? 'px-1.5 gap-1' : 'px-0.75 gap-0.5',
              activeTab === tab.id
                ? 'bg-white text-neutral-900 shadow-xs dark:bg-neutral-800 dark:text-neutral-50'
                : 'bg-transparent text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100',
            ]"
            :title="getTabTooltip(tab)"
            :aria-label="getTabTooltip(tab)"
            :aria-pressed="activeTab === tab.id"
            @click="emit('update:activeTab', tab.id)"
          >
            <span
              class="text-[11px] shrink-0"
              :class="[tab.icon, activeTab === tab.id ? tab.activeIconClass : '']"
              aria-hidden="true"
            />
            <span v-if="showFilterTabLabels" class="truncate">
              {{ tab.label }}
            </span>
            <span
              v-if="counts[tab.id] > 0"
              class="text-[10px] shrink-0 tabular-nums dark:text-neutral-400"
              :class="activeTab === tab.id ? 'text-neutral-500' : 'text-neutral-600'"
            >
              {{ counts[tab.id] }}
            </span>
          </button>
        </div>
      </div>

      <div
        role="group"
        :aria-label="t('sidebar.filterByCategory')"
        class="mt-1.5 p-0.5 border border-neutral-200/80 rounded-lg bg-neutral-200/50 flex flex-col gap-0.5 dark:border-neutral-800 dark:bg-neutral-900/90"
      >
        <div
          v-for="(row, rowIndex) in subjectOptionRows"
          :key="rowIndex"
          class="flex flex-nowrap gap-0.5 items-center"
        >
          <button
            v-for="option in row"
            :key="option.id"
            type="button"
            class="text-[11px] font-medium border-0 rounded-md flex flex-auto h-5.5 min-w-0 cursor-pointer transition-colors items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70"
            :class="[
              showSubjectLabels ? 'px-1.5 gap-1' : 'px-0.75 gap-0.5',
              subjectType === option.id
                ? 'bg-white text-neutral-900 shadow-xs dark:bg-neutral-800 dark:text-neutral-50'
                : 'bg-transparent text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100',
            ]"
            :title="t('sidebar.countTitle', { title: option.title, count: subjectTypeCounts[option.id] })"
            :aria-label="t('sidebar.countTitle', { title: option.title, count: subjectTypeCounts[option.id] })"
            :aria-pressed="subjectType === option.id"
            @click="emit('update:subjectType', option.id)"
          >
            <span
              class="text-[11px] shrink-0"
              :class="[option.icon, subjectType === option.id ? option.iconClass : '']"
              aria-hidden="true"
            />
            <span v-if="showSubjectLabels" class="truncate">
              {{ option.label }}
            </span>
            <span
              v-if="subjectTypeCounts[option.id] > 0"
              class="text-[10px] shrink-0 tabular-nums dark:text-neutral-400"
              :class="subjectType === option.id ? 'text-neutral-500' : 'text-neutral-600'"
            >
              {{ subjectTypeCounts[option.id] }}
            </span>
          </button>
        </div>
      </div>
    </div>
  </header>
</template>
