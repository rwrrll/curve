import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DownloadRecord } from '../shared/downloads';
import {
  IPC,
  type AppSnapshot,
  type ArcMigrationSummary,
  type CommandBarMode,
  type DropTarget,
  type ModalOpenPayload,
  type ModalResult,
  type NativeContextMenuItem,
  type SidebarBridge,
  type TabRuntimeState,
} from '../shared/types';

const api: SidebarBridge = {
  getSnapshot: (): Promise<AppSnapshot> => ipcRenderer.invoke(IPC.GET_SNAPSHOT),

  onStateUpdate: (cb: (snapshot: AppSnapshot) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, snapshot: AppSnapshot) => {
      cb(snapshot);
    };
    ipcRenderer.on(IPC.STATE_UPDATE, listener);
    return () => {
      ipcRenderer.removeListener(IPC.STATE_UPDATE, listener);
    };
  },

  onRuntimeUpdate: (cb: (runtime: Record<string, TabRuntimeState>) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, runtime: Record<string, TabRuntimeState>) => {
      cb(runtime);
    };
    ipcRenderer.on(IPC.RUNTIME_UPDATE, listener);
    return () => {
      ipcRenderer.removeListener(IPC.RUNTIME_UPDATE, listener);
    };
  },

  onToast: (cb: (toast: { id: number; message: string }) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, toast: { id: number; message: string }) => {
      cb(toast);
    };
    ipcRenderer.on(IPC.TOAST, listener);
    return () => {
      ipcRenderer.removeListener(IPC.TOAST, listener);
    };
  },

  activateTab: (tabId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.ACTIVATE_TAB, tabId),
  closeTab: (tabId: string, forceDelete?: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC.CLOSE_TAB, tabId, forceDelete),
  createTab: (
    url?: string,
    options?: { pinned?: boolean; folderId?: string; spaceId?: string },
  ): Promise<string> => ipcRenderer.invoke(IPC.CREATE_TAB, url, options),
  createFolder: (spaceId: string, title: string, parentFolderId?: string): Promise<string> =>
    ipcRenderer.invoke(IPC.CREATE_FOLDER, spaceId, title, parentFolderId),
  renameItem: (itemId: string, title: string): Promise<void> =>
    ipcRenderer.invoke(IPC.RENAME_ITEM, itemId, title),
  deleteItem: (itemId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.DELETE_ITEM, itemId),
  toggleFolder: (folderId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.TOGGLE_FOLDER, folderId),
  moveItem: (itemId: string, target: DropTarget): Promise<void> =>
    ipcRenderer.invoke(IPC.MOVE_ITEM, itemId, target),
  togglePin: (tabId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.PIN_TOGGLE, tabId),
  moveTabToSpace: (itemId: string, targetSpaceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.MOVE_TAB_TO_SPACE, itemId, targetSpaceId),
  duplicateTab: (tabId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.DUPLICATE_TAB, tabId),
  clearUnpinned: (spaceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.CLEAR_UNPINNED, spaceId),

  switchSpace: (spaceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.SWITCH_SPACE, spaceId),
  createSpace: (title: string, accentHex?: string): Promise<string> =>
    ipcRenderer.invoke(IPC.CREATE_SPACE, title, accentHex),
  updateSpace: (
    spaceId: string,
    patch: { title?: string; icon?: string; accentHex?: string },
  ): Promise<void> => ipcRenderer.invoke(IPC.UPDATE_SPACE, spaceId, patch),
  deleteSpace: (spaceId: string): Promise<void> =>
    ipcRenderer.invoke(IPC.DELETE_SPACE, spaceId),

  navBack: (): Promise<void> => ipcRenderer.invoke(IPC.NAV_BACK),
  navForward: (): Promise<void> => ipcRenderer.invoke(IPC.NAV_FORWARD),
  navReload: (ignoreCache?: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC.NAV_RELOAD, ignoreCache),
  copyUrl: (url?: string): Promise<void> => ipcRenderer.invoke(IPC.COPY_URL, url),

  setSidebarWidth: (width: number): Promise<void> =>
    ipcRenderer.invoke(IPC.SET_SIDEBAR_WIDTH, width),
  toggleSidebar: (): Promise<void> => ipcRenderer.invoke(IPC.TOGGLE_SIDEBAR),
  openCommandBar: (mode: CommandBarMode): Promise<void> =>
    ipcRenderer.invoke(IPC.OPEN_COMMAND_BAR, mode),
  importFromArc: (): Promise<ArcMigrationSummary | null> =>
    ipcRenderer.invoke(IPC.IMPORT_FROM_ARC),
  openDevTools: (): Promise<void> => ipcRenderer.invoke(IPC.OPEN_DEVTOOLS),
  showContextMenu: (items: NativeContextMenuItem[]): Promise<string | null> =>
    ipcRenderer.invoke(IPC.SHOW_CONTEXT_MENU, items),
  openModal: (payload: ModalOpenPayload): Promise<ModalResult | null> =>
    ipcRenderer.invoke(IPC.OPEN_MODAL, payload),

  getDownloads: (): Promise<DownloadRecord[]> => ipcRenderer.invoke(IPC.DOWNLOADS_GET),
  onDownloadsUpdate: (cb: (downloads: DownloadRecord[]) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, downloads: DownloadRecord[]) => {
      cb(downloads);
    };
    ipcRenderer.on(IPC.DOWNLOADS_UPDATE, listener);
    return () => {
      ipcRenderer.removeListener(IPC.DOWNLOADS_UPDATE, listener);
    };
  },
  openDownloadsOverlay: (): Promise<void> => ipcRenderer.invoke(IPC.DOWNLOADS_OPEN_OVERLAY),
  openDownloadedFile: (id: string): Promise<void> =>
    ipcRenderer.invoke(IPC.DOWNLOAD_OPEN_FILE, id),
  showDownloadInFinder: (id: string): Promise<void> =>
    ipcRenderer.invoke(IPC.DOWNLOAD_SHOW_IN_FINDER, id),
  cancelDownload: (id: string): Promise<void> => ipcRenderer.invoke(IPC.DOWNLOAD_CANCEL, id),
  clearFinishedDownloads: (): Promise<void> => ipcRenderer.invoke(IPC.DOWNLOAD_CLEAR_FINISHED),
  openHistoryTab: (): Promise<void> => ipcRenderer.invoke(IPC.HISTORY_OPEN_TAB),
  newPrivateWindow: (): Promise<void> => ipcRenderer.invoke(IPC.NEW_PRIVATE_WINDOW),
  resetPrivateSession: (): Promise<void> => ipcRenderer.invoke(IPC.PRIVATE_NEW_SESSION),
  revokeSitePermission: (origin: string, key?: string): Promise<void> =>
    ipcRenderer.invoke(IPC.REVOKE_SITE_PERMISSION, origin, key),
  revokeCertificateException: (origin: string): Promise<void> =>
    ipcRenderer.invoke(IPC.REVOKE_CERT_EXCEPTION, origin),
};

contextBridge.exposeInMainWorld('arcSidebar', api);
