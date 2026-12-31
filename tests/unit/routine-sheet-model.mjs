import { createRoutineSheet } from '../../web/channels/routine-sheet.mjs';
import { headingButton, botBlock } from '../../web/channels/routine-entry.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { withPage } from '../lib/channels-page.mjs';
// ルーティンの編集のシート・脇・見出しの決まりごと（web/channels/routine-model.mjs・routine-store.mjs。DOM に触れない）と、入口の配線。
// 画面の打鍵は tests/browser/routine-sheet.cjs。
import {
  KINDS, DISABLED_KINDS, deviceZone, defaultTrigger, defaultRoutineMode, validRoutineMode, newDraft, fromRoutine, switchKind, fieldsOf, sameDraft, validate,
  parseCron, nextCron, describeCron, nextRun, dayKind, sortForSide, lastFailed, listOf, applyChange, minutesText, triggerText, daysText, timeText,
} from '../../web/channels/routine-model.mjs';
import { nextFireAt } from '../../web/channels/routine-schedule.mjs';
import { createRoutineStore, getRoutineStore, reloadWorkspaceRoutines, routineStoreEvent } from '../../web/channels/routine-store.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'routine-sheet-model';
export const title = 'ルーティンの編集: 検査・保存する欄・cron の見積もり・脇の並べ方・一覧の写し・入口の配線';

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const fmtTime = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };

// 辞書の代わり（キーと変数をそのまま並べる）
const tt = (key, vars = {}) => `${key.replace('channels:routines.', '')}${Object.keys(vars).length ? `(${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(',')})` : ''}`;

const MODES = { default: { scope: 'workspace', autonomy: 'ask' }, plan: { scope: 'none', autonomy: 'ask' }, bypass: { scope: 'full', autonomy: 'never' } };

