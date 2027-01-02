#!/bin/sh
# Install or update Goaal on macOS or Linux: the goaal command, and its server from npm.
# It needs Node.js 22.13 or newer: https://nodejs.org
#
#   curl -fsSL https://goaal.app/install.sh | sh
#
# Options (environment variables):
#   GOAAL_VERSION       a release such as 1.2.0 (default: the latest release)
#   GOAAL_INSTALL_DIR   where the goaal binary goes (default: ~/.local/bin)
#   GOAAL_NO_MODIFY_PATH=1   do not add the folder to your shell profile
#   GOAAL_DOWNLOAD_URL  download from this folder instead of GitHub Releases (mirrors, tests)
#   GOAAL_SERVER_PACKAGE  the npm package to install as the server (default: goaal-server, in the same version)
#   GOAAL_RELEASE_KEY   the public key of whoever signed a mirror's own programs (default: Goaal's)
set -eu

# Goaal's public release key. scripts/sign-release.ts puts it here. While it is empty, no release is signed yet.
RELEASE_KEY=''

say() { printf '%s\n' "$*"; }
fail() { printf 'goaal install: %s\n' "$*" >&2; exit 1; }

is_version_arg() {
  awk 'BEGIN { exit !(ARGV[1] ~ /^[vV]?[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$/) }' "$1"
}

is_strict_semver() {
  awk 'BEGIN { exit !(ARGV[1] ~ /^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$/) }' "$1"
}

is_sha256() {
  awk 'BEGIN { s = ARGV[1]; exit !(length(s) == 64 && s ~ /^[0-9a-f]+$/) }' "$1"
}

has_control_chars() {
  awk 'BEGIN { exit !(ARGV[1] ~ /[[:cntrl:]]/) }' "$1"
}

sh_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

download() { # url file
  case "$1" in
    https://*)
      if command -v curl >/dev/null 2>&1; then
        curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$2" "$1"
      elif command -v wget >/dev/null 2>&1; then
        wget --https-only --secure-protocol=TLSv1_2 -q -O "$2" "$1"
      else
        fail "curl or wget is needed to download Goaal"
      fi
      ;;
    file://*)
      case "${GOAAL_DOWNLOAD_URL:-}" in
        file://*) ;;
        *) fail "refusing file:// download URL without GOAAL_DOWNLOAD_URL: $1" ;;
      esac
      if command -v curl >/dev/null 2>&1; then
        curl --proto '=file' -fsSL -o "$2" "$1"
      else
        cp -- "${1#file://}" "$2"
      fi
      ;;
    *)
      fail "refusing insecure download URL: $1"
      ;;
  esac
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1
  else shasum -a 256 "$1" | cut -d ' ' -f 1; fi
}

# Is this really from Goaal? The programs come from GitHub, and the key from goaal.app, so one of them alone can't fool it.
check_signature() { # file signature key
  if command -v openssl >/dev/null 2>&1; then
    { echo '-----BEGIN PUBLIC KEY-----'; echo "$3" | fold -w 64; echo '-----END PUBLIC KEY-----'; } > "$tmp/key.pem"
    openssl dgst -sha256 -verify "$tmp/key.pem" -signature "$2" "$1" >/dev/null 2>&1
  elif command -v node >/dev/null 2>&1; then
    node -e 'const [file, signature, key] = process.argv.slice(1), { readFileSync: read } = require("fs");
      process.exit(require("crypto").verify("sha256", read(file), { key: Buffer.from(key, "base64"), format: "der", type: "spki" }, read(signature)) ? 0 : 1)' "$1" "$2" "$3" </dev/null >/dev/null 2>&1
  else
    fail "openssl or Node.js is needed to check that the download is from Goaal. Get Node.js from https://nodejs.org"
  fi
}

