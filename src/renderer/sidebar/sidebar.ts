import type {
  AppSnapshot,
  DropTarget,
  FolderItem,
  SidebarBridge,
  SidebarItem,
  Space,
  TabItem,
  TabRuntimeState,
  WorkspaceState,
} from '../../shared/types';
import {
  getDisplayHost,
  getMonogram,
  getMonogramColor,
  resolveNavigationInput,
} from '../../shared/url-utils';
import {
  DEFAULT_SPACE_ACCENTS,
  getTabDisplayTitle,
  isDescendantFolder,
} from '../../shared/workspace-ops';

declare global {
  interface Window {
    arcSidebar: SidebarBridge;
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const MIN_SIDEBAR_WIDTH = 180;
const MAX_SIDEBAR_WIDTH = 420;
const TOAST_DURATION_MS = 2400;

interface DragState {
  itemId: string;
  itemType: 'tab' | 'folder';
}

let currentSnapshot: AppSnapshot | null = null;
let hasRenderedOnce = false;
let renamingItemId: string | null = null;
let lastToastId = -1;
let toastTimer: number | null = null;
let collapseAnimTimer: number | null = null;
let dragState: DragState | null = null;
let activeDropTarget: DropTarget | null = null;
let activeDropEl: HTMLElement | null = null;
let activeDropClass: string | null = null;
let isResizing = false;
let resizeRafId: number | null = null;
let pendingResizeWidth: number | null = null;

const failedFavicons = new Set<string>();

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

const els = {
  expandBtn: getEl<HTMLButtonElement>('sidebar-expand-btn'),
  sidebar: getEl<HTMLElement>('sidebar'),
  btnCollapse: getEl<HTMLButtonElement>('btn-collapse'),
  btnBack: getEl<HTMLButtonElement>('btn-back'),
  btnForward: getEl<HTMLButtonElement>('btn-forward'),
  btnReload: getEl<HTMLButtonElement>('btn-reload'),
  btnDevtools: getEl<HTMLButtonElement>('btn-devtools'),
  urlPill: getEl<HTMLDivElement>('url-pill'),
  urlPillText: getEl<HTMLSpanElement>('url-pill-text'),
  btnCopyUrl: getEl<HTMLButtonElement>('btn-copy-url'),
  favoritesSection: getEl<HTMLElement>('favorites-section'),
  favoritesGrid: getEl<HTMLDivElement>('favorites-grid'),
  spaceAccentDot: getEl<HTMLSpanElement>('space-accent-dot'),
  spaceTitle: getEl<HTMLHeadingElement>('space-title'),
  btnNewFolder: getEl<HTMLButtonElement>('btn-new-folder'),
  btnSpaceOptions: getEl<HTMLButtonElement>('btn-space-options'),
  pinnedSection: getEl<HTMLElement>('pinned-section'),
  pinnedList: getEl<HTMLDivElement>('pinned-list'),
  btnNewTab: getEl<HTMLButtonElement>('btn-new-tab'),
  btnClearUnpinned: getEl<HTMLButtonElement>('btn-clear-unpinned'),
  unpinnedSection: getEl<HTMLElement>('unpinned-section'),
  unpinnedList: getEl<HTMLDivElement>('unpinned-list'),
  spaceList: getEl<HTMLDivElement>('space-list'),
  btnAddSpace: getEl<HTMLButtonElement>('btn-add-space'),
  resizer: getEl<HTMLDivElement>('sidebar-resizer'),
  emptyStage: getEl<HTMLDivElement>('empty-stage'),
  emptySpaceTitle: getEl<HTMLHeadingElement>('empty-space-title'),
  emptyShortcutHint: getEl<HTMLParagraphElement>('empty-shortcut-hint'),
  btnEmptyOpenCmd: getEl<HTMLButtonElement>('btn-empty-open-cmd'),
  btnEmptyImportArc: getEl<HTMLButtonElement>('btn-empty-import-arc'),
  contextMenu: getEl<HTMLDivElement>('context-menu'),
  modalBackdrop: getEl<HTMLDivElement>('modal-backdrop'),
  modalTitle: getEl<HTMLHeadingElement>('modal-title'),
  modalCloseBtn: getEl<HTMLButtonElement>('modal-close-btn'),
  modalBody: getEl<HTMLDivElement>('modal-body'),
  toastPill: getEl<HTMLDivElement>('toast-pill'),
  toastMessage: getEl<HTMLSpanElement>('toast-message'),
};

function createSvgIcon(
  size: number,
  paths: ReadonlyArray<{
    tag: 'path' | 'rect' | 'circle' | 'line';
    attrs: Record<string, string | undefined>;
  }>,
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const item of paths) {
    const node = document.createElementNS(SVG_NS, item.tag);
    for (const [key, val] of Object.entries(item.attrs)) {
      if (val !== undefined) {
        node.setAttribute(key, val);
      }
    }
    svg.appendChild(node);
  }
  return svg;
}

const ICON_SPECS = {
  chevron: {
    size: 11,
    paths: [
      {
        tag: 'path' as const,
        attrs: {
          d: 'M5.75 3.5L10.25 8L5.75 12.5',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
      },
    ],
  },
  folder: {
    size: 14,
    paths: [
      {
        tag: 'path' as const,
        attrs: {
          d: 'M2 4.5C2 3.67 2.67 3 3.5 3H6.15C6.55 3 6.93 3.16 7.21 3.44L8.06 4.29C8.2 4.43 8.39 4.5 8.59 4.5H12.5C13.33 4.5 14 5.17 14 6V11.5C14 12.33 13.33 13 12.5 13H3.5C2.67 13 2 12.33 2 11.5V4.5Z',
          stroke: 'currentColor',
          'stroke-width': '1.35',
          'stroke-linejoin': 'round',
        },
      },
    ],
  },
  close: {
    size: 11,
    paths: [
      {
        tag: 'path' as const,
        attrs: {
          d: 'M4 4L12 12M12 4L4 12',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round',
        },
      },
    ],
  },
  audible: {
    size: 12,
    paths: [
      {
        tag: 'path' as const,
        attrs: {
          d: 'M2.5 6.2H4.7L7.7 3.7V12.3L4.7 9.8H2.5V6.2Z',
          fill: 'currentColor',
        },
      },
      {
        tag: 'path' as const,
        attrs: {
          d: 'M10.2 5.6C11.1 6.4 11.1 9.6 10.2 10.4M12.2 4.1C13.7 5.7 13.7 10.3 12.2 11.9',
          stroke: 'currentColor',
          'stroke-width': '1.35',
          'stroke-linecap': 'round',
        },
      },
    ],
  },
};

function isSafeFaviconUrl(url: string | undefined): url is string {
  if (!url) return false;
  return (
    url.startsWith('https://') ||
    url.startsWith('http://') ||
    url.startsWith('data:image/')
  );
}

function getActiveSpace(workspace: WorkspaceState): Space | undefined {
  return (
    workspace.spaces.find((s) => s.id === workspace.activeSpaceId) ??
    workspace.spaces[0]
  );
}

function getEffectiveTabUrl(tab: TabItem, runtime?: TabRuntimeState): string {
  if (runtime?.currentUrl) {
    return runtime.currentUrl;
  }
  return tab.url;
}

function createMonogramBadge(title: string, url: string): HTMLSpanElement {
  const badge = document.createElement('span');
  badge.className = 'monogram-badge';
  badge.textContent = getMonogram(title, url);
  badge.style.backgroundColor = getMonogramColor(getDisplayHost(url) || title || url);
  return badge;
}

function createTabIconElement(tab: TabItem, runtime?: TabRuntimeState): HTMLElement {
  const title = getTabDisplayTitle(tab);
  const effectiveUrl = getEffectiveTabUrl(tab, runtime);
  const faviconUrl = runtime?.favicon ?? tab.favicon;

  if (isSafeFaviconUrl(faviconUrl) && !failedFavicons.has(faviconUrl)) {
    const img = document.createElement('img');
    img.className = 'favicon-img';
    img.src = faviconUrl;
    img.alt = '';
    img.draggable = false;
    img.addEventListener(
      'error',
      () => {
        failedFavicons.add(faviconUrl);
        const badge = createMonogramBadge(title, effectiveUrl);
        img.replaceWith(badge);
      },
      { once: true },
    );
    return img;
  }

  return createMonogramBadge(title, effectiveUrl);
}

function countFolderTabs(
  items: Record<string, SidebarItem>,
  folder: FolderItem,
  visited = new Set<string>(),
): number {
  if (visited.has(folder.id)) return 0;
  visited.add(folder.id);
  let count = 0;
  for (const childId of folder.childrenIds) {
    const child = items[childId];
    if (!child) continue;
    if (child.type === 'tab') {
      count += 1;
    } else {
      count += countFolderTabs(items, child, visited);
    }
  }
  return count;
}

function applyThemeAndPlatform(snapshot: AppSnapshot): void {
  const space = getActiveSpace(snapshot.workspace);
  const root = document.documentElement;

  if (space) {
    root.style.setProperty('--space-accent', space.theme.accent);
    root.style.setProperty('--space-surface', space.theme.surface);
    root.style.setProperty(
      '--space-surface-end',
      space.theme.surfaceEnd ?? space.theme.surface,
    );
    document.body.classList.toggle('theme-light', space.theme.appearance === 'light');
  }

  document.body.classList.toggle('platform-darwin', snapshot.platform === 'darwin');

  if (!isResizing) {
    const clampedWidth = Math.max(
      MIN_SIDEBAR_WIDTH,
      Math.min(MAX_SIDEBAR_WIDTH, snapshot.workspace.sidebar.width),
    );
    root.style.setProperty('--sidebar-width', `${clampedWidth}px`);
  }

  const wasCollapsed = document.body.classList.contains('sidebar-collapsed');
  const nextCollapsed = snapshot.workspace.sidebar.collapsed;
  if (wasCollapsed !== nextCollapsed) {
    if (hasRenderedOnce) {
      document.body.classList.add('sidebar-animating');
      if (collapseAnimTimer !== null) {
        window.clearTimeout(collapseAnimTimer);
      }
      collapseAnimTimer = window.setTimeout(() => {
        document.body.classList.remove('sidebar-animating');
        collapseAnimTimer = null;
      }, 210);
    }
    document.body.classList.toggle('sidebar-collapsed', nextCollapsed);
  }
}

function updateTooltips(snapshot: AppSnapshot): void {
  const darwin = snapshot.platform === 'darwin';
  const mod = darwin ? '⌘' : 'Ctrl+';
  const alt = darwin ? '⌥' : 'Shift+';
  els.btnCollapse.title = `Toggle Sidebar (${mod}S)`;
  els.expandBtn.title = `Expand Sidebar (${mod}S)`;
  els.btnBack.title = `Back (${mod}[)`;
  els.btnForward.title = `Forward (${mod}])`;
  els.btnReload.title = `Reload (${mod}R)`;
  els.btnDevtools.title = `Developer Tools (${mod}${alt}I)`;
}

function renderTopNavAndUrl(snapshot: AppSnapshot): void {
  const { workspace, runtime } = snapshot;
  const activeTabId = workspace.activeTabId;
  const activeItem = activeTabId ? workspace.items[activeTabId] : undefined;
  const activeTab = activeItem?.type === 'tab' ? activeItem : undefined;
  const activeRuntime = activeTabId ? runtime[activeTabId] : undefined;

  els.btnBack.disabled = !activeRuntime?.canGoBack;
  els.btnForward.disabled = !activeRuntime?.canGoForward;
  els.btnReload.disabled = !activeTab;

  if (activeTab) {
    const effectiveUrl = getEffectiveTabUrl(activeTab, activeRuntime);
    const displayHost = getDisplayHost(effectiveUrl);
    els.urlPillText.textContent = displayHost || effectiveUrl || getTabDisplayTitle(activeTab);
    els.urlPillText.classList.remove('placeholder');
    els.urlPill.title = effectiveUrl || getTabDisplayTitle(activeTab);
    els.btnCopyUrl.hidden = !effectiveUrl;
  } else {
    els.urlPillText.textContent = 'Search or enter URL...';
    els.urlPillText.classList.add('placeholder');
    els.urlPill.title = 'Search or enter URL';
    els.btnCopyUrl.hidden = true;
  }
}

function clearDropIndicators(): void {
  if (activeDropEl && activeDropClass) {
    activeDropEl.classList.remove(activeDropClass);
  }
  activeDropEl = null;
  activeDropClass = null;
  activeDropTarget = null;
}

function setDropIndicator(el: HTMLElement, cssClass: string, target: DropTarget): void {
  if (activeDropEl !== el || activeDropClass !== cssClass) {
    if (activeDropEl && activeDropClass) {
      activeDropEl.classList.remove(activeDropClass);
    }
    el.classList.add(cssClass);
    activeDropEl = el;
    activeDropClass = cssClass;
  }
  activeDropTarget = target;
}

function canDropOnTarget(
  workspace: WorkspaceState,
  drag: DragState,
  target: DropTarget,
): boolean {
  if (drag.itemType === 'folder') {
    if (target.section !== 'pinned') return false;
    if (target.folderId !== undefined) {
      if (
        target.folderId === drag.itemId ||
        isDescendantFolder(workspace, drag.itemId, target.folderId)
      ) {
        return false;
      }
    }
  }
  return true;
}

function startDrag(ev: DragEvent, item: SidebarItem, rowEl: HTMLElement): void {
  if (renamingItemId === item.id) {
    ev.preventDefault();
    return;
  }
  dragState = { itemId: item.id, itemType: item.type };
  document.body.classList.add('is-dragging');
  if (item.type === 'tab') {
    document.body.classList.add('is-dragging-tab');
  }
  rowEl.classList.add('dragging');
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', item.id);
  }
}

function endDrag(rowEl?: HTMLElement): void {
  if (rowEl) {
    rowEl.classList.remove('dragging');
  }
  dragState = null;
  clearDropIndicators();
  document.body.classList.remove('is-dragging', 'is-dragging-tab');
}

function commitDrop(ev: DragEvent): void {
  ev.preventDefault();
  ev.stopPropagation();
  const drag = dragState;
  const target = activeDropTarget;
  clearDropIndicators();
  document.body.classList.remove('is-dragging', 'is-dragging-tab');
  dragState = null;

  if (!drag || !target || !currentSnapshot) return;
  if (!canDropOnTarget(currentSnapshot.workspace, drag, target)) return;

  void window.arcSidebar.moveItem(drag.itemId, target);
}

function renderFavorites(snapshot: AppSnapshot, activeSpace: Space): void {
  const { workspace, runtime } = snapshot;
  els.favoritesGrid.replaceChildren();

  const favoriteTabs: Array<{ tab: TabItem; index: number }> = [];
  for (let i = 0; i < workspace.favoriteIds.length; i += 1) {
    const id = workspace.favoriteIds[i];
    if (!id) continue;
    const item = workspace.items[id];
    if (item?.type === 'tab') {
      favoriteTabs.push({ tab: item, index: i });
    }
  }

  els.favoritesSection.classList.toggle('is-empty', favoriteTabs.length === 0);

  for (const { tab, index } of favoriteTabs) {
    const rt = runtime[tab.id];
    const isActive = workspace.activeTabId === tab.id;
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'favorite-tile';
    if (isActive) {
      tile.classList.add('is-active');
    }
    tile.draggable = true;
    tile.dataset.itemId = tab.id;

    const title = getTabDisplayTitle(tab);
    const host = getDisplayHost(getEffectiveTabUrl(tab, rt));
    tile.title = host && host !== title ? `${title} — ${host}` : title;
    tile.setAttribute('aria-label', title);

    tile.appendChild(createTabIconElement(tab, rt));

    if (rt?.loading) {
      const ring = document.createElement('span');
      ring.className = 'favorite-loading-ring';
      tile.appendChild(ring);
    } else if (rt?.loaded && !isActive) {
      const dot = document.createElement('span');
      dot.className = 'favorite-status-dot';
      tile.appendChild(dot);
    }

    tile.addEventListener('click', () => {
      void window.arcSidebar.activateTab(tab.id);
    });

    tile.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      openTabContextMenu(ev, tab, 'favorites');
    });

    tile.addEventListener('dragstart', (ev) => startDrag(ev, tab, tile));
    tile.addEventListener('dragend', () => endDrag(tile));
    tile.addEventListener('dragover', (ev) => {
      if (!dragState || dragState.itemType !== 'tab' || dragState.itemId === tab.id) return;
      ev.preventDefault();
      ev.stopPropagation();
      const rect = tile.getBoundingClientRect();
      const isBefore = ev.clientX < rect.left + rect.width / 2;
      const target: DropTarget = {
        spaceId: activeSpace.id,
        section: 'favorites',
        index: isBefore ? index : index + 1,
      };
      setDropIndicator(tile, isBefore ? 'drop-before' : 'drop-after', target);
    });
    tile.addEventListener('drop', commitDrop);

    els.favoritesGrid.appendChild(tile);
  }
}

