#!/bin/sh
# Swap step of the mac bridge (desktop/mac-bridge.cjs). The running version's main detaches this and exits.
# Plan: #134 section 1.3, steps 4 and 5. This file copies and re-verifies, swaps and relaunches, and rolls back on failure.
#
# NOTE: this file is never run by path. main reads the text and passes it as /bin/sh -c "<body>" sh <mode> ...
# The body must stay ASCII only because it is passed as one shell argument.
# It copies the staged .app into a work folder, re-verifies the copy, and installs only the verified copy (do_swap).
# It never elevates: targets that need administrator privileges are refused before the zip is downloaded (desktop/mac-bridge.cjs).
# needs_admin below is only a last-minute guard against a change after that check.
#
#   main  PID STAGED TARGET LEGACY_DIR MARKER RECORD USER VERSION REQ WORK   (the body is also in env PLEIAD_BRIDGE_BODY)
#     Waits for PID to exit, swaps once, launches the new version.
#     On failure it rolls back, writes MARKER, and launches the old version.
#   swap  STAGED TARGET LEGACY_DIR USER REQ VERSION WORK
#     The swap itself. If it fails midway (error or signal) it restores the old version and ends.
#
#   REQ: code signing requirement (codesign -R=). Empty means do not install
#   VERSION: the expected CFBundleShortVersionString of the new app. A different version in the copy is refused
#   WORK: the work folder path, chosen by main and recorded in the in-progress record. It must be a new direct child of the
#         TARGET folder named .Pleiad.app.bridge.<suffix> (suffix: 6-32 letters or digits). swap creates it (mode 700) and fails
#         if it already exists. TARGET must be /Applications/Pleiad.app or <user's home>/Applications/Pleiad.app.
#   Exit codes (swap): 0 ok | 10 verification failed (signature, version, setuid/setgid) | 11 precondition broken (symlink, name, folder) | 1 other
set -u

PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
LC_ALL=C
export LC_ALL

WAIT_SECONDS=120
APP_NAME=Pleiad.app
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
CODESIGN=/usr/bin/codesign
SPCTL=/usr/sbin/spctl
DITTO=/usr/bin/ditto
PLISTBUDDY=/usr/libexec/PlistBuddy
# Test hooks: stand-ins for codesign, spctl and PlistBuddy, a shorter wait, extra PATH entries, and the user's home folder.
# Ignored as root (no test hook is trusted when the script is run outside its normal user step)
if [ "$(id -u)" != 0 ]; then
  CODESIGN=${PLEIAD_BRIDGE_CODESIGN:-$CODESIGN}
  SPCTL=${PLEIAD_BRIDGE_SPCTL:-$SPCTL}
  PLISTBUDDY=${PLEIAD_BRIDGE_PLISTBUDDY:-$PLISTBUDDY}
  WAIT_SECONDS=${PLEIAD_BRIDGE_WAIT:-$WAIT_SECONDS}
  [ -z "${PLEIAD_BRIDGE_PATH:-}" ] || PATH=$PLEIAD_BRIDGE_PATH:$PATH
fi

device_of() { stat -c %d "$1" 2>/dev/null || stat -f %d "$1" 2>/dev/null; }
owner_of() { stat -c %U "$1" 2>/dev/null || stat -f %Su "$1" 2>/dev/null; }
mode_of() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1" 2>/dev/null; }

# The home folder of USER (the only place besides /Applications the app may live)
home_of() {
  if [ "$(id -u)" != 0 ] && [ -n "${PLEIAD_BRIDGE_HOME:-}" ]; then printf '%s' "$PLEIAD_BRIDGE_HOME"; return 0; fi
  h=$(dscl . -read "/Users/$1" NFSHomeDirectory 2>/dev/null | sed -n 's/^NFSHomeDirectory: //p')
  [ -n "$h" ] || h=$(getent passwd "$1" 2>/dev/null | cut -d: -f6)
  printf '%s' "$h"
}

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

