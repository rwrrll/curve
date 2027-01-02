import { createPackage, getRawHeader } from '@electron/asar';
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { patchMachOFileUuid } from './macho-uuid.mjs';

const APP_NAME = 'Curve';
const BUNDLE_ID = 'com.groovelogic.curve';
const LOCAL_NETWORK_USAGE_DESCRIPTION =
  'Curve needs access to your local network to connect to local routers, gateways, and development servers.';

const HELPER_VARIANTS = [
  { suffix: '', bundleId: `${BUNDLE_ID}.helper` },
  { suffix: ' (GPU)', bundleId: `${BUNDLE_ID}.helper.GPU` },
  { suffix: ' (Plugin)', bundleId: `${BUNDLE_ID}.helper.Plugin` },
  { suffix: ' (Renderer)', bundleId: `${BUNDLE_ID}.helper.Renderer` },
];

const args = process.argv.slice(2);
const INSTALL_TO_APPLICATIONS = args.includes('--install');
const MAKE_ARCHIVE = args.includes('--release');
const NOTARIZE = args.includes('--notarize');

function getArgValue(flag) {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1];
  return undefined;
}

const SIGN_IDENTITY = getArgValue('--sign') || process.env.CODESIGN_IDENTITY || '-';
const KEYCHAIN_PROFILE = getArgValue('--keychain-profile') || process.env.APPLE_NOTARY_PROFILE;
const API_KEY_PATH = getArgValue('--key') || process.env.APPLE_API_KEY_PATH;
const API_KEY_ID = getArgValue('--key-id') || process.env.APPLE_API_KEY_ID;
const API_ISSUER = getArgValue('--issuer') || process.env.APPLE_API_ISSUER;

const rootDir = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const electronAppSrc = path.join(rootDir, 'node_modules', 'electron', 'dist', 'Electron.app');
const entitlementsPath = path.join(rootDir, 'scripts', 'entitlements.mac.plist');
const masterIconPath = path.join(rootDir, 'assets', 'icon-1024.png');
const releaseDir = path.join(rootDir, 'release');
const appBundleDest = path.join(releaseDir, `${APP_NAME}.app`);

function buildIcns(destIcnsPath) {
  if (!fs.existsSync(masterIconPath)) {
    throw new Error(`Master app icon not found at ${masterIconPath}`);
  }

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-icon-'));
  const iconsetDir = path.join(tmpBase, 'AppIcon.iconset');
  fs.mkdirSync(iconsetDir);

  const masterPng = masterIconPath;

  const sizes = [16, 32, 128, 256, 512];
  for (const s of sizes) {
    execFileSync('sips', ['-z', String(s), String(s), masterPng, '--out', path.join(iconsetDir, `icon_${s}x${s}.png`)], {
      stdio: 'ignore',
    });
    const s2 = s * 2;
    execFileSync('sips', ['-z', String(s2), String(s2), masterPng, '--out', path.join(iconsetDir, `icon_${s}x${s}@2x.png`)], {
      stdio: 'ignore',
    });
  }

  execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', destIcnsPath]);
  fs.rmSync(tmpBase, { recursive: true, force: true });
}

function plistSet(plistPath, key, value) {
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plistPath], { stdio: 'ignore' });
  } catch {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, plistPath], { stdio: 'ignore' });
  }
}

function rebrandHelperApps(bundlePath) {
  const frameworksDir = path.join(bundlePath, 'Contents', 'Frameworks');
  if (!fs.existsSync(frameworksDir)) return;

  for (const variant of HELPER_VARIANTS) {
    const oldHelperName = `Electron Helper${variant.suffix}`;
    const newHelperName = `${APP_NAME} Helper${variant.suffix}`;
    const oldHelperApp = path.join(frameworksDir, `${oldHelperName}.app`);
    const newHelperApp = path.join(frameworksDir, `${newHelperName}.app`);

    if (!fs.existsSync(oldHelperApp)) continue;
    fs.renameSync(oldHelperApp, newHelperApp);

    const oldExec = path.join(newHelperApp, 'Contents', 'MacOS', oldHelperName);
    const newExec = path.join(newHelperApp, 'Contents', 'MacOS', newHelperName);
    if (fs.existsSync(oldExec)) {
      fs.renameSync(oldExec, newExec);
    }

    const helperPlist = path.join(newHelperApp, 'Contents', 'Info.plist');
    if (fs.existsSync(helperPlist)) {
      plistSet(helperPlist, 'CFBundleExecutable', `"${newHelperName}"`);
      plistSet(helperPlist, 'CFBundleName', `"${newHelperName}"`);
      plistSet(helperPlist, 'CFBundleDisplayName', `"${newHelperName}"`);
      plistSet(helperPlist, 'CFBundleIdentifier', variant.bundleId);
      plistSet(helperPlist, 'NSLocalNetworkUsageDescription', `"${LOCAL_NETWORK_USAGE_DESCRIPTION}"`);
    }

    if (fs.existsSync(newExec)) {
      const { uuid } = patchMachOFileUuid(newExec, variant.bundleId);
      console.log(`Rebranded ${newHelperName}.app (${variant.bundleId}, LC_UUID=${uuid})`);
    }
  }
}

