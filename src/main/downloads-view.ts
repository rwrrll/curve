import { BrowserWindow, WebContentsView, type Session } from 'electron';
import type { DownloadRecord } from '../shared/downloads';
import { registerTrustedUiView } from './ipc-auth';
import { IPC } from '../shared/types';

export class DownloadsOverlayController {
  private readonly win: BrowserWindow;
  private readonly preloadPath: string;
  private readonly htmlPath: string;
  private readonly uiSession?: Session;
  private view: WebContentsView | null = null;
  private ready = false;
  private opened = false;
  private latestDownloads: DownloadRecord[] = [];

  constructor(win: BrowserWindow, preloadPath: string, htmlPath: string, uiSession?: Session) {
    this.win = win;
    this.preloadPath = preloadPath;
    this.htmlPath = htmlPath;
    this.uiSession = uiSession;
  }

  open(downloads: DownloadRecord[]): void {
    if (this.win.isDestroyed()) return;
    this.latestDownloads = downloads;

    const view = this.ensureView();
    this.win.contentView.removeChildView(view);
    this.win.contentView.addChildView(view);

    this.opened = true;
    this.updateBounds();

    if (this.ready && !view.webContents.isDestroyed()) {
      view.webContents.send(IPC.DOWNLOADS_UPDATE, downloads);
      view.webContents.focus();
    }
  }

  toggle(downloads: DownloadRecord[]): void {
    if (this.opened) {
      this.close();
    } else {
      this.open(downloads);
    }
  }

  close(): void {
    this.opened = false;
    if (this.view && !this.win.isDestroyed()) {
      this.win.contentView.removeChildView(this.view);
    }
  }

  isOpen(): boolean {
    return this.opened;
  }

  sendUpdate(downloads: DownloadRecord[]): void {
    this.latestDownloads = downloads;
    if (this.opened && this.ready && this.view && !this.view.webContents.isDestroyed()) {
      this.view.webContents.send(IPC.DOWNLOADS_UPDATE, downloads);
    }
  }

  updateBounds(): void {
    if (!this.opened || !this.view || this.win.isDestroyed()) return;
    const { width, height } = this.win.getContentBounds();
    this.view.setBounds({ x: 0, y: 0, width: Math.max(0, width), height: Math.max(0, height) });
  }

  destroy(): void {
    this.close();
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
    registerTrustedUiView(view.webContents, this.htmlPath, this.win.id);

    view.webContents.once('did-finish-load', () => {
      this.ready = true;
      if (this.opened && !view.webContents.isDestroyed()) {
        view.webContents.send(IPC.DOWNLOADS_UPDATE, this.latestDownloads);
        view.webContents.focus();
      }
    });

    void view.webContents.loadFile(this.htmlPath);
    this.view = view;
    return view;
  }
}
