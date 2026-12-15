# GitHub の Linux 実行機で、担当する範囲を別々の作業場所に分けて同時に試す。
# 呼び出し元で run_shard <通し番号> <全分割数> を定義する。
parallel_shards() {
  local machine=$1 machines=$2 workers=$3
  local root i pid result=0
  local -a dirs=("$GITHUB_WORKSPACE") pids=()
  root=$(mktemp -d "$RUNNER_TEMP/shards.XXXXXXXX")
  # 試験が書いたファイルを後の組が引き継がないよう、開始前に全部コピーする。
  for ((i=1; i<workers; ++i)); do
    cp -a "$GITHUB_WORKSPACE" "$root/$i"
    dirs+=("$root/$i")
  done
  for i in "${!dirs[@]}"; do
    (
      cd "${dirs[$i]}"
      run_shard "$(((machine - 1) * workers + i + 1))" "$((machines * workers))"
    ) &
    pids+=("$!")
  done
  # wait に複数の PID を渡すと、最後の成功で途中の失敗が隠れる。
  for pid in "${pids[@]}"; do
    wait "$pid" || result=1
  done
  return "$result"
}
