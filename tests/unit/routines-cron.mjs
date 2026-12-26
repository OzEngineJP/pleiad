// 5 欄の cron 式の解析と次の時刻・トリガの検査・次の発火・頻度の目安・イベントの選び方（core/routines/{cron,schedule,events}.mjs）。
// 時刻は PC の現地時刻（テストも new Date(年, 月, 日, 時, 分) の現地時刻で書くので、どのタイムゾーンでも同じ結果になる）。
import { parseCron, cronProblem, nextCron, CronError } from '../../web/channels/routine-cron.mjs';
import { validateTrigger, TriggerError, nextFireAt, firesPerWeek, isTimed, zoneOf, withZone } from '../../web/channels/routine-schedule.mjs';
import { eventOfOutcome, fromBotSide, matchingRoutines } from '../../core/routines/events.mjs';

export const name = 'routines-cron';
export const title = 'ルーティンの式: cron の解析と次の時刻・毎日/毎週/間隔（時間帯つき）の次の発火・トリガの検査・頻度の目安・イベントの選び方';

const at = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s, 0).getTime();
const fmt = (ms) => (ms === null ? 'null' : (() => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; })());
const next = (expr, after) => nextCron(parseCron(expr), after);

export default async function (t) {
  // ---- 解析
  const spec = parseCron('*/15 9-17 * * 1-5');
  t.ok('解析: */15 は 0・15・30・45 分、9-17 は 9〜17 時、1-5 は月〜金', [...spec.minute].join() === '0,15,30,45' && spec.hour.size === 9 && spec.hour.has(9) && spec.hour.has(17) && [...spec.dow].join() === '1,2,3,4,5');
  t.ok('解析: 曜日の 7 は日曜（0）・英語の 3 字（mon・jan）も読める', parseCron('0 0 * * 7').dow.has(0) && parseCron('0 0 1 jan mon').month.has(1) && parseCron('0 0 1 jan mon').dow.has(1));
  t.ok('解析: a/n は a から最後まで n おき、a,b,c と範囲の混在', [...parseCron('5/20 * * * *').minute].join() === '5,25,45' && [...parseCron('1,3-5,10 * * * *').minute].join() === '1,3,4,5,10');
  for (const [expr, why] of [['* * * *', '4 欄'], ['* * * * * *', '6 欄（秒）'], ['60 * * * *', '分の範囲外'], ['* 24 * * *', '時の範囲外'], ['* * 0 * *', '日の下限'], ['* * * 13 *', '月の範囲外'],
    ['* * * * 8', '曜日の範囲外'], ['5-3 * * * *', '逆向きの範囲'], ['*/0 * * * *', 'step 0'], ['a * * * *', '読めない語'], ['1,,2 * * * *', '空の項目'], ['', '空'], ['1/2/3 * * * *', 'step が 2 つ']]) {
    t.ok(`解析: 不正な式を断る（${why}）`, cronProblem(expr) !== null && (() => { try { parseCron(expr); return false; } catch (e) { return e instanceof CronError; } })());
  }
  t.ok('解析: 前後・間の余分な空白は許す', cronProblem('  0   9  *  *  1-5 ') === null && parseCron('  0   9  *  *  1-5 ').expr === '0 9 * * 1-5');

  // ---- 次の時刻
  t.ok('毎分: 12:00:30 の次は 12:01:00（秒以下は 0）', next('* * * * *', at(2026, 10, 5, 12, 0, 30)) === at(2026, 10, 5, 12, 1));
  t.ok('毎分: ちょうど 12:01:00 の次は 12:02（自分自身は含まない）', next('* * * * *', at(2026, 10, 5, 12, 1)) === at(2026, 10, 5, 12, 2));
  t.ok('毎日 9:00: 8:59 の次は当日 9:00、9:00 の次は翌日 9:00', next('0 9 * * *', at(2026, 10, 5, 8, 59)) === at(2026, 10, 5, 9) && next('0 9 * * *', at(2026, 10, 5, 9)) === at(2026, 10, 6, 9));
  t.ok('月末をまたぐ: 10/31 23:59 の次の毎日 0:00 は 11/1', next('0 0 * * *', at(2026, 10, 31, 23, 59)) === at(2026, 11, 1));
  t.ok('年をまたぐ: 12/31 23:59 → 1/1 0:00', next('0 0 * * *', at(2026, 12, 31, 23, 59)) === at(2027, 1, 1));
  // 2026-10-05 は月曜
  t.ok('平日だけ 9:00: 金曜 10:00 の次は月曜 9:00（週末を飛ばす）', next('0 9 * * 1-5', at(2026, 10, 9, 10)) === at(2026, 10, 12, 9), fmt(next('0 9 * * 1-5', at(2026, 10, 9, 10))));
  t.ok('曜日: 月曜 8:00 の次の「日曜 7:30」は 10/11', next('30 7 * * 0', at(2026, 10, 5, 8)) === at(2026, 10, 11, 7, 30));
  t.ok('日と曜日の両方を絞ると「どちらかに当たれば」: 13 日か金曜', next('0 0 13 * 5', at(2026, 10, 5)) === at(2026, 10, 9) && next('0 0 13 * 5', at(2026, 10, 9, 0, 0, 1)) === at(2026, 10, 13));
  t.ok('月の絞り: 3 月 1 日 0:00（10 月からは翌年）', next('0 0 1 3 *', at(2026, 10, 5)) === at(2027, 3, 1));
  t.ok('2 月 29 日は次のうるう年（2028）', next('0 0 29 2 *', at(2026, 10, 5)) === at(2028, 2, 29));
  t.ok('存在しない日（2 月 30 日）は null（8 年探して諦める）', next('0 0 30 2 *', at(2026, 10, 5)) === null);
  t.ok('時間帯を絞った毎分: 9:00〜9:02 の間の毎分、9:02 の次は翌日 9:00', next('0-2 9 * * *', at(2026, 10, 5, 9, 2)) === at(2026, 10, 6, 9));
  t.ok('*/n の刻み: 12:07 の次の */10 は 12:10', next('*/10 * * * *', at(2026, 10, 5, 12, 7)) === at(2026, 10, 5, 12, 10));

  // ---- トリガの検査
  const bad = (trigger) => { try { validateTrigger(trigger); return false; } catch (e) { return e instanceof TriggerError; } };
  t.ok('検査: daily は HH:MM（24 時間）・weekdaysOnly は真偽', validateTrigger({ kind: 'daily', at: '09:00', weekdaysOnly: true }).weekdaysOnly === true && validateTrigger({ kind: 'daily', at: '09:00' }).weekdaysOnly === false
    && bad({ kind: 'daily', at: '9:00' }) && bad({ kind: 'daily', at: '24:00' }) && bad({ kind: 'daily' }));
  t.ok('検査: weekly は曜日 0〜6 の重複なし・昇順', JSON.stringify(validateTrigger({ kind: 'weekly', days: [3, 1, 3], at: '07:30' }).days) === '[1,3]' && bad({ kind: 'weekly', days: [], at: '07:30' }) && bad({ kind: 'weekly', days: [7], at: '07:30' }));
  t.ok('検査: interval は分が整数 1〜10080・window は from と to が違う HH:MM', validateTrigger({ kind: 'interval', minutes: 30, window: { from: '09:00', to: '18:00' } }).window.to === '18:00'
    && bad({ kind: 'interval', minutes: 0 }) && bad({ kind: 'interval', minutes: 1.5 }) && bad({ kind: 'interval', minutes: 10081 }) && bad({ kind: 'interval', minutes: 5, window: { from: '09:00', to: '09:00' } }));
  t.ok('検査: cron は式を整えて持つ・不正は断る', validateTrigger({ kind: 'cron', expr: ' 0  9 * * 1-5 ' }).expr === '0 9 * * 1-5' && bad({ kind: 'cron', expr: '99 * * * *' }));
  t.ok('検査: event は on が done / failed / waiting・scope は all か空でない sessionIds（重複なし）', validateTrigger({ kind: 'event', on: 'failed' }).scope === 'all'
    && JSON.stringify(validateTrigger({ kind: 'event', on: 'done', scope: { sessionIds: ['a', 'a', 'b'] } }).scope) === '{"sessionIds":["a","b"]}'
    && bad({ kind: 'event', on: 'stopped' }) && bad({ kind: 'event', on: 'done', scope: { sessionIds: [] } }) && bad({ kind: 'event', on: 'done', scope: 'some' }));
  t.ok('検査: webhook は hookId だけ（受け口は P3。型と分岐の入れ物）。知らない種類・余計な欄は断る／落とす', validateTrigger({ kind: 'webhook', hookId: 'h_x', extra: 1 }).hookId === 'h_x' && !('extra' in validateTrigger({ kind: 'webhook', hookId: 'h_x', extra: 1 }))
    && bad({ kind: 'webhook' }) && bad({ kind: 'monthly' }) && bad(null) && bad('daily'));
  t.ok('時刻で動くのは daily・weekly・interval・cron だけ', ['daily', 'weekly', 'interval', 'cron'].every((kind) => isTimed({ kind })) && !isTimed({ kind: 'event' }) && !isTimed({ kind: 'webhook' }));

  // ---- 次の発火
  const daily = { kind: 'daily', at: '09:00', weekdaysOnly: false };
  t.ok('毎日: 基準の後の次の 9:00（現地時刻）', nextFireAt(daily, at(2026, 10, 5, 8)) === at(2026, 10, 5, 9) && nextFireAt(daily, at(2026, 10, 5, 9, 0, 0)) === at(2026, 10, 6, 9));
  t.ok('毎日（平日だけ）: 金曜の 9:00 の次は月曜の 9:00', nextFireAt({ ...daily, weekdaysOnly: true }, at(2026, 10, 9, 9)) === at(2026, 10, 12, 9));
  t.ok('毎週: 水・金 07:30、月曜の基準なら次は水曜', nextFireAt({ kind: 'weekly', days: [3, 5], at: '07:30' }, at(2026, 10, 5, 8)) === at(2026, 10, 7, 7, 30));
  t.ok('時刻で動かないトリガ（event・webhook）の次の発火は null', nextFireAt({ kind: 'event', on: 'done', scope: 'all' }, 0) === null && nextFireAt({ kind: 'webhook', hookId: 'h' }, 0) === null);
  const every30 = { kind: 'interval', minutes: 30 };
  t.ok('間隔: 基準（前に動いた時刻）から minutes 後', nextFireAt(every30, at(2026, 10, 5, 12, 0)) === at(2026, 10, 5, 12, 30));
  const window = { kind: 'interval', minutes: 30, window: { from: '09:00', to: '18:00' } };
  t.ok('間隔（時間帯つき）: 帯の中ならそのまま', nextFireAt(window, at(2026, 10, 5, 12, 0)) === at(2026, 10, 5, 12, 30));
  t.ok('間隔（時間帯つき）: 帯の前（8:00 + 30 分 = 8:30）は当日の帯の頭 9:00', nextFireAt(window, at(2026, 10, 5, 8, 0)) === at(2026, 10, 5, 9, 0));
  t.ok('間隔（時間帯つき）: 帯の終わり 18:00 までは動き、その次（18:30）は翌日の 9:00', nextFireAt(window, at(2026, 10, 5, 17, 30)) === at(2026, 10, 5, 18, 0) && nextFireAt(window, at(2026, 10, 5, 18, 0)) === at(2026, 10, 6, 9, 0));
  const overnight = { kind: 'interval', minutes: 60, window: { from: '22:00', to: '02:00' } };
  t.ok('間隔（夜をまたぐ帯 22:00〜02:00）: 23:00 → 0:00（帯の中）、2:00 → 3:00 は帯の外なので当日の 22:00', nextFireAt(overnight, at(2026, 10, 5, 23, 0)) === at(2026, 10, 6, 0, 0) && nextFireAt(overnight, at(2026, 10, 6, 2, 0)) === at(2026, 10, 6, 22, 0));
  t.ok('基準が数でないなら null', nextFireAt(daily, NaN) === null);

  // ---- 頻度の目安（update が「頻度を上げる」かの判定）
  const per = (trigger) => firesPerWeek(trigger);
  t.ok('頻度: 毎日 = 週 7 回・平日だけ = 週 5 回・週 2 回 = 2', per(daily) === 7 && per({ ...daily, weekdaysOnly: true }) === 5 && per({ kind: 'weekly', days: [1, 4], at: '07:00' }) === 2);
  t.ok('頻度: 毎分の cron は週 10080 回（数える上限）・時間帯つきの 30 分おきは 1 日 19 回 × 7', per({ kind: 'cron', expr: '* * * * *' }) === 10080 && per(window) === 19 * 7, String(per(window)));
  for (const timeZone of ['UTC', 'Asia/Tokyo', 'America/New_York']) {
    t.ok(`頻度: ${timeZone} の 9 時と 18 時を毎日含む`, per({ ...window, timeZone }) === 19 * 7);
    t.ok(`頻度: ${timeZone} の夜をまたぐ帯も両端を含む`, per({ ...window, timeZone, window: { from: '21:00', to: '06:00' } }) === 19 * 7);
  }
  t.ok('頻度: 30 分おきより 60 分おきは少ない・出来事は数えない（null）', per({ kind: 'interval', minutes: 60 }) < per(every30) && per({ kind: 'event', on: 'done', scope: 'all' }) === null);

  // ---- イベントの選び方
  t.ok('出来事: ok → done・error → failed・それ以外は無し', eventOfOutcome('ok') === 'done' && eventOfOutcome('error') === 'failed' && eventOfOutcome('aborted') === null);
  t.ok('出来事: bot の会話（thread・dm・routine・learner のどれも）から来たものは対象にしない', ['thread', 'dm', 'routine', 'learner'].every((kind) => fromBotSide({ botId: 'b_1', kind })) && !fromBotSide(null) && !fromBotSide(undefined));
  const routines = [
    { id: 'r1', paused: false, trigger: { kind: 'event', on: 'failed', scope: 'all' } },
    { id: 'r2', paused: false, trigger: { kind: 'event', on: 'failed', scope: { sessionIds: ['s1'] } } },
    { id: 'r3', paused: true, trigger: { kind: 'event', on: 'failed', scope: 'all' } },
    { id: 'r4', paused: false, trigger: { kind: 'event', on: 'done', scope: 'all' } },
    { id: 'r5', paused: false, trigger: { kind: 'daily', at: '09:00', weekdaysOnly: false } },
  ];
  t.ok('出来事: on が合い・一時停止でなく・scope に当たるものだけ（all は全部、sessionIds は含むものだけ）', matchingRoutines(routines, { on: 'failed', sessionId: 's1' }).map((r) => r.id).join() === 'r1,r2'
    && matchingRoutines(routines, { on: 'failed', sessionId: 's2' }).map((r) => r.id).join() === 'r1' && matchingRoutines(routines, { on: 'done', sessionId: 's1' }).map((r) => r.id).join() === 'r4'
    && matchingRoutines(routines, { on: 'waiting', sessionId: 's1' }).length === 0);

  // ---- タイムゾーン（trigger.timeZone）。サーバーの OS の時刻帯（クラウドのホストは UTC）ではなく、トリガが持つ時刻帯で壁時計を読む。
  // 期待値はすべて UTC の ms（Date.UTC）で書く。試験を流す PC の時刻帯に左右されない
  const utc = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
  const TOKYO = 'Asia/Tokyo';
  t.ok('時刻帯: cron `0 9 28 * *` を Asia/Tokyo で読むと 12/28 9:00 JST（= 00:00Z）。UTC で読むと 12/28 09:00Z（9 時間後）— 画面に出た「9:00」と実際に動く時刻が一致する',
    nextCron(parseCron('0 9 28 * *'), utc(2026, 12, 14), TOKYO) === utc(2026, 12, 28, 0) && nextCron(parseCron('0 9 28 * *'), utc(2026, 12, 14), 'UTC') === utc(2026, 12, 28, 9));
  t.ok('時刻帯: 毎日 9:00（Asia/Tokyo）— 基準が JST の 8:59 なら当日 9:00・ちょうど 9:00 なら翌日 9:00', (() => {
    const d = { kind: 'daily', at: '09:00', weekdaysOnly: false, timeZone: TOKYO };
    return nextFireAt(d, utc(2026, 12, 13, 23, 59)) === utc(2026, 12, 14, 0) && nextFireAt(d, utc(2026, 12, 14, 0)) === utc(2026, 12, 15, 0);
  })());
  t.ok('時刻帯: 曜日は時刻帯の暦で数える（JST 月曜 7:00 は UTC では日曜 22:00）', (() => {
    const w = { kind: 'weekly', days: [1], at: '07:00', timeZone: TOKYO };
    return nextFireAt(w, utc(2026, 12, 13, 20)) === utc(2026, 12, 13, 22) && nextFireAt({ ...w, timeZone: 'UTC' }, utc(2026, 12, 13, 20)) === utc(2026, 12, 14, 7);
  })());
  t.ok('時刻帯: 毎日（平日だけ）も時刻帯の暦で見る（金曜の JST 10:00 の次は、土日を飛ばして月曜 9:00 JST）',
    nextFireAt({ kind: 'daily', at: '09:00', weekdaysOnly: true, timeZone: TOKYO }, utc(2026, 12, 11, 1)) === utc(2026, 12, 14, 0));
  t.ok('時刻帯: 時間帯つきの間隔（9:00〜18:00 JST・60 分おき）— 帯の外（JST 18:30）の次は翌 9:00 JST・帯の中ならそのまま 60 分後', (() => {
    const i = { kind: 'interval', minutes: 60, window: { from: '09:00', to: '18:00' }, timeZone: TOKYO };
    return nextFireAt(i, utc(2026, 12, 14, 9, 30)) === utc(2026, 12, 15, 0) && nextFireAt(i, utc(2026, 12, 14, 1, 0)) === utc(2026, 12, 14, 2, 0);
  })());
  t.ok('時刻帯: 夏時間の国でも壁時計で動く（America/New_York の毎日 9:00 は冬 = 14:00Z・夏 = 13:00Z）', (() => {
    const d = { kind: 'daily', at: '09:00', weekdaysOnly: false, timeZone: 'America/New_York' };
    return nextFireAt(d, utc(2026, 12, 14, 0)) === utc(2026, 12, 14, 14) && nextFireAt(d, utc(2026, 7, 14, 0)) === utc(2026, 7, 14, 13);
  })());
  t.ok('時刻帯: 夏時間の隙間（2027-03-14 02:30 は存在しない）は飛ばして翌日 02:30 EDT（= 06:30Z）', nextCron(parseCron('30 2 * * *'), utc(2027, 3, 14, 0), 'America/New_York') === utc(2027, 3, 15, 6, 30));
  t.ok('時刻帯: 夏時間が終わる重なりの時刻（2026-11-01 01:30）は 1 回目（EDT = 05:30Z）に 1 回だけ', (() => {
    const first = nextCron(parseCron('30 1 * * *'), utc(2026, 11, 1, 4), 'America/New_York');
    return first === utc(2026, 11, 1, 5, 30) && nextCron(parseCron('30 1 * * *'), first, 'America/New_York') === utc(2026, 11, 2, 6, 30);
  })());
  t.ok('時刻帯: 時刻帯の無いトリガ（これまでのルーティン）は OS の時刻帯のまま = 試験を流す PC の現地時刻（at() と同じ）', nextFireAt({ kind: 'daily', at: '09:00', weekdaysOnly: false }, at(2026, 10, 5, 8)) === at(2026, 10, 5, 9)
    && zoneOf({ kind: 'daily', at: '09:00', weekdaysOnly: false }) === Intl.DateTimeFormat().resolvedOptions().timeZone);
  t.ok('時刻帯: 同じ OS の時刻帯を明示しても結果は同じ（既存のルーティンに明示の時刻帯を足しても発火時刻は変わらない）', (() => {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const legacy = { kind: 'cron', expr: '15 6 * * 1-5' };
    return [at(2026, 1, 3, 12), at(2026, 3, 29, 0, 30), at(2026, 10, 25, 5), at(2026, 12, 31, 23, 59)].every((a) => nextFireAt(legacy, a) === nextFireAt({ ...legacy, timeZone: z }, a));
  })());
  t.ok('時刻帯の検査: IANA の名前（Asia/Tokyo・UTC）は通り、読めない名前・数でない値は TriggerError。時刻のトリガに付けたものだけが残り、event・webhook・窓の無い間隔では捨てる', (() => {
    const bad = (tz) => { try { validateTrigger({ kind: 'daily', at: '09:00', timeZone: tz }); return false; } catch (e) { return e instanceof TriggerError; } };
    return validateTrigger({ kind: 'daily', at: '09:00', timeZone: TOKYO }).timeZone === TOKYO && validateTrigger({ kind: 'cron', expr: '0 9 * * *', timeZone: 'UTC' }).timeZone === 'UTC'
      && bad('Mars/Olympus') && bad('9') && bad(9) && bad('') && validateTrigger({ kind: 'daily', at: '09:00' }).timeZone === undefined
      && !('timeZone' in validateTrigger({ kind: 'interval', minutes: 30, timeZone: TOKYO })) && validateTrigger({ kind: 'interval', minutes: 30, window: { from: '09:00', to: '18:00' }, timeZone: TOKYO }).timeZone === TOKYO
      && !('timeZone' in validateTrigger({ kind: 'event', on: 'done', scope: 'all', timeZone: TOKYO }));
  })());
  t.ok('時刻帯: withZone は時刻のトリガで時刻帯が無ければ OS の時刻帯を足し、あれば触らない・時刻で動かないトリガ（event）には足さない', (() => {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return withZone({ kind: 'daily', at: '09:00', weekdaysOnly: false }).timeZone === z && withZone({ kind: 'daily', at: '09:00', weekdaysOnly: false, timeZone: TOKYO }).timeZone === TOKYO
      && !('timeZone' in withZone({ kind: 'event', on: 'done', scope: 'all' }));
  })());
}