main() {
  REPO="AyoAyomide/Goaal"
  VERSION="${GOAAL_VERSION:-latest}"
  INSTALL_DIR="${GOAAL_INSTALL_DIR:-$HOME/.local/bin}"
  MARKER="# Added by the Goaal installer"

  if [ "$VERSION" != latest ] && ! is_version_arg "$VERSION"; then
    fail "invalid GOAAL_VERSION: $VERSION"
  fi
  if [ -z "$INSTALL_DIR" ] || has_control_chars "$INSTALL_DIR"; then
    fail "invalid GOAAL_INSTALL_DIR: must be non-empty and contain no control characters"
  fi

  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    MINGW*|MSYS*|CYGWIN*) fail "on Windows, run in PowerShell: irm https://goaal.app/install.ps1 | iex" ;;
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
    base="https://github.com/$REPO/releases/download/v${VERSION#[vV]}"
  fi

  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT INT TERM

  say "Downloading $asset ($VERSION)..."
  download "$base/$asset" "$tmp/goaal" || fail "could not download $base/$asset"
  download "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "could not download $base/SHA256SUMS"
  key="${GOAAL_RELEASE_KEY:-$RELEASE_KEY}"
  # A folder on this computer needs no signature, unless someone names the key.
  case "$base" in file://*) key="${GOAAL_RELEASE_KEY:-}" ;; esac
  if [ -n "$key" ]; then
    download "$base/SHA256SUMS.sig" "$tmp/SHA256SUMS.sig" || fail "this release has no signature, so nothing was installed: $base/SHA256SUMS.sig"
    check_signature "$tmp/SHA256SUMS" "$tmp/SHA256SUMS.sig" "$key" || fail "the signature is not from Goaal, so nothing was installed"
  fi
  expected="$(awk -v name="$asset" '$2 == name || $2 == "*" name { print $1 }' "$tmp/SHA256SUMS" | tr 'A-F' 'a-f')"
  is_sha256 "$expected" || fail "SHA256SUMS has no valid SHA-256 entry for $asset"
  actual="$(sha256 "$tmp/goaal" | tr 'A-F' 'a-f')"
  [ "$actual" = "$expected" ] || fail "checksum mismatch for $asset; the download may be damaged, so nothing was installed"
  chmod 755 "$tmp/goaal"
  # An older release has a good signature too. So whoever asks for a version must get that one.
  if [ -n "$key" ] && [ "$VERSION" != latest ]; then
    got="$("$tmp/goaal" --version 2>/dev/null </dev/null || true)"
    [ "$got" = "${VERSION#[vV]}" ] || fail "asked for Goaal ${VERSION#[vV]} but got '$got', so nothing was installed"
  fi

  # Updating: stop the running app first, then start the new version afterwards.
  target="$INSTALL_DIR/goaal"
  was_running=0
  if [ -x "$target" ] && "$target" status 2>/dev/null | grep -q '"running": true'; then
    was_running=1
    "$target" stop >/dev/null 2>&1 || true
  fi

  mkdir -p "$INSTALL_DIR"
  mv -f "$tmp/goaal" "$target"
  version="$("$target" --version)"
  is_strict_semver "$version" || fail "unexpected version reported by $target: $version"
  say "Installed Goaal $version to $target"

  # The server keeps the goals. Goaal 2.0 and older have it inside. This script itself can be npm's input, so npm gets none.
  missing=""
  case "$version" in
    0.*|1.*|2.0.*) ;;
    *)
      package="${GOAAL_SERVER_PACKAGE:-goaal-server@$version}"
      if ! command -v npm >/dev/null 2>&1 || ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' </dev/null >/dev/null 2>&1; then
        missing="Goaal needs Node.js 22.13 or newer. Install it from https://nodejs.org, then run this installer again."
      else
        say "Installing Goaal's server with npm..."
        if npm install -g --no-fund --no-audit --loglevel=error "$package" </dev/null >/dev/null; then say "Installed Goaal's server."
        else missing="npm could not install Goaal's server. Run this yourself, with sudo if npm asks for permission: npm install -g $package"; fi
      fi ;;
  esac

  if [ "$was_running" = 1 ] && [ -z "$missing" ]; then
    "$target" start --no-open >/dev/null && say "Restarted the Goaal app."
  fi

  # Make `goaal` available in new terminals.
  case ":$PATH:" in
    *":$INSTALL_DIR:"*) on_path=1 ;;
    *) on_path=0 ;;
  esac
  if [ "$on_path" = 0 ] && [ "${GOAAL_NO_MODIFY_PATH:-0}" != 1 ]; then
    quoted_dir="$(sh_quote "$INSTALL_DIR")"
    case "$(basename "${SHELL:-sh}")" in
      zsh) profile="$HOME/.zshrc"; line="export PATH=$quoted_dir:\"\$PATH\"" ;;
      bash) if [ "$os" = darwin ]; then profile="$HOME/.bash_profile"; else profile="$HOME/.bashrc"; fi
            line="export PATH=$quoted_dir:\"\$PATH\"" ;;
      fish) profile="$HOME/.config/fish/config.fish"; line="fish_add_path $quoted_dir" ;;
      *) profile="$HOME/.profile"; line="export PATH=$quoted_dir:\"\$PATH\"" ;;
    esac
    if ! grep -qs "$MARKER" "$profile"; then
      mkdir -p "$(dirname "$profile")"
      printf '\n%s\n%s\n' "$MARKER" "$line" >> "$profile"
      say "Added $INSTALL_DIR to your PATH in $profile. Open a new terminal to use it."
    fi
  fi

  say ""
  [ -z "$missing" ] || fail "$missing"
  say "Next steps:"
  say "  goaal start            open the Goaal app"
  say "  goaal connect claude   let Claude use your goals (also: cursor, codex)"
  [ "$on_path" = 1 ] || say "  (or run $target directly until you open a new terminal)"
}

main "$@"
