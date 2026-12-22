import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clearFinishedDownloads,
  computeDockProgress,
  formatBytes,
  upsertDownload,
  type DownloadRecord,
} from '../src/shared/downloads';

function makeRecord(overrides: Partial<DownloadRecord>): DownloadRecord {
  return {
    id: 'dl-1',
    filename: 'file.zip',
    url: 'https://example.com/file.zip',
    savePath: '/tmp/file.zip',
    receivedBytes: 0,
    totalBytes: 1000,
    status: 'progressing',
    startedAt: 1,
    ...overrides,
  };
}

describe('downloads helpers', () => {
  it('formats byte sizes cleanly', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(1536), '1.5 KB');
    assert.equal(formatBytes(22.4 * 1024 * 1024), '22.4 MB');
    assert.equal(formatBytes(1.5 * 1024 * 1024 * 1024), '1.5 GB');
  });

  it('computes Dock progress across idle, determinate, and indeterminate downloads', () => {
    assert.deepEqual(computeDockProgress([]), { progress: -1, indeterminate: false });
    assert.deepEqual(computeDockProgress([makeRecord({ status: 'completed' })]), {
      progress: -1,
      indeterminate: false,
    });

    const det = computeDockProgress([
      makeRecord({ id: 'a', receivedBytes: 250, totalBytes: 1000 }),
      makeRecord({ id: 'b', receivedBytes: 750, totalBytes: 1000 }),
    ]);
    assert.equal(det.indeterminate, false);
    assert.equal(det.progress, 0.5);

    const indet = computeDockProgress([makeRecord({ id: 'c', receivedBytes: 500, totalBytes: 0 })]);
    assert.deepEqual(indet, { progress: 2, indeterminate: true });
  });

  it('upserts most-recent-first, updates in place, caps history, and clears finished only', () => {
    let list: DownloadRecord[] = [];
    list = upsertDownload(list, makeRecord({ id: '1', filename: 'a.zip' }), 3);
    list = upsertDownload(list, makeRecord({ id: '2', filename: 'b.zip', status: 'completed' }), 3);
    list = upsertDownload(list, makeRecord({ id: '1', filename: 'a.zip', receivedBytes: 500 }), 3);
    assert.deepEqual(
      list.map((d) => [d.id, d.receivedBytes]),
      [
        ['2', 0],
        ['1', 500],
      ],
    );

    list = upsertDownload(list, makeRecord({ id: '3', status: 'progressing' }), 3);
    list = upsertDownload(list, makeRecord({ id: '4', status: 'completed' }), 3);
    assert.equal(list.length, 3);
    assert.equal(list[0]?.id, '4');

    const activeOnly = clearFinishedDownloads(list);
    assert.deepEqual(
      activeOnly.map((d) => d.id),
      ['3'],
    );
  });
});
