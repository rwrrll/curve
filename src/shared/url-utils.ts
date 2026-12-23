export const DEFAULT_SEARCH_ENGINE = 'https://www.google.com/search?q=%s';

export interface ResolvedNavigation {
  url: string;
  kind: 'url' | 'search';
  displayLabel: string;
}

const EXPLICIT_SCHEME_RE = /^(?:https?:\/\/|file:\/\/|chrome:\/\/|about:|data:|mailto:)/i;
const LOCALHOST_RE = /^localhost(?::(\d{1,5}))?(?:[/?#].*)?$/i;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?(?:[/?#].*)?$/;
const SINGLE_LABEL_PORT_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?):(\d{1,5})(?:[/?#].*)?$/i;
const HOST_AND_PORT_RE = /^([^:/?#]+)(?::(\d{1,5}))?(?:[/?#].*)?$/;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i;
const ALNUM_RE = /[\p{L}\p{N}]/u;

const MONOGRAM_PALETTE = [
  '#5B6CF9',
  '#E05A47',
  '#2FA67A',
  '#D9822B',
  '#8B5CF6',
  '#2E90D1',
  '#D9468F',
  '#0F9D9A',
  '#C4633B',
  '#4C7CF3',
  '#7A9A2B',
  '#A855C7',
] as const;

function isValidUrl(candidate: string): boolean {
  try {
    new URL(candidate);
    return true;
  } catch {
    return false;
  }
}

function isValidPort(portStr: string | undefined): boolean {
  if (portStr === undefined) {
    return true;
  }
  const port = Number(portStr);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function buildSearchUrl(query: string, searchEngineUrl: string): string {
  const encoded = encodeURIComponent(query);
  if (searchEngineUrl.includes('%s')) {
    return searchEngineUrl.replace('%s', encoded);
  }
  return `${searchEngineUrl}${encoded}`;
}

function isIpv4Input(input: string): boolean {
  const match = IPV4_RE.exec(input);
  if (!match) {
    return false;
  }
  const octets = [match[1], match[2], match[3], match[4]];
  for (const octet of octets) {
    if (octet === undefined) {
      return false;
    }
    const value = Number(octet);
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      return false;
    }
  }
  return isValidPort(match[5]);
}

function isSingleLabelHostWithPort(input: string): boolean {
  const match = SINGLE_LABEL_PORT_RE.exec(input);
  if (!match) {
    return false;
  }
  const host = match[1];
  if (host === undefined || !/[a-z]/i.test(host)) {
    return false;
  }
  return isValidPort(match[2]);
}

function isDomainInput(input: string): boolean {
  const match = HOST_AND_PORT_RE.exec(input);
  if (!match) {
    return false;
  }
  const host = match[1];
  const port = match[2];
  if (host === undefined || !isValidPort(port)) {
    return false;
  }
  if (host.startsWith('.') || host.endsWith('.') || !host.includes('.')) {
    return false;
  }
  const labels = host.split('.');
  if (labels.length < 2) {
    return false;
  }
  for (const label of labels) {
    if (!DOMAIN_LABEL_RE.test(label)) {
      return false;
    }
  }
  const tld = labels[labels.length - 1];
  return tld !== undefined && TLD_RE.test(tld);
}

const TWO_PART_PUBLIC_SUFFIXES: Record<string, true> = {
  'co.uk': true,
  'org.uk': true,
  'gov.uk': true,
  'ac.uk': true,
  'com.au': true,
  'net.au': true,
  'org.au': true,
  'co.nz': true,
  'co.jp': true,
  'ne.jp': true,
  'or.jp': true,
  'com.br': true,
  'com.mx': true,
  'com.cn': true,
  'com.hk': true,
  'com.sg': true,
  'com.tw': true,
  'co.in': true,
  'co.za': true,
  'co.kr': true,
};

export interface DisplayUrlParts {
  subdomain: string;
  domain: string;
  path: string;
}

/**
 * Splits an http(s) URL into subdomain prefix, registrable domain (+ port), and path
 * so UI surfaces can reserve guaranteed space for the registrable domain + port while
 * truncating subdomains and paths independently.
 */
export function splitDisplayUrlParts(rawUrl: string): DisplayUrlParts | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return null;
    }
    const host = parsed.hostname.replace(/^www\./i, '');
    const port = parsed.port ? `:${parsed.port}` : '';
    const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');

    // IPv4, IPv6, or single-label host (e.g. localhost) has no subdomain split
    const isIp = /^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':');
    const labels = host.split('.').filter(Boolean);
    if (isIp || labels.length <= 2) {
      return { subdomain: '', domain: `${host}${port}`, path };
    }

    const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`.toLowerCase();
    const registrableCount = TWO_PART_PUBLIC_SUFFIXES[lastTwo] && labels.length >= 3 ? 3 : 2;
    const subLabels = labels.slice(0, labels.length - registrableCount);
    const regLabels = labels.slice(labels.length - registrableCount);

    return {
      subdomain: subLabels.length > 0 ? `${subLabels.join('.')}.` : '',
      domain: `${regLabels.join('.')}${port}`,
      path,
    };
  } catch {
    return null;
  }
}

export function formatDisplayUrl(rawUrl: string, maxLength = 72): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) return trimmed;
    const host = parsed.hostname.replace(/^www\./i, '');
    const port = parsed.port ? `:${parsed.port}` : '';
    const hostPort = `${host}${port}`;
    const rawPath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');

    // If host+port alone exceeds budget, left-truncate subdomains so registrable domain + port remain visible
    if (hostPort.length >= maxLength) {
      if (maxLength <= 1) return '…';
      return `…${hostPort.slice(hostPort.length - (maxLength - 1))}`;
    }

    if (!rawPath) return hostPort;
    const combined = `${hostPort}${rawPath}`;
    if (combined.length <= maxLength) return combined;

    const remainingForPath = maxLength - hostPort.length - 1;
    if (remainingForPath <= 0) return hostPort;
    return `${hostPort}${rawPath.slice(0, remainingForPath)}…`;
  } catch {
    return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
  }
}

export function getDisplayHost(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.host) {
      return url;
    }
    return parsed.host.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

export function resolveNavigationInput(
  rawInput: string,
  searchEngineUrl: string = DEFAULT_SEARCH_ENGINE,
): ResolvedNavigation {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return {
      url: 'about:blank',
      kind: 'url',
      displayLabel: 'about:blank',
    };
  }

  if (EXPLICIT_SCHEME_RE.test(trimmed)) {
    return {
      url: trimmed,
      kind: 'url',
      displayLabel: getDisplayHost(trimmed),
    };
  }

  if (/\s/.test(trimmed)) {
    return {
      url: buildSearchUrl(trimmed, searchEngineUrl),
      kind: 'search',
      displayLabel: trimmed,
    };
  }

  const localhostMatch = LOCALHOST_RE.exec(trimmed);
  if (localhostMatch && isValidPort(localhostMatch[1])) {
    const candidate = `http://${trimmed}`;
    if (isValidUrl(candidate)) {
      return {
        url: candidate,
        kind: 'url',
        displayLabel: getDisplayHost(candidate),
      };
    }
  }

  if (isIpv4Input(trimmed) || isSingleLabelHostWithPort(trimmed)) {
    const candidate = `http://${trimmed}`;
    if (isValidUrl(candidate)) {
      return {
        url: candidate,
        kind: 'url',
        displayLabel: getDisplayHost(candidate),
      };
    }
  }

  if (isDomainInput(trimmed)) {
    const candidate = `https://${trimmed}`;
    if (isValidUrl(candidate)) {
      return {
        url: candidate,
        kind: 'url',
        displayLabel: getDisplayHost(candidate),
      };
    }
  }

  return {
    url: buildSearchUrl(trimmed, searchEngineUrl),
    kind: 'search',
    displayLabel: trimmed,
  };
}

export function getMonogram(title: string, url: string): string {
  const titleMatch = ALNUM_RE.exec(title.trim());
  if (titleMatch?.[0]) {
    return titleMatch[0].toUpperCase();
  }
  const hostMatch = ALNUM_RE.exec(getDisplayHost(url));
  if (hostMatch?.[0]) {
    return hostMatch[0].toUpperCase();
  }
  return '•';
}

export function getMonogramColor(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = (hash >>> 0) % MONOGRAM_PALETTE.length;
  return MONOGRAM_PALETTE[index] ?? MONOGRAM_PALETTE[0];
}

const ALLOWED_TAB_PROTOCOLS: Record<string, true> = {
  'http:': true,
  'https:': true,
};

export function isAllowedTabUrl(rawUrl: string): boolean {
  // Reject control characters (tabs, CR, LF, NUL) that WHATWG URL parsers strip before scheme checks
  if (/[\u0000-\u001f\u007f]/.test(rawUrl)) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase() === 'about:blank') return true;
  try {
    const parsed = new URL(trimmed);
    return Boolean(ALLOWED_TAB_PROTOCOLS[parsed.protocol]);
  } catch {
    return false;
  }
}

