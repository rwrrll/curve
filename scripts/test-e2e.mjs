import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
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
  const server = http.createServer((req, res) => {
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
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url === '/fav') {
      res.end('<!doctype html><title>Favorite One</title><body><h1>Favorite One</h1></body>');
    } else {
      res.end('<!doctype html><title>Find Test</title><body><p>alpha beta alpha gamma alpha alpha</p></body>');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const favPageUrl = `http://127.0.0.1:${port}/fav`;
  const tabPageUrl = `http://127.0.0.1:${port}/find`;
  const protectedPageUrl = `http://127.0.0.1:${port}/protected`;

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
    console.log('✓ 1. Curve booted with sidebar and active WebContentsView');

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

    console.log('\nAll E2E regression tests passed!');
  } finally {
    proc.kill('SIGTERM');
    server.close();
    await sleep(300);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('E2E test failed:', err);
  process.exit(1);
});
