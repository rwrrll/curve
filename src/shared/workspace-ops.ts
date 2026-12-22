import type {
  DropTarget,
  FolderItem,
  SidebarItem,
  Space,
  SpaceTheme,
  TabItem,
  TabRuntimeState,
  WorkspaceState,
} from './types';

export const DEFAULT_SPACE_ACCENTS: readonly string[] = [
  '#6cb9d9', // sky
  '#ff8558', // coral
  '#7c86ff', // indigo
  '#3ec995', // emerald
  '#f0b354', // amber
  '#e86ca5', // rose
  '#a97aff', // violet
  '#8b9bb4', // slate
] as const;

export interface ItemLocation {
  spaceId?: string;
  section: 'favorites' | 'pinned' | 'unpinned';
  parentFolderId?: string;
  index: number;
}

export interface CommandBarSuggestion {
  kind: 'tab' | 'space';
  id: string;
  title: string;
  subtitle: string;
  spaceId?: string;
  spaceTitle?: string;
  spaceAccent?: string;
  favicon?: string;
  loaded?: boolean;
  section?: 'favorites' | 'pinned' | 'unpinned';
  score: number;
}

const DEFAULT_ACCENT = DEFAULT_SPACE_ACCENTS[0] ?? '#6cb9d9';
const DEFAULT_SEARCH_ENGINE_URL = 'https://www.google.com/search?q=%s';
const DEFAULT_SIDEBAR_WIDTH = 244;

let fallbackIdCounter = 0;

function generateId(prefix = 'id'): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (typeof randomUuid === 'string' && randomUuid.length > 0) {
    return randomUuid;
  }
  fallbackIdCounter += 1;
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${rand}`;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function parseHexColor(hex: string): RgbColor | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const r = Number.parseInt(cleaned.charAt(0).repeat(2), 16);
    const g = Number.parseInt(cleaned.charAt(1).repeat(2), 16);
    const b = Number.parseInt(cleaned.charAt(2).repeat(2), 16);
    return { r, g, b };
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16);
    const g = Number.parseInt(cleaned.slice(2, 4), 16);
    const b = Number.parseInt(cleaned.slice(4, 6), 16);
    return { r, g, b };
  }
  return null;
}

function toHexByte(value: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(value)));
  return clamped.toString(16).padStart(2, '0');
}

function rgbToHex(color: RgbColor): string {
  return `#${toHexByte(color.r)}${toHexByte(color.g)}${toHexByte(color.b)}`;
}

function mixRgb(base: RgbColor, tint: RgbColor, weight: number): RgbColor {
  return {
    r: base.r + (tint.r - base.r) * weight,
    g: base.g + (tint.g - base.g) * weight,
    b: base.b + (tint.b - base.b) * weight,
  };
}

export function createSpaceTheme(accentHex: string): SpaceTheme {
  const parsed = parseHexColor(accentHex) ?? parseHexColor(DEFAULT_ACCENT) ?? { r: 108, g: 185, b: 217 };
  const accent = rgbToHex(parsed);
  const surface = rgbToHex(mixRgb({ r: 11, g: 13, b: 18 }, parsed, 0.16));
  const surfaceEnd = rgbToHex(mixRgb({ r: 8, g: 10, b: 14 }, parsed, 0.09));

  return {
    accent,
    surface,
    surfaceEnd,
    appearance: 'dark',
  };
}

export function createDefaultWorkspace(): WorkspaceState {
  const spaceId = generateId('space');
  const defaultSpace: Space = {
    id: spaceId,
    title: 'Personal',
    theme: createSpaceTheme(DEFAULT_ACCENT),
    pinnedIds: [],
    unpinnedIds: [],
  };

  return {
    version: 1,
    favoriteIds: [],
    spaces: [defaultSpace],
    items: {},
    activeSpaceId: spaceId,
    activeTabId: null,
    sidebar: {
      width: DEFAULT_SIDEBAR_WIDTH,
      collapsed: false,
    },
    searchEngineUrl: DEFAULT_SEARCH_ENGINE_URL,
  };
}

function getDisplayHostLocal(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname) {
      return parsed.hostname.replace(/^www\./i, '');
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

function formatSubtitleUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname) {
      const host = parsed.hostname.replace(/^www\./i, '');
      const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
      const combined = `${host}${path}`;
      return combined.length > 72 ? `${combined.slice(0, 71)}…` : combined;
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

export function getTabDisplayTitle(tab: TabItem): string {
  const custom = tab.customTitle?.trim();
  if (custom) return custom;
  const pageTitle = tab.title.trim();
  if (pageTitle) return pageTitle;
  const host = getDisplayHostLocal(tab.url);
  if (host) return host;
  return 'Untitled';
}

function findInFolderTree(
  items: Record<string, SidebarItem>,
  folderId: string,
  targetId: string,
  spaceId: string,
  visited: Set<string>,
): ItemLocation | null {
  if (visited.has(folderId)) return null;
  visited.add(folderId);

  const folder = items[folderId];
  if (!folder || folder.type !== 'folder') return null;

  for (let i = 0; i < folder.childrenIds.length; i += 1) {
    const childId = folder.childrenIds[i];
    if (childId === undefined) continue;
    if (childId === targetId) {
      return {
        spaceId,
        section: 'pinned',
        parentFolderId: folderId,
        index: i,
      };
    }
    const child = items[childId];
    if (child?.type === 'folder') {
      const nested = findInFolderTree(items, childId, targetId, spaceId, visited);
      if (nested) return nested;
    }
  }

  return null;
}

export function findItemLocation(state: WorkspaceState, itemId: string): ItemLocation | null {
  if (!state.items[itemId]) return null;

  const favIndex = state.favoriteIds.indexOf(itemId);
  if (favIndex !== -1) {
    return { section: 'favorites', index: favIndex };
  }

  const visitedFolders = new Set<string>();

  for (const space of state.spaces) {
    const unpinnedIndex = space.unpinnedIds.indexOf(itemId);
    if (unpinnedIndex !== -1) {
      return {
        spaceId: space.id,
        section: 'unpinned',
        index: unpinnedIndex,
      };
    }

    for (let i = 0; i < space.pinnedIds.length; i += 1) {
      const pinnedId = space.pinnedIds[i];
      if (pinnedId === undefined) continue;
      if (pinnedId === itemId) {
        return {
          spaceId: space.id,
          section: 'pinned',
          index: i,
        };
      }
      const item = state.items[pinnedId];
      if (item?.type === 'folder') {
        const nested = findInFolderTree(state.items, pinnedId, itemId, space.id, visitedFolders);
        if (nested) return nested;
      }
    }
  }

  return null;
}

export function isDescendantFolder(
  state: WorkspaceState,
  ancestorFolderId: string,
  candidateId: string,
): boolean {
  if (ancestorFolderId === candidateId) return false;

  const ancestor = state.items[ancestorFolderId];
  const candidate = state.items[candidateId];
  if (!ancestor || ancestor.type !== 'folder') return false;
  if (!candidate || candidate.type !== 'folder') return false;

  const visited = new Set<string>([ancestorFolderId]);
  const stack: string[] = [...ancestor.childrenIds];

  while (stack.length > 0) {
    const currentId = stack.pop();
    if (currentId === undefined || visited.has(currentId)) continue;
    visited.add(currentId);

    if (currentId === candidateId) return true;

    const current = state.items[currentId];
    if (current?.type === 'folder') {
      for (const childId of current.childrenIds) {
        if (!visited.has(childId)) {
          stack.push(childId);
        }
      }
    }
  }

  return false;
}

function collectSubtreeIds(
  items: Record<string, SidebarItem>,
  rootId: string,
  visited = new Set<string>(),
): string[] {
  if (visited.has(rootId)) return [];
  visited.add(rootId);

  const item = items[rootId];
  if (!item) return [];

  const result: string[] = [rootId];
  if (item.type === 'folder') {
    for (const childId of item.childrenIds) {
      result.push(...collectSubtreeIds(items, childId, visited));
    }
  }
  return result;
}

function collectSpaceTabIds(items: Record<string, SidebarItem>, space: Space): string[] {
  const tabIds: string[] = [];
  const visited = new Set<string>();

  const walk = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const item = items[id];
    if (!item) return;
    if (item.type === 'tab') {
      tabIds.push(id);
    } else {
      for (const childId of item.childrenIds) {
        walk(childId);
      }
    }
  };

  for (const id of space.pinnedIds) {
    walk(id);
  }
  for (const id of space.unpinnedIds) {
    walk(id);
  }

  return tabIds;
}

