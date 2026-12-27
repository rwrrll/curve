import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  Notification,
  session,
  shell,
  type BrowserWindow,
  type DownloadItem,
  type Event,
  type Session,
} from 'electron';
import {
  clearFinishedDownloads,
  computeDockProgress,
  upsertDownload,
  type DownloadRecord,
  type DownloadStatus,
} from '../shared/downloads';

const PROGRESS_THROTTLE_MS = 120;

export class DownloadManager {
  private readonly getWindow: () => BrowserWindow | null;
  private readonly onChange: (downloads: DownloadRecord[]) => void;
  private targetSession: Session;
  private downloads: DownloadRecord[] = [];
  private readonly activeItems = new Map<string, DownloadItem>();
  private attached = false;
  private readonly handleWillDownload = (_event: Event, item: DownloadItem): void => {
    const id = crypto.randomUUID();
    this.activeItems.set(id, item);

    const startedAt = Date.now();
    let lastEmit = 0;

    const makeRecord = (status: DownloadStatus, completedAt?: number): DownloadRecord => ({
      id,
      filename: item.getFilename() || 'download',
      url: item.getURL(),
      savePath: item.getSavePath(),
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      status,
      startedAt,
      ...(completedAt !== undefined ? { completedAt } : {}),
    });

    this.downloads = upsertDownload(this.downloads, makeRecord('progressing'));
    this.emitChange();

    item.on('updated', (_ev, state) => {
      const now = Date.now();
      if (state === 'progressing' && now - lastEmit < PROGRESS_THROTTLE_MS) {
        return;
      }
      lastEmit = now;
      const status: DownloadStatus = state === 'interrupted' ? 'interrupted' : 'progressing';
      this.downloads = upsertDownload(this.downloads, makeRecord(status));
      this.emitChange();
    });

    item.once('done', (_ev, state) => {
      this.activeItems.delete(id);
      const status: DownloadStatus =
        state === 'completed'
          ? 'completed'
          : state === 'cancelled'
            ? 'cancelled'
            : 'interrupted';
      const record = makeRecord(status, Date.now());
      this.downloads = upsertDownload(this.downloads, record);
      this.emitChange();

      if (status === 'completed') {
        this.notifyIfBackgrounded(record);
      }
    });
  };

  constructor(
    getWindow: () => BrowserWindow | null,
    onChange: (downloads: DownloadRecord[]) => void,
    targetSession: Session = session.defaultSession,
  ) {
    this.getWindow = getWindow;
    this.onChange = onChange;
    this.targetSession = targetSession;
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
    for (const item of this.activeItems.values()) {
      try {
        item.cancel();
      } catch {
        // Ignore already-completed download items
      }
    }
    this.activeItems.clear();
  }

  setSession(nextSession: Session): void {
    const wasAttached = this.attached;
    this.detach();
    this.targetSession = nextSession;
    this.downloads = [];
    if (wasAttached) {
      this.attach();
    }
    this.emitChange();
  }

  getDownloads(): DownloadRecord[] {
    return this.downloads;
  }

  cancel(id: string): void {
    const item = this.activeItems.get(id);
    if (item) {
      item.cancel();
    }
  }

  openFile(id: string): void {
    const record = this.downloads.find((d) => d.id === id);
    if (!record?.savePath || !fs.existsSync(record.savePath)) return;
    void shell.openPath(record.savePath);
  }

  showInFinder(id: string): void {
    const record = this.downloads.find((d) => d.id === id);
    if (!record?.savePath) return;
    shell.showItemInFolder(record.savePath);
  }

  clearFinished(): void {
    this.downloads = clearFinishedDownloads(this.downloads);
    this.emitChange();
  }

  private emitChange(): void {
    this.syncDockProgress();
    this.onChange(this.downloads);
  }

  private syncDockProgress(): void {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    const { progress, indeterminate } = computeDockProgress(this.downloads);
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
