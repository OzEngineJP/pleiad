#!/bin/sh
# Swap step of the mac bridge (desktop/mac-bridge.cjs). The running version's main detaches this and exits.
# Plan: #134 section 1.3, steps 4 and 5. This file copies and re-verifies, swaps and relaunches, and rolls back on failure.
#
# NOTE: this file is never run by path. main reads the text and passes it as /bin/sh -c "<body>" sh <mode> ...
# (the administrator step does the same), so root never runs a file the user can rewrite.
# The body must stay ASCII only: it is passed through osascript argv, whose encoding is not verified on a real Mac.
# The administrator step copies the staged .app into a work folder only root can touch, re-verifies the copy,
# and installs only the verified copy (do_swap).
#
#   main  PID STAGED TARGET LEGACY_DIR MARKER RECORD USER GROUP ELEVATE VERSION REQ WORK   (the body is also in env PLEIAD_BRIDGE_BODY)
#     Waits for PID to exit, swaps once (as administrator when needed), launches the new version.
#     On failure it rolls back, writes MARKER, and launches the old version.
#   swap  STAGED TARGET LEGACY_DIR USER GROUP REQ VERSION WORK
#     The swap itself. May run as root. If it fails midway (error or signal) it restores the old version and ends.
#
#   ELEVATE: osascript (one administrator confirmation) | sudo (CI, no password) | none (fail when privileges are needed)
#   REQ: code signing requirement (codesign -R=). Empty means do not install
#   VERSION: the expected CFBundleShortVersionString of the new app. A different version in the copy is refused
#   WORK: the work folder path, chosen by main and recorded in the in-progress record. It must be a new direct child of the
#         TARGET folder named .Pleiad.app.bridge.<suffix>. swap creates it (root only, mode 700) and fails if it already exists
#   Exit codes (swap): 0 ok | 10 verification failed (signature, version, setuid/setgid) | 11 precondition broken (symlink, name, folder) | 1 other
set -u

PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH

WAIT_SECONDS=120
APP_NAME=Pleiad.app
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
CODESIGN=/usr/bin/codesign
SPCTL=/usr/sbin/spctl
DITTO=/usr/bin/ditto
PLISTBUDDY=/usr/libexec/PlistBuddy
# Test hooks: stand-ins for codesign, spctl and PlistBuddy, a shorter wait, extra PATH entries. Ignored as root (the administrator step trusts no environment)
if [ "$(id -u)" != 0 ]; then
  CODESIGN=${PLEIAD_BRIDGE_CODESIGN:-$CODESIGN}
  SPCTL=${PLEIAD_BRIDGE_SPCTL:-$SPCTL}
  PLISTBUDDY=${PLEIAD_BRIDGE_PLISTBUDDY:-$PLISTBUDDY}
  WAIT_SECONDS=${PLEIAD_BRIDGE_WAIT:-$WAIT_SECONDS}
  [ -z "${PLEIAD_BRIDGE_PATH:-}" ] || PATH=$PLEIAD_BRIDGE_PATH:$PATH
fi

device_of() { stat -c %d "$1" 2>/dev/null || stat -f %d "$1" 2>/dev/null; }
owner_of() { stat -c %U "$1" 2>/dev/null || stat -f %Su "$1" 2>/dev/null; }

copy_bundle() {
  if [ -x "$DITTO" ]; then "$DITTO" "$1" "$2"; else cp -a "$1" "$2"; fi
}

# The three signature checks (same as verifyCommands in desktop/mac-bridge.cjs). All must pass
verify_bundle() {
  bundle=$1; req=$2
  "$CODESIGN" --verify --deep --strict "$bundle" || return 1
  "$CODESIGN" --verify "-R=$req" "$bundle" || return 1
  "$SPCTL" -a -t exec -vv "$bundle" || return 1
  return 0
}

# The copy must carry the expected version (stops a downgrade or a swapped-in older app)
check_version() {
  bundle=$1; want=$2
  got=$("$PLISTBUDDY" -c 'Print :CFBundleShortVersionString' "$bundle/Contents/Info.plist" 2>/dev/null) || return 1
  [ -n "$got" ] && [ "$got" = "$want" ]
}

# True when the tree holds a setuid or setgid entry. A signed, legitimate .app needs neither
has_setid() {
  [ -n "$(find "$1" \( -perm -4000 -o -perm -2000 \) -print 2>/dev/null | head -n 1)" ]
}

