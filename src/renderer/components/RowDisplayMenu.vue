<script setup lang="ts">
import type { RowDisplayField, RowDisplaySettings } from '../../shared/types'
import { computed, nextTick, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import {
  countEnabledRowDisplayFields,
  DEFAULT_ROW_DISPLAY_SETTINGS,
  ROW_DISPLAY_OPTIONS,
} from '../../shared/row-display'
import { useI18n } from '../composables/useI18n'
import ToggleSwitch from './ToggleSwitch.vue'

interface Props {
  rowDisplay: RowDisplaySettings
}

interface Emits {
  (e: 'update', next: RowDisplaySettings): void
  (e: 'openChange', open: boolean): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { t } = useI18n()

const MENU_ID = 'row-display-menu'
const MENU_ITEM_SELECTOR = '[role="menuitemcheckbox"], [role="menuitem"]'

// Keep icon classes literally inside src/renderer so UnoCSS emits every icon.
const ROW_DISPLAY_ICONS: Record<RowDisplayField, string> = {
  author: 'i-lucide-user',
  authorAssociation: 'i-lucide-badge-check',
  labels: 'i-lucide-tag',
  reactions: 'i-lucide-smile',
  ciStatus: 'i-lucide-circle-check-big',
  reviewStatus: 'i-lucide-git-pull-request',
  diffStats: 'i-lucide-file-diff',
  comments: 'i-lucide-message-square',
}

const displayOptions = computed(() => ROW_DISPLAY_OPTIONS.map(option => ({
  key: option.key,
  label: t(`rowDisplay.${option.key}.label`),
  description: t(`rowDisplay.${option.key}.description`),
  icon: ROW_DISPLAY_ICONS[option.key],
})))

const rootRef = useTemplateRef<HTMLDivElement>('rootRef')
const triggerRef = useTemplateRef<HTMLButtonElement>('triggerRef')
const menuRef = useTemplateRef<HTMLDivElement>('menuRef')
const open = shallowRef(false)

const enabledCount = computed(() => countEnabledRowDisplayFields(props.rowDisplay))

const triggerLabel = computed(() => {
  return enabledCount.value > 0
    ? t('rowDisplay.triggerLabelCount', { count: enabledCount.value })
    : t('rowDisplay.triggerLabel')
})

function getMenuItems(): HTMLButtonElement[] {
  const menu = menuRef.value
  if (!menu)
    return []
  return Array.from(menu.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR))
}

function focusItemAt(index: number): void {
  const items = getMenuItems()
  if (items.length === 0)
    return
  const clamped = ((index % items.length) + items.length) % items.length
  items[clamped]?.focus()
}

function setOpen(next: boolean, restoreFocus = false): void {
  if (open.value === next)
    return
  open.value = next
  emit('openChange', next)
  if (!next && restoreFocus)
    triggerRef.value?.focus()
}

function toggleMenu(): void {
  setOpen(!open.value)
}

function openAndFocus(edge: 'first' | 'last'): void {
  setOpen(true)
  void nextTick(() => {
    const items = getMenuItems()
    if (items.length === 0)
      return
    const targetIndex = edge === 'first'
      ? 0
      : items.length - 1
    items[targetIndex]?.focus()
  })
}

function toggleField(key: RowDisplayField): void {
  emit('update', {
    ...props.rowDisplay,
    [key]: !props.rowDisplay[key],
  })
}

function resetAll(): void {
  emit('update', { ...DEFAULT_ROW_DISPLAY_SETTINGS })
  void nextTick(() => {
    focusItemAt(0)
  })
}

function onTriggerKeyDown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    openAndFocus('first')
  }
  else if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    openAndFocus('last')
  }
}

function onMenuKeyDown(event: KeyboardEvent): void {
  const items = getMenuItems()
  const active = document.activeElement instanceof HTMLButtonElement
    ? items.indexOf(document.activeElement)
    : -1

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    focusItemAt(active === -1
      ? 0
      : active + 1)
  }
  else if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    focusItemAt(active === -1
      ? items.length - 1
      : active - 1)
  }
  else if (event.key === 'Home') {
    event.preventDefault()
    event.stopPropagation()
    focusItemAt(0)
  }
  else if (event.key === 'End') {
    event.preventDefault()
    event.stopPropagation()
    focusItemAt(items.length - 1)
  }
  else if (event.key === 'Tab') {
    setOpen(false)
  }
  else if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation()
  }
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target
  if (target instanceof Node && rootRef.value?.contains(target))
    return
  setOpen(false)
}

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape')
    return
  event.preventDefault()
  event.stopPropagation()
  setOpen(false, true)
}

