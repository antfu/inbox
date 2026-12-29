// @env node
import type { BrowserBounds, BrowserPaneState, HoverPreviewAnchor, NotificationItem, RefinedGitHubUserscriptSettings, ResolvedLocale, ThemeMode, ThreadSummary, WindowLayoutState } from '../shared/types'
import { join } from 'node:path'
import process from 'node:process'
import { BrowserWindow, clipboard, Menu, nativeTheme, session, WebContentsView } from 'electron'
import { APP_TITLE, MINIMAL_GITHUB_CSS } from '../shared/constants'
import { createTranslator } from '../shared/i18n'
import { isGitHubUrl } from '../shared/url'
import { loadAppIcon } from './app-icon'
import {
  decideNavigation,
  decideWindowOpen,
  GITHUB_PARTITION,
  isAllowedPopupUrl,
  isGitHubAuthUrl,
  resolveAuthFlowAfterCommit,
  resolveAuthFlowOnRedirect,
  sanitizeBrowserUserAgent,
} from './browser-navigation'
import { BrowserTransitionController, computeBrowserViewVisible } from './browser-transition'
import { createContextMenuTemplate, matchDevToolsShortcut, matchSettingsShortcut } from './devtools'
import { PreviewOverlay } from './preview-overlay'
import { RefinedGitHubUserscriptController } from './refined-github-userscript'

export interface WindowManagerCallbacks {
  onBrowserState: (state: BrowserPaneState) => void
  onThemeResolved: (theme: 'light' | 'dark') => void
  onTrafficLightsChanged: (visible: boolean) => void
  onShortcutMarkDone: () => void
  onShortcutOpenSettings: () => void
  onOpenExternalUrl: (url: string) => void
  onWindowFocus: () => void
  onWindowBlur?: () => void
  onWindowResize: (width: number, height: number) => void
}

export class WindowManager {
  readonly mainWindow: BrowserWindow
  readonly browserView: WebContentsView
  private readonly previewOverlay: PreviewOverlay
  private readonly userscriptController: RefinedGitHubUserscriptController
  private locale: ResolvedLocale
  private injectMinimalCss: boolean
  private injectedCssKey: string | null = null
  private readonly transition = new BrowserTransitionController()
  private layoutVisible = false
  private browserVisible = false
  private pageOpen = false
  private clearHistoryOnNextCommit = false
  private authFlowActive = false
  private currentBounds: BrowserBounds = {
    x: 360,
    y: 38,
    width: 1080,
    height: 860,
  }

  private state: BrowserPaneState = {
    url: '',
    title: '',
    loading: false,
    transitioning: false,
    loadError: null,
    canGoBack: false,
    canGoForward: false,
  }

  constructor(
    layout: WindowLayoutState,
    themeMode: ThemeMode,
    initialLocale: ResolvedLocale,
    injectMinimalCss: boolean,
    refinedGitHubUserscript: RefinedGitHubUserscriptSettings,
    private readonly callbacks: WindowManagerCallbacks,
  ) {
    this.locale = initialLocale
    this.injectMinimalCss = injectMinimalCss
    this.userscriptController = new RefinedGitHubUserscriptController(refinedGitHubUserscript)
    nativeTheme.themeSource = themeMode

    this.mainWindow = new BrowserWindow({
      width: Math.max(960, layout.width),
      height: Math.max(640, layout.height),
      minWidth: 780,
      minHeight: 540,
      title: APP_TITLE,
      icon: loadAppIcon(),
      titleBarStyle: process.platform === 'darwin'
        ? 'hiddenInset'
        : 'default',
      trafficLightPosition: process.platform === 'darwin'
        ? { x: 14, y: 12 }
        : undefined,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#0d1117' : '#ffffff',
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        devTools: true,
      },
    })

    const githubSession = session.fromPartition(GITHUB_PARTITION)
    githubSession.setUserAgent(sanitizeBrowserUserAgent(githubSession.getUserAgent()))

