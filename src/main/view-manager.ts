import {
  BrowserWindow,
  Menu,
  WebContentsView,
  clipboard,
  session,
  type MenuItemConstructorOptions,
  type Rectangle,
  type Session,
  type WebContents,
} from 'electron';
import { HISTORY_URL, isHistoryUrl } from '../shared/history';
import {
  evaluatePopupRequest,
  normalizePermissionOrigin,
  tryConsumePopupRateLimit,
  validateExternalProtocolUrl,
  type FrameActivationState,
} from '../shared/permissions';
import {
  MAX_ISOLATED_FAVICON_BYTES,
  isAllowedFaviconFetchUrl,
  isSafeInlineFaviconDataUri,
  normalizeFaviconMimeType,
  readBoundedStream,
} from '../shared/private-session';
import { matchShortcut, type ShortcutEvent } from '../shared/shortcuts';
import {
  DEFAULT_IDLE_SLEEP_MS,
  DEFAULT_MAX_LIVE_VIEWS,
  IDLE_SWEEP_INTERVAL_MS,
  pickEvictionCandidates,
} from '../shared/tab-eviction';
import { isAllowedTabUrl } from '../shared/url-utils';
import {
  IPC,
  type FindResultPayload,
  type HistoryOpenPayload,
  type TabItem,
  type TabRuntimeState,
} from '../shared/types';
import { registerTrustedUiView } from './ipc-auth';

export type { ShortcutEvent };

export interface ViewLayout {
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  frameInset: number;
}

export interface ViewManagerCallbacks {
  onTabMetadataUpdate: (
    tabId: string,
    patch: { title?: string; url?: string; favicon?: string },
  ) => void;
  onRuntimeChange: () => void;
  onOpenNewTab: (url: string, activate: boolean) => void;
  onOpenExternalUrl?: (sourceUrl: string, externalUrl: string) => void;
  onRequestPopupPermission?: (sourceUrl: string) => Promise<boolean>;
  onShortcut: (event: ShortcutEvent) => void;
  onFindResult?: (tabId: string, result: FindResultPayload) => void;
  onTargetUrlChange?: (tabId: string, url: string) => void;
  onLoadFailed?: (
    tabId: string,
    details: { errorCode: number; errorDescription: string; url: string },
  ) => void;
  onHistoryVisit?: (tabId: string, visit: { url: string; title?: string; favicon?: string }) => void;
  onHistoryMetadata?: (
    tabId: string,
    patch: { url: string; title?: string; favicon?: string },
  ) => void;
}

export interface HistoryPageConfig {
  preloadPath: string;
  htmlPath: string;
  getOpenPayload: () => HistoryOpenPayload;
}

const VIEW_BORDER_RADIUS = 10;
const VIEW_BACKGROUND_COLOR = '#ffffff';
const HISTORY_BACKGROUND_COLOR = '#13151a';
const FAVICON_FETCH_TIMEOUT_MS = 5000;
const FAVICON_MAX_REDIRECTS = 2;
const FAVICON_MIN_INTERVAL_MS = 1000;

const ALLOWED_SUBFRAME_PROTOCOLS: Record<string, true> = {
  'http:': true,
  'https:': true,
  'blob:': true,
};

function isAllowedSubframeUrl(rawUrl: string): boolean {
  if (!rawUrl || /[\u0000-\u001f\u007f]/.test(rawUrl)) return false;
  const trimmed = rawUrl.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'about:blank' || lower === 'about:srcdoc') return true;
  try {
    const parsed = new URL(trimmed);
    return Boolean(ALLOWED_SUBFRAME_PROTOCOLS[parsed.protocol]);
  } catch {
    return false;
  }
}

