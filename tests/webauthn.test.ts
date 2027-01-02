import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WorkspaceStore } from '../src/main/store';
import {
  formatWebAuthnAccountOptions,
  formatWebAuthnHost,
  isValidWebAuthnRequestId,
  isWebAuthnEnabled,
  isWebAuthnOperation,
  sanitizeWebAuthnText,
  validateSelectedCredentialId,
} from '../src/shared/webauthn';

describe('WebAuthn helpers', () => {
  it('sanitizes control characters, bidi overrides, and overly long strings', () => {
    const dirty = '  Alice\u202e\u0007\n\t  Smith \u200b ';
    assert.equal(sanitizeWebAuthnText(dirty), 'Alice Smith');

    const long = 'a'.repeat(150);
    const clipped = sanitizeWebAuthnText(long, 20);
    assert.equal(clipped.length, 20);
    assert.ok(clipped.endsWith('…'));
  });

  it('formats and deduplicates discoverable account options cleanly', () => {
    const options = formatWebAuthnAccountOptions([
      {
        credentialId: 'cred-1',
        displayName: 'Richard',
        name: 'richard@example.com',
      },
      {
        credentialId: 'cred-1',
        displayName: 'Duplicate Should Be Ignored',
      },
      {
        credentialId: 'cred-2',
        displayName: 'same@example.com',
        name: 'same@example.com',
      },
      {
        credentialId: 'cred-3',
        name: 'only-name@example.com',
      },
      {
        credentialId: 'cred-4-abcdefghijklmnopqrstuvwxyz',
      },
      {
        credentialId: '   ',
        name: 'empty-id',
      },
    ]);

    assert.deepEqual(options, [
      {
        credentialId: 'cred-1',
        primaryLabel: 'Richard',
        secondaryLabel: 'richard@example.com',
      },
      {
        credentialId: 'cred-2',
        primaryLabel: 'same@example.com',
        secondaryLabel: '',
      },
      {
        credentialId: 'cred-3',
        primaryLabel: 'only-name@example.com',
        secondaryLabel: '',
      },
      {
        credentialId: 'cred-4-abcdefghijklmnopqrstuvwxyz',
        primaryLabel: 'Passkey',
        secondaryLabel: 'cred-4-abcdefghijkl…',
      },
    ]);
  });

  it('validates selected credential IDs against the offered list only', () => {
    const offered = [{ credentialId: 'cred-a' }, { credentialId: 'cred-b' }];
    assert.equal(validateSelectedCredentialId('cred-b', offered), 'cred-b');
    assert.equal(validateSelectedCredentialId('cred-other', offered), null);
    assert.equal(validateSelectedCredentialId('', offered), null);
    assert.equal(validateSelectedCredentialId(null, offered), null);
  });

  it('formats WebAuthn host safely from HTTP/HTTPS URLs only', () => {
    assert.equal(formatWebAuthnHost('https://accounts.google.com/v3/signin'), 'accounts.google.com');
    assert.equal(formatWebAuthnHost('http://localhost:3000/login'), 'localhost:3000');
    assert.equal(formatWebAuthnHost('file:///etc/passwd'), 'this site');
    assert.equal(formatWebAuthnHost('not a url'), 'this site');
    assert.equal(formatWebAuthnHost(undefined), 'this site');
  });

  it('validates request IDs, operations, and enabled flag defaults', () => {
    assert.equal(isValidWebAuthnRequestId('wa_1'), true);
    assert.equal(isValidWebAuthnRequestId('wa-abc_123'), true);
    assert.equal(isValidWebAuthnRequestId(''), false);
    assert.equal(isValidWebAuthnRequestId('bad id!'), false);
    assert.equal(isValidWebAuthnRequestId('x'.repeat(65)), false);

    assert.equal(isWebAuthnOperation('get'), true);
    assert.equal(isWebAuthnOperation('create'), true);
    assert.equal(isWebAuthnOperation('delete'), false);

    assert.equal(isWebAuthnEnabled(undefined), true);
    assert.equal(isWebAuthnEnabled({}), true);
    assert.equal(isWebAuthnEnabled({ webAuthnEnabled: true }), true);
    assert.equal(isWebAuthnEnabled({ webAuthnEnabled: false }), false);
  });
});

describe('WorkspaceStore webAuthnEnabled persistence', () => {
  it('persists and reloads webAuthnEnabled=false cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-webauthn-store-'));
    const filePath = path.join(tmpDir, 'workspace.json');
    try {
      const store = new WorkspaceStore(filePath);
      const { state } = store.load();
      assert.equal(isWebAuthnEnabled(state), true);

      store.saveSync({ ...state, webAuthnEnabled: false });

      const reloaded = new WorkspaceStore(filePath).load().state;
      assert.equal(reloaded.webAuthnEnabled, false);
      assert.equal(isWebAuthnEnabled(reloaded), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
