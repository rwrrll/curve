#!/usr/bin/env bash
set -euo pipefail

REPO="rwrrll/curve"
MODE="auto"        # auto | arch | user
VERSION="latest"
SET_DEFAULT=false
ASSUME_YES=false

usage() {
  cat <<'EOF'
Install Curve browser on Linux (Omarchy / Arch / generic Linux).

Usage:
  install-linux.sh [options]

Options:
  --arch          Force Arch/Omarchy pacman install via makepkg (uses sudo)
  --user          Force user-local install to ~/.local/{opt,bin,share} (no sudo)
  --set-default   Set Curve as the default web browser after installing
  --version VER   Install a specific release version (e.g. 0.1.6); default: latest
  -y, --yes       Pass --noconfirm to makepkg (non-interactive)
  -h, --help      Show this help
EOF
}

while (($# > 0)); do
  case "$1" in
    --arch) MODE="arch" ;;
    --user) MODE="user" ;;
    --set-default) SET_DEFAULT=true ;;
    --version)
      shift
      VERSION="${1:?--version requires a value}"
      VERSION="${VERSION#v}"
      ;;
    -y|--yes) ASSUME_YES=true ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "error: this installer is for Linux." >&2
  exit 1
fi

case "$(uname -m)" in
  x86_64|amd64) ARCH="x64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *)
    echo "error: unsupported architecture: $(uname -m)" >&2
    exit 1
    ;;
esac

if ! command -v curl >/dev/null 2>&1; then
  echo "error: curl is required." >&2
  exit 1
fi

if [[ "$MODE" == "auto" ]]; then
  if command -v makepkg >/dev/null 2>&1 && [[ -r /etc/arch-release ]]; then
    MODE="arch"
  else
    MODE="user"
  fi
fi

if [[ "$VERSION" == "latest" ]]; then
  RELEASE_BASE="https://github.com/${REPO}/releases/latest/download"
else
  RELEASE_BASE="https://github.com/${REPO}/releases/download/v${VERSION}"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

install_arch() {
  echo "Installing Curve via Arch/Omarchy PKGBUILD (${VERSION}, ${ARCH})..."
  curl -fsSL "${RELEASE_BASE}/curve-bin.PKGBUILD" -o "${TMP_DIR}/PKGBUILD"

  local makepkg_args=(-fsi)
  if [[ "$ASSUME_YES" == "true" ]]; then
    makepkg_args+=(--noconfirm)
  fi

  (cd "$TMP_DIR" && makepkg "${makepkg_args[@]}")
}

resolve_version_for_tarball() {
  if [[ "$VERSION" != "latest" ]]; then
    echo "$VERSION"
    return
  fi
  local final_url
  final_url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${REPO}/releases/latest")"
  local tag="${final_url##*/}"
  tag="${tag#v}"
  if [[ -z "$tag" || "$tag" == "latest" ]]; then
    echo "error: could not resolve latest release version from ${final_url}" >&2
    exit 1
  fi
  echo "$tag"
}

require_sha256_tool() {
  if command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || command -v openssl >/dev/null 2>&1; then
    return 0
  fi
  echo "error: a SHA-256 verification tool (sha256sum, shasum, or openssl) is required to verify downloads." >&2
  exit 1
}

verify_sha256() {
  local dir="$1"
  local shafile="$2"
  local tarball="$3"

  local expected actual
  expected="$(awk -v target="$tarball" '{
    file = $2
    sub(/^\*/, "", file)
    if (file == target) { print tolower($1); exit }
  }' "${dir}/${shafile}")"
  if [[ ! "$expected" =~ ^[0-9a-f]{64}$ ]]; then
    echo "error: valid SHA-256 entry for ${tarball} not found in ${shafile}." >&2
    exit 1
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "${dir}/${tarball}" | awk '{print tolower($1)}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "${dir}/${tarball}" | awk '{print tolower($1)}')"
  elif command -v openssl >/dev/null 2>&1; then
    actual="$(openssl dgst -sha256 "${dir}/${tarball}" | awk '{print tolower($NF)}')"
  else
    echo "error: a SHA-256 verification tool (sha256sum, shasum, or openssl) is required to verify ${tarball}." >&2
    exit 1
  fi

  if [[ "$actual" != "$expected" ]]; then
    echo "error: SHA-256 checksum mismatch for ${tarball}." >&2
    exit 1
  fi
  echo "${tarball}: OK"
}

install_user() {
  require_sha256_tool

  local ver
  ver="$(resolve_version_for_tarball)"
  local tarball="Curve-${ver}-linux-${ARCH}.tar.gz"
  local shafile="${tarball}.sha256"

  echo "Downloading ${tarball}..."
  curl -fsSL "${RELEASE_BASE}/${tarball}" -o "${TMP_DIR}/${tarball}"
  curl -fsSL "${RELEASE_BASE}/${shafile}" -o "${TMP_DIR}/${shafile}"

  verify_sha256 "$TMP_DIR" "$shafile" "$tarball"

  tar -xzf "${TMP_DIR}/${tarball}" -C "$TMP_DIR"
  local staged="${TMP_DIR}/curve-linux-${ARCH}"

  local xdg_data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
  local install_dir="${HOME}/.local/opt/curve"
  local bin_dir="${HOME}/.local/bin"
  local bin_path="${bin_dir}/curve"
  local apps_dir="${xdg_data_home}/applications"
  local desktop_path="${apps_dir}/curve.desktop"
  local svg_dir="${xdg_data_home}/icons/hicolor/scalable/apps"
  local png_dir="${xdg_data_home}/icons/hicolor/512x512/apps"

  mkdir -p "$(dirname "$install_dir")" "$bin_dir" "$apps_dir" "$svg_dir" "$png_dir"
  rm -rf "$install_dir"
  cp -a "$staged" "$install_dir"
  chmod 0755 "$install_dir/curve" "$install_dir/curve-wrapper"

  ln -sfn "$install_dir/curve-wrapper" "$bin_path"

  # Use absolute Exec= path so desktop launchers/xdg-settings work even if ~/.local/bin isn't in compositor PATH.
  sed "s|^Exec=curve |Exec=${bin_path} |" \
    "$staged/share/applications/curve.desktop" > "$desktop_path"
  cp -f "$staged/share/icons/hicolor/scalable/apps/curve.svg" "$svg_dir/curve.svg"
  cp -f "$staged/share/icons/hicolor/512x512/apps/curve.png" "$png_dir/curve.png"
  rm -rf "$install_dir/share"

  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$apps_dir" 2>/dev/null || true
  command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "${xdg_data_home}/icons/hicolor" 2>/dev/null || true

  echo "Installed Curve ${ver}:"
  echo "  App:     ${install_dir}"
  echo "  Binary:  ${bin_path}"
  echo "  Desktop: ${desktop_path}"
}

set_default_browser() {
  if ! command -v xdg-settings >/dev/null 2>&1; then
    echo "warning: xdg-settings not found; skipping default browser setup." >&2
    return
  fi
  env -u BROWSER XDG_CURRENT_DESKTOP= xdg-settings set default-web-browser curve.desktop
  echo "Set curve.desktop as the default web browser."
}

if [[ "$MODE" == "arch" ]]; then
  install_arch
else
  install_user
fi

if [[ "$SET_DEFAULT" == "true" ]]; then
  set_default_browser
else
  echo ""
  echo "To make Curve your default browser (works on Omarchy & standard XDG desktops):"
  echo "  env -u BROWSER XDG_CURRENT_DESKTOP= xdg-settings set default-web-browser curve.desktop"
fi