function collectSpaceAllItemIds(items: Record<string, SidebarItem>, space: Space): string[] {
  const allIds: string[] = [];
  const visited = new Set<string>();

  for (const id of space.pinnedIds) {
    allIds.push(...collectSubtreeIds(items, id, visited));
  }
  for (const id of space.unpinnedIds) {
    allIds.push(...collectSubtreeIds(items, id, visited));
  }

  return allIds;
}

function pickAdjacentId(list: readonly string[], excludedSet: ReadonlySet<string>, preferredIndex: number): string | null {
  for (let i = Math.max(0, preferredIndex); i < list.length; i += 1) {
    const id = list[i];
    if (id !== undefined && !excludedSet.has(id)) {
      return id;
    }
  }
  for (let i = Math.min(preferredIndex - 1, list.length - 1); i >= 0; i -= 1) {
    const id = list[i];
    if (id !== undefined && !excludedSet.has(id)) {
      return id;
    }
  }
  return null;
}

function pickReplacementTabInSpace(
  items: Record<string, SidebarItem>,
  space: Space,
  excludedSet: ReadonlySet<string>,
  anchorTabId?: string,
): string | null {
  const tabIds = collectSpaceTabIds(items, space);
  const anchorIndex = anchorTabId ? tabIds.indexOf(anchorTabId) : 0;
  return pickAdjacentId(tabIds, excludedSet, anchorIndex >= 0 ? anchorIndex : 0);
}

function withSpaceActiveTab(space: Space, activeTabId: string | undefined): Space {
  if (activeTabId === undefined) {
    if (space.activeTabId === undefined) return space;
    const { activeTabId: _removed, ...rest } = space;
    return rest;
  }
  if (space.activeTabId === activeTabId) return space;
  return { ...space, activeTabId };
}

export function createTab(
  state: WorkspaceState,
  opts: {
    url: string;
    title?: string;
    spaceId?: string;
    pinned?: boolean;
    folderId?: string;
    activate?: boolean;
    id?: string;
  },
): { state: WorkspaceState; tabId: string } {
  const tabId = opts.id ?? generateId('tab');
  const shouldActivate = opts.activate ?? true;
  const now = Date.now();

  let targetFolder: FolderItem | undefined;
  let targetSpaceId: string | undefined;

  if (opts.folderId) {
    const maybeFolder = state.items[opts.folderId];
    const folderLoc = findItemLocation(state, opts.folderId);
    if (maybeFolder?.type === 'folder' && folderLoc?.spaceId) {
      targetFolder = maybeFolder;
      targetSpaceId = folderLoc.spaceId;
    }
  }

  if (!targetSpaceId) {
    const requestedSpace = opts.spaceId ? state.spaces.find((s) => s.id === opts.spaceId) : undefined;
    const activeSpace = state.spaces.find((s) => s.id === state.activeSpaceId);
    targetSpaceId = requestedSpace?.id ?? activeSpace?.id ?? state.spaces[0]?.id;
  }

  if (!targetSpaceId) {
    return { state, tabId };
  }

  const newTab: TabItem = {
    id: tabId,
    type: 'tab',
    title: opts.title ?? '',
    url: opts.url,
    createdAt: now,
    ...(shouldActivate ? { lastActiveAt: now } : {}),
  };

  const nextItems: Record<string, SidebarItem> = {
    ...state.items,
    [tabId]: newTab,
  };

  let nextSpaces = state.spaces;

  if (targetFolder) {
    nextItems[targetFolder.id] = {
      ...targetFolder,
      childrenIds: [...targetFolder.childrenIds, tabId],
    };
    if (shouldActivate) {
      nextSpaces = state.spaces.map((space) =>
        space.id === targetSpaceId ? withSpaceActiveTab(space, tabId) : space,
      );
    }
  } else {
    nextSpaces = state.spaces.map((space) => {
      if (space.id !== targetSpaceId) return space;
      const updated: Space = opts.pinned
        ? { ...space, pinnedIds: [...space.pinnedIds, tabId] }
        : { ...space, unpinnedIds: [...space.unpinnedIds, tabId] };
      return shouldActivate ? withSpaceActiveTab(updated, tabId) : updated;
    });
  }

  const nextState: WorkspaceState = {
    ...state,
    items: nextItems,
    spaces: nextSpaces,
    activeSpaceId: shouldActivate ? targetSpaceId : state.activeSpaceId,
    activeTabId: shouldActivate ? tabId : state.activeTabId,
  };

  return { state: nextState, tabId };
}