async function fetchIsolatedFaviconDataUri(
  ses: Session,
  rawUrl: string,
  tabUrl: string,
  controller: AbortController,
): Promise<string | null> {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase().startsWith('data:')) {
    return isSafeInlineFaviconDataUri(trimmed) ? trimmed : null;
  }
  if (!isAllowedFaviconFetchUrl(trimmed, tabUrl)) return null;

  const timeout = setTimeout(() => controller.abort(), FAVICON_FETCH_TIMEOUT_MS);

  try {
    let currentUrl = trimmed;
    let res: Awaited<ReturnType<Session['fetch']>> | null = null;

    for (let hop = 0; hop <= FAVICON_MAX_REDIRECTS; hop += 1) {
      res = await ses.fetch(currentUrl, {
        credentials: 'omit',
        redirect: 'manual',
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        try {
          await res.body?.cancel();
        } catch {
          // Ignore cancel errors
        }
        if (!location || hop === FAVICON_MAX_REDIRECTS) {
          controller.abort();
          return null;
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).href;
        } catch {
          controller.abort();
          return null;
        }
        if (!isAllowedFaviconFetchUrl(nextUrl, tabUrl)) {
          controller.abort();
          return null;
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }

    if (!res || !res.ok) {
      controller.abort();
      return null;
    }

    let mime = normalizeFaviconMimeType(res.headers.get('content-type'));
    if (!mime) {
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (
        (contentType === '' || contentType.startsWith('application/octet-stream')) &&
        /\.ico(?:$|[?#])/i.test(currentUrl)
      ) {
        mime = 'image/x-icon';
      } else {
        controller.abort();
        return null;
      }
    }

    const declaredLength = Number(res.headers.get('content-length') ?? '0');
    if (Number.isFinite(declaredLength) && declaredLength > MAX_ISOLATED_FAVICON_BYTES) {
      controller.abort();
      return null;
    }

    const bytes = await readBoundedStream(res.body, MAX_ISOLATED_FAVICON_BYTES, () => {
      controller.abort();
    });
    if (!bytes) return null;

    return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export class ViewManager {
  private readonly win: BrowserWindow;
  private readonly callbacks: ViewManagerCallbacks;
  private readonly views = new Map<string, WebContentsView>();
  private readonly viewKind = new Map<string, 'web' | 'history'>();
  private readonly runtime = new Map<string, TabRuntimeState>();
  private readonly lastActiveAt = new Map<string, number>();
  private readonly faviconFetchSeq = new Map<string, number>();
  private readonly faviconAbortControllers = new Map<string, AbortController>();
  private readonly lastFaviconFetch = new Map<string, { url: string; at: number }>();
  private lruOrder: string[] = [];
  private activeTabId: string | null = null;
  private mountedView: WebContentsView | null = null;
  private layout: ViewLayout = { sidebarWidth: 244, sidebarCollapsed: false, frameInset: 8 };
  private readonly maxLiveViews: number;
  private readonly idleSleepMs: number;
  private readonly tabPreloadPath?: string;
  private readonly historyPage?: HistoryPageConfig;
  private tabSession: Session;
  private sessionGeneration = 0;
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    win: BrowserWindow,
    callbacks: ViewManagerCallbacks,
    options?: {
      maxLiveViews?: number;
      idleSleepMs?: number;
      tabPreloadPath?: string;
      historyPage?: HistoryPageConfig;
      tabSession?: Session;
    }
  ) {
    this.win = win;
    this.callbacks = callbacks;
    this.maxLiveViews = Math.max(1, options?.maxLiveViews ?? DEFAULT_MAX_LIVE_VIEWS);
    this.idleSleepMs = options?.idleSleepMs ?? DEFAULT_IDLE_SLEEP_MS;
    this.tabPreloadPath = options?.tabPreloadPath;
    this.historyPage = options?.historyPage;
    this.tabSession = options?.tabSession ?? session.defaultSession;
    if (this.idleSleepMs > 0) {
      this.idleSweepTimer = setInterval(() => {
        this.sweepIdleTabs();
      }, IDLE_SWEEP_INTERVAL_MS);
      this.idleSweepTimer.unref();
    }
  }

  setLayout(layout: ViewLayout): void {
    this.layout = { ...layout };
    if (this.mountedView && !this.win.isDestroyed() && !this.mountedView.webContents.isDestroyed()) {
      this.mountedView.setBounds(this.computeBounds());
    }
  }

  activateTab(tab: TabItem): void {
    if (this.win.isDestroyed()) return;

    if (this.activeTabId && this.activeTabId !== tab.id) {
      this.lastActiveAt.set(this.activeTabId, Date.now());
    }

    const view = this.getOrCreateView(tab);
    this.touchLru(tab.id);
    this.evictIfNeeded(tab.id);

    if (this.mountedView && this.mountedView !== view) {
      this.win.contentView.removeChildView(this.mountedView);
    }

    view.setBounds(this.computeBounds());

    if (this.mountedView !== view) {
      this.win.contentView.addChildView(view);
    }

    this.mountedView = view;
    this.activeTabId = tab.id;
    this.callbacks.onRuntimeChange();
  }

  deactivateCurrentView(): void {
    if (this.activeTabId) {
      this.lastActiveAt.set(this.activeTabId, Date.now());
    }
    if (this.mountedView && !this.win.isDestroyed()) {
      this.win.contentView.removeChildView(this.mountedView);
    }
    this.mountedView = null;
    this.activeTabId = null;
    this.callbacks.onRuntimeChange();
  }

  setSession(nextSession: Session): void {
    this.sessionGeneration += 1;
    const tabIds = Array.from(this.views.keys());
    for (const tabId of tabIds) {
      this.disposeTab(tabId);
    }
    this.tabSession = nextSession;
    this.callbacks.onRuntimeChange();
  }

  getSession(): Session {
    return this.tabSession;
  }

  ownsWebContents(webContentsId: number): boolean {
    for (const view of this.views.values()) {
      if (!view.webContents.isDestroyed() && view.webContents.id === webContentsId) {
        return true;
      }
    }
    return false;
  }

  navigateTab(tabId: string, url: string, fallbackTab?: TabItem): void {
    if (!isAllowedTabUrl(url)) return;
    if (isHistoryUrl(url) && !this.historyPage) return;
    const desiredKind: 'web' | 'history' =
      isHistoryUrl(url) && this.historyPage ? 'history' : 'web';
    const existing = this.views.get(tabId);
    const existingKind = this.viewKind.get(tabId);

    if (existing && !existing.webContents.isDestroyed() && existingKind === desiredKind) {
      if (desiredKind === 'history' && this.historyPage) {
        this.touchLru(tabId);
        existing.webContents.send(IPC.HISTORY_OPEN, this.historyPage.getOpenPayload());
        this.callbacks.onRuntimeChange();
        return;
      }
      const state = this.runtime.get(tabId);
      if (state) {
        // Keep currentUrl at the committed URL until did-navigate commits
        state.loading = true;
      }
      this.touchLru(tabId);
      void existing.webContents.loadURL(url).catch(() => {
        if (!existing.webContents.isDestroyed()) {
          const current = this.runtime.get(tabId);
          if (current) {
            current.loading = false;
            const committed = existing.webContents.getURL();
            if (committed) current.currentUrl = committed;
            this.callbacks.onRuntimeChange();
          }
        }
      });
      this.callbacks.onRuntimeChange();
      return;
    }

    const wasActive = this.activeTabId === tabId;
    if (existing) {
      this.disposeTab(tabId);
    }

    const normalizedUrl = desiredKind === 'history' ? HISTORY_URL : url;
    const baseTab: TabItem | undefined = fallbackTab
      ? {
          ...fallbackTab,
          url: normalizedUrl,
          ...(desiredKind === 'history' ? { title: 'History' } : {}),
        }
      : {
          id: tabId,
          type: 'tab',
          title: desiredKind === 'history' ? 'History' : '',
          url: normalizedUrl,
          createdAt: Date.now(),
        };

    if (desiredKind === 'history') {
      this.callbacks.onTabMetadataUpdate(tabId, { url: HISTORY_URL, title: 'History' });
    } else if (existingKind === 'history') {
      this.callbacks.onTabMetadataUpdate(tabId, { url: normalizedUrl });
    }

    if (wasActive) {
      this.activateTab(baseTab);
    } else {
      this.getOrCreateView(baseTab);
      this.touchLru(tabId);
      this.evictIfNeeded(tabId);
      this.callbacks.onRuntimeChange();
    }
  }

  unloadTab(tabId: string): void {
    if (this.disposeTab(tabId)) {
      this.callbacks.onRuntimeChange();
    }
  }

  unloadTabs(tabIds: string[]): void {
    let changed = false;
    for (const tabId of tabIds) {
      if (this.disposeTab(tabId)) {
        changed = true;
      }
    }
    if (changed) {
      this.callbacks.onRuntimeChange();
    }
  }

  goBack(tabId: string): void {
    const wc = this.getLiveWebContents(tabId);
    if (wc && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    }
  }

  goForward(tabId: string): void {
    const wc = this.getLiveWebContents(tabId);
    if (wc && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    }
  }

  /**
   * Navigates history only when `sender` is the currently active tab's WebContents.
   * Prevents background tabs from navigating an unrelated foreground tab.
   */
  isTabLoaded(tabId: string): boolean {
    return this.views.has(tabId);
  }

  isActiveTabWebContents(webContentsId: number): boolean {
    if (!this.activeTabId) return false;
    const activeWc = this.getLiveWebContents(this.activeTabId);
    return Boolean(activeWc && activeWc.id === webContentsId);
  }

  navigateHistoryForActiveSender(sender: WebContents, direction: 'back' | 'forward'): boolean {
    if (!this.activeTabId) return false;
    const activeWc = this.getLiveWebContents(this.activeTabId);
    if (!activeWc || activeWc.id !== sender.id) return false;
    if (direction === 'back' && activeWc.navigationHistory.canGoBack()) {
      activeWc.navigationHistory.goBack();
      return true;
    }
    if (direction === 'forward' && activeWc.navigationHistory.canGoForward()) {
      activeWc.navigationHistory.goForward();
      return true;
    }
    return false;
  }

  reload(tabId: string, ignoreCache = false): void {
    const wc = this.getLiveWebContents(tabId);
    if (!wc) return;
    if (this.viewKind.get(tabId) === 'history') {
      wc.send(IPC.HISTORY_CHANGED);
      return;
    }
    if (ignoreCache) {
      wc.reloadIgnoringCache();
    } else {
      wc.reload();
    }
  }

  notifyHistoryViewsChanged(): void {
    for (const [tabId, kind] of this.viewKind) {
      if (kind !== 'history') continue;
      const wc = this.getLiveWebContents(tabId);
      if (wc) {
        wc.send(IPC.HISTORY_CHANGED);
      }
    }
  }

  broadcastWebAuthnConfig(enabled: boolean): void {
    for (const [tabId, kind] of this.viewKind) {
      if (kind !== 'web') continue;
      const wc = this.getLiveWebContents(tabId);
      if (wc) {
        wc.send(IPC.TAB_WEBAUTHN_CONFIG, { enabled });
      }
    }
  }

  focusHistoryView(tabId: string): void {
    if (this.viewKind.get(tabId) !== 'history' || !this.historyPage) return;
    const wc = this.getLiveWebContents(tabId);
    if (wc) {
      wc.send(IPC.HISTORY_OPEN, this.historyPage.getOpenPayload());
      wc.focus();
    }
  }

  openDevTools(tabId: string): void {
    const wc = this.getLiveWebContents(tabId);
    if (!wc) return;
    if (wc.isDevToolsOpened()) {
      wc.devToolsWebContents?.focus();
    } else {
      wc.openDevTools({ mode: 'detach' });
    }
  }

  focusActiveView(): void {
    if (this.mountedView && !this.mountedView.webContents.isDestroyed()) {
      this.mountedView.webContents.focus();
    }
  }

  getActiveTabId(): string | null {
    return this.activeTabId;
  }

  getViewportBounds(): Rectangle {
    return this.computeBounds();
  }

  findInPage(tabId: string, text: string, options?: { forward?: boolean; findNext?: boolean }): void {
    if (!text) {
      this.stopFindInPage(tabId);
      return;
    }
    const wc = this.getLiveWebContents(tabId);
    if (!wc) return;
    wc.findInPage(text, {
      forward: options?.forward ?? true,
      findNext: options?.findNext ?? false,
    });
  }

  stopFindInPage(tabId: string): void {
    const wc = this.getLiveWebContents(tabId);
    if (!wc) return;
    wc.stopFindInPage('clearSelection');
  }

  getRuntimeMap(): Record<string, TabRuntimeState> {
    const result: Record<string, TabRuntimeState> = {};
    for (const [id, state] of this.runtime) {
      result[id] = { ...state };
    }
    return result;
  }

  getRuntimeFor(tabId: string): TabRuntimeState | undefined {
    const state = this.runtime.get(tabId);
    return state ? { ...state } : undefined;
  }

  destroyAll(): void {
    this.sessionGeneration += 1;
    if (this.idleSweepTimer) {
      clearInterval(this.idleSweepTimer);
      this.idleSweepTimer = null;
    }

    if (this.mountedView && !this.win.isDestroyed()) {
      this.win.contentView.removeChildView(this.mountedView);
    }

    for (const view of this.views.values()) {
      if (!view.webContents.isDestroyed()) {
        view.webContents.close();
      }
    }

    for (const ctrl of this.faviconAbortControllers.values()) {
      ctrl.abort();
    }
    this.faviconAbortControllers.clear();
    this.lastFaviconFetch.clear();
    this.views.clear();
    this.viewKind.clear();
    this.runtime.clear();
    this.lastActiveAt.clear();
    this.faviconFetchSeq.clear();
    this.lruOrder = [];
    this.mountedView = null;
    this.activeTabId = null;
  }

  private computeBounds(): Rectangle {
    if (this.win.isDestroyed()) {
      return { x: 0, y: 0, width: 100, height: 100 };
    }
    const [rawW, rawH] = this.win.getContentSize();
    const w = rawW ?? 0;
    const h = rawH ?? 0;
    const inset = this.layout.frameInset;
    const left = this.layout.sidebarCollapsed ? inset : this.layout.sidebarWidth;
    const x = Math.round(left);
    const y = Math.round(inset);
    const width = Math.max(100, Math.round(w - left - inset));
    const height = Math.max(100, Math.round(h - inset * 2));
    return { x, y, width, height };
  }

  private getOrCreateView(tab: TabItem): WebContentsView {
    const desiredKind: 'web' | 'history' =
      isHistoryUrl(tab.url) && this.historyPage ? 'history' : 'web';
    const existing = this.views.get(tab.id);
    if (existing) {
      if (!existing.webContents.isDestroyed() && this.viewKind.get(tab.id) === desiredKind) {
        return existing;
      }
      this.disposeTab(tab.id);
    }

    if (desiredKind === 'history' && this.historyPage) {
      const historyPage = this.historyPage;
      const view = new WebContentsView({
        webPreferences: {
          preload: historyPage.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      view.setBorderRadius(VIEW_BORDER_RADIUS);
      view.setBackgroundColor(HISTORY_BACKGROUND_COLOR);
      registerTrustedUiView(view.webContents, historyPage.htmlPath, this.win.id);

      const state: TabRuntimeState = {
        tabId: tab.id,
        loaded: true,
        loading: false,
        currentUrl: HISTORY_URL,
        currentTitle: 'History',
        canGoBack: false,
        canGoForward: false,
        audible: false,
      };

      this.views.set(tab.id, view);
      this.viewKind.set(tab.id, 'history');
      this.runtime.set(tab.id, state);
      this.wireHistoryWebContents(view);

      void view.webContents.loadFile(historyPage.htmlPath).catch(() => {});
      return view;
    }

    const view = new WebContentsView({
      webPreferences: {
        session: this.tabSession,
        preload: this.tabPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        safeDialogs: true,
        spellcheck: true,
        backgroundThrottling: true,
      },
    });
    view.setBorderRadius(VIEW_BORDER_RADIUS);
    view.setBackgroundColor(VIEW_BACKGROUND_COLOR);

    const state: TabRuntimeState = {
      tabId: tab.id,
      loaded: true,
      loading: true,
      currentUrl: tab.url,
      currentTitle: tab.title,
      favicon:
        tab.favicon && isSafeInlineFaviconDataUri(tab.favicon) ? tab.favicon : undefined,
      canGoBack: false,
      canGoForward: false,
      audible: false,
    };

    this.views.set(tab.id, view);
    this.viewKind.set(tab.id, 'web');
    this.runtime.set(tab.id, state);
    this.wireWebContents(tab.id, view);

    if (tab.url && isAllowedTabUrl(tab.url) && !isHistoryUrl(tab.url)) {
      void view.webContents.loadURL(tab.url).catch(() => {});
    }

    return view;
  }

  private wireHistoryWebContents(view: WebContentsView): void {
    const wc = view.webContents;

    wc.on('devtools-opened', () => {
      if (!wc.isDestroyed()) {
        view.setBorderRadius(0);
      }
    });

    wc.on('devtools-closed', () => {
      if (!wc.isDestroyed()) {
        view.setBorderRadius(VIEW_BORDER_RADIUS);
      }
    });

    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const shortcut = matchShortcut(input);
      // Let Cmd/Ctrl+F reach the History page so it focuses the built-in History search input
      if (shortcut && shortcut.kind !== 'find') {
        event.preventDefault();
        this.callbacks.onShortcut(shortcut);
      }
    });
  }

  private wireWebContents(tabId: string, view: WebContentsView): void {
    const wc = view.webContents;

    const patchRuntime = (patch: Partial<TabRuntimeState>): boolean => {
      const current = this.runtime.get(tabId);
      if (!current) return false;
      Object.assign(current, patch);
      return true;
    };

    wc.on('did-start-loading', () => {
      if (patchRuntime({ loading: true })) {
        this.callbacks.onRuntimeChange();
      }
    });

    wc.on('found-in-page', (_event, result) => {
      this.callbacks.onFindResult?.(tabId, {
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate,
      });
    });

    wc.on('update-target-url', (_event, url) => {
      this.callbacks.onTargetUrlChange?.(tabId, url);
    });


    wc.on('did-stop-loading', () => {
      if (wc.isDestroyed()) return;
      const committedUrl = wc.getURL();
      if (
        patchRuntime({
          loading: false,
          ...(committedUrl ? { currentUrl: committedUrl } : {}),
          canGoBack: wc.navigationHistory.canGoBack(),
          canGoForward: wc.navigationHistory.canGoForward(),
        })
      ) {
        this.callbacks.onRuntimeChange();
      }
    });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || wc.isDestroyed()) return;
      const committedUrl = wc.getURL();
      if (
        patchRuntime({
          loading: false,
          ...(committedUrl ? { currentUrl: committedUrl } : {}),
          canGoBack: wc.navigationHistory.canGoBack(),
          canGoForward: wc.navigationHistory.canGoForward(),
        })
      ) {
        this.callbacks.onRuntimeChange();
      }
      this.callbacks.onLoadFailed?.(tabId, {
        errorCode,
        errorDescription,
        url: validatedURL || committedUrl,
      });
    });

    wc.on('page-title-updated', (_event, title) => {
      if (patchRuntime({ currentTitle: title })) {
        this.callbacks.onTabMetadataUpdate(tabId, { title });
        const committedUrl = wc.isDestroyed() ? '' : wc.getURL();
        if (committedUrl) {
          this.callbacks.onHistoryMetadata?.(tabId, { url: committedUrl, title });
        }
        this.callbacks.onRuntimeChange();
      }
    });

    wc.on('did-navigate', (_event, url) => {
      if (wc.isDestroyed()) return;
      if (
        patchRuntime({
          currentUrl: url,
          canGoBack: wc.navigationHistory.canGoBack(),
          canGoForward: wc.navigationHistory.canGoForward(),
        })
      ) {
        this.callbacks.onTabMetadataUpdate(tabId, { url });
        const rt = this.runtime.get(tabId);
        this.callbacks.onHistoryVisit?.(tabId, {
          url,
          title: wc.getTitle() || undefined,
          favicon: rt?.favicon,
        });
        this.callbacks.onRuntimeChange();
      }
    });

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame || wc.isDestroyed()) return;
      if (
        patchRuntime({
          currentUrl: url,
          canGoBack: wc.navigationHistory.canGoBack(),
          canGoForward: wc.navigationHistory.canGoForward(),
        })
      ) {
        this.callbacks.onTabMetadataUpdate(tabId, { url });
        const rt = this.runtime.get(tabId);
        this.callbacks.onHistoryVisit?.(tabId, {
          url,
          title: wc.getTitle() || undefined,
          favicon: rt?.favicon,
        });
        this.callbacks.onRuntimeChange();
      }
    });

    wc.on('page-favicon-updated', (_event, favicons) => {
      const favicon = favicons[0]?.trim();
      if (!favicon || wc.isDestroyed()) return;
      const tabUrl = wc.getURL();
      if (!tabUrl) return;

      const now = Date.now();
      const prev = this.lastFaviconFetch.get(tabId);
      if (prev && (prev.url === favicon || now - prev.at < FAVICON_MIN_INTERVAL_MS)) {
        return;
      }
      this.lastFaviconFetch.set(tabId, { url: favicon, at: now });

      // Abort any previous in-flight favicon fetch for this tab before starting a new one
      this.faviconAbortControllers.get(tabId)?.abort();
      const controller = new AbortController();
      this.faviconAbortControllers.set(tabId, controller);

      // Always fetch favicons once without credentials, restricting redirects/hosts,
      // and inline as data: URIs so browser chrome never triggers remote GETs.
      const seq = (this.faviconFetchSeq.get(tabId) ?? 0) + 1;
      this.faviconFetchSeq.set(tabId, seq);
      const generation = this.sessionGeneration;
      const ses = this.tabSession;

      void fetchIsolatedFaviconDataUri(ses, favicon, tabUrl, controller)
        .then((dataUri) => {
          if (!dataUri) return;
          if (
            this.sessionGeneration !== generation ||
            this.faviconFetchSeq.get(tabId) !== seq ||
            this.views.get(tabId) !== view ||
            wc.isDestroyed()
          ) {
            return;
          }
          if (patchRuntime({ favicon: dataUri })) {
            this.callbacks.onTabMetadataUpdate(tabId, { favicon: dataUri });
            const committedUrl = wc.isDestroyed() ? '' : wc.getURL();
            if (committedUrl) {
              this.callbacks.onHistoryMetadata?.(tabId, { url: committedUrl, favicon: dataUri });
            }
            this.callbacks.onRuntimeChange();
          }
        })
        .finally(() => {
          if (this.faviconAbortControllers.get(tabId) === controller) {
            this.faviconAbortControllers.delete(tabId);
          }
        });
    });

    wc.on('media-started-playing', () => {
      if (patchRuntime({ audible: true })) {
        this.callbacks.onRuntimeChange();
      }
    });

    wc.on('media-paused', () => {
      if (patchRuntime({ audible: false })) {
        this.callbacks.onRuntimeChange();
      }
    });

    wc.on('devtools-opened', () => {
      if (!wc.isDestroyed()) {
        view.setBorderRadius(0);
      }
    });

    wc.on('devtools-closed', () => {
      if (!wc.isDestroyed()) {
        view.setBorderRadius(VIEW_BORDER_RADIUS);
      }
    });

    wc.on('will-navigate', (event, url) => {
      if (!isAllowedTabUrl(url)) {
        event.preventDefault();
        if (validateExternalProtocolUrl(url)) {
          const topUrl = wc.getURL();
          const topOrigin = normalizePermissionOrigin(topUrl);
          const initiatorOrigin =
            normalizePermissionOrigin(event.initiator?.origin) ??
            normalizePermissionOrigin(event.initiator?.url);
          if (topOrigin && (!initiatorOrigin || initiatorOrigin === topOrigin)) {
            this.callbacks.onOpenExternalUrl?.(topUrl, url);
          }
        }
      }
    });

    wc.on('will-redirect', (details) => {
      if (details.isMainFrame) {
        if (!isAllowedTabUrl(details.url) && !validateExternalProtocolUrl(details.url)) {
          details.preventDefault();
        }
        return;
      }
      if (!isAllowedSubframeUrl(details.url)) {
        details.preventDefault();
        if (validateExternalProtocolUrl(details.url)) {
          const topUrl = wc.getURL();
          const topOrigin = normalizePermissionOrigin(topUrl);
          const initiatorOrigin =
            normalizePermissionOrigin(details.initiator?.origin) ??
            normalizePermissionOrigin(details.initiator?.url) ??
            normalizePermissionOrigin(details.frame?.parent?.origin) ??
            normalizePermissionOrigin(details.frame?.parent?.url);
          if (topOrigin && initiatorOrigin === topOrigin) {
            this.callbacks.onOpenExternalUrl?.(topUrl, details.url);
          }
        }
      }
    });

    wc.on('will-frame-navigate', (details) => {
      if (!details.isMainFrame && !isAllowedSubframeUrl(details.url)) {
        details.preventDefault();
        if (validateExternalProtocolUrl(details.url)) {
          const topUrl = wc.getURL();
          const topOrigin = normalizePermissionOrigin(topUrl);
          const initiatorOrigin =
            normalizePermissionOrigin(details.initiator?.origin) ??
            normalizePermissionOrigin(details.initiator?.url) ??
            normalizePermissionOrigin(details.frame?.parent?.origin) ??
            normalizePermissionOrigin(details.frame?.parent?.url);
          if (topOrigin && initiatorOrigin === topOrigin) {
            this.callbacks.onOpenExternalUrl?.(topUrl, details.url);
          }
        }
      }
    });

    let lastActivation: FrameActivationState | null = null;
    const popupTimestamps: number[] = [];
    let pendingPopupPrompt = false;

    const getFocusedFrameInfo = (): { origin: string | null; frameId: number | null } => {
      try {
        const frame = wc.focusedFrame ?? wc.mainFrame;
        if (!frame) return { origin: normalizePermissionOrigin(wc.getURL()), frameId: null };
        const origin = normalizePermissionOrigin(frame.origin) ?? normalizePermissionOrigin(frame.url);
        return { origin, frameId: frame.frameTreeNodeId };
      } catch {
        return { origin: normalizePermissionOrigin(wc.getURL()), frameId: null };
      }
    };

    wc.on('input-event', (_event, inputEvent) => {
      const t = inputEvent.type;
      if (
        t === 'mouseDown' ||
        t === 'mouseUp' ||
        t === 'keyDown' ||
        t === 'rawKeyDown' ||
        t === 'gestureTap' ||
        t === 'touchEnd'
      ) {
        const focused = getFocusedFrameInfo();
        lastActivation = {
          at: Date.now(),
          frameOrigin: focused.origin,
          frameId: focused.frameId,
        };
      }
    });

    wc.setWindowOpenHandler(({ url, disposition, referrer }) => {
      if (!url || !isAllowedTabUrl(url)) {
        if (url && validateExternalProtocolUrl(url)) {
          const topUrl = wc.getURL();
          const topOrigin = normalizePermissionOrigin(topUrl);
          const referrerOrigin = normalizePermissionOrigin(referrer?.url);
          const focused = getFocusedFrameInfo();
          const sameOriginSource = referrerOrigin
            ? referrerOrigin === topOrigin
            : !focused.origin || focused.origin === topOrigin;
          if (topOrigin && sameOriginSource) {
            this.callbacks.onOpenExternalUrl?.(topUrl, url);
          }
        }
        return { action: 'deny' };
      }
      const now = Date.now();
      const focused = getFocusedFrameInfo();
      const evaluation = evaluatePopupRequest({
        now,
        lastActivation,
        referrerUrl: referrer?.url,
        focusedFrameOrigin: focused.origin,
        focusedFrameId: focused.frameId,
        topLevelUrl: wc.getURL(),
      });
      const activate = disposition !== 'background-tab';

      if (evaluation.hasMatchingFrameActivation) {
        lastActivation = null;
        if (tryConsumePopupRateLimit(popupTimestamps, now)) {
          this.callbacks.onOpenNewTab(url, activate);
        }
        return { action: 'deny' };
      }

      // Unsolicited or cross-frame popup: rate-limit and attribute prompt to the requesting frame's origin
      if (
        !pendingPopupPrompt &&
        evaluation.requestingOrigin &&
        this.callbacks.onRequestPopupPermission
      ) {
        pendingPopupPrompt = true;
        void this.callbacks
          .onRequestPopupPermission(evaluation.requestingOrigin)
          .then((allowed) => {
            if (allowed && !wc.isDestroyed() && tryConsumePopupRateLimit(popupTimestamps, Date.now())) {
              this.callbacks.onOpenNewTab(url, activate);
            }
          })
          .finally(() => {
            pendingPopupPrompt = false;
          });
      }
      return { action: 'deny' };
    });

    wc.on('context-menu', (_event, params) => {
      if (this.win.isDestroyed() || wc.isDestroyed()) return;

      const template: MenuItemConstructorOptions[] = [
        {
          label: 'Back',
          enabled: wc.navigationHistory.canGoBack(),
          click: () => {
            if (!wc.isDestroyed() && wc.navigationHistory.canGoBack()) {
              wc.navigationHistory.goBack();
            }
          },
        },
        {
          label: 'Forward',
          enabled: wc.navigationHistory.canGoForward(),
          click: () => {
            if (!wc.isDestroyed() && wc.navigationHistory.canGoForward()) {
              wc.navigationHistory.goForward();
            }
          },
        },
        {
          label: 'Reload',
          click: () => {
            if (!wc.isDestroyed()) {
              wc.reload();
            }
          },
        },
      ];

      if (params.linkURL && isAllowedTabUrl(params.linkURL)) {
        const linkUrl = params.linkURL;
        template.push(
          { type: 'separator' },
          {
            label: 'Open Link in New Tab',
            click: () => {
              this.callbacks.onOpenNewTab(linkUrl, true);
            },
          },
          {
            label: 'Copy Link Address',
            click: () => {
              clipboard.writeText(linkUrl);
            },
          },
        );
      }

      if (params.isEditable || params.selectionText) {
        template.push({ type: 'separator' });
        if (params.isEditable) {
          template.push({
            label: 'Cut',
            role: 'cut',
            enabled: params.editFlags.canCut,
          });
        }
        if (params.selectionText || params.editFlags.canCopy) {
          template.push({
            label: 'Copy',
            role: 'copy',
            enabled: params.editFlags.canCopy,
          });
        }
        if (params.isEditable) {
          template.push({
            label: 'Paste',
            role: 'paste',
            enabled: params.editFlags.canPaste,
          });
        }
      }

      template.push(
        { type: 'separator' },
        {
          label: 'Inspect Element',
          click: () => {
            if (!wc.isDestroyed()) {
              wc.inspectElement(params.x, params.y);
            }
          },
        },
      );

      Menu.buildFromTemplate(template).popup({ window: this.win });
    });

    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const shortcut = matchShortcut(input);
      if (shortcut) {
        event.preventDefault();
        this.callbacks.onShortcut(shortcut);
      }
    });
  }

  private getLiveWebContents(tabId: string): WebContents | null {
    const view = this.views.get(tabId);
    if (!view || view.webContents.isDestroyed()) return null;
    return view.webContents;
  }

  private touchLru(tabId: string): void {
    const idx = this.lruOrder.indexOf(tabId);
    if (idx !== -1) {
      this.lruOrder.splice(idx, 1);
    }
    this.lruOrder.push(tabId);
    this.lastActiveAt.set(tabId, Date.now());
  }

  private evictIfNeeded(protectedTabId: string): void {
    const victims = pickEvictionCandidates({
      lruOrder: this.lruOrder,
      lastActiveAt: this.lastActiveAt,
      runtime: this.runtime,
      maxLiveViews: this.maxLiveViews,
      activeTabId: this.activeTabId,
      protectedTabId,
      now: Date.now(),
      idleSleepMs: this.idleSleepMs,
    });
    for (const victimId of victims) {
      this.disposeTab(victimId);
    }
  }

  private sweepIdleTabs(): void {
    if (this.win.isDestroyed() || this.views.size === 0) return;
    const victims = pickEvictionCandidates({
      lruOrder: this.lruOrder,
      lastActiveAt: this.lastActiveAt,
      runtime: this.runtime,
      maxLiveViews: this.maxLiveViews,
      activeTabId: this.activeTabId,
      now: Date.now(),
      idleSleepMs: this.idleSleepMs,
    });
    let changed = false;
    for (const victimId of victims) {
      if (this.disposeTab(victimId)) {
        changed = true;
      }
    }
    if (changed) {
      this.callbacks.onRuntimeChange();
    }
  }

  private disposeTab(tabId: string): boolean {
    const view = this.views.get(tabId);
    const hadRuntime = this.runtime.delete(tabId);
    this.faviconAbortControllers.get(tabId)?.abort();
    this.faviconAbortControllers.delete(tabId);
    this.lastFaviconFetch.delete(tabId);
    this.views.delete(tabId);
    this.viewKind.delete(tabId);
    this.lastActiveAt.delete(tabId);
    this.faviconFetchSeq.delete(tabId);

    const lruIdx = this.lruOrder.indexOf(tabId);
    if (lruIdx !== -1) {
      this.lruOrder.splice(lruIdx, 1);
    }

    if (view) {
      if (this.mountedView === view) {
        if (!this.win.isDestroyed()) {
          this.win.contentView.removeChildView(view);
        }
        this.mountedView = null;
      }
      if (!view.webContents.isDestroyed()) {
        view.webContents.close();
      }
    }

    if (this.activeTabId === tabId) {
      this.activeTabId = null;
    }

    return Boolean(view) || hadRuntime;
  }
}