function attachInlineRename(
  itemId: string,
  initialValue: string,
  containerRow: HTMLElement,
): void {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'inline-rename-input';
  input.value = initialValue;

  let finished = false;
  const finish = (commit: boolean) => {
    if (finished) return;
    finished = true;
    renamingItemId = null;
    const nextVal = input.value.trim();
    if (commit && nextVal.length > 0 && nextVal !== initialValue) {
      void window.arcSidebar.renameItem(itemId, nextVal);
    } else if (currentSnapshot) {
      render(currentSnapshot);
    }
  };

  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') {
      ev.preventDefault();
      finish(true);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('click', (ev) => ev.stopPropagation());
  input.addEventListener('blur', () => finish(true));

  containerRow.appendChild(input);
  window.requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function createTabRow(
  tab: TabItem,
  snapshot: AppSnapshot,
  section: 'pinned' | 'unpinned',
  spaceId: string,
  index: number,
  depth: number,
  folderId?: string,
): HTMLElement {
  const rt = snapshot.runtime[tab.id];
  const isActive = snapshot.workspace.activeTabId === tab.id;
  const isRenaming = renamingItemId === tab.id;

  const row = document.createElement('div');
  row.className = 'tree-row tab-row';
  if (isActive) {
    row.classList.add('is-active');
  }
  row.style.setProperty('--depth', String(depth));
  row.draggable = !isRenaming;
  row.dataset.itemId = tab.id;

  const title = getTabDisplayTitle(tab);
  const host = getDisplayHost(getEffectiveTabUrl(tab, rt));
  row.title = host && host !== title ? `${title}\n${host}` : title;

  const iconSlot = document.createElement('span');
  iconSlot.className = 'favicon-slot';
  iconSlot.appendChild(createTabIconElement(tab, rt));
  row.appendChild(iconSlot);

  if (isRenaming) {
    attachInlineRename(tab.id, tab.customTitle || tab.title, row);
  } else {
    const titleSpan = document.createElement('span');
    titleSpan.className = 'row-title';
    titleSpan.textContent = title;
    row.appendChild(titleSpan);
  }

  if (!isRenaming) {
    const indicators = document.createElement('span');
    indicators.className = 'tab-indicators';

    if (rt?.loading) {
      const spinner = document.createElement('span');
      spinner.className = 'tab-spinner';
      spinner.title = 'Loading';
      indicators.appendChild(spinner);
    }
    if (rt?.audible) {
      const audio = document.createElement('span');
      audio.className = 'tab-audible-icon';
      audio.title = 'Playing audio';
      audio.appendChild(createSvgIcon(ICON_SPECS.audible.size, ICON_SPECS.audible.paths));
      indicators.appendChild(audio);
    }
    if (rt?.loaded && !isActive && !rt.loading) {
      const dot = document.createElement('span');
      dot.className = 'tab-live-dot';
      dot.title = 'Loaded in background';
      indicators.appendChild(dot);
    }

    if (indicators.childElementCount > 0) {
      row.appendChild(indicators);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tab-close-btn';
    closeBtn.title = section === 'pinned' ? 'Unload Tab' : 'Close Tab';
    closeBtn.setAttribute('aria-label', section === 'pinned' ? 'Unload Tab' : 'Close Tab');
    closeBtn.appendChild(createSvgIcon(ICON_SPECS.close.size, ICON_SPECS.close.paths));
    closeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void window.arcSidebar.closeTab(tab.id, false);
    });
    row.appendChild(closeBtn);
  }

  row.addEventListener('click', () => {
    if (renamingItemId === tab.id) return;
    void window.arcSidebar.activateTab(tab.id);
  });

  row.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    openTabContextMenu(ev, tab, section);
  });

  row.addEventListener('dragstart', (ev) => startDrag(ev, tab, row));
  row.addEventListener('dragend', () => endDrag(row));
  row.addEventListener('dragover', (ev) => {
    if (!dragState || dragState.itemId === tab.id) return;
    const rect = row.getBoundingClientRect();
    const isBefore = ev.clientY < rect.top + rect.height / 2;
    const target: DropTarget = {
      spaceId,
      section,
      folderId,
      index: isBefore ? index : index + 1,
    };
    if (!canDropOnTarget(snapshot.workspace, dragState, target)) return;
    ev.preventDefault();
    ev.stopPropagation();
    setDropIndicator(row, isBefore ? 'drop-before' : 'drop-after', target);
  });
  row.addEventListener('drop', commitDrop);

  return row;
}

