<p align="center">
  <img src="assets/icon-1024.png" alt="Curve" width="96" height="96" />
</p>

<h1 align="center">Curve</h1>

<p align="center">
  <strong>A minimal Chromium browser with Spaces, vertical tabs, folders, and <code>⌘T</code> — built for Arc refugees.</strong>
</p>

Got locked out of Arc today and don't want an "AI browser" that can pull the plug on your tabs tomorrow? **Curve** keeps the parts of Arc that actually made it great, drops everything else, runs on standard Chromium (via Electron), and pulls your Spaces, folders, tabs, and even your cookies straight out of Arc's local disk files — even if Arc won't open anymore.

No accounts. No cloud sync lock-in. No AI sidebars. Just your tabs on your machine.

<p align="center">
  <a href="https://curvebrowser.com/#playground"><strong>Try the interactive 8-step demo at curvebrowser.com</strong></a> · <a href="https://curvebrowser.com/curve-demo.mp4"><strong>Watch the 34s walkthrough video</strong></a>
</p>

<p align="center">
  <img src="docs/screenshot-workspace.png" alt="Curve browser with Spaces, vertical tabs, folders, and minimal chrome" width="100%" />
</p>

<p align="center">
  <img src="docs/screenshot-command-bar.png" alt="Curve floating Cmd+T Command Bar over an active webpage" width="100%" />
</p>

---

## Install

### macOS

1. Download the `.dmg` (or `.zip`) from the [**Latest Release**](https://github.com/rwrrll/curve/releases/latest).
2. Drag **Curve** into `/Applications` and open it.
3. On first launch, Curve detects your local Arc files and offers to migrate:
   - **Migrate Everything** — imports **Spaces** (with theme colors), **Favorites**, **Folders**, and **Tabs**, plus decrypts **Arc Cookies** (one Keychain prompt for `"Arc Safe Storage"`) and copies `Local Storage`, `IndexedDB`, `Session Storage`, and `WebStorage` so you stay logged in.
   - **Spaces & Tabs Only** — imports Spaces, Folders, Favorites, and Tabs without touching Keychain or cookies.
   - **Not Now** / **Don't Ask Again** — start clean (re-run anytime via `⌘T` → `Migrate from Arc` or **File → Import from Arc…**).

Curve never modifies `~/Library/Application Support/Arc/` and backs up existing Curve storage before copying.

### Linux & Omarchy

```bash
curl -fsSL https://raw.githubusercontent.com/rwrrll/curve/main/scripts/install-linux.sh | bash
```

- **Omarchy / Arch:** installs a pacman-managed package (`/opt/curve`, `/usr/bin/curve`, desktop entry, icons — appears in `Super+Space` and uninstalls with `pacman -R curve-bin`).
- **Other Linux distros (or `--user` for no `sudo`):** downloads and verifies the release tarball and installs to `~/.local/{opt,bin,share}`.
- **Default browser:** pass `--set-default` to the installer, use **Alt → File → Make Default Browser…**, or run:
  ```bash
  env -u BROWSER XDG_CURRENT_DESKTOP= xdg-settings set default-web-browser curve.desktop
  ```
- **Extra Chromium flags:** add one flag per line to `~/.config/curve-flags.conf` (Wayland and Omarchy `gnome-libsecret` keyring integration are automatic).
- **Moving Spaces from macOS:** copy `~/Library/Application Support/curve/workspace.json` to `~/.config/curve/workspace.json`.

---

## What's Included

- **Spaces** — color-tinted workspaces with one-click & keyboard switching (`⌃1`–`⌃9`, `⌘⌥←/→`)
- **Vertical Sidebar** — Favorites grid, Pinned tabs, nested collapsible **Folders**, Unpinned ("Today") tabs, drag-and-drop reordering, inline rename, resizable width, collapsible to minimal 8px chrome on all 4 sides (`⌘S`)
- **Floating `⌘T` / `⌘L` Command Bar** — transparent overlay above live webpages with instant fuzzy search across all tabs & spaces, smart URL detection (`localhost`, Tailscale/LAN IPs, `host:port`), and Google search fallback
- **Lazy Tab Loading** — migrates hundreds of tabs without melting your RAM; tabs spin up Chromium `WebContentsView`s on demand with LRU sleeping (24 live views max)
- **Arc Pinned-Tab Semantics** — closing a pinned tab (`⌘W`) unloads/resets it instead of deleting your pin; `⌘⇧W` or right-click removes it
- **Tiny Codebase** — vanilla TypeScript + CSS + `esbuild` + Electron (zero frontend framework bloat)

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

## Build & Develop From Source

```bash
git clone https://github.com/rwrrll/curve.git && cd curve
npm install
npm start
```

| Command | What it does |
| --- | --- |
| `npm start` | Build and launch Curve |
| `npm test` | Run unit test suite (`node --test`) |
| `npm run typecheck` | Strict TypeScript check (`tsc --noEmit`) |
| `npm run install:mac` | Package `Curve.app` and install to `/Applications` |
| `npm run package:mac` | Package `release/Curve.app` (`--sign "<Identity>" --release` for `.dmg` + `.zip`) |
| `npm run install:arch` | Build and install native Arch/Omarchy package via `pkgbuild/PKGBUILD` (`makepkg -fsi`) |
| `npm run install:linux` | Package and install to `~/.local/{opt,bin,share}` (no `sudo`) |
| `npm run package:linux` | Package `release/curve-linux-<arch>/` (`--release` for `.tar.gz` + `.sha256`) |
| `npm run migrate-arc` | CLI import of Arc Spaces, Favorites, Folders & Tabs (`--dry-run`, `--source`, `--dest`) |
| `npm run migrate-arc-session` | CLI decrypt & copy of Arc cookies and site storage (macOS) |

---

## For Coding Agents

- **Non-interactive Linux install:** `curl -fsSL https://raw.githubusercontent.com/rwrrll/curve/main/scripts/install-linux.sh | bash -s -- --user --set-default` (no `sudo` or TTY; use `--arch --yes` with passwordless `sudo` on Arch/Omarchy).
- **State & workspace model:** `src/shared/types.ts`, `src/shared/workspace-ops.ts`, `src/main/store.ts`.
- **Arc migration:** `src/shared/arc-importer.ts` (`StorableSidebar.json` → `workspace.json`), `scripts/migrate-arc.ts`, `scripts/migrate-arc-session.ts`.
- **Packaging:** `scripts/package-mac.mjs`, `scripts/package-linux.mjs`, `pkgbuild/PKGBUILD`, `.github/workflows/release-linux.yml`.
- **Isolated testing:** `CURVE_DATA_DIR=/tmp/test-dir CURVE_ALLOW_MULTI=1`.
- **Verify changes:** `npm run typecheck && npm test`.

## License

MIT — fork it, tweak it, make it yours. Nobody can take your tabs away again.
