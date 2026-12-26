import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  session,
  webContents,
  type Input,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
} from 'electron';
import { importArcFromFile } from '../shared/arc-importer';
import {
  closeTabAndRecord,
  restoreLastClosedTab,
  type ClosedTabEntry,
} from '../shared/closed-tabs';
import {
  HISTORY_URL,
  isHistoryUrl,
  type HistoryClearRange,
  type HistorySearchParams,
} from '../shared/history';
import { TabActivationHistory } from '../shared/tab-history';
import { matchShortcut } from '../shared/shortcuts';
import { formatHttpAuthPrompt } from '../shared/http-auth';
import { formatWindowTitle, isAllowedTabUrl } from '../shared/url-utils';
import { installSessionPermissionHandlers, type PermissionController } from './permissions';
import { isAuthorizedIpcEvent, registerTrustedUiView } from './ipc-auth';
import {
  IPC,
  type AppSnapshot,
  type ArcDetectionInfo,
  type ArcMigrationSummary,
  type CommandBarAction,
  type CommandBarMode,
  type DropTarget,
  type HistoryOpenPayload,
  type ModalOpenPayload,
  type ModalResult,
  type NativeContextMenuItem,
  type SystemTheme,
  type TabItem,
  type WorkspaceState,
} from '../shared/types';
import { extractExternalUrlsFromArgv, resolveNavigationInput } from '../shared/url-utils';
import * as ops from '../shared/workspace-ops';
import {
  applyPendingArcStorageMigrationSync,
  detectArcInstallation,
  importArcCookiesIntoSession,
  scheduleArcStorageMigration,
} from './arc-session-migrator';
import { CommandBarController } from './command-bar-view';
import { DownloadManager } from './download-manager';
import { DownloadsOverlayController } from './downloads-view';
import { FindBarController } from './find-bar-view';
import { HistoryStore } from './history-store';
import { LinkPreviewController } from './link-preview-view';
import { ModalController } from './modal-view';
import { OmarchyThemeWatcher } from './omarchy-theme';
import {
  setupApplicationMenu,
  type MenuActions,
  type MenuWorkspaceSnapshot,
} from './menu';
import { WorkspaceStore } from './store';
import { checkForUpdates, initAutoUpdater } from './updater';
import { ViewManager, type ShortcutEvent, type ViewLayout } from './view-manager';

const FRAME_INSET = 8;
const DEFAULT_NEW_TAB_URL = 'https://www.google.com';
const DEFAULT_NEW_TAB_TITLE = 'Google';
const MIN_SIDEBAR_WIDTH = 180;
const MAX_SIDEBAR_WIDTH = 440;
const FALLBACK_BG = '#13151a';

let store: WorkspaceStore | null = null;
let state: WorkspaceState | null = null;
let mainWindow: BrowserWindow | null = null;
let viewManager: ViewManager | null = null;
let commandBar: CommandBarController | null = null;
let findBar: FindBarController | null = null;
let linkPreview: LinkPreviewController | null = null;
let modalOverlay: ModalController | null = null;
let downloadsOverlay: DownloadsOverlayController | null = null;
let downloadManager: DownloadManager | null = null;
let historyStore: HistoryStore | null = null;
const lastVisitByTabId = new Map<string, { visitId: number; url: string }>();
let permissionController: PermissionController | null = null;
let pendingModalResolve: ((result: ModalResult | null) => void) | null = null;
let activeModalKind: ModalOpenPayload['kind'] | null = null;
let loginPromptQueue: Promise<void> = Promise.resolve();
let lastFindQuery = '';

function dismissActiveModal(): void {
  modalOverlay?.close();
  activeModalKind = null;
  if (pendingModalResolve) {
    const resolve = pendingModalResolve;
    pendingModalResolve = null;
    resolve(null);
  }
}

function openOverlayModal(payload: ModalOpenPayload): Promise<ModalResult | null> {
  if (!modalOverlay) return Promise.resolve(null);
  if (pendingModalResolve) {
    pendingModalResolve(null);
    pendingModalResolve = null;
  }
  const overlay = modalOverlay;
  activeModalKind = payload.kind;
  return new Promise<ModalResult | null>((resolve) => {
    pendingModalResolve = (result) => {
      activeModalKind = null;
      resolve(result);
    };
    overlay.open(payload);
  });
}
let findTabId: string | null = null;
const pendingExternalUrls: string[] = [];
let toastSeq = 0;
let ipcRegistered = false;
let isQuitting = false;
let lastWindowBg: string | null = null;
let migrationPromptOpen = false;
let pendingStorageMigration: { copiedDirs: string[]; backupDir: string } | null = null;
let omarchyThemeWatcher: OmarchyThemeWatcher | null = null;
let currentSystemTheme: SystemTheme | null = null;
let runtimeBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
let warmOverlaysTimer: ReturnType<typeof setTimeout> | null = null;

function applySystemNativeTheme(theme: SystemTheme | null): void {
  nativeTheme.themeSource = theme ? theme.mode : 'system';
}

function getLayout(ws: WorkspaceState): ViewLayout {
  return {
    sidebarWidth: ws.sidebar.width,
    sidebarCollapsed: ws.sidebar.collapsed,
    frameInset: FRAME_INSET,
  };
}

function getTabItem(ws: WorkspaceState, tabId: string | null): TabItem | null {
  if (!tabId) return null;
  const item = ws.items[tabId];
  return item?.type === 'tab' ? item : null;
}

function scheduleRuntimeBroadcast(): void {
  if (runtimeBroadcastTimer !== null) return;
  runtimeBroadcastTimer = setTimeout(() => {
    runtimeBroadcastTimer = null;
    if (!mainWindow || mainWindow.isDestroyed() || !viewManager) return;
    mainWindow.webContents.send(IPC.RUNTIME_UPDATE, viewManager.getRuntimeMap());
  }, 32);
}

function sendSnapshot(): void {
  if (runtimeBroadcastTimer !== null) {
    clearTimeout(runtimeBroadcastTimer);
    runtimeBroadcastTimer = null;
  }
  if (!state || !mainWindow || mainWindow.isDestroyed()) return;
  const activeSpaceId = state.activeSpaceId;
  const surface =
    currentSystemTheme?.background ??
    state.spaces.find((s) => s.id === activeSpaceId)?.theme.surface ??
    FALLBACK_BG;
  if (surface !== lastWindowBg) {
    lastWindowBg = surface;
    mainWindow.setBackgroundColor(surface);
  }
  const snapshot: AppSnapshot = {
    workspace: state,
    runtime: viewManager?.getRuntimeMap() ?? {},
    platform: process.platform,
    ...(currentSystemTheme ? { systemTheme: currentSystemTheme } : {}),
  };
  mainWindow.webContents.send(IPC.STATE_UPDATE, snapshot);
}

function broadcastState(persist = true): void {
  syncApplicationMenu();
  sendSnapshot();
  if (persist && store && state) {
    store.saveDebounced(state);
  }
}

function showToast(message: string): void {
  toastSeq += 1;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC.TOAST, { id: toastSeq, message });
  }
}

function syncWindowTitle(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const activeTab = state ? getTabItem(state, state.activeTabId) : null;
  const runtime = activeTab ? viewManager?.getRuntimeFor(activeTab.id) : undefined;
  const title = formatWindowTitle(
    activeTab?.title,
    runtime?.currentUrl || activeTab?.url,
  );
  if (mainWindow.getTitle() !== title) {
    mainWindow.setTitle(title);
  }
}

