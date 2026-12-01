// worktree の自動の片付けを「いつ・どの範囲で」走らせるか（core/worktree-sweeper.mjs）。
// ターンの終わりは触った作業場所だけ・パネルはリポジトリごとの間隔・全部は下限の間隔に 1 回（間に届いた分は 1 回にまとめて、捨てずに後で走らせる）・重ならない。
// 部品は偽の sweep・時計・タイマーで、待ちのための固定の sleep は使わない（終わりは sweep が返す Promise を手で解く）。
import { createWorktreeSweeper, FULL_SWEEP_MIN_MS } from '../../core/worktree-sweeper.mjs';

export const name = 'worktree-sweeper';
export const title = 'worktree の片付けの走らせ方: ターンの終わりは触った場所だけ・全部の間隔の下限と後追いの 1 回・パネルの間隔・重ならない・まとめて 1 回（偽の時計）';

function harness(extra = {}) {
  let clock = 1_000_000;
  const calls = [];
  const logs = [];
  const errors = [];
  const pending = [];
  const timers = [];
  const sweeper = createWorktreeSweeper({
    sweep: args => { calls.push(args); return new Promise((resolve, reject) => pending.push({ resolve, reject })); },
    log: line => logs.push(line),
    onError: e => errors.push(String(e?.message ?? e)),
    now: () => clock,
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: timer => { timer.cleared = true; },
    ...extra,
  });
  // 走っている片付けを 1 つ終える（finally の後ろの then まで進める）
  const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const finish = async (error) => {
    await tick();   // sweep は microtask の中で呼ばれる
    const job = pending.shift();
    if (error) job.reject(error); else job.resolve([]);
    await tick();
  };
  return { sweeper, calls, logs, errors, pending, timers, finish, tick, advance: ms => { clock += ms; }, clock: () => clock };
}

