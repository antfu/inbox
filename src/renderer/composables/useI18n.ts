// @env browser
import type { Translator } from '../../shared/i18n'
import type { ResolvedLocale } from '../../shared/types'
import { readonly, shallowRef } from 'vue'
import { translate } from '../../shared/i18n'

const currentLocale = shallowRef<ResolvedLocale>('en')

export function setRendererLocale(locale: ResolvedLocale): void {
  currentLocale.value = locale
  if (typeof document !== 'undefined' && document.documentElement)
    document.documentElement.lang = locale
}

export function useI18n() {
  const t: Translator = (key, params) => translate(currentLocale.value, key, params)
  return {
    locale: readonly(currentLocale),
    t,
  }
}
