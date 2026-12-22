import fs from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  session,
  webContents,
  type Input,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
} from 'electron';
import { importArcFromFile } from '../shared/arc-importer';
import {
  IPC,
  type AppSnapshot,
  type ArcDetectionInfo,
  type ArcMigrationSummary,
  type CommandBarAction,
  type CommandBarMode,
  type DropTarget,
  type ModalOpenPayload,
  type ModalResult,
  type NativeContextMenuItem,
  type TabItem,
  type WorkspaceState,
} from '../shared/types';
import { resolveNavigationInput } from '../shared/url-utils';
import * as ops from '../shared/workspace-ops';
import {
  applyPendingArcStorageMigrationSync,
  detectArcInstallation,
  importArcCookiesIntoSession,
  scheduleArcStorageMigration,
} from './arc-session-migrator';
import { CommandBarController } from './command-bar-view';
import { FindBarController } from './find-bar-view';
import { ModalController } from './modal-view';
import { setupApplicationMenu } from './menu';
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
let modalOverlay: ModalController | null = null;
let pendingModalResolve: ((result: ModalResult | null) => void) | null = null;
let lastFindQuery = '';
let findTabId: string | null = null;
const pendingExternalUrls: string[] = [];
let toastSeq = 0;
let ipcRegistered = false;
let isQuitting = false;
let lastWindowBg: string | null = null;
let migrationPromptOpen = false;
let pendingStorageMigration: { copiedDirs: string[]; backupDir: string } | null = null;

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

function sendSnapshot(): void {
  if (!state || !mainWindow || mainWindow.isDestroyed()) return;
  const activeSpaceId = state.activeSpaceId;
  const surface =
    state.spaces.find((s) => s.id === activeSpaceId)?.theme.surface ?? FALLBACK_BG;
  if (surface !== lastWindowBg) {
    lastWindowBg = surface;
    mainWindow.setBackgroundColor(surface);
  }
  const snapshot: AppSnapshot = {
    workspace: state,
    runtime: viewManager?.getRuntimeMap() ?? {},
    platform: process.platform,
  };
  mainWindow.webContents.send(IPC.STATE_UPDATE, snapshot);
}

function broadcastState(persist = true): void {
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

function syncActiveView(): void {
  if (!state || !viewManager) return;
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
    viewManager.activateTab(activeTab);
  } else {
    viewManager.deactivateCurrentView();
  }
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
  });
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

interface ClosedTabEntry {
  tab: TabItem;
  section: 'favorites' | 'pinned' | 'unpinned';
  spaceId?: string;
  parentFolderId?: string;
  wasDeleted: boolean;
}

const MAX_CLOSED_TABS = 25;
const closedTabs: ClosedTabEntry[] = [];