function syncActiveView(): void {
  if (!state || !viewManager) return;
  linkPreview?.hide();
  if (activeModalKind === 'http-auth' && modalOverlay?.isOpen()) {
    dismissActiveModal();
  }
  if (commandBar?.isOpen()) {
    commandBar.close();
  }
  if (findBar?.isOpen()) {
    findBar.close();
  }
  if (findTabId) {
    viewManager.stopFindInPage(findTabId);
    findTabId = null;
  }
  const activeTab = getTabItem(state, state.activeTabId);
  if (activeTab) {
    tabHistory.record(state.activeSpaceId, activeTab.id);
    viewManager.activateTab(activeTab);
  } else {
    viewManager.deactivateCurrentView();
  }
  syncWindowTitle();
}

function openCommandBar(mode: CommandBarMode): void {
  if (!state) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(null);
  }
  if (!commandBar) return;
  if (findBar?.isOpen()) {
    closeFindBar(false);
  }

  let initialQuery = '';
  if (mode === 'navigate' && state.activeTabId) {
    const runtimeUrl = viewManager?.getRuntimeFor(state.activeTabId)?.currentUrl;
    const activeTab = getTabItem(state, state.activeTabId);
    initialQuery = runtimeUrl || activeTab?.url || '';
  }

  commandBar.open({
    mode,
    initialQuery,
    activeTabId: state.activeTabId,
    activeSpaceId: state.activeSpaceId,
    workspace: state,
    runtime: viewManager?.getRuntimeMap() ?? {},
    platform: process.platform,
    ...(currentSystemTheme ? { systemTheme: currentSystemTheme } : {}),
  });
}

function getHistoryOpenPayload(): HistoryOpenPayload {
  const activeSpaceAccent =
    state?.spaces.find((s) => s.id === state?.activeSpaceId)?.theme.accent;
  return {
    platform: process.platform,
    ...(activeSpaceAccent ? { accent: activeSpaceAccent } : {}),
    ...(currentSystemTheme ? { systemTheme: currentSystemTheme } : {}),
  };
}

function findHistoryTabInSpace(ws: WorkspaceState, spaceId: string): string | null {
  const space = ws.spaces.find((s) => s.id === spaceId);
  if (!space) return null;

  for (const id of space.unpinnedIds) {
    const item = ws.items[id];
    if (item?.type === 'tab' && isHistoryUrl(item.url)) {
      return id;
    }
  }

  const visited = new Set<string>();
  const walk = (ids: readonly string[]): string | null => {
    for (const id of ids) {
      if (visited.has(id)) continue;
      visited.add(id);
      const item = ws.items[id];
      if (!item) continue;
      if (item.type === 'tab' && isHistoryUrl(item.url)) {
        return id;
      }
      if (item.type === 'folder') {
        const nested = walk(item.childrenIds);
        if (nested) return nested;
      }
    }
    return null;
  };
  return walk(space.pinnedIds);
}

function openHistoryTab(): void {
  if (!state) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(null);
  }
  if (commandBar?.isOpen()) {
    commandBar.close();
  }
  if (downloadsOverlay?.isOpen()) {
    downloadsOverlay.close();
  }

  const existingId = findHistoryTabInSpace(state, state.activeSpaceId);
  if (existingId) {
    state = ops.activateTab(state, existingId);
    syncActiveView();
    viewManager?.focusHistoryView(existingId);
    viewManager?.focusActiveView();
    broadcastState();
    return;
  }

  const res = ops.createTab(state, {
    url: HISTORY_URL,
    title: 'History',
    spaceId: state.activeSpaceId,
    pinned: false,
    activate: true,
  });
  state = res.state;
  syncActiveView();
  viewManager?.focusActiveView();
  broadcastState();
}

function isValidClearRange(value: unknown): value is HistoryClearRange {
  return value === 'last-hour' || value === 'last-day' || value === 'last-week' || value === 'all';
}

function openFindBar(): void {
  if (!state?.activeTabId || !viewManager || !findBar) return;
  if (commandBar?.isOpen()) {
    commandBar.close();
  }
  findTabId = state.activeTabId;
  findBar.open(viewManager.getViewportBounds(), lastFindQuery);
}

function closeFindBar(focusTab = true): void {
  if (findBar?.isOpen()) {
    findBar.close();
  }
  const targetTabId = findTabId ?? state?.activeTabId ?? null;
  findTabId = null;
  if (targetTabId) {
    viewManager?.stopFindInPage(targetTabId);
  }
  if (focusTab) {
    viewManager?.focusActiveView();
  }
}

function findStep(forward: boolean): void {
  if (!state?.activeTabId || !lastFindQuery) return;
  if (!findBar?.isOpen()) {
    openFindBar();
  }
  findTabId = state.activeTabId;
  viewManager?.findInPage(state.activeTabId, lastFindQuery, {
    forward,
    findNext: true,
  });
}

let closedTabs: ClosedTabEntry[] = [];
const tabHistory = new TabActivationHistory();
let menuActions: MenuActions | null = null;
let lastMenuSignature = '';

function buildMenuSnapshot(ws: WorkspaceState): MenuWorkspaceSnapshot {
  return {
    spaces: ws.spaces.map((space) => ({
      id: space.id,
      name: space.title,
      active: space.id === ws.activeSpaceId,
    })),
    favorites: ws.favoriteIds
      .map((id) => ws.items[id])
      .filter((item): item is TabItem => item?.type === 'tab')
      .map((tab) => ({
        id: tab.id,
        title: ops.getTabDisplayTitle(tab),
      })),
  };
}

function syncApplicationMenu(): void {
  if (!state || !menuActions) return;
  const snapshot = buildMenuSnapshot(state);
  const signature = JSON.stringify(snapshot);
  if (signature === lastMenuSignature) return;
  lastMenuSignature = signature;
  setupApplicationMenu(menuActions, snapshot);
}

function closeTabById(tabId: string, forceDelete = false): void {
  if (!state) return;
  const wasActive = state.activeTabId === tabId;
  const activeSpaceId = state.activeSpaceId;
  const res = closeTabAndRecord(state, closedTabs, tabId, forceDelete);
  state = res.state;
  closedTabs = res.stack;
  tabHistory.removeEverywhere(tabId);
  lastVisitByTabId.delete(tabId);
  viewManager?.unloadTab(res.unloadedTabId);

  if (wasActive) {
    const previousTabId = tabHistory.pickPrevious(activeSpaceId, (candidateId) => {
      if (!state) return false;
      const item = state.items[candidateId];
      if (!item || item.type !== 'tab') return false;
      const loc = ops.findItemLocation(state, candidateId);
      if (!loc) return false;
      if (loc.section === 'unpinned') {
        return loc.spaceId === activeSpaceId;
      }
      // Pinned or favorite tabs are only eligible if still loaded (not unloaded)
      if (loc.section === 'pinned' && loc.spaceId !== activeSpaceId) {
        return false;
      }
      return viewManager ? viewManager.isTabLoaded(candidateId) : false;
    });
    if (previousTabId) {
      state = ops.activateTab(state, previousTabId);
    }
  }

  syncActiveView();
  broadcastState();
}

function closeCurrentTab(forceDelete = false): void {
  if (!state?.activeTabId) return;
  closeTabById(state.activeTabId, forceDelete);
}

function activateFavoriteByIndex(index: number): void {
  if (!state) return;
  const tabId = state.favoriteIds[index];
  if (!tabId || state.items[tabId]?.type !== 'tab') return;
  state = ops.activateTab(state, tabId);
  syncActiveView();
  broadcastState();
}

function reopenClosedTab(): boolean {
  if (!state) return false;
  const res = restoreLastClosedTab(state, closedTabs);
  closedTabs = res.stack;
  if (!res.restored) return false;
  state = res.state;
  syncActiveView();
  broadcastState();
  return true;
}