export function createFolder(
  state: WorkspaceState,
  opts: { spaceId: string; title: string; parentFolderId?: string; id?: string },
): { state: WorkspaceState; folderId: string } {
  const folderId = opts.id ?? generateId('folder');
  const targetSpace = state.spaces.find((s) => s.id === opts.spaceId);
  if (!targetSpace) {
    return { state, folderId };
  }

  const folder: FolderItem = {
    id: folderId,
    type: 'folder',
    title: opts.title.trim() || 'New Folder',
    collapsed: false,
    childrenIds: [],
    createdAt: Date.now(),
  };

  const nextItems: Record<string, SidebarItem> = {
    ...state.items,
    [folderId]: folder,
  };

  if (opts.parentFolderId) {
    const parent = state.items[opts.parentFolderId];
    const parentLoc = findItemLocation(state, opts.parentFolderId);
    if (parent?.type === 'folder' && parentLoc?.spaceId === opts.spaceId && parentLoc.section === 'pinned') {
      nextItems[parent.id] = {
        ...parent,
        childrenIds: [...parent.childrenIds, folderId],
      };
      return {
        state: {
          ...state,
          items: nextItems,
        },
        folderId,
      };
    }
  }

  const nextSpaces = state.spaces.map((space) =>
    space.id === opts.spaceId
      ? { ...space, pinnedIds: [...space.pinnedIds, folderId] }
      : space,
  );

  return {
    state: {
      ...state,
      items: nextItems,
      spaces: nextSpaces,
    },
    folderId,
  };
}

export function renameItem(state: WorkspaceState, itemId: string, newTitle: string): WorkspaceState {
  const item = state.items[itemId];
  if (!item) return state;

  const trimmed = newTitle.trim();

  if (item.type === 'tab') {
    if (trimmed.length === 0) {
      if (item.customTitle === undefined) return state;
      const { customTitle: _removed, ...rest } = item;
      return {
        ...state,
        items: {
          ...state.items,
          [itemId]: rest,
        },
      };
    }
    if (item.customTitle === trimmed) return state;
    return {
      ...state,
      items: {
        ...state.items,
        [itemId]: {
          ...item,
          customTitle: trimmed,
        },
      },
    };
  }

  if (trimmed.length === 0 || item.title === trimmed) return state;
  return {
    ...state,
    items: {
      ...state.items,
      [itemId]: {
        ...item,
        title: trimmed,
      },
    },
  };
}

export function toggleFolderCollapsed(state: WorkspaceState, folderId: string): WorkspaceState {
  const item = state.items[folderId];
  if (!item || item.type !== 'folder') return state;

  return {
    ...state,
    items: {
      ...state.items,
      [folderId]: {
        ...item,
        collapsed: !item.collapsed,
      },
    },
  };
}

export function deleteItem(
  state: WorkspaceState,
  itemId: string,
): { state: WorkspaceState; deletedTabIds: string[] } {
  const item = state.items[itemId];
  if (!item) {
    return { state, deletedTabIds: [] };
  }

  const loc = findItemLocation(state, itemId);
  const deletedIds = collectSubtreeIds(state.items, itemId);
  const deletedIdSet = new Set(deletedIds);
  const deletedTabIds = deletedIds.filter((id) => state.items[id]?.type === 'tab');

  const nextItems: Record<string, SidebarItem> = { ...state.items };
  for (const id of deletedIds) {
    delete nextItems[id];
  }

  let nextFavoriteIds = state.favoriteIds;
  if (loc?.section === 'favorites') {
    nextFavoriteIds = state.favoriteIds.filter((id) => !deletedIdSet.has(id));
  } else if (state.favoriteIds.some((id) => deletedIdSet.has(id))) {
    nextFavoriteIds = state.favoriteIds.filter((id) => !deletedIdSet.has(id));
  }

  if (loc?.parentFolderId) {
    const parent = nextItems[loc.parentFolderId];
    if (parent?.type === 'folder') {
      nextItems[parent.id] = {
        ...parent,
        childrenIds: parent.childrenIds.filter((id) => id !== itemId),
      };
    }
  }

  const nextSpaces = state.spaces.map((space) => {
    const removedFromPinned = space.pinnedIds.some((id) => deletedIdSet.has(id));
    const removedFromUnpinned = space.unpinnedIds.some((id) => deletedIdSet.has(id));
    const activeWasDeleted = space.activeTabId !== undefined && deletedIdSet.has(space.activeTabId);

    if (!removedFromPinned && !removedFromUnpinned && !activeWasDeleted) {
      return space;
    }

    let replacementActive = space.activeTabId;
    if (activeWasDeleted) {
      if (loc?.spaceId === space.id && loc.section === 'unpinned') {
        const nextUnpinnedChoice = pickAdjacentId(space.unpinnedIds, deletedIdSet, loc.index);
        replacementActive =
          nextUnpinnedChoice ??
          pickReplacementTabInSpace(state.items, space, deletedIdSet, space.activeTabId) ??
          undefined;
      } else {
        replacementActive =
          pickReplacementTabInSpace(state.items, space, deletedIdSet, space.activeTabId) ??
          undefined;
      }
    }

    const updatedSpace: Space = {
      ...space,
      pinnedIds: removedFromPinned ? space.pinnedIds.filter((id) => !deletedIdSet.has(id)) : space.pinnedIds,
      unpinnedIds: removedFromUnpinned
        ? space.unpinnedIds.filter((id) => !deletedIdSet.has(id))
        : space.unpinnedIds,
    };

    return withSpaceActiveTab(updatedSpace, replacementActive);
  });

  let nextActiveTabId = state.activeTabId;
  if (nextActiveTabId !== null && deletedIdSet.has(nextActiveTabId)) {
    if (loc?.section === 'favorites') {
      const nextFav = pickAdjacentId(state.favoriteIds, deletedIdSet, loc.index);
      if (nextFav && nextItems[nextFav]?.type === 'tab') {
        nextActiveTabId = nextFav;
      } else {
        const activeSpace = nextSpaces.find((s) => s.id === state.activeSpaceId);
        if (activeSpace?.activeTabId && nextItems[activeSpace.activeTabId]?.type === 'tab') {
          nextActiveTabId = activeSpace.activeTabId;
        } else if (activeSpace) {
          nextActiveTabId = collectSpaceTabIds(nextItems, activeSpace)[0] ?? null;
        } else {
          nextActiveTabId = null;
        }
      }
    } else if (loc?.spaceId) {
      const sourceSpace = nextSpaces.find((s) => s.id === loc.spaceId);
      const activeSpace = nextSpaces.find((s) => s.id === state.activeSpaceId);
      if (loc.spaceId === state.activeSpaceId && sourceSpace) {
        nextActiveTabId =
          sourceSpace.activeTabId ??
          pickReplacementTabInSpace(
            state.items,
            state.spaces.find((s) => s.id === loc.spaceId) ?? sourceSpace,
            deletedIdSet,
            state.activeTabId ?? undefined,
          );
      } else if (activeSpace) {
        nextActiveTabId = activeSpace.activeTabId ?? collectSpaceTabIds(nextItems, activeSpace)[0] ?? null;
      } else {
        nextActiveTabId = null;
      }
    } else {
      const activeSpace = nextSpaces.find((s) => s.id === state.activeSpaceId);
      nextActiveTabId = activeSpace?.activeTabId ?? null;
    }
  }

  return {
    state: {
      ...state,
      favoriteIds: nextFavoriteIds,
      spaces: nextSpaces,
      items: nextItems,
      activeTabId: nextActiveTabId,
    },
    deletedTabIds,
  };
}

