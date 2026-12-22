import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ARC_STORAGE_DIRS,
  applyPendingArcStorageMigrationSync,
  decryptCookieValue,
  deriveChromeMacKey,
  detectArcInstallation,
  scheduleArcStorageMigration,
  toElectronCookieDetails,
  type DecryptedArcCookie,
} from '../src/main/arc-session-migrator';

const WEBKIT_TO_UNIX_EPOCH_SECONDS = 11644473600;

function encryptChromeCookie(
  plaintext: string,
  key: Buffer,
  opts: { prefix?: string; hostKeyForV24?: string } = {}
): Uint8Array {
  const prefix = Buffer.from(opts.prefix ?? 'v10', 'ascii');
  const payload = opts.hostKeyForV24
    ? Buffer.concat([
        crypto.createHash('sha256').update(opts.hostKeyForV24, 'utf8').digest(),
        Buffer.from(plaintext, 'utf8'),
      ])
    : Buffer.from(plaintext, 'utf8');
  const iv = Buffer.alloc(16, 0x20);
  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  return new Uint8Array(Buffer.concat([prefix, encrypted]));
}

function makeCookie(overrides: Partial<DecryptedArcCookie> = {}): DecryptedArcCookie {
  return {
    hostKey: 'example.com',
    name: 'session_id',
    value: 'abc123',
    path: '/',
    expiresUtc: 0n,
    isSecure: true,
    isHttpOnly: true,
    hasExpires: false,
    sameSite: 1,
    ...overrides,
  };
}

function unixSecondsToWebKitUtc(unixSeconds: number): bigint {
  return BigInt(Math.round((unixSeconds + WEBKIT_TO_UNIX_EPOCH_SECONDS) * 1e6));
}

function makeSyntheticArcSidebar(): Record<string, unknown> {
  return {
    sidebar: {
      containers: [
        { global: {} },
        {
          spaces: [
            'space-1',
            {
              id: 'space-1',
              title: 'Work',
              containerIDs: ['pinned', 'pinned-c1', 'unpinned', 'unpinned-c1'],
            },
            'space-2',
            {
              id: 'space-2',
              title: 'Personal',
              containerIDs: ['pinned', 'pinned-c2', 'unpinned', 'unpinned-c2'],
            },
          ],
          items: [
            'pinned-c1',
            {
              id: 'pinned-c1',
              title: null,
              childrenIds: ['folder-1'],
              data: { itemContainer: { containerType: { spaceItems: {} } } },
            },
            'folder-1',
            {
              id: 'folder-1',
              title: 'Docs',
              parentID: 'pinned-c1',
              childrenIds: ['tab-1'],
              data: { list: {} },
            },
            'tab-1',
            {
              id: 'tab-1',
              title: 'API Docs',
              parentID: 'folder-1',
              data: { tab: { savedTitle: 'API Docs', savedURL: 'https://example.com/docs' } },
            },
            'unpinned-c1',
            {
              id: 'unpinned-c1',
              title: null,
              childrenIds: ['tab-2'],
              data: { itemContainer: { containerType: { spaceItems: {} } } },
            },
            'tab-2',
            {
              id: 'tab-2',
              title: 'Dashboard',
              parentID: 'unpinned-c1',
              data: { tab: { savedTitle: 'Dashboard', savedURL: 'https://example.com/app' } },
            },
            'pinned-c2',
            {
              id: 'pinned-c2',
              title: null,
              childrenIds: [],
              data: { itemContainer: { containerType: { spaceItems: {} } } },
            },
            'unpinned-c2',
            {
              id: 'unpinned-c2',
              title: null,
              childrenIds: ['tab-3'],
              data: { itemContainer: { containerType: { spaceItems: {} } } },
            },
            'tab-3',
            {
              id: 'tab-3',
              title: 'News',
              parentID: 'unpinned-c2',
              data: { tab: { savedTitle: 'News', savedURL: 'https://news.example.org/' } },
            },
          ],
        },
      ],
    },
  };
}

