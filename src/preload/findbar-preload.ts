import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC,
  type FindBarBridge,
  type FindResultPayload,
} from '../shared/types';

const api: FindBarBridge = {
  onOpen: (cb: (initialQuery: string) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, initialQuery: string) => {
      cb(initialQuery);
    };
    ipcRenderer.on(IPC.FIND_OPEN, listener);
    return () => {
      ipcRenderer.removeListener(IPC.FIND_OPEN, listener);
    };
  },

  onResult: (cb: (result: FindResultPayload) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, result: FindResultPayload) => {
      cb(result);
    };
    ipcRenderer.on(IPC.FIND_RESULT, listener);
    return () => {
      ipcRenderer.removeListener(IPC.FIND_RESULT, listener);
    };
  },

  query: (text: string): Promise<void> =>
    ipcRenderer.invoke(IPC.FIND_QUERY, text),

  step: (forward: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC.FIND_STEP, forward),

  close: (): Promise<void> => ipcRenderer.invoke(IPC.FIND_CLOSE),
};

contextBridge.exposeInMainWorld('arcFindBar', api);