function onWindowBlur(): void {
  setOpen(false)
}

function detachGlobalListeners(): void {
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onDocumentKeyDown, true)
  window.removeEventListener('blur', onWindowBlur)
}

watch(open, (isOpen) => {
  if (isOpen) {
    document.addEventListener('pointerdown', onDocumentPointerDown, true)
    document.addEventListener('keydown', onDocumentKeyDown, true)
    window.addEventListener('blur', onWindowBlur)
  }
  else {
    detachGlobalListeners()
  }
})

onBeforeUnmount(() => {
  detachGlobalListeners()
})
</script>

<template>
  <div ref="rootRef" class="shrink-0 relative">
    <button
      ref="triggerRef"
      type="button"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-controls="MENU_ID"
      :aria-label="triggerLabel"
      :title="triggerLabel"
      class="icon-btn"
      :class="open ? 'bg-neutral-200/70 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100' : ''"
      @click="toggleMenu"
      @keydown="onTriggerKeyDown"
    >
      <span class="i-lucide-eye text-xs" aria-hidden="true" />
    </button>

    <div
      v-if="open"
      :id="MENU_ID"
      ref="menuRef"
      role="menu"
      :aria-label="t('rowDisplay.triggerLabel')"
      class="mt-1.5 border border-neutral-200/90 rounded-xl bg-white max-w-[calc(100cqi-3rem)] w-[276px] ring-1 ring-black/5 shadow-black/10 shadow-xl right-0 top-full absolute z-30 overflow-hidden dark:border-neutral-700/70 dark:bg-neutral-900 dark:ring-white/6 dark:shadow-black/45"
      @keydown="onMenuKeyDown"
    >
      <div class="px-3 py-2 border-b border-neutral-200/80 bg-neutral-50/70 flex gap-2 items-center justify-between dark:border-neutral-700/70 dark:bg-neutral-950/60">
        <span class="text-[11px] text-neutral-700 tracking-tight font-semibold dark:text-neutral-200">
          {{ t('rowDisplay.title') }}
        </span>
        <button
          v-if="enabledCount > 0"
          type="button"
          role="menuitem"
          class="text-[10.5px] text-neutral-500 font-medium px-1.5 py-0.5 border-0 rounded-md bg-transparent inline-flex gap-1 cursor-pointer transition-colors items-center dark:text-neutral-400 hover:text-neutral-900 focus-visible:outline-none focus-visible:bg-neutral-200/70 hover:bg-neutral-200/70 focus-visible:ring-1 focus-visible:ring-neutral-400/50 dark:hover:text-neutral-100 dark:focus-visible:bg-neutral-800 dark:hover:bg-neutral-800"
          @click="resetAll"
        >
          <span class="i-lucide-rotate-ccw text-[10px]" aria-hidden="true" />
          {{ t('rowDisplay.reset') }}
        </button>
      </div>

      <div class="p-1.5 max-h-[min(390px,calc(100vh-110px))] overflow-y-auto space-y-0.5">
        <button
          v-for="option in displayOptions"
          :key="option.key"
          type="button"
          role="menuitemcheckbox"
          :aria-checked="rowDisplay[option.key]"
          class="px-2 py-1.5 text-left border-0 rounded-lg bg-transparent flex gap-2.5 w-full cursor-pointer transition-colors items-center focus-visible:outline-none focus-visible:bg-neutral-100 hover:bg-neutral-100/90 focus-visible:ring-1 focus-visible:ring-neutral-300/80 focus-visible:ring-inset dark:focus-visible:bg-neutral-800/75 dark:hover:bg-neutral-800/70 dark:focus-visible:ring-neutral-600/70"
          @click="toggleField(option.key)"
        >
          <span
            class="text-[13px] shrink-0 transition-colors"
            :class="[
              option.icon,
              rowDisplay[option.key]
                ? 'text-sky-600 dark:text-sky-400'
                : 'text-neutral-400 dark:text-neutral-500',
            ]"
            aria-hidden="true"
          />

          <span class="flex-1 min-w-0">
            <span class="text-[12px] text-neutral-800 leading-snug font-medium block truncate dark:text-neutral-100">
              {{ option.label }}
            </span>
            <span class="text-[10.5px] text-neutral-500 leading-snug block truncate dark:text-neutral-400">
              {{ option.description }}
            </span>
          </span>

          <ToggleSwitch
            :model-value="rowDisplay[option.key]"
            size="sm"
            decorative
          />
        </button>
      </div>
    </div>
  </div>
</template>
