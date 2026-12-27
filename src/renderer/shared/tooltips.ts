export interface TooltipBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface InstallTooltipsOptions {
  /** Delay in ms before showing a tooltip on hover (defaults to 140ms). */
  delayMs?: number;
  /** Optional bounding box resolver so tooltips never extend behind native WebContentsViews. */
  getBounds?: (target: HTMLElement) => TooltipBounds;
}

const TOOLTIP_STYLE_ID = 'curve-tooltip-styles';
const TOOLTIP_WARM_WINDOW_MS = 260;
const TOOLTIP_MARGIN = 6;
const MAX_TOOLTIP_LINES = 3;
const MAX_SINGLE_LINE_CHARS = 120;
const MAX_MULTILINE_LINE_CHARS = 76;

function truncateLine(line: string, maxChars: number): string {
  const trimmed = line.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1).trimEnd()}…`;
}

function clampTooltipText(raw: string): string {
  const lines = raw
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, MAX_TOOLTIP_LINES);
  if (lines.length === 0) return '';
  if (lines.length === 1) {
    return truncateLine(lines[0]!, MAX_SINGLE_LINE_CHARS);
  }
  return lines.map((line) => truncateLine(line, MAX_MULTILINE_LINE_CHARS)).join('\n');
}

const TOOLTIP_CSS = `
.curve-tooltip {
  position: fixed;
  left: 0;
  top: 0;
  z-index: 99999;
  pointer-events: none;
  padding: 5px 8px;
  border-radius: 7px;
  background: rgba(18, 20, 27, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.45), 0 1px 4px rgba(0, 0, 0, 0.28);
  color: rgba(244, 246, 252, 0.96);
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, sans-serif;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.35;
  white-space: pre-line;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  overflow: hidden;
  opacity: 0;
  visibility: hidden;
  transform: translate3d(0, -3px, 0) scale(0.98);
  transition:
    opacity 90ms ease-out,
    transform 100ms cubic-bezier(0.2, 0.85, 0.25, 1),
    visibility 0ms linear 90ms;
}

.curve-tooltip[data-placement='top'] {
  transform: translate3d(0, 3px, 0) scale(0.98);
}

.curve-tooltip.is-visible {
  opacity: 1;
  visibility: visible;
  transform: translate3d(0, 0, 0) scale(1);
  transition:
    opacity 90ms ease-out,
    transform 100ms cubic-bezier(0.2, 0.85, 0.25, 1),
    visibility 0ms linear 0ms;
}

