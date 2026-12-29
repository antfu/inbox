// @env node
import type { ContextMenuParams, Input, MenuItemConstructorOptions } from 'electron'
import process from 'node:process'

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
): MenuItemConstructorOptions[] {
  const isMac = platform === 'darwin'
  const template: MenuItemConstructorOptions[] = []
  const settingsItem: MenuItemConstructorOptions = {
    label: 'Settings…',
    accelerator: 'CommandOrControl+,',
    click: () => actions.openSettings(),
  }

  if (isMac) {
    template.push({
      label: appName,
      submenu: [
        { role: 'about' },
        {
          label: 'Check for Updates…',
          click: () => actions.checkForUpdates(),
        },
        { type: 'separator' },
        settingsItem,
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    })
  }

  const fileMenu: MenuItemConstructorOptions = isMac
    ? { role: 'fileMenu' }
    : {
        label: 'File',
        submenu: [
          settingsItem,
          { type: 'separator' },
          { role: 'quit' },
        ],
      }

  template.push(
    fileMenu,
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        {
          label: 'Toggle Developer Tools',
          accelerator: isMac
            ? 'Alt+Command+I'
            : 'Control+Shift+I',
          click: () => actions.toggleMainDevTools(),
        },
        {
          label: 'Toggle GitHub Pane Developer Tools',
          accelerator: isMac
            ? 'Shift+Alt+Command+I'
            : 'Control+Alt+Shift+I',
          click: () => actions.toggleBrowserDevTools(),
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  )

  if (!isMac) {
    template.push({
      role: 'help',
      submenu: [
        {
          label: 'Check for Updates…',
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
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = []

  if (params.isEditable) {
    items.push(
      { role: 'undo', enabled: params.editFlags.canUndo },
      { role: 'redo', enabled: params.editFlags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: params.editFlags.canCut },
      { role: 'copy', enabled: params.editFlags.canCopy },
      { role: 'paste', enabled: params.editFlags.canPaste },
      { role: 'selectAll', enabled: params.editFlags.canSelectAll },
    )
  }
  else if (params.selectionText.trim().length > 0) {
    items.push({ role: 'copy' })
  }

  if (isHttpUrl(params.linkURL)) {
    if (items.length > 0)
      items.push({ type: 'separator' })
    items.push(
      {
        label: 'Copy Link Address',
        click: () => actions.copyLink(params.linkURL),
      },
      {
        label: 'Open Link in Browser',
        click: () => actions.openExternal(params.linkURL),
      },
    )
  }

  if (items.length > 0)
    items.push({ type: 'separator' })

  items.push({
    label: 'Inspect Element',
    click: () => actions.inspectElement(params.x, params.y),
  })

  return items
}
