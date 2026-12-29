import type { NotificationItem, PinMeta, PinPriority, ResolvedLocale } from './types'
import { createTranslator } from './i18n'

export const PIN_PRIORITY_OPTIONS: ReadonlyArray<{ id: PinPriority, label: string }> = [
  { id: 'high', label: 'High' },
  { id: 'medium', label: 'Medium' },
  { id: 'low', label: 'Low' },
  { id: 'none', label: 'None' },
]

export function getPinPriorityLabel(priority: PinPriority, locale: ResolvedLocale = 'en'): string {
  const t = createTranslator(locale)
  return t(`pin.priority.${priority}`)
}

const PIN_PRIORITY_RANK: Record<PinPriority, number> = {
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
}

const MAX_PIN_NOTE_LENGTH = 2000

export function normalizePinPriority(value: unknown): PinPriority {
  if (value === 'high' || value === 'medium' || value === 'low' || value === 'none')
    return value
  return 'none'
}

export function normalizePinNote(value: unknown): string {
  if (typeof value !== 'string')
    return ''
  const normalized = value.replace(/\r\n?/g, '\n').trim()
  return normalized.length > MAX_PIN_NOTE_LENGTH
    ? normalized.slice(0, MAX_PIN_NOTE_LENGTH)
    : normalized
}

export function getPinPriorityRank(priority: PinPriority | undefined): number {
  return priority
    ? (PIN_PRIORITY_RANK[priority] ?? 0)
    : 0
}

export function applyPinMeta(
  item: NotificationItem,
  meta: PinMeta | undefined,
): NotificationItem {
  if (!meta) {
    if (!item.pinned && item.pinPriority === undefined && item.pinNote === undefined)
      return item
    const next: NotificationItem = { ...item, pinned: false }
    delete next.pinPriority
    delete next.pinNote
    return next
  }

  const nextPriority = meta.priority !== 'none'
    ? meta.priority
    : undefined
  const nextNote = meta.note || undefined

  if (item.pinned && item.pinPriority === nextPriority && item.pinNote === nextNote)
    return item

  const next: NotificationItem = { ...item, pinned: true }
  if (nextPriority)
    next.pinPriority = nextPriority
  else
    delete next.pinPriority
  if (nextNote)
    next.pinNote = nextNote
  else
    delete next.pinNote
  return next
}
