# Curve

**A minimal Chromium browser with Spaces, vertical tabs, folders, and `⌘T` — built for Arc refugees.**

Got locked out of Arc today and don't want an "AI browser" that can pull the plug on your tabs tomorrow? **Curve** keeps the parts of Arc that actually made it great, drops everything else, runs on standard Chromium (via Electron 35), and pulls your Spaces, folders, tabs, and even your cookies straight out of Arc's local disk files — even if Arc won't open anymore.

No accounts. No cloud sync lock-in. No AI sidebars. Just your tabs on your machine.

<p align="center">
  <img src="docs/screenshot-workspace.png" alt="Curve browser with Spaces, vertical tabs, folders, and minimal chrome" width="100%" />
</p>

<p align="center">
  <img src="docs/screenshot-command-bar.png" alt="Curve floating Cmd+T Command Bar over an active webpage" width="100%" />
</p>

---

## Quick Start (macOS — ~30 seconds)

### 1. Download & Open (Spaces, Folders & Tabs auto-import)

1. Download **`Curve-0.1.0-mac-arm64.dmg`** (or `.zip`) from the [**Latest Release**](https://github.com/rwrrll/curve/releases/latest).
2. Drag **Curve** into `/Applications` and launch it.
3. On first launch, Curve automatically reads `~/Library/Application Support/Arc/StorableSidebar.json` (read-only — never touches Arc's files) and imports all of your **Spaces** (with theme colors), **Favorites**, **Folders**, **Pinned tabs**, and **Unpinned tabs**.

> **macOS Gatekeeper note:** The release binary is Developer ID–signed (`Groove Logic Limited`), not yet Apple-notarized. If macOS blocks first launch, either right-click **Curve.app → Open**, or run:
> ```bash
> xattr -dr com.apple.quarantine "/Applications/Curve.app"
> ```

### 2. Optional: Bring Over Your Arc Cookies & Logins Too

Want to stay logged into GitHub, Gmail, Slack, etc. without re-signing into everything? Quit Curve, then run the session migrator from this repo (requires Node 22+):

```bash
git clone https://github.com/rwrrll/curve.git && cd curve
npm install
npm run migrate-arc-session
```

What this does (safely):
- Backs up your existing `~/Library/Application Support/curve/` storage first.
- Prompts macOS Keychain **once** to read `"Arc Safe Storage"`, decrypts your Arc cookies locally, and writes them into Curve's Chromium `Cookies` database.
- Copies `Local Storage`, `IndexedDB`, `Session Storage`, and `WebStorage` (excluding stale `LOCK` files).
- Never modifies anything in `~/Library/Application Support/Arc/`.

---

## Build & Run From Source (macOS & Linux)

```bash
git clone https://github.com/rwrrll/curve.git && cd curve
npm install
npm start
```

| Command | What it does |
| --- | --- |
| `npm start` | Build and launch Curve |
| `npm run migrate-arc` | Re-import Spaces, Favorites, Folders & Tabs from Arc (`--dry-run`, `--source`, `--dest`) |
| `npm run migrate-arc-session` | Decrypt & copy Arc cookies + Local Storage / IndexedDB / Session Storage / WebStorage (macOS) |
| `npm run install:mac` | Package `Curve.app` with custom icon and install to `/Applications` (Spotlight & Dock ready) |
| `npm run package:mac` | Package `release/Curve.app` (pass `--sign "<Identity>" --release` for signed `.dmg` + `.zip`) |
| `npm test` | Run unit test suite (`node --test`) |
| `npm run typecheck` | Strict TypeScript check (`tsc --noEmit`) |

**Linux:** Everything runs natively on Linux (`npm install && npm start`), storing workspace state at `~/.config/curve/workspace.json`. To move your migrated macOS Spaces over to Linux, copy `~/Library/Application Support/curve/workspace.json` to `~/.config/curve/workspace.json`.

---

## What's Included

- **Spaces** — color-tinted workspaces with one-click & keyboard switching (`⌃1`–`⌃9`, `⌘⌥←/→`)
- **Vertical Sidebar** — Favorites grid, Pinned tabs, nested collapsible **Folders**, Unpinned ("Today") tabs, drag-and-drop reordering, inline rename, resizable width, collapsible to minimal 8px chrome on all 4 sides (`⌘S`)
- **Floating `⌘T` / `⌘L` Command Bar** — transparent overlay above live webpages with instant fuzzy search across all tabs & spaces, smart URL detection (handles `localhost`, Tailscale/LAN IPs, and `host:port`), and Google search fallback
- **Lazy Tab Loading** — migrates hundreds of tabs without melting your RAM; tabs spin up Chromium `WebContentsView`s on demand with LRU sleeping (24 live views max)
- **Arc Pinned-Tab Semantics** — closing a pinned tab (`⌘W`) unloads/resets it instead of deleting your pin; `⌘⇧W` or right-click removes it
- **Tiny Codebase** — vanilla TypeScript + CSS + `esbuild` + Electron 35 (zero frontend framework bloat)

## Shortcuts

| Action | macOS | Linux |
| --- | --- | --- |
| Command Bar (New Tab / Switch) | `⌘T` | `Ctrl+T` |
| Edit Current URL | `⌘L` | `Ctrl+L` |
| Toggle Sidebar | `⌘S` | `Ctrl+S` |
| Close Unpinned / Unload Pinned Tab | `⌘W` | `Ctrl+W` |
| Remove Pinned Tab | `⌘⇧W` | `Ctrl+Shift+W` |
| Copy Current URL | `⌘⇧C` | `Ctrl+Shift+C` |
| Switch Space 1–9 | `⌃1`–`⌃9` | `Ctrl+1`–`Ctrl+9` |
| Previous / Next Space | `⌘⌥←` / `⌘⌥→` | `Ctrl+Alt+←` / `Ctrl+Alt+→` |
| Back / Forward / Reload | `⌘[` / `⌘]` / `⌘R` | `Ctrl+[` / `Ctrl+]` / `Ctrl+R` |
| Tab DevTools | `⌘⌥I` | `Ctrl+Alt+I` |

---

## For Coding Agents

If a human just handed you this repo to get them off Arc fast:
1. Workspace schema & state live in `src/shared/types.ts` and `src/shared/workspace-ops.ts`.
2. Arc sidebar JSON importer (`StorableSidebar.json` → `workspace.json`): `src/shared/arc-importer.ts` and `scripts/migrate-arc.ts`.
3. Arc macOS Keychain cookie + storage migrator: `scripts/migrate-arc-session.ts`.
4. Override storage directory for isolated testing with `CURVE_DATA_DIR=/tmp/test-dir CURVE_ALLOW_MULTI=1`.
5. Run `npm run typecheck && npm test` to verify changes.

## License

MIT — fork it, tweak it, make it yours. Nobody can take your tabs away again.
