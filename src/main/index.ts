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
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
  type Session,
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
import {
  CertificateExceptionStore,
  formatCertificateErrorPrompt,
  normalizeCertificateTarget,
} from '../shared/cert-errors';
import { formatHttpAuthPrompt } from '../shared/http-auth';
import {
  countWorkspaceTabs,
  createPrivatePartitionName,
  createPrivateUiPartitionName,
  createPrivateWorkspaceState,
  resetPrivateWorkspace,
} from '../shared/private-session';
import { matchShortcut } from '../shared/shortcuts';
import { TabActivationHistory } from '../shared/tab-history';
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
import {
  extractExternalUrlsFromArgv,
  formatLoadFailureToast,
  formatWindowTitle,
  isAllowedTabUrl,
  resolveNavigationInput,
} from '../shared/url-utils';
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
import {
  getTrustedUiOwnerWindowId,
  isAuthorizedIpcEvent,
  registerTrustedUiView,
} from './ipc-auth';
import { LinkPreviewController } from './link-preview-view';
import {
  setupApplicationMenu,
  type MenuActions,
  type MenuWorkspaceSnapshot,
} from './menu';
import { ModalController } from './modal-view';
import { OmarchyThemeWatcher } from './omarchy-theme';
import {
  getPermissionKeyLabel,
  isSensitiveCaptureKey,
  normalizePermissionOrigin,
} from '../shared/permissions';
import { installSessionPermissionHandlers, type PermissionController } from './permissions';
import { WorkspaceStore } from './store';
import { checkForUpdates, initAutoUpdater } from './updater';
import { ViewManager, type ShortcutEvent, type ViewLayout } from './view-manager';
import {
  formatWebAuthnAccountOptions,
  formatWebAuthnHost,
  isValidWebAuthnRequestId,
  isWebAuthnEnabled,
  isWebAuthnOperation,
  sanitizeWebAuthnText,
  validateSelectedCredentialId,
  type WebAuthnOperation,
} from '../shared/webauthn';

const FRAME_INSET = 8;
const DEFAULT_NEW_TAB_URL = 'https://www.google.com';
const DEFAULT_NEW_TAB_TITLE = 'Google';
const MIN_SIDEBAR_WIDTH = 180;
const MAX_SIDEBAR_WIDTH = 440;
const FALLBACK_BG = '#13151a';
const WEBAUTHN_PENDING_MODAL_DELAY_MS = 300;

interface PendingWebAuthnState {
  requestId: string;
  webContentsId: number;
  operation: WebAuthnOperation;
  host: string;
  delayTimer: ReturnType<typeof setTimeout> | null;
  modalOpen: boolean;
  suppressed: boolean;
  cleanupListeners: () => void;
}

interface WindowContext {
  id: number;
  win: BrowserWindow;
  isPrivate: boolean;
  privateLabel?: string;
  privateSessionNumber: number;
  tabSession: Session;
  uiSession?: Session;
  state: WorkspaceState;
  viewManager: ViewManager;
  commandBar: CommandBarController;
  findBar: FindBarController;
  linkPreview: LinkPreviewController;
  modalOverlay: ModalController;
  downloadsOverlay: DownloadsOverlayController;
  downloadManager: DownloadManager;
  permissionController: PermissionController;
  certExceptions: CertificateExceptionStore;
  closedTabs: ClosedTabEntry[];
  tabHistory: TabActivationHistory;
  lastVisitByTabId: Map<string, { visitId: number; url: string }>;
  pendingModalResolve: ((result: ModalResult | null) => void) | null;
  activeModalKind: ModalOpenPayload['kind'] | null;
  pendingWebAuthn: PendingWebAuthnState | null;
  lastFindQuery: string;
  findTabId: string | null;
  toastSeq: number;
  lastWindowBg: string | null;
  runtimeBroadcastTimer: ReturnType<typeof setTimeout> | null;
  warmOverlaysTimer: ReturnType<typeof setTimeout> | null;
}

let store: WorkspaceStore | null = null;
let normalState: WorkspaceState | null = null;
let normalWindowCtx: WindowContext | null = null;
let historyStore: HistoryStore | null = null;
let defaultPermissionController: PermissionController | null = null;
let defaultCertExceptions: CertificateExceptionStore | null = null;
let defaultDownloadManager: DownloadManager | null = null;

const windows = new Map<number, WindowContext>();
let lastFocusedWindowId: number | null = null;
let privateWindowSeq = 0;

let loginPromptQueue: Promise<void> = Promise.resolve();
let certPromptQueue: Promise<void> = Promise.resolve();
const webAuthnHandledSessions = new WeakSet<Session>();
const pendingExternalUrls: string[] = [];
let ipcRegistered = false;
let isQuitting = false;
let migrationPromptOpen = false;
let pendingStorageMigration: { copiedDirs: string[]; backupDir: string } | null = null;
let omarchyThemeWatcher: OmarchyThemeWatcher | null = null;
let currentSystemTheme: SystemTheme | null = null;
let menuActions: MenuActions | null = null;
let lastMenuSignature = '';

async function wipeEphemeralSession(ses: Session): Promise<void> {
  await Promise.allSettled([
    ses.clearStorageData(),
    ses.clearCache(),
    ses.clearAuthCache(),
    ses.clearHostResolverCache(),
  ]);
}

function createLockedPrivateUiSession(): Session {
  const ses = session.fromPartition(createPrivateUiPartitionName());
  // Private UI renderers (sidebar, command bar, overlays) must never make remote network requests
  // or touch defaultSession; private favicons are fetched via tabSession and passed as data: URIs.
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => {
      callback({ cancel: true });
    },
  );
  ses.setPermissionCheckHandler(() => false);
  ses.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
  return ses;
}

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

function setWindowState(ctx: WindowContext, nextState: WorkspaceState): void {
  ctx.state = nextState;
  if (!ctx.isPrivate) {
    normalState = nextState;
  }
}

function getWindowContextForEvent(event: IpcMainInvokeEvent): WindowContext | null {
  const ownerId = getTrustedUiOwnerWindowId(event.sender.id);
  if (ownerId !== undefined) {
    const ctx = windows.get(ownerId);
    if (ctx && !ctx.win.isDestroyed()) {
      return ctx;
    }
  }
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    return windows.get(win.id) ?? null;
  }
  return normalWindowCtx;
}

function getFocusedWindowContext(): WindowContext | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) {
    const ctx = windows.get(focused.id);
    if (ctx) return ctx;
  }
  if (lastFocusedWindowId !== null) {
    const ctx = windows.get(lastFocusedWindowId);
    if (ctx && !ctx.win.isDestroyed()) return ctx;
  }
  if (normalWindowCtx && !normalWindowCtx.win.isDestroyed()) {
    return normalWindowCtx;
  }
  for (const ctx of windows.values()) {
    if (!ctx.win.isDestroyed()) return ctx;
  }
  return null;
}

function findWindowContextByTabWebContents(wcId: number): WindowContext | null {
  for (const ctx of windows.values()) {
    if (!ctx.win.isDestroyed() && ctx.viewManager.ownsWebContents(wcId)) {
      return ctx;
    }
  }
  return null;
}

function dismissActiveModal(ctx: WindowContext): void {
  ctx.modalOverlay.close();
  ctx.activeModalKind = null;
  if (ctx.pendingModalResolve) {
    const resolve = ctx.pendingModalResolve;
    ctx.pendingModalResolve = null;
    resolve(null);
  }
}

function openOverlayModal(
  ctx: WindowContext,
  payload: ModalOpenPayload,
): Promise<ModalResult | null> {
  if (ctx.pendingModalResolve) {
    ctx.pendingModalResolve(null);
    ctx.pendingModalResolve = null;
  }
  ctx.activeModalKind = payload.kind;
  return new Promise<ModalResult | null>((resolve) => {
    ctx.pendingModalResolve = (result) => {
      ctx.activeModalKind = null;
      resolve(result);
    };
    ctx.modalOverlay.open(payload);
  });
}

function getGlobalWebAuthnEnabled(): boolean {
  return isWebAuthnEnabled(normalState);
}

function clearPendingWebAuthn(
  ctx: WindowContext,
  options: { sendCancel?: boolean; dismissModal?: boolean } = {},
): boolean {
  const pending = ctx.pendingWebAuthn;
  if (!pending) return false;
  ctx.pendingWebAuthn = null;

  if (pending.delayTimer !== null) {
    clearTimeout(pending.delayTimer);
    pending.delayTimer = null;
  }
  pending.cleanupListeners();

  const wasModalOpen = pending.modalOpen;
  if (options.dismissModal && ctx.activeModalKind === 'webauthn-pending' && ctx.modalOverlay.isOpen()) {
    pending.suppressed = true;
    dismissActiveModal(ctx);
  }

  if (options.sendCancel) {
    const wc = webContents.fromId(pending.webContentsId);
    if (wc && !wc.isDestroyed()) {
      wc.send(IPC.TAB_WEBAUTHN_CANCEL, { requestId: pending.requestId });
    }
  }

  return wasModalOpen;
}

function setGlobalWebAuthnEnabled(enabled: boolean, toastCtx?: WindowContext | null): void {
  if (normalState) {
    const nextNormalState: WorkspaceState = { ...normalState, webAuthnEnabled: enabled };
    normalState = nextNormalState;
    if (normalWindowCtx && !normalWindowCtx.win.isDestroyed()) {
      setWindowState(normalWindowCtx, nextNormalState);
      broadcastState(normalWindowCtx);
    } else {
      store?.saveDebounced(nextNormalState);
      syncApplicationMenu();
    }
  }

  for (const ctx of windows.values()) {
    if (ctx.win.isDestroyed()) continue;
    ctx.viewManager.broadcastWebAuthnConfig(enabled);
    if (!enabled) {
      clearPendingWebAuthn(ctx, { sendCancel: true, dismissModal: true });
    }
  }

  syncApplicationMenu();
  showToast(
    toastCtx ?? getFocusedWindowContext(),
    enabled
      ? 'Passkeys & security keys enabled'
      : 'Passkeys & security keys skipped (re-enable in View menu)',
  );
}

