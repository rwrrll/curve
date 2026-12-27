import { installTooltips, setTooltip } from '../shared/tooltips';
import {
  formatRelativeVisitTime,
  type HistorySuggestion,
} from '../../shared/history';
import { isSafeInlineFaviconDataUri } from '../../shared/private-session';
import type {
  CommandBarAction,
  CommandBarBridge,
  CommandBarMode,
  CommandBarOpenPayload,
} from '../../shared/types';
import {
  getDisplayHost,
  getMonogram,
  getMonogramColor,
  resolveNavigationInput,
  splitDisplayUrlParts,
} from '../../shared/url-utils';
import {
  type CommandBarSuggestion,
  searchWorkspace,
} from '../../shared/workspace-ops';

declare global {
  interface Window {
    arcCommandBar: CommandBarBridge;
  }
}

type CommandBarEntry =
  | {
      kind: 'navigate';
      input: string;
      mode: CommandBarMode;
      title: string;
      subtitle: string;
      navKind: 'url' | 'search';
      resolvedUrl: string;
    }
  | {
      kind: 'tab';
      suggestion: CommandBarSuggestion;
      url: string;
    }
  | {
      kind: 'space';
      suggestion: CommandBarSuggestion;
      icon?: string;
    }
  | {
      kind: 'history';
      suggestion: HistorySuggestion;
      url: string;
    }
  | {
      kind: 'command';
      command: 'migrate-arc' | 'open-history' | 'new-private-window';
      title: string;
      subtitle: string;
      shortcutHint?: string;
    };

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_ACCENT = '#6cb9d9';
const MIGRATE_ARC_QUERY_RE = /arc|migrat|import|cookie/i;
const HISTORY_COMMAND_QUERY_RE = /hist|recent|visited|browsing|curve:\/\/history/i;
const PRIVATE_WINDOW_QUERY_RE = /private|incognito|isolat/i;

const backdropEl = document.getElementById('backdrop') as HTMLDivElement;
const cardEl = document.getElementById('cmdbar-card') as HTMLElement;
const modePillEl = document.getElementById('mode-pill') as HTMLSpanElement;
const inputIconEl = document.getElementById('input-icon') as HTMLSpanElement;
const inputEl = document.getElementById('cmdbar-input') as HTMLInputElement;
const escBadgeEl = document.getElementById('esc-badge') as HTMLButtonElement;
const sectionLabelEl = document.getElementById('results-section-label') as HTMLDivElement;
const resultsEl = document.getElementById('results') as HTMLDivElement;
const footerHistoryBtn = document.getElementById('btn-footer-history') as HTMLButtonElement | null;
const footerHistoryKbd = document.getElementById('footer-history-kbd') as HTMLElement | null;

let currentPayload: CommandBarOpenPayload | null = null;
let currentEntries: CommandBarEntry[] = [];
let currentHistorySuggestions: HistorySuggestion[] = [];
let historyQuerySeq = 0;
let rowElements: HTMLButtonElement[] = [];
let selectedIndex = 0;
let actionDispatched = false;
let currentLeadingIconKind: 'search' | 'url' | null = null;
let lastMouseX = -1;
let lastMouseY = -1;

function createSvgElement(
  viewBox: string,
  children: Array<{ tag: 'circle' | 'path' | 'line'; attrs: Record<string, string> }>,
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const child of children) {
    const el = document.createElementNS(SVG_NS, child.tag);
    for (const [k, v] of Object.entries(child.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

function createSearchIcon(): SVGSVGElement {
  return createSvgElement('0 0 24 24', [
    { tag: 'circle', attrs: { cx: '11', cy: '11', r: '7' } },
    { tag: 'line', attrs: { x1: '20', y1: '20', x2: '16.2', y2: '16.2' } },
  ]);
}

function createGlobeIcon(): SVGSVGElement {
  return createSvgElement('0 0 24 24', [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } },
    { tag: 'path', attrs: { d: 'M3.6 9h16.8' } },
    { tag: 'path', attrs: { d: 'M3.6 15h16.8' } },
    { tag: 'path', attrs: { d: 'M12 3a13.5 13.5 0 0 0 0 18' } },
    { tag: 'path', attrs: { d: 'M12 3a13.5 13.5 0 0 1 0 18' } },
  ]);
}

function createCommandIcon(): SVGSVGElement {
  return createSvgElement('0 0 24 24', [
    { tag: 'path', attrs: { d: 'M12 3v12' } },
    { tag: 'path', attrs: { d: 'M7 10l5 5 5-5' } },
    { tag: 'path', attrs: { d: 'M5 19h14' } },
  ]);
}

function createHistoryIcon(): SVGSVGElement {
  return createSvgElement('0 0 24 24', [
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } },
    { tag: 'path', attrs: { d: 'M12 7v5l3.5 2' } },
  ]);
}

