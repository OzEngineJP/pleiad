// 子を起こす呼び出しを起動専用の子プロセスへ出す（core/spawn-pool.mjs・core/spawn-helper.mjs。run・runBackground の入口は core/process.mjs）。LLM は呼ばない。
//   - 遅い CreateProcess（AGENT_HOST_SPAWN_TEST_STALL_MS で再現）が、ホストのイベントループを止めない
//   - 結果は今までのメインスレッドの起動（AGENT_HOST_SPAWN_WORKERS=0）と同じ: 出力・終了コード・入力・上限・時間切れ・signal・起こせない子
//   - 起こす途中の kill（signal・時間切れ後の killDeadlineMs）は、起きた時に実行され、起きた子を残さない。待ち行列にある起動は、取り消せば起こさない
//   - 起動専用プロセスの数は上限まで・待ち行列は先着順・使えない呼び出しは null（メインスレッドへ戻る）・戻った理由は spawnPoolStats().inline に残る
//   - 起動専用プロセスが落ちても、起こす前の子は EWORKER の失敗・起きた子は止まり、次の呼び出しは新しい起動専用プロセスで動く
//   - 起動の確認が期限（AGENT_HOST_SPAWN_DEADLINE_MS）を過ぎたら失敗にして次を渡さず、遅れて起きた子は止める。待ち行列の期限（AGENT_HOST_SPAWN_QUEUE_MS）も同じ
//   - 固まったまま戻らない起動専用プロセスは、生きている子が居ても取り戻す（その子の run() が固まりを待たずに戻る・待ちの数が戻る・代わりが起きる）。
//     固まりから戻ったものと代わりのものが両方残らず、既定の数に戻る。終わった短い子は、別の子の遅い起動で時間切れ扱いにならない
//   - 出力の流れの制御: ホストが読まない間は子の書き込みが詰まる（ホストに溜めない）・読み始めれば最後まで届く・上限を超えたら読み捨てる
//   - 止めて戻った後に遅れて起きた子の出力は onOutput に届かない。killUnder は、待ち行列にある起動を待たずに取り消す
//   - 起動専用プロセスが落ち続ける・起きない時は無効になり、以後は主スレッドで起こす（別の node で確かめる）
//   - 止めるための起動（taskkill）は、遅い起動の後ろで待たない（止める子が stuck にならない）
//   - 鍵を使わない: ホストが直に起こす長く生きる子（Claude Agent SDK の claude CLI と同じ生の spawn）と重なっても、短い子の close が遅れない
//     （同じプロセスのスレッド同士だと、CreateProcess が重なった時に先の子の stdout のパイプを後の子が受け継ぐ）。
//     起動専用プロセスが遅い起動の途中でも、spawnChild・runSync（主スレッドの起動）は待たされない
//   - 起こしている途中の子を、worktree を消す前の killUnder が待つ
//   - 待っている間はプロセスを終わらせず、待つものが無ければ起動専用プロセスが終了を止めない。ホストが居なくなれば起動専用プロセスと子も終わる
//   - 既定で起動専用プロセスを使うのは Windows だけ（Linux・macOS は 0）。この試験は、どの OS でも起動専用プロセスを確かめるため、最初に
//     AGENT_HOST_SPAWN_WORKERS=1 を明示する（終わりに戻す）。Linux では、終わった子がゾンビ（親が回収するまで signal 0 が成功する）でも「居ない」とみなす
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run, runBackground, runSync, detach, spawnChild, pidIsGone, procStatIsDead } from '../../core/process.mjs';
import { spawnOffloaded, spawnPoolStats, maxSpawnWorkers, defaultSpawnWorkers, warmSpawnPool } from '../../core/spawn-pool.mjs';
import { killUnder, trackedChildren } from '../../core/proc-track.mjs';

export const name = 'process-offload';
export const title = '子の起動を起動専用プロセスへ: 遅い起動で主ループが止まらない・結果は今までと同じ・起動前の kill・期限・taskkill が遅い起動の後ろで待たない・鍵なしでパイプを受け継がない・死';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };
const HANG = ['-e', 'setInterval(() => {}, 1000)'];
const NODE = process.execPath;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE = pathToFileURL(path.join(HERE, '..', '..', 'core', 'process.mjs')).href;
const POOL = pathToFileURL(path.join(HERE, '..', '..', 'core', 'spawn-pool.mjs')).href;
const HELPER = path.join(HERE, '..', '..', 'core', 'spawn-helper.mjs');

/** 条件が満たされるまで待つ（固定の待ちではなく、満たされたらすぐ戻る。上限を過ぎたら false） */
async function until(condition, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await condition()) return true; await sleep(20); }
  return Boolean(await condition());
}

function setEnv(vars) {
  const before = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(vars)) { if (value == null) delete process.env[key]; else process.env[key] = String(value); }
  return () => { for (const [key, value] of Object.entries(before)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } };
}

/** 環境変数を一時的に変えて fn を走らせる（fn の終わりまで） */
async function withEnv(vars, fn) {
  const restore = setEnv(vars);
  try { return await fn(); } finally { restore(); }
}

/**
 * 環境変数を、fn が同期に走っている間だけ変える。起動の呼び出し（spawnOffloaded）は呼んだ時に環境変数を読むので、遅い起動の印などを
 * その 1 件だけに付けて、あとの呼び出しへ残さない（戻り値の Promise はそのまま返す）
 */
function callWith(vars, fn) {
  const restore = setEnv(vars);
  try { return fn(); } finally { restore(); }
}

/** fn を走らせている間のイベントループの遅れ（10ms ごとの刻みが、何 ms 遅れて呼ばれたか）の最大 */
async function withLoopLag(fn) {
  let last = Date.now(), max = 0;
  const timer = setInterval(() => { const now = Date.now(); max = Math.max(max, now - last - 10); last = now; }, 10);
  try { return { value: await fn(), maxLag: max }; } finally { clearInterval(timer); }
}

/** 結果から時間を除く（比べるための形） */
const shape = (result) => { const { durationMs, ...rest } = result; return rest; };

/** 同じ呼び出しを、メインスレッドの起動（AGENT_HOST_SPAWN_WORKERS=0）と起動専用プロセスの起動（AGENT_HOST_SPAWN_WORKERS=1。どの OS でも明示する）で走らせる */
async function both(fn) {
  const inline = await withEnv({ AGENT_HOST_SPAWN_WORKERS: 0 }, fn);
  const offloaded = await withEnv({ AGENT_HOST_SPAWN_WORKERS: 1 }, fn);
  return { inline, offloaded };
}

/**
 * 起動専用プロセスで子を起こし、exit から close までの間（gap）と、呼んでから close までの時間（ms）を返す。
 * 呼んだ時点で起動の依頼は渡る（同期）ので、呼んだ直後にホストが別の子を起こせば、2 つの起動は重なる
 */
function offloadedGap(command, args) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawnOffloaded(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: false, shell: false, input: null });
    if (!child) { resolve({ error: 'inline', gap: Infinity, ms: 0 }); return; }
    let out = '', tExit = null;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.resume();
    child.once('error', (error) => resolve({ error: String(error?.message ?? error), gap: Infinity, ms: Math.round(performance.now() - t0) }));
    child.once('exit', () => { tExit = performance.now(); });
    child.once('close', (code) => {
      const now = performance.now();
      resolve({ code, out, gap: tExit == null ? Infinity : Math.round(now - tExit), ms: Math.round(now - t0) });
    });
    setTimeout(() => resolve({ error: 'timeout', gap: Infinity, ms: Math.round(performance.now() - t0) }), 30_000).unref?.();
  });
}

/** 子が終わるまで待つ（上限つき） */
const closed = (child, ms = 15_000) => new Promise(resolve => { child.once('close', (code, signal) => resolve({ code, signal })); setTimeout(() => resolve(null), ms).unref?.(); });

