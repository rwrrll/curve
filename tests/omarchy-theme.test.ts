import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  OmarchyThemeWatcher,
  parseOmarchyColorsToml,
  readOmarchyTheme,
} from '../src/main/omarchy-theme';
import type { SystemTheme } from '../src/shared/types';

const TOKYO_NIGHT_TOML = `
mode = "dark"

accent = "#7aa2f7"
selection = "#292e42"
muted = "#414868"

background = "#1a1b26"
dark_background = "#13141c"
lighter_background = "#24283b"

foreground = "#a9b1d6"
red = "#f7768e"
`;

describe('parseOmarchyColorsToml', () => {
  it('parses standard Omarchy colors.toml fields', () => {
    assert.deepEqual(parseOmarchyColorsToml(TOKYO_NIGHT_TOML), {
      source: 'omarchy',
      mode: 'dark',
      accent: '#7aa2f7',
      background: '#1a1b26',
      darkBackground: '#13141c',
      lighterBackground: '#24283b',
      foreground: '#a9b1d6',
      muted: '#414868',
      selection: '#292e42',
      danger: '#f7768e',
    });
  });

  it('handles light mode and fills sensible fallbacks for optional keys', () => {
    const parsed = parseOmarchyColorsToml(`
      # Catppuccin Latte minimal
      mode = "light"
      accent = "#1e66f5"
      background = "#eff1f5"
    `);
    assert.deepEqual(parsed, {
      source: 'omarchy',
      mode: 'light',
      accent: '#1e66f5',
      background: '#eff1f5',
      darkBackground: '#eff1f5',
      lighterBackground: '#eff1f5',
      foreground: '#10161e',
      muted: '#10161e',
      selection: '#eff1f5',
      danger: '#f06d6d',
    });
  });

  it('returns null when required background or accent colors are missing or invalid', () => {
    assert.equal(parseOmarchyColorsToml(''), null);
    assert.equal(parseOmarchyColorsToml('accent = "not-a-hex"\nbackground = "#1a1b26"'), null);
    assert.equal(parseOmarchyColorsToml('accent = "#7aa2f7"'), null);
  });
});

describe('readOmarchyTheme and OmarchyThemeWatcher', () => {
  it('reads initial theme and emits updates when colors.toml changes', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-omarchy-theme-'));
    const themeDir = path.join(tmpRoot, 'current', 'theme');
    fs.mkdirSync(themeDir, { recursive: true });
    fs.writeFileSync(path.join(themeDir, 'colors.toml'), TOKYO_NIGHT_TOML, 'utf8');

    try {
      const initialDirect = readOmarchyTheme(themeDir);
      assert.equal(initialDirect?.accent, '#7aa2f7');

      const updated = await new Promise<SystemTheme | null>((resolve, reject) => {
        const timer = setTimeout(() => {
          watcher.dispose();
          reject(new Error('Timed out waiting for OmarchyThemeWatcher update'));
        }, 5000);

        const watcher = new OmarchyThemeWatcher((theme) => {
          clearTimeout(timer);
          watcher.dispose();
          resolve(theme);
        }, themeDir);

        const initial = watcher.start();
        assert.equal(initial?.background, '#1a1b26');

        // Give macOS FSEvents/kqueue a brief tick to attach before mutating the file
        setTimeout(() => {
          fs.writeFileSync(
            path.join(themeDir, 'colors.toml'),
            `mode = "light"\naccent = "#d20f39"\nbackground = "#eff1f5"\n`,
            'utf8',
          );
        }, 40);
      });

      assert.equal(updated?.mode, 'light');
      assert.equal(updated?.accent, '#d20f39');
      assert.equal(updated?.background, '#eff1f5');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
