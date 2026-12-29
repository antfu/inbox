<script setup lang="ts">
import type { NotificationItem } from '../../shared/types'
import { computed, onMounted, useTemplateRef } from 'vue'
import { splitRepoFullName } from '../../shared/filter'
import { resolveSubjectNumber } from '../../shared/url'
import { useI18n } from '../composables/useI18n'

export type UnsubscribeConfirmTarget
  = | { kind: 'thread', item: NotificationItem }
    | { kind: 'repo', repoFullName: string, count: number }

interface Props {
  target: UnsubscribeConfirmTarget
}

interface Emits {
  (e: 'cancel'): void
  (e: 'confirm'): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { t } = useI18n()

const cancelButtonRef = useTemplateRef<HTMLButtonElement>('cancelButtonRef')

const subjectNumber = computed(() =>
  props.target.kind === 'thread'
    ? resolveSubjectNumber(props.target.item)
    : undefined,
)

const repoNameParts = computed(() =>
  props.target.kind === 'repo'
    ? splitRepoFullName(props.target.repoFullName)
    : null,
)

onMounted(() => {
  cancelButtonRef.value?.focus()
})
</script>

<template>
  <div
    class="p-6 bg-black/45 flex items-center inset-0 justify-center fixed z-50 backdrop-blur-xs"
    role="dialog"
    aria-modal="true"
    aria-labelledby="unsubscribe-confirm-title"
    @click.self="emit('cancel')"
  >
    <div class="border panel-border rounded-xl bg-white flex flex-col max-w-md w-full shadow-2xl overflow-hidden dark:bg-neutral-900">
      <div class="px-5 py-3.5 border-b panel-border flex items-center justify-between">
        <div class="flex gap-2 items-center">
          <span class="i-lucide-bell-off text-sm text-red-600 dark:text-red-400" aria-hidden="true" />
          <h2
            id="unsubscribe-confirm-title"
            class="text-sm text-neutral-900 font-semibold m-0 dark:text-neutral-100"
          >
            {{ target.kind === 'thread' ? t('unsubscribe.threadTitle') : t('unsubscribe.repoTitle') }}
          </h2>
        </div>
        <button
          type="button"
          class="icon-btn"
          :title="t('unsubscribe.cancelTooltip')"
          :aria-label="t('unsubscribe.cancel')"
          @click="emit('cancel')"
        >
          <span class="i-lucide-x text-sm" aria-hidden="true" />
        </button>
      </div>

      <div class="px-5 py-4 space-y-3">
        <div
          v-if="target.kind === 'thread'"
          class="px-3 py-2.5 border panel-border rounded-lg bg-neutral-50/80 dark:bg-neutral-950"
        >
          <div class="text-[11px] text-neutral-600 flex gap-1.5 items-center dark:text-neutral-400">
            <span class="truncate">{{ target.item.repoFullName }}</span>
            <span v-if="subjectNumber" class="shrink-0 tabular-nums">#{{ subjectNumber }}</span>
          </div>
          <p class="text-xs text-neutral-900 leading-snug font-medium mb-0 mt-1 break-words line-clamp-2 dark:text-neutral-100">
            {{ target.item.title }}
          </p>
        </div>

        <div
          v-else
          class="px-3 py-2.5 border panel-border rounded-lg bg-neutral-50/80 dark:bg-neutral-950"
        >
          <div class="text-xs text-neutral-900 font-semibold flex gap-1.5 items-center dark:text-neutral-100">
            <span class="i-octicon-repo-16 text-xs text-neutral-500 shrink-0 dark:text-neutral-400" aria-hidden="true" />
            <span class="truncate">
              <template v-if="repoNameParts">
                <span class="text-neutral-500 font-normal dark:text-neutral-400">{{ repoNameParts.owner }}/</span>{{ repoNameParts.name }}
              </template>
              <template v-else>
                {{ target.repoFullName }}
              </template>
            </span>
          </div>
          <p
            v-if="target.count > 0"
            class="text-[11px] text-neutral-600 mb-0 mt-1 dark:text-neutral-400"
          >
            {{ target.count === 1
              ? t('unsubscribe.repoCountNoticeOne', { count: target.count })
              : t('unsubscribe.repoCountNoticeOther', { count: target.count }) }}
          </p>
        </div>

        <p
          v-if="target.kind === 'thread'"
          class="text-xs text-neutral-600 leading-relaxed m-0 dark:text-neutral-400"
        >
          {{ t('unsubscribe.threadDescription') }}
        </p>

        <p
          v-else
          class="text-xs text-neutral-600 leading-relaxed m-0 dark:text-neutral-400"
        >
          {{ t('unsubscribe.repoDescription') }}
        </p>
      </div>

      <div class="px-5 py-3 border-t panel-border bg-neutral-50/70 flex gap-2 items-center justify-end dark:bg-neutral-950">
        <button
          ref="cancelButtonRef"
          type="button"
          class="text-xs text-neutral-700 font-medium px-3 py-1.5 border panel-border rounded-md bg-white cursor-pointer transition-colors dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-800 hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-700"
          @click="emit('cancel')"
        >
          {{ t('unsubscribe.cancel') }}
        </button>
        <button
          type="button"
          class="text-xs text-white font-medium px-3 py-1.5 border-0 rounded-md bg-red-600 inline-flex gap-1.5 cursor-pointer transition-colors items-center focus-visible:outline-none hover:bg-red-700 focus-visible:ring-2 focus-visible:ring-red-500/70 focus-visible:ring-offset-1 dark:hover:bg-red-500 dark:focus-visible:ring-offset-neutral-950"
          @click="emit('confirm')"
        >
          <span class="i-lucide-bell-off text-xs" aria-hidden="true" />
          <span>{{ t('unsubscribe.confirm') }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
