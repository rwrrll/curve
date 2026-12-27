import { createPackage } from '@electron/asar';
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const APP_NAME = 'Curve';
const BINARY_NAME = 'curve';
const DESKTOP_ID = 'curve.desktop';

const args = process.argv.slice(2);
const INSTALL_LOCAL = args.includes('--install');
const MAKE_RELEASE = args.includes('--release');
const SET_DEFAULT = args.includes('--set-default');

function getArgValue(flag) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1];
  return undefined;
}

const OUTPUT_DIR_ARG = getArgValue('--output-dir');
const rootDir = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const electronDistSrc = path.join(rootDir, 'node_modules', 'electron', 'dist');
const releaseDir = path.join(rootDir, 'release');
const arch = process.arch;
const stageDir = OUTPUT_DIR_ARG
  ? path.resolve(OUTPUT_DIR_ARG)
  : path.join(releaseDir, `${BINARY_NAME}-linux-${arch}`);

function buildDesktopEntry(execCommand) {
  return [
    '[Desktop Entry]',
    'Version=1.0',
    `Name=${APP_NAME}`,
    'GenericName=Web Browser',
    'Comment=Minimal Chromium browser with Spaces, vertical tabs, folders, and Ctrl+T command bar',
    `Exec=${execCommand} %U`,
    'Terminal=false',
    'Type=Application',
    `Icon=${BINARY_NAME}`,
    'StartupNotify=true',
    `StartupWMClass=${BINARY_NAME}`,
    'Categories=Network;WebBrowser;',
    'MimeType=text/html;text/xml;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;x-scheme-handler/about;x-scheme-handler/unknown;',
    '',
  ].join('\n');
}

function buildWrapperScript() {
  return `#!/usr/bin/env bash
set -euo pipefail

SELF_PATH="$(readlink -f -- "$0")"
APP_DIR="\${CURVE_HOME:-$(dirname -- "$SELF_PATH")}"

FLAGS=(--class=${BINARY_NAME})

has_flag() {
  local prefix="$1"
  shift
  for arg in "$@"; do
    if [[ "$arg" == "$prefix"* ]]; then
      return 0
    fi
  done
  return 1
}

if [[ -n "\${WAYLAND_DISPLAY:-}" ]] && ! has_flag "--ozone-platform" "$@"; then
  FLAGS+=(--ozone-platform-hint=auto)
fi

# Integrate with system keyring (Secret Service / KWallet) when available so
# Chromium encrypts cookies instead of falling back to the plaintext basic store.
if [[ -n "\${DBUS_SESSION_BUS_ADDRESS:-}" ]] && ! has_flag "--password-store" "$@"; then
  if command -v busctl >/dev/null 2>&1; then
    if busctl --user list 2>/dev/null | grep -q 'org\\.freedesktop\\.secrets'; then
      FLAGS+=(--password-store=gnome-libsecret)
    elif busctl --user list 2>/dev/null | grep -q 'org\\.kde\\.kwalletd6'; then
      FLAGS+=(--password-store=kwallet6)
    elif busctl --user list 2>/dev/null | grep -q 'org\\.kde\\.kwalletd5'; then
      FLAGS+=(--password-store=kwallet5)
    fi
  elif [[ -d /usr/share/omarchy ]] || [[ "\${XDG_CURRENT_DESKTOP:-}" =~ ^(GNOME|Hyprland|sway|river|niri)$ ]]; then
    FLAGS+=(--password-store=gnome-libsecret)
  elif [[ "\${XDG_CURRENT_DESKTOP:-}" =~ KDE ]]; then
    FLAGS+=(--password-store=kwallet6)
  fi
fi

# Optional user flags file (~/.config/curve-flags.conf), matching Arch/Omarchy Chromium conventions.
# Reject positional args and security-weakening Chromium switches.
is_blocked_user_flag() {
  local flag="$1"
  local name="\${flag%%=*}"
  case "$name" in
    --no-sandbox|--disable-gpu-sandbox|--disable-setuid-sandbox|--disable-namespace-sandbox|\
    --disable-web-security|--remote-debugging-port|--remote-debugging-pipe|--remote-allow-origins|\
    --user-data-dir|--load-extension|--disable-extensions-except|--disable-site-isolation-trials|\
    --allow-running-insecure-content|--ignore-certificate-errors|--ignore-certificate-errors-spki-list|\
    --js-flags|--renderer-cmd-prefix|--utility-cmd-prefix|--gpu-launcher)
      return 0
      ;;
  esac
  return 1
}

FLAGS_FILE="\${XDG_CONFIG_HOME:-$HOME/.config}/curve-flags.conf"
if [[ -f "$FLAGS_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="\${line%%#*}"
    line="\${line#"\${line%%[![:space:]]*}"}"
    line="\${line%"\${line##*[![:space:]]}"}"
    if [[ "$line" == --* ]] && ! is_blocked_user_flag "$line"; then
      FLAGS+=("$line")
    fi
  done < "$FLAGS_FILE"
fi

export CHROME_DESKTOP="${DESKTOP_ID}"
exec "$APP_DIR/${BINARY_NAME}" "\${FLAGS[@]}" "$@"
`;
}

