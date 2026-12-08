// 起動でサーバーの ready を待つ（desktop/boot-wait.cjs）。LLM は呼ばない。時計は偽物（setTimer・clearTimer・now を渡す）。
//   - 60 秒の固定の上限で落とさない: slowMs を過ぎても失敗にせず「まだ起動中」を知らせ、ready が届けば解ける
//   - ready が届いたら、出している知らせを signal で閉じる
//   - 知らせで「待つ」なら renoticeMs 後にまた知らせ、「やめる」なら code 'cancelled'
//   - 上限 limitMs を越えたら code 'timeout'（文は timeoutMessage）。サーバーが終わったら code 'exited'
//   - connect の失敗は describeError の文と元の code。connect の 'cancelled' はそのまま
//   - nudge は今すぐ知らせる（二重起動）
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

export const name = 'desktop-boot-wait';
export const title = '起動でサーバーの ready を待つ: 遅いときは知らせて待ち続け、やめる・上限・終了・つなぐ失敗を分ける';

const require = createRequire(import.meta.url);
const { waitForServerReady, SLOW_NOTICE_MS, BOOT_LIMIT_MS } = require('../../desktop/boot-wait.cjs');
const { SERVER_START_TIMEOUT_MS } = require('../../desktop/server-boot.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

function clock() {
  let at = 0, seq = 0;
  const timers = new Map();
  return {
    now: () => at,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { fn, due: at + ms }); return id; },
    clearTimer: id => { timers.delete(id); },
    async advance(ms) {
      const end = at + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, x]) => x.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
        if (!next) break;
        at = next[1].due;
        timers.delete(next[0]);
        next[1].fn();
        for (let i = 0; i < 3; i++) await tick();
      }
      at = end;
      for (let i = 0; i < 3; i++) await tick();
    },
    pending: () => timers.size,
  };
}

function setup({ connect = null, choices = [], limitMs = 600_000 } = {}) {
  const c = clock();
  const messages = new EventEmitter();
  const worker = new EventEmitter();
  const notices = [];
  const notice = ({ elapsedMs, signal }) => new Promise(resolve => {
    const entry = { elapsedMs, signal, closed: false };
    notices.push(entry);
    signal.addEventListener('abort', () => { entry.closed = true; resolve(null); });
    const choice = choices.shift();
    if (choice) queueMicrotask(() => resolve(choice));
  });
  const wait = waitForServerReady({ messages, worker, connect, notice, slowMs: 60_000, renoticeMs: 120_000, limitMs,
    describeError: error => `described:${error.code}`, exitMessage: () => 'exited-text', timeoutMessage: () => 'timeout-text',
    setTimer: c.setTimer, clearTimer: c.clearTimer, now: c.now });
  let outcome = null;
  wait.promise.then(value => { outcome = { ok: true, value }; }, error => { outcome = { ok: false, error }; });
  return { c, messages, worker, notices, wait, outcome: () => outcome };
}

