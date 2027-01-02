import fs from 'node:fs';
import { clearTimeout, setTimeout } from 'node:timers';
import {
  getDefaultWorkspacePath,
  writeWorkspaceAtomic,
  writeWorkspaceAtomicAsync,
} from '../shared/arc-importer';
import { isSafeInlineFaviconDataUri } from '../shared/private-session';
import type { ArcMigrationSummary, SidebarItem, Space, WorkspaceState } from '../shared/types';
import { DEFAULT_SEARCH_ENGINE } from '../shared/url-utils';
import { createDefaultWorkspace } from '../shared/workspace-ops';

const DEFAULT_SIDEBAR_WIDTH = 244;

interface RawSidebarCandidate {
  width?: unknown;
  collapsed?: unknown;
}

interface RawWorkspaceCandidate {
  version?: unknown;
  favoriteIds?: unknown;
  spaces?: unknown;
  items?: unknown;
  activeSpaceId?: unknown;
  activeTabId?: unknown;
  sidebar?: unknown;
  searchEngineUrl?: unknown;
  arcMigratedAt?: unknown;
  arcSessionMigratedAt?: unknown;
  arcPromptDismissed?: unknown;
  webAuthnEnabled?: unknown;
}

function normalizeWorkspaceState(raw: unknown): WorkspaceState | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }

  const candidate = raw as RawWorkspaceCandidate;

  if (
    candidate.version !== 1 ||
    !Array.isArray(candidate.spaces) ||
    candidate.spaces.length === 0 ||
    typeof candidate.items !== 'object' ||
    candidate.items === null ||
    Array.isArray(candidate.items)
  ) {
    return null;
  }

  const spaces = candidate.spaces as Space[];
  const firstSpace = spaces[0];
  if (
    !firstSpace ||
    typeof firstSpace !== 'object' ||
    typeof firstSpace.id !== 'string' ||
    firstSpace.id.length === 0
  ) {
    return null;
  }

  const rawSidebar =
    typeof candidate.sidebar === 'object' && candidate.sidebar !== null && !Array.isArray(candidate.sidebar)
      ? (candidate.sidebar as RawSidebarCandidate)
      : null;
  const rawWidth = rawSidebar?.width;
  const sidebarWidth =
    typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0
      ? rawWidth
      : DEFAULT_SIDEBAR_WIDTH;
  const sidebarCollapsed = typeof rawSidebar?.collapsed === 'boolean' ? rawSidebar.collapsed : false;

  const searchEngineUrl =
    typeof candidate.searchEngineUrl === 'string' && candidate.searchEngineUrl.trim().length > 0
      ? candidate.searchEngineUrl
      : DEFAULT_SEARCH_ENGINE;

  const favoriteIds = Array.isArray(candidate.favoriteIds)
    ? candidate.favoriteIds.filter((id): id is string => typeof id === 'string')
    : [];

  const hasValidActiveSpace =
    typeof candidate.activeSpaceId === 'string' &&
    spaces.some((space) => space.id === candidate.activeSpaceId);
  const activeSpaceId = hasValidActiveSpace ? (candidate.activeSpaceId as string) : firstSpace.id;

  const activeTabId = typeof candidate.activeTabId === 'string' ? candidate.activeTabId : null;

  const rawItems = candidate.items as Record<string, SidebarItem>;
  const items: Record<string, SidebarItem> = {};
  for (const [id, item] of Object.entries(rawItems)) {
    if (item && item.type === 'tab' && item.favicon !== undefined && !isSafeInlineFaviconDataUri(item.favicon)) {
      const { favicon: _strippedRemoteFavicon, ...rest } = item;
      items[id] = rest;
    } else {
      items[id] = item;
    }
  }

  const state: WorkspaceState = {
    version: 1,
    favoriteIds,
    spaces,
    items,
    activeSpaceId,
    activeTabId,
    sidebar: {
      width: sidebarWidth,
      collapsed: sidebarCollapsed,
    },
    searchEngineUrl,
  };

  if (typeof candidate.arcMigratedAt === 'number' && Number.isFinite(candidate.arcMigratedAt)) {
    state.arcMigratedAt = candidate.arcMigratedAt;
  }
  if (
    typeof candidate.arcSessionMigratedAt === 'number' &&
    Number.isFinite(candidate.arcSessionMigratedAt)
  ) {
    state.arcSessionMigratedAt = candidate.arcSessionMigratedAt;
  }
  if (typeof candidate.arcPromptDismissed === 'boolean') {
    state.arcPromptDismissed = candidate.arcPromptDismissed;
  }
  if (typeof candidate.webAuthnEnabled === 'boolean') {
    state.webAuthnEnabled = candidate.webAuthnEnabled;
  }

  return state;
}

export class WorkspaceStore {
  private readonly filePath: string;
  private debounceTimer: NodeJS.Timeout | null = null;
  private pendingState: WorkspaceState | null = null;
  private writeInFlight = false;
  private saveGeneration = 0;

  constructor(filePath?: string) {
    this.filePath = filePath ?? getDefaultWorkspacePath();
  }

  getFilePath(): string {
    return this.filePath;
  }

  load(): { state: WorkspaceState; autoMigratedSummary: ArcMigrationSummary | null } {
    if (fs.existsSync(this.filePath)) {
      try {
        const rawText = fs.readFileSync(this.filePath, 'utf8');
        const parsed: unknown = JSON.parse(rawText);
        const normalized = normalizeWorkspaceState(parsed);
        if (normalized !== null) {
          return { state: normalized, autoMigratedSummary: null };
        }
      } catch {
        // Fall through to fresh default workspace
      }
    }

    const defaultState = createDefaultWorkspace();
    writeWorkspaceAtomic(this.filePath, defaultState);
    return { state: defaultState, autoMigratedSummary: null };
  }

  saveDebounced(state: WorkspaceState, delayMs = 250): void {
    this.pendingState = state;
    this.saveGeneration += 1;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    const waitMs = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flushAsync();
    }, waitMs);
  }

  private async flushAsync(): Promise<void> {
    if (this.writeInFlight) return;
    this.writeInFlight = true;
    try {
      while (this.pendingState !== null) {
        const latest = this.pendingState;
        const gen = this.saveGeneration;
        this.pendingState = null;
        try {
          await writeWorkspaceAtomicAsync(this.filePath, latest);
        } catch (err) {
          console.error('[WorkspaceStore] Failed to save workspace:', err);
        }
        if (this.saveGeneration !== gen && this.debounceTimer !== null) {
          break;
        }
      }
    } finally {
      this.writeInFlight = false;
    }
  }

  saveSync(state: WorkspaceState): void {
    this.saveGeneration += 1;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingState = null;
    writeWorkspaceAtomic(this.filePath, state);
  }
}
