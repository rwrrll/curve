export type PermissionDecision = 'allow' | 'deny';

const AUTO_ALLOW_PERMISSIONS: Record<string, true> = {
  fullscreen: true,
};

export const PROMPTABLE_PERMISSION_LABELS: Record<string, string> = {
  media: 'use your camera and/or microphone',
  mediaKeySystem: 'play protected media (DRM)',
  geolocation: 'know your location',
  notifications: 'show notifications',
  midi: 'access MIDI devices',
  midiSysex: 'access MIDI devices with SysEx messages',
  pointerLock: 'lock your mouse pointer',
  'clipboard-read': 'read from your clipboard',
  'clipboard-sanitized-write': 'write to your clipboard',
  'display-capture': 'share your screen',
  openExternal: 'open an external application',
  hid: 'connect to HID devices',
  serial: 'connect to serial ports',
  usb: 'connect to USB devices',
  'window-management': 'manage windows across displays',
  popups: 'open pop-up windows',
};

export function normalizePermissionOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getPermissionKeys(
  permission: string,
  mediaTypes?: readonly string[],
): string[] {
  if (permission === 'media') {
    const hasAudio = Boolean(mediaTypes?.includes('audio'));
    const hasVideo = Boolean(mediaTypes?.includes('video'));
    if (hasAudio && hasVideo) return ['media:audio', 'media:video'];
    if (hasAudio) return ['media:audio'];
    if (hasVideo) return ['media:video'];
    // Unspecified media request requires both audio and video consent
    return ['media:audio', 'media:video'];
  }
  return [permission];
}

export class PermissionPolicyStore {
  private readonly decisions = new Map<string, PermissionDecision>();

  private makeKey(origin: string, permKey: string): string {
    return `${origin}\0${permKey}`;
  }

  getDecision(
    origin: string | null,
    permission: string,
    mediaTypes?: readonly string[],
  ): PermissionDecision | null {
    if (!origin) return 'deny';
    if (AUTO_ALLOW_PERMISSIONS[permission]) return 'allow';
    const keys = getPermissionKeys(permission, mediaTypes);
    let allAllowed = true;
    for (const key of keys) {
      const decision = this.decisions.get(this.makeKey(origin, key));
      if (decision === 'deny') return 'deny';
      if (decision !== 'allow') allAllowed = false;
    }
    return allAllowed ? 'allow' : null;
  }

  getPendingKeys(
    origin: string,
    permission: string,
    mediaTypes?: readonly string[],
  ): string[] {
    return getPermissionKeys(permission, mediaTypes).filter(
      (key) => this.decisions.get(this.makeKey(origin, key)) !== 'allow',
    );
  }

  setDecision(
    origin: string,
    permission: string,
    decision: PermissionDecision,
    mediaTypes?: readonly string[],
  ): void {
    for (const key of getPermissionKeys(permission, mediaTypes)) {
      this.decisions.set(this.makeKey(origin, key), decision);
    }
  }

  setDecisionForKeys(origin: string, keys: readonly string[], decision: PermissionDecision): void {
    for (const key of keys) {
      this.decisions.set(this.makeKey(origin, key), decision);
    }
  }

  check(
    rawOrigin: string | undefined,
    permission: string,
    mediaType?: string,
  ): boolean {
    const origin = normalizePermissionOrigin(rawOrigin);
    if (!origin) return false;
    const mediaTypes =
      permission === 'media' && (mediaType === 'audio' || mediaType === 'video')
        ? [mediaType]
        : undefined;
    return this.getDecision(origin, permission, mediaTypes) === 'allow';
  }

  clearOrigin(origin: string): void {
    const prefix = `${origin}\0`;
    for (const key of this.decisions.keys()) {
      if (key.startsWith(prefix)) {
        this.decisions.delete(key);
      }
    }
  }
}

export function describePermission(permission: string, mediaTypes?: readonly string[]): string {
  if (permission === 'media' && mediaTypes && mediaTypes.length > 0) {
    const hasVideo = mediaTypes.includes('video');
    const hasAudio = mediaTypes.includes('audio');
    if (hasVideo && hasAudio) return 'use your camera and microphone';
    if (hasVideo) return 'use your camera';
    if (hasAudio) return 'use your microphone';
  }
  return PROMPTABLE_PERMISSION_LABELS[permission] ?? `use the "${permission}" permission`;
}