function installSessionWebAuthnHandlers(ses: Session): void {
  if (webAuthnHandledSessions.has(ses)) return;
  webAuthnHandledSessions.add(ses);

  ses.on('select-webauthn-account', (_event, details, callback) => {
    let settled = false;
    const finish = (credentialId?: string): void => {
      if (settled) return;
      settled = true;
      if (credentialId) {
        callback(credentialId);
      } else {
        callback();
      }
    };

    if (!getGlobalWebAuthnEnabled()) {
      finish();
      return;
    }

    const senderContents = details.frame ? webContents.fromFrame(details.frame) : undefined;
    const ownerCtx = senderContents ? findWindowContextByTabWebContents(senderContents.id) : null;
    if (
      !ownerCtx ||
      ownerCtx.win.isDestroyed() ||
      !senderContents ||
      senderContents.isDestroyed() ||
      !ownerCtx.viewManager.isActiveTabWebContents(senderContents.id)
    ) {
      finish();
      return;
    }

    const accounts = formatWebAuthnAccountOptions(details.accounts ?? []);
    if (accounts.length === 0) {
      finish();
      return;
    }

    // Account selection supersedes any pending "waiting for key" overlay without cancelling the ceremony
    if (ownerCtx.pendingWebAuthn) {
      if (ownerCtx.pendingWebAuthn.delayTimer !== null) {
        clearTimeout(ownerCtx.pendingWebAuthn.delayTimer);
        ownerCtx.pendingWebAuthn.delayTimer = null;
      }
      if (ownerCtx.activeModalKind === 'webauthn-pending' && ownerCtx.modalOverlay.isOpen()) {
        ownerCtx.pendingWebAuthn.suppressed = true;
        ownerCtx.pendingWebAuthn.modalOpen = false;
        dismissActiveModal(ownerCtx);
      }
    }

    const relyingPartyId =
      sanitizeWebAuthnText(details.relyingPartyId, 120) ||
      formatWebAuthnHost(senderContents.getURL());

    const onDestroyed = () => {
      if (ownerCtx.activeModalKind === 'webauthn-account' && ownerCtx.modalOverlay.isOpen()) {
        dismissActiveModal(ownerCtx);
      }
      finish();
    };
    senderContents.once('destroyed', onDestroyed);

    void openOverlayModal(ownerCtx, {
      kind: 'webauthn-account',
      relyingPartyId,
      accounts,
    })
      .then((result) => {
        if (result && result.kind === 'webauthn-account') {
          const validId = validateSelectedCredentialId(result.credentialId, accounts);
          finish(validId ?? undefined);
        } else {
          finish();
        }
      })
      .catch(() => {
        finish();
      })
      .finally(() => {
        if (!senderContents.isDestroyed()) {
          senderContents.removeListener('destroyed', onDestroyed);
        }
        if (!ownerCtx.win.isDestroyed()) {
          ownerCtx.viewManager.focusActiveView();
        }
      });
  });
}

function scheduleRuntimeBroadcast(ctx: WindowContext): void {
  if (ctx.runtimeBroadcastTimer !== null) return;
  ctx.runtimeBroadcastTimer = setTimeout(() => {
    ctx.runtimeBroadcastTimer = null;
    if (ctx.win.isDestroyed()) return;
    ctx.win.webContents.send(IPC.RUNTIME_UPDATE, ctx.viewManager.getRuntimeMap());
  }, 32);
}

function buildSnapshot(ctx: WindowContext): AppSnapshot {
  const sitePermissions = ctx.permissionController.store.getAllPermissionsByOrigin();
  const certificateExceptions = ctx.certExceptions.getAllByOrigin();
  return {
    workspace: ctx.state,
    runtime: ctx.viewManager.getRuntimeMap(),
    platform: process.platform,
    ...(!ctx.isPrivate && currentSystemTheme ? { systemTheme: currentSystemTheme } : {}),
    ...(ctx.isPrivate && ctx.privateLabel
      ? {
          privateSession: {
            label: ctx.privateLabel,
            sessionNumber: ctx.privateSessionNumber,
          },
        }
      : {}),
    ...(Object.keys(sitePermissions).length > 0 ? { sitePermissions } : {}),
    ...(Object.keys(certificateExceptions).length > 0 ? { certificateExceptions } : {}),
  };
}

function sendSnapshot(ctx: WindowContext): void {
  if (ctx.runtimeBroadcastTimer !== null) {
    clearTimeout(ctx.runtimeBroadcastTimer);
    ctx.runtimeBroadcastTimer = null;
  }
  if (ctx.win.isDestroyed()) return;
  const activeSpaceId = ctx.state.activeSpaceId;
  const surface =
    (!ctx.isPrivate ? currentSystemTheme?.background : undefined) ??
    ctx.state.spaces.find((s) => s.id === activeSpaceId)?.theme.surface ??
    FALLBACK_BG;
  if (surface !== ctx.lastWindowBg) {
    ctx.lastWindowBg = surface;
    ctx.win.setBackgroundColor(surface);
  }
  ctx.win.webContents.send(IPC.STATE_UPDATE, buildSnapshot(ctx));
}

function broadcastState(ctx: WindowContext, persist = true): void {
  syncApplicationMenu();
  sendSnapshot(ctx);
  if (persist && !ctx.isPrivate && store) {
    store.saveDebounced(ctx.state);
  }
}

function showToast(ctx: WindowContext | null, message: string): void {
  if (!ctx || ctx.win.isDestroyed()) return;
  ctx.toastSeq += 1;
  ctx.win.webContents.send(IPC.TOAST, { id: ctx.toastSeq, message });
}

function syncWindowTitle(ctx: WindowContext): void {
  if (ctx.win.isDestroyed()) return;
  const activeTab = getTabItem(ctx.state, ctx.state.activeTabId);
  const runtime = activeTab ? ctx.viewManager.getRuntimeFor(activeTab.id) : undefined;
  const suffix = ctx.isPrivate && ctx.privateLabel ? `${ctx.privateLabel} — Curve` : 'Curve';
  const title = formatWindowTitle(
    activeTab?.title,
    runtime?.currentUrl || activeTab?.url,
    suffix,
  );
  if (ctx.win.getTitle() !== title) {
    ctx.win.setTitle(title);
  }
}

function syncActiveView(ctx: WindowContext): void {
  ctx.linkPreview.hide();
  if (ctx.pendingWebAuthn) {
    clearPendingWebAuthn(ctx, { sendCancel: true, dismissModal: true });
  }
  if (
    (ctx.activeModalKind === 'http-auth' ||
      ctx.activeModalKind === 'webauthn-account' ||
      ctx.activeModalKind === 'certificate-error') &&
    ctx.modalOverlay.isOpen()
  ) {
    dismissActiveModal(ctx);
  }
  if (ctx.commandBar.isOpen()) {
    ctx.commandBar.close();
  }
  if (ctx.findBar.isOpen()) {
    ctx.findBar.close();
  }
  if (ctx.findTabId) {
    ctx.viewManager.stopFindInPage(ctx.findTabId);
    ctx.findTabId = null;
  }
  const activeTab = getTabItem(ctx.state, ctx.state.activeTabId);
  if (activeTab) {
    ctx.tabHistory.record(ctx.state.activeSpaceId, activeTab.id);
    ctx.viewManager.activateTab(activeTab);
  } else {
    ctx.viewManager.deactivateCurrentView();
  }
  syncWindowTitle(ctx);
}

function openCommandBar(ctx: WindowContext | null, mode: CommandBarMode): void {
  let target = ctx;
  if (!target || target.win.isDestroyed()) {
    target = ensureNormalWindow();
  }
  if (!target) return;
  if (target.findBar.isOpen()) {
    closeFindBar(target, false);
  }

  let initialQuery = '';
  if (mode === 'navigate' && target.state.activeTabId) {
    const runtimeUrl = target.viewManager.getRuntimeFor(target.state.activeTabId)?.currentUrl;
    const activeTab = getTabItem(target.state, target.state.activeTabId);
    initialQuery = runtimeUrl || activeTab?.url || '';
  }

  target.commandBar.open({
    mode,
    initialQuery,
    activeTabId: target.state.activeTabId,
    activeSpaceId: target.state.activeSpaceId,
    workspace: target.state,
    runtime: target.viewManager.getRuntimeMap(),
    platform: process.platform,
    isPrivate: target.isPrivate,
    ...(!target.isPrivate && currentSystemTheme ? { systemTheme: currentSystemTheme } : {}),
  });
}

function getHistoryOpenPayload(): HistoryOpenPayload {
  const ws = normalWindowCtx?.state ?? normalState;
  const activeSpaceAccent = ws?.spaces.find((s) => s.id === ws.activeSpaceId)?.theme.accent;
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
  const ctx = ensureNormalWindow();
  if (!ctx) return;

  if (ctx.commandBar.isOpen()) {
    ctx.commandBar.close();
  }
  if (ctx.downloadsOverlay.isOpen()) {
    ctx.downloadsOverlay.close();
  }

  const existingId = findHistoryTabInSpace(ctx.state, ctx.state.activeSpaceId);
  if (existingId) {
    setWindowState(ctx, ops.activateTab(ctx.state, existingId));
    syncActiveView(ctx);
    ctx.viewManager.focusHistoryView(existingId);
    ctx.viewManager.focusActiveView();
    broadcastState(ctx);
  } else {
    const res = ops.createTab(ctx.state, {
      url: HISTORY_URL,
      title: 'History',
      spaceId: ctx.state.activeSpaceId,
      pinned: false,
      activate: true,
    });
    setWindowState(ctx, res.state);
    syncActiveView(ctx);
    ctx.viewManager.focusActiveView();
    broadcastState(ctx);
  }

  if (ctx.win.isMinimized()) ctx.win.restore();
  ctx.win.show();
  ctx.win.focus();
}

function isValidClearRange(value: unknown): value is HistoryClearRange {
  return value === 'last-hour' || value === 'last-day' || value === 'last-week' || value === 'all';
}

function openFindBar(ctx: WindowContext): void {
  if (!ctx.state.activeTabId) return;
  if (ctx.commandBar.isOpen()) {
    ctx.commandBar.close();
  }
  ctx.findTabId = ctx.state.activeTabId;
  ctx.findBar.open(ctx.viewManager.getViewportBounds(), ctx.lastFindQuery);
}

function closeFindBar(ctx: WindowContext, focusTab = true): void {
  if (ctx.findBar.isOpen()) {
    ctx.findBar.close();
  }
  const targetTabId = ctx.findTabId ?? ctx.state.activeTabId ?? null;
  ctx.findTabId = null;
  if (targetTabId) {
    ctx.viewManager.stopFindInPage(targetTabId);
  }
  if (focusTab) {
    ctx.viewManager.focusActiveView();
  }
}

function findStep(ctx: WindowContext, forward: boolean): void {
  if (!ctx.state.activeTabId || !ctx.lastFindQuery) return;
  if (!ctx.findBar.isOpen()) {
    openFindBar(ctx);
  }
  ctx.findTabId = ctx.state.activeTabId;
  ctx.viewManager.findInPage(ctx.state.activeTabId, ctx.lastFindQuery, {
    forward,
    findNext: true,
  });
}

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
    webAuthnEnabled: getGlobalWebAuthnEnabled(),
  };
}

function syncApplicationMenu(): void {
  const ws = getFocusedWindowContext()?.state ?? normalState;
  if (!ws || !menuActions) return;
  const snapshot = buildMenuSnapshot(ws);
  const signature = JSON.stringify(snapshot);
  if (signature === lastMenuSignature) return;
  lastMenuSignature = signature;
  setupApplicationMenu(menuActions, snapshot);
}

