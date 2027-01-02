import type { CertificateErrorPromptInfo, CertificateExceptionEntry } from './cert-errors';
import type { DownloadRecord } from './downloads';
import type {
  HistoryClearRange,
  HistorySearchParams,
  HistorySearchResult,
  HistorySuggestion,
} from './history';
import type { SitePermissionEntry } from './permissions';
import type { WebAuthnAccountOption, WebAuthnOperation } from './webauthn';

export interface SpaceTheme {
  /** Primary accent/mid-tone hex color, e.g. "#6cb9d9" */
  accent: string;
  /** Sidebar background hex color, e.g. "#162630" */
  surface: string;
  /** Optional subtle secondary gradient hex color */
  surfaceEnd?: string;
  /** Whether text over surface should be light ("dark" surface) or dark ("light" surface) */
  appearance: 'dark' | 'light';
}

export interface TabItem {
  id: string;
  type: 'tab';
  /** User-overridden custom title (if renamed) */
  customTitle?: string;
  /** Latest known page title (saved from Arc or live Chromium) */
  title: string;
  /** Original/pinned URL (for pinned tabs, reset target; for unpinned, current URL) */
  url: string;
  /** Cached favicon data URI or URL */
  favicon?: string;
  createdAt: number;
  lastActiveAt?: number;
}

export interface FolderItem {
  id: string;
  type: 'folder';
  title: string;
  collapsed: boolean;
  childrenIds: string[];
  createdAt: number;
}

export type SidebarItem = TabItem | FolderItem;

export interface Space {
  id: string;
  title: string;
  icon?: string;
  theme: SpaceTheme;
  /** Ordered IDs of top-level items (tabs or folders) in this space's pinned section */
  pinnedIds: string[];
  /** Ordered IDs of unpinned ("Today") tabs in this space */
  unpinnedIds: string[];
  /** Last active tab ID within this space */
  activeTabId?: string;
}

export interface WorkspaceState {
  version: 1;
  /** Global Arc-style Favorites (Top Apps) shown across all spaces */
  favoriteIds: string[];
  /** Ordered spaces */
  spaces: Space[];
  /** Normalized map of all tabs and folders by ID */
  items: Record<string, SidebarItem>;
  /** Currently selected space ID */
  activeSpaceId: string;
  /** Currently active tab ID (may be a favorite, pinned, or unpinned tab) */
  activeTabId: string | null;
  /** Sidebar UI preferences */
  sidebar: {
    width: number;
    collapsed: boolean;
  };
  /** Search engine URL template containing "%s" */
  searchEngineUrl: string;
  /** Metadata about Arc migration */
  arcMigratedAt?: number;
  /** Timestamp when Arc cookies/storage session migration completed */
  arcSessionMigratedAt?: number;
  /** User chose "Don't Ask Again" on the Arc migration auto-detect prompt */
  arcPromptDismissed?: boolean;
  /** Whether WebAuthn passkeys & security keys are enabled (defaults to true) */
  webAuthnEnabled?: boolean;
}

/** Live runtime state per loaded Chromium WebContentsView (never persisted directly except title/url/favicon) */
export interface TabRuntimeState {
  tabId: string;
  loaded: boolean;
  loading: boolean;
  currentUrl: string;
  currentTitle: string;
  favicon?: string;
  canGoBack: boolean;
  canGoForward: boolean;
  audible: boolean;
}

export interface SystemTheme {
  source: 'omarchy';
  mode: 'dark' | 'light';
  accent: string;
  background: string;
  darkBackground: string;
  lighterBackground: string;
  foreground: string;
  muted: string;
  selection: string;
  danger: string;
}

export interface PrivateSessionInfo {
  label: string;
  sessionNumber: number;
}

export interface AppSnapshot {
  workspace: WorkspaceState;
  runtime: Record<string, TabRuntimeState>;
  platform: NodeJS.Platform;
  systemTheme?: SystemTheme;
  privateSession?: PrivateSessionInfo;
  sitePermissions?: Record<string, SitePermissionEntry[]>;
  certificateExceptions?: Record<string, CertificateExceptionEntry>;
  toast?: { id: number; message: string };
}

export type CommandBarMode = 'new-tab' | 'navigate';

export interface CommandBarOpenPayload {
  mode: CommandBarMode;
  initialQuery: string;
  activeTabId: string | null;
  activeSpaceId: string;
  workspace: WorkspaceState;
  runtime: Record<string, TabRuntimeState>;
  platform: NodeJS.Platform;
  isPrivate?: boolean;
  systemTheme?: SystemTheme;
}