function undoOrReopenClosedTab(): void {
  const focused = webContents.getFocusedWebContents();
  if (!focused || focused.isDestroyed()) {
    reopenClosedTab();
    return;
  }

  if (closedTabs.length === 0) {
    focused.undo();
    return;
  }

  void focused
    .executeJavaScript(
      `(() => {
        const el = document.activeElement;
        if (!el) return false;
        const tag = el.tagName;
        if (tag === 'TEXTAREA') return !el.readOnly && !el.disabled;
        if (tag === 'INPUT') {
          const t = (el.type || 'text').toLowerCase();
          return !['button','checkbox','color','file','hidden','image','radio','range','reset','submit'].includes(t)
            && !el.readOnly && !el.disabled;
        }
        return Boolean(el.isContentEditable);
      })()`,
      true,
    )
    .then((isEditable) => {
      if (isEditable) {
        if (!focused.isDestroyed()) focused.undo();
      } else {
        reopenClosedTab();
      }
    })
    .catch(() => {
      if (!focused.isDestroyed()) focused.undo();
    });
}

function reloadCurrentTab(ignoreCache = false): void {
  if (!state?.activeTabId) return;
  viewManager?.reload(state.activeTabId, ignoreCache);
}

function goBackCurrentTab(): void {
  if (!state?.activeTabId) return;
  viewManager?.goBack(state.activeTabId);
}

function goForwardCurrentTab(): void {
  if (!state?.activeTabId) return;
  viewManager?.goForward(state.activeTabId);
}

function toggleSidebar(): void {
  if (!state) return;
  state = {
    ...state,
    sidebar: {
      ...state.sidebar,
      collapsed: !state.sidebar.collapsed,
    },
  };
  viewManager?.setLayout(getLayout(state));
  if (viewManager) {
    findBar?.updateBounds(viewManager.getViewportBounds());
  }
  broadcastState();
}

function copyUrl(explicitUrl?: string): void {
  let targetUrl = explicitUrl?.trim() ?? '';
  if (!targetUrl && state?.activeTabId) {
    const runtimeUrl = viewManager?.getRuntimeFor(state.activeTabId)?.currentUrl;
    const activeTab = getTabItem(state, state.activeTabId);
    targetUrl = (runtimeUrl || activeTab?.url || '').trim();
  }
  if (!targetUrl) return;
  clipboard.writeText(targetUrl);
  showToast('Copied URL');
}

function switchSpaceByIndex(index: number): void {
  if (!state || index < 0 || index >= state.spaces.length) return;
  const targetSpace = state.spaces[index];
  if (!targetSpace || targetSpace.id === state.activeSpaceId) return;
  state = ops.switchSpace(state, targetSpace.id);
  syncActiveView();
  broadcastState();
}

function switchSpaceDelta(delta: -1 | 1): void {
  if (!state || state.spaces.length <= 1) return;
  const activeSpaceId = state.activeSpaceId;
  const currentIndex = state.spaces.findIndex((s) => s.id === activeSpaceId);
  if (currentIndex === -1) return;
  const nextIndex = (currentIndex + delta + state.spaces.length) % state.spaces.length;
  const targetSpace = state.spaces[nextIndex];
  if (!targetSpace || targetSpace.id === state.activeSpaceId) return;
  state = ops.switchSpace(state, targetSpace.id);
  syncActiveView();
  broadcastState();
}