# Give an existing tree to the user. Only entries with link count 1 are touched (a hard link may point outside the tree).
# Directories are handled separately because their link count is never 1
give_tree() {
  d=$1; u=$2; g=$3
  find "$d" -type d -exec chown -h "$u:$g" {} + || return 1
  find "$d" ! -type d -links 1 -exec chown -h "$u:$g" {} + || return 1
  return 0
}

# The legacy folder (the user's) must be a real folder, its parent must not be a symlink, both must belong to the user.
# This keeps the administrator step from writing somewhere else
check_legacy() {
  l=$1; u=$2
  p=$(dirname "$l")
  [ -d "$l" ] && [ ! -L "$l" ] && [ -d "$p" ] && [ ! -L "$p" ] || return 1
  [ "$(owner_of "$l")" = "$u" ] || return 1
  [ "$(owner_of "$p")" = "$u" ] || return 1
  [ ! -e "$l/$APP_NAME" ] && [ ! -L "$l/$APP_NAME" ] || return 1
  return 0
}

# ---------- swap ----------
do_swap() {
  staged=$1; target=$2; legacy=$3; user=$4; group=$5; req=$6; version=$7; work=$8
  [ -n "$req" ] || exit 11
  [ -n "$version" ] || exit 11
  [ "$(basename "$target")" = "$APP_NAME" ] || exit 11
  [ -d "$staged" ] && [ ! -L "$staged" ] || exit 11
  [ -d "$target" ] && [ ! -L "$target" ] || exit 11
  parent=$(dirname "$target")
  [ -d "$parent" ] && [ -w "$parent" ] || exit 11
  check_legacy "$legacy" "$user" || exit 11
  # The work folder must be a direct child of the target folder with the fixed prefix and a non-empty suffix
  case "$work" in
    "$parent"/.$APP_NAME.bridge.?*) ;;
    *) exit 11 ;;
  esac
  rest=${work#"$parent"/}
  case "$rest" in
    */*) exit 11 ;;
  esac

  # Remove work folders left by an earlier run that was killed (only real folders owned by whoever runs this step)
  me=$(id -un)
  for d in "$parent"/.$APP_NAME.bridge.*; do
    [ "$d" = "$work" ] && continue
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    [ "$(owner_of "$d")" = "$me" ] || continue
    rm -rf "$d"
  done

  # Create the work folder in the target folder (same volume, so rename is instant). It must not exist yet; nothing is removed if it does
  (umask 077; mkdir "$work") || exit 1
  chmod 700 "$work" || { rm -rf "$work"; exit 1; }
  phase=0

  rollback() {
    trap - EXIT INT TERM HUP
    restored=1
    # phase is set to 1 before the first mv, so a signal during the mv still finds old.app here and can put it back
    if [ "$phase" -ge 1 ] && [ -e "$work/old.app" ]; then
      rm -rf "$target"
      mv "$work/old.app" "$target" || restored=0
    fi
    # when the old version could not be put back, keep the work folder that holds it
    [ "$restored" = 1 ] && rm -rf "$work"
    return 0
  }
  trap 'rollback; exit 1' INT TERM HUP
  trap 'rollback' EXIT

  # Copy the staged .app and verify the copy (the staged one sat in a user-writable place for a while, so it is not trusted)
  copy_bundle "$staged" "$work/$APP_NAME" || exit 1
  if [ "$(id -u)" = 0 ]; then chown -R -h 0:0 "$work/$APP_NAME" || exit 1; fi
  if has_setid "$work/$APP_NAME"; then exit 10; fi
  verify_bundle "$work/$APP_NAME" "$req" || exit 10
  check_version "$work/$APP_NAME" "$version" || exit 10

  # Hand the verified copy to the user while it is still inside the root-only work folder (never after the mv, where others can touch it)
  if ! chown -R -h "$user:$group" "$work/$APP_NAME"; then
    [ "$(id -u)" != 0 ] || exit 1
  fi

  phase=1
  mv "$target" "$work/old.app" || exit 1
  mv "$work/$APP_NAME" "$target" || exit 1
  phase=2

  # The old version now sits in the work folder: hand it to the user there, then move it to the legacy folder
  give_tree "$work/old.app" "$user" "$group" 2>/dev/null || true
  # Check the legacy folder again just before the last mv (no rm is used: only a rename to a name that does not exist)
  check_legacy "$legacy" "$user" || exit 11
  mv "$work/old.app" "$legacy/$APP_NAME" || exit 1
  phase=3
  trap - EXIT INT TERM HUP
  if [ -x "$LSREGISTER" ]; then "$LSREGISTER" -u "$legacy/$APP_NAME" >/dev/null 2>&1 || true; fi
  rm -rf "$work"
  return 0
}

# ---------- main ----------
needs_admin() {
  target=$1; user=$2
  parent=$(dirname "$target")
  [ -w "$parent" ] || return 0
  if [ -e "$target" ]; then
    [ -w "$target" ] || return 0
    [ -z "$(find "$target" ! -user "$user" -print 2>/dev/null | head -n 1)" ] || return 0
  fi
  return 1
}

write_marker() {
  marker=$1; step=$2; version=$3
  mkdir -p "$(dirname "$marker")" 2>/dev/null
  printf '{"at":"%s","step":"%s","version":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$step" "$version" > "$marker" 2>/dev/null || true
}

# Run swap with the body (not a path). Even with administrator privileges the user's script is never run as root
run_swap() {
  elevate=$1; admin=$2; body=$3; shift 3
  if [ "$admin" = 1 ]; then
    case "$elevate" in
      osascript)
        # Arguments go through argv. quoted form of builds the sh quoting, so symbols in the body or paths do not break
        osascript \
          -e 'on run argv' \
          -e 'set c to "/bin/sh -c " & quoted form of (item 1 of argv) & " sh swap"' \
          -e 'repeat with i from 2 to count of argv' \
          -e 'set c to c & " " & quoted form of (item i of argv)' \
          -e 'end repeat' \
          -e 'do shell script c with administrator privileges' \
          -e 'end run' \
          "$body" "$@"
        ;;
      sudo) sudo -n /bin/sh -c "$body" sh swap "$@" ;;
      *) echo "administrator privileges are required" >&2; return 1 ;;
    esac
  else
    /bin/sh -c "$body" sh swap "$@"
  fi
}

do_main() {
  pid=$1; staged=$2; target=$3; legacy=$4; marker=$5; record=$6; user=$7; group=$8; elevate=$9; version=${10}; req=${11}; work=${12}
  body=${PLEIAD_BRIDGE_BODY:-}
  [ -n "$body" ] || exit 2

  # Wait for the running version to exit. If it never does (stuck), do nothing and end
  waited=0
  while kill -0 "$pid" 2>/dev/null; do
    waited=$((waited + 1))
    [ "$waited" -le "$WAIT_SECONDS" ] || exit 0
    sleep 1
  done

  # Prepare the legacy folder and clear the previous old version here, with the user's own privileges (the administrator step never deletes in the user's tree)
  if ! { mkdir -p "$legacy" && chmod 700 "$legacy" && rm -rf "$legacy/$APP_NAME"; } 2>/dev/null; then
    write_marker "$marker" swap "$version"
    open -n "$target" >/dev/null 2>&1 || true
    exit 1
  fi

  admin=0
  if needs_admin "$target" "$user"; then admin=1; fi
  err=$(run_swap "$elevate" "$admin" "$body" "$staged" "$target" "$legacy" "$user" "$group" "$req" "$version" "$work" 2>&1)
  status=$?

  if [ "$status" -eq 0 ]; then
    rm -rf "$staged"
    rm -f "$record"
  else
    # swap has already rolled back. A declined confirmation (osascript error (-128)) and a swap or verification failure get different guidance
    case "$err" in
      *"(-128)"*) step=cancelled ;;
      *)
        if [ ! -e "$target" ]; then step=restore
        elif [ "$status" -eq 10 ]; then step=verify
        else step=swap
        fi
        ;;
    esac
    write_marker "$marker" "$step" "$version"
    # When the target exists (still the old version) the in-progress record is not needed. Otherwise keep it for the startup recovery
    if [ -e "$target" ]; then rm -f "$record"; fi
    # The staged app is removed in every case. Trying again downloads it again
    rm -rf "$staged"
  fi
  open -n "$target" >/dev/null 2>&1 || true
  exit "$status"
}

mode=${1:-}
[ -n "$mode" ] || exit 2
shift
case "$mode" in
  main) [ "$#" -ge 12 ] || exit 2; do_main "$@" ;;
  swap) [ "$#" -ge 8 ] || exit 2; do_swap "$@" ;;
  *) exit 2 ;;
esac
