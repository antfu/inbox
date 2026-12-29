<script setup lang="ts">
import type { NotificationCategory, NotificationItem, PinMetaPatch, RepoGroup } from '../shared/types'
import type { SettingsSection } from './components/SettingsModal.vue'
import type { UnsubscribeConfirmTarget } from './components/UnsubscribeConfirmModal.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import ActionToast from './components/ActionToast.vue'
import AuthBanner from './components/AuthBanner.vue'
import BrowserLoadingView from './components/BrowserLoadingView.vue'
import BrowserToolbar from './components/BrowserToolbar.vue'
import DismissedList from './components/DismissedList.vue'
import DryRunBanner from './components/DryRunBanner.vue'
import NotificationList from './components/NotificationList.vue'
import PinNoteBar from './components/PinNoteBar.vue'
import SettingsModal from './components/SettingsModal.vue'
import SidebarHeader from './components/SidebarHeader.vue'
import UnsubscribeConfirmModal from './components/UnsubscribeConfirmModal.vue'
import { useHoverPreview } from './composables/useHoverPreview'
import { useI18n } from './composables/useI18n'
import { useKeyboard } from './composables/useKeyboard'
import { useNotifications } from './composables/useNotifications'

const { t } = useI18n()

const MIN_SIDEBAR_WIDTH = 260
const MAX_SIDEBAR_RATIO = 0.62

const {
  ready,
  actionToast,
  notifications,
  settings,
  customRules,
  authStatus,
  syncStatus,
  updateState,
  refinedGitHubExtensionState,
  defaultAppState,
  defaultAppBusy,
  browserState,
  resolvedTheme,
  hasTrafficLights,
  activeTab,
  subjectType,
  searchQuery,
  selectedId,
  multiSelectedIds,
  selectedNotification,
  canMarkDoneChord,
  activeBrowserTarget,
  sidebarWidth,
  filteredItems,
  filteredDismissed,
  visibleItems,
  repoGroups,
  activeRepoGroup,
  isRepoListView,
  highlightedRepo,
  counts,
  subjectTypeCounts,
  selectTab,
  focusRepo,
  openRepo,
  toggleSubjectType,
  openRepoHomepage,
  closeRepo,
  closeBrowserPage,
  selectNotification,
  toggleMultiSelect,
  selectMultiRange,
  selectAllVisible,
  clearMultiSelect,
  openDismissedEntry,
  markDone,
  markSelectedDone,
  markRepoDone,
  unsubscribe,
  unsubscribeRepo,
  togglePin,
  setPinMeta,
  syncNow,
  enrichVisibleItems,
  updateSettings,
  toggleTheme,
  saveCustomRules,
  setManualToken,
  refreshAuth,
  clearDismissedLog,
  checkForUpdates,
  downloadUpdate,
  installUpdate,
  reinstallRefinedGitHubExtension,
  openRefinedGitHubOptions,
  refreshDefaultAppState,
  registerAsDefaultGitHubApp,
  restoreFallbackBrowser,
  dismissActionToast,
  runActionToastAction,
} = useNotifications()

const settingsOpen = shallowRef(false)
const settingsInitialSection = shallowRef<SettingsSection>('general')
const displayMenuOpen = shallowRef(false)
const pendingUnsubscribe = shallowRef<UnsubscribeConfirmTarget | null>(null)
const dragging = shallowRef(false)

function openSettings(section: SettingsSection = 'general'): void {
  settingsInitialSection.value = section
  settingsOpen.value = true
}

const isDryRunPreviewActive = computed(() => {
  return authStatus.value.configured && settings.value.autoDismissEnabled && settings.value.dryRun
})

const dryRunMatchedCount = computed(() => {
  if (!isDryRunPreviewActive.value)
    return 0
  let count = 0
  for (const item of notifications.value) {
    if (item.dryRunMatch)
      count++
  }
  return count
})

