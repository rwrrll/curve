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
  hid: 'connect to HID devices',
  serial: 'connect to serial ports',
  usb: 'connect to USB devices',
  'window-management': 'manage windows across displays',
  popups: 'open pop-up windows',
};

const ALLOWED_EXTERNAL_PROTOCOLS: Record<string, true> = {
  'mailto:': true,
  'tel:': true,
};
const MAX_EXTERNAL_URL_DISPLAY = 200;

/**
 * Validates an external protocol URL requested via `openExternal`.
 * Only explicitly allowlisted safe protocols (`mailto:`, `tel:`) are permitted,
 * and control/bidi characters are rejected.
 */
export function validateExternalProtocolUrl(
  rawUrl: string | undefined,
): { url: string; displayUrl: string } | null {
  if (!rawUrl || /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(rawUrl)) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_EXTERNAL_PROTOCOLS[parsed.protocol]) {
      return null;
    }
    const displayUrl =
      trimmed.length > MAX_EXTERNAL_URL_DISPLAY
        ? `${trimmed.slice(0, MAX_EXTERNAL_URL_DISPLAY - 1)}…`
        : trimmed;
    return { url: trimmed, displayUrl };
  } catch {
    return null;
  }
}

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

export interface FrameActivationState {
  at: number;
  frameOrigin: string | null;
  frameId: number | null;
}

export interface PopupRequestInput {
  now: number;
  lastActivation: FrameActivationState | null;
  referrerUrl?: string;
  focusedFrameOrigin?: string | null;
  focusedFrameId?: number | null;
  topLevelUrl?: string;
  activationWindowMs?: number;
}

export interface PopupEvaluationResult {
  requestingOrigin: string | null;
  hasMatchingFrameActivation: boolean;
}

export const POPUP_ACTIVATION_WINDOW_MS = 1000;
export const POPUP_RATE_LIMIT_WINDOW_MS = 10_000;
export const POPUP_RATE_LIMIT_MAX = 3;

/**
 * Evaluates a popup (`window.open` / `target=_blank`) request using frame-level
 * origin attribution and activation matching so a cross-origin iframe cannot
 * ride a recent click in the top-level document and prompts name the requesting frame.
 */
export function evaluatePopupRequest(input: PopupRequestInput): PopupEvaluationResult {
  const windowMs = input.activationWindowMs ?? POPUP_ACTIVATION_WINDOW_MS;
  const referrerOrigin = normalizePermissionOrigin(input.referrerUrl);
  const focusedOrigin = normalizePermissionOrigin(input.focusedFrameOrigin ?? undefined);
  const topLevelOrigin = normalizePermissionOrigin(input.topLevelUrl);

  // Attribute the popup to the requesting frame's origin when available
  const requestingOrigin = referrerOrigin ?? focusedOrigin ?? topLevelOrigin;

  const act = input.lastActivation;
  if (!act || !act.frameOrigin || input.now - act.at > windowMs || input.now < act.at) {
    return { requestingOrigin, hasMatchingFrameActivation: false };
  }

  // If the referrer identifies a different origin than the clicked frame, reject activation
  if (referrerOrigin && referrerOrigin !== act.frameOrigin) {
    return { requestingOrigin, hasMatchingFrameActivation: false };
  }

  // If the currently focused frame changed since the input event, reject activation
  if (
    input.focusedFrameId !== undefined &&
    input.focusedFrameId !== null &&
    act.frameId !== null &&
    input.focusedFrameId !== act.frameId
  ) {
    return { requestingOrigin, hasMatchingFrameActivation: false };
  }

  if (focusedOrigin && focusedOrigin !== act.frameOrigin) {
    return { requestingOrigin, hasMatchingFrameActivation: false };
  }

  return {
    requestingOrigin,
    hasMatchingFrameActivation: requestingOrigin !== null && requestingOrigin === act.frameOrigin,
  };
}

export function tryConsumePopupRateLimit(
  timestamps: number[],
  now: number,
  windowMs = POPUP_RATE_LIMIT_WINDOW_MS,
  maxPopups = POPUP_RATE_LIMIT_MAX,
): boolean {
  while (timestamps.length > 0 && now - (timestamps[0] ?? 0) > windowMs) {
    timestamps.shift();
  }
  if (timestamps.length >= maxPopups) {
    return false;
  }
  timestamps.push(now);
  return true;
}