function codesignBundle(bundlePath, identity) {
  const isDeveloperId = identity !== '-';
  const baseArgs = ['--force', '--sign', identity];
  if (isDeveloperId) {
    baseArgs.push('--timestamp', '--options', 'runtime', '--entitlements', entitlementsPath);
  }

  if (isDeveloperId) {
    // Sign nested frameworks, dylibs, helpers inside-out for Hardened Runtime compliance
    const frameworksDir = path.join(bundlePath, 'Contents', 'Frameworks');
    if (fs.existsSync(frameworksDir)) {
      const entries = fs.readdirSync(frameworksDir);
      // 1. Frameworks first (including inner helpers/libraries via --deep on each framework)
      for (const entry of entries) {
        if (entry.endsWith('.framework')) {
          const fwPath = path.join(frameworksDir, entry);
          // Sign any nested helper executables inside Electron Framework
          const helpersDir = path.join(fwPath, 'Versions', 'A', 'Helpers');
          if (fs.existsSync(helpersDir)) {
            for (const h of fs.readdirSync(helpersDir)) {
              execFileSync('codesign', [...baseArgs, path.join(helpersDir, h)], { stdio: 'inherit' });
            }
          }
          const libsDir = path.join(fwPath, 'Versions', 'A', 'Libraries');
          if (fs.existsSync(libsDir)) {
            for (const lib of fs.readdirSync(libsDir)) {
              if (lib.endsWith('.dylib')) {
                execFileSync('codesign', [...baseArgs, path.join(libsDir, lib)], { stdio: 'inherit' });
              }
            }
          }
          const fwResourcesDir = path.join(fwPath, 'Versions', 'A', 'Resources');
          if (fs.existsSync(fwResourcesDir)) {
            const shipIt = path.join(fwResourcesDir, 'ShipIt');
            if (fs.existsSync(shipIt)) {
              execFileSync('codesign', [...baseArgs, shipIt], { stdio: 'inherit' });
            }
          }
          execFileSync('codesign', [...baseArgs, fwPath], { stdio: 'inherit' });
        }
      }
      // 2. Helper .apps
      for (const entry of entries) {
        if (entry.endsWith('.app')) {
          execFileSync('codesign', [...baseArgs, path.join(frameworksDir, entry)], { stdio: 'inherit' });
        }
      }
    }
    // 3. Outer app bundle
    execFileSync('codesign', [...baseArgs, bundlePath], { stdio: 'inherit' });
  } else {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundlePath], { stdio: 'inherit' });
  }
}

function resolveNotaryAuthArgs() {
  if (KEYCHAIN_PROFILE) {
    return ['--keychain-profile', KEYCHAIN_PROFILE];
  }
  if (API_KEY_PATH && API_KEY_ID && API_ISSUER) {
    if (!fs.existsSync(API_KEY_PATH)) {
      console.error(`Apple API key file not found at ${API_KEY_PATH}`);
      process.exit(1);
    }
    return ['--key', API_KEY_PATH, '--key-id', API_KEY_ID, '--issuer', API_ISSUER];
  }
  console.error(
    'Notarization requires either --keychain-profile <name> (or APPLE_NOTARY_PROFILE) ' +
      'or all of --key <path> (APPLE_API_KEY_PATH), --key-id <id> (APPLE_API_KEY_ID), ' +
      'and --issuer <uuid> (APPLE_API_ISSUER).'
  );
  process.exit(1);
}

function notarizeArtifact(filePath, authArgs) {
  console.log(`Submitting ${filePath} for notarization...`);
  const out = execFileSync('xcrun', ['notarytool', 'submit', filePath, ...authArgs, '--wait'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  process.stdout.write(out);
  if (!/status:\s*Accepted/i.test(out)) {
    throw new Error(`Notarization did not succeed for ${filePath}`);
  }
}

function stapleArtifact(targetPath) {
  console.log(`Stapling notarization ticket to ${targetPath}...`);
  execFileSync('xcrun', ['stapler', 'staple', targetPath], { stdio: 'inherit' });
  execFileSync('xcrun', ['stapler', 'validate', targetPath], { stdio: 'inherit' });
}

function buildReleaseArchives(bundlePath) {
  const arch = process.arch;
  const baseName = `Curve-${pkg.version}-mac-${arch}`;
  const zipPath = path.join(releaseDir, `${baseName}.zip`);
  const dmgPath = path.join(releaseDir, `${baseName}.dmg`);

  fs.rmSync(zipPath, { force: true });
  fs.rmSync(dmgPath, { force: true });

  console.log(`Creating ${zipPath}...`);
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundlePath, zipPath]);

  console.log(`Creating ${dmgPath}...`);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-dmg-'));
  try {
    execFileSync('ditto', [bundlePath, path.join(staging, `${APP_NAME}.app`)]);
    fs.symlinkSync('/Applications', path.join(staging, 'Applications'));
    execFileSync('hdiutil', [
      'create',
      '-volname',
      APP_NAME,
      '-srcfolder',
      staging,
      '-ov',
      '-format',
      'UDZO',
      dmgPath,
    ]);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }

  return { zipPath, dmgPath };
}

