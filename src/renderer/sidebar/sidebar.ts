import { installTooltips, setTooltip } from '../shared/tooltips';
import type { CertificateExceptionEntry } from '../../shared/cert-errors';
import { formatBytes, type DownloadRecord } from '../../shared/downloads';
import type {
  AppSnapshot,
  DropTarget,
  FolderItem,
  NativeContextMenuItem,
  SidebarBridge,
  SidebarItem,
  Space,
  TabItem,
  TabRuntimeState,
  WorkspaceState,
} from '../../shared/types';
import { normalizePermissionOrigin, type SitePermissionEntry } from '../../shared/permissions';
import { isSafeInlineFaviconDataUri } from '../../shared/private-session';
import {
  getConnectionSecurityState,
  getDisplayHost,
  getMonogram,
  getMonogramColor,
  resolveNavigationInput,
  splitDisplayUrlParts,
  type ConnectionSecurityState,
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
const MAC_INLINE_NAV_MIN_WIDTH = 236;

function syncMacInlineNav(width: number, platform: NodeJS.Platform | undefined): void {
  document.body.classList.toggle(
    'mac-inline-nav',
    platform === 'darwin' && width >= MAC_INLINE_NAV_MIN_WIDTH,
  );
}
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
  urlPillIcon: getEl<HTMLSpanElement>('url-pill-icon'),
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
  search: {
    size: 13,
    paths: [
      {
        tag: 'circle' as const,
        attrs: { cx: '7.25', cy: '7.25', r: '4.75', stroke: 'currentColor', 'stroke-width': '1.45' },
      },
      {
        tag: 'path' as const,
        attrs: {
          d: 'M10.9 10.9L13.75 13.75',
          stroke: 'currentColor',
          'stroke-width': '1.5',
          'stroke-linecap': 'round',
        },
      },
    ],
  },
  lock: {
    size: 13,
    paths: [
      {
        tag: 'rect' as const,
        attrs: {
          x: '3.25',
          y: '7',
          width: '9.5',
          height: '6.5',
          rx: '1.7',
          stroke: 'currentColor',
          'stroke-width': '1.4',
        },
      },
      {
        tag: 'path' as const,
        attrs: {
          d: 'M5.25 7V5.25a2.75 2.75 0 0 1 5.5 0V7',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
        },
      },
    ],
  },
  warning: {
    size: 13,
    paths: [
      {
        tag: 'path' as const,
        attrs: {
          d: 'M8 2.4L14 13.1H2L8 2.4Z',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linejoin': 'round',
        },
      },
      {
        tag: 'path' as const,
        attrs: {
          d: 'M8 6.1V9.3',
          stroke: 'currentColor',
          'stroke-width': '1.45',
          'stroke-linecap': 'round',
        },
      },
      {
        tag: 'circle' as const,
        attrs: { cx: '8', cy: '11.2', r: '0.75', fill: 'currentColor' },
      },
    ],
  },
};

let lastUrlSecurityState: ConnectionSecurityState | null = null;
let currentActiveOrigin: string | null = null;
let currentActivePermissions: SitePermissionEntry[] = [];
let currentActiveCertException: CertificateExceptionEntry | null = null;