function createPrivateIcon(): SVGSVGElement {
  return createSvgElement('0 0 24 24', [
    {
      tag: 'path',
      attrs: { d: 'M12 3l7 3v5.5c0 4.5-3 8.2-7 9.5-4-1.3-7-5-7-9.5V6l7-3z' },
    },
  ]);
}

function normalizeUrlKey(rawUrl: string): string {
  return rawUrl.trim().toLowerCase().replace(/\/+$/, '');
}

function setLeadingInputIcon(kind: 'search' | 'url'): void {
  if (currentLeadingIconKind === kind) return;
  currentLeadingIconKind = kind;
  inputIconEl.replaceChildren(kind === 'url' ? createGlobeIcon() : createSearchIcon());
}

function getSearchEngineLabel(searchEngineUrl: string): string {
  const host = getDisplayHost(searchEngineUrl).toLowerCase();
  if (!host || host.includes('google.')) return 'Google Search';
  if (host.includes('duckduckgo.')) return 'DuckDuckGo Search';
  if (host.includes('kagi.')) return 'Kagi Search';
  if (host.includes('bing.')) return 'Bing Search';
  if (host.includes('brave.')) return 'Brave Search';
  if (host.includes('perplexity.')) return 'Perplexity Search';
  return `Search on ${host}`;
}

function getTabFullUrl(payload: CommandBarOpenPayload, suggestion: CommandBarSuggestion): string {
  const rtUrl = payload.runtime[suggestion.id]?.currentUrl;
  if (rtUrl && rtUrl.length > 0) return rtUrl;
  const item = payload.workspace.items[suggestion.id];
  if (item && item.type === 'tab' && item.url.length > 0) {
    return item.url;
  }
  return suggestion.subtitle;
}

function buildEntries(payload: CommandBarOpenPayload, rawQuery: string): CommandBarEntry[] {
  const q = rawQuery.trim();
  const suggestions = searchWorkspace(payload.workspace, q, payload.runtime, 10);
  const entries: CommandBarEntry[] = [];

  if (q.length > 0) {
    const resolved = resolveNavigationInput(q, payload.workspace.searchEngineUrl);
    setLeadingInputIcon(resolved.kind);

    entries.push({
      kind: 'navigate',
      input: q,
      mode: payload.mode,
      title: resolved.kind === 'url' ? resolved.displayLabel : `Search for "${q}"`,
      subtitle:
        resolved.kind === 'url'
          ? resolved.url
          : getSearchEngineLabel(payload.workspace.searchEngineUrl),
      navKind: resolved.kind,
      resolvedUrl: resolved.url,
    });

    if (PRIVATE_WINDOW_QUERY_RE.test(q)) {
      const shortcutHint = payload.platform === 'darwin' ? '⇧⌘N' : 'Ctrl+Shift+N';
      entries.push({
        kind: 'command',
        command: 'new-private-window',
        title: 'New Private Window',
        subtitle: 'Open an isolated private window with its own ephemeral session',
        shortcutHint,
      });
    }

    if (!payload.isPrivate && HISTORY_COMMAND_QUERY_RE.test(q)) {
      const shortcutHint = payload.platform === 'darwin' ? '⌘Y' : 'Ctrl+H';
      entries.push({
        kind: 'command',
        command: 'open-history',
        title: 'Open History',
        subtitle: 'Search browsing history by text or date range',
        shortcutHint,
      });
    }

    if (!payload.isPrivate && MIGRATE_ARC_QUERY_RE.test(q)) {
      entries.push({
        kind: 'command',
        command: 'migrate-arc',
        title: 'Migrate from Arc…',
        subtitle: 'Import Spaces, Folders, Tabs, Cookies & Site Storage',
      });
    }
  } else {
    setLeadingInputIcon(payload.mode === 'navigate' ? 'url' : 'search');
  }

  const shownUrls = new Set<string>();
  for (const suggestion of suggestions) {
    if (suggestion.kind === 'tab') {
      const tabUrl = getTabFullUrl(payload, suggestion);
      shownUrls.add(normalizeUrlKey(tabUrl));
      entries.push({
        kind: 'tab',
        suggestion,
        url: tabUrl,
      });
    } else {
      entries.push({
        kind: 'space',
        suggestion,
        icon: payload.workspace.spaces.find((s) => s.id === suggestion.id)?.icon,
      });
    }
  }

  if (q.length > 0 && currentHistorySuggestions.length > 0) {
    for (const hist of currentHistorySuggestions) {
      const key = normalizeUrlKey(hist.url);
      if (shownUrls.has(key)) continue;
      shownUrls.add(key);
      entries.push({
        kind: 'history',
        suggestion: hist,
        url: hist.url,
      });
    }
  }

  return entries;
}

