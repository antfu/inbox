<script setup lang="ts">
import type { BrowserPaneState, NotificationItem } from '../../shared/types'
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { doesBrowserRouteMatchItem } from '../../shared/leave-refetch'
import { useI18n } from '../composables/useI18n'
import { copyTextToClipboard } from '../utils/clipboard'

interface Props {
  browserState: BrowserPaneState
  activeItem: NotificationItem | null
}

interface Emits {
  (e: 'navigate', action: 'back' | 'forward' | 'reload'): void
  (e: 'openExternal', url: string): void
  (e: 'markDone', id: string): void
  (e: 'unsubscribe', id: string): void
  (e: 'togglePin', id: string): void
  (e: 'close'): void
}

const props = defineProps<Props>()

const emit = defineEmits<Emits>()
const { t } = useI18n()

const matchedItem = computed<NotificationItem | null>(() => {
  return doesBrowserRouteMatchItem(props.browserState, props.activeItem)
    ? props.activeItem
    : null
})

const COPIED_FEEDBACK_MS = 1500

const copied = shallowRef(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null
let unmounted = false

function clearCopiedTimer(): void {
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
}

function resetCopied(): void {
  clearCopiedTimer()
  copied.value = false
}

async function copyUrl(): Promise<void> {
  const url = props.browserState.url
  if (!url)
    return

  const ok = await copyTextToClipboard(url)
  if (!ok || unmounted || props.browserState.url !== url)
    return

  copied.value = true
  clearCopiedTimer()
  copiedTimer = setTimeout(() => {
    copiedTimer = null
    copied.value = false
  }, COPIED_FEEDBACK_MS)
}

watch(() => props.browserState.url, () => {
  resetCopied()
})

onBeforeUnmount(() => {
  unmounted = true
  resetCopied()
})
</script>

<template>
  <div class="app-drag px-2.5 border-b panel-border bg-neutral-50/80 flex shrink-0 gap-1.5 h-[38px] items-center relative dark:bg-neutral-950">
    <div class="app-no-drag flex gap-0.5 items-center">
      <button
        type="button"
        class="icon-btn"
        :title="t('toolbar.back')"
        :aria-label="t('toolbar.back')"
        :disabled="!browserState.canGoBack"
        @click="emit('navigate', 'back')"
      >
        <span class="i-lucide-arrow-left text-xs" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="icon-btn"
        :title="t('toolbar.forward')"
        :aria-label="t('toolbar.forward')"
        :disabled="!browserState.canGoForward"
        @click="emit('navigate', 'forward')"
      >
        <span class="i-lucide-arrow-right text-xs" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="icon-btn"
        :title="t('toolbar.reloadPage')"
        :aria-label="t('toolbar.reloadPage')"
        :disabled="!browserState.url"
        @click="emit('navigate', 'reload')"
      >
        <span
          class="i-lucide-rotate-cw text-xs"
          :class="browserState.loading || browserState.transitioning ? 'animate-spin text-sky-600 dark:text-sky-400' : ''"
          aria-hidden="true"
        />
      </button>
    </div>

    <button
      type="button"
      class="group app-no-drag text-[11.5px] px-2.5 py-1 text-left border rounded-md flex flex-1 gap-1.5 min-w-0 cursor-pointer transition-colors duration-150 items-center focus-visible:outline-none disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70"
      :class="copied
        ? 'border-emerald-500/45 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-[#13241e] dark:text-emerald-300'
        : 'panel-border bg-white text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400 enabled:hover:border-neutral-300 enabled:hover:bg-neutral-100/70 enabled:hover:text-neutral-900 enabled:active:bg-neutral-200/60 dark:enabled:hover:border-neutral-700 dark:enabled:hover:bg-neutral-800/80 dark:enabled:hover:text-neutral-100 dark:enabled:active:bg-neutral-800'"
      :disabled="!browserState.url"
      :title="browserState.url ? (copied ? t('toolbar.copiedUrl') : t('toolbar.clickToCopyUrl')) : undefined"
      :aria-label="browserState.url ? (copied ? t('toolbar.copiedUrl') : t('toolbar.copyUrlAria', { url: browserState.url })) : t('toolbar.noUrlLoaded')"
      @click="copyUrl"
    >
      <span
        class="text-xs shrink-0"
        :class="copied ? 'i-lucide-check text-emerald-700 dark:text-emerald-400' : 'i-octicon-mark-github-16 opacity-70'"
        aria-hidden="true"
      />
      <span
        class="flex-1 truncate"
        :class="copied ? 'font-medium' : ''"
      >
        {{ copied ? t('toolbar.copied') : (browserState.url || t('toolbar.selectNotificationPlaceholder')) }}
      </span>
      <span
        v-if="browserState.url"
        class="i-lucide-copy text-xs opacity-0 shrink-0 transition-opacity duration-150"
        :class="copied ? '' : 'group-hover:opacity-75 group-focus-visible:opacity-75'"
        aria-hidden="true"
      />
    </button>

    <span class="sr-only" role="status" aria-live="polite">
      {{ copied ? t('toolbar.copiedUrl') : '' }}
    </span>

    <div v-if="browserState.url" class="app-no-drag flex gap-1 items-center">
      <template v-if="matchedItem">
        <button
          type="button"
          class="text-[11.5px] text-emerald-700 font-medium px-2 py-1 border border-emerald-600/30 rounded-md bg-emerald-500/12 inline-flex gap-1 cursor-pointer transition-colors items-center dark:text-emerald-300 focus-visible:outline-none hover:bg-emerald-500/20 focus-visible:ring-2 focus-visible:ring-sky-500/70"
          :title="t('toolbar.markDoneNextTitle')"
          @click="emit('markDone', matchedItem.id)"
        >
          <span class="i-lucide-check text-xs" aria-hidden="true" />
          <span>{{ t('toolbar.done') }}</span>
          <kbd class="text-[10px] font-sans ml-0.5 px-1 rounded bg-emerald-500/15">⌥X</kbd>
        </button>

        <button
          type="button"
          class="icon-btn"
          :class="matchedItem.pinned ? 'text-amber-600! dark:text-amber-400!' : ''"
          :title="matchedItem.pinned ? t('toolbar.unpin') : t('toolbar.pinShortcutTitle')"
          :aria-label="matchedItem.pinned ? t('toolbar.unpinAria') : t('toolbar.pinAria')"
          :aria-pressed="matchedItem.pinned"
          @click="emit('togglePin', matchedItem.id)"
        >
          <span class="i-lucide-pin text-xs" aria-hidden="true" />
        </button>

        <button
          type="button"
          class="icon-btn"
          :title="t('toolbar.unsubscribeDoneTitle')"
          :aria-label="t('toolbar.unsubscribeDoneAria')"
          @click="emit('unsubscribe', matchedItem.id)"
        >
          <span class="i-lucide-bell-off text-xs" aria-hidden="true" />
        </button>
      </template>

      <button
        type="button"
        class="icon-btn"
        :title="t('toolbar.openInDefaultBrowser')"
        :aria-label="t('toolbar.openInDefaultBrowser')"
        @click="emit('openExternal', browserState.url)"
      >
        <span class="i-lucide-external-link text-xs" aria-hidden="true" />
      </button>

      <button
        type="button"
        class="icon-btn"
        :title="t('toolbar.closePage')"
        :aria-label="t('toolbar.closePage')"
        @click="emit('close')"
      >
        <span class="i-lucide-x text-xs" aria-hidden="true" />
      </button>
    </div>

    <div
      aria-hidden="true"
      class="h-[2px] pointer-events-none transition-opacity duration-200 bottom-0 left-0 right-0 absolute overflow-hidden"
      :class="browserState.loading || browserState.transitioning ? 'opacity-100' : 'opacity-0'"
    >
      <div
        class="bg-sky-500/85 h-full w-1/2 dark:bg-sky-400/85"
        :class="browserState.loading || browserState.transitioning ? 'browser-progress-bar' : ''"
      />
    </div>
  </div>
</template>