async function main() {
  if (process.platform !== 'darwin') {
    console.error('macOS packaging requires macOS.');
    process.exit(1);
  }
  if (!fs.existsSync(electronAppSrc)) {
    console.error(`Electron.app not found at ${electronAppSrc}`);
    process.exit(1);
  }
  if (!fs.existsSync(path.join(rootDir, 'dist', 'main', 'index.js'))) {
    console.error('dist/main/index.js not found. Run `npm run build` first.');
    process.exit(1);
  }

  let notaryAuthArgs = null;
  if (NOTARIZE) {
    if (SIGN_IDENTITY === '-') {
      console.error(
        '--notarize requires a Developer ID signing identity via --sign <identity> or CODESIGN_IDENTITY (cannot use ad-hoc "-").'
      );
      process.exit(1);
    }
    notaryAuthArgs = resolveNotaryAuthArgs();
  }

  fs.mkdirSync(releaseDir, { recursive: true });
  fs.rmSync(appBundleDest, { recursive: true, force: true });

  console.log(`Creating ${appBundleDest}...`);
  execFileSync('ditto', [electronAppSrc, appBundleDest]);

  const resourcesDir = path.join(appBundleDest, 'Contents', 'Resources');
  fs.rmSync(path.join(resourcesDir, 'default_app.asar'), { force: true });
  fs.rmSync(path.join(resourcesDir, 'app'), { recursive: true, force: true });

  const appAsarPath = path.join(resourcesDir, 'app.asar');
  const asarStageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-asar-mac-'));
  try {
    fs.cpSync(path.join(rootDir, 'dist'), path.join(asarStageDir, 'dist'), { recursive: true });

    // Keep name="curve" so userData stays ~/Library/Application Support/curve/
    const runtimePkg = {
      name: pkg.name,
      version: pkg.version,
      main: pkg.main,
    };
    fs.writeFileSync(
      path.join(asarStageDir, 'package.json'),
      JSON.stringify(runtimePkg, null, 2) + '\n',
    );

    console.log('Packing app.asar...');
    await createPackage(asarStageDir, appAsarPath);
  } finally {
    fs.rmSync(asarStageDir, { recursive: true, force: true });
  }

  const rawHeader = getRawHeader(appAsarPath);
  const asarHeaderHash = crypto
    .createHash('sha256')
    .update(rawHeader.headerString)
    .digest('hex');

  console.log('Generating macOS app icon...');
  buildIcns(path.join(resourcesDir, 'electron.icns'));

  // Rename Contents/MacOS/Electron -> Contents/MacOS/Curve so Electron sets app.isPackaged = true
  // (required for Squirrel.Mac autoUpdater) and Activity Monitor displays "Curve".
  const macOsDir = path.join(appBundleDest, 'Contents', 'MacOS');
  const electronBin = path.join(macOsDir, 'Electron');
  const appBin = path.join(macOsDir, APP_NAME);
  if (fs.existsSync(electronBin)) {
    fs.renameSync(electronBin, appBin);
  }
  if (fs.existsSync(appBin)) {
    // Patch Mach-O LC_UUID deterministically from BUNDLE_ID so macOS Sequoia+ Local Network
    // privacy (TN3179) tracks Curve distinctly from other apps sharing stock Electron binaries.
    const { uuid } = patchMachOFileUuid(appBin, BUNDLE_ID);
    console.log(`Patched ${APP_NAME} main executable LC_UUID=${uuid}`);
  }

  console.log('Rebranding macOS helper apps...');
  rebrandHelperApps(appBundleDest);

  console.log('Updating Info.plist...');
  const plistPath = path.join(appBundleDest, 'Contents', 'Info.plist');
  plistSet(plistPath, 'CFBundleExecutable', `"${APP_NAME}"`);
  plistSet(plistPath, 'CFBundleName', `"${APP_NAME}"`);
  plistSet(plistPath, 'CFBundleDisplayName', `"${APP_NAME}"`);
  plistSet(plistPath, 'CFBundleIdentifier', BUNDLE_ID);
  plistSet(plistPath, 'CFBundleVersion', pkg.version);
  plistSet(plistPath, 'CFBundleShortVersionString', pkg.version);
  plistSet(
    plistPath,
    'NSLocalNetworkUsageDescription',
    `"${LOCAL_NETWORK_USAGE_DESCRIPTION}"`,
  );

  // Register http/https URL schemes so macOS lists Curve under Default web browser
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Delete :CFBundleURLTypes', plistPath], {
      stdio: 'ignore',
    });
  } catch {
    // Key didn't exist yet
  }
  const urlTypeCommands = [
    'Add :CFBundleURLTypes array',
    'Add :CFBundleURLTypes:0 dict',
    'Add :CFBundleURLTypes:0:CFBundleURLName string "Web URL"',
    'Add :CFBundleURLTypes:0:CFBundleTypeRole string "Viewer"',
    'Add :CFBundleURLTypes:0:CFBundleURLSchemes array',
    'Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string "http"',
    'Add :CFBundleURLTypes:0:CFBundleURLSchemes:1 string "https"',
  ];
  for (const cmd of urlTypeCommands) {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', cmd, plistPath], { stdio: 'ignore' });
  }

  // Embed ASAR header SHA-256 hash into Info.plist for ElectronAsarIntegrity validation
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Delete :ElectronAsarIntegrity', plistPath], {
      stdio: 'ignore',
    });
  } catch {
    // Key didn't exist yet
  }
  const asarIntegrityCommands = [
    'Add :ElectronAsarIntegrity dict',
    'Add :ElectronAsarIntegrity:Resources/app.asar dict',
    'Add :ElectronAsarIntegrity:Resources/app.asar:algorithm string SHA256',
    `Add :ElectronAsarIntegrity:Resources/app.asar:hash string ${asarHeaderHash}`,
  ];
  for (const cmd of asarIntegrityCommands) {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', cmd, plistPath], { stdio: 'ignore' });
  }

  console.log(
    'Flipping Electron security fuses (EnableCookieEncryption, OnlyLoadAppFromAsar, ASAR integrity, disable RunAsNode/NODE_OPTIONS/inspect)...',
  );
  await flipFuses(appBundleDest, {
    version: FuseVersion.V1,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  });

  console.log(`Codesigning app bundle with identity: ${SIGN_IDENTITY}`);
  codesignBundle(appBundleDest, SIGN_IDENTITY);
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appBundleDest], {
    stdio: 'inherit',
  });

  if (NOTARIZE) {
    const notaryTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-notary-'));
    const notaryZipPath = path.join(notaryTmpDir, `${APP_NAME}.zip`);
    try {
      console.log(`Creating temporary notarization archive ${notaryZipPath}...`);
      execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appBundleDest, notaryZipPath]);
      notarizeArtifact(notaryZipPath, notaryAuthArgs);
      stapleArtifact(appBundleDest);
    } finally {
      fs.rmSync(notaryTmpDir, { recursive: true, force: true });
    }
  }

  if (MAKE_ARCHIVE) {
    const { zipPath, dmgPath } = buildReleaseArchives(appBundleDest);
    if (NOTARIZE) {
      console.log(`Codesigning ${dmgPath}...`);
      execFileSync('codesign', ['--force', '--sign', SIGN_IDENTITY, '--timestamp', dmgPath], {
        stdio: 'inherit',
      });
      notarizeArtifact(dmgPath, notaryAuthArgs);
      stapleArtifact(dmgPath);
    }
    const manifestPath = path.join(path.dirname(zipPath), 'latest-mac-arm64.json');
    const zipFileName = path.basename(zipPath);
    const manifest = {
      currentRelease: pkg.version,
      releases: [
        {
          version: pkg.version,
          updateTo: {
            version: pkg.version,
            name: `${APP_NAME} ${pkg.version}`,
            pub_date: new Date().toISOString(),
            url: `https://github.com/rwrrll/curve/releases/download/v${pkg.version}/${zipFileName}`,
          },
        },
      ],
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`Release artifacts:\n  ${dmgPath}\n  ${zipPath}\n  ${manifestPath}`);
  }

  if (NOTARIZE) {
    console.log(`Verifying Gatekeeper assessment for ${appBundleDest}...`);
    execFileSync('spctl', ['--assess', '--type', 'execute', '--verbose', appBundleDest], {
      stdio: 'inherit',
    });
  }

  if (INSTALL_TO_APPLICATIONS) {
    const installedPath = path.join('/Applications', `${APP_NAME}.app`);
    console.log(`Installing to ${installedPath}...`);
    fs.rmSync(installedPath, { recursive: true, force: true });
    execFileSync('ditto', [appBundleDest, installedPath]);
    try {
      execFileSync('mdimport', [installedPath], { stdio: 'ignore' });
    } catch {
      // Spotlight will still index /Applications automatically
    }
    console.log(`Installed: ${installedPath}`);
  }
}

await main();
