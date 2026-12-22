import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { LinkPreviewParts } from '../shared/link-preview';
import { IPC } from '../shared/types';

contextBridge.exposeInMainWorld('arcLinkPreview', {
  onUpdate: (cb: (parts: LinkPreviewParts) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, parts: LinkPreviewParts) => {
      cb(parts);
    };
    ipcRenderer.on(IPC.LINK_PREVIEW_UPDATE, listener);
    return () => {
      ipcRenderer.removeListener(IPC.LINK_PREVIEW_UPDATE, listener);
    };
  },
});
