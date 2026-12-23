(() => {
  'use strict';

  const REPO = 'rwrrll/curve';
  const RELEASE_CACHE_KEY = 'curve_latest_release_v2';
  const RELEASE_CACHE_TTL_MS = 10 * 60 * 1000;

  let currentRelease = {
    version: 'v0.1.12',
    macVersion: 'v0.1.12',
    dmgUrl: 'https://github.com/rwrrll/curve/releases/download/v0.1.12/Curve-0.1.12-mac-arm64.dmg',
    dmgSizeMb: 125,
    zipUrl: 'https://github.com/rwrrll/curve/releases/download/v0.1.12/Curve-0.1.12-mac-arm64.zip',
    releaseUrl: 'https://github.com/rwrrll/curve/releases/latest',
  };

  /* =========================================================
     1. Global Toast & Confetti
     ========================================================= */
  const globalToastEl = document.getElementById('global-toast');
  let globalToastTimer = null;

  function showGlobalToast(msg, ms = 3600) {
    if (!globalToastEl) return;
    globalToastEl.textContent = msg;
    globalToastEl.classList.add('is-visible');
    clearTimeout(globalToastTimer);
    globalToastTimer = setTimeout(() => {
      globalToastEl.classList.remove('is-visible');
    }, ms);
  }

  const confettiCanvas = document.getElementById('confetti-canvas');
  let confettiRunning = false;

  function burstConfetti() {
    if (!confettiCanvas || confettiRunning) return;
    const ctx = confettiCanvas.getContext('2d');
    if (!ctx) return;

    confettiRunning = true;
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    confettiCanvas.width = w * dpr;
    confettiCanvas.height = h * dpr;
    confettiCanvas.style.width = `${w}px`;
    confettiCanvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = ['#6cb9d9', '#b6e8fc', '#f29e6b', '#a58bfa', '#5cd6a9', '#ffffff'];
    const particles = Array.from({ length: 95 }, () => {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.45;
      const speed = 7 + Math.random() * 11;
      return {
        x: w * (0.3 + Math.random() * 0.4),
        y: h * 0.45,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 3,
        size: 5 + Math.random() * 6,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.22,
        color: colors[Math.floor(Math.random() * colors.length)],
        life: 1,
      };
    });

    function tick() {
      ctx.clearRect(0, 0, w, h);
      let alive = 0;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.28;
        p.vx *= 0.99;
        p.rot += p.vrot;
        p.life -= 0.012;
        if (p.life > 0 && p.y < h + 40) {
          alive++;
          ctx.save();
          ctx.globalAlpha = Math.max(0, p.life);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.62);
          ctx.restore();
        }
      }
      if (alive > 0) {
        requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, w, h);
        confettiRunning = false;
      }
    }
    requestAnimationFrame(tick);
  }

  /* =========================================================
     2. Live Latest-Release Hydration from GitHub Releases API
     ========================================================= */
  function applyReleaseMetadata(rel) {
    currentRelease = { ...currentRelease, ...rel };
    document.querySelectorAll('.js-dmg-link').forEach((el) => {
      el.setAttribute('href', currentRelease.dmgUrl);
    });
    document.querySelectorAll('.js-zip-link').forEach((el) => {
      el.setAttribute('href', currentRelease.zipUrl);
    });
    document.querySelectorAll('.js-release-notes-link').forEach((el) => {
      el.setAttribute('href', currentRelease.releaseUrl);
    });
    document.querySelectorAll('.js-version-badge').forEach((el) => {
      el.textContent = currentRelease.version;
    });
    document.querySelectorAll('.js-dmg-meta').forEach((el) => {
      el.textContent = `Apple Silicon · Notarized .dmg · ${currentRelease.macVersion} · ${currentRelease.dmgSizeMb} MB`;
    });
  }

  async function hydrateLatestRelease() {
    try {
      const cachedRaw = sessionStorage.getItem(RELEASE_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (cached && Date.now() - cached.ts < RELEASE_CACHE_TTL_MS && cached.data) {
          applyReleaseMetadata(cached.data);
          return;
        }
      }
    } catch {
      // Ignore storage errors
    }

    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) return;
      const releases = await res.json();
      if (!Array.isArray(releases) || releases.length === 0) return;

      const latest = releases.find((r) => !r.draft && !r.prerelease) || releases[0];
      let dmg = null;
      let zip = null;
      let macRelease = null;

      for (const rel of releases) {
        if (rel.draft || rel.prerelease) continue;
        const assets = Array.isArray(rel.assets) ? rel.assets : [];
        const foundDmg =
          assets.find((a) => /mac-arm64\.dmg$/i.test(a.name)) ||
          assets.find((a) => /\.dmg$/i.test(a.name));
        const foundZip =
          assets.find((a) => /mac-arm64\.zip$/i.test(a.name)) ||
          assets.find((a) => /\.zip$/i.test(a.name));
        if (foundDmg || foundZip) {
          dmg = foundDmg;
          zip = foundZip;
          macRelease = rel;
          break;
        }
      }

      const data = {
        version: latest?.tag_name || currentRelease.version,
        macVersion: macRelease?.tag_name || currentRelease.macVersion,
        dmgUrl: dmg?.browser_download_url || currentRelease.dmgUrl,
        dmgSizeMb: dmg?.size ? Math.round(dmg.size / (1024 * 1024)) : currentRelease.dmgSizeMb,
        zipUrl: zip?.browser_download_url || currentRelease.zipUrl,
        releaseUrl: latest?.html_url || currentRelease.releaseUrl,
      };
      applyReleaseMetadata(data);
      try {
        sessionStorage.setItem(RELEASE_CACHE_KEY, JSON.stringify({ ts: Date.now(), data }));
      } catch {
        // Ignore storage errors
      }
    } catch {
      // Fallback static links remain intact
    }
  }

  document.querySelectorAll('.js-dmg-link').forEach((link) => {
    link.addEventListener('click', () => {
      showGlobalToast(
        `Downloading Curve ${currentRelease.version}… Drag to Applications and click “Migrate Everything”.`,
        5200
      );
    });
  });

  /* =========================================================
     3. Playable Mini Curve Browser Demo
     ========================================================= */
  const FAVORITES = [
    { id: 'fav-gh', letter: 'G', color: '#3b82f6', title: 'GitHub · Curve', url: 'github.com/rwrrll/curve', kind: 'welcome' },
    { id: 'fav-hn', letter: 'Y', color: '#ef6c2c', title: 'Hacker News', url: 'news.ycombinator.com', kind: 'hn' },
    { id: 'fav-mdn', letter: 'M', color: '#2ea59f', title: 'MDN Web Docs', url: 'developer.mozilla.org', kind: 'mdn' },
    { id: 'fav-ts', letter: 'T', color: '#3178c6', title: 'TypeScript', url: 'typescriptlang.org/docs', kind: 'ts' },
    { id: 'fav-cal', letter: 'C', color: '#7c5ce6', title: 'Calendar', url: 'calendar.local/today', kind: 'note' },
    { id: 'fav-mail', letter: 'E', color: '#d95b7a', title: 'Inbox Zero', url: 'mail.local/inbox', kind: 'note' },
  ];

  const SPACES = {
    work: {
      id: 'work',
      name: 'Work',
      emoji: '⚡',
      accent: '#6cb9d9',
      folders: [
        {
          id: 'f-docs',
          title: 'Docs',
          open: true,
          tabs: [
            { id: 'w-ts', letter: 'T', color: '#2f9e8f', title: 'TypeScript Handbook', url: 'typescriptlang.org/docs/handbook', kind: 'ts', pinned: true },
            { id: 'w-css', letter: 'C', color: '#2b9cb5', title: 'CSS Reference — MDN', url: 'developer.mozilla.org/css', kind: 'mdn', pinned: true },
            { id: 'w-wc', letter: 'W', color: '#6957c9', title: 'WebContentsView API', url: 'electronjs.org/docs/web-contents-view', kind: 'electron', pinned: true },
          ],
        },
        {
          id: 'f-repos',
          title: 'Repositories',
          open: false,
          tabs: [
            { id: 'w-curve', letter: 'C', color: '#3b82f6', title: 'rwrrll/curve', url: 'github.com/rwrrll/curve', kind: 'welcome', pinned: true },
            { id: 'w-prs', letter: 'P', color: '#3b82f6', title: 'Pull Requests · GitHub', url: 'github.com/pulls', kind: 'note', pinned: true },
          ],
        },
      ],
      pinned: [
        { id: 'w-welcome', letter: 'C', color: '#4595bd', title: 'Welcome to Curve', url: 'curvebrowser.com/welcome', kind: 'welcome', pinned: true },
      ],
      unpinned: [
        { id: 'w-hn', letter: 'Y', color: '#ef6c2c', title: 'Hacker News', url: 'news.ycombinator.com', kind: 'hn' },
        { id: 'w-rel', letter: 'R', color: '#2f9e8f', title: 'Notarized macOS Releases', url: 'github.com/rwrrll/curve/releases', kind: 'welcome' },
      ],
    },
    personal: {
      id: 'personal',
      name: 'Personal',
      emoji: '🌿',
      accent: '#f29e6b',
      folders: [
        {
          id: 'p-trips',
          title: 'Weekend Plans',
          open: true,
          tabs: [
            { id: 'p-coffee', letter: '☕', color: '#c47b4b', title: 'Best Pour-Over Spots', url: 'maps.local/pour-over', kind: 'note', pinned: true },
            { id: 'p-flights', letter: '✈', color: '#d98254', title: 'Kyoto Autumn Itinerary', url: 'notes.local/kyoto', kind: 'note', pinned: true },
          ],
        },
      ],
      pinned: [],
      unpinned: [
        { id: 'p-hn', letter: 'Y', color: '#ef6c2c', title: 'Hacker News', url: 'news.ycombinator.com', kind: 'hn' },
        { id: 'p-recipes', letter: 'R', color: '#d97757', title: 'Crispy Chili Oil Ramen', url: 'cooking.local/ramen', kind: 'note' },
      ],
    },
    lab: {
      id: 'lab',
      name: 'Lab',
      emoji: '🔬',
      accent: '#a58bfa',
      folders: [
        {
          id: 'l-exp',
          title: 'Experiments',
          open: true,
          tabs: [
            { id: 'l-lru', letter: 'L', color: '#7c5ce6', title: '24-View LRU Sleeping', url: 'curve.internal/lru', kind: 'electron', pinned: true },
            { id: 'l-arc', letter: 'A', color: '#906cf2', title: 'StorableSidebar.json Parser', url: 'curve.internal/arc-importer', kind: 'ts', pinned: true },
          ],
        },
      ],
      pinned: [],
      unpinned: [
        { id: 'l-local', letter: '⚡', color: '#8b6cf6', title: 'localhost:3000 — Dev Server', url: 'localhost:3000', kind: 'welcome' },
      ],
    },
    chill: {
      id: 'chill',
      name: 'Chill',
      emoji: '🎧',
      accent: '#5cd6a9',
      folders: [],
      pinned: [
        { id: 'c-lofi', letter: '♫', color: '#2ea582', title: 'Ambient Synth Radio', url: 'radio.local/ambient', kind: 'note', pinned: true },
        { id: 'c-read', letter: 'B', color: '#39b389', title: 'Longreads Queue', url: 'reading.local/queue', kind: 'hn', pinned: true },
      ],
      unpinned: [
        { id: 'c-hn', letter: 'Y', color: '#ef6c2c', title: 'Show HN: Curve Browser', url: 'news.ycombinator.com/curve', kind: 'hn' },
      ],
    },
  };

  const INITIAL_SPACES_JSON = JSON.stringify(SPACES);

  let activeSpaceId = 'work';
  let activeTabId = 'w-welcome';
  let sleepingTabs = new Set();
  let enteringTabs = new Set();
  let lastCleared = null;
  let partyInterval = null;

  function resetDemoSpaces() {
    const fresh = JSON.parse(INITIAL_SPACES_JSON);
    for (const k of Object.keys(SPACES)) delete SPACES[k];
    Object.assign(SPACES, fresh);
    sleepingTabs = new Set();
    enteringTabs = new Set();
    lastCleared = null;
  }

  const demoWindow = document.getElementById('curve-demo');
  const demoFavsEl = document.getElementById('demo-favorites');
  const demoPinnedEl = document.getElementById('demo-pinned-list');
  const demoUnpinnedEl = document.getElementById('demo-unpinned-list');
  const demoSpaceTitleEl = document.getElementById('demo-space-title');
  const demoSpacePillsEl = document.getElementById('demo-space-pills');
  const demoUrlTextEl = document.getElementById('demo-url-text');
  const demoViewportEl = document.getElementById('demo-viewport');
  const demoToastEl = document.getElementById('demo-toast');

  let demoToastTimer = null;
  function showDemoToast(msg) {
    if (!demoToastEl) return;
    demoToastEl.textContent = msg;
    demoToastEl.classList.add('is-visible');
    clearTimeout(demoToastTimer);
    demoToastTimer = setTimeout(() => demoToastEl.classList.remove('is-visible'), 2400);
  }

  function getAllTabs() {
    const out = [];
    for (const fav of FAVORITES) {
      out.push({ ...fav, spaceId: activeSpaceId, spaceName: 'Favorite' });
    }
    for (const sp of Object.values(SPACES)) {
      for (const t of sp.pinned) out.push({ ...t, spaceId: sp.id, spaceName: sp.name });
      for (const f of sp.folders) {
        for (const t of f.tabs) out.push({ ...t, spaceId: sp.id, spaceName: sp.name });
      }
      for (const t of sp.unpinned) out.push({ ...t, spaceId: sp.id, spaceName: sp.name });
    }
    return out;
  }

  function findTabById(id) {
    return getAllTabs().find((t) => t.id === id) || FAVORITES[0];
  }

  function renderPageStage(tab) {
    if (!demoViewportEl) return;
    if (tab.kind === 'hn') {
      demoViewportEl.innerHTML = `
        <div class="page-canvas page-hn">
          <div class="hn-bar">
            <strong>Y</strong>
            <strong>Hacker News</strong>
            <span>new | past | comments | ask | show | submit</span>
          </div>
          <ol class="hn-list">
            <li class="hn-item"><strong>1. ▲ Show HN: Curve – Minimal Chromium browser for Arc refugees</strong><span class="hn-host">(curvebrowser.com)</span><span class="hn-meta">842 points by rwrrll 2 hours ago | 219 comments</span></li>
            <li class="hn-item"><strong>2. ▲ Linux on Apple Silicon M1–M6</strong><span class="hn-host">(aurorasilicon.org)</span><span class="hn-meta">300 points 2 hours ago | 179 comments</span></li>
            <li class="hn-item"><strong>3. ▲ Ask HN: Any way we could have a browser without AI sidebars?</strong><span class="hn-host">(news.ycombinator.com)</span><span class="hn-meta">512 points 3 hours ago | 397 comments</span></li>
            <li class="hn-item"><strong>4. ▲ Lazy-loading 200 tabs with 24 LRU Chromium views</strong><span class="hn-host">(github.com/rwrrll/curve)</span><span class="hn-meta">419 points 4 hours ago | 124 comments</span></li>
            <li class="hn-item"><strong>5. ▲ Local-first workspace.json: owning your browser state again</strong><span class="hn-host">(curvebrowser.com)</span><span class="hn-meta">286 points 5 hours ago | 88 comments</span></li>
            <li class="hn-item"><strong>6. ▲ Why vertical tabs + nested folders still win on widescreens</strong><span class="hn-host">(notes.local)</span><span class="hn-meta">198 points 6 hours ago | 94 comments</span></li>
          </ol>
        </div>
      `;
      return;
    }

    if (tab.kind === 'ts' || tab.kind === 'mdn' || tab.kind === 'electron') {
      const snippets = {
        ts: `// src/shared/workspace-ops.ts\nexport function closeTab(ws: WorkspaceState, tabId: string) {\n  // Pinned tabs unload instead of disappearing\n  if (isPinned(ws, tabId)) return unloadTab(ws, tabId);\n  return removeUnpinnedTab(ws, tabId);\n}`,
        mdn: `/* Curve 8px minimal chrome when sidebar collapses */\nbody.sidebar-collapsed #viewport-shell {\n  padding: 8px;\n  transition: padding 180ms cubic-bezier(0.22, 1, 0.36, 1);\n}`,
        electron: `// 24-view LRU cache keeps 300+ migrated tabs whisper-quiet\nconst MAX_LIVE_VIEWS = 24;\nif (liveViews.size > MAX_LIVE_VIEWS) {\n  evictLeastRecentlyUsedView();\n}`,
      };
      demoViewportEl.innerHTML = `
        <div class="page-canvas page-dark">
          <div class="page-doc-card">
            <div class="bento-eyebrow">${tab.url}</div>
            <h2 style="margin:6px 0 8px;font-size:24px;letter-spacing:-0.03em">${tab.title}</h2>
            <p style="margin:0;color:var(--text-soft);font-size:14.5px">
              Running cleanly inside a rounded Curve viewport with zero chrome clutter. Press <kbd>⌘S</kbd> or click the sidebar button to feel the 8px focus frame.
            </p>
            <pre><code>${snippets[tab.kind]}</code></pre>
          </div>
        </div>
      `;
      return;
    }

    if (tab.kind === 'note') {
      demoViewportEl.innerHTML = `
        <div class="page-canvas page-dark">
          <div class="page-doc-card">
            <div class="bento-eyebrow">${SPACES[activeSpaceId].emoji} ${SPACES[activeSpaceId].name} Space</div>
            <h2 style="margin:6px 0 8px;font-size:26px;letter-spacing:-0.03em">${tab.title}</h2>
            <p style="margin:0 0 14px;color:var(--text-soft);font-size:15px">
              Every Space has its own subtle tint, favorites, pinned tabs, nested folders, and “Today” scratchpad — all saved cleanly to local <code>workspace.json</code>.
            </p>
            <div style="display:flex;gap:10px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm btn-ghost" data-demo-cmd="open-cmd">Try ⌘T Command Bar</button>
              <button type="button" class="btn btn-sm btn-ghost" data-demo-cmd="collapse">Collapse Sidebar (⌘S)</button>
            </div>
          </div>
        </div>
      `;
      return;
    }

    // Default welcome interactive card
    demoViewportEl.innerHTML = `
      <div class="page-canvas page-dark page-welcome">
        <div class="welcome-inner">
          <div class="welcome-logo-tile">
            <img src="./logo-mark.svg" alt="" width="36" height="36" />
          </div>
          <h2>${tab.title}</h2>
          <p>
            You’re clicking around a live miniature of Curve. Switch Spaces to re-tint the whole page,
            collapse folders, unload pinned tabs, or pop open the floating <kbd>⌘T</kbd> Command Bar.
          </p>
          <div class="welcome-quick-grid">
            <button type="button" class="welcome-chip" data-demo-cmd="open-cmd">
              <strong>Open ⌘T Command Bar</strong>
              <span>Fuzzy search tabs or type “party”</span>
            </button>
            <button type="button" class="welcome-chip" data-demo-cmd="collapse">
              <strong>Toggle 8px Minimal Chrome</strong>
              <span>Hide the sidebar like pressing ⌘S</span>
            </button>
            <button type="button" class="welcome-chip" data-demo-cmd="next-space">
              <strong>Switch Space Tint</strong>
              <span>Try Personal, Lab, or Chill</span>
            </button>
            <button type="button" class="welcome-chip" data-demo-cmd="goto-migrate">
              <strong>Simulate Arc Migration</strong>
              <span>Rescue Spaces, folders &amp; cookies</span>
            </button>
          </div>
        </div>
      </div>
    `;
  }

  function renderDemo() {
    const space = SPACES[activeSpaceId];
    document.body.dataset.space = activeSpaceId;
    if (demoSpaceTitleEl) demoSpaceTitleEl.textContent = space.name;

    // Sync top space pills
    document.querySelectorAll('[data-switch-space]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.switchSpace === activeSpaceId);
    });

    // Favorites
    if (demoFavsEl) {
      demoFavsEl.innerHTML = '';
      for (const fav of FAVORITES) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `demo-fav-tile${activeTabId === fav.id ? ' is-active' : ''}`;
        btn.title = fav.title;
        btn.innerHTML = `<span class="fav-mono" style="background:${fav.color}">${fav.letter}</span>`;
        btn.addEventListener('click', () => activateTab(fav.id));
        demoFavsEl.appendChild(btn);
      }
    }

    // Pinned + Folders
    if (demoPinnedEl) {
      demoPinnedEl.innerHTML = '';
      for (const tab of space.pinned) {
        demoPinnedEl.appendChild(createTabRow(tab, false));
      }
      for (const folder of space.folders) {
        const fBtn = document.createElement('button');
        fBtn.type = 'button';
        fBtn.className = `demo-row${folder.open ? ' is-open' : ''}`;
        fBtn.innerHTML = `
          <span class="demo-folder-chev">▸</span>
          <span class="demo-row-title">${folder.title}</span>
          ${folder.open ? '' : `<span class="demo-folder-count">${folder.tabs.length}</span>`}
        `;
        fBtn.addEventListener('click', () => {
          folder.open = !folder.open;
          renderDemo();
        });
        demoPinnedEl.appendChild(fBtn);

        if (folder.open) {
          for (const child of folder.tabs) {
            demoPinnedEl.appendChild(createTabRow(child, true));
          }
        }
      }
    }

    // Unpinned
    if (demoUnpinnedEl) {
      demoUnpinnedEl.innerHTML = '';
      for (const tab of space.unpinned) {
        demoUnpinnedEl.appendChild(createTabRow(tab, false));
      }
    }

    // Bottom Space Switcher
    if (demoSpacePillsEl) {
      demoSpacePillsEl.innerHTML = '';
      for (const sp of Object.values(SPACES)) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `demo-space-btn${sp.id === activeSpaceId ? ' is-active' : ''}`;
        b.title = `${sp.name} Space`;
        b.textContent = sp.emoji;
        b.addEventListener('click', () => switchSpace(sp.id));
        demoSpacePillsEl.appendChild(b);
      }
    }

    const activeTab = findTabById(activeTabId);
    if (demoUrlTextEl) demoUrlTextEl.textContent = activeTab.url;
    renderPageStage(activeTab);
  }

  function pinUnpinnedTab(tabId) {
    const sp = SPACES[activeSpaceId];
    const idx = sp.unpinned.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    const [tab] = sp.unpinned.splice(idx, 1);
    tab.pinned = true;
    sp.pinned.push(tab);
    enteringTabs.add(tab.id);
    activeTabId = tab.id;
    renderDemo();
    showDemoToast(`Pinned “${tab.title}” — stays pinned even after ⌘W`);
  }

  function createTabRow(tab, nested) {
    const row = document.createElement('div');
    const isSleeping = sleepingTabs.has(tab.id);
    const isEntering = enteringTabs.has(tab.id);
    row.className = `demo-row${activeTabId === tab.id ? ' is-active' : ''}${nested ? ' is-nested' : ''}${isSleeping ? ' is-sleeping' : ''}${isEntering ? ' is-entering' : ''}`;
    row.setAttribute('role', 'button');
    row.tabIndex = 0;

    row.innerHTML = `
      <span class="demo-row-icon" style="background:${tab.color}">${tab.letter}</span>
      <span class="demo-row-title">${tab.title}</span>
      ${!tab.pinned ? '<button type="button" class="demo-row-pin" title="Pin tab" aria-label="Pin tab"><svg width="11" height="11" viewBox="0 0 16 16" fill="none"><path d="M9.8 2.2l4 4-1.5 1.5-1-.3-2.5 2.5.4 1.6-1.2 1.2-2.4-2.4-3.1 3.1-.7-.7 3.1-3.1-2.4-2.4 1.2-1.2 1.6.4 2.5-2.5-.3-1 1.5-1.5z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg></button>' : ''}
      <button type="button" class="demo-row-close" title="${tab.pinned ? 'Unload pinned tab (⌘W)' : 'Close tab'}">×</button>
    `;

    row.addEventListener('click', (e) => {
      if (e.target.closest('.demo-row-close') || e.target.closest('.demo-row-pin')) return;
      sleepingTabs.delete(tab.id);
      activateTab(tab.id);
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        sleepingTabs.delete(tab.id);
        activateTab(tab.id);
      }
    });

    const pinBtn = row.querySelector('.demo-row-pin');
    pinBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      pinUnpinnedTab(tab.id);
    });

    const closeBtn = row.querySelector('.demo-row-close');
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (tab.pinned) {
        sleepingTabs.add(tab.id);
        showDemoToast(`Unloaded pinned tab “${tab.title}” — still pinned!`);
        renderDemo();
      } else {
        const sp = SPACES[activeSpaceId];
        sp.unpinned = sp.unpinned.filter((t) => t.id !== tab.id);
        if (activeTabId === tab.id) {
          const fallback = sp.unpinned[0] || sp.pinned[0] || FAVORITES[0];
          activeTabId = fallback.id;
        }
        showDemoToast(`Closed “${tab.title}”`);
        renderDemo();
      }
    });

    return row;
  }

  function activateTab(tabId) {
    const found = findTabById(tabId);
    if (found && found.spaceId && SPACES[found.spaceId] && found.spaceName !== 'Favorite') {
      activeSpaceId = found.spaceId;
    }
    activeTabId = tabId;
    sleepingTabs.delete(tabId);
    renderDemo();
  }

  function switchSpace(spaceId, quiet = false) {
    if (!SPACES[spaceId]) return;
    activeSpaceId = spaceId;
    const sp = SPACES[spaceId];
    const firstTab = sp.unpinned[0] || sp.pinned[0] || sp.folders[0]?.tabs[0] || FAVORITES[0];
    if (firstTab) activeTabId = firstTab.id;
    renderDemo();
    if (!quiet) showDemoToast(`${sp.emoji} Switched to ${sp.name} Space`);
  }

  function toggleSidebarCollapse() {
    if (!demoWindow) return;
    const collapsed = demoWindow.classList.toggle('sidebar-collapsed');
    showDemoToast(collapsed ? '8px minimal chrome — click left edge to expand' : 'Sidebar expanded');
  }

  function triggerPartyMode() {
    burstConfetti();
    showGlobalToast('🎉 Party Mode! Cycling Curve Spaces…', 3200);
    if (partyInterval) {
      clearInterval(partyInterval);
      partyInterval = null;
      return;
    }
    const keys = Object.keys(SPACES);
    let idx = keys.indexOf(activeSpaceId);
    let ticks = 0;
    partyInterval = setInterval(() => {
      idx = (idx + 1) % keys.length;
      switchSpace(keys[idx], true);
      ticks++;
      if (ticks >= 6) {
        clearInterval(partyInterval);
        partyInterval = null;
      }
    }, 450);
  }

  // Delegate clicks inside rendered viewport stage
  demoViewportEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-demo-cmd]');
    if (!btn) return;
    const cmd = btn.dataset.demoCmd;
    if (cmd === 'open-cmd') openCmdBar();
    if (cmd === 'collapse') toggleSidebarCollapse();
    if (cmd === 'next-space') {
      const keys = Object.keys(SPACES);
      switchSpace(keys[(keys.indexOf(activeSpaceId) + 1) % keys.length]);
    }
    if (cmd === 'goto-migrate') {
      document.getElementById('migrate')?.scrollIntoView({ behavior: 'smooth' });
      setTimeout(() => runMigrationSim(), 520);
    }
  });

  // Space tint pills above demo
  document.querySelectorAll('[data-switch-space]').forEach((btn) => {
    btn.addEventListener('click', () => switchSpace(btn.dataset.switchSpace));
  });

  document.getElementById('demo-collapse-btn')?.addEventListener('click', toggleSidebarCollapse);
  document.getElementById('demo-expand-btn')?.addEventListener('click', toggleSidebarCollapse);
  document.getElementById('bento-toggle-sidebar-btn')?.addEventListener('click', () => {
    document.getElementById('playground')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => toggleSidebarCollapse(), 380);
  });

  document.getElementById('demo-clear-btn')?.addEventListener('click', () => {
    const sp = SPACES[activeSpaceId];
    if (sp.unpinned.length === 0) {
      if (lastCleared && lastCleared.spaceId === activeSpaceId) {
        sp.unpinned = lastCleared.tabs;
        lastCleared = null;
        showDemoToast('Restored unpinned tabs');
        renderDemo();
      } else {
        showDemoToast('Today tabs are already tidy');
      }
      return;
    }
    lastCleared = { spaceId: activeSpaceId, tabs: [...sp.unpinned] };
    sp.unpinned = [];
    const fallback = sp.pinned[0] || sp.folders[0]?.tabs[0] || FAVORITES[0];
    activeTabId = fallback.id;
    showDemoToast('Cleared Today tabs (click Clear again to undo)');
    renderDemo();
  });

  document.getElementById('demo-party-btn')?.addEventListener('click', triggerPartyMode);
  document.getElementById('demo-reload-btn')?.addEventListener('click', () => showDemoToast('Reloaded in 14ms ⚡'));
  document.getElementById('demo-back-btn')?.addEventListener('click', () => showDemoToast('Back'));
  document.getElementById('demo-fwd-btn')?.addEventListener('click', () => showDemoToast('Forward'));
  document.getElementById('tl-red')?.addEventListener('click', () => {
    demoWindow?.classList.remove('is-booped');
    void demoWindow?.offsetWidth;
    demoWindow?.classList.add('is-booped');
    showDemoToast('Hey, don’t close me — download me instead ↓');
  });
  document.getElementById('tl-yellow')?.addEventListener('click', () => showDemoToast('Minimizing is overrated'));
  document.getElementById('tl-green')?.addEventListener('click', () => {
    demoWindow?.classList.toggle('is-focused');
  });

  /* =========================================================
     4. Floating ⌘T / ⌘K Command Bar
     ========================================================= */
  const cmdBackdrop = document.getElementById('demo-cmdbar');
  const cmdInput = document.getElementById('demo-cmd-input');
  const cmdResultsEl = document.getElementById('demo-cmd-results');
  let cmdItems = [];
  let cmdSelectedIdx = 0;

  function openCmdBar(prefill = '', { focus = true } = {}) {
    if (!cmdBackdrop || !cmdInput) return;
    cmdBackdrop.hidden = false;
    cmdInput.value = prefill;
    cmdSelectedIdx = 0;
    renderCmdResults();
    if (focus) {
      requestAnimationFrame(() => cmdInput.focus({ preventScroll: true }));
    }
  }

  function closeCmdBar() {
    if (!cmdBackdrop) return;
    cmdBackdrop.hidden = true;
  }

  function buildCmdResults(query) {
    const q = query.trim().toLowerCase();
    const results = [];

    if (q) {
      results.push({
        icon: '🔍',
        color: '#31546b',
        title: q.includes('.') && !q.includes(' ') ? `Open ${q}` : `Open tab for “${query.trim()}”`,
        sub: q.includes('.') ? 'Navigate directly' : 'Creates a new Today tab',
        tag: 'New Tab',
        run: () => {
          const id = `u-${Date.now()}`;
          const clean = query.trim();
          SPACES[activeSpaceId].unpinned.unshift({
            id,
            letter: clean[0].toUpperCase(),
            color: SPACES[activeSpaceId].accent,
            title: clean,
            url: clean.includes('.') ? clean : `google.com/search?q=${encodeURIComponent(clean)}`,
            kind: 'note',
          });
          activeTabId = id;
          renderDemo();
          showDemoToast(`Opened “${clean}” in ${SPACES[activeSpaceId].name}`);
        },
      });
    }

    // Fun commands & real actions
    const commands = [
      {
        keywords: 'download macos dmg installer get curve',
        icon: '↓',
        color: '#3b82f6',
        title: `Download Curve ${currentRelease.version} for macOS`,
        sub: `Notarized .dmg · ${currentRelease.dmgSizeMb} MB`,
        tag: 'Installer',
        run: () => {
          showGlobalToast(`Downloading Curve ${currentRelease.version}…`, 4500);
          window.location.href = currentRelease.dmgUrl;
        },
      },
      {
        keywords: 'migrate arc import cookies spaces escape',
        icon: '⚡',
        color: '#6cb9d9',
        title: 'Migrate from Arc (1-Second Simulator)',
        sub: 'Spaces, folders, tabs & local cookies',
        tag: 'Command',
        run: () => {
          document.getElementById('migrate')?.scrollIntoView({ behavior: 'smooth' });
          setTimeout(() => runMigrationSim(), 450);
        },
      },
      {
        keywords: 'party disco confetti rainbow fun easter egg',
        icon: '🎉',
        color: '#a58bfa',
        title: 'Party Mode (Rainbow Spaces + Confetti)',
        sub: 'Completely unnecessary, deeply satisfying',
        tag: 'Easter Egg',
        run: triggerPartyMode,
      },
      {
        keywords: 'sidebar collapse hide minimal chrome 8px',
        icon: '◧',
        color: '#2ea582',
        title: 'Toggle Sidebar (⌘S)',
        sub: 'Switch to 8px minimal chrome',
        tag: 'View',
        run: toggleSidebarCollapse,
      },
    ];

    for (const c of commands) {
      if (!q || c.keywords.includes(q) || c.title.toLowerCase().includes(q)) {
        results.push(c);
      }
    }

    // Fuzzy-match tabs across all Spaces
    for (const tab of getAllTabs()) {
      const hay = `${tab.title} ${tab.url} ${tab.spaceName}`.toLowerCase();
      if (!q || hay.includes(q)) {
        results.push({
          icon: tab.letter,
          color: tab.color,
          title: tab.title,
          sub: tab.url,
          spaceTag: tab.spaceName,
          tag: 'Switch Tab',
          run: () => {
            activateTab(tab.id);
            showDemoToast(`Jumped to ${tab.title}`);
          },
        });
      }
    }

    return results.slice(0, 7);
  }

  function renderCmdResults() {
    if (!cmdResultsEl || !cmdInput) return;
    cmdItems = buildCmdResults(cmdInput.value);
    if (cmdSelectedIdx >= cmdItems.length) cmdSelectedIdx = 0;

    cmdResultsEl.innerHTML = '';
    cmdItems.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cmd-result${idx === cmdSelectedIdx ? ' is-selected' : ''}`;
      btn.innerHTML = `
        <span class="demo-row-icon" style="background:${item.color};width:22px;height:22px;font-size:11px">${item.icon}</span>
        <span class="cmd-result-meta">
          <span class="cmd-result-title">${item.title}</span>
          <span class="cmd-result-sub">${item.sub}</span>
        </span>
        ${item.spaceTag ? `<span class="cmd-space-tag">${item.spaceTag}</span>` : ''}
        <span class="cmd-action-tag">${item.tag}</span>
      `;
      btn.addEventListener('mouseenter', () => {
        cmdSelectedIdx = idx;
        cmdResultsEl.querySelectorAll('.cmd-result').forEach((n, i) => {
          n.classList.toggle('is-selected', i === idx);
        });
      });
      btn.addEventListener('click', () => {
        closeCmdBar();
        item.run();
      });
      cmdResultsEl.appendChild(btn);
    });
  }

  cmdInput?.addEventListener('input', () => {
    cmdSelectedIdx = 0;
    renderCmdResults();
  });

  cmdInput?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      cmdSelectedIdx = (cmdSelectedIdx + 1) % Math.max(1, cmdItems.length);
      renderCmdResults();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      cmdSelectedIdx = (cmdSelectedIdx - 1 + Math.max(1, cmdItems.length)) % Math.max(1, cmdItems.length);
      renderCmdResults();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = cmdItems[cmdSelectedIdx];
      closeCmdBar();
      chosen?.run();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeCmdBar();
    }
  });

  document.getElementById('demo-url-pill')?.addEventListener('click', () => openCmdBar());
  document.getElementById('demo-new-tab-btn')?.addEventListener('click', () => openCmdBar());
  document.getElementById('demo-add-folder-hint')?.addEventListener('click', () => openCmdBar());
  document.getElementById('trigger-cmdbar-pill')?.addEventListener('click', () => {
    pauseTourForFreePlay();
    openCmdBar();
  });
  document.getElementById('demo-cmd-close')?.addEventListener('click', closeCmdBar);
  cmdBackdrop?.addEventListener('click', (e) => {
    if (e.target === cmdBackdrop) closeCmdBar();
  });

  // Global keyboard shortcuts (⌘K or / opens demo Command Bar; Escape closes lightbox/cmdbar)
  window.addEventListener('keydown', (e) => {
    const inField = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName || '');
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (cmdBackdrop?.hidden) {
        document.getElementById('playground')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        openCmdBar();
      } else {
        closeCmdBar();
      }
      return;
    }
    if (!inField && e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      document.getElementById('playground')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      openCmdBar();
      return;
    }
    if (e.key === 'Escape') {
      closeCmdBar();
      closeLightbox();
    }
  });

  /* =========================================================
     5. Arc Escape Pod 1-Second Migration Simulator
     ========================================================= */
  let migrateMode = 'everything';
  let migrateTimers = [];
  const conduitBeam = document.getElementById('conduit-beam');
  const migrateChecklist = document.getElementById('migrate-checklist');
  const runMigrateLabel = document.getElementById('run-migrate-label');

  function resetMigrationSim() {
    migrateTimers.forEach(clearTimeout);
    migrateTimers = [];
    conduitBeam?.classList.remove('is-active');
    migrateChecklist?.querySelectorAll('li').forEach((li) => {
      li.classList.remove('is-done');
      const chk = li.querySelector('.chk');
      if (chk) chk.textContent = '○';
    });
    if (runMigrateLabel) runMigrateLabel.textContent = 'Simulate 1-Second Migration';
  }

  function applyMigrateMode(mode) {
    migrateMode = mode;
    document.querySelectorAll('[data-migrate-mode]').forEach((btn) => {
      const active = btn.dataset.migrateMode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    const skipSession = mode === 'spaces';
    document.querySelectorAll('.js-session-row, .js-session-step').forEach((el) => {
      el.classList.toggle('is-dimmed', skipSession);
    });
    resetMigrationSim();
  }

  function runMigrationSim() {
    resetMigrationSim();
    if (runMigrateLabel) runMigrateLabel.textContent = 'Migrating locally…';
    requestAnimationFrame(() => conduitBeam?.classList.add('is-active'));

    const items = Array.from(migrateChecklist?.querySelectorAll('li') || []).filter(
      (li) => !li.classList.contains('is-dimmed')
    );

    items.forEach((li, i) => {
      const t = setTimeout(() => {
        li.classList.add('is-done');
        const chk = li.querySelector('.chk');
        if (chk) chk.textContent = '✓';
        if (i === items.length - 1) {
          if (runMigrateLabel) runMigrateLabel.textContent = 'Migrated in 0.9s · Run Again';
          burstConfetti();
        }
      }, 170 + i * 170);
      migrateTimers.push(t);
    });
  }

  document.querySelectorAll('[data-migrate-mode]').forEach((btn) => {
    btn.addEventListener('click', () => applyMigrateMode(btn.dataset.migrateMode));
  });
  document.getElementById('run-migrate-btn')?.addEventListener('click', runMigrationSim);

  /* =========================================================
     6. RAM Lazy-Loading Slider & Pinned-Tab ⌘W Toy
     ========================================================= */
  const ramSlider = document.getElementById('tab-count-slider');
  const ramTabCount = document.getElementById('ram-tab-count');
  const ramSavedPill = document.getElementById('ram-saved-pill');
  const ramCurveStat = document.getElementById('ram-curve-stat');
  const ramOtherStat = document.getElementById('ram-other-stat');
  const ramBarCurve = document.getElementById('ram-bar-curve');
  const ramBarOther = document.getElementById('ram-bar-other');

  function updateRamWidget() {
    const total = Number(ramSlider?.value || 180);
    const live = Math.min(total, 24);
    const sleeping = Math.max(0, total - 24);
    const savedGb = ((sleeping * 32) / 1024).toFixed(1);

    if (ramTabCount) ramTabCount.textContent = String(total);
    if (ramSavedPill) {
      ramSavedPill.textContent = sleeping > 0 ? `~${savedGb} GB saved` : 'All tabs live';
    }
    if (ramCurveStat) ramCurveStat.textContent = `${live} live · ${sleeping} sleeping`;
    if (ramOtherStat) ramOtherStat.textContent = `${total} live processes`;
    if (ramBarCurve) ramBarCurve.style.width = `${Math.max(8, (live / 400) * 100 + 8)}%`;
    if (ramBarOther) ramBarOther.style.width = `${Math.max(10, (total / 400) * 100)}%`;
  }
  ramSlider?.addEventListener('input', updateRamWidget);
  updateRamWidget();

  // Pinned-Tab Semantics Toy
  const pinRow = document.getElementById('pin-toy-row');
  const pinTitle = document.getElementById('pin-toy-title');
  const pinUrl = document.getElementById('pin-toy-url');
  const pinCaption = document.getElementById('pin-toy-caption');
  let pinUnloaded = false;

  document.getElementById('pin-close-btn')?.addEventListener('click', () => {
    pinUnloaded = !pinUnloaded;
    pinRow?.classList.toggle('is-unloaded', pinUnloaded);
    if (pinUnloaded) {
      if (pinTitle) pinTitle.textContent = 'Curve · Repository Home';
      if (pinUrl) pinUrl.textContent = 'github.com/rwrrll/curve (reset & unloaded)';
      if (pinCaption) pinCaption.textContent = 'Still pinned! Freed RAM & reset to home URL. Click again to wake.';
    } else {
      if (pinTitle) pinTitle.textContent = 'PR #412 · Curve UI Polish';
      if (pinUrl) pinUrl.textContent = 'github.com/rwrrll/curve/pull/412';
      if (pinCaption) pinCaption.textContent = 'Woke right back up · Click ⌘W to unload & reset';
    }
  });

  /* =========================================================
     7. Real Screenshots Switcher + Lightbox + Terminal Copy
     ========================================================= */
  const SHOTS = {
    workspace: {
      src: './screenshot-workspace.png',
      alt: 'Curve browser showing Spaces, vertical tabs, nested folders, and minimal chrome',
    },
    commandbar: {
      src: './screenshot-command-bar.png',
      alt: 'Curve floating Cmd+T Command Bar over an active webpage',
    },
  };

  const shotFrame = document.getElementById('shot-frame');
  const shotVideo = document.getElementById('shot-video');
  const shotImg = document.getElementById('shot-img');
  const shotZoomBtn = document.getElementById('shot-zoom-btn');
  const lightbox = document.getElementById('lightbox');
  const lightboxImg = document.getElementById('lightbox-img');

  document.querySelectorAll('[data-shot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.shot;
      document.querySelectorAll('[data-shot]').forEach((b) => {
        const active = b.dataset.shot === key;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });

      if (key === 'video') {
        if (shotVideo) {
          shotVideo.hidden = false;
          shotVideo.play().catch(() => {});
        }
        if (shotImg) shotImg.hidden = true;
        if (shotZoomBtn) shotZoomBtn.hidden = true;
        shotFrame?.classList.add('is-video');
        return;
      }

      const shot = SHOTS[key];
      if (!shot || !shotImg) return;
      if (shotVideo) {
        shotVideo.pause();
        shotVideo.hidden = true;
      }
      shotImg.hidden = false;
      if (shotZoomBtn) shotZoomBtn.hidden = false;
      shotFrame?.classList.remove('is-video');
      shotImg.src = shot.src;
      shotImg.alt = shot.alt;
    });
  });

  function openLightbox() {
    if (!lightbox || !lightboxImg || !shotImg || shotImg.hidden) return;
    lightboxImg.src = shotImg.src;
    lightboxImg.alt = shotImg.alt;
    lightbox.hidden = false;
  }

  function closeLightbox() {
    if (lightbox) lightbox.hidden = true;
  }

  document.getElementById('shot-frame')?.addEventListener('click', openLightbox);
  document.getElementById('lightbox-close')?.addEventListener('click', closeLightbox);
  lightbox?.addEventListener('click', (e) => {
    if (e.target === lightbox) closeLightbox();
  });

  // Copy Linux install command
  const copyBtn = document.getElementById('copy-install-cmd');
  const installCmdEl = document.getElementById('install-cmd');
  copyBtn?.addEventListener('click', async () => {
    const text = installCmdEl?.textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = 'Copied ✓';
      showGlobalToast('Build command copied to clipboard');
      setTimeout(() => {
        copyBtn.textContent = 'Copy';
      }, 1800);
    } catch {
      showGlobalToast('Select and copy the command above');
    }
  });

  /* =========================================================
     8. Smart URL Resolver Bento Toy
     ========================================================= */
  const urlTesterInput = document.getElementById('url-tester-input');
  const urlTesterBadge = document.getElementById('url-tester-badge');
  const urlTesterOut = document.getElementById('url-tester-out');

  function resolveSmartUrl(raw) {
    const val = raw.trim();
    if (!val) return { kind: 'Idle', url: 'Type a URL, IP, port, or search query' };
    if (/^https?:\/\//i.test(val)) return { kind: 'Direct URL', url: val };
    if (!val.includes(' ')) {
      if (/^localhost(:\d+)?(\/.*)?$/i.test(val) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(val)) {
        return { kind: 'Local / LAN', url: `http://${val}` };
      }
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(val)) {
        return { kind: 'Direct URL', url: `https://${val}` };
      }
    }
    return {
      kind: 'Google Search',
      url: `https://www.google.com/search?q=${encodeURIComponent(val)}`,
    };
  }

  function updateUrlTester() {
    if (!urlTesterInput) return;
    const res = resolveSmartUrl(urlTesterInput.value);
    if (urlTesterBadge) urlTesterBadge.textContent = res.kind;
    if (urlTesterOut) urlTesterOut.innerHTML = `→ <code>${res.url}</code>`;
  }

  urlTesterInput?.addEventListener('input', updateUrlTester);
  document.querySelectorAll('[data-url-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!urlTesterInput) return;
      urlTesterInput.value = btn.dataset.urlPreset;
      updateUrlTester();
    });
  });
  updateUrlTester();

  /* =========================================================
     9. 8-Step Guided Interactive Walkthrough
     ========================================================= */
  const tourStepPills = Array.from(document.querySelectorAll('[data-tour-step]'));
  const tourStepBadgeEl = document.getElementById('tour-step-badge');
  const tourCaptionTitleEl = document.getElementById('tour-caption-title');
  const tourCaptionDescEl = document.getElementById('tour-caption-desc');
  const tourShortcutChipEl = document.getElementById('tour-shortcut-chip');
  const tourShortcutLinuxEl = document.getElementById('tour-shortcut-linux');
  const tourProgressFillEl = document.getElementById('tour-progress-fill');
  const tourPlayBtn = document.getElementById('tour-play-btn');
  const tourPlayIcon = document.getElementById('tour-play-icon');
  const tourPlayLabel = document.getElementById('tour-play-label');
  const keycapHudEl = document.getElementById('demo-keycap-hud');
  const keycapKeysEl = document.getElementById('demo-keycap-keys');
  const keycapLinuxEl = document.getElementById('demo-keycap-linux');
  const keycapLinuxColEl = document.getElementById('demo-keycap-linux-col');
  const keycapSlashEl = document.getElementById('demo-keycap-slash');
  const keycapLabelEl = document.getElementById('demo-keycap-label');
  const chapterCardEl = document.getElementById('demo-chapter-card');
  const chapterKickerEl = document.getElementById('demo-chapter-kicker');
  const chapterHeadlineEl = document.getElementById('demo-chapter-headline');
  const chapterSubEl = document.getElementById('demo-chapter-sub');
  const chapterKeysEl = document.getElementById('demo-chapter-keys');
  const chapterKbdMacEl = document.getElementById('demo-chapter-kbd-mac');
  const chapterKbdLinuxEl = document.getElementById('demo-chapter-kbd-linux');
  const chapterLinuxWrapEl = document.getElementById('demo-chapter-linux-wrap');
  const chapterSlashEl = document.getElementById('demo-chapter-slash');

  let tourIndex = 0;
  let tourPlaying = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let tourTimers = [];
  let keycapTimer = null;

  function hideChapterCard() {
    chapterCardEl?.classList.remove('is-visible');
  }

  function showChapterCard(idx, step) {
    if (!chapterCardEl) return;
    if (chapterKickerEl) chapterKickerEl.textContent = `0${idx + 1} / 0${TOUR_STEPS.length}`;
    if (chapterHeadlineEl) chapterHeadlineEl.textContent = step.headline || step.title;
    if (chapterSubEl) chapterSubEl.textContent = step.desc;
    if (chapterKeysEl) {
      const hasMac = Boolean(step.shortcut);
      chapterKeysEl.style.display = hasMac ? 'inline-flex' : 'none';
      if (chapterKbdMacEl) chapterKbdMacEl.textContent = step.shortcut || '';
      const hasLinux = Boolean(step.linux);
      if (chapterKbdLinuxEl) chapterKbdLinuxEl.textContent = step.linux || '';
      if (chapterLinuxWrapEl) chapterLinuxWrapEl.style.display = hasLinux ? 'flex' : 'none';
      if (chapterSlashEl) chapterSlashEl.style.display = hasLinux ? 'inline' : 'none';
    }
    chapterCardEl.classList.add('is-visible');
  }

  function clearTourTimers() {
    for (const id of tourTimers) clearTimeout(id);
    tourTimers = [];
    hideChapterCard();
  }

  function scheduleTour(fn, ms) {
    const id = setTimeout(fn, ms);
    tourTimers.push(id);
    return id;
  }

  function flashKeycap(macKeys, label, ms = 1750, linuxKeys = '') {
    if (!keycapHudEl || !keycapKeysEl || !keycapLabelEl) return;
    keycapKeysEl.textContent = macKeys;
    keycapLabelEl.textContent = label;
    const hasLinux = Boolean(linuxKeys);
    if (keycapLinuxEl) keycapLinuxEl.textContent = linuxKeys;
    if (keycapLinuxColEl) keycapLinuxColEl.style.display = hasLinux ? 'flex' : 'none';
    if (keycapSlashEl) keycapSlashEl.style.display = hasLinux ? 'inline' : 'none';
    keycapHudEl.classList.add('is-visible');
    clearTimeout(keycapTimer);
    keycapTimer = setTimeout(() => keycapHudEl.classList.remove('is-visible'), ms);
  }

  function clearSpotlights() {
    document.querySelectorAll('.tour-spotlight').forEach((el) => el.classList.remove('tour-spotlight'));
  }

  function spotlight(el) {
    clearSpotlights();
    if (el) el.classList.add('tour-spotlight');
  }

  function typeIntoCmdBar(text, startMs, charMs, onDone) {
    let i = 0;
    function nextChar() {
      i++;
      if (cmdInput) {
        cmdInput.value = text.slice(0, i);
        cmdSelectedIdx = 0;
        renderCmdResults();
      }
      if (i < text.length) {
        scheduleTour(nextChar, charMs);
      } else if (onDone) {
        scheduleTour(onDone, 420);
      }
    }
    scheduleTour(nextChar, startMs);
  }

  const TOUR_STEPS = [
    {
      title: 'Press ⌘T or Ctrl+T to search or open a new tab',
      desc: 'The floating Command Bar opens right over your page — no permanent top address bar eating vertical space.',
      shortcut: '⌘T',
      linux: 'Ctrl+T',
      duration: 5400,
      run() {
        resetDemoSpaces();
        closeCmdBar();
        demoWindow?.classList.remove('sidebar-collapsed');
        SPACES.work.unpinned = [];
        SPACES.work.folders.forEach((f) => { f.open = false; });
        activeSpaceId = 'work';
        activeTabId = 'w-welcome';
        renderDemo();
        clearSpotlights();

        scheduleTour(() => {
          flashKeycap('⌘T', 'Open Command Bar', 1700, 'Ctrl+T');
          openCmdBar('', { focus: false });
          typeIntoCmdBar('hacker news', 320, 62, () => {
            flashKeycap('↵', 'Open New Tab', 1100, 'Enter');
            SPACES.work.unpinned.unshift({
              id: 'tour-hn',
              letter: 'Y',
              color: '#ef6c2c',
              title: 'Hacker News',
              url: 'news.ycombinator.com',
              kind: 'hn',
            });
            enteringTabs = new Set(['tour-hn']);
            activeTabId = 'tour-hn';
            closeCmdBar();
            renderDemo();
            spotlight(demoUnpinnedEl);
          });
        }, 420);
      },
    },
    {
      title: 'Open several tabs and read them vertically',
      desc: 'Every open Today tab stacks cleanly down the left rail with full titles — never squished into unreadable favicon slivers.',
      shortcut: '⌘T',
      linux: 'Ctrl+T',
      duration: 4800,
      run() {
        resetDemoSpaces();
        closeCmdBar();
        demoWindow?.classList.remove('sidebar-collapsed');
        SPACES.work.folders.forEach((f) => { f.open = false; });
        SPACES.work.unpinned = [
          { id: 't2-hn', letter: 'Y', color: '#ef6c2c', title: 'Hacker News', url: 'news.ycombinator.com', kind: 'hn' },
        ];
        activeSpaceId = 'work';
        activeTabId = 't2-hn';
        renderDemo();
        spotlight(demoUnpinnedEl);

        scheduleTour(() => {
          SPACES.work.unpinned.push({
            id: 't2-ts',
            letter: 'T',
            color: '#3178c6',
            title: 'TypeScript 5.8 Notes',
            url: 'typescriptlang.org/docs',
            kind: 'ts',
          });
          enteringTabs = new Set(['t2-ts']);
          activeTabId = 't2-ts';
          renderDemo();
          spotlight(demoUnpinnedEl);
        }, 700);

        scheduleTour(() => {
          SPACES.work.unpinned.push({
            id: 't2-css',
            letter: 'C',
            color: '#2b9cb5',
            title: 'CSS Grid Reference — MDN',
            url: 'developer.mozilla.org/css',
            kind: 'mdn',
          });
          enteringTabs = new Set(['t2-css']);
          activeTabId = 't2-css';
          renderDemo();
          spotlight(demoUnpinnedEl);
          showDemoToast('Full tab titles — plus one-click Clear');
        }, 1650);
      },
    },
    {
      title: 'Pin tabs — they stay pinned even when closed',
      desc: 'Pin tabs you live in. Closing a pinned tab with ⌘W or Ctrl+W unloads it to free RAM and resets it instead of deleting your pin.',
      shortcut: '⌘W',
      linux: 'Ctrl+W',
      duration: 5400,
      run() {
        resetDemoSpaces();
        closeCmdBar();
        demoWindow?.classList.remove('sidebar-collapsed');
        SPACES.work.folders.forEach((f) => { f.open = false; });
        SPACES.work.pinned = [
          { id: 'w-welcome', letter: 'C', color: '#4595bd', title: 'Welcome to Curve', url: 'curvebrowser.com/welcome', kind: 'welcome', pinned: true },
        ];
        SPACES.work.unpinned = [
          { id: 't3-pr', letter: 'P', color: '#3b82f6', title: 'PR #412 · Curve Polish', url: 'github.com/rwrrll/curve/pull/412', kind: 'ts' },
          { id: 't3-hn', letter: 'Y', color: '#ef6c2c', title: 'Hacker News', url: 'news.ycombinator.com', kind: 'hn' },
        ];
        activeSpaceId = 'work';
        activeTabId = 't3-pr';
        renderDemo();
        spotlight(demoPinnedEl);

        scheduleTour(() => {
          pinUnpinnedTab('t3-pr');
          spotlight(demoPinnedEl);
        }, 700);

        scheduleTour(() => {
          flashKeycap('⌘W', 'Unload Pinned Tab', 2000, 'Ctrl+W');
          sleepingTabs.add('t3-pr');
          enteringTabs.clear();
          renderDemo();
          spotlight(demoPinnedEl);
          showDemoToast('Unloaded “PR #412” — freed RAM, still pinned!');
        }, 2300);
      },
    },
    {
      title: 'Group pinned tabs into collapsible folders',
      desc: 'Tuck related docs, repos, and dashboards into nested project folders that fold out of your way.',
      shortcut: '',
      linux: '',
      duration: 4800,
      run() {
        resetDemoSpaces();
        closeCmdBar();
        demoWindow?.classList.remove('sidebar-collapsed');
        SPACES.work.folders[0].open = true;
        SPACES.work.folders[1].open = false;
        activeSpaceId = 'work';
        activeTabId = 'w-ts';
        renderDemo();
        spotlight(demoPinnedEl);

        scheduleTour(() => {
          SPACES.work.folders[0].open = false;
          renderDemo();
          spotlight(demoPinnedEl);
          showDemoToast('Collapsed “Docs” (3 tabs tucked away)');
        }, 1250);

        scheduleTour(() => {
          SPACES.work.folders[0].open = true;
          SPACES.work.folders[1].open = true;
          renderDemo();
          spotlight(demoPinnedEl);
          showDemoToast('Expanded “Docs” & “Repositories”');
        }, 2700);
      },
    },
    {
      title: 'Separate work, personal & projects into Spaces',
      desc: 'Each Space keeps its own pinned tabs, folders, Today scratchpad, and subtle ambient tint.',
      shortcut: '⌘⌥←→',
      linux: 'Ctrl+Alt+←→',
      duration: 5400,
      run() {
        resetDemoSpaces();
        closeCmdBar();
        demoWindow?.classList.remove('sidebar-collapsed');
        activeSpaceId = 'work';
        activeTabId = 'w-welcome';
        renderDemo();
        spotlight(document.querySelector('.demo-space-footer'));

        scheduleTour(() => {
          flashKeycap('⌘⌥→', 'Personal Space', 1500, 'Ctrl+Alt+→');
          switchSpace('personal');
          spotlight(document.querySelector('.demo-space-footer'));
        }, 1150);

        scheduleTour(() => {
          flashKeycap('⌘⌥→', 'Lab Space', 1500, 'Ctrl+Alt+→');
          switchSpace('lab');
          spotlight(document.querySelector('.demo-space-footer'));
        }, 2950);
      },
    },
    {
      title: 'Fuzzy-jump across Spaces with ⌘T / Ctrl+T',
      desc: 'Working in Personal and need a doc from Work? Hit ⌘T or Ctrl+T, type a few letters, and teleport straight there.',
      shortcut: '⌘T',
      linux: 'Ctrl+T',
      duration: 5600,
      run() {
        resetDemoSpaces();
        closeCmdBar();
        demoWindow?.classList.remove('sidebar-collapsed');
        switchSpace('personal', true);
        clearSpotlights();

        scheduleTour(() => {
          flashKeycap('⌘T', 'Cross-Space Search', 1700, 'Ctrl+T');
          openCmdBar('', { focus: false });
          typeIntoCmdBar('typescript', 320, 62, () => {
            // Select the Switch Tab match for TypeScript Handbook (in Work Space)
            const matchIdx = cmdItems.findIndex((it) => it.title === 'TypeScript Handbook');
            if (matchIdx >= 0) {
              cmdSelectedIdx = matchIdx;
              renderCmdResults();
            }
            scheduleTour(() => {
              flashKeycap('↵', 'Jump → Work Space', 1500, 'Enter');
              closeCmdBar();
              activateTab('w-ts');
              showDemoToast('⚡ Jumped from Personal → Work · TypeScript Handbook');
              spotlight(demoPinnedEl);
            }, 600);
          });
        }, 480);
      },
    },
    {
      title: 'Favorites stay pinned across every Space',
      desc: 'Your top 3×2 icon grid never disappears when you switch Spaces — daily tools stay one keystroke away everywhere.',
      shortcut: '⌘1–6',
      linux: 'Ctrl+1–6',
      duration: 5400,
      run() {
        resetDemoSpaces();
        closeCmdBar();
        demoWindow?.classList.remove('sidebar-collapsed');
        activeSpaceId = 'work';
        activeTabId = 'fav-gh';
        renderDemo();
        spotlight(demoFavsEl);

        scheduleTour(() => {
          flashKeycap('⌘1–6', 'Global Favorites', 1700, 'Ctrl+1–6');
          switchSpace('personal', true);
          activeTabId = 'fav-gh';
          renderDemo();
          spotlight(demoFavsEl);
          showDemoToast('Same Favorites in Personal Space');
        }, 1200);

        scheduleTour(() => {
          switchSpace('lab', true);
          activeTabId = 'fav-hn';
          renderDemo();
          spotlight(demoFavsEl);
          showDemoToast('Same Favorites in Lab Space');
        }, 2800);
      },
    },
    {
      title: 'Press ⌘S or Ctrl+S for 8px minimal focus chrome',
      desc: 'Hide the entire sidebar in one keystroke so your webpage breathes inside a clean Space-tinted bezel.',
      shortcut: '⌘S',
      linux: 'Ctrl+S',
      duration: 5000,
      run() {
        resetDemoSpaces();
        closeCmdBar();
        demoWindow?.classList.remove('sidebar-collapsed');
        activeSpaceId = 'work';
        activeTabId = 'w-hn';
        renderDemo();
        clearSpotlights();

        scheduleTour(() => {
          flashKeycap('⌘S', 'Collapse Sidebar', 2200, 'Ctrl+S');
          demoWindow?.classList.add('sidebar-collapsed');
          showDemoToast('8px minimal chrome — zero toolbar clutter');
        }, 750);

        scheduleTour(() => {
          flashKeycap('⌘S', 'Restore Sidebar', 1200, 'Ctrl+S');
          demoWindow?.classList.remove('sidebar-collapsed');
        }, 3600);
      },
    },
  ];

  function updateTourUi() {
    const step = TOUR_STEPS[tourIndex];
    if (tourStepBadgeEl) tourStepBadgeEl.textContent = `STEP ${tourIndex + 1} OF ${TOUR_STEPS.length}`;
    if (tourCaptionTitleEl) tourCaptionTitleEl.textContent = step.title;
    if (tourCaptionDescEl) tourCaptionDescEl.textContent = step.desc;
    if (tourShortcutChipEl) {
      tourShortcutChipEl.textContent = step.shortcut || 'Click';
    }
    if (tourShortcutLinuxEl) {
      tourShortcutLinuxEl.textContent = step.linux || '';
      tourShortcutLinuxEl.style.display = step.linux ? 'inline-block' : 'none';
    }

    tourStepPills.forEach((pill, i) => {
      const active = i === tourIndex;
      pill.classList.toggle('is-active', active);
      pill.setAttribute('aria-selected', String(active));
    });

    if (tourPlayBtn) {
      tourPlayBtn.classList.toggle('is-playing', tourPlaying);
      tourPlayBtn.setAttribute('aria-pressed', String(tourPlaying));
    }
    if (tourPlayIcon) tourPlayIcon.textContent = tourPlaying ? '⏸' : '▶';
    if (tourPlayLabel) tourPlayLabel.textContent = tourPlaying ? 'Auto-Tour' : 'Play Tour';
  }

  function animateTourProgress(durationMs) {
    if (!tourProgressFillEl) return;
    tourProgressFillEl.style.transition = 'none';
    tourProgressFillEl.style.width = '0%';
    void tourProgressFillEl.offsetWidth;
    if (tourPlaying) {
      tourProgressFillEl.style.transition = `width ${durationMs}ms linear`;
      tourProgressFillEl.style.width = '100%';
    } else {
      tourProgressFillEl.style.width = `${((tourIndex + 1) / TOUR_STEPS.length) * 100}%`;
    }
  }

  const CHAPTER_INTRO_MS = 1150;

  function goToTourStep(idx, keepPlaying = tourPlaying, showIntro = true) {
    clearTourTimers();
    tourIndex = (idx + TOUR_STEPS.length) % TOUR_STEPS.length;
    tourPlaying = keepPlaying;
    updateTourUi();
    const step = TOUR_STEPS[tourIndex];
    const totalMs = step.duration + (showIntro ? CHAPTER_INTRO_MS : 0);
    animateTourProgress(totalMs);

    if (showIntro) {
      closeCmdBar();
      demoWindow?.classList.remove('sidebar-collapsed');
      clearSpotlights();
      showChapterCard(tourIndex, step);
      scheduleTour(() => {
        hideChapterCard();
        step.run();
      }, CHAPTER_INTRO_MS);
    } else {
      step.run();
    }

    if (tourPlaying) {
      scheduleTour(() => {
        goToTourStep(tourIndex + 1, true, true);
      }, totalMs);
    }
  }

  function pauseTourForFreePlay() {
    if (!tourPlaying) return;
    clearTourTimers();
    tourPlaying = false;
    clearSpotlights();
    updateTourUi();
    animateTourProgress(0);
  }

  tourStepPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      const idx = Number(pill.dataset.tourStep);
      goToTourStep(idx, tourPlaying);
    });
  });

  document.getElementById('tour-prev-btn')?.addEventListener('click', () => {
    goToTourStep(tourIndex - 1, false);
  });

  document.getElementById('tour-next-btn')?.addEventListener('click', () => {
    goToTourStep(tourIndex + 1, false);
  });

  tourPlayBtn?.addEventListener('click', () => {
    if (tourPlaying) {
      pauseTourForFreePlay();
    } else {
      goToTourStep(tourIndex, true);
    }
  });

  // Pause auto-tour immediately whenever the user interacts directly with the browser window
  demoWindow?.addEventListener('pointerdown', () => {
    pauseTourForFreePlay();
  });

  /* =========================================================
     Init
     ========================================================= */
  renderDemo();
  hydrateLatestRelease();
  if (tourPlaying) {
    goToTourStep(0, true);
  } else {
    updateTourUi();
    animateTourProgress(0);
  }
})();
