// @unocss-include
import type { NotificationCategory, ResolvedLocale } from '../../shared/types'
import { createTranslator } from '../../shared/i18n'

export interface NotificationCategoryMeta {
  id: NotificationCategory
  icon: string
  iconClass: string
  groupHoverIconClass: string
}

export interface RepoBadgeColumn {
  id: NotificationCategory
  maxCount: number
}

export const NOTIFICATION_CATEGORIES: readonly NotificationCategoryMeta[] = [
  {
    id: 'prs',
    icon: 'i-octicon-git-pull-request-16',
    iconClass: 'text-emerald-600 dark:text-emerald-400',
    groupHoverIconClass: 'group-hover:text-emerald-600 dark:group-hover:text-emerald-400',
  },
  {
    id: 'issues',
    icon: 'i-octicon-issue-opened-16',
    iconClass: 'text-sky-600 dark:text-sky-400',
    groupHoverIconClass: 'group-hover:text-sky-600 dark:group-hover:text-sky-400',
  },
  {
    id: 'security',
    icon: 'i-octicon-shield-16',
    iconClass: 'text-rose-600 dark:text-rose-400',
    groupHoverIconClass: 'group-hover:text-rose-600 dark:group-hover:text-rose-400',
  },
  {
    id: 'others',
    icon: 'i-octicon-bell-16',
    iconClass: 'text-neutral-700 dark:text-neutral-200',
    groupHoverIconClass: 'group-hover:text-neutral-700 dark:group-hover:text-neutral-200',
  },
]

export function getCategoryLabel(id: NotificationCategory, locale: ResolvedLocale = 'en'): string {
  const t = createTranslator(locale)
  return t(`category.${id}.label`)
}

export function getCategoryTitle(id: NotificationCategory, locale: ResolvedLocale = 'en'): string {
  const t = createTranslator(locale)
  return t(`category.${id}.title`)
}

export function formatCategoryCount(id: NotificationCategory, count: number, locale: ResolvedLocale = 'en'): string {
  const t = createTranslator(locale)
  return count === 1
    ? t(`category.${id}.countOne`, { count })
    : t(`category.${id}.countOther`, { count })
}

export const BADGE_CATEGORIES: readonly NotificationCategoryMeta[] = [...NOTIFICATION_CATEGORIES].reverse()

export const NOTIFICATION_CATEGORIES_BY_ID: ReadonlyMap<NotificationCategory, NotificationCategoryMeta> = new Map(
  NOTIFICATION_CATEGORIES.map(category => [category.id, category]),
)