function createMonogramEl(title: string, url: string): HTMLSpanElement {
  const mono = document.createElement('span');
  mono.className = 'row-monogram';
  const host = getDisplayHost(url);
  mono.style.backgroundColor = getMonogramColor(host || title || url);
  mono.textContent = getMonogram(title, url);
  return mono;
}

function createRowIcon(entry: CommandBarEntry): HTMLSpanElement {
  const iconWrap = document.createElement('span');
  iconWrap.className = 'row-icon';

  if (entry.kind === 'navigate') {
    iconWrap.classList.add('icon-navigate');
    iconWrap.appendChild(
      entry.navKind === 'url' ? createGlobeIcon() : createSearchIcon(),
    );
    return iconWrap;
  }

  if (entry.kind === 'command') {
    iconWrap.classList.add('icon-navigate');
    iconWrap.appendChild(
      entry.command === 'open-history'
        ? createHistoryIcon()
        : entry.command === 'new-private-window'
          ? createPrivateIcon()
          : createCommandIcon(),
    );
    return iconWrap;
  }

  if (entry.kind === 'history') {
    const { suggestion, url } = entry;
    const favicon = suggestion.favicon?.trim();
    if (favicon && isSafeInlineFaviconDataUri(favicon)) {
      const img = document.createElement('img');
      img.className = 'row-favicon';
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.src = favicon;
      img.addEventListener('error', () => {
        if (img.parentElement === iconWrap) {
          iconWrap.style.background = 'transparent';
          iconWrap.replaceChild(createMonogramEl(suggestion.title, url), img);
        }
      });
      iconWrap.appendChild(img);
    } else {
      iconWrap.style.background = 'transparent';
      iconWrap.appendChild(createMonogramEl(suggestion.title, url));
    }
    return iconWrap;
  }

  if (entry.kind === 'space') {
    const accent = entry.suggestion.spaceAccent || DEFAULT_ACCENT;
    const badge = document.createElement('span');
    badge.className = 'row-space-badge';
    badge.style.backgroundColor = `${accent}29`;
    badge.style.borderColor = `${accent}66`;

    if (entry.icon && entry.icon.trim().length > 0) {
      badge.textContent = entry.icon.trim();
    } else {
      const dot = document.createElement('span');
      dot.className = 'row-space-dot';
      dot.style.backgroundColor = accent;
      badge.appendChild(dot);
    }

    iconWrap.style.background = 'transparent';
    iconWrap.appendChild(badge);
    return iconWrap;
  }

  // Tab entry: cached inline data: favicon with monogram fallback
  const { suggestion, url } = entry;
  const favicon = suggestion.favicon?.trim();
  if (favicon && isSafeInlineFaviconDataUri(favicon)) {
    const img = document.createElement('img');
    img.className = 'row-favicon';
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.src = favicon;
    img.addEventListener('error', () => {
      if (img.parentElement === iconWrap) {
        iconWrap.style.background = 'transparent';
        iconWrap.replaceChild(createMonogramEl(suggestion.title, url), img);
      }
    });
    iconWrap.appendChild(img);
  } else {
    iconWrap.style.background = 'transparent';
    iconWrap.appendChild(createMonogramEl(suggestion.title, url));
  }

  if (suggestion.loaded) {
    const liveDot = document.createElement('span');
    liveDot.className = 'row-live-dot';
    setTooltip(liveDot, 'Loaded tab');
    iconWrap.appendChild(liveDot);
  }

  return iconWrap;
}

