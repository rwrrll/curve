export type ShortcutEvent =
  | {
      kind:
        | 'cmdbar-new'
        | 'cmdbar-nav'
        | 'close-tab'
        | 'close-tab-force'
        | 'reopen-closed-tab'
        | 'reload'
        | 'reload-hard'
        | 'toggle-sidebar'
        | 'copy-url'
        | 'back'
        | 'forward'
        | 'devtools'
        | 'space-prev'
        | 'space-next'
        | 'find'
        | 'find-next'
        | 'find-prev'
        | 'downloads'
        | 'history'
        | 'new-private-window';
    }
  | { kind: 'space-index'; index: number }
  | { kind: 'favorite-index'; index: number };

export interface ShortcutInput {
  type?: string;
  isAutoRepeat?: boolean;
  key: string;
  code?: string;
  meta: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
}

function parseDigitIndex(input: ShortcutInput): number | null {
  if (input.code && input.code.startsWith('Digit') && input.code.length === 6) {
    const num = Number(input.code.charAt(5));
    if (num >= 1 && num <= 9) return num - 1;
  }
  if (input.key.length === 1 && input.key >= '1' && input.key <= '9') {
    return Number(input.key) - 1;
  }
  return null;
}

export function matchShortcut(
  input: ShortcutInput,
  platform: NodeJS.Platform = process.platform,
): ShortcutEvent | null {
  if (input.type && input.type !== 'keyDown') return null;
  if (input.isAutoRepeat) return null;

  const isMac = platform === 'darwin';
  const primary = isMac ? input.meta && !input.control : input.control && !input.meta;
  const code = input.code ?? '';
  const key = input.key.toLowerCase();

  if (!input.meta && !input.control && !input.alt && !input.shift && input.key === 'F12') {
    return { kind: 'devtools' };
  }

  if (primary && !input.alt && !input.shift) {
    if (code === 'KeyT' || key === 't') return { kind: 'cmdbar-new' };
    if (code === 'KeyL' || key === 'l') return { kind: 'cmdbar-nav' };
    if (code === 'KeyW' || key === 'w') return { kind: 'close-tab' };
    if (code === 'KeyR' || key === 'r') return { kind: 'reload' };
    if (code === 'KeyS' || key === 's') return { kind: 'toggle-sidebar' };
    if (code === 'KeyF' || key === 'f') return { kind: 'find' };
    if (code === 'KeyG' || key === 'g') return { kind: 'find-next' };
    if (code === 'KeyJ' || key === 'j') return { kind: 'downloads' };
    if (isMac && (code === 'KeyY' || key === 'y')) return { kind: 'history' };
    if (!isMac && (code === 'KeyH' || key === 'h')) return { kind: 'history' };
    if (code === 'BracketLeft' || key === '[') return { kind: 'back' };
    if (code === 'BracketRight' || key === ']') return { kind: 'forward' };
    const digitIndex = parseDigitIndex(input);
    if (digitIndex !== null) return { kind: 'favorite-index', index: digitIndex };
  }

  if (primary && input.shift && !input.alt) {
    if (code === 'KeyC' || key === 'c') return { kind: 'copy-url' };
    if (code === 'KeyR' || key === 'r') return { kind: 'reload-hard' };
    if (code === 'KeyW' || key === 'w') return { kind: 'close-tab-force' };
    if (code === 'KeyT' || key === 't') return { kind: 'reopen-closed-tab' };
    if (code === 'KeyG' || key === 'g') return { kind: 'find-prev' };
    if (code === 'KeyN' || key === 'n') return { kind: 'new-private-window' };
  }

  if (primary && input.alt && !input.shift) {
    if (code === 'KeyI' || key === 'i') return { kind: 'devtools' };
    if (code === 'ArrowLeft' || key === 'arrowleft') return { kind: 'space-prev' };
    if (code === 'ArrowRight' || key === 'arrowright') return { kind: 'space-next' };
  }

  if (input.control && !input.meta && !input.alt && !input.shift) {
    const digitIndex = parseDigitIndex(input);
    if (digitIndex !== null) return { kind: 'space-index', index: digitIndex };
  }

  if (isMac && input.control && input.meta && !input.alt && !input.shift) {
    if (code === 'ArrowLeft' || key === 'arrowleft') return { kind: 'space-prev' };
    if (code === 'ArrowRight' || key === 'arrowright') return { kind: 'space-next' };
  }

  return null;
}