function createFolderRow(
  folder: FolderItem,
  snapshot: AppSnapshot,
  spaceId: string,
  index: number,
  depth: number,
  parentFolderId?: string,
): HTMLElement {
  const isRenaming = renamingItemId === folder.id;
  const row = document.createElement('div');
  row.className = 'tree-row folder-row';
  if (folder.collapsed) {
    row.classList.add('is-collapsed');
  }
  row.style.setProperty('--depth', String(depth));
  row.draggable = !isRenaming;
  row.dataset.itemId = folder.id;

  const chevron = document.createElement('span');
  chevron.className = 'folder-chevron';
  chevron.appendChild(createSvgIcon(ICON_SPECS.chevron.size, ICON_SPECS.chevron.paths));
  row.appendChild(chevron);

  const icon = document.createElement('span');
  icon.className = 'folder-icon';
  icon.appendChild(createSvgIcon(ICON_SPECS.folder.size, ICON_SPECS.folder.paths));
  row.appendChild(icon);

  if (isRenaming) {
    attachInlineRename(folder.id, folder.title, row);
  } else {
    const titleSpan = document.createElement('span');
    titleSpan.className = 'row-title';
    titleSpan.textContent = folder.title;
    row.appendChild(titleSpan);

    if (folder.collapsed) {
      const tabCount = countFolderTabs(snapshot.workspace.items, folder);
      if (tabCount > 0) {
        const pill = document.createElement('span');
        pill.className = 'folder-count-pill';
        pill.textContent = String(tabCount);
        row.appendChild(pill);
      }
    }
  }

  row.addEventListener('click', () => {
    if (renamingItemId === folder.id) return;
    void window.arcSidebar.toggleFolder(folder.id);
  });

  row.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    openFolderContextMenu(ev, folder, spaceId);
  });

  row.addEventListener('dragstart', (ev) => startDrag(ev, folder, row));
  row.addEventListener('dragend', () => endDrag(row));
  row.addEventListener('dragover', (ev) => {
    if (!dragState || dragState.itemId === folder.id) return;
    const rect = row.getBoundingClientRect();
    const relY = (ev.clientY - rect.top) / rect.height;

    let target: DropTarget;
    let cssClass: string;

    if (relY < 0.25) {
      target = {
        spaceId,
        section: 'pinned',
        folderId: parentFolderId,
        index,
      };
      cssClass = 'drop-before';
    } else if (relY > 0.75) {
      target = {
        spaceId,
        section: 'pinned',
        folderId: parentFolderId,
        index: index + 1,
      };
      cssClass = 'drop-after';
    } else {
      target = {
        spaceId,
        section: 'pinned',
        folderId: folder.id,
        index: folder.childrenIds.length,
      };
      cssClass = 'drop-inside';
    }

    if (!canDropOnTarget(snapshot.workspace, dragState, target)) return;
    ev.preventDefault();
    ev.stopPropagation();
    setDropIndicator(row, cssClass, target);
  });
  row.addEventListener('drop', commitDrop);

  return row;
}