function getActionHint(entry: CommandBarEntry): string {
  if (entry.kind === 'navigate') {
    return entry.navKind === 'url' ? 'Open URL' : 'Search';
  }
  if (entry.kind === 'command') {
    return entry.shortcutHint ?? 'Run';
  }
  if (entry.kind === 'history') {
    return 'Open URL';
  }
  if (entry.kind === 'space') {
    return 'Switch Space';
  }
  return 'Switch Tab';
}

function createSpacePill(label: string, accent: string): HTMLSpanElement {
  const pill = document.createElement('span');
  pill.className = 'space-pill';

  const dot = document.createElement('span');
  dot.className = 'space-pill-dot';
  dot.style.backgroundColor = accent;

  const text = document.createElement('span');
  text.className = 'space-pill-label';
  text.textContent = label;

  pill.append(dot, text);
  return pill;
}

function updateSelectedRow(nextIndex: number, scrollIntoView: boolean): void {
  if (currentEntries.length === 0) {
    selectedIndex = 0;
    return;
  }

  const clamped = ((nextIndex % currentEntries.length) + currentEntries.length) % currentEntries.length;
  const prevRow = rowElements[selectedIndex];
  if (prevRow) {
    prevRow.classList.remove('selected');
    prevRow.setAttribute('aria-selected', 'false');
  }

  selectedIndex = clamped;
  const nextRow = rowElements[selectedIndex];
  if (nextRow) {
    nextRow.classList.add('selected');
    nextRow.setAttribute('aria-selected', 'true');
    if (scrollIntoView) {
      nextRow.scrollIntoView({ block: 'nearest' });
    }
  }
}

