#!/usr/bin/env bash
# Install or update Cubex with one command, no Docker:
#
#   curl -fsSL https://raw.githubusercontent.com/gurmohitghuman/cubex/main/install.sh | bash
#
# Everything lives in ~/.cubex: a private Node.js (Cubex never uses or changes
# yours), the app, your data and config.env. The only thing put elsewhere is
# the `cubex` command in ~/.local/bin, plus one line in your shell's startup file
# if that folder isn't on your PATH yet. Running it again updates Cubex and keeps
# your data and settings. macOS and Linux; on Windows, install.ps1 does the same.
#
# Over 200 lines: one file that runs on its own before anything else is downloaded; install.ps1's twin, step by step.
set -euo pipefail

CUBEX_REPO="${CUBEX_REPO:-gurmohitghuman/cubex}" # the public GitHub repository
CUBEX_REF="${CUBEX_REF:-stable}" # stable = the latest release
CUBEX_HOME="${CUBEX_HOME:-$HOME/.cubex}"
CUBEX_BIN_DIR="${CUBEX_BIN_DIR:-$HOME/.local/bin}"
# Where a release's pre-built app is (default: its GitHub downloads). Set, --source takes the one there too.
CUBEX_DIST_URL="${CUBEX_DIST_URL:-}"
NODE_MAJOR=24
MARKER=.cubex-home # marks a folder as a Cubex install; uninstall only ever deletes inside those

