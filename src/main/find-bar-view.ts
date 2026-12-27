import { BrowserWindow, WebContentsView, type Rectangle, type Session } from 'electron';
import { IPC, type FindResultPayload } from '../shared/types';
import { registerTrustedUiView } from './ipc-auth';

const FIND_BAR_WIDTH = 404;
const FIND_BAR_HEIGHT = 96;

export class FindBarController {
  private readonly win: BrowserWindow;
  private readonly preloadPath: string;
  private readonly htmlPath: string;
  private readonly uiSession?: Session;
  private view: WebContentsView | null = null;
  private ready = false;
  private opened = false;
  private pendingInitialQuery: string | null = null;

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

  open(anchorBounds: Rectangle, initialQuery = ''): void {
    if (this.win.isDestroyed()) return;

    const view = this.ensureView();
    this.win.contentView.removeChildView(view);
    this.win.contentView.addChildView(view);

    this.opened = true;
    view.setBounds(this.computeBounds(anchorBounds));

    if (this.ready && !view.webContents.isDestroyed()) {
      this.pendingInitialQuery = null;
      view.webContents.send(IPC.FIND_OPEN, initialQuery);
      view.webContents.focus();
    } else {
      this.pendingInitialQuery = initialQuery;
    }
  }

  close(): void {
    if (this.view && this.opened) {
      if (!this.win.isDestroyed()) {
        this.win.contentView.removeChildView(this.view);
      }
      this.opened = false;
      this.pendingInitialQuery = null;
    }
  }

  isOpen(): boolean {
    return this.opened;
  }

  updateBounds(anchorBounds: Rectangle): void {
    if (this.view && this.opened && !this.win.isDestroyed() && !this.view.webContents.isDestroyed()) {
      this.view.setBounds(this.computeBounds(anchorBounds));
    }
  }

  sendResult(result: FindResultPayload): void {
    if (this.view && this.opened && this.ready && !this.view.webContents.isDestroyed()) {
      this.view.webContents.send(IPC.FIND_RESULT, result);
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
    this.pendingInitialQuery = null;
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
      if (this.opened && this.pendingInitialQuery !== null && !wc.isDestroyed()) {
        const query = this.pendingInitialQuery;
        this.pendingInitialQuery = null;
        wc.send(IPC.FIND_OPEN, query);
        wc.focus();
      }
    });

    wc.on('destroyed', () => {
      if (this.view === view) {
        this.view = null;
        this.ready = false;
        this.opened = false;
        this.pendingInitialQuery = null;
      }
    });

    this.view = view;
    void wc.loadFile(this.htmlPath).catch(() => {});
    return view;
  }

  private computeBounds(anchorBounds: Rectangle): Rectangle {
    const x = Math.round(
      Math.max(anchorBounds.x + 8, anchorBounds.x + anchorBounds.width - FIND_BAR_WIDTH - 14)
    );
    const y = Math.round(anchorBounds.y + 10);
    const width = Math.round(Math.min(FIND_BAR_WIDTH, Math.max(200, anchorBounds.width - 16)));
    return {
      x,
      y,
      width,
      height: FIND_BAR_HEIGHT,
    };
  }
}
