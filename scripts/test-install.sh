#!/bin/sh
# Tests install.sh, an update and an uninstall on this Mac or Linux computer, with the programs of a release.
# It has its own empty home folder, npm folder and port, so the Goaal that is installed here is never touched.
#
#   sh scripts/test-install.sh <folder with the programs and SHA256SUMS> <goaal-server-….tgz>
set -eu

release="$(cd "$1" && pwd)"
package="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
root="$(cd "$(dirname "$0")/.." && pwd)"
home="$(mktemp -d)"
goaal="$home/.local/bin/goaal"

# Only what is named here, so that no setting of this computer gets in.
clean() {
  env -i HOME="$home" SHELL=/bin/bash PATH="$home/npm/bin:$(dirname "$(command -v node)"):/usr/bin:/bin:/usr/sbin:/sbin" \
    npm_config_prefix="$home/npm" GOAAL_DOWNLOAD_URL="file://$release" GOAAL_SERVER_PACKAGE="$package" GOAAL_APP_PORT=4398 "$@"
}
finish() { [ ! -x "$goaal" ] || clean "$goaal" stop >/dev/null 2>&1 || true; rm -rf "$home"; }
trap finish EXIT
trap 'exit 1' INT TERM

mkdir -p "$home/npm"
clean sh "$root/packages/app/public/install.sh"
clean "$goaal" start --no-open
clean sh "$root/packages/app/public/install.sh" > "$home/update.log"
cat "$home/update.log"
grep -q 'Restarted the Goaal app' "$home/update.log" || { echo "install.sh did not restart the running app" >&2; exit 1; }
clean "$goaal" uninstall --yes
[ ! -e "$goaal" ] || { echo "goaal was not removed" >&2; exit 1; }
echo "ok - install, update and uninstall"