function appendPinnedItems(
  container: HTMLElement,
  itemIds: readonly string[],
  snapshot: AppSnapshot,
  spaceId: string,
  depth: number,
  parentFolderId?: string,
  visited = new Set<string>(),
): void {
  for (let i = 0; i < itemIds.length; i += 1) {
    const id = itemIds[i];
    if (!id || visited.has(id)) continue;
    const item = snapshot.workspace.items[id];
    if (!item) continue;

    if (item.type === 'folder') {
      visited.add(id);
      container.appendChild(
        createFolderRow(item, snapshot, spaceId, i, depth, parentFolderId),
      );
      if (!item.collapsed && item.childrenIds.length > 0) {
        appendPinnedItems(
          container,
          item.childrenIds,
          snapshot,
          spaceId,
          depth + 1,
          item.id,
          visited,
        );
      }
    } else {
      container.appendChild(
        createTabRow(item, snapshot, 'pinned', spaceId, i, depth, parentFolderId),
      );
    }
  }
}

function renderTabs(snapshot: AppSnapshot, activeSpace: Space): void {
  els.pinnedList.replaceChildren();
  appendPinnedItems(els.pinnedList, activeSpace.pinnedIds, snapshot, activeSpace.id, 0);

  els.btnClearUnpinned.hidden = activeSpace.unpinnedIds.length === 0;

  els.unpinnedList.replaceChildren();
  for (let i = 0; i < activeSpace.unpinnedIds.length; i += 1) {
    const id = activeSpace.unpinnedIds[i];
    if (!id) continue;
    const item = snapshot.workspace.items[id];
    if (item?.type !== 'tab') continue;
    els.unpinnedList.appendChild(
      createTabRow(item, snapshot, 'unpinned', activeSpace.id, i, 0),
    );
  }
}