    this.browserView = new WebContentsView({
      webPreferences: this.createGitHubWebPreferences(),
    })

    this.mainWindow.contentView.addChildView(this.browserView)
    this.browserView.setVisible(false)

    // Added after browserView so the hover summary card always renders above it
    this.previewOverlay = new PreviewOverlay(this.mainWindow, this.getResolvedTheme(), this.locale)

    this.setupWindowEvents()
    this.setupBrowserViewEvents()
  }

  private setupWindowEvents(): void {
    this.mainWindow.on('focus', () => {
      this.callbacks.onWindowFocus()
    })

    this.mainWindow.on('blur', () => {
      this.callbacks.onWindowBlur?.()
      this.previewOverlay.hide()
    })

    this.mainWindow.on('move', () => {
      this.previewOverlay.hide()
    })

    this.mainWindow.on('resize', () => {
      this.previewOverlay.hide()
      const [width, height] = this.mainWindow.getSize()
      this.callbacks.onWindowResize(width, height)
    })

    if (process.platform === 'darwin') {
      this.mainWindow.on('enter-full-screen', () => {
        this.previewOverlay.hide()
        this.callbacks.onTrafficLightsChanged(false)
      })

      this.mainWindow.on('leave-full-screen', () => {
        this.previewOverlay.hide()
        this.callbacks.onTrafficLightsChanged(true)
      })
    }

    this.mainWindow.webContents.on('before-input-event', (event, input) => {
      this.handleGlobalShortcut(event, input)
    })

    this.attachContextMenu(this.mainWindow.webContents, false)

    nativeTheme.on('updated', () => {
      const resolved = this.getResolvedTheme()
      this.mainWindow.setBackgroundColor(resolved === 'dark'
        ? '#0d1117'
        : '#ffffff')
      this.previewOverlay.setTheme(resolved)
      this.callbacks.onThemeResolved(resolved)
    })
  }

  private setupBrowserViewEvents(): void {
    const wc = this.browserView.webContents

    wc.on('focus', () => {
      this.previewOverlay.hide()
    })

    wc.on('before-input-event', (event, input) => {
      this.handleGlobalShortcut(event, input)
    })

    this.attachContextMenu(wc, true)

    wc.setWindowOpenHandler((details) => {
      const { decision, nextAuthFlowActive } = decideWindowOpen(
        details,
        wc.getURL(),
        this.authFlowActive,
      )
      this.authFlowActive = nextAuthFlowActive

      if (decision.action === 'allow-popup')
        return this.createAuthPopupResponse()

      if (decision.action === 'load-in-pane') {
        void wc.loadURL(decision.url, decision.options).catch(() => {})
        return { action: 'deny' }
      }

      if (decision.action === 'open-external')
        this.callbacks.onOpenExternalUrl(decision.url)

      return { action: 'deny' }
    })

    wc.on('did-create-window', (childWindow) => {
      this.configureAuthPopupWindow(childWindow)
    })

    wc.on('will-navigate', (details) => {
      if (!this.pageOpen)
        return
      const { decision, nextAuthFlowActive } = decideNavigation(
        details.url,
        wc.getURL(),
        this.authFlowActive,
      )
      this.authFlowActive = nextAuthFlowActive

      if (decision === 'open-external') {
        details.preventDefault()
        this.callbacks.onOpenExternalUrl(details.url)
      }
    })

    wc.on('will-redirect', (details) => {
      if (!this.pageOpen || !details.isMainFrame)
        return
      this.authFlowActive = resolveAuthFlowOnRedirect(
        details.url,
        wc.getURL() || this.state.url,
        this.authFlowActive,
      )
    })

    wc.on('did-start-navigation', (details) => {
      if (!this.pageOpen)
        return
      this.transition.onDidStartNavigation(details.url, details.isSameDocument, details.isMainFrame)
    })

    wc.on('did-redirect-navigation', (details) => {
      if (!this.pageOpen)
        return
      if (details.isMainFrame && !details.isSameDocument && this.transition.isStarted()) {
        this.updateBrowserState({ url: details.url })
      }
    })

    wc.on('did-start-loading', () => {
      if (!this.pageOpen || this.transition.getLoadError() !== null)
        return
      this.updateBrowserState({ loading: true })
    })

    wc.on('did-stop-loading', () => {
      if (!this.pageOpen)
        return
      const result = this.transition.onDidStopLoading()
      if (!result.shouldClearLoading)
        return
      if (result.transitionCompleted)
        this.applyBrowserVisibility()
      const loadError = this.transition.getLoadError()
      this.updateBrowserState({
        loading: false,
        transitioning: this.transition.isActive(),
        loadError,
        url: loadError?.url ?? this.resolveActiveWebContentsUrl(wc),
        title: wc.getTitle(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
      })
    })

    wc.on('did-navigate', (_event, url) => {
      if (!this.pageOpen)
        return
      const isTransitionCommit = this.transition.onDidNavigate(url)
      if (!isTransitionCommit && (this.transition.isActive() || this.transition.getLoadError() !== null))
        return
      this.clearNavigationHistoryIfPending(wc)
      this.authFlowActive = resolveAuthFlowAfterCommit(url)
      if (!isTransitionCommit)
        this.applyBrowserVisibility()
      this.updateBrowserState({
        url,
        title: wc.getTitle(),
        loadError: this.transition.getLoadError(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
      })
      void this.applyMinimalCssIfEnabled()
    })

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!this.pageOpen || !isMainFrame)
        return
      const completed = this.transition.onDidNavigateInPage(url, isMainFrame)
      if (completed)
        this.applyBrowserVisibility()
      this.updateBrowserState({
        url,
        title: wc.getTitle(),
        transitioning: this.transition.isActive(),
        loading: completed ? false : this.state.loading,
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
      })
      void this.applyRefinedGitHubUserscript()
    })

    wc.on('dom-ready', () => {
      if (!this.pageOpen)
        return
      const revealGeneration = this.transition.canRevealOnDomReady()
      void Promise.all([
        this.applyMinimalCssIfEnabled(),
        this.applyRefinedGitHubUserscript(),
      ]).finally(() => {
        if (revealGeneration !== null)
          this.completeTransitionForGeneration(revealGeneration)
      })
    })

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!this.pageOpen)
        return
      if (!this.transition.onDidFailLoad(errorCode, errorDescription, validatedURL, isMainFrame))
        return
      this.applyBrowserVisibility()
      this.updateBrowserState({
        loading: false,
        transitioning: false,
        loadError: this.transition.getLoadError(),
      })
    })

    wc.on('page-title-updated', (_event, title) => {
      if (!this.pageOpen)
        return
      if (this.transition.isActive() && !this.transition.isCommitted())
        return
      this.updateBrowserState({ title })
    })
  }

  private createGitHubWebPreferences(): Electron.WebPreferences {
    return {
      partition: GITHUB_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: true,
      // macOS Electron cannot access system/iCloud passkeys for github.com and lacks
      // Chromium Views WebAuthn dialogs; hiding PublicKeyCredential prevents GitHub's
      // "partial passkey support" warning and infinite hang so it falls back to password + 2FA / GitHub Mobile.
      disableBlinkFeatures: process.platform === 'darwin'
        ? 'WebAuth'
        : undefined,
    }
  }

  private createAuthPopupResponse(): Electron.WindowOpenHandlerResponse {
    return {
      action: 'allow',
      outlivesOpener: false,
      overrideBrowserWindowOptions: {
        parent: this.mainWindow,
        width: 560,
        height: 720,
        minWidth: 420,
        minHeight: 500,
        autoHideMenuBar: true,
        backgroundColor: nativeTheme.shouldUseDarkColors
          ? '#0d1117'
          : '#ffffff',
        webPreferences: this.createGitHubWebPreferences(),
      },
    }
  }

  private configureAuthPopupWindow(childWindow: BrowserWindow): void {
    const childWc = childWindow.webContents
    this.attachContextMenu(childWc, false, childWindow)

    childWc.setWindowOpenHandler(({ url }) => {
      if (isAllowedPopupUrl(url))
        return this.createAuthPopupResponse()
      return { action: 'deny' }
    })

    childWc.on('did-create-window', (nestedWindow) => {
      this.configureAuthPopupWindow(nestedWindow)
    })

    childWc.on('will-navigate', (details) => {
      if (!isAllowedPopupUrl(details.url))
        details.preventDefault()
    })

    childWc.on('will-redirect', (details) => {
      if (details.isMainFrame && !isAllowedPopupUrl(details.url))
        details.preventDefault()
    })
  }

  private inspectWebContentsElement(
    wc: Electron.WebContents,
    x: number,
    y: number,
    detachDevTools: boolean,
  ): void {
    if (wc.isDestroyed())
      return
    if (detachDevTools && !wc.isDevToolsOpened()) {
      const t = createTranslator(this.locale)
      wc.openDevTools({
        mode: 'detach',
        title: t('menu.githubPaneDevToolsTitle'),
      })
    }
    wc.inspectElement(Math.round(x), Math.round(y))
    if (wc.devToolsWebContents && !wc.devToolsWebContents.isDestroyed())
      wc.devToolsWebContents.focus()
  }

  private attachContextMenu(
    wc: Electron.WebContents,
    detachDevTools: boolean,
    hostWindow: BrowserWindow = this.mainWindow,
  ): void {
    wc.on('context-menu', (_event, params) => {
      if (wc.isDestroyed() || hostWindow.isDestroyed())
        return
      const template = createContextMenuTemplate(params, {
        copyLink: url => clipboard.writeText(url),
        openExternal: (url) => {
          this.callbacks.onOpenExternalUrl(url)
        },
        inspectElement: (x, y) => {
          this.inspectWebContentsElement(wc, x, y, detachDevTools)
        },
      }, this.locale)
      Menu.buildFromTemplate(template).popup({ window: hostWindow })
    })
  }

  inspectElement(x: number, y: number): void {
    this.inspectWebContentsElement(this.mainWindow.webContents, x, y, false)
  }

  showContextMenu(template: Electron.MenuItemConstructorOptions[]): void {
    if (this.mainWindow.isDestroyed())
      return
    this.previewOverlay.hide()
    Menu.buildFromTemplate(template).popup({ window: this.mainWindow })
  }

  private handleGlobalShortcut(
    event: Electron.Event,
    input: Electron.Input,
  ): void {
    const devToolsTarget = matchDevToolsShortcut(input)
    if (devToolsTarget) {
      event.preventDefault()
      if (!input.isAutoRepeat) {
        if (devToolsTarget === 'main')
          this.toggleMainDevTools()
        else
          this.toggleBrowserDevTools()
      }
      return
    }

    if (matchSettingsShortcut(input)) {
      event.preventDefault()
      if (!input.isAutoRepeat)
        this.callbacks.onShortcutOpenSettings()
      return
    }

    // Option+X on macOS produces key '≈' with code 'KeyX'; checking code handles all platforms
    if (
      input.type === 'keyDown'
      && input.alt
      && !input.control
      && !input.meta
      && !input.shift
      && input.code === 'KeyX'
    ) {
      event.preventDefault()
      this.callbacks.onShortcutMarkDone()
    }
  }

  toggleMainDevTools(): void {
    const wc = this.mainWindow.webContents
    if (wc.isDestroyed())
      return
    if (wc.isDevToolsOpened())
      wc.closeDevTools()
    else
      wc.openDevTools()
  }

  toggleBrowserDevTools(): void {
    const wc = this.browserView.webContents
    if (wc.isDestroyed())
      return
    if (wc.isDevToolsOpened()) {
      wc.closeDevTools()
    }
    else {
      const t = createTranslator(this.locale)
      wc.openDevTools({
        mode: 'detach',
        title: t('menu.githubPaneDevToolsTitle'),
      })
    }
  }

  private async applyMinimalCssIfEnabled(): Promise<void> {
    const wc = this.browserView.webContents
    const currentUrl = wc.getURL()
    if (!isGitHubUrl(currentUrl) || isGitHubAuthUrl(currentUrl))
      return

    if (this.injectedCssKey) {
      await wc.removeInsertedCSS(this.injectedCssKey).catch(() => {})
      this.injectedCssKey = null
    }

    if (this.injectMinimalCss) {
      this.injectedCssKey = await wc.insertCSS(MINIMAL_GITHUB_CSS).catch(() => null)
    }
  }

  private async applyRefinedGitHubUserscript(): Promise<void> {
    await this.userscriptController.apply(this.browserView.webContents)
  }

  private updateBrowserState(patch: Partial<BrowserPaneState>): void {
    this.state = {
      ...this.state,
      ...patch,
    }
    this.callbacks.onBrowserState({ ...this.state })
  }

  getBrowserState(): BrowserPaneState {
    return { ...this.state }
  }

  getResolvedTheme(): 'light' | 'dark' {
    return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  }

  hasTrafficLights(): boolean {
    return process.platform === 'darwin' && !this.mainWindow.isFullScreen()
  }

  setLocale(locale: ResolvedLocale): void {
    this.locale = locale
    this.previewOverlay.setLocale(locale)
  }

  setThemeMode(mode: ThemeMode): void {
    nativeTheme.themeSource = mode
  }

  setInjectMinimalCss(enabled: boolean): void {
    this.injectMinimalCss = enabled
    void this.applyMinimalCssIfEnabled()
  }

  setRefinedGitHubUserscript(next: RefinedGitHubUserscriptSettings): void {
    this.userscriptController.setSettings(next)
    void this.applyRefinedGitHubUserscript()
  }

  async loadRenderer(): Promise<void> {
    const devUrl = process.env.ELECTRON_RENDERER_URL
    if (devUrl) {
      await this.mainWindow.loadURL(devUrl)
    }
    else {
      await this.mainWindow.loadFile(join(import.meta.dirname, '../renderer/index.html'))
    }
  }

  private resolveActiveWebContentsUrl(wc: Electron.WebContents): string {
    const currentUrl = wc.getURL()
    return currentUrl && currentUrl !== 'about:blank'
      ? currentUrl
      : this.state.url
  }

  private clearNavigationHistoryIfPending(wc: Electron.WebContents): void {
    if (!this.clearHistoryOnNextCommit)
      return
    this.clearHistoryOnNextCommit = false
    wc.navigationHistory.clear()
  }

  private applyBrowserVisibility(): void {
    const nextVisible = computeBrowserViewVisible(
      this.pageOpen && this.layoutVisible,
      this.currentBounds,
      this.transition.getSnapshot(),
    )
    if (nextVisible)
      this.browserView.setBounds(this.currentBounds)
    if (nextVisible !== this.browserVisible) {
      this.browserVisible = nextVisible
      this.browserView.setVisible(nextVisible)
    }
  }

  private completeTransitionForGeneration(generation: number): void {
    const wc = this.browserView.webContents
    if (!this.pageOpen || wc.isDestroyed() || !this.transition.completeTransition(generation))
      return
    this.clearNavigationHistoryIfPending(wc)
    this.applyBrowserVisibility()
    this.updateBrowserState({
      transitioning: false,
      loadError: null,
      url: this.resolveActiveWebContentsUrl(wc),
      title: wc.getTitle(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
    })
  }

  openUrl(url: string, force = false): void {
    this.previewOverlay.hide()
    if (!url.startsWith('http://') && !url.startsWith('https://'))
      return

    const wc = this.browserView.webContents
    if (wc.isDestroyed())
      return

    const wasClosed = !this.pageOpen
    this.pageOpen = true

    const action = this.transition.beginOpenUrl(
      url,
      wasClosed
        ? ''
        : wc.getURL(),
      wc.isLoadingMainFrame(),
      force || wasClosed,
    )

    if (action.kind === 'noop') {
      this.applyBrowserVisibility()
      this.updateBrowserState({
        transitioning: this.transition.isActive(),
        loadError: this.transition.getLoadError(),
      })
      return
    }

    if (action.kind === 'in-page') {
      this.applyBrowserVisibility()
      this.updateBrowserState({
        url: action.url,
        transitioning: false,
        loadError: null,
      })
      void wc.loadURL(action.url).catch(() => {})
      return
    }

    this.authFlowActive = resolveAuthFlowAfterCommit(action.url)
    this.applyBrowserVisibility()
    this.updateBrowserState({
      url: action.url,
      loading: true,
      transitioning: true,
      loadError: null,
    })

    const { generation } = action
    void wc.loadURL(action.url).then(
      () => {
        this.completeTransitionForGeneration(generation)
      },
      (error: unknown) => {
        if (!this.pageOpen || wc.isDestroyed())
          return
        if (this.transition.onLoadUrlRejected(generation, error, wc.isLoadingMainFrame())) {
          this.applyBrowserVisibility()
          this.updateBrowserState({
            loading: false,
            transitioning: false,
            loadError: this.transition.getLoadError(),
          })
        }
      },
    )
  }

  closePage(): void {
    this.previewOverlay.hide()
    this.pageOpen = false
    this.clearHistoryOnNextCommit = true
    this.authFlowActive = false
    this.transition.reset()
    this.layoutVisible = false
    this.applyBrowserVisibility()

    const wc = this.browserView.webContents
    if (!wc.isDestroyed()) {
      wc.stop()
      void wc.loadURL('about:blank').catch(() => {})
    }

    this.updateBrowserState({
      url: '',
      title: '',
      loading: false,
      transitioning: false,
      loadError: null,
      canGoBack: false,
      canGoForward: false,
    })
  }

  navigate(action: 'back' | 'forward' | 'reload'): void {
    const wc = this.browserView.webContents
    if (!this.pageOpen || wc.isDestroyed())
      return
    const loadError = this.transition.getLoadError()
    if (action === 'reload') {
      if (loadError) {
        this.openUrl(loadError.url, true)
        return
      }
      const targetUrl = this.transition.getTargetUrl()
      if (this.transition.isActive() && !this.transition.isCommitted() && targetUrl) {
        this.openUrl(targetUrl, true)
        return
      }
      wc.reload()
      return
    }
    if (action === 'back' && wc.navigationHistory.canGoBack()) {
      this.transition.clearError()
      this.applyBrowserVisibility()
      wc.navigationHistory.goBack()
    }
    else if (action === 'forward' && wc.navigationHistory.canGoForward()) {
      this.transition.clearError()
      this.applyBrowserVisibility()
      wc.navigationHistory.goForward()
    }
  }

  setBrowserLayout(bounds: BrowserBounds, visible: boolean): void {
    this.currentBounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    }
    this.layoutVisible = visible
    this.browserView.setBounds(this.currentBounds)
    this.applyBrowserVisibility()
  }

  async showHoverPreview(
    item: NotificationItem,
    anchor: HoverPreviewAnchor,
    summary: ThreadSummary | null,
    loading: boolean,
  ): Promise<void> {
    await this.previewOverlay.show(item, anchor, summary, loading)
  }

  async updateHoverPreviewSummary(itemId: string, summary: ThreadSummary | null): Promise<void> {
    await this.previewOverlay.updateSummary(itemId, summary)
  }

  hideHoverPreview(): void {
    this.previewOverlay.hide()
  }
}
