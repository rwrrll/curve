import { installTooltips, setTooltip } from '../shared/tooltips';
import {
  formatHistoryClockTime,
  formatHistoryDayLabel,
  getClearRangeLabel,
  getDateRangeBounds,
  getHistoryDayKey,
  type HistoryClearRange,
  type HistoryDatePreset,
  type HistoryEntry,
} from '../../shared/history';
import { isSafeInlineFaviconDataUri } from '../../shared/private-session';
import type { HistoryBridge, HistoryOpenPayload } from '../../shared/types';
import {
  getDisplayHost,
  getMonogram,
  getMonogramColor,
  splitDisplayUrlParts,
} from '../../shared/url-utils';

declare global {
  interface Window {
    arcHistory: HistoryBridge;
  }
}

const PAGE_SIZE = 150;
const DEFAULT_ACCENT = '#6cb9d9';

const pageEl = document.getElementById('hist-page') as HTMLDivElement;
const scrollEl = document.querySelector('.hist-scroll') as HTMLElement;
const countEl = document.getElementById('hist-count') as HTMLSpanElement;
const openClearBtn = document.getElementById('btn-open-clear') as HTMLButtonElement;

const searchInput = document.getElementById('hist-search-input') as HTMLInputElement;
const clearSearchBtn = document.getElementById('btn-clear-search') as HTMLButtonElement;
const presetBtns = Array.from(
  document.querySelectorAll<HTMLButtonElement>('.hist-preset-btn'),
);
const dateInputsWrap = document.getElementById('hist-date-inputs') as HTMLDivElement;
const dateFromInput = document.getElementById('hist-date-from') as HTMLInputElement;
const dateToInput = document.getElementById('hist-date-to') as HTMLInputElement;
const resetDatesBtn = document.getElementById('btn-reset-dates') as HTMLButtonElement;

const selectionBarEl = document.getElementById('hist-selection-bar') as HTMLDivElement;
const selectAllCheckbox = document.getElementById('hist-select-all') as HTMLInputElement;
const selectionTextEl = document.getElementById('hist-selection-text') as HTMLSpanElement;
const selectionActionsEl = document.getElementById('hist-selection-actions') as HTMLDivElement;
const clearSelectionBtn = document.getElementById('btn-clear-selection') as HTMLButtonElement;
const deleteSelectedBtn = document.getElementById('btn-delete-selected') as HTMLButtonElement;

const listEl = document.getElementById('hist-list') as HTMLDivElement;
const loadMoreWrapEl = document.getElementById('hist-load-more-wrap') as HTMLDivElement;
const loadMoreBtn = document.getElementById('btn-load-more') as HTMLButtonElement;

const clearConfirmBackdrop = document.getElementById('clear-confirm-backdrop') as HTMLDivElement;
const clearConfirmCloseBtn = document.getElementById('btn-clear-confirm-close') as HTMLButtonElement;
const clearRangeRadios = Array.from(
  document.querySelectorAll<HTMLInputElement>('input[name="clear-range"]'),
);
const clearConfirmSummaryEl = document.getElementById('clear-confirm-summary') as HTMLDivElement;
const clearCancelBtn = document.getElementById('btn-clear-cancel') as HTMLButtonElement;
const clearConfirmBtn = document.getElementById('btn-clear-confirm') as HTMLButtonElement;

let currentPlatform: NodeJS.Platform = 'darwin';
let activePreset: HistoryDatePreset = 'all';
let entries: HistoryEntry[] = [];
let totalCount = 0;
let hasMore = false;
const selectedIds = new Set<number>();
let lastClickedIndex: number | null = null;
let searchTimer: number | null = null;
let searchSeq = 0;
let clearCountSeq = 0;
let pendingClearCount = 0;

function isMacPlatform(): boolean {
  return currentPlatform === 'darwin';
}

function getSelectedClearRange(): HistoryClearRange {
  const checked = clearRangeRadios.find((r) => r.checked);
  const val = checked?.value;
  if (val === 'last-hour' || val === 'last-day' || val === 'last-week' || val === 'all') {
    return val;
  }
  return 'last-hour';
}

function hasActiveFilter(): boolean {
  return (
    searchInput.value.trim().length > 0 ||
    (activePreset !== 'all' && activePreset !== 'custom') ||
    dateFromInput.value.length > 0 ||
    dateToInput.value.length > 0
  );
}

function syncPresetButtons(): void {
  for (const btn of presetBtns) {
    const preset = btn.dataset.preset as HistoryDatePreset | undefined;
    btn.classList.toggle('is-active', preset === activePreset);
  }
  const showCustomDates = activePreset === 'custom';
  dateInputsWrap.hidden = !showCustomDates;
  resetDatesBtn.hidden = !showCustomDates || (!dateFromInput.value && !dateToInput.value);
}

