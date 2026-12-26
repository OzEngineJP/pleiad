// ルーティンのトリガの検査と「次の発火」の計算（R1）。時刻はトリガの timeZone（IANA の名前）の壁時計で読む。
// timeZone を持たないトリガ（昔のルーティン・時刻帯を言わずに作ったもの）は、このプロセスの OS の時刻帯（zoneOf）。純粋な部品（SDK も DOM も import しない）。
//
//   validateTrigger(trigger) → 整えたトリガ                  … 形が違えば TriggerError（detail に理由）。余計な欄は落とす。timeZone は時刻で動くトリガだけ持てる
//   zoneOf(trigger)・withZone(trigger)                      … 時刻を読む時刻帯・それを明示した形（同じ内容かの比べ用）
//   isTimed(trigger) → boolean                              … 時刻で動くトリガ（daily・weekly・interval・cron）か。event・webhook は予約しない
//   nextFireAt(trigger, baseline) → ms | null               … baseline（ms）より後の、次の発火。時刻で動かないトリガ・当たりが無い式は null
//   firesPerWeek(trigger) → number | null                   … 頻度の目安（1 週間の発火の回数。基準の週を固定して数える）。時刻で動かないトリガは null。update が「頻度を上げる」かの判定に使う
//
// 間隔（interval）は「前に動いた時刻から minutes 後」。時間帯（window）つきなら、その時刻が帯の外のとき次の帯の頭（from）へ寄せる。
// baseline は、予定を数え始める時刻（作った・再開した・トリガを変えた・前に動いた時刻のうち、いちばん後ろ。core/routines/service.mjs の baselineOf）。
import { parseCron, nextCron, CronError } from './routine-cron.mjs';
import { DAY_MS, hostZone, isZone, wallClock, wallToInstant } from './routine-zone.mjs';

export class TriggerError extends Error {
  constructor(detail) { super(detail); this.name = 'TriggerError'; this.detail = detail; }
}

export const TRIGGER_KINDS = Object.freeze(['daily', 'weekly', 'interval', 'cron', 'event', 'webhook']);
export const EVENT_KINDS = Object.freeze(['done', 'failed', 'waiting']);
export const INTERVAL_MIN_MINUTES = 1;
export const INTERVAL_MAX_MINUTES = 7 * 24 * 60;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (hhmm) => { const m = HHMM.exec(hhmm); return Number(m[1]) * 60 + Number(m[2]); };
const time = (field, value) => {
  if (typeof value !== 'string' || !HHMM.test(value)) throw new TriggerError(`${field} must be HH:MM (24 hours)`);
  return value;
};
const ids = (field, value) => {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v)) throw new TriggerError(`${field} must be an array of ids`);
  return [...new Set(value)];
};

/** 時刻で動くトリガの時刻帯（IANA の名前）。無ければ持たない。読めない名前は TriggerError */
function zoneField(trigger) {
  if (trigger.timeZone === undefined || trigger.timeZone === null) return {};
  if (!isZone(trigger.timeZone)) throw new TriggerError('timeZone must be an IANA time zone name (e.g. Asia/Tokyo)');
  return { timeZone: trigger.timeZone };
}

