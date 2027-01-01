import {
  app,
  dialog,
  Notification,
  session,
  shell,
  type BrowserWindow,
  type DownloadItem,
  type Event,
  type Session,
  type WebContents,
} from 'electron';
import { computeDockProgress, type DownloadRecord } from '../shared/downloads';
import {
  DownloadController,
  type DownloadMessageBoxOptions,
  type DownloadSaveDialogOptions,
} from './download-controller';

export class DownloadManager {
  private readonly getWindow: () => BrowserWindow | null;
  private readonly onChange: (downloads: DownloadRecord[]) => void;
  private readonly controller: DownloadController;
  private targetSession: Session;
  private attached = false;

  private readonly handleWillDownload = (
    _event: Event,
    item: DownloadItem,
    webContents: WebContents,
  ): void => {
    this.controller.handleWillDownload(item, webContents?.getURL?.());
  };

  constructor(
    getWindow: () => BrowserWindow | null,
    onChange: (downloads: DownloadRecord[]) => void,
    targetSession: Session = session.defaultSession,
  ) {
    this.getWindow = getWindow;
    this.onChange = onChange;
    this.targetSession = targetSession;
    this.controller = new DownloadController({
      onChange: (downloads) => {
        this.syncDockProgress(downloads);
        this.onChange(downloads);
      },
      onCompleted: (record) => {
        this.notifyIfBackgrounded(record);
      },
      getDownloadsDir: () => app.getPath('downloads'),
      showMessageBox: (opts) => this.showMessageBox(opts),
      showSaveDialog: (opts) => this.showSaveDialog(opts),
      openPath: (filePath) => {
        void shell.openPath(filePath);
      },
      showItemInFolder: (filePath) => {
        shell.showItemInFolder(filePath);
      },
    });
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;
    this.targetSession.on('will-download', this.handleWillDownload);
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.targetSession.removeListener('will-download', this.handleWillDownload);
    this.controller.cancelAllAndCleanup();
  }

  setSession(nextSession: Session): void {
    const wasAttached = this.attached;
    this.detach();
    this.targetSession = nextSession;
    this.controller.resetForSession();
    if (wasAttached) {
      this.attach();
    }
  }

  getDownloads(): DownloadRecord[] {
    return this.controller.getDownloads();
  }

  cancel(id: string): void {
    this.controller.cancel(id);
  }

  openFile(id: string): void {
    this.controller.openFile(id);
  }

  showInFinder(id: string): void {
    this.controller.showInFinder(id);
  }

  clearFinished(): void {
    this.controller.clearFinished();
  }

  private async showMessageBox(
    opts: DownloadMessageBoxOptions,
  ): Promise<Electron.MessageBoxReturnValue> {
    const win = this.getWindow();
    return win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
  }

  private async showSaveDialog(
    opts: DownloadSaveDialogOptions,
  ): Promise<Electron.SaveDialogReturnValue> {
    const win = this.getWindow();
    return win && !win.isDestroyed()
      ? dialog.showSaveDialog(win, opts)
      : dialog.showSaveDialog(opts);
  }

  private syncDockProgress(downloads: readonly DownloadRecord[]): void {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    const { progress, indeterminate } = computeDockProgress(downloads);
    if (progress < 0) {
      win.setProgressBar(-1);
    } else if (indeterminate) {
      win.setProgressBar(2, { mode: 'indeterminate' });
    } else {
      win.setProgressBar(progress, { mode: 'normal' });
    }
  }

  private notifyIfBackgrounded(record: DownloadRecord): void {
    const win = this.getWindow();
    if (win && !win.isDestroyed() && win.isFocused()) return;
    if (!Notification.isSupported()) return;

    const notif = new Notification({
      title: 'Download Complete',
      body: record.filename,
    });
    notif.on('click', () => {
      if (record.savePath) {
        shell.showItemInFolder(record.savePath);
      }
    });
    notif.show();
  }
}
