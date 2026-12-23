import { dialog, type BrowserWindow, type Session } from 'electron';
import {
  describePermission,
  normalizePermissionOrigin,
  PermissionPolicyStore,
  PROMPTABLE_PERMISSION_LABELS,
} from '../shared/permissions';

export interface PermissionController {
  store: PermissionPolicyStore;
  requestOriginPermission: (rawUrl: string, permission: string) => Promise<boolean>;
}

export function installSessionPermissionHandlers(
  ses: Session,
  getWindow: () => BrowserWindow | null,
  store = new PermissionPolicyStore(),
): PermissionController {
  const inflightPrompts = new Map<string, Promise<boolean>>();

  const promptForKeys = (
    origin: string,
    permission: string,
    pendingKeys: readonly string[],
  ): Promise<boolean> => {
    const promptKey = `${origin}\0${pendingKeys.slice().sort().join(',')}`;
    const existingPrompt = inflightPrompts.get(promptKey);
    if (existingPrompt) {
      return existingPrompt;
    }

    const pendingMediaTypes =
      permission === 'media'
        ? pendingKeys.map((k) => k.replace(/^media:/, ''))
        : undefined;
    const actionText = describePermission(permission, pendingMediaTypes);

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
        store.setDecisionForKeys(origin, pendingKeys, allowed ? 'allow' : 'deny');
        return allowed;
      } catch {
        return false;
      } finally {
        inflightPrompts.delete(promptKey);
      }
    })();

    inflightPrompts.set(promptKey, promptPromise);
    return promptPromise;
  };

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    return store.check(requestingOrigin, permission, details?.mediaType);
  });

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const rawUrl = details.requestingUrl || webContents.getURL();
    const origin = normalizePermissionOrigin(rawUrl);
    if (!origin) {
      callback(false);
      return;
    }

    const mediaTypes =
      'mediaTypes' in details && Array.isArray(details.mediaTypes)
        ? details.mediaTypes
        : undefined;

    const existing = store.getDecision(origin, permission, mediaTypes);
    if (existing !== null) {
      callback(existing === 'allow');
      return;
    }

    // Default-deny unrecognized/internal permissions without prompting
    if (!(permission in PROMPTABLE_PERMISSION_LABELS)) {
      callback(false);
      return;
    }

    const pendingKeys = store.getPendingKeys(origin, permission, mediaTypes);
    void promptForKeys(origin, permission, pendingKeys).then((allowed) => callback(allowed));
  });

  const requestOriginPermission = async (
    rawUrl: string,
    permission: string,
  ): Promise<boolean> => {
    const origin = normalizePermissionOrigin(rawUrl);
    if (!origin) return false;
    const existing = store.getDecision(origin, permission);
    if (existing !== null) return existing === 'allow';
    if (!(permission in PROMPTABLE_PERMISSION_LABELS)) return false;
    const pendingKeys = store.getPendingKeys(origin, permission);
    return promptForKeys(origin, permission, pendingKeys);
  };

  return { store, requestOriginPermission };
}