function setUrlSecurityIndicator(
  security: ConnectionSecurityState,
  origin: string | null,
  permissions: SitePermissionEntry[],
  certException: CertificateExceptionEntry | null,
): void {
  currentActiveOrigin = origin;
  currentActivePermissions = permissions;
  currentActiveCertException = certException;

  const effectiveSecurity: ConnectionSecurityState = certException ? 'insecure' : security;
  const activeCapture = permissions.filter((p) => p.decision === 'allow' && p.sensitiveCapture);
  const hasAnyPermissions = permissions.length > 0;

  els.urlPill.classList.toggle('is-insecure', effectiveSecurity === 'insecure');
  els.urlPill.classList.toggle('is-secure', effectiveSecurity === 'secure');
  els.urlPill.classList.toggle('has-active-capture', activeCapture.length > 0);
  els.urlPill.classList.toggle(
    'has-site-permissions',
    activeCapture.length === 0 && hasAnyPermissions,
  );
  els.urlPillIcon.classList.toggle('is-interactive', origin !== null);

  if (lastUrlSecurityState !== effectiveSecurity) {
    lastUrlSecurityState = effectiveSecurity;
    const spec =
      effectiveSecurity === 'insecure'
        ? ICON_SPECS.warning
        : effectiveSecurity === 'secure'
          ? ICON_SPECS.lock
          : ICON_SPECS.search;
    els.urlPillIcon.replaceChildren(createSvgIcon(spec.size, spec.paths));
  }

  let iconTooltip = '';
  if (activeCapture.length > 0) {
    const names = activeCapture.map((p) => p.label).join(', ');
    iconTooltip = `Active: ${names} · Click to manage or revoke`;
  } else if (certException) {
    iconTooltip = 'Not secure · Certificate exception active (Session only) · Click to manage';
  } else if (effectiveSecurity === 'insecure') {
    iconTooltip = hasAnyPermissions
      ? 'Not secure (HTTP) · Click to manage permissions'
      : 'Not secure · Unencrypted HTTP connection';
  } else if (effectiveSecurity === 'secure') {
    iconTooltip = hasAnyPermissions
      ? 'Secure (HTTPS) · Click to manage permissions'
      : 'Connection is secure (HTTPS) · Site info';
  }

  setTooltip(
    els.urlPillIcon,
    iconTooltip,
    effectiveSecurity === 'insecure' ? 'warning' : 'default',
  );
  els.urlPill.setAttribute(
    'aria-label',
    certException
      ? 'Address bar — Certificate warning bypassed'
      : effectiveSecurity === 'insecure'
        ? 'Address bar — Not secure (HTTP)'
        : effectiveSecurity === 'secure'
          ? 'Address bar — Secure (HTTPS)'
          : 'Address bar',
  );
}

async function openSitePermissionsMenu(): Promise<void> {
  const origin = currentActiveOrigin;
  if (!origin) return;

  const security = lastUrlSecurityState;
  const certException = currentActiveCertException;
  const host = getDisplayHost(origin) || origin;
  const items: NativeContextMenuItem[] = [
    {
      label: certException
        ? `Certificate warning bypassed (${certException.errorCode}) — ${host}`
        : security === 'insecure'
          ? `Not secure (HTTP) — ${host}`
          : `Secure connection (HTTPS) — ${host}`,
      enabled: false,
    },
  ];

  if (certException) {
    items.push({
      id: 'revoke-cert-exception',
      label: `Revoke Certificate Exception for ${host}`,
    });
  }

  items.push({ type: 'separator' });

  if (currentActivePermissions.length === 0) {
    items.push({ label: 'No site permissions set', enabled: false });
  } else {
    for (const perm of currentActivePermissions) {
      const statusLabel = perm.decision === 'allow' ? 'Allowed' : 'Blocked';
      const actionVerb = perm.decision === 'allow' ? 'Revoke' : 'Clear';
      items.push({
        id: `revoke:${perm.key}`,
        label: `${perm.label}: ${statusLabel} (${actionVerb})`,
      });
    }
    items.push({ type: 'separator' });
    items.push({
      id: 'revoke-all',
      label: `Reset All Permissions for ${host}`,
    });
  }

  const chosen = await window.arcSidebar.showContextMenu(items);
  if (!chosen) return;
  if (chosen === 'revoke-cert-exception') {
    await window.arcSidebar.revokeCertificateException(origin);
  } else if (chosen === 'revoke-all') {
    await window.arcSidebar.revokeSitePermission(origin);
  } else if (chosen.startsWith('revoke:')) {
    await window.arcSidebar.revokeSitePermission(origin, chosen.slice('revoke:'.length));
  }
}