function closeTabById(tabId: string, forceDelete = false): void {
  if (!state) return;
  const existing = state.items[tabId];
  const loc = ops.findItemLocation(state, tabId);
  const res = ops.closeTab(state, tabId, forceDelete);
  if (existing?.type === 'tab' && loc) {
    closedTabs.push({
      tab: { ...existing },
      section: loc.section,
      spaceId: loc.spaceId,
      parentFolderId: loc.parentFolderId,
      wasDeleted: res.deleted,
    });
    if (closedTabs.length > MAX_CLOSED_TABS) {
      closedTabs.shift();
    }
  }
  state = res.state;
  viewManager?.unloadTab(res.unloadedTabId);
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
  if (!state || closedTabs.length === 0) return false;
  const entry = closedTabs.pop();
  if (!entry) return false;

  if (!entry.wasDeleted && state.items[entry.tab.id]?.type === 'tab') {
    state = ops.activateTab(state, entry.tab.id);
    syncActiveView();
    broadcastState();
    return true;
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
  state = created.state;

  if (entry.section === 'favorites') {
    state = ops.moveItem(state, created.tabId, {
      spaceId: targetSpaceId,
      section: 'favorites',
      index: state.favoriteIds.length,
    });
    state = ops.activateTab(state, created.tabId);
  }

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
  if (!/^https?:\/\//i.test(trimmed)) return;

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
  }
}

function parseDigitIndex(input: Input): number | null {
  if (input.code.startsWith('Digit') && input.code.length === 6) {
    const num = Number(input.code.charAt(5));
    if (num >= 1 && num <= 9) return num - 1;
  }
  if (input.key.length === 1 && input.key >= '1' && input.key <= '9') {
    return Number(input.key) - 1;
  }
  return null;
}

function mapSidebarInputToShortcut(input: Input): ShortcutEvent | null {
  if (input.type !== 'keyDown' || input.isAutoRepeat) return null;

  const isMac = process.platform === 'darwin';
  const primary = isMac ? input.meta : input.control;
  const code = input.code;
  const key = input.key.toLowerCase();

  if (!input.meta && !input.control && !input.alt && !input.shift && input.key === 'F12') {
    return { kind: 'devtools' };
  }

  if (primary && !input.alt && !input.shift && (!isMac || !input.control)) {
    if (code === 'KeyT' || key === 't') return { kind: 'cmdbar-new' };
    if (code === 'KeyL' || key === 'l') return { kind: 'cmdbar-nav' };
    if (code === 'KeyW' || key === 'w') return { kind: 'close-tab' };
    if (code === 'KeyR' || key === 'r') return { kind: 'reload' };
    if (code === 'KeyS' || key === 's') return { kind: 'toggle-sidebar' };
    if (code === 'KeyF' || key === 'f') return { kind: 'find' };
    if (code === 'KeyG' || key === 'g') return { kind: 'find-next' };
    if (code === 'BracketLeft' || key === '[') return { kind: 'back' };
    if (code === 'BracketRight' || key === ']') return { kind: 'forward' };
    const digitIndex = parseDigitIndex(input);
    if (digitIndex !== null) return { kind: 'favorite-index', index: digitIndex };
  }

  if (primary && input.shift && !input.alt && (!isMac || !input.control)) {
    if (code === 'KeyC' || key === 'c') return { kind: 'copy-url' };
    if (code === 'KeyR' || key === 'r') return { kind: 'reload-hard' };
    if (code === 'KeyW' || key === 'w') return { kind: 'close-tab-force' };
    if (code === 'KeyT' || key === 't') return { kind: 'reopen-closed-tab' };
    if (code === 'KeyG' || key === 'g') return { kind: 'find-prev' };
  }

  if (primary && input.alt && !input.shift && (!isMac || !input.control)) {
    if (code === 'KeyI' || key === 'i') return { kind: 'devtools' };
    if (code === 'ArrowLeft' || input.key === 'ArrowLeft') return { kind: 'space-prev' };
    if (code === 'ArrowRight' || input.key === 'ArrowRight') return { kind: 'space-next' };
  }

  if (isMac && input.control && !input.meta && !input.alt && !input.shift) {
    const digitIndex = parseDigitIndex(input);
    if (digitIndex !== null) return { kind: 'space-index', index: digitIndex };
  }

  if (isMac && input.control && input.meta && !input.alt && !input.shift) {
    if (code === 'ArrowLeft' || input.key === 'ArrowLeft') return { kind: 'space-prev' };
    if (code === 'ArrowRight' || input.key === 'ArrowRight') return { kind: 'space-next' };
  }

  return null;
}

function registerIpcHandlers(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle(IPC.GET_SNAPSHOT, (): AppSnapshot => {
    if (!state) {
      throw new Error('Workspace state is not initialized');
    }
    return {
      workspace: state,
      runtime: viewManager?.getRuntimeMap() ?? {},
      platform: process.platform,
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
    if (!modalOverlay) return Promise.resolve(null);
    if (pendingModalResolve) {
      pendingModalResolve(null);
      pendingModalResolve = null;
    }
    const overlay = modalOverlay;
    return new Promise<ModalResult | null>((resolve) => {
      pendingModalResolve = resolve;
      overlay.open(payload);
    });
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

  ipcMain.on(IPC.TAB_SWIPE_NAV, (_event, direction: 'back' | 'forward'): void => {
    if (direction === 'back') {
      goBackCurrentTab();
    } else if (direction === 'forward') {
      goForwardCurrentTab();
    }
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
          state = ops.updateTabMetadata(state, targetTabId, {
            url: resolved.url,
            title: resolved.displayLabel,
          });
          const updatedTab = getTabItem(state, targetTabId) ?? activeTab;
          viewManager?.navigateTab(targetTabId, resolved.url, updatedTab);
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
    state.spaces.find((s) => s.id === activeSpaceId)?.theme.surface ?? FALLBACK_BG;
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
    webPreferences: {
      preload: path.join(__dirname, '../preload/sidebar-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow = win;

  const vm = new ViewManager(win, {
    onTabMetadataUpdate: (tabId, patch) => {
      if (!state) return;
      const next = ops.updateTabMetadata(state, tabId, patch);
      if (next !== state) {
        state = next;
        broadcastState();
      }
    },
    onRuntimeChange: () => {
      sendSnapshot();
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
    onShortcut: (event) => {
      handleShortcut(event);
    },
    onFindResult: (tabId, result) => {
      if (state?.activeTabId === tabId && findBar?.isOpen()) {
        findBar.sendResult(result);
      }
    },
  }, {
    tabPreloadPath: path.join(__dirname, '../preload/tab-preload.js'),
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

  const mo = new ModalController(
    win,
    path.join(__dirname, '../preload/modal-preload.js'),
    path.join(__dirname, '../renderer/modal/index.html'),
  );
  modalOverlay = mo;

  vm.setLayout(getLayout(state));

  win.on('resize', () => {
    if (!state) return;
    viewManager?.setLayout(getLayout(state));
    commandBar?.updateBounds();
    modalOverlay?.updateBounds();
    if (viewManager) {
      findBar?.updateBounds(viewManager.getViewportBounds());
    }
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
  });

  win.on('closed', () => {
    if (commandBar === cb) {
      cb.destroy();
      commandBar = null;
    }
    if (findBar === fb) {
      fb.destroy();
      findBar = null;
    }
    if (modalOverlay === mo) {
      mo.destroy();
      modalOverlay = null;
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
  app.commandLine.appendSwitch('enable-features', 'OverscrollHistoryNavigation');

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

    app.on('second-instance', () => {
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
    if (modalOverlay) {
      modalOverlay.destroy();
      modalOverlay = null;
    }
    if (viewManager) {
      viewManager.destroyAll();
      viewManager = null;
    }
  });

  void app.whenReady().then(() => {
    if (process.platform === 'darwin' && !app.isPackaged) {
      const dockIcon = resolveAppIconPath();
      if (dockIcon) {
        app.dock?.setIcon(dockIcon);
      }
    }

    store = new WorkspaceStore();
    const loaded = store.load();
    state = loaded.state;

    registerIpcHandlers();

    setupApplicationMenu({
      openCommandBar,
      openFindBar,
      findStep,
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
    });

    createMainWindow(loaded.autoMigratedSummary);
    while (pendingExternalUrls.length > 0) {
      const nextUrl = pendingExternalUrls.shift();
      if (nextUrl) openExternalUrlInTab(nextUrl);
    }
    initAutoUpdater(() => mainWindow);
  });
}

bootstrap();
