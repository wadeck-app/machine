#!/usr/bin/env bash
# Smoke test of the PACKED CLI on the machine it runs on (CI: macOS and Linux runners). Nothing is published and the real
# global npm is never touched: the package is `npm pack`ed, installed into a throwaway prefix, and run from there, with a
# throwaway MACHINE_CONFIG_DIR and home.
# Fails loudly (full output) when the tarball loses the exec bit of the shim, when the install pulls in anything else than the one
# package, or when a command exits non-zero, prints nothing on stdout, or does not show the version. Registry errors on stderr are
# expected (the registry is a dead loopback port) and are not asserted on.
#
# Usage: bash smoke-packed.sh <packages dir> <cli> <expected version>
#   <packages dir>  holds <cli>-cli-dist (the build job's artifact, generate-dist-package.mjs; the shim made executable again).
#   <cli>           machine
#   <expected version>  the build version (CalVer): what `machine --version` must print.
# Run locally: Linux, macOS (or git-bash on Windows, where the exec-bit check is skipped: modes mean nothing there), node >= 24,
#              after `generate-dist-package.mjs --out <dir> --version <CalVer>`.
set -euo pipefail

USAGE="usage: smoke-packed.sh <packages dir> <cli> <expected version>"
PACKAGES_DIR="${1:?$USAGE}"
CLI="${2:?$USAGE}"
VERSION="${3:?$USAGE}"

WINDOWS_HOST=0
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) HOST_KEY="darwin-arm64" ;;
  Linux-x86_64) HOST_KEY="linux-x64" ;;
  MINGW*-x86_64 | MSYS*-x86_64) HOST_KEY="win32-x64"; WINDOWS_HOST=1 ;;
  *) echo "smoke-packed: unsupported host $(uname -s)-$(uname -m): this script runs on macOS (arm64) or Linux (x86_64), and on Windows (git-bash, local rehearsal only)" >&2; exit 1 ;;
esac

PKG="${CLI}-cli-dist"
[ -d "$PACKAGES_DIR/$PKG" ] || { echo "smoke-packed: $PACKAGES_DIR/$PKG is missing (artifact incomplete)" >&2; exit 1; }

WORK="$(mktemp -d)"
# The throwaway directory must never turn a green smoke red: a failed cleanup is a warning, and never changes the exit code of the checks
# (task run 43522571279: every check passed, the script exited 1 on a "Directory not empty" alone).
cleanup() {
  local code=$?
  rm -rf "$WORK" 2>/dev/null || { sleep 2; rm -rf "$WORK" 2>/dev/null; } || echo "smoke-packed: warning: could not remove $WORK" >&2
  exit "$code"
}
trap cleanup EXIT
TGZ="$WORK/tgz"
PREFIX="$WORK/prefix"
HOME_DIR="$WORK/home"
CONFIG_DIR="$WORK/machine-config"
mkdir -p "$TGZ" "$PREFIX" "$HOME_DIR/.config" "$CONFIG_DIR"

(cd "$PACKAGES_DIR/$PKG" && npm pack --silent --pack-destination "$TGZ" >/dev/null)

