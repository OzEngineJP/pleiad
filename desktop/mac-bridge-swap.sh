#!/bin/sh
# mac の橋（desktop/mac-bridge.cjs）の入れ替え。動いている版の main が、終わる直前に切り離して起こす（detached）。
# 計画: #134 §1.3 手順 4・5。ここは「写して確かめ直す」「入れ替えて起こす」「失敗したら元に戻す」を持つ。
#
# このファイルは path で走らせない。main がファイルの中身を読み、/bin/sh -c "<本文>" sh <モード> … の形で渡す（管理者権限で走る段も同じ）。
# 管理者権限で走る段が、利用者の書き換えられる script・.app をそのまま信じないため。管理者の段は、取った .app を root だけが触れる
# 一時の場所へ写し、写しに署名の確かめを通し直して、通った写しだけを入れる（do_swap）。
#
#   main  PID STAGED TARGET LEGACY_DIR MARKER RECORD USER GROUP ELEVATE VERSION REQ     （環境変数 PLEIAD_BRIDGE_BODY に本文）
#     PID が終わるのを待ち、入れ替えを 1 回（必要なら管理者権限で）行い、新しい版を起こす。失敗したら元に戻し、MARKER に書いて元の版を起こす。
#   swap  STAGED TARGET LEGACY_DIR USER GROUP REQ
#     入れ替えそのもの。管理者権限で走ることがある。途中で落ちたら（失敗・シグナル）元に戻して終わる。
#
#   ELEVATE: osascript（管理者権限の確認を 1 回出す）・sudo（CI。パスワード無し）・none（権限が要るなら失敗）
#   REQ: 署名の要件（codesign -R=）。空なら入れない
#   終了コード（swap）: 0 成功 / 10 署名の確かめが通らない / 11 前提が崩れている（symlink・名前・置き場） / 1 そのほか
set -u

WAIT_SECONDS=120
APP_NAME=Pleiad.app
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
CODESIGN=/usr/bin/codesign
SPCTL=/usr/sbin/spctl
DITTO=/usr/bin/ditto
# 試験が本物の codesign・spctl の代わりに身代わりを差し込む・待ち時間を縮めるための口。root では効かせない（管理者の段の環境を信じない）
if [ "$(id -u)" != 0 ]; then
  CODESIGN=${PLEIAD_BRIDGE_CODESIGN:-$CODESIGN}
  SPCTL=${PLEIAD_BRIDGE_SPCTL:-$SPCTL}
  WAIT_SECONDS=${PLEIAD_BRIDGE_WAIT:-$WAIT_SECONDS}
fi

device_of() { stat -c %d "$1" 2>/dev/null || stat -f %d "$1" 2>/dev/null; }
owner_of() { stat -c %U "$1" 2>/dev/null || stat -f %Su "$1" 2>/dev/null; }

copy_bundle() {
  if [ -x "$DITTO" ]; then "$DITTO" "$1" "$2"; else cp -a "$1" "$2"; fi
}

# 署名の確かめ 3 本（desktop/mac-bridge.cjs の verifyCommands と同じ）。全部通らなければ失敗
verify_bundle() {
  bundle=$1; req=$2
  "$CODESIGN" --verify --deep --strict "$bundle" || return 1
  "$CODESIGN" --verify "-R=$req" "$bundle" || return 1
  "$SPCTL" -a -t exec -vv "$bundle" || return 1
  return 0
}