const ARC_ICON_GLYPHS: Record<string, string> = {
  planet: '🪐',
  home: '🏠',
  star: '★',
  heart: '♥',
  bolt: '⚡',
  music: '♫',
  briefcase: '💼',
  sparkles: '✦',
  flame: '🔥',
  leaf: '🌿',
  book: '📖',
  code: '⌘',
  globe: '🌐',
};

function getSpaceBadgeGlyph(space: Space): string {
  const icon = space.icon?.trim();
  if (icon) {
    const mapped = ARC_ICON_GLYPHS[icon.toLowerCase()];
    if (mapped) return mapped;
    // If already an emoji or single short symbol, render directly; skip ASCII word identifiers
    if (!/^[a-zA-Z0-9_-]{2,}$/.test(icon)) {
      return icon;
    }
  }
  const match = space.title.trim().match(/[A-Za-z0-9]/);
  return match ? match[0].toUpperCase() : '•';
}

function renderSpaceHeaderAndSwitcher(snapshot: AppSnapshot, activeSpace: Space): void {
  els.spaceTitle.textContent = activeSpace.title;
  els.spaceAccentDot.style.backgroundColor = activeSpace.theme.accent;

  els.spaceList.replaceChildren();
  snapshot.workspace.spaces.forEach((space, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'space-pill-btn';
    btn.setAttribute('role', 'tab');
    btn.dataset.spaceId = space.id;
    const isActive = space.id === activeSpace.id;
    btn.setAttribute('aria-selected', String(isActive));
    if (isActive) {
      btn.classList.add('is-active');
    }
    btn.style.setProperty('--pill-accent', space.theme.accent);
    const shortcutHint = idx < 9 ? ` (⌃${idx + 1})` : '';
    btn.title = `${space.title}${shortcutHint}`;
    btn.setAttribute('aria-label', space.title);

    const glyph = document.createElement('span');
    glyph.className = 'space-pill-glyph';
    glyph.textContent = getSpaceBadgeGlyph(space);
    btn.appendChild(glyph);

    btn.addEventListener('click', () => {
      if (space.id !== activeSpace.id) {
        void window.arcSidebar.switchSpace(space.id);
      }
    });

    btn.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      openSpaceContextMenu(ev, space);
    });

    els.spaceList.appendChild(btn);
  });
}

function renderEmptyStage(snapshot: AppSnapshot, activeSpace: Space): void {
  const hasActiveTab = snapshot.workspace.activeTabId !== null;
  els.emptyStage.classList.toggle('has-active-tab', hasActiveTab);
  els.emptySpaceTitle.textContent = activeSpace.title;
  const shortcut = snapshot.platform === 'darwin' ? '⌘T' : 'Ctrl+T';
  els.emptyShortcutHint.textContent = `Press ${shortcut} to search or enter a URL`;
}

function render(snapshot: AppSnapshot, forceTabs = false): void {
  currentSnapshot = snapshot;
  applyThemeAndPlatform(snapshot);
  updateTooltips(snapshot);
  hasRenderedOnce = true;

  const activeSpace = getActiveSpace(snapshot.workspace);
  if (!activeSpace) return;

  renderTopNavAndUrl(snapshot);
  renderFavorites(snapshot, activeSpace);
  renderSpaceHeaderAndSwitcher(snapshot, activeSpace);
  if (forceTabs || renamingItemId === null) {
    renderTabs(snapshot, activeSpace);
  }
  renderEmptyStage(snapshot, activeSpace);

  if (snapshot.toast && snapshot.toast.id !== lastToastId) {
    showToast(snapshot.toast);
  }
}

/* ===========================
   Context Menus
   =========================== */
function closeContextMenu(): void {
  els.contextMenu.hidden = true;
  els.contextMenu.replaceChildren();
}

function positionContextMenu(clientX: number, clientY: number): void {
  els.contextMenu.hidden = false;
  const rect = els.contextMenu.getBoundingClientRect();
  const maxX = Math.max(8, window.innerWidth - rect.width - 8);
  const maxY = Math.max(8, window.innerHeight - rect.height - 8);
  els.contextMenu.style.left = `${Math.min(clientX, maxX)}px`;
  els.contextMenu.style.top = `${Math.min(clientY, maxY)}px`;
}

