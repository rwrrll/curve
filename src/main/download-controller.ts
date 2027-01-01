import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearFinishedDownloads,
  isDangerousDownloadFilename,
  tryConsumeDownloadRateLimit,
  upsertDownload,
  type DownloadRecord,
  type DownloadStatus,
} from '../shared/downloads';
import { normalizePermissionOrigin } from '../shared/permissions';

const DEFAULT_PROGRESS_THROTTLE_MS = 120;
const DEFAULT_MAC_SHEET_SETTLE_MS = 50;

export interface ManagedDownloadItem {
  getFilename(): string;
  getURL(): string;
  getURLChain(): string[];
  getSavePath(): string;
  setSavePath(savePath: string): void;
  getReceivedBytes(): number;
  getTotalBytes(): number;
  pause(): void;
  isPaused(): boolean;
  resume(): void;
  canResume(): boolean;
  cancel(): void;
  on(
    event: 'updated',
    listener: (ev: unknown, state: 'progressing' | 'interrupted') => void,
  ): void;
  once(
    event: 'done',
    listener: (ev: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void,
  ): void;
}

export interface DownloadMessageBoxOptions {
  type?: 'none' | 'info' | 'error' | 'question' | 'warning';
  title?: string;
  message: string;
  detail?: string;
  buttons?: string[];
  defaultId?: number;
  cancelId?: number;
}

export interface DownloadSaveDialogOptions {
  defaultPath?: string;
}

export interface DownloadControllerHost {
  onChange(downloads: DownloadRecord[]): void;
  onCompleted?(record: DownloadRecord): void;
  getDownloadsDir(): string;
  showMessageBox(opts: DownloadMessageBoxOptions): Promise<{ response: number }>;
  showSaveDialog(opts: DownloadSaveDialogOptions): Promise<{ canceled: boolean; filePath?: string }>;
  openPath(filePath: string): void;
  showItemInFolder(filePath: string): void;
  platform?: NodeJS.Platform;
  sheetSettleMs?: number;
  now?: () => number;
  progressThrottleMs?: number;
  moveFile?: (stagingPath: string, finalPath: string) => Promise<void>;
}

interface DownloadEntry {
  readonly id: string;
  readonly item: ManagedDownloadItem;
  readonly url: string;
  readonly stagingPath: string;
  readonly startedAt: number;
  filename: string;
  finalPath: string | null;
  receivedBytes: number;
  totalBytes: number;
  downloadState: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  userApproved: boolean;
  cancelled: boolean;
  finalized: boolean;
  lastEmit: number;
}

export function sanitizeDownloadFilename(raw: string): string {
  const base = path.basename(raw.trim());
  if (!base || base === '.' || base === '..') return 'download';
  return base;
}

export async function unlinkIfExists(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      // Best-effort cleanup
    }
  }
}

export function unlinkIfExistsSync(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // Best-effort cleanup
  }
}

export async function moveStagingFile(stagingPath: string, finalPath: string): Promise<void> {
  if (stagingPath === finalPath) return;
  const destDir = path.dirname(finalPath);
  await fs.promises.mkdir(destDir, { recursive: true });
  try {
    await fs.promises.rename(stagingPath, finalPath);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'EXDEV') {
      throw err;
    }
  }

  // Cross-device move (e.g. saving to an external volume): stage a sibling copy then rename atomically.
  const tmpDest = path.join(destDir, `.curve-copy-${crypto.randomUUID()}.part`);
  try {
    await fs.promises.copyFile(stagingPath, tmpDest);
    await fs.promises.rename(tmpDest, finalPath);
  } catch (err) {
    await unlinkIfExists(tmpDest);
    throw err;
  }
  await unlinkIfExists(stagingPath);
}

export class DownloadController {
  private readonly host: DownloadControllerHost;
  private readonly platform: NodeJS.Platform;
  private readonly sheetSettleMs: number;
  private readonly nowFn: () => number;
  private readonly progressThrottleMs: number;
  private readonly moveFileFn: (stagingPath: string, finalPath: string) => Promise<void>;

  private downloads: DownloadRecord[] = [];
  private readonly activeEntries = new Map<string, DownloadEntry>();
  private readonly downloadTimestampsByOrigin = new Map<string, number[]>();
  private lastSavedDir: string | null = null;
  private dialogQueue: Promise<void> = Promise.resolve();

  constructor(host: DownloadControllerHost) {
    this.host = host;
    this.platform = host.platform ?? process.platform;
    this.sheetSettleMs =
      host.sheetSettleMs ?? (this.platform === 'darwin' ? DEFAULT_MAC_SHEET_SETTLE_MS : 0);
    this.nowFn = host.now ?? (() => Date.now());
    this.progressThrottleMs = host.progressThrottleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
    this.moveFileFn = host.moveFile ?? moveStagingFile;
  }

