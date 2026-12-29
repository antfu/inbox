<script setup lang="ts">
import type { NotificationCategory, RepoGroup, SubjectTypeFilter } from '../../shared/types'
import type { NotificationCategoryMeta, RepoBadgeColumn } from '../utils/categories'
import { computed } from 'vue'
import { useI18n } from '../composables/useI18n'
import {
  BADGE_CATEGORIES,
  formatCategoryCount,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORIES_BY_ID,
} from '../utils/categories'

interface Props {
  group: RepoGroup
  highlighted?: boolean
  columns?: readonly RepoBadgeColumn[]
  activeCategory?: SubjectTypeFilter
}

interface Emits {
  (e: 'selectCategory', category: NotificationCategory): void
}

interface BadgeSlot {
  id: NotificationCategory
  count: number
  icon: string
  iconClass: string
  groupHoverIconClass: string
  tooltip: string
  widthClass?: string
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { locale, t } = useI18n()

function getSlotWidthClass(maxCount: number): string {
  if (maxCount >= 1000)
    return 'w-[44px]'
  if (maxCount >= 100)
    return 'w-[38px]'
  if (maxCount >= 10)
    return 'w-[32px]'
  return 'w-[26px]'
}

function buildSlotTooltip(category: NotificationCategoryMeta, count: number): string {
  const countLabel = formatCategoryCount(category.id, count, locale.value)
  if (props.activeCategory === undefined)
    return t('category.badge.openRepoCategory', { repo: props.group.repoFullName, countLabel })
  if (props.activeCategory === category.id)
    return t('category.badge.clearFilter', { countLabel })
  return t('category.badge.showOnly', { countLabel })
}

function createSlot(category: NotificationCategoryMeta, count: number, widthClass?: string): BadgeSlot {
  return {
    id: category.id,
    count,
    icon: category.icon,
    iconClass: category.iconClass,
    groupHoverIconClass: category.groupHoverIconClass,
    tooltip: count > 0
      ? buildSlotTooltip(category, count)
      : '',
    widthClass,
  }
}

function getSlotButtonClasses(slot: BadgeSlot): Array<string | undefined> {
  const isActive = props.activeCategory === slot.id
  const hasOtherActive = props.activeCategory !== undefined
    && props.activeCategory !== 'all'
    && !isActive

  if (isActive) {
    return [
      slot.widthClass,
      slot.iconClass,
      'bg-white shadow-xs ring-1 ring-neutral-300/80 dark:bg-neutral-800 dark:ring-neutral-700/80',
    ]
  }

  if (props.highlighted) {
    return [
      slot.widthClass,
      slot.iconClass,
      hasOtherActive
        ? 'bg-transparent opacity-60 hover:bg-neutral-300/55 hover:opacity-100 dark:hover:bg-neutral-700/75'
        : 'bg-transparent hover:bg-neutral-300/55 dark:hover:bg-neutral-700/75',
    ]
  }

  return [
    slot.widthClass,
    slot.groupHoverIconClass,
    'bg-transparent hover:bg-neutral-200/80 dark:hover:bg-neutral-700/70',
  ]
}

const totalCount = computed(() => props.group.items.length)

const slots = computed<BadgeSlot[]>(() => {
  const counts = props.group.categoryCounts
  const result: BadgeSlot[] = []

  if (props.columns) {
    for (let i = 0; i < props.columns.length; i++) {
      const column = props.columns[i]
      const category = NOTIFICATION_CATEGORIES_BY_ID.get(column.id)
      if (!category)
        continue
      result.push(createSlot(category, counts[category.id], getSlotWidthClass(column.maxCount)))
    }
    return result
  }

  for (let i = 0; i < BADGE_CATEGORIES.length; i++) {
    const category = BADGE_CATEGORIES[i]
    const count = counts[category.id]
    if (count > 0)
      result.push(createSlot(category, count))
  }
  return result
})

const hasVisibleSlots = computed(() => slots.value.some(slot => slot.count > 0))

const tooltip = computed(() => {
  const counts = props.group.categoryCounts
  const parts: string[] = []
  let categoryTotal = 0
  for (let i = 0; i < NOTIFICATION_CATEGORIES.length; i++) {
    const category = NOTIFICATION_CATEGORIES[i]
    const count = counts[category.id]
    if (count > 0) {
      categoryTotal += count
      parts.push(formatCategoryCount(category.id, count, locale.value))
    }
  }
  if (parts.length === 0)
    return t('category.badge.zeroNotifications')
  if (parts.length === 1)
    return parts[0]
  return t('category.badge.totalSummary', {
    parts: parts.join(t('category.badge.listSeparator')),
    total: categoryTotal,
  })
})
</script>

<template>
  <span
    class="font-condensed-nums text-[10.5px] leading-none font-medium inline-flex shrink-0 transition-colors items-center"
    :class="highlighted
      ? 'text-neutral-900 dark:text-neutral-100'
      : 'text-neutral-500 group-hover:text-neutral-800 dark:text-neutral-400 dark:group-hover:text-neutral-100'"
  >
    <template v-if="hasVisibleSlots">
      <span
        class="hidden items-center @[340px]:inline-flex"
        :class="columns ? 'gap-0.5' : 'gap-1'"
      >
        <template v-for="slot in slots" :key="slot.id">
          <button
            v-if="slot.count > 0"
            type="button"
            class="px-1 py-0.75 border-0 rounded inline-flex shrink-0 gap-[2px] cursor-pointer whitespace-nowrap transition-colors items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70"
            :class="getSlotButtonClasses(slot)"
            :title="slot.tooltip"
            :aria-label="slot.tooltip"
            :aria-pressed="activeCategory !== undefined ? activeCategory === slot.id : undefined"
            @click.stop="emit('selectCategory', slot.id)"
          >
            <span
              class="shrink-0 h-[10px] w-[10px]"
              :class="slot.icon"
              aria-hidden="true"
            />
            <span>{{ slot.count }}</span>
          </button>
          <span
            v-else
            aria-hidden="true"
            class="inline-flex shrink-0"
            :class="slot.widthClass"
          />
        </template>
      </span>
      <span
        class="@[340px]:hidden"
        :title="tooltip"
        :aria-label="tooltip"
      >
        {{ totalCount }}
      </span>
    </template>
    <span
      v-else
      :title="tooltip"
      :aria-label="tooltip"
    >{{ totalCount }}</span>
  </span>
</template>
