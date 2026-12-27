import { parse as parseTld } from 'tldts';
import type { Space, WorkspaceState } from './types';
import { DEFAULT_SEARCH_ENGINE } from './url-utils';

const PRIVATE_SPACE_ACCENT = '#a78bfa';
const PRIVATE_SPACE_SURFACE = '#171324';
const PRIVATE_SPACE_SURFACE_END = '#100d1b';
const DEFAULT_SIDEBAR_WIDTH = 244;

/**
 * Mints a unique in-memory Chromium session partition name (no `persist:` prefix).
 * Each Private Window and each "New Session" rotation gets its own partition so
 * concurrent private windows are isolated from normal browsing AND from each other.
 */
export function createPrivatePartitionName(): string {
  return `ephemeral-${globalThis.crypto.randomUUID()}`;
}

export function createPrivateUiPartitionName(): string {
  return `ephemeral-ui-${globalThis.crypto.randomUUID()}`;
}

export function isEphemeralPartition(partition: string): boolean {
  return partition.startsWith('ephemeral-') && !partition.startsWith('persist:');
}

const ALLOWED_FAVICON_MIME_RE =
  /^image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon|bmp|apng)$/i;
export const MAX_ISOLATED_FAVICON_BYTES = 64 * 1024;

export function isPrivateOrLoopbackHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    if (mapped.includes('.')) {
      return isPrivateOrLoopbackHost(mapped);
    }
    const hexParts = mapped.split(':');
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0] ?? '', 16);
      const lo = Number.parseInt(hexParts[1] ?? '', 16);
      if (Number.isInteger(hi) && Number.isInteger(lo)) {
        return isPrivateOrLoopbackHost(
          `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`,
        );
      }
    }
    return true;
  }

  // IPv6 Unique Local (fc00::/7) and Link-Local (fe80::/10)
  if (host.includes(':')) {
    const firstHextet = Number.parseInt(host.split(':')[0] || '0', 16);
    if (!Number.isInteger(firstHextet)) return true;
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10
    return false;
  }

  // IPv4 literals
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }

  return false;
}

/**
 * Validates whether a main-process favicon fetch is permitted for a given tab URL:
 * - http(s) only, no control chars
 * - no HTTPS -> HTTP mixed-content downgrade
 * - loopback/private/link-local targets allowed ONLY when exact same origin as tabUrl
 * - public targets restricted to same origin or same registrable domain (eTLD+1)
 */
export function isAllowedFaviconFetchUrl(faviconUrl: string, tabUrl: string): boolean {
  if (
    !faviconUrl ||
    !tabUrl ||
    /[\u0000-\u001f\u007f]/.test(faviconUrl) ||
    /[\u0000-\u001f\u007f]/.test(tabUrl)
  ) {
    return false;
  }

  let fav: URL;
  let tab: URL;
  try {
    fav = new URL(faviconUrl.trim());
    tab = new URL(tabUrl.trim());
  } catch {
    return false;
  }

  if (
    (fav.protocol !== 'http:' && fav.protocol !== 'https:') ||
    (tab.protocol !== 'http:' && tab.protocol !== 'https:')
  ) {
    return false;
  }

  // Never downgrade an HTTPS page to a plaintext HTTP favicon fetch
  if (tab.protocol === 'https:' && fav.protocol === 'http:') {
    return false;
  }

  if (fav.origin === tab.origin) {
    return true;
  }

  // Never allow cross-origin fetches to loopback, link-local, or private network hosts
  if (isPrivateOrLoopbackHost(fav.hostname)) {
    return false;
  }

  const favTld = parseTld(fav.hostname, { allowPrivateDomains: true });
  const tabTld = parseTld(tab.hostname, { allowPrivateDomains: true });
  if (!favTld.domain || !tabTld.domain || favTld.isIp || tabTld.isIp) {
    return false;
  }

  return favTld.domain === tabTld.domain;
}

