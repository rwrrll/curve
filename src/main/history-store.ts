import crypto from 'node:crypto';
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
const DEFAULT_MAX_FAVICON_BYTES = 16 * 1024 * 1024;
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
  maxFaviconBytes?: number;
  coalesceWindowMs?: number;
}

export class HistoryStore {
  private readonly dbPath: string;
  private readonly db: DatabaseSync;
  private readonly maxEntries: number;
  private readonly maxFaviconBytes: number;
  private readonly coalesceWindowMs: number;
  private readonly pruneEveryInserts: number;
  private insertsSincePrune = 0;
  private closed = false;

  constructor(dbPath: string, options?: HistoryStoreOptions) {
    this.dbPath = dbPath;
    this.maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.maxFaviconBytes = Math.max(1024, options?.maxFaviconBytes ?? DEFAULT_MAX_FAVICON_BYTES);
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
      CREATE TABLE IF NOT EXISTS history_favicons (
        hash TEXT PRIMARY KEY,
        data_uri TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_history_favicons_last_used_at
        ON history_favicons (last_used_at ASC);
      CREATE TABLE IF NOT EXISTS history_visits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        favicon TEXT,
        favicon_hash TEXT,
        visited_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_history_visits_visited_at
        ON history_visits (visited_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_history_visits_url_visited_at
        ON history_visits (url, visited_at DESC);
    `);

    const cols = this.db.prepare(`PRAGMA table_info(history_visits)`).all() as Array<{
      name?: string;
    }>;
    if (!cols.some((c) => c.name === 'favicon_hash')) {
      this.db.exec(`ALTER TABLE history_visits ADD COLUMN favicon_hash TEXT`);
    }
    this.db.exec(
      `CREATE INDEX IF NOT EXISTS idx_history_visits_favicon_hash ON history_visits (favicon_hash)`,
    );
    this.migrateLegacyInlineFavicons();
  }

  private migrateLegacyInlineFavicons(): void {
    const legacyRows = this.db
      .prepare(
        `SELECT id, favicon, visited_at
         FROM history_visits
         WHERE favicon IS NOT NULL AND favicon != '' AND favicon_hash IS NULL`,
      )
      .all() as Array<{ id: number | bigint; favicon: string; visited_at: number | bigint }>;
    if (legacyRows.length === 0) return;

    this.db.exec('BEGIN');
    try {
      const updateStmt = this.db.prepare(
        `UPDATE history_visits SET favicon = NULL, favicon_hash = ? WHERE id = ?`,
      );
      for (const row of legacyRows) {
        const clean = sanitizeStoredFavicon(row.favicon);
        const hash = clean ? this.storeFaviconInternal(clean, Number(row.visited_at)) : null;
        updateStmt.run(hash, Number(row.id));
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this.enforceFaviconBudget(null);
  }

  private storeFaviconInternal(cleanDataUri: string, usedAt: number): string {
    const hash = crypto.createHash('sha256').update(cleanDataUri).digest('hex');
    const byteSize = Buffer.byteLength(cleanDataUri, 'utf8');
    this.db
      .prepare(
        `INSERT INTO history_favicons (hash, data_uri, byte_size, last_used_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(hash) DO UPDATE SET last_used_at = MAX(last_used_at, excluded.last_used_at)`,
      )
      .run(hash, cleanDataUri, byteSize, usedAt);
    return hash;
  }

  private storeFavicon(cleanDataUri: string | null, usedAt: number): string | null {
    if (!cleanDataUri) return null;
    const hash = this.storeFaviconInternal(cleanDataUri, usedAt);
    this.enforceFaviconBudget(hash);
    return hash;
  }

  private enforceFaviconBudget(protectedHash: string | null): void {
    const sumRow = this.db
      .prepare(`SELECT COALESCE(SUM(byte_size), 0) AS total FROM history_favicons`)
      .get() as { total: number | bigint } | undefined;
    let totalBytes = Number(sumRow?.total ?? 0);
    if (totalBytes <= this.maxFaviconBytes) return;

    const candidates = this.db
      .prepare(
        `SELECT hash, byte_size
         FROM history_favicons
         ORDER BY last_used_at ASC`,
      )
      .all() as Array<{ hash: string; byte_size: number | bigint }>;

    const evictHashes: string[] = [];
    for (const row of candidates) {
      if (totalBytes <= this.maxFaviconBytes) break;
      if (row.hash === protectedHash) continue;
      evictHashes.push(row.hash);
      totalBytes -= Number(row.byte_size);
    }

    if (evictHashes.length === 0) return;

    this.db.exec('BEGIN');
    try {
      const clearVisitStmt = this.db.prepare(
        `UPDATE history_visits SET favicon_hash = NULL WHERE favicon_hash = ?`,
      );
      const deleteFaviconStmt = this.db.prepare(`DELETE FROM history_favicons WHERE hash = ?`);
      for (const h of evictHashes) {
        clearVisitStmt.run(h);
        deleteFaviconStmt.run(h);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private pruneOrphanedFavicons(): void {
    this.db
      .prepare(
        `DELETE FROM history_favicons
         WHERE hash NOT IN (
           SELECT DISTINCT favicon_hash FROM history_visits WHERE favicon_hash IS NOT NULL
         )`,
      )
      .run();
  }

  getFaviconStats(): { count: number; totalBytes: number } {
    if (this.closed) return { count: 0, totalBytes: 0 };
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(byte_size), 0) AS totalBytes FROM history_favicons`,
      )
      .get() as { count: number | bigint; totalBytes: number | bigint } | undefined;
    return {
      count: Number(row?.count ?? 0),
      totalBytes: Number(row?.totalBytes ?? 0),
    };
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
    const faviconHash = this.storeFavicon(cleanFavicon, visitedAt);

    if (this.coalesceWindowMs > 0) {
      const recent = this.db
        .prepare(
          `SELECT id, title, favicon_hash, visited_at
           FROM history_visits
           WHERE url = ?
             AND visited_at >= ?
             AND visited_at <= ?
           ORDER BY visited_at DESC, id DESC
           LIMIT 1`,
        )
        .get(rawUrl, visitedAt - this.coalesceWindowMs, visitedAt + this.coalesceWindowMs) as
        | { id: number | bigint; title: string | null; favicon_hash: string | null; visited_at: number | bigint }
        | undefined;

      if (recent) {
        const id = Number(recent.id);
        const nextVisitedAt = Math.max(Number(recent.visited_at), visitedAt);
        const nextTitle = cleanTitle || recent.title || '';
        const nextFaviconHash = faviconHash ?? recent.favicon_hash ?? null;
        this.db
          .prepare(
            `UPDATE history_visits
             SET title = ?, favicon = NULL, favicon_hash = ?, visited_at = ?
             WHERE id = ?`,
          )
          .run(nextTitle, nextFaviconHash, nextVisitedAt, id);
        return id;
      }
    }

    const res = this.db
      .prepare(
        `INSERT INTO history_visits (url, title, favicon, favicon_hash, visited_at)
         VALUES (?, ?, NULL, ?, ?)`,
      )
      .run(rawUrl, cleanTitle, faviconHash, visitedAt);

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
      .prepare(`SELECT id, url, title, favicon_hash, visited_at FROM history_visits WHERE id = ?`)
      .get(visitId) as
      | {
          id: number | bigint;
          url: string;
          title: string | null;
          favicon_hash: string | null;
          visited_at: number | bigint;
        }
      | undefined;

    if (!existing) return false;
    if (patch.url && existing.url !== patch.url.trim()) return false;

    const nextTitle = cleanTitle || existing.title || '';
    const nextFaviconHash = cleanFavicon
      ? this.storeFavicon(cleanFavicon, Number(existing.visited_at))
      : existing.favicon_hash ?? null;

    if (
      nextTitle === (existing.title ?? '') &&
      nextFaviconHash === (existing.favicon_hash ?? null)
    ) {
      return false;
    }

    this.db
      .prepare(`UPDATE history_visits SET title = ?, favicon = NULL, favicon_hash = ? WHERE id = ?`)
      .run(nextTitle, nextFaviconHash, visitId);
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
        `SELECT v.id, v.url, v.title, COALESCE(f.data_uri, v.favicon) AS favicon, v.visited_at
         FROM history_visits v
         LEFT JOIN history_favicons f ON f.hash = v.favicon_hash
         ${whereSql}
         ORDER BY v.visited_at DESC, v.id DESC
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
        `SELECT v.url, v.title, COALESCE(f.data_uri, v.favicon) AS favicon,
                MAX(v.visited_at) AS last_visited_at, COUNT(*) AS visit_count
         FROM history_visits v
         LEFT JOIN history_favicons f ON f.hash = v.favicon_hash
         WHERE ${whereClauses.join(' AND ')}
         GROUP BY v.url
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

    if (deleted > 0) {
      this.pruneOrphanedFavicons();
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
      this.db.prepare(`DELETE FROM history_favicons`).run();
      return Number(res.changes);
    }
    const res = this.db
      .prepare(`DELETE FROM history_visits WHERE visited_at >= ?`)
      .run(Math.floor(cutoff));
    if (Number(res.changes) > 0) {
      this.pruneOrphanedFavicons();
    }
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
    this.pruneOrphanedFavicons();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