function syncSelectionUi(): void {
  const visibleIds = new Set(entries.map((e) => e.id));
  for (const id of Array.from(selectedIds)) {
    if (!visibleIds.has(id)) {
      selectedIds.delete(id);
    }
  }

  const count = selectedIds.size;
  selectionBarEl.hidden = entries.length === 0;
  selectionBarEl.classList.toggle('has-selection', count > 0);
  selectionActionsEl.hidden = count === 0;

  if (entries.length === 0) {
    selectAllCheckbox.checked = false;
    selectAllCheckbox.indeterminate = false;
    selectAllCheckbox.disabled = true;
    selectionTextEl.textContent = 'Select all';
  } else {
    selectAllCheckbox.disabled = false;
    selectAllCheckbox.checked = count > 0 && count === entries.length;
    selectAllCheckbox.indeterminate = count > 0 && count < entries.length;
    selectionTextEl.textContent =
      count > 0 ? `${count} selected` : `Select all (${entries.length})`;
  }

  deleteSelectedBtn.textContent = count > 0 ? `Delete Selected (${count})` : 'Delete Selected';
}

function createMonogramEl(title: string, url: string): HTMLSpanElement {
  const mono = document.createElement('span');
  mono.className = 'hist-monogram';
  const host = getDisplayHost(url);
  mono.style.backgroundColor = getMonogramColor(host || title || url);
  mono.textContent = getMonogram(title, url);
  return mono;
}

function createRowIcon(entry: HistoryEntry): HTMLSpanElement {
  const wrap = document.createElement('span');
  wrap.className = 'hist-row-icon';
  const favicon = entry.favicon?.trim();
  if (favicon && isSafeInlineFaviconDataUri(favicon)) {
    const img = document.createElement('img');
    img.className = 'hist-favicon';
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.src = favicon;
    img.addEventListener('error', () => {
      if (img.parentElement === wrap) {
        wrap.replaceChild(createMonogramEl(entry.title, entry.url), img);
      }
    });
    wrap.appendChild(img);
  } else {
    wrap.appendChild(createMonogramEl(entry.title, entry.url));
  }
  return wrap;
}

function renderList(): void {
  clearSearchBtn.hidden = searchInput.value.length === 0;
  countEl.textContent =
    totalCount > 0
      ? `${totalCount.toLocaleString()} ${totalCount === 1 ? 'entry' : 'entries'}`
      : '';
  loadMoreWrapEl.hidden = !hasMore;
  syncSelectionUi();

  const frag = document.createDocumentFragment();

  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hist-empty';
    const msg = document.createElement('p');
    msg.textContent = hasActiveFilter()
      ? 'No history entries match your current search or date range.'
      : 'No browsing history recorded yet. Pages you visit will appear here.';
    empty.appendChild(msg);

    if (hasActiveFilter()) {
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'hist-ghost-btn';
      resetBtn.textContent = 'Clear filters';
      resetBtn.addEventListener('click', () => {
        searchInput.value = '';
        dateFromInput.value = '';
        dateToInput.value = '';
        activePreset = 'all';
        syncPresetButtons();
        void fetchEntries(false);
      });
      empty.appendChild(resetBtn);
    }

    frag.appendChild(empty);
    listEl.replaceChildren(frag);
    return;
  }

  const now = Date.now();
  let lastDayKey = '';

  entries.forEach((entry, index) => {
    const dayKey = getHistoryDayKey(entry.visitedAt);
    if (dayKey !== lastDayKey) {
      lastDayKey = dayKey;
      const dayHeader = document.createElement('div');
      dayHeader.className = 'hist-day-header';
      dayHeader.textContent = formatHistoryDayLabel(entry.visitedAt, now);
      frag.appendChild(dayHeader);
    }

    const row = document.createElement('div');
    row.className = selectedIds.has(entry.id) ? 'hist-row is-selected' : 'hist-row';
    row.setAttribute('role', 'listitem');
    row.dataset.id = String(entry.id);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'hist-row-checkbox';
    checkbox.checked = selectedIds.has(entry.id);
    checkbox.setAttribute('aria-label', `Select ${entry.title || entry.url}`);
    checkbox.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const targetChecked = checkbox.checked;
      if (ev.shiftKey && lastClickedIndex !== null && lastClickedIndex !== index) {
        const start = Math.min(lastClickedIndex, index);
        const end = Math.max(lastClickedIndex, index);
        for (let i = start; i <= end; i += 1) {
          const item = entries[i];
          if (!item) continue;
          if (targetChecked) selectedIds.add(item.id);
          else selectedIds.delete(item.id);
        }
        renderList();
      } else {
        if (targetChecked) selectedIds.add(entry.id);
        else selectedIds.delete(entry.id);
        row.classList.toggle('is-selected', targetChecked);
        syncSelectionUi();
      }
      lastClickedIndex = index;
    });

    const iconEl = createRowIcon(entry);

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'hist-row-main';
    mainBtn.dataset.url = entry.url;
    setTooltip(mainBtn, entry.url);
    mainBtn.addEventListener('click', (ev) => {
      const background = ev.metaKey || ev.ctrlKey;
      void window.arcHistory.openUrl(entry.url, { background });
    });

    const titleEl = document.createElement('span');
    titleEl.className = 'hist-row-title';
    titleEl.textContent = entry.title.trim() || getDisplayHost(entry.url) || entry.url;
    mainBtn.appendChild(titleEl);

    const urlLine = document.createElement('span');
    urlLine.className = 'hist-row-url';
    const parts = splitDisplayUrlParts(entry.url);
    if (parts) {
      if (parts.subdomain) {
        const sub = document.createElement('span');
        sub.className = 'hist-url-sub';
        sub.textContent = parts.subdomain;
        urlLine.appendChild(sub);
      }
      const dom = document.createElement('span');
      dom.className = 'hist-url-domain';
      dom.textContent = parts.domain;
      urlLine.appendChild(dom);
      if (parts.path) {
        const p = document.createElement('span');
        p.className = 'hist-url-path';
        p.textContent = parts.path;
        urlLine.appendChild(p);
      }
    } else {
      const dom = document.createElement('span');
      dom.className = 'hist-url-domain';
      dom.textContent = entry.url;
      urlLine.appendChild(dom);
    }
    mainBtn.appendChild(urlLine);

    const rightWrap = document.createElement('div');
    rightWrap.className = 'hist-row-right';

    const actions = document.createElement('div');
    actions.className = 'hist-row-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'hist-row-action-btn';
    copyBtn.textContent = 'Copy';
    setTooltip(copyBtn, 'Copy URL');
    copyBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void window.arcHistory.copyUrl(entry.url);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'hist-row-action-btn danger';
    delBtn.textContent = 'Delete';
    setTooltip(delBtn, 'Delete entry');
    delBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void deleteEntryIds([entry.id]);
    });

    actions.append(copyBtn, delBtn);

    const timeEl = document.createElement('span');
    timeEl.className = 'hist-row-time';
    timeEl.textContent = formatHistoryClockTime(entry.visitedAt);
    setTooltip(timeEl, new Date(entry.visitedAt).toLocaleString());

    rightWrap.append(actions, timeEl);

    row.append(checkbox, iconEl, mainBtn, rightWrap);
    frag.appendChild(row);
  });

  listEl.replaceChildren(frag);
}