function renderResults(preserveSelection = false): void {
  if (!currentPayload) return;

  const rawQuery = inputEl.value;
  const q = rawQuery.trim();
  const prevSelectedIndex = selectedIndex;
  currentEntries = buildEntries(currentPayload, rawQuery);
  rowElements = [];
  selectedIndex = preserveSelection
    ? Math.max(0, Math.min(prevSelectedIndex, Math.max(0, currentEntries.length - 1)))
    : 0;

  if (q.length === 0 && currentEntries.length > 0) {
    sectionLabelEl.textContent = 'Recent & Open Tabs';
    sectionLabelEl.hidden = false;
  } else {
    sectionLabelEl.hidden = true;
  }

  const frag = document.createDocumentFragment();

  if (currentEntries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'result-empty';
    empty.textContent = 'Type a URL or search query to get started';
    frag.appendChild(empty);
    resultsEl.replaceChildren(frag);
    return;
  }

  currentEntries.forEach((entry, index) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = index === selectedIndex ? 'result-row selected' : 'result-row';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', index === selectedIndex ? 'true' : 'false');
    row.tabIndex = -1;

    const icon = createRowIcon(entry);

    const textWrap = document.createElement('div');
    textWrap.className = 'row-text';

    const titleEl = document.createElement('span');
    titleEl.className = 'row-title';
    titleEl.textContent =
      entry.kind === 'navigate' || entry.kind === 'command'
        ? entry.title
        : entry.kind === 'history'
          ? entry.suggestion.title.trim() || getDisplayHost(entry.url) || entry.url
          : entry.suggestion.title;

    textWrap.appendChild(titleEl);

    let rawUrl: string | undefined;
    if (entry.kind === 'tab') {
      const rtUrl = currentPayload?.runtime[entry.suggestion.id]?.currentUrl;
      const item = currentPayload?.workspace.items[entry.suggestion.id];
      rawUrl = rtUrl || (item?.type === 'tab' ? item.url : undefined);
    } else if (entry.kind === 'history') {
      rawUrl = entry.url;
    } else if (entry.kind === 'navigate' && entry.navKind === 'url') {
      rawUrl = entry.resolvedUrl;
    }
    const urlParts = rawUrl ? splitDisplayUrlParts(rawUrl) : null;

    if (urlParts) {
      textWrap.classList.add('has-url-line');
      const urlLine = document.createElement('div');
      urlLine.className = 'row-url-line';
      if (urlParts.subdomain) {
        const subEl = document.createElement('span');
        subEl.className = 'row-subtitle-sub';
        subEl.textContent = urlParts.subdomain;
        urlLine.appendChild(subEl);
      }
      const domEl = document.createElement('span');
      domEl.className = 'row-subtitle-domain';
      domEl.textContent = urlParts.domain;
      urlLine.appendChild(domEl);
      if (urlParts.path) {
        const pathEl = document.createElement('span');
        pathEl.className = 'row-subtitle-path';
        pathEl.textContent = urlParts.path;
        urlLine.appendChild(pathEl);
      }
      textWrap.appendChild(urlLine);
    } else {
      const subtitleEl = document.createElement('span');
      subtitleEl.className = 'row-subtitle';
      subtitleEl.textContent =
        entry.kind === 'navigate' || entry.kind === 'command'
          ? entry.subtitle
          : entry.kind === 'history'
            ? entry.url
            : entry.suggestion.subtitle;
      textWrap.appendChild(subtitleEl);
    }

    const metaWrap = document.createElement('div');
    metaWrap.className = 'row-meta';

    if (entry.kind === 'command') {
      const activeAccent =
        currentPayload?.workspace.spaces.find(
          (s) => s.id === currentPayload?.activeSpaceId,
        )?.theme.accent || DEFAULT_ACCENT;
      metaWrap.appendChild(createSpacePill('Command', activeAccent));
    } else if (entry.kind === 'history') {
      const activeAccent =
        currentPayload?.workspace.spaces.find(
          (s) => s.id === currentPayload?.activeSpaceId,
        )?.theme.accent || DEFAULT_ACCENT;
      const rel = formatRelativeVisitTime(entry.suggestion.lastVisitedAt);
      metaWrap.appendChild(createSpacePill(`History · ${rel}`, activeAccent));
    } else if (entry.kind === 'tab') {
      const spaceLabel =
        entry.suggestion.spaceTitle ||
        (entry.suggestion.section === 'favorites' ? 'Favorites' : '');
      if (spaceLabel) {
        metaWrap.appendChild(
          createSpacePill(spaceLabel, entry.suggestion.spaceAccent || DEFAULT_ACCENT),
        );
      }
    }

    const hintEl = document.createElement('span');
    hintEl.className = 'action-hint';
    hintEl.textContent = getActionHint(entry);
    metaWrap.appendChild(hintEl);

    row.append(icon, textWrap, metaWrap);

    row.addEventListener('mousemove', (e) => {
      if (e.clientX === lastMouseX && e.clientY === lastMouseY) return;
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
      if (selectedIndex !== index) {
        updateSelectedRow(index, false);
      }
    });

    row.addEventListener('mousedown', (e) => {
      // Prevent focus steal before click executes
      e.preventDefault();
    });

    row.addEventListener('click', () => {
      executeEntry(entry);
    });

    rowElements.push(row);
    frag.appendChild(row);
  });

  resultsEl.replaceChildren(frag);
  resultsEl.scrollTop = 0;
}

function dispatchAction(action: CommandBarAction): void {
  if (actionDispatched) return;
  actionDispatched = true;
  backdropEl.classList.remove('is-open');
  void window.arcCommandBar.sendAction(action);
}

function executeEntry(entry: CommandBarEntry): void {
  if (entry.kind === 'navigate') {
    dispatchAction({
      kind: 'navigate',
      input: entry.input,
      mode: entry.mode,
    });
    return;
  }

  if (entry.kind === 'command') {
    dispatchAction({
      kind: 'run-command',
      command: entry.command,
    });
    return;
  }

  if (entry.kind === 'history') {
    dispatchAction({
      kind: 'navigate',
      input: entry.url,
      mode: currentPayload?.mode ?? 'new-tab',
    });
    return;
  }

  if (entry.kind === 'space') {
    dispatchAction({
      kind: 'switch-space',
      spaceId: entry.suggestion.id,
    });
    return;
  }

  dispatchAction({
    kind: 'switch-tab',
    tabId: entry.suggestion.id,
    ...(entry.suggestion.spaceId !== undefined
      ? { spaceId: entry.suggestion.spaceId }
      : {}),
  });
}

