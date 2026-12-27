import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CookiesSetDetails, Session } from 'electron';
import { getDefaultArcSidebarPath, importArcFromFile } from '../shared/arc-importer';
import type { ArcDetectionInfo } from '../shared/types';

export const DEFAULT_ARC_PROFILE_DIR = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'Arc',
  'User Data',
  'Default'
);

export const ARC_STORAGE_DIRS = [
  'Local Storage',
  'IndexedDB',
  'Session Storage',
  'WebStorage',
] as const;

export interface DecryptedArcCookie {
  hostKey: string;
  name: string;
  value: string;
  path: string;
  expiresUtc: bigint;
  isSecure: boolean;
  isHttpOnly: boolean;
  hasExpires: boolean;
  sameSite: number;
}

interface RawCookieRow {
  host_key: string;
  name: string;
  value: string | null;
  encrypted_value: Uint8Array | null;
  path: string | null;
  expires_utc: bigint | number;
  is_secure: bigint | number;
  is_httponly: bigint | number;
  has_expires: bigint | number;
  samesite: bigint | number;
}

interface PendingArcStorageMigration {
  arcProfileDir: string;
  requestedAt: number;
}

const PENDING_STORAGE_FILENAME = 'pending-arc-storage.json';
const WEBKIT_TO_UNIX_EPOCH_SECONDS = 11644473600;
const COOKIE_IMPORT_BATCH_SIZE = 64;