export function closeTab(
  state: WorkspaceState,
  tabId: string,
  forceDelete = false,
): { state: WorkspaceState; unloadedTabId: string; deleted: boolean } {
  const item = state.items[tabId];
  if (!item || item.type !== 'tab') {
    return { state, unloadedTabId: tabId, deleted: false };
  }

  const loc = findItemLocation(state, tabId);
  if (forceDelete || !loc || loc.section === 'unpinned') {
    const result = deleteItem(state, tabId);
    return {
      state: result.state,
      unloadedTabId: tabId,
      deleted: result.deletedTabIds.includes(tabId),
    };
  }

  // Arc semantics: pinned (including inside folder) or favorite tab is unloaded, not deleted.
  const excluded = new Set<string>([tabId]);
  let replacementForActive: string | null = state.activeTabId;

  const nextSpaces = state.spaces.map((space) => {
    if (loc.spaceId === space.id) {
      const candidate = pickReplacementTabInSpace(state.items, space, excluded, tabId);
      if (state.activeTabId === tabId) {
        replacementForActive = candidate;
      }
      if (space.activeTabId === tabId) {
        return withSpaceActiveTab(space, candidate ?? undefined);
      }
      return space;
    }
    if (space.activeTabId === tabId) {
      const candidate = pickReplacementTabInSpace(state.items, space, excluded, tabId);
      return withSpaceActiveTab(space, candidate ?? undefined);
    }
    return space;
  });

  if (loc.section === 'favorites' && state.activeTabId === tabId) {
    const activeSpace = nextSpaces.find((s) => s.id === state.activeSpaceId);
    if (activeSpace) {
      if (
        activeSpace.activeTabId &&
        activeSpace.activeTabId !== tabId &&
        state.items[activeSpace.activeTabId]?.type === 'tab'
      ) {
        replacementForActive = activeSpace.activeTabId;
      } else {
        replacementForActive = pickReplacementTabInSpace(state.items, activeSpace, excluded) ?? null;
      }
    } else {
      replacementForActive = null;
    }
  }

  const nextState: WorkspaceState = {
    ...state,
    spaces: nextSpaces,
    activeTabId: state.activeTabId === tabId ? replacementForActive : state.activeTabId,
  };

  return {
    state: nextState,
    unloadedTabId: tabId,
    deleted: false,
  };
}

export function moveItem(state: WorkspaceState, itemId: string, target: DropTarget): WorkspaceState {
  const item = state.items[itemId];
  if (!item) return state;

  const loc = findItemLocation(state, itemId);
  if (!loc) return state;

  // Validate folder restrictions
  if (item.type === 'folder') {
    if (target.section !== 'pinned') return state;
    if (target.folderId !== undefined) {
      if (target.folderId === itemId || isDescendantFolder(state, itemId, target.folderId)) {
        return state;
      }
    }
  }

  // Validate target container
  if (target.section === 'favorites') {
    if (target.folderId !== undefined) return state;
  } else if (target.section === 'unpinned') {
    if (target.folderId !== undefined) return state;
    if (!state.spaces.some((s) => s.id === target.spaceId)) return state;
  } else {
    // section === 'pinned'
    if (!state.spaces.some((s) => s.id === target.spaceId)) return state;
    if (target.folderId !== undefined) {
      const targetFolder = state.items[target.folderId];
      if (!targetFolder || targetFolder.type !== 'folder') return state;
      const folderLoc = findItemLocation(state, target.folderId);
      if (!folderLoc || folderLoc.section !== 'pinned' || folderLoc.spaceId !== target.spaceId) {
        return state;
      }
    }
  }

  const sameContainer =
    loc.section === target.section &&
    (target.section === 'favorites' ||
      (loc.spaceId === target.spaceId && loc.parentFolderId === target.folderId));

  const nextItems: Record<string, SidebarItem> = { ...state.items };
  let nextFavoriteIds = state.favoriteIds;
  const nextSpaces = state.spaces.map((s) => ({ ...s }));

  // 1. Remove from current container
  if (loc.section === 'favorites') {
    nextFavoriteIds = nextFavoriteIds.filter((id) => id !== itemId);
  } else if (loc.parentFolderId) {
    const parent = nextItems[loc.parentFolderId];
    if (parent?.type === 'folder') {
      nextItems[parent.id] = {
        ...parent,
        childrenIds: parent.childrenIds.filter((id) => id !== itemId),
      };
    }
  } else if (loc.spaceId) {
    const srcIdx = nextSpaces.findIndex((s) => s.id === loc.spaceId);
    const srcSpace = srcIdx !== -1 ? nextSpaces[srcIdx] : undefined;
    if (srcSpace) {
      if (loc.section === 'pinned') {
        nextSpaces[srcIdx] = {
          ...srcSpace,
          pinnedIds: srcSpace.pinnedIds.filter((id) => id !== itemId),
        };
      } else {
        nextSpaces[srcIdx] = {
          ...srcSpace,
          unpinnedIds: srcSpace.unpinnedIds.filter((id) => id !== itemId),
        };
      }
    }
  }

  // 2. Adjust insertion index if moving within the same list from an earlier index
  let insertIndex = target.index;
  if (sameContainer && loc.index < insertIndex) {
    insertIndex -= 1;
  }

  const insertInto = (list: readonly string[], id: string, idx: number): string[] => {
    const clamped = Math.max(0, Math.min(idx, list.length));
    return [...list.slice(0, clamped), id, ...list.slice(clamped)];
  };

  // 3. Insert into target container
  if (target.section === 'favorites') {
    nextFavoriteIds = insertInto(nextFavoriteIds, itemId, insertIndex);
  } else if (target.section === 'pinned' && target.folderId) {
    const destFolder = nextItems[target.folderId];
    if (destFolder?.type === 'folder') {
      nextItems[destFolder.id] = {
        ...destFolder,
        childrenIds: insertInto(destFolder.childrenIds, itemId, insertIndex),
      };
    }
  } else {
    const dstIdx = nextSpaces.findIndex((s) => s.id === target.spaceId);
    const dstSpace = dstIdx !== -1 ? nextSpaces[dstIdx] : undefined;
    if (dstSpace) {
      if (target.section === 'pinned') {
        nextSpaces[dstIdx] = {
          ...dstSpace,
          pinnedIds: insertInto(dstSpace.pinnedIds, itemId, insertIndex),
        };
      } else {
        nextSpaces[dstIdx] = {
          ...dstSpace,
          unpinnedIds: insertInto(dstSpace.unpinnedIds, itemId, insertIndex),
        };
      }
    }
  }

  // 4. Keep space.activeTabId and activeSpaceId consistent when moving across spaces or to favorites
  const movedTabIds = new Set(
    collectSubtreeIds(nextItems, itemId).filter((id) => nextItems[id]?.type === 'tab'),
  );
  const destSpaceId = target.section === 'favorites' ? undefined : target.spaceId;
  let nextActiveSpaceId = state.activeSpaceId;

  if (loc.spaceId && loc.spaceId !== destSpaceId) {
    const srcIdx = nextSpaces.findIndex((s) => s.id === loc.spaceId);
    const srcSpace = srcIdx !== -1 ? nextSpaces[srcIdx] : undefined;
    if (srcSpace && srcSpace.activeTabId && movedTabIds.has(srcSpace.activeTabId)) {
      const replacement = collectSpaceTabIds(nextItems, srcSpace)[0];
      nextSpaces[srcIdx] = withSpaceActiveTab(srcSpace, replacement);
    }
  }

  if (state.activeTabId !== null && movedTabIds.has(state.activeTabId) && destSpaceId) {
    const dstIdx = nextSpaces.findIndex((s) => s.id === destSpaceId);
    const dstSpace = dstIdx !== -1 ? nextSpaces[dstIdx] : undefined;
    if (dstSpace) {
      nextSpaces[dstIdx] = withSpaceActiveTab(dstSpace, state.activeTabId);
    }
    if (loc.spaceId !== destSpaceId) {
      nextActiveSpaceId = destSpaceId;
    }
  }

  return {
    ...state,
    favoriteIds: nextFavoriteIds,
    spaces: nextSpaces,
    items: nextItems,
    activeSpaceId: nextActiveSpaceId,
  };
}