const headerRef = useTemplateRef<InstanceType<typeof SidebarHeader>>('headerRef')
const pinNoteBarRef = useTemplateRef<InstanceType<typeof PinNoteBar>>('pinNoteBarRef')
const viewportRef = useTemplateRef<HTMLDivElement>('viewportRef')

const isModalOpen = computed(() => {
  return settingsOpen.value || pendingUnsubscribe.value !== null
})

const hoverPreviewDisabled = computed(() => {
  return isModalOpen.value || displayMenuOpen.value || dragging.value
})

const {
  onRowHoverStart,
  onRowHoverEnd,
  hideHoverPreview,
} = useHoverPreview({
  sidebarWidth,
  disabled: hoverPreviewDisabled,
})

const shouldShowBrowserView = computed(() => {
  return !isModalOpen.value
    && Boolean(browserState.value.url)
})

let resizeObserver: ResizeObserver | null = null
let offOpenSettings: (() => void) | null = null
let offContextMenuAction: (() => void) | null = null
let offExternalGitHubUrlOpened: (() => void) | null = null

function syncBrowserBounds(): void {
  const el = viewportRef.value
  if (!el || !shouldShowBrowserView.value) {
    void window.api.setBrowserLayout({ x: 0, y: 0, width: 0, height: 0 }, false)
    return
  }
  const rect = el.getBoundingClientRect()
  void window.api.setBrowserLayout({
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  }, true)
}

function clampSidebarWidth(raw: number): number {
  const max = Math.max(MIN_SIDEBAR_WIDTH, Math.floor(window.innerWidth * MAX_SIDEBAR_RATIO))
  return Math.min(max, Math.max(MIN_SIDEBAR_WIDTH, Math.round(raw)))
}

function onDividerPointerDown(event: PointerEvent): void {
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  dragging.value = true
}

function onDividerPointerMove(event: PointerEvent): void {
  if (!dragging.value)
    return
  sidebarWidth.value = clampSidebarWidth(event.clientX)
  syncBrowserBounds()
}

function onDividerPointerUp(event: PointerEvent): void {
  if (!dragging.value)
    return
  const handle = event.currentTarget as HTMLElement
  if (handle.hasPointerCapture(event.pointerId))
    handle.releasePointerCapture(event.pointerId)
  dragging.value = false
  void window.api.saveSidebarLayout(sidebarWidth.value)
  syncBrowserBounds()
}

function onCloseBrowserPage(): void {
  hideHoverPreview()
  void closeBrowserPage()
}

function onBrowserNavigate(action: 'back' | 'forward' | 'reload'): void {
  void window.api.browserNavigate(action)
}

function onOpenExternal(url: string): void {
  void window.api.openExternalUrl(url)
}

function requestUnsubscribe(id: string): void {
  const item = notifications.value.find(notification => notification.id === id)
  if (item)
    pendingUnsubscribe.value = { kind: 'thread', item }
}

function requestUnsubscribeRepo(repoFullName: string): void {
  const normalized = repoFullName.trim().toLowerCase()
  const count = notifications.value.filter(
    notification => notification.repoFullName.toLowerCase() === normalized,
  ).length
  pendingUnsubscribe.value = {
    kind: 'repo',
    repoFullName,
    count,
  }
}

function confirmUnsubscribe(): void {
  const target = pendingUnsubscribe.value
  if (!target)
    return
  pendingUnsubscribe.value = null
  if (target.kind === 'thread')
    void unsubscribe(target.item.id, true)
  else
    void unsubscribeRepo(target.repoFullName)
}

function onItemContextMenu(item: NotificationItem, event: MouseEvent): void {
  hideHoverPreview()
  void window.api.showNotificationContextMenu({
    id: item.id,
    url: item.subjectUrl,
    pinned: item.pinned,
    pinPriority: item.pinPriority,
    pinNote: item.pinNote,
    x: Math.round(event.clientX),
    y: Math.round(event.clientY),
  })
}

