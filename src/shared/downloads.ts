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