export function togglePinTab(state: WorkspaceState, tabId: string): WorkspaceState {
  const item = state.items[tabId];
  if (!item || item.type !== 'tab') return state;

  const loc = findItemLocation(state, tabId);
  if (!loc) return state;

  if (loc.section === 'unpinned' && loc.spaceId) {
    const space = state.spaces.find((s) => s.id === loc.spaceId);
    if (!space) return state;
    return moveItem(state, tabId, {
      spaceId: space.id,
      section: 'pinned',
      index: space.pinnedIds.length,
    });
  }

  if (loc.section === 'pinned' && loc.spaceId) {
    return moveItem(state, tabId, {
      spaceId: loc.spaceId,
      section: 'unpinned',
      index: 0,
    });
  }

  // Favorite -> pinned in active space
  const targetSpace = state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0];
  if (!targetSpace) return state;
  return moveItem(state, tabId, {
    spaceId: targetSpace.id,
    section: 'pinned',
    index: targetSpace.pinnedIds.length,
  });
}

export function moveItemToSpace(
  state: WorkspaceState,
  itemId: string,
  targetSpaceId: string,
): WorkspaceState {
  const item = state.items[itemId];
  if (!item) return state;

  const loc = findItemLocation(state, itemId);
  if (!loc) return state;

  const targetSpace = state.spaces.find((s) => s.id === targetSpaceId);
  if (!targetSpace) return state;

  if (loc.spaceId === targetSpaceId && loc.parentFolderId === undefined) {
    return state;
  }

  const targetSection: 'pinned' | 'unpinned' =
    item.type === 'folder' || loc.section === 'pinned' || loc.section === 'favorites'
      ? 'pinned'
      : 'unpinned';

  const targetIndex =
    targetSection === 'pinned' ? targetSpace.pinnedIds.length : targetSpace.unpinnedIds.length;

  return moveItem(state, itemId, {
    spaceId: targetSpaceId,
    section: targetSection,
    index: targetIndex,
  });
}

export function duplicateTab(
  state: WorkspaceState,
  tabId: string,
): { state: WorkspaceState; tabId: string | null } {
  const item = state.items[tabId];
  if (!item || item.type !== 'tab') {
    return { state, tabId: null };
  }

  const loc = findItemLocation(state, tabId);
  const targetSpaceId = loc?.spaceId ?? state.activeSpaceId;
  const targetSpace =
    state.spaces.find((s) => s.id === targetSpaceId) ??
    state.spaces.find((s) => s.id === state.activeSpaceId) ??
    state.spaces[0];

  if (!targetSpace) {
    return { state, tabId: null };
  }

  const newTabId = generateId('tab');
  const now = Date.now();
  const newTab: TabItem = {
    id: newTabId,
    type: 'tab',
    title: item.title,
    url: item.url,
    ...(item.customTitle !== undefined ? { customTitle: item.customTitle } : {}),
    ...(item.favicon !== undefined ? { favicon: item.favicon } : {}),
    createdAt: now,
    lastActiveAt: now,
  };

  const insertIndex =
    loc?.section === 'unpinned' && loc.spaceId === targetSpace.id ? loc.index + 1 : 0;

  const nextSpaces = state.spaces.map((space) => {
    if (space.id !== targetSpace.id) return space;
    const clamped = Math.max(0, Math.min(insertIndex, space.unpinnedIds.length));
    const unpinnedIds = [
      ...space.unpinnedIds.slice(0, clamped),
      newTabId,
      ...space.unpinnedIds.slice(clamped),
    ];
    return withSpaceActiveTab({ ...space, unpinnedIds }, newTabId);
  });

  return {
    state: {
      ...state,
      items: {
        ...state.items,
        [newTabId]: newTab,
      },
      spaces: nextSpaces,
      activeSpaceId: targetSpace.id,
      activeTabId: newTabId,
    },
    tabId: newTabId,
  };
}