async function fetchEntries(append: boolean): Promise<void> {
  const seq = ++searchSeq;
  const bounds = getDateRangeBounds(activePreset, dateFromInput.value, dateToInput.value);
  const offset = append ? entries.length : 0;

  const result = await window.arcHistory.search({
    query: searchInput.value.trim() || undefined,
    fromMs: bounds.fromMs,
    toMs: bounds.toMs,
    limit: PAGE_SIZE,
    offset,
  });

  if (seq !== searchSeq) return;

  if (append) {
    entries = [...entries, ...result.entries];
  } else {
    entries = result.entries;
    lastClickedIndex = null;
    scrollEl.scrollTop = 0;
  }
  totalCount = result.totalCount;
  hasMore = result.hasMore;
  renderList();
}

function scheduleSearch(): void {
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
  }
  searchTimer = window.setTimeout(() => {
    searchTimer = null;
    void fetchEntries(false);
  }, 90);
}

async function deleteEntryIds(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const deleted = await window.arcHistory.deleteEntries(ids);
  if (deleted > 0) {
    for (const id of ids) {
      selectedIds.delete(id);
    }
    await fetchEntries(false);
  }
}

async function updateClearRangePreview(): Promise<void> {
  const seq = ++clearCountSeq;
  const range = getSelectedClearRange();
  clearConfirmSummaryEl.textContent = 'Checking matching entries…';
  clearConfirmSummaryEl.classList.remove('is-empty');
  clearConfirmBtn.disabled = true;

  const count = await window.arcHistory.countRange(range);
  if (seq !== clearCountSeq) return;
  pendingClearCount = count;

  const label = getClearRangeLabel(range);
  if (count === 0) {
    clearConfirmSummaryEl.textContent = `No history entries found from ${label}.`;
    clearConfirmSummaryEl.classList.add('is-empty');
    clearConfirmBtn.disabled = true;
    clearConfirmBtn.textContent = 'Clear History';
  } else {
    const noun = count === 1 ? 'entry' : 'entries';
    clearConfirmSummaryEl.textContent =
      range === 'all'
        ? `This will permanently delete all ${count.toLocaleString()} history ${noun}. This action cannot be undone.`
        : `This will permanently delete ${count.toLocaleString()} history ${noun} from ${label}. This action cannot be undone.`;
    clearConfirmSummaryEl.classList.remove('is-empty');
    clearConfirmBtn.disabled = false;
    clearConfirmBtn.textContent =
      range === 'all' ? 'Clear All History' : `Clear ${count.toLocaleString()} ${noun}`;
  }
}

