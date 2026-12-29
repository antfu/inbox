// @env node
import type { BrowserWindow } from 'electron'
import type { HoverPreviewAnchor, NotificationItem, ResolvedLocale, ThreadSummary } from '../shared/types'
import { WebContentsView } from 'electron'
import {
  computePreviewCardBounds,
  PREVIEW_CARD_DEFAULT_WIDTH,
  PREVIEW_SHADOW_PADDING,
} from '../shared/hover-preview'
import { buildPreviewCardModel, buildPreviewOverlayHtml } from './preview-card-html'

const INITIAL_ESTIMATED_HEIGHT = 220

export class PreviewOverlay {
  private readonly view: WebContentsView
  private readonly readyPromise: Promise<void>
  private renderSeq = 0
  private visible = false
  private theme: 'light' | 'dark'
  private locale: ResolvedLocale
  private activeItem: NotificationItem | null = null
  private activeAnchor: HoverPreviewAnchor | null = null
  private activeSummary: ThreadSummary | null = null
  private activeLoading = false

  constructor(
    private readonly parentWindow: BrowserWindow,
    initialTheme: 'light' | 'dark',
    initialLocale: ResolvedLocale = 'en',
  ) {
    this.theme = initialTheme
    this.locale = initialLocale

    this.view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        transparent: true,
        backgroundThrottling: false,
        devTools: false,
        spellcheck: false,
      },
    })

    this.view.setBackgroundColor('#00000000')
    this.view.setVisible(false)
    this.view.setBounds({
      x: 0,
      y: 0,
      width: PREVIEW_CARD_DEFAULT_WIDTH + PREVIEW_SHADOW_PADDING.left + PREVIEW_SHADOW_PADDING.right,
      height: 560,
    })

    // Added AFTER browserView so previewView stays strictly on top in native z-order
    this.parentWindow.contentView.addChildView(this.view)
    this.configureSecurityAndFocus()

    const html = buildPreviewOverlayHtml()
    this.readyPromise = this.view.webContents
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .catch(() => {})
  }

  private configureSecurityAndFocus(): void {
    const wc = this.view.webContents

    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (event) => {
      event.preventDefault()
    })

    // Defensive safeguard: preview card is strictly non-interactive and must never hold focus
    wc.on('focus', () => {
      this.hide()
      if (!this.parentWindow.isDestroyed() && !this.parentWindow.webContents.isDestroyed())
        this.parentWindow.webContents.focus()
    })
  }

  setTheme(theme: 'light' | 'dark'): void {
    if (this.theme === theme)
      return
    this.theme = theme
    if (this.visible && this.activeItem && this.activeAnchor) {
      void this.renderCurrent(this.renderSeq)
    }
  }

  setLocale(locale: ResolvedLocale): void {
    if (this.locale === locale)
      return
    this.locale = locale
    if (this.visible && this.activeItem && this.activeAnchor) {
      void this.renderCurrent(this.renderSeq)
    }
  }

  async show(
    item: NotificationItem,
    anchor: HoverPreviewAnchor,
    summary: ThreadSummary | null,
    loading: boolean,
  ): Promise<void> {
    const seq = ++this.renderSeq
    this.activeItem = item
    this.activeAnchor = anchor
    this.activeSummary = summary
    this.activeLoading = loading

    await this.renderCurrent(seq)
  }

  async updateSummary(itemId: string, summary: ThreadSummary | null): Promise<void> {
    if (!this.activeItem || !this.activeAnchor || this.activeItem.id !== itemId)
      return

    const seq = ++this.renderSeq
    this.activeSummary = summary
    this.activeLoading = false

    await this.renderCurrent(seq)
  }

  hide(): void {
    this.renderSeq++
    this.activeItem = null
    this.activeAnchor = null
    this.activeSummary = null
    this.activeLoading = false

    if (this.visible && !this.parentWindow.isDestroyed() && !this.view.webContents.isDestroyed()) {
      this.visible = false
      this.view.setVisible(false)
    }
  }

  private async renderCurrent(seq: number): Promise<void> {
    const item = this.activeItem
    const anchor = this.activeAnchor
    if (!item || !anchor)
      return

    const initialLayout = computePreviewCardBounds({
      anchor,
      cardHeight: INITIAL_ESTIMATED_HEIGHT,
    })
    if (!initialLayout) {
      this.hide()
      return
    }

    await this.readyPromise
    if (seq !== this.renderSeq || this.parentWindow.isDestroyed() || this.view.webContents.isDestroyed())
      return

    const model = buildPreviewCardModel(
      item,
      this.activeSummary,
      this.activeLoading,
      this.theme,
      Date.now(),
      this.locale,
    )

    let measuredHeight = INITIAL_ESTIMATED_HEIGHT
    try {
      const script = `window.__renderPreview(${JSON.stringify(model)}, ${initialLayout.cardWidth}, ${JSON.stringify(initialLayout.padding)})`
      const result: unknown = await this.view.webContents.executeJavaScript(script)
      if (typeof result === 'number' && Number.isFinite(result) && result > 0)
        measuredHeight = result
    }
    catch {
      return
    }

    if (seq !== this.renderSeq || this.parentWindow.isDestroyed() || this.view.webContents.isDestroyed())
      return

    const finalLayout = computePreviewCardBounds({
      anchor,
      cardHeight: measuredHeight,
      preferredWidth: initialLayout.cardWidth,
    })
    if (!finalLayout) {
      this.hide()
      return
    }

    // Re-sync padding if bottom/top clamping tightened shadow padding at viewport edges
    if (
      finalLayout.padding.top !== initialLayout.padding.top
      || finalLayout.padding.bottom !== initialLayout.padding.bottom
      || finalLayout.padding.left !== initialLayout.padding.left
      || finalLayout.padding.right !== initialLayout.padding.right
    ) {
      const syncScript = `window.__renderPreview(${JSON.stringify(model)}, ${finalLayout.cardWidth}, ${JSON.stringify(finalLayout.padding)})`
      await this.view.webContents.executeJavaScript(syncScript).catch(() => {})
      if (seq !== this.renderSeq || this.parentWindow.isDestroyed() || this.view.webContents.isDestroyed())
        return
    }

    this.view.setBounds(finalLayout.viewBounds)
    if (!this.visible) {
      this.visible = true
      this.view.setVisible(true)
    }
  }
}