describe('decryptCookieValue', () => {
  const key = deriveChromeMacKey('synthetic-test-password');

  it('derives a 16-byte AES-128 key via PBKDF2-HMAC-SHA1', () => {
    assert.equal(key.length, 16);
    const expected = crypto.pbkdf2Sync('synthetic-test-password', 'saltysalt', 1003, 16, 'sha1');
    assert.ok(key.equals(expected));
  });

  it('round-trips v10 cookie with Chromium v24 SHA-256 host prefix', () => {
    const encrypted = encryptChromeCookie('secret-token=42', key, {
      prefix: 'v10',
      hostKeyForV24: '.example.com',
    });
    assert.equal(decryptCookieValue(encrypted, key, '.example.com'), 'secret-token=42');
  });

  it('round-trips v11 cookie with Chromium v24 SHA-256 host prefix', () => {
    const encrypted = encryptChromeCookie('v11-value', key, {
      prefix: 'v11',
      hostKeyForV24: 'app.example.com',
    });
    assert.equal(decryptCookieValue(encrypted, key, 'app.example.com'), 'v11-value');
  });

  it('round-trips v10 cookie without SHA-256 host prefix', () => {
    const encrypted = encryptChromeCookie('legacy-plaintext-cookie', key, {
      prefix: 'v10',
    });
    assert.equal(decryptCookieValue(encrypted, key, '.example.com'), 'legacy-plaintext-cookie');
  });

  it('handles empty cookie value with v24 SHA-256 host prefix', () => {
    const encrypted = encryptChromeCookie('', key, {
      prefix: 'v10',
      hostKeyForV24: 'example.com',
    });
    assert.equal(decryptCookieValue(encrypted, key, 'example.com'), '');
  });

  it('rejects invalid prefixes and malformed buffers', () => {
    const badPrefix = encryptChromeCookie('hello', key, { prefix: 'v12' });
    assert.equal(decryptCookieValue(badPrefix, key, 'example.com'), null);
    assert.equal(decryptCookieValue(new Uint8Array([118, 49, 48]), key, 'example.com'), null);
    assert.equal(decryptCookieValue(Buffer.from('v10short'), key, 'example.com'), null);

    const wrongKey = deriveChromeMacKey('different-password');
    const validForKey = encryptChromeCookie('hello', key, { hostKeyForV24: 'example.com' });
    assert.equal(decryptCookieValue(validForKey, wrongKey, 'example.com'), null);
  });
});

describe('toElectronCookieDetails', () => {
  it('omits domain for host-only cookies and sets domain for leading-dot cookies', () => {
    const hostOnly = toElectronCookieDetails(
      makeCookie({ hostKey: 'app.example.com', isSecure: false, path: '/v1' })
    );
    assert.ok(hostOnly);
    assert.equal(hostOnly.url, 'http://app.example.com/v1');
    assert.equal('domain' in hostOnly, false);

    const domainCookie = toElectronCookieDetails(
      makeCookie({ hostKey: '.example.com', isSecure: true, path: '/auth' })
    );
    assert.ok(domainCookie);
    assert.equal(domainCookie.url, 'https://example.com/auth');
    assert.equal(domainCookie.domain, '.example.com');
  });

  it('returns null for empty or bare-dot hostKey', () => {
    assert.equal(toElectronCookieDetails(makeCookie({ hostKey: '' })), null);
    assert.equal(toElectronCookieDetails(makeCookie({ hostKey: '.' })), null);
  });

  it('enforces __Host- and __Secure- prefix requirements', () => {
    const hostPrefixed = toElectronCookieDetails(
      makeCookie({
        hostKey: '.example.com',
        name: '__Host-csrf',
        path: '/nested',
        isSecure: false,
      })
    );
    assert.ok(hostPrefixed);
    assert.equal(hostPrefixed.url, 'https://example.com/');
    assert.equal(hostPrefixed.path, '/');
    assert.equal(hostPrefixed.secure, true);
    assert.equal('domain' in hostPrefixed, false);

    const securePrefixed = toElectronCookieDetails(
      makeCookie({
        hostKey: '.example.com',
        name: '__Secure-sid',
        path: '/portal',
        isSecure: false,
      })
    );
    assert.ok(securePrefixed);
    assert.equal(securePrefixed.url, 'https://example.com/portal');
    assert.equal(securePrefixed.path, '/portal');
    assert.equal(securePrefixed.secure, true);
    assert.equal(securePrefixed.domain, '.example.com');
  });

  it('maps Chromium sameSite integers to Electron sameSite strings', () => {
    assert.equal(toElectronCookieDetails(makeCookie({ sameSite: -1 }))?.sameSite, 'unspecified');
    assert.equal(toElectronCookieDetails(makeCookie({ sameSite: 0 }))?.sameSite, 'no_restriction');
    assert.equal(toElectronCookieDetails(makeCookie({ sameSite: 1 }))?.sameSite, 'lax');
    assert.equal(toElectronCookieDetails(makeCookie({ sameSite: 2 }))?.sameSite, 'strict');
    assert.equal(toElectronCookieDetails(makeCookie({ sameSite: 99 }))?.sameSite, 'unspecified');
  });

  it('converts future WebKit expiry, filters expired cookies, and omits expirationDate for session cookies', () => {
    const futureUnix = Math.floor(Date.now() / 1000) + 3600;
    const futureDetails = toElectronCookieDetails(
      makeCookie({
        hasExpires: true,
        expiresUtc: unixSecondsToWebKitUtc(futureUnix),
      })
    );
    assert.ok(futureDetails);
    assert.ok(typeof futureDetails.expirationDate === 'number');
    assert.ok(Math.abs(futureDetails.expirationDate - futureUnix) < 1);

    const pastUnix = Math.floor(Date.now() / 1000) - 60;
    const expiredDetails = toElectronCookieDetails(
      makeCookie({
        hasExpires: true,
        expiresUtc: unixSecondsToWebKitUtc(pastUnix),
      })
    );
    assert.equal(expiredDetails, null);

    const sessionDetails = toElectronCookieDetails(
      makeCookie({
        hasExpires: false,
        expiresUtc: unixSecondsToWebKitUtc(futureUnix),
      })
    );
    assert.ok(sessionDetails);
    assert.equal('expirationDate' in sessionDetails, false);
  });
});

