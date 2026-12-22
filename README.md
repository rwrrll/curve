<p align="center">
  <img src="assets/icon-1024.png" alt="Curve" width="96" height="96" />
</p>

<h1 align="center">Curve</h1>

<p align="center">
  <strong>A minimal Chromium browser with Spaces, vertical tabs, folders, and <code>⌘T</code> — built for Arc refugees.</strong>
</p>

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

1. Download **`Curve-0.1.2-mac-arm64.dmg`** (or `.zip`) from the [**Latest Release**](https://github.com/rwrrll/curve/releases/latest).
2. Drag **Curve** into `/Applications` and open it.
3. On first launch, Curve automatically detects your Arc files and pops up a migration prompt with four choices:
   - **Migrate Everything** — imports all **Spaces** (with theme colors), **Favorites**, **Folders**, **Tabs**, plus decrypts your **Arc Cookies** (one macOS Keychain prompt for `"Arc Safe Storage"`) and copies `Local Storage`, `IndexedDB`, `Session Storage`, and `WebStorage` on a 1-second restart so you stay logged in everywhere.
   - **Spaces & Tabs Only** — skips cookies/Keychain and brings over just your Spaces, Folders, Favorites, and Tabs.
   - **Not Now** / **Don't Ask Again** — start clean (you can always run migration later via `⌘T` → `Migrate from Arc` or **File → Import from Arc…**).

Curve **never** modifies anything inside `~/Library/Application Support/Arc/` and backs up existing Curve storage before copying.

*(Prefer a standalone CLI migrator? `npm run migrate-arc` and `npm run migrate-arc-session` are still included in `scripts/`.)*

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
| `npm run install:linux` | Package & install Curve to `~/.local/{opt,bin,share}` (desktop launcher + icons, no `sudo`) |
| `npm run install:arch` | Build and install a native Arch/Omarchy package via `pkgbuild/PKGBUILD` (`makepkg -fsi`) |
| `npm run package:linux` | Package `release/curve-linux-<arch>/` (pass `--release` for `.tar.gz` + `.sha256`, `--set-default` for default browser) |
| `npm test` | Run unit test suite (`node --test`) |
| `npm run typecheck` | Strict TypeScript check (`tsc --noEmit`) |

---

## Quick Start (Linux & Omarchy)

### One-line install (Omarchy, Arch, or any Linux distro)

```bash
curl -fsSL https://raw.githubusercontent.com/rwrrll/curve/main/scripts/install-linux.sh | bash
```

- On **Omarchy / Arch**, this automatically downloads the release `curve-bin.PKGBUILD` and installs a pacman-managed package (`/opt/curve`, `/usr/bin/curve`, desktop entry, icons — appears in `Super+Space` and uninstalls cleanly with `pacman -R curve-bin`).
- On **any other Linux distro** (or with `--user` for a zero-`sudo` / non-interactive install), it downloads and verifies the release tarball and installs to `~/.local/{opt,bin,share}`.
- Flags: `--user` (no `sudo`), `--arch`, `--set-default`, `-y`/`--yes` (non-interactive `makepkg --noconfirm`), `--version <ver>`.

### Build & install from source

```bash
git clone https://github.com/rwrrll/curve.git && cd curve
npm run install:arch   # Omarchy / Arch (pacman-managed via pkgbuild/PKGBUILD)
# or on any Linux distro (no sudo):
npm install && npm run install:linux
```

### Make Curve Your Default Browser on Linux / Omarchy

```bash
env -u BROWSER XDG_CURRENT_DESKTOP= xdg-settings set default-web-browser curve.desktop
```

(Or pass `--set-default` to `node scripts/package-linux.mjs --install --set-default`, or use **Alt → File → Make Default Browser…** inside Curve.) Unsetting `BROWSER` and `XDG_CURRENT_DESKTOP` ensures Omarchy's `Super+Shift+B` (`omarchy-launch-browser`) and `xdg-open` route directly to Curve.

- **Extra Chromium flags:** Add one flag per line to `~/.config/curve-flags.conf` (Wayland and Omarchy `gnome-libsecret` keyring flags are handled automatically).
- **Migrating Spaces from macOS:** Copy `~/Library/Application Support/curve/workspace.json` to `~/.config/curve/workspace.json`.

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
