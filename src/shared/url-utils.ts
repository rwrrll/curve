import { parse as parseTld } from 'tldts';

export const DEFAULT_SEARCH_ENGINE = 'https://www.google.com/search?q=%s';

export interface ResolvedNavigation {
  url: string;
  kind: 'url' | 'search';
  displayLabel: string;
}

const EXPLICIT_SCHEME_RE = /^(?:https?:\/\/|file:\/\/|chrome:\/\/|curve:\/\/|about:|data:|mailto:)/i;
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

export interface DisplayUrlParts {
  subdomain: string;
  domain: string;
  path: string;
}

/**
 * Splits an http(s) URL into subdomain prefix, PSL registrable domain (+ port), and path
 * (including private suffixes such as github.io and regional suffixes such as com.ar)
 * so UI surfaces can always display the true registrable domain + port unclipped.
 */
export function splitDisplayUrlParts(rawUrl: string): DisplayUrlParts | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return null;
    }
    const rawHost = parsed.hostname;
    const port = parsed.port ? `:${parsed.port}` : '';
    const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');

    const tldInfo = parseTld(rawHost, { allowPrivateDomains: true });
    if (tldInfo.isIp || !tldInfo.domain) {
      const displayHost = rawHost.replace(/^www\./i, '');
      return { subdomain: '', domain: `${displayHost}${port}`, path };
    }

    const cleanedSub = (tldInfo.subdomain ?? '').replace(/^www(?:\.|$)/i, '');
    return {
      subdomain: cleanedSub ? `${cleanedSub}.` : '',
      domain: `${tldInfo.domain}${port}`,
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
    if (parsed.protocol === 'curve:') {
      return `curve://${parsed.host}`;
    }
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
    const lower = trimmed.toLowerCase().replace(/\/+$/, '');
    if (lower === 'curve://history') {
      return {
        url: 'curve://history',
        kind: 'url',
        displayLabel: 'History',
      };
    }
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

export type ConnectionSecurityState = 'secure' | 'insecure' | 'neutral';

/**
 * Classifies a tab URL's transport security for address bar indicators.
 */
export function getConnectionSecurityState(rawUrl: string | undefined): ConnectionSecurityState {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return 'neutral';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return 'secure';
    if (parsed.protocol === 'http:') return 'insecure';
    return 'neutral';
  } catch {
    return 'neutral';
  }
}

export function isAllowedTabUrl(rawUrl: string): boolean {
  // Reject control characters (tabs, CR, LF, NUL) that WHATWG URL parsers strip before scheme checks
  if (/[\u0000-\u001f\u007f]/.test(rawUrl)) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower === 'about:blank') return true;
  if (lower === 'curve://history' || lower === 'curve://history/') return true;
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
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) continue;
    try {
      const parsed = new URL(trimmed);
      if (!ALLOWED_TAB_PROTOCOLS[parsed.protocol]) continue;
    } catch {
      continue;
    }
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

/**
 * Returns true if the URL targets a non-loopback local/LAN host (RFC 1918 IPv4,
 * link-local IPv4/IPv6, ULA IPv6, or `.local` mDNS hostname) — the addresses
 * governed by macOS Local Network privacy.
 */
export function isLocalNetworkUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return false;
    }
    if (host.endsWith('.local')) return true;

    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      const c = Number(ipv4[3]);
      const d = Number(ipv4[4]);
      if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
        return false;
      }
      if (a === 10) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 169 && b === 254) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      return false;
    }

    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function formatLoadFailureToast(options: {
  errorCode: number;
  errorDescription: string;
  url: string;
  platform: NodeJS.Platform;
}): string | null {
  // Ignore ERR_ABORTED (-3) which occurs normally on redirects, superseded loads, or user cancel
  if (options.errorCode === -3) return null;
  const host = getDisplayHost(options.url) || options.url;
  const desc = (options.errorDescription || `ERROR_${options.errorCode}`).trim();
  if (
    options.platform === 'darwin' &&
    (options.errorCode === -109 || desc === 'ERR_ADDRESS_UNREACHABLE') &&
    isLocalNetworkUrl(options.url)
  ) {
    return `Can't reach ${host} (${desc}) — allow Curve in macOS Privacy & Security → Local Network`;
  }
  return `Failed to load ${host} (${desc})`;
}
