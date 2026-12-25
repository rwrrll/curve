const MAX_HISTORY_PER_SPACE = 50;

/**
 * Per-space MRU stack of recently activated tab IDs.
 * Used when closing/unloading the active tab so focus jumps back to the
 * previously active tab without looping on unloaded pinned tabs.
 */
export class TabActivationHistory {
  private readonly stacks = new Map<string, string[]>();

  record(spaceId: string, tabId: string): void {
    const stack = this.stacks.get(spaceId) ?? [];
    const existingIdx = stack.indexOf(tabId);
    if (existingIdx !== -1) {
      stack.splice(existingIdx, 1);
    }
    stack.push(tabId);
    if (stack.length > MAX_HISTORY_PER_SPACE) {
      stack.splice(0, stack.length - MAX_HISTORY_PER_SPACE);
    }
    this.stacks.set(spaceId, stack);
  }

  remove(spaceId: string, tabId: string): void {
    const stack = this.stacks.get(spaceId);
    if (!stack) return;
    const idx = stack.indexOf(tabId);
    if (idx !== -1) {
      stack.splice(idx, 1);
    }
  }

  removeEverywhere(tabId: string): void {
    for (const stack of this.stacks.values()) {
      const idx = stack.indexOf(tabId);
      if (idx !== -1) {
        stack.splice(idx, 1);
      }
    }
  }

  /**
   * Walks backward from the top of `spaceId`'s stack and returns the first
   * tab ID accepted by `isEligible`, pruning any stale/ineligible entries
   * encountered along the way.
   */
  pickPrevious(spaceId: string, isEligible: (tabId: string) => boolean): string | null {
    const stack = this.stacks.get(spaceId);
    if (!stack || stack.length === 0) return null;

    for (let i = stack.length - 1; i >= 0; i--) {
      const candidate = stack[i]!;
      if (isEligible(candidate)) {
        return candidate;
      }
      stack.splice(i, 1);
    }
    return null;
  }
}
