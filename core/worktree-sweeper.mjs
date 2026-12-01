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
// ログ（log）: `sweep start|done <範囲>`・`sweep skip interval|busy <範囲>`・`sweep queue touched`・`sweep timeout <範囲>`（見張りが外した）・`sweep late <範囲>`（外した後に終わった）。
// 範囲は all / repo=<dir> / touched=<件数>。start と done は必ず同じ数（見張りが外したときも、その場で done を出す）
//
// 時計: 既定は単調な時計（performance.now。壁時計の巻き戻し・同期の影響を受けない）。壁時計を使うと、巻き戻った分だけ全部の片付けが止まり、
// 30 日以上戻ると setTimeout の上限（約 24.8 日）を超えて 1 ms に丸められ回り続けた。差し込まれた時計が戻っても、印を今に付け替えて待ちは最大でも 1 回分にする
//
// 見張り: 1 回の片付けが runLimitMs（既定 10 分）で終わらなければ（sweep が resolve も reject もしない）、動いている印を外して次を通す。
// 外した後に遅れて終わった片付けは、印にも次の呼び出しにも触れない（二重に走らない）。外した片付けそのものは止められないが、
// 台帳の更新は作業場所ごとの busyIds で排他なので、重なっても同じ場所を二重に消すことはない。
// log・onError が投げても、片付けの流れ（動いている印・次の呼び出し）を止めない
export const FULL_SWEEP_MIN_MS = 3 * 60_000;
export const RUN_LIMIT_MS = 10 * 60_000;
const TOUCHED_QUEUE_MAX = 100;
const REPO_MEMO_MAX = 100;
const MAX_TIMER_MS = 2 ** 31 - 1;   // これを超える遅延は setTimeout が 1 ms に丸める

const defaultTimer = (fn, ms) => { const handle = setTimeout(fn, ms); handle.unref?.(); return handle; };
const monotonicNow = () => performance.now();
/** 例外・reject を握りつぶして呼ぶ（ログ・通知の失敗で片付けの流れを止めない・未処理の reject を作らない） */
const guarded = (fn) => (...args) => {
  try {
    const result = fn(...args);
    if (result && typeof result.then === 'function') result.then(undefined, () => {});
  } catch { /* 握りつぶす */ }
};

/** sweep(args) は worktreeHost.sweep。now・setTimer・clearTimer・setWatch・clearWatch・runLimitMs は試験が差し込む（setWatch は見張り専用。後追いの setTimer とは別） */
export function createWorktreeSweeper({ sweep, log = () => {}, onError = () => {}, now = monotonicNow, fullMinMs = FULL_SWEEP_MIN_MS,
  setTimer = defaultTimer, clearTimer = clearTimeout, setWatch = defaultTimer, clearWatch = clearTimeout, runLimitMs = RUN_LIMIT_MS } = {}) {
  const say = guarded(log);
  const fail = guarded(onError);
  const minMs = Number.isFinite(fullMinMs) && fullMinMs > 0 ? fullMinMs : 0;
  let running = false;
  let fullAgain = false;
  let lastFullAt;
  let fullTimer = null;
  const repoSweptAt = new Map();
  const queuedTouched = new Map();

  function run(what, args) {
    running = true;
    let ended = false;
    let watch = null;
    // 終わらせる。見張りが先に外した片付けが後から終わっても、ここで弾く（印を戻さない・次を二重に走らせない）
    const end = (note) => {
      if (ended) return false;
      ended = true;
      if (watch !== null) { try { clearWatch(watch); } catch { /* 握りつぶす */ } watch = null; }
      running = false;
      say(`sweep done ${what}`);
      if (note) say(note);
      try { drain(); } catch (error) { fail(error); }
      return true;
    };
    say(`sweep start ${what}`);
    if (runLimitMs > 0) {
      try {
        watch = setWatch(() => {
          watch = null;
          if (ended) return;
          // i18n-ignore: サーバーのログ
          fail(new Error(`worktree sweep が ${runLimitMs} ms で終わらない: ${what}`));
          end(`sweep timeout ${what}`);
        }, Math.min(runLimitMs, MAX_TIMER_MS));
      } catch { watch = null; }
    }
    Promise.resolve().then(() => sweep(args)).then(
      () => { if (!end()) say(`sweep late ${what}`); },
      (error) => { fail(error); if (!end()) say(`sweep late ${what}`); },
    );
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
    if (running) { fullAgain = true; say('sweep skip busy all'); return; }
    const at = now();
    // 時計が戻った（印が今より先）なら、印を今に付け替える。待ちは最大でも minMs 1 回分で、戻った分だけ止まり続けない
    if (lastFullAt !== undefined && at < lastFullAt) lastFullAt = at;
    const wait = lastFullAt === undefined ? 0 : Math.min(minMs, Math.ceil(minMs - (at - lastFullAt)));
    if (wait > 0) {
      say('sweep skip interval all');
      if (!fullTimer) fullTimer = setTimer(() => { fullTimer = null; full(); }, Math.min(wait, MAX_TIMER_MS));
      return;
    }
    if (fullTimer) { clearTimer(fullTimer); fullTimer = null; }
    lastFullAt = at;
    run('all', {});
  }

  function repo(repoDir, throttleMs) {
    const what = `repo=${repoDir}`;
    const at = now();
    if (throttleMs) {
      let last = repoSweptAt.get(repoDir);
      if (last !== undefined && at < last) { last = at; repoSweptAt.set(repoDir, at); }   // 時計が戻った: 印を今に付け替える（待ちは最大でも throttleMs 1 回分）
      if (last !== undefined && at - last < throttleMs) { say(`sweep skip interval ${what}`); return; }
    }
    if (running) { say(`sweep skip busy ${what}`); return; }
    repoSweptAt.set(repoDir, at);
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
      say('sweep queue touched');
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
