interface FilterButtonDescriptor {
  label: string
  count: number
}

const COMPACT_BASE_WIDTH = 22
const COMPACT_GAP = 2
const LABELED_BASE_WIDTH = 30
const LABELED_GAP = 4
const LABEL_CHAR_WIDTH = 6
const WIDE_CHAR_WIDTH = 11.5
const COUNT_DIGIT_WIDTH = 6.2
const LABEL_FIT_MARGIN = 12
const FILTER_LABEL_BREAKPOINT = 480

export const TRAY_HORIZONTAL_INSET = 38
export const TRAY_ITEM_GAP = 2

function isWideGlyph(codePoint: number): boolean {
  return (codePoint >= 0x2E80 && codePoint <= 0x303F)
    || (codePoint >= 0x3040 && codePoint <= 0xA4CF)
    || (codePoint >= 0xAC00 && codePoint <= 0xD7AF)
    || (codePoint >= 0xF900 && codePoint <= 0xFAFF)
    || (codePoint >= 0xFE10 && codePoint <= 0xFE6F)
    || (codePoint >= 0xFF00 && codePoint <= 0xFF60)
    || (codePoint >= 0xFFE0 && codePoint <= 0xFFE6)
    || (codePoint >= 0x20000 && codePoint <= 0x2FA1F)
}

function measureLabelWidth(label: string): number {
  let width = 0
  for (const ch of label) {
    const codePoint = ch.codePointAt(0) ?? 0
    width += isWideGlyph(codePoint)
      ? WIDE_CHAR_WIDTH
      : LABEL_CHAR_WIDTH
  }
  return width
}

function distributeEvenly(itemCount: number, rowCount: number): number[] {
  const base = Math.floor(itemCount / rowCount)
  const remainder = itemCount % rowCount
  const counts: number[] = []
  for (let i = 0; i < rowCount; i++) {
    counts.push(i < remainder
      ? base + 1
      : base)
  }
  return counts
}

function rowsFit(
  itemWidths: readonly number[],
  rowCounts: readonly number[],
  containerWidth: number,
  gap: number,
): boolean {
  let offset = 0
  for (let r = 0; r < rowCounts.length; r++) {
    const count = rowCounts[r]
    let rowWidth = count > 1
      ? (count - 1) * gap
      : 0
    for (let i = 0; i < count; i++)
      rowWidth += itemWidths[offset + i]
    if (rowWidth > containerWidth)
      return false
    offset += count
  }
  return true
}

export function estimateFilterButtonWidth(label: string, count: number, showLabel: boolean): number {
  const digits = count > 0
    ? String(Math.floor(count)).length
    : 0
  if (!showLabel) {
    return digits > 0
      ? Math.ceil(COMPACT_BASE_WIDTH + COMPACT_GAP + digits * COUNT_DIGIT_WIDTH)
      : COMPACT_BASE_WIDTH
  }

  const labelWidth = measureLabelWidth(label)
  const countWidth = digits > 0
    ? LABELED_GAP + digits * COUNT_DIGIT_WIDTH
    : 0
  return Math.ceil(LABELED_BASE_WIDTH + labelWidth + countWidth)
}

export function shouldShowFilterLabels(
  items: readonly FilterButtonDescriptor[],
  containerWidth: number,
  gap = TRAY_ITEM_GAP,
): boolean {
  if (items.length === 0 || containerWidth <= 0)
    return false
  if (containerWidth >= FILTER_LABEL_BREAKPOINT - TRAY_HORIZONTAL_INSET)
    return true

  let totalWidth = items.length > 1
    ? (items.length - 1) * gap
    : 0
  for (const item of items)
    totalWidth += estimateFilterButtonWidth(item.label, item.count, true)

  return totalWidth + LABEL_FIT_MARGIN <= containerWidth
}

export function computeBalancedRowCounts(
  itemWidths: readonly number[],
  containerWidth: number,
  gap = TRAY_ITEM_GAP,
): number[] {
  const count = itemWidths.length
  if (count === 0)
    return []
  if (containerWidth <= 0 || count === 1)
    return [count]

  for (let rowCount = 1; rowCount <= count; rowCount++) {
    const candidate = distributeEvenly(count, rowCount)
    if (rowsFit(itemWidths, candidate, containerWidth, gap))
      return candidate
  }

  return Array.from<number>({ length: count }).fill(1)
}

export function splitIntoBalancedRows<T>(
  items: readonly T[],
  itemWidths: readonly number[],
  containerWidth: number,
  gap = TRAY_ITEM_GAP,
): T[][] {
  const rowCounts = computeBalancedRowCounts(itemWidths, containerWidth, gap)
  const rows: T[][] = []
  let offset = 0
  for (let i = 0; i < rowCounts.length; i++) {
    const count = rowCounts[i]
    rows.push(items.slice(offset, offset + count))
    offset += count
  }
  return rows
}