function openExternalUrlInTab(rawUrl: string): void {
  const trimmed = rawUrl.trim();
  if (!isAllowedTabUrl(trimmed) || trimmed.toLowerCase() === 'about:blank') return;

  if (!state || !mainWindow || mainWindow.isDestroyed()) {
    pendingExternalUrls.push(trimmed);
    return;
  }

  const created = ops.createTab(state, {
    url: trimmed,
    pinned: false,
    activate: true,
  });
  state = created.state;
  syncActiveView();
  broadcastState();

  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function makeDefaultBrowser(): void {
  if (process.platform === 'linux') {
    // Unset BROWSER and XDG_CURRENT_DESKTOP so desktop routing wrappers
    // (such as Omarchy's omarchy-browser.desktop) do not shadow mimeapps.list.
    const env = { ...process.env };
    delete env.BROWSER;
    delete env.XDG_CURRENT_DESKTOP;
    execFile('xdg-settings', ['set', 'default-web-browser', 'curve.desktop'], { env }, (err) => {
      if (!err) {
        showToast('Curve is now your default browser');
        return;
      }
      const httpOk = app.setAsDefaultProtocolClient('http');
      const httpsOk = app.setAsDefaultProtocolClient('https');
      if (httpOk && httpsOk) {
        showToast('Curve is now your default browser');
        return;
      }
      const opts: MessageBoxOptions = {
        type: 'info',
        title: 'Could Not Set Default Browser',
        message: 'Install Curve’s desktop entry before setting it as your default browser.',
        detail:
          'Run `npm run install:linux` (or `npm run install:arch` on Arch/Omarchy), then try again.',
        buttons: ['OK'],
      };
      void (mainWindow && !mainWindow.isDestroyed()
        ? dialog.showMessageBox(mainWindow, opts)
        : dialog.showMessageBox(opts));
    });
    return;
  }

  app.setAsDefaultProtocolClient('http');
  app.setAsDefaultProtocolClient('https');
}

function openActiveTabDevTools(): void {
  if (!state?.activeTabId) return;
  viewManager?.openDevTools(state.activeTabId);
}

function buildArcDetectionSummary(detected: ArcDetectionInfo): string {
  const parts: string[] = [];
  if (detected.hasSidebar) {
    const hasCounts =
      detected.spaceCount !== undefined ||
      detected.folderCount !== undefined ||
      detected.tabCount !== undefined;
    if (hasCounts) {
      const spaces = detected.spaceCount ?? 0;
      const folders = detected.folderCount ?? 0;
      const tabs = detected.tabCount ?? 0;
      parts.push(
        `Found ${spaces} ${spaces === 1 ? 'Space' : 'Spaces'}, ${folders} ${folders === 1 ? 'Folder' : 'Folders'}, and ${tabs} ${tabs === 1 ? 'Tab' : 'Tabs'}`,
      );
    } else {
      parts.push('Found Arc Spaces & Tabs');
    }
  }
  if (detected.hasCookies || detected.hasStorage) {
    if (parts.length > 0) {
      parts.push('plus Cookies & logged-in site storage');
    } else {
      parts.push('Found Arc Cookies & logged-in site storage');
    }
  }
  return `${parts.join(', ')}.`;
}

function applyArcSidebarImport(sidebarPath: string): ArcMigrationSummary | null {
  try {
    const { state: importedState, summary } = importArcFromFile(sidebarPath);

    if (commandBar?.isOpen()) {
      commandBar.close();
    }

    const idsToUnload = new Set<string>();
    if (state) {
      for (const item of Object.values(state.items)) {
        if (item.type === 'tab') {
          idsToUnload.add(item.id);
        }
      }
    }
    if (viewManager) {
      for (const tabId of Object.keys(viewManager.getRuntimeMap())) {
        idsToUnload.add(tabId);
      }
      if (idsToUnload.size > 0) {
        viewManager.unloadTabs(Array.from(idsToUnload));
      }
      viewManager.deactivateCurrentView();
    }

    const mergedState: WorkspaceState = {
      ...importedState,
      ...(state?.arcPromptDismissed !== undefined
        ? { arcPromptDismissed: state.arcPromptDismissed }
        : {}),
      ...(state?.arcSessionMigratedAt !== undefined
        ? { arcSessionMigratedAt: state.arcSessionMigratedAt }
        : {}),
    };

    state = mergedState;
    viewManager?.setLayout(getLayout(state));
    syncActiveView();
    store?.saveSync(state);
    broadcastState(false);

    return summary;
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
    if (code === 'ENOENT') {
      showToast('Arc sidebar file not found');
    } else {
      const detail = err instanceof Error ? err.message : String(err);
      showToast(`Failed to import from Arc: ${detail}`);
    }
    return null;
  }
}

async function promptArcMigration(options?: {
  automatic?: boolean;
}): Promise<ArcMigrationSummary | null> {
  if (migrationPromptOpen || !state) return null;

  if (options?.automatic) {
    if (
      process.env.CURVE_SKIP_ARC_PROMPT === '1' ||
      state.arcPromptDismissed ||
      state.arcMigratedAt ||
      state.arcSessionMigratedAt
    ) {
      return null;
    }
  }

  migrationPromptOpen = true;
  try {
    const detected = detectArcInstallation();
    if (!detected) {
      if (!options?.automatic) {
        showToast('No Arc browser data found on this machine');
      }
      return null;
    }

    const targetWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    if (options?.automatic && !targetWindow) {
      return null;
    }

    if (commandBar?.isOpen()) {
      commandBar.close();
    }

    const hasSessionData = detected.hasCookies || detected.hasStorage;
    const summaryLine = buildArcDetectionSummary(detected);

    const dialogOptions: MessageBoxOptions = hasSessionData
      ? {
          type: 'question',
          buttons: ['Migrate Everything', 'Spaces & Tabs Only', 'Not Now', "Don't Ask Again"],
          defaultId: 0,
          cancelId: 2,
          message: 'Migrate your Arc data to Curve?',
          detail: [
            summaryLine,
            '"Migrate Everything" triggers one macOS Keychain prompt for "Arc Safe Storage" and restarts Curve once to copy site storage.',
            "Arc's original files are never modified.",
          ].join('\n'),
        }
      : {
          type: 'question',
          buttons: ['Migrate Spaces & Tabs', 'Not Now', "Don't Ask Again"],
          defaultId: 0,
          cancelId: 1,
          message: 'Migrate your Arc data to Curve?',
          detail: [summaryLine, "Arc's original files are never modified."].join('\n'),
        };

    const { response } = targetWindow
      ? await dialog.showMessageBox(targetWindow, dialogOptions)
      : await dialog.showMessageBox(dialogOptions);

    if (!hasSessionData) {
      if (response === 2) {
        if (state) {
          state = { ...state, arcPromptDismissed: true };
          store?.saveSync(state);
          broadcastState(false);
        }
        return null;
      }
      if (response !== 0) {
        return null;
      }
      const summary = applyArcSidebarImport(detected.sidebarPath);
      if (summary) {
        showToast(
          `Migrated ${summary.spacesImported} spaces & ${summary.totalTabsImported} tabs from Arc`,
        );
      }
      return summary;
    }

    if (response === 3) {
      if (state) {
        state = { ...state, arcPromptDismissed: true };
        store?.saveSync(state);
        broadcastState(false);
      }
      return null;
    }

    if (response === 2) {
      return null;
    }

    if (response === 1) {
      if (!detected.hasSidebar) {
        showToast('Arc sidebar file not found');
        return null;
      }
      const summary = applyArcSidebarImport(detected.sidebarPath);
      if (summary) {
        showToast(
          `Migrated ${summary.spacesImported} spaces & ${summary.totalTabsImported} tabs from Arc`,
        );
      }
      return summary;
    }

    // Migrate Everything
    let summary: ArcMigrationSummary | null = null;
    if (detected.hasSidebar) {
      summary = applyArcSidebarImport(detected.sidebarPath);
    }

    if (detected.hasCookies) {
      showToast('Reading Arc cookies (approve macOS Keychain prompt)...');
      let cookieRes: { total: number; imported: number; failed: number };
      try {
        cookieRes = await importArcCookiesIntoSession(
          session.defaultSession,
          detected.profileDir,
        );
      } catch {
        showToast('Keychain access cancelled — Spaces & Tabs were imported without cookies');
        return summary;
      }

      if (state) {
        state = { ...state, arcSessionMigratedAt: Date.now() };
        store?.saveSync(state);
        broadcastState(false);
      }

      if (detected.hasStorage) {
        try {
          scheduleArcStorageMigration(app.getPath('userData'), detected.profileDir);
          app.relaunch();
          app.exit(0);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          showToast(`Failed to schedule Arc storage migration: ${detail}`);
        }
        return summary;
      }

      showToast(`Migrated Arc spaces & ${cookieRes.imported} cookies`);
      return summary;
    }

    if (detected.hasStorage) {
      try {
        scheduleArcStorageMigration(app.getPath('userData'), detected.profileDir);
        app.relaunch();
        app.exit(0);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        showToast(`Failed to schedule Arc storage migration: ${detail}`);
      }
    }

    return summary;
  } catch (err) {
    console.error('[ArcMigration] Migration prompt failed:', err);
    return null;
  } finally {
    migrationPromptOpen = false;
  }
}

function handleShortcut(event: ShortcutEvent): void {
  switch (event.kind) {
    case 'cmdbar-new':
      openCommandBar('new-tab');
      break;
    case 'cmdbar-nav':
      openCommandBar('navigate');
      break;
    case 'close-tab':
      closeCurrentTab(false);
      break;
    case 'close-tab-force':
      closeCurrentTab(true);
      break;
    case 'reopen-closed-tab':
      reopenClosedTab();
      break;
    case 'reload':
      reloadCurrentTab(false);
      break;
    case 'reload-hard':
      reloadCurrentTab(true);
      break;
    case 'toggle-sidebar':
      toggleSidebar();
      break;
    case 'copy-url':
      copyUrl();
      break;
    case 'back':
      goBackCurrentTab();
      break;
    case 'forward':
      goForwardCurrentTab();
      break;
    case 'devtools':
      openActiveTabDevTools();
      break;
    case 'space-prev':
      switchSpaceDelta(-1);
      break;
    case 'space-next':
      switchSpaceDelta(1);
      break;
    case 'space-index':
      switchSpaceByIndex(event.index);
      break;
    case 'favorite-index':
      activateFavoriteByIndex(event.index);
      break;
    case 'find':
      openFindBar();
      break;
    case 'find-next':
      findStep(true);
      break;
    case 'find-prev':
      findStep(false);
      break;
    case 'downloads':
      downloadsOverlay?.toggle(downloadManager?.getDownloads() ?? []);
      break;
    case 'history':
      openHistoryTab();
      break;
  }
}

function mapSidebarInputToShortcut(input: Input): ShortcutEvent | null {
  return matchShortcut(input);
}


function registerIpcHandlers(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;

  // Enforce senderFrame + exact document authorization on every privileged ipcMain.handle channel
  const rawHandle = ipcMain.handle.bind(ipcMain);
  const authorizedHandle: typeof ipcMain.handle = (channel, listener) => {
    rawHandle(channel, (event, ...args) => {
      if (!isAuthorizedIpcEvent(event)) {
        throw new Error(`Unauthorized IPC sender for ${channel}`);
      }
      return listener(event, ...args);
    });
  };
  ipcMain.handle = authorizedHandle;

  ipcMain.handle(IPC.GET_SNAPSHOT, (): AppSnapshot => {
    if (!state) {
      throw new Error('Workspace state is not initialized');
    }
    return {
      workspace: state,
      runtime: viewManager?.getRuntimeMap() ?? {},
      platform: process.platform,
      ...(currentSystemTheme ? { systemTheme: currentSystemTheme } : {}),
    };
  });

  ipcMain.handle(IPC.ACTIVATE_TAB, (_event, tabId: string): void => {
    if (!state) return;
    state = ops.activateTab(state, tabId);
    syncActiveView();
    broadcastState();
  });

  ipcMain.handle(IPC.CLOSE_TAB, (_event, tabId: string, forceDelete?: boolean): void => {
    closeTabById(tabId, forceDelete ?? false);
  });

  ipcMain.handle(
    IPC.CREATE_TAB,
    (
      _event,
      url?: string,
      options?: { pinned?: boolean; folderId?: string; spaceId?: string },
    ): string => {
      if (!state) return '';
      const trimmed = typeof url === 'string' ? url.trim() : '';
      let targetUrl = DEFAULT_NEW_TAB_URL;
      let targetTitle = DEFAULT_NEW_TAB_TITLE;

      if (trimmed.length > 0) {
        const resolved = resolveNavigationInput(trimmed, state.searchEngineUrl);
        targetUrl = resolved.url;
        targetTitle = resolved.displayLabel;
      }

      const res = ops.createTab(state, {
        url: targetUrl,
        title: targetTitle,
        spaceId: options?.spaceId ?? state.activeSpaceId,
        pinned: options?.pinned,
        folderId: options?.folderId,
        activate: true,
      });
      state = res.state;
      syncActiveView();
      broadcastState();
      return res.tabId;
    },
  );

  ipcMain.handle(
    IPC.CREATE_FOLDER,
    (_event, spaceId: string, title: string, parentFolderId?: string): string => {
      if (!state) return '';
      const res = ops.createFolder(state, { spaceId, title, parentFolderId });
      state = res.state;
      broadcastState();
      return res.folderId;
    },
  );

  ipcMain.handle(IPC.RENAME_ITEM, (_event, itemId: string, title: string): void => {
    if (!state) return;
    state = ops.renameItem(state, itemId, title);
    broadcastState();
  });

  ipcMain.handle(IPC.DELETE_ITEM, (_event, itemId: string): void => {
    if (!state) return;
    const res = ops.deleteItem(state, itemId);
    state = res.state;
    if (res.deletedTabIds.length > 0) {
      viewManager?.unloadTabs(res.deletedTabIds);
    }
    syncActiveView();
    broadcastState();
  });

  ipcMain.handle(IPC.TOGGLE_FOLDER, (_event, folderId: string): void => {
    if (!state) return;
    state = ops.toggleFolderCollapsed(state, folderId);
    broadcastState();
  });

  ipcMain.handle(IPC.MOVE_ITEM, (_event, itemId: string, target: DropTarget): void => {
    if (!state) return;
    state = ops.moveItem(state, itemId, target);
    broadcastState();
  });

  ipcMain.handle(IPC.PIN_TOGGLE, (_event, tabId: string): void => {
    if (!state) return;
    state = ops.togglePinTab(state, tabId);
    broadcastState();
  });

  ipcMain.handle(IPC.MOVE_TAB_TO_SPACE, (_event, itemId: string, targetSpaceId: string): void => {
    if (!state) return;
    state = ops.moveItemToSpace(state, itemId, targetSpaceId);
    syncActiveView();
    broadcastState();
  });

  ipcMain.handle(IPC.DUPLICATE_TAB, (_event, tabId: string): void => {
    if (!state) return;
    const res = ops.duplicateTab(state, tabId);
    state = res.state;
    if (res.tabId) {
      syncActiveView();
    }
    broadcastState();
  });

  ipcMain.handle(IPC.CLEAR_UNPINNED, (_event, spaceId: string): void => {
    if (!state) return;
    const res = ops.clearUnpinnedTabs(state, spaceId);
    state = res.state;
    if (res.deletedTabIds.length > 0) {
      viewManager?.unloadTabs(res.deletedTabIds);
    }
    syncActiveView();
    broadcastState();
  });

  ipcMain.handle(IPC.SWITCH_SPACE, (_event, spaceId: string): void => {
    if (!state) return;
    state = ops.switchSpace(state, spaceId);
    syncActiveView();
    broadcastState();
  });

  ipcMain.handle(IPC.CREATE_SPACE, (_event, title: string, accentHex?: string): string => {
    if (!state) return '';
    const res = ops.createSpace(state, title, accentHex);
    state = res.state;
    syncActiveView();
    broadcastState();
    return res.spaceId;
  });

  ipcMain.handle(
    IPC.UPDATE_SPACE,
    (_event, spaceId: string, patch: { title?: string; icon?: string; accentHex?: string }): void => {
      if (!state) return;
      state = ops.updateSpace(state, spaceId, patch);
      broadcastState();
    },
  );

  ipcMain.handle(IPC.DELETE_SPACE, (_event, spaceId: string): void => {
    if (!state) return;
    const res = ops.deleteSpace(state, spaceId);
    state = res.state;
    if (res.deletedTabIds.length > 0) {
      viewManager?.unloadTabs(res.deletedTabIds);
    }
    syncActiveView();
    broadcastState();
  });

  ipcMain.handle(IPC.NAV_BACK, (): void => {
    goBackCurrentTab();
  });

  ipcMain.handle(IPC.NAV_FORWARD, (): void => {
    goForwardCurrentTab();
  });

  ipcMain.handle(IPC.NAV_RELOAD, (_event, ignoreCache?: boolean): void => {
    reloadCurrentTab(ignoreCache ?? false);
  });

  ipcMain.handle(IPC.COPY_URL, (_event, url?: string): void => {
    copyUrl(url);
  });

  ipcMain.handle(IPC.SET_SIDEBAR_WIDTH, (_event, width: number): void => {
    if (!state || !Number.isFinite(width)) return;
    const clamped = Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));
    if (clamped === state.sidebar.width) return;
    state = {
      ...state,
      sidebar: {
        ...state.sidebar,
        width: clamped,
      },
    };
    viewManager?.setLayout(getLayout(state));
    if (viewManager) {
      findBar?.updateBounds(viewManager.getViewportBounds());
    }
    broadcastState();
  });

  ipcMain.handle(IPC.TOGGLE_SIDEBAR, (): void => {
    toggleSidebar();
  });

  ipcMain.handle(IPC.OPEN_COMMAND_BAR, (_event, mode: CommandBarMode): void => {
    openCommandBar(mode);
  });

  ipcMain.handle(IPC.IMPORT_FROM_ARC, (): Promise<ArcMigrationSummary | null> => {
    return promptArcMigration({ automatic: false });
  });

  ipcMain.handle(IPC.OPEN_DEVTOOLS, (): void => {
    openActiveTabDevTools();
  });

  ipcMain.handle(
    IPC.SHOW_CONTEXT_MENU,
    (_ev, items: NativeContextMenuItem[]): Promise<string | null> => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return Promise.resolve(null);
      }

      return new Promise((resolve) => {
        let settled = false;
        const finish = (id: string | null) => {
          if (settled) return;
          settled = true;
          resolve(id);
        };

        const toTemplate = (entries: NativeContextMenuItem[]): MenuItemConstructorOptions[] =>
          entries.map((entry): MenuItemConstructorOptions => {
            if (entry.type === 'separator') {
              return { type: 'separator' };
            }
            if (entry.submenu) {
              return {
                label: entry.label ?? '',
                enabled: entry.enabled ?? true,
                submenu: toTemplate(entry.submenu),
              };
            }
            return {
              label: entry.label ?? '',
              enabled: entry.enabled ?? true,
              click: () => finish(entry.id ?? null),
            };
          });

        const menu = Menu.buildFromTemplate(toTemplate(items));
        menu.popup({
          window: mainWindow ?? undefined,
          callback: () => {
            // Defer slightly so menu item click resolves before menu-will-close fallback
            setTimeout(() => finish(null), 0);
          },
        });
      });
    },
  );

  ipcMain.handle(IPC.OPEN_MODAL, (_ev, payload: ModalOpenPayload): Promise<ModalResult | null> => {
    return openOverlayModal(payload);
  });

  ipcMain.handle(IPC.MODAL_SUBMIT, (_ev, result: ModalResult): void => {
    modalOverlay?.close();
    const resolve = pendingModalResolve;
    pendingModalResolve = null;
    resolve?.(result);
  });

  ipcMain.handle(IPC.MODAL_CANCEL, (): void => {
    modalOverlay?.close();
    const resolve = pendingModalResolve;
    pendingModalResolve = null;
    resolve?.(null);
  });

  ipcMain.handle(IPC.FIND_QUERY, (_event, text: string): void => {
    lastFindQuery = text;
    if (state?.activeTabId) {
      if (!text) {
        viewManager?.stopFindInPage(state.activeTabId);
        findBar?.sendResult({ activeMatchOrdinal: 0, matches: 0, finalUpdate: true });
      } else {
        findTabId = state.activeTabId;
        viewManager?.findInPage(state.activeTabId, text, { forward: true, findNext: false });
      }
    }
  });

  ipcMain.handle(IPC.FIND_STEP, (_event, forward: boolean): void => {
    findStep(forward);
  });

  ipcMain.handle(IPC.FIND_CLOSE, (): void => {
    closeFindBar(true);
  });

  ipcMain.handle(IPC.DOWNLOADS_GET, () => downloadManager?.getDownloads() ?? []);
  ipcMain.handle(IPC.DOWNLOADS_OPEN_OVERLAY, (): void => {
    downloadsOverlay?.open(downloadManager?.getDownloads() ?? []);
  });
  ipcMain.handle(IPC.DOWNLOADS_CLOSE_OVERLAY, (): void => {
    downloadsOverlay?.close();
  });
  ipcMain.handle(IPC.DOWNLOAD_OPEN_FILE, (_ev, id: string): void => {
    downloadManager?.openFile(id);
  });
  ipcMain.handle(IPC.DOWNLOAD_SHOW_IN_FINDER, (_ev, id: string): void => {
    downloadManager?.showInFinder(id);
  });
  ipcMain.handle(IPC.DOWNLOAD_CANCEL, (_ev, id: string): void => {
    downloadManager?.cancel(id);
  });
  ipcMain.handle(IPC.DOWNLOAD_CLEAR_FINISHED, (): void => {
    downloadManager?.clearFinished();
  });

  ipcMain.handle(IPC.HISTORY_GET_INIT, (): HistoryOpenPayload => {
    return getHistoryOpenPayload();
  });

  ipcMain.handle(IPC.HISTORY_OPEN_TAB, (): void => {
    openHistoryTab();
  });

  ipcMain.handle(IPC.HISTORY_SEARCH, (_ev, params?: HistorySearchParams) => {
    return historyStore?.search(params ?? {}) ?? { entries: [], totalCount: 0, hasMore: false };
  });

  ipcMain.handle(IPC.HISTORY_SUGGEST, (_ev, query: string, limit?: number) => {
    if (typeof query !== 'string') return [];
    const safeLimit = typeof limit === 'number' && Number.isFinite(limit) ? limit : 6;
    return historyStore?.searchSuggestions(query, safeLimit) ?? [];
  });

  ipcMain.handle(IPC.HISTORY_DELETE_ENTRIES, (_ev, ids: number[]): number => {
    if (!Array.isArray(ids) || !historyStore) return 0;
    const deleted = historyStore.deleteEntries(ids);
    if (deleted > 0) {
      viewManager?.notifyHistoryViewsChanged();
      showToast(`Deleted ${deleted} history ${deleted === 1 ? 'entry' : 'entries'}`);
    }
    return deleted;
  });

  ipcMain.handle(IPC.HISTORY_COUNT_RANGE, (_ev, range: unknown): number => {
    if (!isValidClearRange(range) || !historyStore) return 0;
    return historyStore.countRange(range);
  });

  ipcMain.handle(IPC.HISTORY_CLEAR_RANGE, (_ev, range: unknown): number => {
    if (!isValidClearRange(range) || !historyStore) return 0;
    const deleted = historyStore.clearRange(range);
    if (deleted > 0) {
      viewManager?.notifyHistoryViewsChanged();
      showToast(`Cleared ${deleted.toLocaleString()} history ${deleted === 1 ? 'entry' : 'entries'}`);
    }
    return deleted;
  });

  ipcMain.handle(
    IPC.HISTORY_OPEN_URL,
    (_ev, rawUrl: string, options?: { background?: boolean }): void => {
      if (!state || typeof rawUrl !== 'string') return;
      const trimmed = rawUrl.trim();
      if (!isAllowedTabUrl(trimmed) || isHistoryUrl(trimmed)) return;
      const activate = !options?.background;
      const res = ops.createTab(state, {
        url: trimmed,
        spaceId: state.activeSpaceId,
        pinned: false,
        activate,
      });
      state = res.state;
      if (activate) {
        syncActiveView();
        viewManager?.focusActiveView();
      }
      broadcastState();
    },
  );

  ipcMain.on(IPC.TAB_SWIPE_NAV, (event, direction: 'back' | 'forward'): void => {
    if (direction !== 'back' && direction !== 'forward') return;
    viewManager?.navigateHistoryForActiveSender(event.sender, direction);
  });

  ipcMain.handle(IPC.CMDBAR_ACTION, (_event, action: CommandBarAction): void => {
    commandBar?.close();
    if (!state) return;

    switch (action.kind) {
      case 'dismiss': {
        viewManager?.focusActiveView();
        break;
      }
      case 'switch-tab': {
        state = ops.activateTab(state, action.tabId);
        syncActiveView();
        viewManager?.focusActiveView();
        broadcastState();
        break;
      }
      case 'switch-space': {
        state = ops.switchSpace(state, action.spaceId);
        syncActiveView();
        viewManager?.focusActiveView();
        broadcastState();
        break;
      }
      case 'run-command': {
        if (action.command === 'migrate-arc') {
          void promptArcMigration({ automatic: false });
        } else if (action.command === 'open-history') {
          openHistoryTab();
        }
        break;
      }
      case 'navigate': {
        const trimmed = action.input.trim();
        if (trimmed.length === 0) {
          viewManager?.focusActiveView();
          break;
        }
        const resolved = resolveNavigationInput(trimmed, state.searchEngineUrl);
        const activeTab = getTabItem(state, state.activeTabId);

        if (action.mode === 'navigate' && state.activeTabId && activeTab) {
          const targetTabId = state.activeTabId;
          const isLoaded = Boolean(viewManager?.getRuntimeFor(targetTabId)?.loaded);
          if (!isLoaded) {
            state = ops.updateTabMetadata(state, targetTabId, {
              url: resolved.url,
              title: resolved.displayLabel,
            });
          }
          const targetTab = getTabItem(state, targetTabId) ?? activeTab;
          viewManager?.navigateTab(targetTabId, resolved.url, targetTab);
          viewManager?.focusActiveView();
          broadcastState();
        } else {
          const res = ops.createTab(state, {
            url: resolved.url,
            title: resolved.displayLabel,
            spaceId: state.activeSpaceId,
            pinned: false,
            activate: true,
          });
          state = res.state;
          syncActiveView();
          viewManager?.focusActiveView();
          broadcastState();
        }
        break;
      }
    }
  });
}