export default async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-process-offload-'));
  const stray = [];
  const marker = (label) => path.join(dir, `${label}.marker`);
  const writer = (file, afterMs = 0) => ['-e', `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(file)}, 'x'), ${afterMs})`];
  // 既定の本数は OS で違う（Windows だけ 1）。この試験は、どの OS でも起動専用プロセスを確かめるので、数を明示する。
  // 子の node（別のスクリプト）は process.env を継ぐので、そちらも同じ。終わりに戻す
  const restoreWorkers = setEnv({ AGENT_HOST_SPAWN_WORKERS: 1 });
  try {
    t.ok('既定の起動専用プロセスは、Windows だけ 1 つ・Linux と macOS は 0（主スレッドで起こす）', defaultSpawnWorkers('win32') === 1 && defaultSpawnWorkers('linux') === 0 && defaultSpawnWorkers('darwin') === 0
      && defaultSpawnWorkers() === (process.platform === 'win32' ? 1 : 0));
    t.ok('AGENT_HOST_SPAWN_WORKERS: 無い・空・読めない値は既定、明示すれば OS によらずその数（0 は使わない・4 を超えない）',
      await withEnv({ AGENT_HOST_SPAWN_WORKERS: null }, () => maxSpawnWorkers() === defaultSpawnWorkers())
      && await withEnv({ AGENT_HOST_SPAWN_WORKERS: '' }, () => maxSpawnWorkers() === defaultSpawnWorkers())
      && await withEnv({ AGENT_HOST_SPAWN_WORKERS: 'x' }, () => maxSpawnWorkers() === defaultSpawnWorkers())
      && await withEnv({ AGENT_HOST_SPAWN_WORKERS: -1 }, () => maxSpawnWorkers() === defaultSpawnWorkers())
      && await withEnv({ AGENT_HOST_SPAWN_WORKERS: 1.5 }, () => maxSpawnWorkers() === defaultSpawnWorkers())
      && await withEnv({ AGENT_HOST_SPAWN_WORKERS: 0 }, () => maxSpawnWorkers() === 0)
      && await withEnv({ AGENT_HOST_SPAWN_WORKERS: 1 }, () => maxSpawnWorkers() === 1)
      && await withEnv({ AGENT_HOST_SPAWN_WORKERS: 99 }, () => maxSpawnWorkers() === 4));

    // ---- 起動専用プロセスは、ホストとは別のプロセスで、起きたら準備ができる
    {
      // 同じ worker で先に走った suite が起動専用プロセスを使っていることがある（累計の値は当てにしない。増えた分で見る）
      const ready = await warmSpawnPool();
      const stats = spawnPoolStats();
      t.ok('起動専用プロセスが起き、準備ができる（ホストとは別の pid で生きている）', ready === true && stats.helpers >= 1 && stats.ready >= 1 && stats.pids.length === stats.helpers && stats.pids.every(pid => Number.isInteger(pid) && pid !== process.pid && alive(pid)) && stats.disabled === false, JSON.stringify(stats));
      const before = spawnPoolStats();
      const r = await run(NODE, ['-e', 'process.stdout.write("via-helper")']);
      const after = spawnPoolStats();
      const inlineSum = (s) => Object.values(s.inline).reduce((a, b) => a + b, 0);
      t.ok('準備ができた後の run() は、起動専用プロセスで起こす（offloaded が 1 増え、主スレッドへ戻った数は増えない）', r.stdout === 'via-helper' && after.offloaded === before.offloaded + 1 && inlineSum(after) === inlineSum(before), JSON.stringify({ r: shape(r), before, after }));
    }

    // ---- 遅い起動で主ループが止まらない
    {
      const STALL_MS = 800;
      const { value, maxLag } = await withLoopLag(async () => {
        const started = Date.now();
        const results = await Promise.all([1, 2, 3].map(n => callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: STALL_MS }, () => run(NODE, ['-e', `process.stdout.write("n${n}")`], { timeoutMs: 20_000 }))));
        return { results, elapsed: Date.now() - started };
      });
      t.ok('起動が遅くても（起動専用プロセスが止まる 800ms を 3 つ同時）、3 つとも結果が返る', value.results.every((r, i) => r.exitCode === 0 && r.stdout === `n${i + 1}` && !r.timedOut), JSON.stringify(value.results.map(shape)));
      t.ok('起動の遅れが実際に掛かっている（この試験の前提。掛かっていなければ、下の判定は何も確かめていない）', value.elapsed >= STALL_MS - 50, `${value.elapsed}ms`);
      t.ok('その間、ホストのイベントループは止まらない（遅れの最大が起動の遅れの半分未満）', maxLag < STALL_MS / 2, `max ${maxLag}ms / stall ${STALL_MS}ms`);
    }
    {
      // 時間切れは、起きた時から数える（起動の待ちの間は数えない）。子が起きるまで 1000ms 掛かり、timeoutMs は 600ms。
      // 要求の時から数えるなら 600ms 時点で止まり、全体は 1000ms 台前半で終わる。起きた時から数えるなら 1000 + 600ms 以上掛かる
      // （時間の下限で見る: 環境の揺れは終わりを遅らせるだけで、下限は割れない）
      const STALL_MS = 1000, TIMEOUT_MS = 600;
      const started = Date.now();
      const r = await callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: STALL_MS }, () => run(NODE, HANG, { timeoutMs: TIMEOUT_MS }));
      const elapsed = Date.now() - started;
      t.ok('timeoutMs は子が起きた時から数える（起動の待ちが 1000ms でも、その間は時間切れに数えない）', r.timedOut === true && r.exitCode === null && elapsed >= STALL_MS + TIMEOUT_MS - 50, `${elapsed}ms ${JSON.stringify(shape(r))}`);
    }

    // ---- 結果は今までのメインスレッドの起動と同じ
    {
      const offloadedBefore = spawnPoolStats().offloaded;
      const scenarios = {
        '出力・エラー出力・終了コード': () => run(NODE, ['-e', 'process.stdout.write("out");process.stderr.write("err");process.exit(3)']),
        'UTF-8 の文字が 2 つに割れて届く': () => run(NODE, ['-e', 'process.stdout.write(Buffer.from([0xe3,0x81]));setTimeout(()=>process.stdout.write(Buffer.from([0x82])),60)']),
        '入力（input）を子が読む': () => run(NODE, ['-e', 'process.stdin.pipe(process.stdout)'], { input: 'こんにちは\n日本語の入力' }),
        '出力の上限（maxOutputChars）': () => run(NODE, ['-e', 'process.stdout.write("x".repeat(5000))'], { maxOutputChars: 100 }),
        '起こせない子（ENOENT）': () => run('pleiad-no-such-command-xyz', ['a']),
        '作業場所が無い（cwd が存在しない）': () => run(NODE, ['-e', '0'], { cwd: path.join(dir, 'no', 'such') }),
        '作業場所を渡す（cwd）': () => run(NODE, ['-e', 'process.stdout.write(process.cwd())'], { cwd: dir }),
        '相対の作業場所は、ホストの cwd から解く': () => run(NODE, ['-e', 'process.stdout.write(process.cwd())'], { cwd: path.relative(process.cwd(), dir) }),
        '環境変数を渡す（env）': () => run(NODE, ['-e', 'process.stdout.write(String(process.env.PLEIAD_OFFLOAD_PROBE))'], { env: { ...process.env, PLEIAD_OFFLOAD_PROBE: 'あ=1' } }),
        '環境変数を渡さない（親を継ぐ）': () => withEnv({ PLEIAD_OFFLOAD_INHERIT: 'inherited' }, () => run(NODE, ['-e', 'process.stdout.write(String(process.env.PLEIAD_OFFLOAD_INHERIT))'])),
        '時間切れ（timeoutMs）': () => run(NODE, HANG, { timeoutMs: 300 }),
        'signal（途中で止める）': async () => { const ctl = new AbortController(); setTimeout(() => ctl.abort(), 400); return run(NODE, HANG, { signal: ctl.signal }); },
        'signal が最初から止まっている': () => run(NODE, HANG, { signal: AbortSignal.abort() }),
        '標準エラーを捨てる（stdio の ignore）': () => run(NODE, ['-e', 'process.stdout.write("a");process.stderr.write("b")'], { stdio: ['ignore', 'pipe', 'ignore'] }),
        'シェルを通す（shell: true）': () => run('echo pleiad-shell', [], { shell: true }),
      };
      for (const [label, scenario] of Object.entries(scenarios)) {
        const { inline, offloaded } = await both(scenario);
        t.ok(`同じ結果: ${label}`, JSON.stringify(shape(inline)) === JSON.stringify(shape(offloaded)), `${JSON.stringify(shape(inline))} / ${JSON.stringify(shape(offloaded))}`);
      }
      t.ok('上の比べは、起動専用プロセスの起動を通っている（全部が主スレッドへ戻って同じになったのではない）', spawnPoolStats().offloaded - offloadedBefore >= Object.keys(scenarios).length - 1, `offloaded +${spawnPoolStats().offloaded - offloadedBefore}`);
      // 結果の中身が空でない（同じ「何も起きなかった」を比べていない）
      const probe = await both(scenarios['起こせない子（ENOENT）']);
      t.ok('起こせない子: startError・startCode は ENOENT（どちらの起動でも）', [probe.inline, probe.offloaded].every(r => r.exitCode === null && /ENOENT/.test(r.startError ?? '') && r.startCode === 'ENOENT'), JSON.stringify([shape(probe.inline), shape(probe.offloaded)]));
      const sent = await both(scenarios['入力（input）を子が読む']);
      t.ok('入力: 日本語が届いて戻る', sent.offloaded.stdout === 'こんにちは\n日本語の入力' && sent.offloaded.exitCode === 0, JSON.stringify(shape(sent.offloaded)));
      const split = await both(scenarios['UTF-8 の文字が 2 つに割れて届く']);
      t.ok('割れた UTF-8 は 1 文字に戻る', split.offloaded.stdout === 'あ', JSON.stringify(shape(split.offloaded)));
      const timeout = await both(scenarios['時間切れ（timeoutMs）']);
      t.ok('時間切れ: timedOut で終了コードなし', timeout.offloaded.timedOut === true && timeout.offloaded.exitCode === null, JSON.stringify(shape(timeout.offloaded)));
      const relative = await both(scenarios['相対の作業場所は、ホストの cwd から解く']);
      t.ok('相対の cwd は、起動専用プロセスの cwd ではなくホストの cwd から解かれる', fs.realpathSync(relative.offloaded.stdout) === fs.realpathSync(dir), JSON.stringify(shape(relative.offloaded)));
    }
    {
      // onOutput: 上限に収まった分だけ・順序のまま・全部つなぐと stdout と同じ（大きな出力・背圧）
      const BYTES = 12 * 1024 * 1024;
      const script = `const chunk = "abcdefghij".repeat(10000); let left = ${BYTES}; (function write() { while (left > 0) { const n = Math.min(left, chunk.length); left -= n; if (!process.stdout.write(chunk.slice(0, n))) { process.stdout.once("drain", write); return; } } })();`;
      const pieces = [];
      const r = await run(NODE, ['-e', script], { onOutput: (stream, piece) => pieces.push([stream, piece]), timeoutMs: 60_000 });
      t.ok('大きな出力（12 MiB）が欠けず順序のまま届く', r.exitCode === 0 && r.stdout.length === BYTES && r.stdout.startsWith('abcdefghij') && pieces.map(([, piece]) => piece).join('') === r.stdout && pieces.every(([stream]) => stream === 'stdout'), `${r.stdout.length} / ${BYTES} pieces=${pieces.length}`);
      const limited = await run(NODE, ['-e', script], { maxOutputChars: 1000, timeoutMs: 60_000 });
      t.ok('上限を超えても子は終わり、上限までで truncated', limited.exitCode === 0 && limited.stdout.length === 1000 && limited.truncated === true, JSON.stringify({ exitCode: limited.exitCode, length: limited.stdout.length, truncated: limited.truncated }));
    }

    // ---- 起こす途中の kill（起きた時に実行され、起きた子を残さない）
    {
      let pid = null;
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(), 100);
      const started = Date.now();
      const r = await callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 600 }, () => run(NODE, HANG, {
        signal: ctl.signal, killWith: (child) => { pid = child.pid; child.kill('SIGKILL'); },
      }));
      t.ok('起こす途中に signal で止めても、起きた時に止まって戻る（stopped）', r.stopped === true && r.exitCode === null && !r.stuck && Number.isInteger(pid) && Date.now() - started >= 500, `${JSON.stringify(shape(r))} pid=${pid}`);
      t.ok('その子は残らない', pid !== null && await until(() => !alive(pid)), `pid=${pid}`);
    }
    {
      // killDeadlineMs（runBackground）: 起こす途中なら生き残りとは数えず、待たずに戻り、起きた時に止める
      let pid = null, leftovers = 0;
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(), 100);
      const started = Date.now();
      const r = await callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 1500 }, () => runBackground(NODE, HANG, {
        signal: ctl.signal, killDeadlineMs: 150, onLeftover: () => { leftovers++; },
        killWith: (child) => { pid = child.pid; child.kill('SIGKILL'); },
      }));
      const elapsed = Date.now() - started;
      const woke = await until(() => pid !== null, 15_000);
      t.ok('killDeadlineMs が先に来ても、起こす途中の子は生き残り扱いにせず（stuck なし・onLeftover なし）起動を待たずに戻る', r.stopped === true && !r.stuck && leftovers === 0 && elapsed < 1200, `${elapsed}ms ${JSON.stringify(shape(r))}`);
      t.ok('戻った後に起きた子も、起きた時に止まる', woke && await until(() => !alive(pid)), `pid=${pid}`);
    }
    {
      // 木ごと止める（killTree）も、起きた子に効く（Windows は taskkill を起動専用プロセスで起こす）
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(), 100);
      const started = Date.now();
      const r = await callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 300 }, () => run(NODE, HANG, { signal: ctl.signal, killTree: true, killedCloseGraceMs: 0 }));
      t.ok('起こす途中に killTree で止めても、起きた子が木ごと止まって戻る', r.stopped === true && r.exitCode === null && Date.now() - started < 20_000, JSON.stringify(shape(r)));
    }

    // ---- 子のハンドル（kill・stdin への書き込み）
    {
      const child = spawnOffloaded(NODE, HANG, { stdio: ['pipe', 'pipe', 'pipe'] });
      t.ok('spawnOffloaded は子のハンドルを返す（pid は起きるまで無い・stdin / stdout / stderr）', child && child.pid === undefined && child.pending === true && child.stdin && child.stdout && child.stderr);
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      t.ok('起きたら pid が決まり、生きている', Number.isInteger(child.pid) && alive(child.pid) && child.pending === false, `pid=${child.pid}`);
      stray.push(child.pid);
      const done = closed(child);
      child.kill('SIGKILL');
      const info = await done;
      t.ok('kill で止まり、exit・close が届く', info !== null && !alive(child.pid) && child.killed === true, JSON.stringify(info));
    }
    {
      const child = spawnOffloaded(NODE, ['-e', 'process.stdin.pipe(process.stdout)'], { stdio: ['pipe', 'pipe', 'pipe'] });
      const chunks = [];
      child.stdout.on('data', chunk => chunks.push(chunk));
      const done = closed(child, 30_000);
      const parts = Array.from({ length: 100 }, (_, i) => `line-${i}-${'あ'.repeat(10_000)}\n`);
      for (const part of parts) child.stdin.write(part);
      child.stdin.end();
      const info = await done;
      t.ok('stdin へ続けて書いて閉じると、子が全部受け取って返す（約 3 MB）', info?.code === 0 && Buffer.concat(chunks).toString('utf8') === parts.join(''), `info=${JSON.stringify(info)} bytes=${Buffer.concat(chunks).length}`);
    }

    // ---- 待ち行列: 先着順・取り消せば起こさない・待ちの期限
    {
      // 起動専用プロセスが遅い起動の途中（1 つ目）。2 つ目は待ち行列に並ぶ
      // 起きた順（'spawn' の順）で見る。終わる順は、子の node の起動の揺れで入れ替わりうる
      const order = [];
      const open = (label, args, stall) => {
        const child = callWith(stall ? { AGENT_HOST_SPAWN_TEST_STALL_MS: stall } : {}, () => spawnOffloaded(NODE, args, { stdio: ['ignore', 'pipe', 'pipe'] }));
        child.once('spawn', () => order.push(label));
        child.stdout.resume();
        child.stderr.resume();
        return closed(child, 30_000);
      };
      const first = open('first', ['-e', '0'], 1000);
      const inFlight = spawnPoolStats().busy === 1;
      const second = open('second', writer(marker('queued-second')));
      const third = open('third', ['-e', '0']);
      const queuedWhile = spawnPoolStats().queued;
      const results = await Promise.all([first, second, third]);
      t.ok('遅い起動が進んでいる間、後の起動は待ち行列に並び（2 件）、先着順に起きて終わる', inFlight && queuedWhile === 2 && order.join(',') === 'first,second,third' && results.every(info => info?.code === 0), JSON.stringify({ inFlight, queuedWhile, order, results }));
      t.ok('待ち行列の起動も実際に実行された（印のファイルが書かれる）', await until(() => fs.existsSync(marker('queued-second')), 5_000));
    }
    {
      // 待ち行列にある起動を止める（signal）と、起こさずに取り消される
      const startedBefore = spawnPoolStats().started;
      const first = callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 1000 }, () => run(NODE, ['-e', '0'], { timeoutMs: 20_000 }));
      const ctl = new AbortController();
      const doomed = run(NODE, writer(marker('cancelled-queued')), { signal: ctl.signal, timeoutMs: 20_000, killDeadlineMs: 3_000 });
      const queuedBefore = spawnPoolStats().queued;
      const askedAt = Date.now();
      ctl.abort();
      const r = await doomed;
      const elapsed = Date.now() - askedAt;
      const statsAfterCancel = spawnPoolStats();
      await first;
      await sleep(500);
      t.ok('待ち行列にある起動を signal で止めると、先の遅い起動（1000ms）を待たずにすぐ戻る（stopped。stuck でも onLeftover でもない）', queuedBefore === 1 && r.stopped === true && r.exitCode === null && !r.stuck && elapsed < 500, `${elapsed}ms ${JSON.stringify({ queuedBefore, r: shape(r) })}`);
      // started は起動専用プロセスへ渡した数。渡したのは先の 1 件だけ（取り消した起動は渡されていない）
      t.ok('取り消した起動は待ち行列から外れ、起こされない（印のファイルは書かれず、起動専用プロセスへ渡した数も先の 1 件だけ）', statsAfterCancel.queued === 0 && !fs.existsSync(marker('cancelled-queued')) && spawnPoolStats().started === startedBefore + 1, JSON.stringify({ statsAfterCancel, started: spawnPoolStats().started, startedBefore }));
    }
    {
      // 待ち行列で期限（AGENT_HOST_SPAWN_QUEUE_MS）を過ぎた起動は、起こさずに失敗にする
      const first = callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 1100 }, () => run(NODE, ['-e', '0'], { timeoutMs: 20_000 }));
      const startedAt = Date.now();
      const r = await callWith({ AGENT_HOST_SPAWN_QUEUE_MS: 250 }, () => run(NODE, writer(marker('queue-deadline')), { timeoutMs: 20_000 }));
      const elapsed = Date.now() - startedAt;
      await first;
      await sleep(300);
      t.ok('待ち行列の期限を過ぎた起動は、ESPAWNTIMEOUT で戻る（起動専用プロセスの遅れを待たない）', r.exitCode === null && r.startCode === 'ESPAWNTIMEOUT' && elapsed < 1000 && !fs.existsSync(marker('queue-deadline')) && spawnPoolStats().queued === 0 && spawnPoolStats().queueFailures >= 1, `${elapsed}ms ${JSON.stringify({ r: shape(r), stats: spawnPoolStats() })}`);
    }

    // ---- 止めるための起動（taskkill）は、遅い起動の後ろで待たない
    {
      // 止める対象（長く生きる子）は起動専用プロセスで起こし、その専用を遅い起動（STALL 2500ms）でふさいだ上で、止める操作をする。
      // 止める操作（Windows は taskkill /t /f）の起動が遅い起動の後ろに並べば、子が死ぬのは 2500ms + taskkill の時間（約 1.3 秒）より後になり、
      // killDeadlineMs（3000ms）を超えて stuck になる。並ばなければ taskkill の時間で死ぬ。なお、ふさがれた専用は、その間ほかの子の終了も
      // 主ループへ中継できないので、run() の結果が返るのは遅い起動が終わった後になる。2500ms は killDeadlineMs より短い。
      // 遅い起動の後ろに並ばないことは、止める起動と同じ口（priority）で軽い子を起こして直に見る（taskkill の所要時間は PC の混み具合で動く）
      const STALL_MS = 2_500;
      for (const round of ['1 回目（止めるための専用が、まだ無いか準備中）', '止めるための専用が起きた後（専用に渡す）']) {
        const place = fs.mkdtempSync(path.join(dir, 'kill-'));
        const ctl = new AbortController();
        let sawOutput = null;
        const up = new Promise(resolve => { sawOutput = resolve; });
        const victim = runBackground(NODE, ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000)'], {
          cwd: place, signal: ctl.signal, killedCloseGraceMs: 0, onOutput: () => sawOutput(),
        });
        await Promise.race([up, sleep(15_000)]);
        const victimPid = trackedChildren().find(item => item.cwd === place)?.pid;
        if (victimPid) stray.push(victimPid);
        // 止めるための専用が準備できるまで（2 回目）
        if (round.startsWith('止めるための専用が起きた後')) await until(() => spawnPoolStats().ready >= spawnPoolStats().helpers, 10_000);
        const slow = callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: STALL_MS }, () => run(NODE, ['-e', '0'], { timeoutMs: 20_000 }));
        const busy = spawnPoolStats().busy >= 1;
        const inlineBefore = spawnPoolStats().inline['priority-busy'] ?? 0;
        // 同じ worker で先に走った suite が、止めるための専用を足していることがある（その場合 1 回目から専用に渡る）
        const expressBefore = spawnPoolStats().express;
        // 止める起動と同じ口（priority）で軽い子を起こし、遅い起動の後ろで待たされないことを直に見る。
        // taskkill 自体の所要時間（PC が混むと 2 秒を超える）に左右されない。専用が無い 1 回目は null（主スレッドで起こす = 待たない）
        const probeAt = Date.now();
        const probe = spawnOffloaded(NODE, ['-e', '0'], { priority: true });
        let probeMs = 0;
        if (probe) {
          probe.stdout.resume();
          probe.stderr.resume();
          await new Promise((resolve) => {
            probe.once('spawn', () => { probeMs = Date.now() - probeAt; });
            probe.once('close', resolve);
            probe.once('error', resolve);
            setTimeout(resolve, 10_000).unref?.();
          });
        }
        const stillBusy = spawnPoolStats().busy >= 1;
        const askedAt = Date.now();
        ctl.abort();
        const died = victimPid ? await until(() => !alive(victimPid), 10_000) : false;
        const diedAfter = Date.now() - askedAt;
        const r = await victim;
        const stats = spawnPoolStats();
        await slow;
        t.ok(`止める起動と同じ口の起動は、遅い起動（${STALL_MS}ms）が進んでいる間も待たされない: ${round}`, busy && stillBusy && probeMs < STALL_MS - 300, `probe=${probe ? 'helper' : 'inline'} ${probeMs}ms busy=${busy}/${stillBusy}`);
        // 子が死ぬまでの時間そのものは、taskkill の所要時間に左右されるので数えない（遅い起動の後ろに並べば、子は 3 秒を超えて生き、下の stuck になる）
        t.ok(`止める操作で子が死ぬ（遅い起動の終わりを待たない）: ${round}`, Boolean(victimPid) && busy && died, `died=${died} ${diedAfter}ms pid=${victimPid} busy=${busy}`);
        t.ok(`止めた子は stuck にならず（killDeadlineMs の 3 秒以内に終わる）、stopped で戻る: ${round}`, r.stopped === true && !r.stuck, JSON.stringify(shape(r)));
        if (process.platform === 'win32') {
          if (!round.startsWith('止めるための専用が起きた後')) {
            // 空きが無く、止めるための専用が足され、主スレッドで起こした理由が記録に残る（POSIX は process.kill で、起動を使わない）
            // 専用が先に無かったときだけ、空きが無かった記録が増える（先にあれば、1 回目から専用に渡って増えない）
            const delta = (stats.inline['priority-busy'] ?? 0) - inlineBefore;
            t.ok('空きが無かったことと、止めるための専用が足されたことが記録に残る', (expressBefore >= 1 ? delta === 0 : delta >= 1) && stats.express === 1, JSON.stringify({ expressBefore, inlineBefore, stats }));
          } else {
            t.ok('止めるための専用が起きた後は、止める起動を専用に渡す（主スレッドの起動に戻らない）', (stats.inline['priority-busy'] ?? 0) === inlineBefore && stats.express === 1, JSON.stringify({ inlineBefore, stats }));
          }
        }
        // 次の round のために、止めるための専用が準備できるまで待つ
        await until(() => spawnPoolStats().ready >= spawnPoolStats().helpers, 10_000);
      }
    }

    // ---- 使えない呼び出し
    {
      const refused = {
        'AGENT_HOST_SPAWN_WORKERS=0': () => withEnv({ AGENT_HOST_SPAWN_WORKERS: 0 }, () => spawnOffloaded(NODE, ['-e', '0'])),
        'stdio が inherit': () => spawnOffloaded(NODE, ['-e', '0'], { stdio: ['ignore', 'inherit', 'inherit'] }),
        'stdio に fd の数': () => spawnOffloaded(NODE, ['-e', '0'], { stdio: ['ignore', 1, 2] }),
        '空の command': () => spawnOffloaded('', []),
        'command に NUL': () => spawnOffloaded('a\0b', []),
        '引数に NUL': () => spawnOffloaded(NODE, ['a\0b']),
        '引数が文字列でない': () => spawnOffloaded(NODE, [1]),
        'cwd が URL': () => spawnOffloaded(NODE, ['-e', '0'], { cwd: new URL('file:///') }),
        'env に関数': () => spawnOffloaded(NODE, ['-e', '0'], { env: { A: () => 1 } }),
        'shell が文字列': () => spawnOffloaded(NODE, ['-e', '0'], { shell: 'bash' }),
        'input が入力を開けない stdio': () => spawnOffloaded(NODE, ['-e', '0'], { stdio: 'ignore', input: 'x' }),
      };
      const unexpected = [];
      const inlineBefore = Object.values(spawnPoolStats().inline).reduce((a, b) => a + b, 0);
      for (const [label, call] of Object.entries(refused)) { const value = await call(); if (value !== null) { unexpected.push(label); value.kill?.('SIGKILL'); } }
      t.ok('起動専用プロセスで起こせない呼び出しは null（呼び出し側がメインスレッドで今までどおり起こす）', unexpected.length === 0, unexpected.join(' / '));
      t.ok('主スレッドへ戻した理由は spawnPoolStats().inline に数えられる（unsupported・off）', (spawnPoolStats().inline.unsupported ?? 0) >= 10 && (spawnPoolStats().inline.off ?? 0) >= 1 && Object.values(spawnPoolStats().inline).reduce((a, b) => a + b, 0) >= inlineBefore + Object.keys(refused).length, JSON.stringify(spawnPoolStats().inline));
      // stdio が inherit の run() は今までどおり動く
      const r = await run(NODE, ['-e', '0'], { stdio: ['ignore', 'inherit', 'inherit'] });
      t.ok('stdio が inherit の run() は、メインスレッドの起動で今までどおり終わる', r.exitCode === 0 && r.startError === undefined, JSON.stringify(shape(r)));
    }

    // ---- detach は主スレッドで起こす（起動専用プロセスの子にしない）
    {
      const before = spawnPoolStats().offloaded;
      const info = await detach(NODE, ['-e', 'setTimeout(() => {}, 5000)'], { cwd: dir });
      stray.push(info.pid);
      t.ok('detach は pid を返し、その子は生きている（起動専用プロセスは使わない）', Number.isInteger(info.pid) && info.pid > 0 && alive(info.pid) && spawnPoolStats().offloaded === before, JSON.stringify({ info, before, after: spawnPoolStats().offloaded }));
      t.ok('detach した子も追跡に載る（cwd で止められる）', trackedChildren().some(item => item.pid === info.pid && item.cwd === dir));
      let error = null;
      await detach('pleiad-no-such-command-xyz', []).catch((e) => { error = e; });
      t.ok('detach で起こせない子は ENOENT で投げる（今までと同じ）', error?.code === 'ENOENT', String(error?.message));
      try { process.kill(info.pid); } catch { /* 既に終わっている */ }
    }

    // ---- 鍵なし: ホストが直に起こす長く生きる子と重なっても、短い子の close は遅れない
    {
      // Claude Agent SDK が claude CLI を起こすのと同じ生の spawn を、短い子の起動の直後に主スレッドで行う。
      // 同じプロセスのスレッドで起こしていた時は、重なると長い子が短い子の stdout のパイプを受け継ぎ、短い子の close が長い子の終わり（4 秒）まで遅れた
      // 測るのは、短い子の exit から close（stdout の EOF）までの間。パイプを受け継がれていれば、close は長い子の終わり（4 秒）まで来ない。
      // 呼び出しから結果までの時間は測らない: 長い子の CreateProcess は主スレッドを止める（遅い PC では 2 秒を超える）ので、
      // 全 suite を並列で流した時にそれが結果の時間へ乗って、受け継ぎと見分けがつかなくなる（2335ms で落ちた）。exit と close は同じ主スレッドで続けて処理される
      const HOLD_MS = 4_000;
      const rows = [];
      for (let i = 0; i < 24; i++) {
        const short = offloadedGap(NODE, ['-e', 'process.stdout.write("g")']);
        const keeper = spawnChild(NODE, ['-e', `setTimeout(() => {}, ${HOLD_MS})`], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        const r = await short;
        rows.push({ i, gap: r.gap, ms: r.ms, ok: r.code === 0 && r.out === 'g' && !r.error });
        stray.push(keeper.pid);
        const gone = closed(keeper, 10_000);
        keeper.kill('SIGKILL');
        await gone;
        await sleep(20);
      }
      const late = rows.filter(row => !row.ok || !(row.gap <= HOLD_MS / 4));
      t.ok('ホストが直に起こした長く生きる子と重なっても、短い子の close は遅れない（24 回。exit から close までが 4 秒ではなく通常の数十 ms）', late.length === 0, JSON.stringify({ late, maxGap: Math.max(...rows.map(row => row.gap ?? Infinity)), maxMs: Math.max(...rows.map(row => row.ms ?? 0)) }));
    }
    {
      // 同じことを git でも（実際の呼び出し元は git の状態の取得）
      const HOLD_MS = 4_000;
      const lateRows = [];
      for (let i = 0; i < 12; i++) {
        const git = offloadedGap('git', ['--version']);
        const keeper = spawnChild(NODE, ['-e', `setTimeout(() => {}, ${HOLD_MS})`], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        const r = await git;
        if (!(r.code === 0 && /git version/.test(r.out ?? '') && !r.error) || !(r.gap <= HOLD_MS / 4)) lateRows.push({ i, gap: r.gap, ms: r.ms, code: r.code, error: r.error });
        stray.push(keeper.pid);
        const gone = closed(keeper, 10_000);
        keeper.kill('SIGKILL');
        await gone;
      }
      t.ok('git の起動も、ホストが直に起こした長く生きる子と重なって close が遅れない（12 回）', lateRows.length === 0, JSON.stringify(lateRows));
    }
    {
      // 起動専用プロセスが遅い起動の途中でも、ホストが直に起こす spawnChild・runSync は待たされない（鍵も Atomics.wait も無い）
      const STALL_MS = 3_000;
      const slow = callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: STALL_MS }, () => run(NODE, ['-e', '0'], { timeoutMs: 30_000 }));
      await sleep(150);
      const stalled = spawnPoolStats().busy === 1;
      const { value, maxLag } = await withLoopLag(async () => {
        const t0 = Date.now();
        const child = spawnChild(NODE, ['-e', '0'], { stdio: 'ignore', windowsHide: true });
        const spawnMs = Date.now() - t0;
        await closed(child);
        const t1 = Date.now();
        const sync = runSync(NODE, ['-e', 'process.stdout.write("sync")']);
        const syncMs = Date.now() - t1;
        const t2 = Date.now();
        const tick = await Promise.race([sleep(30).then(() => 'timer'), new Promise(() => {})]);
        return { spawnMs, syncMs, sync, timerMs: Date.now() - t2, tick };
      });
      await slow;
      t.ok('起動専用プロセスが 3000ms 止まっている間も、spawnChild は待たされずに戻る', stalled && value.spawnMs < STALL_MS / 2, JSON.stringify({ stalled, ...value }));
      t.ok('同じく runSync も待たされずに終わる', value.sync.exitCode === 0 && value.sync.stdout === 'sync' && value.syncMs < STALL_MS / 2, JSON.stringify({ syncMs: value.syncMs, sync: shape(value.sync) }));
      t.ok('その間、ホストのイベントループは起動専用プロセスの遅れに引きずられない（遅れの最大が 3000ms の半分未満）', maxLag < STALL_MS / 2, `max ${maxLag}ms / stall ${STALL_MS}ms`);
    }

    // ---- 起動専用プロセスが落ちた
    {
      await warmSpawnPool();
      const failed = await callWith({ AGENT_HOST_SPAWN_TEST_CRASH: 'before' }, () => run(NODE, ['-e', '0'], { timeoutMs: 20_000 }));
      t.ok('起こす前に起動専用プロセスが落ちたら、起こせなかった子として EWORKER で戻る（止まらない）', failed.exitCode === null && failed.startCode === 'EWORKER' && /spawn helper/.test(failed.startError ?? ''), JSON.stringify(shape(failed)));
      t.ok('落ちたことが記録に残る', spawnPoolStats().helperLost >= 1, JSON.stringify(spawnPoolStats()));
      const warmed = await warmSpawnPool();
      const startedBefore = spawnPoolStats().started;
      const again = await run(NODE, ['-e', 'process.stdout.write("back")'], { timeoutMs: 20_000 });
      t.ok('次の呼び出しは新しい起動専用プロセスで動く', warmed === true && again.exitCode === 0 && again.stdout === 'back' && spawnPoolStats().started === startedBefore + 1, JSON.stringify({ warmed, r: shape(again), stats: spawnPoolStats() }));
      let pid = null, info = null, gone = false;
      const child = callWith({ AGENT_HOST_SPAWN_TEST_CRASH: 'after' }, () => spawnOffloaded(NODE, HANG, { stdio: ['pipe', 'pipe', 'pipe'] }));
      const done = closed(child, 20_000);
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      pid = child.pid;
      stray.push(pid);
      info = await done;
      gone = await until(() => !alive(pid));
      t.ok('起きた後に起動専用プロセスが落ちたら、その子を止めて close を出す（出力も入力も届かなくなるため）', info !== null && gone, JSON.stringify({ info, pid }));
      await warmSpawnPool();
      const after = await run(NODE, ['-e', 'process.stdout.write("ok")'], { timeoutMs: 20_000 });
      t.ok('起動専用プロセスが落ちた後も、起動は続けて使える（無効にはならない）', after.exitCode === 0 && after.stdout === 'ok' && spawnPoolStats().disabled === false, JSON.stringify(shape(after)));
    }

    // ---- 起動の確認の期限: 固まった CreateProcess が、後ろの起動と taskkill を巻き込まない
    {
      const DEADLINE_MS = 250, STALL_MS = 3000;
      await warmSpawnPool();
      const startedAt = Date.now();
      const stuck = await callWith({ AGENT_HOST_SPAWN_DEADLINE_MS: DEADLINE_MS, AGENT_HOST_SPAWN_TEST_STALL_MS: STALL_MS }, () => run(NODE, writer(marker('late-spawn'), 3_000), { timeoutMs: 30_000 }));
      const elapsed = Date.now() - startedAt;
      t.ok('起動の確認が期限（250ms）を過ぎたら、その起動は ESPAWNTIMEOUT で戻る（遅い起動が終わるのを待たない）', stuck.exitCode === null && stuck.startCode === 'ESPAWNTIMEOUT' && elapsed < STALL_MS / 2 && spawnPoolStats().deadlineFailures >= 1, `${elapsed}ms ${JSON.stringify({ stuck: shape(stuck), stats: spawnPoolStats() })}`);
      const wedged = spawnPoolStats().wedged;
      const nextAt = Date.now();
      const next = await run(NODE, ['-e', 'process.stdout.write("next")'], { timeoutMs: 20_000 });
      const nextMs = Date.now() - nextAt;
      t.ok('固まった起動専用プロセスの後ろには並ばず、次の起動は代わりのプロセスで動く（残りの遅れ 2750ms を待たない）', wedged === 1 && next.exitCode === 0 && next.stdout === 'next' && nextMs < STALL_MS * 2 / 3, `${nextMs}ms ${JSON.stringify({ wedged, next: shape(next) })}`);
      // 遅れて起きた子は、期限で失敗にした起動の子なので止められる（印のファイルは書かれない）。固まっていたプロセスは使えるようになる
      await until(() => spawnPoolStats().wedged === 0, 10_000);
      await sleep(3_800);
      t.ok('遅れて起きた子は止められ、残らない（印のファイルが書かれない）', !fs.existsSync(marker('late-spawn')), `exists=${fs.existsSync(marker('late-spawn'))}`);
      t.ok('固まっていた起動専用プロセスは、遅れた起動が終われば使える状態に戻る', spawnPoolStats().wedged === 0, JSON.stringify(spawnPoolStats()));
    }

    // ---- killUnder（worktree を消す前の片付け）は、起こしている途中の子を待つ
    {
      await warmSpawnPool();
      const place = fs.mkdtempSync(path.join(dir, 'place-'));
      const job = callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 600 }, () => run(NODE, HANG, { cwd: place }));
      // 起こす途中の今、中の子を止める（待たずに数えると、この子を取りこぼす）
      const killed = await killUnder(place, { list: [] });
      const r = await Promise.race([job, sleep(20_000).then(() => null)]);
      t.ok('killUnder は、起こしている途中の子を待ってから止める（取りこぼさない）', r !== null && killed.roots >= 1 && killed.killed >= 1 && !r.timedOut, JSON.stringify({ killed, r: r && shape(r) }));
    }

    // ---- 固まった起動専用プロセスに、生きている子が居ても取り戻す（待っても中継は戻らない）
    {
      await warmSpawnPool();
      const holding0 = spawnPoolStats().holding;
      const before = spawnPoolStats();
      const liveStarted = marker('wedge-live');
      // 時間切れの無い run()（これが戻らないと、待つ側がずっと返らない）。起きて印を書いたら、固まりを起こす
      const live = run(NODE, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(liveStarted)}, 'x'); setInterval(() => {}, 1000)`]);
      const running = await until(() => fs.existsSync(liveStarted), 20_000);
      const livePid = spawnPoolStats().pids;
      const t0 = Date.now();
      const stuck = await callWith({ AGENT_HOST_SPAWN_DEADLINE_MS: 250, AGENT_HOST_SPAWN_WEDGE_KILL_MS: 300, AGENT_HOST_SPAWN_TEST_STALL_MS: 6_000 }, () => run(NODE, ['-e', '0'], { timeoutMs: 30_000 }));
      const liveResult = await Promise.race([live, sleep(15_000).then(() => null)]);
      const elapsed = Date.now() - t0;
      const after = spawnPoolStats();
      t.ok('固まった起動専用プロセスに生きている子が居ても、その子の run() は固まりが解けるのを待たずに戻る（6000ms の固まりより前。失敗として閉じる）', running && stuck.startCode === 'ESPAWNTIMEOUT' && liveResult !== null && liveResult.exitCode === null && liveResult.signal === 'SIGKILL' && elapsed < 4_000, `${elapsed}ms ${JSON.stringify({ running, stuck: shape(stuck), liveResult: liveResult && shape(liveResult) })}`);
      t.ok('固まったプロセスは取り戻され（reclaimed が 1 増え）、待ちの数（holding）は元に戻り、固まった印は残らない', after.reclaimed === before.reclaimed + 1 && after.wedged === 0 && await until(() => spawnPoolStats().holding === holding0, 10_000), JSON.stringify({ before, after, holding0 }));
      // 取り戻された（一覧から外れた）のは固まった通常のプロセス。優先用（express）のプロセスは固まっていないので残る
      const goneAfterReclaim = livePid.filter(pid => !after.pids.includes(pid));
      t.ok('取り戻したプロセスは、残りの子ごと止められる（一覧から外れた古い pid は無くなる）', goneAfterReclaim.length === 1 && await until(() => goneAfterReclaim.every(pid => !alive(pid)), 10_000), JSON.stringify({ livePid, goneAfterReclaim, afterPids: after.pids }));
      await warmSpawnPool();
      const next = await run(NODE, ['-e', 'process.stdout.write("replaced")'], { timeoutMs: 20_000 });
      const nowPids = spawnPoolStats().pids;
      t.ok('代わりの起動専用プロセスが起きて、次の起動が動く（新しい pid）', next.exitCode === 0 && next.stdout === 'replaced' && nowPids.some(pid => !livePid.includes(pid)) && nowPids.every(pid => !goneAfterReclaim.includes(pid)), JSON.stringify({ next: shape(next), livePid, goneAfterReclaim, nowPids }));
    }

    // ---- 固まりから戻った起動専用プロセスは、代わりに起こしたものと両方残らず、既定の 1 つに戻る
    {
      await warmSpawnPool();
      // 数えるのは通常のプロセスだけ（優先用の express は別枠）
      const regular = () => { const s = spawnPoolStats(); return s.helpers - s.express; };
      let peak = regular();
      const sampler = setInterval(() => { peak = Math.max(peak, regular()); }, 5);
      const stuck = await callWith({ AGENT_HOST_SPAWN_DEADLINE_MS: 150, AGENT_HOST_SPAWN_TEST_STALL_MS: 900 }, () => run(NODE, ['-e', '0'], { timeoutMs: 30_000 }));
      // 固まっている間に、代わりのプロセスが起きて次の起動を受ける
      const next = await run(NODE, ['-e', 'process.stdout.write("alt")'], { timeoutMs: 20_000 });
      const recovered = await until(() => spawnPoolStats().wedged === 0, 20_000);
      const settled = await until(() => regular() === 1, 20_000);
      clearInterval(sampler);
      t.ok('固まっている間は代わりのプロセスが起きる（一時的に 2 つ）', stuck.startCode === 'ESPAWNTIMEOUT' && next.stdout === 'alt' && peak >= 2, JSON.stringify({ peak, stuck: shape(stuck), next: shape(next) }));
      t.ok('固まりが解けたら、空いた方が畳まれて既定の 1 つに戻る', recovered && settled && spawnPoolStats().wedged === 0, JSON.stringify(spawnPoolStats()));
    }

    // ---- pidIsGone: Linux の終わった子は、親が回収するまでゾンビで残り、signal 0 が成功し続ける。状態が Z・X なら「居ない」とみなす
    {
      const stat = (state, comm = 'node') => `1234 (${comm}) ${state} 1 1234 1234 0 -1 4194560 1000 0 0 0 1 0 0 0 20 0 1 0 100 1000000 500 18446744073709551615 0 0`;
      t.ok('/proc/<pid>/stat の状態: Z・X は終わっている、R・S・D・T・I は生きている（comm に空白・括弧があっても読める。壊れた入力は false）',
        procStatIsDead(stat('Z')) && procStatIsDead(stat('X'))
        && ['R', 'S', 'D', 'T', 't', 'I'].every(state => !procStatIsDead(stat(state)))
        && procStatIsDead(stat('Z', 'a b) Z (c')) && !procStatIsDead(stat('S', 'a) Z (c'))
        && !procStatIsDead('') && !procStatIsDead('no parens') && !procStatIsDead(null) && !procStatIsDead(undefined));
      t.ok('生きている自分の pid と、pid が分からないものは「居ない」にならない', pidIsGone(process.pid) === false && pidIsGone(0) === false && pidIsGone(-1) === false && pidIsGone(NaN) === false && pidIsGone(undefined) === false);
      // 本物のゾンビは Linux にだけある（Windows に無い。macOS にもあるが、/proc が無く見分けない = 起動専用プロセスを既定で使わない理由）
      if (process.platform === 'linux') {
        const zombieFile = marker('zombie-pid');
        // 親は子を起こして印を書き、そのまま止まる（Atomics.wait。イベントループが回らないので、終わった子は回収されない）
        const parent = spawn(NODE, ['-e', [
          `const child = require('node:child_process').spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });`,
          `require('node:fs').writeFileSync(${JSON.stringify(zombieFile)}, String(child.pid));`,
          `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);`,
        ].join('\n')], { stdio: 'ignore' });
        stray.push(parent.pid);
        const zombiePid = () => { try { return Number(fs.readFileSync(zombieFile, 'utf8')) || 0; } catch { return 0; } };
        const written = await until(() => zombiePid() > 0, 20_000);
        const pid = zombiePid();
        if (pid) stray.push(pid);
        const gone = await until(() => pidIsGone(pid), 20_000);
        // 前提: 回収されていない（signal 0 は成功する。今までの判定なら「居る」）
        const stillSignalable = alive(pid);
        parent.kill('SIGKILL');
        // 親が居なくなれば、init が回収して pid が消える（回収しない環境でもゾンビのまま）。どちらでも「居ない」
        const afterParent = await until(() => pidIsGone(pid), 20_000);
        t.ok('Linux: 親が回収しない終わった子（ゾンビ）は、signal 0 が成功していても pidIsGone が true（親が居なくなった後も true）', written && pid > 0 && gone && stillSignalable && afterParent, JSON.stringify({ written, pid, gone, stillSignalable, afterParent }));
      }
    }

    // ---- 終わった短い子は、別の子の遅い起動で時間切れ扱いにならない
    {
      await warmSpawnPool();
      const startedMark = marker('short-started');
      // 印を書いて 150ms で終わる子（時間切れ 2500ms）。起きて印を書いた後に、起動専用プロセスが 4000ms 止まる起動を渡す（その間、この子の終了は中継されない）。
      // 時間切れは、子が起きてから印を書くまで（PC が混んでいると node の起動だけで 1 秒近く掛かる）より十分長くする
      const short = run(NODE, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(startedMark)}, 'x'); setTimeout(() => process.stdout.write("short"), 150)`], { timeoutMs: 2_500 });
      const started = await until(() => fs.existsSync(startedMark), 20_000);
      const slow = callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 4_000 }, () => run(NODE, ['-e', '0'], { timeoutMs: 30_000 }));
      const [r, s] = await Promise.all([short, slow]);
      t.ok('終わった子が、別の子の遅い起動の途中で時間切れ扱いにならない（終了コード 0・出力あり・timedOut でない）', started && r.exitCode === 0 && r.stdout === 'short' && r.timedOut === false && s.exitCode === 0, JSON.stringify({ started, r: shape(r), s: shape(s) }));
    }

    // ---- 時間切れを見送った子が、出力のパイプを握る子孫を残して終わっても、run() はいつまでも待たずに戻る（時間切れが消えない）
    {
      await warmSpawnPool();
      // 時間切れは、親が起きて孫の印を書くまで（PC が混んでいると、node を 2 回起こすだけで 1 秒を超える）より十分長くする
      const TIMEOUT_MS = 3_000, STALL_MS = 4_500, GRAND_MS = 15_000;
      const pidFile = marker('grandchild-pid');
      const parentScript = path.join(dir, 'leave-grandchild.cjs');
      // 親は孫を起こして（孫は親の stdout / stderr を受け継ぐ）、孫の pid を書いて終わる。孫は GRAND_MS の間、出力のパイプを握り続ける
      fs.writeFileSync(parentScript, [
        `const { spawn } = require('node:child_process');`,
        `const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, ${GRAND_MS})'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true, windowsHide: true });`,
        `grandchild.unref();`,
        `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid));`,
        // 印を書いてから少し生きる（その間に、起動専用プロセスを止める起動が先に渡る。終了の知らせが止まる前に届いてしまわない）
        `setTimeout(() => {}, 400);`,
      ].join('\n'));
      const grandPid = () => { try { return Number(fs.readFileSync(pidFile, 'utf8')) || 0; } catch { return 0; } };
      // 前提: 起動が遅れなければ、この子は終わった後もパイプが閉じない（close を待たず、猶予で締めて leftover）
      const control = await run(NODE, [parentScript], { timeoutMs: 20_000, exitCloseGraceMs: 400 });
      const controlGrand = grandPid();
      if (controlGrand) stray.push(controlGrand);
      fs.rmSync(pidFile, { force: true });
      t.ok('前提: 孫がパイプを握った子は、終わった後も close が来ない（猶予で締めて leftover・終了コード 0）', controlGrand > 0 && control.leftover === true && control.exitCode === 0, JSON.stringify({ controlGrand, control: shape(control) }));
      // 本番: exitCloseGraceMs は既定（0）。子が終わった後に、別の起動で起動専用プロセスを STALL_MS 止める（時間切れの時刻は、その間に来る）
      const p = run(NODE, [parentScript], { timeoutMs: TIMEOUT_MS });
      const started = await until(() => grandPid() > 0, 20_000);
      const grand = grandPid();
      if (grand) stray.push(grand);
      const slow = callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: STALL_MS }, () => run(NODE, ['-e', '0'], { timeoutMs: 30_000 }));
      const r = await Promise.race([p, sleep(GRAND_MS + 5_000).then(() => null)]);
      const grandAliveAtReturn = grand > 0 && alive(grand);
      const s = await slow;
      t.ok(`前提: 終わった子の知らせは、起動専用プロセスの遅れ（${STALL_MS}ms）の後に届いた（時間切れの時刻 ${TIMEOUT_MS}ms は、知らせより前）`,started && r !== null && r.durationMs >= STALL_MS - 100, JSON.stringify({ started, r: r && shape(r), durationMs: r?.durationMs }));
      t.ok(`時間切れを見送った子が孫にパイプを握られたまま終わっても、run() は孫の寿命（${GRAND_MS}ms）を待たずに戻る（timedOut・孫はまだ生きている）`,r !== null && r.timedOut === true && r.exitCode === null && grandAliveAtReturn && r.durationMs < GRAND_MS - 2_500 && s.exitCode === 0, JSON.stringify({ r: r && shape(r), grandAliveAtReturn, s: shape(s) }));
    }

    // ---- 出力の流れの制御: ホストが読まない間は子の書き込みが詰まり、読み始めれば最後まで届く・上限を超えたら読み捨てる
    {
      const TOTAL_CHUNKS = 256;            // 64 KiB x 256 = 16 MiB
      const CHUNK = 64 * 1024;
      const progressFile = path.join(dir, 'flood-progress');
      const flood = path.join(dir, 'flood.cjs');
      fs.writeFileSync(flood, [
        `const fs = require('node:fs');`,
        `const chunk = Buffer.alloc(${CHUNK}, 97);`,
        `for (let i = 1; i <= ${TOTAL_CHUNKS}; i++) { fs.writeSync(1, chunk); fs.writeFileSync(${JSON.stringify(progressFile)}, String(i)); }`,
      ].join('\n'));
      const written = () => { try { return Number(fs.readFileSync(progressFile, 'utf8')) || 0; } catch { return 0; } };
      await warmSpawnPool();
      const child = spawnOffloaded(NODE, [flood], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      child.once('spawn', () => stray.push(child.pid));
      const done = closed(child, 60_000);
      child.stderr.resume();
      // stdout を読まない（data も readable も付けない）。起動専用プロセスが窓（256 KiB）まで送って読むのをやめ、子が詰まる
      const filled = await until(() => child.stdout.readableLength >= 256 * 1024, 20_000);
      // 子の進みが止まるまで（連続して変わらなくなるまで）待つ。止まらずに最後（256）まで進めば、詰まっていない
      let last = -1, stable = 0;
      await until(() => { const now = written(); stable = now === last ? stable + 1 : 0; last = now; return stable >= 8 || now >= TOTAL_CHUNKS; }, 30_000);
      const stalledAt = written();
      const buffered = child.stdout.readableLength;
      t.ok('ホストが読まない間は、子の書き込みが詰まる（16 MiB のうち 2 MiB 未満で止まる）', filled && stalledAt < 32 && stalledAt >= 4, JSON.stringify({ filled, stalledAt, of: TOTAL_CHUNKS }));
      t.ok('ホスト側に溜まる量も、窓の分（高水位 64 KiB + 窓 256 KiB + 1 つ分）に収まる', buffered <= 1024 * 1024, `readableLength=${buffered}`);
      let received = 0;
      child.stdout.on('data', (piece) => { received += piece.length; });
      const info = await done;
      t.ok('読み始めれば、止まっていた分も含めて最後まで届く（16 MiB 全部・終了コード 0）', info !== null && info.code === 0 && received === CHUNK * TOTAL_CHUNKS && written() === TOTAL_CHUNKS, JSON.stringify({ info, received, expected: CHUNK * TOTAL_CHUNKS, written: written() }));
    }
    {
      // 読み捨て（discardOutput）: 上限を超えた後は、起動専用プロセスが読み捨てる。子は詰まらずに終わり、ホストが受け取る量は上限の近くで止まる
      const TOTAL_CHUNKS = 256, CHUNK = 64 * 1024;
      const flood = path.join(dir, 'flood2.cjs');
      fs.writeFileSync(flood, [
        `const fs = require('node:fs');`,
        `const chunk = Buffer.alloc(${CHUNK}, 98);`,
        `for (let i = 1; i <= ${TOTAL_CHUNKS}; i++) fs.writeSync(1, chunk);`,
      ].join('\n'));
      const child = spawnOffloaded(NODE, [flood], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      child.once('spawn', () => stray.push(child.pid));
      const done = closed(child, 60_000);
      child.stderr.resume();
      let received = 0, discarded = false;
      child.stdout.on('data', (piece) => {
        received += piece.length;
        if (!discarded && received >= 256 * 1024) { discarded = true; child.discardOutput('stdout'); }
      });
      const info = await done;
      t.ok('discardOutput の後は、子が詰まらずに終わり（終了コード 0）、ホストが受け取る量は 16 MiB に届かない', info !== null && info.code === 0 && discarded && received < 4 * 1024 * 1024, JSON.stringify({ info, received, discarded }));
      // run() の上限（maxOutputChars）も同じ道を通る
      const r = await run(NODE, [flood], { maxOutputChars: 4096, timeoutMs: 60_000 });
      t.ok('run() の上限を超えた出力は読み捨てられ、結果は上限で切れて終わる（truncated・終了コード 0）', r.exitCode === 0 && r.truncated === true && r.stdout.length === 4096 && !r.timedOut, JSON.stringify(shape(r)).slice(0, 300));
    }

    // ---- 起こす途中で止めて戻った後に、遅れて起きた子の出力は onOutput に届かない
    {
      await warmSpawnPool();
      const jobs0 = spawnPoolStats().jobs;
      const lateMark = marker('late-output');
      const controller = new AbortController();
      const pieces = [];
      // 止める操作を無視する子（killWith）にして、戻った後に遅れて起きた子が、出力を書く余地を残す
      const startedAt = Date.now();
      const p = callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 1_200 }, () => run(NODE, ['-e', `process.stdout.write('late'); require('node:fs').writeFileSync(${JSON.stringify(lateMark)}, 'x')`], {
        signal: controller.signal, killDeadlineMs: 200, killWith: () => {}, onOutput: (stream, piece) => pieces.push([stream, piece]),
      }));
      setTimeout(() => controller.abort(), 50);
      const r = await Promise.race([p, sleep(15_000).then(() => null)]);
      const returnedMs = Date.now() - startedAt;
      const ran = await until(() => fs.existsSync(lateMark), 20_000);
      const closedAll = await until(() => spawnPoolStats().jobs === jobs0, 20_000);
      t.ok('起こす途中で止めて killDeadlineMs で戻った run() は、起きた子を待たずに戻り（固まりの 1200ms より前）、結果は空', r !== null && r.stopped === true && r.stdout === '' && returnedMs < 1_000, `${returnedMs}ms ${JSON.stringify(r && shape(r))}`);
      t.ok('遅れて起きた子が出力を書いても（印のファイルで確認）、onOutput は呼ばれず、結果にも入らない', ran && closedAll && pieces.length === 0 && r?.stdout === '', JSON.stringify({ ran, closedAll, pieces }));
    }

    // ---- killUnder は、まだ待ち行列にある起動を待たずに取り消す（待ち行列が長くても、起きた子を取りこぼさない）
    {
      await warmSpawnPool();
      const place = fs.mkdtempSync(path.join(dir, 'queued-place-'));
      const queuedMark = marker('queued-b');
      // 先の起動（cwd は追跡の外）が起動専用プロセスを 1500ms 止める間、後の起動（place の中）は待ち行列で待つ
      const first = callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 1_500 }, () => run(NODE, ['-e', '0'], { timeoutMs: 30_000 }));
      const queuedBefore = spawnPoolStats().queued;
      const second = run(NODE, writer(queuedMark, 0), { cwd: place, timeoutMs: 30_000 });
      const queuedDuring = spawnPoolStats().queued;
      const t0 = Date.now();
      const killed = await killUnder(place, { list: [] });
      const killMs = Date.now() - t0;
      const [a, b] = await Promise.all([first, second]);
      t.ok('待ち行列で待っていた起動は、killUnder が待たずに取り消す（先の起動の 1500ms の遅れを待たない）', queuedDuring === queuedBefore + 1 && killMs < 1_000 && killed.roots === 0, `${killMs}ms ${JSON.stringify({ queuedBefore, queuedDuring, killed })}`);
      t.ok('取り消された起動の子は起きず（印のファイルが書かれない）、先の起動は無事に終わる', a.exitCode === 0 && b.exitCode === null && !fs.existsSync(queuedMark), JSON.stringify({ a: shape(a), b: shape(b), exists: fs.existsSync(queuedMark) }));
    }

    // ---- 待ち行列の間に書いた stdin の、渡せなかった失敗は write のコールバックに伝わる
    {
      // IPC の送信の失敗は実物では起こしにくいので、別の node で、起動専用プロセスへの stdin 操作（t: 'in'）の送信だけを失敗させる
      const script = path.join(dir, 'queued-stdin.mjs');
      fs.writeFileSync(script, [
        `import { createRequire, syncBuiltinESMExports } from 'node:module';`,
        `const cp = createRequire(import.meta.url)('node:child_process');`,
        `const realSpawn = cp.spawn;`,
        `let injected = 0;`,
        `cp.spawn = function (command, args) {`,
        `  const proc = realSpawn.apply(this, arguments);`,
        `  if (String(args?.[0] ?? '').endsWith('spawn-helper.mjs')) {`,
        `    const send = proc.send;`,
        `    proc.send = function (message, callback) {`,
        `      if (message?.t === 'in') { injected++; if (typeof callback === 'function') process.nextTick(callback, Object.assign(new Error('injected send failure'), { code: 'ERR_IPC_CHANNEL_CLOSED' })); return false; }`,
        `      return send.apply(this, arguments);`,
        `    };`,
        `  }`,
        `  return proc;`,
        `};`,
        `syncBuiltinESMExports();`,
        `const { spawnOffloaded, spawnPoolStats, warmSpawnPool } = await import(${JSON.stringify(POOL)});`,
        `const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));`,
        `const warm = await warmSpawnPool();`,
        `process.env.AGENT_HOST_SPAWN_TEST_STALL_MS = '1200';`,
        `const first = spawnOffloaded(process.execPath, ['-e', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });`,
        `delete process.env.AGENT_HOST_SPAWN_TEST_STALL_MS;`,
        `const second = spawnOffloaded(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: ['pipe', 'pipe', 'pipe'] });`,
        `if (!first || !second) { console.log(JSON.stringify({ warm, error: 'inline' })); process.exit(0); }`,
        `for (const child of [first, second]) { child.stdout.resume(); child.stderr.resume(); }`,
        `second.stdin.on('error', () => {});`,
        `const queued = spawnPoolStats().queued;`,
        `const t0 = Date.now();`,
        `const written = await Promise.race([`,
        `  new Promise((resolve) => second.stdin.write('hello', (error) => resolve({ error: error ? { code: error.code ?? null, message: String(error.message) } : null, ms: Date.now() - t0, exitedAtCallback: second.exitCode !== null }))),`,
        `  sleep(8000).then(() => ({ timeout: true })),`,
        `]);`,
        `if (second.pending) await new Promise((resolve) => { second.once('spawn', resolve); second.once('error', resolve); });`,
        `const closed = new Promise((resolve) => second.once('close', () => resolve(true)));`,
        `second.kill('SIGKILL');`,
        `await Promise.race([closed, sleep(10000)]);`,
        `console.log(JSON.stringify({ warm, queued, injected, written }));`,
      ].join('\n'));
      const r = await run(NODE, [script], { timeoutMs: 60_000 });
      let parsed = null;
      try { parsed = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* 下で失敗にする */ }
      t.ok('前提: 遅い起動の間に 2 つ目が待ち行列に並び、待ち行列の間に書いた stdin の送信が（待ち行列を出たとき）失敗する', r.exitCode === 0 && parsed?.warm === true && parsed?.queued === 1 && parsed?.injected >= 1, `${JSON.stringify(parsed)} ${r.stderr.slice(0, 300)}`);
      t.ok('待ち行列の間に書いた stdin の送信が失敗したら、write のコールバックに EWORKER で届く（子が終わるのを待たない）', parsed?.written?.error?.code === 'EWORKER' && parsed.written.exitedAtCallback === false && parsed.written.ms < 3_000, JSON.stringify(parsed));
    }

    // ---- 起動専用プロセスが落ち続けたら無効になり、以後は主スレッドで起こす（別の node で試す。この試験のプロセスに残さない）
    {
      const script = path.join(dir, 'disable.mjs');
      fs.writeFileSync(script, [
        `import { run } from ${JSON.stringify(CORE)};`,
        `import { spawnPoolStats, warmSpawnPool } from ${JSON.stringify(POOL)};`,
        `const mode = process.argv[2];`,
        `const rounds = mode === 'boot' ? 3 : 5;`,
        `if (mode === 'boot') process.env.AGENT_HOST_SPAWN_READY_MS = '1';`,
        `if (mode === 'lost') process.env.AGENT_HOST_SPAWN_TEST_CRASH = 'before';`,
        `const warmed = [];`,
        `const failures = [];`,
        `for (let i = 0; i < rounds; i++) {`,
        `  warmed.push(await warmSpawnPool());`,
        `  if (mode === 'lost') { const r = await run(process.execPath, ['-e', '0'], { timeoutMs: 20000 }); failures.push(r.startCode ?? null); }`,
        `}`,
        `const mid = spawnPoolStats();`,
        `delete process.env.AGENT_HOST_SPAWN_TEST_CRASH;`,
        `delete process.env.AGENT_HOST_SPAWN_READY_MS;`,
        `const after = await run(process.execPath, ['-e', 'process.stdout.write("inline-ok")'], { timeoutMs: 20000 });`,
        `const end = spawnPoolStats();`,
        `console.log(JSON.stringify({ warmed, failures, disabled: mid.disabled, helperLost: mid.helperLost, out: after.stdout, code: after.exitCode, inlineDisabled: end.inline.disabled ?? 0, helpers: end.helpers, warmAfter: await warmSpawnPool() }));`,
      ].join('\n'));
      for (const [mode, label] of [['lost', '起動専用プロセスが起こす前に 5 回落ち続けたら'], ['boot', '起動専用プロセスが 3 回起きなかったら']]) {
        const r = await run(NODE, [script, mode], { timeoutMs: 60_000 });
        let parsed = null;
        try { parsed = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* 下で失敗にする */ }
        t.ok(`${label}無効になり、以後は主スレッドで起こして結果は変わらない（起動専用プロセスは残らない・warm は false）`, r.exitCode === 0 && parsed?.disabled === true && parsed?.out === 'inline-ok' && parsed?.code === 0 && parsed?.inlineDisabled >= 1 && parsed?.helpers === 0 && parsed?.warmAfter === false && (mode !== 'lost' || (parsed?.failures?.length === 5 && parsed.failures.every(code => code === 'EWORKER'))), `${JSON.stringify(parsed)} ${r.stderr.slice(0, 300)}`);
      }
    }

    // ---- 起動専用プロセスの数の上限（最後。以後は増えたプロセスが残る）
    {
      const done = [];
      const jobs = await withEnv({ AGENT_HOST_SPAWN_WORKERS: 4 }, async () => {
        const list = Array.from({ length: 8 }, (_, i) => callWith({ AGENT_HOST_SPAWN_TEST_STALL_MS: 300 }, () => run(NODE, ['-e', `process.stdout.write("j${i}")`], { timeoutMs: 30_000 })).then(r => { done.push(r.stdout); return r; }));
        const stats = spawnPoolStats();
        let peak = stats.helpers;
        const sampler = setInterval(() => { peak = Math.max(peak, spawnPoolStats().helpers); }, 10);
        const results = await Promise.all(list);
        clearInterval(sampler);
        return { stats, peak, results };
      });
      t.ok('起動専用プロセスは指定した上限（AGENT_HOST_SPAWN_WORKERS=4）まで・残りは待ち行列（8 件を一度に頼む）', jobs.peak <= 5 && jobs.stats.queued >= 4, JSON.stringify({ ...jobs.stats, peak: jobs.peak }));
      t.ok('待ち行列の分も全部終わり、結果は混ざらない', jobs.results.every((r, i) => r.exitCode === 0 && r.stdout === `j${i}`), JSON.stringify(jobs.results.map(r => r.stdout)));
    }

    // ---- ホストが居なくなる: 待っている間は終わらせず、待つものが無ければ終わりを止めない。起動専用プロセスも終わる
    {
      const script = path.join(dir, 'standalone.mjs');
      fs.writeFileSync(script, [
        `import { run } from ${JSON.stringify(CORE)};`,
        `import { spawnPoolStats, warmSpawnPool } from ${JSON.stringify(POOL)};`,
        `const first = await run(process.execPath, ['-e', 'process.stdout.write("a")']);`,
        `const warm = await warmSpawnPool();`,
        `const second = await run(process.execPath, ['-e', 'setTimeout(() => process.stdout.write("b"), 400)']);`,
        `const stats = spawnPoolStats();`,
        `console.log(JSON.stringify({ a: first.stdout, b: second.stdout, code: second.exitCode, warm, inline: stats.inline, offloaded: stats.offloaded, helperPid: stats.pids[0] }));`,
      ].join('\n'));
      const started = Date.now();
      const r = await run(NODE, [script], { timeoutMs: 30_000 });
      const elapsed = Date.now() - started;
      let parsed = null;
      try { parsed = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* 下で失敗にする */ }
      t.ok('単体の node が run() を待つ間は終わらず、待つものが無くなれば自然に終わる（起動専用プロセスが終了を止めない）', r.exitCode === 0 && !r.timedOut && parsed?.b === 'b' && parsed?.code === 0 && elapsed < 15_000, `${elapsed}ms ${JSON.stringify(shape(r))} ${r.stderr.slice(0, 300)}`);
      t.ok('準備ができる前の最初の呼び出しは主スレッドで起こし、その理由（warming）が残る。準備後は起動専用プロセスで起こす', parsed?.a === 'a' && parsed?.warm === true && (parsed?.inline?.warming ?? 0) >= 1 && parsed?.offloaded === 1, JSON.stringify(parsed));
      t.ok('ホストが終わったら、起動専用プロセスも終わる', Number.isInteger(parsed?.helperPid) && await until(() => !alive(parsed.helperPid), 10_000), `helperPid=${parsed?.helperPid}`);
    }
    {
      // 起動専用プロセスの側の終わり方: IPC が切れたら、起こした子を木ごと止めて自分も終わる（Windows ではホストが落ちるとジョブごと終わるが、
      // それ以外と、ホストが生きたまま切れる場合のための経路）
      const proc = spawn(NODE, [HELPER, String(process.pid)], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced', windowsHide: true, cwd: dir });
      stray.push(proc.pid);
      const messages = [];
      proc.on('message', message => messages.push(message));
      proc.stderr.resume();
      const exited = new Promise(resolve => proc.once('exit', (code, signal) => resolve({ code, signal })));
      const wait = (type) => until(() => messages.some(message => message.t === type), 15_000);
      const ready = await wait('ready');
      proc.send({ t: 'spawn', id: 1, command: NODE, args: HANG, options: { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: process.env, cwd: dir } }, () => {});
      const spawned = await wait('spawn');
      const childPid = messages.find(message => message.t === 'spawn')?.pid;
      stray.push(childPid);
      const childAlive = Number.isInteger(childPid) && alive(childPid);
      proc.disconnect();
      const info = await Promise.race([exited, sleep(15_000).then(() => null)]);
      t.ok('起動専用プロセスは、IPC が切れると自分も終わり、起こした子も残さない', ready && spawned && childAlive && info !== null && await until(() => !alive(childPid), 10_000), JSON.stringify({ ready, spawned, childPid, childAlive, info }));
    }
  } finally {
    restoreWorkers();
    for (const pid of stray) { if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 'SIGKILL'); } catch { /* 既に終わっている */ } } }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 後で消える */ }
  }
}
