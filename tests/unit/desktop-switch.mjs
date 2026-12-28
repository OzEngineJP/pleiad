// 更新の切り替えはロック後に旧サーバーを通常停止し、新サーバーを通常起動する。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sw = require('../../desktop/switch.cjs');

export const name = 'desktop-switch';
export const title = 'サーバー更新: ロック・通常停止・通常起動・失敗時の復旧';
// desktop/main.cjs が使う switch.cjs の control の形の契約。PR の速い検査で、shard にかかわらず main.cjs の偽の部品の suite と一緒に流す（tests/lib/runner-plan.mjs の TRAITS）
export const traits = ['desktop-main'];

const OLD = { appVersion: '1.0.0', build: 'aaaaaaaaaaaa' };
const NEW = { appVersion: '1.0.1', build: 'bbbbbbbbbbbb' };

function machine({ lock = { ok: true }, locks = null, stop = { ok: true }, startNew, startPrevious, ask = 'later', reattach = true, check = { check: 1, ipc: [1, 1], dataSchema: 2, dataSchemaFound: 2 }, prelaunch = false, prelaunchFails = false, canRetry = null } = {}) {
  const calls = [];
  // 待ち（effects.delay）は手で終える。waits に、待ちを頼まれた間隔が積まれる
  const waits = [];
  const timers = [];
  const queue = locks ? [...locks] : null;
  const heldChild = { id: 'turn:session-1', alive: true };
  const early = prelaunch ? {
    prelaunch: async () => { calls.push('prelaunch'); if (prelaunchFails) throw new Error('spawn failed'); },
    cancelPrelaunch: async () => { calls.push('cancelPrelaunch'); },
  } : {};
  const effects = {
    ...early,
    prepare: async () => { calls.push('prepare'); return { ok: true, runtime: { root: 'runtime', key: 'new' }, mode: 'detached' }; },
    check: async () => { calls.push('check'); return check; },
    lock: async () => { calls.push('lock'); return queue ? (queue.length > 1 ? queue.shift() : queue[0]) : lock; }, unlock: () => calls.push('unlock'),
    delay: ms => new Promise(resolve => { waits.push(ms); timers.push(resolve); }),
    ...(canRetry ? { canRetry } : {}),
    stopOld: async () => { calls.push('stopOld'); return stop; },
    reattachOld: async () => { calls.push('reattachOld'); return reattach; },
    startNew: async () => { calls.push('startNew'); return startNew ? startNew() : { ...NEW, port: 7420, token: 'token' }; },
    startPrevious: async () => { calls.push('startPrevious'); return startPrevious ? startPrevious() : { ...OLD, port: 7420, token: 'token' }; },
    reload: async () => calls.push('reload'), restart: async () => calls.push('restart'),
    fallback: async () => calls.push('fallback'), failed: async () => calls.push('failed'),
    ask: async () => ask,
  };
  let clock = 1_000_000;
  const control = sw.createSwitch({ server: OLD, target: NEW, effects, now: () => clock });
  /** 待ちを 1 つ終える（間隔が来たことにする） */
  const elapse = () => { const done = timers.shift(); if (done) done(); };
  return { control, calls, heldChild, waits, elapse, effects };
}

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check) { for (let i = 0; i < 200 && !check(); i++) await tick(); }

