import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  clearFinishedDownloads,
  computeDockProgress,
  formatBytes,
  isDangerousDownloadFilename,
  tryConsumeDownloadRateLimit,
  upsertDownload,
  type DownloadRecord,
} from '../src/shared/downloads';
import {
  DownloadController,
  moveStagingFile,
  type ManagedDownloadItem,
} from '../src/main/download-controller';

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

  it('detects executable/installer download filenames and ignores benign document types', () => {
    assert.equal(isDangerousDownloadFilename('Curve-0.1.15.dmg'), true);
    assert.equal(isDangerousDownloadFilename('installer.PKG'), true);
    assert.equal(isDangerousDownloadFilename('setup.command'), true);
    assert.equal(isDangerousDownloadFilename('run.sh '), true);
    assert.equal(isDangerousDownloadFilename('payload.exe.'), true);
    assert.equal(isDangerousDownloadFilename('launcher.desktop'), true);
    assert.equal(isDangerousDownloadFilename('Curve.AppImage'), true);
    assert.equal(isDangerousDownloadFilename('report.pdf'), false);
    assert.equal(isDangerousDownloadFilename('photo.png'), false);
    assert.equal(isDangerousDownloadFilename('archive.tar.gz'), false);
    assert.equal(isDangerousDownloadFilename('README'), false);
  });

  it('rate-limits bursts of automatic downloads per origin', () => {
    const timestamps: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      assert.equal(tryConsumeDownloadRateLimit(timestamps, 1_000 + i * 100, 15_000, 5), true);
    }
    assert.equal(tryConsumeDownloadRateLimit(timestamps, 2_000, 15_000, 5), false);
    // Allowed again once window expires
    assert.equal(tryConsumeDownloadRateLimit(timestamps, 17_000, 15_000, 5), true);
  });
});

class FakeDownloadItem implements ManagedDownloadItem {
  filename: string;
  url: string;
  urlChain: string[];
  savePath = '';
  receivedBytes = 0;
  totalBytes: number;
  paused = false;
  cancelled = false;
  destroyed = false;

