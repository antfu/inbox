<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import type {
  AppSettings,
  NotificationCategory,
  NotificationItem,
  RepoGroup,
  SubjectTypeFilter,
} from '../../shared/types'
import { computed, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import { GRAPHQL_BATCH_SIZE } from '../../shared/constants'
import { splitRepoFullName } from '../../shared/filter'
import { isEnrichableSubject } from '../../shared/leave-refetch'
import { getRowDisplaySignature, hasRequiredEnrichmentFields, rowDisplayToEnrichOptions } from '../../shared/row-display'
import { useI18n } from '../composables/useI18n'
import { useVirtualList } from '../composables/useVirtualList'
import NotificationRow from './NotificationRow.vue'
import RepoCountBadge from './RepoCountBadge.vue'
import RepoList from './RepoList.vue'

interface Props {
  items: NotificationItem[]
  repoGroups: RepoGroup[]
  activeRepoGroup: RepoGroup | null
  highlightedRepo: string | null
  selectedId: string | null
  multiSelectedIds: ReadonlySet<string>
  subjectType: SubjectTypeFilter
  settings: AppSettings
  resolvedTheme: 'light' | 'dark'
  grouped: boolean
  syncing: boolean
  enriching: boolean
}

interface Emits {
  (e: 'select', item: NotificationItem): void
  (e: 'toggleSelect', item: NotificationItem): void
  (e: 'rangeSelect', item: NotificationItem, additive: boolean): void
  (e: 'selectAllVisible'): void
  (e: 'clearMultiSelect'): void
  (e: 'markSelectedDone'): void
  (e: 'openRepo', repoFullName: string, category?: NotificationCategory): void
  (e: 'toggleCategory', category: NotificationCategory): void
  (e: 'openRepoHomepage', repoFullName: string): void
  (e: 'closeRepo'): void
  (e: 'markDone', id: string): void
  (e: 'markRepoDone', repoFullName: string): void
  (e: 'unsubscribe', id: string): void
  (e: 'togglePin', id: string): void
  (e: 'editPinNote', item: NotificationItem): void
  (e: 'itemContextMenu', item: NotificationItem, event: MouseEvent): void
  (e: 'repoContextMenu', group: RepoGroup, event: MouseEvent): void
  (e: 'enrichVisible', ids: string[]): void
  (e: 'hoverStart', item: NotificationItem, el: HTMLElement): void
  (e: 'hoverEnd', id: string): void
  (e: 'hoverCancel'): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { t } = useI18n()

const scrollRef = useTemplateRef<HTMLDivElement>('scrollRef')
const repoHeaderRef = useTemplateRef<HTMLDivElement>('repoHeaderRef')
const headerAvatarFailed = shallowRef(false)

const activeRepoNameParts = computed(() =>
  props.activeRepoGroup
    ? splitRepoFullName(props.activeRepoGroup.repoFullName)
    : null,
)

const activeListItems = computed<NotificationItem[]>(() => {
  if (props.grouped && props.activeRepoGroup)
    return props.activeRepoGroup.items
  if (!props.grouped)
    return props.items
  return []
})

const multiSelectedCount = computed(() => props.multiSelectedIds.size)
const multiSelectActive = computed(() => multiSelectedCount.value > 0)
const allVisibleSelected = computed(() => {
  return activeListItems.value.length > 0
    && activeListItems.value.every(item => props.multiSelectedIds.has(item.id))
})

const {
  isVirtualized,
  virtualWindow,
  visibleSlice,
  onScroll,
  measureItem,
  scrollToId,
} = useVirtualList({
  items: activeListItems,
  scrollElement: scrollRef,
  headerOffset: () => repoHeaderRef.value?.offsetHeight ?? 0,
})

function bindRowRef(id: string, instance: Element | ComponentPublicInstance | null): void {
  if (!isVirtualized.value || !instance)
    return
  const el = instance instanceof HTMLElement
    ? instance
    : (instance as ComponentPublicInstance).$el
  if (el instanceof HTMLElement)
    measureItem(id, el)
}

function handleScroll(): void {
  emit('hoverCancel')
  onScroll()
}

watch(() => props.activeRepoGroup?.repoOwnerAvatarUrl, () => {
  headerAvatarFailed.value = false
})

watch(() => props.activeRepoGroup?.repoFullName, (next, prev) => {
  if (next !== prev)
    emit('hoverCancel')
  if (next && next !== prev && scrollRef.value)
    scrollRef.value.scrollTop = 0
})

watch(() => props.settings.grouping, () => {
  emit('hoverCancel')
})

watch(() => props.selectedId, (nextId) => {
  if (nextId && activeListItems.value.length > 0)
    void scrollToId(nextId)
})

const LAZY_ENRICH_DEBOUNCE_MS = 120
const LAZY_ENRICH_BUFFER = 20
let enrichTimer: ReturnType<typeof setTimeout> | null = null

const pendingVisibleEnrichIds = computed<string[]>(() => {
  const list = activeListItems.value
  if (list.length === 0)
    return []

  const isSmallOpenedRepo = props.grouped
    && props.activeRepoGroup !== null
    && list.length <= GRAPHQL_BATCH_SIZE

  const windowItems = isSmallOpenedRepo
    ? list
    : list.slice(
        virtualWindow.value.startIndex,
        Math.min(list.length, virtualWindow.value.endIndex + LAZY_ENRICH_BUFFER),
      )

  const ids: string[] = []
  const enrichOptions = rowDisplayToEnrichOptions(props.settings.rowDisplay)
  for (let i = 0; i < windowItems.length && ids.length < GRAPHQL_BATCH_SIZE; i++) {
    const item = windowItems[i]
    const isThreadEnrichable = isEnrichableSubject(item)
    const missingOptionalFields = isThreadEnrichable
      && !hasRequiredEnrichmentFields(item.enrichment, item.subjectKind, enrichOptions)
    const needsEnrich = (isThreadEnrichable || item.reason === 'approval_requested')
      && (
        missingOptionalFields
        || (
          item.enrichment?.state !== 'merged'
          && (!item.enrichment || item.enrichment.updatedAt !== item.updatedAt)
        )
      )
    if (needsEnrich)
      ids.push(item.id)
  }
  return ids
})

watch(
  () => `${getRowDisplaySignature(props.settings.rowDisplay)}:${pendingVisibleEnrichIds.value.join(',')}`,
  () => {
    if (enrichTimer) {
      clearTimeout(enrichTimer)
      enrichTimer = null
    }
    const ids = pendingVisibleEnrichIds.value.slice()
    if (ids.length === 0)
      return
    enrichTimer = setTimeout(() => {
      enrichTimer = null
      emit('enrichVisible', ids)
    }, LAZY_ENRICH_DEBOUNCE_MS)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (enrichTimer) {
    clearTimeout(enrichTimer)
    enrichTimer = null
  }
})
</script>

<template>
  <div class="@container flex flex-1 flex-col min-h-0 overflow-hidden">
    <div
      v-if="multiSelectActive && activeListItems.length > 0"
      role="region"
      :aria-label="t('list.selectionActions')"
      class="px-3 py-1.5 border-b border-sky-500/25 bg-sky-500/8 flex shrink-0 gap-2 items-center justify-between dark:bg-sky-500/12"
    >
      <span class="text-[11.5px] text-sky-900 font-medium truncate tabular-nums dark:text-sky-200">
        {{ t('list.selectedCount', { count: multiSelectedCount }) }}
      </span>

      <div class="flex shrink-0 gap-1 items-center">
        <button
          type="button"
          class="text-[11px] text-neutral-700 font-medium px-1.5 py-0.75 border-0 rounded bg-transparent cursor-pointer transition-colors dark:text-neutral-200 focus-visible:outline-none hover:bg-neutral-200/70 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-800/80"
          @click="allVisibleSelected ? emit('clearMultiSelect') : emit('selectAllVisible')"
        >
          {{ allVisibleSelected ? t('list.deselectAll') : t('list.selectAll') }}
        </button>

        <button
          type="button"
          class="text-[11px] text-emerald-900 font-medium px-2 py-0.75 border border-emerald-600/30 rounded bg-emerald-500/15 inline-flex gap-1 cursor-pointer transition-colors items-center dark:text-emerald-200 focus-visible:outline-none dark:bg-emerald-500/20 hover:bg-emerald-500/25 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-emerald-500/30"
          :title="t('list.markSelectedDoneTitle', { count: multiSelectedCount })"
          @click="emit('markSelectedDone')"
        >
          <span class="i-lucide-check-check text-xs shrink-0" aria-hidden="true" />
          <span class="hidden @[320px]:inline">{{ t('list.markDone') }}</span>
          <span class="@[320px]:hidden">{{ t('list.doneShort') }}</span>
        </button>

        <button
          type="button"
          class="icon-btn p-1!"
          :title="t('list.clearSelectionTitle')"
          :aria-label="t('list.clearSelectionAria')"
          @click="emit('clearMultiSelect')"
        >
          <span class="i-lucide-x text-xs" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div
      ref="scrollRef"
      class="flex-1 min-h-0 [scrollbar-gutter:stable] overflow-y-auto"
      @scroll.passive="handleScroll"
      @mouseleave="emit('hoverCancel')"
    >
      <template v-if="grouped && activeRepoGroup">
        <div
          ref="repoHeaderRef"
          class="px-4 py-2 border-b panel-border bg-neutral-50/95 top-0 sticky z-10 backdrop-blur dark:bg-neutral-900/95"
          @contextmenu.prevent.stop="emit('repoContextMenu', activeRepoGroup, $event)"
        >
          <div class="flex gap-2 items-center justify-between">
            <button
              type="button"
              class="text-[11px] text-neutral-600 font-medium p-0 border-0 rounded bg-transparent inline-flex gap-1 cursor-pointer transition-colors items-center dark:text-neutral-400 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:text-neutral-100"
              :title="t('list.backToReposTitle')"
              @click="emit('closeRepo')"
            >
              <span class="i-lucide-arrow-left text-xs" aria-hidden="true" />
              <span>{{ t('list.repositories') }}</span>
            </button>

            <button
              type="button"
              class="icon-btn text-[11px] -mr-1 p-1! hover:text-emerald-700! dark:hover:text-emerald-400!"
              :disabled="activeRepoGroup.items.length === 0"
              :title="t('list.markAllInRepoDone', { count: activeRepoGroup.items.length, repo: activeRepoGroup.repoFullName })"
              :aria-label="t('list.markAllInRepoDone', { count: activeRepoGroup.items.length, repo: activeRepoGroup.repoFullName })"
              @click="emit('markRepoDone', activeRepoGroup.repoFullName)"
            >
              <span class="i-lucide-check-check text-xs" aria-hidden="true" />
            </button>
          </div>

          <div class="mt-1.5 flex gap-2 items-center justify-between">
            <button
              type="button"
              class="group p-0 text-left border-0 rounded bg-transparent flex gap-2 min-w-0 cursor-pointer items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70"
              :title="t('list.openRepoInBrowser', { repo: activeRepoGroup.repoFullName })"
              @click="emit('openRepoHomepage', activeRepoGroup.repoFullName)"
            >
              <img
                v-if="activeRepoGroup.repoOwnerAvatarUrl && !headerAvatarFailed"
                :src="activeRepoGroup.repoOwnerAvatarUrl"
                alt=""
                aria-hidden="true"
                class="rounded-full bg-neutral-100 shrink-0 h-4.5 w-4.5 ring-1 ring-black/8 object-cover dark:bg-neutral-800 dark:ring-white/10"
                @error="headerAvatarFailed = true"
              >
              <span
                v-else
                aria-hidden="true"
                class="text-neutral-500 rounded-full bg-neutral-100 flex shrink-0 h-4.5 w-4.5 items-center justify-center dark:text-neutral-400 dark:bg-neutral-800"
              >
                <span class="i-octicon-repo-16 text-[11px]" />
              </span>

              <span class="text-[12.5px] text-neutral-900 font-semibold truncate dark:text-neutral-100 group-focus-visible:underline group-hover:underline">
                <template v-if="activeRepoNameParts">
                  <span class="text-neutral-500 font-normal dark:text-neutral-400">{{ activeRepoNameParts.owner }}/</span>{{ activeRepoNameParts.name }}
                </template>
                <template v-else>
                  {{ activeRepoGroup.repoFullName }}
                </template>
              </span>
            </button>

            <RepoCountBadge
              :group="activeRepoGroup"
              highlighted
              :active-category="subjectType"
              @select-category="emit('toggleCategory', $event)"
            />
          </div>
        </div>

        <div
          v-if="activeRepoGroup.items.length === 0"
          class="text-neutral-500 px-6 py-16 text-center flex flex-col items-center justify-center dark:text-neutral-400"
        >
          <span class="i-lucide-inbox text-2xl mb-2 opacity-60" aria-hidden="true" />
          <p class="text-xs text-neutral-700 font-medium m-0 dark:text-neutral-200">
            {{ t('list.allClear') }}
          </p>
          <p class="text-[11px] mt-1">
            {{ t('list.noNotifications') }}
          </p>
        </div>

        <template v-else>
          <div v-if="virtualWindow.topPadding > 0" aria-hidden="true" :style="{ height: `${virtualWindow.topPadding}px` }" />
          <NotificationRow
            v-for="item in visibleSlice"
            :key="item.id"
            :ref="(el) => bindRowRef(item.id, el)"
            :item="item"
            :selected="selectedId === item.id"
            :multi-selected="multiSelectedIds.has(item.id)"
            :multi-select-active="multiSelectActive"
            :settings="settings"
            :resolved-theme="resolvedTheme"
            hide-repo
            @select="emit('select', $event)"
            @toggle-select="emit('toggleSelect', $event)"
            @range-select="(target, additive) => emit('rangeSelect', target, additive)"
            @mark-done="emit('markDone', $event)"
            @unsubscribe="emit('unsubscribe', $event)"
            @toggle-pin="emit('togglePin', $event)"
            @edit-pin-note="emit('editPinNote', $event)"
            @contextmenu="(target, event) => emit('itemContextMenu', target, event)"
            @hover-start="(hovered, el) => emit('hoverStart', hovered, el)"
            @hover-end="emit('hoverEnd', $event)"
            @hover-cancel="emit('hoverCancel')"
          />
          <div v-if="virtualWindow.bottomPadding > 0" aria-hidden="true" :style="{ height: `${virtualWindow.bottomPadding}px` }" />
        </template>
      </template>

      <div
        v-else-if="items.length === 0 && syncing"
        role="status"
        aria-live="polite"
        class="text-neutral-500 px-6 py-16 text-center flex flex-col items-center justify-center dark:text-neutral-400"
      >
        <span class="i-lucide-loader-2 text-xl mb-2 opacity-60 animate-spin" aria-hidden="true" />
        <p class="text-xs text-neutral-700 font-medium m-0 dark:text-neutral-200">
          {{ enriching ? t('list.autoDismissing') : t('list.loading') }}
        </p>
      </div>

      <div
        v-else-if="items.length === 0"
        class="text-neutral-500 px-6 py-16 text-center flex flex-col items-center justify-center dark:text-neutral-400"
      >
        <span class="i-lucide-inbox text-2xl mb-2 opacity-60" aria-hidden="true" />
        <p class="text-xs text-neutral-700 font-medium m-0 dark:text-neutral-200">
          {{ t('list.allClear') }}
        </p>
        <p class="text-[11px] mt-1">
          {{ t('list.noNotifications') }}
        </p>
      </div>

      <template v-else-if="!grouped">
        <div v-if="virtualWindow.topPadding > 0" aria-hidden="true" :style="{ height: `${virtualWindow.topPadding}px` }" />
        <NotificationRow
          v-for="item in visibleSlice"
          :key="item.id"
          :ref="(el) => bindRowRef(item.id, el)"
          :item="item"
          :selected="selectedId === item.id"
          :multi-selected="multiSelectedIds.has(item.id)"
          :multi-select-active="multiSelectActive"
          :settings="settings"
          :resolved-theme="resolvedTheme"
          @select="emit('select', $event)"
          @toggle-select="emit('toggleSelect', $event)"
          @range-select="(target, additive) => emit('rangeSelect', target, additive)"
          @mark-done="emit('markDone', $event)"
          @unsubscribe="emit('unsubscribe', $event)"
          @toggle-pin="emit('togglePin', $event)"
          @edit-pin-note="emit('editPinNote', $event)"
          @contextmenu="(target, event) => emit('itemContextMenu', target, event)"
          @hover-start="(hovered, el) => emit('hoverStart', hovered, el)"
          @hover-end="emit('hoverEnd', $event)"
          @hover-cancel="emit('hoverCancel')"
        />
        <div v-if="virtualWindow.bottomPadding > 0" aria-hidden="true" :style="{ height: `${virtualWindow.bottomPadding}px` }" />
      </template>

      <RepoList
        v-else
        :groups="repoGroups"
        :highlighted-repo="highlightedRepo"
        @select="emit('openRepo', $event)"
        @select-category="(repo, category) => emit('openRepo', repo, category)"
        @contextmenu="(group, event) => emit('repoContextMenu', group, event)"
      />
    </div>
  </div>
</template>