# True when the tree holds a setuid or setgid entry. A signed, legitimate .app needs neither.
# If find itself fails the answer is unknown, and unknown counts as found (the caller refuses)
has_setid() {
  found=$(find "$1" \( -perm -4000 -o -perm -2000 \) -print 2>/dev/null) || return 0
  [ -n "$found" ]
}

# The legacy folder (the user's) must be a real folder, its parent must not be a symlink, both must belong to the user.
# This keeps the swap from writing somewhere else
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
  staged=$1; target=$2; legacy=$3; user=$4; req=$5; version=$6; work=$7
  [ -n "$req" ] || exit 11
  [ -n "$version" ] || exit 11
  [ "$(basename "$target")" = "$APP_NAME" ] || exit 11
  [ -d "$staged" ] && [ ! -L "$staged" ] || exit 11
  [ -d "$target" ] && [ ! -L "$target" ] || exit 11
  parent=$(dirname "$target")
  [ -d "$parent" ] && [ -w "$parent" ] || exit 11
  check_legacy "$legacy" "$user" || exit 11
  # The work folder must be a direct child of the target folder named .Pleiad.app.bridge.<suffix>, the suffix being 6-32 letters or digits
  # (the same shape main picks). The target must be the app in /Applications or in the user's own Applications folder
  case "$work" in
    "$parent"/.$APP_NAME.bridge.?*) ;;
    *) exit 11 ;;
  esac
  rest=${work#"$parent"/}
  case "$rest" in
    */*) exit 11 ;;
  esac
  suffix=${rest#.$APP_NAME.bridge.}
  case "$suffix" in
    *[!A-Za-z0-9]*) exit 11 ;;
  esac
  [ "${#suffix}" -ge 6 ] && [ "${#suffix}" -le 32 ] || exit 11
  home=$(home_of "$user")
  case "$target" in
    /Applications/$APP_NAME) ;;
    *) [ -n "$home" ] && [ "$target" = "$home/Applications/$APP_NAME" ] || exit 11 ;;
  esac

  # Remove work folders left by an earlier run that was killed. Only a real folder owned by whoever runs this step, mode 700,
  # holding nothing but old.app and Pleiad.app (anything else is not ours: leave it)
  me=$(id -un)
  for d in "$parent"/.$APP_NAME.bridge.*; do
    [ "$d" = "$work" ] && continue
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    [ "$(owner_of "$d")" = "$me" ] || continue
    [ "$(mode_of "$d")" = 700 ] || continue
    ours=1
    for e in "$d"/* "$d"/.[!.]* "$d"/..?*; do
      [ -e "$e" ] || [ -L "$e" ] || continue
      case "${e##*/}" in old.app|"$APP_NAME") ;; *) ours=0 ;; esac
    done
    [ "$ours" = 1 ] || continue
    rm -rf "$d"
  done

  # Create the work folder in the target folder (same volume, so rename is instant). It must not exist yet; nothing is removed if it does.
  # umask 077 makes it mode 700 at creation (no chmod, which would follow a symlink)
  (umask 077; mkdir "$work") || exit 1
  phase=0

  # The work folder must still be a real folder, not a symlink, owned by whoever runs this step, mode 700. Checked before every step that uses it
  check_work() {
    [ -d "$work" ] && [ ! -L "$work" ] || return 1
    [ "$(owner_of "$work")" = "$me" ] || return 1
    [ "$(mode_of "$work")" = 700 ] || return 1
    return 0
  }

  rollback() {
    trap - EXIT INT TERM HUP
    restored=1
    # phase is set to 1 before the first mv, so a signal during the mv still finds old.app here and can put it back
    if [ "$phase" -ge 1 ] && [ -e "$work/old.app" ]; then
      if check_work; then
        # Move what sits at the target into the work folder first, and delete it there (never delete in the target folder itself)
        if [ -e "$target" ] || [ -L "$target" ]; then mv "$target" "$work/new.app" || restored=0; fi
        if [ "$restored" = 1 ]; then mv "$work/old.app" "$target" || restored=0; fi
      else
        restored=0
      fi
    fi
    # when the old version could not be put back (or the work folder is not ours any more), keep the work folder
    if [ "$restored" = 1 ] && check_work; then rm -rf "$work"; fi
    return 0
  }
  trap 'rollback; exit 1' INT TERM HUP
  trap 'rollback' EXIT

  # Copy the staged .app and verify the copy (the staged one sat in a user-writable place for a while, so it is not trusted)
  check_work || exit 11
  copy_bundle "$staged" "$work/$APP_NAME" || exit 1
  check_work || exit 11
  if has_setid "$work/$APP_NAME"; then exit 10; fi
  check_work || exit 11
  # If the work folder was swapped while the checks ran, the result says nothing about the copy: report the tampering (11) before a failed check (10)
  verified=1
  verify_bundle "$work/$APP_NAME" "$req" || verified=0
  if [ "$verified" = 1 ]; then check_version "$work/$APP_NAME" "$version" || verified=0; fi
  check_work || exit 11
  [ "$verified" = 1 ] || exit 10

  # The legacy folder must still be fine before anything is moved (a failure here changes nothing)
  check_legacy "$legacy" "$user" || exit 11

  check_work || exit 11
  phase=1
  mv "$target" "$work/old.app" || exit 1
  check_work || exit 11
  mv "$work/$APP_NAME" "$target" || exit 1
  phase=2

  # Check the legacy folder again just before the last mv (no rm is used: only a rename to a name that does not exist)
  check_legacy "$legacy" "$user" || exit 11
  check_work || exit 11
  mv "$work/old.app" "$legacy/$APP_NAME" || exit 1
  phase=3
  trap - EXIT INT TERM HUP
  if [ -x "$LSREGISTER" ]; then "$LSREGISTER" -u "$legacy/$APP_NAME" >/dev/null 2>&1 || true; fi
  if check_work; then rm -rf "$work"; fi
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

