import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  countWorkspaceTabs,
  createPrivatePartitionName,
  createPrivateUiPartitionName,
  createPrivateWorkspaceState,
  isAllowedFaviconFetchUrl,
  isEphemeralPartition,
  isPrivateOrLoopbackHost,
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

  it('detects private/loopback/link-local hosts and guards favicon fetches against SSRF & downgrades', () => {
    assert.equal(isPrivateOrLoopbackHost('localhost'), true);
    assert.equal(isPrivateOrLoopbackHost('app.localhost'), true);
    assert.equal(isPrivateOrLoopbackHost('printer.local'), true);
    assert.equal(isPrivateOrLoopbackHost('127.0.0.1'), true);
    assert.equal(isPrivateOrLoopbackHost('10.0.0.1'), true);
    assert.equal(isPrivateOrLoopbackHost('172.16.5.1'), true);
    assert.equal(isPrivateOrLoopbackHost('192.168.1.10'), true);
    assert.equal(isPrivateOrLoopbackHost('169.254.169.254'), true);
    assert.equal(isPrivateOrLoopbackHost('100.64.0.1'), true);
    assert.equal(isPrivateOrLoopbackHost('::1'), true);
    assert.equal(isPrivateOrLoopbackHost('[::1]'), true);
    assert.equal(isPrivateOrLoopbackHost('fc00::1'), true);
    assert.equal(isPrivateOrLoopbackHost('fe80::1'), true);
    assert.equal(isPrivateOrLoopbackHost('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateOrLoopbackHost('::ffff:7f00:1'), true);
    assert.equal(isPrivateOrLoopbackHost('example.com'), false);
    assert.equal(isPrivateOrLoopbackHost('1.1.1.1'), false);

    // Same-origin (including localhost dev servers) allowed
    assert.equal(
      isAllowedFaviconFetchUrl('http://127.0.0.1:3000/favicon.ico', 'http://127.0.0.1:3000/app'),
      true,
    );
    assert.equal(
      isAllowedFaviconFetchUrl('https://cdn.example.com/icon.png', 'https://app.example.com/page'),
      true,
    );

    // Cross-origin SSRF to loopback/private/metadata blocked
    assert.equal(
      isAllowedFaviconFetchUrl('http://127.0.0.1:8080/admin', 'https://evil.example/'),
      false,
    );
    assert.equal(
      isAllowedFaviconFetchUrl('http://127.0.0.1:8080/admin', 'http://evil.example/'),
      false,
    );
    assert.equal(
      isAllowedFaviconFetchUrl('http://169.254.169.254/latest/meta-data/', 'http://evil.example/'),
      false,
    );
    assert.equal(
      isAllowedFaviconFetchUrl('http://127.0.0.1:8081/other', 'http://127.0.0.1:8080/'),
      false,
    );

    // HTTPS -> HTTP downgrade blocked even on same site
    assert.equal(
      isAllowedFaviconFetchUrl('http://example.com/favicon.ico', 'https://example.com/'),
      false,
    );

    // Arbitrary third-party origin blocked
    assert.equal(
      isAllowedFaviconFetchUrl('https://tracker.other.example/pixel.png', 'https://example.com/'),
      false,
    );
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
