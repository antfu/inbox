<script setup lang="ts">
import { useI18n } from '../composables/useI18n'

interface Props {
  matchedCount: number
}

interface Emits {
  (e: 'enableLive'): void
  (e: 'openRules'): void
}

defineProps<Props>()
const emit = defineEmits<Emits>()
const { t } = useI18n()
</script>

<template>
  <div
    role="status"
    class="text-[11.5px] text-orange-900 px-3 py-2 border-b border-orange-500/25 bg-orange-500/8 dark:text-orange-200 dark:bg-orange-500/10"
  >
    <div class="flex gap-2 items-start">
      <span class="i-lucide-shield-check text-sm text-orange-600 mt-0.5 shrink-0 dark:text-orange-400" aria-hidden="true" />
      <div class="flex-1 min-w-0">
        <p class="leading-snug font-medium m-0">
          {{ t('dryRun.title') }}
          <span v-if="matchedCount > 0" class="text-[11px] font-normal opacity-80 tabular-nums">
            {{ t('dryRun.matchedCount', { count: matchedCount }) }}
          </span>
        </p>
        <p class="text-[11px] leading-snug mb-0 mt-0.5 opacity-85">
          {{ t('dryRun.description') }}
        </p>
        <div class="mt-2 flex flex-wrap gap-2 items-center">
          <button
            type="button"
            :title="t('dryRun.enableLiveTooltip')"
            class="text-[11px] text-orange-950 font-medium px-2 py-0.75 border border-orange-600/30 rounded bg-orange-500/20 cursor-pointer transition-colors dark:text-orange-100 focus-visible:outline-none hover:bg-orange-500/30 focus-visible:ring-2 focus-visible:ring-sky-500/70"
            @click="emit('enableLive')"
          >
            {{ t('dryRun.enableLive') }}
          </button>
          <button
            type="button"
            class="text-[11px] text-orange-800 px-1.5 py-0.75 border border-transparent rounded bg-transparent cursor-pointer dark:text-orange-200 focus-visible:outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sky-500/70"
            @click="emit('openRules')"
          >
            {{ t('dryRun.reviewRules') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
