import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TabActivationHistory } from '../src/shared/tab-history';

describe('TabActivationHistory', () => {
  it('jumps back to the previously active tab in MRU order', () => {
    const history = new TabActivationHistory();
    history.record('space-1', 'tab-a');
    history.record('space-1', 'tab-b');
    history.record('space-1', 'tab-c');

    // Close tab-c → should jump back to tab-b
    history.removeEverywhere('tab-c');
    assert.equal(
      history.pickPrevious('space-1', () => true),
      'tab-b'
    );

    // Close tab-b → should jump back to tab-a
    history.removeEverywhere('tab-b');
    assert.equal(
      history.pickPrevious('space-1', () => true),
      'tab-a'
    );

    // Close tab-a → stack exhausted → null (blank slate)
    history.removeEverywhere('tab-a');
    assert.equal(
      history.pickPrevious('space-1', () => true),
      null
    );
  });

  it('deduplicates repeated visits so A -> B -> A jumps back to B', () => {
    const history = new TabActivationHistory();
    history.record('space-1', 'tab-a');
    history.record('space-1', 'tab-b');
    history.record('space-1', 'tab-a');

    history.removeEverywhere('tab-a');
    assert.equal(
      history.pickPrevious('space-1', () => true),
      'tab-b'
    );
  });

  it('never loops when closing pinned tabs in sequence and stops at null', () => {
    const history = new TabActivationHistory();
    const livePinned = new Set(['pin-1', 'pin-2']);

    history.record('space-1', 'pin-1');
    history.record('space-1', 'pin-2');

    // Close/unload pin-2
    livePinned.delete('pin-2');
    history.removeEverywhere('pin-2');
    assert.equal(
      history.pickPrevious('space-1', (id) => livePinned.has(id)),
      'pin-1'
    );

    // Close/unload pin-1 → no loop back to pin-2, returns null
    livePinned.delete('pin-1');
    history.removeEverywhere('pin-1');
    assert.equal(
      history.pickPrevious('space-1', (id) => livePinned.has(id)),
      null
    );
  });

  it('skips and prunes ineligible (unloaded or deleted) entries', () => {
    const history = new TabActivationHistory();
    history.record('space-1', 'tab-live');
    history.record('space-1', 'tab-unloaded');
    history.record('space-1', 'tab-current');

    history.removeEverywhere('tab-current');
    assert.equal(
      history.pickPrevious('space-1', (id) => id === 'tab-live'),
      'tab-live'
    );
  });

  it('isolates history per space', () => {
    const history = new TabActivationHistory();
    history.record('space-1', 'tab-1a');
    history.record('space-2', 'tab-2a');
    history.record('space-1', 'tab-1b');

    history.removeEverywhere('tab-1b');
    assert.equal(
      history.pickPrevious('space-1', () => true),
      'tab-1a'
    );
    assert.equal(
      history.pickPrevious('space-2', () => true),
      'tab-2a'
    );
  });
});
