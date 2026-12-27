import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import {
  escapeSqlLike,
  getClearRangeCutoff,
  isRecordableHistoryUrl,
  scoreHistorySuggestion,
  type HistoryClearRange,
  type HistoryEntry,
  type HistorySearchParams,
  type HistorySearchResult,
  type HistorySuggestion,
} from '../shared/history';
import { isSafeInlineFaviconDataUri } from '../shared/private-session';

function sanitizeStoredFavicon(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return isSafeInlineFaviconDataUri(trimmed) ? trimmed : null;
}

const DEFAULT_MAX_ENTRIES = 50_000;
const DEFAULT_COALESCE_WINDOW_MS = 60_000;
const DEFAULT_SEARCH_LIMIT = 150;
const MAX_SEARCH_LIMIT = 500;
const DELETE_BATCH_SIZE = 400;
const MAX_STORED_TITLE_LENGTH = 512;

function sanitizeStoredTitle(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (trimmed.length <= MAX_STORED_TITLE_LENGTH) return trimmed;
  return `${trimmed.slice(0, MAX_STORED_TITLE_LENGTH - 1)}…`;
}

interface RawVisitRow {
  id: number | bigint;
  url: string;
  title: string | null;
  favicon: string | null;
  visited_at: number | bigint;
}

interface RawSuggestionRow {
  url: string;
  title: string | null;
  favicon: string | null;
  last_visited_at: number | bigint;
  visit_count: number | bigint;
}

export interface HistoryStoreOptions {
  maxEntries?: number;
  coalesceWindowMs?: number;
}

export class HistoryStore {
  private readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly maxEntries: number;
  private readonly coalesceWindowMs: number;
  private readonly pruneEveryInserts: number;
  private insertsSincePrune = 0;
  private closed = false;

