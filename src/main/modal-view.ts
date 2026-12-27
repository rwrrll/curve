import { BrowserWindow, WebContentsView, type Session } from 'electron';
import { IPC, type ModalOpenPayload } from '../shared/types';
import { registerTrustedUiView } from './ipc-auth';

export class ModalController {
  private readonly win: BrowserWindow;
  private readonly preloadPath: string;
  private readonly htmlPath: string;
  private readonly uiSession?: Session;
  private view: WebContentsView | null = null;
  private ready = false;
  private opened = false;
  private pendingPayload: ModalOpenPayload | null = null;

  constructor(win: BrowserWindow, preloadPath: string, htmlPath: string, uiSession?: Session) {
    this.win = win;
    this.preloadPath = preloadPath;
    this.htmlPath = htmlPath;
    this.uiSession = uiSession;
  }

  open(payload: ModalOpenPayload): void {
    if (this.win.isDestroyed()) return;

    const view = this.ensureView();
    this.win.contentView.removeChildView(view);
    this.win.contentView.addChildView(view);

    this.opened = true;
    this.updateBounds();

    if (this.ready && !view.webContents.isDestroyed()) {
      view.webContents.send(IPC.MODAL_OPEN, payload);
      view.webContents.focus();
    } else {
      this.pendingPayload = payload;
    }
  }

  close(): void {
    this.opened = false;
    this.pendingPayload = null;
    if (this.view && !this.win.isDestroyed()) {
      this.win.contentView.removeChildView(this.view);
    }
  }

  isOpen(): boolean {
    return this.opened;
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
      if (this.opened && this.pendingPayload && !view.webContents.isDestroyed()) {
        const payload = this.pendingPayload;
        this.pendingPayload = null;
        view.webContents.send(IPC.MODAL_OPEN, payload);
        view.webContents.focus();
      }
    });

    void view.webContents.loadFile(this.htmlPath);
    this.view = view;
    return view;
  }
}