export default async function (t) {
  t.ok('既定: 知らせは 60 秒、上限はパイプの経路の上限（server-boot.cjs）より後', SLOW_NOTICE_MS === 60_000 && BOOT_LIMIT_MS > SERVER_START_TIMEOUT_MS && SERVER_START_TIMEOUT_MS >= 5 * 60_000,
    JSON.stringify({ SLOW_NOTICE_MS, BOOT_LIMIT_MS, SERVER_START_TIMEOUT_MS }));
  {
    // 前の固定の上限（60 秒）を越えて 63 秒で ready が届く（今回の更新の直後の起動の速さ）
    const s = setup();
    await s.c.advance(59_000);
    const before = s.notices.length;
    await s.c.advance(2_000);
    t.ok('60 秒を過ぎても失敗にせず、「まだ起動中」を 1 回知らせる', before === 0 && s.notices.length === 1 && s.outcome() === null && s.notices[0].elapsedMs === 60_000, JSON.stringify(s.notices));
    await s.c.advance(2_000);
    s.messages.emit('message', { type: 'ready', port: 7499 });
    await tick();
    t.ok('63 秒で ready が届けば解け、かかった時間を返す', s.outcome()?.ok === true && s.outcome().value.message.port === 7499 && s.outcome().value.elapsedMs === 63_000, JSON.stringify(s.outcome()));
    t.ok('ready が届いたら、出している知らせを閉じる', s.notices[0].closed === true && s.notices[0].signal.aborted === true);
    t.ok('解けた後は時計を残さず、ready の受け手も外す', s.c.pending() === 0 && s.messages.listenerCount('message') === 0, `timers=${s.c.pending()} listeners=${s.messages.listenerCount('message')}`);
  }
  {
    const s = setup({ choices: ['wait'] });
    await s.c.advance(60_000);
    await s.c.advance(119_000);
    const once = s.notices.length;
    await s.c.advance(1_000);
    t.ok('「待つ」を選んだら、renoticeMs の後にもう一度知らせる', once === 1 && s.notices.length === 2 && s.notices[1].elapsedMs === 180_000 && s.outcome() === null, JSON.stringify(s.notices.map(n => n.elapsedMs)));
  }
  {
    const s = setup({ choices: ['quit'] });
    await s.c.advance(60_000);
    t.ok('「待つのをやめる」を選んだら code cancelled で終わる', s.outcome()?.ok === false && s.outcome().error.code === 'cancelled', JSON.stringify(s.outcome()));
  }
  {
    const s = setup({ limitMs: 600_000 });
    await s.c.advance(599_000);
    const before = s.outcome();
    await s.c.advance(1_000);
    t.ok('上限を越えたら code timeout（文は timeoutMessage）。知らせも閉じる',
      before === null && s.outcome()?.ok === false && s.outcome().error.code === 'timeout' && s.outcome().error.message === 'timeout-text' && s.notices.every(n => n.closed), JSON.stringify(s.outcome()));
  }
  {
    const s = setup();
    await s.c.advance(10_000);
    s.worker.emit('exit', 1);
    await tick();
    t.ok('ready の前にサーバーが終わったら code exited（文は exitMessage）', s.outcome()?.ok === false && s.outcome().error.code === 'exited' && s.outcome().error.message === 'exited-text', JSON.stringify(s.outcome()));
  }
  {
    let seen = null;
    const s = setup({ connect: signal => { seen = signal; return Promise.reject(Object.assign(new Error('raw'), { code: 'unresponsive' })); } });
    await s.c.advance(0);
    t.ok('connect の失敗は describeError の文と元の code', s.outcome()?.ok === false && s.outcome().error.message === 'described:unresponsive' && s.outcome().error.code === 'unresponsive', JSON.stringify(s.outcome()));
    t.ok('connect には、待ちが済んだら中断する signal を渡す', seen?.aborted === true);
  }
  {
    const s = setup({ connect: () => Promise.reject(Object.assign(new Error('stopped waiting'), { code: 'cancelled' })) });
    await s.c.advance(0);
    t.ok('connect の cancelled は文を作り直さずそのまま', s.outcome()?.error?.code === 'cancelled' && s.outcome().error.message === 'stopped waiting', JSON.stringify(s.outcome()));
  }
  {
    let signal = null;
    const s = setup({ connect: sig => { signal = sig; return new Promise(() => {}); } });
    await s.c.advance(5_000);
    s.wait.nudge();
    for (let i = 0; i < 3; i++) await tick();
    t.ok('nudge は 60 秒を待たずに今すぐ知らせる（二重起動）', s.notices.length === 1 && s.notices[0].elapsedMs === 5_000, JSON.stringify(s.notices));
    s.wait.nudge();
    for (let i = 0; i < 3; i++) await tick();
    t.ok('知らせを出している間の nudge は重ねない', s.notices.length === 1);
    s.messages.emit('message', { type: 'ready', port: 1 });
    await tick();
    t.ok('ready が届けば、待っている connect の signal も中断する', signal?.aborted === true && s.outcome()?.ok === true);
  }
}