  handleWillDownload(item: ManagedDownloadItem, sourcePageUrl?: string): string {
    const id = crypto.randomUUID();
    const initialFilename = sanitizeDownloadFilename(item.getFilename() || 'download');
    const sourceOrigin =
      normalizePermissionOrigin(sourcePageUrl) ??
      normalizePermissionOrigin(item.getURLChain()?.[0]) ??
      normalizePermissionOrigin(item.getURL()) ??
      'unknown';

    const now = this.nowFn();
    const originTimestamps = this.downloadTimestampsByOrigin.get(sourceOrigin) ?? [];
    const withinRateLimit = tryConsumeDownloadRateLimit(originTimestamps, now);
    this.downloadTimestampsByOrigin.set(sourceOrigin, originTimestamps);
    const isDangerous = isDangerousDownloadFilename(initialFilename);
    const needsConfirm = !withinRateLimit || isDangerous;

    // Always set an explicit staging save path synchronously inside will-download.
    // Otherwise Electron automatically opens a native NSSavePanel sheet on the window
    // right as our dangerous-download/rate-limit confirmation sheet opens, which causes
    // macOS sheet collisions that leave NSSavePanel stuck offscreen and downloads hung at 100%.
    const stagingDir = this.resolveStagingDir();
    const stagingPath = path.join(stagingDir, `.curve-download-${id}.part`);
    item.setSavePath(stagingPath);

    if (needsConfirm) {
      item.pause();
    }

    const entry: DownloadEntry = {
      id,
      item,
      url: item.getURL(),
      stagingPath,
      startedAt: now,
      filename: initialFilename,
      finalPath: null,
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      downloadState: 'progressing',
      userApproved: false,
      cancelled: false,
      finalized: false,
      lastEmit: 0,
    };

    this.activeEntries.set(id, entry);
    this.emitEntryRecord(entry, 'progressing');

    item.on('updated', (_ev, state) => {
      if (entry.finalized || entry.cancelled) return;
      this.syncProgressFromItem(entry);
      const t = this.nowFn();
      if (state === 'progressing' && t - entry.lastEmit < this.progressThrottleMs) {
        return;
      }
      entry.lastEmit = t;
      const status: DownloadStatus = state === 'interrupted' ? 'interrupted' : 'progressing';
      this.emitEntryRecord(entry, status);
    });

    item.once('done', (_ev, state) => {
      this.syncProgressFromItem(entry);
      entry.downloadState = state;

      if (entry.finalized || entry.cancelled) {
        if (state !== 'completed' || entry.cancelled) {
          void unlinkIfExists(entry.stagingPath);
        }
        return;
      }

      if (state === 'completed') {
        if (entry.userApproved && entry.finalPath) {
          void this.finalizeCompleted(entry);
        } else {
          // Download finished into staging while user is still responding to confirmation/save sheet.
          // Hold completion until the user approves & picks a destination (or cancels).
          this.emitEntryRecord(entry, 'progressing');
        }
      } else {
        const status: DownloadStatus = state === 'cancelled' ? 'cancelled' : 'interrupted';
        void this.abortDownload(entry, status);
      }
    });

    void this.enqueueDialog(async () => {
      if (needsConfirm) {
        if (entry.cancelled || entry.finalized || entry.downloadState === 'cancelled' || entry.downloadState === 'interrupted') {
          return;
        }

        const allowed = await this.confirmIncomingDownload(sourceOrigin, initialFilename, {
          rateLimited: !withinRateLimit,
          dangerous: isDangerous,
        });

        if (entry.cancelled || entry.finalized) {
          return;
        }

        if (!allowed) {
          await this.abortDownload(entry, 'cancelled');
          return;
        }

        try {
          if (item.isPaused() || item.canResume()) {
            item.resume();
          }
        } catch {
          // Ignore if already finished
        }

        await this.waitForSheetSettle();
      }

      if (entry.cancelled || entry.finalized || entry.downloadState === 'cancelled' || entry.downloadState === 'interrupted') {
        return;
      }

      const saveRes = await this.promptSaveDialog(initialFilename);
      if (entry.cancelled || entry.finalized) {
        return;
      }

      if (saveRes.canceled || !saveRes.filePath) {
        await this.abortDownload(entry, 'cancelled');
        return;
      }

      entry.finalPath = saveRes.filePath;
      entry.filename = path.basename(saveRes.filePath) || entry.filename;
      this.lastSavedDir = path.dirname(saveRes.filePath);
      entry.userApproved = true;

      if (entry.downloadState === 'completed') {
        await this.finalizeCompleted(entry);
      } else if (entry.downloadState === 'progressing') {
        this.emitEntryRecord(entry, 'progressing');
      }
    });

    return id;
  }

  getDownloads(): DownloadRecord[] {
    return this.downloads;
  }

  cancel(id: string): void {
    const entry = this.activeEntries.get(id);
    if (!entry || entry.finalized) return;
    entry.cancelled = true;
    void this.abortDownload(entry, 'cancelled');
  }

  openFile(id: string): void {
    const record = this.downloads.find((d) => d.id === id);
    if (!record?.savePath || !fs.existsSync(record.savePath)) return;
    if (isDangerousDownloadFilename(record.filename)) {
      void this.enqueueDialog(() => this.confirmOpenDangerousFile(record));
      return;
    }
    this.host.openPath(record.savePath);
  }

