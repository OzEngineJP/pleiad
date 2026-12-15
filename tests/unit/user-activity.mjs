// 人の操作の報告（web/user-activity.mjs）: 物理の入力だけを、REPORT_MS に 1 回まで app.userActive へ知らせる。
// 開きっぱなしのタブが（自動の読み直し・つなぎ直しで）クラウドのホストの時計を延ばし続けないこと。
import { createUserActivityReporter, INPUT_EVENTS, REPORT_MS } from '../../web/user-activity.mjs';
import { stoppedTreatment, stoppedMessageKey } from '../../web/stopped-treatment.mjs';

export const name = 'user-activity';
export const title = '人の操作の報告: 物理の入力だけを間引いて知らせる・失敗したら次の入力で送り直す・止まったクラウドは起こさない';

function fixture({ fail = false } = {}) {
  const listeners = new Map();
  const target = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const clock = { at: 1_000_000 };
  const calls = [];
  const state = { fail };
  const reporter = createUserActivityReporter({ target, now: () => clock.at,
    send: () => { calls.push(clock.at); return state.fail ? Promise.reject(new Error('stopped')) : Promise.resolve(); } });
  const press = async (type = 'keydown', event = { isTrusted: true }) => {
    listeners.get(type)?.(event);
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { reporter, listeners, clock, calls, state, press };
}

export default async function (t) {
  const f = fixture();
  f.reporter.start();
  t.ok('キー・クリック・ホイールの入力だけを聞く（動き・スクロールは聞かない）',
    JSON.stringify([...f.listeners.keys()].sort()) === JSON.stringify([...INPUT_EVENTS].sort()) && !f.listeners.has('pointermove') && !f.listeners.has('scroll'));

  await f.press('keydown');
  t.ok('最初の入力はすぐ知らせる', f.calls.length === 1);
  await f.press('pointerdown');
  await f.press('wheel');
  f.clock.at += REPORT_MS - 1;
  await f.press('keydown');
  t.ok('間引く間は知らせない（入力が続いても REPORT_MS に 1 回）', f.calls.length === 1);
  f.clock.at += 1;
  await f.press('keydown');
  t.ok('REPORT_MS たったら次の入力で知らせる', f.calls.length === 2);

  await f.press('keydown', { isTrusted: false });
  f.clock.at += REPORT_MS * 10;
  await f.press('keydown', { isTrusted: false });
  t.ok('スクリプトが起こした入力は人の操作ではない', f.calls.length === 2);

  // 入力が無ければ、何時間たっても送らない（タブを開いただけ・自動の読み直しでは時計は延びない）
  f.clock.at += 6 * 60 * 60_000;
  t.ok('入力が無い間は何も送らない', f.calls.length === 2);

  const down = fixture({ fail: true });
  down.reporter.start();
  await down.press('keydown');
  t.ok('止まっているなどで失敗しても、画面は落ちない', down.calls.length === 1);
  down.state.fail = false;
  await down.press('keydown');
  t.ok('失敗した後は、間引かずに次の入力で送り直す', down.calls.length === 2);
  await down.press('keydown');
  t.ok('送れたら、また間引く', down.calls.length === 2);

  f.reporter.stop();
  t.ok('stop で聞くのをやめる', f.listeners.size === 0);

  // 止まったクラウドの扱い: 起こさない（人の入力ごとに起こすと、止めた意味が無い）
  t.ok('app.userActive は止まったクラウドを起こさない', stoppedTreatment('app.userActive', {}) === 'background');
  t.ok('app.userActive は裏の op として分類済み', stoppedMessageKey(stoppedTreatment('app.userActive')) === 'stopped.background');
}