# 旧い版の置き場（利用者の持ち物）が、実在する本物のフォルダーで、親も symlink でなく、使う人の持ち物か。管理者の段が別の場所へ書かないため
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
  staged=$1; target=$2; legacy=$3; user=$4; group=$5; req=$6
  [ -n "$req" ] || exit 11
  [ "$(basename "$target")" = "$APP_NAME" ] || exit 11
  [ -d "$staged" ] && [ ! -L "$staged" ] || exit 11
  [ -d "$target" ] && [ ! -L "$target" ] || exit 11
  parent=$(dirname "$target")
  [ -d "$parent" ] && [ -w "$parent" ] || exit 11
  check_legacy "$legacy" "$user" || exit 11

  # root（または使う人）だけが触れる一時の場所を、入れ先と同じフォルダーに作る（同じボリュームなので rename で一瞬で済む）
  work=$(mktemp -d "$parent/.$APP_NAME.bridge.XXXXXX") || exit 1
  chmod 700 "$work" || { rm -rf "$work"; exit 1; }
  phase=0

  rollback() {
    trap - EXIT INT TERM HUP
    restored=1
    # phase を最初の mv の前に 1 にしてあるので、mv の最中のシグナルでも、動かした後なら old.app がここに残り、必ず戻せる
    if [ "$phase" -ge 1 ] && [ -e "$work/old.app" ]; then
      rm -rf "$target"
      mv "$work/old.app" "$target" || restored=0
    fi
    # 戻せなかったときは、旧い版を含む一時の場所を消さない
    [ "$restored" = 1 ] && rm -rf "$work"
    return 0
  }
  trap 'rollback; exit 1' INT TERM HUP
  trap 'rollback' EXIT

  # 取った .app を写し、写しを確かめ直す（取ってから時間がたち、利用者が書き換えられる場所にあったので、元は信じない）
  copy_bundle "$staged" "$work/$APP_NAME" || exit 1
  if [ "$(id -u)" = 0 ]; then chown -R -h 0:0 "$work/$APP_NAME" || exit 1; fi
  verify_bundle "$work/$APP_NAME" "$req" || exit 10

  phase=1
  mv "$target" "$work/old.app" || exit 1
  mv "$work/$APP_NAME" "$target" || exit 1
  phase=2

  # root が入れた物（#222）を、使う人の持ち物にする。管理者権限で走ったときに効く。対象は root が作った入れ先と、まだ一時の場所にある旧い版だけ
  chown -R -h "$user:$group" "$target" "$work/old.app" 2>/dev/null || true
  # 旧い版を、使う人の置き場へ。直前にもう一度置き場を確かめる（root が別の場所へ書かないため。rm は使わず、無い名前への rename だけ）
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

# 本文（path ではない）を渡して swap を走らせる。管理者権限のときも、利用者が書き換えられる script を root で走らせない
run_swap() {
  elevate=$1; admin=$2; body=$3; shift 3
  if [ "$admin" = 1 ]; then
    case "$elevate" in
      osascript)
        # 引数は argv で渡す。AppleScript の quoted form of が sh の引用を作るので、本文・パスの中の記号が壊れない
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
  pid=$1; staged=$2; target=$3; legacy=$4; marker=$5; record=$6; user=$7; group=$8; elevate=$9; version=${10}; req=${11}
  body=${PLEIAD_BRIDGE_BODY:-}
  [ -n "$body" ] || exit 2

  # 動いている版が終わるまで待つ。終わらなければ（固まっている）何もしないで終える
  waited=0
  while kill -0 "$pid" 2>/dev/null; do
    waited=$((waited + 1))
    [ "$waited" -le "$WAIT_SECONDS" ] || exit 0
    sleep 1
  done

  # 旧い版の置き場の用意と、前の旧い版の片付けは、使う人の権限のここで済ませる（管理者の段は、利用者の木を消さない）
  if ! { mkdir -p "$legacy" && chmod 700 "$legacy" && rm -rf "$legacy/$APP_NAME"; } 2>/dev/null; then
    write_marker "$marker" swap "$version"
    open -n "$target" >/dev/null 2>&1 || true
    exit 1
  fi

  admin=0
  if needs_admin "$target" "$user"; then admin=1; fi
  err=$(run_swap "$elevate" "$admin" "$body" "$staged" "$target" "$legacy" "$user" "$group" "$req" 2>&1)
  status=$?

  if [ "$status" -eq 0 ]; then
    rm -rf "$staged"
    rm -f "$record"
  else
    # swap が元に戻して終わっている。確認を断られた（osascript の -128）のと、入れ替え・確かめの失敗は、案内を分ける
    case "$err" in
      *"-128"*) step=cancelled ;;
      *)
        if [ ! -e "$target" ]; then step=restore
        elif [ "$status" -eq 10 ]; then step=verify
        else step=swap
        fi
        ;;
    esac
    write_marker "$marker" "$step" "$version"
    # 入れ先に何かある（旧い版のまま）なら、入れ替え中の記録は要らない。無ければ、起動時の復元のために残す
    if [ -e "$target" ]; then rm -f "$record"; fi
    # 断られただけなら、取った .app は残す（もう一度の入れ替えで使える）
    if [ "$step" != cancelled ]; then rm -rf "$staged"; fi
  fi
  open -n "$target" >/dev/null 2>&1 || true
  exit "$status"
}

mode=${1:-}
[ -n "$mode" ] || exit 2
shift
case "$mode" in
  main) [ "$#" -ge 11 ] || exit 2; do_main "$@" ;;
  swap) [ "$#" -ge 6 ] || exit 2; do_swap "$@" ;;
  *) exit 2 ;;
esac