# The published tarball must carry the exec bit on the shim: this is the regression being guarded.
echo "--- tarball entries (mode, size, name)"
failures=0
for t in "$TGZ"/*.tgz; do
  echo "$(basename "$t")"
  entries="$(tar -tvzf "$t" | grep -E "package/bin/${CLI}\.js$" || true)"
  echo "$entries"
  [ -n "$entries" ] || { failures=$((failures + 1)); echo "FAIL $(basename "$t") has no bin/${CLI}.js" >&2; }
  if [ "$WINDOWS_HOST" = 1 ]; then
    continue
  fi
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    if [[ "${line:0:10}" != *x*x*x* ]]; then
      failures=$((failures + 1))
      echo "FAIL tarball entry without the exec bit: $line (the artifact transfer dropped it: make the shim executable again before npm pack)" >&2
    fi
  done <<< "$entries"
done
if [ "$WINDOWS_HOST" = 1 ]; then
  echo "smoke-packed: exec bits are not checked on a Windows host (local rehearsal only): the CI runs this on macOS and Linux"
fi

# Throwaway npm, config folder and home: no real config, no real registry (nothing of the CLI may find one either).
export HOME="$HOME_DIR" XDG_CONFIG_HOME="$HOME_DIR/.config" USERPROFILE="$HOME_DIR" MACHINE_CONFIG_DIR="$CONFIG_DIR"
export NPM_CONFIG_PREFIX="$PREFIX" NPM_CONFIG_CACHE="$WORK/npm-cache" NPM_CONFIG_USERCONFIG="$WORK/npmrc"
export NPM_CONFIG_REGISTRY="http://127.0.0.1:9/"
printf 'registry=http://127.0.0.1:9/\n@wadeck-app:registry=http://127.0.0.1:9/\nfetch-retries=0\nfetch-timeout=3000\n' > "$WORK/npmrc"
echo "autoUpdate: false" > "$CONFIG_DIR/config.yml"
# Away from the repository: a project .npmrc there could name the real registry.
cd "$WORK"

# Optional dependencies are installed too: the package has none, and an install that wanted one would fail here (the registry is a dead port).
npm install -g --prefix "$PREFIX" --no-audit --no-fund "$TGZ"/wadeck-app-"${CLI}"-cli-*.tgz

if [ "$WINDOWS_HOST" = 1 ]; then
  BIN="$PREFIX/$CLI"
  NODE_MODULES="$PREFIX/node_modules"
else
  BIN="$PREFIX/bin/$CLI"
  NODE_MODULES="$PREFIX/lib/node_modules"
fi
[ -e "$BIN" ] || { echo "smoke-packed: $BIN was not created by the install" >&2; exit 1; }
DIST_JSON="$NODE_MODULES/@wadeck-app/${CLI}-cli/package.json"
[ -f "$DIST_JSON" ] || { echo "smoke-packed: $DIST_JSON not found" >&2; exit 1; }
# The one-package rule (decision 127): nothing else is installed with it, and its manifest names no other package.
if grep -q '"optionalDependencies"' "$DIST_JSON"; then
  echo "smoke-packed: $DIST_JSON has optionalDependencies: the package must be self-contained" >&2
  grep -n "optionalDependencies" -A5 "$DIST_JSON" >&2 || true
  exit 1
fi
others="$(ls "$NODE_MODULES/@wadeck-app" | grep -v "^${CLI}-cli$" || true)"
if [ -n "$others" ]; then
  echo "smoke-packed: the install brought other @wadeck-app packages next to ${CLI}-cli: $others" >&2
  exit 1
fi
echo "--- installed: $NODE_MODULES/@wadeck-app/${CLI}-cli only"

# check <label> <output must contain (may be empty)> <args...>: exit 0, non-empty stdout, containing the needle.
check() {
  local label="$1" needle="$2"
  shift 2
  local out err code
  err="$WORK/stderr"
  set +e
  out="$("$BIN" "$@" 2> "$err")"
  code=$?
  set -e
  if [ "$code" -ne 0 ] || [ -z "$out" ] || { [ -n "$needle" ] && [[ "$out" != *"$needle"* ]]; }; then
    failures=$((failures + 1))
    echo "FAIL [$label] $CLI $* -> exit $code, stdout (${#out} chars):" >&2
    echo "$out" >&2
    echo "--- stderr:" >&2
    cat "$err" >&2
  else
    echo "ok   [$label] $CLI $* -> exit 0, ${#out} chars"
  fi
}

# The packed bundle is a release build: self-check judges the install as a user would have it (updater, app-module).
check "packed" "$VERSION" --version
check "packed" "" --help
# One line since the output rework (B5): "[ok] N checks passed"; a failing check (app-module, updater-bundle...) prints its own [fail] line and exits non-zero.
check "packed" "checks passed" cli self-check
# Self-check has no platform package check any more: a clean install must not mention one.
out="$("$BIN" cli self-check 2> /dev/null || true)"
if [[ "$out" == *"leftover-platform-package"* ]]; then
  failures=$((failures + 1))
  echo "FAIL [packed] self-check of a clean install mentions a leftover platform package:" >&2
  echo "$out" >&2
fi
# An old platform package left next to the main one (a top-level copy of an older global install) is a WARNING, never a failure: exit 0.
LEFTOVER="$NODE_MODULES/@wadeck-app/${CLI}-cli-$HOST_KEY"
mkdir -p "$LEFTOVER"
check "leftover platform package" "[warn] leftover-platform-package" cli self-check

if [ "$failures" -ne 0 ]; then
  echo "smoke-packed: $failures check(s) failed" >&2
  exit 1
fi
echo "smoke-packed: all checks passed on $(uname -s)-$(uname -m) (version $VERSION)"
