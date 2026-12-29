import { describe, expect, it } from 'vitest'
import {
  createTranslator,
  normalizeAppLanguage,
  resolveAppLocale,
  resolveSystemLocale,
  translate,
} from './index'

describe('normalizeAppLanguage', () => {
  it('accepts supported language values and falls back to system', () => {
    expect(normalizeAppLanguage('system')).toBe('system')
    expect(normalizeAppLanguage('en')).toBe('en')
    expect(normalizeAppLanguage('zh-CN')).toBe('zh-CN')
    expect(normalizeAppLanguage('zh-TW')).toBe('zh-TW')
    expect(normalizeAppLanguage('fr')).toBe('system')
    expect(normalizeAppLanguage(undefined)).toBe('system')
    expect(normalizeAppLanguage(null)).toBe('system')
  })
})

describe('resolveSystemLocale', () => {
  it('maps Traditional Chinese BCP-47 tags to zh-TW', () => {
    expect(resolveSystemLocale('zh-TW')).toBe('zh-TW')
    expect(resolveSystemLocale('zh_TW')).toBe('zh-TW')
    expect(resolveSystemLocale('zh-Hant')).toBe('zh-TW')
    expect(resolveSystemLocale('zh-Hant-TW')).toBe('zh-TW')
    expect(resolveSystemLocale('zh-HK')).toBe('zh-TW')
    expect(resolveSystemLocale('zh-MO')).toBe('zh-TW')
  })

  it('maps Simplified and bare Chinese BCP-47 tags to zh-CN', () => {
    expect(resolveSystemLocale('zh-CN')).toBe('zh-CN')
    expect(resolveSystemLocale('zh_CN')).toBe('zh-CN')
    expect(resolveSystemLocale('zh-Hans')).toBe('zh-CN')
    expect(resolveSystemLocale('zh-Hans-CN')).toBe('zh-CN')
    expect(resolveSystemLocale('zh-SG')).toBe('zh-CN')
    expect(resolveSystemLocale('zh')).toBe('zh-CN')
  })

  it('respects preferred language ordering and falls back to English', () => {
    expect(resolveSystemLocale(['en-US', 'zh-Hans-CN'])).toBe('en')
    expect(resolveSystemLocale(['ja-JP', 'zh-Hant-HK'])).toBe('zh-TW')
    expect(resolveSystemLocale(['fr-FR', 'de-DE'])).toBe('en')
    expect(resolveSystemLocale([])).toBe('en')
    expect(resolveSystemLocale(null)).toBe('en')
  })
})

describe('resolveAppLocale', () => {
  it('returns explicit language overrides and resolves system language when set to system', () => {
    expect(resolveAppLocale('en', ['zh-CN'])).toBe('en')
    expect(resolveAppLocale('zh-CN', ['en-US'])).toBe('zh-CN')
    expect(resolveAppLocale('zh-TW', ['en-US'])).toBe('zh-TW')
    expect(resolveAppLocale('system', ['zh-Hans-CN'])).toBe('zh-CN')
    expect(resolveAppLocale('system', ['zh-Hant-TW'])).toBe('zh-TW')
    expect(resolveAppLocale('system', ['es-ES'])).toBe('en')
  })
})

describe('translate & createTranslator', () => {
  it('translates keys and interpolates parameters across locales', () => {
    expect(translate('en', 'menu.markAllAsDone', { count: 5 })).toBe('Mark All as Done (5)')
    expect(translate('zh-CN', 'menu.markAllAsDone', { count: 5 })).toBe('全部标记为已完成 (5)')
    expect(translate('zh-TW', 'menu.markAllAsDone', { count: 5 })).toBe('全部標記為已完成 (5)')

    const t = createTranslator('zh-CN')
    expect(t('language.system')).toBe('跟随系统')
    expect(t('row.diffStatsTitle', { additions: 12, deletions: 3 })).toBe('+12 行新增，-3 行删除')
  })

  it('does not re-interpolate placeholder-like text inside param values', () => {
    expect(translate('en', 'row.authorTitle', { login: '{unknown}' })).toBe('Author: {unknown}')
  })
})
