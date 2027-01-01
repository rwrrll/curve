import { dialog, shell, type BrowserWindow, type Session } from 'electron';
import {
  describePermission,
  normalizePermissionOrigin,
  PermissionPolicyStore,
  PROMPTABLE_PERMISSION_LABELS,
  tryConsumeExternalProtocolRateLimit,
  validateExternalProtocolUrl,
  type ValidatedExternalProtocolUrl,
} from '../shared/permissions';

export interface PermissionController {
  store: PermissionPolicyStore;
  requestOriginPermission: (rawUrl: string, permission: string) => Promise<boolean>;
  openExternalUrl: (rawSourceUrl: string, rawExternalUrl: string) => Promise<boolean>;
  revokePermission: (rawOrigin: string, key?: string) => boolean;
}

export function installSessionPermissionHandlers(
  ses: Session,
  getWindow: () => BrowserWindow | null,
  store = new PermissionPolicyStore(),
  onChange?: () => void,
): PermissionController {
  const inflightPrompts = new Map<string, Promise<boolean>>();
  const externalProtocolTimestampsByOrigin = new Map<string, number[]>();
  let inflightExternalPrompt: Promise<boolean> | null = null;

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
        onChange?.();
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

  const requestExternalProtocolApproval = async (
    origin: string,
    validated: ValidatedExternalProtocolUrl,
  ): Promise<boolean> => {
    // Prevent stacked/colliding macOS sheets when an auth page triggers multiple redirect fallbacks at once
    if (inflightExternalPrompt) {
      return false;
    }

    const timestamps = externalProtocolTimestampsByOrigin.get(origin) ?? [];
    const allowedByRateLimit = tryConsumeExternalProtocolRateLimit(timestamps, Date.now());
    externalProtocolTimestampsByOrigin.set(origin, timestamps);
    if (!allowedByRateLimit) {
      return false;
    }

    const promptPromise = (async (): Promise<boolean> => {
      try {
        const win = getWindow();
        const opts: Electron.MessageBoxOptions = {
          type: 'question',
          title: 'Open External Application',
          message: `${origin} wants to open an external application (${validated.scheme})`,
          detail: `${validated.displayUrl}\n\nThis will only be allowed once and is not saved.`,
          buttons: ['Cancel', 'Open'],
          defaultId: 0,
          cancelId: 0,
        };
        const res =
          win && !win.isDestroyed()
            ? await dialog.showMessageBox(win, opts)
            : await dialog.showMessageBox(opts);
        return res.response === 1;
      } catch {
        return false;
      } finally {
        inflightExternalPrompt = null;
      }
    })();

    inflightExternalPrompt = promptPromise;
    return promptPromise;
  };

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    if (permission === 'openExternal') return false;
    return store.check(requestingOrigin, permission, details?.mediaType);
  });

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const rawUrl = details.requestingUrl || webContents.getURL();
    const origin = normalizePermissionOrigin(rawUrl);
    if (!origin) {
      callback(false);
      return;
    }

    // Handle openExternal strictly: main frame only, dangerous/internal schemes blocked,
    // explicit scheme + URL confirmation prompt, rate-limited, and never persisted.
    if (permission === 'openExternal') {
      if (details.isMainFrame !== true) {
        callback(false);
        return;
      }
      const externalUrl =
        'externalURL' in details && typeof details.externalURL === 'string'
          ? details.externalURL
          : undefined;
      const validated = validateExternalProtocolUrl(externalUrl);
      if (!validated) {
        callback(false);
        return;
      }
      void requestExternalProtocolApproval(origin, validated).then((allowed) =>
        callback(allowed),
      );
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

  const openExternalUrl = async (
    rawSourceUrl: string,
    rawExternalUrl: string,
  ): Promise<boolean> => {
    const origin = normalizePermissionOrigin(rawSourceUrl);
    if (!origin) return false;
    const validated = validateExternalProtocolUrl(rawExternalUrl);
    if (!validated) return false;
    const allowed = await requestExternalProtocolApproval(origin, validated);
    if (!allowed) return false;
    try {
      await shell.openExternal(validated.url);
      return true;
    } catch {
      return false;
    }
  };

  const revokePermission = (rawOrigin: string, key?: string): boolean => {
    const changed = key ? store.revokePermissionKey(rawOrigin, key) : store.clearOrigin(rawOrigin);
    if (changed) {
      onChange?.();
    }
    return changed;
  };

  return { store, requestOriginPermission, openExternalUrl, revokePermission };
}