  constructor(dbPath: string, options?: HistoryStoreOptions) {
    this.dbPath = dbPath;
    this.maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.coalesceWindowMs = Math.max(0, options?.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS);
    this.pruneEveryInserts = Math.min(100, Math.max(1, Math.floor(this.maxEntries / 10)));

    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(dir, 0o700);
      } catch {
        // Ignore chmod errors on unsupported filesystems
      }
    }

    this.db = new DatabaseSync(dbPath);
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(dbPath, 0o600);
      } catch {
        // Ignore chmod errors
      }
    }

    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS history_visits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        favicon TEXT,
        visited_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_history_visits_visited_at
        ON history_visits (visited_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_history_visits_url_visited_at
        ON history_visits (url, visited_at DESC);
    `);
  }

  getFilePath(): string {
    return this.dbPath;
  }

  recordVisit(input: {
    url: string;
    title?: string;
    favicon?: string;
    visitedAt?: number;
  }): number | null {
    if (this.closed) return null;
    const rawUrl = input.url?.trim() ?? '';
    if (!isRecordableHistoryUrl(rawUrl)) return null;

    const visitedAt = Math.floor(input.visitedAt ?? Date.now());
    const cleanTitle = sanitizeStoredTitle(input.title);
    const cleanFavicon = sanitizeStoredFavicon(input.favicon);

    if (this.coalesceWindowMs > 0) {
      const recent = this.db
        .prepare(
          `SELECT id, title, favicon, visited_at
           FROM history_visits
           WHERE url = ?
             AND visited_at >= ?
             AND visited_at <= ?
           ORDER BY visited_at DESC, id DESC
           LIMIT 1`,
        )
        .get(rawUrl, visitedAt - this.coalesceWindowMs, visitedAt + this.coalesceWindowMs) as
        | { id: number | bigint; title: string | null; favicon: string | null; visited_at: number | bigint }
        | undefined;

      if (recent) {
        const id = Number(recent.id);
        const nextVisitedAt = Math.max(Number(recent.visited_at), visitedAt);
        const nextTitle = cleanTitle || recent.title || '';
        const nextFavicon = cleanFavicon ?? recent.favicon ?? null;
        this.db
          .prepare(
            `UPDATE history_visits
             SET title = ?, favicon = ?, visited_at = ?
             WHERE id = ?`,
          )
          .run(nextTitle, nextFavicon, nextVisitedAt, id);
        return id;
      }
    }

    const res = this.db
      .prepare(
        `INSERT INTO history_visits (url, title, favicon, visited_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(rawUrl, cleanTitle, cleanFavicon, visitedAt);

    this.insertsSincePrune += 1;
    if (this.insertsSincePrune >= this.pruneEveryInserts) {
      this.insertsSincePrune = 0;
      this.pruneExcessEntries();
    }

    return Number(res.lastInsertRowid);
  }

  updateVisitMetadata(
    visitId: number,
    patch: { url?: string; title?: string; favicon?: string },
  ): boolean {
    if (this.closed || !Number.isInteger(visitId) || visitId <= 0) return false;
    const cleanTitle = patch.title !== undefined ? sanitizeStoredTitle(patch.title) : undefined;
    const cleanFavicon =
      patch.favicon !== undefined ? sanitizeStoredFavicon(patch.favicon) ?? undefined : undefined;
    if (!cleanTitle && !cleanFavicon) return false;

    const existing = this.db
      .prepare(`SELECT id, url, title, favicon FROM history_visits WHERE id = ?`)
      .get(visitId) as
      | { id: number | bigint; url: string; title: string | null; favicon: string | null }
      | undefined;

    if (!existing) return false;
    if (patch.url && existing.url !== patch.url.trim()) return false;

    const nextTitle = cleanTitle || existing.title || '';
    const nextFavicon = cleanFavicon || existing.favicon || null;

    if (nextTitle === (existing.title ?? '') && nextFavicon === (existing.favicon ?? null)) {
      return false;
    }

    this.db
      .prepare(`UPDATE history_visits SET title = ?, favicon = ? WHERE id = ?`)
      .run(nextTitle, nextFavicon, visitId);
    return true;
  }

  search(params: HistorySearchParams = {}): HistorySearchResult {
    if (this.closed) {
      return { entries: [], totalCount: 0, hasMore: false };
    }

    const whereClauses: string[] = [];
    const args: SQLInputValue[] = [];

    const trimmedQuery = (params.query ?? '').trim();
    if (trimmedQuery.length > 0) {
      const tokens = trimmedQuery.split(/\s+/).filter((t) => t.length > 0);
      for (const token of tokens) {
        const pattern = `%${escapeSqlLike(token)}%`;
        whereClauses.push(`(title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\')`);
        args.push(pattern, pattern);
      }
    }

    if (typeof params.fromMs === 'number' && Number.isFinite(params.fromMs)) {
      whereClauses.push(`visited_at >= ?`);
      args.push(Math.floor(params.fromMs));
    }

    if (typeof params.toMs === 'number' && Number.isFinite(params.toMs)) {
      whereClauses.push(`visited_at <= ?`);
      args.push(Math.floor(params.toMs));
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const limit = Math.max(
      1,
      Math.min(MAX_SEARCH_LIMIT, Math.floor(params.limit ?? DEFAULT_SEARCH_LIMIT)),
    );
    const offset = Math.max(0, Math.floor(params.offset ?? 0));

    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM history_visits ${whereSql}`)
      .get(...args) as { count: number | bigint } | undefined;
    const totalCount = Number(countRow?.count ?? 0);

    const rows = this.db
      .prepare(
        `SELECT id, url, title, favicon, visited_at
         FROM history_visits
         ${whereSql}
         ORDER BY visited_at DESC, id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset) as unknown as RawVisitRow[];

    const entries: HistoryEntry[] = rows.map((row) => {
      const safeFavicon = sanitizeStoredFavicon(row.favicon);
      return {
        id: Number(row.id),
        url: row.url,
        title: row.title ?? '',
        ...(safeFavicon ? { favicon: safeFavicon } : {}),
        visitedAt: Number(row.visited_at),
      };
    });

    return {
      entries,
      totalCount,
      hasMore: offset + entries.length < totalCount,
    };
  }

  searchSuggestions(query: string, limit = 6, now = Date.now()): HistorySuggestion[] {
    if (this.closed || limit <= 0) return [];
    const trimmed = query.trim();
    if (!trimmed) return [];

    const tokens = trimmed.split(/\s+/).filter((t) => t.length > 0);
    if (tokens.length === 0) return [];

    const whereClauses: string[] = [];
    const args: SQLInputValue[] = [];
    for (const token of tokens) {
      const pattern = `%${escapeSqlLike(token)}%`;
      whereClauses.push(`(title LIKE ? ESCAPE '\\' OR url LIKE ? ESCAPE '\\')`);
      args.push(pattern, pattern);
    }

    const candidateLimit = Math.max(limit * 6, 48);
    const rows = this.db
      .prepare(
        `SELECT url, title, favicon, MAX(visited_at) AS last_visited_at, COUNT(*) AS visit_count
         FROM history_visits
         WHERE ${whereClauses.join(' AND ')}
         GROUP BY url
         ORDER BY last_visited_at DESC
         LIMIT ?`,
      )
      .all(...args, candidateLimit) as unknown as RawSuggestionRow[];

    const scored: HistorySuggestion[] = [];
    for (const row of rows) {
      const title = row.title ?? '';
      const lastVisitedAt = Number(row.last_visited_at);
      const visitCount = Number(row.visit_count);
      const score = scoreHistorySuggestion(
        { url: row.url, title, lastVisitedAt, visitCount },
        trimmed,
        now,
      );
      if (score <= 0) continue;
      const safeFavicon = sanitizeStoredFavicon(row.favicon);
      scored.push({
        url: row.url,
        title,
        ...(safeFavicon ? { favicon: safeFavicon } : {}),
        lastVisitedAt,
        visitCount,
        score,
      });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.lastVisitedAt - a.lastVisitedAt;
    });

    return scored.slice(0, limit);
  }

  deleteEntries(ids: readonly number[]): number {
    if (this.closed) return 0;
    const validIds = Array.from(
      new Set(ids.filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0)),
    );
    if (validIds.length === 0) return 0;

    let deleted = 0;
    this.db.exec('BEGIN');
    try {
      for (let i = 0; i < validIds.length; i += DELETE_BATCH_SIZE) {
        const batch = validIds.slice(i, i + DELETE_BATCH_SIZE);
        const placeholders = batch.map(() => '?').join(', ');
        const res = this.db
          .prepare(`DELETE FROM history_visits WHERE id IN (${placeholders})`)
          .run(...batch);
        deleted += Number(res.changes);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return deleted;
  }

  countRange(range: HistoryClearRange, now = Date.now()): number {
    if (this.closed) return 0;
    const cutoff = getClearRangeCutoff(range, now);
    if (cutoff === null) {
      const row = this.db.prepare(`SELECT COUNT(*) AS count FROM history_visits`).get() as
        | { count: number | bigint }
        | undefined;
      return Number(row?.count ?? 0);
    }
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM history_visits WHERE visited_at >= ?`)
      .get(Math.floor(cutoff)) as { count: number | bigint } | undefined;
    return Number(row?.count ?? 0);
  }

  clearRange(range: HistoryClearRange, now = Date.now()): number {
    if (this.closed) return 0;
    const cutoff = getClearRangeCutoff(range, now);
    if (cutoff === null) {
      const res = this.db.prepare(`DELETE FROM history_visits`).run();
      return Number(res.changes);
    }
    const res = this.db
      .prepare(`DELETE FROM history_visits WHERE visited_at >= ?`)
      .run(Math.floor(cutoff));
    return Number(res.changes);
  }

  private pruneExcessEntries(): void {
    const countRow = this.db.prepare(`SELECT COUNT(*) AS count FROM history_visits`).get() as
      | { count: number | bigint }
      | undefined;
    const total = Number(countRow?.count ?? 0);
    const excess = total - this.maxEntries;
    if (excess <= 0) return;

    this.db
      .prepare(
        `DELETE FROM history_visits
         WHERE id IN (
           SELECT id FROM history_visits
           ORDER BY visited_at ASC, id ASC
           LIMIT ?
         )`,
      )
      .run(excess);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
