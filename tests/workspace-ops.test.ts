import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FolderItem, TabItem, TabRuntimeState, WorkspaceState } from '../src/shared/types';
import {
  DEFAULT_SPACE_ACCENTS,
  activateTab,
  clearUnpinnedTabs,
  closeTab,
  createDefaultWorkspace,
  createFolder,
  createSpace,
  createSpaceTheme,
  createTab,
  deleteItem,
  deleteSpace,
  duplicateTab,
  findItemLocation,
  getTabDisplayTitle,
  isDescendantFolder,
  moveItem,
  moveItemToSpace,
  renameItem,
  searchWorkspace,
  switchSpace,
  toggleFolderCollapsed,
  togglePinTab,
  updateSpace,
  updateTabMetadata,
} from '../src/shared/workspace-ops';

function getTab(state: WorkspaceState, id: string): TabItem {
  const item = state.items[id];
  assert.ok(item && item.type === 'tab', `Expected tab ${id}`);
  return item;
}

function getFolder(state: WorkspaceState, id: string): FolderItem {
  const item = state.items[id];
  assert.ok(item && item.type === 'folder', `Expected folder ${id}`);
  return item;
}

function makeRuntime(tabId: string, overrides: Partial<TabRuntimeState> = {}): TabRuntimeState {
  return {
    tabId,
    loaded: true,
    loading: false,
    currentUrl: 'https://example.com',
    currentTitle: 'Example',
    canGoBack: false,
    canGoForward: false,
    audible: false,
    ...overrides,
  };
}

