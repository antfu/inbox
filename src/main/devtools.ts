// @env node
import type { ContextMenuParams, Input, MenuItemConstructorOptions } from 'electron'
import type { ResolvedLocale } from '../shared/types'
import process from 'node:process'
import { createTranslator } from '../shared/i18n'

export type DevToolsTarget = 'main' | 'browser'

export type DevToolsShortcutInput = Pick<
  Input,
  'type' | 'key' | 'code' | 'control' | 'meta' | 'alt' | 'shift'
>

export interface AppMenuActions {
  openSettings: () => void
  toggleMainDevTools: () => void
  toggleBrowserDevTools: () => void
  checkForUpdates: () => void
}

export type ContextMenuInput = Pick<
  ContextMenuParams,
  'x' | 'y' | 'isEditable' | 'selectionText' | 'linkURL' | 'editFlags'
>

export interface ContextMenuActions {
  copyLink: (url: string) => void
  openExternal: (url: string) => void
  inspectElement: (x: number, y: number) => void
}

function isKeyI(input: DevToolsShortcutInput): boolean {
  return input.code === 'KeyI' || input.key.toLowerCase() === 'i'
}

function isKeyF12(input: DevToolsShortcutInput): boolean {
  return input.code === 'F12' || input.key === 'F12'
}

function isKeyComma(input: DevToolsShortcutInput): boolean {
  return input.code === 'Comma' || input.key === ','
}

function isHttpUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://')
}

function matchMacDevToolsI(input: DevToolsShortcutInput): DevToolsTarget | null {
  if (!input.meta || !input.alt || input.control)
    return null
  return input.shift
    ? 'browser'
    : 'main'
}

function matchNonMacDevToolsI(input: DevToolsShortcutInput): DevToolsTarget | null {
  if (!input.control || !input.shift || input.meta)
    return null
  return input.alt
    ? 'browser'
    : 'main'
}

export function matchDevToolsShortcut(
  input: DevToolsShortcutInput,
  platform: NodeJS.Platform = process.platform,
): DevToolsTarget | null {
  if (input.type !== 'keyDown')
    return null

  if (isKeyF12(input) && !input.control && !input.meta && !input.alt) {
    return input.shift
      ? 'browser'
      : 'main'
  }

  if (!isKeyI(input))
    return null

  return platform === 'darwin'
    ? matchMacDevToolsI(input)
    : matchNonMacDevToolsI(input)
}

export function matchSettingsShortcut(
  input: DevToolsShortcutInput,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (input.type !== 'keyDown' || input.alt || input.shift || !isKeyComma(input))
    return false

  return platform === 'darwin'
    ? input.meta && !input.control
    : input.control && !input.meta
}

