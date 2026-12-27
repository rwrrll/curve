import { BrowserWindow, screen, WebContentsView, type Rectangle, type Session } from 'electron';
import {
  computeLinkPreviewBounds,
  estimatePreviewHeight,
  estimatePreviewWidth,
  formatLinkPreview,
  type LinkPreviewParts,
} from '../shared/link-preview';
import { IPC } from '../shared/types';
import { lockDownUiWebContents } from './ipc-auth';

export class LinkPreviewController {
  private readonly win: BrowserWindow;
  private readonly preloadPath: string;
  private readonly htmlPath: string;
  private readonly uiSession?: Session;
  private view: WebContentsView | null = null;
  private ready = false;
  private visible = false;
  private currentParts: LinkPreviewParts | null = null;
  private lastAnchor: Rectangle | null = null;

  constructor(win: BrowserWindow, preloadPath: string, htmlPath: string, uiSession?: Session) {
    this.win = win;
    this.preloadPath = preloadPath;
    this.htmlPath = htmlPath;
    this.uiSession = uiSession;
  }

  update(rawUrl: string, anchorBounds: Rectangle): void {
    if (this.win.isDestroyed()) return;

    const parts = formatLinkPreview(rawUrl);
    if (!parts) {
      this.hide();
      return;
    }

    this.currentParts = parts;
    this.lastAnchor = anchorBounds;

    const view = this.ensureView();
    if (!this.visible) {
      this.win.contentView.removeChildView(view);
      this.win.contentView.addChildView(view);
      this.visible = true;
    }

    view.setBounds(this.computeBounds(anchorBounds, parts));

    if (this.ready && !view.webContents.isDestroyed()) {
      view.webContents.send(IPC.LINK_PREVIEW_UPDATE, parts);
    }
  }

  hide(): void {
    this.currentParts = null;
    if (!this.visible) return;
    this.visible = false;
    if (this.view && !this.win.isDestroyed()) {
      this.win.contentView.removeChildView(this.view);
    }
  }

  updateBounds(anchorBounds: Rectangle): void {
    this.lastAnchor = anchorBounds;
    if (!this.visible || !this.view || !this.currentParts || this.win.isDestroyed()) return;
    this.view.setBounds(this.computeBounds(anchorBounds, this.currentParts));
  }

  destroy(): void {
    this.hide();
    if (this.view) {
      if (!this.view.webContents.isDestroyed()) {
        this.view.webContents.close();
      }
      this.view = null;
      this.ready = false;
    }
  }

  private ensureView(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) {
      return this.view;
    }

    const view = new WebContentsView({
      webPreferences: {
        ...(this.uiSession ? { session: this.uiSession } : {}),
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    view.setBackgroundColor('#00000000');
    lockDownUiWebContents(view.webContents, this.htmlPath);

    view.webContents.once('did-finish-load', () => {
      this.ready = true;
      if (this.visible && this.currentParts && !view.webContents.isDestroyed()) {
        view.webContents.send(IPC.LINK_PREVIEW_UPDATE, this.currentParts);
        if (this.lastAnchor) {
          view.setBounds(this.computeBounds(this.lastAnchor, this.currentParts));
        }
      }
    });

    void view.webContents.loadFile(this.htmlPath);
    this.view = view;
    return view;
  }

  private computeBounds(anchor: Rectangle, parts: LinkPreviewParts): Rectangle {
    const contentBounds = this.win.getContentBounds();
    const cursorScreen = screen.getCursorScreenPoint();
    const cursorInWindow = {
      x: cursorScreen.x - contentBounds.x,
      y: cursorScreen.y - contentBounds.y,
    };
    const pillWidth = estimatePreviewWidth(parts, anchor.width);
    const pillHeight = estimatePreviewHeight(parts, pillWidth);
    return computeLinkPreviewBounds(anchor, cursorInWindow, pillWidth, pillHeight);
  }
}
