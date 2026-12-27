import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matchShortcut, type ShortcutInput } from '../src/shared/shortcuts';

function key(overrides: Partial<ShortcutInput>): ShortcutInput {
  return {
    type: 'keyDown',
    isAutoRepeat: false,
    key: '',
    code: '',
    meta: false,
    control: false,
    alt: false,
    shift: false,
    ...overrides,
  };
}

describe('matchShortcut', () => {
  it('maps Cmd+1..9 on macOS to favorite-index and Ctrl+1..9 to space-index', () => {
    for (let d = 1; d <= 9; d += 1) {
      assert.deepEqual(
        matchShortcut(key({ key: String(d), code: `Digit${d}`, meta: true }), 'darwin'),
        { kind: 'favorite-index', index: d - 1 },
      );
      assert.deepEqual(
        matchShortcut(key({ key: String(d), code: `Digit${d}`, control: true }), 'darwin'),
        { kind: 'space-index', index: d - 1 },
      );
    }
  });

  it('maps Cmd+Shift+T to reopen-closed-tab and Cmd+F / Cmd+G / Cmd+Shift+G to find actions', () => {
    assert.deepEqual(
      matchShortcut(key({ key: 'T', code: 'KeyT', meta: true, shift: true }), 'darwin'),
      { kind: 'reopen-closed-tab' },
    );
    assert.deepEqual(
      matchShortcut(key({ key: 'f', code: 'KeyF', meta: true }), 'darwin'),
      { kind: 'find' },
    );
    assert.deepEqual(
      matchShortcut(key({ key: 'g', code: 'KeyG', meta: true }), 'darwin'),
      { kind: 'find-next' },
    );
    assert.deepEqual(
      matchShortcut(key({ key: 'G', code: 'KeyG', meta: true, shift: true }), 'darwin'),
      { kind: 'find-prev' },
    );
    assert.deepEqual(
      matchShortcut(key({ key: 'j', code: 'KeyJ', meta: true }), 'darwin'),
      { kind: 'downloads' },
    );
    assert.deepEqual(
      matchShortcut(key({ key: 'y', code: 'KeyY', meta: true }), 'darwin'),
      { kind: 'history' },
    );
    // Cmd+H on macOS is reserved for Hide App
    assert.equal(
      matchShortcut(key({ key: 'h', code: 'KeyH', meta: true }), 'darwin'),
      null,
    );
    // Ctrl+H on Linux opens History
    assert.deepEqual(
      matchShortcut(key({ key: 'h', code: 'KeyH', control: true }), 'linux'),
      { kind: 'history' },
    );
    assert.equal(
      matchShortcut(key({ key: 'y', code: 'KeyY', control: true }), 'linux'),
      null,
    );
    assert.deepEqual(
      matchShortcut(key({ key: 'N', code: 'KeyN', meta: true, shift: true }), 'darwin'),
      { kind: 'new-private-window' },
    );
    assert.deepEqual(
      matchShortcut(key({ key: 'N', code: 'KeyN', control: true, shift: true }), 'linux'),
      { kind: 'new-private-window' },
    );
  });

  it('ignores keyUp and auto-repeat events', () => {
    assert.equal(
      matchShortcut(key({ type: 'keyUp', key: 't', code: 'KeyT', meta: true }), 'darwin'),
      null,
    );
    assert.equal(
      matchShortcut(key({ isAutoRepeat: true, key: 'w', code: 'KeyW', meta: true }), 'darwin'),
      null,
    );
  });
});
