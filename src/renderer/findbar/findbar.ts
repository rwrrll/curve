import type { FindBarBridge, FindResultPayload } from '../../shared/types';
import { installTooltips } from '../shared/tooltips';

declare global {
  interface Window {
    arcFindBar: FindBarBridge;
  }
}

const inputEl = document.getElementById('find-input') as HTMLInputElement;
const countEl = document.getElementById('find-count') as HTMLSpanElement;
const prevBtn = document.getElementById('btn-prev') as HTMLButtonElement;
const nextBtn = document.getElementById('btn-next') as HTMLButtonElement;
const closeBtn = document.getElementById('btn-close') as HTMLButtonElement;

function clearCount(): void {
  countEl.textContent = '';
  countEl.classList.remove('no-matches');
}

function renderResult(result: FindResultPayload): void {
  if (inputEl.value.length === 0) {
    clearCount();
    return;
  }

  if (result.matches === 0) {
    countEl.textContent = '0 / 0';
    countEl.classList.add('no-matches');
    return;
  }

  countEl.textContent = `${result.activeMatchOrdinal} / ${result.matches}`;
  countEl.classList.remove('no-matches');
}

window.arcFindBar.onOpen((initialQuery: string) => {
  if (initialQuery && inputEl.value.length === 0) {
    inputEl.value = initialQuery;
  }
  inputEl.focus();
  inputEl.select();
});

window.arcFindBar.onResult((result: FindResultPayload) => {
  renderResult(result);
});

inputEl.addEventListener('input', () => {
  const value = inputEl.value;
  if (value.length === 0) {
    clearCount();
  }
  void window.arcFindBar.query(value);
});

window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    void window.arcFindBar.close();
    return;
  }

  if (e.key === 'Enter') {
    e.preventDefault();
    void window.arcFindBar.step(!e.shiftKey);
    return;
  }

  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'g') {
    e.preventDefault();
    void window.arcFindBar.step(!e.shiftKey);
    return;
  }

  if (mod && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    inputEl.focus();
    inputEl.select();
  }
});

prevBtn.addEventListener('click', () => {
  void window.arcFindBar.step(false);
});

nextBtn.addEventListener('click', () => {
  void window.arcFindBar.step(true);
});

closeBtn.addEventListener('click', () => {
  void window.arcFindBar.close();
});

installTooltips();