export type CommandBarAction =
  | { kind: 'navigate'; input: string; mode: CommandBarMode }
  | { kind: 'switch-tab'; tabId: string; spaceId?: string }
  | { kind: 'switch-space'; spaceId: string }
  | { kind: 'run-command'; command: 'migrate-arc' | 'open-history' | 'new-private-window' }
  | { kind: 'dismiss' };

export interface HistoryOpenPayload {
  platform: NodeJS.Platform;
  accent?: string;
  systemTheme?: SystemTheme;
}

export interface DropTarget {
  spaceId: string;
  section: 'favorites' | 'pinned' | 'unpinned';
  /** If dropping inside a folder, the folder's item ID */
  folderId?: string;
  /** Insertion index within the target list (0..length) */
  index: number;
}

export interface ArcMigrationSummary {
  sourcePath: string;
  spacesImported: number;
  favoritesImported: number;
  pinnedTabsImported: number;
  unpinnedTabsImported: number;
  foldersImported: number;
  totalTabsImported: number;
}

export interface ArcDetectionInfo {
  hasSidebar: boolean;
  hasCookies: boolean;
  hasStorage: boolean;
  sidebarPath: string;
  profileDir: string;
  spaceCount?: number;
  tabCount?: number;
  folderCount?: number;
}

/** IPC channel names shared across main and preload */
export const IPC = {
  // Main -> Sidebar Renderer
  STATE_UPDATE: 'arc:state-update',
  RUNTIME_UPDATE: 'arc:runtime-update',
  TOAST: 'arc:toast',

  // Sidebar Renderer -> Main
  GET_SNAPSHOT: 'arc:get-snapshot',
  ACTIVATE_TAB: 'arc:activate-tab',
  CLOSE_TAB: 'arc:close-tab',
  CREATE_TAB: 'arc:create-tab',
  CREATE_FOLDER: 'arc:create-folder',
  RENAME_ITEM: 'arc:rename-item',
  DELETE_ITEM: 'arc:delete-item',
  TOGGLE_FOLDER: 'arc:toggle-folder',
  MOVE_ITEM: 'arc:move-item',
  PIN_TOGGLE: 'arc:pin-toggle',
  MOVE_TAB_TO_SPACE: 'arc:move-tab-to-space',
  DUPLICATE_TAB: 'arc:duplicate-tab',
  CLEAR_UNPINNED: 'arc:clear-unpinned',

  SWITCH_SPACE: 'arc:switch-space',
  CREATE_SPACE: 'arc:create-space',
  UPDATE_SPACE: 'arc:update-space',
  DELETE_SPACE: 'arc:delete-space',

  NAV_BACK: 'arc:nav-back',
  NAV_FORWARD: 'arc:nav-forward',
  NAV_RELOAD: 'arc:nav-reload',
  COPY_URL: 'arc:copy-url',

  SET_SIDEBAR_WIDTH: 'arc:set-sidebar-width',
  TOGGLE_SIDEBAR: 'arc:toggle-sidebar',
  OPEN_COMMAND_BAR: 'arc:open-command-bar',
  IMPORT_FROM_ARC: 'arc:import-from-arc',
  OPEN_DEVTOOLS: 'arc:open-devtools',
  SHOW_CONTEXT_MENU: 'arc:show-context-menu',
  OPEN_MODAL: 'arc:open-modal',

  // Modal Overlay <-> Main
  MODAL_OPEN: 'arc:modal-open',
  MODAL_SUBMIT: 'arc:modal-submit',
  MODAL_CANCEL: 'arc:modal-cancel',

  // Command Bar Overlay <-> Main
  CMDBAR_OPEN: 'arc:cmdbar-open',
  CMDBAR_ACTION: 'arc:cmdbar-action',

  // Find Bar Overlay <-> Main
  FIND_OPEN: 'arc:find-open',
  FIND_RESULT: 'arc:find-result',
  FIND_QUERY: 'arc:find-query',
  FIND_STEP: 'arc:find-step',
  FIND_CLOSE: 'arc:find-close',

  // Link Preview Overlay <- Main
  LINK_PREVIEW_UPDATE: 'arc:link-preview-update',

  // Downloads <-> Main
  DOWNLOADS_UPDATE: 'arc:downloads-update',
  DOWNLOADS_GET: 'arc:downloads-get',
  DOWNLOADS_OPEN_OVERLAY: 'arc:downloads-open-overlay',
  DOWNLOADS_CLOSE_OVERLAY: 'arc:downloads-close-overlay',
  DOWNLOAD_OPEN_FILE: 'arc:download-open-file',
  DOWNLOAD_SHOW_IN_FINDER: 'arc:download-show-in-finder',
  DOWNLOAD_CANCEL: 'arc:download-cancel',
  DOWNLOAD_CLEAR_FINISHED: 'arc:download-clear-finished',

  // History <-> Main
  HISTORY_OPEN: 'arc:history-open',
  HISTORY_GET_INIT: 'arc:history-get-init',
  HISTORY_CHANGED: 'arc:history-changed',
  HISTORY_OPEN_TAB: 'arc:history-open-tab',
  HISTORY_SEARCH: 'arc:history-search',
  HISTORY_SUGGEST: 'arc:history-suggest',
  HISTORY_DELETE_ENTRIES: 'arc:history-delete-entries',
  HISTORY_COUNT_RANGE: 'arc:history-count-range',
  HISTORY_CLEAR_RANGE: 'arc:history-clear-range',
  HISTORY_OPEN_URL: 'arc:history-open-url',

  // Private Windows <-> Main
  NEW_PRIVATE_WINDOW: 'arc:new-private-window',
  PRIVATE_NEW_SESSION: 'arc:private-new-session',

  // Site Permissions & Certificate Exceptions <-> Main
  REVOKE_SITE_PERMISSION: 'arc:revoke-site-permission',
  REVOKE_CERT_EXCEPTION: 'arc:revoke-cert-exception',

  // Tab Preload -> Main
  TAB_SWIPE_NAV: 'arc:tab-swipe-nav',
  TAB_WEBAUTHN_GET_CONFIG: 'arc:tab-webauthn-get-config',
  TAB_WEBAUTHN_START: 'arc:tab-webauthn-start',
  TAB_WEBAUTHN_END: 'arc:tab-webauthn-end',
  TAB_WEBAUTHN_CANCEL: 'arc:tab-webauthn-cancel',
  TAB_WEBAUTHN_CONFIG: 'arc:tab-webauthn-config',
} as const;