function closeTabById(ctx: WindowContext, tabId: string, forceDelete = false): void {
  const wasActive = ctx.state.activeTabId === tabId;
  const activeSpaceId = ctx.state.activeSpaceId;
  const res = closeTabAndRecord(ctx.state, ctx.closedTabs, tabId, forceDelete);
  setWindowState(ctx, res.state);
  ctx.closedTabs = res.stack;
  ctx.tabHistory.removeEverywhere(tabId);
  ctx.lastVisitByTabId.delete(tabId);
  ctx.viewManager.unloadTab(res.unloadedTabId);

  if (wasActive) {
    const previousTabId = ctx.tabHistory.pickPrevious(activeSpaceId, (candidateId) => {
      const item = ctx.state.items[candidateId];
      if (!item || item.type !== 'tab') return false;
      const loc = ops.findItemLocation(ctx.state, candidateId);
      if (!loc) return false;
      if (loc.section === 'unpinned') {
        return loc.spaceId === activeSpaceId;
      }
      if (loc.section === 'pinned' && loc.spaceId !== activeSpaceId) {
        return false;
      }
      return ctx.viewManager.isTabLoaded(candidateId);
    });
    if (previousTabId) {
      setWindowState(ctx, ops.activateTab(ctx.state, previousTabId));
    }
  }

  syncActiveView(ctx);
  broadcastState(ctx);
}

function closeCurrentTab(ctx: WindowContext, forceDelete = false): void {
  if (!ctx.state.activeTabId) {
    if (ctx.isPrivate && !ctx.win.isDestroyed()) {
      ctx.win.close();
    }
    return;
  }
  closeTabById(ctx, ctx.state.activeTabId, forceDelete);
}

function activateFavoriteByIndex(ctx: WindowContext, index: number): void {
  if (ctx.isPrivate) return;
  const tabId = ctx.state.favoriteIds[index];
  if (!tabId || ctx.state.items[tabId]?.type !== 'tab') return;
  setWindowState(ctx, ops.activateTab(ctx.state, tabId));
  syncActiveView(ctx);
  broadcastState(ctx);
}

function reopenClosedTab(ctx: WindowContext): boolean {
  const res = restoreLastClosedTab(ctx.state, ctx.closedTabs);
  ctx.closedTabs = res.stack;
  if (!res.restored) return false;
  setWindowState(ctx, res.state);
  syncActiveView(ctx);
  broadcastState(ctx);
  return true;
}

function undoOrReopenClosedTab(ctx: WindowContext): void {
  const focused = webContents.getFocusedWebContents();
  if (!focused || focused.isDestroyed()) {
    reopenClosedTab(ctx);
    return;
  }

  if (ctx.closedTabs.length === 0) {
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
        reopenClosedTab(ctx);
      }
    })
    .catch(() => {
      if (!focused.isDestroyed()) focused.undo();
    });
}

function reloadCurrentTab(ctx: WindowContext, ignoreCache = false): void {
  if (!ctx.state.activeTabId) return;
  ctx.viewManager.reload(ctx.state.activeTabId, ignoreCache);
}

function goBackCurrentTab(ctx: WindowContext): void {
  if (!ctx.state.activeTabId) return;
  ctx.viewManager.goBack(ctx.state.activeTabId);
}

function goForwardCurrentTab(ctx: WindowContext): void {
  if (!ctx.state.activeTabId) return;
  ctx.viewManager.goForward(ctx.state.activeTabId);
}

function toggleSidebar(ctx: WindowContext): void {
  setWindowState(ctx, {
    ...ctx.state,
    sidebar: {
      ...ctx.state.sidebar,
      collapsed: !ctx.state.sidebar.collapsed,
    },
  });
  ctx.viewManager.setLayout(getLayout(ctx.state));
  ctx.findBar.updateBounds(ctx.viewManager.getViewportBounds());
  broadcastState(ctx);
}

function copyUrl(ctx: WindowContext, explicitUrl?: string): void {
  let targetUrl = explicitUrl?.trim() ?? '';
  if (!targetUrl && ctx.state.activeTabId) {
    const runtimeUrl = ctx.viewManager.getRuntimeFor(ctx.state.activeTabId)?.currentUrl;
    const activeTab = getTabItem(ctx.state, ctx.state.activeTabId);
    targetUrl = (runtimeUrl || activeTab?.url || '').trim();
  }
  if (!targetUrl) return;
  clipboard.writeText(targetUrl);
  showToast(ctx, 'Copied URL');
}

function switchSpaceByIndex(ctx: WindowContext, index: number): void {
  if (index < 0 || index >= ctx.state.spaces.length) return;
  const targetSpace = ctx.state.spaces[index];
  if (!targetSpace || targetSpace.id === ctx.state.activeSpaceId) return;
  setWindowState(ctx, ops.switchSpace(ctx.state, targetSpace.id));
  syncActiveView(ctx);
  broadcastState(ctx);
}

function switchSpaceDelta(ctx: WindowContext, delta: -1 | 1): void {
  if (ctx.state.spaces.length <= 1) return;
  const activeSpaceId = ctx.state.activeSpaceId;
  const currentIndex = ctx.state.spaces.findIndex((s) => s.id === activeSpaceId);
  if (currentIndex === -1) return;
  const nextIndex = (currentIndex + delta + ctx.state.spaces.length) % ctx.state.spaces.length;
  const targetSpace = ctx.state.spaces[nextIndex];
  if (!targetSpace || targetSpace.id === ctx.state.activeSpaceId) return;
  setWindowState(ctx, ops.switchSpace(ctx.state, targetSpace.id));
  syncActiveView(ctx);
  broadcastState(ctx);
}

function openExternalUrlInTab(rawUrl: string): void {
  const trimmed = rawUrl.trim();
  if (!isAllowedTabUrl(trimmed) || trimmed.toLowerCase() === 'about:blank' || isHistoryUrl(trimmed)) {
    return;
  }

  if (!normalState) {
    pendingExternalUrls.push(trimmed);
    return;
  }

  const ctx = ensureNormalWindow();
  if (!ctx) {
    pendingExternalUrls.push(trimmed);
    return;
  }

  const created = ops.createTab(ctx.state, {
    url: trimmed,
    pinned: false,
    activate: true,
  });
  setWindowState(ctx, created.state);
  syncActiveView(ctx);
  broadcastState(ctx);

  if (ctx.win.isMinimized()) ctx.win.restore();
  ctx.win.show();
  ctx.win.focus();
}

