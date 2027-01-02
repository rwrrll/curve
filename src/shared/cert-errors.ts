import { splitDisplayUrlParts } from './url-utils';

export interface CertificatePrincipalInput {
  commonName?: string;
  organizations?: string[];
  organizationUnits?: string[];
  locality?: string;
  country?: string;
}

export interface CertificateInput {
  fingerprint?: string;
  subjectName?: string;
  issuerName?: string;
  subject?: CertificatePrincipalInput;
  issuer?: CertificatePrincipalInput;
  validStart?: number;
  validExpiry?: number;
}

export interface CertificateErrorInput {
  url: string;
  error: string;
  certificate: CertificateInput;
}

export interface CertificateErrorPromptInfo {
  url: string;
  origin: string;
  protocol: string;
  subdomain: string;
  domain: string;
  errorCode: string;
  errorTitle: string;
  errorSummary: string;
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  fingerprint: string;
  isSelfSigned: boolean;
}

export interface CertificateExceptionEntry {
  origin: string;
  errorCode: string;
  fingerprint: string;
  subject: string;
  issuer: string;
  acceptedAt: number;
}

export interface NormalizedCertificateTarget {
  origin: string;
  hostPort: string;
}

const MAX_CERT_TEXT_LENGTH = 140;

const ERROR_DESCRIPTIONS: Record<string, { title: string; summary: string }> = {
  ERR_CERT_AUTHORITY_INVALID: {
    title: 'Untrusted Certificate Authority',
    summary:
      'This certificate is self-signed or issued by an untrusted authority (common on local routers, NAS devices, and dev servers).',
  },
  ERR_CERT_COMMON_NAME_INVALID: {
    title: 'Certificate Name Mismatch',
    summary:
      'This certificate was issued for a different hostname or IP address than the one you are connecting to.',
  },
  ERR_CERT_DATE_INVALID: {
    title: 'Expired or Not Yet Valid Certificate',
    summary:
      'This certificate is expired, not yet valid, or your device clock is incorrect.',
  },
  ERR_CERT_REVOKED: {
    title: 'Revoked Certificate',
    summary:
      'The certificate authority has revoked this certificate. It should not be trusted.',
  },
  ERR_CERT_INVALID: {
    title: 'Invalid Certificate',
    summary: 'The server presented a malformed or invalid TLS certificate.',
  },
  ERR_CERT_WEAK_SIGNATURE_ALGORITHM: {
    title: 'Weak Certificate Signature',
    summary: 'This certificate uses an outdated or weak cryptographic signature algorithm.',
  },
  ERR_CERT_WEAK_KEY: {
    title: 'Weak Certificate Key',
    summary: 'This certificate uses a cryptographic key that is too weak to be trusted.',
  },
  ERR_CERT_CONTAINS_ERRORS: {
    title: 'Certificate Contains Errors',
    summary: 'The server certificate contains structural errors and failed validation.',
  },
};

export function sanitizeCertificateText(
  value: string | undefined,
  maxLength = MAX_CERT_TEXT_LENGTH,
): string {
  if (!value) return '';
  const cleaned = value
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength - 1)}…`;
}

export function normalizeCertificateErrorCode(rawError: string | undefined): string {
  const cleaned = sanitizeCertificateText(rawError, 80).replace(/^net::/i, '');
  return cleaned || 'ERR_CERT_INVALID';
}

export function normalizeCertificateFingerprint(fingerprint: string | undefined): string | null {
  if (!fingerprint) return null;
  const cleaned = sanitizeCertificateText(fingerprint, 160);
  if (!cleaned) return null;
  return cleaned;
}

/**
 * Normalizes a TLS URL (`https:` or `wss:`) into a canonical `https://host[:port]` origin
 * and `host:port` key so accepted exceptions cover both HTTPS requests and WebSockets (`wss:`)
 * to the exact same host and port (and never match plaintext `http:` or other schemes).
 */
export function normalizeCertificateTarget(
  rawUrl: string | undefined,
): NormalizedCertificateTarget | null {
  if (!rawUrl || /[\u0000-\u001f\u007f]/.test(rawUrl)) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'wss:') {
      return null;
    }
    if (!parsed.hostname) return null;
    const hostname = parsed.hostname.toLowerCase();
    const port = parsed.port && parsed.port !== '443' ? parsed.port : '';
    const origin = `https://${hostname}${port ? `:${port}` : ''}`;
    const hostPort = `${hostname}:${port || '443'}`;
    return { origin, hostPort };
  } catch {
    return null;
  }
}

export function describeCertificateError(rawError: string | undefined): {
  code: string;
  title: string;
  summary: string;
} {
  const code = normalizeCertificateErrorCode(rawError);
  const known = ERROR_DESCRIPTIONS[code];
  if (known) {
    return { code, ...known };
  }
  return {
    code,
    title: 'Untrusted Certificate',
    summary:
      'Curve could not verify that this server is who it claims to be. Only proceed if you trust this network and device.',
  };
}

