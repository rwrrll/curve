import type { TabItem, WorkspaceState } from './types';
import * as ops from './workspace-ops';

export interface ClosedTabEntry {
  tab: TabItem;
  section: 'favorites' | 'pinned' | 'unpinned';
  spaceId?: string;
  parentFolderId?: string;
  wasDeleted: boolean;
}

export const MAX_CLOSED_TABS = 25;

export function pushClosedTab(
  stack: ClosedTabEntry[],
  entry: ClosedTabEntry,
  maxSize = MAX_CLOSED_TABS,
): ClosedTabEntry[] {
  const next = [...stack, entry];
  if (next.length > maxSize) {
    next.splice(0, next.length - maxSize);
  }
  return next;
}

export function closeTabAndRecord(
  state: WorkspaceState,
  stack: ClosedTabEntry[],
  tabId: string,
  forceDelete = false,
): { state: WorkspaceState; stack: ClosedTabEntry[]; unloadedTabId: string } {
  const existing = state.items[tabId];
  const loc = ops.findItemLocation(state, tabId);
  const res = ops.closeTab(state, tabId, forceDelete);

  let nextStack = stack;
  if (existing?.type === 'tab' && loc) {
    nextStack = pushClosedTab(stack, {
      tab: { ...existing },
      section: loc.section,
      spaceId: loc.spaceId,
      parentFolderId: loc.parentFolderId,
      wasDeleted: res.deleted,
    });
  }

  return {
    state: res.state,
    stack: nextStack,
    unloadedTabId: res.unloadedTabId,
  };
}

export function restoreLastClosedTab(
  state: WorkspaceState,
  stack: ClosedTabEntry[],
): { state: WorkspaceState; stack: ClosedTabEntry[]; restored: boolean } {
  if (stack.length === 0) {
    return { state, stack, restored: false };
  }

  const nextStack = stack.slice(0, -1);
  const entry = stack[stack.length - 1];
  if (!entry) {
    return { state, stack: nextStack, restored: false };
  }

  // Pinned/favorite tab that was only unloaded still exists in state.items
  if (!entry.wasDeleted && state.items[entry.tab.id]?.type === 'tab') {
    return {
      state: ops.activateTab(state, entry.tab.id),
      stack: nextStack,
      restored: true,
    };
  }

  const targetSpaceId =
    entry.spaceId && state.spaces.some((s) => s.id === entry.spaceId)
      ? entry.spaceId
      : state.activeSpaceId;
  const targetFolderId =
    entry.parentFolderId && state.items[entry.parentFolderId]?.type === 'folder'
      ? entry.parentFolderId
      : undefined;

  const created = ops.createTab(state, {
    url: entry.tab.url,
    title: entry.tab.title,
    pinned: entry.section === 'pinned' || entry.section === 'favorites',
    folderId: targetFolderId,
    spaceId: targetSpaceId,
    activate: true,
  });
  let nextState = created.state;

  if (entry.section === 'favorites') {
    nextState = ops.moveItem(nextState, created.tabId, {
      spaceId: targetSpaceId,
      section: 'favorites',
      index: nextState.favoriteIds.length,
    });
    nextState = ops.activateTab(nextState, created.tabId);
  }

  return { state: nextState, stack: nextStack, restored: true };
}