export function clearUnpinnedTabs(
  state: WorkspaceState,
  spaceId: string,
): { state: WorkspaceState; deletedTabIds: string[] } {
  const targetSpace = state.spaces.find((s) => s.id === spaceId);
  if (!targetSpace || targetSpace.unpinnedIds.length === 0) {
    return { state, deletedTabIds: [] };
  }

  const deletedSet = new Set(targetSpace.unpinnedIds);
  const deletedTabIds = targetSpace.unpinnedIds.filter((id) => state.items[id]?.type === 'tab');

  const nextItems: Record<string, SidebarItem> = { ...state.items };
  for (const id of deletedSet) {
    delete nextItems[id];
  }

  let updatedTargetSpaceActiveTabId: string | undefined;

  const nextSpaces = state.spaces.map((space) => {
    if (space.id !== spaceId) return space;
    const cleared: Space = { ...space, unpinnedIds: [] };
    if (space.activeTabId && deletedSet.has(space.activeTabId)) {
      const replacement = collectSpaceTabIds(nextItems, cleared)[0];
      updatedTargetSpaceActiveTabId = replacement;
      return withSpaceActiveTab(cleared, replacement);
    }
    updatedTargetSpaceActiveTabId = cleared.activeTabId;
    return cleared;
  });

  let nextActiveTabId = state.activeTabId;
  if (nextActiveTabId !== null && deletedSet.has(nextActiveTabId)) {
    if (state.activeSpaceId === spaceId) {
      nextActiveTabId = updatedTargetSpaceActiveTabId ?? null;
    } else {
      const activeSpace = nextSpaces.find((s) => s.id === state.activeSpaceId);
      nextActiveTabId = activeSpace?.activeTabId ?? null;
    }
  }

  return {
    state: {
      ...state,
      items: nextItems,
      spaces: nextSpaces,
      activeTabId: nextActiveTabId,
    },
    deletedTabIds,
  };
}

export function activateTab(state: WorkspaceState, tabId: string): WorkspaceState {
  const item = state.items[tabId];
  if (!item || item.type !== 'tab') return state;

  const loc = findItemLocation(state, tabId);
  if (!loc) return state;

  const updatedTab: TabItem = {
    ...item,
    lastActiveAt: Date.now(),
  };

  const nextItems: Record<string, SidebarItem> = {
    ...state.items,
    [tabId]: updatedTab,
  };

  if (loc.spaceId) {
    const nextSpaces = state.spaces.map((space) =>
      space.id === loc.spaceId ? withSpaceActiveTab(space, tabId) : space,
    );
    return {
      ...state,
      items: nextItems,
      spaces: nextSpaces,
      activeSpaceId: loc.spaceId,
      activeTabId: tabId,
    };
  }

  // Favorite tab: keep activeSpaceId unchanged
  return {
    ...state,
    items: nextItems,
    activeTabId: tabId,
  };
}

export function switchSpace(state: WorkspaceState, spaceId: string): WorkspaceState {
  const targetSpace = state.spaces.find((s) => s.id === spaceId);
  if (!targetSpace) return state;

  const candidateId = targetSpace.activeTabId;
  const candidateValid =
    candidateId !== undefined &&
    state.items[candidateId]?.type === 'tab' &&
    findItemLocation(state, candidateId)?.spaceId === spaceId;

  const nextActiveTabId = candidateValid ? candidateId : null;
  const nextSpaces =
    candidateId !== undefined && !candidateValid
      ? state.spaces.map((s) => (s.id === spaceId ? withSpaceActiveTab(s, undefined) : s))
      : state.spaces;

  return {
    ...state,
    spaces: nextSpaces,
    activeSpaceId: spaceId,
    activeTabId: nextActiveTabId,
  };
}

export function createSpace(
  state: WorkspaceState,
  title: string,
  accentHex?: string,
): { state: WorkspaceState; spaceId: string } {
  const spaceId = generateId('space');
  const chosenAccent =
    accentHex ??
    DEFAULT_SPACE_ACCENTS[state.spaces.length % DEFAULT_SPACE_ACCENTS.length] ??
    DEFAULT_ACCENT;

  const newSpace: Space = {
    id: spaceId,
    title: title.trim() || 'Untitled Space',
    theme: createSpaceTheme(chosenAccent),
    pinnedIds: [],
    unpinnedIds: [],
  };

  return {
    state: {
      ...state,
      spaces: [...state.spaces, newSpace],
      activeSpaceId: spaceId,
      activeTabId: null,
    },
    spaceId,
  };
}

export function updateSpace(
  state: WorkspaceState,
  spaceId: string,
  patch: { title?: string; icon?: string; accentHex?: string },
): WorkspaceState {
  const index = state.spaces.findIndex((s) => s.id === spaceId);
  if (index === -1) return state;

  const existing = state.spaces[index];
  if (!existing) return state;

  let updated: Space = { ...existing };

  if (patch.title !== undefined) {
    const trimmed = patch.title.trim();
    if (trimmed.length > 0) {
      updated = { ...updated, title: trimmed };
    }
  }

  if ('icon' in patch) {
    const trimmedIcon = patch.icon?.trim();
    if (trimmedIcon) {
      updated = { ...updated, icon: trimmedIcon };
    } else {
      const { icon: _removed, ...rest } = updated;
      updated = rest;
    }
  }

  if (patch.accentHex !== undefined) {
    updated = { ...updated, theme: createSpaceTheme(patch.accentHex) };
  }

  const nextSpaces = state.spaces.map((s, i) => (i === index ? updated : s));
  return {
    ...state,
    spaces: nextSpaces,
  };
}

