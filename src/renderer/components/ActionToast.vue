<script setup lang="ts">
import type { ActionToast } from '../composables/useNotifications'
import { useI18n } from '../composables/useI18n'

interface Props {
  toast: ActionToast
}

interface Emits {
  (e: 'action'): void
  (e: 'dismiss'): void
}

defineProps<Props>()
const emit = defineEmits<Emits>()
const { t } = useI18n()
</script>

<template>
  <div class="pointer-events-none inset-x-3 bottom-3 absolute z-30">
    <div
      :role="toast.kind === 'warning' ? 'alert' : 'status'"
      :aria-live="toast.kind === 'warning' ? 'assertive' : 'polite'"
      class="text-[11.5px] px-2.5 py-2 border rounded-lg flex gap-2 pointer-events-auto shadow-md items-center justify-between backdrop-blur-sm"
      :class="toast.kind === 'warning'
        ? 'border-amber-500/35 bg-amber-50/95 text-amber-950 dark:border-amber-400/30 dark:bg-neutral-900/95 dark:text-amber-200'
        : 'border-neutral-200/90 bg-white/95 text-neutral-800 dark:border-neutral-700/80 dark:bg-neutral-900/95 dark:text-neutral-100'"
    >
      <div class="flex flex-1 gap-1.5 min-w-0 items-center">
        <span
          class="text-xs shrink-0"
          :class="toast.kind === 'warning'
            ? 'i-lucide-alert-circle text-amber-600 dark:text-amber-400'
            : 'i-lucide-check-circle-2 text-emerald-600 dark:text-emerald-400'"
          aria-hidden="true"
        />
        <span class="leading-snug truncate" :title="toast.message">
          {{ toast.message }}
        </span>
      </div>

      <div class="flex shrink-0 gap-1 items-center">
        <button
          v-if="toast.action"
          type="button"
          :disabled="toast.retrying"
          class="text-[11px] font-medium px-2 py-0.5 border-0 rounded cursor-pointer transition-colors focus-visible:outline-none disabled:opacity-50 disabled:cursor-default focus-visible:ring-2 focus-visible:ring-sky-500/70"
          :class="toast.kind === 'warning'
            ? 'bg-amber-500/20 text-amber-950 hover:bg-amber-500/30 dark:bg-amber-400/20 dark:text-amber-100 dark:hover:bg-amber-400/30'
            : 'bg-neutral-900/8 text-neutral-800 hover:bg-neutral-900/14 dark:bg-neutral-100/12 dark:text-neutral-100 dark:hover:bg-neutral-100/20'"
          @click="emit('action')"
        >
          {{ toast.retrying ? t('toast.retrying') : toast.action.label }}
        </button>

        <button
          type="button"
          :aria-label="t('toast.dismissAriaLabel')"
          :title="t('toast.dismissTitle')"
          class="icon-btn p-0.5!"
          @click="emit('dismiss')"
        >
          <span class="i-lucide-x text-xs" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
</template>