if [ -t 1 ]; then G=$'\033[32m' R=$'\033[31m' B=$'\033[1m' N=$'\033[0m'; else G='' R='' B='' N=''; fi
say() { printf '%s\n' "$*"; }
ok() { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
die() { printf '\n%sError:%s %s\n' "$R" "$N" "$*" >&2; exit 1; }
usage() {
  cat <<'EOF'
Usage: install.sh [options]   (with curl: ... | bash -s -- [options])
  --port N           Port to use (default 3002)
  --public           Reachable from other devices, with a generated password
  --ref BRANCH|TAG   Version to install (default: stable, the latest release)
  --dir DIR          Install folder (default: ~/.cubex)
  --no-start         Don't start Cubex afterwards
  --no-service       Plain background process, no launchd/systemd service
  --no-modify-path   Don't edit your shell startup file
  --force            Rebuild even if already up to date
  --source DIR       Install from a local checkout instead of GitHub
EOF
}

main() {
  PORT_ARG='' PUBLIC=0 SOURCE='' NO_START=0 NO_SERVICE=0 NO_PATH=0 FORCE=0 PASSWORD='' LOCKED=0
  NODE_NEXT=0 CONFIG_CHANGED=0 REF_GIVEN=0 PREBUILT=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --port) PORT_ARG="${2:?--port needs a number}"; shift 2 ;;
      --public) PUBLIC=1; shift ;;
      --ref) CUBEX_REF="${2:?--ref needs a branch or tag}" REF_GIVEN=1; shift 2 ;;
      --dir) CUBEX_HOME="${2:?--dir needs a folder}"; shift 2 ;;
      --source) SOURCE="$(cd "${2:?--source needs a folder}" && pwd)"; shift 2 ;;
      --no-start) NO_START=1; shift ;;
      --no-service) NO_SERVICE=1; shift ;;
      --no-modify-path) NO_PATH=1; shift ;;
      --force) FORCE=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) usage >&2; die "Unknown option: $1" ;;
    esac
  done
  case "$PORT_ARG" in
    '') ;;
    *[!0-9]*) die "--port needs a number from 1 to 65535." ;;
    *) if [ "$PORT_ARG" -lt 1 ] || [ "$PORT_ARG" -gt 65535 ]; then die "--port needs a number from 1 to 65535."; fi ;;
  esac
  case "$CUBEX_HOME" in /*) ;; *) CUBEX_HOME="$PWD/$CUBEX_HOME" ;; esac
  case "$CUBEX_HOME" in /|"$HOME"|"$HOME"/) die "Give Cubex a folder of its own (--dir), not $CUBEX_HOME." ;; esac
  # Never take over a folder with other things in it: uninstall deletes inside it.
  if [ -d "$CUBEX_HOME" ] && [ ! -f "$CUBEX_HOME/$MARKER" ] && [ -n "$(ls -A "$CUBEX_HOME")" ]; then
    die "$CUBEX_HOME already has other files in it. Choose a new or empty folder with --dir."
  fi
  export CUBEX_HOME
  # Installs from before releases existed recorded main, the only choice then: move them to releases.
  if [ "$REF_GIVEN" = 0 ] && [ "$CUBEX_REF" = main ] && [ -f "$CUBEX_HOME/install.env" ] \
    && ! grep -q '^CUBEX_FORMAT=' "$CUBEX_HOME/install.env"; then CUBEX_REF=stable; fi

  detect_platform
  say "${B}Installing Cubex into $CUBEX_HOME${N}"
  if [ ! -d "$CUBEX_HOME" ]; then mkdir -p "$CUBEX_HOME" && chmod 700 "$CUBEX_HOME"; fi
  echo 'This folder is a Cubex install. "cubex uninstall --delete-data" removes it.' > "$CUBEX_HOME/$MARKER"
  mkdir -p "$CUBEX_HOME/logs"
  TMP="$(mktemp -d)" LOCK="$CUBEX_HOME/.install-lock"
  # Also on Ctrl-C, which activate ignores while Node and app move: a Node left in node.next isn't the one in use.
  trap 'rm -rf "$TMP"; [ "$LOCKED" = 0 ] || rm -rf "$CUBEX_HOME/node.next" "$LOCK"' EXIT
  mkdir "$LOCK" 2>/dev/null || die "Another install or update is running. If not, delete $LOCK and try again."
  LOCKED=1

  install_node
  write_config
  local built=0 cli="$CUBEX_HOME/app/bin/cubex"
  if fetch_source; then build_app; built=1; else ok "Already up to date ($(cat "$CUBEX_HOME/app/.cubex-version"))"; fi
  # Before starting anything, so `cubex logs` and `cubex uninstall` work even if the start fails.
  printf 'CUBEX_FORMAT=2\nCUBEX_REPO=%q\nCUBEX_REF=%q\nCUBEX_SOURCE=%q\nCUBEX_BIN_DIR=%q\n' \
    "$CUBEX_REPO" "$CUBEX_REF" "$SOURCE" "$CUBEX_BIN_DIR" > "$CUBEX_HOME/install.env"
  install_launcher
  if [ "$built" = 1 ]; then
    activate
  elif [ "$CONFIG_CHANGED" = 1 ] && "$cli" is-active; then
    "$cli" restart --quiet && ok "Restarted Cubex with the new settings"
  fi
  rm -rf "$CUBEX_HOME/node.previous"
  finish
}

detect_platform() {
  case "$(uname -s)" in
    Darwin) OS=darwin ;;
    Linux) OS=linux ;;
    *) die "This installer supports macOS and Linux. On Windows, run this in PowerShell:
  irm https://raw.githubusercontent.com/$CUBEX_REPO/main/install.ps1 | iex" ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) ARCH=x64 ;;
    arm64|aarch64) ARCH=arm64 ;;
    *) die "Unsupported processor: $(uname -m). Docker may still work (see docs/other-ways-to-run.md)." ;;
  esac
  # A Terminal running under Rosetta reports x86_64 on Apple silicon.
  if [ "$OS" = darwin ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then ARCH=arm64; fi
  # Node.js 24 runs on macOS 13.5 or newer. Stop before anything changes, so an installed Cubex keeps running.
  if [ "$OS" = darwin ]; then
    local macos major minor
    macos="$(sw_vers -productVersion 2>/dev/null || true)"
    major="${macos%%.*}" && minor=0
    case "$macos" in *.*) minor="${macos#*.}" && minor="${minor%%.*}" ;; esac
    case "$major.$minor" in *[!0-9.]*|.*|*.) major=0 minor=0 ;; esac
    if [ "$major" -lt 13 ] || { [ "$major" -eq 13 ] && [ "$minor" -lt 5 ]; }; then
      die "Cubex needs macOS 13.5 or newer (for Node.js $NODE_MAJOR), and this Mac has macOS ${macos:-unknown}."
    fi
  fi
  if [ "$OS" = linux ]; then # musl's ldd exits 1 even for --version, so read its output instead
    case "$(ldd --version 2>&1 || true)" in
      *musl*) die "Alpine and other musl-based Linux aren't supported by this installer. Use Docker instead." ;;
    esac
  fi
  for tool in curl tar gzip git; do
    if [ "$tool" = git ] && [ -z "$SOURCE" ]; then continue; fi
    command -v "$tool" >/dev/null || die "Please install $tool first."
  done
}

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

# The latest Node.js $NODE_MAJOR for this platform, checksum-verified, in
# $CUBEX_HOME/node. Native modules are built against it and it's the only Node
# Cubex runs on, so installing or upgrading Node elsewhere can't break Cubex.
# A patch update goes in at once (same native-module ABI). Another major version
# waits in node.next: the app is rebuilt with it and activate swaps the two in
# together, ignoring Ctrl-C while they move, so the installed app never runs on
# a Node it wasn't built for.
install_node() {
  local base="https://nodejs.org/dist/latest-v$NODE_MAJOR.x" line file version current='' built_for
  line="$(curl -fsSL "$base/SHASUMS256.txt" | grep " node-v[0-9.]*-$OS-$ARCH\.tar\.gz\$")" \
    || die "Couldn't find Node.js $NODE_MAJOR for $OS-$ARCH (no internet connection?)."
  file="${line##* }" && version="${file#node-}" && version="${version%%-*}"
  if [ -f "$CUBEX_HOME/node/.version" ]; then current="$(cat "$CUBEX_HOME/node/.version")"; fi
  rm -rf "$CUBEX_HOME/node.next"
  if [ "$current" != "$version" ]; then
    curl -fsSL "$base/$file" -o "$TMP/$file" || die "Downloading Node.js failed."
    [ "$(sha256 "$TMP/$file")" = "${line%% *}" ] || die "The Node.js download failed its checksum."
    mkdir "$CUBEX_HOME/node.next"
    tar -xzf "$TMP/$file" -C "$CUBEX_HOME/node.next" --strip-components 1
    echo "$version" > "$CUBEX_HOME/node.next/.version"
    if [ -d "$CUBEX_HOME/node" ] && [ "${current%%.*}" != "${version%%.*}" ]; then
      NODE_NEXT=1 FORCE=1 # another native-module ABI: the app is rebuilt with it
    else
      rm -rf "$CUBEX_HOME/node.previous"
      if [ -d "$CUBEX_HOME/node" ]; then mv "$CUBEX_HOME/node" "$CUBEX_HOME/node.previous"; fi
      mv "$CUBEX_HOME/node.next" "$CUBEX_HOME/node"
    fi
  fi
  # An app built for another major than the Node it runs on (left by an older installer, or by hand) is rebuilt.
  built_for="$(cat "$CUBEX_HOME/app/.cubex-node" 2>/dev/null || echo 22)"
  if [ "$NODE_NEXT" = 0 ] && [ -d "$CUBEX_HOME/app" ] && [ "v$built_for" != "${version%%.*}" ]; then FORCE=1; fi
  ok "Node.js $version (a private copy; your system Node is untouched)"
}

# The new version didn't start: the old Node goes back with the old app, and the
# new one to node.next, which the EXIT trap deletes. Two renames, nothing slow.
restore_node() {
  if [ "$NODE_NEXT" = 1 ] && [ -d "$CUBEX_HOME/node.previous" ]; then
    mv "$CUBEX_HOME/node" "$CUBEX_HOME/node.next"
    mv "$CUBEX_HOME/node.previous" "$CUBEX_HOME/node"
  fi
}

detect_service() {
  if [ "$OS" = darwin ]; then echo launchd
  elif command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then echo systemd
  else echo none; fi
}

# config.env holds your settings. It is created once and never overwritten;
# options change only their own lines.
write_config() {
  CONFIG="$CUBEX_HOME/config.env"
  if [ ! -f "$CONFIG" ]; then
    cat > "$CONFIG" <<'EOF'
# Cubex settings, one KEY=value per line. After a change, run: cubex restart
# Every setting is listed in docs/configuration.md.

# Who can open Cubex. 127.0.0.1: only this computer. 0.0.0.0: any device that
# can reach it; then also set INITIAL_PASSWORD, and put HTTPS in front if it's
# reachable from the internet.
HOST=127.0.0.1
PORT=3002

# MAX_ROWS_PER_SHEET=1000000
# MAX_COLUMNS_PER_SHEET=200
# MAX_CSV_UPLOAD_MB=500
EOF
    chmod 600 "$CONFIG"
  fi
  if [ -n "$PORT_ARG" ]; then set_config PORT "$PORT_ARG"; fi
  if [ "$NO_SERVICE" = 1 ]; then set_config CUBEX_SERVICE none; fi
  # Saved once, so every later `cubex` command (even from cron or sudo) agrees on it.
  grep -q '^CUBEX_SERVICE=' "$CONFIG" || set_config CUBEX_SERVICE "$(detect_service)"
  if [ "$PUBLIC" = 1 ]; then
    set_config HOST 0.0.0.0
    # Used only if Cubex has no account yet; finish() checks which password is real.
    if ! grep -q '^INITIAL_PASSWORD=.' "$CONFIG"; then
      PASSWORD="$("$CUBEX_HOME/node/bin/node" -e "console.log(require('crypto').randomBytes(15).toString('base64url'))")"
      set_config INITIAL_PASSWORD "$PASSWORD"
    fi
  fi
}

set_config() { # KEY VALUE: replace the line for KEY, or append one
  if grep -Fqx "$1=$2" "$CONFIG"; then return 0; fi
  CONFIG_CHANGED=1
  if grep -q "^$1=" "$CONFIG"; then
    sed -i.bak "s|^$1=.*|$1=$2|" "$CONFIG" && rm -f "$CONFIG.bak"
  else
    printf '%s=%s\n' "$1" "$2" >> "$CONFIG"
  fi
}

# The newest published release's tag, or main while the repository has none yet.
latest_release() {
  local url
  url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$CUBEX_REPO/releases/latest")" \
    || die "Couldn't reach GitHub to look up the latest Cubex release. Check your internet connection."
  case "$url" in */releases/tag/*) printf '%s\n' "${url##*/}" ;; *) echo main ;; esac
}

