/* ============================================================
   Curve Browser — curvebrowser.com
   Dynamic GitHub release sync, hero video chapter navigation,
   and focused one-feature-at-a-time interactive mini cards.
   ============================================================ */

(() => {
  'use strict';

  const FALLBACK_RELEASE = {
    tag: 'v0.1.12',
    dmgUrl: 'https://github.com/rwrrll/curve/releases/download/v0.1.12/Curve-0.1.12-mac-arm64.dmg',
    dmgSizeMB: '127 MB',
    zipUrl: 'https://github.com/rwrrll/curve/releases/download/v0.1.12/Curve-0.1.12-mac-arm64.zip',
    releaseUrl: 'https://github.com/rwrrll/curve/releases/tag/v0.1.12',
  };

  const CACHE_KEY = 'curve_latest_release_v2';

  function showToast(msg) {
    const el = document.getElementById('global-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('is-visible'), 2800);
  }

  /* ------------------------------------------------------------
     1. Live GitHub Release Sync (zero jargon, no "notarized")
     ------------------------------------------------------------ */
  function applyRelease(rel) {
    document.querySelectorAll('.js-version-badge').forEach((el) => {
      el.textContent = rel.tag;
    });
    document.querySelectorAll('.js-dmg-link').forEach((el) => {
      el.setAttribute('href', rel.dmgUrl);
    });
    document.querySelectorAll('.js-dmg-meta').forEach((el) => {
      el.textContent = `Apple Silicon · .dmg · ${rel.tag} · ${rel.dmgSizeMB}`;
    });
    document.querySelectorAll('.js-zip-link').forEach((el) => {
      el.setAttribute('href', rel.zipUrl);
    });
    document.querySelectorAll('.js-release-notes-link').forEach((el) => {
      el.setAttribute('href', rel.releaseUrl);
    });
  }

  async function syncLatestRelease() {
    applyRelease(FALLBACK_RELEASE);
    try {
      const cached = sessionStorage.getItem(CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Date.now() - parsed.ts < 15 * 60 * 1000) {
          applyRelease(parsed.data);
          return;
        }
      }
      const res = await fetch('https://api.github.com/repos/rwrrll/curve/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) return;
      const json = await res.json();
      const assets = Array.isArray(json.assets) ? json.assets : [];
      const dmg = assets.find((a) => /\.dmg$/i.test(a.name));
      const zip = assets.find((a) => /-mac-.*\.zip$/i.test(a.name) || /\.zip$/i.test(a.name));
      if (!dmg) return;
      const data = {
        tag: json.tag_name || FALLBACK_RELEASE.tag,
        dmgUrl: dmg.browser_download_url,
        dmgSizeMB: `${Math.round(dmg.size / (1024 * 1024))} MB`,
        zipUrl: zip ? zip.browser_download_url : FALLBACK_RELEASE.zipUrl,
        releaseUrl: json.html_url || FALLBACK_RELEASE.releaseUrl,
      };
      sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), data }));
      applyRelease(data);
    } catch {
      // Quietly keep fallback release metadata
    }
  }

  /* ------------------------------------------------------------
     2. Hero Video Theater + Chapter Jump Pills + Screenshot Tabs
     ------------------------------------------------------------ */
  function initHeroTheater() {
    const video = document.getElementById('hero-video');
    const playOverlay = document.getElementById('hero-play-overlay');
    const shotImg = document.getElementById('hero-shot-img');
    const zoomBtn = document.getElementById('shot-zoom-btn');
    const chaptersWrap = document.getElementById('video-chapters');
    const pills = Array.from(document.querySelectorAll('.vch-pill'));
    const modeTabs = Array.from(document.querySelectorAll('.media-tab'));
    const lightbox = document.getElementById('lightbox');
    const lightboxImg = document.getElementById('lightbox-img');
    const lightboxClose = document.getElementById('lightbox-close');

    if (!video) return;

    const SHOTS = {
      workspace: {
        src: './screenshot-workspace.png',
        alt: 'Curve browser showing Spaces, vertical tabs, nested folders, and minimal chrome',
      },
      commandbar: {
        src: './screenshot-command-bar.png',
        alt: 'Curve floating Command Bar over an active webpage',
      },
    };

    const setPlayOverlayHidden = (hidden) => {
      if (playOverlay) playOverlay.classList.toggle('is-hidden', hidden);
    };

    if (playOverlay) {
      playOverlay.addEventListener('click', () => {
        setPlayOverlayHidden(true);
        video.play().catch(() => {});
      });
    }
    video.addEventListener('play', () => setPlayOverlayHidden(true));
    video.addEventListener('pause', () => {
      if (video.currentTime < 0.2) setPlayOverlayHidden(false);
    });

    // Keep chapter pills highlighted as video plays
    const chapterTimes = pills.map((p) => Number(p.dataset.seek || 0));
    video.addEventListener('timeupdate', () => {
      const t = video.currentTime;
      let activeIdx = 0;
      for (let i = 0; i < chapterTimes.length; i++) {
        if (t + 0.15 >= chapterTimes[i]) activeIdx = i;
      }
      pills.forEach((p, idx) => p.classList.toggle('is-active', idx === activeIdx));
    });

    // Click chapter pill -> switch to video mode if needed, seek & play
    pills.forEach((pill) => {
      pill.addEventListener('click', () => {
        switchMediaMode('video');
        const targetTime = Number(pill.dataset.seek || 0);
        setPlayOverlayHidden(true);
        const seekAndPlay = () => {
          video.currentTime = targetTime;
          video.play().catch(() => {});
        };
        if (video.readyState >= 1) {
          seekAndPlay();
        } else {
          video.addEventListener('loadedmetadata', seekAndPlay, { once: true });
          video.load();
        }
      });
    });

    function switchMediaMode(mode) {
      modeTabs.forEach((t) => {
        const active = t.dataset.mediaMode === mode;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      if (mode === 'video') {
        video.hidden = false;
        if (chaptersWrap) chaptersWrap.hidden = false;
        if (shotImg) shotImg.hidden = true;
        if (zoomBtn) zoomBtn.hidden = true;
      } else {
        video.pause();
        video.hidden = true;
        setPlayOverlayHidden(true);
        if (chaptersWrap) chaptersWrap.hidden = true;
        const shot = SHOTS[mode] || SHOTS.workspace;
        if (shotImg) {
          shotImg.src = shot.src;
          shotImg.alt = shot.alt;
          shotImg.hidden = false;
        }
        if (zoomBtn) zoomBtn.hidden = false;
      }
    }

    modeTabs.forEach((t) => {
      t.addEventListener('click', () => switchMediaMode(t.dataset.mediaMode));
    });

    // Lightbox for full-res screenshots
    const openLightbox = () => {
      if (!lightbox || !lightboxImg || !shotImg || shotImg.hidden) return;
      lightboxImg.src = shotImg.src;
      lightboxImg.alt = shotImg.alt;
      lightbox.hidden = false;
    };
    if (shotImg) shotImg.addEventListener('click', openLightbox);
    if (zoomBtn) zoomBtn.addEventListener('click', openLightbox);
    if (lightboxClose) lightboxClose.addEventListener('click', () => { lightbox.hidden = true; });
    if (lightbox) {
      lightbox.addEventListener('click', (e) => {
        if (e.target === lightbox) lightbox.hidden = true;
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && lightbox && !lightbox.hidden) lightbox.hidden = true;
    });
  }

  /* ------------------------------------------------------------
     3. Mini Feature Card 1: Floating Command Bar
     ------------------------------------------------------------ */
  function initMiniCmdBar() {
    const input = document.getElementById('mini-cmd-input');
    const resultsEl = document.getElementById('mini-cmd-results');
    if (!input || !resultsEl) return;

    const SAMPLE_TABS = [
      { title: 'TypeScript Handbook', url: 'typescriptlang.org/docs', space: 'Work', badge: 'T', color: '#3178c6' },
      { title: 'CSS Grid Layout — MDN', url: 'developer.mozilla.org', space: 'Work', badge: 'M', color: '#10b981' },
      { title: 'Kyoto Autumn Itinerary', url: 'notes.local/kyoto', space: 'Personal', badge: 'K', color: '#e09a5c' },
      { title: '24-View LRU Benchmark', url: 'localhost:4000/bench', space: 'Lab', badge: 'L', color: '#9e88f0' },
      { title: 'rwrrll/curve · GitHub', url: 'github.com/rwrrll/curve', space: 'Favorites', badge: 'G', color: '#3b82f6' },
    ];

    function looksLikeDirectUrl(raw) {
      const q = raw.trim();
      if (!q || /\s/.test(q)) return null;
      if (/^https?:\/\//i.test(q)) return q;
      if (/^(localhost|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(q)) return `http://${q}`;
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(q)) return `https://${q}`;
      return null;
    }

    function render() {
      const raw = input.value.trim();
      const q = raw.toLowerCase();
      const rows = [];

      const direct = looksLikeDirectUrl(raw);
      if (direct) {
        rows.push({
          badge: '↗',
          color: '#0284c7',
          title: `Open ${direct}`,
          space: direct.startsWith('http://') ? 'Local / LAN' : 'Direct URL',
        });
      }

      const matches = SAMPLE_TABS.filter((t) =>
        !q || t.title.toLowerCase().includes(q) || t.url.toLowerCase().includes(q) || t.space.toLowerCase().includes(q)
      ).slice(0, direct ? 2 : 3);

      matches.forEach((m) => rows.push({
        badge: m.badge,
        color: m.color,
        title: m.title,
        space: m.space,
      }));

      if (!rows.length && raw) {
        rows.push({ badge: '🔍', color: '#334155', title: `Search Google for “${raw}”`, space: 'Web Search' });
      }

      resultsEl.innerHTML = rows.map((r, i) => `
        <div class="mini-cmd-item ${i === 0 ? 'is-top' : ''}">
          <span class="mini-cmd-item-left">
            <span class="m-badge" style="background:${r.color}">${r.badge}</span>
            <span>${r.title}</span>
          </span>
          <span class="mini-cmd-space">${r.space}</span>
        </div>
      `).join('');
    }

    input.addEventListener('input', render);
    document.querySelectorAll('[data-cmd-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        input.value = btn.dataset.cmdPreset;
        render();
        input.focus();
      });
    });
    render();
  }

  /* ------------------------------------------------------------
     4. Mini Feature Card 2: Vertical Tabs & Collapsible Folders
     ------------------------------------------------------------ */
  function initMiniRail() {
    const folderBtn = document.getElementById('mini-folder-toggle');
    const folderKids = document.getElementById('mini-folder-children');
    const addBtn = document.getElementById('mini-add-tab-btn');
    const resetBtn = document.getElementById('mini-reset-tabs-btn');
    const stack = document.getElementById('mini-unpinned-stack');
    if (!folderBtn || !folderKids || !addBtn || !stack) return;

    folderBtn.addEventListener('click', () => {
      const open = !folderBtn.classList.contains('is-open');
      folderBtn.classList.toggle('is-open', open);
      folderBtn.setAttribute('aria-expanded', String(open));
      folderKids.hidden = !open;
    });

    const EXTRA_TABS = [
      { badge: 'R', color: '#e11d48', title: 'Rust Book — Ownership' },
      { badge: 'L', color: '#14b8a6', title: 'Linear — Q2 Changelog' },
      { badge: 'O', color: '#f59e0b', title: 'Omarchy Linux Manual' },
    ];
    let added = 0;

    addBtn.addEventListener('click', () => {
      if (added >= EXTRA_TABS.length) {
        showToast('Every title stays readable — zero squished tabs!');
        return;
      }
      const t = EXTRA_TABS[added++];
      stack.querySelectorAll('.mini-tab-row').forEach((r) => r.classList.remove('is-active'));
      const row = document.createElement('div');
      row.className = 'mini-tab-row is-active is-extra';
      row.innerHTML = `<span class="m-badge" style="background:${t.color}">${t.badge}</span><span>${t.title}</span><span class="m-dot"></span>`;
      stack.appendChild(row);
      if (resetBtn) resetBtn.hidden = false;
    });

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        stack.querySelectorAll('.is-extra').forEach((el) => el.remove());
        const first = stack.querySelector('.mini-tab-row');
        if (first) first.classList.add('is-active');
        added = 0;
        resetBtn.hidden = true;
      });
    }
  }

  /* ------------------------------------------------------------
     5. Mini Feature Card 3: Pinned Tab Survives ⌘W / Ctrl+W
     ------------------------------------------------------------ */
  function initPinToy() {
    const row = document.getElementById('pin-toy-row');
    const closeBtn = document.getElementById('pin-close-btn');
    const caption = document.getElementById('pin-toy-caption');
    const urlEl = document.getElementById('pin-toy-url');
    if (!row || !closeBtn || !caption) return;

    let unloaded = false;
    const render = () => {
      row.classList.toggle('is-unloaded', unloaded);
      if (unloaded) {
        if (urlEl) urlEl.textContent = 'github.com/rwrrll/curve (reset to home URL)';
        closeBtn.innerHTML = 'Wake tab';
        caption.textContent = 'Unloaded from RAM — pin stays right where you left it.';
      } else {
        if (urlEl) urlEl.textContent = 'github.com/rwrrll/curve/pull/412';
        closeBtn.innerHTML = '<kbd>⌘W</kbd> / <kbd>Ctrl+W</kbd>';
        caption.textContent = 'Live tab · Click to unload from RAM without losing the pin';
      }
    };
    closeBtn.addEventListener('click', () => {
      unloaded = !unloaded;
      render();
    });
  }

  /* ------------------------------------------------------------
     6. Mini Feature Card 4: Spaces with Ambient Tints
     ------------------------------------------------------------ */
  function initMiniSpaces() {
    const btns = Array.from(document.querySelectorAll('[data-mini-space]'));
    const bodyEl = document.getElementById('mini-space-body');
    if (!btns.length || !bodyEl) return;

    const DATA = {
      work: [
        { b: 'P', c: '#3b82f6', t: 'Pull Requests · GitHub' },
        { b: 'T', c: '#3178c6', t: 'TypeScript Handbook' },
        { b: 'S', c: '#635bff', t: 'Stripe API Reference' },
      ],
      personal: [
        { b: 'K', c: '#e09a5c', t: 'Kyoto Autumn Itinerary' },
        { b: 'C', c: '#d97706', t: 'Best Pour-Over Coffee Spots' },
        { b: 'R', c: '#ef4444', t: 'Crispy Chili Oil Ramen' },
      ],
      lab: [
        { b: 'B', c: '#9e88f0', t: '24-View LRU Memory Benchmark' },
        { b: 'W', c: '#7c5cff', t: 'Wayland Window Compositing Notes' },
        { b: 'E', c: '#10b981', t: 'Electron 35 Release Notes' },
      ],
    };

    function selectSpace(id) {
      document.body.dataset.space = id;
      btns.forEach((b) => {
        const active = b.dataset.miniSpace === id;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      bodyEl.innerHTML = DATA[id].map((item, i) => `
        <div class="mini-tab-row ${i === 0 ? 'is-active' : ''}">
          <span class="m-badge" style="background:${item.c}">${item.b}</span>
          <span>${item.t}</span>
          <span class="m-dot"></span>
        </div>
      `).join('');
    }

    btns.forEach((b) => b.addEventListener('click', () => selectSpace(b.dataset.miniSpace)));
    selectSpace('work');
  }

  /* ------------------------------------------------------------
     7. Mini Feature Card 5: Global Favorites
     ------------------------------------------------------------ */
  function initMiniFavorites() {
    const tiles = Array.from(document.querySelectorAll('.mini-fav-tile'));
    const labelEl = document.getElementById('mini-fav-space-label');
    const cycleBtn = document.getElementById('mini-fav-cycle-btn');
    if (!tiles.length || !labelEl || !cycleBtn) return;

    const SPACES = [
      { name: 'Work', color: '#6cb9d9' },
      { name: 'Personal', color: '#e09a5c' },
      { name: 'Lab', color: '#9e88f0' },
    ];
    let idx = 0;

    tiles.forEach((t) => {
      t.addEventListener('click', () => {
        tiles.forEach((x) => x.classList.remove('is-active'));
        t.classList.add('is-active');
        showToast(`Opened Favorite: ${t.dataset.favName}`);
      });
    });

    cycleBtn.addEventListener('click', () => {
      idx = (idx + 1) % SPACES.length;
      const sp = SPACES[idx];
      labelEl.innerHTML = `<i class="sdot" style="background:${sp.color}"></i> Same 6 Favorites inside <strong>${sp.name}</strong>`;
    });
  }

  /* ------------------------------------------------------------
     8. Mini Feature Card 6: Focus Mode Toggle
     ------------------------------------------------------------ */
  function initMiniFocus() {
    const frame = document.getElementById('mini-focus-frame');
    const btn = document.getElementById('mini-focus-btn');
    if (!frame || !btn) return;

    btn.addEventListener('click', () => {
      const collapsed = frame.classList.toggle('is-collapsed');
      btn.innerHTML = collapsed
        ? 'Restore Sidebar (<kbd>⌘S</kbd> / <kbd>Ctrl+S</kbd>)'
        : 'Toggle Focus Mode (<kbd>⌘S</kbd> / <kbd>Ctrl+S</kbd>)';
    });
  }

  /* ------------------------------------------------------------
     9. Mini Feature Card 7: LRU RAM Simulator
     ------------------------------------------------------------ */
  function initRamSlider() {
    const slider = document.getElementById('tab-count-slider');
    const countEl = document.getElementById('ram-tab-count');
    const savedEl = document.getElementById('ram-saved-pill');
    const curveStat = document.getElementById('ram-curve-stat');
    const otherStat = document.getElementById('ram-other-stat');
    const curveBar = document.getElementById('ram-bar-curve');
    const otherBar = document.getElementById('ram-bar-other');
    if (!slider) return;

    const update = () => {
      const total = Number(slider.value);
      const live = Math.min(24, total);
      const sleeping = Math.max(0, total - live);
      const savedGb = ((sleeping * 32) / 1024).toFixed(1);
      countEl.textContent = String(total);
      savedEl.textContent = sleeping > 0 ? `~${savedGb} GB saved` : 'All live';
      curveStat.textContent = `${live} live · ${sleeping} sleeping`;
      otherStat.textContent = `${total} live processes`;
      curveBar.style.width = `${Math.max(8, Math.min(100, (live / 400) * 100 * 3))}%`;
      otherBar.style.width = `${Math.max(10, Math.min(100, (total / 400) * 100))}%`;
    };
    slider.addEventListener('input', update);
    update();
  }

  /* ------------------------------------------------------------
     10. Linux One-Line Copy & Optional Arc Import Simulator
     ------------------------------------------------------------ */
  function initCopyLinux() {
    const btn = document.getElementById('copy-install-cmd');
    const code = document.getElementById('install-cmd');
    if (!btn || !code) return;
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(code.textContent.trim());
        btn.textContent = 'Copied ✓';
        showToast('Copied Linux / Omarchy install command');
        setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
      } catch {
        showToast('Select and copy the command above');
      }
    });
  }

  function initArcImportSim() {
    const modeBtns = Array.from(document.querySelectorAll('[data-migrate-mode]'));
    const runBtn = document.getElementById('run-migrate-btn');
    const runLabel = document.getElementById('run-migrate-label');
    const beam = document.getElementById('conduit-beam');
    const steps = Array.from(document.querySelectorAll('#migrate-checklist li'));
    const sessionRows = Array.from(document.querySelectorAll('.js-session-row, .js-session-step'));
    if (!runBtn) return;

    let mode = 'everything';
    const setMode = (next) => {
      mode = next;
      modeBtns.forEach((b) => {
        const active = b.dataset.migrateMode === mode;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      sessionRows.forEach((el) => el.classList.toggle('is-skipped', mode === 'spaces'));
    };
    modeBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.migrateMode)));

    runBtn.addEventListener('click', () => {
      steps.forEach((li) => {
        li.classList.remove('is-done');
        const chk = li.querySelector('.chk');
        if (chk) chk.textContent = '○';
      });
      if (beam) {
        beam.classList.remove('is-firing');
        void beam.getBoundingClientRect();
        beam.classList.add('is-firing');
      }
      runLabel.textContent = 'Importing…';

      const activeSteps = steps.filter((li) => !(mode === 'spaces' && li.classList.contains('js-session-step')));
      activeSteps.forEach((li, i) => {
        setTimeout(() => {
          li.classList.add('is-done');
          const chk = li.querySelector('.chk');
          if (chk) chk.textContent = '✓';
          if (i === activeSteps.length - 1) {
            runLabel.textContent = 'Done in 0.9s — Replay';
          }
        }, 170 * (i + 1));
      });
    });
  }

  /* ------------------------------------------------------------
     Boot
     ------------------------------------------------------------ */
  document.addEventListener('DOMContentLoaded', () => {
    syncLatestRelease();
    initHeroTheater();
    initMiniCmdBar();
    initMiniRail();
    initPinToy();
    initMiniSpaces();
    initMiniFavorites();
    initMiniFocus();
    initRamSlider();
    initCopyLinux();
    initArcImportSim();
  });
})();