function tryExec(cmd, cmdArgs, options = {}) {
  try {
    execFileSync(cmd, cmdArgs, { stdio: 'ignore', ...options });
    return true;
  } catch {
    return false;
  }
}

function setDefaultBrowser() {
  const env = { ...process.env };
  delete env.BROWSER;
  delete env.XDG_CURRENT_DESKTOP;
  try {
    execFileSync('xdg-settings', ['set', 'default-web-browser', DESKTOP_ID], {
      env,
      stdio: 'inherit',
    });
    console.log(`Set ${DESKTOP_ID} as the default web browser.`);
  } catch (err) {
    console.error(
      `Failed to set ${DESKTOP_ID} as default browser via xdg-settings: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }
}

async function ensureElectronBinary() {
  const electronBinSrc = path.join(electronDistSrc, 'electron');
  if (fs.existsSync(electronBinSrc)) {
    return;
  }

  const electronPkgPath = path.join(rootDir, 'node_modules', 'electron', 'package.json');
  if (!fs.existsSync(electronPkgPath)) {
    console.error(`Electron package not found at ${electronPkgPath}. Run \`npm install\` first.`);
    process.exit(1);
  }

  const electronPkg = JSON.parse(fs.readFileSync(electronPkgPath, 'utf8'));
  const checksumsPath = path.join(rootDir, 'node_modules', 'electron', 'checksums.json');
  if (!fs.existsSync(checksumsPath)) {
    console.error(`Electron checksums.json not found at ${checksumsPath}; refusing unverified download.`);
    process.exit(1);
  }
  const checksums = JSON.parse(fs.readFileSync(checksumsPath, 'utf8'));

  console.log(`Electron binary missing (skipped postinstall or Node extract-zip quirk); fetching Electron v${electronPkg.version} for linux-${arch}...`);
  const require = createRequire(import.meta.url);
  const { downloadArtifact } = require(path.join(rootDir, 'node_modules', '@electron', 'get'));
  const zipPath = await downloadArtifact({
    version: electronPkg.version,
    artifactName: 'electron',
    checksums,
    platform: 'linux',
    arch,
  });

  fs.mkdirSync(electronDistSrc, { recursive: true });
  execFileSync('unzip', ['-q', '-o', zipPath, '-d', electronDistSrc], { stdio: 'inherit' });
  fs.writeFileSync(path.join(rootDir, 'node_modules', 'electron', 'path.txt'), 'electron', 'utf8');

  if (!fs.existsSync(electronBinSrc)) {
    console.error(`Failed to extract Electron binary to ${electronBinSrc}.`);
    process.exit(1);
  }
}