export interface NativeContextMenuItem {
  id?: string;
  label?: string;
  type?: 'normal' | 'separator';
  enabled?: boolean;
  submenu?: NativeContextMenuItem[];
}

export type ModalOpenPayload =
  | {
      kind: 'space';
      mode: 'create' | 'edit';
      title: string;
      accentHex: string;
      accents: string[];
      canDelete: boolean;
    }
  | {
      kind: 'folder';
      isSubfolder: boolean;
    }
  | {
      kind: 'tab-in-folder';
      folderTitle: string;
    }
  | {
      kind: 'rename-tab';
      currentTitle: string;
    }
  | {
      kind: 'http-auth';
      isProxy: boolean;
      scheme: string;
      protocol: string;
      subdomain: string;
      domain: string;
      realm: string;
      insecure: boolean;
    }
  | {
      kind: 'new-private-session';
      tabCount: number;
    }
  | {
      kind: 'webauthn-account';
      relyingPartyId: string;
      accounts: WebAuthnAccountOption[];
    }
  | {
      kind: 'webauthn-pending';
      host: string;
      operation: WebAuthnOperation;
      platform: NodeJS.Platform;
    }
  | ({
      kind: 'certificate-error';
    } & CertificateErrorPromptInfo);

export type ModalResult =
  | { kind: 'space'; action: 'save'; title: string; accentHex: string }
  | { kind: 'space'; action: 'import-arc' }
  | { kind: 'space'; action: 'delete' }
  | { kind: 'folder'; title: string }
  | { kind: 'tab-in-folder'; rawInput: string }
  | { kind: 'rename-tab'; title: string }
  | { kind: 'http-auth'; username: string; password: string }
  | { kind: 'new-private-session'; action: 'reload' | 'close' }
  | { kind: 'webauthn-account'; credentialId: string }
  | { kind: 'webauthn-pending'; action: 'cancel' | 'disable' }
  | { kind: 'certificate-error'; action: 'proceed' };

export interface ModalBridge {
  onOpen(cb: (payload: ModalOpenPayload) => void): () => void;
  submit(result: ModalResult): Promise<void>;
  cancel(): Promise<void>;
}

