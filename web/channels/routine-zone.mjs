// 時刻帯（IANA の名前。Asia/Tokyo など）で暦と時刻を数える部品（R1）。ルーティンの「毎日 9:00」「cron 0 9 * * *」は、
// ルーティンが持つ時刻帯の壁時計で読む。ホストの OS の時刻帯（クラウドは UTC）に引きずられないための土台。Intl だけに頼る純粋な部品。
//
//   hostZone() → string                        … このプロセスの OS の時刻帯（ルーティンが時刻帯を持たないときの既定）
//   isZone(name) → boolean
//   wallClock(ms, zone) → { year, month, hour, minute, day, dow }   … その時刻の、時刻帯での壁時計（month は 1〜12、dow は 0=日）
//   dayResolver(dayW, zone) → (hour, minute) => { at, exact }       … 壁時計の日（dayW = その日の 0:00 を Date.UTC で表した数）の h:m の時刻（ms）。
//                                                                      夏時間で存在しない時刻は exact: false（at は隙間の後ろへ寄せた時刻）。2 回ある時刻は早い方
//   wallToInstant(w, zone) → { at, exact }     … 壁時計（Date.UTC で表した数）から時刻（ms）へ
export const DAY_MS = 86_400_000;

const formatters = new Map();
function formatter(zone) {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(zone, f);
  }
  return f;
}

export const hostZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function isZone(name) {
  if (typeof name !== 'string' || !name) return false;
  try { formatter(name); return true; } catch { return false; }
}

function fields(ms, zone) {
  const p = {};
  for (const { type, value } of formatter(zone).formatToParts(ms)) if (type !== 'literal') p[type] = Number(value);
  return p;
}

export function wallClock(ms, zone) {
  const p = fields(ms, zone);
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, dow: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() };
}

/** その時刻の UTC との差（ms。東が正）。壁時計を Date.UTC で表した数 − 時刻 */
function offsetAt(ms, zone) {
  const p = fields(ms, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

export function wallToInstant(w, zone) {
  const before = offsetAt(w - DAY_MS, zone), after = offsetAt(w + DAY_MS, zone);
  if (before === after) return { at: w - before, exact: true };
  const valid = [w - before, w - after].filter((at) => offsetAt(at, zone) === w - at).sort((a, b) => a - b);
  return valid.length ? { at: valid[0], exact: true } : { at: w - before, exact: false };
}

export function dayResolver(dayW, zone) {
  // 日の前後でずれが同じなら、その日の中に切り替えは無い（何度も引かずに足し引きだけで済む）
  const before = offsetAt(dayW - DAY_MS, zone), after = offsetAt(dayW + 2 * DAY_MS, zone);
  if (before === after) return (hour, minute) => ({ at: dayW + (hour * 60 + minute) * 60_000 - before, exact: true });
  return (hour, minute) => wallToInstant(dayW + (hour * 60 + minute) * 60_000, zone);
}