# Puts the source in $CUBEX_HOME/app.next and sets SRC_ID. Returns 1 when the
# installed app is already this exact version (nothing to do).
fetch_source() {
  local next="$CUBEX_HOME/app.next" sha='' ref="$CUBEX_REF"
  PREBUILT=0
  rm -rf "$next" && mkdir "$next"
  if [ -n "$SOURCE" ]; then
    # Tracked and new files only: never node_modules, data or .env secrets. A node_modules
    # symlink isn't ignored by the node_modules/ rule, and npm ci would empty its target.
    (cd "$SOURCE" && git ls-files -z --cached --others --exclude-standard \
      | while IFS= read -r -d '' f; do
        case "/$f" in */node_modules|*/node_modules/*) continue ;; esac
        if [ -e "$f" ]; then printf '%s\0' "$f"; fi
      done \
      | tar -cf - --null -T -) | tar -xf - -C "$next" || die "Copying $SOURCE failed (it must be a git checkout of Cubex)."
    SRC_ID="local $(git -C "$SOURCE" rev-parse --short HEAD) $(date '+%Y-%m-%d %H:%M')"
    if [ -n "$CUBEX_DIST_URL" ]; then fetch_prebuilt '' "$next"; fi
    return 0
  fi
  if [ "$ref" = stable ]; then ref="$(latest_release)"; fi
  sha="$(curl -fsSL -H 'Accept: application/vnd.github.sha' \
    "https://api.github.com/repos/$CUBEX_REPO/commits/$ref" 2>/dev/null)" || sha=''
  SRC_ID="$ref ${sha:0:7}"
  if [ -n "$sha" ] && [ "$FORCE" = 0 ] && [ "$(cat "$CUBEX_HOME/app/.cubex-version" 2>/dev/null)" = "$SRC_ID" ]; then
    rm -rf "$next"; return 1
  fi
  curl -fsSL "https://codeload.github.com/$CUBEX_REPO/tar.gz/${sha:-$ref}" \
    | tar -xzf - -C "$next" --strip-components 1 || die "Downloading Cubex ($CUBEX_REPO, $ref) failed."
  ok "Downloaded Cubex ($SRC_ID)"
  fetch_prebuilt "$ref" "$next"
}

# Downloads pre-built server/dist and client/dist for a release tag when available.
# Older tags without the archive, branches and commit SHAs fall back to building from source (PREBUILT=0).
# No tag ('', from --source): the archive at CUBEX_DIST_URL.
fetch_prebuilt() {
  local ref="$1" next="$2"
  if [ -n "$ref" ] && ! [[ "$ref" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then return 0; fi
  local base="${CUBEX_DIST_URL:-https://github.com/$CUBEX_REPO/releases/download/$ref}"
  while [ "${base%/}" != "$base" ]; do base="${base%/}"; done
  local sumfile="$TMP/cubex-dist.tar.gz.sha256" code=''
  code="$(curl -sSL -o "$sumfile" -w '%{http_code}' "$base/cubex-dist.tar.gz.sha256" 2>/dev/null)" || code=000
  if [ "$code" != 200 ]; then
    rm -f "$sumfile"
    return 0
  fi
  local bom=$'\xef\xbb\xbf' cr=$'\r' line='' want='' file='' extra='' got='' entries='' entry='' stage=''
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line#"$bom"}"
    line="${line%"$cr"}"
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    if [ -n "$line" ]; then break; fi
  done < "$sumfile"
  rm -f "$sumfile"
  [ -n "$line" ] || die "The Cubex build checksum file was invalid."
  read -r want file extra <<< "$line" || true
  file="${file#\*}"
  case "$want" in *[!0-9a-fA-F]*) want='' ;; esac
  if [ "${#want}" -ne 64 ] || [ -n "$extra" ] || [ "$file" != cubex-dist.tar.gz ]; then
    die "The Cubex build checksum file was invalid."
  fi
  want="$(printf '%s' "$want" | tr 'A-F' 'a-f')"
  local archive="$TMP/cubex-dist.tar.gz"
  curl -fsSL "$base/cubex-dist.tar.gz" -o "$archive" || die "Downloading the Cubex build archive failed."
  got="$(sha256 "$archive" | tr 'A-F' 'a-f')"
  [ "$got" = "$want" ] || die "The Cubex build archive failed its checksum."
  entries="$(tar -tzf "$archive" 2>/dev/null)" || die "Reading the Cubex build archive failed."
  [ -n "$entries" ] || die "The Cubex build archive is empty."
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    case "$entry" in
      server/dist|server/dist/*|client/dist|client/dist/*) ;;
      *) die "The Cubex build archive contains an unexpected file: $entry" ;;
    esac
    case "/$entry/" in
      */../*|*\\*) die "The Cubex build archive contains an unsafe path: $entry" ;;
    esac
  done <<< "$entries"
  stage="$next/.dist-stage"
  rm -rf "$stage" && mkdir -p "$stage"
  # As root, tar would keep the archive's owners and modes: the files are the installing user's instead.
  tar -xzf "$archive" --no-same-owner --no-same-permissions -C "$stage" \
    || die "Unpacking the Cubex build archive failed."
  rm -f "$archive"
  if [ ! -f "$stage/server/dist/index.js" ] || [ ! -f "$stage/server/dist/package.json" ] \
    || [ ! -f "$stage/client/dist/index.html" ]; then
    rm -rf "$stage"
    die "The Cubex build archive is incomplete."
  fi
  mkdir -p "$next/server" "$next/client"
  rm -rf "$next/server/dist" "$next/client/dist"
  mv "$stage/server/dist" "$next/server/dist"
  mv "$stage/client/dist" "$next/client/dist"
  rm -rf "$stage"
  PREBUILT=1
  ok "Downloaded pre-built Cubex (${ref:-$base})"
}

build_app() {
  local next="$CUBEX_HOME/app.next" log="$CUBEX_HOME/logs/install.log" node=node
  if [ "$NODE_NEXT" = 1 ]; then node=node.next; fi # the Node it will run on
  if [ "$PREBUILT" = 1 ]; then
    say "  Setting up Cubex; this takes a few seconds..."
    # shellcheck disable=SC2030 # PATH changes only for the install subshell
    if ! (cd "$next" && export PATH="$CUBEX_HOME/$node/bin:$PATH" npm_config_update_notifier=false &&
      npm ci --omit=dev --no-audit --no-fund) > "$log" 2>&1; then
      tail -n 25 "$log" >&2
      die "Setting up Cubex failed (full log: $log). If the log mentions node-gyp or a compiler,
install build tools and run this again: macOS: xcode-select --install;
Debian/Ubuntu: sudo apt install build-essential python3."
    fi
  else
    say "  Building Cubex; this takes a minute or two..."
    # shellcheck disable=SC2030 # PATH changes only for the build's subshell
    if ! (cd "$next" && export PATH="$CUBEX_HOME/$node/bin:$PATH" npm_config_update_notifier=false &&
      npm ci --include=dev --no-audit --no-fund && npm run build && npm prune --omit=dev --no-audit --no-fund) \
      > "$log" 2>&1; then
      tail -n 25 "$log" >&2
      die "Building Cubex failed (full log: $log). If the log mentions node-gyp or a compiler,
install build tools and run this again: macOS: xcode-select --install;
Debian/Ubuntu: sudo apt install build-essential python3."
    fi
  fi
  echo "$SRC_ID" > "$next/.cubex-version"
  echo "$NODE_MAJOR" > "$next/.cubex-node" # its native modules' Node (cubex rollback checks it)
  chmod +x "$next/bin/cubex"
  if [ "$PREBUILT" = 1 ]; then ok "Installed Cubex"; else ok "Built Cubex"; fi
}

# KEY's value in config.env as `cubex` reads it: leading spaces and surrounding quotes off, the last line wins.
config_value() {
  sed -n "s/^[[:space:]]*$1=//p" "$CONFIG" 2>/dev/null | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

# The processes that have Cubex's database open: the server, whatever started it (empty without lsof).
db_holders() {
  local db
  db="$(config_value DB_PATH)"
  case "$db" in '') db="$CUBEX_HOME/data/cubex.db" ;; /*) ;; *) db="$CUBEX_HOME/$db" ;; esac
  if command -v lsof >/dev/null 2>&1; then lsof -t -- "$db" 2>/dev/null || true; fi
}

# Until the Cubex just stopped has ended, at most 60 s. A stop can come back while the server is still ending
# (launchctl bootout lets go of the job first, and the server closes its port before its connections and its
# database), and the copy of the data and a start on the same port both need it gone. The installed `cubex` may be
# older than this, so the wait lives here: for PIDS, the processes that had the database open before the stop, or
# without lsof for Cubex's port to stop answering.
wait_stopped() { # PIDS
  local end=$((SECONDS + 60)) pid alive host port url rc
  if [ -n "$1" ]; then
    while [ "$SECONDS" -lt "$end" ]; do
      alive=0
      for pid in $1; do if kill -0 "$pid" 2>/dev/null; then alive=1; fi; done
      if [ "$alive" = 0 ]; then return 0; fi
      sleep 0.25
    done
    return 0
  fi
  host="$(config_value HOST)" port="$(config_value PORT)"
  case "${host:-127.0.0.1}" in
    0.0.0.0|::|127.0.0.1|localhost) url="http://127.0.0.1:${port:-3002}/" ;;
    *:*) url="http://[$host]:${port:-3002}/" ;;
    *) url="http://$host:${port:-3002}/" ;;
  esac
  while [ "$SECONDS" -lt "$end" ]; do
    rc=0
    curl -s -o /dev/null --max-time 2 "$url" || rc=$?
    if [ "$rc" = 7 ]; then return 0; fi # nothing listens there any more
    sleep 0.25
  done
}

# Swap the new build in, with the new Node when it was built for one. If Cubex
# was running (or this is a first install) it restarts on the new version; if
# that fails, the previous version (and Node) comes back
# with the data as it was before the update. The copy of the data is taken
# first, while Cubex is stopped: a new version's migrations only go forward,
# and the previous version refuses a database they changed (cubex rollback
# uses the copy too). The new build's cubex keeps it, or the installed one's
# when the new build is older than that (an install of an older --ref).
activate() {
  local cli="$CUBEX_HOME/app/bin/cubex" was_running=1 kept='' rc=0 c holders
  if [ -x "$cli" ]; then
    if ! "$cli" is-active; then was_running=0; fi
    holders="$(db_holders)"
    "$cli" stop --quiet || true # also between a crashing server's restarts
    if [ "$was_running" = 1 ]; then wait_stopped "$holders"; fi
  fi
  if [ -d "$CUBEX_HOME/app" ]; then
    for c in app.next app; do
      if [ -f "$CUBEX_HOME/$c/bin/cubex-backup.mjs" ]; then kept="$c"; break; fi
    done
    if [ -n "$kept" ]; then
      "$CUBEX_HOME/$kept/bin/cubex" snapshot "$(cat "$CUBEX_HOME/app/.cubex-version" 2>/dev/null || echo unknown)" \
        || rc=$?
      case "$rc" in
        0) ok "Kept a copy of your data from before the update" ;;
        4) kept='' ;; # no database yet
        *) if [ "$was_running" = 1 ] && ! "$cli" start --quiet; then
            die "The update stopped before changing anything, but Cubex didn't start again. Start it with: cubex start"
          fi
          die "The update stopped before changing anything." ;;
      esac
    fi
  fi
  rm -rf "$CUBEX_HOME/app.previous"
  if [ "$NODE_NEXT" = 1 ]; then rm -rf "$CUBEX_HOME/node.previous"; fi
  trap '' INT TERM HUP # the app and the Node it was built for move together: Ctrl-C can't stop them half way
  if [ -d "$CUBEX_HOME/app" ]; then mv "$CUBEX_HOME/app" "$CUBEX_HOME/app.previous"; fi
  mv "$CUBEX_HOME/app.next" "$CUBEX_HOME/app"
  if [ "$NODE_NEXT" = 1 ]; then
    mv "$CUBEX_HOME/node" "$CUBEX_HOME/node.previous"
    mv "$CUBEX_HOME/node.next" "$CUBEX_HOME/node"
  fi
  trap - INT TERM HUP
  if [ "$NO_START" = 1 ] || [ "$was_running" = 0 ]; then return 0; fi
  if "$cli" start --quiet; then ok "Started Cubex"; return 0; fi
  [ -d "$CUBEX_HOME/app.previous" ] || die "Cubex didn't start. See: cubex logs"
  rm -rf "$CUBEX_HOME/app.failed"
  trap '' INT TERM HUP # the old app and the old Node go back together
  mv "$CUBEX_HOME/app" "$CUBEX_HOME/app.failed"
  mv "$CUBEX_HOME/app.previous" "$CUBEX_HOME/app"
  restore_node
  trap - INT TERM HUP
  # Whichever kept the copy puts it back (the new build is in app.failed now).
  case "$kept" in app.next) kept=app.failed ;; esac
  if [ -n "$kept" ] && ! "$CUBEX_HOME/$kept/bin/cubex" restore-snapshot; then
    die "The new version didn't start, and your data from before the update couldn't be put back (see above).
The previous version is in $CUBEX_HOME/app; the failed build is in $CUBEX_HOME/app.failed."
  fi
  # The newer build's start, which waits for a big database (the previous version's may give up after a minute).
  if "$CUBEX_HOME/app.failed/bin/cubex" start --quiet; then
    die "The new version didn't start, so the previous one is back, with your data as it was before the update.
The failed build is in $CUBEX_HOME/app.failed."
  fi
  die "The new version didn't start, and the previous one didn't either. See: cubex logs
The failed build is in $CUBEX_HOME/app.failed."
}

# The `cubex` command is a tiny launcher, so nothing else (no node) lands on PATH.
install_launcher() {
  local shim="$CUBEX_BIN_DIR/cubex" home_q had_shim=0
  mkdir -p "$CUBEX_BIN_DIR"
  if [ -e "$shim" ]; then
    grep -q 'Cubex launcher' "$shim" || die "$shim already exists and isn't Cubex's. Move it away and run this again."
    had_shim=1
  fi
  home_q="'$(printf '%s' "$CUBEX_HOME" | sed "s/'/'\\\\''/g")'"
  # shellcheck disable=SC2016 # the launcher's $CUBEX_HOME and $@ are meant literally
  printf '#!/bin/sh\n# Cubex launcher, written by install.sh.\nCUBEX_HOME=%s\nexport CUBEX_HOME\nexec "$CUBEX_HOME/app/bin/cubex" "$@"\n' \
    "$home_q" > "$shim"
  chmod 755 "$shim"
  if [ "$had_shim" = 0 ]; then ok "Added the cubex command ($shim)"; fi
  PATH_NOTE=''
  # shellcheck disable=SC2031 # the user's PATH, not the build subshell's
  case ":$PATH:" in *":$CUBEX_BIN_DIR:"*) return 0 ;; esac
  # Shell startup files are only ever edited on a first install, never by an update.
  if [ "$NO_PATH" = 1 ] || [ "$had_shim" = 1 ]; then
    PATH_NOTE="Add $CUBEX_BIN_DIR to your PATH to use the cubex command."; return 0
  fi
  local rc line="export PATH=\"\$PATH:$CUBEX_BIN_DIR\" # added by the Cubex installer"
  case "$(basename "${SHELL:-sh}")" in
    zsh) rc="$HOME/.zshrc" ;;
    bash) if [ "$OS" = darwin ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
    fish) rc="$HOME/.config/fish/config.fish"; line="fish_add_path -a $CUBEX_BIN_DIR # added by the Cubex installer" ;;
    *) rc="$HOME/.profile" ;;
  esac
  grep -qs 'added by the Cubex installer' "$rc" || { mkdir -p "$(dirname "$rc")"; printf '\n%s\n' "$line" >> "$rc"; }
  PATH_NOTE="Open a new terminal window first, so your shell finds the cubex command."
}

# Ask the running server rather than guess: is first-run setup open, and does
# the generated password actually sign in?
setup_open() { local s; s="$(curl -fsS "$1/api/auth/status" 2>/dev/null)" || return 1; case "$s" in *'"setupRequired":true'*) return 0 ;; esac; return 1; }
password_works() {
  [ "$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
    --data "{\"password\":\"$2\"}" "$1/api/auth/login")" = 200 ]
}

finish() {
  local cli="$CUBEX_HOME/app/bin/cubex" url
  say ""
  if "$cli" status --quiet; then
    url="$("$cli" url)"
    say "${G}${B}Cubex is running:${N} $url"
    if [ -n "$PASSWORD" ] && password_works "$url" "$PASSWORD"; then
      say "Sign in with the password ${B}$PASSWORD${N} (also saved in $CONFIG)."
    elif [ -n "$PASSWORD" ]; then
      sed -i.bak '/^INITIAL_PASSWORD=/d' "$CONFIG" && rm -f "$CONFIG.bak"
      say "Cubex already has a password, so sign in with that one. Forgot it? Run: cubex reset-password"
    elif setup_open "$url"; then
      say "Open it and choose your password."
    fi
  else
    say "${B}Cubex is installed.${N} Start it with: cubex start"
    if [ -n "$PASSWORD" ]; then say "Your generated password is ${B}$PASSWORD${N} (saved in $CONFIG)."; fi
  fi
  say "Manage it with: cubex status | stop | start | logs | update | uninstall"
  if [ -n "$PATH_NOTE" ]; then say "$PATH_NOTE"; fi
}

main "$@"
