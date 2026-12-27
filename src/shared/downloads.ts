export type DownloadStatus = 'progressing' | 'completed' | 'cancelled' | 'interrupted';

export interface DownloadRecord {
  id: string;
  filename: string;
  url: string;
  savePath: string;
  receivedBytes: number;
  totalBytes: number;
  status: DownloadStatus;
  startedAt: number;
  completedAt?: number;
}

export const MAX_DOWNLOAD_HISTORY = 50;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function computeDockProgress(
  downloads: readonly DownloadRecord[],
): { progress: number; indeterminate: boolean } {
  const active = downloads.filter((d) => d.status === 'progressing');
  if (active.length === 0) {
    return { progress: -1, indeterminate: false };
  }

  let total = 0;
  let received = 0;
  let hasKnownTotal = false;

  for (const d of active) {
    if (d.totalBytes > 0) {
      hasKnownTotal = true;
      total += d.totalBytes;
      received += Math.min(d.receivedBytes, d.totalBytes);
    }
  }

  if (!hasKnownTotal || total <= 0) {
    return { progress: 2, indeterminate: true };
  }

  return {
    progress: Math.max(0.02, Math.min(1, received / total)),
    indeterminate: false,
  };
}

export function upsertDownload(
  list: readonly DownloadRecord[],
  record: DownloadRecord,
  maxItems = MAX_DOWNLOAD_HISTORY,
): DownloadRecord[] {
  const existingIdx = list.findIndex((d) => d.id === record.id);
  if (existingIdx !== -1) {
    const next = list.slice();
    next[existingIdx] = record;
    return next;
  }
  const next = [record, ...list];
  if (next.length > maxItems) {
    next.length = maxItems;
  }
  return next;
}

export function clearFinishedDownloads(list: readonly DownloadRecord[]): DownloadRecord[] {
  return list.filter((d) => d.status === 'progressing');
}

const DANGEROUS_DOWNLOAD_EXTENSIONS = new Set([
  // macOS installers, apps, scripts, profiles
  '.app',
  '.dmg',
  '.pkg',
  '.mpkg',
  '.command',
  '.terminal',
  '.workflow',
  '.action',
  '.scpt',
  '.applescript',
  '.mobileconfig',
  '.inetloc',
  '.webloc',
  // Linux executables, packages, desktop launchers
  '.desktop',
  '.appimage',
  '.run',
  '.bin',
  '.deb',
  '.rpm',
  '.flatpakref',
  '.snap',
  // Cross-platform shell & script files
  '.sh',
  '.bash',
  '.zsh',
  '.csh',
  '.ksh',
  '.fish',
  '.py',
  '.pl',
  '.rb',
  '.jar',
  '.jnlp',
  '.js',
  '.jse',
  '.mjs',
  '.cjs',
  // Windows & disk images
  '.exe',
  '.msi',
  '.msp',
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.vbe',
  '.scr',
  '.com',
  '.hta',
  '.iso',
  '.img',
]);

/**
 * Returns true if the filename has an executable, installer, script, or launcher
 * extension that can execute code or install software when opened.
 */
export function isDangerousDownloadFilename(filename: string): boolean {
  const cleaned = filename.trim().replace(/[.\s]+$/, '').toLowerCase();
  if (!cleaned) return false;
  const lastDot = cleaned.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === cleaned.length - 1) return false;
  const ext = cleaned.slice(lastDot);
  return DANGEROUS_DOWNLOAD_EXTENSIONS.has(ext);
}

export const DOWNLOAD_RATE_LIMIT_WINDOW_MS = 15_000;
export const DOWNLOAD_RATE_LIMIT_MAX = 5;

export function tryConsumeDownloadRateLimit(
  timestamps: number[],
  now: number,
  windowMs = DOWNLOAD_RATE_LIMIT_WINDOW_MS,
  maxDownloads = DOWNLOAD_RATE_LIMIT_MAX,
): boolean {
  while (timestamps.length > 0 && now - (timestamps[0] ?? 0) > windowMs) {
    timestamps.shift();
  }
  if (timestamps.length >= maxDownloads) {
    return false;
  }
  timestamps.push(now);
  return true;
}