function resolveAppIconPath(): string | undefined {
  const candidate = path.join(__dirname, '../assets/icon-512.png');
  return fs.existsSync(candidate) ? candidate : undefined;
}

function createMainWindow(autoMigratedSummary: ArcMigrationSummary | null): BrowserWindow {
  if (!state) {
    throw new Error('Cannot create window before workspace state is loaded');
  }

  const activeSpaceId = state.activeSpaceId;
  const backgroundColor =
    currentSystemTheme?.background ??
    state.spaces.find((s) => s.id === activeSpaceId)?.theme.surface ??
    FALLBACK_BG;
  lastWindowBg = backgroundColor;
  const windowIcon = process.platform === 'darwin' ? undefined : resolveAppIconPath();

  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 680,
    minHeight: 440,
    backgroundColor,
    ...(windowIcon ? { icon: windowIcon } : {}),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 14 } } : {}),
    ...(process.platform === 'linux' ? { autoHideMenuBar: true } : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/sidebar-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow = win;
  registerTrustedUiView(win.webContents, path.join(__dirname, '../renderer/sidebar/index.html'));

  const vm = new ViewManager(win, {
    onTabMetadataUpdate: (tabId, patch) => {
      if (!state) return;
      const next = ops.updateTabMetadata(state, tabId, patch);
      if (next !== state) {
        state = next;
        broadcastState();
      }
      if (state.activeTabId === tabId) {
        syncWindowTitle();
      }
    },
    onRuntimeChange: () => {
      syncWindowTitle();
      scheduleRuntimeBroadcast();
    },
    onOpenNewTab: (url, activate) => {
      if (!state) return;
      const res = ops.createTab(state, {
        url,
        spaceId: state.activeSpaceId,
        pinned: false,
        activate,
      });
      state = res.state;
      if (activate) {
        syncActiveView();
        viewManager?.focusActiveView();
      }
      broadcastState();
    },
    onRequestPopupPermission: async (sourceUrl) => {
      if (!permissionController) return false;
      return permissionController.requestOriginPermission(sourceUrl, 'popups');
    },
    onShortcut: (event) => {
      handleShortcut(event);
    },
    onFindResult: (tabId, result) => {
      if (state?.activeTabId === tabId && findBar?.isOpen()) {
        findBar.sendResult(result);
      }
    },
    onTargetUrlChange: (tabId, url) => {
      if (!viewManager || !linkPreview) return;
      if (
        state?.activeTabId !== tabId ||
        commandBar?.isOpen() ||
        modalOverlay?.isOpen() ||
        downloadsOverlay?.isOpen()
      ) {
        linkPreview.hide();
        return;
      }
      linkPreview.update(url, viewManager.getViewportBounds());
    },
    onHistoryVisit: (tabId, visit) => {
      if (!historyStore) return;
      const visitId = historyStore.recordVisit(visit);
      if (visitId !== null) {
        lastVisitByTabId.set(tabId, { visitId, url: visit.url.trim() });
        viewManager?.notifyHistoryViewsChanged();
      }
    },
    onHistoryMetadata: (tabId, patch) => {
      if (!historyStore) return;
      const tracked = lastVisitByTabId.get(tabId);
      if (!tracked || tracked.url !== patch.url.trim()) return;
      if (historyStore.updateVisitMetadata(tracked.visitId, patch)) {
        viewManager?.notifyHistoryViewsChanged();
      }
    },
  }, {
    tabPreloadPath: path.join(__dirname, '../preload/tab-preload.js'),
    historyPage: {
      preloadPath: path.join(__dirname, '../preload/history-preload.js'),
      htmlPath: path.join(__dirname, '../renderer/history/index.html'),
      getOpenPayload: getHistoryOpenPayload,
    },
  });
  viewManager = vm;

  const cb = new CommandBarController(
    win,
    path.join(__dirname, '../preload/commandbar-preload.js'),
    path.join(__dirname, '../renderer/commandbar/index.html'),
  );
  commandBar = cb;

  const fb = new FindBarController(
    win,
    path.join(__dirname, '../preload/findbar-preload.js'),
    path.join(__dirname, '../renderer/findbar/index.html'),
  );
  findBar = fb;

  const lp = new LinkPreviewController(
    win,
    path.join(__dirname, '../preload/link-preview-preload.js'),
    path.join(__dirname, '../renderer/link-preview/index.html'),
  );
  linkPreview = lp;

  const mo = new ModalController(
    win,
    path.join(__dirname, '../preload/modal-preload.js'),
    path.join(__dirname, '../renderer/modal/index.html'),
  );
  modalOverlay = mo;

  const dl = new DownloadsOverlayController(
    win,
    path.join(__dirname, '../preload/downloads-preload.js'),
    path.join(__dirname, '../renderer/downloads/index.html'),
  );
  downloadsOverlay = dl;

  vm.setLayout(getLayout(state));

  win.on('resize', () => {
    if (!state) return;
    viewManager?.setLayout(getLayout(state));
    commandBar?.updateBounds();
    modalOverlay?.updateBounds();
    downloadsOverlay?.updateBounds();
    if (viewManager) {
      const bounds = viewManager.getViewportBounds();
      findBar?.updateBounds(bounds);
      linkPreview?.updateBounds(bounds);
    }
  });

  win.on('blur', () => {
    linkPreview?.hide();
  });

  win.on('swipe', (_event, direction) => {
    if (!state?.activeTabId) return;
    if (direction === 'right') {
      viewManager?.goBack(state.activeTabId);
    } else if (direction === 'left') {
      viewManager?.goForward(state.activeTabId);
    }
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      if (commandBar?.isOpen()) {
        event.preventDefault();
        commandBar.close();
        viewManager?.focusActiveView();
        return;
      }
      if (findBar?.isOpen()) {
        event.preventDefault();
        closeFindBar(true);
        return;
      }
    }

    const shortcut = mapSidebarInputToShortcut(input);
    if (shortcut) {
      event.preventDefault();
      handleShortcut(shortcut);
    }
  });

  win.webContents.once('did-finish-load', () => {
    if (!state || win.isDestroyed()) return;
    if (pendingStorageMigration) {
      pendingStorageMigration = null;
      state = { ...state, arcSessionMigratedAt: Date.now() };
      store?.saveSync(state);
      broadcastState(false);
      showToast('Migrated Arc logins & site storage');
    } else {
      sendSnapshot();
    }
    const activeTab = getTabItem(state, state.activeTabId);
    if (activeTab) {
      viewManager?.activateTab(activeTab);
    }
    if (autoMigratedSummary) {
      showToast(
        `Migrated ${autoMigratedSummary.spacesImported} spaces & ${autoMigratedSummary.totalTabsImported} tabs from Arc`,
      );
    }
    setTimeout(() => {
      void promptArcMigration({ automatic: true });
    }, 400);
    if (warmOverlaysTimer !== null) {
      clearTimeout(warmOverlaysTimer);
    }
    warmOverlaysTimer = setTimeout(() => {
      warmOverlaysTimer = null;
      if (win.isDestroyed()) return;
      if (commandBar === cb) cb.warm();
      if (findBar === fb) fb.warm();
    }, 1500);
  });

  win.on('closed', () => {
    if (warmOverlaysTimer !== null) {
      clearTimeout(warmOverlaysTimer);
      warmOverlaysTimer = null;
    }
    if (runtimeBroadcastTimer !== null) {
      clearTimeout(runtimeBroadcastTimer);
      runtimeBroadcastTimer = null;
    }
    if (commandBar === cb) {
      cb.destroy();
      commandBar = null;
    }
    if (findBar === fb) {
      fb.destroy();
      findBar = null;
    }
    if (linkPreview === lp) {
      lp.destroy();
      linkPreview = null;
    }
    if (modalOverlay === mo) {
      mo.destroy();
      modalOverlay = null;
    }
    if (downloadsOverlay === dl) {
      dl.destroy();
      downloadsOverlay = null;
    }
    if (pendingModalResolve) {
      pendingModalResolve(null);
      pendingModalResolve = null;
    }
    if (viewManager === vm) {
      vm.destroyAll();
      viewManager = null;
    }
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  void win.loadFile(path.join(__dirname, '../renderer/sidebar/index.html'));

  return win;
}

function bootstrap(): void {
  if (process.platform === 'linux') {
    process.env.CHROME_DESKTOP = process.env.CHROME_DESKTOP || 'curve.desktop';
  }
  app.commandLine.appendSwitch('enable-features', 'OverscrollHistoryNavigation');

  for (const url of extractExternalUrlsFromArgv(process.argv)) {
    pendingExternalUrls.push(url);
  }

  const customDataDir = process.env.CURVE_DATA_DIR?.trim();
  if (customDataDir) {
    app.setPath('userData', path.resolve(customDataDir));
  }
  try {
    pendingStorageMigration = applyPendingArcStorageMigrationSync(app.getPath('userData'));
  } catch (err) {
    console.error('[ArcMigration] Failed to apply pending storage migration:', err);
  }
  const allowMulti = process.env.CURVE_ALLOW_MULTI === '1';
  if (!allowMulti) {
    const gotLock = app.requestSingleInstanceLock();
    if (!gotLock) {
      app.quit();
      return;
    }

    app.on('second-instance', (_event, commandLine) => {
      const externalUrls = extractExternalUrlsFromArgv(commandLine);
      if (externalUrls.length > 0) {
        if ((!mainWindow || mainWindow.isDestroyed()) && state) {
          createMainWindow(null);
        }
        for (const url of externalUrls) {
          openExternalUrlInTab(url);
        }
        return;
      }
      if (!mainWindow || mainWindow.isDestroyed()) {
        if (state) {
          createMainWindow(null);
        }
        return;
      }
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    });
  }

  app.on('open-url', (event, url) => {
    event.preventDefault();
    openExternalUrlInTab(url);
  });

  app.on('login', (event, senderContents, details, authInfo, callback) => {
    event.preventDefault();

    let settled = false;
    const finish = (username?: string, password?: string): void => {
      if (settled) return;
      settled = true;
      if (username !== undefined) {
        callback(username, password);
      } else {
        callback();
      }
    };

    const isActiveTabSender = Boolean(
      senderContents && viewManager?.isActiveTabWebContents(senderContents.id),
    );

    if (!authInfo.isProxy && !isActiveTabSender) {
      finish();
      return;
    }

    if (!mainWindow || mainWindow.isDestroyed() || !modalOverlay) {
      finish();
      return;
    }

    const promptInfo = formatHttpAuthPrompt({
      url: details.url,
      isProxy: authInfo.isProxy,
      host: authInfo.host,
      port: authInfo.port,
      realm: authInfo.realm,
      scheme: authInfo.scheme,
    });

    loginPromptQueue = loginPromptQueue
      .catch(() => {})
      .then(async () => {
        if (
          settled ||
          (senderContents && senderContents.isDestroyed()) ||
          !mainWindow ||
          mainWindow.isDestroyed()
        ) {
          finish();
          return;
        }
        if (
          !authInfo.isProxy &&
          (!senderContents || !viewManager?.isActiveTabWebContents(senderContents.id))
        ) {
          finish();
          return;
        }

        const onDestroyed = () => {
          dismissActiveModal();
          finish();
        };
        senderContents?.once('destroyed', onDestroyed);

        try {
          const result = await openOverlayModal({
            kind: 'http-auth',
            ...promptInfo,
          });
          if (result && result.kind === 'http-auth') {
            finish(result.username, result.password);
          } else {
            finish();
          }
        } finally {
          if (senderContents && !senderContents.isDestroyed()) {
            senderContents.removeListener('destroyed', onDestroyed);
          }
        }
      });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (isQuitting) return;
    if (!mainWindow || mainWindow.isDestroyed()) {
      if (state) {
        createMainWindow(null);
      }
    } else {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    omarchyThemeWatcher?.dispose();
    omarchyThemeWatcher = null;
    if (store && state) {
      store.saveSync(state);
    }
    if (commandBar) {
      commandBar.destroy();
      commandBar = null;
    }
    if (findBar) {
      findBar.destroy();
      findBar = null;
    }
    if (linkPreview) {
      linkPreview.destroy();
      linkPreview = null;
    }
    if (modalOverlay) {
      modalOverlay.destroy();
      modalOverlay = null;
    }
    if (downloadsOverlay) {
      downloadsOverlay.destroy();
      downloadsOverlay = null;
    }
    if (viewManager) {
      viewManager.destroyAll();
      viewManager = null;
    }
    if (historyStore) {
      historyStore.close();
      historyStore = null;
    }
  });

  void app.whenReady().then(() => {
    if (process.platform === 'darwin' && !app.isPackaged) {
      const dockIcon = resolveAppIconPath();
      if (dockIcon) {
        app.dock?.setIcon(dockIcon);
      }
    }

    if (process.platform === 'linux') {
      omarchyThemeWatcher = new OmarchyThemeWatcher((theme) => {
        currentSystemTheme = theme;
        applySystemNativeTheme(theme);
        sendSnapshot();
      });
      currentSystemTheme = omarchyThemeWatcher.start();
      applySystemNativeTheme(currentSystemTheme);
    }

    store = new WorkspaceStore();
    const loaded = store.load();
    state = loaded.state;

    historyStore = new HistoryStore(path.join(app.getPath('userData'), 'history.sqlite'));

    registerIpcHandlers();

    menuActions = {
      openCommandBar,
      openFindBar,
      findStep,
      toggleDownloads: () => {
        downloadsOverlay?.toggle(downloadManager?.getDownloads() ?? []);
      },
      openHistory: () => {
        openHistoryTab();
      },
      closeCurrentTab,
      reopenClosedTab: () => {
        reopenClosedTab();
      },
      undoOrReopenClosedTab,
      reloadCurrentTab,
      goBack: goBackCurrentTab,
      goForward: goForwardCurrentTab,
      toggleSidebar,
      copyCurrentUrl: () => copyUrl(),
      activateFavoriteByIndex,
      switchSpaceByIndex,
      switchSpaceDelta,
      openDevTools: openActiveTabDevTools,
      openSidebarDevTools: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.openDevTools({ mode: 'detach' });
        }
      },
      importFromArc: () => {
        void promptArcMigration({ automatic: false });
      },
      checkForUpdates: () => {
        checkForUpdates(true);
      },
      makeDefaultBrowser,
    };
    syncApplicationMenu();

    downloadManager = new DownloadManager(
      () => mainWindow,
      (downloads) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC.DOWNLOADS_UPDATE, downloads);
        }
        downloadsOverlay?.sendUpdate(downloads);
      },
    );
    downloadManager.attach();

    createMainWindow(loaded.autoMigratedSummary);
    while (pendingExternalUrls.length > 0) {
      const nextUrl = pendingExternalUrls.shift();
      if (nextUrl) openExternalUrlInTab(nextUrl);
    }
    permissionController = installSessionPermissionHandlers(
      session.defaultSession,
      () => mainWindow,
    );

    initAutoUpdater(() => mainWindow, showToast);
  });
}

bootstrap();