describe('detectArcInstallation', () => {
  it('returns null when neither sidebar nor profile artifacts exist', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-arc-detect-empty-'));
    try {
      const result = detectArcInstallation({
        sidebarPath: path.join(tmpDir, 'StorableSidebar.json'),
        profileDir: path.join(tmpDir, 'Default'),
      });
      assert.equal(result, null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detects synthetic sidebar, cookies, and storage with accurate counts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-arc-detect-full-'));
    try {
      const sidebarPath = path.join(tmpDir, 'StorableSidebar.json');
      const profileDir = path.join(tmpDir, 'Default');
      fs.mkdirSync(path.join(profileDir, ARC_STORAGE_DIRS[0]), { recursive: true });
      fs.writeFileSync(path.join(profileDir, 'Cookies'), 'sqlite-placeholder', 'utf8');
      fs.writeFileSync(sidebarPath, JSON.stringify(makeSyntheticArcSidebar()), 'utf8');

      const info = detectArcInstallation({ sidebarPath, profileDir });
      assert.ok(info);
      assert.equal(info.hasSidebar, true);
      assert.equal(info.hasCookies, true);
      assert.equal(info.hasStorage, true);
      assert.equal(info.sidebarPath, sidebarPath);
      assert.equal(info.profileDir, profileDir);
      assert.equal(info.spaceCount, 2);
      assert.equal(info.tabCount, 3);
      assert.equal(info.folderCount, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('gracefully handles malformed sidebar JSON while still reporting detected files', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-arc-detect-badjson-'));
    try {
      const sidebarPath = path.join(tmpDir, 'StorableSidebar.json');
      const profileDir = path.join(tmpDir, 'Default');
      fs.writeFileSync(sidebarPath, '{not valid json', 'utf8');

      const info = detectArcInstallation({ sidebarPath, profileDir });
      assert.ok(info);
      assert.equal(info.hasSidebar, true);
      assert.equal(info.hasCookies, false);
      assert.equal(info.hasStorage, false);
      assert.equal(info.spaceCount, undefined);
      assert.equal(info.tabCount, undefined);
      assert.equal(info.folderCount, undefined);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('scheduleArcStorageMigration + applyPendingArcStorageMigrationSync', () => {
  it('returns null when no pending migration flag exists', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-arc-storage-none-'));
    try {
      assert.equal(applyPendingArcStorageMigrationSync(tmpDir), null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('removes flag, backs up existing storage, skips LOCK files, and copies Arc storage dirs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-arc-storage-run-'));
    try {
      const userDataDir = path.join(tmpDir, 'curve-user-data');
      const arcProfileDir = path.join(tmpDir, 'arc-profile');

      // Existing Curve storage to be backed up
      fs.mkdirSync(path.join(userDataDir, 'Local Storage', 'leveldb'), { recursive: true });
      fs.writeFileSync(
        path.join(userDataDir, 'Local Storage', 'leveldb', 'old.ldb'),
        'previous-curve-data',
        'utf8'
      );

      // Synthetic Arc storage with LOCK files at multiple levels
      fs.mkdirSync(path.join(arcProfileDir, 'Local Storage', 'leveldb'), { recursive: true });
      fs.writeFileSync(
        path.join(arcProfileDir, 'Local Storage', 'leveldb', '000001.ldb'),
        'migrated-local-storage',
        'utf8'
      );
      fs.writeFileSync(path.join(arcProfileDir, 'Local Storage', 'leveldb', 'LOCK'), '', 'utf8');

      fs.mkdirSync(path.join(arcProfileDir, 'IndexedDB', 'https_example.com_0.indexeddb.leveldb'), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(arcProfileDir, 'IndexedDB', 'https_example.com_0.indexeddb.leveldb', 'data.log'),
        'migrated-idb',
        'utf8'
      );
      fs.writeFileSync(
        path.join(arcProfileDir, 'IndexedDB', 'https_example.com_0.indexeddb.leveldb', 'LOCK'),
        '',
        'utf8'
      );

      scheduleArcStorageMigration(userDataDir, arcProfileDir);

      const flagPath = path.join(userDataDir, 'pending-arc-storage.json');
      assert.equal(fs.existsSync(flagPath), true);
      const flagContents = JSON.parse(fs.readFileSync(flagPath, 'utf8')) as Record<string, unknown>;
      assert.deepEqual(Object.keys(flagContents).sort(), ['arcProfileDir', 'requestedAt']);
      assert.equal(flagContents.arcProfileDir, arcProfileDir);

      const result = applyPendingArcStorageMigrationSync(userDataDir);
      assert.ok(result);

      // Flag must be removed immediately
      assert.equal(fs.existsSync(flagPath), false);

      // Copied directories match what existed in Arc profile
      assert.deepEqual(result.copiedDirs, ['Local Storage', 'IndexedDB']);

      // Backup contains previous Curve data
      assert.equal(
        fs.readFileSync(
          path.join(result.backupDir, 'Local Storage', 'leveldb', 'old.ldb'),
          'utf8'
        ),
        'previous-curve-data'
      );

      // Migrated data copied cleanly and old files replaced
      assert.equal(
        fs.readFileSync(
          path.join(userDataDir, 'Local Storage', 'leveldb', '000001.ldb'),
          'utf8'
        ),
        'migrated-local-storage'
      );
      assert.equal(
        fs.existsSync(path.join(userDataDir, 'Local Storage', 'leveldb', 'old.ldb')),
        false
      );
      assert.equal(
        fs.readFileSync(
          path.join(userDataDir, 'IndexedDB', 'https_example.com_0.indexeddb.leveldb', 'data.log'),
          'utf8'
        ),
        'migrated-idb'
      );

      // LOCK files must be skipped
      assert.equal(
        fs.existsSync(path.join(userDataDir, 'Local Storage', 'leveldb', 'LOCK')),
        false
      );
      assert.equal(
        fs.existsSync(
          path.join(userDataDir, 'IndexedDB', 'https_example.com_0.indexeddb.leveldb', 'LOCK')
        ),
        false
      );

      // Second call is a no-op
      assert.equal(applyPendingArcStorageMigrationSync(userDataDir), null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('removes a corrupted flag file and returns null to prevent crash loops', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-arc-storage-corrupt-'));
    try {
      const flagPath = path.join(tmpDir, 'pending-arc-storage.json');
      fs.writeFileSync(flagPath, '{broken json', 'utf8');

      assert.equal(applyPendingArcStorageMigrationSync(tmpDir), null);
      assert.equal(fs.existsSync(flagPath), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