export default async function (t) {
  // ---- 種類・既定
  t.ok('種類は 6 つで、webhook も選べる', KINDS.join() === 'daily,weekly,interval,cron,event,webhook' && DISABLED_KINDS.length === 0);
  t.ok('種類ごとの既定のトリガ', defaultTrigger('daily').at === '09:00' && defaultTrigger('weekly').days.join() === '1' && defaultTrigger('interval').minutes === 30
    && defaultTrigger('cron').expr === '0 9 * * 1-5' && defaultTrigger('event').on === 'failed' && defaultTrigger('event').scope === 'all');
  t.ok('種類を替えても時刻は引き継ぐ（毎日 → 毎週）。同じ種類なら同じもの', switchKind({ kind: 'daily', at: '07:30', weekdaysOnly: true }, 'weekly').at === '07:30'
    && switchKind({ kind: 'interval', minutes: 5 }, 'cron').kind === 'cron' && switchKind(defaultTrigger('cron'), 'cron').expr === '0 9 * * 1-5');

  // ---- 承認モードの既定: 無人で動くので「確認なし・制限なし」は写さない
  t.ok('bot が都度確認ならそれを使う', defaultRoutineMode(MODES, 'default') === 'default' && defaultRoutineMode(MODES, 'plan') === 'plan');
  t.ok('bot が全部自動なら、語彙の既定（default）にする', defaultRoutineMode(MODES, 'bypass') === 'default');
  t.ok('語彙に default が無ければ強くないものの先頭。全部自動だけの語彙はそれしか無い', defaultRoutineMode({ ask: MODES.default, yolo: MODES.bypass }, 'yolo') === 'ask'
    && defaultRoutineMode({ yolo: MODES.bypass }, 'yolo') === 'yolo' && defaultRoutineMode({}, 'x') === '');
  t.ok('バックエンドを替えて語彙に無いモードは語彙の既定へ。あれば保つ', validRoutineMode(MODES, 'plan') === 'plan' && validRoutineMode({ yolo: MODES.bypass }, 'default') === 'yolo');

  // ---- 検査
  const base = () => ({ ...newDraft({ botId: 'b_owl', channelId: 'c_daily', mode: 'default' }), name: '朝のまとめ', prompt: '失敗した会話をまとめて' });
  t.ok('そろっていれば保存できる', validate(base()).ok);
  const bad = (patch) => validate({ ...base(), ...patch }).errors;
  t.ok('名前・指示が空（空白だけ）は落とす', bad({ name: '  ' }).name === 'name' && bad({ prompt: '\n' }).prompt === 'prompt');
  t.ok('bot・チャンネルが無いのは落とす', bad({ botId: '' }).bot === 'bot' && bad({ channelId: '' }).channel === 'channel');
  t.ok('時刻が空・形が違うのは落とす', bad({ trigger: { kind: 'daily', at: '', weekdaysOnly: false } }).trigger === 'time' && bad({ trigger: { kind: 'daily', at: '24:00', weekdaysOnly: false } }).trigger === 'time');
  t.ok('毎週は曜日が 1 つ以上要る', bad({ trigger: { kind: 'weekly', days: [], at: '09:00' } }).trigger === 'days' && !bad({ trigger: { kind: 'weekly', days: [0], at: '09:00' } }).trigger);
  t.ok('間隔は 1 分以上。時間帯は両端があり、違う時刻', bad({ trigger: { kind: 'interval', minutes: 0 } }).trigger === 'minutes'
    && bad({ trigger: { kind: 'interval', minutes: 30, window: { from: '09:00', to: '09:00' } } }).trigger === 'window'
    && bad({ trigger: { kind: 'interval', minutes: 30, window: { from: '09:00', to: '' } } }).trigger === 'window'
    && !bad({ trigger: { kind: 'interval', minutes: 30, window: { from: '22:00', to: '06:00' } } }).trigger);
  t.ok('cron は 5 欄で読めるものだけ', bad({ trigger: { kind: 'cron', expr: '0 9 * *' } }).trigger === 'cron' && bad({ trigger: { kind: 'cron', expr: '61 9 * * *' } }).trigger === 'cron'
    && bad({ trigger: { kind: 'cron', expr: '*/0 * * * *' } }).trigger === 'cron' && !bad({ trigger: { kind: 'cron', expr: '*/15 9-17 * * 1-5' } }).trigger);
  t.ok('イベントは 3 つのどれか。webhook は作れる', !bad({ trigger: { kind: 'event', on: 'waiting', scope: 'all' } }).trigger && bad({ trigger: { kind: 'event', on: 'x', scope: 'all' } }).trigger === 'event'
    && !bad({ trigger: { kind: 'webhook', hookId: '' } }).trigger);

  // ---- 保存する欄
  const f = fieldsOf({ ...base(), name: ' 朝のまとめ ', prompt: ' 調べて\n', trigger: { kind: 'weekly', days: [0, 3, 1, 3], at: '09:00', extra: 1 }, approvalTimeoutMin: 0 });
  t.ok('保存する欄: 前後の空白を除き、曜日は重複なく昇順、余計な欄は持たない、期限が無ければ 30 分', f.name === '朝のまとめ' && f.prompt === '調べて' && f.trigger.days.join() === '0,1,3' && !('extra' in f.trigger) && f.approvalTimeoutMin === 30);
  t.ok('間隔の時間帯が片方だけなら持たない', !('window' in fieldsOf({ ...base(), trigger: { kind: 'interval', minutes: 30, window: { from: '09:00', to: '' } } }).trigger));
  t.ok('cron は空白を 1 つに畳む', fieldsOf({ ...base(), trigger: { kind: 'cron', expr: '  0   9 *  * 1-5 ' } }).trigger.expr === '0 9 * * 1-5');
  const routine = { id: 'r_1', name: '夜の見回り', botId: 'b_owl', channelId: 'c_daily', prompt: '見回って', trigger: { kind: 'daily', at: '23:00', weekdaysOnly: false }, mode: 'default', approvalTimeoutMin: 15, paused: false, createdBy: { kind: 'human' }, createdAt: 1 };
  const d1 = fromRoutine(routine);
  t.ok('ルーティンから下書きを作ると、直さない限り同じ内容。直すと違う', sameDraft(d1, fromRoutine(routine)) && !sameDraft({ ...d1, prompt: '別' }, fromRoutine(routine)));
  d1.trigger.at = '08:00';
  t.ok('下書きはルーティンと領域を共有しない（直しても元は変わらない）', routine.trigger.at === '23:00');
  t.ok('通知: 新しい下書きは毎回（all）・ルーティンの値を引き継ぐ・無い（前の版）・知らない値は all・保存する欄に入る', base().notify === 'all' && fromRoutine({ ...routine, notify: 'off' }).notify === 'off'
    && d1.notify === 'all' && fromRoutine({ ...routine, notify: 'loud' }).notify === 'all' && fieldsOf({ ...base(), notify: 'attention' }).notify === 'attention' && fieldsOf({ ...base(), notify: 'x' }).notify === 'all');

  // ---- cron
  const c = parseCron('*/15 9-17 * * 1-5');
  t.ok('cron: 一覧・範囲・刻みを解く。曜日 7 は日曜', c.minute.size === 4 && c.hour.size === 9 && c.dow.size === 5 && parseCron('0 0 * * 7').dow.has(0) && parseCron('5/20 * * * *').minute.has(45));
  t.ok('cron: 読めない式は null', parseCron('') === null && parseCron('* * * *') === null && parseCron('0-70 * * * *') === null && parseCron('a * * * *') === null && parseCron('5-3 * * * *') === null);
  // 2026-10-03 は土曜日
  t.ok('cron: 平日の 9:00 の次は、土曜からなら月曜 10/5', fmtTime(nextCron('0 9 * * 1-5', at(2026, 10, 3, 10, 0))) === '10/5 9:00', fmtTime(nextCron('0 9 * * 1-5', at(2026, 10, 3, 10, 0))));
  t.ok('cron: 今ちょうどの分は含めない（その次）', fmtTime(nextCron('30 9 * * *', at(2026, 10, 5, 9, 30))) === '10/6 9:30' && fmtTime(nextCron('30 9 * * *', at(2026, 10, 5, 9, 29))) === '10/5 9:30');
  t.ok('cron: 日と曜日の両方を指定したときはどちらかに合えばよい（OR）', fmtTime(nextCron('0 0 1 * 1', at(2026, 10, 3, 0, 0))) === '10/5 0:00' && fmtTime(nextCron('0 0 1 * 1', at(2026, 10, 30, 12, 0))) === '11/1 0:00');
  t.ok('cron: 月の指定・うるう日（2/29）を見る。サーバーと同じ探索（数年先まで）でも無ければ null', fmtTime(nextCron('0 12 29 2 *', at(2027, 12, 1))) === '2/29 12:00' && nextCron('0 12 31 2 *', at(2026, 3, 1)) === null && nextCron('0 12 29 2 *', at(2026, 3, 1)) === at(2028, 2, 29, 12, 0));
  t.ok('cron: 読めない式は null', nextCron('x', 0) === null);
  t.ok('cron の読み下し: 毎日・平日・曜日の指定。それ以外は null', JSON.stringify(describeCron('0 9 * * *')) === '{"kind":"daily","at":"09:00"}'
    && JSON.stringify(describeCron('30 7 * * 1-5')) === '{"kind":"weekdays","at":"07:30"}' && JSON.stringify(describeCron('0 9 * * 1,4')) === '{"kind":"weekly","at":"09:00","days":[1,4]}'
    && describeCron('*/5 * * * *') === null && describeCron('0 9 1 * *') === null && describeCron('0 9 * 3 *') === null);

  // ---- 毎日・毎週の次の時刻
  const sat = at(2026, 10, 3, 10, 0);
  t.ok('毎日: 今日の時刻がまだ先なら今日、過ぎていれば明日', fmtTime(nextRun({ kind: 'daily', at: '23:00', weekdaysOnly: false }, sat)) === '10/3 23:00' && fmtTime(nextRun({ kind: 'daily', at: '09:00', weekdaysOnly: false }, sat)) === '10/4 9:00');
  t.ok('毎日（平日だけ）: 土曜の朝なら月曜', fmtTime(nextRun({ kind: 'daily', at: '09:00', weekdaysOnly: true }, sat)) === '10/5 9:00');
  t.ok('毎週: 指定の曜日だけ。日曜と木曜なら土曜からは日曜', fmtTime(nextRun({ kind: 'weekly', days: [0, 4], at: '09:00' }, sat)) === '10/4 9:00' && nextRun({ kind: 'weekly', days: [], at: '09:00' }, sat) === null);
  t.ok('間隔・イベント・webhook・時刻が不正なものは見積もらない', nextRun({ kind: 'interval', minutes: 5 }, sat) === null && nextRun({ kind: 'event', on: 'done', scope: 'all' }, sat) === null && nextRun({ kind: 'daily', at: '', weekdaysOnly: false }, sat) === null);
  t.ok('今日・明日・それ以外', dayKind(at(2026, 10, 3, 23, 0), sat) === 'today' && dayKind(at(2026, 10, 4, 0, 5), sat) === 'tomorrow' && dayKind(at(2026, 10, 6, 9, 0), sat) === 'date' && dayKind(at(2026, 10, 2, 9, 0), sat) === 'date');

  // ---- 脇の並べ方
  const rs = [
    { id: 'p', name: '依存の更新', paused: true, nextAt: 5 },
    { id: 'e', name: 'イベント', nextAt: null },
    { id: 'b', name: 'b', nextAt: 300 },
    { id: 'a', name: 'a', nextAt: 100 },
    { id: 'a2', name: 'A2', nextAt: 100 },
  ];
  t.ok('脇: 次の時刻の近い順 → 時刻の無いもの → 一時停止。同じ時刻は名前順', sortForSide(rs).map((r) => r.id).join() === 'a,a2,b,e,p');
  t.ok('脇: 入力を変えない・空でも落ちない', rs[0].id === 'p' && sortForSide(undefined).length === 0);
  t.ok('直近の失敗だけ「失敗」', lastFailed({ last: { state: 'failed' } }) && !lastFailed({ last: { state: 'done' } }) && !lastFailed({}) && !lastFailed(null));

  // ---- 一覧の写し
  t.ok('routines.list の返りは { routines } でも配列でも読む。id の無い行は捨てる', listOf({ routines: [{ id: 'r_1' }, { name: 'x' }, null] }).length === 1 && listOf([{ id: 'r_2' }]).length === 1 && listOf(null).length === 0 && listOf({}).length === 0);
  let list = [{ id: 'r_1', name: 'a', nextAt: 10 }];
  list = applyChange(list, { routine: { id: 'r_1', name: 'b' } });
  t.ok('出来事: 同じ id は上書き。nextAt が来なければ古い値を保つ', list.length === 1 && list[0].name === 'b' && list[0].nextAt === 10);
  list = applyChange(list, { routine: { id: 'r_1', nextAt: 99 } });
  t.ok('出来事: nextAt が来たら新しい値', list[0].nextAt === 99);
  list = applyChange(list, { routine: { id: 'r_2', name: 'c' } });
  t.ok('出来事: 知らない id は足す。removed は外す。どちらも無ければそのまま', list.length === 2 && applyChange(list, { removed: 'r_1' }).length === 1 && applyChange(list, {}) === list);

  // ---- 文言（辞書の代わりの t）
  t.ok('分の読み方: 分・時間・日', minutesText(30, tt) === 'unit.minutes(count=30)' && minutesText(120, tt) === 'unit.hours(count=2)' && minutesText(1440, tt) === 'unit.days(count=1)' && minutesText(90, tt) === 'unit.minutes(count=90)');
  t.ok('時刻は先頭の 0 を落とす', timeText('09:05') === '9:05' && timeText('23:00') === '23:00' && timeText('') === '');
  t.ok('曜日は月から日の順に並べて区切る', daysText([0, 3, 1], tt) === 'day.1daySepday.3daySepday.0');
  t.ok('トリガの読み', triggerText({ kind: 'daily', at: '09:00', weekdaysOnly: true }, tt).startsWith('text.weekdays') && triggerText({ kind: 'daily', at: '09:00', weekdaysOnly: false }, tt).startsWith('text.daily')
    && triggerText({ kind: 'interval', minutes: 30, window: { from: '09:00', to: '19:00' } }, tt).includes('text.window') && triggerText({ kind: 'cron', expr: '0 9 * * *' }, tt).includes('expr=0 9 * * *')
    && triggerText({ kind: 'event', on: 'failed', scope: 'all' }, tt) === 'text.event.failed' && triggerText({ kind: 'webhook', hookId: 'h' }, tt) === 'text.webhook');

  // ---- 一覧の写し（store）: 読めなければ失敗・出来事で更新・購読の後始末
  const calls = [];
  let fail = true;
  const host = { invoke: async (op, args) => { calls.push(op); if (fail) throw new Error('unknown op'); return { routines: [{ id: 'r_1', name: 'a', botId: 'b_owl', channelId: 'c_1', nextAt: 5 }, { id: 'r_2', name: 'b', botId: 'b_lynx', channelId: 'c_1' }] }; } };
  setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73');
  let clock = 1000;
  const store = createRoutineStore(host, { now: () => clock, backoff: [5, 5] });
  let notified = 0;
  const off = store.subscribe(() => { notified += 1; });
  await new Promise((r) => setTimeout(r, 40));
  t.ok('routines.list も写しも読めないときは失敗を一度だけ伝える', store.list().length === 0 && store.failed && !store.loaded && calls[0] === 'routines.list' && notified === 1);
  t.ok('読めない間は待ちを置いて決まった回数だけ読み直し、そのあとは呼び続けない', calls.length === 3, `${calls.length} 回`);
  fail = false;
  store.onEvent({ type: 'channelPost' });
  await new Promise((r) => setTimeout(r, 20));
  t.ok('待ちの間の出来事では読み直さない（作業中の出来事のたびに呼ばない）', store.list().length === 0 && calls.length === 3);
  clock += 10;
  store.onEvent({ type: 'channelPost' });   // 待ちが明けたら、ほかの出来事でも読み直す
  await new Promise((r) => setTimeout(r, 20));
  t.ok('次の出来事で読み直す。チャンネル・bot ごとに引ける', store.list().length === 2 && store.forChannel('c_1').length === 2 && store.forBot('b_owl').length === 1 && store.get('r_2')?.name === 'b');
  store.onEvent({ type: 'routinesChanged', routine: { id: 'r_3', name: 'c', botId: 'b_owl', channelId: 'c_2' } });
  t.ok('routinesChanged はその場で当てる', store.list().length === 3 && store.forChannel('c_2').length === 1);
  store.onEvent({ type: 'routinesChanged', removed: 'r_3' });
  store.put({ id: 'r_1', name: 'a2' });
  store.drop('r_2');
  t.ok('removed・put・drop', store.list().length === 1 && store.get('r_1').name === 'a2' && store.get('r_1').nextAt === 5);
  off();

  fail = true;
  store.put({ id: 'r_1', last: { state: 'working' } });
  await store.refresh();
  t.ok('一覧の一時的な失敗では表示も所属の判定も保つ', store.get('r_1')?.name === 'a2' && store.loaded && !store.failed && store.hasCurrentList);
  await store.invalidate();
  t.ok('再接続後は前の行を表示しても所属の判定は待つ', store.list().length === 1 && !store.failed && !store.hasCurrentList);
  host.items = { list: () => [
    { id: 'r_1', hostId: store.hostId, name: 'updated', createdAt: 0, trigger: { kind: 'interval', minutes: 60 } },
    { id: 'r_2', hostId: store.hostId, createdAt: 0, trigger: { kind: 'daily', at: '08:00' } },
  ] };
  clock = Date.UTC(2026, 0, 10);
  await store.refresh();
  t.ok('写しの定義に同じ行の最後の実行だけを残す', store.get('r_1')?.name === 'updated'
    && store.get('r_1')?.last?.state === 'working' && !store.get('r_2')?.last);
  t.ok('停止中のホスト自身が動かす定間隔・毎日の次回は今から数える',
    store.list().length === 2 && store.list().every(r => r.runsHere && r.nextAt > clock));
  await store.invalidate({ reset: true });
  t.ok('ワークスペースを変えたら前の行も所属も捨てる', !store.list().length && !store.loaded && !store.hasCurrentList);
  delete host.items;

  const timerCalls = [];
  const timerStore = createRoutineStore({ invoke: async (op) => { timerCalls.push(op); throw new Error('unknown op'); } }, { backoff: [5] });
  const offTimer = timerStore.subscribe(() => {});
  await timerStore.refresh();
  offTimer();
  await new Promise((r) => setTimeout(r, 30));
  t.ok('購読を全部外したら、予約済みの再読み込みは鳴らない', timerCalls.length === 1, `${timerCalls.length} 回`);

  const refreshCalls = [];
  const refreshStore = createRoutineStore({ invoke: async (op) => { refreshCalls.push(op); return { routines: [] }; } });
  const offFirst = refreshStore.subscribe(() => {});
  await new Promise((r) => setTimeout(r, 5));
  offFirst();
  refreshStore.onEvent({ type: 'routinesChanged', routine: { id: 'r_after', name: 'after' } });
  const offSecond = refreshStore.subscribe(() => {});
  await new Promise((r) => setTimeout(r, 5));
  offSecond();
  t.ok('購読が無い間の出来事のあとは、次の購読で読み直す', refreshCalls.length === 2, `${refreshCalls.length} 回`);

  // 再接続中はホスト一覧が空になり、切り替えの瞬間には購読が外れている。
  {
    let reads = 0;
    const source = { invoke: async () => ({ routines: [{ id: ++reads === 1 ? 'personal' : 'org' }] }) };
    const cached = getRoutineStore(source);
    const off = cached.subscribe(() => {});
    await cached.waitForCurrentList();
    off();
    await reloadWorkspaceRoutines(source);
    t.ok('購読が外れたホストは切替時に古い一覧を捨て、まだ読みに行かない', reads === 1 && !cached.list().length);
    const stop = cached.subscribe(() => {});
    try {
      await new Promise(resolve => setImmediate(resolve));
      t.ok('同じホストを再購読すると切替先だけを表示する', reads === 2 && cached.list().map(r => r.id).join() === 'org');
    } finally { stop(); }
  }

  // ---- ホストごとの写し: 手元は実 ID の鍵、ほかのホストは別の一覧。出来事は届いたホストだけへ当てる
  const scopedCalls = [];
  const scopedHost = {
    invokeBase: async (op) => { scopedCalls.push(['hostownzzzzzzzzzzzzl56od73', op]); return { routines: [{ id: 'r_local', name: 'local' }] }; },
    invokeOn: async (hostId, op) => { scopedCalls.push([hostId, op]); return { routines: [{ id: `r_${hostId}`, name: hostId }] }; },
  };
  const localStore = getRoutineStore(scopedHost, 'hostownzzzzzzzzzzzzl56od73');
  const studioStore = getRoutineStore(scopedHost, 'studiozzzzzzzzzzzzzzzzzzzz');
  t.ok('手元の ID を省いても同じ store、ほかのホストは別の store', getRoutineStore(scopedHost) === localStore && studioStore !== localStore);
  await Promise.all([localStore.refresh(), studioStore.refresh()]);
  t.ok('一覧は混ざらない（local・studio に分かれて読む）', localStore.list().map((r) => r.id).join() === 'r_local' && studioStore.list().map((r) => r.id).join() === 'r_studiozzzzzzzzzzzzzzzzzzzz'
    && scopedCalls.some(([h, op]) => h === 'hostownzzzzzzzzzzzzl56od73' && op === 'routines.list') && scopedCalls.some(([h, op]) => h === 'studiozzzzzzzzzzzzzzzzzzzz' && op === 'routines.list'), JSON.stringify(scopedCalls));
  routineStoreEvent(scopedHost, { type: 'routinesChanged', hostId: 'studiozzzzzzzzzzzzzzzzzzzz', routine: { id: 'r_s2', name: 'remote only' } });
  t.ok('hostId 付きの routinesChanged はそのホストだけへ当てる', studioStore.list().length === 2 && localStore.list().length === 1);
  routineStoreEvent(scopedHost, { type: 'routinesChanged', routine: { id: 'r_l2', name: 'local only' } });
  t.ok('hostId の無い routinesChanged は手元だけへ当てる', localStore.list().length === 2 && studioStore.list().length === 2);

  await withPage(async ui => {
    const saved = [], trials = [];
    const zone = deviceZone() === 'Asia/Tokyo' ? 'Etc/UTC' : 'Asia/Tokyo';
    const service = {
      openRoutineDialog: ui.openRoutineDialog,
      loadModes: async () => ({ modes: MODES }),
      async invoke(op, args) {
        if (op === 'bots.list') return { bots: [{ id: 'b_owl', backend: 'claude', name: 'Owl' }] };
        if (op === 'channels.list') return { channels: [{ id: 'c_daily', kind: 'channel', name: 'daily' }] };
        if (op === 'routines.run') trials.push(args);
        if (op === 'routines.get') return { ...base(), id: args.routineId,
          ...(args.routineId === 'r2' ? { trigger: { kind: 'interval', minutes: 30, window: { from: '09:00', to: '18:00' }, timeZone: zone } } : {}) };
        if (op === 'routines.update') { saved.push(args); return { ...args, id: args.routineId }; }
        return {};
      },
    };
    const sheet = createRoutineSheet(service, { onClose() {} });
    const savedRow = { id: 'r1', name: 'Daily', botId: 'b_owl', channelId: 'c_daily' };
    const access = createStoppedCloudAccess({ read: async () => ({ state: 'ready', channels: [], sessions: [], routines: [savedRow] }) });
    let menu, opened;
    const stopped = { ...service, hostStateOf: () => 'cloud-stopped',
      showChannelMenu: (_, entries) => { menu = entries; }, openRoutine: d => { opened = d; },
      invoke: async (op, args) => op === 'routines.list' ? access.request('hostownzzzzzzzzzzzzl56od73', op) : service.invoke(op, args) };
    const store = getRoutineStore(stopped);
    await store.refresh();
    const heading = headingButton(stopped, { id: savedRow.channelId });
    heading.click();
    menu?.[0].onClick?.();
    t.ok('見出しで控えの行は開かず追加は使える', menu?.[0].disabled && menu[0].title && !opened && !menu[1].disabled);
    const block = botBlock(stopped);
    block.setBot(savedRow.botId);
    const row = block.el.querySelector('.bp-rt');
    row.click();
    t.ok('bot のページで控えの行は開かず追加は使える', row.disabled && row.title && !opened && !block.el.querySelector('.bp-rt-add').disabled);
    const coldSheet = createRoutineSheet(stopped, { onClose() {} });
    stopped.hostStateOf = () => 'ready';
    await coldSheet.open({ routineId: savedRow.id });
    t.ok('接続しても一覧の更新までは控えの行から直接編集を開けない', !document.getElementById('rsName'));
    stopped.hostStateOf = () => 'cloud-stopped';
    await coldSheet.open();
    t.ok('組織の停止中も作成を開ける', Boolean(document.getElementById('rsName')));
    coldSheet.dismiss();
    const old = { ...stopped, invoke: async () => { throw new Error('offline'); } };
    const oldHeading = headingButton(old, { id: savedRow.channelId });
    await getRoutineStore(old).waitForCurrentList();
    menu = null;
    oldHeading.click();
    menu?.[1].onClick();
    t.ok('控えが読めないときも見出しから追加できる', opened?.channelId === savedRow.channelId);
    const personal = { ...stopped, items: { workspaceId: () => null,
      list: kind => kind === 'routine' ? [{ ...base(), id: 'r1' }] : null },
      invoke: async (op, args) => op === 'routines.get' ? null : service.invoke(op, args) };
    await getRoutineStore(personal).refresh();
    const personalSheet = createRoutineSheet(personal, { onClose() {} });
    await personalSheet.open({ routineId: 'r1' });
    t.ok('個人の停止中も保存先から編集を開ける', document.getElementById('rsName')?.value === base().name);
    personalSheet.dismiss();
    await sheet.open({ routineId: 'r1' });
    const name = document.getElementById('rsName');
    t.ok('編集を開くと保存済みの名前が出る', name.value === base().name);
    for (const value of ['', '夕方のまとめ']) {
      name.value = value;
      name.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('rsSave').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('空欄は保存せず、有効な名前だけ保存する', saved.length === (value ? 1 : 0));
    }
    t.ok('変更したルーティンが脇の一覧にも反映される', saved[0]?.routineId === 'r1'
      && getRoutineStore(service).get('r1')?.name === '夕方のまとめ');
    await sheet.open({ routineId: 'r1' });
    document.getElementById('rsTryBtn').click();
    await new Promise(resolve => setImmediate(resolve));
    t.ok('試しに動かす操作は保存先を指定して試行だけを頼む', trials[0]?.routineId === 'r1' && trials[0].dryRun === true);
    sheet.dismiss();
    await sheet.open({ routineId: 'r2' });
    document.getElementById('rsEvery').click();
    await new Promise(resolve => setImmediate(resolve));
    document.querySelector('[data-key="min:30"]').click();
    const renamed = document.getElementById('rsName');
    renamed.value = '昼のまとめ';
    renamed.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('rsSave').click();
    await new Promise(resolve => setImmediate(resolve));
    t.ok('同じ間隔を選び直しても実行時間帯を保つ', saved.at(-1)?.trigger?.timeZone === zone);
    sheet.dismiss();
  });

  // ---- 時刻帯: 画面で入れた時刻 = サーバーが動かす時刻。入力は端末の時刻帯で読み、見積もりもサーバーと同じ式で出す
  {
    const dev = deviceZone();
    const wallIn = (ms, timeZone) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
    t.ok('時刻帯: 新しいトリガ（毎日・毎週・間隔・cron）は作る人の端末の時刻帯を持つ。出来事・webhook は持たない',
      ['daily', 'weekly', 'interval', 'cron'].every((k) => defaultTrigger(k).timeZone === dev) && !('timeZone' in defaultTrigger('event')) && !('timeZone' in defaultTrigger('webhook')));
    const legacyRow = { id: 'r_1', name: '朝', botId: 'b_owl', channelId: 'c_daily', prompt: 'p', trigger: { kind: 'daily', at: '09:00', weekdaysOnly: false }, mode: 'default', approvalTimeoutMin: 30, paused: false, timeZone: 'Etc/UTC' };
    const opened = fromRoutine(legacyRow);
    t.ok('時刻帯: 時刻帯の無い前の版のルーティンを開くと、いま動いている時刻帯（行の timeZone）が入る。直さず保存しても発火の時刻は変わらない',
      opened.trigger.timeZone === 'Etc/UTC' && fieldsOf(opened).trigger.timeZone === 'Etc/UTC');
    t.ok('時刻帯: 時刻帯を持つトリガはそのまま開く（行の timeZone で上書きしない）', fromRoutine({ ...legacyRow, trigger: { ...legacyRow.trigger, timeZone: 'Asia/Tokyo' } }).trigger.timeZone === 'Asia/Tokyo');
    t.ok('時刻帯: 間隔（時間帯なし）は時刻帯を保存しない・時間帯ありなら保存する',
      !('timeZone' in fieldsOf({ ...base(), trigger: { kind: 'interval', minutes: 30, timeZone: dev } }).trigger)
      && fieldsOf({ ...base(), trigger: { kind: 'interval', minutes: 30, window: { from: '09:00', to: '18:00' }, timeZone: dev } }).trigger.timeZone === dev);
    // 画面の見積もり = サーバーの nextFireAt（同じ関数）。クラウドのホスト（UTC）に PC（JST）から作っても、入れた時刻が実際の時刻
    const after = Date.UTC(2026, 11, 14, 0, 0);
    const tokyoCron = { kind: 'cron', expr: '0 9 28 * *', timeZone: 'Asia/Tokyo' };
    t.ok('時刻帯: 見積もり（nextRun）は、トリガの時刻帯で数える（`0 9 28 * *` の Asia/Tokyo は 12/28 00:00Z = 9:00 JST）。UTC なら 09:00Z',
      nextRun(tokyoCron, after) === Date.UTC(2026, 11, 28, 0, 0) && nextRun({ ...tokyoCron, timeZone: 'UTC' }, after) === Date.UTC(2026, 11, 28, 9, 0) && wallIn(nextRun(tokyoCron, after), 'Asia/Tokyo') === '09:00');
    t.ok('時刻帯: 毎日・毎週・cron の見積もりも、サーバー（nextFireAt）と同じ瞬間になる（間隔は画面で見積もらない）', [
      { kind: 'daily', at: '09:00', weekdaysOnly: false, timeZone: 'Asia/Tokyo' }, { kind: 'daily', at: '09:00', weekdaysOnly: true, timeZone: 'America/New_York' }, { kind: 'weekly', days: [1], at: '07:00', timeZone: 'Asia/Tokyo' },
      { kind: 'cron', expr: '*/15 9-17 * * 1-5', timeZone: 'Europe/London' },
    ].every((tr) => nextRun(tr, after) === nextFireAt(tr, after) && nextRun(tr, after) !== null));
    t.ok('時刻帯: 見積もりの時刻帯を省けば端末の時刻帯（画面の入力はそれで読む）', nextCron('0 9 * * *', after) === nextCron('0 9 * * *', after, dev));
  }
}