.curve-tooltip.is-warning {
  background: rgba(34, 24, 12, 0.97);
  border-color: rgba(245, 158, 11, 0.45);
  color: #fde68a;
}
`;

export function setTooltip(
  el: HTMLElement | null | undefined,
  text: string | null | undefined,
  tone?: 'default' | 'warning',
): void {
  if (!el) return;
  if (el.hasAttribute('title')) {
    el.removeAttribute('title');
  }
  const clean = text?.trim();
  if (clean) {
    el.dataset.tooltip = clean;
    if (tone === 'warning') {
      el.dataset.tooltipTone = 'warning';
    } else {
      delete el.dataset.tooltipTone;
    }
  } else {
    delete el.dataset.tooltip;
    delete el.dataset.tooltipTone;
  }
}

let installed = false;

export function installTooltips(options?: InstallTooltipsOptions): void {
  if (installed) return;
  installed = true;

  const delayMs = options?.delayMs ?? 140;

  if (!document.getElementById(TOOLTIP_STYLE_ID)) {
    const style = document.createElement('style');
    style.id = TOOLTIP_STYLE_ID;
    style.textContent = TOOLTIP_CSS;
    document.head.appendChild(style);
  }

  const tipEl = document.createElement('div');
  tipEl.className = 'curve-tooltip';
  tipEl.setAttribute('role', 'tooltip');
  tipEl.setAttribute('aria-hidden', 'true');
  document.body.appendChild(tipEl);

  let activeAnchor: HTMLElement | null = null;
  let showTimer: number | null = null;
  let lastHiddenAt = 0;

  const clearTimer = (): void => {
    if (showTimer !== null) {
      window.clearTimeout(showTimer);
      showTimer = null;
    }
  };

  const hide = (): void => {
    clearTimer();
    if (tipEl.classList.contains('is-visible')) {
      tipEl.classList.remove('is-visible');
      tipEl.setAttribute('aria-hidden', 'true');
      lastHiddenAt = Date.now();
    }
    activeAnchor = null;
  };

  const findTooltipAnchor = (start: EventTarget | null): HTMLElement | null => {
    if (!(start instanceof Element)) return null;
    const match = start.closest<HTMLElement>('[data-tooltip], [title]');
    if (!match) return null;
    // Promote any stray native title attribute so OS tooltips never appear
    if (match.hasAttribute('title')) {
      const nativeTitle = match.getAttribute('title');
      match.removeAttribute('title');
      if (nativeTitle && !match.dataset.tooltip) {
        match.dataset.tooltip = nativeTitle;
      }
    }
    return match.dataset.tooltip ? match : null;
  };

  const positionAndShow = (anchor: HTMLElement): void => {
    if (!anchor.isConnected) {
      hide();
      return;
    }
    const text = anchor.dataset.tooltip?.trim();
    if (!text) {
      hide();
      return;
    }

    const bounds: TooltipBounds = options?.getBounds?.(anchor) ?? {
      left: 0,
      top: 0,
      right: window.innerWidth,
      bottom: window.innerHeight,
    };

    const availableWidth = Math.max(110, bounds.right - bounds.left - TOOLTIP_MARGIN * 2);
    tipEl.style.maxWidth = `${Math.min(260, availableWidth)}px`;
    tipEl.textContent = clampTooltipText(text);
    tipEl.classList.toggle('is-warning', anchor.dataset.tooltipTone === 'warning');

    const anchorRect = anchor.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();

    let placement: 'bottom' | 'top' = 'bottom';
    let top = anchorRect.bottom + TOOLTIP_MARGIN;
    if (top + tipRect.height > bounds.bottom - TOOLTIP_MARGIN) {
      const aboveTop = anchorRect.top - tipRect.height - TOOLTIP_MARGIN;
      if (aboveTop >= bounds.top + TOOLTIP_MARGIN || anchorRect.top > bounds.bottom - anchorRect.bottom) {
        placement = 'top';
        top = Math.max(bounds.top + TOOLTIP_MARGIN, aboveTop);
      } else {
        top = Math.max(bounds.top + TOOLTIP_MARGIN, bounds.bottom - tipRect.height - TOOLTIP_MARGIN);
      }
    }

    const centeredLeft = anchorRect.left + anchorRect.width / 2 - tipRect.width / 2;
    const minLeft = bounds.left + TOOLTIP_MARGIN;
    const maxLeft = Math.max(minLeft, bounds.right - tipRect.width - TOOLTIP_MARGIN);
    const left = Math.min(maxLeft, Math.max(minLeft, centeredLeft));

    tipEl.dataset.placement = placement;
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
    tipEl.classList.add('is-visible');
    tipEl.setAttribute('aria-hidden', 'false');
  };

  const scheduleShow = (anchor: HTMLElement): void => {
    if (activeAnchor === anchor && tipEl.classList.contains('is-visible')) {
      positionAndShow(anchor);
      return;
    }
    clearTimer();
    activeAnchor = anchor;

    const isWarm =
      tipEl.classList.contains('is-visible') || Date.now() - lastHiddenAt < TOOLTIP_WARM_WINDOW_MS;
    if (isWarm || delayMs <= 0) {
      positionAndShow(anchor);
      return;
    }

    showTimer = window.setTimeout(() => {
      showTimer = null;
      if (activeAnchor === anchor) {
        positionAndShow(anchor);
      }
    }, delayMs);
  };

  document.addEventListener('pointerover', (ev) => {
    const anchor = findTooltipAnchor(ev.target);
    if (!anchor) {
      hide();
      return;
    }
    scheduleShow(anchor);
  });

  document.addEventListener('pointerout', (ev) => {
    if (!activeAnchor) return;
    const related = ev.relatedTarget;
    if (related instanceof Node && activeAnchor.contains(related)) {
      return;
    }
    const nextAnchor = findTooltipAnchor(related);
    if (nextAnchor) {
      scheduleShow(nextAnchor);
    } else {
      hide();
    }
  });

  document.addEventListener('focusin', (ev) => {
    if (!(ev.target instanceof HTMLElement)) return;
    if (!ev.target.matches(':focus-visible')) return;
    const anchor = findTooltipAnchor(ev.target);
    if (anchor) {
      scheduleShow(anchor);
    }
  });

  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('dragstart', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('wheel', hide, { passive: true });
  window.addEventListener('blur', hide);
}