export function formatCertificatePrincipal(
  name: string | undefined,
  principal: CertificatePrincipalInput | undefined,
): string {
  const primary = sanitizeCertificateText(principal?.commonName || name);
  const org = sanitizeCertificateText(principal?.organizations?.[0]);
  if (primary && org && primary.toLowerCase() !== org.toLowerCase()) {
    return sanitizeCertificateText(`${primary} (${org})`);
  }
  return primary || org || 'Unknown';
}

export function formatCertificateDate(unixSeconds: number | undefined): string {
  if (typeof unixSeconds !== 'number' || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return 'Unknown';
  }
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) {
    return 'Unknown';
  }
  return date.toISOString().slice(0, 10);
}

export function formatCertificateErrorPrompt(
  input: CertificateErrorInput,
): CertificateErrorPromptInfo {
  const target = normalizeCertificateTarget(input.url);
  const origin = target?.origin ?? sanitizeCertificateText(input.url, 200);
  const split = target ? splitDisplayUrlParts(target.origin) : splitDisplayUrlParts(input.url);
  const { code, title, summary } = describeCertificateError(input.error);

  const subject = formatCertificatePrincipal(
    input.certificate.subjectName,
    input.certificate.subject,
  );
  const issuer = formatCertificatePrincipal(
    input.certificate.issuerName,
    input.certificate.issuer,
  );
  const fingerprint =
    normalizeCertificateFingerprint(input.certificate.fingerprint) ?? 'Unavailable';

  const isSelfSigned =
    subject !== 'Unknown' &&
    issuer !== 'Unknown' &&
    subject.toLowerCase() === issuer.toLowerCase();

  return {
    url: sanitizeCertificateText(input.url, 240),
    origin,
    protocol: 'https:',
    subdomain: split?.subdomain ?? '',
    domain: split?.domain ?? origin,
    errorCode: code,
    errorTitle: title,
    errorSummary: summary,
    subject,
    issuer,
    validFrom: formatCertificateDate(input.certificate.validStart),
    validTo: formatCertificateDate(input.certificate.validExpiry),
    fingerprint,
    isSelfSigned,
  };
}

/**
 * In-memory, per-Session store of user-approved TLS certificate exceptions.
 * Every exception is strictly pinned to both the canonical `https://host[:port]` origin
 * AND the exact certificate fingerprint so a swapped certificate on the same host
 * will never silently inherit an earlier override.
 */
export class CertificateExceptionStore {
  private readonly exceptions = new Map<string, CertificateExceptionEntry>();

  allow(
    rawUrl: string,
    details: {
      fingerprint: string | undefined;
      errorCode: string;
      subject: string;
      issuer: string;
      acceptedAt?: number;
    },
  ): CertificateExceptionEntry | null {
    const target = normalizeCertificateTarget(rawUrl);
    const fingerprint = normalizeCertificateFingerprint(details.fingerprint);
    if (!target || !fingerprint) return null;

    const entry: CertificateExceptionEntry = {
      origin: target.origin,
      errorCode: normalizeCertificateErrorCode(details.errorCode),
      fingerprint,
      subject: sanitizeCertificateText(details.subject) || 'Unknown',
      issuer: sanitizeCertificateText(details.issuer) || 'Unknown',
      acceptedAt: details.acceptedAt ?? Date.now(),
    };
    this.exceptions.set(target.origin, entry);
    return entry;
  }

  isAllowed(rawUrl: string, fingerprint: string | undefined): boolean {
    const target = normalizeCertificateTarget(rawUrl);
    const normalizedFp = normalizeCertificateFingerprint(fingerprint);
    if (!target || !normalizedFp) return false;
    const entry = this.exceptions.get(target.origin);
    if (!entry) return false;
    return entry.fingerprint === normalizedFp;
  }

  getExceptionForOrigin(rawUrl: string | undefined): CertificateExceptionEntry | null {
    const target = normalizeCertificateTarget(rawUrl);
    if (!target) return null;
    const entry = this.exceptions.get(target.origin);
    return entry ? { ...entry } : null;
  }

  revokeOrigin(rawUrl: string | undefined): boolean {
    const target = normalizeCertificateTarget(rawUrl);
    if (!target) return false;
    return this.exceptions.delete(target.origin);
  }

  clear(): void {
    this.exceptions.clear();
  }

  getAllByOrigin(): Record<string, CertificateExceptionEntry> {
    const result: Record<string, CertificateExceptionEntry> = {};
    for (const [origin, entry] of this.exceptions.entries()) {
      result[origin] = { ...entry };
    }
    return result;
  }
}