export function createApplicationMenuTemplate(
  actions: AppMenuActions,
  platform: NodeJS.Platform = process.platform,
  appName = 'Inbox',
  locale: ResolvedLocale = 'en',
): MenuItemConstructorOptions[] {
  const t = createTranslator(locale)
  const isMac = platform === 'darwin'
  const template: MenuItemConstructorOptions[] = []
  const settingsItem: MenuItemConstructorOptions = {
    label: t('menu.settings'),
    accelerator: 'CommandOrControl+,',
    click: () => actions.openSettings(),
  }

  if (isMac) {
    template.push({
      label: appName,
      submenu: [
        {
          role: 'about',
          label: t('menu.about', { appName }),
        },
        {
          label: t('menu.checkForUpdates'),
          click: () => actions.checkForUpdates(),
        },
        { type: 'separator' },
        settingsItem,
        { type: 'separator' },
        {
          role: 'services',
          label: t('menu.services'),
        },
        { type: 'separator' },
        {
          role: 'hide',
          label: t('menu.hide', { appName }),
        },
        {
          role: 'hideOthers',
          label: t('menu.hideOthers'),
        },
        {
          role: 'unhide',
          label: t('menu.showAll'),
        },
        { type: 'separator' },
        {
          role: 'quit',
          label: t('menu.quit', { appName }),
        },
      ],
    })
  }

  const fileMenu: MenuItemConstructorOptions = isMac
    ? {
        label: t('menu.file'),
        submenu: [
          {
            role: 'close',
            label: t('menu.closeWindow'),
          },
        ],
      }
    : {
        label: t('menu.file'),
        submenu: [
          settingsItem,
          { type: 'separator' },
          {
            role: 'quit',
            label: t('menu.quitGeneric'),
          },
        ],
      }

  const editMenu: MenuItemConstructorOptions = {
    label: t('menu.edit'),
    submenu: [
      {
        role: 'undo',
        label: t('menu.undo'),
      },
      {
        role: 'redo',
        label: t('menu.redo'),
      },
      { type: 'separator' },
      {
        role: 'cut',
        label: t('menu.cut'),
      },
      {
        role: 'copy',
        label: t('menu.copy'),
      },
      {
        role: 'paste',
        label: t('menu.paste'),
      },
      {
        role: 'delete',
        label: t('menu.delete'),
      },
      {
        role: 'selectAll',
        label: t('menu.selectAll'),
      },
    ],
  }

  const windowMenu: MenuItemConstructorOptions = {
    label: t('menu.window'),
    submenu: isMac
      ? [
          {
            role: 'minimize',
            label: t('menu.minimize'),
          },
          {
            role: 'zoom',
            label: t('menu.zoom'),
          },
          { type: 'separator' },
          {
            role: 'close',
            label: t('menu.close'),
          },
        ]
      : [
          {
            role: 'minimize',
            label: t('menu.minimize'),
          },
          {
            role: 'close',
            label: t('menu.close'),
          },
        ],
  }

  template.push(
    fileMenu,
    editMenu,
    {
      label: t('menu.view'),
      submenu: [
        {
          role: 'reload',
          label: t('menu.reload'),
        },
        {
          role: 'forceReload',
          label: t('menu.forceReload'),
        },
        {
          label: t('menu.toggleDevTools'),
          accelerator: isMac
            ? 'Alt+Command+I'
            : 'Control+Shift+I',
          click: () => actions.toggleMainDevTools(),
        },
        {
          label: t('menu.toggleGitHubDevTools'),
          accelerator: isMac
            ? 'Shift+Alt+Command+I'
            : 'Control+Alt+Shift+I',
          click: () => actions.toggleBrowserDevTools(),
        },
        { type: 'separator' },
        {
          role: 'resetZoom',
          label: t('menu.resetZoom'),
        },
        {
          role: 'zoomIn',
          label: t('menu.zoomIn'),
        },
        {
          role: 'zoomOut',
          label: t('menu.zoomOut'),
        },
        { type: 'separator' },
        {
          role: 'togglefullscreen',
          label: t('menu.toggleFullScreen'),
        },
      ],
    },
    windowMenu,
  )

  if (!isMac) {
    template.push({
      role: 'help',
      label: t('menu.help'),
      submenu: [
        {
          label: t('menu.checkForUpdates'),
          click: () => actions.checkForUpdates(),
        },
      ],
    })
  }

  return template
}

export function createContextMenuTemplate(
  params: ContextMenuInput,
  actions: ContextMenuActions,
  locale: ResolvedLocale = 'en',
): MenuItemConstructorOptions[] {
  const t = createTranslator(locale)
  const items: MenuItemConstructorOptions[] = []

  if (params.isEditable) {
    items.push(
      {
        role: 'undo',
        label: t('menu.undo'),
        enabled: params.editFlags.canUndo,
      },
      {
        role: 'redo',
        label: t('menu.redo'),
        enabled: params.editFlags.canRedo,
      },
      { type: 'separator' },
      {
        role: 'cut',
        label: t('menu.cut'),
        enabled: params.editFlags.canCut,
      },
      {
        role: 'copy',
        label: t('menu.copy'),
        enabled: params.editFlags.canCopy,
      },
      {
        role: 'paste',
        label: t('menu.paste'),
        enabled: params.editFlags.canPaste,
      },
      {
        role: 'selectAll',
        label: t('menu.selectAll'),
        enabled: params.editFlags.canSelectAll,
      },
    )
  }
  else if (params.selectionText.trim().length > 0) {
    items.push({
      role: 'copy',
      label: t('menu.copy'),
    })
  }

  if (isHttpUrl(params.linkURL)) {
    if (items.length > 0)
      items.push({ type: 'separator' })
    items.push(
      {
        label: t('menu.copyLinkAddress'),
        click: () => actions.copyLink(params.linkURL),
      },
      {
        label: t('menu.openLinkInBrowser'),
        click: () => actions.openExternal(params.linkURL),
      },
    )
  }

  if (items.length > 0)
    items.push({ type: 'separator' })

  items.push({
    label: t('menu.inspectElement'),
    click: () => actions.inspectElement(params.x, params.y),
  })

  return items
}