export function deleteSpace(
  state: WorkspaceState,
  spaceId: string,
): { state: WorkspaceState; deletedTabIds: string[] } {
  if (state.spaces.length <= 1) {
    return { state, deletedTabIds: [] };
  }

  const spaceIndex = state.spaces.findIndex((s) => s.id === spaceId);
  if (spaceIndex === -1) {
    return { state, deletedTabIds: [] };
  }

  const removedSpace = state.spaces[spaceIndex];
  if (!removedSpace) {
    return { state, deletedTabIds: [] };
  }

  const deletedIds = collectSpaceAllItemIds(state.items, removedSpace);
  const deletedSet = new Set(deletedIds);
  const deletedTabIds = deletedIds.filter((id) => state.items[id]?.type === 'tab');

  const nextItems: Record<string, SidebarItem> = { ...state.items };
  for (const id of deletedIds) {
    delete nextItems[id];
  }

  const nextSpaces = state.spaces.filter((s) => s.id !== spaceId);
  const nextFavoriteIds = state.favoriteIds.some((id) => deletedSet.has(id))
    ? state.favoriteIds.filter((id) => !deletedSet.has(id))
    : state.favoriteIds;

  let nextActiveSpaceId = state.activeSpaceId;
  let nextActiveTabId = state.activeTabId;

  if (state.activeSpaceId === spaceId) {
    const adjacentIndex = Math.min(spaceIndex, nextSpaces.length - 1);
    const adjacentSpace = nextSpaces[adjacentIndex];
    if (adjacentSpace) {
      nextActiveSpaceId = adjacentSpace.id;
      const candidate = adjacentSpace.activeTabId;
      nextActiveTabId =
        candidate !== undefined && nextItems[candidate]?.type === 'tab' ? candidate : null;
    } else {
      nextActiveTabId = null;
    }
  } else if (nextActiveTabId !== null && deletedSet.has(nextActiveTabId)) {
    const currentSpace = nextSpaces.find((s) => s.id === nextActiveSpaceId);
    const candidate = currentSpace?.activeTabId;
    nextActiveTabId =
      candidate !== undefined && nextItems[candidate]?.type === 'tab' ? candidate : null;
  }

  return {
    state: {
      ...state,
      favoriteIds: nextFavoriteIds,
      spaces: nextSpaces,
      items: nextItems,
      activeSpaceId: nextActiveSpaceId,
      activeTabId: nextActiveTabId,
    },
    deletedTabIds,
  };
}

export function updateTabMetadata(
  state: WorkspaceState,
  tabId: string,
  patch: { title?: string; url?: string; favicon?: string; updatePinnedUrl?: boolean },
): WorkspaceState {
  const item = state.items[tabId];
  if (!item || item.type !== 'tab') return state;

  const loc = findItemLocation(state, tabId);
  const isUnpinned = loc?.section === 'unpinned';

  const nextTitle = patch.title !== undefined ? patch.title : item.title;
  const nextFavicon = patch.favicon !== undefined ? patch.favicon : item.favicon;
  const shouldUpdateUrl = patch.url !== undefined && (isUnpinned || patch.updatePinnedUrl === true);
  const nextUrl = shouldUpdateUrl && patch.url !== undefined ? patch.url : item.url;

  if (nextTitle === item.title && nextFavicon === item.favicon && nextUrl === item.url) {
    return state;
  }

  const updatedTab: TabItem = {
    ...item,
    title: nextTitle,
    url: nextUrl,
    ...(nextFavicon !== undefined ? { favicon: nextFavicon } : {}),
  };

  return {
    ...state,
    items: {
      ...state.items,
      [tabId]: updatedTab,
    },
  };
}

function isBoundaryChar(ch: string): boolean {
  return (
    ch === ' ' ||
    ch === '\t' ||
    ch === '-' ||
    ch === '_' ||
    ch === '/' ||
    ch === '.' ||
    ch === ':' ||
    ch === '?' ||
    ch === '&' ||
    ch === '#'
  );
}

function scoreFieldMatch(text: string, needle: string): number {
  if (!text || !needle) return 0;
  const hay = text.toLowerCase();

  if (hay === needle) return 120;
  if (hay.startsWith(needle)) return 95;

  let idx = hay.indexOf(needle);
  if (idx === -1) return 0;

  // Check if any occurrence starts at a word boundary
  while (idx !== -1) {
    if (idx === 0 || isBoundaryChar(hay.charAt(idx - 1))) {
      return 75;
    }
    idx = hay.indexOf(needle, idx + 1);
  }

  return 50;
}

interface IndexedTab {
  tab: TabItem;
  section: 'favorites' | 'pinned' | 'unpinned';
  spaceId?: string;
  spaceTitle?: string;
  spaceAccent?: string;
  folderTitles: string[];
}

function indexWorkspaceTabs(state: WorkspaceState): IndexedTab[] {
  const indexed: IndexedTab[] = [];
  const seen = new Set<string>();

  for (const favId of state.favoriteIds) {
    if (seen.has(favId)) continue;
    const item = state.items[favId];
    if (item?.type === 'tab') {
      seen.add(favId);
      indexed.push({
        tab: item,
        section: 'favorites',
        folderTitles: [],
      });
    }
  }

  const walkPinned = (
    id: string,
    space: Space,
    folderTitles: string[],
    visitedFolders: Set<string>,
  ): void => {
    const item = state.items[id];
    if (!item) return;
    if (item.type === 'tab') {
      if (seen.has(id)) return;
      seen.add(id);
      indexed.push({
        tab: item,
        section: 'pinned',
        spaceId: space.id,
        spaceTitle: space.title,
        spaceAccent: space.theme.accent,
        folderTitles,
      });
    } else {
      if (visitedFolders.has(id)) return;
      visitedFolders.add(id);
      const nextFolders = [...folderTitles, item.title];
      for (const childId of item.childrenIds) {
        walkPinned(childId, space, nextFolders, visitedFolders);
      }
    }
  };

  for (const space of state.spaces) {
    const visitedFolders = new Set<string>();
    for (const pinnedId of space.pinnedIds) {
      walkPinned(pinnedId, space, [], visitedFolders);
    }
    for (const unpinnedId of space.unpinnedIds) {
      if (seen.has(unpinnedId)) continue;
      const item = state.items[unpinnedId];
      if (item?.type === 'tab') {
        seen.add(unpinnedId);
        indexed.push({
          tab: item,
          section: 'unpinned',
          spaceId: space.id,
          spaceTitle: space.title,
          spaceAccent: space.theme.accent,
          folderTitles: [],
        });
      }
    }
  }

  return indexed;
}

