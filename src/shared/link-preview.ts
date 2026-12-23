import { splitDisplayUrlParts } from './url-utils';

export interface LinkPreviewParts {
  subdomain: string;
  host: string;
  rest: string;
  full: string;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const LINK_PREVIEW_HEIGHT = 28;
export const LINK_PREVIEW_MAX_WIDTH = 440;
export const LINK_PREVIEW_MIN_WIDTH = 140;
const EDGE_INSET = 8;
const CURSOR_BUFFER = 18;

export function formatLinkPreview(rawUrl: string): LinkPreviewParts | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const split = splitDisplayUrlParts(trimmed);
  if (split) {
    let rest = split.path;
    try {
      const parsed = new URL(trimmed);
      rest = `${parsed.pathname === '/' && !parsed.search && !parsed.hash ? '' : parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      // Fall back to split.path
    }
    return {
      subdomain: split.subdomain,
      host: split.domain,
      rest,
      full: trimmed,
    };
  }

  try {
    const parsed = new URL(trimmed);
    return { subdomain: '', host: parsed.protocol, rest: trimmed.slice(parsed.protocol.length), full: trimmed };
  } catch {
    return { subdomain: '', host: '', rest: trimmed, full: trimmed };
  }
}

export function estimatePreviewWidth(parts: LinkPreviewParts, maxAvailableWidth: number): number {
  const charCount = parts.subdomain.length + parts.host.length + parts.rest.length;
  const estimated = Math.round(charCount * 6.8 + 26);
  const cap = Math.max(LINK_PREVIEW_MIN_WIDTH, Math.min(LINK_PREVIEW_MAX_WIDTH, maxAvailableWidth - EDGE_INSET * 2));
  return Math.max(LINK_PREVIEW_MIN_WIDTH, Math.min(cap, estimated));
}

export function estimatePreviewHeight(parts: LinkPreviewParts, pillWidth: number): number {
  const innerWidth = Math.max(60, pillWidth - 20);
  const estimatedHostWidth = parts.host.length * 7.4;
  if (estimatedHostWidth <= innerWidth) {
    return LINK_PREVIEW_HEIGHT;
  }
  const lines = Math.min(5, Math.ceil(estimatedHostWidth / innerWidth));
  return Math.max(LINK_PREVIEW_HEIGHT, lines * 16 + 12);
}

export function computeLinkPreviewBounds(
  anchor: Rect,
  cursorInWindow: { x: number; y: number } | null,
  pillWidth: number,
  pillHeight = LINK_PREVIEW_HEIGHT,
): Rect {
  const width = Math.min(pillWidth, Math.max(0, anchor.width - EDGE_INSET * 2));
  const leftX = anchor.x + EDGE_INSET;
  const rightX = Math.max(leftX, anchor.x + anchor.width - width - EDGE_INSET);
  const y = Math.max(anchor.y, anchor.y + anchor.height - pillHeight - EDGE_INSET);

  let x = leftX;
  if (cursorInWindow) {
    const inLeftZoneX =
      cursorInWindow.x >= leftX - CURSOR_BUFFER && cursorInWindow.x <= leftX + width + CURSOR_BUFFER;
    const inBottomZoneY =
      cursorInWindow.y >= y - CURSOR_BUFFER && cursorInWindow.y <= y + pillHeight + CURSOR_BUFFER;
    if (inLeftZoneX && inBottomZoneY) {
      x = rightX;
    }
  }

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(pillHeight),
  };
}
