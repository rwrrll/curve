import { app, autoUpdater, dialog, type BrowserWindow } from 'electron';

const UPDATE_FEED_URL =
  'https://github.com/rwrrll/curve/releases/latest/download/latest-mac-arm64.json';
const INITIAL_CHECK_DELAY_MS = 15_000;
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

let initialized = false;
let manualCheckInFlight = false;
let checkInProgress = false;
let getParentWindow: () => BrowserWindow | null = () => null;

function isAutoUpdateSupported(): boolean {
  return process.platform === 'darwin' && app.isPackaged;
}

export function initAutoUpdater(getWindow: () => BrowserWindow | null): void {
  getParentWindow = getWindow;
  if (initialized || !isAutoUpdateSupported()) return;
  initialized = true;

  try {
    autoUpdater.setFeedURL({
      url: UPDATE_FEED_URL,
      serverType: 'json',
    });
  } catch (err) {
    console.warn('[updater] Failed to configure feed URL:', err);
    return;
  }

  autoUpdater.on('checking-for-update', () => {
    checkInProgress = true;
  });

  autoUpdater.on('update-available', () => {
    // Squirrel.Mac downloads the signed zip automatically in the background
  });

  autoUpdater.on('update-not-available', () => {
    checkInProgress = false;
    if (!manualCheckInFlight) return;
    manualCheckInFlight = false;
    const win = getParentWindow();
    const opts = {
      type: 'info' as const,
      title: 'Curve is Up to Date',
      message: `Curve ${app.getVersion()} is currently the newest version available.`,
      buttons: ['OK'],
    };
    void (win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
  });

  autoUpdater.on('update-downloaded', (_event, _releaseNotes, releaseName) => {
    checkInProgress = false;
    manualCheckInFlight = false;
    const versionLabel = releaseName || 'a new version';
    const win = getParentWindow();
    const opts = {
      type: 'info' as const,
      title: 'Update Ready to Install',
      message: `Curve ${versionLabel} has been downloaded.`,
      detail: 'Restart Curve to apply the update. Your spaces and tabs will be preserved.',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 1,
    };
    const prompt =
      win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
    void prompt.then((res) => {
      if (res.response === 0) {
        autoUpdater.quitAndInstall();
      }
    });
  });

  autoUpdater.on('error', (err) => {
    checkInProgress = false;
    console.warn('[updater] Update check error:', err.message);
    if (!manualCheckInFlight) return;
    manualCheckInFlight = false;
    const win = getParentWindow();
    const opts = {
      type: 'error' as const,
      title: 'Update Check Failed',
      message: 'Could not check for Curve updates.',
      detail: err.message,
      buttons: ['OK'],
    };
    void (win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
  });

  const initialTimer = setTimeout(() => {
    checkForUpdates(false);
  }, INITIAL_CHECK_DELAY_MS);
  initialTimer.unref();

  const periodicTimer = setInterval(() => {
    checkForUpdates(false);
  }, CHECK_INTERVAL_MS);
  periodicTimer.unref();
}

export function checkForUpdates(manual: boolean): void {
  if (!isAutoUpdateSupported()) {
    if (manual) {
      const win = getParentWindow();
      const opts = {
        type: 'info' as const,
        title: 'Updates Unavailable in Dev Mode',
        message: 'Auto-updates are only enabled in packaged macOS builds of Curve.',
        buttons: ['OK'],
      };
      void (win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
    }
    return;
  }

  if (manual) {
    manualCheckInFlight = true;
  }
  if (checkInProgress) return;

  try {
    autoUpdater.checkForUpdates();
  } catch (err) {
    checkInProgress = false;
    if (manual) {
      manualCheckInFlight = false;
      console.warn('[updater] checkForUpdates threw:', err);
    }
  }
}
