import crypto from 'node:crypto';
import fs from 'node:fs';
import {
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
import {
  clearFinishedDownloads,
  computeDockProgress,
  isDangerousDownloadFilename,
  tryConsumeDownloadRateLimit,
  upsertDownload,
  type DownloadRecord,
  type DownloadStatus,
} from '../shared/downloads';
import { normalizePermissionOrigin } from '../shared/permissions';

const PROGRESS_THROTTLE_MS = 120;

export class DownloadManager {
  private readonly getWindow: () => BrowserWindow | null;
  private readonly onChange: (downloads: DownloadRecord[]) => void;
  private targetSession: Session;
  private downloads: DownloadRecord[] = [];
  private readonly activeItems = new Map<string, DownloadItem>();
  private readonly downloadTimestampsByOrigin = new Map<string, number[]>();
  private attached = false;
  private readonly handleWillDownload = (
    _event: Event,
    item: DownloadItem,
    webContents: WebContents,
  ): void => {
    const id = crypto.randomUUID();
    const filename = item.getFilename() || 'download';
    const sourceOrigin =
      normalizePermissionOrigin(webContents?.getURL?.()) ??
      normalizePermissionOrigin(item.getURLChain()?.[0]) ??
      normalizePermissionOrigin(item.getURL()) ??
      'unknown';

    const now = Date.now();
    const originTimestamps = this.downloadTimestampsByOrigin.get(sourceOrigin) ?? [];
    const withinRateLimit = tryConsumeDownloadRateLimit(originTimestamps, now);
    this.downloadTimestampsByOrigin.set(sourceOrigin, originTimestamps);
    const isDangerous = isDangerousDownloadFilename(filename);

    if (!withinRateLimit || isDangerous) {
      item.pause();
      void this.confirmIncomingDownload(sourceOrigin, filename, {
        rateLimited: !withinRateLimit,
        dangerous: isDangerous,
      }).then((allowed) => {
        if (!allowed) {
          try {
            item.cancel();
          } catch {
            // Ignore if already finished/cancelled
          }
          return;
        }
        try {
          if (item.isPaused()) {
            item.resume();
          }
        } catch {
          // Ignore if already finished
        }
      });
    }

    this.activeItems.set(id, item);

    const startedAt = now;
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
    if (isDangerousDownloadFilename(record.filename)) {
      void this.confirmOpenDangerousFile(record);
      return;
    }
    void shell.openPath(record.savePath);
  }

  private async showDialog(
    opts: Electron.MessageBoxOptions,
  ): Promise<Electron.MessageBoxReturnValue> {
    const win = this.getWindow();
    return win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
  }

  private async confirmIncomingDownload(
    sourceOrigin: string,
    filename: string,
    reasons: { rateLimited: boolean; dangerous: boolean },
  ): Promise<boolean> {
    try {
      const title = reasons.dangerous ? 'Potentially Dangerous Download' : 'Multiple Downloads Detected';
      const message = reasons.dangerous
        ? `Keep "${filename}"?`
        : `${sourceOrigin} is attempting to download multiple files.`;
      const details: string[] = [];
      if (reasons.dangerous) {
        details.push(
          `Source: ${sourceOrigin}`,
          'This file type can run code or install software on your computer. Only download files from sources you trust.',
        );
      } else {
        details.push(`File: ${filename}`, 'Allow this additional automatic download?');
      }
      if (reasons.rateLimited && reasons.dangerous) {
        details.push('This site also initiated multiple downloads in a short period.');
      }

      const res = await this.showDialog({
        type: 'warning',
        title,
        message,
        detail: details.join('\n\n'),
        buttons: ['Cancel', 'Download'],
        defaultId: 0,
        cancelId: 0,
      });
      return res.response === 1;
    } catch {
      return false;
    }
  }

  private async confirmOpenDangerousFile(record: DownloadRecord): Promise<void> {
    try {
      const revealLabel = process.platform === 'darwin' ? 'Reveal in Finder' : 'Show in Folder';
      const res = await this.showDialog({
        type: 'warning',
        title: 'Open Executable or Installer?',
        message: `Open "${record.filename}"?`,
        detail:
          'This file type can run code or install software on your computer. Only open files from sources you trust.',
        buttons: ['Cancel', revealLabel, 'Open Anyway'],
        defaultId: 0,
        cancelId: 0,
      });
      if (res.response === 1) {
        shell.showItemInFolder(record.savePath);
      } else if (res.response === 2 && fs.existsSync(record.savePath)) {
        void shell.openPath(record.savePath);
      }
    } catch {
      // Ignore dialog errors
    }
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
