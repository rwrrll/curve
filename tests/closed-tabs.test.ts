import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_CLOSED_TABS,
  closeTabAndRecord,
  restoreLastClosedTab,
  type ClosedTabEntry,
} from '../src/shared/closed-tabs';
import * as ops from '../src/shared/workspace-ops';

describe('closed-tabs undo stack', () => {
  it('closes an unpinned tab and restores it into its original space', () => {
    let state = ops.createDefaultWorkspace();
    let stack: ClosedTabEntry[] = [];
    const created = ops.createTab(state, {
      url: 'https://example.com/article',
      title: 'Article',
      pinned: false,
      activate: true,
    });
    state = created.state;

    const closed = closeTabAndRecord(state, stack, created.tabId, false);
    state = closed.state;
    stack = closed.stack;

    assert.equal(state.items[created.tabId], undefined);
    assert.equal(stack.length, 1);
    assert.equal(stack[0]?.wasDeleted, true);

    const restored = restoreLastClosedTab(state, stack);
    assert.equal(restored.restored, true);
    assert.equal(restored.stack.length, 0);
    assert.ok(restored.state.activeTabId);
    const activeItem = restored.state.items[restored.state.activeTabId];
    assert.equal(activeItem?.type, 'tab');
    assert.equal(activeItem.url, 'https://example.com/article');
    assert.equal(activeItem.title, 'Article');
  });

  it('reactivates an unloaded pinned tab without duplicating it', () => {
    let state = ops.createDefaultWorkspace();
    let stack: ClosedTabEntry[] = [];
    const created = ops.createTab(state, {
      url: 'https://pinned.example.com',
      title: 'Pinned',
      pinned: true,
      activate: true,
    });
    state = created.state;

    // Arc semantics: non-force close on pinned tab unloads instead of deleting
    const closed = closeTabAndRecord(state, stack, created.tabId, false);
    state = closed.state;
    stack = closed.stack;
    assert.ok(state.items[created.tabId]);
    assert.equal(stack[0]?.wasDeleted, false);

    const restored = restoreLastClosedTab(state, stack);
    assert.equal(restored.restored, true);
    assert.equal(restored.state.activeTabId, created.tabId);
  });

  it('restores a force-deleted favorite back into favorites', () => {
    let state = ops.createDefaultWorkspace();
    let stack: ClosedTabEntry[] = [];
    const created = ops.createTab(state, {
      url: 'https://mail.example.com',
      title: 'Mail',
      pinned: true,
      activate: true,
    });
    state = ops.moveItem(created.state, created.tabId, {
      spaceId: created.state.activeSpaceId,
      section: 'favorites',
      index: 0,
    });

    const closed = closeTabAndRecord(state, stack, created.tabId, true);
    state = closed.state;
    stack = closed.stack;
    assert.equal(state.favoriteIds.length, 0);

    const restored = restoreLastClosedTab(state, stack);
    assert.equal(restored.restored, true);
    assert.equal(restored.state.favoriteIds.length, 1);
    const favId = restored.state.favoriteIds[0]!;
    const fav = restored.state.items[favId];
    assert.equal(fav?.type, 'tab');
    assert.equal(fav.url, 'https://mail.example.com');
  });

  it('falls back to active space when the original space was deleted', () => {
    let state = ops.createDefaultWorkspace();
    let stack: ClosedTabEntry[] = [];
    const second = ops.createSpace(state, 'Temp');
    state = second.state;

    const created = ops.createTab(state, {
      url: 'https://temp.example.com',
      title: 'Temp Tab',
      spaceId: second.spaceId,
      pinned: false,
      activate: true,
    });
    state = created.state;

    const closed = closeTabAndRecord(state, stack, created.tabId, false);
    state = ops.deleteSpace(closed.state, second.spaceId).state;
    stack = closed.stack;

    const restored = restoreLastClosedTab(state, stack);
    assert.equal(restored.restored, true);
    assert.ok(restored.state.activeTabId);
    const active = restored.state.items[restored.state.activeTabId];
    assert.equal(active?.type, 'tab');
    assert.equal(active.url, 'https://temp.example.com');
  });

  it('caps the stack at MAX_CLOSED_TABS and handles empty restore safely', () => {
    let state = ops.createDefaultWorkspace();
    let stack: ClosedTabEntry[] = [];

    assert.equal(restoreLastClosedTab(state, stack).restored, false);

    for (let i = 0; i < MAX_CLOSED_TABS + 5; i += 1) {
      const created = ops.createTab(state, {
        url: `https://example.com/${i}`,
        title: `Tab ${i}`,
        pinned: false,
      });
      const closed = closeTabAndRecord(created.state, stack, created.tabId, false);
      state = closed.state;
      stack = closed.stack;
    }

    assert.equal(stack.length, MAX_CLOSED_TABS);
    assert.equal(stack[0]?.tab.url, 'https://example.com/5');
    assert.equal(stack[stack.length - 1]?.tab.url, `https://example.com/${MAX_CLOSED_TABS + 4}`);
  });
});