function addMenuButton(
  label: string,
  onClick: () => void,
  options?: { danger?: boolean },
): void {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'menu-item';
  if (options?.danger) {
    btn.classList.add('danger');
  }
  btn.setAttribute('role', 'menuitem');
  btn.textContent = label;
  btn.addEventListener('click', () => {
    closeContextMenu();
    onClick();
  });
  els.contextMenu.appendChild(btn);
}

function addMenuSeparator(): void {
  const sep = document.createElement('div');
  sep.className = 'menu-separator';
  els.contextMenu.appendChild(sep);
}

function addMoveToSpaceSection(itemId: string): void {
  if (!currentSnapshot) return;
  const otherSpaces = currentSnapshot.workspace.spaces.filter(
    (s) => s.id !== currentSnapshot?.workspace.activeSpaceId,
  );
  if (otherSpaces.length === 0) return;

  addMenuSeparator();
  const label = document.createElement('div');
  label.className = 'menu-section-label';
  label.textContent = 'Move to Space ▸';
  els.contextMenu.appendChild(label);

  const list = document.createElement('div');
  list.className = 'menu-space-list';

  for (const space of otherSpaces) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'menu-space-item';

    const dot = document.createElement('span');
    dot.className = 'space-pill-dot';
    dot.style.backgroundColor = space.theme.accent;
    btn.appendChild(dot);

    const text = document.createElement('span');
    text.textContent = space.title;
    btn.appendChild(text);

    btn.addEventListener('click', () => {
      closeContextMenu();
      void window.arcSidebar.moveTabToSpace(itemId, space.id);
    });
    list.appendChild(btn);
  }

  els.contextMenu.appendChild(list);
}

function beginInlineRename(itemId: string): void {
  renamingItemId = itemId;
  if (currentSnapshot) {
    render(currentSnapshot, true);
  }
}

function openTabContextMenu(
  ev: MouseEvent,
  tab: TabItem,
  section: 'favorites' | 'pinned' | 'unpinned',
): void {
  if (!currentSnapshot) return;
  els.contextMenu.replaceChildren();

  const rt = currentSnapshot.runtime[tab.id];
  const effectiveUrl = getEffectiveTabUrl(tab, rt);

  addMenuButton('Open', () => {
    void window.arcSidebar.activateTab(tab.id);
  });

  if (effectiveUrl) {
    addMenuButton('Copy URL', () => {
      void window.arcSidebar.copyUrl(effectiveUrl);
    });
  }

  if (section !== 'favorites') {
    addMenuButton('Rename', () => {
      beginInlineRename(tab.id);
    });
  } else {
    addMenuButton('Rename', () => {
      openRenameItemModal(tab);
    });
  }

  addMenuButton(section === 'unpinned' ? 'Pin Tab' : 'Unpin Tab', () => {
    void window.arcSidebar.togglePin(tab.id);
  });

  addMenuButton('Duplicate', () => {
    void window.arcSidebar.duplicateTab(tab.id);
  });

  if (section !== 'favorites') {
    addMoveToSpaceSection(tab.id);
  }

  addMenuSeparator();

  if (rt?.loaded && section !== 'unpinned') {
    addMenuButton('Unload Tab', () => {
      void window.arcSidebar.closeTab(tab.id, false);
    });
  }

  addMenuButton(
    section === 'unpinned' ? 'Close Tab' : 'Remove Tab',
    () => {
      void window.arcSidebar.closeTab(tab.id, true);
    },
    { danger: true },
  );

  positionContextMenu(ev.clientX, ev.clientY);
}

function openFolderContextMenu(
  ev: MouseEvent,
  folder: FolderItem,
  spaceId: string,
): void {
  els.contextMenu.replaceChildren();

  addMenuButton('New Tab in Folder', () => {
    openNewTabInFolderModal(spaceId, folder);
  });

  addMenuButton('New Subfolder', () => {
    openNewFolderModal(spaceId, folder.id);
  });

  addMenuButton('Rename Folder', () => {
    beginInlineRename(folder.id);
  });

  addMoveToSpaceSection(folder.id);

  addMenuSeparator();
  addMenuButton(
    'Delete Folder',
    () => {
      void window.arcSidebar.deleteItem(folder.id);
    },
    { danger: true },
  );

  positionContextMenu(ev.clientX, ev.clientY);
}

function openSpaceContextMenu(ev: MouseEvent, space: Space): void {
  if (!currentSnapshot) return;
  els.contextMenu.replaceChildren();

  addMenuButton('Edit Space', () => {
    openSpaceModal('edit', space);
  });

  if (currentSnapshot.workspace.spaces.length > 1) {
    addMenuSeparator();
    addMenuButton(
      'Delete Space',
      () => {
        void window.arcSidebar.deleteSpace(space.id);
      },
      { danger: true },
    );
  }

  positionContextMenu(ev.clientX, ev.clientY);
}

/* ===========================
   Lightweight Modals
   =========================== */
function closeModal(): void {
  els.modalBackdrop.hidden = true;
  els.modalBody.replaceChildren();
}

function openModal(title: string, content: HTMLElement): void {
  closeContextMenu();
  els.modalTitle.textContent = title;
  els.modalBody.replaceChildren(content);
  els.modalBackdrop.hidden = false;
}

function createModalFooter(
  submitLabel: string,
  onCancel: () => void,
): HTMLDivElement {
  const footer = document.createElement('div');
  footer.className = 'modal-footer';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'modal-btn';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', onCancel);

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'modal-btn primary';
  submitBtn.textContent = submitLabel;

  footer.append(cancelBtn, submitBtn);
  return footer;
}

