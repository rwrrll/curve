import type { TabRuntimeState } from './types';

export const DEFAULT_MAX_LIVE_VIEWS = 16;
export const DEFAULT_IDLE_SLEEP_MS = 45 * 60 * 1000;
export const IDLE_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

export interface EvictionInput {
  lruOrder: readonly string[];
  lastActiveAt: ReadonlyMap<string, number>;
  runtime: ReadonlyMap<string, TabRuntimeState>;
  maxLiveViews: number;
  activeTabId: string | null;
  protectedTabId?: string | null;
  now: number;
  idleSleepMs?: number;
}

/**
 * Selects background tabs to unload for both LRU cap enforcement and idle sleeping.
 * Never evicts the active tab, protectedTabId, or any tab currently playing audio.
 */
export function pickEvictionCandidates(input: EvictionInput): string[] {
  const {
    lruOrder,
    lastActiveAt,
    runtime,
    maxLiveViews,
    activeTabId,
    protectedTabId = null,
    now,
    idleSleepMs = DEFAULT_IDLE_SLEEP_MS,
  } = input;

  const isProtected = (tabId: string): boolean => {
    if (tabId === activeTabId || tabId === protectedTabId) return true;
    const rt = runtime.get(tabId);
    return Boolean(rt?.audible);
  };

  const toEvict: string[] = [];
  const evictedSet = new Set<string>();
  let remaining = lruOrder.length;

  // 1. Enforce maxLiveViews using oldest-first LRU order, skipping protected & audible tabs.
  if (remaining > maxLiveViews) {
    for (const tabId of lruOrder) {
      if (remaining <= maxLiveViews) break;
      if (isProtected(tabId)) continue;
      toEvict.push(tabId);
      evictedSet.add(tabId);
      remaining -= 1;
    }
  }

  // 2. Sleep idle background tabs that have not been active for at least idleSleepMs.
  if (idleSleepMs > 0) {
    for (const tabId of lruOrder) {
      if (evictedSet.has(tabId) || isProtected(tabId)) continue;
      const rt = runtime.get(tabId);
      if (rt?.loading) continue;
      const lastUsed = lastActiveAt.get(tabId);
      if (lastUsed !== undefined && now - lastUsed >= idleSleepMs) {
        toEvict.push(tabId);
        evictedSet.add(tabId);
      }
    }
  }

  return toEvict;
}
