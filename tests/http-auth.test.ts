import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatHttpAuthPrompt, sanitizeAuthRealm } from '../src/shared/http-auth';

describe('http-auth', () => {
  it('formats HTTPS site challenges using PSL subdomain/domain separation', () => {
    const info = formatHttpAuthPrompt({
      url: 'https://accounts.google.com.attacker.example:8443/admin',
      isProxy: false,
      host: 'accounts.google.com.attacker.example',
      port: 8443,
      realm: 'Admin Console',
      scheme: 'Basic',
    });

    assert.equal(info.isProxy, false);
    assert.equal(info.scheme, 'basic');
    assert.equal(info.protocol, 'https:');
    assert.equal(info.subdomain, 'accounts.google.com.');
    assert.equal(info.domain, 'attacker.example:8443');
    assert.equal(info.realm, 'Admin Console');
    assert.equal(info.insecure, false);
  });

  it('flags plaintext HTTP challenges as insecure and formats proxy challenges cleanly', () => {
    const httpInfo = formatHttpAuthPrompt({
      url: 'http://127.0.0.1:8080/private',
      isProxy: false,
      host: '127.0.0.1',
      port: 8080,
      realm: 'Local Dev',
      scheme: 'basic',
    });
    assert.equal(httpInfo.insecure, true);
    assert.equal(httpInfo.domain, '127.0.0.1:8080');

    const proxyInfo = formatHttpAuthPrompt({
      url: 'https://example.com/',
      isProxy: true,
      host: 'corp.proxy.example.co.uk',
      port: 3128,
      realm: 'Corporate Proxy',
      scheme: 'basic',
    });
    assert.equal(proxyInfo.isProxy, true);
    assert.equal(proxyInfo.subdomain, 'corp.proxy.');
    assert.equal(proxyInfo.domain, 'example.co.uk:3128');
    assert.equal(proxyInfo.insecure, false);
  });

  it('sanitizes control characters, bidi overrides, zero-width chars, and truncates overly long realms', () => {
    assert.equal(sanitizeAuthRealm('Line 1\r\nFake Prompt\t\x00  Here'), 'Line 1 Fake Prompt Here');
    assert.equal(
      sanitizeAuthRealm('Safe\u202eEvil\u2066Hidden\u200b\ufeffRealm'),
      'SafeEvilHiddenRealm',
    );
    const longRealm = sanitizeAuthRealm('R'.repeat(200));
    assert.equal(longRealm.length, 120);
    assert.ok(longRealm.endsWith('…'));
  });
});
