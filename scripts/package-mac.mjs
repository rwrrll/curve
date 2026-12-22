import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const APP_NAME = 'Curve';
const BUNDLE_ID = 'com.groovelogic.curve';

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
const releaseDir = path.join(rootDir, 'release');
const appBundleDest = path.join(releaseDir, `${APP_NAME}.app`);

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function generateIconPng(size = 1024) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const half = size / 2;
  const pad = size * 0.095;
  const boxHalf = half - pad;
  const cornerR = size * 0.21;

  for (let y = 0; y < size; y++) {
    const rowOff = y * (size * 4 + 1);
    raw[rowOff] = 0;
    const ny = y / size;
    const dy = Math.abs(y - half);

    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const dx = Math.abs(x - half);

      const qx = Math.max(dx - (boxHalf - cornerR), 0);
      const qy = Math.max(dy - (boxHalf - cornerR), 0);
      const dist = Math.hypot(qx, qy) - cornerR;

      const alpha = Math.max(0, Math.min(1, 0.5 - dist));
      if (alpha <= 0) continue;

      const t = Math.min(1, Math.max(0, 0.15 + nx * 0.45 + ny * 0.55));
      let r = 24 + t * 28;
      let g = 34 + t * 54;
      let b = 58 + t * 82;

      const glow = Math.max(0, 1 - Math.hypot(nx - 0.68, ny - 0.28) * 1.45);
      r += glow * 54;
      g += glow * 108;
      b += glow * 145;

      // Sleek geometric "C" curve emblem with rounded endcaps
      const cx = (x - half) / size;
      const cy = (y - half) / size;
      const R = 0.215;
      const thickness = 0.056;
      const angle = Math.atan2(cy, cx); // -PI..PI
      const gapHalf = 0.72; // open on right side (~82 deg)
      let sdf;
      if (Math.abs(angle) >= gapHalf) {
        sdf = Math.abs(Math.hypot(cx, cy) - R) - thickness;
      } else {
        const cap1x = R * Math.cos(gapHalf);
        const cap1y = R * Math.sin(gapHalf);
        const d1 = Math.hypot(cx - cap1x, cy - cap1y) - thickness;
        const d2 = Math.hypot(cx - cap1x, cy + cap1y) - thickness;
        sdf = Math.min(d1, d2);
      }
      const glyphMask = Math.max(0, Math.min(1, (0.005 - sdf) / 0.01));

      if (glyphMask > 0) {
        r = r * (1 - glyphMask) + 238 * glyphMask;
        g = g * (1 - glyphMask) + 247 * glyphMask;
        b = b * (1 - glyphMask) + 255 * glyphMask;
      }

      if (dist > -4 && dist < 0) {
        const rim = (1 - Math.abs(dist + 2) / 2) * 0.22;
        r += (255 - r) * rim;
        g += (255 - g) * rim;
        b += (255 - b) * rim;
      }

      const px = rowOff + 1 + x * 4;
      raw[px] = Math.min(255, Math.max(0, Math.round(r)));
      raw[px + 1] = Math.min(255, Math.max(0, Math.round(g)));
      raw[px + 2] = Math.min(255, Math.max(0, Math.round(b)));
      raw[px + 3] = Math.round(alpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIcns(destIcnsPath) {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-icon-'));
  const iconsetDir = path.join(tmpBase, 'AppIcon.iconset');
  fs.mkdirSync(iconsetDir);

  const masterPng = path.join(tmpBase, 'icon_1024.png');
  fs.writeFileSync(masterPng, generateIconPng(1024));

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

function main() {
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

  const appDir = path.join(resourcesDir, 'app');
  fs.mkdirSync(appDir, { recursive: true });
  fs.cpSync(path.join(rootDir, 'dist'), path.join(appDir, 'dist'), { recursive: true });

  // Keep name="curve" so userData stays ~/Library/Application Support/curve/
  const runtimePkg = {
    name: pkg.name,
    version: pkg.version,
    main: pkg.main,
  };
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(runtimePkg, null, 2) + '\n');

  console.log('Generating macOS app icon...');
  buildIcns(path.join(resourcesDir, 'electron.icns'));

  console.log('Updating Info.plist...');
  const plistPath = path.join(appBundleDest, 'Contents', 'Info.plist');
  plistSet(plistPath, 'CFBundleName', `"${APP_NAME}"`);
  plistSet(plistPath, 'CFBundleDisplayName', `"${APP_NAME}"`);
  plistSet(plistPath, 'CFBundleIdentifier', BUNDLE_ID);
  plistSet(plistPath, 'CFBundleVersion', pkg.version);
  plistSet(plistPath, 'CFBundleShortVersionString', pkg.version);

  console.log(`Codesigning app bundle with identity: ${SIGN_IDENTITY}`);
  codesignBundle(appBundleDest, SIGN_IDENTITY);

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
    console.log(`Release artifacts:\n  ${dmgPath}\n  ${zipPath}`);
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

main();