  showInFinder(id: string): void {
    const record = this.downloads.find((d) => d.id === id);
    if (!record?.savePath) return;
    this.host.showItemInFolder(record.savePath);
  }

  clearFinished(): void {
    this.downloads = clearFinishedDownloads(this.downloads);
    this.host.onChange(this.downloads);
  }

  cancelAllAndCleanup(): void {
    for (const entry of this.activeEntries.values()) {
      entry.cancelled = true;
      entry.finalized = true;
      try {
        entry.item.cancel();
      } catch {
        // Ignore already-completed download items
      }
      unlinkIfExistsSync(entry.stagingPath);
    }
    this.activeEntries.clear();
  }

  resetForSession(): void {
    this.cancelAllAndCleanup();
    this.downloads = [];
    this.host.onChange(this.downloads);
  }

  private enqueueDialog<T>(task: () => Promise<T>): Promise<T | undefined> {
    const run = async (): Promise<T | undefined> => {
      try {
        return await task();
      } finally {
        await this.waitForSheetSettle();
      }
    };
    const next = this.dialogQueue.then(run, run);
    this.dialogQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async waitForSheetSettle(): Promise<void> {
    if (this.sheetSettleMs <= 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, this.sheetSettleMs));
  }

  private resolveStagingDir(): string {
    try {
      const dir = this.host.getDownloadsDir();
      if (dir) {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        return dir;
      }
    } catch {
      // Fall back to os.tmpdir()
    }
    return os.tmpdir();
  }

  private resolveDefaultSaveDir(): string {
    if (this.lastSavedDir && fs.existsSync(this.lastSavedDir)) {
      return this.lastSavedDir;
    }
    return this.resolveStagingDir();
  }

  private syncProgressFromItem(entry: DownloadEntry): void {
    try {
      entry.receivedBytes = entry.item.getReceivedBytes();
      entry.totalBytes = entry.item.getTotalBytes();
    } catch {
      // DownloadItem may already be destroyed after done
    }
  }

  private buildRecord(
    entry: DownloadEntry,
    status: DownloadStatus,
    completedAt?: number,
  ): DownloadRecord {
    return {
      id: entry.id,
      filename: entry.filename,
      url: entry.url,
      savePath: status === 'completed' && entry.finalPath ? entry.finalPath : '',
      receivedBytes: entry.receivedBytes,
      totalBytes: entry.totalBytes,
      status,
      startedAt: entry.startedAt,
      ...(completedAt !== undefined ? { completedAt } : {}),
    };
  }

  private emitEntryRecord(
    entry: DownloadEntry,
    status: DownloadStatus,
    completedAt?: number,
  ): DownloadRecord {
    const record = this.buildRecord(entry, status, completedAt);
    this.downloads = upsertDownload(this.downloads, record);
    this.host.onChange(this.downloads);
    return record;
  }

  private async finalizeCompleted(entry: DownloadEntry): Promise<void> {
    if (entry.finalized || entry.cancelled || !entry.finalPath) return;
    entry.finalized = true;
    this.activeEntries.delete(entry.id);

    try {
      await this.moveFileFn(entry.stagingPath, entry.finalPath);
    } catch {
      await unlinkIfExists(entry.stagingPath);
      this.emitEntryRecord(entry, 'interrupted', this.nowFn());
      return;
    }

    const record = this.emitEntryRecord(entry, 'completed', this.nowFn());
    this.host.onCompleted?.(record);
  }

  private async abortDownload(
    entry: DownloadEntry,
    status: 'cancelled' | 'interrupted',
  ): Promise<void> {
    if (entry.finalized) return;
    entry.finalized = true;
    if (status === 'cancelled') {
      entry.cancelled = true;
    }
    this.activeEntries.delete(entry.id);

    try {
      if (entry.downloadState === 'progressing') {
        entry.item.cancel();
      }
    } catch {
      // Ignore if already finished/cancelled
    }

    await unlinkIfExists(entry.stagingPath);
    this.emitEntryRecord(entry, status, this.nowFn());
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

      const res = await this.host.showMessageBox({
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

  private async promptSaveDialog(
    filename: string,
  ): Promise<{ canceled: boolean; filePath?: string }> {
    try {
      const defaultPath = path.join(this.resolveDefaultSaveDir(), filename);
      return await this.host.showSaveDialog({ defaultPath });
    } catch {
      return { canceled: true };
    }
  }

  private async confirmOpenDangerousFile(record: DownloadRecord): Promise<void> {
    try {
      const revealLabel = this.platform === 'darwin' ? 'Reveal in Finder' : 'Show in Folder';
      const res = await this.host.showMessageBox({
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
        this.host.showItemInFolder(record.savePath);
      } else if (res.response === 2 && fs.existsSync(record.savePath)) {
        this.host.openPath(record.savePath);
      }
    } catch {
      // Ignore dialog errors
    }
  }
}
