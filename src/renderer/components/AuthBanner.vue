<script setup lang="ts">
import type { AuthStatus } from '../../shared/types'
import { useI18n } from '../composables/useI18n'

interface Props {
  authStatus: AuthStatus
}

interface Emits {
  (e: 'openSettings'): void
  (e: 'retry'): void
}

defineProps<Props>()
const emit = defineEmits<Emits>()
const { t } = useI18n()
</script>

<template>
  <div
    v-if="!authStatus.configured"
    role="alert"
    class="text-[11.5px] text-amber-800 px-3 py-2.5 border-b border-amber-500/30 bg-amber-500/10 dark:text-amber-200"
  >
    <div class="flex gap-2 items-start">
      <span class="i-lucide-key-round text-sm mt-0.5 shrink-0" aria-hidden="true" />
      <div class="flex-1 min-w-0">
        <p class="font-medium m-0">
          {{ t('auth.bannerTitle') }}
        </p>
        <p class="text-[11px] mt-0.5">
          {{ authStatus.error || t('auth.bannerFallback') }}
        </p>
        <div class="mt-2 flex gap-2 items-center">
          <button
            type="button"
            class="text-[11px] text-amber-900 font-medium px-2 py-0.75 border border-amber-600/30 rounded bg-amber-500/20 cursor-pointer dark:text-amber-100 focus-visible:outline-none hover:bg-amber-500/30 focus-visible:ring-2 focus-visible:ring-sky-500/70"
            @click="emit('openSettings')"
          >
            {{ t('auth.configureToken') }}
          </button>
          <button
            type="button"
            class="text-[11px] text-amber-800 px-2 py-0.75 border border-transparent rounded bg-transparent cursor-pointer dark:text-amber-200 focus-visible:outline-none hover:underline focus-visible:ring-2 focus-visible:ring-sky-500/70"
            @click="emit('retry')"
          >
            {{ t('auth.recheckGhCli') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
