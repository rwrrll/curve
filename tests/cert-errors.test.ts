import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CertificateExceptionStore,
  describeCertificateError,
  formatCertificateDate,
  formatCertificateErrorPrompt,
  normalizeCertificateErrorCode,
  normalizeCertificateTarget,
  sanitizeCertificateText,
} from '../src/shared/cert-errors';

describe('cert-errors helpers', () => {
  it('normalizes https and wss targets identically while rejecting non-TLS and malformed URLs', () => {
    assert.deepEqual(normalizeCertificateTarget('https://10.0.0.1/network/default'), {
      origin: 'https://10.0.0.1',
      hostPort: '10.0.0.1:443',
    });
    assert.deepEqual(normalizeCertificateTarget('wss://10.0.0.1:443/proxy/network/ws'), {
      origin: 'https://10.0.0.1',
      hostPort: '10.0.0.1:443',
    });
    assert.deepEqual(normalizeCertificateTarget('https://ROUTER.LOCAL:8443/login'), {
      origin: 'https://router.local:8443',
      hostPort: 'router.local:8443',
    });
    assert.deepEqual(normalizeCertificateTarget('wss://router.local:8443/ws'), {
      origin: 'https://router.local:8443',
      hostPort: 'router.local:8443',
    });

    assert.equal(normalizeCertificateTarget('http://10.0.0.1/'), null);
    assert.equal(normalizeCertificateTarget('ws://10.0.0.1/'), null);
    assert.equal(normalizeCertificateTarget('file:///etc/hosts'), null);
    assert.equal(normalizeCertificateTarget('https://10.0.0.1/\nspoof'), null);
    assert.equal(normalizeCertificateTarget(''), null);
  });

  it('normalizes and describes known and unknown Chromium certificate error codes', () => {
    assert.equal(
      normalizeCertificateErrorCode('net::ERR_CERT_AUTHORITY_INVALID'),
      'ERR_CERT_AUTHORITY_INVALID',
    );
    const authInvalid = describeCertificateError('net::ERR_CERT_AUTHORITY_INVALID');
    assert.equal(authInvalid.code, 'ERR_CERT_AUTHORITY_INVALID');
    assert.match(authInvalid.title, /Untrusted Certificate Authority/);
    assert.match(authInvalid.summary, /self-signed/i);

    const nameMismatch = describeCertificateError('ERR_CERT_COMMON_NAME_INVALID');
    assert.match(nameMismatch.title, /Name Mismatch/);

    const fallback = describeCertificateError('net::ERR_CERT_CUSTOM_UNKNOWN');
    assert.equal(fallback.code, 'ERR_CERT_CUSTOM_UNKNOWN');
    assert.equal(fallback.title, 'Untrusted Certificate');
  });

  it('sanitizes control characters, bidi overrides, and formats validity dates safely', () => {
    assert.equal(
      sanitizeCertificateText('UDM\u202eSpoof\u200b\r\nPro\tGateway'),
      'UDMSpoof Pro Gateway',
    );
    assert.equal(formatCertificateDate(1735689600), '2025-01-01');
    assert.equal(formatCertificateDate(0), 'Unknown');
    assert.equal(formatCertificateDate(undefined), 'Unknown');
  });

  it('formats self-signed IP gateway and subdomain certificate prompts cleanly', () => {
    const udmPrompt = formatCertificateErrorPrompt({
      url: 'https://10.0.0.1/login',
      error: 'net::ERR_CERT_AUTHORITY_INVALID',
      certificate: {
        fingerprint: 'sha256/abc123def456',
        subjectName: 'unifi.local',
        issuerName: 'unifi.local',
        subject: { commonName: 'unifi.local', organizations: ['Ubiquiti Inc.'] },
        issuer: { commonName: 'unifi.local', organizations: ['Ubiquiti Inc.'] },
        validStart: 1704067200,
        validExpiry: 1893456000,
      },
    });

    assert.equal(udmPrompt.origin, 'https://10.0.0.1');
    assert.equal(udmPrompt.subdomain, '');
    assert.equal(udmPrompt.domain, '10.0.0.1');
    assert.equal(udmPrompt.errorCode, 'ERR_CERT_AUTHORITY_INVALID');
    assert.equal(udmPrompt.isSelfSigned, true);
    assert.equal(udmPrompt.subject, 'unifi.local (Ubiquiti Inc.)');
    assert.equal(udmPrompt.issuer, 'unifi.local (Ubiquiti Inc.)');
    assert.equal(udmPrompt.validFrom, '2024-01-01');
    assert.equal(udmPrompt.validTo, '2030-01-01');
    assert.equal(udmPrompt.fingerprint, 'sha256/abc123def456');

    const subPrompt = formatCertificateErrorPrompt({
      url: 'https://accounts.google.com.attacker.example:8443/signin',
      error: 'net::ERR_CERT_COMMON_NAME_INVALID',
      certificate: {
        fingerprint: 'sha256/xyz789',
        subjectName: 'attacker.example',
        issuerName: 'Fake CA',
      },
    });
    assert.equal(subPrompt.subdomain, 'accounts.google.com.');
    assert.equal(subPrompt.domain, 'attacker.example:8443');
    assert.equal(subPrompt.isSelfSigned, false);
  });
});