function onOpenRepo(repoFullName: string, category?: NotificationCategory): void {
  hideHoverPreview()
  openRepo(repoFullName, category)
}

function onToggleCategory(category: NotificationCategory): void {
  hideHoverPreview()
  toggleSubjectType(category)
}

async function openPinNoteEditor(id: string): Promise<void> {
  const item = notifications.value.find(notification => notification.id === id)
  if (!item)
    return
  if (!item.pinned)
    await setPinMeta(item.id, {})
  if (selectedId.value !== item.id)
    await selectNotification(item, { openExternal: false })
  await nextTick()
  pinNoteBarRef.value?.focusNote()
}

function onUpdatePinMeta(id: string, patch: PinMetaPatch): void {
  const target = notifications.value.find(notification => notification.id === id)
  if (target?.pinned)
    void setPinMeta(id, patch)
}

function onRepoContextMenu(group: RepoGroup, event: MouseEvent): void {
  hideHoverPreview()
  void window.api.showRepoContextMenu({
    repoFullName: group.repoFullName,
    itemCount: group.items.length,
    x: Math.round(event.clientX),
    y: Math.round(event.clientY),
  })
}

function onToggleMultiSelect(item: NotificationItem): void {
  hideHoverPreview()
  toggleMultiSelect(item)
}

function onRangeMultiSelect(item: NotificationItem, additive: boolean): void {
  hideHoverPreview()
  selectMultiRange(item, additive)
}

function onMarkSelectedDone(): void {
  hideHoverPreview()
  void markSelectedDone()
}

const canGoBackToRepos = computed(() => activeRepoGroup.value !== null)
const hasMultiSelection = computed(() => multiSelectedIds.value.size > 0)

useKeyboard({
  items: visibleItems,
  selectedId,
  hasMultiSelection,
  canMarkDoneChord,
  isModalOpen,
  isRepoListView,
  canGoBackToRepos,
  repoGroups,
  highlightedRepo,
  onSelect: item => void selectNotification(item, { openExternal: false }),
  onOpen: item => void selectNotification(item),
  onFocusRepo: focusRepo,
  onOpenRepo: openRepo,
  onBackToRepos: closeRepo,
  onClearMultiSelect: clearMultiSelect,
  onMarkMultiSelectedDone: onMarkSelectedDone,
  onMarkDone: id => void markDone(id, true),
  onUnsubscribe: requestUnsubscribe,
  onTogglePin: id => void togglePin(id),
  onRefresh: () => void syncNow(false),
  onFocusSearch: () => headerRef.value?.focusSearch(),
  onCloseModal: () => {
    if (pendingUnsubscribe.value) {
      pendingUnsubscribe.value = null
      return
    }
    settingsOpen.value = false
  },
})

watch([
  shouldShowBrowserView,
  sidebarWidth,
  () => Boolean(selectedNotification.value?.pinned),
], () => {
  void nextTick(syncBrowserBounds)
})

watch([activeTab, subjectType, searchQuery], () => {
  hideHoverPreview()
})

watch(settingsOpen, (open) => {
  if (open)
    void refreshDefaultAppState()
})

