import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { HistorySuggestion } from '../shared/history';
import {
  IPC,
  type CommandBarAction,
  type CommandBarBridge,
  type CommandBarOpenPayload,
} from '../shared/types';

const api: CommandBarBridge = {
  onOpen: (cb: (payload: CommandBarOpenPayload) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: CommandBarOpenPayload) => {
      cb(payload);
    };
    ipcRenderer.on(IPC.CMDBAR_OPEN, listener);
    return () => {
      ipcRenderer.removeListener(IPC.CMDBAR_OPEN, listener);
    };
  },

  sendAction: (action: CommandBarAction): Promise<void> =>
    ipcRenderer.invoke(IPC.CMDBAR_ACTION, action),

  searchHistory: (query: string, limit?: number): Promise<HistorySuggestion[]> =>
    ipcRenderer.invoke(IPC.HISTORY_SUGGEST, query, limit),
};

contextBridge.exposeInMainWorld('arcCommandBar', api);
