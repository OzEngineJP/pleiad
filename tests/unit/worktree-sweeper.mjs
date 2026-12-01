// worktree の自動の片付けを「いつ・どの範囲で」走らせるか（core/worktree-sweeper.mjs）。
// ターンの終わりは触った作業場所だけ・パネルはリポジトリごとの間隔・全部は下限の間隔に 1 回（間に届いた分は 1 回にまとめて、捨てずに後で走らせる）・重ならない。
// 部品は偽の sweep・時計・タイマーで、待ちのための固定の sleep は使わない（終わりは sweep が返す Promise を手で解く）。
import { createWorktreeSweeper, FULL_SWEEP_MIN_MS, RUN_LIMIT_MS } from '../../core/worktree-sweeper.mjs';

export const name = 'worktree-sweeper';
export const title = 'worktree の片付けの走らせ方: ターンの終わりは触った場所だけ・全部の間隔の下限と後追いの 1 回・パネルの間隔・重ならない・まとめて 1 回（偽の時計）';

function harness(extra = {}) {
  let clock = 1_000_000;
  const calls = [];
  const logs = [];
  const errors = [];
  const pending = [];
  const timers = [];
  const watches = [];   // 見張り（1 回の片付けの上限）のタイマー。後追いのタイマー（timers）とは別
  const sweeper = createWorktreeSweeper({
    sweep: args => { calls.push(args); return new Promise((resolve, reject) => pending.push({ resolve, reject })); },
    log: line => logs.push(line),
    onError: e => errors.push(String(e?.message ?? e)),
    now: () => clock,
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: timer => { timer.cleared = true; },
    setWatch: (fn, ms) => { const timer = { fn, ms, cleared: false }; watches.push(timer); return timer; },
    clearWatch: timer => { timer.cleared = true; },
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
  return { sweeper, calls, logs, errors, pending, timers, watches, finish, tick, advance: ms => { clock += ms; }, clock: () => clock };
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

  // ---- 時計が戻る（全部）: 戻った分だけ止まり続けない・待ちは下限 1 回分まで・setTimeout の上限を超えない
  {
    const DAY = 86_400_000;
    const h = harness({ fullMinMs: 180_000 });
    h.sweeper.sweepSoon();
    await h.finish();
    h.advance(-40 * DAY);   // 30 日以上戻る（壁時計の巻き戻し・同期）
    h.sweeper.sweepSoon();
    await h.tick();
    t.ok('時計が 40 日戻っても、その場では走らせず（下限の中）、待ちのタイマーは 1 つ', h.calls.length === 1 && h.timers.length === 1 && h.logs.includes('sweep skip interval all'), JSON.stringify({ calls: h.calls, timers: h.timers.map(x => x.ms) }));
    t.ok('待ちは下限 1 回分を超えず、setTimeout の上限（2^31-1）にも収まる（1 ms に丸められて回り続けない）', h.timers[0].ms > 0 && h.timers[0].ms <= 180_000 && h.timers[0].ms <= 2 ** 31 - 1, String(h.timers[0].ms));
    h.advance(180_000);
    h.timers[0].fn();
    await h.tick();
    t.ok('下限 1 回分の時間が過ぎれば全部が走る（戻った分は待たない）', h.calls.length === 2 && h.calls[1].repoDir === undefined && h.calls[1].touched === undefined, JSON.stringify(h.calls));
    await h.finish();
    // 少しだけ戻る（同期の補正）も、下限 1 回分を超えて待たせない
    h.advance(-1_000);
    h.sweeper.sweepSoon();
    t.ok('1 秒戻っても、待ちは下限 1 回分まで', h.timers.length === 2 && h.timers[1].ms <= 180_000 && h.timers[1].ms > 0, JSON.stringify(h.timers.map(x => x.ms)));
    h.advance(180_000);
    h.timers[1].fn();
    await h.tick();
    t.ok('その後は普通に走る', h.calls.length === 3);
    await h.finish();
  }

  // ---- 時計が戻る（パネル）: リポジトリごとの間隔も、戻った分だけ止まり続けない
  {
    const DAY = 86_400_000;
    const h = harness({ fullMinMs: 180_000 });
    h.sweeper.sweepSoon({ repoDir: '/r/a', throttleMs: 300_000 });
    await h.finish();
    h.advance(-40 * DAY);
    h.sweeper.sweepSoon({ repoDir: '/r/a', throttleMs: 300_000 });
    await h.tick();
    t.ok('時計が 40 日戻った直後は、間隔の中として飛ばす', h.calls.length === 1 && h.logs.includes('sweep skip interval repo=/r/a'), JSON.stringify(h.logs));
    h.advance(299_000);
    h.sweeper.sweepSoon({ repoDir: '/r/a', throttleMs: 300_000 });
    await h.tick();
    t.ok('戻った後は、間隔 1 回分（300 秒）より前には走らない', h.calls.length === 1, JSON.stringify(h.calls));
    h.advance(1_000);
    h.sweeper.sweepSoon({ repoDir: '/r/a', throttleMs: 300_000 });
    await h.tick();
    t.ok('間隔 1 回分が過ぎれば走る（戻った 40 日を待たない）', h.calls.length === 2 && h.calls[1].repoDir === '/r/a', JSON.stringify(h.calls));
    await h.finish();
  }

  // ---- 見張り: 終わらない片付けは印を外して次を通す・遅れて終わっても二重に走らない
  {
    const h = harness({ fullMinMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1', cwd: '/w/a' }] });
    await h.tick();
    t.ok('見張りを 1 つ置く（既定は 10 分）', h.watches.length === 1 && h.watches[0].ms === RUN_LIMIT_MS && !h.watches[0].cleared, JSON.stringify(h.watches.map(x => x.ms)));
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's2', cwd: '/w/b' }] });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's3', cwd: '/w/c' }] });
    t.ok('終わらない間、次の touched は積まれる', h.calls.length === 1 && h.sweeper.isRunning() && h.logs.filter(l => l === 'sweep queue touched').length === 2);
    h.watches[0].fn();   // 時間切れ
    await h.tick();
    t.ok('見張りが外すと、onError に時間切れが届き、timeout と done が出る', h.errors.length === 1 && /終わらない/.test(h.errors[0]) && h.logs.includes('sweep timeout touched=1') && h.logs.includes('sweep done touched=1'), JSON.stringify({ errors: h.errors, logs: h.logs }));
    t.ok('外した後は積んでいた分が 1 回にまとめて走る', h.calls.length === 2 && h.calls[1].touched.map(p => p.sessionId).join() === 's2,s3' && h.sweeper.isRunning(), JSON.stringify(h.calls));
    const [stuck, second] = h.pending;
    stuck.resolve([]);   // 外した片付けが遅れて終わる
    await h.tick();
    t.ok('遅れて終わった片付けは、動いている印も次の呼び出しも触らない（二重に走らない）', h.sweeper.isRunning() && h.calls.length === 2 && h.logs.includes('sweep late touched=1') && h.logs.filter(l => l === 'sweep done touched=1').length === 1, JSON.stringify({ calls: h.calls, logs: h.logs }));
    second.resolve([]);
    await h.tick();
    t.ok('今の片付けが終われば止まる（もう走らない）', !h.sweeper.isRunning() && h.calls.length === 2 && h.watches[1].cleared, JSON.stringify(h.calls));
    t.ok('start と done の数は、見張りが外したときも同じ', h.logs.filter(l => / ?sweep start /.test(` ${l}`)).length === h.logs.filter(l => / ?sweep done /.test(` ${l}`)).length, JSON.stringify(h.logs));
  }
  {
    // 終わらずに、外した後に reject で終わる: onError には届くが、印には触らない
    const h = harness({ fullMinMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
    await h.tick();
    h.watches[0].fn();
    await h.tick();
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's2' }] });
    await h.tick();
    const [stuck, second] = h.pending;
    stuck.reject(new Error('late boom'));
    await h.tick();
    t.ok('外した後の失敗は onError へ届き、今の片付けの印は戻さない', h.errors.includes('late boom') && h.sweeper.isRunning() && h.calls.length === 2 && h.logs.includes('sweep late touched=1'), JSON.stringify({ errors: h.errors, logs: h.logs }));
    second.resolve([]);
    await h.tick();
    t.ok('今の片付けが終われば止まる', !h.sweeper.isRunning());
  }
  {
    // 普通に終わったら、見張りは外される（片付けの数だけ置いて、数だけ外す）
    const h = harness({ fullMinMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
    await h.finish();
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's2' }] });
    await h.finish(new Error('boom'));
    t.ok('終わった片付け（成功も失敗も）の見張りは外される', h.watches.length === 2 && h.watches.every(w => w.cleared), JSON.stringify(h.watches));
    t.ok('見張りを外しても、時間切れの知らせは出ない', h.errors.join() === 'boom' && !h.logs.some(l => /sweep timeout/.test(l)), JSON.stringify({ errors: h.errors, logs: h.logs }));
  }
  {
    const h = harness({ fullMinMs: 0, runLimitMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
    await h.finish();
    t.ok('runLimitMs が 0 なら見張りを置かない', h.watches.length === 0 && h.calls.length === 1);
  }
  {
    // 見張りの設置・解除が投げても、片付けは進む
    const h = harness({ fullMinMs: 0, setWatch: () => { throw new Error('no timer'); }, clearWatch: () => { throw new Error('no clear'); } });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
    await h.finish();
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's2' }] });
    await h.tick();
    t.ok('見張りが置けなくても、片付けは走って終わる・次も走る', h.calls.length === 2 && h.logs.includes('sweep done touched=1'), JSON.stringify(h.logs));
    await h.finish();
  }

  // ---- onError・log が投げても、流れ（動いている印・次の呼び出し）を止めない・未処理の reject を作らない
  {
    const unhandled = [];
    const listener = (reason) => { unhandled.push(String(reason?.message ?? reason)); };
    process.on('unhandledRejection', listener);
    try {
      const h = harness({
        fullMinMs: 0,
        onError: () => { throw new Error('onError throws'); },
        log: () => { throw new Error('log throws'); },
      });
      h.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
      await h.finish(new Error('boom'));
      t.ok('onError と log が投げても、片付けは終わって動いている印が戻る', !h.sweeper.isRunning());
      h.sweeper.sweepSoon({ touched: [{ sessionId: 's2' }] });
      await h.tick();
      t.ok('その後の呼び出しも走る', h.calls.length === 2);
      await h.finish();

      const g = harness({
        fullMinMs: 0,
        onError: async () => { throw new Error('async onError rejects'); },
        log: async () => { throw new Error('async log rejects'); },
      });
      g.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
      await g.finish(new Error('boom'));
      g.sweeper.sweepSoon({ touched: [{ sessionId: 's2' }] });
      await g.tick();
      t.ok('onError と log が reject する Promise を返しても、止まらず次が走る', g.sweeper.isRunning() && g.calls.length === 2, JSON.stringify(g.calls));
      await g.finish();

      const s = harness({ fullMinMs: 0, sweep: () => { throw new Error('sync boom'); } });
      s.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
      await s.tick();
      t.ok('sweep が同期で投げても、onError に届いて止まる', s.errors.join() === 'sync boom' && !s.sweeper.isRunning() && s.logs.includes('sweep done touched=1'), JSON.stringify({ errors: s.errors, logs: s.logs }));

      const w = harness({ fullMinMs: 0, onError: () => { throw new Error('onError throws'); } });
      w.sweeper.sweepSoon({ touched: [{ sessionId: 's1' }] });
      await w.tick();
      w.watches[0].fn();
      await w.tick();
      t.ok('見張りが外したとき onError が投げても、印は外れて次が走る', !w.sweeper.isRunning() && w.logs.includes('sweep timeout touched=1'));
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      t.ok('未処理の reject は出ない', unhandled.length === 0, unhandled.join(' / '));
    } finally {
      process.off('unhandledRejection', listener);
    }
  }

  // ---- touched の積む上限（100）: 溢れたら古いものから捨てる（捨てた分は全部の片付けが拾う）
  {
    const h = harness({ fullMinMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's0', cwd: '/w/0' }] });
    await h.tick();
    for (let i = 1; i <= 150; i++) h.sweeper.sweepSoon({ touched: [{ sessionId: `s${i}`, cwd: `/w/${i}` }] });
    await h.finish();
    const next = h.calls[1]?.touched ?? [];
    t.ok('積む上限は 100 件（150 件届いても 100 件で走る）', h.calls.length === 2 && next.length === 100, String(next.length));
    t.ok('溢れた分は古いものから捨て、新しい 100 件（s51〜s150）が残る', next[0]?.sessionId === 's51' && next[99]?.sessionId === 's150', `${next[0]?.sessionId}..${next[next.length - 1]?.sessionId}`);
    await h.finish();
    t.ok('その後は止まる', !h.sweeper.isRunning() && h.calls.length === 2);
  }
  {
    // 同じ場所の重ね書きは件数を増やさない（上限の手前で同じ場所が何度届いても 1 件）
    const h = harness({ fullMinMs: 0 });
    h.sweeper.sweepSoon({ touched: [{ sessionId: 's0', cwd: '/w/0' }] });
    await h.tick();
    for (let i = 0; i < 300; i++) h.sweeper.sweepSoon({ touched: [{ sessionId: 'same', cwd: '/w/same' }] });
    await h.finish();
    t.ok('同じ場所が 300 回届いても 1 件にまとまる', h.calls.length === 2 && h.calls[1].touched.length === 1, JSON.stringify(h.calls[1]));
    await h.finish();
  }

  // ---- 本物のタイマーを使う既定: 後追い・見張りのタイマーはプロセスを止めない（unref）。既定の時計は壁時計の巻き戻しに影響されない
  {
    const made = [];
    const realSetTimeout = globalThis.setTimeout;
    const realDateNow = Date.now;
    globalThis.setTimeout = (fn, ms, ...rest) => { const handle = realSetTimeout(fn, ms, ...rest); made.push({ ms, handle }); return handle; };
    try {
      const h = createWorktreeSweeper({ sweep: async () => [], fullMinMs: 61_234, runLimitMs: 654_321 });
      h.sweepSoon();
      const watch = made.find(m => m.ms === 654_321);
      t.ok('見張りのタイマーは unref されている（片付けの最中にプロセスを止めない）', !!watch && typeof watch.handle.hasRef === 'function' && watch.handle.hasRef() === false, JSON.stringify(made.map(m => m.ms)));
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      Date.now = () => realDateNow() - 40 * 86_400_000;   // 壁時計だけが 40 日戻る（この 1 行の間だけ）
      try { h.sweepSoon(); } finally { Date.now = realDateNow; }
      const follow = made.find(m => m.ms > 50_000 && m.ms <= 61_234);
      t.ok('下限の中に置いた後追いのタイマーは unref されている（試験のプロセスは止まらない）', !!follow && typeof follow.handle.hasRef === 'function' && follow.handle.hasRef() === false, JSON.stringify(made.map(m => m.ms)));
      t.ok('既定の時計は壁時計が 40 日戻っても影響されず、待ちは下限以内', !!follow && follow.ms <= 61_234, JSON.stringify(made.map(m => m.ms)));
      for (const m of made) if (m.ms === 654_321 || (m.ms > 50_000 && m.ms <= 61_234)) clearTimeout(m.handle);
    } finally {
      globalThis.setTimeout = realSetTimeout;
      Date.now = realDateNow;
    }
  }
}