onMounted(() => {
  window.addEventListener('resize', syncBrowserBounds)
  if (viewportRef.value) {
    resizeObserver = new ResizeObserver(() => syncBrowserBounds())
    resizeObserver.observe(viewportRef.value)
  }
  if (typeof window.api.onOpenSettings === 'function') {
    offOpenSettings = window.api.onOpenSettings(() => {
      hideHoverPreview()
      pendingUnsubscribe.value = null
      openSettings()
    })
  }
  if (typeof window.api.onExternalGitHubUrlOpened === 'function') {
    offExternalGitHubUrlOpened = window.api.onExternalGitHubUrlOpened(() => {
      settingsOpen.value = false
      pendingUnsubscribe.value = null
      hideHoverPreview()
    })
  }
  if (typeof window.api.onContextMenuAction === 'function') {
    offContextMenuAction = window.api.onContextMenuAction((action) => {
      hideHoverPreview()
      switch (action.type) {
        case 'mark-done':
          void markDone(action.id, true)
          break
        case 'toggle-pin':
          void togglePin(action.id)
          break
        case 'set-pin-priority':
          void setPinMeta(action.id, { priority: action.priority })
          break
        case 'edit-pin-note':
          void openPinNoteEditor(action.id)
          break
        case 'unsubscribe':
          requestUnsubscribe(action.id)
          break
        case 'open-repo':
          void openRepoHomepage(action.repoFullName)
          break
        case 'mark-repo-done':
          void markRepoDone(action.repoFullName)
          break
        case 'unsubscribe-repo':
          requestUnsubscribeRepo(action.repoFullName)
          break
      }
    })
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', syncBrowserBounds)
  resizeObserver?.disconnect()
  offOpenSettings?.()
  offOpenSettings = null
  offContextMenuAction?.()
  offContextMenuAction = null
  offExternalGitHubUrlOpened?.()
  offExternalGitHubUrlOpened = null
})
</script>

<template>
  <div v-if="ready" class="bg-white flex h-screen w-screen overflow-hidden dark:bg-neutral-950">
    <aside
      class="border-r panel-border bg-white flex shrink-0 flex-col h-full relative dark:bg-neutral-950"
      :style="{ width: `${sidebarWidth}px` }"
    >
      <SidebarHeader
        ref="headerRef"
        v-model:subject-type="subjectType"
        v-model:search-query="searchQuery"
        :active-tab="activeTab"
        :settings="settings"
        :resolved-theme="resolvedTheme"
        :auth-status="authStatus"
        :sync-status="syncStatus"
        :update-state="updateState"
        :counts="counts"
        :subject-type-counts="subjectTypeCounts"
        :has-traffic-lights="hasTrafficLights"
        @update:active-tab="selectTab"
        @update-row-display="updateSettings({ rowDisplay: $event })"
        @display-menu-open-change="displayMenuOpen = $event"
        @sync="syncNow($event)"
        @toggle-theme="toggleTheme"
        @open-settings="openSettings()"
        @install-update="installUpdate"
      />

      <AuthBanner
        :auth-status="authStatus"
        @open-settings="openSettings()"
        @retry="refreshAuth"
      />

      <DryRunBanner
        v-if="isDryRunPreviewActive"
        :matched-count="dryRunMatchedCount"
        @enable-live="updateSettings({ dryRun: false })"
        @open-rules="openSettings('presets')"
      />

      <DismissedList
        v-if="activeTab === 'dismissed'"
        :entries="filteredDismissed"
        @open="openDismissedEntry"
        @clear="clearDismissedLog"
      />

      <NotificationList
        v-else
        :items="filteredItems"
        :repo-groups="repoGroups"
        :active-repo-group="activeRepoGroup"
        :highlighted-repo="highlightedRepo"
        :selected-id="selectedId"
        :multi-selected-ids="multiSelectedIds"
        :subject-type="subjectType"
        :settings="settings"
        :resolved-theme="resolvedTheme"
        :grouped="activeTab === 'repos'"
        :syncing="syncStatus.syncing"
        :enriching="syncStatus.enriching"
        @select="hideHoverPreview(); selectNotification($event)"
        @toggle-select="onToggleMultiSelect"
        @range-select="onRangeMultiSelect"
        @select-all-visible="selectAllVisible"
        @clear-multi-select="clearMultiSelect"
        @mark-selected-done="onMarkSelectedDone"
        @open-repo="onOpenRepo"
        @toggle-category="onToggleCategory"
        @open-repo-homepage="hideHoverPreview(); openRepoHomepage($event)"
        @close-repo="hideHoverPreview(); closeRepo()"
        @mark-done="hideHoverPreview(); markDone($event, true)"
        @mark-repo-done="hideHoverPreview(); markRepoDone($event)"
        @unsubscribe="hideHoverPreview(); requestUnsubscribe($event)"
        @toggle-pin="hideHoverPreview(); togglePin($event)"
        @edit-pin-note="hideHoverPreview(); openPinNoteEditor($event.id)"
        @item-context-menu="onItemContextMenu"
        @repo-context-menu="onRepoContextMenu"
        @enrich-visible="enrichVisibleItems"
        @hover-start="onRowHoverStart"
        @hover-end="onRowHoverEnd"
        @hover-cancel="hideHoverPreview"
      />

      <ActionToast
        v-if="actionToast"
        :toast="actionToast"
        @action="runActionToastAction"
        @dismiss="dismissActionToast"
      />

      <div
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('sidebar.resizeAriaLabel')"
        class="group app-no-drag w-1.5 cursor-col-resize select-none inset-y-0 absolute z-20 -right-[3px]"
        :title="t('sidebar.resizeTitle')"
        @pointerdown="onDividerPointerDown"
        @pointermove="onDividerPointerMove"
        @pointerup="onDividerPointerUp"
        @pointercancel="onDividerPointerUp"
      >
        <div
          class="w-[2px] pointer-events-none transition-colors inset-y-0 right-[2px] absolute"
          :class="dragging ? 'bg-sky-500' : 'bg-transparent group-hover:bg-sky-500/50'"
        />
      </div>
    </aside>

    <main
      class="bg-neutral-50 flex flex-1 flex-col min-w-0 dark:bg-neutral-950"
    >
      <BrowserToolbar
        :browser-state="browserState"
        :active-item="selectedNotification"
        @navigate="onBrowserNavigate"
        @open-external="onOpenExternal"
        @mark-done="markDone($event, true)"
        @unsubscribe="requestUnsubscribe"
        @toggle-pin="togglePin"
        @close="onCloseBrowserPage"
      />

      <PinNoteBar
        v-if="selectedNotification?.pinned"
        ref="pinNoteBarRef"
        :item="selectedNotification"
        @update-pin-meta="onUpdatePinMeta"
      />

      <div ref="viewportRef" class="flex-1 relative overflow-hidden">
        <BrowserLoadingView
          v-if="browserState.url && (browserState.transitioning || browserState.loadError)"
          :url="browserState.url"
          :target="activeBrowserTarget"
          :load-error="browserState.loadError"
          @retry="onBrowserNavigate('reload')"
          @open-external="onOpenExternal"
        />

        <div
          v-else-if="!browserState.url"
          class="text-neutral-600 px-8 text-center flex flex-col h-full items-center justify-center dark:text-neutral-400"
        >
          <span class="i-octicon-mark-github-16 text-3xl text-neutral-500 mb-3 opacity-50 dark:text-neutral-400" aria-hidden="true" />
          <p class="text-sm text-neutral-700 font-medium m-0 dark:text-neutral-200">
            {{ settings.openNotificationsIn === 'system'
              ? t('emptyPane.systemTitle')
              : t('emptyPane.builtInTitle') }}
          </p>
          <p class="text-xs text-neutral-600 mt-1 max-w-md dark:text-neutral-400">
            {{ settings.openNotificationsIn === 'system'
              ? t('emptyPane.systemDescription')
              : t('emptyPane.builtInDescription') }}
          </p>

          <div class="text-[11.5px] text-neutral-600 mt-6 text-left gap-x-6 gap-y-2 grid grid-cols-2 dark:text-neutral-400">
            <div class="flex gap-2 items-center">
              <kbd class="text-[10px] text-neutral-700 font-mono px-1.5 py-0.5 border panel-border rounded bg-white dark:text-neutral-300 dark:bg-neutral-900">j</kbd>
              <kbd class="text-[10px] text-neutral-700 font-mono px-1.5 py-0.5 border panel-border rounded bg-white dark:text-neutral-300 dark:bg-neutral-900">k</kbd>
              <span>{{ t('emptyPane.shortcutNavigate') }}</span>
            </div>
            <div v-if="settings.openNotificationsIn === 'system'" class="flex gap-2 items-center">
              <kbd class="text-[10px] text-neutral-700 font-mono px-1.5 py-0.5 border panel-border rounded bg-white dark:text-neutral-300 dark:bg-neutral-900">Enter</kbd>
              <span>{{ t('emptyPane.shortcutOpenBrowser') }}</span>
            </div>
            <div class="flex gap-2 items-center">
              <kbd class="text-[10px] text-neutral-700 font-mono px-1.5 py-0.5 border panel-border rounded bg-white dark:text-neutral-300 dark:bg-neutral-900">⌥X</kbd>
              <kbd v-if="settings.openNotificationsIn === 'system'" class="text-[10px] text-neutral-700 font-mono px-1.5 py-0.5 border panel-border rounded bg-white dark:text-neutral-300 dark:bg-neutral-900">x</kbd>
              <span>{{ t('emptyPane.shortcutMarkDone') }}</span>
            </div>
            <div class="flex gap-2 items-center">
              <kbd class="text-[10px] text-neutral-700 font-mono px-1.5 py-0.5 border panel-border rounded bg-white dark:text-neutral-300 dark:bg-neutral-900">m</kbd>
              <span>{{ t('emptyPane.shortcutUnsubscribe') }}</span>
            </div>
            <div class="flex gap-2 items-center">
              <kbd class="text-[10px] text-neutral-700 font-mono px-1.5 py-0.5 border panel-border rounded bg-white dark:text-neutral-300 dark:bg-neutral-900">s</kbd>
              <span>{{ t('emptyPane.shortcutPin') }}</span>
            </div>
            <div class="flex gap-2 items-center">
              <kbd class="text-[10px] text-neutral-700 font-mono px-1.5 py-0.5 border panel-border rounded bg-white dark:text-neutral-300 dark:bg-neutral-900">r</kbd>
              <span>{{ t('emptyPane.shortcutRefresh') }}</span>
            </div>
            <div class="flex gap-2 items-center">
              <kbd class="text-[10px] text-neutral-700 font-mono px-1.5 py-0.5 border panel-border rounded bg-white dark:text-neutral-300 dark:bg-neutral-900">/</kbd>
              <span>{{ t('emptyPane.shortcutFilter') }}</span>
            </div>
          </div>
        </div>
      </div>
    </main>

    <SettingsModal
      v-if="settingsOpen"
      :settings="settings"
      :custom-rules="customRules"
      :auth-status="authStatus"
      :update-state="updateState"
      :refined-github-extension-state="refinedGitHubExtensionState"
      :initial-section="settingsInitialSection"
      :default-app-state="defaultAppState"
      :default-app-busy="defaultAppBusy"
      @close="settingsOpen = false"
      @update-settings="updateSettings"
      @save-custom-rules="saveCustomRules"
      @set-manual-token="setManualToken"
      @refresh-auth="refreshAuth"
      @open-external="onOpenExternal"
      @check-for-updates="checkForUpdates"
      @download-update="downloadUpdate"
      @install-update="installUpdate"
      @reinstall-refined-github-extension="reinstallRefinedGitHubExtension"
      @open-refined-github-options="openRefinedGitHubOptions"
      @register-default-github-app="registerAsDefaultGitHubApp"
      @restore-fallback-browser="restoreFallbackBrowser"
      @refresh-default-app="refreshDefaultAppState"
    />

    <UnsubscribeConfirmModal
      v-if="pendingUnsubscribe"
      :target="pendingUnsubscribe"
      @cancel="pendingUnsubscribe = null"
      @confirm="confirmUnsubscribe"
    />
  </div>
</template>
