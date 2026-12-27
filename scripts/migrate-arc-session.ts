import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_ARC_PROFILE = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'Arc',
  'User Data',
  'Default'
);

const DEFAULT_DEST_DIR = process.env.CURVE_DATA_DIR
  ? path.resolve(process.env.CURVE_DATA_DIR)
  : path.join(os.homedir(), 'Library', 'Application Support', 'curve');

const STORAGE_DIRS = ['Local Storage', 'IndexedDB', 'Session Storage', 'WebStorage'] as const;

interface CookieRow {
  creation_utc: number | bigint;
  host_key: string;
  top_frame_site_key: string;
  name: string;
  value: string;
  encrypted_value: Uint8Array | null;
  path: string;
  expires_utc: number | bigint;
  is_secure: number;
  is_httponly: number;
  last_access_utc: number | bigint;
  has_expires: number;
  is_persistent: number;
  priority: number;
  samesite: number;
  source_scheme: number;
  source_port: number;
  last_update_utc: number | bigint;
  source_type: number;
  has_cross_site_ancestor: number;
}

function getArcKeychainPassword(): string {
  const out = execFileSync(
    'security',
    ['find-generic-password', '-w', '-s', 'Arc Safe Storage', '-a', 'Arc'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  return out.trim();
}

function deriveChromeMacKey(password: string): Buffer {
  return crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
}

function decryptCookieValue(encrypted: Uint8Array, key: Buffer, hostKey: string): string | null {
  const buf = Buffer.from(encrypted);
  if (buf.length < 4) return null;
  const prefix = buf.subarray(0, 3).toString('ascii');
  if (prefix !== 'v10' && prefix !== 'v11') {
    return null;
  }

  const iv = Buffer.alloc(16, 0x20);
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
  const decrypted = Buffer.concat([decipher.update(buf.subarray(3)), decipher.final()]);

  // Chromium v24 prepends SHA-256(host_key) (32 bytes) to the plaintext value
  if (decrypted.length >= 32) {
    const expectedHash = crypto.createHash('sha256').update(hostKey, 'utf8').digest();
    if (decrypted.subarray(0, 32).equals(expectedHash)) {
      return decrypted.subarray(32).toString('utf8');
    }
  }

  return decrypted.toString('utf8');
}

function copyDirClean(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, {
    recursive: true,
    filter: (itemPath) => path.basename(itemPath) !== 'LOCK',
  });
}

function backupExisting(destDir: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(destDir, 'backups', `pre-session-migration-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });

  for (const name of ['Cookies', ...STORAGE_DIRS]) {
    const target = path.join(destDir, name);
    if (fs.existsSync(target)) {
      fs.cpSync(target, path.join(backupDir, name), { recursive: true });
    }
  }
  return backupDir;
}

function migrateCookies(arcProfileDir: string, destDir: string, key: Buffer): {
  total: number;
  decrypted: number;
  plaintext: number;
  failed: number;
  inserted: number;
} {
  const srcCookiesPath = path.join(arcProfileDir, 'Cookies');
  const destCookiesPath = path.join(destDir, 'Cookies');

  if (!fs.existsSync(srcCookiesPath)) {
    throw new Error(`Arc Cookies database not found at ${srcCookiesPath}`);
  }
  if (!fs.existsSync(destCookiesPath)) {
    // Copy schema directly from Arc if Curve hasn't created Cookies yet
    fs.copyFileSync(srcCookiesPath, destCookiesPath);
    const initDb = new DatabaseSync(destCookiesPath);
    initDb.exec('DELETE FROM cookies');
    initDb.close();
  }

  // Copy Arc Cookies into a private temporary directory so we never touch Arc's directory
  // or write to a predictable path in shared /tmp (preventing symlink overwrite attacks)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-arc-cookies-'));
  try {
    fs.chmodSync(tmpDir, 0o700);
  } catch {
    // Ignore on filesystems without POSIX permissions
  }
  const tmpFile = path.join(tmpDir, 'Cookies.sqlite');

  let total = 0;
  let decrypted = 0;
  let plaintext = 0;
  let failed = 0;
  let inserted = 0;

  let srcDb: DatabaseSync | null = null;
  let destDb: DatabaseSync | null = null;

  try {
    fs.copyFileSync(srcCookiesPath, tmpFile);
    srcDb = new DatabaseSync(tmpFile, { readOnly: true, readBigInts: true });
    destDb = new DatabaseSync(destCookiesPath);
    const rows = srcDb
      .prepare(
        `SELECT creation_utc, host_key, top_frame_site_key, name, value, encrypted_value,
                path, expires_utc, is_secure, is_httponly, last_access_utc, has_expires,
                is_persistent, priority, samesite, source_scheme, source_port,
                last_update_utc, source_type, has_cross_site_ancestor
         FROM cookies`
      )
      .all() as unknown as CookieRow[];

    total = rows.length;

    const upsert = destDb.prepare(
      `INSERT OR REPLACE INTO cookies (
        creation_utc, host_key, top_frame_site_key, name, value, encrypted_value,
        path, expires_utc, is_secure, is_httponly, last_access_utc, has_expires,
        is_persistent, priority, samesite, source_scheme, source_port,
        last_update_utc, source_type, has_cross_site_ancestor
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?
      )`
    );

    const emptyBlob = new Uint8Array(0);
    destDb.exec('BEGIN TRANSACTION');
    try {
      for (const row of rows) {
        let finalValue = row.value ?? '';
        if (row.encrypted_value && row.encrypted_value.length > 0) {
          try {
            const dec = decryptCookieValue(row.encrypted_value, key, row.host_key);
            if (dec !== null) {
              finalValue = dec;
              decrypted++;
            } else {
              failed++;
              continue;
            }
          } catch {
            failed++;
            continue;
          }
        } else {
          plaintext++;
        }

        upsert.run(
          row.creation_utc,
          row.host_key,
          row.top_frame_site_key,
          row.name,
          finalValue,
          emptyBlob,
          row.path,
          row.expires_utc,
          row.is_secure,
          row.is_httponly,
          row.last_access_utc,
          row.has_expires,
          row.is_persistent,
          row.priority,
          row.samesite,
          row.source_scheme,
          row.source_port,
          row.last_update_utc,
          row.source_type,
          row.has_cross_site_ancestor
        );
        inserted++;
      }
      destDb.exec('COMMIT');
    } catch (err) {
      destDb.exec('ROLLBACK');
      throw err;
    }
  } finally {
    srcDb?.close();
    destDb?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    for (const suffix of ['-journal', '-wal', '-shm']) {
      fs.rmSync(destCookiesPath + suffix, { force: true });
    }
  }

  return { total, decrypted, plaintext, failed, inserted };
}

function main(): void {
  if (process.platform !== 'darwin') {
    console.error('Arc session migration is currently macOS-only.');
    process.exit(1);
  }

  const arcProfileDir = DEFAULT_ARC_PROFILE;
  const destDir = DEFAULT_DEST_DIR;
  fs.mkdirSync(destDir, { recursive: true });

  console.log(`Backing up existing Curve storage...`);
  const backupDir = backupExisting(destDir);
  console.log(`  Backup saved to: ${backupDir}`);

  console.log(`Reading "Arc Safe Storage" from macOS Keychain (approve prompt if shown)...`);
  const password = getArcKeychainPassword();
  const key = deriveChromeMacKey(password);

  console.log(`Decrypting and migrating cookies from Arc...`);
  const cookieStats = migrateCookies(arcProfileDir, destDir, key);
  console.log(
    `  Cookies: ${cookieStats.inserted}/${cookieStats.total} migrated (${cookieStats.decrypted} decrypted, ${cookieStats.plaintext} plaintext, ${cookieStats.failed} skipped)`
  );

  for (const dir of STORAGE_DIRS) {
    const src = path.join(arcProfileDir, dir);
    const dest = path.join(destDir, dir);
    if (fs.existsSync(src)) {
      console.log(`Copying ${dir}...`);
      copyDirClean(src, dest);
    }
  }

  console.log(`\nArc session migration complete -> ${destDir}`);
}

main();
