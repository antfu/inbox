<script setup lang="ts">
import type { NotificationItem, PinMetaPatch, PinPriority } from '../../shared/types'
import { computed, onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import { getPinPriorityLabel, normalizePinNote, normalizePinPriority, PIN_PRIORITY_OPTIONS } from '../../shared/pin'
import { useI18n } from '../composables/useI18n'

interface Props {
  item: NotificationItem
}

interface Emits {
  (e: 'updatePinMeta', id: string, patch: PinMetaPatch): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const { locale, t } = useI18n()

const SAVE_DEBOUNCE_MS = 350

const PRIORITY_ACTIVE_CLASSES: Record<PinPriority, string> = {
  high: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  medium: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  low: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  none: 'bg-neutral-200/80 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200',
}

const noteInput = useTemplateRef<HTMLInputElement>('noteInput')
const noteDraft = shallowRef(props.item.pinNote ?? '')
const currentPriority = computed<PinPriority>(() => normalizePinPriority(props.item.pinPriority))

let activeItemId = props.item.id
let lastSavedNote = props.item.pinNote ?? ''
let saveTimer: ReturnType<typeof setTimeout> | null = null

function clearSaveTimer(): void {
  if (saveTimer !== null) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
}

function flushNote(targetId = activeItemId): void {
  clearSaveTimer()
  if (targetId === props.item.id && !props.item.pinned)
    return
  const normalized = normalizePinNote(noteDraft.value)
  if (normalized === lastSavedNote)
    return
  lastSavedNote = normalized
  emit('updatePinMeta', targetId, { note: normalized })
}

function onNoteInput(event: Event): void {
  const value = (event.target as HTMLInputElement).value
  noteDraft.value = value
  clearSaveTimer()
  const targetId = activeItemId
  saveTimer = setTimeout(() => {
    saveTimer = null
    flushNote(targetId)
  }, SAVE_DEBOUNCE_MS)
}

function onNoteEnter(): void {
  flushNote()
  noteInput.value?.blur()
}

function onNoteEscape(): void {
  flushNote()
  noteInput.value?.blur()
}

function clearNote(): void {
  noteDraft.value = ''
  flushNote()
  noteInput.value?.focus()
}

function selectPriority(priority: PinPriority): void {
  if (priority === currentPriority.value)
    return
  emit('updatePinMeta', props.item.id, { priority })
}

function focusNote(): void {
  const el = noteInput.value
  if (!el)
    return
  el.focus()
  const len = el.value.length
  el.setSelectionRange(len, len)
}

watch(
  () => props.item.id,
  (nextId, prevId) => {
    if (prevId && prevId !== nextId)
      flushNote(prevId)
    activeItemId = nextId
    lastSavedNote = props.item.pinNote ?? ''
    noteDraft.value = lastSavedNote
  },
)

watch(
  () => props.item.pinNote,
  (nextNote) => {
    const incoming = nextNote ?? ''
    if (incoming === lastSavedNote)
      return
    lastSavedNote = incoming
    if (document.activeElement !== noteInput.value)
      noteDraft.value = incoming
  },
)

onBeforeUnmount(() => {
  flushNote(activeItemId)
})

defineExpose({ focusNote })
</script>

<template>
  <div class="px-3 py-1.5 border-b panel-border bg-amber-50/45 flex shrink-0 flex-wrap gap-2 items-center dark:bg-amber-950/15">
    <div
      role="group"
      :aria-label="t('pin.ariaPriority')"
      class="flex shrink-0 gap-1 items-center"
    >
      <span class="i-lucide-pin text-xs text-amber-600 mr-0.5 dark:text-amber-400" aria-hidden="true" />
      <button
        v-for="option in PIN_PRIORITY_OPTIONS"
        :key="option.id"
        type="button"
        class="text-[11px] leading-tight font-medium px-1.75 py-0.5 border-0 rounded cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/70"
        :class="currentPriority === option.id
          ? PRIORITY_ACTIVE_CLASSES[option.id]
          : 'bg-transparent text-neutral-500 hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800/70 dark:hover:text-neutral-200'"
        :aria-pressed="currentPriority === option.id"
        @click="selectPriority(option.id)"
      >
        {{ getPinPriorityLabel(option.id, locale) }}
      </button>
    </div>

    <div class="flex flex-1 min-w-44 items-center relative">
      <span class="i-lucide-sticky-note text-xs text-neutral-400 pointer-events-none left-2 absolute dark:text-neutral-500" aria-hidden="true" />
      <input
        ref="noteInput"
        :value="noteDraft"
        type="text"
        :aria-label="t('pin.ariaPrivateNote')"
        :placeholder="t('pin.notePlaceholder')"
        class="text-xs text-neutral-800 py-0.75 pl-6.5 pr-6 outline-none border panel-border rounded bg-white/90 w-full dark:text-neutral-100 placeholder:text-neutral-400 focus:border-sky-500 dark:bg-neutral-900/90 focus-visible:ring-2 focus-visible:ring-sky-500/70 dark:placeholder:text-neutral-500"
        @input="onNoteInput"
        @blur="flushNote()"
        @keydown.enter.prevent="onNoteEnter"
        @keydown.escape.stop.prevent="onNoteEscape"
      >
      <button
        v-if="noteDraft"
        type="button"
        class="icon-btn right-1 absolute p-0.5!"
        :aria-label="t('pin.clearNote')"
        :title="t('pin.clearNote')"
        @mousedown.prevent
        @click="clearNote"
      >
        <span class="i-lucide-x text-xs" aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
