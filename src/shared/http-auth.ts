import { splitDisplayUrlParts } from './url-utils';

export interface HttpAuthChallengeInput {
  url: string;
  isProxy: boolean;
  host: string;
  port: number;
  realm: string;
  scheme: string;
}

export interface HttpAuthPromptInfo {
  isProxy: boolean;
  scheme: string;
  protocol: string;
  subdomain: string;
  domain: string;
  realm: string;
  insecure: boolean;
}

const MAX_REALM_LENGTH = 120;

export function sanitizeAuthRealm(realm: string): string {
  const cleaned = realm
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= MAX_REALM_LENGTH) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_REALM_LENGTH - 1)}…`;
}

export function formatHttpAuthPrompt(input: HttpAuthChallengeInput): HttpAuthPromptInfo {
  const scheme = (input.scheme || 'basic').toLowerCase();
  const realm = sanitizeAuthRealm(input.realm || '');

  if (input.isProxy) {
    const rawHost = input.host.trim();
    const hostPort = input.port > 0 ? `${rawHost}:${input.port}` : rawHost;
    const split = splitDisplayUrlParts(`http://${hostPort}`);
    return {
      isProxy: true,
      scheme,
      protocol: 'proxy',
      subdomain: split?.subdomain ?? '',
      domain: split?.domain ?? hostPort,
      realm,
      insecure: false,
    };
  }

  const split = splitDisplayUrlParts(input.url);
  let protocol = 'https:';
  try {
    protocol = new URL(input.url).protocol;
  } catch {
    protocol = 'http:';
  }

  if (split) {
    return {
      isProxy: false,
      scheme,
      protocol,
      subdomain: split.subdomain,
      domain: split.domain,
      realm,
      insecure: protocol === 'http:',
    };
  }

  const fallbackHost = input.port > 0 ? `${input.host}:${input.port}` : input.host;
  return {
    isProxy: false,
    scheme,
    protocol,
    subdomain: '',
    domain: fallbackHost,
    realm,
    insecure: protocol === 'http:',
  };
}