function makeDefaultBrowser(): void {
  const targetCtx = normalWindowCtx ?? getFocusedWindowContext();
  if (process.platform === 'linux') {
    const env = { ...process.env };
    delete env.BROWSER;
    delete env.XDG_CURRENT_DESKTOP;
    execFile('xdg-settings', ['set', 'default-web-browser', 'curve.desktop'], { env }, (err) => {
      if (!err) {
        showToast(targetCtx, 'Curve is now your default browser');
        return;
      }
      const httpOk = app.setAsDefaultProtocolClient('http');
      const httpsOk = app.setAsDefaultProtocolClient('https');
      if (httpOk && httpsOk) {
        showToast(targetCtx, 'Curve is now your default browser');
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
      void (targetCtx && !targetCtx.win.isDestroyed()
        ? dialog.showMessageBox(targetCtx.win, opts)
        : dialog.showMessageBox(opts));
    });
    return;
  }

  app.setAsDefaultProtocolClient('http');
  app.setAsDefaultProtocolClient('https');
}

function openActiveTabDevTools(ctx: WindowContext): void {
  if (!ctx.state.activeTabId) return;
  ctx.viewManager.openDevTools(ctx.state.activeTabId);
}

async function resetPrivateSession(ctx: WindowContext): Promise<void> {
  if (!ctx.isPrivate || ctx.win.isDestroyed()) return;

  const tabCount = countWorkspaceTabs(ctx.state);
  let action: 'reload' | 'close' = 'close';

  if (tabCount > 0) {
    const result = await openOverlayModal(ctx, {
      kind: 'new-private-session',
      tabCount,
    });
    if (!result || result.kind !== 'new-private-session') {
      return;
    }
    action = result.action;
  }

  if (ctx.win.isDestroyed()) return;

  const reset = resetPrivateWorkspace(ctx.state, action);
  const oldSession = ctx.tabSession;
  const nextSession = session.fromPartition(createPrivatePartitionName());

  ctx.tabSession = nextSession;
  ctx.certExceptions = new CertificateExceptionStore();
  ctx.permissionController = installSessionPermissionHandlers(
    nextSession,
    () => ctx.win,
    undefined,
    () => sendSnapshot(ctx),
  );
  ctx.downloadManager.setSession(nextSession);
  ctx.viewManager.setSession(nextSession);

  ctx.closedTabs = [];
  ctx.tabHistory = new TabActivationHistory();
  ctx.lastFindQuery = '';
  ctx.findTabId = null;
  ctx.privateSessionNumber += 1;
  ctx.state = reset.state;

  void wipeEphemeralSession(oldSession);
  if (ctx.uiSession) {
    void wipeEphemeralSession(ctx.uiSession);
  }

  syncActiveView(ctx);
  broadcastState(ctx, false);
  showToast(
    ctx,
    action === 'reload' && tabCount > 0
      ? 'Started new private session & reloaded tabs'
      : 'Started new private session',
  );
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
  const ctx = normalWindowCtx;
  try {
    const { state: importedState, summary } = importArcFromFile(sidebarPath);

    if (ctx?.commandBar.isOpen()) {
      ctx.commandBar.close();
    }

    const idsToUnload = new Set<string>();
    const prevState = ctx?.state ?? normalState;
    if (prevState) {
      for (const item of Object.values(prevState.items)) {
        if (item.type === 'tab') {
          idsToUnload.add(item.id);
        }
      }
    }
    if (ctx) {
      for (const tabId of Object.keys(ctx.viewManager.getRuntimeMap())) {
        idsToUnload.add(tabId);
      }
      if (idsToUnload.size > 0) {
        ctx.viewManager.unloadTabs(Array.from(idsToUnload));
      }
      ctx.viewManager.deactivateCurrentView();
    }

    const mergedState: WorkspaceState = {
      ...importedState,
      ...(prevState?.arcPromptDismissed !== undefined
        ? { arcPromptDismissed: prevState.arcPromptDismissed }
        : {}),
      ...(prevState?.arcSessionMigratedAt !== undefined
        ? { arcSessionMigratedAt: prevState.arcSessionMigratedAt }
        : {}),
    };

    normalState = mergedState;
    if (ctx) {
      ctx.state = mergedState;
      ctx.viewManager.setLayout(getLayout(mergedState));
      syncActiveView(ctx);
      store?.saveSync(mergedState);
      broadcastState(ctx, false);
    } else {
      store?.saveSync(mergedState);
    }

    return summary;
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
    if (code === 'ENOENT') {
      showToast(ctx, 'Arc sidebar file not found');
    } else {
      const detail = err instanceof Error ? err.message : String(err);
      showToast(ctx, `Failed to import from Arc: ${detail}`);
    }
    return null;
  }
}

async function promptArcMigration(options?: {
  automatic?: boolean;
}): Promise<ArcMigrationSummary | null> {
  if (migrationPromptOpen || !normalState) return null;

  if (options?.automatic) {
    if (
      process.env.CURVE_SKIP_ARC_PROMPT === '1' ||
      normalState.arcPromptDismissed ||
      normalState.arcMigratedAt ||
      normalState.arcSessionMigratedAt
    ) {
      return null;
    }
  }

  migrationPromptOpen = true;
  try {
    const ctx = normalWindowCtx;
    const detected = detectArcInstallation();
    if (!detected) {
      if (!options?.automatic) {
        showToast(ctx, 'No Arc browser data found on this machine');
      }
      return null;
    }

    const targetWindow = ctx && !ctx.win.isDestroyed() ? ctx.win : null;
    if (options?.automatic && !targetWindow) {
      return null;
    }

    if (ctx?.commandBar.isOpen()) {
      ctx.commandBar.close();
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
        if (normalState) {
          const updated = { ...normalState, arcPromptDismissed: true };
          normalState = updated;
          if (normalWindowCtx) {
            normalWindowCtx.state = updated;
            broadcastState(normalWindowCtx, false);
          }
          store?.saveSync(updated);
        }
        return null;
      }
      if (response !== 0) {
        return null;
      }
      const summary = applyArcSidebarImport(detected.sidebarPath);
      if (summary) {
        showToast(
          normalWindowCtx,
          `Migrated ${summary.spacesImported} spaces & ${summary.totalTabsImported} tabs from Arc`,
        );
      }
      return summary;
    }

    if (response === 3) {
      if (normalState) {
        const updated = { ...normalState, arcPromptDismissed: true };
        normalState = updated;
        if (normalWindowCtx) {
          normalWindowCtx.state = updated;
          broadcastState(normalWindowCtx, false);
        }
        store?.saveSync(updated);
      }
      return null;
    }

    if (response === 2) {
      return null;
    }

    if (response === 1) {
      if (!detected.hasSidebar) {
        showToast(normalWindowCtx, 'Arc sidebar file not found');
        return null;
      }
      const summary = applyArcSidebarImport(detected.sidebarPath);
      if (summary) {
        showToast(
          normalWindowCtx,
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
      showToast(normalWindowCtx, 'Reading Arc cookies (approve macOS Keychain prompt)...');
      let cookieRes: { total: number; imported: number; failed: number };
      try {
        cookieRes = await importArcCookiesIntoSession(
          session.defaultSession,
          detected.profileDir,
        );
      } catch {
        showToast(
          normalWindowCtx,
          'Keychain access cancelled — Spaces & Tabs were imported without cookies',
        );
        return summary;
      }

      if (normalState) {
        const updated = { ...normalState, arcSessionMigratedAt: Date.now() };
        normalState = updated;
        if (normalWindowCtx) {
          normalWindowCtx.state = updated;
          broadcastState(normalWindowCtx, false);
        }
        store?.saveSync(updated);
      }

      if (detected.hasStorage) {
        try {
          scheduleArcStorageMigration(app.getPath('userData'), detected.profileDir);
          app.relaunch();
          app.exit(0);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          showToast(normalWindowCtx, `Failed to schedule Arc storage migration: ${detail}`);
        }
        return summary;
      }

      showToast(normalWindowCtx, `Migrated Arc spaces & ${cookieRes.imported} cookies`);
      return summary;
    }

    if (detected.hasStorage) {
      try {
        scheduleArcStorageMigration(app.getPath('userData'), detected.profileDir);
        app.relaunch();
        app.exit(0);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        showToast(normalWindowCtx, `Failed to schedule Arc storage migration: ${detail}`);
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

function handleShortcut(ctx: WindowContext, event: ShortcutEvent): void {
  switch (event.kind) {
    case 'cmdbar-new':
      openCommandBar(ctx, 'new-tab');
      break;
    case 'cmdbar-nav':
      openCommandBar(ctx, 'navigate');
      break;
    case 'new-private-window':
      createPrivateWindow();
      break;
    case 'close-tab':
      closeCurrentTab(ctx, false);
      break;
    case 'close-tab-force':
      closeCurrentTab(ctx, true);
      break;
    case 'reopen-closed-tab':
      reopenClosedTab(ctx);
      break;
    case 'reload':
      reloadCurrentTab(ctx, false);
      break;
    case 'reload-hard':
      reloadCurrentTab(ctx, true);
      break;
    case 'toggle-sidebar':
      toggleSidebar(ctx);
      break;
    case 'copy-url':
      copyUrl(ctx);
      break;
    case 'back':
      goBackCurrentTab(ctx);
      break;
    case 'forward':
      goForwardCurrentTab(ctx);
      break;
    case 'devtools':
      openActiveTabDevTools(ctx);
      break;
    case 'space-prev':
      switchSpaceDelta(ctx, -1);
      break;
    case 'space-next':
      switchSpaceDelta(ctx, 1);
      break;
    case 'space-index':
      switchSpaceByIndex(ctx, event.index);
      break;
    case 'favorite-index':
      activateFavoriteByIndex(ctx, event.index);
      break;
    case 'find':
      openFindBar(ctx);
      break;
    case 'find-next':
      findStep(ctx, true);
      break;
    case 'find-prev':
      findStep(ctx, false);
      break;
    case 'downloads':
      ctx.downloadsOverlay.toggle(ctx.downloadManager.getDownloads());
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

  ipcMain.handle(IPC.GET_SNAPSHOT, (event): AppSnapshot => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) {
      throw new Error('Window context is not initialized');
    }
    return buildSnapshot(ctx);
  });

  ipcMain.handle(IPC.ACTIVATE_TAB, (event, tabId: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    setWindowState(ctx, ops.activateTab(ctx.state, tabId));
    syncActiveView(ctx);
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.CLOSE_TAB, (event, tabId: string, forceDelete?: boolean): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    closeTabById(ctx, tabId, forceDelete ?? false);
  });

  ipcMain.handle(
    IPC.CREATE_TAB,
    (
      event,
      url?: string,
      options?: { pinned?: boolean; folderId?: string; spaceId?: string },
    ): string => {
      const ctx = getWindowContextForEvent(event);
      if (!ctx) return '';
      const trimmed = typeof url === 'string' ? url.trim() : '';
      let targetUrl = DEFAULT_NEW_TAB_URL;
      let targetTitle = DEFAULT_NEW_TAB_TITLE;

      if (trimmed.length > 0) {
        const resolved = resolveNavigationInput(trimmed, ctx.state.searchEngineUrl);
        if (!isAllowedTabUrl(resolved.url)) {
          showToast(ctx, 'Blocked unsupported URL scheme');
          return '';
        }
        if (ctx.isPrivate && isHistoryUrl(resolved.url)) {
          openHistoryTab();
          return '';
        }
        targetUrl = resolved.url;
        targetTitle = resolved.displayLabel;
      }

      const res = ops.createTab(ctx.state, {
        url: targetUrl,
        title: targetTitle,
        spaceId: options?.spaceId ?? ctx.state.activeSpaceId,
        pinned: options?.pinned,
        folderId: options?.folderId,
        activate: true,
      });
      setWindowState(ctx, res.state);
      syncActiveView(ctx);
      broadcastState(ctx);
      return res.tabId;
    },
  );

  ipcMain.handle(
    IPC.CREATE_FOLDER,
    (event, spaceId: string, title: string, parentFolderId?: string): string => {
      const ctx = getWindowContextForEvent(event);
      if (!ctx) return '';
      const res = ops.createFolder(ctx.state, { spaceId, title, parentFolderId });
      setWindowState(ctx, res.state);
      broadcastState(ctx);
      return res.folderId;
    },
  );

  ipcMain.handle(IPC.RENAME_ITEM, (event, itemId: string, title: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    setWindowState(ctx, ops.renameItem(ctx.state, itemId, title));
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.DELETE_ITEM, (event, itemId: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    const res = ops.deleteItem(ctx.state, itemId);
    setWindowState(ctx, res.state);
    if (res.deletedTabIds.length > 0) {
      for (const id of res.deletedTabIds) {
        ctx.lastVisitByTabId.delete(id);
      }
      ctx.viewManager.unloadTabs(res.deletedTabIds);
    }
    syncActiveView(ctx);
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.TOGGLE_FOLDER, (event, folderId: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    setWindowState(ctx, ops.toggleFolderCollapsed(ctx.state, folderId));
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.MOVE_ITEM, (event, itemId: string, target: DropTarget): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    if (ctx.isPrivate && target.section === 'favorites') return;
    setWindowState(ctx, ops.moveItem(ctx.state, itemId, target));
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.PIN_TOGGLE, (event, tabId: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    setWindowState(ctx, ops.togglePinTab(ctx.state, tabId));
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.MOVE_TAB_TO_SPACE, (event, itemId: string, targetSpaceId: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx || ctx.isPrivate) return;
    setWindowState(ctx, ops.moveItemToSpace(ctx.state, itemId, targetSpaceId));
    syncActiveView(ctx);
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.DUPLICATE_TAB, (event, tabId: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    const res = ops.duplicateTab(ctx.state, tabId);
    setWindowState(ctx, res.state);
    if (res.tabId) {
      syncActiveView(ctx);
    }
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.CLEAR_UNPINNED, (event, spaceId: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    const res = ops.clearUnpinnedTabs(ctx.state, spaceId);
    setWindowState(ctx, res.state);
    if (res.deletedTabIds.length > 0) {
      for (const id of res.deletedTabIds) {
        ctx.lastVisitByTabId.delete(id);
      }
      ctx.viewManager.unloadTabs(res.deletedTabIds);
    }
    syncActiveView(ctx);
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.SWITCH_SPACE, (event, spaceId: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx || ctx.isPrivate) return;
    setWindowState(ctx, ops.switchSpace(ctx.state, spaceId));
    syncActiveView(ctx);
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.CREATE_SPACE, (event, title: string, accentHex?: string): string => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx || ctx.isPrivate) return '';
    const res = ops.createSpace(ctx.state, title, accentHex);
    setWindowState(ctx, res.state);
    syncActiveView(ctx);
    broadcastState(ctx);
    return res.spaceId;
  });

  ipcMain.handle(
    IPC.UPDATE_SPACE,
    (
      event,
      spaceId: string,
      patch: { title?: string; icon?: string; accentHex?: string },
    ): void => {
      const ctx = getWindowContextForEvent(event);
      if (!ctx || ctx.isPrivate) return;
      setWindowState(ctx, ops.updateSpace(ctx.state, spaceId, patch));
      broadcastState(ctx);
    },
  );

  ipcMain.handle(IPC.DELETE_SPACE, (event, spaceId: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx || ctx.isPrivate) return;
    const res = ops.deleteSpace(ctx.state, spaceId);
    setWindowState(ctx, res.state);
    if (res.deletedTabIds.length > 0) {
      for (const id of res.deletedTabIds) {
        ctx.lastVisitByTabId.delete(id);
      }
      ctx.viewManager.unloadTabs(res.deletedTabIds);
    }
    syncActiveView(ctx);
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.NAV_BACK, (event): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) goBackCurrentTab(ctx);
  });

  ipcMain.handle(IPC.NAV_FORWARD, (event): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) goForwardCurrentTab(ctx);
  });

  ipcMain.handle(IPC.NAV_RELOAD, (event, ignoreCache?: boolean): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) reloadCurrentTab(ctx, ignoreCache ?? false);
  });

  ipcMain.handle(IPC.COPY_URL, (event, url?: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) copyUrl(ctx, url);
  });

  ipcMain.handle(IPC.SET_SIDEBAR_WIDTH, (event, width: number): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx || !Number.isFinite(width)) return;
    const clamped = Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));
    if (clamped === ctx.state.sidebar.width) return;
    setWindowState(ctx, {
      ...ctx.state,
      sidebar: {
        ...ctx.state.sidebar,
        width: clamped,
      },
    });
    ctx.viewManager.setLayout(getLayout(ctx.state));
    ctx.findBar.updateBounds(ctx.viewManager.getViewportBounds());
    broadcastState(ctx);
  });

  ipcMain.handle(IPC.TOGGLE_SIDEBAR, (event): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) toggleSidebar(ctx);
  });

  ipcMain.handle(IPC.OPEN_COMMAND_BAR, (event, mode: CommandBarMode): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) openCommandBar(ctx, mode);
  });

  ipcMain.handle(IPC.IMPORT_FROM_ARC, (event): Promise<ArcMigrationSummary | null> => {
    const ctx = getWindowContextForEvent(event);
    if (ctx?.isPrivate) return Promise.resolve(null);
    return promptArcMigration({ automatic: false });
  });

  ipcMain.handle(IPC.OPEN_DEVTOOLS, (event): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) openActiveTabDevTools(ctx);
  });

  ipcMain.handle(
    IPC.SHOW_CONTEXT_MENU,
    (event, items: NativeContextMenuItem[]): Promise<string | null> => {
      const ctx = getWindowContextForEvent(event);
      if (!ctx || ctx.win.isDestroyed()) {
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
          window: ctx.win,
          callback: () => {
            setTimeout(() => finish(null), 0);
          },
        });
      });
    },
  );

  ipcMain.handle(IPC.OPEN_MODAL, (event, payload: ModalOpenPayload): Promise<ModalResult | null> => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return Promise.resolve(null);
    return openOverlayModal(ctx, payload);
  });

  ipcMain.handle(IPC.MODAL_SUBMIT, (event, result: ModalResult): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    ctx.modalOverlay.close();
    const resolve = ctx.pendingModalResolve;
    ctx.pendingModalResolve = null;
    resolve?.(result);
  });

  ipcMain.handle(IPC.MODAL_CANCEL, (event): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    ctx.modalOverlay.close();
    const resolve = ctx.pendingModalResolve;
    ctx.pendingModalResolve = null;
    resolve?.(null);
  });

  ipcMain.handle(IPC.FIND_QUERY, (event, text: string): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    ctx.lastFindQuery = text;
    if (ctx.state.activeTabId) {
      if (!text) {
        ctx.viewManager.stopFindInPage(ctx.state.activeTabId);
        ctx.findBar.sendResult({ activeMatchOrdinal: 0, matches: 0, finalUpdate: true });
      } else {
        ctx.findTabId = ctx.state.activeTabId;
        ctx.viewManager.findInPage(ctx.state.activeTabId, text, { forward: true, findNext: false });
      }
    }
  });

  ipcMain.handle(IPC.FIND_STEP, (event, forward: boolean): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) findStep(ctx, forward);
  });

  ipcMain.handle(IPC.FIND_CLOSE, (event): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) closeFindBar(ctx, true);
  });

  ipcMain.handle(IPC.DOWNLOADS_GET, (event) => {
    const ctx = getWindowContextForEvent(event);
    return ctx?.downloadManager.getDownloads() ?? [];
  });
  ipcMain.handle(IPC.DOWNLOADS_OPEN_OVERLAY, (event): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) ctx.downloadsOverlay.open(ctx.downloadManager.getDownloads());
  });
  ipcMain.handle(IPC.DOWNLOADS_CLOSE_OVERLAY, (event): void => {
    const ctx = getWindowContextForEvent(event);
    if (ctx) ctx.downloadsOverlay.close();
  });
  ipcMain.handle(IPC.DOWNLOAD_OPEN_FILE, (event, id: string): void => {
    const ctx = getWindowContextForEvent(event);
    ctx?.downloadManager.openFile(id);
  });
  ipcMain.handle(IPC.DOWNLOAD_SHOW_IN_FINDER, (event, id: string): void => {
    const ctx = getWindowContextForEvent(event);
    ctx?.downloadManager.showInFinder(id);
  });
  ipcMain.handle(IPC.DOWNLOAD_CANCEL, (event, id: string): void => {
    const ctx = getWindowContextForEvent(event);
    ctx?.downloadManager.cancel(id);
  });
  ipcMain.handle(IPC.DOWNLOAD_CLEAR_FINISHED, (event): void => {
    const ctx = getWindowContextForEvent(event);
    ctx?.downloadManager.clearFinished();
  });

  ipcMain.handle(IPC.NEW_PRIVATE_WINDOW, (): void => {
    createPrivateWindow();
  });

  ipcMain.handle(IPC.PRIVATE_NEW_SESSION, async (event): Promise<void> => {
    const ctx = getWindowContextForEvent(event);
    if (ctx?.isPrivate) {
      await resetPrivateSession(ctx);
    }
  });

  ipcMain.handle(
    IPC.REVOKE_SITE_PERMISSION,
    (event, rawOrigin: string, permKey?: string): void => {
      const ctx = getWindowContextForEvent(event);
      if (!ctx) return;
      const origin = normalizePermissionOrigin(rawOrigin);
      if (!origin) return;

      const beforeEntries = ctx.permissionController.store.listOriginPermissions(origin);
      const revokingActiveCapture = permKey
        ? beforeEntries.some(
            (e) => e.key === permKey && e.decision === 'allow' && isSensitiveCaptureKey(e.key),
          )
        : beforeEntries.some((e) => e.decision === 'allow' && isSensitiveCaptureKey(e.key));

      const changed = ctx.permissionController.revokePermission(origin, permKey);
      if (!changed) return;

      const host = new URL(origin).host;
      let reloadedActive = false;
      if (revokingActiveCapture && ctx.state.activeTabId) {
        const activeRuntime = ctx.viewManager.getRuntimeMap()[ctx.state.activeTabId];
        const activeOrigin = normalizePermissionOrigin(activeRuntime?.currentUrl);
        if (activeOrigin === origin) {
          ctx.viewManager.reload(ctx.state.activeTabId);
          reloadedActive = true;
        }
      }

      const targetLabel = permKey ? getPermissionKeyLabel(permKey) : 'all permissions';
      showToast(
        ctx,
        reloadedActive
          ? `Revoked ${targetLabel} for ${host} (reloaded tab)`
          : `Cleared ${targetLabel} for ${host}`,
      );
    },
  );

  ipcMain.handle(
    IPC.REVOKE_CERT_EXCEPTION,
    async (event, rawOrigin: string): Promise<void> => {
      const ctx = getWindowContextForEvent(event);
      if (!ctx) return;
      const target = normalizeCertificateTarget(rawOrigin);
      if (!target) return;

      const removed = ctx.certExceptions.revokeOrigin(target.origin);
      if (!removed) return;

      try {
        await ctx.tabSession.closeAllConnections();
      } catch {
        // Ignore connection-close errors
      }

      sendSnapshot(ctx);

      let reloadedActive = false;
      if (ctx.state.activeTabId) {
        const activeRuntime = ctx.viewManager.getRuntimeMap()[ctx.state.activeTabId];
        const activeTarget = normalizeCertificateTarget(activeRuntime?.currentUrl);
        if (activeTarget && activeTarget.origin === target.origin) {
          ctx.viewManager.reload(ctx.state.activeTabId);
          reloadedActive = true;
        }
      }

      const host = new URL(target.origin).host;
      showToast(
        ctx,
        reloadedActive
          ? `Revoked certificate exception for ${host} (reloaded tab)`
          : `Revoked certificate exception for ${host}`,
      );
    },
  );

  ipcMain.handle(IPC.HISTORY_GET_INIT, (): HistoryOpenPayload => {
    return getHistoryOpenPayload();
  });

  ipcMain.handle(IPC.HISTORY_OPEN_TAB, (): void => {
    openHistoryTab();
  });

  ipcMain.handle(IPC.HISTORY_SEARCH, (event, params?: HistorySearchParams) => {
    const ctx = getWindowContextForEvent(event);
    if (ctx?.isPrivate) return { entries: [], totalCount: 0, hasMore: false };
    return historyStore?.search(params ?? {}) ?? { entries: [], totalCount: 0, hasMore: false };
  });

  ipcMain.handle(IPC.HISTORY_SUGGEST, (event, query: string, limit?: number) => {
    const ctx = getWindowContextForEvent(event);
    if (ctx?.isPrivate || typeof query !== 'string') return [];
    const safeLimit = typeof limit === 'number' && Number.isFinite(limit) ? limit : 6;
    return historyStore?.searchSuggestions(query, safeLimit) ?? [];
  });

  ipcMain.handle(IPC.HISTORY_DELETE_ENTRIES, (event, ids: number[]): number => {
    const ctx = getWindowContextForEvent(event);
    if (ctx?.isPrivate || !Array.isArray(ids) || !historyStore) return 0;
    const deleted = historyStore.deleteEntries(ids);
    if (deleted > 0) {
      normalWindowCtx?.viewManager.notifyHistoryViewsChanged();
      showToast(normalWindowCtx, `Deleted ${deleted} history ${deleted === 1 ? 'entry' : 'entries'}`);
    }
    return deleted;
  });

  ipcMain.handle(IPC.HISTORY_COUNT_RANGE, (event, range: unknown): number => {
    const ctx = getWindowContextForEvent(event);
    if (ctx?.isPrivate || !isValidClearRange(range) || !historyStore) return 0;
    return historyStore.countRange(range);
  });

  ipcMain.handle(IPC.HISTORY_CLEAR_RANGE, (event, range: unknown): number => {
    const ctx = getWindowContextForEvent(event);
    if (ctx?.isPrivate || !isValidClearRange(range) || !historyStore) return 0;
    const deleted = historyStore.clearRange(range);
    if (deleted > 0) {
      normalWindowCtx?.viewManager.notifyHistoryViewsChanged();
      showToast(
        normalWindowCtx,
        `Cleared ${deleted.toLocaleString()} history ${deleted === 1 ? 'entry' : 'entries'}`,
      );
    }
    return deleted;
  });

  ipcMain.handle(
    IPC.HISTORY_OPEN_URL,
    (event, rawUrl: string, options?: { background?: boolean }): void => {
      const ctx = getWindowContextForEvent(event);
      if (!ctx || ctx.isPrivate || typeof rawUrl !== 'string') return;
      const trimmed = rawUrl.trim();
      if (!isAllowedTabUrl(trimmed) || isHistoryUrl(trimmed)) return;
      const activate = !options?.background;
      const res = ops.createTab(ctx.state, {
        url: trimmed,
        spaceId: ctx.state.activeSpaceId,
        pinned: false,
        activate,
      });
      setWindowState(ctx, res.state);
      if (activate) {
        syncActiveView(ctx);
        ctx.viewManager.focusActiveView();
      }
      broadcastState(ctx);
    },
  );

  ipcMain.on(IPC.TAB_SWIPE_NAV, (event, direction: 'back' | 'forward'): void => {
    if (direction !== 'back' && direction !== 'forward') return;
    const ctx = findWindowContextByTabWebContents(event.sender.id);
    ctx?.viewManager.navigateHistoryForActiveSender(event.sender, direction);
  });

  ipcMain.on(IPC.TAB_WEBAUTHN_GET_CONFIG, (event): void => {
    event.returnValue = { enabled: getGlobalWebAuthnEnabled() };
  });

  ipcMain.on(
    IPC.TAB_WEBAUTHN_START,
    (event, payload: { requestId?: unknown; operation?: unknown } | undefined): void => {
      if (event.senderFrame !== event.sender.mainFrame) return;
      if (
        !payload ||
        !isValidWebAuthnRequestId(payload.requestId) ||
        !isWebAuthnOperation(payload.operation)
      ) {
        return;
      }

      const requestId = payload.requestId;
      const operation = payload.operation;
      const sender = event.sender;
      const ctx = findWindowContextByTabWebContents(sender.id);
      if (!ctx || ctx.win.isDestroyed() || !ctx.viewManager.isActiveTabWebContents(sender.id)) {
        return;
      }

      if (!getGlobalWebAuthnEnabled()) {
        if (!sender.isDestroyed()) {
          sender.send(IPC.TAB_WEBAUTHN_CANCEL, { requestId });
        }
        return;
      }

      clearPendingWebAuthn(ctx, { sendCancel: false, dismissModal: true });

      const host = formatWebAuthnHost(sender.getURL());
      const onAbandon = () => {
        if (ctx.pendingWebAuthn?.requestId === requestId) {
          clearPendingWebAuthn(ctx, { sendCancel: false, dismissModal: true });
        }
      };
      sender.once('destroyed', onAbandon);
      sender.once('did-navigate', onAbandon);

      const pending: PendingWebAuthnState = {
        requestId,
        webContentsId: sender.id,
        operation,
        host,
        delayTimer: null,
        modalOpen: false,
        suppressed: false,
        cleanupListeners: () => {
          if (!sender.isDestroyed()) {
            sender.removeListener('destroyed', onAbandon);
            sender.removeListener('did-navigate', onAbandon);
          }
        },
      };

      pending.delayTimer = setTimeout(() => {
        pending.delayTimer = null;
        if (
          ctx.pendingWebAuthn !== pending ||
          ctx.win.isDestroyed() ||
          sender.isDestroyed() ||
          !ctx.viewManager.isActiveTabWebContents(sender.id) ||
          ctx.modalOverlay.isOpen()
        ) {
          return;
        }

        pending.modalOpen = true;
        void openOverlayModal(ctx, {
          kind: 'webauthn-pending',
          host: pending.host,
          operation: pending.operation,
          platform: process.platform,
        }).then((result) => {
          pending.modalOpen = false;
          if (pending.suppressed) return;

          if (ctx.pendingWebAuthn === pending) {
            ctx.pendingWebAuthn = null;
            pending.cleanupListeners();
          }

          if (result && result.kind === 'webauthn-pending' && result.action === 'disable') {
            setGlobalWebAuthnEnabled(false, ctx);
          }
          if (!sender.isDestroyed()) {
            sender.send(IPC.TAB_WEBAUTHN_CANCEL, { requestId: pending.requestId });
          }
          if (!ctx.win.isDestroyed()) {
            ctx.viewManager.focusActiveView();
          }
        });
      }, WEBAUTHN_PENDING_MODAL_DELAY_MS);

      ctx.pendingWebAuthn = pending;
    },
  );

  ipcMain.on(IPC.TAB_WEBAUTHN_END, (event, payload: { requestId?: unknown } | undefined): void => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    if (!payload || !isValidWebAuthnRequestId(payload.requestId)) return;
    const ctx = findWindowContextByTabWebContents(event.sender.id);
    if (!ctx || !ctx.pendingWebAuthn) return;
    if (
      ctx.pendingWebAuthn.requestId !== payload.requestId ||
      ctx.pendingWebAuthn.webContentsId !== event.sender.id
    ) {
      return;
    }
    const wasModalOpen = clearPendingWebAuthn(ctx, { sendCancel: false, dismissModal: true });
    if (wasModalOpen && !ctx.win.isDestroyed()) {
      ctx.viewManager.focusActiveView();
    }
  });

  ipcMain.handle(IPC.CMDBAR_ACTION, (event, action: CommandBarAction): void => {
    const ctx = getWindowContextForEvent(event);
    if (!ctx) return;
    ctx.commandBar.close();

    switch (action.kind) {
      case 'dismiss': {
        ctx.viewManager.focusActiveView();
        break;
      }
      case 'switch-tab': {
        setWindowState(ctx, ops.activateTab(ctx.state, action.tabId));
        syncActiveView(ctx);
        ctx.viewManager.focusActiveView();
        broadcastState(ctx);
        break;
      }
      case 'switch-space': {
        if (ctx.isPrivate) break;
        setWindowState(ctx, ops.switchSpace(ctx.state, action.spaceId));
        syncActiveView(ctx);
        ctx.viewManager.focusActiveView();
        broadcastState(ctx);
        break;
      }
      case 'run-command': {
        if (action.command === 'migrate-arc' && !ctx.isPrivate) {
          void promptArcMigration({ automatic: false });
        } else if (action.command === 'open-history') {
          openHistoryTab();
        } else if (action.command === 'new-private-window') {
          createPrivateWindow();
        }
        break;
      }
      case 'navigate': {
        const trimmed = action.input.trim();
        if (trimmed.length === 0) {
          ctx.viewManager.focusActiveView();
          break;
        }
        const resolved = resolveNavigationInput(trimmed, ctx.state.searchEngineUrl);
        if (!isAllowedTabUrl(resolved.url)) {
          showToast(ctx, 'Blocked unsupported URL scheme');
          ctx.viewManager.focusActiveView();
          break;
        }
        if (ctx.isPrivate && isHistoryUrl(resolved.url)) {
          openHistoryTab();
          break;
        }
        const activeTab = getTabItem(ctx.state, ctx.state.activeTabId);

        if (action.mode === 'navigate' && ctx.state.activeTabId && activeTab) {
          const targetTabId = ctx.state.activeTabId;
          const isLoaded = Boolean(ctx.viewManager.getRuntimeFor(targetTabId)?.loaded);
          if (!isLoaded) {
            setWindowState(
              ctx,
              ops.updateTabMetadata(ctx.state, targetTabId, {
                url: resolved.url,
                title: resolved.displayLabel,
              }),
            );
          }
          const targetTab = getTabItem(ctx.state, targetTabId) ?? activeTab;
          ctx.viewManager.navigateTab(targetTabId, resolved.url, targetTab);
          ctx.viewManager.focusActiveView();
          broadcastState(ctx);
        } else {
          const res = ops.createTab(ctx.state, {
            url: resolved.url,
            title: resolved.displayLabel,
            spaceId: ctx.state.activeSpaceId,
            pinned: false,
            activate: true,
          });
          setWindowState(ctx, res.state);
          syncActiveView(ctx);
          ctx.viewManager.focusActiveView();
          broadcastState(ctx);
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

function createBrowserWindowContext(options: {
  isPrivate: boolean;
  initialState: WorkspaceState;
  tabSession: Session;
  uiSession?: Session;
  permissionController: PermissionController;
  certExceptions: CertificateExceptionStore;
  downloadManager?: DownloadManager;
  privateLabel?: string;
  autoMigratedSummary?: ArcMigrationSummary | null;
  cascadeFrom?: BrowserWindow | null;
}): WindowContext {
  const {
    isPrivate,
    initialState,
    tabSession,
    uiSession,
    permissionController,
    certExceptions,
    privateLabel,
  } = options;
  const activeSpaceId = initialState.activeSpaceId;
  const backgroundColor =
    (!isPrivate ? currentSystemTheme?.background : undefined) ??
    initialState.spaces.find((s) => s.id === activeSpaceId)?.theme.surface ??
    FALLBACK_BG;
  const windowIcon = process.platform === 'darwin' ? undefined : resolveAppIconPath();

  let x: number | undefined;
  let y: number | undefined;
  if (options.cascadeFrom && !options.cascadeFrom.isDestroyed()) {
    const [cx, cy] = options.cascadeFrom.getPosition();
    if (cx !== undefined && cy !== undefined) {
      x = cx + 28;
      y = cy + 28;
    }
  }

  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    ...(x !== undefined && y !== undefined ? { x, y } : {}),
    minWidth: 680,
    minHeight: 440,
    backgroundColor,
    ...(windowIcon ? { icon: windowIcon } : {}),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 14 } } : {}),
    ...(process.platform === 'linux' ? { autoHideMenuBar: true } : {}),
    webPreferences: {
      ...(uiSession ? { session: uiSession } : {}),
      preload: path.join(__dirname, '../preload/sidebar-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const sidebarHtmlPath = path.join(__dirname, '../renderer/sidebar/index.html');
  registerTrustedUiView(win.webContents, sidebarHtmlPath, win.id);

  // Build controllers and attach them to ctx
  const commandBar = new CommandBarController(
    win,
    path.join(__dirname, '../preload/commandbar-preload.js'),
    path.join(__dirname, '../renderer/commandbar/index.html'),
    uiSession,
  );
  const findBar = new FindBarController(
    win,
    path.join(__dirname, '../preload/findbar-preload.js'),
    path.join(__dirname, '../renderer/findbar/index.html'),
    uiSession,
  );
  const linkPreview = new LinkPreviewController(
    win,
    path.join(__dirname, '../preload/link-preview-preload.js'),
    path.join(__dirname, '../renderer/link-preview/index.html'),
    uiSession,
  );
  const modalOverlay = new ModalController(
    win,
    path.join(__dirname, '../preload/modal-preload.js'),
    path.join(__dirname, '../renderer/modal/index.html'),
    uiSession,
  );
  const downloadsOverlay = new DownloadsOverlayController(
    win,
    path.join(__dirname, '../preload/downloads-preload.js'),
    path.join(__dirname, '../renderer/downloads/index.html'),
    uiSession,
  );

  const downloadManager =
    options.downloadManager ??
    new DownloadManager(
      () => (win.isDestroyed() ? null : win),
      (downloads) => {
        if (!win.isDestroyed()) {
          win.webContents.send(IPC.DOWNLOADS_UPDATE, downloads);
        }
        downloadsOverlay.sendUpdate(downloads);
      },
      tabSession,
    );
  downloadManager.attach();

  let ctx!: WindowContext;

  const viewManager = new ViewManager(
    win,
    {
      onTabMetadataUpdate: (tabId, patch) => {
        const next = ops.updateTabMetadata(ctx.state, tabId, patch);
        if (next !== ctx.state) {
          setWindowState(ctx, next);
          broadcastState(ctx);
        }
        if (ctx.state.activeTabId === tabId) {
          syncWindowTitle(ctx);
        }
      },
      onRuntimeChange: () => {
        syncWindowTitle(ctx);
        scheduleRuntimeBroadcast(ctx);
      },
      onOpenNewTab: (url, activate) => {
        if (ctx.isPrivate && isHistoryUrl(url)) return;
        const res = ops.createTab(ctx.state, {
          url,
          spaceId: ctx.state.activeSpaceId,
          pinned: false,
          activate,
        });
        setWindowState(ctx, res.state);
        if (activate) {
          syncActiveView(ctx);
          ctx.viewManager.focusActiveView();
        }
        broadcastState(ctx);
      },
      onOpenExternalUrl: (sourceUrl, externalUrl) => {
        void ctx.permissionController.openExternalUrl(sourceUrl, externalUrl);
      },
      onRequestPopupPermission: async (sourceUrl) => {
        return ctx.permissionController.requestOriginPermission(sourceUrl, 'popups');
      },
      onShortcut: (event) => {
        handleShortcut(ctx, event);
      },
      onFindResult: (tabId, result) => {
        if (ctx.state.activeTabId === tabId && ctx.findBar.isOpen()) {
          ctx.findBar.sendResult(result);
        }
      },
      onTargetUrlChange: (tabId, url) => {
        if (
          ctx.state.activeTabId !== tabId ||
          ctx.commandBar.isOpen() ||
          ctx.modalOverlay.isOpen() ||
          ctx.downloadsOverlay.isOpen()
        ) {
          ctx.linkPreview.hide();
          return;
        }
        ctx.linkPreview.update(url, ctx.viewManager.getViewportBounds());
      },
      onLoadFailed: (tabId, details) => {
        if (ctx.state.activeTabId !== tabId) return;
        const message = formatLoadFailureToast({
          ...details,
          platform: process.platform,
        });
        if (message) {
          showToast(ctx, message);
        }
      },
      ...(!isPrivate
        ? {
            onHistoryVisit: (tabId, visit) => {
              if (!historyStore) return;
              const visitId = historyStore.recordVisit(visit);
              if (visitId !== null) {
                ctx.lastVisitByTabId.set(tabId, { visitId, url: visit.url.trim() });
                ctx.viewManager.notifyHistoryViewsChanged();
              }
            },
            onHistoryMetadata: (tabId, patch) => {
              if (!historyStore) return;
              const tracked = ctx.lastVisitByTabId.get(tabId);
              if (!tracked || tracked.url !== patch.url.trim()) return;
              if (historyStore.updateVisitMetadata(tracked.visitId, patch)) {
                ctx.viewManager.notifyHistoryViewsChanged();
              }
            },
          }
        : {}),
    },
    {
      tabPreloadPath: path.join(__dirname, '../preload/tab-preload.js'),
      tabSession,
      ...(!isPrivate
        ? {
            historyPage: {
              preloadPath: path.join(__dirname, '../preload/history-preload.js'),
              htmlPath: path.join(__dirname, '../renderer/history/index.html'),
              getOpenPayload: getHistoryOpenPayload,
            },
          }
        : {}),
    },
  );

  ctx = {
    id: win.id,
    win,
    isPrivate,
    ...(privateLabel ? { privateLabel } : {}),
    privateSessionNumber: 1,
    tabSession,
    ...(uiSession ? { uiSession } : {}),
    state: initialState,
    viewManager,
    commandBar,
    findBar,
    linkPreview,
    modalOverlay,
    downloadsOverlay,
    downloadManager,
    permissionController,
    certExceptions,
    closedTabs: [],
    tabHistory: new TabActivationHistory(),
    lastVisitByTabId: new Map(),
    pendingModalResolve: null,
    activeModalKind: null,
    pendingWebAuthn: null,
    lastFindQuery: '',
    findTabId: null,
    toastSeq: 0,
    lastWindowBg: backgroundColor,
    runtimeBroadcastTimer: null,
    warmOverlaysTimer: null,
  };

  windows.set(ctx.id, ctx);
  if (!isPrivate) {
    normalWindowCtx = ctx;
  }
  lastFocusedWindowId = ctx.id;

  viewManager.setLayout(getLayout(initialState));
  syncWindowTitle(ctx);

  win.on('focus', () => {
    lastFocusedWindowId = ctx.id;
    syncApplicationMenu();
  });

  win.on('resize', () => {
    ctx.viewManager.setLayout(getLayout(ctx.state));
    ctx.commandBar.updateBounds();
    ctx.modalOverlay.updateBounds();
    ctx.downloadsOverlay.updateBounds();
    const bounds = ctx.viewManager.getViewportBounds();
    ctx.findBar.updateBounds(bounds);
    ctx.linkPreview.updateBounds(bounds);
  });

  win.on('blur', () => {
    ctx.linkPreview.hide();
  });

  win.on('swipe', (_event, direction) => {
    if (!ctx.state.activeTabId) return;
    if (direction === 'right') {
      ctx.viewManager.goBack(ctx.state.activeTabId);
    } else if (direction === 'left') {
      ctx.viewManager.goForward(ctx.state.activeTabId);
    }
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      if (ctx.commandBar.isOpen()) {
        event.preventDefault();
        ctx.commandBar.close();
        ctx.viewManager.focusActiveView();
        return;
      }
      if (ctx.findBar.isOpen()) {
        event.preventDefault();
        closeFindBar(ctx, true);
        return;
      }
    }

    const shortcut = mapSidebarInputToShortcut(input);
    if (shortcut) {
      event.preventDefault();
      handleShortcut(ctx, shortcut);
    }
  });

  win.webContents.once('did-finish-load', () => {
    if (win.isDestroyed()) return;
    if (!isPrivate && pendingStorageMigration) {
      pendingStorageMigration = null;
      const updated = { ...ctx.state, arcSessionMigratedAt: Date.now() };
      setWindowState(ctx, updated);
      store?.saveSync(updated);
      broadcastState(ctx, false);
      showToast(ctx, 'Migrated Arc logins & site storage');
    } else {
      sendSnapshot(ctx);
    }
    const activeTab = getTabItem(ctx.state, ctx.state.activeTabId);
    if (activeTab) {
      ctx.viewManager.activateTab(activeTab);
    }
    if (!isPrivate && options.autoMigratedSummary) {
      showToast(
        ctx,
        `Migrated ${options.autoMigratedSummary.spacesImported} spaces & ${options.autoMigratedSummary.totalTabsImported} tabs from Arc`,
      );
    }
    if (!isPrivate) {
      setTimeout(() => {
        void promptArcMigration({ automatic: true });
      }, 400);
    }
    if (ctx.warmOverlaysTimer !== null) {
      clearTimeout(ctx.warmOverlaysTimer);
    }
    ctx.warmOverlaysTimer = setTimeout(() => {
      ctx.warmOverlaysTimer = null;
      if (win.isDestroyed()) return;
      ctx.commandBar.warm();
      ctx.findBar.warm();
    }, 1500);
  });

  win.on('closed', () => {
    if (ctx.warmOverlaysTimer !== null) {
      clearTimeout(ctx.warmOverlaysTimer);
      ctx.warmOverlaysTimer = null;
    }
    if (ctx.runtimeBroadcastTimer !== null) {
      clearTimeout(ctx.runtimeBroadcastTimer);
      ctx.runtimeBroadcastTimer = null;
    }
    if (ctx.pendingModalResolve) {
      ctx.pendingModalResolve(null);
      ctx.pendingModalResolve = null;
    }
    clearPendingWebAuthn(ctx, { sendCancel: false, dismissModal: false });
    ctx.commandBar.destroy();
    ctx.findBar.destroy();
    ctx.linkPreview.destroy();
    ctx.modalOverlay.destroy();
    ctx.downloadsOverlay.destroy();
    ctx.viewManager.destroyAll();

    if (ctx.isPrivate) {
      ctx.downloadManager.detach();
      void wipeEphemeralSession(ctx.tabSession);
      if (ctx.uiSession) {
        void wipeEphemeralSession(ctx.uiSession);
      }
    }

    windows.delete(ctx.id);
    if (normalWindowCtx === ctx) {
      normalWindowCtx = null;
    }
    if (lastFocusedWindowId === ctx.id) {
      lastFocusedWindowId = normalWindowCtx?.id ?? null;
    }
    syncApplicationMenu();
  });

  void win.loadFile(sidebarHtmlPath);
  return ctx;
}

function ensureNormalWindow(autoMigratedSummary: ArcMigrationSummary | null = null): WindowContext | null {
  if (normalWindowCtx && !normalWindowCtx.win.isDestroyed()) {
    return normalWindowCtx;
  }
  if (!normalState) return null;

  if (!defaultPermissionController) {
    defaultPermissionController = installSessionPermissionHandlers(
      session.defaultSession,
      () => (normalWindowCtx && !normalWindowCtx.win.isDestroyed() ? normalWindowCtx.win : null),
      undefined,
      () => {
        if (normalWindowCtx && !normalWindowCtx.win.isDestroyed()) {
          sendSnapshot(normalWindowCtx);
        }
      },
    );
  }

  if (!defaultDownloadManager) {
    defaultDownloadManager = new DownloadManager(
      () => (normalWindowCtx && !normalWindowCtx.win.isDestroyed() ? normalWindowCtx.win : null),
      (downloads) => {
        if (normalWindowCtx && !normalWindowCtx.win.isDestroyed()) {
          normalWindowCtx.win.webContents.send(IPC.DOWNLOADS_UPDATE, downloads);
          normalWindowCtx.downloadsOverlay.sendUpdate(downloads);
        }
      },
      session.defaultSession,
    );
    defaultDownloadManager.attach();
  }

  if (!defaultCertExceptions) {
    defaultCertExceptions = new CertificateExceptionStore();
  }

  installSessionWebAuthnHandlers(session.defaultSession);

  return createBrowserWindowContext({
    isPrivate: false,
    initialState: normalState,
    tabSession: session.defaultSession,
    permissionController: defaultPermissionController,
    certExceptions: defaultCertExceptions,
    downloadManager: defaultDownloadManager,
    autoMigratedSummary,
  });
}

function createPrivateWindow(): WindowContext {
  privateWindowSeq += 1;
  const windowNum = privateWindowSeq;
  const label = `Private #${windowNum}`;
  const partition = createPrivatePartitionName();
  const privateSession = session.fromPartition(partition);
  const privateUiSession = createLockedPrivateUiSession();
  const initialState = createPrivateWorkspaceState(windowNum, {
    searchEngineUrl: normalState?.searchEngineUrl,
    sidebarWidth: normalState?.sidebar.width,
  });

  let createdWin: BrowserWindow | null = null;
  let createdCtx: WindowContext | null = null;
  const permController = installSessionPermissionHandlers(
    privateSession,
    () => createdWin,
    undefined,
    () => {
      if (createdCtx && !createdCtx.win.isDestroyed()) {
        sendSnapshot(createdCtx);
      }
    },
  );
  installSessionWebAuthnHandlers(privateSession);
  const focusedWin = BrowserWindow.getFocusedWindow() ?? normalWindowCtx?.win ?? null;

  const ctx = createBrowserWindowContext({
    isPrivate: true,
    initialState,
    tabSession: privateSession,
    uiSession: privateUiSession,
    permissionController: permController,
    certExceptions: new CertificateExceptionStore(),
    privateLabel: label,
    cascadeFrom: focusedWin,
  });
  createdWin = ctx.win;
  createdCtx = ctx;
  syncApplicationMenu();
  return ctx;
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
        for (const url of externalUrls) {
          openExternalUrlInTab(url);
        }
        return;
      }
      const ctx = ensureNormalWindow();
      if (!ctx) return;
      if (ctx.win.isMinimized()) {
        ctx.win.restore();
      }
      ctx.win.show();
      ctx.win.focus();
    });
  }

  app.on('open-url', (event, url) => {
    event.preventDefault();
    openExternalUrlInTab(url);
  });

  app.on(
    'certificate-error',
    (event, senderContents, url, error, certificate, callback, isMainFrame) => {
      event.preventDefault();

      let settled = false;
      const finish = (isTrusted: boolean): void => {
        if (settled) return;
        settled = true;
        callback(isTrusted);
      };

      const ownerCtx = senderContents
        ? findWindowContextByTabWebContents(senderContents.id)
        : null;

      if (!ownerCtx || ownerCtx.win.isDestroyed()) {
        finish(false);
        return;
      }

      if (ownerCtx.certExceptions.isAllowed(url, certificate.fingerprint)) {
        finish(true);
        return;
      }

      // Only prompt for main-frame navigations in the active tab so background tabs
      // and third-party subresources/iframes cannot spoof or hijack modal prompts.
      if (
        !isMainFrame ||
        !senderContents ||
        !ownerCtx.viewManager.isActiveTabWebContents(senderContents.id)
      ) {
        finish(false);
        return;
      }

      const promptInfo = formatCertificateErrorPrompt({
        url,
        error,
        certificate,
      });

      certPromptQueue = certPromptQueue
        .catch(() => {})
        .then(async () => {
          if (
            settled ||
            senderContents.isDestroyed() ||
            ownerCtx.win.isDestroyed() ||
            !ownerCtx.viewManager.isActiveTabWebContents(senderContents.id)
          ) {
            finish(false);
            return;
          }

          if (ownerCtx.certExceptions.isAllowed(url, certificate.fingerprint)) {
            finish(true);
            return;
          }

          const onDestroyed = () => {
            if (
              ownerCtx.activeModalKind === 'certificate-error' &&
              ownerCtx.modalOverlay.isOpen()
            ) {
              dismissActiveModal(ownerCtx);
            }
            finish(false);
          };
          senderContents.once('destroyed', onDestroyed);

          try {
            const result = await openOverlayModal(ownerCtx, {
              kind: 'certificate-error',
              ...promptInfo,
            });
            if (
              result &&
              result.kind === 'certificate-error' &&
              result.action === 'proceed' &&
              !ownerCtx.win.isDestroyed()
            ) {
              const saved = ownerCtx.certExceptions.allow(url, {
                fingerprint: certificate.fingerprint,
                errorCode: promptInfo.errorCode,
                subject: promptInfo.subject,
                issuer: promptInfo.issuer,
              });
              if (saved) {
                sendSnapshot(ownerCtx);
                finish(true);
              } else {
                finish(false);
              }
            } else {
              finish(false);
            }
          } finally {
            if (!senderContents.isDestroyed()) {
              senderContents.removeListener('destroyed', onDestroyed);
            }
            if (!ownerCtx.win.isDestroyed()) {
              ownerCtx.viewManager.focusActiveView();
            }
          }
        });
    },
  );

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

    const ownerCtx =
      (senderContents ? findWindowContextByTabWebContents(senderContents.id) : null) ??
      (authInfo.isProxy ? getFocusedWindowContext() : null);

    if (!ownerCtx || ownerCtx.win.isDestroyed()) {
      finish();
      return;
    }

    const isActiveTabSender = Boolean(
      senderContents && ownerCtx.viewManager.isActiveTabWebContents(senderContents.id),
    );

    if (!authInfo.isProxy && !isActiveTabSender) {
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
          ownerCtx.win.isDestroyed()
        ) {
          finish();
          return;
        }
        if (
          !authInfo.isProxy &&
          (!senderContents || !ownerCtx.viewManager.isActiveTabWebContents(senderContents.id))
        ) {
          finish();
          return;
        }

        const onDestroyed = () => {
          dismissActiveModal(ownerCtx);
          finish();
        };
        senderContents?.once('destroyed', onDestroyed);

        try {
          const result = await openOverlayModal(ownerCtx, {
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
    if (windows.size === 0) {
      ensureNormalWindow();
      return;
    }
    const target = getFocusedWindowContext() ?? ensureNormalWindow();
    if (!target) return;
    if (target.win.isMinimized()) {
      target.win.restore();
    }
    target.win.show();
    target.win.focus();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    omarchyThemeWatcher?.dispose();
    omarchyThemeWatcher = null;
    if (store && normalState) {
      store.saveSync(normalState);
    }
    for (const ctx of Array.from(windows.values())) {
      clearPendingWebAuthn(ctx, { sendCancel: false, dismissModal: false });
      ctx.commandBar.destroy();
      ctx.findBar.destroy();
      ctx.linkPreview.destroy();
      ctx.modalOverlay.destroy();
      ctx.downloadsOverlay.destroy();
      ctx.viewManager.destroyAll();
      if (ctx.isPrivate) {
        ctx.downloadManager.detach();
      }
    }
    windows.clear();
    normalWindowCtx = null;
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
        if (normalWindowCtx && !normalWindowCtx.win.isDestroyed()) {
          sendSnapshot(normalWindowCtx);
        }
      });
      currentSystemTheme = omarchyThemeWatcher.start();
      applySystemNativeTheme(currentSystemTheme);
    }

    store = new WorkspaceStore();
    const loaded = store.load();
    normalState = loaded.state;

    historyStore = new HistoryStore(path.join(app.getPath('userData'), 'history.sqlite'));

    registerIpcHandlers();

    menuActions = {
      openCommandBar: (mode) => openCommandBar(getFocusedWindowContext(), mode),
      openNewPrivateWindow: () => {
        createPrivateWindow();
      },
      openFindBar: () => {
        const ctx = getFocusedWindowContext();
        if (ctx) openFindBar(ctx);
      },
      findStep: (forward) => {
        const ctx = getFocusedWindowContext();
        if (ctx) findStep(ctx, forward);
      },
      toggleDownloads: () => {
        const ctx = getFocusedWindowContext();
        if (ctx) ctx.downloadsOverlay.toggle(ctx.downloadManager.getDownloads());
      },
      openHistory: () => {
        openHistoryTab();
      },
      toggleWebAuthnEnabled: (enabled) => {
        setGlobalWebAuthnEnabled(enabled, getFocusedWindowContext());
      },
      closeCurrentTab: (forceDelete) => {
        const ctx = getFocusedWindowContext();
        if (ctx) closeCurrentTab(ctx, forceDelete ?? false);
      },
      reopenClosedTab: () => {
        const ctx = getFocusedWindowContext();
        if (ctx) reopenClosedTab(ctx);
      },
      undoOrReopenClosedTab: () => {
        const ctx = getFocusedWindowContext();
        if (ctx) undoOrReopenClosedTab(ctx);
      },
      reloadCurrentTab: (ignoreCache) => {
        const ctx = getFocusedWindowContext();
        if (ctx) reloadCurrentTab(ctx, ignoreCache ?? false);
      },
      goBack: () => {
        const ctx = getFocusedWindowContext();
        if (ctx) goBackCurrentTab(ctx);
      },
      goForward: () => {
        const ctx = getFocusedWindowContext();
        if (ctx) goForwardCurrentTab(ctx);
      },
      toggleSidebar: () => {
        const ctx = getFocusedWindowContext();
        if (ctx) toggleSidebar(ctx);
      },
      copyCurrentUrl: () => {
        const ctx = getFocusedWindowContext();
        if (ctx) copyUrl(ctx);
      },
      activateFavoriteByIndex: (index) => {
        const ctx = getFocusedWindowContext();
        if (ctx) activateFavoriteByIndex(ctx, index);
      },
      switchSpaceByIndex: (index) => {
        const ctx = getFocusedWindowContext();
        if (ctx) switchSpaceByIndex(ctx, index);
      },
      switchSpaceDelta: (delta) => {
        const ctx = getFocusedWindowContext();
        if (ctx) switchSpaceDelta(ctx, delta);
      },
      openDevTools: () => {
        const ctx = getFocusedWindowContext();
        if (ctx) openActiveTabDevTools(ctx);
      },
      openSidebarDevTools: () => {
        const ctx = getFocusedWindowContext();
        if (ctx && !ctx.win.isDestroyed()) {
          ctx.win.webContents.openDevTools({ mode: 'detach' });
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

    ensureNormalWindow(loaded.autoMigratedSummary);
    while (pendingExternalUrls.length > 0) {
      const nextUrl = pendingExternalUrls.shift();
      if (nextUrl) openExternalUrlInTab(nextUrl);
    }

    initAutoUpdater(
      () => (normalWindowCtx && !normalWindowCtx.win.isDestroyed() ? normalWindowCtx.win : null),
      (msg) => showToast(normalWindowCtx ?? getFocusedWindowContext(), msg),
    );
  });
}

bootstrap();