function openSpaceModal(mode: 'create' | 'edit', space?: Space): void {
  const form = document.createElement('form');
  form.className = 'modal-form';

  const nameField = document.createElement('div');
  nameField.className = 'modal-field';
  const nameLabel = document.createElement('label');
  nameLabel.className = 'modal-label';
  nameLabel.textContent = 'Space Name';
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'modal-input';
  nameInput.placeholder = 'e.g. Work, Personal, Research';
  nameInput.value = mode === 'edit' && space ? space.title : '';
  nameField.append(nameLabel, nameInput);

  const colorField = document.createElement('div');
  colorField.className = 'modal-field';
  const colorLabel = document.createElement('label');
  colorLabel.className = 'modal-label';
  colorLabel.textContent = 'Accent Color';
  const swatchGrid = document.createElement('div');
  swatchGrid.className = 'swatch-grid';

  let selectedAccent =
    mode === 'edit' && space
      ? space.theme.accent
      : (DEFAULT_SPACE_ACCENTS[0] ?? '#6cb9d9');

  const swatchButtons: HTMLButtonElement[] = [];
  for (const hex of DEFAULT_SPACE_ACCENTS) {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'swatch-btn';
    swatch.style.backgroundColor = hex;
    swatch.title = hex;
    swatch.setAttribute('aria-label', `Select color ${hex}`);
    if (hex.toLowerCase() === selectedAccent.toLowerCase()) {
      swatch.classList.add('is-selected');
    }
    swatch.addEventListener('click', () => {
      selectedAccent = hex;
      for (const b of swatchButtons) {
        b.classList.toggle('is-selected', b === swatch);
      }
    });
    swatchButtons.push(swatch);
    swatchGrid.appendChild(swatch);
  }
  colorField.append(colorLabel, swatchGrid);

  form.append(nameField, colorField);

  if (mode === 'edit' && space) {
    const extra = document.createElement('div');
    extra.className = 'modal-extra-actions';

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'modal-action-row-btn';
    importBtn.textContent = 'Import Spaces & Tabs from Arc';
    importBtn.addEventListener('click', () => {
      closeModal();
      void window.arcSidebar.importFromArc();
    });
    extra.appendChild(importBtn);

    if (currentSnapshot && currentSnapshot.workspace.spaces.length > 1) {
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'modal-action-row-btn danger';
      deleteBtn.textContent = 'Delete Space';
      deleteBtn.addEventListener('click', () => {
        closeModal();
        void window.arcSidebar.deleteSpace(space.id);
      });
      extra.appendChild(deleteBtn);
    }

    form.appendChild(extra);
  }

  form.appendChild(
    createModalFooter(mode === 'create' ? 'Create Space' : 'Save', closeModal),
  );

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const title = nameInput.value.trim();
    if (!title) {
      nameInput.focus();
      return;
    }
    closeModal();
    if (mode === 'create') {
      void window.arcSidebar.createSpace(title, selectedAccent);
    } else if (space) {
      void window.arcSidebar.updateSpace(space.id, {
        title,
        accentHex: selectedAccent,
      });
    }
  });

  openModal(mode === 'create' ? 'New Space' : 'Space Settings', form);
  window.requestAnimationFrame(() => {
    nameInput.focus();
    nameInput.select();
  });
}

function openNewFolderModal(spaceId: string, parentFolderId?: string): void {
  const form = document.createElement('form');
  form.className = 'modal-form';

  const field = document.createElement('div');
  field.className = 'modal-field';
  const label = document.createElement('label');
  label.className = 'modal-label';
  label.textContent = parentFolderId ? 'Subfolder Name' : 'Folder Name';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'modal-input';
  input.placeholder = 'e.g. Docs, Projects, Reading';
  field.append(label, input);

  form.append(field, createModalFooter('Create Folder', closeModal));

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    closeModal();
    void window.arcSidebar.createFolder(spaceId, title, parentFolderId);
  });

  openModal(parentFolderId ? 'New Subfolder' : 'New Folder', form);
  window.requestAnimationFrame(() => input.focus());
}

function openNewTabInFolderModal(spaceId: string, folder: FolderItem): void {
  const form = document.createElement('form');
  form.className = 'modal-form';

  const field = document.createElement('div');
  field.className = 'modal-field';
  const label = document.createElement('label');
  label.className = 'modal-label';
  label.textContent = `URL or search for "${folder.title}"`;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'modal-input';
  input.placeholder = 'https://example.com or search query';
  field.append(label, input);

  form.append(field, createModalFooter('Add Tab', closeModal));

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const raw = input.value.trim();
    if (!raw) {
      input.focus();
      return;
    }
    const searchEngine = currentSnapshot?.workspace.searchEngineUrl;
    const resolved = resolveNavigationInput(raw, searchEngine);
    closeModal();
    void window.arcSidebar.createTab(resolved.url, {
      pinned: true,
      folderId: folder.id,
      spaceId,
    });
  });

  openModal('New Tab in Folder', form);
  window.requestAnimationFrame(() => input.focus());
}

function openRenameItemModal(tab: TabItem): void {
  const form = document.createElement('form');
  form.className = 'modal-form';

  const field = document.createElement('div');
  field.className = 'modal-field';
  const label = document.createElement('label');
  label.className = 'modal-label';
  label.textContent = 'Tab Name';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'modal-input';
  input.value = tab.customTitle || tab.title;
  field.append(label, input);

  form.append(field, createModalFooter('Rename', closeModal));

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    closeModal();
    void window.arcSidebar.renameItem(tab.id, title);
  });

  openModal('Rename Favorite', form);
  window.requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

/* ===========================
   Toast Notifications
   =========================== */
function showToast(toast: { id: number; message: string }): void {
  lastToastId = toast.id;
  els.toastMessage.textContent = toast.message;
  els.toastPill.classList.add('is-visible');

  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    els.toastPill.classList.remove('is-visible');
    toastTimer = null;
  }, TOAST_DURATION_MS);
}

/* ===========================
   Section Container Drop Zones
   =========================== */
