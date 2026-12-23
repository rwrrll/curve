import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, autoUpdater, clipboard, dialog, type BrowserWindow } from 'electron';

const REPO = 'rwrrll/curve';
const MAC_UPDATE_FEED_URL =
  `https://github.com/${REPO}/releases/latest/download/latest-mac-arm64.json`;
const LINUX_LATEST_RELEASE_API =
  `https://api.github.com/repos/${REPO}/releases/latest`;
const LINUX_INSTALL_CMD =
  `curl -fsSL https://raw.githubusercontent.com/${REPO}/main/scripts/install-linux.sh | bash`;

const INITIAL_CHECK_DELAY_MS = 15_000;
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

interface GitHubReleaseResponse {
  tag_name?: string;
  assets?: ReleaseAsset[];
}

let initialized = false;
let manualCheckInFlight = false;
let checkInProgress = false;
let downloadingUpdate = false;
let lastNotifiedLinuxVersion: string | null = null;
let getParentWindow: () => BrowserWindow | null = () => null;
let notifyStatus: (message: string) => void = () => {};

function parseSemverParts(raw: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(raw.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    const av = pa[i] ?? 0;
    const bv = pb[i] ?? 0;
    if (av !== bv) {
      return av > bv ? 1 : -1;
    }
  }
  return 0;
}

export function selectLinuxReleaseAssets(
  assets: readonly ReleaseAsset[],
  arch: string,
): { tarballUrl: string; sha256Url?: string } | null {
  const suffix = `-linux-${arch}.tar.gz`;
  const tarball = assets.find((a) => a.name.endsWith(suffix));
  if (!tarball) return null;
  const sha = assets.find((a) => a.name === `${tarball.name}.sha256`);
  return {
    tarballUrl: tarball.browser_download_url,
    ...(sha ? { sha256Url: sha.browser_download_url } : {}),
  };
}

function isMacAutoUpdateSupported(): boolean {
  return process.platform === 'darwin' && app.isPackaged;
}

function isLinuxAutoUpdateSupported(): boolean {
  return process.platform === 'linux' && app.isPackaged;
}

function showMessage(opts: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  const win = getParentWindow();
  return win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
}