async function stageLinuxBundle(destDir) {
  await ensureElectronBinary();

  if (!fs.existsSync(path.join(rootDir, 'dist', 'main', 'index.js'))) {
    console.error('dist/main/index.js not found. Run `npm run build` first.');
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.rmSync(destDir, { recursive: true, force: true });

  console.log(`Staging ${destDir}...`);
  fs.cpSync(electronDistSrc, destDir, { recursive: true, verbatimSymlinks: true });

  const resourcesDir = path.join(destDir, 'resources');
  fs.rmSync(path.join(resourcesDir, 'default_app.asar'), { force: true });
  fs.rmSync(path.join(resourcesDir, 'app'), { recursive: true, force: true });

  const appAsarPath = path.join(resourcesDir, 'app.asar');
  const asarStageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-asar-linux-'));
  try {
    fs.cpSync(path.join(rootDir, 'dist'), path.join(asarStageDir, 'dist'), { recursive: true });

    const runtimePkg = {
      name: pkg.name,
      version: pkg.version,
      main: pkg.main,
    };
    fs.writeFileSync(
      path.join(asarStageDir, 'package.json'),
      `${JSON.stringify(runtimePkg, null, 2)}\n`,
    );

    console.log('Packing app.asar...');
    await createPackage(asarStageDir, appAsarPath);
  } finally {
    fs.rmSync(asarStageDir, { recursive: true, force: true });
  }

  // Rename electron -> curve so app.isPackaged is true and process listings show "curve".
  const electronBin = path.join(destDir, 'electron');
  const appBin = path.join(destDir, BINARY_NAME);
  if (fs.existsSync(electronBin)) {
    fs.renameSync(electronBin, appBin);
    fs.chmodSync(appBin, 0o755);
  }

  console.log(
    'Flipping Electron security fuses (EnableCookieEncryption, OnlyLoadAppFromAsar, disable RunAsNode/NODE_OPTIONS/inspect)...',
  );
  await flipFuses(appBin, {
    version: FuseVersion.V1,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });

  const wrapperPath = path.join(destDir, `${BINARY_NAME}-wrapper`);
  fs.writeFileSync(wrapperPath, buildWrapperScript(), 'utf8');
  fs.chmodSync(wrapperPath, 0o755);

  const shareAppsDir = path.join(destDir, 'share', 'applications');
  const shareSvgDir = path.join(destDir, 'share', 'icons', 'hicolor', 'scalable', 'apps');
  const sharePngDir = path.join(destDir, 'share', 'icons', 'hicolor', '512x512', 'apps');
  fs.mkdirSync(shareAppsDir, { recursive: true });
  fs.mkdirSync(shareSvgDir, { recursive: true });
  fs.mkdirSync(sharePngDir, { recursive: true });

  fs.writeFileSync(path.join(shareAppsDir, DESKTOP_ID), buildDesktopEntry(BINARY_NAME), 'utf8');
  const svgSrc = path.join(rootDir, 'assets', 'icon.svg');
  const pngSrc = path.join(rootDir, 'assets', 'icon-512.png');
  if (fs.existsSync(svgSrc)) {
    fs.copyFileSync(svgSrc, path.join(shareSvgDir, `${BINARY_NAME}.svg`));
  }
  if (fs.existsSync(pngSrc)) {
    fs.copyFileSync(pngSrc, path.join(sharePngDir, `${BINARY_NAME}.png`));
  }

  const licenseSrc = path.join(rootDir, 'LICENSE');
  if (fs.existsSync(licenseSrc)) {
    fs.copyFileSync(licenseSrc, path.join(destDir, 'LICENSE.curve'));
  }

  return destDir;
}

function buildReleaseTarball(stagedDir) {
  const baseName = `${APP_NAME}-${pkg.version}-linux-${arch}`;
  const tarPath = path.join(releaseDir, `${baseName}.tar.gz`);
  const shaPath = `${tarPath}.sha256`;

  fs.mkdirSync(releaseDir, { recursive: true });
  fs.rmSync(tarPath, { force: true });
  fs.rmSync(shaPath, { force: true });

  console.log(`Creating ${tarPath}...`);
  execFileSync('tar', ['-czf', tarPath, '-C', path.dirname(stagedDir), path.basename(stagedDir)]);

  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(tarPath)).digest('hex');
  fs.writeFileSync(shaPath, `${sha256}  ${path.basename(tarPath)}\n`, 'utf8');

  console.log(`Release artifacts:\n  ${tarPath}\n  ${shaPath}`);
  return { tarPath, shaPath, sha256 };
}