export default async function (t) {
  {
    // S2 の ready の上限は、起動の待ち（server-boot.cjs の SERVER_START_TIMEOUT_MS。10 分）とは別の 60 秒のまま（過ぎたら前の版へ戻す）
    const seen = [];
    const boot = { SERVER_START_TIMEOUT_MS: 600_000, serverEnv: () => ({}), serverLogFile: () => 'server.log', launchServer: async () => ({ pid: 1 }),
      startAndConnect: async (options) => { seen.push(options.timeoutMs); throw new Error('stop here'); } };
    const effects = sw.createSwitchEffects({ link: { on() {}, off() {}, leave() {} }, ready: { port: 1, token: 't' }, boot, alive: () => false,
      runtimeLib: () => ({ stableCliEnv: () => ({}) }) });
    const failed = await effects.startNew({ root: 'r', key: 'k', appDir: 'a', nodeExe: 'n' }, 'detached').then(() => null, (error) => error);
    t.ok('切り替え: S2 を待つ上限は READY_TIMEOUT_MS（60 秒）で、起動の上限（10 分）を使わない', sw.READY_TIMEOUT_MS === 60_000 && seen[0] === 60_000 && failed?.message === 'stop here', JSON.stringify(seen));
  }
  {
    // createSwitchEffects: 切り替え先の版を PLEIAD_QUEUED_RESUME_VERSION として渡し、新しいサーバーが委譲の待ち行列を復元する
    const seen = [];
    const boot = { SERVER_START_TIMEOUT_MS: 600_000, serverEnv: options => { seen.push(options); return { queued: options.queuedResumeVersion }; }, serverLogFile: () => 'server.log', launchServer: async () => ({ pid: 1, stop: () => false }),
      startAndConnect: async options => { await options.launch(); throw new Error('stop here'); } };
    const effects = sw.createSwitchEffects({ link: { on() {}, off() {}, leave() {} }, ready: { port: 1, token: 't' }, boot, alive: () => false,
      runtimeLib: () => ({ stableCliEnv: () => ({}) }), queuedResumeVersion: () => '1.0.1' });
    await effects.startNew({ root: 'r', key: 'k', appDir: 'a', nodeExe: 'n' }, 'detached').catch(() => {});
    t.ok('切り替えで起こすサーバーへ、切り替え先の版を委譲の待ち行列の復元の印として渡す', seen[0]?.queuedResumeVersion === '1.0.1', String(seen[0]?.queuedResumeVersion));   // options は process.env（秘密を含み得る）を持つので、出力に載せない
  }

  t.ok('ビルドが異なれば更新する', sw.needsSwitch(OLD, NEW));
  t.ok('同じ版とビルドなら更新しない', !sw.needsSwitch(OLD, { ...OLD }));
  t.ok('互換性検査が通る', sw.judgeCheck({ check: 1, ipc: [1, 1], dataSchema: 2, dataSchemaFound: 2 }).ok);
  t.ok('データ形式が異なれば互換性検査で止める', sw.judgeCheck({ check: 1, ipc: [1, 1], dataSchema: 3, dataSchemaFound: 2 }).reason === 'schema');

  {
    const { control, calls, heldChild } = machine({ startNew: () => {
      return heldChild.alive ? { ...NEW, port: 7420, token: 'token' } : null;
    } });
    const result = await control.run();
    t.ok('作業中でも待たずにロック・旧サーバーの通常停止・新サーバーの通常起動へ進む',
      result.state === 'done' && calls.join(' ') === 'prepare check lock stopOld startNew reload', calls.join(' '));
    t.ok('新サーバーの起動時にも保持役の子が残っている', heldChild.alive && result.server.build === NEW.build);
  }

  {
    // 更新ロックを断られたら、旧サーバーを止めず、間隔を置いて自動でやり直す（以前は failed で終わり、二度とやり直さなかった）
    const { control, calls, waits, elapse } = machine({ locks: [{ ok: false, reason: 'busy', sessions: [{ sessionId: 's1', title: 'a' }] }, { ok: false, reason: 'busy' }, { ok: true }] });
    const run = control.run();
    await until(() => control.snapshot().state === 'waiting');
    const first = control.snapshot();
    t.ok('更新ロックを断られたら failed で終えず、waiting で待つ（旧サーバーは止めない）',
      first.state === 'waiting' && first.attempts === 1 && first.error === 'busy' && first.blockers[0]?.sessionId === 's1' && !calls.includes('stopOld') && waits.length === 1, JSON.stringify(first));
    t.ok('次のやり直しの時刻を載せる（画面が「次は何時ごろ」と出す）', first.nextRetryAt === 1_000_000 + sw.RETRY_DELAYS_MS[0]);
    elapse();
    await until(() => control.snapshot().attempts === 2);
    t.ok('間隔を置いて 2 回目もやり直し、断られれば間隔を延ばして待つ',
      control.snapshot().state === 'waiting' && waits.join() === [sw.RETRY_DELAYS_MS[0], sw.RETRY_DELAYS_MS[1]].join() && calls.filter(c => c === 'lock').length === 2, waits.join());
    elapse();
    const result = await run;
    t.ok('理由が解けたら自動でロックを取り、そのまま切り替えまで進む（利用者の操作は要らない）',
      result.state === 'done' && result.attempts === 0 && result.blockers.length === 0 && calls.join(' ') === 'prepare check lock lock lock stopOld startNew reload', calls.join(' '));
  }
  {
    // 間隔は表の最後で頭打ち
    const { control, waits, elapse } = machine({ lock: { ok: false, reason: 'busy' } });
    const run = control.run();
    for (let i = 1; i <= sw.RETRY_DELAYS_MS.length + 2; i++) { await until(() => waits.length === i); elapse(); }
    await until(() => waits.length === sw.RETRY_DELAYS_MS.length + 3);
    const last = sw.RETRY_DELAYS_MS.at(-1);
    t.ok('やり直しの間隔は決めた表のとおりに延び、最後の値で頭打ちになる', waits.slice(-2).every(ms => ms === last) && waits[0] === sw.RETRY_DELAYS_MS[0], waits.join());
    control.cancel();
    await run;
  }
  {
    // retry(): 待ちを切り上げて今すぐやり直す
    const { control, calls, waits } = machine({ locks: [{ ok: false, reason: 'turn' }, { ok: true }] });
    const run = control.run();
    await until(() => control.snapshot().state === 'waiting');
    t.ok('waiting のときの retry() は待ちを切り上げて、すぐロックをやり直す', control.retry() === true);
    const result = await run;
    t.ok('retry() の後、間隔の経過を待たずに切り替えが終わる', result.state === 'done' && waits.length === 1 && calls.filter(c => c === 'lock').length === 2, calls.join(' '));
    t.ok('終わった後（前の版ではない）の retry() は何もしない', control.retry() === false);
  }
  {
    // 利用者の更新・再起動・main の終了と重なる間は、やり直さずに次の間隔まで待つ
    let allowed = false;
    const { control, calls, waits, elapse } = machine({ locks: [{ ok: false, reason: 'busy' }, { ok: true }], canRetry: () => allowed });
    const run = control.run();
    await until(() => waits.length === 1);
    elapse();
    await until(() => waits.length === 2);
    t.ok('canRetry が false の間はロックを頼まず、次の間隔を待つ', calls.filter(c => c === 'lock').length === 1 && control.snapshot().state === 'waiting');
    allowed = true;
    elapse();
    const result = await run;
    t.ok('canRetry が true になったらやり直して切り替える', result.state === 'done' && calls.filter(c => c === 'lock').length === 2);
  }
  {
    // やり直しのロックの応答を待つ間に終了確認などが始まった（canRetry が false に変わった）ら、通っても旧サーバーを止めずロックを返す
    let allowed = true;
    const { control, calls, waits, elapse, effects } = machine({ locks: [{ ok: false, reason: '承認を待つ会話があります', sessions: [{ sessionId: 's1', title: 'a' }] }, { ok: true }], canRetry: () => allowed });
    const run = control.run();
    await until(() => waits.length === 1);
    let answer = null;
    const first = effects.lock;
    effects.lock = () => { calls.push('lock'); return new Promise(resolve => { answer = resolve; }); };
    elapse();
    await until(() => answer);
    t.ok('やり直しのロックの応答待ちの間は locking（attempts > 0）で、retry() は受け付ける（断らない）',
      control.snapshot().state === 'locking' && control.snapshot().attempts === 1 && control.retry() === true);
    allowed = false;
    answer({ ok: true });
    await until(() => waits.length === 2);
    t.ok('応答の前に canRetry が false になったら、unlock して stopOld に進まず、waiting に戻って次の間隔を待つ',
      control.snapshot().state === 'waiting' && control.snapshot().attempts === 2 && calls.includes('unlock') && !calls.includes('stopOld'), calls.join(' '));
    t.ok('そのときの理由と止めている会話は前の回の断りを引き継ぎ、画面に出る文に固定の英文を足さない',
      control.snapshot().error === '承認を待つ会話があります' && control.snapshot().blockers[0]?.sessionId === 's1', JSON.stringify(control.snapshot()));
    effects.lock = first;
    allowed = true;
    elapse();
    const result = await run;
    t.ok('canRetry が戻れば次の間隔で取り直して切り替える（ロックは 1 つずつ返している）',
      result.state === 'done' && calls.filter(c => c === 'unlock').length === 1, calls.join(' '));
  }
  {
    // 最初のロック（attempts = 0）の最中の retry() は、やり直しではないので今までどおり受け付けない
    const { control, effects } = machine();
    effects.lock = () => new Promise(() => {});
    control.run();
    await until(() => control.snapshot().state === 'locking');
    t.ok('最初のロックの最中（attempts = 0）の retry() は false', control.snapshot().attempts === 0 && control.retry() === false);
  }
  {
    // main が終わる（cancel）と、待っているやり直しは止まり、ロックも取らない
    const { control, calls } = machine({ lock: { ok: false, reason: 'busy' } });
    const run = control.run();
    await until(() => control.snapshot().state === 'waiting');
    control.cancel();
    const result = await run;
    t.ok('待っている間に main が終わったら、やり直さず cancelled で終える', result.state === 'cancelled' && !calls.includes('stopOld') && calls.filter(c => c === 'lock').length === 1);
  }
  {
    // cancel と同時にロックが通った場合は、取ったロックを返す
    let release;
    const { control, calls, effects } = machine();
    effects.lock = () => new Promise(resolve => { release = () => resolve({ ok: true }); });
    const again = sw.createSwitch({ server: OLD, target: NEW, effects: { ...effects, unlock: () => calls.push('unlock') } });
    const run = again.run();
    await until(() => Boolean(release));
    again.cancel();
    release();
    const result = await run;
    t.ok('ロックを待っている間に cancel されたら、通ったロックは返して止まる', result.state === 'cancelled' && calls.includes('unlock') && !calls.includes('stopOld'), calls.join(' '));
    void control;
  }
  {
    // 旧サーバーが止まらなかった（付け直せた）ときは、利用者が retry() で最初からやり直せる
    let stop = { ok: false, error: 'shutdown timeout' };
    const { control, calls, effects } = machine();
    effects.stopOld = async () => { calls.push('stopOld'); return stop; };
    const again = sw.createSwitch({ server: OLD, target: NEW, effects });
    const failed = await again.run();
    t.ok('旧サーバーが止まらず付け直せたときは、retryable な failed', failed.state === 'failed' && failed.retryable === true);
    stop = { ok: true };
    t.ok('retryable な failed は retry() で最初からやり直せる', again.retry() === true);
    await until(() => again.snapshot().state === 'done');
    t.ok('やり直しで切り替わる', again.snapshot().state === 'done' && !again.snapshot().retryable);
    void control;
  }

  {
    const { control, calls } = machine({ startNew: () => { throw new Error('new server failed'); } });
    const result = await control.run();
    t.ok('新サーバーが起動しなければ同じデータ置き場で旧版を起動し直す',
      result.state === 'done' && result.previous && calls.includes('startPrevious') && calls.includes('fallback'));
  }

  {
    const { control, calls } = machine({ stop: { ok: false, error: 'shutdown timeout' } });
    const result = await control.run();
    t.ok('旧サーバーが止まらなければ再接続を試し、更新を失敗として終える',
      result.state === 'failed' && calls.includes('reattachOld') && !calls.includes('startNew'));
  }

  {
    // Issue #386: 新しいサーバーのプロセスは、旧サーバーへ shutdown を送る前に起こす（MCP の口が閉じている間を縮める）
    const { control, calls } = machine({ prelaunch: true });
    const result = await control.run();
    t.ok('新サーバーのプロセスは旧サーバーの停止より前に起こし、その後で接続する',
      result.state === 'done' && calls.join(' ') === 'prepare check lock prelaunch stopOld startNew reload', calls.join(' '));
  }
  {
    const { control, calls } = machine({ prelaunch: true, prelaunchFails: true });
    const result = await control.run();
    t.ok('先に起こせなくても切り替えは止まらず、停止の後に今までどおり起こす',
      result.state === 'done' && !result.previous && calls.join(' ') === 'prepare check lock prelaunch stopOld startNew reload', calls.join(' '));
  }
  {
    const { control, calls } = machine({ prelaunch: true, stop: { ok: false, error: 'shutdown timeout' } });
    const result = await control.run();
    t.ok('旧サーバーが止まらなければ、先に起こした新サーバーを止めてから再接続する',
      result.state === 'failed' && calls.join(' ') === 'prepare check lock prelaunch stopOld cancelPrelaunch reattachOld unlock', calls.join(' '));
  }
  {
    // createSwitchEffects: 先に起こしたプロセスを startNew が 1 回だけ使い、起こし直さない。前の版へ戻すときは起こし直す
    const launches = [], stops = [], left = [];
    const boot = { SERVER_START_TIMEOUT_MS: 600_000, serverEnv: () => ({}), serverLogFile: () => 'server.log', isAlive: () => false,
      launchServer: async () => { const pid = 100 + launches.length; launches.push(pid); return { pid, stop: () => { stops.push(pid); return pid !== 101; } }; },   // 101 は、止める前に自分で終わっていた
      startAndConnect: async (options) => { const started = await options.launch(); throw Object.assign(new Error('stop here'), { pid: started.pid }); } };
    const effects = sw.createSwitchEffects({ link: { on() {}, off() {}, leave: reason => left.push(reason) }, ready: { port: 1, token: 't' }, boot, alive: () => false,
      runtimeLib: () => ({ stableCliEnv: () => ({}), locate: async () => ({ root: 'r', key: 'old', appDir: 'a', nodeExe: 'n' }) }) });
    const runtime = { root: 'r', key: 'k', appDir: 'a', nodeExe: 'n' };
    await effects.prelaunch(runtime, 'detached');
    const first = await effects.startNew(runtime, 'detached').then(() => null, error => error);
    const second = await effects.startNew(runtime, 'detached').then(() => null, error => error);
    t.ok('先に起こしたプロセスは startNew が 1 回だけ使う（起動は 1 回）。使い終えたら次は起こし直す',
      first?.pid === 100 && second?.pid === 101 && launches.length === 2, JSON.stringify([first?.pid, second?.pid, launches]));
    await effects.prelaunch(runtime, 'detached');
    await effects.cancelPrelaunch();
    await effects.cancelPrelaunch();
    t.ok('起こしたサーバーの後片付けは、起こした口の stop() に任せる。取り消しで止めるのは 1 回だけで、自分で終わっていたサーバーのつながりは手放さない',
      stops.join() === '100,101,102' && left.join() === 'switch-failed', JSON.stringify([stops, left]));
  }

  {
    const { control, calls } = machine({ ask: null, check: { check: 1, ipc: [2, 3], dataSchema: 2, dataSchemaFound: 2 } });
    const run = control.run();
    while (control.snapshot().state !== 'incompatible') await new Promise(resolve => setImmediate(resolve));
    t.ok('互換性を確かめられない版だけは更新を進めるか確認する', control.answer('later'));
    while (control.snapshot().state !== 'held') await new Promise(resolve => setImmediate(resolve));
    t.ok('あとでを選ぶと互換性が解決するまで旧サーバーを動かし続ける', !calls.includes('stopOld'));
    control.cancel();
    await run;
  }

  {
    // createSwitchEffects: update-lock に preserveTurns: true を付ける（付けないと、実行中のターンを全部「引き継げない」と数えて断られる）
    const sent = [];
    const effects = sw.createSwitchEffects({ link: { on() {}, off() {}, leave() {}, postMessage() {} }, ready: { port: 1, token: 't' }, request: async (type, extra) => { sent.push({ type, extra }); return { ok: true }; } });
    const lock = await effects.lock();
    t.ok('切り替えの update-lock は preserveTurns: true で頼む（再開できる実行中の会話では断られない）',
      lock.ok && sent.length === 1 && sent[0].type === 'update-lock' && sent[0].extra?.preserveTurns === true && sent[0].extra?.resumeQueued === true, JSON.stringify(sent));
    const canRetry = () => true;
    t.ok('canRetry は effects にそのまま渡る', sw.createSwitchEffects({ link: { on() {}, off() {}, leave() {} }, ready: { port: 1, token: 't' }, request: async () => ({}), canRetry }).canRetry === canRetry);
  }
  {
    // pendingNotice: 画面に出す、切り替えの待ちの知らせ
    const waiting = sw.pendingNotice({ state: 'waiting', error: 'busy', blockers: [{ sessionId: 's1', title: 'x' }], attempts: 2, nextRetryAt: 123 });
    t.ok('waiting は理由・止めている会話・次の時刻・やり直せることを載せる',
      waiting.state === 'waiting' && waiting.reason === 'busy' && waiting.blockers.length === 1 && waiting.nextRetryAt === 123 && waiting.retryable === true, JSON.stringify(waiting));
    t.ok('やり直しの途中（locking・attempts あり）も待ちのまま見せる', sw.pendingNotice({ state: 'locking', attempts: 1, blockers: [] })?.state === 'waiting');
    t.ok('前の版で動いている（done・previous）・旧サーバーが止まらなかった failed・held は知らせを出す',
      sw.pendingNotice({ state: 'done', previous: true })?.state === 'done' && sw.pendingNotice({ state: 'failed', retryable: true })?.state === 'failed' && sw.pendingNotice({ state: 'held' })?.state === 'held');
    t.ok('切り替えが要らない・終わった・進んでいる最中は知らせを出さない（null）',
      ['idle', 'current', 'preparing', 'stopping', 'starting', 'cancelled'].every(state => sw.pendingNotice({ state, attempts: 0 }) === null)
      && sw.pendingNotice({ state: 'done', previous: false }) === null && sw.pendingNotice({ state: 'failed', retryable: false }) === null && sw.pendingNotice(null) === null);
  }
}