export interface FindResultPayload {
  activeMatchOrdinal: number;
  matches: number;
  finalUpdate: boolean;
}

export interface FindBarBridge {
  onOpen(cb: (initialQuery: string) => void): () => void;
  onResult(cb: (result: FindResultPayload) => void): () => void;
  query(text: string): Promise<void>;
  step(forward: boolean): Promise<void>;
  close(): Promise<void>;
}

export interface SidebarBridge {
  getSnapshot(): Promise<AppSnapshot>;
  onStateUpdate(cb: (snapshot: AppSnapshot) => void): () => void;
  onRuntimeUpdate(cb: (runtime: Record<string, TabRuntimeState>) => void): () => void;
  onToast(cb: (toast: { id: number; message: string }) => void): () => void;

  activateTab(tabId: string): Promise<void>;
  closeTab(tabId: string, forceDelete?: boolean): Promise<void>;
  createTab(url?: string, options?: { pinned?: boolean; folderId?: string; spaceId?: string }): Promise<string>;
  createFolder(spaceId: string, title: string, parentFolderId?: string): Promise<string>;
  renameItem(itemId: string, title: string): Promise<void>;
  deleteItem(itemId: string): Promise<void>;
  toggleFolder(folderId: string): Promise<void>;
  moveItem(itemId: string, target: DropTarget): Promise<void>;
  togglePin(tabId: string): Promise<void>;
  moveTabToSpace(itemId: string, targetSpaceId: string): Promise<void>;
  duplicateTab(tabId: string): Promise<void>;
  clearUnpinned(spaceId: string): Promise<void>;

  switchSpace(spaceId: string): Promise<void>;
  createSpace(title: string, accentHex?: string): Promise<string>;
  updateSpace(spaceId: string, patch: { title?: string; icon?: string; accentHex?: string }): Promise<void>;
  deleteSpace(spaceId: string): Promise<void>;

  navBack(): Promise<void>;
  navForward(): Promise<void>;
  navReload(ignoreCache?: boolean): Promise<void>;
  copyUrl(url?: string): Promise<void>;

  setSidebarWidth(width: number): Promise<void>;
  toggleSidebar(): Promise<void>;
  openCommandBar(mode: CommandBarMode): Promise<void>;
  importFromArc(): Promise<ArcMigrationSummary | null>;
  openDevTools(): Promise<void>;
  showContextMenu(items: NativeContextMenuItem[]): Promise<string | null>;
  openModal(payload: ModalOpenPayload): Promise<ModalResult | null>;

  getDownloads(): Promise<DownloadRecord[]>;
  onDownloadsUpdate(cb: (downloads: DownloadRecord[]) => void): () => void;
  openDownloadsOverlay(): Promise<void>;
  openDownloadedFile(id: string): Promise<void>;
  showDownloadInFinder(id: string): Promise<void>;
  cancelDownload(id: string): Promise<void>;
  clearFinishedDownloads(): Promise<void>;
  openHistoryTab(): Promise<void>;
  newPrivateWindow(): Promise<void>;
  resetPrivateSession(): Promise<void>;
  revokeSitePermission(origin: string, key?: string): Promise<void>;
  revokeCertificateException(origin: string): Promise<void>;
}

export interface DownloadsBridge {
  getDownloads(): Promise<DownloadRecord[]>;
  onUpdate(cb: (downloads: DownloadRecord[]) => void): () => void;
  openFile(id: string): Promise<void>;
  showInFinder(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
  clearFinished(): Promise<void>;
  copyUrl(url: string): Promise<void>;
  close(): Promise<void>;
}

export interface HistoryBridge {
  getInit(): Promise<HistoryOpenPayload>;
  onOpen(cb: (payload: HistoryOpenPayload) => void): () => void;
  onChanged(cb: () => void): () => void;
  search(params: HistorySearchParams): Promise<HistorySearchResult>;
  deleteEntries(ids: number[]): Promise<number>;
  countRange(range: HistoryClearRange): Promise<number>;
  clearRange(range: HistoryClearRange): Promise<number>;
  openUrl(url: string, options?: { background?: boolean }): Promise<void>;
  copyUrl(url: string): Promise<void>;
}

export interface CommandBarBridge {
  onOpen(cb: (payload: CommandBarOpenPayload) => void): () => void;
  sendAction(action: CommandBarAction): Promise<void>;
  searchHistory(query: string, limit?: number): Promise<HistorySuggestion[]>;
}