export function searchWorkspace(
  state: WorkspaceState,
  query: string,
  runtime?: Record<string, TabRuntimeState>,
  limit = 12,
): CommandBarSuggestion[] {
  if (limit <= 0) return [];

  const trimmedQuery = query.trim().toLowerCase();
  const indexedTabs = indexWorkspaceTabs(state);

  if (trimmedQuery.length === 0) {
    const candidates = indexedTabs.filter((entry) => {
      const loaded = Boolean(runtime?.[entry.tab.id]?.loaded);
      return loaded || entry.spaceId === state.activeSpaceId || entry.section === 'favorites';
    });

    // Rank timestamps monotonically so more recent lastActiveAt consistently scores higher
    const timestamps = candidates
      .map((c) => c.tab.lastActiveAt ?? 0)
      .filter((ts) => ts > 0)
      .sort((a, b) => a - b);
    const maxTsCount = Math.max(1, timestamps.length);

    const suggestions: CommandBarSuggestion[] = candidates.map((entry) => {
      const rt = runtime?.[entry.tab.id];
      const loaded = Boolean(rt?.loaded);
      const effectiveUrl = rt?.currentUrl || entry.tab.url;
      const effectiveTitle = entry.tab.customTitle?.trim()
        ? entry.tab.customTitle.trim()
        : rt?.currentTitle?.trim() || getTabDisplayTitle(entry.tab);
      const effectiveFavicon = rt?.favicon ?? entry.tab.favicon;

      const ts = entry.tab.lastActiveAt ?? 0;
      const recencyRank = ts > 0 ? timestamps.lastIndexOf(ts) + 1 : 0;
      const recencyScore = (recencyRank / maxTsCount) * 300;

      const score =
        (loaded ? 400 : 0) +
        (entry.spaceId === state.activeSpaceId ? 150 : 0) +
        (entry.section === 'favorites' ? 100 : 0) +
        recencyScore;

      return {
        kind: 'tab',
        id: entry.tab.id,
        title: effectiveTitle,
        subtitle: formatSubtitleUrl(effectiveUrl),
        ...(entry.spaceId !== undefined ? { spaceId: entry.spaceId } : {}),
        ...(entry.spaceTitle !== undefined ? { spaceTitle: entry.spaceTitle } : {}),
        ...(entry.spaceAccent !== undefined ? { spaceAccent: entry.spaceAccent } : {}),
        ...(effectiveFavicon !== undefined ? { favicon: effectiveFavicon } : {}),
        loaded,
        section: entry.section,
        score,
      };
    });

    suggestions.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const aTab = state.items[a.id];
      const bTab = state.items[b.id];
      const aLast = aTab?.type === 'tab' ? (aTab.lastActiveAt ?? 0) : 0;
      const bLast = bTab?.type === 'tab' ? (bTab.lastActiveAt ?? 0) : 0;
      if (bLast !== aLast) return bLast - aLast;
      return a.title.localeCompare(b.title);
    });

    return suggestions.slice(0, limit);
  }

  const tokens = trimmedQuery.split(/\s+/).filter((t) => t.length > 0);
  const suggestions: CommandBarSuggestion[] = [];

  for (const entry of indexedTabs) {
    const rt = runtime?.[entry.tab.id];
    const loaded = Boolean(rt?.loaded);
    const effectiveUrl = rt?.currentUrl || entry.tab.url;
    const effectiveTitle = entry.tab.customTitle?.trim()
      ? entry.tab.customTitle.trim()
      : rt?.currentTitle?.trim() || getTabDisplayTitle(entry.tab);
    const effectiveFavicon = rt?.favicon ?? entry.tab.favicon;
    const displayHost = getDisplayHostLocal(effectiveUrl);

    const weightedFields: Array<{ text: string; weight: number }> = [
      { text: entry.tab.customTitle ?? '', weight: 1.3 },
      { text: entry.tab.title, weight: 1.2 },
      { text: rt?.currentTitle ?? '', weight: 1.2 },
      { text: displayHost, weight: 1.05 },
      { text: effectiveUrl, weight: 0.9 },
      { text: entry.tab.url, weight: 0.85 },
      ...entry.folderTitles.map((folderTitle) => ({ text: folderTitle, weight: 0.65 })),
      { text: entry.spaceTitle ?? (entry.section === 'favorites' ? 'Favorites' : ''), weight: 0.55 },
    ];

    let bestSingleScore = 0;
    for (const field of weightedFields) {
      if (!field.text) continue;
      const fieldScore = scoreFieldMatch(field.text, trimmedQuery) * field.weight;
      if (fieldScore > bestSingleScore) {
        bestSingleScore = fieldScore;
      }
    }

    let matchScore = bestSingleScore;

    if (matchScore === 0 && tokens.length > 1) {
      let tokenScoreSum = 0;
      let allTokensMatched = true;
      for (const token of tokens) {
        let bestTokenScore = 0;
        for (const field of weightedFields) {
          if (!field.text) continue;
          const s = scoreFieldMatch(field.text, token) * field.weight;
          if (s > bestTokenScore) bestTokenScore = s;
        }
        if (bestTokenScore === 0) {
          allTokensMatched = false;
          break;
        }
        tokenScoreSum += bestTokenScore;
      }
      if (allTokensMatched) {
        matchScore = (tokenScoreSum / tokens.length) * 0.85;
      }
    }

    if (matchScore <= 0) continue;

    const bonuses =
      (entry.spaceId === state.activeSpaceId ? 25 : 0) +
      (loaded ? 15 : 0) +
      (entry.section === 'favorites' ? 10 : 0);

    suggestions.push({
      kind: 'tab',
      id: entry.tab.id,
      title: effectiveTitle,
      subtitle: formatSubtitleUrl(effectiveUrl),
      ...(entry.spaceId !== undefined ? { spaceId: entry.spaceId } : {}),
      ...(entry.spaceTitle !== undefined ? { spaceTitle: entry.spaceTitle } : {}),
      ...(entry.spaceAccent !== undefined ? { spaceAccent: entry.spaceAccent } : {}),
      ...(effectiveFavicon !== undefined ? { favicon: effectiveFavicon } : {}),
      loaded,
      section: entry.section,
      score: matchScore + bonuses,
    });
  }

  for (const space of state.spaces) {
    let spaceScore = scoreFieldMatch(space.title, trimmedQuery) * 1.15;

    if (spaceScore === 0 && tokens.length > 1) {
      let tokenSum = 0;
      let allMatched = true;
      for (const token of tokens) {
        const s = scoreFieldMatch(space.title, token);
        if (s === 0) {
          allMatched = false;
          break;
        }
        tokenSum += s;
      }
      if (allMatched) {
        spaceScore = (tokenSum / tokens.length) * 0.95;
      }
    }

    if (spaceScore <= 0) continue;

    const tabCount = collectSpaceTabIds(state.items, space).length;
    suggestions.push({
      kind: 'space',
      id: space.id,
      title: space.title,
      subtitle: `Space · ${tabCount} ${tabCount === 1 ? 'tab' : 'tabs'}`,
      spaceId: space.id,
      spaceTitle: space.title,
      spaceAccent: space.theme.accent,
      score: spaceScore,
    });
  }

  suggestions.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.title.localeCompare(b.title);
  });

  return suggestions.slice(0, limit);
}
