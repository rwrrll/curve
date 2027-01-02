export type WebAuthnOperation = 'get' | 'create';

export interface RawWebAuthnAccount {
  credentialId: string;
  displayName?: string;
  name?: string;
  userHandle?: string;
}

export interface WebAuthnAccountOption {
  credentialId: string;
  primaryLabel: string;
  secondaryLabel: string;
}

const MAX_TEXT_LENGTH = 120;
const MAX_REQUEST_ID_LENGTH = 64;

export function sanitizeWebAuthnText(value: string | undefined, maxLength = MAX_TEXT_LENGTH): string {
  if (!value) return '';
  const cleaned = value
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength - 1)}…`;
}

export function formatWebAuthnAccountOptions(
  accounts: readonly RawWebAuthnAccount[],
): WebAuthnAccountOption[] {
  const seen = new Set<string>();
  const result: WebAuthnAccountOption[] = [];

  for (const account of accounts) {
    if (!account || typeof account.credentialId !== 'string') continue;
    const credentialId = account.credentialId.trim();
    if (!credentialId || seen.has(credentialId)) continue;
    seen.add(credentialId);

    const displayName = sanitizeWebAuthnText(account.displayName);
    const name = sanitizeWebAuthnText(account.name);

    let primaryLabel: string;
    let secondaryLabel = '';

    if (displayName && name && displayName.toLowerCase() !== name.toLowerCase()) {
      primaryLabel = displayName;
      secondaryLabel = name;
    } else if (name) {
      primaryLabel = name;
    } else if (displayName) {
      primaryLabel = displayName;
    } else {
      primaryLabel = 'Passkey';
      secondaryLabel =
        credentialId.length > 20 ? `${credentialId.slice(0, 19)}…` : credentialId;
    }

    result.push({
      credentialId,
      primaryLabel,
      secondaryLabel,
    });
  }

  return result;
}

export function validateSelectedCredentialId(
  selectedId: unknown,
  allowedAccounts: readonly { credentialId: string }[],
): string | null {
  if (typeof selectedId !== 'string' || selectedId.length === 0) return null;
  for (const account of allowedAccounts) {
    if (account.credentialId === selectedId) {
      return selectedId;
    }
  }
  return null;
}

export function formatWebAuthnHost(rawUrl: string | undefined): string {
  if (!rawUrl) return 'this site';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return sanitizeWebAuthnText(parsed.host, 120) || 'this site';
    }
  } catch {
    // Fall through
  }
  return 'this site';
}

export function isValidWebAuthnRequestId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_REQUEST_ID_LENGTH &&
    /^[a-zA-Z0-9_-]+$/.test(value)
  );
}

export function isWebAuthnOperation(value: unknown): value is WebAuthnOperation {
  return value === 'get' || value === 'create';
}

export function isWebAuthnEnabled(
  state: { webAuthnEnabled?: boolean } | null | undefined,
): boolean {
  return state?.webAuthnEnabled !== false;
}
