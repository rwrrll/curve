import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { HistoryStore } from '../src/main/history-store';
import {
  DAY_MS,
  HISTORY_URL,
  HOUR_MS,
  WEEK_MS,
  escapeSqlLike,
  getClearRangeCutoff,
  getDateRangeBounds,
  isHistoryUrl,
  isRecordableHistoryUrl,
  parseLocalDateBound,
  scoreHistorySuggestion,
} from '../src/shared/history';

function withTempStore(
  fn: (store: HistoryStore, dbPath: string) => void,
  options?: { maxEntries?: number; maxFaviconBytes?: number; coalesceWindowMs?: number },
): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-history-test-'));
  const dbPath = path.join(dir, 'history.sqlite');
  const store = new HistoryStore(dbPath, options);
  try {
    fn(store, dbPath);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('history shared helpers', () => {
  it('validates recordable URLs and detects curve://history', () => {
    assert.equal(isRecordableHistoryUrl('https://example.com/path'), true);
    assert.equal(isRecordableHistoryUrl('http://localhost:3000/app'), true);
    assert.equal(isRecordableHistoryUrl('about:blank'), false);
    assert.equal(isRecordableHistoryUrl(HISTORY_URL), false);
    assert.equal(isRecordableHistoryUrl('file:///etc/passwd'), false);
    assert.equal(isRecordableHistoryUrl('https://example.com/\nfoo'), false);
    assert.equal(isRecordableHistoryUrl(''), false);

    assert.equal(isHistoryUrl('curve://history'), true);
    assert.equal(isHistoryUrl('CURVE://HISTORY/'), true);
    assert.equal(isHistoryUrl('https://example.com'), false);
  });

  it('computes clear range cutoffs accurately', () => {
    const now = 1_700_000_000_000;
    assert.equal(getClearRangeCutoff('last-hour', now), now - HOUR_MS);
    assert.equal(getClearRangeCutoff('last-day', now), now - DAY_MS);
    assert.equal(getClearRangeCutoff('last-week', now), now - WEEK_MS);
    assert.equal(getClearRangeCutoff('all', now), null);
  });

  it('parses local date bounds and swaps inverted custom ranges cleanly', () => {
    const start = parseLocalDateBound('2026-12-20', false);
    const end = parseLocalDateBound('2026-12-26', true);
    assert.ok(start !== undefined && end !== undefined && start < end);
    assert.equal(parseLocalDateBound('2026-02-30', false), undefined);
    assert.equal(parseLocalDateBound('not-a-date', false), undefined);

    const normal = getDateRangeBounds('custom', '2026-12-20', '2026-12-26');
    assert.equal(normal.fromMs, start);
    assert.equal(normal.toMs, end);

    const inverted = getDateRangeBounds('custom', '2026-12-26', '2026-12-20');
    assert.equal(inverted.fromMs, start);
    assert.equal(inverted.toMs, end);

    const allBounds = getDateRangeBounds('all');
    assert.deepEqual(allBounds, {});
  });

  it('escapes SQL LIKE wildcards and scores history suggestions by match + frecency', () => {
    assert.equal(escapeSqlLike('100%_test\\path'), '100\\%\\_test\\\\path');

    const now = 1_700_000_000_000;
    const recentExact = scoreHistorySuggestion(
      {
        url: 'https://github.com/curve/browser',
        title: 'GitHub',
        lastVisitedAt: now - 5 * 60_000,
        visitCount: 8,
      },
      'github',
      now,
    );
    const oldSubstring = scoreHistorySuggestion(
      {
        url: 'https://docs.example.com/archive/mygithubnotes',
        title: 'Notes',
        lastVisitedAt: now - 40 * DAY_MS,
        visitCount: 1,
      },
      'github',
      now,
    );
    assert.ok(recentExact > oldSubstring);
    assert.equal(
      scoreHistorySuggestion(
        { url: 'https://example.com', title: 'Example', lastVisitedAt: now, visitCount: 1 },
        'nomatch',
        now,
      ),
      0,
    );
  });
});

describe('HistoryStore (SQLite)', () => {
  it('records visits, coalesces rapid reloads, and updates metadata on the active visit', () => {
    withTempStore((store) => {
      const t0 = 1_700_000_000_000;

      // Skips non-recordable URLs
      assert.equal(store.recordVisit({ url: 'about:blank', visitedAt: t0 }), null);
      assert.equal(store.recordVisit({ url: HISTORY_URL, visitedAt: t0 }), null);

      const id1 = store.recordVisit({
        url: 'https://example.com/docs',
        title: '',
        visitedAt: t0,
      });
      assert.ok(id1 !== null && id1 > 0);

      // Rejects remote http(s) favicon URLs while accepting inline data: URIs
      const inlineFavicon = 'data:image/png;base64,iVBORw0KGgo=';
      assert.equal(
        store.updateVisitMetadata(id1, {
          url: 'https://example.com/docs',
          favicon: 'https://tracker.example.com/favicon.ico',
        }),
        false,
      );
      assert.equal(
        store.updateVisitMetadata(id1, {
          url: 'https://example.com/docs',
          title: 'Example Docs',
          favicon: inlineFavicon,
        }),
        true,
      );

      // Coalesces same URL within 60s window
      const id1Coalesced = store.recordVisit({
        url: 'https://example.com/docs',
        title: 'Example Docs',
        visitedAt: t0 + 15_000,
      });
      assert.equal(id1Coalesced, id1);

      // Separate visit outside the 60s window creates a new row
      const id2 = store.recordVisit({
        url: 'https://example.com/docs',
        title: 'Example Docs',
        visitedAt: t0 + 120_000,
      });
      assert.ok(id2 !== null && id2 !== id1);

      const res = store.search();
      assert.equal(res.totalCount, 2);
      assert.equal(res.entries[0]?.id, id2);
      assert.equal(res.entries[1]?.id, id1);
      assert.equal(res.entries[1]?.title, 'Example Docs');
      assert.equal(res.entries[1]?.favicon, inlineFavicon);
    });
  });

  it('supports multi-token text search, LIKE escaping, and date range filtering', () => {
    withTempStore((store) => {
      const base = 1_700_000_000_000;
      store.recordVisit({
        url: 'https://github.com/openai/docs',
        title: 'API Reference 100%_draft',
        visitedAt: base - 3 * DAY_MS,
      });
      store.recordVisit({
        url: 'https://news.ycombinator.com/item?id=123',
        title: 'Hacker News Discussion',
        visitedAt: base - 1 * DAY_MS,
      });
      store.recordVisit({
        url: 'https://developer.mozilla.org/en-US/docs/Web',
        title: 'MDN Web Docs',
        visitedAt: base - 10 * 60_000,
      });

      // Multi-token AND match across title and URL
      const docsRes = store.search({ query: 'mdn web' });
      assert.equal(docsRes.totalCount, 1);
      assert.equal(docsRes.entries[0]?.title, 'MDN Web Docs');

      // Literal % and _ must not match arbitrary strings
      const literalRes = store.search({ query: '100%_' });
      assert.equal(literalRes.totalCount, 1);
      assert.equal(literalRes.entries[0]?.url, 'https://github.com/openai/docs');

      // Date range filter (inclusive)
      const rangeRes = store.search({
        fromMs: base - 2 * DAY_MS,
        toMs: base - 12 * HOUR_MS,
      });
      assert.equal(rangeRes.totalCount, 1);
      assert.equal(rangeRes.entries[0]?.title, 'Hacker News Discussion');

      // Pagination
      const page1 = store.search({ limit: 2, offset: 0 });
      assert.equal(page1.entries.length, 2);
      assert.equal(page1.hasMore, true);
      const page2 = store.search({ limit: 2, offset: 2 });
      assert.equal(page2.entries.length, 1);
      assert.equal(page2.hasMore, false);
    });
  });

  it('returns deduplicated Command Bar suggestions ranked by frecency', () => {
    withTempStore(
      (store) => {
        const now = 1_700_000_000_000;
        store.recordVisit({
          url: 'https://github.com/org/repo',
          title: 'Org Repo',
          visitedAt: now - 5 * HOUR_MS,
        });
        store.recordVisit({
          url: 'https://github.com/org/repo',
          title: 'Org Repo Updated',
          visitedAt: now - 5 * 60_000,
        });
        store.recordVisit({
          url: 'https://gist.github.com/user/123',
          title: 'Snippet',
          visitedAt: now - 10 * DAY_MS,
        });

        const suggestions = store.searchSuggestions('github', 6, now);
        assert.equal(suggestions.length, 2);
        assert.equal(suggestions[0]?.url, 'https://github.com/org/repo');
        assert.equal(suggestions[0]?.title, 'Org Repo Updated');
        assert.equal(suggestions[0]?.visitCount, 2);
      },
      { coalesceWindowMs: 0 },
    );
  });

  it('deletes selected entries and clears last-hour, last-day, last-week, and all ranges', () => {
    withTempStore(
      (store) => {
        const now = 1_700_000_000_000;
        const id30m = store.recordVisit({
          url: 'https://a.example.com',
          title: '30m ago',
          visitedAt: now - 30 * 60_000,
        })!;
        const id5h = store.recordVisit({
          url: 'https://b.example.com',
          title: '5h ago',
          visitedAt: now - 5 * HOUR_MS,
        })!;
        const id3d = store.recordVisit({
          url: 'https://c.example.com',
          title: '3d ago',
          visitedAt: now - 3 * DAY_MS,
        })!;
        const id14d = store.recordVisit({
          url: 'https://d.example.com',
          title: '14d ago',
          visitedAt: now - 14 * DAY_MS,
        })!;
        const idDeleteMe = store.recordVisit({
          url: 'https://e.example.com',
          title: 'Delete me',
          visitedAt: now - 20 * DAY_MS,
        })!;

        // Delete specific selected entry
        assert.equal(store.deleteEntries([idDeleteMe]), 1);
        assert.equal(store.search().totalCount, 4);

        // Count ranges
        assert.equal(store.countRange('last-hour', now), 1);
        assert.equal(store.countRange('last-day', now), 2);
        assert.equal(store.countRange('last-week', now), 3);
        assert.equal(store.countRange('all', now), 4);

        // Clear last hour -> removes 30m entry only
        assert.equal(store.clearRange('last-hour', now), 1);
        assert.deepEqual(
          store.search().entries.map((e) => e.id),
          [id5h, id3d, id14d],
        );
        assert.ok(id30m > 0);

        // Clear last day -> removes 5h entry
        assert.equal(store.clearRange('last-day', now), 1);
        assert.deepEqual(
          store.search().entries.map((e) => e.id),
          [id3d, id14d],
        );

        // Clear last week -> removes 3d entry
        assert.equal(store.clearRange('last-week', now), 1);
        assert.deepEqual(
          store.search().entries.map((e) => e.id),
          [id14d],
        );

        // Clear all -> removes remaining entries
        assert.equal(store.clearRange('all', now), 1);
        assert.equal(store.search().totalCount, 0);
      },
      { coalesceWindowMs: 0 },
    );
  });

  it('prunes oldest entries when exceeding maxEntries', () => {
    withTempStore(
      (store) => {
        const base = 1_700_000_000_000;
        for (let i = 1; i <= 8; i += 1) {
          store.recordVisit({
            url: `https://example.com/${i}`,
            title: `Page ${i}`,
            visitedAt: base + i * 1000,
          });
        }
        const res = store.search();
        assert.equal(res.totalCount, 5);
        assert.deepEqual(
          res.entries.map((e) => e.title),
          ['Page 8', 'Page 7', 'Page 6', 'Page 5', 'Page 4'],
        );
      },
      { maxEntries: 5, coalesceWindowMs: 0 },
    );
  });

  it('deduplicates favicons by hash, enforces aggregate byte budget, and cleans orphans', () => {
    const iconA = `data:image/png;base64,${'A'.repeat(600)}`;
    const iconB = `data:image/png;base64,${'B'.repeat(600)}`;
    const iconC = `data:image/png;base64,${'C'.repeat(600)}`;

    withTempStore(
      (store) => {
        const base = 1_700_000_000_000;
        // Multiple visits sharing iconA only store one deduplicated favicon row
        const id1 = store.recordVisit({
          url: 'https://a.example/1',
          title: 'A1',
          favicon: iconA,
          visitedAt: base,
        })!;
        const id2 = store.recordVisit({
          url: 'https://a.example/2',
          title: 'A2',
          favicon: iconA,
          visitedAt: base + 1000,
        })!;
        assert.equal(store.getFaviconStats().count, 1);

        // Adding iconB stays within 1500-byte budget
        store.recordVisit({
          url: 'https://b.example/1',
          title: 'B1',
          favicon: iconB,
          visitedAt: base + 2000,
        });
        assert.equal(store.getFaviconStats().count, 2);

        // Adding iconC exceeds 1500-byte budget and evicts least-recently-used iconA
        store.recordVisit({
          url: 'https://c.example/1',
          title: 'C1',
          favicon: iconC,
          visitedAt: base + 3000,
        });
        const stats = store.getFaviconStats();
        assert.equal(stats.count, 2);
        assert.ok(stats.totalBytes <= 1500);

        const entries = store.search().entries;
        assert.equal(entries.find((e) => e.id === id1)?.favicon, undefined);
        assert.equal(entries.find((e) => e.id === id2)?.favicon, undefined);
        assert.equal(entries.find((e) => e.url === 'https://c.example/1')?.favicon, iconC);

        // Clearing all history removes all orphaned favicons
        store.clearRange('all');
        assert.deepEqual(store.getFaviconStats(), { count: 0, totalBytes: 0 });
      },
      { maxFaviconBytes: 1500, coalesceWindowMs: 0 },
    );
  });
});
