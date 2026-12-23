import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pickEvictionCandidates } from '../src/shared/tab-eviction';
import type { TabRuntimeState } from '../src/shared/types';

function makeRuntime(tabId: string, overrides: Partial<TabRuntimeState> = {}): TabRuntimeState {
  return {
    tabId,
    loaded: true,
    loading: false,
    currentUrl: `https://${tabId}.example`,
    currentTitle: tabId,
    canGoBack: false,
    canGoForward: false,
    audible: false,
    ...overrides,
  };
}

describe('pickEvictionCandidates', () => {
  it('enforces maxLiveViews in LRU order while sparing active, protected, and audible tabs', () => {
    const now = 1_000_000;
    const lruOrder = ['t1', 't2', 't3', 't4', 't5'];
    const lastActiveAt = new Map(lruOrder.map((id, i) => [id, now - (5 - i) * 1000]));
    const runtime = new Map<string, TabRuntimeState>([
      ['t1', makeRuntime('t1', { audible: true })],
      ['t2', makeRuntime('t2')],
      ['t3', makeRuntime('t3')],
      ['t4', makeRuntime('t4')],
      ['t5', makeRuntime('t5')],
    ]);

    const evicted = pickEvictionCandidates({
      lruOrder,
      lastActiveAt,
      runtime,
      maxLiveViews: 3,
      activeTabId: 't5',
      protectedTabId: 't2',
      now,
      idleSleepMs: 60_000,
    });

    // t1 is audible, t2 is protected, t5 is active -> must evict t3 and t4
    assert.deepEqual(evicted, ['t3', 't4']);
  });

  it('sleeps idle background tabs while skipping active, audible, and currently loading tabs', () => {
    const now = 10_000_000;
    const idleSleepMs = 45 * 60 * 1000;
    const lruOrder = ['old-idle', 'old-audible', 'old-loading', 'fresh', 'active-old'];
    const lastActiveAt = new Map<string, number>([
      ['old-idle', now - idleSleepMs - 1000],
      ['old-audible', now - idleSleepMs - 5000],
      ['old-loading', now - idleSleepMs - 5000],
      ['fresh', now - 60_000],
      ['active-old', now - idleSleepMs - 9000],
    ]);
    const runtime = new Map<string, TabRuntimeState>([
      ['old-idle', makeRuntime('old-idle')],
      ['old-audible', makeRuntime('old-audible', { audible: true })],
      ['old-loading', makeRuntime('old-loading', { loading: true })],
      ['fresh', makeRuntime('fresh')],
      ['active-old', makeRuntime('active-old')],
    ]);

    const evicted = pickEvictionCandidates({
      lruOrder,
      lastActiveAt,
      runtime,
      maxLiveViews: 16,
      activeTabId: 'active-old',
      now,
      idleSleepMs,
    });

    assert.deepEqual(evicted, ['old-idle']);
  });
});
