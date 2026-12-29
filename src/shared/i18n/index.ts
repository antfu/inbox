import type { AppLanguage, ResolvedLocale } from '../types'
import en from '../locales/en.json'
import zhCN from '../locales/zh-CN.json'
import zhTW from '../locales/zh-TW.json'

type NestedKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : NestedKeys<T[K], `${Prefix}${K}.`>
}[keyof T & string]

export type MessageKey = NestedKeys<typeof en>
export type TranslationParams = Record<string, string | number>
export type Translator = (key: MessageKey, params?: TranslationParams) => string

export const APP_LANGUAGE_OPTIONS: readonly AppLanguage[] = [
  'system',
  'en',
  'zh-CN',
  'zh-TW',
] as const

const TRADITIONAL_CHINESE_SUBTAGS = new Set(['hant', 'tw', 'hk', 'mo'])
const PLACEHOLDER_RE = /\{(\w+)\}/g

interface MessageTree {
  [key: string]: string | MessageTree
}

function flattenMessages(tree: MessageTree, prefix = '', target: Record<string, string> = {}): Record<string, string> {
  for (const [key, value] of Object.entries(tree)) {
    const fullKey = prefix
      ? `${prefix}.${key}`
      : key
    if (typeof value === 'string')
      target[fullKey] = value
    else
      flattenMessages(value, fullKey, target)
  }
  return target
}

const MESSAGES: Record<ResolvedLocale, Record<string, string>> = {
  'en': flattenMessages(en as MessageTree),
  'zh-CN': flattenMessages(zhCN as MessageTree),
  'zh-TW': flattenMessages(zhTW as MessageTree),
}

export function normalizeAppLanguage(value: unknown): AppLanguage {
  if (value === 'system' || value === 'en' || value === 'zh-CN' || value === 'zh-TW')
    return value
  return 'system'
}

function matchLocaleTag(rawTag: string): ResolvedLocale | null {
  const normalized = rawTag.trim().toLowerCase().replace(/_/g, '-')
  if (!normalized)
    return null

  const subtags = normalized.split('-').filter(Boolean)
  const language = subtags[0]

  if (language === 'en')
    return 'en'

  if (language === 'zh') {
    for (let i = 1; i < subtags.length; i++) {
      if (TRADITIONAL_CHINESE_SUBTAGS.has(subtags[i]))
        return 'zh-TW'
    }
    return 'zh-CN'
  }

  return null
}

export function resolveSystemLocale(locales: readonly string[] | string | null | undefined): ResolvedLocale {
  const candidates = typeof locales === 'string'
    ? [locales]
    : Array.isArray(locales)
      ? locales
      : []

  for (const candidate of candidates) {
    if (typeof candidate !== 'string')
      continue
    const matched = matchLocaleTag(candidate)
    if (matched)
      return matched
  }

  return 'en'
}

export function resolveAppLocale(
  language: AppLanguage,
  systemLocales?: readonly string[] | string | null,
): ResolvedLocale {
  if (language !== 'system')
    return language
  return resolveSystemLocale(systemLocales)
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params)
    return template
  return template.replace(PLACEHOLDER_RE, (match, name: string) => {
    const value = params[name]
    return value !== undefined
      ? String(value)
      : match
  })
}

export function translate(
  locale: ResolvedLocale,
  key: MessageKey,
  params?: TranslationParams,
): string {
  const template = MESSAGES[locale][key] || MESSAGES.en[key] || key
  return interpolate(template, params)
}

export function createTranslator(locale: ResolvedLocale): Translator {
  return (key, params) => translate(locale, key, params)
}