function isSafeFaviconUrl(url: string | undefined): url is string {
  if (!url) return false;
  return isSafeInlineFaviconDataUri(url);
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
  const sysTheme = snapshot.systemTheme;

  if (sysTheme) {
    root.style.setProperty('--space-accent', sysTheme.accent);
    root.style.setProperty('--space-surface', sysTheme.background);
    root.style.setProperty('--space-surface-end', sysTheme.darkBackground);
    root.style.setProperty('--text-primary', sysTheme.foreground);
    root.style.setProperty('--surface-active', sysTheme.selection);
    root.style.setProperty('--danger', sysTheme.danger);
    document.body.classList.toggle('theme-light', sysTheme.mode === 'light');
  } else {
    root.style.removeProperty('--text-primary');
    root.style.removeProperty('--surface-active');
    root.style.removeProperty('--danger');
    if (space) {
      root.style.setProperty('--space-accent', space.theme.accent);
      root.style.setProperty('--space-surface', space.theme.surface);
      root.style.setProperty(
        '--space-surface-end',
        space.theme.surfaceEnd ?? space.theme.surface,
      );
      document.body.classList.toggle('theme-light', space.theme.appearance === 'light');
    }
  }

  document.body.classList.toggle('platform-darwin', snapshot.platform === 'darwin');

  if (!isResizing) {
    const clampedWidth = Math.max(
      MIN_SIDEBAR_WIDTH,
      Math.min(MAX_SIDEBAR_WIDTH, snapshot.workspace.sidebar.width),
    );
    root.style.setProperty('--sidebar-width', `${clampedWidth}px`);
    syncMacInlineNav(clampedWidth, snapshot.platform);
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
  setTooltip(els.btnCollapse, `Toggle Sidebar (${mod}S)`);
  setTooltip(els.expandBtn, `Expand Sidebar (${mod}S)`);
  setTooltip(els.btnBack, `Back (${mod}[)`);
  setTooltip(els.btnForward, `Forward (${mod}])`);
  setTooltip(els.btnReload, `Reload (${mod}R)`);
  setTooltip(els.btnDevtools, `Developer Tools (${mod}${alt}I)`);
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
    const security = getConnectionSecurityState(effectiveUrl);
    const activeOrigin = normalizePermissionOrigin(effectiveUrl);
    const originPerms = (activeOrigin && snapshot.sitePermissions?.[activeOrigin]) || [];
    const certException =
      (activeOrigin && snapshot.certificateExceptions?.[activeOrigin]) || null;
    setUrlSecurityIndicator(security, activeOrigin, originPerms, certException);

    const urlParts = splitDisplayUrlParts(effectiveUrl);
    if (urlParts) {
      els.urlPillText.textContent = '';
      if (urlParts.subdomain) {
        const subSpan = document.createElement('span');
        subSpan.className = 'url-pill-sub';
        subSpan.textContent = urlParts.subdomain;
        els.urlPillText.appendChild(subSpan);
      }
      const domainSpan = document.createElement('span');
      domainSpan.className = 'url-pill-domain';
      domainSpan.textContent = urlParts.domain;
      els.urlPillText.appendChild(domainSpan);
    } else {
      const displayHost = getDisplayHost(effectiveUrl);
      els.urlPillText.textContent = displayHost || effectiveUrl || getTabDisplayTitle(activeTab);
    }
    els.urlPillText.classList.remove('placeholder');
    setTooltip(
      els.urlPill,
      certException
        ? `Not secure · Certificate exception active (Session only)\n${effectiveUrl || getTabDisplayTitle(activeTab)}`
        : security === 'insecure'
          ? `Not secure · Unencrypted HTTP\n${effectiveUrl || getTabDisplayTitle(activeTab)}`
          : security === 'secure'
            ? `Secure (HTTPS)\n${effectiveUrl || getTabDisplayTitle(activeTab)}`
            : effectiveUrl || getTabDisplayTitle(activeTab),
      certException || security === 'insecure' ? 'warning' : 'default',
    );
    els.btnCopyUrl.hidden = !effectiveUrl;
  } else {
    setUrlSecurityIndicator('neutral', null, [], null);
    els.urlPillText.textContent = 'Search or enter URL...';
    els.urlPillText.classList.add('placeholder');
    setTooltip(els.urlPill, 'Search or enter URL');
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
  if (target.section === 'favorites' && currentSnapshot?.privateSession) {
    return false;
  }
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
  const { workspace, runtime, privateSession } = snapshot;
  const privateCard = document.getElementById('private-session-card') as HTMLDivElement | null;
  const privateLabel = document.getElementById('private-session-label') as HTMLSpanElement | null;

  if (privateSession) {
    els.favoritesGrid.replaceChildren();
    els.favoritesSection.classList.remove('is-empty');
    if (privateCard) privateCard.hidden = false;
    if (privateLabel) privateLabel.textContent = privateSession.label;
    return;
  }

  if (privateCard) privateCard.hidden = true;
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
    setTooltip(tile, host && host !== title ? `${title}\n${host}` : title);
    tile.setAttribute('aria-label', title);

    const favIconKey = rt?.favicon ?? tab.favicon ?? '';
    tile.dataset.iconKey = favIconKey;
    tile.dataset.statusKey = rt?.loading ? 'loading' : rt?.loaded && !isActive ? 'loaded' : 'idle';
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
  setTooltip(row, host && host !== title ? `${title}\n${host}` : title);

  const iconSlot = document.createElement('span');
  iconSlot.className = 'favicon-slot';
  iconSlot.dataset.iconKey = rt?.favicon ?? tab.favicon ?? '';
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
    const indicatorKey = `${Boolean(rt?.loading)}:${Boolean(rt?.audible)}:${Boolean(rt?.loaded && !isActive && !rt.loading)}`;
    indicators.dataset.indicatorKey = indicatorKey;
    populateTabIndicators(indicators, rt, isActive);
    indicators.hidden = indicators.childElementCount === 0;
    row.appendChild(indicators);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tab-close-btn';
    setTooltip(closeBtn, section === 'pinned' ? 'Unload Tab' : 'Close Tab');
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
    setTooltip(btn, `${space.title}${shortcutHint}`);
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
  els.emptyShortcutHint.textContent = snapshot.privateSession
    ? `Isolated private session · Press ${shortcut} to browse without saving history or cookies`
    : `Press ${shortcut} to search or enter a URL`;
}

function populateTabIndicators(
  indicators: HTMLElement,
  rt: TabRuntimeState | undefined,
  isActive: boolean,
): void {
  indicators.replaceChildren();
  if (rt?.loading) {
    const spinner = document.createElement('span');
    spinner.className = 'tab-spinner';
    setTooltip(spinner, 'Loading');
    indicators.appendChild(spinner);
  }
  if (rt?.audible) {
    const audio = document.createElement('span');
    audio.className = 'tab-audible-icon';
    setTooltip(audio, 'Playing audio');
    audio.appendChild(createSvgIcon(ICON_SPECS.audible.size, ICON_SPECS.audible.paths));
    indicators.appendChild(audio);
  }
  if (rt?.loaded && !isActive && !rt.loading) {
    const dot = document.createElement('span');
    dot.className = 'tab-live-dot';
    setTooltip(dot, 'Loaded in background');
    indicators.appendChild(dot);
  }
}

function patchRuntimeInPlace(runtime: Record<string, TabRuntimeState>): void {
  if (!currentSnapshot) return;
  currentSnapshot = { ...currentSnapshot, runtime };
  renderTopNavAndUrl(currentSnapshot);

  const { workspace } = currentSnapshot;
  const activeTabId = workspace.activeTabId;

  const tabRows = document.querySelectorAll<HTMLElement>('.tab-row[data-item-id]');
  for (const row of tabRows) {
    const tabId = row.dataset.itemId;
    if (!tabId) continue;
    const item = workspace.items[tabId];
    if (!item || item.type !== 'tab') continue;
    const rt = runtime[tabId];
    const isActive = activeTabId === tabId;

    const iconSlot = row.querySelector<HTMLElement>('.favicon-slot');
    const nextIconKey = rt?.favicon ?? item.favicon ?? '';
    if (iconSlot && iconSlot.dataset.iconKey !== nextIconKey) {
      iconSlot.dataset.iconKey = nextIconKey;
      iconSlot.replaceChildren(createTabIconElement(item, rt));
    }

    const indicators = row.querySelector<HTMLElement>('.tab-indicators');
    if (indicators) {
      const nextKey = `${Boolean(rt?.loading)}:${Boolean(rt?.audible)}:${Boolean(rt?.loaded && !isActive && !rt.loading)}`;
      if (indicators.dataset.indicatorKey !== nextKey) {
        indicators.dataset.indicatorKey = nextKey;
        populateTabIndicators(indicators, rt, isActive);
        indicators.hidden = indicators.childElementCount === 0;
      }
    }
  }

  const favTiles = els.favoritesGrid.querySelectorAll<HTMLElement>('.favorite-tile[data-item-id]');
  for (const tile of favTiles) {
    const tabId = tile.dataset.itemId;
    if (!tabId) continue;
    const item = workspace.items[tabId];
    if (!item || item.type !== 'tab') continue;
    const rt = runtime[tabId];
    const isActive = activeTabId === tabId;

    const nextIconKey = rt?.favicon ?? item.favicon ?? '';
    if (tile.dataset.iconKey !== nextIconKey) {
      tile.dataset.iconKey = nextIconKey;
      const oldIcon = tile.querySelector('.favicon-img, .monogram-badge');
      if (oldIcon) {
        oldIcon.replaceWith(createTabIconElement(item, rt));
      }
    }

    const nextStatusKey = rt?.loading ? 'loading' : rt?.loaded && !isActive ? 'loaded' : 'idle';
    if (tile.dataset.statusKey !== nextStatusKey) {
      tile.dataset.statusKey = nextStatusKey;
      tile.querySelector('.favorite-loading-ring')?.remove();
      tile.querySelector('.favorite-status-dot')?.remove();
      if (nextStatusKey === 'loading') {
        const ring = document.createElement('span');
        ring.className = 'favorite-loading-ring';
        tile.appendChild(ring);
      } else if (nextStatusKey === 'loaded') {
        const dot = document.createElement('span');
        dot.className = 'favorite-status-dot';
        tile.appendChild(dot);
      }
    }
  }
}

function render(snapshot: AppSnapshot, forceTabs = false): void {
  currentSnapshot = snapshot;
  document.body.classList.toggle('is-private-window', Boolean(snapshot.privateSession));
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
   Context Menus (Native Electron Menu — never clipped by WebContentsView)
   =========================== */
function closeContextMenu(): void {
  els.contextMenu.hidden = true;
  els.contextMenu.replaceChildren();
}

function buildMoveToSpaceMenuItem(
  itemId: string,
  handlers: Map<string, () => void>,
): NativeContextMenuItem | null {
  if (!currentSnapshot) return null;
  const otherSpaces = currentSnapshot.workspace.spaces.filter(
    (s) => s.id !== currentSnapshot?.workspace.activeSpaceId,
  );
  if (otherSpaces.length === 0) return null;

  const submenu: NativeContextMenuItem[] = otherSpaces.map((space) => {
    const id = `move-to-space:${space.id}`;
    handlers.set(id, () => {
      void window.arcSidebar.moveTabToSpace(itemId, space.id);
    });
    return { id, label: space.title };
  });

  return { label: 'Move to Space', submenu };
}

function showNativeMenu(
  items: NativeContextMenuItem[],
  handlers: Map<string, () => void>,
): void {
  void window.arcSidebar.showContextMenu(items).then((actionId) => {
    if (!actionId) return;
    handlers.get(actionId)?.();
  });
}

function beginInlineRename(itemId: string): void {
  renamingItemId = itemId;
  if (currentSnapshot) {
    render(currentSnapshot, true);
  }
}

function openTabContextMenu(
  _ev: MouseEvent,
  tab: TabItem,
  section: 'favorites' | 'pinned' | 'unpinned',
): void {
  if (!currentSnapshot) return;
  const rt = currentSnapshot.runtime[tab.id];
  const effectiveUrl = getEffectiveTabUrl(tab, rt);

  const items: NativeContextMenuItem[] = [];
  const handlers = new Map<string, () => void>();
  const add = (id: string, label: string, fn: () => void) => {
    handlers.set(id, fn);
    items.push({ id, label });
  };

  add('open', 'Open', () => {
    void window.arcSidebar.activateTab(tab.id);
  });

  if (effectiveUrl) {
    add('copy-url', 'Copy URL', () => {
      void window.arcSidebar.copyUrl(effectiveUrl);
    });
  }

  if (section !== 'favorites') {
    add('rename', 'Rename', () => {
      beginInlineRename(tab.id);
    });
  } else {
    add('rename', 'Rename', () => {
      openRenameItemModal(tab);
    });
  }

  add('toggle-pin', section === 'unpinned' ? 'Pin Tab' : 'Unpin Tab', () => {
    void window.arcSidebar.togglePin(tab.id);
  });

  add('duplicate', 'Duplicate', () => {
    void window.arcSidebar.duplicateTab(tab.id);
  });

  if (section !== 'favorites') {
    const moveItem = buildMoveToSpaceMenuItem(tab.id, handlers);
    if (moveItem) {
      items.push({ type: 'separator' }, moveItem);
    }
  }

  items.push({ type: 'separator' });

  if (rt?.loaded && section !== 'unpinned') {
    add('unload', 'Unload Tab', () => {
      void window.arcSidebar.closeTab(tab.id, false);
    });
  }

  add('close', section === 'unpinned' ? 'Close Tab' : 'Remove Tab', () => {
    void window.arcSidebar.closeTab(tab.id, true);
  });

  showNativeMenu(items, handlers);
}

function openFolderContextMenu(
  _ev: MouseEvent,
  folder: FolderItem,
  spaceId: string,
): void {
  const items: NativeContextMenuItem[] = [];
  const handlers = new Map<string, () => void>();
  const add = (id: string, label: string, fn: () => void) => {
    handlers.set(id, fn);
    items.push({ id, label });
  };

  add('new-tab', 'New Tab in Folder', () => {
    openNewTabInFolderModal(spaceId, folder);
  });

  add('new-subfolder', 'New Subfolder', () => {
    openNewFolderModal(spaceId, folder.id);
  });

  add('rename', 'Rename Folder', () => {
    beginInlineRename(folder.id);
  });

  const moveItem = buildMoveToSpaceMenuItem(folder.id, handlers);
  if (moveItem) {
    items.push({ type: 'separator' }, moveItem);
  }

  items.push({ type: 'separator' });
  add('delete', 'Delete Folder', () => {
    void window.arcSidebar.deleteItem(folder.id);
  });

  showNativeMenu(items, handlers);
}

function openSpaceContextMenu(_ev: MouseEvent, space: Space): void {
  if (!currentSnapshot) return;
  const items: NativeContextMenuItem[] = [];
  const handlers = new Map<string, () => void>();
  const add = (id: string, label: string, fn: () => void) => {
    handlers.set(id, fn);
    items.push({ id, label });
  };

  add('edit', 'Edit Space', () => {
    openSpaceModal('edit', space);
  });

  if (currentSnapshot.workspace.spaces.length > 1) {
    items.push({ type: 'separator' });
    add('delete', 'Delete Space', () => {
      void window.arcSidebar.deleteSpace(space.id);
    });
  }

  showNativeMenu(items, handlers);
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
  const accentHex =
    mode === 'edit' && space
      ? space.theme.accent
      : (DEFAULT_SPACE_ACCENTS[0] ?? '#6cb9d9');
  const canDelete = Boolean(
    mode === 'edit' && space && currentSnapshot && currentSnapshot.workspace.spaces.length > 1,
  );

  void window.arcSidebar
    .openModal({
      kind: 'space',
      mode,
      title: mode === 'edit' && space ? space.title : '',
      accentHex,
      accents: [...DEFAULT_SPACE_ACCENTS],
      canDelete,
    })
    .then((result) => {
      if (!result || result.kind !== 'space') return;
      if (result.action === 'import-arc') {
        void window.arcSidebar.importFromArc();
        return;
      }
      if (result.action === 'delete' && space) {
        void window.arcSidebar.deleteSpace(space.id);
        return;
      }
      if (result.action === 'save') {
        if (mode === 'create') {
          void window.arcSidebar.createSpace(result.title, result.accentHex);
        } else if (space) {
          void window.arcSidebar.updateSpace(space.id, {
            title: result.title,
            accentHex: result.accentHex,
          });
        }
      }
    });
}

function openNewFolderModal(spaceId: string, parentFolderId?: string): void {
  void window.arcSidebar
    .openModal({ kind: 'folder', isSubfolder: Boolean(parentFolderId) })
    .then((result) => {
      if (!result || result.kind !== 'folder') return;
      void window.arcSidebar.createFolder(spaceId, result.title, parentFolderId);
    });
}

function openNewTabInFolderModal(spaceId: string, folder: FolderItem): void {
  void window.arcSidebar
    .openModal({ kind: 'tab-in-folder', folderTitle: folder.title })
    .then((result) => {
      if (!result || result.kind !== 'tab-in-folder') return;
      const searchEngine = currentSnapshot?.workspace.searchEngineUrl;
      const resolved = resolveNavigationInput(result.rawInput, searchEngine);
      void window.arcSidebar.createTab(resolved.url, {
        pinned: true,
        folderId: folder.id,
        spaceId,
      });
    });
}

function openRenameItemModal(tab: TabItem): void {
  void window.arcSidebar
    .openModal({ kind: 'rename-tab', currentTitle: tab.customTitle || tab.title })
    .then((result) => {
      if (!result || result.kind !== 'rename-tab') return;
      void window.arcSidebar.renameItem(tab.id, result.title);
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
    syncMacInlineNav(clamped, currentSnapshot?.platform);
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

  els.urlPillIcon.addEventListener('click', (ev) => {
    if (!currentActiveOrigin) return;
    ev.stopPropagation();
    void openSitePermissionsMenu();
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

  window.arcSidebar.onRuntimeUpdate((runtime) => {
    patchRuntimeInPlace(runtime);
  });

  window.arcSidebar.onToast((toast) => {
    showToast(toast);
  });

  const downloadDock = document.getElementById('download-dock') as HTMLDivElement | null;
  const downloadsBtn = document.getElementById('btn-downloads') as HTMLButtonElement | null;
  const historyBtn = document.getElementById('btn-history') as HTMLButtonElement | null;
  const privateNewSessionBtn = document.getElementById(
    'btn-private-new-session',
  ) as HTMLButtonElement | null;
  let dismissedCompletedId: string | null = null;
  let dismissTimer: number | null = null;

  historyBtn?.addEventListener('click', () => {
    void window.arcSidebar.openHistoryTab();
  });

  privateNewSessionBtn?.addEventListener('click', () => {
    void window.arcSidebar.resetPrivateSession();
  });

  downloadsBtn?.addEventListener('click', () => {
    void window.arcSidebar.openDownloadsOverlay();
  });

  function renderDownloadsDock(downloads: DownloadRecord[]): void {
    const active = downloads.filter((d) => d.status === 'progressing');
    if (downloadsBtn) {
      downloadsBtn.hidden = downloads.length === 0;
      downloadsBtn.classList.toggle('is-active', active.length > 0);
    }
    if (!downloadDock) return;

    const latest = active[0] ?? downloads[0];
    if (!latest) {
      downloadDock.hidden = true;
      downloadDock.replaceChildren();
      return;
    }

    if (latest.status !== 'progressing' && latest.id === dismissedCompletedId) {
      downloadDock.hidden = true;
      downloadDock.replaceChildren();
      return;
    }

    if (latest.status === 'completed') {
      if (dismissTimer !== null) window.clearTimeout(dismissTimer);
      dismissTimer = window.setTimeout(() => {
        dismissedCompletedId = latest.id;
        downloadDock.hidden = true;
      }, 10_000);
    } else if (dismissTimer !== null) {
      window.clearTimeout(dismissTimer);
      dismissTimer = null;
    }

    downloadDock.hidden = false;
    downloadDock.classList.toggle('is-complete', latest.status === 'completed');
    downloadDock.replaceChildren();

    const top = document.createElement('div');
    top.className = 'dl-dock-top';

    const name = document.createElement('div');
    name.className = 'dl-dock-name';
    name.textContent =
      latest.status === 'completed'
        ? `✓ ${latest.filename}`
        : active.length > 1
          ? `${latest.filename} (+${active.length - 1})`
          : latest.filename;
    setTooltip(name, latest.filename);

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'dl-dock-close';
    close.textContent = '×';
    setTooltip(close, latest.status === 'progressing' ? 'Cancel download' : 'Dismiss');
    close.addEventListener('click', () => {
      if (latest.status === 'progressing') {
        void window.arcSidebar.cancelDownload(latest.id);
      } else {
        dismissedCompletedId = latest.id;
        downloadDock.hidden = true;
      }
    });

    top.append(name, close);
    downloadDock.appendChild(top);

    if (latest.status === 'progressing') {
      const meta = document.createElement('div');
      meta.className = 'dl-dock-meta';
      const pct =
        latest.totalBytes > 0
          ? Math.round((latest.receivedBytes / latest.totalBytes) * 100)
          : null;
      meta.textContent =
        latest.totalBytes > 0
          ? `${formatBytes(latest.receivedBytes)} / ${formatBytes(latest.totalBytes)} (${pct}%)`
          : `${formatBytes(latest.receivedBytes)} · Downloading…`;
      downloadDock.appendChild(meta);

      const bar = document.createElement('div');
      bar.className = 'dl-dock-bar';
      const fill = document.createElement('div');
      fill.className = 'dl-dock-fill';
      fill.style.width = `${pct !== null ? Math.max(4, pct) : 35}%`;
      bar.appendChild(fill);
      downloadDock.appendChild(bar);
    } else if (latest.status === 'completed') {
      const actions = document.createElement('div');
      actions.className = 'dl-dock-actions';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'dl-dock-btn';
      openBtn.textContent = 'Open';
      openBtn.addEventListener('click', () => {
        void window.arcSidebar.openDownloadedFile(latest.id);
      });

      const finderBtn = document.createElement('button');
      finderBtn.type = 'button';
      finderBtn.className = 'dl-dock-btn';
      finderBtn.textContent = 'Finder';
      finderBtn.addEventListener('click', () => {
        void window.arcSidebar.showDownloadInFinder(latest.id);
      });

      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = 'dl-dock-btn';
      allBtn.textContent = 'All';
      allBtn.addEventListener('click', () => {
        void window.arcSidebar.openDownloadsOverlay();
      });

      actions.append(openBtn, finderBtn, allBtn);
      downloadDock.appendChild(actions);
    } else {
      const meta = document.createElement('div');
      meta.className = 'dl-dock-meta';
      meta.textContent = latest.status === 'cancelled' ? 'Cancelled' : 'Interrupted';
      downloadDock.appendChild(meta);
    }
  }

  window.arcSidebar.onDownloadsUpdate(renderDownloadsDock);
  void window.arcSidebar.getDownloads().then(renderDownloadsDock);

  const initial = await window.arcSidebar.getSnapshot();
  if (historyBtn) {
    setTooltip(historyBtn, initial.platform === 'darwin' ? 'History (⌘Y)' : 'History (Ctrl+H)');
  }
  if (downloadsBtn) {
    setTooltip(downloadsBtn, initial.platform === 'darwin' ? 'Downloads (⌘J)' : 'Downloads (Ctrl+J)');
  }
  installTooltips({
    getBounds: (target) => {
      if (els.sidebar.contains(target)) {
        const rect = els.sidebar.getBoundingClientRect();
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      }
      return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    },
  });
  render(initial);
}

void init();