export default async function (t) {
  t.ok('下限の既定は 3 分', FULL_SWEEP_MIN_MS === 3 * 60_000);

  // ---- ターンの終わり（touched）: 触った場所だけ・全部は走らせない
  {
    const h = harness();
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1', cwd: '/w/a' }] });
    await h.tick();
    t.ok('ターンの終わり: touched だけを渡して走らせる（全部ではない）', h.calls.length === 1 && h.calls[0].touched?.length === 1 && h.calls[0].touched[0].sessionId === 's1'
      && h.calls[0].repoDir === undefined && h.logs.includes('sweep start touched=1'), JSON.stringify({ calls: h.calls, logs: h.logs }));
    await h.finish();
    t.ok('終わったら done が出て、動いていない', h.logs.includes('sweep done touched=1') && !h.sweeper.isRunning());
    h.sweeper.sweepSoon({ touched: [] });
    h.sweeper.sweepSoon({ touched: [null, {}] });
    await h.tick();
    t.ok('触った場所が空・中身が無いなら何も走らせない', h.calls.length === 1, JSON.stringify(h.calls));
  }

  // ---- 片付けの最中に届いた touched は覚えて、終わった後に 1 回にまとめる（同じ会話・場所は重ねない）
  {
    const h = harness();
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1', cwd: '/w/a' }] });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's2', cwd: '/w/b' }] });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's2', cwd: '/w/b' }] });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's3', cwd: '/w/c' }] });
    await h.tick();
    t.ok('最中に届いた touched は、すぐには走らせず queue に積む', h.calls.length === 1 && h.logs.filter(l => l === 'sweep queue touched').length === 3, JSON.stringify(h.logs));
    await h.finish();
    t.ok('終わった後に、積んだ分を 1 回にまとめて走らせる（同じ会話・場所は 1 件）', h.calls.length === 2 && h.calls[1].touched.map(p => p.sessionId).join() === 's2,s3', JSON.stringify(h.calls));
    await h.finish();
    t.ok('まとめた分が終われば止まる（もう走らない）', h.calls.length === 2 && !h.sweeper.isRunning());
  }

  // ---- 全部: 下限・後追いの 1 回
  {
    const h = harness({ fullMinMs: 180_000 });
    h.sweeper.sweepSoon();
    await h.tick();
    t.ok('全部の最初の 1 回はすぐ走る（起動の後）', h.calls.length === 1 && h.calls[0].touched === undefined && h.calls[0].repoDir === undefined && h.logs.includes('sweep start all'));
    await h.finish();
    h.advance(10_000);
    h.sweeper.sweepSoon();
    h.advance(1_000);
    h.sweeper.sweepSoon();
    await h.tick();
    t.ok('下限の中に届いた全部は走らせない（interval）', h.calls.length === 1 && h.logs.filter(l => l === 'sweep skip interval all').length === 2, JSON.stringify(h.logs));
    t.ok('捨てずに、残りの時間だけ待つタイマーを 1 つだけ置く', h.timers.length === 1 && h.timers[0].ms === 180_000 - 10_000 && !h.timers[0].cleared, JSON.stringify(h.timers.map(x => x.ms)));
    h.advance(169_000);
    h.timers[0].fn();
    await h.tick();
    t.ok('間隔が空いたらタイマーが 1 回にまとめて走らせる', h.calls.length === 2 && h.calls[1].repoDir === undefined && h.calls[1].touched === undefined, JSON.stringify(h.calls));
    await h.finish();
    h.advance(180_000);
    h.sweeper.sweepSoon();
    await h.tick();
    t.ok('下限が過ぎていれば、次の全部もすぐ走る', h.calls.length === 3);
    await h.finish();
  }

  // ---- 全部が最中に届いた: 終わった後に 1 回（下限の中なら後ろへ）
  {
    const h = harness({ fullMinMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
    h.sweeper.sweepSoon();
    await h.tick();
    t.ok('最中の全部は busy で飛ばし、やり直しの印を立てる', h.calls.length === 1 && h.logs.includes('sweep skip busy all'));
    await h.finish();
    t.ok('終わった後に、全部を 1 回だけやり直す', h.calls.length === 2 && h.calls[1].touched === undefined && h.logs.includes('sweep start all'), JSON.stringify(h.calls));
    await h.finish();
    t.ok('やり直しは 1 回だけ（その後は走らない）', h.calls.length === 2);
  }
  {
    const h = harness({ fullMinMs: 180_000 });
    h.sweeper.sweepSoon();
    await h.tick();
    h.sweeper.sweepSoon();
    await h.finish();
    t.ok('最中に届いた全部が、下限の中なら、すぐにはやり直さずタイマーに回る', h.calls.length === 1 && h.timers.length === 1 && h.logs.includes('sweep skip interval all'), JSON.stringify({ calls: h.calls, logs: h.logs }));
  }
  {
    const h = harness({ fullMinMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's2' }] });
    h.sweeper.sweepSoon();
    await h.finish();
    t.ok('積んだ touched が先、全部のやり直しはその後', h.calls.length === 2 && h.calls[1].touched?.length === 1, JSON.stringify(h.calls));
    await h.finish();
    t.ok('touched の後に、全部のやり直しが走る', h.calls.length === 3 && h.calls[2].touched === undefined, JSON.stringify(h.calls));
    await h.finish();
  }

  // ---- パネル（repoDir）: リポジトリごとの間隔・最中は捨てる・全部の間隔には数えない
  {
    const h = harness({ fullMinMs: 180_000 });
    h.sweeper.sweepSoon({ repoDir: '/r/a', throttleMs: 300_000 });
    await h.tick();
    t.ok('パネル: そのリポジトリの分だけ走らせる', h.calls.length === 1 && h.calls[0].repoDir === '/r/a' && h.logs.includes('sweep start repo=/r/a'));
    await h.finish();
    h.advance(1_000);
    h.sweeper.sweepSoon({ repoDir: '/r/a', throttleMs: 300_000 });
    h.sweeper.sweepSoon({ repoDir: '/r/b', throttleMs: 300_000 });
    await h.tick();
    t.ok('同じリポジトリは間隔の中なら飛ばし、別のリポジトリは走らせる', h.calls.length === 2 && h.calls[1].repoDir === '/r/b' && h.logs.includes('sweep skip interval repo=/r/a'), JSON.stringify(h.logs));
    h.sweeper.sweepSoon({ repoDir: '/r/c', throttleMs: 300_000 });
    t.ok('片付けの最中のパネルは捨てる（busy。やり直しの印は立てない）', h.logs.includes('sweep skip busy repo=/r/c') && h.timers.length === 0);
    await h.finish();
    t.ok('捨てた分は後から走らない', h.calls.length === 2);
    h.advance(300_000);
    h.sweeper.sweepSoon({ repoDir: '/r/a', throttleMs: 300_000 });
    await h.tick();
    t.ok('間隔が過ぎたらまた走る', h.calls.length === 3 && h.calls[2].repoDir === '/r/a');
    await h.finish();
    h.sweeper.sweepSoon();
    await h.tick();
    t.ok('パネルの片付けは全部の間隔には数えない（全部の最初の 1 回は走る）', h.calls.length === 4 && h.calls[3].repoDir === undefined && h.calls[3].touched === undefined);
    await h.finish();
  }

  // ---- 失敗しても止まらない（onError に渡し、動いている印を戻す）
  {
    const h = harness({ fullMinMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
    await h.finish(new Error('boom'));
    t.ok('失敗は onError へ渡し、done を出して止まる', h.errors.join() === 'boom' && h.logs.includes('sweep done touched=1') && !h.sweeper.isRunning());
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's2' }] });
    await h.tick();
    t.ok('失敗の後も次が走る', h.calls.length === 2);
    await h.finish();
  }

  // ---- start と done の数が合う（server-git-panel-load が数える形）
  {
    const h = harness({ fullMinMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's2' }] });
    h.sweeper.sweepSoon();
    await h.tick();
    while (h.pending.length) await h.finish();
    const starts = h.logs.filter(l => / ?sweep start /.test(` ${l}`)).length, dones = h.logs.filter(l => / ?sweep done /.test(` ${l}`)).length;
    t.ok('start と done の数は同じ', starts === dones && starts === 3, JSON.stringify(h.logs));
  }

  // ---- 本物のタイマーを使う既定: 後追いのタイマーはプロセスを止めない（unref）
  {
    const h = createWorktreeSweeper({ sweep: async () => [], fullMinMs: 60_000 });
    h.sweepSoon();
    await new Promise(resolve => setImmediate(resolve));
    h.sweepSoon();
    t.ok('既定のタイマーで下限の中に後追いを置いても、試験のプロセスは止まらない（unref）', true);
  }
}
