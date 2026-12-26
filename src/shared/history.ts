import { getDisplayHost } from './url-utils';

export const HISTORY_URL = 'curve://history';

export function isHistoryUrl(rawUrl: string): boolean {
  const normalized = rawUrl.trim().toLowerCase().replace(/\/+$/, '');
  return normalized === HISTORY_URL;
}

export type HistoryClearRange = 'last-hour' | 'last-day' | 'last-week' | 'all';

export type HistoryDatePreset = 'all' | 'today' | '7d' | '30d' | 'custom';

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
  favicon?: string;
  visitedAt: number;
}

export interface HistorySuggestion {
  url: string;
  title: string;
  favicon?: string;
  lastVisitedAt: number;
  visitCount: number;
  score: number;
}

export interface HistorySearchParams {
  query?: string;
  fromMs?: number;
  toMs?: number;
  limit?: number;
  offset?: number;
}

export interface HistorySearchResult {
  entries: HistoryEntry[];
  totalCount: number;
  hasMore: boolean;
}

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const WEEK_MS = 7 * DAY_MS;

const ALLOWED_HISTORY_PROTOCOLS: Record<string, true> = {
  'http:': true,
  'https:': true,
};

/**
 * Only record real http(s) page visits; skip about:blank, file:, chrome:, etc.
 */
export function isRecordableHistoryUrl(rawUrl: string): boolean {
  if (!rawUrl || /[\u0000-\u001f\u007f]/.test(rawUrl)) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return Boolean(ALLOWED_HISTORY_PROTOCOLS[parsed.protocol] && parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Returns the inclusive lower-bound timestamp (ms) for clearing history by range,
 * or `null` when clearing all history.
 */
export function getClearRangeCutoff(range: HistoryClearRange, now = Date.now()): number | null {
  switch (range) {
    case 'last-hour':
      return now - HOUR_MS;
    case 'last-day':
      return now - DAY_MS;
    case 'last-week':
      return now - WEEK_MS;
    case 'all':
      return null;
  }
}

export function getClearRangeLabel(range: HistoryClearRange): string {
  switch (range) {
    case 'last-hour':
      return 'the last hour';
    case 'last-day':
      return 'the last 24 hours';
    case 'last-week':
      return 'the last 7 days';
    case 'all':
      return 'all time';
  }
}

/**
 * Parses a local calendar date string ("YYYY-MM-DD") into start-of-day or end-of-day
 * Unix epoch milliseconds in the user's local timezone.
 */
export function parseLocalDateBound(dateStr: string, endOfDay: boolean): number | undefined {
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return undefined;
  }
  const date = endOfDay
    ? new Date(year, month - 1, day, 23, 59, 59, 999)
    : new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return undefined;
  }
  return date.getTime();
}

export function getDateRangeBounds(
  preset: HistoryDatePreset,
  customFromDate?: string,
  customToDate?: string,
  now = Date.now(),
): { fromMs?: number; toMs?: number } {
  if (preset === 'all') {
    return {};
  }

  if (preset === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return { fromMs: start.getTime() };
  }

  if (preset === '7d') {
    const start = new Date(now - 6 * DAY_MS);
    start.setHours(0, 0, 0, 0);
    return { fromMs: start.getTime() };
  }

  if (preset === '30d') {
    const start = new Date(now - 29 * DAY_MS);
    start.setHours(0, 0, 0, 0);
    return { fromMs: start.getTime() };
  }

  // Custom date range
  let fromMs = customFromDate ? parseLocalDateBound(customFromDate, false) : undefined;
  let toMs = customToDate ? parseLocalDateBound(customToDate, true) : undefined;

  // If the user enters inverted dates, swap cleanly so results still work
  if (fromMs !== undefined && toMs !== undefined && fromMs > toMs) {
    const swappedFrom = customToDate ? parseLocalDateBound(customToDate, false) : undefined;
    const swappedTo = customFromDate ? parseLocalDateBound(customFromDate, true) : undefined;
    fromMs = swappedFrom;
    toMs = swappedTo;
  }

  return {
    ...(fromMs !== undefined ? { fromMs } : {}),
    ...(toMs !== undefined ? { toMs } : {}),
  };
}