function refreshHistorySuggestions(): void {
  const q = inputEl.value.trim();
  const seq = ++historyQuerySeq;
  if (!q || currentPayload?.isPrivate || !window.arcCommandBar?.searchHistory) {
    currentHistorySuggestions = [];
    return;
  }

  void window.arcCommandBar
    .searchHistory(q, 6)
    .then((items) => {
      if (seq !== historyQuerySeq) return;
      currentHistorySuggestions = items;
      renderResults(true);
    })
    .catch(() => {
      if (seq !== historyQuerySeq) return;
      currentHistorySuggestions = [];
    });
}

function handleOpen(payload: CommandBarOpenPayload): void {
  currentPayload = payload;
  currentHistorySuggestions = [];
  historyQuerySeq += 1;
  actionDispatched = false;
  lastMouseX = -1;
  lastMouseY = -1;

  if (footerHistoryBtn) {
    footerHistoryBtn.hidden = Boolean(payload.isPrivate);
  }
  if (footerHistoryKbd) {
    footerHistoryKbd.textContent = payload.platform === 'darwin' ? '⌘Y' : 'Ctrl+H';
  }

  // Sync mode pill & active space accent
  if (payload.mode === 'navigate') {
    modePillEl.textContent = payload.isPrivate ? 'Private URL' : 'URL';
    modePillEl.className = 'mode-pill mode-navigate';
  } else {
    modePillEl.textContent = payload.isPrivate ? 'Private Tab' : 'New Tab';
    modePillEl.className = 'mode-pill mode-new-tab';
  }

  const activeSpaceAccent =
    payload.systemTheme?.accent ||
    payload.workspace.spaces.find((s) => s.id === payload.activeSpaceId)?.theme.accent ||
    DEFAULT_ACCENT;
  cardEl.style.setProperty('--space-accent', activeSpaceAccent);

  inputEl.value = payload.initialQuery;
  selectedIndex = 0;
  renderResults();
  if (payload.initialQuery.trim().length > 0) {
    refreshHistorySuggestions();
  }

  // Trigger entrance animation cleanly on every reopen
  backdropEl.classList.remove('is-open');
  void backdropEl.offsetWidth;
  backdropEl.classList.add('is-open');

  const focusAndSelect = () => {
    inputEl.focus();
    if (payload.initialQuery.length > 0) {
      inputEl.select();
    }
  };
  focusAndSelect();
  requestAnimationFrame(focusAndSelect);
}

inputEl.addEventListener('input', () => {
  renderResults();
  refreshHistorySuggestions();
});

footerHistoryBtn?.addEventListener('click', () => {
  dispatchAction({ kind: 'run-command', command: 'open-history' });
});

backdropEl.addEventListener('mousedown', (e) => {
  if (e.target === backdropEl) {
    e.preventDefault();
    dispatchAction({ kind: 'dismiss' });
  }
});

cardEl.addEventListener('mousedown', (e) => {
  // Keep focus on the input when clicking non-interactive card chrome
  if (
    e.target !== inputEl &&
    !(e.target instanceof Element && e.target.closest('button'))
  ) {
    requestAnimationFrame(() => inputEl.focus());
  }
});

escBadgeEl.addEventListener('click', () => {
  dispatchAction({ kind: 'dismiss' });
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    dispatchAction({ kind: 'dismiss' });
    return;
  }

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    updateSelectedRow(selectedIndex + 1, true);
    return;
  }

  if (e.key === 'ArrowUp') {
    e.preventDefault();
    updateSelectedRow(selectedIndex - 1, true);
    return;
  }

  if (e.key === 'Tab') {
    e.preventDefault();
    const selected = currentEntries[selectedIndex];
    if (
      selected &&
      (selected.kind === 'tab' || selected.kind === 'history') &&
      selected.url.length > 0
    ) {
      inputEl.value = selected.url;
      inputEl.focus();
      inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
      renderResults();
      refreshHistorySuggestions();
    }
    return;
  }

  if (e.key === 'Enter') {
    e.preventDefault();
    const selected = currentEntries[selectedIndex];
    if (selected) {
      executeEntry(selected);
      return;
    }
    const q = inputEl.value.trim();
    if (q.length > 0 && currentPayload) {
      dispatchAction({
        kind: 'navigate',
        input: q,
        mode: currentPayload.mode,
      });
    }
  }
});

// Initialize default icon, CSS tooltips, and subscribe to main-process open events
installTooltips();
setLeadingInputIcon('search');

if (window.arcCommandBar) {
  window.arcCommandBar.onOpen(handleOpen);
}