function installLocally(stagedDir) {
  const home = os.homedir();
  const xdgDataHome = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const installDir = path.join(home, '.local', 'opt', BINARY_NAME);
  const binDir = path.join(home, '.local', 'bin');
  const binPath = path.join(binDir, BINARY_NAME);
  const appsDir = path.join(xdgDataHome, 'applications');
  const desktopPath = path.join(appsDir, DESKTOP_ID);
  const iconSvgDir = path.join(xdgDataHome, 'icons', 'hicolor', 'scalable', 'apps');
  const iconPngDir = path.join(xdgDataHome, 'icons', 'hicolor', '512x512', 'apps');

  console.log(`Installing to ${installDir}...`);
  fs.mkdirSync(path.dirname(installDir), { recursive: true });
  fs.rmSync(installDir, { recursive: true, force: true });
  fs.cpSync(stagedDir, installDir, { recursive: true, verbatimSymlinks: true });
  fs.rmSync(path.join(installDir, 'share'), { recursive: true, force: true });

  fs.mkdirSync(binDir, { recursive: true });
  fs.rmSync(binPath, { force: true });
  fs.symlinkSync(path.join(installDir, `${BINARY_NAME}-wrapper`), binPath);

  fs.mkdirSync(appsDir, { recursive: true });
  // Use absolute Exec path so launchers/xdg-settings/Omarchy resolve it even if ~/.local/bin isn't in compositor PATH.
  fs.writeFileSync(desktopPath, buildDesktopEntry(binPath), 'utf8');

  fs.mkdirSync(iconSvgDir, { recursive: true });
  fs.mkdirSync(iconPngDir, { recursive: true });
  const svgSrc = path.join(rootDir, 'assets', 'icon.svg');
  const pngSrc = path.join(rootDir, 'assets', 'icon-512.png');
  if (fs.existsSync(svgSrc)) {
    fs.copyFileSync(svgSrc, path.join(iconSvgDir, `${BINARY_NAME}.svg`));
  }
  if (fs.existsSync(pngSrc)) {
    fs.copyFileSync(pngSrc, path.join(iconPngDir, `${BINARY_NAME}.png`));
  }

  tryExec('update-desktop-database', [appsDir]);
  tryExec('gtk-update-icon-cache', ['-f', '-t', path.join(xdgDataHome, 'icons', 'hicolor')]);

  console.log(`Installed:
  App:     ${installDir}
  Binary:  ${binPath}
  Desktop: ${desktopPath}`);

  const pathEntries = (process.env.PATH || '').split(':');
  if (!pathEntries.includes(binDir)) {
    console.log(`\nNote: ${binDir} is not in your PATH. The desktop launcher works without it; add ${binDir} to PATH to run \`curve\` in a shell.`);
  }

  if (!SET_DEFAULT) {
    console.log(
      `\nTo make Curve your default browser (works on Omarchy & standard XDG desktops):\n  env -u BROWSER XDG_CURRENT_DESKTOP= xdg-settings set default-web-browser ${DESKTOP_ID}`
    );
  }
}

async function main() {
  if (process.platform !== 'linux') {
    console.error('Linux packaging requires Linux.');
    process.exit(1);
  }

  if (SET_DEFAULT && !INSTALL_LOCAL && !MAKE_RELEASE && !OUTPUT_DIR_ARG) {
    setDefaultBrowser();
    return;
  }

  const staged = await stageLinuxBundle(stageDir);

  if (MAKE_RELEASE) {
    buildReleaseTarball(staged);
  }

  if (INSTALL_LOCAL) {
    installLocally(staged);
  }

  if (SET_DEFAULT) {
    setDefaultBrowser();
  }
}

await main();