function getArcKeychainPassword(): string {
  const out = execFileSync(
    '/usr/bin/security',
    ['find-generic-password', '-w', '-s', 'Arc Safe Storage', '-a', 'Arc'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  return out.trim();
}

function copyDirClean(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, {
    recursive: true,
    filter: (itemPath) => path.basename(itemPath) !== 'LOCK',
  });
}

function mapSameSite(sameSite: number): NonNullable<CookiesSetDetails['sameSite']> {
  switch (sameSite) {
    case -1:
      return 'unspecified';
    case 0:
      return 'no_restriction';
    case 1:
      return 'lax';
    case 2:
      return 'strict';
    default:
      return 'unspecified';
  }
}

export function detectArcInstallation(opts?: {
  sidebarPath?: string;
  profileDir?: string;
}): ArcDetectionInfo | null {
  if (
    process.platform !== 'darwin' &&
    opts?.sidebarPath === undefined &&
    opts?.profileDir === undefined
  ) {
    return null;
  }

  const sidebarPath = opts?.sidebarPath ?? getDefaultArcSidebarPath();
  const profileDir = opts?.profileDir ?? DEFAULT_ARC_PROFILE_DIR;

  const hasSidebar = fs.existsSync(sidebarPath);
  const hasCookies = fs.existsSync(path.join(profileDir, 'Cookies'));
  const hasStorage = ARC_STORAGE_DIRS.some((dir) => fs.existsSync(path.join(profileDir, dir)));

  if (!hasSidebar && !hasCookies && !hasStorage) {
    return null;
  }

  const info: ArcDetectionInfo = {
    hasSidebar,
    hasCookies,
    hasStorage,
    sidebarPath,
    profileDir,
  };

  if (hasSidebar) {
    try {
      const { summary } = importArcFromFile(sidebarPath);
      info.spaceCount = summary.spacesImported;
      info.tabCount = summary.totalTabsImported;
      info.folderCount = summary.foldersImported;
    } catch {
      // Leave counts undefined if the sidebar file cannot be parsed
    }
  }

  return info;
}

export function deriveChromeMacKey(password: string): Buffer {
  return crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
}

export function decryptCookieValue(
  encrypted: Uint8Array,
  key: Buffer,
  hostKey: string
): string | null {
  const buf = Buffer.from(encrypted);
  if (buf.length < 4) return null;
  const prefix = buf.subarray(0, 3).toString('ascii');
  if (prefix !== 'v10' && prefix !== 'v11') {
    return null;
  }

  const ciphertext = buf.subarray(3);
  if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) {
    return null;
  }

  const iv = Buffer.alloc(16, 0x20);
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

    // Chromium v24 prepends SHA-256(host_key) (32 bytes) to the plaintext value
    if (decrypted.length >= 32) {
      const expectedHash = crypto.createHash('sha256').update(hostKey, 'utf8').digest();
      if (decrypted.subarray(0, 32).equals(expectedHash)) {
        return decrypted.subarray(32).toString('utf8');
      }
    }

    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function toElectronCookieDetails(cookie: DecryptedArcCookie): CookiesSetDetails | null {
  const cleanHost = cookie.hostKey.replace(/^\./, '');
  if (!cleanHost) return null;

  const isHostPrefix = cookie.name.startsWith('__Host-');
  const isSecurePrefix = cookie.name.startsWith('__Secure-');
  const secure = isHostPrefix || isSecurePrefix ? true : cookie.isSecure;
  const scheme = secure ? 'https' : 'http';
  const cookiePath = isHostPrefix ? '/' : cookie.path?.startsWith('/') ? cookie.path : '/';
  const url = `${scheme}://${cleanHost}${cookiePath}`;

  let expirationDate: number | undefined;
  if (cookie.hasExpires && cookie.expiresUtc > 0n) {
    const unixSeconds = Number(cookie.expiresUtc) / 1e6 - WEBKIT_TO_UNIX_EPOCH_SECONDS;
    if (!Number.isFinite(unixSeconds) || unixSeconds <= Date.now() / 1000) {
      return null;
    }
    expirationDate = unixSeconds;
  }

  const details: CookiesSetDetails = {
    url,
    name: cookie.name,
    value: cookie.value,
    path: cookiePath,
    secure,
    httpOnly: cookie.isHttpOnly,
    sameSite: mapSameSite(cookie.sameSite),
  };

  if (!isHostPrefix && cookie.hostKey.startsWith('.')) {
    details.domain = cookie.hostKey;
  }

  if (expirationDate !== undefined) {
    details.expirationDate = expirationDate;
  }

  return details;
}

export function decryptArcCookies(arcProfileDir: string = DEFAULT_ARC_PROFILE_DIR): {
  cookies: DecryptedArcCookie[];
  total: number;
  failed: number;
} {
  const srcCookiesPath = path.join(arcProfileDir, 'Cookies');
  if (!fs.existsSync(srcCookiesPath)) {
    throw new Error(`Arc Cookies database not found at ${srcCookiesPath}`);
  }

  const password = getArcKeychainPassword();
  const key = deriveChromeMacKey(password);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-arc-cookies-'));
  try {
    fs.chmodSync(tmpDir, 0o700);
  } catch {
    // Ignore on filesystems without POSIX permissions
  }
  const tmpFile = path.join(tmpDir, 'Cookies.sqlite');

  const cookies: DecryptedArcCookie[] = [];
  let total = 0;
  let failed = 0;

  let srcDb: DatabaseSync | null = null;
  try {
    fs.copyFileSync(srcCookiesPath, tmpFile);
    srcDb = new DatabaseSync(tmpFile, { readOnly: true, readBigInts: true });
    const rows = srcDb
      .prepare(
        `SELECT host_key, name, value, encrypted_value, path, expires_utc,
                is_secure, is_httponly, has_expires, samesite
         FROM cookies`
      )
      .all() as unknown as RawCookieRow[];

    total = rows.length;

    for (const row of rows) {
      let finalValue = row.value ?? '';
      if (row.encrypted_value && row.encrypted_value.length > 0) {
        const dec = decryptCookieValue(row.encrypted_value, key, row.host_key);
        if (dec === null) {
          failed++;
          continue;
        }
        finalValue = dec;
      }

      cookies.push({
        hostKey: row.host_key,
        name: row.name,
        value: finalValue,
        path: row.path ?? '/',
        expiresUtc:
          typeof row.expires_utc === 'bigint' ? row.expires_utc : BigInt(row.expires_utc ?? 0),
        isSecure: Number(row.is_secure) !== 0,
        isHttpOnly: Number(row.is_httponly) !== 0,
        hasExpires: Number(row.has_expires) !== 0,
        sameSite: Number(row.samesite),
      });
    }
  } finally {
    srcDb?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return { cookies, total, failed };
}

export async function importArcCookiesIntoSession(
  ses: Session,
  arcProfileDir: string = DEFAULT_ARC_PROFILE_DIR
): Promise<{ total: number; imported: number; failed: number }> {
  const { cookies, total, failed: decryptFailed } = decryptArcCookies(arcProfileDir);

  const detailsList: CookiesSetDetails[] = [];
  for (const cookie of cookies) {
    const details = toElectronCookieDetails(cookie);
    if (details) {
      detailsList.push(details);
    }
  }

  let imported = 0;
  let failed = decryptFailed;

  for (let i = 0; i < detailsList.length; i += COOKIE_IMPORT_BATCH_SIZE) {
    const batch = detailsList.slice(i, i + COOKIE_IMPORT_BATCH_SIZE);
    const results = await Promise.allSettled(
      batch.map((details) => ses.cookies.set(details))
    );
    for (const result of results) {
      if (result.status === 'fulfilled') {
        imported++;
      } else {
        failed++;
      }
    }
  }

  await ses.cookies.flushStore();

  return { total, imported, failed };
}

export function scheduleArcStorageMigration(
  userDataDir: string,
  arcProfileDir: string = DEFAULT_ARC_PROFILE_DIR
): void {
  fs.mkdirSync(userDataDir, { recursive: true });
  const flagPath = path.join(userDataDir, PENDING_STORAGE_FILENAME);
  const tmpPath = `${flagPath}.${process.pid}.tmp`;
  const payload: PendingArcStorageMigration = {
    arcProfileDir,
    requestedAt: Date.now(),
  };
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, flagPath);
}

export function applyPendingArcStorageMigrationSync(
  userDataDir: string
): { copiedDirs: string[]; backupDir: string } | null {
  const flagPath = path.join(userDataDir, PENDING_STORAGE_FILENAME);
  if (!fs.existsSync(flagPath)) {
    return null;
  }

  let raw: string;
  try {
    raw = fs.readFileSync(flagPath, 'utf8');
  } finally {
    // Immediately remove flag before doing work to prevent crash loops
    fs.rmSync(flagPath, { force: true });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as Partial<PendingArcStorageMigration>).arcProfileDir !== 'string' ||
    !(parsed as PendingArcStorageMigration).arcProfileDir
  ) {
    return null;
  }

  const arcProfileDir = (parsed as PendingArcStorageMigration).arcProfileDir;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(userDataDir, 'backups', `pre-session-migration-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });

  for (const dirName of ARC_STORAGE_DIRS) {
    const existing = path.join(userDataDir, dirName);
    if (fs.existsSync(existing)) {
      fs.cpSync(existing, path.join(backupDir, dirName), { recursive: true });
    }
  }

  const copiedDirs: string[] = [];
  for (const dirName of ARC_STORAGE_DIRS) {
    const src = path.join(arcProfileDir, dirName);
    if (!fs.existsSync(src)) continue;
    copyDirClean(src, path.join(userDataDir, dirName));
    copiedDirs.push(dirName);
  }

  return { copiedDirs, backupDir };
}
