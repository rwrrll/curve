import { ipcRenderer } from 'electron';

const SWIPE_CHANNEL = 'arc:tab-swipe-nav';
const SWIPE_THRESHOLD = 115;
const GESTURE_RESET_MS = 180;
const COOLDOWN_MS = 650;

let accumX = 0;
let resetTimer: number | undefined;
let lastTriggerAt = 0;

function canAncestorScrollHorizontally(target: EventTarget | null, deltaX: number): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== document.documentElement && node !== document.body) {
    const style = window.getComputedStyle(node);
    const overflowX = style.overflowX;
    if (
      (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay') &&
      node.scrollWidth > node.clientWidth + 1
    ) {
      if (deltaX < 0 && node.scrollLeft > 0) return true;
      if (deltaX > 0 && node.scrollLeft + node.clientWidth < node.scrollWidth - 1) return true;
    }
    node = node.parentElement;
  }

  const root = document.scrollingElement;
  if (root && root.scrollWidth > root.clientWidth + 1) {
    if (deltaX < 0 && root.scrollLeft > 0) return true;
    if (deltaX > 0 && root.scrollLeft + root.clientWidth < root.scrollWidth - 1) return true;
  }

  return false;
}

window.addEventListener(
  'wheel',
  (event: WheelEvent) => {
    // Ignore synthetic/untrusted events, pinch-zoom (ctrlKey), and primarily vertical scrolls
    if (!event.isTrusted) return;
    if (event.ctrlKey || event.metaKey) return;
    const absX = Math.abs(event.deltaX);
    const absY = Math.abs(event.deltaY);
    if (absX < 4 || absX <= absY * 1.4) {
      if (absY > absX) accumX = 0;
      return;
    }

    const now = Date.now();
    if (now - lastTriggerAt < COOLDOWN_MS) {
      accumX = 0;
      return;
    }

    if (canAncestorScrollHorizontally(event.target, event.deltaX)) {
      accumX = 0;
      return;
    }

    // Reset accumulation if direction reverses
    if ((accumX > 0 && event.deltaX < 0) || (accumX < 0 && event.deltaX > 0)) {
      accumX = 0;
    }

    accumX += event.deltaX;

    window.clearTimeout(resetTimer);
    resetTimer = window.setTimeout(() => {
      accumX = 0;
    }, GESTURE_RESET_MS);

    if (accumX <= -SWIPE_THRESHOLD) {
      accumX = 0;
      lastTriggerAt = now;
      ipcRenderer.send(SWIPE_CHANNEL, 'back');
    } else if (accumX >= SWIPE_THRESHOLD) {
      accumX = 0;
      lastTriggerAt = now;
      ipcRenderer.send(SWIPE_CHANNEL, 'forward');
    }
  },
  { passive: true }
);
