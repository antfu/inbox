<script setup lang="ts">
import type { DismissedEntry } from '../../shared/types'
import { formatRelativeTime } from '../../shared/filter'
import { formatRuleActionLabel, formatRuleMatchName } from '../../shared/rules'
import { useI18n } from '../composables/useI18n'
import RepoAvatar from './RepoAvatar.vue'

interface Props {
  entries: DismissedEntry[]
}

interface Emits {
  (e: 'open', entry: DismissedEntry): void
  (e: 'clear'): void
}

defineProps<Props>()
const emit = defineEmits<Emits>()
const { locale, t } = useI18n()
</script>

<template>
  <div class="flex flex-1 flex-col min-h-0 overflow-hidden">
    <div
      v-if="entries.length > 0"
      class="text-[11px] text-neutral-600 px-3 py-1.5 border-b border-neutral-200/70 flex shrink-0 items-center justify-between dark:text-neutral-400 dark:border-neutral-800/70"
    >
      <span>{{ t('dismissed.count', { count: entries.length }) }}</span>
      <button
        type="button"
        class="text-[11px] text-neutral-600 border-0 rounded bg-transparent cursor-pointer transition-colors dark:text-neutral-400 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:text-red-400"
        @click="emit('clear')"
      >
        {{ t('dismissed.clearLog') }}
      </button>
    </div>

    <div class="flex-1 min-h-0 [scrollbar-gutter:stable] overflow-y-auto">
      <div
        v-if="entries.length === 0"
        class="text-neutral-500 px-6 py-16 text-center flex flex-col items-center justify-center dark:text-neutral-400"
      >
        <span class="i-lucide-sparkles text-2xl mb-2 opacity-60" aria-hidden="true" />
        <p class="text-xs text-neutral-700 font-medium m-0 dark:text-neutral-200">
          {{ t('dismissed.emptyTitle') }}
        </p>
        <p class="text-[11px] mt-1">
          {{ t('dismissed.emptyDescription') }}
        </p>
      </div>

      <button
        v-for="entry in entries"
        :key="entry.id"
        type="button"
        class="px-3 py-2 text-left border-b border-neutral-200/70 border-x-0 border-t-0 bg-transparent w-full block cursor-pointer transition-colors focus-visible:outline-none dark:border-neutral-800/70 hover:bg-neutral-100/80 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-inset dark:hover:bg-neutral-800/50"
        @click="emit('open', entry)"
      >
        <div class="flex gap-2 items-start justify-between">
          <p class="text-[12px] text-neutral-800 m-0 line-clamp-2 dark:text-neutral-200">
            {{ entry.title }}
          </p>
          <span class="text-[10.5px] text-neutral-600 shrink-0 tabular-nums dark:text-neutral-400">
            {{ formatRelativeTime(entry.dismissedAt, undefined, locale) }}
          </span>
        </div>

        <div class="text-[10.5px] mt-1 flex flex-wrap gap-1.5 items-center">
          <span class="text-neutral-600 flex gap-1.5 max-w-40 min-w-0 items-center dark:text-neutral-400">
            <RepoAvatar :repo-full-name="entry.repoFullName" />
            <span class="truncate">{{ entry.repoFullName }}</span>
          </span>
          <span class="text-[10px] text-neutral-700 px-1.5 py-0.25 rounded bg-neutral-200/70 dark:text-neutral-300 dark:bg-neutral-800">
            {{ formatRuleMatchName(entry.ruleId, entry.ruleName, locale) }}
          </span>
          <span class="text-[10px] text-neutral-600 dark:text-neutral-400">
            {{ formatRuleActionLabel(entry.action, locale) }}
          </span>
        </div>
      </button>
    </div>
  </div>
</template>
