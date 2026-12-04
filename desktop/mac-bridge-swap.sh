#!/bin/sh
# mac の橋（desktop/mac-bridge.cjs）の入れ替え。動いている版の main が、終わる直前に切り離して起こす（detached）。
# 計画: #134 §1.3 手順 4・5。ここは「入れ替えて起こす」と「失敗したら元に戻す」だけを持つ。確かめ（署名・公証）は main が済ませてある。
#
#   main  PID STAGED TARGET LEGACY_DIR MARKER USER GROUP ELEVATE VERSION
#     PID が終わるのを待ち、入れ替えを 1 回（必要なら管理者権限で）行い、新しい版を起こす。失敗したら元に戻し、MARKER に書いて元の版を起こす。
#   swap  STAGED TARGET LEGACY_DIR USER GROUP
#     入れ替えそのもの。管理者権限で走ることがある。途中で落ちたら（失敗・シグナル）元に戻して終わる。
#
#   ELEVATE: osascript（管理者権限の確認を 1 回出す）・sudo（CI。パスワード無し）・none（権限が要るなら失敗）
set -u

WAIT_SECONDS=120
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

device_of() { stat -c %d "$1" 2>/dev/null || stat -f %d "$1" 2>/dev/null; }

copy_bundle() {
  if command -v ditto >/dev/null 2>&1; then ditto "$1" "$2"; else cp -a "$1" "$2"; fi
}

# ---------- swap ----------
do_swap() {
  staged=$1; target=$2; legacy=$3; user=$4; group=$5
  base=$(basename "$target")
  parent=$(dirname "$target")
  phase=0
  fresh=$target.bridge-new

  rollback() {
    trap - EXIT INT TERM HUP
    if [ "$phase" -ge 1 ] && [ "$phase" -lt 3 ]; then
      if [ -e "$legacy/$base" ]; then
        rm -rf "$target"
        mv "$legacy/$base" "$target"
      fi
    fi
    rm -rf "$fresh"
  }
  trap 'rollback; exit 1' INT TERM HUP
  trap 'rollback' EXIT

  mkdir -p "$legacy" || exit 1
  rm -rf "$legacy/$base" "$fresh"
  [ -d "$staged" ] || exit 1

  # 同じ場所（ボリューム）に無ければ、入れ先と同じフォルダーへ写してから入れ替える（rename で一瞬で済ませるため）
  new=$staged
  if [ "$(device_of "$staged")" != "$(device_of "$parent")" ]; then
    copy_bundle "$staged" "$fresh" || exit 1
    new=$fresh
  fi

  if [ -e "$target" ]; then
    mv "$target" "$legacy/$base" || exit 1
  fi
  phase=1
  mv "$new" "$target" || exit 1
  phase=2

  # root が入れた物（#222）を、使う人の持ち物にする。管理者権限で走ったときに効く。使う人が元から持っていれば何も変わらない
  chown -R "$user:$group" "$target" "$legacy/$base" 2>/dev/null || true
  phase=3
  if [ -x "$LSREGISTER" ]; then "$LSREGISTER" -u "$legacy/$base" >/dev/null 2>&1 || true; fi
  rm -rf "$staged" "$fresh"
  trap - EXIT INT TERM HUP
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

run_elevated() {
  mode=$1; self=$2; shift 2
  case "$mode" in
    osascript)
      # 引数は argv で渡す。AppleScript の quoted form of が sh の引用を作るので、パスの中の記号が壊れない
      osascript \
        -e 'on run argv' \
        -e 'set c to quoted form of (item 1 of argv) & " swap"' \
        -e 'repeat with i from 2 to count of argv' \
        -e 'set c to c & " " & quoted form of (item i of argv)' \
        -e 'end repeat' \
        -e 'do shell script "/bin/sh " & c with administrator privileges' \
        -e 'end run' \
        "$self" "$@"
      ;;
    sudo) sudo -n /bin/sh "$self" swap "$@" ;;
    *) return 1 ;;
  esac
}

do_main() {
  pid=$1; staged=$2; target=$3; legacy=$4; marker=$5; user=$6; group=$7; elevate=$8; version=$9
  self=$0

  # 動いている版が終わるまで待つ。終わらなければ（固まっている）何もしないで終える
  waited=0
  while kill -0 "$pid" 2>/dev/null; do
    waited=$((waited + 1))
    [ "$waited" -le "$WAIT_SECONDS" ] || exit 0
    sleep 1
  done

  if needs_admin "$target" "$user"; then
    run_elevated "$elevate" "$self" "$staged" "$target" "$legacy" "$user" "$group"
  else
    /bin/sh "$self" swap "$staged" "$target" "$legacy" "$user" "$group"
  fi
  status=$?

  if [ "$status" -ne 0 ]; then
    # swap が元に戻して終わっている。管理者権限の確認を断られた・入れ替えに失敗した、のどちらも同じ扱い
    if [ -e "$target" ]; then step=swap; else step=restore; fi
    write_marker "$marker" "$step" "$version"
    rm -rf "$staged"
  fi
  open -n "$target" >/dev/null 2>&1 || true
  exit "$status"
}

mode=${1:-}
[ -n "$mode" ] || exit 2
shift
case "$mode" in
  main) [ "$#" -ge 9 ] || exit 2; do_main "$@" ;;
  swap) [ "$#" -ge 5 ] || exit 2; do_swap "$@" ;;
  *) exit 2 ;;
esac
