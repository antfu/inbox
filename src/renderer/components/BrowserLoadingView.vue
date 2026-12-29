<script setup lang="ts">
import type { BrowserLoadError, EnrichedState, SubjectKind } from '../../shared/types'
import { computed } from 'vue'
import { useI18n } from '../composables/useI18n'

interface BrowserLoadingTarget {
  title: string
  repoFullName: string
  subjectKind: SubjectKind
  subjectNumber?: number
  state?: EnrichedState
  url: string
}

interface Props {
  url: string
  target: BrowserLoadingTarget | null
  loadError: BrowserLoadError | null
}

interface Emits {
  (e: 'retry'): void
  (e: 'openExternal', url: string): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { t } = useI18n()

const stateIcon = computed(() => {
  const kind = props.target?.subjectKind
  const state = props.target?.state ?? 'unknown'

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
  return { icon: 'i-octicon-mark-github-16', color: 'text-neutral-500 dark:text-neutral-400' }
})

const displayUrl = computed(() => props.loadError?.url || props.url || props.target?.url || '')
</script>

<template>
  <div class="bg-white h-full w-full overflow-hidden dark:bg-neutral-950">
    <div
      v-if="loadError"
      role="alert"
      class="px-8 text-center flex flex-col h-full items-center justify-center"
    >
      <div class="mb-3 rounded-full bg-red-500/10 flex h-10 w-10 items-center justify-center">
        <span class="i-lucide-wifi-off text-lg text-red-600 dark:text-red-400" aria-hidden="true" />
      </div>

      <p class="text-sm text-neutral-800 font-medium m-0 dark:text-neutral-100">
        {{ t('loadingView.errorTitle') }}
      </p>

      <p
        v-if="target"
        class="text-xs text-neutral-600 mt-1.5 max-w-md line-clamp-2 dark:text-neutral-300"
      >
        <span class="text-neutral-500 dark:text-neutral-400">{{ target.repoFullName }}</span>
        <span class="text-neutral-400 mx-1.5 dark:text-neutral-500" aria-hidden="true">/</span>
        <span>{{ target.title }}</span>
      </p>

      <p class="text-[11px] text-neutral-600 font-mono mt-2 px-2 py-0.5 rounded bg-neutral-100 max-w-md truncate dark:text-neutral-400 dark:bg-neutral-900">
        {{ loadError.description }}
      </p>

      <div class="mt-4 flex gap-2 items-center">
        <button
          type="button"
          class="text-xs text-white font-medium px-3 py-1.5 border-0 rounded-md bg-sky-700 inline-flex gap-1.5 cursor-pointer transition-colors items-center focus-visible:outline-none dark:bg-sky-600 hover:bg-sky-600 focus-visible:ring-2 focus-visible:ring-sky-500/70 focus-visible:ring-offset-1 dark:hover:bg-sky-500 dark:focus-visible:ring-offset-neutral-950"
          @click="emit('retry')"
        >
          <span class="i-lucide-rotate-cw text-xs" aria-hidden="true" />
          <span>{{ t('loadingView.retry') }}</span>
        </button>
        <button
          v-if="displayUrl"
          type="button"
          class="text-xs text-neutral-700 font-medium px-3 py-1.5 border panel-border rounded-md bg-white inline-flex gap-1.5 cursor-pointer transition-colors items-center dark:text-neutral-200 focus-visible:outline-none dark:bg-neutral-900 hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:hover:bg-neutral-800"
          @click="emit('openExternal', displayUrl)"
        >
          <span class="i-lucide-external-link text-xs" aria-hidden="true" />
          <span>{{ t('loadingView.openInBrowser') }}</span>
        </button>
      </div>
    </div>

    <div
      v-else
      role="status"
      aria-live="polite"
      class="mx-auto px-8 py-8 flex flex-col h-full max-w-3xl"
    >
      <div class="flex gap-2 items-center justify-between">
        <div class="text-xs text-neutral-600 flex gap-1.5 min-w-0 items-center dark:text-neutral-400">
          <span class="text-sm shrink-0" :class="[stateIcon.icon, stateIcon.color]" aria-hidden="true" />
          <span v-if="target" class="font-medium truncate">{{ target.repoFullName }}</span>
          <span v-else class="font-medium truncate">GitHub</span>
          <span
            v-if="target?.subjectNumber"
            class="text-neutral-500 shrink-0 dark:text-neutral-400"
          >
            #{{ target.subjectNumber }}
          </span>
        </div>

        <span class="text-[11px] text-neutral-500 inline-flex shrink-0 gap-1.5 items-center dark:text-neutral-400">
          <span class="i-lucide-loader-circle text-xs text-sky-600 animate-spin dark:text-sky-400" aria-hidden="true" />
          <span>{{ t('loadingView.loadingPage') }}</span>
        </span>
      </div>

      <h1 class="text-base text-neutral-900 leading-snug font-semibold mb-0 mt-2.5 line-clamp-2 dark:text-neutral-100">
        {{ target?.title || displayUrl }}
      </h1>

      <p
        v-if="displayUrl"
        class="text-[11.5px] text-neutral-500 mb-0 mt-1 truncate dark:text-neutral-400"
      >
        {{ displayUrl }}
      </p>

      <div class="my-5 border-b panel-border" />

      <div aria-hidden="true" class="animate-pulse space-y-4">
        <div class="flex gap-2.5 items-center">
          <div class="rounded-full bg-neutral-200/80 h-6 w-18 dark:bg-neutral-800/80" />
          <div class="rounded bg-neutral-200/70 h-3.5 w-48 dark:bg-neutral-800/70" />
        </div>

        <div class="border panel-border rounded-lg overflow-hidden">
          <div class="px-4 py-2.5 border-b panel-border bg-neutral-50/90 flex gap-2 items-center dark:bg-neutral-900/60">
            <div class="rounded-full bg-neutral-200/80 h-5 w-5 dark:bg-neutral-800/80" />
            <div class="rounded bg-neutral-200/80 h-3 w-28 dark:bg-neutral-800/80" />
            <div class="rounded bg-neutral-200/60 h-3 w-20 dark:bg-neutral-800/60" />
          </div>
          <div class="p-4 space-y-2.5">
            <div class="rounded bg-neutral-200/75 h-3 w-11/12 dark:bg-neutral-800/75" />
            <div class="rounded bg-neutral-200/75 h-3 w-4/5 dark:bg-neutral-800/75" />
            <div class="rounded bg-neutral-200/60 h-3 w-3/5 dark:bg-neutral-800/60" />
          </div>
        </div>

        <div class="border panel-border rounded-lg opacity-65 overflow-hidden">
          <div class="px-4 py-2.5 border-b panel-border bg-neutral-50/90 flex gap-2 items-center dark:bg-neutral-900/60">
            <div class="rounded-full bg-neutral-200/80 h-5 w-5 dark:bg-neutral-800/80" />
            <div class="rounded bg-neutral-200/80 h-3 w-24 dark:bg-neutral-800/80" />
          </div>
          <div class="p-4 space-y-2.5">
            <div class="rounded bg-neutral-200/70 h-3 w-3/4 dark:bg-neutral-800/70" />
            <div class="rounded bg-neutral-200/60 h-3 w-1/2 dark:bg-neutral-800/60" />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