function isDirWritable(dirPath: string): boolean {
  try {
    fs.accessSync(dirPath, fs.constants.W_OK);
    fs.accessSync(path.dirname(dirPath), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function execFileAsync(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function spawnDetached(cmd: string, args: string[]): boolean {
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function launchLinuxUpdateTerminal(): boolean {
  // omarchy-launch-floating-terminal-with-presentation flattens "$@" with `$*`
  // into `bash -c "omarchy-show-logo; $cmd; ..."` and handles the done prompt.
  if (fs.existsSync('/usr/bin/omarchy-launch-floating-terminal-with-presentation')) {
    return spawnDetached('omarchy-launch-floating-terminal-with-presentation', [
      LINUX_INSTALL_CMD,
    ]);
  }
  const shellCmd = `${LINUX_INSTALL_CMD}; echo; read -n 1 -s -r -p "Press any key to close..."`;
  for (const term of ['xdg-terminal-exec', 'x-terminal-emulator']) {
    if (fs.existsSync(`/usr/bin/${term}`)) {
      return spawnDetached(term, ['bash', '-lc', shellCmd]);
    }
  }
  return false;
}

async function selfUpdateWritableLinuxInstall(
  installDir: string,
  version: string,
  tarballUrl: string,
  sha256Url?: string,
): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-update-'));
  try {
    const tarRes = await fetch(tarballUrl, { redirect: 'follow' });
    if (!tarRes.ok) {
      throw new Error(`Failed to download update (${tarRes.status})`);
    }
    const tarBuf = Buffer.from(await tarRes.arrayBuffer());

    if (!sha256Url) {
      throw new Error('Release is missing a SHA-256 checksum asset; refusing to install');
    }
    const shaRes = await fetch(sha256Url, { redirect: 'follow' });
    if (!shaRes.ok) {
      throw new Error(`Failed to download update checksum (${shaRes.status})`);
    }
    const expected = (await shaRes.text()).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (!/^[a-f0-9]{64}$/.test(expected)) {
      throw new Error('Downloaded update checksum file is empty or malformed');
    }
    const actual = crypto.createHash('sha256').update(tarBuf).digest('hex').toLowerCase();
    if (expected !== actual) {
      throw new Error('Downloaded update checksum verification failed');
    }

    const tarPath = path.join(tmpDir, 'curve.tar.gz');
    fs.writeFileSync(tarPath, tarBuf);
    await execFileAsync('tar', ['-xzf', tarPath, '-C', tmpDir]);

    const stagedDir = path.join(tmpDir, `curve-linux-${process.arch}`);
    if (!fs.existsSync(path.join(stagedDir, 'curve'))) {
      throw new Error('Extracted update archive is missing the curve binary');
    }

    const backupDir = `${installDir}.bak.${Date.now()}`;
    const stagingDest = `${installDir}.new.${Date.now()}`;
    fs.cpSync(stagedDir, stagingDest, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(path.join(stagingDest, 'share'), { recursive: true, force: true });

    fs.renameSync(installDir, backupDir);
    try {
      fs.renameSync(stagingDest, installDir);
    } catch (err) {
      fs.renameSync(backupDir, installDir);
      throw err;
    }
    fs.rmSync(backupDir, { recursive: true, force: true });

    const res = await showMessage({
      type: 'info',
      title: 'Update Ready to Install',
      message: `Curve ${version} has been downloaded.`,
      detail: 'Restart Curve to apply the update. Your spaces and tabs will be preserved.',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (res.response === 0) {
      app.relaunch();
      app.exit(0);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function checkForLinuxUpdates(manual: boolean): Promise<void> {
  if (checkInProgress) return;
  checkInProgress = true;
  try {
    const res = await fetch(LINUX_LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'curve-browser' },
    });
    if (!res.ok) {
      throw new Error(`GitHub API returned ${res.status}`);
    }
    const release = (await res.json()) as GitHubReleaseResponse;
    const latestTag = release.tag_name?.trim();
    if (!latestTag) return;

    if (compareSemver(latestTag, app.getVersion()) <= 0) {
      if (manual) {
        await showMessage({
          type: 'info',
          title: 'Curve is Up to Date',
          message: `Curve ${app.getVersion()} is currently the newest version available.`,
          buttons: ['OK'],
        });
      }
      return;
    }

    if (!manual && lastNotifiedLinuxVersion === latestTag) {
      return;
    }
    lastNotifiedLinuxVersion = latestTag;

    const installDir = path.dirname(process.execPath);
    const assets = selectLinuxReleaseAssets(release.assets ?? [], process.arch);

    if (assets && isDirWritable(installDir)) {
      await selfUpdateWritableLinuxInstall(installDir, latestTag, assets.tarballUrl, assets.sha256Url);
      return;
    }

    const choice = await showMessage({
      type: 'info',
      title: 'Update Available',
      message: `Curve ${latestTag} is available (you are on v${app.getVersion()}).`,
      detail: 'Click “Update Now” to run the Linux/Omarchy installer in a terminal.',
      buttons: ['Update Now', 'Copy Command', 'Later'],
      defaultId: 0,
      cancelId: 2,
    });
    if (choice.response === 0) {
      if (!launchLinuxUpdateTerminal()) {
        clipboard.writeText(LINUX_INSTALL_CMD);
        await showMessage({
          type: 'info',
          title: 'Update Command Copied',
          message: 'Could not launch a terminal automatically. The update command has been copied to your clipboard.',
          detail: LINUX_INSTALL_CMD,
          buttons: ['OK'],
        });
      }
    } else if (choice.response === 1) {
      clipboard.writeText(LINUX_INSTALL_CMD);
    }
  } catch (err) {
    console.warn('[updater] Linux update check failed:', err);
    if (manual) {
      await showMessage({
        type: 'error',
        title: 'Update Check Failed',
        message: 'Could not check for Curve updates.',
        detail: err instanceof Error ? err.message : String(err),
        buttons: ['OK'],
      });
    }
  } finally {
    checkInProgress = false;
  }
}

export function initAutoUpdater(
  getWindow: () => BrowserWindow | null,
  onStatus?: (message: string) => void,
): void {
  getParentWindow = getWindow;
  if (onStatus) {
    notifyStatus = onStatus;
  }
  if (initialized) return;

  if (isLinuxAutoUpdateSupported()) {
    initialized = true;
    const initialTimer = setTimeout(() => {
      void checkForLinuxUpdates(false);
    }, INITIAL_CHECK_DELAY_MS);
    initialTimer.unref();

    const periodicTimer = setInterval(() => {
      void checkForLinuxUpdates(false);
    }, CHECK_INTERVAL_MS);
    periodicTimer.unref();
    return;
  }

  if (!isMacAutoUpdateSupported()) return;
  initialized = true;

  try {
    autoUpdater.setFeedURL({
      url: MAC_UPDATE_FEED_URL,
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
    downloadingUpdate = true;
    if (manualCheckInFlight) {
      notifyStatus('Update found — downloading in the background…');
    }
  });

  autoUpdater.on('update-not-available', () => {
    checkInProgress = false;
    downloadingUpdate = false;
    if (!manualCheckInFlight) return;
    manualCheckInFlight = false;
    void showMessage({
      type: 'info',
      title: 'Curve is Up to Date',
      message: `Curve ${app.getVersion()} is currently the newest version available.`,
      buttons: ['OK'],
    });
  });

  autoUpdater.on('update-downloaded', (_event, _releaseNotes, releaseName) => {
    checkInProgress = false;
    downloadingUpdate = false;
    manualCheckInFlight = false;
    const versionLabel = releaseName || 'a new version';
    void showMessage({
      type: 'info',
      title: 'Update Ready to Install',
      message: `Curve ${versionLabel} has been downloaded.`,
      detail: 'Restart Curve to apply the update. Your spaces and tabs will be preserved.',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 1,
    }).then((res) => {
      if (res.response === 0) {
        autoUpdater.quitAndInstall();
      }
    });
  });

  autoUpdater.on('error', (err) => {
    checkInProgress = false;
    downloadingUpdate = false;
    console.warn('[updater] Update check error:', err.message);
    if (!manualCheckInFlight) return;
    manualCheckInFlight = false;
    void showMessage({
      type: 'error',
      title: 'Update Check Failed',
      message: 'Could not check for Curve updates.',
      detail: err.message,
      buttons: ['OK'],
    });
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
  if (isLinuxAutoUpdateSupported()) {
    void checkForLinuxUpdates(manual);
    return;
  }

  if (!isMacAutoUpdateSupported()) {
    if (manual) {
      void showMessage({
        type: 'info',
        title: 'Updates Unavailable in Dev Mode',
        message: 'Auto-updates are only enabled in packaged builds of Curve.',
        buttons: ['OK'],
      });
    }
    return;
  }

  if (manual) {
    manualCheckInFlight = true;
    notifyStatus(
      downloadingUpdate
        ? 'Downloading update in the background…'
        : 'Checking for updates…',
    );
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