export function validateTrigger(trigger) {
  if (!trigger || typeof trigger !== 'object' || Array.isArray(trigger)) throw new TriggerError('trigger must be an object');
  switch (trigger.kind) {
    case 'daily':
      return { kind: 'daily', at: time('at', trigger.at), weekdaysOnly: trigger.weekdaysOnly === true, ...zoneField(trigger) };
    case 'weekly': {
      if (!Array.isArray(trigger.days) || !trigger.days.length || trigger.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new TriggerError('days must be a non-empty array of 0-6 (0 is Sunday)');
      return { kind: 'weekly', days: [...new Set(trigger.days)].sort((a, b) => a - b), at: time('at', trigger.at), ...zoneField(trigger) };
    }
    case 'interval': {
      const { minutes } = trigger;
      if (!Number.isInteger(minutes) || minutes < INTERVAL_MIN_MINUTES || minutes > INTERVAL_MAX_MINUTES) throw new TriggerError(`minutes must be an integer ${INTERVAL_MIN_MINUTES}-${INTERVAL_MAX_MINUTES}`);
      const out = { kind: 'interval', minutes };
      if (trigger.window !== undefined && trigger.window !== null) {
        out.window = { from: time('window.from', trigger.window?.from), to: time('window.to', trigger.window?.to) };
        if (out.window.from === out.window.to) throw new TriggerError('window.from and window.to must differ');
        Object.assign(out, zoneField(trigger));    // 時刻帯は時間帯（window）の読みにだけ効く
      }
      return out;
    }
    case 'cron': {
      try { return { kind: 'cron', expr: parseCron(trigger.expr).expr, ...zoneField(trigger) }; }
      catch (e) { if (e instanceof CronError) throw new TriggerError(`expr: ${e.detail}`); throw e; }
    }
    case 'event': {
      if (!EVENT_KINDS.includes(trigger.on)) throw new TriggerError(`on must be one of ${EVENT_KINDS.join(' / ')}`);
      const scope = trigger.scope ?? 'all';
      if (scope !== 'all') {
        if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new TriggerError('scope must be "all" or { sessionIds }');
        const sessionIds = ids('scope.sessionIds', scope.sessionIds);
        if (!sessionIds.length) throw new TriggerError('scope.sessionIds must not be empty (use "all" for every conversation)');
        return { kind: 'event', on: trigger.on, scope: { sessionIds } };
      }
      return { kind: 'event', on: trigger.on, scope: 'all' };
    }
    case 'webhook':
      // hookId は service が生成する（受け口は webhook.mjs）
      if (typeof trigger.hookId !== 'string' || !trigger.hookId) throw new TriggerError('hookId must be a string');
      return { kind: 'webhook', hookId: trigger.hookId };
    default:
      throw new TriggerError(`kind must be one of ${TRIGGER_KINDS.join(' / ')}`);
  }
}

export const isTimed = (trigger) => ['daily', 'weekly', 'interval', 'cron'].includes(trigger?.kind);

/** 毎日・毎週・cron を 5 欄の式にそろえる（内部で同じ「次の時刻」の関数に落とす） */
function cronOf(trigger) {
  switch (trigger.kind) {
    case 'daily': { const [h, m] = trigger.at.split(':').map(Number); return `${m} ${h} * * ${trigger.weekdaysOnly ? '1-5' : '*'}`; }
    case 'weekly': { const [h, m] = trigger.at.split(':').map(Number); return `${m} ${h} * * ${trigger.days.join(',')}`; }
    default: return trigger.expr;
  }
}

/** zone の壁時計の分の位置（0〜1439）が時間帯の中か。from を含み、to も含む（分の単位）。from > to は夜をまたぐ */
function inWindow(at, window, zone) {
  const p = wallClock(at, zone);
  const md = p.hour * 60 + p.minute;
  const from = minutesOf(window.from), to = minutesOf(window.to);
  return from <= to ? md >= from && md <= to : md >= from || md <= to;
}

function nextWindowStart(at, window, zone) {
  const p = wallClock(at, zone);
  const md = p.hour * 60 + p.minute;
  const from = minutesOf(window.from);
  const day = md < from ? p.day : p.day + 1;
  return wallToInstant(Date.UTC(p.year, p.month - 1, day, Math.floor(from / 60), from % 60), zone).at;
}

/** ルーティンが時刻を読む時刻帯。トリガが持っていなければ、このプロセスの OS の時刻帯（時刻帯を持たない昔のルーティンはこちらで、動く時刻は変わらない） */
export const zoneOf = (trigger) => trigger?.timeZone ?? hostZone();

/** 時刻で動くトリガなら、時刻帯を明示した形にする（持っていなければ OS の時刻帯を入れる）。同じ内容かの比べに使う */
export const withZone = (trigger) => (isTimed(trigger) && !trigger.timeZone ? { ...trigger, timeZone: hostZone() } : trigger);

export function nextFireAt(trigger, baseline) {
  if (!isTimed(trigger) || !Number.isFinite(baseline)) return null;
  const zone = zoneOf(trigger);
  if (trigger.kind === 'interval') {
    const candidate = baseline + trigger.minutes * 60_000;
    if (!trigger.window || inWindow(candidate, trigger.window, zone)) return candidate;
    return nextWindowStart(candidate, trigger.window, zone);
  }
  return nextCron(parseCron(cronOf(trigger)), baseline, zone);
}

// 頻度の目安を数える基準の月曜。読み込み時のホストの時刻帯に固定しない。
const MONDAY = Date.UTC(2024, 0, 1);
const COUNT_CAP = 10_080;

export function firesPerWeek(trigger) {
  if (!isTimed(trigger)) return null;
  let n = 0;
  // 時間帯つきの間隔は、夜をまたぐ場合も最初の帯の途中から数えない。
  const window = trigger.kind === 'interval' && trigger.window;
  const start = MONDAY + (window ? minutesOf(window.from) * 60_000 : 0);
  const zone = zoneOf(trigger);
  const from = wallToInstant(start, zone).at;
  const to = wallToInstant(start + 7 * DAY_MS, zone).at;
  for (let at = window ? from : nextFireAt(trigger, from - 1); at !== null && at < to && n < COUNT_CAP; at = nextFireAt(trigger, at)) n++;
  return n;
}