function openClearConfirmDialog(): void {
  clearConfirmBackdrop.hidden = false;
  void updateClearRangePreview();
}

function closeClearConfirmDialog(): void {
  clearConfirmBackdrop.hidden = true;
}

function applyThemePayload(payload: HistoryOpenPayload, focusSearch: boolean): void {
  currentPlatform = payload.platform;

  const accent = payload.systemTheme?.accent || payload.accent || DEFAULT_ACCENT;
  pageEl.style.setProperty('--space-accent', accent);
  syncPresetButtons();

  if (focusSearch) {
    const focusInput = () => {
      searchInput.focus();
      searchInput.select();
    };
    focusInput();
    requestAnimationFrame(focusInput);
  }
}

// Event listeners

searchInput.addEventListener('input', () => {
  clearSearchBtn.hidden = searchInput.value.length === 0;
  scheduleSearch();
});

clearSearchBtn.addEventListener('click', () => {
  searchInput.value = '';
  clearSearchBtn.hidden = true;
  searchInput.focus();
  void fetchEntries(false);
});

for (const btn of presetBtns) {
  btn.addEventListener('click', () => {
    const preset = btn.dataset.preset as HistoryDatePreset | undefined;
    if (!preset) return;
    activePreset = preset;
    if (preset !== 'custom') {
      dateFromInput.value = '';
      dateToInput.value = '';
    }
    syncPresetButtons();
    if (preset === 'custom' && !dateFromInput.value && !dateToInput.value) {
      dateFromInput.focus();
    }
    void fetchEntries(false);
  });
}

function handleCustomDateChange(): void {
  activePreset = 'custom';
  syncPresetButtons();
  void fetchEntries(false);
}

dateFromInput.addEventListener('change', handleCustomDateChange);
dateToInput.addEventListener('change', handleCustomDateChange);

resetDatesBtn.addEventListener('click', () => {
  dateFromInput.value = '';
  dateToInput.value = '';
  syncPresetButtons();
  void fetchEntries(false);
});

selectAllCheckbox.addEventListener('change', () => {
  if (selectAllCheckbox.checked) {
    for (const entry of entries) {
      selectedIds.add(entry.id);
    }
  } else {
    selectedIds.clear();
  }
  renderList();
});

clearSelectionBtn.addEventListener('click', () => {
  selectedIds.clear();
  renderList();
});

deleteSelectedBtn.addEventListener('click', () => {
  void deleteEntryIds(Array.from(selectedIds));
});

loadMoreBtn.addEventListener('click', () => {
  void fetchEntries(true);
});

openClearBtn.addEventListener('click', () => {
  openClearConfirmDialog();
});

clearConfirmCloseBtn.addEventListener('click', () => {
  closeClearConfirmDialog();
});

clearCancelBtn.addEventListener('click', () => {
  closeClearConfirmDialog();
});

clearConfirmBackdrop.addEventListener('mousedown', (ev) => {
  if (ev.target === clearConfirmBackdrop) {
    ev.preventDefault();
    closeClearConfirmDialog();
  }
});

for (const radio of clearRangeRadios) {
  radio.addEventListener('change', () => {
    void updateClearRangePreview();
  });
}

clearConfirmBtn.addEventListener('click', async () => {
  if (pendingClearCount <= 0) return;
  const range = getSelectedClearRange();
  clearConfirmBtn.disabled = true;
  await window.arcHistory.clearRange(range);
  selectedIds.clear();
  closeClearConfirmDialog();
  await fetchEntries(false);
});

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !clearConfirmBackdrop.hidden) {
    ev.preventDefault();
    closeClearConfirmDialog();
    return;
  }

  if (
    !clearConfirmBackdrop.hidden &&
    ev.key === 'Enter' &&
    !clearConfirmBtn.disabled
  ) {
    ev.preventDefault();
    clearConfirmBtn.click();
    return;
  }

  const isMac = isMacPlatform();
  const isSearchShortcut = (isMac ? ev.metaKey : ev.ctrlKey) && ev.key.toLowerCase() === 'f';
  if (isSearchShortcut && clearConfirmBackdrop.hidden) {
    ev.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
});

installTooltips();

if (window.arcHistory) {
  window.arcHistory.onOpen((payload) => {
    applyThemePayload(payload, true);
    void fetchEntries(false);
  });
  window.arcHistory.onChanged(() => {
    void fetchEntries(false);
  });

  void window.arcHistory.getInit().then((payload) => {
    applyThemePayload(payload, true);
    return fetchEntries(false);
  });
}
