import { dialog, type BrowserWindow, type Session } from 'electron';
import {
  describePermission,
  normalizePermissionOrigin,
  PermissionPolicyStore,
  PROMPTABLE_PERMISSION_LABELS,
} from '../shared/permissions';

export function installSessionPermissionHandlers(
  ses: Session,
  getWindow: () => BrowserWindow | null,
  store = new PermissionPolicyStore(),
): PermissionPolicyStore {
  const inflightPrompts = new Map<string, Promise<boolean>>();

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    return store.check(requestingOrigin, permission);
  });

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const rawUrl = details.requestingUrl || webContents.getURL();
    const origin = normalizePermissionOrigin(rawUrl);
    if (!origin) {
      callback(false);
      return;
    }

    const existing = store.getDecision(origin, permission);
    if (existing !== null) {
      callback(existing === 'allow');
      return;
    }

    // Default-deny unrecognized/internal permissions without prompting
    if (!(permission in PROMPTABLE_PERMISSION_LABELS)) {
      callback(false);
      return;
    }

    const promptKey = `${origin}\0${permission}`;
    const existingPrompt = inflightPrompts.get(promptKey);
    if (existingPrompt) {
      void existingPrompt.then((allowed) => callback(allowed));
      return;
    }

    const mediaTypes =
      'mediaTypes' in details && Array.isArray(details.mediaTypes)
        ? details.mediaTypes
        : undefined;
    const actionText = describePermission(permission, mediaTypes);

    const promptPromise = (async (): Promise<boolean> => {
      try {
        const win = getWindow();
        const opts: Electron.MessageBoxOptions = {
          type: 'question',
          title: 'Site Permission Request',
          message: `${origin} wants to ${actionText}.`,
          detail: 'Allow this permission for this site during this session?',
          buttons: ['Block', 'Allow'],
          defaultId: 0,
          cancelId: 0,
        };
        const res =
          win && !win.isDestroyed()
            ? await dialog.showMessageBox(win, opts)
            : await dialog.showMessageBox(opts);
        const allowed = res.response === 1;
        store.setDecision(origin, permission, allowed ? 'allow' : 'deny');
        return allowed;
      } catch {
        return false;
      } finally {
        inflightPrompts.delete(promptKey);
      }
    })();

    inflightPrompts.set(promptKey, promptPromise);
    void promptPromise.then((allowed) => callback(allowed));
  });

  return store;
}