describe('theme and defaults', () => {
  it('provides 8 curated accents and derives dark surface theme', () => {
    assert.equal(DEFAULT_SPACE_ACCENTS.length, 8);
    for (const accent of DEFAULT_SPACE_ACCENTS) {
      assert.match(accent, /^#[0-9a-f]{6}$/i);
    }

    const theme = createSpaceTheme('#6cb9d9');
    assert.equal(theme.accent, '#6cb9d9');
    assert.equal(theme.appearance, 'dark');
    assert.match(theme.surface, /^#[0-9a-f]{6}$/);
    assert.match(theme.surfaceEnd ?? '', /^#[0-9a-f]{6}$/);
    assert.notEqual(theme.surface, theme.surfaceEnd);

    // Supports 3-digit shorthand and falls back gracefully on invalid hex
    const shortTheme = createSpaceTheme('#f80');
    assert.equal(shortTheme.accent, '#ff8800');
    const fallbackTheme = createSpaceTheme('not-a-color');
    assert.equal(fallbackTheme.accent, DEFAULT_SPACE_ACCENTS[0]);
  });

  it('creates default workspace with Personal space and expected defaults', () => {
    const ws = createDefaultWorkspace();
    assert.equal(ws.version, 1);
    assert.equal(ws.spaces.length, 1);
    const space = ws.spaces[0];
    assert.ok(space);
    assert.equal(space.title, 'Personal');
    assert.equal(ws.activeSpaceId, space.id);
    assert.equal(ws.activeTabId, null);
    assert.deepEqual(ws.favoriteIds, []);
    assert.deepEqual(ws.items, {});
    assert.deepEqual(ws.sidebar, { width: 244, collapsed: false });
    assert.equal(ws.searchEngineUrl, 'https://www.google.com/search?q=%s');
  });

  it('formats tab display title with customTitle > title > host > Untitled priority', () => {
    const base: TabItem = {
      id: 't1',
      type: 'tab',
      title: 'GitHub Dashboard',
      customTitle: 'My GH',
      url: 'https://www.github.com/org/repo',
      createdAt: 1,
    };
    assert.equal(getTabDisplayTitle(base), 'My GH');
    assert.equal(getTabDisplayTitle({ ...base, customTitle: '   ' }), 'GitHub Dashboard');
    assert.equal(getTabDisplayTitle({ ...base, customTitle: undefined, title: '' }), 'github.com');
    assert.equal(getTabDisplayTitle({ ...base, customTitle: undefined, title: '', url: '' }), 'Untitled');
  });
});

describe('tabs, folders, locations, and immutability', () => {
  it('creates tabs in unpinned, pinned, and nested folders without mutating previous state', () => {
    const s0 = createDefaultWorkspace();
    const spaceId = s0.activeSpaceId;

    const { state: s1, tabId: t1 } = createTab(s0, {
      id: 't1',
      url: 'https://example.com',
      title: 'Example',
    });
    assert.deepEqual(s0.items, {});
    assert.equal(s0.activeTabId, null);

    assert.equal(t1, 't1');
    assert.equal(s1.activeTabId, 't1');
    assert.deepEqual(findItemLocation(s1, 't1'), {
      spaceId,
      section: 'unpinned',
      index: 0,
    });

    const { state: s2, tabId: t2 } = createTab(s1, {
      id: 't2',
      url: 'https://news.ycombinator.com',
      title: 'HN',
      pinned: true,
      activate: false,
    });
    assert.equal(s2.activeTabId, 't1'); // activate: false preserves active tab
    assert.deepEqual(findItemLocation(s2, t2), {
      spaceId,
      section: 'pinned',
      index: 0,
    });

    const { state: s3, folderId: f1 } = createFolder(s2, {
      id: 'f1',
      spaceId,
      title: 'Docs',
    });
    const { state: s4, folderId: f2 } = createFolder(s3, {
      id: 'f2',
      spaceId,
      title: 'Guides',
      parentFolderId: f1,
    });
    const { state: s5, tabId: t3 } = createTab(s4, {
      id: 't3',
      url: 'https://developer.mozilla.org',
      title: 'MDN',
      folderId: f2,
    });

    assert.deepEqual(findItemLocation(s5, f2), {
      spaceId,
      section: 'pinned',
      parentFolderId: f1,
      index: 0,
    });
    assert.deepEqual(findItemLocation(s5, t3), {
      spaceId,
      section: 'pinned',
      parentFolderId: f2,
      index: 0,
    });
    assert.equal(isDescendantFolder(s5, f1, f2), true);
    assert.equal(isDescendantFolder(s5, f2, f1), false);
    assert.equal(isDescendantFolder(s5, f1, f1), false);
    assert.equal(isDescendantFolder(s5, f1, t3), false);
  });

  it('renames tabs (customTitle) and folders (title), and toggles folder collapsed state', () => {
    let s = createDefaultWorkspace();
    const spaceId = s.activeSpaceId;
    s = createTab(s, { id: 't1', url: 'https://a.com', title: 'Original' }).state;
    s = createFolder(s, { id: 'f1', spaceId, title: 'Work' }).state;

    s = renameItem(s, 't1', '  Custom Name  ');
    assert.equal(getTab(s, 't1').customTitle, 'Custom Name');
    assert.equal(getTab(s, 't1').title, 'Original');

    // Clearing custom title reverts to page title
    s = renameItem(s, 't1', '   ');
    assert.equal(getTab(s, 't1').customTitle, undefined);
    assert.equal(getTabDisplayTitle(getTab(s, 't1')), 'Original');

    s = renameItem(s, 'f1', 'Projects');
    assert.equal(getFolder(s, 'f1').title, 'Projects');

    // Empty rename on folder is a no-op
    const same = renameItem(s, 'f1', '   ');
    assert.equal(same, s);

    assert.equal(getFolder(s, 'f1').collapsed, false);
    s = toggleFolderCollapsed(s, 'f1');
    assert.equal(getFolder(s, 'f1').collapsed, true);
    s = toggleFolderCollapsed(s, 'f1');
    assert.equal(getFolder(s, 'f1').collapsed, false);
  });
});

describe('deleteItem and Arc closeTab semantics', () => {
  it('recursively deletes folders and descendants and chooses sensible replacement activeTabId', () => {
    let s = createDefaultWorkspace();
    const spaceId = s.activeSpaceId;

    s = createFolder(s, { id: 'f-root', spaceId, title: 'Root' }).state;
    s = createFolder(s, { id: 'f-child', spaceId, title: 'Child', parentFolderId: 'f-root' }).state;
    s = createTab(s, { id: 't-in-root', url: 'https://r.com', folderId: 'f-root' }).state;
    s = createTab(s, { id: 't-in-child', url: 'https://c.com', folderId: 'f-child' }).state;
    s = createTab(s, { id: 't-unpinned', url: 'https://u.com', activate: false }).state;
    s = activateTab(s, 't-in-child');

    const { state: afterDelete, deletedTabIds } = deleteItem(s, 'f-root');
    assert.deepEqual(deletedTabIds.sort(), ['t-in-child', 't-in-root']);
    assert.equal(afterDelete.items['f-root'], undefined);
    assert.equal(afterDelete.items['f-child'], undefined);
    assert.equal(afterDelete.items['t-in-root'], undefined);
    assert.equal(afterDelete.items['t-in-child'], undefined);
    assert.equal(afterDelete.activeTabId, 't-unpinned');
    assert.equal(afterDelete.spaces[0]?.activeTabId, 't-unpinned');
  });

  it('deletes unpinned tabs on closeTab, but only unloads pinned/folder/favorite tabs unless forceDelete=true', () => {
    let s = createDefaultWorkspace();
    const spaceId = s.activeSpaceId;

    s = createFolder(s, { id: 'f1', spaceId, title: 'Folder' }).state;
    s = createTab(s, { id: 't-pinned', url: 'https://pinned.com', pinned: true }).state;
    s = createTab(s, { id: 't-folder', url: 'https://folder.com', folderId: 'f1' }).state;
    s = createTab(s, { id: 't-fav', url: 'https://fav.com' }).state;
    s = moveItem(s, 't-fav', { spaceId, section: 'favorites', index: 0 });
    s = createTab(s, { id: 't-u1', url: 'https://u1.com' }).state;
    s = createTab(s, { id: 't-u2', url: 'https://u2.com' }).state;

    // Closing unpinned tab deletes it
    const closeU2 = closeTab(s, 't-u2');
    assert.equal(closeU2.deleted, true);
    assert.equal(closeU2.unloadedTabId, 't-u2');
    assert.equal(closeU2.state.items['t-u2'], undefined);
    assert.equal(closeU2.state.activeTabId, 't-u1');

    // Closing active pinned tab does NOT delete it, switches activeTabId to another tab in same space
    let s2 = activateTab(closeU2.state, 't-pinned');
    const closePinned = closeTab(s2, 't-pinned');
    assert.equal(closePinned.deleted, false);
    assert.equal(closePinned.unloadedTabId, 't-pinned');
    assert.ok(closePinned.state.items['t-pinned']);
    assert.notEqual(closePinned.state.activeTabId, 't-pinned');
    assert.ok(closePinned.state.activeTabId !== null);

    // Closing active folder tab does NOT delete it
    let s3 = activateTab(closePinned.state, 't-folder');
    const closeFolderTab = closeTab(s3, 't-folder');
    assert.equal(closeFolderTab.deleted, false);
    assert.ok(closeFolderTab.state.items['t-folder']);
    assert.notEqual(closeFolderTab.state.activeTabId, 't-folder');

    // Closing active favorite tab does NOT delete it
    let s4 = activateTab(closeFolderTab.state, 't-fav');
    const closeFav = closeTab(s4, 't-fav');
    assert.equal(closeFav.deleted, false);
    assert.ok(closeFav.state.items['t-fav']);
    assert.equal(closeFav.state.favoriteIds.includes('t-fav'), true);
    assert.notEqual(closeFav.state.activeTabId, 't-fav');

    // Closing pinned tab with forceDelete=true deletes it
    const forceClosePinned = closeTab(closeFav.state, 't-pinned', true);
    assert.equal(forceClosePinned.deleted, true);
    assert.equal(forceClosePinned.state.items['t-pinned'], undefined);

    // When a pinned tab is the sole tab in a space, closing it clears activeTabId to null
    let solo = createDefaultWorkspace();
    solo = createTab(solo, { id: 'only-pin', url: 'https://solo.com', pinned: true }).state;
    const closeSolo = closeTab(solo, 'only-pin');
    assert.equal(closeSolo.deleted, false);
    assert.equal(closeSolo.state.activeTabId, null);
    assert.equal(closeSolo.state.spaces[0]?.activeTabId, undefined);
  });

  it('does not jump to pinned tabs when closing the last unpinned tab or unloading pinned tabs', () => {
    let s = createDefaultWorkspace();
    const spaceId = s.activeSpaceId;

    s = createTab(s, { id: 'p1', url: 'https://p1.example', pinned: true }).state;
    s = createTab(s, { id: 'p2', url: 'https://p2.example', pinned: true }).state;
    s = createTab(s, { id: 'u1', url: 'https://u1.example' }).state;

    // Closing the last ephemeral tab clears activeTabId rather than jumping to p2
    const afterCloseLastUnpinned = closeTab(s, 'u1');
    assert.equal(afterCloseLastUnpinned.deleted, true);
    assert.equal(afterCloseLastUnpinned.state.activeTabId, null);
    assert.equal(afterCloseLastUnpinned.state.spaces[0]?.activeTabId, undefined);

    // Explicitly activating p2 and closing it clears activeTabId rather than looping to p1
    const withP2Active = activateTab(afterCloseLastUnpinned.state, 'p2');
    const afterCloseP2 = closeTab(withP2Active, 'p2');
    assert.equal(afterCloseP2.deleted, false);
    assert.equal(afterCloseP2.state.activeTabId, null);
    assert.equal(afterCloseP2.state.spaces[0]?.activeTabId, undefined);

    // Clearing unpinned tabs also clears activeTabId rather than jumping to a pinned tab
    const withNewUnpinned = createTab(afterCloseP2.state, {
      id: 'u2',
      spaceId,
      url: 'https://u2.example',
    }).state;
    const afterClear = clearUnpinnedTabs(withNewUnpinned, spaceId);
    assert.equal(afterClear.state.activeTabId, null);
    assert.equal(afterClear.state.spaces[0]?.activeTabId, undefined);
  });
});

describe('moveItem, drag-drop index adjustment, and cycle prevention', () => {
  it('adjusts target index accurately when reordering within the same list', () => {
    let s = createDefaultWorkspace();
    const spaceId = s.activeSpaceId;
    s = createTab(s, { id: 'a', url: 'https://a.com' }).state;
    s = createTab(s, { id: 'b', url: 'https://b.com' }).state;
    s = createTab(s, { id: 'c', url: 'https://c.com' }).state;
    s = createTab(s, { id: 'd', url: 'https://d.com' }).state;

    // Move 'a' (index 0) to index 3 (before 'd') -> ['b', 'c', 'a', 'd']
    let s1 = moveItem(s, 'a', { spaceId, section: 'unpinned', index: 3 });
    assert.deepEqual(s1.spaces[0]?.unpinnedIds, ['b', 'c', 'a', 'd']);

    // Move 'd' (index 3) to index 0 -> ['d', 'b', 'c', 'a']
    let s2 = moveItem(s1, 'd', { spaceId, section: 'unpinned', index: 0 });
    assert.deepEqual(s2.spaces[0]?.unpinnedIds, ['d', 'b', 'c', 'a']);

    // Move 'b' (index 1) to index 2 (its own trailing edge) -> unchanged order
    let s3 = moveItem(s2, 'b', { spaceId, section: 'unpinned', index: 2 });
    assert.deepEqual(s3.spaces[0]?.unpinnedIds, ['d', 'b', 'c', 'a']);

    // Move 'd' (index 0) past end (index 99) -> clamps to end
    let s4 = moveItem(s3, 'd', { spaceId, section: 'unpinned', index: 99 });
    assert.deepEqual(s4.spaces[0]?.unpinnedIds, ['b', 'c', 'a', 'd']);
  });

  it('prevents moving folders into favorites, unpinned, themselves, or any descendant', () => {
    let s = createDefaultWorkspace();
    const spaceId = s.activeSpaceId;

    s = createFolder(s, { id: 'f1', spaceId, title: 'F1' }).state;
    s = createFolder(s, { id: 'f2', spaceId, title: 'F2', parentFolderId: 'f1' }).state;
    s = createFolder(s, { id: 'f3', spaceId, title: 'F3', parentFolderId: 'f2' }).state;

    // Cannot move folder to favorites or unpinned
    assert.equal(moveItem(s, 'f1', { spaceId, section: 'favorites', index: 0 }), s);
    assert.equal(moveItem(s, 'f1', { spaceId, section: 'unpinned', index: 0 }), s);

    // Cannot move folder into itself
    assert.equal(moveItem(s, 'f1', { spaceId, section: 'pinned', folderId: 'f1', index: 0 }), s);

    // Cannot move folder into direct child or grandchild
    assert.equal(moveItem(s, 'f1', { spaceId, section: 'pinned', folderId: 'f2', index: 0 }), s);
    assert.equal(moveItem(s, 'f1', { spaceId, section: 'pinned', folderId: 'f3', index: 0 }), s);

    // Valid move: lift f3 out to top-level pinned
    const lifted = moveItem(s, 'f3', { spaceId, section: 'pinned', index: 0 });
    assert.deepEqual(lifted.spaces[0]?.pinnedIds, ['f3', 'f1']);
    assert.deepEqual(getFolder(lifted, 'f2').childrenIds, []);
  });

  it('supports togglePinTab, moveItemToSpace, duplicateTab, and clearUnpinnedTabs', () => {
    let s = createDefaultWorkspace();
    const personalId = s.activeSpaceId;
    const { state: sWithWork, spaceId: workId } = createSpace(s, 'Work', '#ff8558');
    s = switchSpace(sWithWork, personalId);

    s = createFolder(s, { id: 'f1', spaceId: personalId, title: 'Docs' }).state;
    s = createTab(s, { id: 't-u', url: 'https://unpinned.com', title: 'U' }).state;
    s = createTab(s, { id: 't-f', url: 'https://folder.com', title: 'F', folderId: 'f1' }).state;
    s = createTab(s, { id: 't-fav', url: 'https://fav.com', title: 'Fav' }).state;
    s = moveItem(s, 't-fav', { spaceId: personalId, section: 'favorites', index: 0 });

    // unpinned -> pinned
    s = togglePinTab(s, 't-u');
    assert.equal(findItemLocation(s, 't-u')?.section, 'pinned');

    // pinned (in folder) -> unpinned
    s = togglePinTab(s, 't-f');
    assert.equal(findItemLocation(s, 't-f')?.section, 'unpinned');
    assert.equal(findItemLocation(s, 't-f')?.parentFolderId, undefined);

    // favorite -> pinned in active space
    s = togglePinTab(s, 't-fav');
    assert.equal(findItemLocation(s, 't-fav')?.section, 'pinned');
    assert.equal(findItemLocation(s, 't-fav')?.spaceId, personalId);

    // moveItemToSpace preserves pinned-ness & keeps folders in pinned
    s = moveItemToSpace(s, 't-f', workId);
    assert.deepEqual(findItemLocation(s, 't-f'), { spaceId: workId, section: 'unpinned', index: 0 });
    s = moveItemToSpace(s, 't-u', workId);
    assert.deepEqual(findItemLocation(s, 't-u'), { spaceId: workId, section: 'pinned', index: 0 });
    s = moveItemToSpace(s, 'f1', workId);
    assert.deepEqual(findItemLocation(s, 'f1'), { spaceId: workId, section: 'pinned', index: 1 });

    // duplicateTab inserts right below unpinned tab and activates it
    const dup = duplicateTab(s, 't-f');
    assert.ok(dup.tabId);
    assert.equal(dup.state.activeTabId, dup.tabId);
    assert.equal(getTab(dup.state, dup.tabId).url, 'https://folder.com');
    assert.deepEqual(findItemLocation(dup.state, dup.tabId), {
      spaceId: workId,
      section: 'unpinned',
      index: 1,
    });

    // clearUnpinnedTabs deletes only unpinned tabs in the target space
    const cleared = clearUnpinnedTabs(dup.state, workId);
    assert.equal(cleared.deletedTabIds.length, 2);
    assert.equal(cleared.state.spaces.find((sp) => sp.id === workId)?.unpinnedIds.length, 0);
    // Pinned tab in Work survives, and clearing unpinned tabs does not jump into it
    assert.ok(cleared.state.items['t-u']);
    assert.equal(cleared.state.activeTabId, null);
  });
});

describe('spaces, activation, and metadata updates', () => {
  it('activates space tabs vs favorites properly and restores space activeTabId on switchSpace', () => {
    let s = createDefaultWorkspace();
    const sp1 = s.activeSpaceId;
    s = createTab(s, { id: 't1', url: 'https://one.com' }).state;
    s = createTab(s, { id: 'fav1', url: 'https://mail.google.com' }).state;
    s = moveItem(s, 'fav1', { spaceId: sp1, section: 'favorites', index: 0 });

    const created = createSpace(s, 'Work');
    s = created.state;
    const sp2 = created.spaceId;
    assert.equal(s.activeSpaceId, sp2);
    assert.equal(s.activeTabId, null);

    s = createTab(s, { id: 't2', url: 'https://two.com' }).state;
    assert.equal(s.activeTabId, 't2');

    // Activating favorite keeps activeSpaceId unchanged (sp2)
    s = activateTab(s, 'fav1');
    assert.equal(s.activeSpaceId, sp2);
    assert.equal(s.activeTabId, 'fav1');
    assert.ok(typeof getTab(s, 'fav1').lastActiveAt === 'number');

    // Activating tab in sp1 switches activeSpaceId to sp1
    s = activateTab(s, 't1');
    assert.equal(s.activeSpaceId, sp1);
    assert.equal(s.activeTabId, 't1');

    // switchSpace back to sp2 restores t2
    s = switchSpace(s, sp2);
    assert.equal(s.activeSpaceId, sp2);
    assert.equal(s.activeTabId, 't2');
  });

  it('updates spaces and guards against deleting the last remaining space', () => {
    let s = createDefaultWorkspace();
    const sp1 = s.activeSpaceId;

    // Guard: cannot delete last space
    const noopDelete = deleteSpace(s, sp1);
    assert.equal(noopDelete.state, s);
    assert.deepEqual(noopDelete.deletedTabIds, []);

    s = updateSpace(s, sp1, { title: 'Home', icon: 'house', accentHex: '#3ec995' });
    assert.equal(s.spaces[0]?.title, 'Home');
    assert.equal(s.spaces[0]?.icon, 'house');
    assert.equal(s.spaces[0]?.theme.accent, '#3ec995');

    const { state: s2, spaceId: sp2 } = createSpace(s, 'Work', '#7c86ff');
    let s3 = createTab(s2, { id: 'w1', url: 'https://work.com', spaceId: sp2 }).state;
    s3 = createFolder(s3, { id: 'wf1', spaceId: sp2, title: 'WFolder' }).state;
    s3 = createTab(s3, { id: 'w2', url: 'https://work2.com', folderId: 'wf1' }).state;

    const deleted = deleteSpace(s3, sp2);
    assert.deepEqual(deleted.deletedTabIds.sort(), ['w1', 'w2']);
    assert.equal(deleted.state.spaces.length, 1);
    assert.equal(deleted.state.activeSpaceId, sp1);
    assert.equal(deleted.state.items['w1'], undefined);
    assert.equal(deleted.state.items['w2'], undefined);
    assert.equal(deleted.state.items['wf1'], undefined);
  });

  it('preserves pinned and favorite anchor URLs on updateTabMetadata unless updatePinnedUrl is true', () => {
    let s = createDefaultWorkspace();
    const sp1 = s.activeSpaceId;
    s = createTab(s, { id: 'u1', url: 'https://unpinned.dev', title: 'Old U' }).state;
    s = createTab(s, { id: 'p1', url: 'https://linear.app/team', title: 'Linear', pinned: true }).state;
    s = createTab(s, { id: 'fav1', url: 'https://mail.google.com', title: 'Gmail' }).state;
    s = moveItem(s, 'fav1', { spaceId: sp1, section: 'favorites', index: 0 });

    // Unpinned tab updates title, favicon, and url
    s = updateTabMetadata(s, 'u1', {
      title: 'New U',
      url: 'https://unpinned.dev/page2',
      favicon: 'data:image/png;base64,AAA',
    });
    assert.equal(getTab(s, 'u1').title, 'New U');
    assert.equal(getTab(s, 'u1').url, 'https://unpinned.dev/page2');
    assert.equal(getTab(s, 'u1').favicon, 'data:image/png;base64,AAA');

    // Pinned tab updates title & favicon, but preserves anchor url
    s = updateTabMetadata(s, 'p1', {
      title: 'Issue #42',
      url: 'https://linear.app/team/issue/42',
      favicon: 'data:image/png;base64,BBB',
    });
    assert.equal(getTab(s, 'p1').title, 'Issue #42');
    assert.equal(getTab(s, 'p1').favicon, 'data:image/png;base64,BBB');
    assert.equal(getTab(s, 'p1').url, 'https://linear.app/team');

    // Favorite tab also preserves anchor url by default
    s = updateTabMetadata(s, 'fav1', {
      title: 'Inbox (3)',
      url: 'https://mail.google.com/mail/u/0/#inbox/123',
    });
    assert.equal(getTab(s, 'fav1').title, 'Inbox (3)');
    assert.equal(getTab(s, 'fav1').url, 'https://mail.google.com');

    // Explicit updatePinnedUrl=true allows updating pinned anchor url
    s = updateTabMetadata(s, 'p1', {
      url: 'https://linear.app/new-team',
      updatePinnedUrl: true,
    });
    assert.equal(getTab(s, 'p1').url, 'https://linear.app/new-team');
  });
});

describe('searchWorkspace', () => {
  it('prioritizes loaded tabs, active space, and recency on empty query', () => {
    let s = createDefaultWorkspace();
    const sp1 = s.activeSpaceId;
    s = createTab(s, { id: 'p-old', url: 'https://old.com', title: 'Old Active Space' }).state;
    s = createTab(s, { id: 'p-new', url: 'https://new.com', title: 'New Active Space' }).state;
    s = createTab(s, { id: 'fav', url: 'https://fav.com', title: 'Fav App' }).state;
    s = moveItem(s, 'fav', { spaceId: sp1, section: 'favorites', index: 0 });

    const sp2Res = createSpace(s, 'Work');
    s = sp2Res.state;
    const sp2 = sp2Res.spaceId;
    s = createTab(s, { id: 'w-unloaded', url: 'https://work-unloaded.com', title: 'Work Unloaded' }).state;
    s = createTab(s, { id: 'w-loaded', url: 'https://work-loaded.com', title: 'Work Loaded' }).state;

    // Switch back to sp1 and assign deterministic timestamps
    s = switchSpace(s, sp1);
    s = {
      ...s,
      items: {
        ...s.items,
        'p-old': { ...getTab(s, 'p-old'), lastActiveAt: 1000 },
        'p-new': { ...getTab(s, 'p-new'), lastActiveAt: 3000 },
        fav: { ...getTab(s, 'fav'), lastActiveAt: 2000 },
        'w-loaded': { ...getTab(s, 'w-loaded'), lastActiveAt: 2500 },
        'w-unloaded': { ...getTab(s, 'w-unloaded'), lastActiveAt: 5000 },
      },
    };

    const runtime: Record<string, TabRuntimeState> = {
      'p-new': makeRuntime('p-new', { loaded: true, currentUrl: 'https://new.com', currentTitle: 'New Active Space' }),
      'w-loaded': makeRuntime('w-loaded', { loaded: true, currentUrl: 'https://work-loaded.com', currentTitle: 'Work Loaded' }),
    };

    const results = searchWorkspace(s, '', runtime, 10);
    const ids = results.map((r) => r.id);

    // Unloaded tab in inactive space should not appear on empty query
    assert.equal(ids.includes('w-unloaded'), false);
    // Loaded tab in active space with highest recency comes first
    assert.equal(ids[0], 'p-new');
    // Loaded tab from another space beats unloaded tabs
    assert.equal(ids[1], 'w-loaded');
    // Favorites and active space tabs are included
    assert.equal(ids.includes('fav'), true);
    assert.equal(ids.includes('p-old'), true);
  });

  it('matches tabs by title, customTitle, URL, folder/space name and matches spaces with prefix/active-space boosts', () => {
    let s = createDefaultWorkspace();
    const sp1 = s.activeSpaceId;

    s = createFolder(s, { id: 'f-eng', spaceId: sp1, title: 'Engineering' }).state;
    s = createTab(s, {
      id: 't-gh-active',
      url: 'https://github.com/arc/browser',
      title: 'GitHub',
      folderId: 'f-eng',
    }).state;
    s = renameItem(s, 't-gh-active', 'GitHub Repo');

    s = createTab(s, {
      id: 't-sub',
      url: 'https://docs.example.com/mygithubguide',
      title: 'Some Guide',
    }).state;

    const sp2Res = createSpace(s, 'Work');
    s = sp2Res.state;
    const sp2 = sp2Res.spaceId;
    s = createTab(s, {
      id: 't-gh-other',
      url: 'https://github.com/work/repo',
      title: 'GitHub',
      spaceId: sp2,
    }).state;

    s = switchSpace(s, sp1);

    // Prefix + active-space match beats other-space match and substring-only match
    const ghResults = searchWorkspace(s, 'github');
    assert.equal(ghResults[0]?.id, 't-gh-active');
    assert.ok(ghResults.findIndex((r) => r.id === 't-gh-active') < ghResults.findIndex((r) => r.id === 't-gh-other'));
    assert.ok(ghResults.findIndex((r) => r.id === 't-gh-other') < ghResults.findIndex((r) => r.id === 't-sub'));

    // Folder name search surfaces nested tab
    const folderResults = searchWorkspace(s, 'engineering');
    assert.equal(folderResults.some((r) => r.kind === 'tab' && r.id === 't-gh-active'), true);

    // Space search surfaces the Work space
    const spaceResults = searchWorkspace(s, 'work');
    assert.equal(spaceResults.some((r) => r.kind === 'space' && r.id === sp2), true);

    // Respects limit and returns empty array for unmatched queries
    assert.equal(searchWorkspace(s, 'github', undefined, 2).length, 2);
    assert.deepEqual(searchWorkspace(s, 'zzzz-nonexistent-query'), []);
  });
});
