import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DownloadRecord } from '../shared/downloads';
import { IPC, type DownloadsBridge } from '../shared/types';

const api: DownloadsBridge = {
  getDownloads: (): Promise<DownloadRecord[]> => ipcRenderer.invoke(IPC.DOWNLOADS_GET),
  onUpdate: (cb: (downloads: DownloadRecord[]) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, downloads: DownloadRecord[]) => {
      cb(downloads);
    };
    ipcRenderer.on(IPC.DOWNLOADS_UPDATE, listener);
    return () => {
      ipcRenderer.removeListener(IPC.DOWNLOADS_UPDATE, listener);
    };
  },
  openFile: (id: string): Promise<void> => ipcRenderer.invoke(IPC.DOWNLOAD_OPEN_FILE, id),
  showInFinder: (id: string): Promise<void> => ipcRenderer.invoke(IPC.DOWNLOAD_SHOW_IN_FINDER, id),
  cancel: (id: string): Promise<void> => ipcRenderer.invoke(IPC.DOWNLOAD_CANCEL, id),
  clearFinished: (): Promise<void> => ipcRenderer.invoke(IPC.DOWNLOAD_CLEAR_FINISHED),
  copyUrl: (url: string): Promise<void> => ipcRenderer.invoke(IPC.COPY_URL, url),
  close: (): Promise<void> => ipcRenderer.invoke(IPC.DOWNLOADS_CLOSE_OVERLAY),
};

contextBridge.exposeInMainWorld('arcDownloads', api);