  private updatedListeners: Array<(ev: unknown, state: 'progressing' | 'interrupted') => void> = [];
  private doneListeners: Array<
    (ev: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void
  > = [];

  constructor(opts: { filename: string; url?: string; totalBytes?: number }) {
    this.filename = opts.filename;
    this.url = opts.url ?? `https://builds.example.com/${opts.filename}`;
    this.urlChain = [this.url];
    this.totalBytes = opts.totalBytes ?? 1024;
  }

  private assertAlive(): void {
    if (this.destroyed) {
      throw new Error('DownloadItem used after being destroyed');
    }
  }

  getFilename(): string {
    this.assertAlive();
    return this.filename;
  }
  getURL(): string {
    this.assertAlive();
    return this.url;
  }
  getURLChain(): string[] {
    this.assertAlive();
    return this.urlChain;
  }
  getSavePath(): string {
    this.assertAlive();
    return this.savePath;
  }
  setSavePath(savePath: string): void {
    this.assertAlive();
    this.savePath = savePath;
  }
  getReceivedBytes(): number {
    this.assertAlive();
    return this.receivedBytes;
  }
  getTotalBytes(): number {
    this.assertAlive();
    return this.totalBytes;
  }
  pause(): void {
    this.assertAlive();
    this.paused = true;
  }
  isPaused(): boolean {
    this.assertAlive();
    return this.paused;
  }
  resume(): void {
    this.assertAlive();
    this.paused = false;
  }
  canResume(): boolean {
    this.assertAlive();
    return this.paused;
  }
  cancel(): void {
    this.assertAlive();
    if (this.cancelled) return;
    this.cancelled = true;
    this.emitDone('cancelled');
  }
  on(
    _event: 'updated',
    listener: (ev: unknown, state: 'progressing' | 'interrupted') => void,
  ): void {
    this.updatedListeners.push(listener);
  }
  once(
    _event: 'done',
    listener: (ev: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void,
  ): void {
    this.doneListeners.push(listener);
  }

  emitProgress(bytes: number): void {
    this.receivedBytes = bytes;
    for (const l of this.updatedListeners) {
      l({}, 'progressing');
    }
  }

  emitDone(
    state: 'completed' | 'cancelled' | 'interrupted',
    payload?: string,
    destroyAfter = false,
  ): void {
    if (state === 'completed') {
      this.receivedBytes = this.totalBytes;
      if (this.savePath) {
        fs.writeFileSync(this.savePath, payload ?? 'binary-payload');
      }
    }
    const listeners = this.doneListeners.splice(0);
    for (const l of listeners) {
      l({}, state);
    }
    if (destroyAfter) {
      this.destroyed = true;
    }
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise<void>((r) => setImmediate(r));
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise<void>((r) => setTimeout(r, 5));
  }
}

describe('DownloadController', () => {
  it('sets a staging savePath synchronously and serializes warning -> save sheet for .dmg downloads', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-dl-test-'));
    try {
      const events: string[] = [];
      let activeDialogs = 0;
      let maxConcurrentDialogs = 0;
      const msgDeferred = deferred<{ response: number }>();
      const saveDeferred = deferred<{ canceled: boolean; filePath?: string }>();
      const completed: DownloadRecord[] = [];

      const controller = new DownloadController({
        onChange: () => {},
        onCompleted: (rec) => completed.push(rec),
        getDownloadsDir: () => tmpDir,
        sheetSettleMs: 0,
        showMessageBox: async () => {
          activeDialogs += 1;
          maxConcurrentDialogs = Math.max(maxConcurrentDialogs, activeDialogs);
          events.push('warning:open');
          const res = await msgDeferred.promise;
          events.push('warning:close');
          activeDialogs -= 1;
          return res;
        },
        showSaveDialog: async () => {
          activeDialogs += 1;
          maxConcurrentDialogs = Math.max(maxConcurrentDialogs, activeDialogs);
          events.push('save:open');
          const res = await saveDeferred.promise;
          events.push('save:close');
          activeDialogs -= 1;
          return res;
        },
        openPath: () => {},
        showItemInFolder: () => {},
      });

      const item = new FakeDownloadItem({
        filename: 'UA_Connect_1_11_2_3961_Mac.dmg',
        totalBytes: 243_654_579,
      });
      const id = controller.handleWillDownload(item, 'https://www.uaudio.com/downloads');

      // Synchronous staging path + pause immediately inside will-download
      assert.ok(item.savePath.startsWith(tmpDir));
      assert.ok(path.basename(item.savePath).startsWith('.curve-download-'));
      assert.equal(item.paused, true);

      await flushMicrotasks();
      // Only warning dialog is open; save dialog must NOT collide with it
      assert.deepEqual(events, ['warning:open']);

      // Approve dangerous download
      msgDeferred.resolve({ response: 1 });
      await flushMicrotasks();
      assert.equal(item.paused, false);
      assert.deepEqual(events, ['warning:open', 'warning:close', 'save:open']);

      // Finish downloading 100% into staging BEFORE the user clicks Save, and destroy native item
      item.emitDone('completed', 'fake-dmg-contents', true);
      await flushMicrotasks();
      const midRecord = controller.getDownloads().find((d) => d.id === id);
      assert.equal(midRecord?.status, 'progressing');
      assert.equal(midRecord?.savePath, '');
      assert.equal(fs.existsSync(item.savePath), true);

      // User confirms Save dialog -> staging file atomically moves to final path
      const finalPath = path.join(tmpDir, 'UA_Connect_1_11_2_3961_Mac.dmg');
      saveDeferred.resolve({ canceled: false, filePath: finalPath });
      await waitFor(
        () => controller.getDownloads().find((d) => d.id === id)?.status === 'completed',
      );

      assert.equal(maxConcurrentDialogs, 1);
      assert.deepEqual(events, ['warning:open', 'warning:close', 'save:open', 'save:close']);
      assert.equal(fs.existsSync(finalPath), true);
      assert.equal(fs.readFileSync(finalPath, 'utf8'), 'fake-dmg-contents');
      assert.equal(fs.existsSync(item.savePath), false);

      const finalRecord = controller.getDownloads().find((d) => d.id === id);
      assert.equal(finalRecord?.status, 'completed');
      assert.equal(finalRecord?.savePath, finalPath);
      assert.equal(completed.length, 1);
      assert.equal(completed[0]?.savePath, finalPath);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('skips save dialog and deletes staging file when dangerous download is rejected', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-dl-test-'));
    try {
      let saveDialogCalls = 0;
      const msgDeferred = deferred<{ response: number }>();

      const controller = new DownloadController({
        onChange: () => {},
        getDownloadsDir: () => tmpDir,
        sheetSettleMs: 0,
        showMessageBox: () => msgDeferred.promise,
        showSaveDialog: async () => {
          saveDialogCalls += 1;
          return { canceled: false, filePath: path.join(tmpDir, 'should-not-run.pkg') };
        },
        openPath: () => {},
        showItemInFolder: () => {},
      });

      const item = new FakeDownloadItem({ filename: 'sketchy.pkg', totalBytes: 64 });
      const id = controller.handleWillDownload(item, 'https://untrusted.example');
      await flushMicrotasks();

      // Simulate tiny file finishing before user clicks Cancel
      item.emitDone('completed', 'tiny-payload', true);
      assert.equal(fs.existsSync(item.savePath), true);

      msgDeferred.resolve({ response: 0 });
      await waitFor(
        () => controller.getDownloads().find((d) => d.id === id)?.status === 'cancelled',
      );

      assert.equal(saveDialogCalls, 0);
      assert.equal(fs.existsSync(item.savePath), false);
      assert.equal(controller.getDownloads().find((d) => d.id === id)?.status, 'cancelled');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('deletes staging file when Save dialog is cancelled after 100% download', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-dl-test-'));
    try {
      const saveDeferred = deferred<{ canceled: boolean; filePath?: string }>();
      const controller = new DownloadController({
        onChange: () => {},
        getDownloadsDir: () => tmpDir,
        sheetSettleMs: 0,
        showMessageBox: async () => ({ response: 1 }),
        showSaveDialog: () => saveDeferred.promise,
        openPath: () => {},
        showItemInFolder: () => {},
      });

      const item = new FakeDownloadItem({ filename: 'archive.zip', totalBytes: 128 });
      const id = controller.handleWillDownload(item, 'https://example.com');
      await flushMicrotasks();

      item.emitDone('completed', 'zip-bytes', true);
      assert.equal(fs.existsSync(item.savePath), true);

      saveDeferred.resolve({ canceled: true });
      await waitFor(
        () => controller.getDownloads().find((d) => d.id === id)?.status === 'cancelled',
      );

      assert.equal(fs.existsSync(item.savePath), false);
      assert.equal(controller.getDownloads().find((d) => d.id === id)?.status, 'cancelled');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serializes dialogs across concurrent downloads so sheets never collide', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-dl-test-'));
    try {
      let activeDialogs = 0;
      let maxConcurrentDialogs = 0;
      const resolvers: Array<() => void> = [];

      const controller = new DownloadController({
        onChange: () => {},
        getDownloadsDir: () => tmpDir,
        sheetSettleMs: 0,
        showMessageBox: async () => {
          activeDialogs += 1;
          maxConcurrentDialogs = Math.max(maxConcurrentDialogs, activeDialogs);
          await new Promise<void>((r) => resolvers.push(r));
          activeDialogs -= 1;
          return { response: 1 };
        },
        showSaveDialog: async (opts) => {
          activeDialogs += 1;
          maxConcurrentDialogs = Math.max(maxConcurrentDialogs, activeDialogs);
          await new Promise<void>((r) => resolvers.push(r));
          activeDialogs -= 1;
          return { canceled: false, filePath: opts.defaultPath };
        },
        openPath: () => {},
        showItemInFolder: () => {},
      });

      const dmg = new FakeDownloadItem({ filename: 'installer.dmg' });
      const zip = new FakeDownloadItem({ filename: 'notes.zip' });
      const id1 = controller.handleWillDownload(dmg, 'https://example.com');
      const id2 = controller.handleWillDownload(zip, 'https://example.com');

      await waitFor(() => activeDialogs === 1 && resolvers.length === 1);
      assert.equal(activeDialogs, 1);

      // Step through: dmg warning -> dmg save -> zip save
      for (let step = 0; step < 3; step += 1) {
        await waitFor(() => resolvers.length > 0);
        const next = resolvers.shift();
        assert.ok(next, `expected dialog resolver at step ${step}`);
        next();
      }

      dmg.emitDone('completed', 'dmg-data');
      zip.emitDone('completed', 'zip-data');
      await waitFor(
        () =>
          controller.getDownloads().find((d) => d.id === id1)?.status === 'completed' &&
          controller.getDownloads().find((d) => d.id === id2)?.status === 'completed',
      );

      assert.equal(maxConcurrentDialogs, 1);
      assert.equal(controller.getDownloads().find((d) => d.id === id1)?.status, 'completed');
      assert.equal(controller.getDownloads().find((d) => d.id === id2)?.status, 'completed');
      assert.equal(fs.readFileSync(path.join(tmpDir, 'installer.dmg'), 'utf8'), 'dmg-data');
      assert.equal(fs.readFileSync(path.join(tmpDir, 'notes.zip'), 'utf8'), 'zip-data');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles user cancellation via dock button while Save dialog is still open', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-dl-test-'));
    try {
      const saveDeferred = deferred<{ canceled: boolean; filePath?: string }>();
      const controller = new DownloadController({
        onChange: () => {},
        getDownloadsDir: () => tmpDir,
        sheetSettleMs: 0,
        showMessageBox: async () => ({ response: 1 }),
        showSaveDialog: () => saveDeferred.promise,
        openPath: () => {},
        showItemInFolder: () => {},
      });

      const item = new FakeDownloadItem({ filename: 'video.mp4' });
      const id = controller.handleWillDownload(item, 'https://example.com');
      await flushMicrotasks();

      controller.cancel(id);
      await waitFor(
        () => controller.getDownloads().find((d) => d.id === id)?.status === 'cancelled',
      );
      assert.equal(item.cancelled, true);
      assert.equal(controller.getDownloads().find((d) => d.id === id)?.status, 'cancelled');

      // Late Save dialog confirmation must be ignored
      const finalPath = path.join(tmpDir, 'video.mp4');
      saveDeferred.resolve({ canceled: false, filePath: finalPath });
      await flushMicrotasks();
      assert.equal(fs.existsSync(finalPath), false);
      assert.equal(controller.getDownloads().find((d) => d.id === id)?.status, 'cancelled');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('pauses rate-limited burst downloads and skips Save dialog when rejected', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-dl-burst-'));
    try {
      let warningCalls = 0;
      let saveCalls = 0;
      let clock = 10_000;
      const controller = new DownloadController({
        onChange: () => {},
        getDownloadsDir: () => tmpDir,
        sheetSettleMs: 0,
        now: () => clock,
        showMessageBox: async () => {
          warningCalls += 1;
          return { response: 0 };
        },
        showSaveDialog: async (opts) => {
          saveCalls += 1;
          return { canceled: false, filePath: opts.defaultPath };
        },
        openPath: () => {},
        showItemInFolder: () => {},
      });

      const items: FakeDownloadItem[] = [];
      for (let i = 0; i < 6; i += 1) {
        clock += 50;
        const item = new FakeDownloadItem({ filename: `file-${i}.txt` });
        items.push(item);
        controller.handleWillDownload(item, 'https://burst.example');
      }

      // First 5 are within rate limit (not paused); 6th is rate-limited (paused)
      for (let i = 0; i < 5; i += 1) {
        assert.equal(items[i]?.paused, false);
      }
      assert.equal(items[5]?.paused, true);

      await waitFor(() => warningCalls === 1);
      await waitFor(() => items[5]?.cancelled === true);
      assert.equal(saveCalls, 5);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('cleans up pending staging files on cancelAllAndCleanup', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-dl-cleanup-'));
    try {
      const saveDeferred = deferred<{ canceled: boolean; filePath?: string }>();
      const controller = new DownloadController({
        onChange: () => {},
        getDownloadsDir: () => tmpDir,
        sheetSettleMs: 0,
        showMessageBox: async () => ({ response: 1 }),
        showSaveDialog: () => saveDeferred.promise,
        openPath: () => {},
        showItemInFolder: () => {},
      });

      const item = new FakeDownloadItem({ filename: 'big.zip' });
      controller.handleWillDownload(item, 'https://example.com');
      await flushMicrotasks();
      item.emitDone('completed', 'staged-bytes');
      assert.equal(fs.existsSync(item.savePath), true);

      controller.cancelAllAndCleanup();
      assert.equal(fs.existsSync(item.savePath), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('moves staging files cleanly across directories', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-dl-move-'));
    try {
      const src = path.join(tmpDir, '.curve-download-1.part');
      const dst = path.join(tmpDir, 'nested', 'output.dmg');
      fs.writeFileSync(src, 'payload-123');
      await moveStagingFile(src, dst);
      assert.equal(fs.existsSync(src), false);
      assert.equal(fs.readFileSync(dst, 'utf8'), 'payload-123');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