function setupSectionDropZones(): void {
  els.favoritesSection.addEventListener('dragover', (ev) => {
    if (!dragState || dragState.itemType !== 'tab' || !currentSnapshot) return;
    const activeSpace = getActiveSpace(currentSnapshot.workspace);
    if (!activeSpace) return;
    ev.preventDefault();
    const target: DropTarget = {
      spaceId: activeSpace.id,
      section: 'favorites',
      index: currentSnapshot.workspace.favoriteIds.length,
    };
    setDropIndicator(els.favoritesSection, 'drop-inside', target);
  });
  els.favoritesSection.addEventListener('drop', commitDrop);

  els.pinnedSection.addEventListener('dragover', (ev) => {
    if (!dragState || !currentSnapshot) return;
    const activeSpace = getActiveSpace(currentSnapshot.workspace);
    if (!activeSpace) return;
    const target: DropTarget = {
      spaceId: activeSpace.id,
      section: 'pinned',
      index: activeSpace.pinnedIds.length,
    };
    if (!canDropOnTarget(currentSnapshot.workspace, dragState, target)) return;
    ev.preventDefault();
    setDropIndicator(els.pinnedSection, 'drop-inside', target);
  });
  els.pinnedSection.addEventListener('drop', commitDrop);

  els.unpinnedSection.addEventListener('dragover', (ev) => {
    if (!dragState || dragState.itemType !== 'tab' || !currentSnapshot) return;
    const activeSpace = getActiveSpace(currentSnapshot.workspace);
    if (!activeSpace) return;
    ev.preventDefault();
    const target: DropTarget = {
      spaceId: activeSpace.id,
      section: 'unpinned',
      index: activeSpace.unpinnedIds.length,
    };
    setDropIndicator(els.unpinnedSection, 'drop-inside', target);
  });
  els.unpinnedSection.addEventListener('drop', commitDrop);

  document.addEventListener('dragend', () => endDrag());
}

/* ===========================
   Sidebar Resizer (RAF-throttled)
   =========================== */
function setupResizer(): void {
  const flushResize = () => {
    resizeRafId = null;
    if (pendingResizeWidth === null) return;
    const width = pendingResizeWidth;
    pendingResizeWidth = null;
    void window.arcSidebar.setSidebarWidth(width);
  };

  els.resizer.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    isResizing = true;
    document.body.classList.add('sidebar-resizing');
    els.resizer.setPointerCapture(ev.pointerId);
  });

  els.resizer.addEventListener('pointermove', (ev) => {
    if (!isResizing) return;
    const clamped = Math.round(
      Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, ev.clientX)),
    );
    document.documentElement.style.setProperty('--sidebar-width', `${clamped}px`);
    pendingResizeWidth = clamped;
    if (resizeRafId === null) {
      resizeRafId = window.requestAnimationFrame(flushResize);
    }
  });

  const finishResize = (ev: PointerEvent) => {
    if (!isResizing) return;
    isResizing = false;
    document.body.classList.remove('sidebar-resizing');
    if (els.resizer.hasPointerCapture(ev.pointerId)) {
      els.resizer.releasePointerCapture(ev.pointerId);
    }
    if (resizeRafId !== null) {
      window.cancelAnimationFrame(resizeRafId);
      resizeRafId = null;
    }
    if (pendingResizeWidth !== null) {
      const finalWidth = pendingResizeWidth;
      pendingResizeWidth = null;
      void window.arcSidebar.setSidebarWidth(finalWidth);
    }
  };

  els.resizer.addEventListener('pointerup', finishResize);
  els.resizer.addEventListener('pointercancel', finishResize);
}

/* ===========================
   Event Wiring & Bootstrap
   =========================== */
function setupStaticListeners(): void {
  els.btnCollapse.addEventListener('click', () => {
    void window.arcSidebar.toggleSidebar();
  });
  els.expandBtn.addEventListener('click', () => {
    void window.arcSidebar.toggleSidebar();
  });

  els.btnBack.addEventListener('click', () => {
    void window.arcSidebar.navBack();
  });
  els.btnForward.addEventListener('click', () => {
    void window.arcSidebar.navForward();
  });
  els.btnReload.addEventListener('click', (ev) => {
    void window.arcSidebar.navReload(ev.shiftKey);
  });
  els.btnDevtools.addEventListener('click', () => {
    void window.arcSidebar.openDevTools();
  });

  els.urlPill.addEventListener('click', () => {
    void window.arcSidebar.openCommandBar('navigate');
  });
  els.urlPill.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      void window.arcSidebar.openCommandBar('navigate');
    }
  });
  els.btnCopyUrl.addEventListener('click', (ev) => {
    ev.stopPropagation();
    void window.arcSidebar.copyUrl();
  });

  els.btnNewFolder.addEventListener('click', () => {
    if (!currentSnapshot) return;
    const activeSpace = getActiveSpace(currentSnapshot.workspace);
    if (!activeSpace) return;
    openNewFolderModal(activeSpace.id);
  });

  els.btnSpaceOptions.addEventListener('click', () => {
    if (!currentSnapshot) return;
    const activeSpace = getActiveSpace(currentSnapshot.workspace);
    if (!activeSpace) return;
    openSpaceModal('edit', activeSpace);
  });

  els.btnNewTab.addEventListener('click', () => {
    void window.arcSidebar.openCommandBar('new-tab');
  });

  els.btnClearUnpinned.addEventListener('click', () => {
    if (!currentSnapshot) return;
    const activeSpace = getActiveSpace(currentSnapshot.workspace);
    if (!activeSpace) return;
    void window.arcSidebar.clearUnpinned(activeSpace.id);
  });

  els.btnAddSpace.addEventListener('click', () => {
    openSpaceModal('create');
  });

  els.btnEmptyOpenCmd.addEventListener('click', () => {
    void window.arcSidebar.openCommandBar('new-tab');
  });

  els.btnEmptyImportArc.addEventListener('click', () => {
    void window.arcSidebar.importFromArc();
  });

  els.modalCloseBtn.addEventListener('click', closeModal);
  els.modalBackdrop.addEventListener('click', (ev) => {
    if (ev.target === els.modalBackdrop) {
      closeModal();
    }
  });

  document.addEventListener('pointerdown', (ev) => {
    if (!els.contextMenu.hidden) {
      const target = ev.target as Node | null;
      if (!target || !els.contextMenu.contains(target)) {
        closeContextMenu();
      }
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      if (!els.contextMenu.hidden) {
        closeContextMenu();
      } else if (!els.modalBackdrop.hidden) {
        closeModal();
      }
    }
  });

  window.addEventListener('blur', closeContextMenu);
}

async function init(): Promise<void> {
  setupStaticListeners();
  setupSectionDropZones();
  setupResizer();

  window.arcSidebar.onStateUpdate((snapshot) => {
    render(snapshot);
  });

  window.arcSidebar.onToast((toast) => {
    showToast(toast);
  });

  const initial = await window.arcSidebar.getSnapshot();
  render(initial);
}

void init();
