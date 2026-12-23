import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SystemTheme } from '../shared/types';

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const KV_LINE_RE = /^\s*([a-z0-9_]+)\s*=\s*"([^"]*)"\s*(?:#.*)?$/i;

export function getDefaultOmarchyThemeDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, '.local', 'state', 'omarchy', 'current', 'theme');
}

function validHex(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : undefined;
}

export function parseOmarchyColorsToml(content: string): SystemTheme | null {
  const values: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = KV_LINE_RE.exec(trimmed);
    if (!match) continue;
    const key = match[1]?.toLowerCase();
    const val = match[2]?.trim();
    if (key && val !== undefined) {
      values[key] = val;
    }
  }

  const background = validHex(values.background);
  const accent = validHex(values.accent) ?? validHex(values.blue);
  if (!background || !accent) {
    return null;
  }

  const mode = values.mode?.toLowerCase() === 'light' ? 'light' : 'dark';
  const darkBackground =
    validHex(values.dark_background) ?? validHex(values.darker_background) ?? background;
  const lighterBackground = validHex(values.lighter_background) ?? background;
  const foreground =
    validHex(values.foreground) ?? (mode === 'light' ? '#10161e' : '#e6edf7');
  const muted = validHex(values.muted) ?? validHex(values.dark_foreground) ?? foreground;
  const selection = validHex(values.selection) ?? lighterBackground;
  const danger = validHex(values.red) ?? '#f06d6d';

  return {
    source: 'omarchy',
    mode,
    accent,
    background,
    darkBackground,
    lighterBackground,
    foreground,
    muted,
    selection,
    danger,
  };
}

export function readOmarchyTheme(themeDir: string = getDefaultOmarchyThemeDir()): SystemTheme | null {
  const colorsPath = path.join(themeDir, 'colors.toml');
  try {
    const content = fs.readFileSync(colorsPath, 'utf8');
    return parseOmarchyColorsToml(content);
  } catch {
    return null;
  }
}

export class OmarchyThemeWatcher {
  private readonly themeDir: string;
  private readonly currentDir: string;
  private readonly onChange: (theme: SystemTheme | null) => void;
  private currentDirWatcher: fs.FSWatcher | null = null;
  private themeDirWatcher: fs.FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | undefined = undefined;
  private lastSerialized: string | null = null;
  private disposed = false;

  constructor(onChange: (theme: SystemTheme | null) => void, themeDir: string = getDefaultOmarchyThemeDir()) {
    this.themeDir = themeDir;
    this.currentDir = path.dirname(themeDir);
    this.onChange = onChange;
  }

  start(): SystemTheme | null {
    const initial = readOmarchyTheme(this.themeDir);
    this.lastSerialized = JSON.stringify(initial);
    this.armWatchers();
    return initial;
  }

  private armWatchers(): void {
    if (this.disposed) return;

    if (!this.currentDirWatcher && fs.existsSync(this.currentDir)) {
      try {
        this.currentDirWatcher = fs.watch(this.currentDir, () => {
          this.scheduleReload(true);
        });
        this.currentDirWatcher.on('error', () => {
          this.closeWatcher('current');
        });
      } catch {
        // Directory unavailable
      }
    }

    this.rearmThemeDirWatcher();
  }

  private rearmThemeDirWatcher(): void {
    this.closeWatcher('theme');
    if (this.disposed || !fs.existsSync(this.themeDir)) return;
    try {
      this.themeDirWatcher = fs.watch(this.themeDir, () => {
        this.scheduleReload(false);
      });
      this.themeDirWatcher.on('error', () => {
        this.closeWatcher('theme');
      });
    } catch {
      // Theme directory unavailable
    }
  }

  private scheduleReload(rearmThemeDir: boolean): void {
    if (this.disposed) return;
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      if (this.disposed) return;
      if (rearmThemeDir) {
        this.rearmThemeDirWatcher();
      }
      const next = readOmarchyTheme(this.themeDir);
      const serialized = JSON.stringify(next);
      if (serialized !== this.lastSerialized) {
        this.lastSerialized = serialized;
        this.onChange(next);
      }
    }, 80);
    this.debounceTimer.unref?.();
  }

  private closeWatcher(which: 'current' | 'theme'): void {
    if (which === 'current' && this.currentDirWatcher) {
      try {
        this.currentDirWatcher.close();
      } catch {
        // Ignore close errors
      }
      this.currentDirWatcher = null;
    }
    if (which === 'theme' && this.themeDirWatcher) {
      try {
        this.themeDirWatcher.close();
      } catch {
        // Ignore close errors
      }
      this.themeDirWatcher = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
    this.closeWatcher('current');
    this.closeWatcher('theme');
  }
}
