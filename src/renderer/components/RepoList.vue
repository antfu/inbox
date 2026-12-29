<script setup lang="ts">
import type { NotificationCategory, RepoGroup } from '../../shared/types'
import type { RepoBadgeColumn } from '../utils/categories'
import { computed, nextTick, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { splitRepoFullName } from '../../shared/filter'
import { useI18n } from '../composables/useI18n'
import { BADGE_CATEGORIES } from '../utils/categories'
import RepoCountBadge from './RepoCountBadge.vue'

interface Props {
  groups: RepoGroup[]
  highlightedRepo: string | null
}

interface Emits {
  (e: 'select', repoFullName: string): void
  (e: 'selectCategory', repoFullName: string, category: NotificationCategory): void
  (e: 'contextmenu', group: RepoGroup, event: MouseEvent): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { t } = useI18n()

const listRef = useTemplateRef<HTMLDivElement>('listRef')
const failedAvatars = shallowRef<Set<string>>(new Set())

const rows = computed(() =>
  props.groups.map(group => ({
    group,
    nameParts: splitRepoFullName(group.repoFullName),
  })),
)

const activeColumns = computed<RepoBadgeColumn[]>(() => {
  const result: RepoBadgeColumn[] = []
  for (let i = 0; i < BADGE_CATEGORIES.length; i++) {
    const id = BADGE_CATEGORIES[i].id
    let maxCount = 0
    for (let j = 0; j < props.groups.length; j++) {
      const count = props.groups[j].categoryCounts[id]
      if (count > maxCount)
        maxCount = count
    }
    if (maxCount > 0)
      result.push({ id, maxCount })
  }
  return result
})

function onAvatarError(url: string): void {
  if (failedAvatars.value.has(url))
    return
  const next = new Set(failedAvatars.value)
  next.add(url)
  failedAvatars.value = next
}

async function scrollToHighlighted(repo: string | null): Promise<void> {
  if (!repo)
    return
  await nextTick()
  const el = listRef.value?.querySelector<HTMLElement>(`[data-repo="${CSS.escape(repo)}"]`)
  el?.scrollIntoView({ block: 'nearest' })
}

watch(() => props.highlightedRepo, repo => void scrollToHighlighted(repo))

onMounted(() => {
  void scrollToHighlighted(props.highlightedRepo)
})
</script>

<template>
  <div ref="listRef" class="@container">
    <div class="px-2 py-2.5">
      <h2 class="text-xs text-neutral-600 font-semibold m-0 px-2 pb-1.5 dark:text-neutral-400">
        {{ t('list.repositories') }}
      </h2>

      <div class="space-y-0.5">
        <div
          v-for="{ group, nameParts } in rows"
          :key="group.repoFullName"
          :data-repo="group.repoFullName"
          role="button"
          tabindex="0"
          :aria-current="highlightedRepo === group.repoFullName ? 'true' : undefined"
          class="group px-2 py-1.75 text-left rounded-md flex gap-2 w-full cursor-pointer select-none transition-colors items-center justify-between relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70"
          :class="highlightedRepo === group.repoFullName
            ? 'bg-neutral-200/70 text-neutral-900 font-semibold dark:bg-neutral-800/85 dark:text-neutral-50'
            : 'bg-transparent text-neutral-800 font-normal hover:bg-neutral-100/90 dark:text-neutral-200 dark:hover:bg-neutral-800/50'"
          @click="emit('select', group.repoFullName)"
          @keydown.enter.self.prevent="emit('select', group.repoFullName)"
          @keydown.space.self.prevent="emit('select', group.repoFullName)"
          @contextmenu.prevent.stop="emit('contextmenu', group, $event)"
        >
          <span
            v-if="highlightedRepo === group.repoFullName"
            aria-hidden="true"
            class="rounded-full bg-blue-600 w-0.75 bottom-1.5 top-1.5 absolute dark:bg-blue-500 -left-1.5"
          />

          <div class="flex gap-2 min-w-0 items-center">
            <img
              v-if="group.repoOwnerAvatarUrl && !failedAvatars.has(group.repoOwnerAvatarUrl)"
              :src="group.repoOwnerAvatarUrl"
              alt=""
              aria-hidden="true"
              class="rounded-full bg-neutral-100 shrink-0 h-4.5 w-4.5 ring-1 ring-black/8 object-cover dark:bg-neutral-800 dark:ring-white/10"
              loading="lazy"
              @error="onAvatarError(group.repoOwnerAvatarUrl)"
            >
            <span
              v-else
              aria-hidden="true"
              class="text-neutral-500 rounded-full bg-neutral-100 flex shrink-0 h-4.5 w-4.5 items-center justify-center dark:text-neutral-400 dark:bg-neutral-800"
            >
              <span class="i-octicon-repo-16 text-[11px]" />
            </span>

            <span class="text-[13px] leading-snug truncate">
              <template v-if="nameParts">
                <span
                  class="font-normal"
                  :class="highlightedRepo === group.repoFullName
                    ? 'text-neutral-600 dark:text-neutral-300'
                    : 'text-neutral-500 dark:text-neutral-400'"
                >{{ nameParts.owner }}/</span>{{ nameParts.name }}
              </template>
              <template v-else>
                {{ group.repoFullName }}
              </template>
            </span>
          </div>

          <RepoCountBadge
            :group="group"
            :highlighted="highlightedRepo === group.repoFullName"
            :columns="activeColumns"
            @select-category="emit('selectCategory', group.repoFullName, $event)"
          />
        </div>
      </div>
    </div>
  </div>
</template>
