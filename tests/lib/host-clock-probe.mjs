// tests/unit/host-clock.mjs が別プロセスで起こす。親が決めた TZ・PLEIAD_SYSTEM_LOCALE のもとで、ホストの時計・言語に頼る処理が返す値を JSON で出す。
// TZ はプロセスが起きるときに決まるので、同じプロセスで何度も切り替えず、環境ごとにプロセスを分ける。
import { parseTime } from '../../core/brain/answer.mjs';
import { whenOf } from '../../core/brain/inner.mjs';
import { formatNow } from '../../core/memory/tail.mjs';
import { nextFireAt, zoneOf } from '../../web/channels/routine-schedule.mjs';
import { systemLocale } from '../../core/i18n.mjs';

// 2026-12-14 09:30 JST（月）= 00:30 UTC
const NOW = Date.UTC(2026, 11, 14, 0, 30);
const iso = (ms) => new Date(ms).toISOString();

console.log(JSON.stringify({
  // 「17:00 に」: 今日の 17:00（過ぎていれば明日）
  seventeen: iso(parseTime('17:00', NOW)),
  // bot に見せる「今」
  now: formatNow(NOW, 'ja'),
  // 今日・別の日の見せ方（NOW の 12 時間後は、日本では同じ日の 21:30）
  today: whenOf(NOW + 12 * 3_600_000, NOW),
  // 記憶の夜の学習（毎日 02:00。時刻帯を持たないルーティンと同じ読み方）
  learn: iso(nextFireAt({ kind: 'daily', at: '02:00' }, NOW)),
  // 時刻帯を持たないルーティンの時刻帯
  zone: zoneOf({ kind: 'daily', at: '09:00' }),
  // 利用者が画面で作ったルーティン（Asia/Tokyo の 09:00）。ホストの時刻帯が何でも、利用者の時刻帯で動く
  userRoutine: iso(nextFireAt({ kind: 'daily', at: '09:00', timeZone: 'Asia/Tokyo' }, NOW)),
  // 時刻帯を持たない昔のルーティン（09:00）。ホストの時刻帯で動く
  zonelessRoutine: iso(nextFireAt({ kind: 'daily', at: '09:00' }, NOW)),
  // ホストの言語
  locale: systemLocale({ ...process.env }),
}));
