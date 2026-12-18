#!/bin/sh
# Install or update Goaal on macOS or Linux. No Node or npm needed.
#
#   curl -fsSL https://raw.githubusercontent.com/AyoAyomide/Goaal/main/public/install.sh | sh
#
# Options (environment variables):
#   GOAAL_VERSION       a release such as 1.2.0 (default: the latest release)
#   GOAAL_INSTALL_DIR   where the goaal binary goes (default: ~/.local/bin)
#   GOAAL_NO_MODIFY_PATH=1   do not add the folder to your shell profile
#   GOAAL_DOWNLOAD_URL  download from this folder instead of GitHub Releases (mirrors, tests)
set -eu

REPO="AyoAyomide/Goaal"
VERSION="${GOAAL_VERSION:-latest}"
INSTALL_DIR="${GOAAL_INSTALL_DIR:-$HOME/.local/bin}"
MARKER="# Added by the Goaal installer"

say() { printf '%s\n' "$*"; }
fail() { printf 'goaal install: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  MINGW*|MSYS*|CYGWIN*) fail "on Windows, run in PowerShell: irm https://raw.githubusercontent.com/$REPO/main/public/install.ps1 | iex" ;;
  *) fail "unsupported system: $(uname -s)" ;;
esac
case "$(uname -m)" in
  x86_64|amd64) cpu=x64 ;;
  arm64|aarch64) cpu=arm64 ;;
  *) fail "unsupported processor: $(uname -m)" ;;
esac
# An Intel shell under Rosetta on Apple silicon should still get the native binary.
if [ "$os" = darwin ] && [ "$cpu" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  cpu=arm64
fi
asset="goaal-$os-$cpu"

if [ -n "${GOAAL_DOWNLOAD_URL:-}" ]; then
  base="${GOAAL_DOWNLOAD_URL%/}"
elif [ "$VERSION" = latest ]; then
  base="https://github.com/$REPO/releases/latest/download"
else
  base="https://github.com/$REPO/releases/download/v${VERSION#v}"
fi

download() { # url file
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 3 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q -O "$2" "$1"
  else fail "curl or wget is needed to download Goaal"; fi
}
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1
  else shasum -a 256 "$1" | cut -d ' ' -f 1; fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

say "Downloading $asset ($VERSION)..."
download "$base/$asset" "$tmp/goaal" || fail "could not download $base/$asset"
download "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "could not download $base/SHA256SUMS"
expected="$(awk -v name="$asset" '$2 == name || $2 == "*" name { print $1 }' "$tmp/SHA256SUMS")"
[ -n "$expected" ] || fail "SHA256SUMS has no entry for $asset"
[ "$(sha256 "$tmp/goaal")" = "$expected" ] || fail "checksum mismatch for $asset; the download may be damaged, so nothing was installed"
chmod 755 "$tmp/goaal"

# Updating: stop the running app first, then start the new version afterwards.
target="$INSTALL_DIR/goaal"
was_running=0
if [ -x "$target" ] && "$target" status 2>/dev/null | grep -q '"running": true'; then
  was_running=1
  "$target" stop >/dev/null 2>&1 || true
fi

mkdir -p "$INSTALL_DIR"
mv -f "$tmp/goaal" "$target"
say "Installed Goaal $("$target" --version) to $target"

if [ "$was_running" = 1 ]; then
  "$target" start --no-open >/dev/null && say "Restarted the Goaal app."
fi

# Make `goaal` available in new terminals.
case ":$PATH:" in
  *":$INSTALL_DIR:"*) on_path=1 ;;
  *) on_path=0 ;;
esac
if [ "$on_path" = 0 ] && [ "${GOAAL_NO_MODIFY_PATH:-0}" != 1 ]; then
  case "$(basename "${SHELL:-sh}")" in
    zsh) profile="$HOME/.zshrc"; line="export PATH=\"$INSTALL_DIR:\$PATH\"" ;;
    bash) if [ "$os" = darwin ]; then profile="$HOME/.bash_profile"; else profile="$HOME/.bashrc"; fi
          line="export PATH=\"$INSTALL_DIR:\$PATH\"" ;;
    fish) profile="$HOME/.config/fish/config.fish"; line="fish_add_path \"$INSTALL_DIR\"" ;;
    *) profile="$HOME/.profile"; line="export PATH=\"$INSTALL_DIR:\$PATH\"" ;;
  esac
  if ! grep -qs "$MARKER" "$profile"; then
    mkdir -p "$(dirname "$profile")"
    printf '\n%s\n%s\n' "$MARKER" "$line" >> "$profile"
    say "Added $INSTALL_DIR to your PATH in $profile. Open a new terminal to use it."
  fi
fi

say ""
say "Next steps:"
say "  goaal start            open the Goaal app"
say "  goaal connect claude   let Claude use your goals (also: cursor, codex)"
[ "$on_path" = 1 ] || say "  (or run $target directly until you open a new terminal)"
