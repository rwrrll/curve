import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  HistoryClearRange,
  HistorySearchParams,
  HistorySearchResult,
} from '../shared/history';
import { IPC, type HistoryBridge, type HistoryOpenPayload } from '../shared/types';

const api: HistoryBridge = {
  getInit: (): Promise<HistoryOpenPayload> => ipcRenderer.invoke(IPC.HISTORY_GET_INIT),
  onOpen: (cb: (payload: HistoryOpenPayload) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: HistoryOpenPayload) => {
      cb(payload);
    };
    ipcRenderer.on(IPC.HISTORY_OPEN, listener);
    return () => {
      ipcRenderer.removeListener(IPC.HISTORY_OPEN, listener);
    };
  },
  onChanged: (cb: () => void): (() => void) => {
    const listener = () => {
      cb();
    };
    ipcRenderer.on(IPC.HISTORY_CHANGED, listener);
    return () => {
      ipcRenderer.removeListener(IPC.HISTORY_CHANGED, listener);
    };
  },
  search: (params: HistorySearchParams): Promise<HistorySearchResult> =>
    ipcRenderer.invoke(IPC.HISTORY_SEARCH, params),
  deleteEntries: (ids: number[]): Promise<number> =>
    ipcRenderer.invoke(IPC.HISTORY_DELETE_ENTRIES, ids),
  countRange: (range: HistoryClearRange): Promise<number> =>
    ipcRenderer.invoke(IPC.HISTORY_COUNT_RANGE, range),
  clearRange: (range: HistoryClearRange): Promise<number> =>
    ipcRenderer.invoke(IPC.HISTORY_CLEAR_RANGE, range),
  openUrl: (url: string, options?: { background?: boolean }): Promise<void> =>
    ipcRenderer.invoke(IPC.HISTORY_OPEN_URL, url, options),
  copyUrl: (url: string): Promise<void> => ipcRenderer.invoke(IPC.COPY_URL, url),
};

contextBridge.exposeInMainWorld('arcHistory', api);
