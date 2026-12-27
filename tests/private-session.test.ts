import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  countWorkspaceTabs,
  createPrivatePartitionName,
  createPrivateUiPartitionName,
  createPrivateWorkspaceState,
  isEphemeralPartition,
  isSafeInlineFaviconDataUri,
  normalizeFaviconMimeType,
  readBoundedStream,
  resetPrivateWorkspace,
} from '../src/shared/private-session';
import * as ops from '../src/shared/workspace-ops';

describe('private-session helpers', () => {
  it('mints unique non-persistent ephemeral partition names for tabs and UI', () => {
    const p1 = createPrivatePartitionName();
    const p2 = createPrivatePartitionName();
    const ui1 = createPrivateUiPartitionName();
    assert.notEqual(p1, p2);
    assert.notEqual(p1, ui1);
    assert.equal(isEphemeralPartition(p1), true);
    assert.equal(isEphemeralPartition(p2), true);
    assert.equal(isEphemeralPartition(ui1), true);
    assert.equal(p1.startsWith('persist:'), false);
    assert.equal(ui1.startsWith('persist:'), false);
    assert.equal(isEphemeralPartition('persist:private-1'), false);
    assert.equal(isEphemeralPartition(''), false);
  });

  it('validates isolated favicon MIME types and inline data URIs safely', () => {
    assert.equal(normalizeFaviconMimeType('image/png; charset=utf-8'), 'image/png');
    assert.equal(normalizeFaviconMimeType('image/x-icon'), 'image/x-icon');
    assert.equal(normalizeFaviconMimeType('image/jpg'), 'image/jpeg');
    assert.equal(normalizeFaviconMimeType('text/html'), null);
    assert.equal(normalizeFaviconMimeType('application/javascript'), null);

    assert.equal(
      isSafeInlineFaviconDataUri('data:image/png;base64,iVBORw0KGgo='),
      true,
    );
    assert.equal(isSafeInlineFaviconDataUri('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeInlineFaviconDataUri('https://example.com/favicon.ico'), false);
  });

  it('enforces byte limits while streaming and cancels oversized streams immediately', async () => {
    const withinLimit = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5]));
        controller.close();
      },
    });
    const okBytes = await readBoundedStream(withinLimit, 5);
    assert.deepEqual(okBytes, new Uint8Array([1, 2, 3, 4, 5]));

    let pulls = 0;
    let cancelled = false;
    let limitHit = false;
    const oversized = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(64));
      },
      cancel() {
        cancelled = true;
      },
    });
    const rejected = await readBoundedStream(oversized, 100, () => {
      limitHit = true;
    });
    assert.equal(rejected, null);
    assert.equal(limitHit, true);
    assert.equal(cancelled, true);
    assert.ok(pulls <= 3, `Expected stream to abort immediately on overflow, pulled ${pulls} times`);
  });

  it('creates an isolated private workspace with no favorites and distinct numbering', () => {
    const ws = createPrivateWorkspaceState(2, {
      searchEngineUrl: 'https://kagi.com/search?q=%s',
      sidebarWidth: 280,
    });
    assert.equal(ws.favoriteIds.length, 0);
    assert.equal(ws.spaces.length, 1);
    assert.equal(ws.spaces[0]?.title, 'Private #2');
    assert.equal(ws.activeTabId, null);
    assert.equal(ws.searchEngineUrl, 'https://kagi.com/search?q=%s');
    assert.equal(ws.sidebar.width, 280);
    assert.equal(ws.arcPromptDismissed, true);
  });

  it('resets private workspace with reload vs close semantics', () => {
    let ws = createPrivateWorkspaceState(1);
    const t1 = ops.createTab(ws, { url: 'https://a.example.com', title: 'A', activate: true });
    ws = ops.updateTabMetadata(t1.state, t1.tabId, {
      favicon: 'data:image/png;base64,iVBORw0KGgo=',
    });
    const t2 = ops.createTab(ws, { url: 'https://b.example.com', title: 'B', activate: true });
    ws = t2.state;
    assert.equal(countWorkspaceTabs(ws), 2);

    // Reload preserves tabs and activeTabId while clearing cached favicons & listing all tabs to dispose
    const reloaded = resetPrivateWorkspace(ws, 'reload');
    assert.equal(countWorkspaceTabs(reloaded.state), 2);
    assert.equal(reloaded.state.activeTabId, t2.tabId);
    const reloadedT1 = reloaded.state.items[t1.tabId];
    assert.equal(reloadedT1?.type === 'tab' ? reloadedT1.favicon : 'unexpected', undefined);
    assert.deepEqual(reloaded.tabIdsToDispose.sort(), [t1.tabId, t2.tabId].sort());

    // Close wipes all tabs/folders and resets activeTabId to null
    const closed = resetPrivateWorkspace(ws, 'close');
    assert.equal(countWorkspaceTabs(closed.state), 0);
    assert.equal(closed.state.activeTabId, null);
    assert.equal(closed.state.spaces[0]?.unpinnedIds.length, 0);
    assert.equal(closed.state.spaces[0]?.pinnedIds.length, 0);
    assert.deepEqual(closed.tabIdsToDispose.sort(), [t1.tabId, t2.tabId].sort());
  });
});
