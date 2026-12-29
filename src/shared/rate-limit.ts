import type { ResolvedLocale } from './types'
import { createTranslator } from './i18n'

const RATE_LIMIT_TEXT_RE = /rate limit/i
const STRUCTURED_RESET_RE = /\bt\s*=\s*(\d+(?:\.\d+)?)/i
const SECOND_MS = 1000
const MINUTE_SECONDS = 60
const FIVE_MINUTES_SECONDS = 300
const EPOCH_SECONDS_THRESHOLD = 1e9
const EPOCH_MS_THRESHOLD = 1e12

type HeaderSource = Headers | Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function coerceHeaderValue(value: unknown): string | undefined {
  if (typeof value === 'string')
    return value
  if (typeof value === 'number' && Number.isFinite(value))
    return String(value)
  if (Array.isArray(value) && typeof value[0] === 'string')
    return value[0]
  return undefined
}

function readHeader(headers: HeaderSource, name: string): string | undefined {
  if (typeof Headers !== 'undefined' && headers instanceof Headers)
    return headers.get(name) ?? undefined

  if (typeof (headers as { get?: unknown }).get === 'function')
    return coerceHeaderValue((headers as { get: (key: string) => unknown }).get(name))

  const target = name.toLowerCase()
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === target)
  return entry
    ? coerceHeaderValue(entry[1])
    : undefined
}

function parseNumericTimestamp(value: number, nowMs: number, treatSmallAsRelative: boolean): number | undefined {
  if (!Number.isFinite(value) || value < 0)
    return undefined
  if (value >= EPOCH_MS_THRESHOLD)
    return Math.round(value)
  if (value >= EPOCH_SECONDS_THRESHOLD)
    return Math.round(value * SECOND_MS)
  if (treatSmallAsRelative)
    return Math.round(nowMs + value * SECOND_MS)
  return undefined
}

function parseRetryAfterValue(value: unknown, nowMs: number): number | undefined {
  if (typeof value === 'number')
    return parseNumericTimestamp(value, nowMs, true)
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  if (!trimmed)
    return undefined
  const numeric = Number(trimmed)
  if (Number.isFinite(numeric))
    return parseNumericTimestamp(numeric, nowMs, true)
  const parsedDate = Date.parse(trimmed)
  return Number.isNaN(parsedDate)
    ? undefined
    : parsedDate
}

function parseResetValue(value: unknown, nowMs: number): number | undefined {
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isFinite(time)
      ? time
      : undefined
  }
  if (typeof value === 'number')
    return parseNumericTimestamp(value, nowMs, true)
  if (typeof value !== 'string')
    return undefined

  const leading = value.split(/[,;]/, 1)[0]?.trim()
  if (!leading)
    return undefined
  const numeric = Number(leading)
  if (Number.isFinite(numeric))
    return parseNumericTimestamp(numeric, nowMs, true)
  const parsedDate = Date.parse(value.trim())
  return Number.isNaN(parsedDate)
    ? undefined
    : parsedDate
}

export function isRateLimitError(error: unknown): boolean {
  if (typeof error === 'string')
    return RATE_LIMIT_TEXT_RE.test(error)
  if (!isRecord(error))
    return false
  if (error.name === 'RateLimitedError' || error.status === 429)
    return true
  return typeof error.message === 'string' && RATE_LIMIT_TEXT_RE.test(error.message)
}

export function parseRateLimitResetHeader(headers: HeaderSource, nowMs = Date.now()): number | undefined {
  const retryAfter = readHeader(headers, 'retry-after')
  const retryAfterMs = parseRetryAfterValue(retryAfter, nowMs)
  if (retryAfterMs !== undefined)
    return retryAfterMs

  const resetHeader = readHeader(headers, 'x-ratelimit-reset') ?? readHeader(headers, 'ratelimit-reset')
  const resetMs = parseResetValue(resetHeader, nowMs)
  if (resetMs !== undefined)
    return resetMs

  const structured = readHeader(headers, 'ratelimit')
  if (structured) {
    const match = STRUCTURED_RESET_RE.exec(structured)
    if (match?.[1]) {
      const seconds = Number(match[1])
      if (Number.isFinite(seconds) && seconds >= 0)
        return Math.round(nowMs + seconds * SECOND_MS)
    }
  }

  return undefined
}

