import { BrowserWindow, WebContentsView, type Rectangle, type Session } from 'electron';
import { IPC, type CommandBarOpenPayload } from '../shared/types';
import { registerTrustedUiView } from './ipc-auth';

export class CommandBarController {
  private readonly win: BrowserWindow;
  private readonly preloadPath: string;
  private readonly htmlPath: string;
  private readonly uiSession?: Session;
  private view: WebContentsView | null = null;
  private ready = false;
  private opened = false;
  private pendingPayload: CommandBarOpenPayload | null = null;

  constructor(win: BrowserWindow, preloadPath: string, htmlPath: string, uiSession?: Session) {
    this.win = win;
    this.preloadPath = preloadPath;
    this.htmlPath = htmlPath;
    this.uiSession = uiSession;
  }

  warm(): void {
    if (this.win.isDestroyed()) return;
    this.ensureView();
  }

  open(payload: CommandBarOpenPayload): void {
    if (this.win.isDestroyed()) return;

    const view = this.ensureView();
    this.win.contentView.removeChildView(view);
    this.win.contentView.addChildView(view);

    this.opened = true;
    view.setBounds(this.computeFullBounds());

    if (this.ready && !view.webContents.isDestroyed()) {
      this.pendingPayload = null;
      view.webContents.send(IPC.CMDBAR_OPEN, payload);
      view.webContents.focus();
    } else {
      this.pendingPayload = payload;
    }
  }

  close(): void {
    if (this.view && this.opened) {
      if (!this.win.isDestroyed()) {
        this.win.contentView.removeChildView(this.view);
      }
      this.opened = false;
      this.pendingPayload = null;
    }
  }

  isOpen(): boolean {
    return this.opened;
  }

  updateBounds(): void {
    if (this.view && this.opened && !this.win.isDestroyed() && !this.view.webContents.isDestroyed()) {
      this.view.setBounds(this.computeFullBounds());
    }
  }

  destroy(): void {
    if (this.view) {
      if (this.opened && !this.win.isDestroyed()) {
        this.win.contentView.removeChildView(this.view);
      }
      if (!this.view.webContents.isDestroyed()) {
        this.view.webContents.close();
      }
      this.view = null;
    }

    this.ready = false;
    this.opened = false;
    this.pendingPayload = null;
  }

  private ensureView(): WebContentsView {
    if (this.view && !this.view.webContents.isDestroyed()) {
      return this.view;
    }

    this.ready = false;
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

    const wc = view.webContents;
    registerTrustedUiView(wc, this.htmlPath, this.win.id);
    wc.on('did-finish-load', () => {
      if (this.view !== view) return;
      this.ready = true;
      if (this.opened && this.pendingPayload && !wc.isDestroyed()) {
        const payload = this.pendingPayload;
        this.pendingPayload = null;
        wc.send(IPC.CMDBAR_OPEN, payload);
        wc.focus();
      }
    });

    wc.on('destroyed', () => {
      if (this.view === view) {
        this.view = null;
        this.ready = false;
        this.opened = false;
        this.pendingPayload = null;
      }
    });

    this.view = view;
    void wc.loadFile(this.htmlPath).catch(() => {});
    return view;
  }

  private computeFullBounds(): Rectangle {
    if (this.win.isDestroyed()) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    const [rawW, rawH] = this.win.getContentSize();
    return {
      x: 0,
      y: 0,
      width: Math.max(0, Math.round(rawW ?? 0)),
      height: Math.max(0, Math.round(rawH ?? 0)),
    };
  }
}
