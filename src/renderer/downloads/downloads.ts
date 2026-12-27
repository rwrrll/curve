import { installTooltips, setTooltip } from '../shared/tooltips';
import { formatBytes, type DownloadRecord } from '../../shared/downloads';
import type { DownloadsBridge } from '../../shared/types';

declare global {
  interface Window {
    arcDownloads: DownloadsBridge;
  }
}

const backdrop = document.getElementById('backdrop') as HTMLDivElement;
const listEl = document.getElementById('dl-list') as HTMLDivElement;
const countEl = document.getElementById('dl-count') as HTMLSpanElement;
const clearBtn = document.getElementById('btn-clear') as HTMLButtonElement;
const closeBtn = document.getElementById('btn-close') as HTMLButtonElement;

function render(downloads: DownloadRecord[]): void {
  countEl.textContent = downloads.length > 0 ? `${downloads.length}` : '';
  const hasFinished = downloads.some((d) => d.status !== 'progressing');
  clearBtn.disabled = !hasFinished;

  listEl.replaceChildren();
  if (downloads.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'dl-empty';
    empty.textContent = 'No downloads in this session yet.';
    listEl.appendChild(empty);
    return;
  }

  for (const dl of downloads) {
    const row = document.createElement('div');
    row.className = 'dl-row';

    const top = document.createElement('div');
    top.className = 'dl-row-top';

    const name = document.createElement('div');
    name.className = 'dl-filename';
    name.textContent = dl.filename;
    setTooltip(name, dl.filename);

    const actions = document.createElement('div');
    actions.className = 'dl-actions';

    if (dl.status === 'progressing') {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'dl-btn danger';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => {
        void window.arcDownloads.cancel(dl.id);
      });
      actions.appendChild(cancelBtn);
    } else if (dl.status === 'completed') {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'dl-btn';
      openBtn.textContent = 'Open';
      openBtn.addEventListener('click', () => {
        void window.arcDownloads.openFile(dl.id);
      });

      const finderBtn = document.createElement('button');
      finderBtn.type = 'button';
      finderBtn.className = 'dl-btn';
      finderBtn.textContent = 'Finder';
      finderBtn.addEventListener('click', () => {
        void window.arcDownloads.showInFinder(dl.id);
      });

      actions.append(openBtn, finderBtn);
    }

    if (dl.url) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'dl-btn';
      copyBtn.textContent = 'Copy URL';
      copyBtn.addEventListener('click', () => {
        void window.arcDownloads.copyUrl(dl.url);
      });
      actions.appendChild(copyBtn);
    }

    top.append(name, actions);
    row.appendChild(top);

    const meta = document.createElement('div');
    meta.className = 'dl-meta';

    if (dl.status === 'progressing') {
      const sizeText =
        dl.totalBytes > 0
          ? `${formatBytes(dl.receivedBytes)} / ${formatBytes(dl.totalBytes)}`
          : formatBytes(dl.receivedBytes);
      const pct = dl.totalBytes > 0 ? Math.round((dl.receivedBytes / dl.totalBytes) * 100) : null;
      meta.textContent = pct !== null ? `${sizeText} · ${pct}%` : `${sizeText} · Downloading…`;
      row.appendChild(meta);

      const track = document.createElement('div');
      track.className = 'dl-bar-track';
      const fill = document.createElement('div');
      fill.className = 'dl-bar-fill';
      fill.style.width = `${pct !== null ? Math.max(3, pct) : 35}%`;
      track.appendChild(fill);
      row.appendChild(track);
    } else if (dl.status === 'completed') {
      const status = document.createElement('span');
      status.className = 'dl-status-ok';
      status.textContent = '✓ Completed';
      const size = document.createElement('span');
      size.textContent = formatBytes(dl.totalBytes || dl.receivedBytes);
      meta.append(status, size);
      row.appendChild(meta);
    } else {
      const status = document.createElement('span');
      status.className = 'dl-status-err';
      status.textContent = dl.status === 'cancelled' ? 'Cancelled' : 'Interrupted';
      meta.appendChild(status);
      row.appendChild(meta);
    }

    listEl.appendChild(row);
  }
}

backdrop.addEventListener('click', (ev) => {
  if (ev.target === backdrop) void window.arcDownloads.close();
});

closeBtn.addEventListener('click', () => {
  void window.arcDownloads.close();
});

clearBtn.addEventListener('click', () => {
  void window.arcDownloads.clearFinished();
});

window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' || ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'j')) {
    ev.preventDefault();
    void window.arcDownloads.close();
  }
});

installTooltips();
window.arcDownloads.onUpdate(render);
void window.arcDownloads.getDownloads().then(render);
