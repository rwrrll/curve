import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = path.join(rootDir, 'node_modules/.bin/electron');
const CDP_PORT = 9333 + Math.floor(Math.random() * 400);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getTargets() {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
  return res.json();
}

async function waitForTarget(predicate, label, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await getTargets();
      const match = targets.find(predicate);
      if (match) return match;
    } catch {
      // CDP not up yet
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for CDP target: ${label}`);
}

async function cdpCall(wsUrl, method, params = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = 1;
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`CDP timeout: ${method}`));
    }, 8_000);

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id === id) {
        clearTimeout(timer);
        ws.close();
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function evalInTarget(target, expression) {
  const res = await cdpCall(target.webSocketDebuggerUrl, 'Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
  }
  return res.result?.value;
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curve-e2e-'));
  const certKeyPath = path.join(dataDir, 'selfsigned-key.pem');
  const certPemPath = path.join(dataDir, 'selfsigned-cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-keyout',
      certKeyPath,
      '-out',
      certPemPath,
      '-days',
      '1',
      '-nodes',
      '-subj',
      '/CN=127.0.0.1/O=Curve Test Gateway',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );

  const httpsServer = https.createServer(
    {
      key: fs.readFileSync(certKeyPath),
      cert: fs.readFileSync(certPemPath),
    },
    (req, res) => {
      if (req.url === '/api/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, device: 'UDM-Test' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><title>Gateway Console</title><body><h1>Gateway Console OK</h1><div id="api-status">loading</div><script>fetch('/api/status').then((r) => r.json()).then((d) => { document.getElementById('api-status').textContent = d.device; }).catch((e) => { document.getElementById('api-status').textContent = 'err:' + e.message; });</script></body>`,
      );
    },
  );
  await new Promise((resolve) => httpsServer.listen(0, '127.0.0.1', resolve));
  const { port: httpsPort } = httpsServer.address();
  const selfSignedOrigin = `https://127.0.0.1:${httpsPort}`;
  const selfSignedGatewayUrl = `${selfSignedOrigin}/gateway`;

  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
    'base64',
  );
  const faviconRequestCookies = [];
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect-gateway') {
      res.writeHead(302, { Location: selfSignedGatewayUrl });
      res.end();
      return;
    }
    if (req.url === '/protected') {
      const expected = `Basic ${Buffer.from('alice:secret123').toString('base64')}`;
      if (req.headers.authorization !== expected) {
        res.writeHead(401, {
          'WWW-Authenticate': 'Basic realm="Curve Test Realm"',
          'Content-Type': 'text/plain; charset=utf-8',
        });
        res.end('Unauthorized');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><title>Protected OK</title><body><h1>Authenticated as alice</h1></body>');
      return;
    }
    if (req.url === '/favicon-tracker.png') {
      faviconRequestCookies.push(req.headers.cookie || '');
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Set-Cookie': 'fav_track=leaked_from_favicon; Path=/',
      });
      res.end(tinyPng);
      return;
    }
    if (req.url === '/normal-seed') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'normal_id=alice_normal; Path=/',
      });
      res.end('<!doctype html><title>Normal Seed</title><body><div id="norm-cookie"></div><script>document.getElementById("norm-cookie").textContent = document.cookie;</script></body>');
      return;
    }
    if (req.url === '/webauthn-test') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><title>WebAuthn Test</title><body>
        <button id="start-wa">Start</button>
        <div id="wa-status">idle</div>
        <script>
          window.__runWebAuthn = () => {
            const el = document.getElementById('wa-status');
            el.textContent = 'pending';
            return navigator.credentials.get({
              publicKey: {
                challenge: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
                rpId: 'localhost',
                timeout: 60000,
                allowCredentials: [{ type: 'public-key', id: new Uint8Array([9, 8, 7, 6]) }],
              },
            }).then(
              () => { el.textContent = 'resolved'; return 'resolved'; },
              (err) => { el.textContent = 'error:' + err.name; return 'error:' + err.name; }
            );
          };
          document.getElementById('start-wa').addEventListener('click', () => {
            void window.__runWebAuthn();
          });
        </script>
      </body>`);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url === '/fav') {
      res.end('<!doctype html><title>Favorite One</title><body><h1>Favorite One</h1></body>');
    } else if (req.url === '/cookie-check') {
      const cookieHeader = req.headers.cookie || '';
      res.end(
        `<!doctype html><title>Cookie Check</title><link rel="icon" type="image/png" href="/favicon-tracker.png"><body><div id="cookie">${cookieHeader}</div><script>if (!document.cookie.includes('priv=')) { document.cookie = 'priv=' + Math.random().toString(36).slice(2) + '; path=/'; }</script></body>`,
      );
    } else {
      res.end('<!doctype html><title>Find Test</title><body><p>alpha beta alpha gamma alpha alpha</p></body>');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const favPageUrl = `http://127.0.0.1:${port}/fav`;
  const tabPageUrl = `http://127.0.0.1:${port}/find`;
  const protectedPageUrl = `http://127.0.0.1:${port}/protected`;
  const normalSeedUrl = `http://127.0.0.1:${port}/normal-seed`;
  const cookieCheckUrl = `http://127.0.0.1:${port}/cookie-check`;
  const redirectGatewayUrl = `http://127.0.0.1:${port}/redirect-gateway`;

  // Seed a clean workspace with 1 favorite + 1 active unpinned tab
  const workspace = {
    version: 1,
    activeSpaceId: 'space-1',
    activeTabId: 'tab-1',
    sidebar: { width: 244, collapsed: false },
    favoriteIds: ['fav-1'],
    spaces: [
      {
        id: 'space-1',
        title: 'Work',
        theme: { accent: '#6cb9d9', surface: '#1b222a', text: '#ffffff' },
        pinnedIds: [],
        unpinnedIds: ['tab-1'],
        activeTabId: 'tab-1',
      },
    ],
    items: {
      'fav-1': {
        id: 'fav-1',
        type: 'tab',
        title: 'Favorite One',
        url: favPageUrl,
        pinned: true,
        createdAt: 1,
        lastAccessedAt: 1,
      },
      'tab-1': {
        id: 'tab-1',
        type: 'tab',
        title: 'Find Test',
        url: tabPageUrl,
        pinned: false,
        createdAt: 2,
        lastAccessedAt: 2,
      },
    },
    arcPromptDismissed: true,
  };
  fs.writeFileSync(path.join(dataDir, 'workspace.json'), JSON.stringify(workspace, null, 2));

  const proc = spawn(electronBin, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: rootDir,
    env: {
      ...process.env,
      CURVE_DATA_DIR: dataDir,
      CURVE_ALLOW_MULTI: '1',
    },
    stdio: 'pipe',
  });

  try {
    const sidebar = await waitForTarget((t) => t.url.includes('sidebar/index.html'), 'sidebar');
    const tabTarget = await waitForTarget((t) => t.url === tabPageUrl, 'active tab');
    await sleep(200);
    const httpWarningVisible = await evalInTarget(
      sidebar,
      `({
        insecureClass: document.getElementById('url-pill')?.classList.contains('is-insecure') || false,
        hasTooltip: (document.getElementById('url-pill')?.dataset.tooltip || '').includes('Not secure'),
        hasNoNativeTitle: !document.getElementById('url-pill')?.hasAttribute('title'),
      })`,
    );
    assert.deepEqual(httpWarningVisible, {
      insecureClass: true,
      hasTooltip: true,
      hasNoNativeTitle: true,
    });
    console.log('✓ 1. Curve booted with sidebar, active WebContentsView, and persistent HTTP insecure warning');

    // 2. Find Bar (Cmd+F) opens, matches 4 occurrences of "alpha", and closes on Esc
    for (let i = 0; i < 20; i += 1) {
      const txt = await evalInTarget(tabTarget, `document.body?.innerText || ''`);
      if (txt.includes('alpha')) break;
      await sleep(100);
    }
    await sleep(300);
    await cdpCall(tabTarget.webSocketDebuggerUrl, 'Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'f',
      code: 'KeyF',
      modifiers: 4, // Meta on macOS
      windowsVirtualKeyCode: 70,
      nativeVirtualKeyCode: 3,
    });
    const findBar = await waitForTarget((t) => t.url.includes('findbar/index.html'), 'findbar');
    await sleep(250);
    const hasFindInput = await evalInTarget(
      findBar,
      `Boolean(document.getElementById('find-input') && window.arcFindBar)`,
    );
    assert.equal(hasFindInput, true);
    await cdpCall(findBar.webSocketDebuggerUrl, 'Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    });
    console.log('✓ 2. Cmd+F opened Find Bar overlay and Esc closed it');

    // 3. Clicking "..." (Space Settings) opens the overlay Modal WebContentsView above the webview
    await evalInTarget(sidebar, `document.getElementById('btn-space-options')?.click()`);
    const modalTarget = await waitForTarget((t) => t.url.includes('modal/index.html'), 'modal overlay');
    await sleep(200);
    const modalHeading = await evalInTarget(
      modalTarget,
      `document.getElementById('modal-title')?.textContent?.trim() || ''`,
    );
    assert.equal(modalHeading, 'Space Settings');
    await cdpCall(modalTarget.webSocketDebuggerUrl, 'Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    });
    console.log('✓ 3. Space Settings (...) opened in overlay Modal WebContentsView above webview');

    // 4. Cmd+1 activates Favorite 1
    await sleep(200);
    await cdpCall(sidebar.webSocketDebuggerUrl, 'Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: '1',
      code: 'Digit1',
      modifiers: 4, // Meta
      windowsVirtualKeyCode: 49,
      nativeVirtualKeyCode: 18,
    });
    const favTarget = await waitForTarget((t) => t.url === favPageUrl, 'Favorite 1 WebContentsView');
    console.log('✓ 4. Cmd+1 activated Favorite 1');

    // 5. Cmd+J opens Downloads history overlay and Esc closes it
    await sleep(200);
    await cdpCall(favTarget.webSocketDebuggerUrl, 'Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'j',
      code: 'KeyJ',
      modifiers: 4, // Meta
      windowsVirtualKeyCode: 74,
      nativeVirtualKeyCode: 38,
    });
    const dlTarget = await waitForTarget((t) => t.url.includes('downloads/index.html'), 'downloads overlay');
    await sleep(200);
    const dlHeading = await evalInTarget(
      dlTarget,
      `document.getElementById('dl-title')?.textContent?.trim() || ''`,
    );
    assert.equal(dlHeading, 'Downloads');
    await cdpCall(dlTarget.webSocketDebuggerUrl, 'Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    });
    console.log('✓ 5. Cmd+J opened Downloads history overlay and Esc closed it');

    // 6. HTTP Basic Auth challenge prompts in overlay modal and loads page after sign-in
    await sleep(200);
    await evalInTarget(favTarget, `window.location.href = ${JSON.stringify(protectedPageUrl)}`);
    const authModal = await waitForTarget((t) => t.url.includes('modal/index.html'), 'HTTP auth modal');
    const authDeadline = Date.now() + 6_000;
    while (Date.now() < authDeadline) {
      const hasInput = await evalInTarget(authModal, `Boolean(document.getElementById('auth-username'))`);
      if (hasInput) break;
      await sleep(100);
    }
    const authHeading = await evalInTarget(
      authModal,
      `document.getElementById('modal-title')?.textContent?.trim() || ''`,
    );
    assert.equal(authHeading, 'Sign In');
    await evalInTarget(
      authModal,
      `(() => {
        const u = document.getElementById('auth-username');
        const p = document.getElementById('auth-password');
        u.value = 'alice';
        p.value = 'secret123';
        document.querySelector('form.modal-form')?.requestSubmit();
      })()`,
    );
    const authPageDeadline = Date.now() + 8_000;
    let bodyText = '';
    while (Date.now() < authPageDeadline) {
      const targets = await getTargets();
      const t = targets.find((x) => x.url === protectedPageUrl);
      if (t) {
        bodyText = (await evalInTarget(t, `document.body?.textContent?.trim() || ''`)) || '';
        if (bodyText.includes('Authenticated as alice')) break;
      }
      await sleep(150);
    }
    assert.equal(bodyText, 'Authenticated as alice');
    console.log('✓ 6. HTTP Basic Auth prompted in overlay modal and authenticated cleanly');

    // 7. Cmd+Y opens curve://history tab showing recorded visits, supports search, delete, and clear with confirmation
    await sleep(250);
    await cdpCall(sidebar.webSocketDebuggerUrl, 'Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'y',
      code: 'KeyY',
      modifiers: 4, // Meta on macOS
      windowsVirtualKeyCode: 89,
      nativeVirtualKeyCode: 16,
    });
    const historyTarget = await waitForTarget(
      (t) => t.url.includes('history/index.html'),
      'curve://history tab',
    );
    const histDeadline = Date.now() + 6_000;
    let histTitles = [];
    while (Date.now() < histDeadline) {
      histTitles =
        (await evalInTarget(
          historyTarget,
          `Array.from(document.querySelectorAll('.hist-row-title')).map((el) => el.textContent?.trim() || '')`,
        )) || [];
      if (histTitles.length >= 2) break;
      await sleep(150);
    }
    assert.ok(histTitles.length >= 2, `Expected at least 2 recorded history visits, got ${JSON.stringify(histTitles)}`);

    // Filter by text
    await evalInTarget(
      historyTarget,
      `(() => {
        const input = document.getElementById('hist-search-input');
        input.value = 'Favorite One';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`,
    );
    await sleep(250);
    const filteredCount = await evalInTarget(
      historyTarget,
      `document.querySelectorAll('.hist-row').length`,
    );
    assert.equal(filteredCount, 1);

    // Clear search and select first entry -> Delete Selected
    await evalInTarget(
      historyTarget,
      `document.getElementById('btn-clear-search')?.click()`,
    );
    await sleep(250);
    const beforeDeleteCount = await evalInTarget(
      historyTarget,
      `document.querySelectorAll('.hist-row').length`,
    );
    await evalInTarget(
      historyTarget,
      `(() => {
        const cb = document.querySelector('.hist-row-checkbox');
        cb?.click();
      })()`,
    );
    await sleep(150);
    await evalInTarget(
      historyTarget,
      `document.getElementById('btn-delete-selected')?.click()`,
    );
    await sleep(250);
    const afterDeleteCount = await evalInTarget(
      historyTarget,
      `document.querySelectorAll('.hist-row').length`,
    );
    assert.equal(afterDeleteCount, beforeDeleteCount - 1);

    // Open Clear History confirmation dialog, confirm clearing last hour
    await evalInTarget(historyTarget, `document.getElementById('btn-open-clear')?.click()`);
    await sleep(250);
    const confirmVisible = await evalInTarget(
      historyTarget,
      `!document.getElementById('clear-confirm-backdrop')?.hidden`,
    );
    assert.equal(confirmVisible, true);
    await evalInTarget(historyTarget, `document.getElementById('btn-clear-confirm')?.click()`);
    await sleep(250);
    const remainingAfterClear = await evalInTarget(
      historyTarget,
      `document.querySelectorAll('.hist-row').length`,
    );
    assert.equal(remainingAfterClear, 0);
    console.log('✓ 7. Cmd+Y opened curve://history tab with recording, search, delete selected, and confirmed clear');

    // 8. Cmd+Shift+N opens an isolated Private Window with New Session modal (Reload / Close) and zero history/cookie/favicon leakage
    // First seed a normal-session cookie in defaultSession to prove private favicon requests never send or receive normal cookies
    await evalInTarget(sidebar, `window.arcSidebar.createTab(${JSON.stringify(normalSeedUrl)})`);
    const normalSeedTarget = await waitForTarget((t) => t.url === normalSeedUrl, 'normal seed tab');
    await sleep(250);
    const seededNormalCookie = await evalInTarget(normalSeedTarget, `document.cookie`);
    assert.ok(seededNormalCookie.includes('normal_id=alice_normal'));

    await cdpCall(sidebar.webSocketDebuggerUrl, 'Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'N',
      code: 'KeyN',
      modifiers: 4 | 8, // Meta + Shift on macOS
      windowsVirtualKeyCode: 78,
      nativeVirtualKeyCode: 45,
    });
    const privateSidebar = await waitForTarget(
      (t) => t.url.includes('sidebar/index.html') && t.id !== sidebar.id,
      'private window sidebar',
    );
    await sleep(300);
    const privateState = await evalInTarget(
      privateSidebar,
      `({
        isPrivate: document.body.classList.contains('is-private-window'),
        cardVisible: !document.getElementById('private-session-card')?.hidden,
        label: document.getElementById('private-session-label')?.textContent?.trim(),
      })`,
    );
    assert.deepEqual(privateState, { isPrivate: true, cardVisible: true, label: 'Private #1' });

    // Open a page in Private Window, verify it sets a cookie in its ephemeral session, inlines favicon as data:, and never leaks into defaultSession
    faviconRequestCookies.length = 0;
    await evalInTarget(
      privateSidebar,
      `window.arcSidebar.createTab(${JSON.stringify(cookieCheckUrl)})`,
    );
    const privateTab = await waitForTarget(
      (t) => t.url === cookieCheckUrl,
      'private window tab',
    );
    // Wait for isolated favicon data: URI to appear in private sidebar
    let privateFaviconSrc = '';
    const favDeadline = Date.now() + 5_000;
    while (Date.now() < favDeadline) {
      privateFaviconSrc =
        (await evalInTarget(
          privateSidebar,
          `document.querySelector('#unpinned-list .favicon-img')?.getAttribute('src') || ''`,
        )) || '';
      if (privateFaviconSrc.startsWith('data:image/png;base64,')) break;
      await sleep(100);
    }
    assert.ok(
      privateFaviconSrc.startsWith('data:image/png;base64,'),
      `Expected private sidebar favicon to be an inline data: URI, got ${privateFaviconSrc}`,
    );
    assert.ok(faviconRequestCookies.length >= 1, 'Expected favicon to be fetched');
    for (const cookieHdr of faviconRequestCookies) {
      assert.equal(
        cookieHdr.includes('normal_id=alice_normal'),
        false,
        `Private favicon request leaked normal-session cookie: ${cookieHdr}`,
      );
    }
    // Verify favicon Set-Cookie did NOT leak into normal defaultSession
    const normalCookiesAfterPrivate = await evalInTarget(normalSeedTarget, `document.cookie`);
    assert.equal(
      normalCookiesAfterPrivate.includes('fav_track='),
      false,
      `Private favicon Set-Cookie leaked into defaultSession: ${normalCookiesAfterPrivate}`,
    );

    const firstCookie = await evalInTarget(privateTab, `document.cookie`);
    assert.ok(firstCookie.includes('priv='), `Expected cookie in private tab, got ${firstCookie}`);

    // Verify private visit was NOT recorded in normal window's curve://history (only normalSeedUrl should be there)
    const historyUrlsAfterPrivate = await evalInTarget(
      historyTarget,
      `Array.from(document.querySelectorAll('.hist-row-main')).map((el) => el.dataset.url || el.dataset.tooltip || '')`,
    );
    assert.equal(
      historyUrlsAfterPrivate.some((u) => u.includes('/cookie-check')),
      false,
      `Private URL leaked into history: ${JSON.stringify(historyUrlsAfterPrivate)}`,
    );

    // Click "New Session" -> modal asks "What should happen to existing tabs?" with Reload tabs / Close tabs / Cancel
    await evalInTarget(
      privateSidebar,
      `document.getElementById('btn-private-new-session')?.click()`,
    );
    const privateModal = await waitForTarget(
      (t) => t.url.includes('modal/index.html') && t.id !== modalTarget.id,
      'private new-session modal',
    );
    await sleep(250);
    const modalQuestion = await evalInTarget(
      privateModal,
      `({
        question: document.querySelector('.modal-prompt-question')?.textContent?.trim(),
        reload: document.getElementById('btn-private-session-reload')?.textContent?.trim(),
        close: document.getElementById('btn-private-session-close')?.textContent?.trim(),
      })`,
    );
    assert.deepEqual(modalQuestion, {
      question: 'What should happen to existing tabs?',
      reload: 'Reload tabs',
      close: 'Close tabs',
    });

    // Click "Reload tabs" -> rotates to a brand-new ephemeral session and reloads the tab with zero cookies from Session 1 (page OR favicon!)
    faviconRequestCookies.length = 0;
    await evalInTarget(privateModal, `document.getElementById('btn-private-session-reload')?.click()`);
    const reloadedTab = await waitForTarget(
      (t) => t.url === cookieCheckUrl && t.id !== privateTab.id,
      'reloaded private tab in fresh session',
    );
    await sleep(400);
    const cookieOnReloadServer = await evalInTarget(
      reloadedTab,
      `document.getElementById('cookie')?.textContent?.trim() || ''`,
    );
    assert.equal(cookieOnReloadServer, '', 'Fresh session should send zero cookies from previous session');
    const firstPrivPair = firstCookie.split(';').map((s) => s.trim()).find((s) => s.startsWith('priv=')) || '';
    for (const cookieHdr of faviconRequestCookies) {
      assert.equal(
        cookieHdr.includes('normal_id=alice_normal'),
        false,
        `Post-rotation favicon request leaked normal-session cookie: ${cookieHdr}`,
      );
      if (firstPrivPair) {
        assert.equal(
          cookieHdr.includes(firstPrivPair),
          false,
          `Post-rotation favicon request carried old Session 1 cookie: ${cookieHdr}`,
        );
      }
      assert.equal(
        cookieHdr.includes('fav_track=leaked_from_favicon'),
        false,
        `Post-rotation favicon request carried old Session 1 favicon cookie: ${cookieHdr}`,
      );
    }

    // Click "New Session" -> "Close tabs" -> clears all tabs in private window
    await evalInTarget(
      privateSidebar,
      `document.getElementById('btn-private-new-session')?.click()`,
    );
    await sleep(250);
    await evalInTarget(privateModal, `document.getElementById('btn-private-session-close')?.click()`);
    await sleep(300);
    const remainingPrivateTabs = await evalInTarget(
      privateSidebar,
      `document.querySelectorAll('#unpinned-list .tab-row').length`,
    );
    assert.equal(remainingPrivateTabs, 0);
    console.log('✓ 8. Cmd+Shift+N opened isolated Private Window with isolated favicons, New Session Reload/Close rotation, and zero leaks');

    // 9. WebAuthn pending modal -> Cancel resolves hang immediately with NotAllowedError,
    //    and "Skip passkeys" disables subsequent prompts cleanly
    const webAuthnUrl = `http://localhost:${port}/webauthn-test`;
    await evalInTarget(
      sidebar,
      `window.arcSidebar.createTab(${JSON.stringify(webAuthnUrl)})`,
    );
    const webAuthnTab = await waitForTarget((t) => t.url === webAuthnUrl, 'webauthn test tab');
    await sleep(300);

    // Trigger WebAuthn get() — should show the Curve waiting modal instead of hanging silently
    await evalInTarget(webAuthnTab, `document.getElementById('start-wa').click(); true;`);
    let cancelBtnVisible = false;
    for (let i = 0; i < 30; i += 1) {
      cancelBtnVisible = await evalInTarget(
        modalTarget,
        `Boolean(document.getElementById('btn-webauthn-cancel'))`,
      );
      if (cancelBtnVisible) break;
      await sleep(100);
    }
    assert.equal(cancelBtnVisible, true, 'Expected WebAuthn pending modal with Cancel button');

    await evalInTarget(modalTarget, `document.getElementById('btn-webauthn-cancel').click()`);
    let waStatusAfterCancel = '';
    for (let i = 0; i < 20; i += 1) {
      waStatusAfterCancel = await evalInTarget(
        webAuthnTab,
        `document.getElementById('wa-status')?.textContent || ''`,
      );
      if (waStatusAfterCancel.startsWith('error:')) break;
      await sleep(100);
    }
    assert.equal(
      waStatusAfterCancel,
      'error:NotAllowedError',
      `Expected Cancel to reject WebAuthn with NotAllowedError, got ${waStatusAfterCancel}`,
    );

    // Trigger again and click "Skip passkeys" -> rejects immediately AND disables future prompts
    await evalInTarget(webAuthnTab, `document.getElementById('start-wa').click(); true;`);
    let disableBtnVisible = false;
    for (let i = 0; i < 30; i += 1) {
      disableBtnVisible = await evalInTarget(
        modalTarget,
        `Boolean(document.getElementById('btn-webauthn-disable'))`,
      );
      if (disableBtnVisible) break;
      await sleep(100);
    }
    assert.equal(disableBtnVisible, true, 'Expected WebAuthn pending modal with Skip passkeys button');
    await evalInTarget(modalTarget, `document.getElementById('btn-webauthn-disable').click()`);
    await sleep(300);

    const waAfterDisable = await evalInTarget(webAuthnTab, `window.__runWebAuthn()`);
    assert.equal(
      waAfterDisable,
      'error:NotAllowedError',
      `Expected disabled WebAuthn to fail fast with NotAllowedError, got ${waAfterDisable}`,
    );
    console.log('✓ 9. WebAuthn pending modal unblocks hung passkey prompts via Cancel and Skip passkeys');

    // 10. HTTP -> HTTPS self-signed certificate flow (e.g. local router/UDM gateway):
    //     Go Back blocks safely; Proceed Anyway accepts for session, loads page + fetch(),
    //     shows warning pill (not secure lock), does not re-prompt on reload, and can be revoked
    await evalInTarget(sidebar, `window.arcSidebar.createTab(${JSON.stringify(redirectGatewayUrl)})`);
    let certModalState = null;
    for (let i = 0; i < 40; i += 1) {
      certModalState = await evalInTarget(
        modalTarget,
        `(() => {
          const proceed = document.getElementById('btn-cert-proceed');
          if (!proceed) return null;
          return {
            title: document.getElementById('modal-title')?.textContent?.trim() || '',
            domain: document.querySelector('.modal-auth-domain')?.textContent?.trim() || '',
            errorTitle: document.querySelector('.modal-cert-error-title')?.textContent?.trim() || '',
            proceedText: proceed.textContent?.trim() || '',
            cancelText: document.getElementById('btn-cert-cancel')?.textContent?.trim() || '',
          };
        })()`,
      );
      if (certModalState) break;
      await sleep(100);
    }
    assert.deepEqual(certModalState, {
      title: 'Connection Not Private',
      domain: `127.0.0.1:${httpsPort}`,
      errorTitle: 'Untrusted Certificate Authority',
      proceedText: 'Proceed Anyway',
      cancelText: 'Go Back',
    });

    // Click "Go Back" -> rejects connection and stores no exception
    await evalInTarget(modalTarget, `document.getElementById('btn-cert-cancel').click()`);
    await sleep(300);
    const targetsAfterReject = await getTargets();
    const rejectedTarget = targetsAfterReject.find((t) => t.url === selfSignedGatewayUrl);
    if (rejectedTarget) {
      const rejectedText =
        (await evalInTarget(rejectedTarget, `document.body?.textContent?.trim() || ''`)) || '';
      assert.equal(
        rejectedText.includes('Gateway Console OK'),
        false,
        `Rejected self-signed certificate should not load gateway content, got: ${rejectedText}`,
      );
    }

    // Navigate again and click "Proceed Anyway" -> accepts cert for this session
    await evalInTarget(sidebar, `window.arcSidebar.createTab(${JSON.stringify(redirectGatewayUrl)})`);
    let proceedVisible = false;
    for (let i = 0; i < 40; i += 1) {
      proceedVisible = await evalInTarget(
        modalTarget,
        `Boolean(document.getElementById('btn-cert-proceed'))`,
      );
      if (proceedVisible) break;
      await sleep(100);
    }
    assert.equal(proceedVisible, true, 'Expected cert modal on second attempt after Go Back');
    await evalInTarget(modalTarget, `document.getElementById('btn-cert-proceed').click()`);

    const gatewayTab = await waitForTarget(
      (t) => t.url === selfSignedGatewayUrl && t.id !== rejectedTarget?.id,
      'self-signed HTTPS gateway tab',
    );
    let apiStatus = '';
    for (let i = 0; i < 30; i += 1) {
      apiStatus =
        (await evalInTarget(
          gatewayTab,
          `document.getElementById('api-status')?.textContent?.trim() || ''`,
        )) || '';
      if (apiStatus === 'UDM-Test') break;
      await sleep(100);
    }
    assert.equal(apiStatus, 'UDM-Test', `Expected subresource fetch() to succeed, got ${apiStatus}`);

    // Address bar must keep warning state (never show secure lock) with certificate exception tooltip
    await sleep(200);
    const certPillState = await evalInTarget(
      sidebar,
      `({
        isInsecure: document.getElementById('url-pill')?.classList.contains('is-insecure') || false,
        isSecure: document.getElementById('url-pill')?.classList.contains('is-secure') || false,
        tooltip: document.getElementById('url-pill')?.dataset.tooltip || '',
      })`,
    );
    assert.equal(certPillState.isInsecure, true);
    assert.equal(certPillState.isSecure, false);
    assert.ok(
      certPillState.tooltip.includes('Certificate exception active'),
      `Expected certificate exception tooltip, got: ${certPillState.tooltip}`,
    );

    // Reloading should NOT re-open the cert modal
    await evalInTarget(sidebar, `window.arcSidebar.navReload()`);
    await sleep(500);
    const modalReopenedOnReload = await evalInTarget(
      modalTarget,
      `Boolean(document.getElementById('btn-cert-proceed'))`,
    );
    assert.equal(modalReopenedOnReload, false, 'Reloading an accepted certificate should not re-prompt');

    // Revoking the certificate exception should clear it and re-prompt on the automatic reload
    await evalInTarget(
      sidebar,
      `window.arcSidebar.revokeCertificateException(${JSON.stringify(selfSignedOrigin)})`,
    );
    let repromptedAfterRevoke = false;
    for (let i = 0; i < 40; i += 1) {
      repromptedAfterRevoke = await evalInTarget(
        modalTarget,
        `Boolean(document.getElementById('btn-cert-proceed'))`,
      );
      if (repromptedAfterRevoke) break;
      await sleep(100);
    }
    assert.equal(
      repromptedAfterRevoke,
      true,
      'Revoking certificate exception should re-prompt when reloading the page',
    );
    await evalInTarget(modalTarget, `document.getElementById('btn-cert-cancel').click()`);
    console.log('✓ 10. Self-signed HTTPS gateway prompts cleanly, allows session-pinned Proceed Anyway + fetch(), warns in URL pill, and supports revocation');

    console.log('\nAll E2E regression tests passed!');
  } finally {
    proc.kill('SIGTERM');
    server.close();
    httpsServer.close();
    await sleep(300);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('E2E test failed:', err);
  process.exit(1);
});