export function normalizeFaviconMimeType(contentType: string | null | undefined): string | null {
  if (!contentType) return null;
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_FAVICON_MIME_RE.test(mime)) return null;
  return mime === 'image/jpg' ? 'image/jpeg' : mime;
}

export function isSafeInlineFaviconDataUri(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ISOLATED_FAVICON_BYTES * 2) return false;
  const match = /^data:([^;,]+)(?:;charset=[^;,]+)?(;base64)?,/i.exec(trimmed);
  if (!match?.[1]) return false;
  return normalizeFaviconMimeType(match[1]) !== null;
}

/**
 * Reads a Web ReadableStream incrementally while enforcing a strict byte ceiling.
 * Cancels the stream and invokes `onLimitExceeded` immediately when exceeded,
 * preventing unbounded memory buffering on chunked or spoofed Content-Length responses.
 */
export async function readBoundedStream(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  onLimitExceeded?: () => void,
): Promise<Uint8Array | null> {
  if (!body || maxBytes <= 0) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      total += value.byteLength;
      if (total > maxBytes) {
        onLimitExceeded?.();
        try {
          await reader.cancel();
        } catch {
          // Ignore stream cancel errors after abort
        }
        return null;
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Lock may already be released after cancel
    }
  }

  if (total === 0) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export function createPrivateWorkspaceState(
  windowNumber: number,
  options?: {
    searchEngineUrl?: string;
    sidebarWidth?: number;
  },
): WorkspaceState {
  const spaceId = `private-space-${windowNumber}`;
  const space: Space = {
    id: spaceId,
    title: `Private #${windowNumber}`,
    theme: {
      accent: PRIVATE_SPACE_ACCENT,
      surface: PRIVATE_SPACE_SURFACE,
      surfaceEnd: PRIVATE_SPACE_SURFACE_END,
      appearance: 'dark',
    },
    pinnedIds: [],
    unpinnedIds: [],
  };

  return {
    version: 1,
    favoriteIds: [],
    spaces: [space],
    items: {},
    activeSpaceId: spaceId,
    activeTabId: null,
    sidebar: {
      width: options?.sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH,
      collapsed: false,
    },
    searchEngineUrl: options?.searchEngineUrl ?? DEFAULT_SEARCH_ENGINE,
    arcPromptDismissed: true,
  };
}

export function countWorkspaceTabs(state: WorkspaceState): number {
  let count = 0;
  for (const item of Object.values(state.items)) {
    if (item.type === 'tab') {
      count += 1;
    }
  }
  return count;
}

/**
 * Resets a private workspace when rotating to a fresh ephemeral Session.
 * - `'close'`: removes all tabs/folders and returns an empty private space.
 * - `'reload'`: preserves tabs/folders so they reload fresh in the new Session.
 */
export function resetPrivateWorkspace(
  state: WorkspaceState,
  action: 'reload' | 'close',
): { state: WorkspaceState; tabIdsToDispose: string[] } {
  const tabIdsToDispose: string[] = [];
  for (const item of Object.values(state.items)) {
    if (item.type === 'tab') {
      tabIdsToDispose.push(item.id);
    }
  }

  if (action === 'reload') {
    const nextItems: WorkspaceState['items'] = {};
    for (const [id, item] of Object.entries(state.items)) {
      if (item.type === 'tab' && item.favicon !== undefined) {
        const { favicon: _clearedFavicon, ...rest } = item;
        nextItems[id] = rest;
      } else {
        nextItems[id] = item;
      }
    }
    return {
      state: {
        ...state,
        items: nextItems,
      },
      tabIdsToDispose,
    };
  }

  const nextSpaces: Space[] = state.spaces.map((space) => {
    const { activeTabId: _removed, ...rest } = space;
    return {
      ...rest,
      pinnedIds: [],
      unpinnedIds: [],
    };
  });

  return {
    state: {
      ...state,
      favoriteIds: [],
      spaces: nextSpaces,
      items: {},
      activeTabId: null,
    },
    tabIdsToDispose,
  };
}
