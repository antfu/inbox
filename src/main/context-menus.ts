// @env node
import type { MenuItemConstructorOptions } from 'electron'
import type { NotificationContextMenuPayload, PinPriority, RepoContextMenuPayload, ResolvedLocale } from '../shared/types'
import { splitRepoFullName } from '../shared/filter'
import { createTranslator } from '../shared/i18n'
import { getPinPriorityLabel, normalizePinPriority, PIN_PRIORITY_OPTIONS } from '../shared/pin'

export interface ItemContextMenuActions {
  markDone: (id: string) => void
  togglePin: (id: string) => void
  setPinPriority?: (id: string, priority: PinPriority) => void
  editPinNote?: (id: string) => void
  unsubscribe: (id: string) => void
  openExternal: (url: string) => void
  copyUrl: (url: string) => void
  inspectElement?: (x: number, y: number) => void
}

export interface RepoContextMenuActions {
  openRepository: (repoFullName: string) => void
  openExternal: (url: string) => void
  copyUrl: (url: string) => void
  markAllDone: (repoFullName: string) => void
  unsubscribeRepo: (repoFullName: string) => void
  inspectElement?: (x: number, y: number) => void
}

function isHttpUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://')
}

export function resolveRepoWebUrl(repoFullName: string): string | null {
  const parts = splitRepoFullName(repoFullName.trim())
  if (!parts || parts.name.includes('/'))
    return null
  return `https://github.com/${encodeURIComponent(parts.owner)}/${encodeURIComponent(parts.name)}`
}

export function createItemContextMenuTemplate(
  input: NotificationContextMenuPayload,
  actions: ItemContextMenuActions,
  locale: ResolvedLocale = 'en',
): MenuItemConstructorOptions[] {
  const t = createTranslator(locale)
  const hasValidUrl = isHttpUrl(input.url)
  const items: MenuItemConstructorOptions[] = [
    {
      label: t('menu.markAsDone'),
      click: () => actions.markDone(input.id),
    },
    {
      label: input.pinned
        ? t('menu.unpin')
        : t('menu.pin'),
      click: () => actions.togglePin(input.id),
    },
  ]

  if (input.pinned && actions.setPinPriority) {
    const currentPriority = normalizePinPriority(input.pinPriority)
    const setPinPriority = actions.setPinPriority
    items.push({
      label: t('menu.setPriority'),
      submenu: PIN_PRIORITY_OPTIONS.map(option => ({
        label: getPinPriorityLabel(option.id, locale),
        type: 'radio' as const,
        checked: currentPriority === option.id,
        click: () => setPinPriority(input.id, option.id),
      })),
    })
  }

  if (input.pinned && actions.editPinNote) {
    const editPinNote = actions.editPinNote
    items.push({
      label: input.pinNote
        ? t('menu.editNote')
        : t('menu.addNote'),
      click: () => editPinNote(input.id),
    })
  }

  items.push(
    {
      label: t('menu.unsubscribeAndMuteThread'),
      click: () => actions.unsubscribe(input.id),
    },
    { type: 'separator' },
    {
      label: t('menu.openInDefaultBrowser'),
      enabled: hasValidUrl,
      click: () => {
        if (hasValidUrl)
          actions.openExternal(input.url)
      },
    },
    {
      label: t('menu.copyUrl'),
      enabled: hasValidUrl,
      click: () => {
        if (hasValidUrl)
          actions.copyUrl(input.url)
      },
    },
  )

  if (actions.inspectElement) {
    const inspectElement = actions.inspectElement
    items.push(
      { type: 'separator' },
      {
        label: t('menu.inspectElement'),
        click: () => inspectElement(input.x, input.y),
      },
    )
  }

  return items
}

export function createRepoContextMenuTemplate(
  input: RepoContextMenuPayload,
  actions: RepoContextMenuActions,
  locale: ResolvedLocale = 'en',
): MenuItemConstructorOptions[] {
  const t = createTranslator(locale)
  const repoUrl = resolveRepoWebUrl(input.repoFullName)
  const hasValidUrl = repoUrl !== null
  const count = Math.max(0, Math.floor(input.itemCount))

  const items: MenuItemConstructorOptions[] = [
    {
      label: t('menu.openRepository'),
      enabled: hasValidUrl,
      click: () => {
        if (hasValidUrl)
          actions.openRepository(input.repoFullName)
      },
    },
    {
      label: t('menu.openOnGitHub'),
      enabled: hasValidUrl,
      click: () => {
        if (repoUrl)
          actions.openExternal(repoUrl)
      },
    },
    {
      label: t('menu.copyRepositoryUrl'),
      enabled: hasValidUrl,
      click: () => {
        if (repoUrl)
          actions.copyUrl(repoUrl)
      },
    },
    { type: 'separator' },
    {
      label: t('menu.markAllAsDone', { count }),
      enabled: count > 0,
      click: () => {
        if (count > 0)
          actions.markAllDone(input.repoFullName)
      },
    },
    {
      label: t('menu.unsubscribeFromRepository'),
      enabled: hasValidUrl,
      click: () => {
        if (hasValidUrl)
          actions.unsubscribeRepo(input.repoFullName)
      },
    },
  ]

  if (actions.inspectElement) {
    const inspectElement = actions.inspectElement
    items.push(
      { type: 'separator' },
      {
        label: t('menu.inspectElement'),
        click: () => inspectElement(input.x, input.y),
      },
    )
  }

  return items
}
