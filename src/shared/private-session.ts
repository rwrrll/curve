import crypto from 'node:crypto';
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
  return `ephemeral-${crypto.randomUUID()}`;
}

export function createPrivateUiPartitionName(): string {
  return `ephemeral-ui-${crypto.randomUUID()}`;
}

export function isEphemeralPartition(partition: string): boolean {
  return partition.startsWith('ephemeral-') && !partition.startsWith('persist:');
}

const ALLOWED_FAVICON_MIME_RE =
  /^image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon|bmp|apng)$/i;
export const MAX_ISOLATED_FAVICON_BYTES = 256 * 1024;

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