export function extractExternalUrlsFromArgv(argv: readonly string[]): string[] {
  const urls: string[] = [];
  let afterDoubleDash = false;

  for (let i = 1; i < argv.length; i += 1) {
    const raw = argv[i];
    if (!raw) continue;
    if (!afterDoubleDash && raw === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && raw.startsWith('-')) {
      continue;
    }
    const trimmed = raw.trim();
    if (/\s/.test(trimmed)) continue;
    if (!isAllowedTabUrl(trimmed) || trimmed.toLowerCase() === 'about:blank') continue;
    urls.push(trimmed);
  }

  return urls;
}

export function formatWindowTitle(
  tabTitle: string | undefined,
  url: string | undefined,
  appName = 'Curve',
): string {
  const cleanTitle = (tabTitle ?? '').trim();
  let host = '';
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        host = parsed.hostname;
      }
    } catch {
      // Ignore non-URL strings
    }
  }

  if (cleanTitle && host) {
    if (cleanTitle.toLowerCase().includes(host.toLowerCase())) {
      return `${cleanTitle} — ${appName}`;
    }
    return `${cleanTitle} — ${host} — ${appName}`;
  }
  if (cleanTitle) return `${cleanTitle} — ${appName}`;
  if (host) return `${host} — ${appName}`;
  return appName;
}