function extractDirectResetAt(record: Record<string, unknown>, nowMs: number): number | undefined {
  const resetAt = parseResetValue(record.resetAt, nowMs)
  if (resetAt !== undefined)
    return resetAt

  if (typeof record.retryAfterMs === 'number' && Number.isFinite(record.retryAfterMs) && record.retryAfterMs >= 0)
    return Math.round(nowMs + record.retryAfterMs)

  const retryAfter = parseRetryAfterValue(record.retryAfter, nowMs)
  if (retryAfter !== undefined)
    return retryAfter

  if (isRecord(record.headers)) {
    const fromHeaders = parseRateLimitResetHeader(record.headers, nowMs)
    if (fromHeaders !== undefined)
      return fromHeaders
  }

  if (isRecord(record.response) && isRecord(record.response.headers)) {
    const fromResponse = parseRateLimitResetHeader(record.response.headers, nowMs)
    if (fromResponse !== undefined)
      return fromResponse
  }

  return undefined
}

export function extractRateLimitResetAt(error: unknown, nowMs = Date.now()): number | undefined {
  if (!isRecord(error))
    return undefined

  const direct = extractDirectResetAt(error, nowMs)
  if (direct !== undefined)
    return direct

  if (isRecord(error.cause) && error.cause !== error)
    return extractDirectResetAt(error.cause, nowMs)

  return undefined
}

export function formatResetCountdown(resetAtMs: number, nowMs = Date.now(), locale: ResolvedLocale = 'en'): string {
  if (!Number.isFinite(resetAtMs) || !Number.isFinite(nowMs))
    return ''

  const t = createTranslator(locale)
  const diffMs = resetAtMs - nowMs
  if (diffMs <= 0)
    return t('rateLimit.countdownNow')

  const totalSeconds = Math.ceil(diffMs / SECOND_MS)
  if (totalSeconds < MINUTE_SECONDS)
    return t('rateLimit.seconds', { seconds: totalSeconds })

  if (totalSeconds < FIVE_MINUTES_SECONDS) {
    const minutes = Math.floor(totalSeconds / MINUTE_SECONDS)
    const seconds = totalSeconds % MINUTE_SECONDS
    return seconds > 0
      ? t('rateLimit.minutesSeconds', {
          minutes,
          seconds: String(seconds).padStart(2, '0'),
        })
      : t('rateLimit.minutes', { minutes })
  }

  const totalMinutes = Math.ceil(totalSeconds / MINUTE_SECONDS)
  if (totalMinutes < MINUTE_SECONDS)
    return t('rateLimit.minutes', { minutes: totalMinutes })

  const hours = Math.floor(totalMinutes / MINUTE_SECONDS)
  const minutes = totalMinutes % MINUTE_SECONDS
  return minutes > 0
    ? t('rateLimit.hoursMinutes', {
        hours,
        minutes: String(minutes).padStart(2, '0'),
      })
    : t('rateLimit.hours', { hours })
}

export function formatRateLimitResetLabel(resetAtMs: number, nowMs = Date.now(), locale: ResolvedLocale = 'en'): string {
  if (!Number.isFinite(resetAtMs) || !Number.isFinite(nowMs))
    return ''

  const t = createTranslator(locale)
  if (resetAtMs - nowMs <= 0)
    return t('rateLimit.resetsShortly')

  const countdown = formatResetCountdown(resetAtMs, nowMs, locale)
  if (!countdown)
    return ''
  return t('rateLimit.resetIn', { countdown })
}