describe('CertificateExceptionStore', () => {
  it('pins accepted exceptions strictly to origin + exact fingerprint across https and wss', () => {
    const store = new CertificateExceptionStore();
    const saved = store.allow('https://10.0.0.1/login', {
      fingerprint: 'sha256/UDM_CERT_FP_1',
      errorCode: 'net::ERR_CERT_AUTHORITY_INVALID',
      subject: 'unifi.local',
      issuer: 'unifi.local',
      acceptedAt: 1000,
    });

    assert.ok(saved);
    assert.equal(saved.origin, 'https://10.0.0.1');
    assert.equal(saved.errorCode, 'ERR_CERT_AUTHORITY_INVALID');

    // Matches same host:443 on both https and wss with exact fingerprint
    assert.equal(store.isAllowed('https://10.0.0.1/proxy/network/api', 'sha256/UDM_CERT_FP_1'), true);
    assert.equal(store.isAllowed('wss://10.0.0.1/proxy/network/wss/s/default/events', 'sha256/UDM_CERT_FP_1'), true);

    // Rejects swapped certificate fingerprint on the same host
    assert.equal(store.isAllowed('https://10.0.0.1/login', 'sha256/MITM_OTHER_FP'), false);
    assert.equal(store.isAllowed('https://10.0.0.1/login', ''), false);

    // Rejects different port or host
    assert.equal(store.isAllowed('https://10.0.0.1:8443/', 'sha256/UDM_CERT_FP_1'), false);
    assert.equal(store.isAllowed('https://10.0.0.2/', 'sha256/UDM_CERT_FP_1'), false);

    // Rejects unpinned or non-TLS allow attempts
    assert.equal(
      store.allow('https://10.0.0.2/', {
        fingerprint: '',
        errorCode: 'ERR_CERT_AUTHORITY_INVALID',
        subject: 'x',
        issuer: 'x',
      }),
      null,
    );
    assert.equal(
      store.allow('http://10.0.0.2/', {
        fingerprint: 'sha256/fp',
        errorCode: 'ERR_CERT_AUTHORITY_INVALID',
        subject: 'x',
        issuer: 'x',
      }),
      null,
    );
  });

  it('supports listing, revoking per origin, and clearing all session exceptions', () => {
    const store = new CertificateExceptionStore();
    store.allow('https://10.0.0.1/', {
      fingerprint: 'sha256/fp1',
      errorCode: 'ERR_CERT_AUTHORITY_INVALID',
      subject: 'udm',
      issuer: 'udm',
    });
    store.allow('https://10.0.0.2:8443/', {
      fingerprint: 'sha256/fp2',
      errorCode: 'ERR_CERT_DATE_INVALID',
      subject: 'nas',
      issuer: 'nas',
    });

    const all = store.getAllByOrigin();
    assert.deepEqual(Object.keys(all).sort(), ['https://10.0.0.1', 'https://10.0.0.2:8443']);
    assert.equal(store.getExceptionForOrigin('https://10.0.0.1/dashboard')?.fingerprint, 'sha256/fp1');

    assert.equal(store.revokeOrigin('https://10.0.0.1/dashboard'), true);
    assert.equal(store.revokeOrigin('https://10.0.0.1/'), false);
    assert.equal(store.isAllowed('https://10.0.0.1/', 'sha256/fp1'), false);
    assert.equal(store.isAllowed('https://10.0.0.2:8443/', 'sha256/fp2'), true);

    store.clear();
    assert.deepEqual(store.getAllByOrigin(), {});
  });
});
