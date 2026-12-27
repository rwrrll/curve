import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { IpcMainInvokeEvent, WebContents } from 'electron';

const trustedUiViews = new Map<number, string>();
const trustedUiWindowOwners = new Map<number, number>();

export function stripUrlQueryAndHash(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

export function lockDownUiWebContents(wc: WebContents, htmlPath: string): string {
  const expectedUrl = pathToFileURL(path.resolve(htmlPath)).href;
  wc.on('will-navigate', (event, url) => {
    if (stripUrlQueryAndHash(url) !== expectedUrl) {
      event.preventDefault();
    }
  });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  return expectedUrl;
}

/**
 * Explicitly registers a privileged Curve UI WebContents (sidebar, command bar,
 * find bar, modal, downloads) and locks down its navigation and popup behavior.
 * Unregistered WebContents are rejected by `isAuthorizedIpcEvent` even if they
 * load an allowlisted document URL.
 */
export function registerTrustedUiView(
  wc: WebContents,
  htmlPath: string,
  ownerWindowId?: number,
): void {
  const expectedUrl = lockDownUiWebContents(wc, htmlPath);
  const id = wc.id;
  trustedUiViews.set(id, expectedUrl);
  if (ownerWindowId !== undefined) {
    trustedUiWindowOwners.set(id, ownerWindowId);
  }
  wc.once('destroyed', () => {
    trustedUiViews.delete(id);
    trustedUiWindowOwners.delete(id);
  });
}

export function getTrustedUiOwnerWindowId(webContentsId: number): number | undefined {
  return trustedUiWindowOwners.get(webContentsId);
}

export function isAuthorizedIpcEvent(event: IpcMainInvokeEvent): boolean {
  const expectedUrl = trustedUiViews.get(event.sender.id);
  if (!expectedUrl) {
    return false;
  }
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) {
    return false;
  }
  return stripUrlQueryAndHash(frame.url) === expectedUrl;
}
