// @env node
import type { ResolvedLocale } from '../shared/types'
import type { OptionsWindowLike } from './refined-github-extension'
import { BrowserWindow, clipboard, Menu, nativeTheme } from 'electron'
import { createTranslator } from '../shared/i18n'
import { isHttpUrl } from '../shared/url'
import { loadAppIcon } from './app-icon'
import { GITHUB_PARTITION } from './browser-navigation'
import { createContextMenuTemplate } from './devtools'

function isSameExtensionUrl(url: string, extensionId: string): boolean {
  return url.startsWith(`chrome-extension://${extensionId}/`)
}

function getOptionsBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? '#0d1117' : '#ffffff'
}

function createOptionsWebPreferences(): Electron.WebPreferences {
  return {
    partition: GITHUB_PARTITION,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    devTools: true,
  }
}

function attachExtensionWindowHandlers(
  win: BrowserWindow,
  extensionId: string,
  openExternal: (url: string) => void,
  getLocale: () => ResolvedLocale,
): void {
  const wc = win.webContents

  wc.on('context-menu', (_event, params) => {
    if (wc.isDestroyed() || win.isDestroyed())
      return
    const template = createContextMenuTemplate(params, {
      copyLink: url => clipboard.writeText(url),
      openExternal: (url) => {
        openExternal(url)
      },
      inspectElement: (x, y) => {
        if (!wc.isDestroyed())
          wc.inspectElement(x, y)
      },
    }, getLocale())
    Menu.buildFromTemplate(template).popup({ window: win })
  })

  wc.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) {
      openExternal(url)
      return { action: 'deny' }
    }
    if (isSameExtensionUrl(url, extensionId)) {
      return {
        action: 'allow',
        outlivesOpener: false,
        overrideBrowserWindowOptions: {
          width: 720,
          height: 700,
          minWidth: 480,
          minHeight: 420,
          icon: loadAppIcon(),
          autoHideMenuBar: true,
          backgroundColor: getOptionsBackgroundColor(),
          webPreferences: createOptionsWebPreferences(),
        },
      }
    }
    return { action: 'deny' }
  })

  wc.on('did-create-window', (childWindow) => {
    attachExtensionWindowHandlers(childWindow, extensionId, openExternal, getLocale)
  })

  wc.on('will-navigate', (details) => {
    if (isSameExtensionUrl(details.url, extensionId))
      return
    details.preventDefault()
    if (isHttpUrl(details.url))
      openExternal(details.url)
  })

  const onThemeUpdated = (): void => {
    if (!win.isDestroyed())
      win.setBackgroundColor(getOptionsBackgroundColor())
  }
  nativeTheme.on('updated', onThemeUpdated)
  win.on('closed', () => {
    nativeTheme.removeListener('updated', onThemeUpdated)
  })
}

export function createRefinedGitHubOptionsWindow(
  extensionId: string,
  openExternal: (url: string) => void,
  getLocale: () => ResolvedLocale = () => 'en',
): OptionsWindowLike {
  const t = createTranslator(getLocale())
  const win = new BrowserWindow({
    width: 720,
    height: 780,
    minWidth: 520,
    minHeight: 500,
    title: t('menu.refinedGitHubOptionsTitle'),
    icon: loadAppIcon(),
    autoHideMenuBar: true,
    backgroundColor: getOptionsBackgroundColor(),
    webPreferences: createOptionsWebPreferences(),
  })

  attachExtensionWindowHandlers(win, extensionId, openExternal, getLocale)
  return win
}