# Run swap with the body (not a path). It never elevates
run_swap() {
  body=$1; shift
  /bin/sh -c "$body" sh swap "$@"
}

do_main() {
  pid=$1; staged=$2; target=$3; legacy=$4; marker=$5; record=$6; user=$7; version=$8; req=$9; work=${10}
  body=${PLEIAD_BRIDGE_BODY:-}
  [ -n "$body" ] || exit 2

  # Wait for the running version to exit. If it never does (stuck), do nothing and end
  waited=0
  while kill -0 "$pid" 2>/dev/null; do
    waited=$((waited + 1))
    [ "$waited" -le "$WAIT_SECONDS" ] || exit 0
    sleep 1
  done

  admin_stop=
  if needs_admin "$target" "$user"; then
    # Never elevate. main normally refuses this target before downloading; this is only the last-minute guard.
    # It runs before anything is touched: nothing is prepared or removed for a swap that will not happen.
    # The marker says "admin" (not "swap"): the next start shows the DMG guidance for administrator targets,
    # not the "the update failed and was rolled back" message, because nothing was tried.
    err="administrator privileges are required"
    status=11
    admin_stop=1
  else
    # Prepare the legacy folder and clear the previous old version here, with the user's own privileges
    if ! { mkdir -p "$legacy" && chmod 700 "$legacy" && rm -rf "$legacy/$APP_NAME"; } 2>/dev/null; then
      write_marker "$marker" swap "$version"
      open -n "$target" >/dev/null 2>&1 || true
      exit 1
    fi
    err=$(run_swap "$body" "$staged" "$target" "$legacy" "$user" "$req" "$version" "$work" 2>&1)
    status=$?
  fi

  if [ "$status" -eq 0 ]; then
    rm -rf "$staged"
    rm -f "$record"
  else
    # swap has already rolled back. Keep the old cancelled classification for markers written by versions before the elevation step was removed
    case "$err" in
      *"(-128)"*) step=cancelled ;;
      *)
        if [ -n "$admin_stop" ]; then step=admin
        elif [ ! -e "$target" ]; then step=restore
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
  main) [ "$#" -ge 10 ] || exit 2; do_main "$@" ;;
  swap) [ "$#" -ge 7 ] || exit 2; do_swap "$@" ;;
  *) exit 2 ;;
esac
