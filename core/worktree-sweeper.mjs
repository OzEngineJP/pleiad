// worktree の自動の片付けを「いつ・どの範囲で」走らせるか（core/server.mjs が結線する。片付けそのものは core/worktree-host.mjs の sweep）。
//
// 片付けは 1 つの作業場所ごとに git を数本起こす。Windows は子プロセスの起動が主スレッドを止める（本番の計測: 36 分で起動 4,610 本のうち
// 片付けが 74%）ので、走らせる回数と範囲を絞る。呼び出しの種類:
//   - touched: ターンの終わり。そのターンが触った作業場所だけ（worktree-host の sweep の touched）。ほとんどのターンは台帳に当たらず、git も起こさない
//   - repoDir: パネルを開いたとき。そのリポジトリの分だけ。throttleMs の間は 1 回まで（リポジトリごと）
//   - 引数なし（全部）: 起動の後・委譲の完了。fullMinMs（既定 3 分）に 1 回まで。間に届いたものは捨てずに、間隔が空いた時点で 1 回にまとめて走らせる
//
// 全部の片付けの間隔に下限を置く理由: ターンの終わりごとに全部を見ていたのが起動の大半だった。取り込み済み・変更なしを消すのは遅れても害がなく
// （消し過ぎない側）、見つけるのは起動・パネル・委譲の完了・触ったターンで足りる。委譲の完了が続けて起きても全部を見直すのは 3 分に 1 回で済む。
// 試験・手元の確かめは AGENT_HOST_WORKTREE_FULL_SWEEP_MS=0 で毎回にできる。
//
// 重ならない: 片付けの最中に届いた呼び出しは、touched は覚えて終わった後に 1 回にまとめて走らせ、全部は終わった後にもう 1 回（間隔の下限の中で）、
// repoDir は捨てる（パネルを開くたびの呼び出しなので、やり直しの印は立てない）。
// ログ（log）: `sweep start|done <範囲>`・`sweep skip interval|busy <範囲>`・`sweep queue touched`。範囲は all / repo=<dir> / touched=<件数>
export const FULL_SWEEP_MIN_MS = 3 * 60_000;
const TOUCHED_QUEUE_MAX = 100;
const REPO_MEMO_MAX = 100;

const defaultTimer = (fn, ms) => { const handle = setTimeout(fn, ms); handle.unref?.(); return handle; };

/** sweep(args) は worktreeHost.sweep。now・setTimer・clearTimer は試験が差し込む */
export function createWorktreeSweeper({ sweep, log = () => {}, onError = () => {}, now = Date.now, fullMinMs = FULL_SWEEP_MIN_MS,
  setTimer = defaultTimer, clearTimer = clearTimeout } = {}) {
  let running = false;
  let fullAgain = false;
  let lastFullAt;
  let fullTimer = null;
  const repoSweptAt = new Map();
  const queuedTouched = new Map();

  function run(what, args) {
    running = true;
    log(`sweep start ${what}`);
    Promise.resolve().then(() => sweep(args)).catch(onError).finally(() => { running = false; log(`sweep done ${what}`); drain(); });
  }

  function drain() {
    if (queuedTouched.size) {
      const touched = [...queuedTouched.values()];
      queuedTouched.clear();
      run(`touched=${touched.length}`, { touched });
    } else if (fullAgain) {
      fullAgain = false;
      full();
    }
  }

  function full() {
    if (running) { fullAgain = true; log('sweep skip busy all'); return; }
    const wait = lastFullAt === undefined ? 0 : Math.ceil(fullMinMs - (now() - lastFullAt));
    if (wait > 0) {
      log('sweep skip interval all');
      if (!fullTimer) fullTimer = setTimer(() => { fullTimer = null; full(); }, wait);
      return;
    }
    if (fullTimer) { clearTimer(fullTimer); fullTimer = null; }
    lastFullAt = now();
    run('all', {});
  }

  function repo(repoDir, throttleMs) {
    const what = `repo=${repoDir}`;
    if (throttleMs) {
      const last = repoSweptAt.get(repoDir);
      if (last !== undefined && now() - last < throttleMs) { log(`sweep skip interval ${what}`); return; }
    }
    if (running) { log(`sweep skip busy ${what}`); return; }
    repoSweptAt.set(repoDir, now());
    if (repoSweptAt.size > REPO_MEMO_MAX) repoSweptAt.delete(repoSweptAt.keys().next().value);
    run(what, { repoDir });
  }

  function touched(list) {
    const places = list.filter(place => place && (place.sessionId || place.cwd));
    if (!places.length) return;
    if (running) {
      for (const place of places) {
        queuedTouched.set(`${place.sessionId ?? ''}|${place.cwd ?? ''}`, place);
        if (queuedTouched.size > TOUCHED_QUEUE_MAX) queuedTouched.delete(queuedTouched.keys().next().value);
      }
      log('sweep queue touched');
      return;
    }
    run(`touched=${places.length}`, { touched: places });
  }

  return {
    /** touched: [{ sessionId, cwd }]（ターンの終わり）/ repoDir・throttleMs（パネル）/ 何も渡さない（全部） */
    sweepSoon({ repoDir = null, throttleMs = 0, touched: places = null } = {}) {
      if (places) touched(places);
      else if (repoDir) repo(repoDir, throttleMs);
      else full();
    },
    /** 試験用: 動いているか */
    isRunning: () => running,
  };
}
