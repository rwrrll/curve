import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type ModalBridge, type ModalOpenPayload, type ModalResult } from '../shared/types';

const api: ModalBridge = {
  onOpen: (cb: (payload: ModalOpenPayload) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: ModalOpenPayload) => {
      cb(payload);
    };
    ipcRenderer.on(IPC.MODAL_OPEN, listener);
    return () => {
      ipcRenderer.removeListener(IPC.MODAL_OPEN, listener);
    };
  },
  submit: (result: ModalResult): Promise<void> => ipcRenderer.invoke(IPC.MODAL_SUBMIT, result),
  cancel: (): Promise<void> => ipcRenderer.invoke(IPC.MODAL_CANCEL),
};

contextBridge.exposeInMainWorld('arcModal', api);