/**
 * Escapes SQL LIKE wildcards (%, _, \) for use with `ESCAPE '\'`.
 */
export function escapeSqlLike(token: string): string {
  return token.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function isBoundaryChar(ch: string): boolean {
  return (
    ch === ' ' ||
    ch === '\t' ||
    ch === '-' ||
    ch === '_' ||
    ch === '/' ||
    ch === '.' ||
    ch === ':' ||
    ch === '?' ||
    ch === '&' ||
    ch === '#'
  );
}

function scoreFieldMatch(text: string, needle: string): number {
  if (!text || !needle) return 0;
  const hay = text.toLowerCase();

  if (hay === needle) return 120;
  if (hay.startsWith(needle)) return 95;

  let idx = hay.indexOf(needle);
  if (idx === -1) return 0;

  while (idx !== -1) {
    if (idx === 0 || isBoundaryChar(hay.charAt(idx - 1))) {
      return 75;
    }
    idx = hay.indexOf(needle, idx + 1);
  }

  return 50;
}

/**
 * Scores a history URL candidate for Command Bar autocomplete using
 * text match quality + recency + visit frequency (frecency).
 */
export function scoreHistorySuggestion(
  candidate: { url: string; title: string; lastVisitedAt: number; visitCount: number },
  rawQuery: string,
  now = Date.now(),
): number {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return 0;

  const displayHost = getDisplayHost(candidate.url);
  const fields: Array<{ text: string; weight: number }> = [
    { text: candidate.title, weight: 1.15 },
    { text: displayHost, weight: 1.1 },
    { text: candidate.url, weight: 0.9 },
  ];

  let matchScore = 0;
  for (const field of fields) {
    const s = scoreFieldMatch(field.text, query) * field.weight;
    if (s > matchScore) matchScore = s;
  }

  const tokens = query.split(/\s+/).filter((t) => t.length > 0);
  if (matchScore === 0 && tokens.length > 1) {
    let sum = 0;
    let allMatched = true;
    for (const token of tokens) {
      let best = 0;
      for (const field of fields) {
        const s = scoreFieldMatch(field.text, token) * field.weight;
        if (s > best) best = s;
      }
      if (best === 0) {
        allMatched = false;
        break;
      }
      sum += best;
    }
    if (allMatched) {
      matchScore = (sum / tokens.length) * 0.85;
    }
  }

  if (matchScore <= 0) return 0;

  const ageHours = Math.max(0, (now - candidate.lastVisitedAt) / HOUR_MS);
  const recencyBonus =
    ageHours <= 1 ? 24 : ageHours <= 24 ? 18 : ageHours <= 24 * 7 ? 12 : ageHours <= 24 * 30 ? 6 : 2;
  const frequencyBonus = Math.min(20, Math.log2(Math.max(1, candidate.visitCount) + 1) * 6);

  return matchScore + recencyBonus + frequencyBonus;
}

export function formatRelativeVisitTime(visitedAt: number, now = Date.now()): string {
  const diffMs = Math.max(0, now - visitedAt);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  const date = new Date(visitedAt);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function getHistoryDayKey(visitedAt: number): string {
  const d = new Date(visitedAt);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatHistoryDayLabel(visitedAt: number, now = Date.now()): string {
  const todayKey = getHistoryDayKey(now);
  const yesterdayKey = getHistoryDayKey(now - DAY_MS);
  const entryKey = getHistoryDayKey(visitedAt);

  const d = new Date(visitedAt);
  const full = d.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}),
  });

  if (entryKey === todayKey) return `Today — ${full}`;
  if (entryKey === yesterdayKey) return `Yesterday — ${full}`;
  return full;
}

export function formatHistoryClockTime(visitedAt: number): string {
  return new Date(visitedAt).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}
