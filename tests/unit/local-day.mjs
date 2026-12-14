// 「今日」の日付は、ホストの OS の時刻帯の日付で作る（UTC の日付ではない）。
// 日本（Asia/Tokyo）では 0:00〜9:00 の間、UTC の日付は前の日になり、期日・夜の整理の印・気がかりの期限切れの走りの印が 1 日ずれていた。
// 基準は日本の 2026-12-15 01:30（= 2026-12-14 16:30 UTC）。UTC のホストでは 12-14、日本のホストでは 12-15 になることを、時刻帯ごとのプロセスで確かめる。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'local-day';
export const title = '今日の日付: ホストの時刻帯の日付（日本の 0:00〜9:00 でも今日）。期日・整理の見出し・気がかりの期限切れの走りの印';

const probe = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'local-day-probe.mjs');
const run = (TZ) => JSON.parse(execFileSync(process.execPath, [probe], { encoding: 'utf8', env: { ...process.env, TZ } }));

export default async function (t) {
  const utc = run('UTC');
  const tokyo = run('Asia/Tokyo');

  t.ok('UTC のホスト: 今日は UTC の 12-14', utc.day === '2026-12-14' && utc.written === '2026-12-14' && utc.expiry === 'expiry-2026-12-14', JSON.stringify(utc));
  t.ok('Asia/Tokyo のホスト（日本の 01:30）: 今日は 12-15', tokyo.day === '2026-12-15', tokyo.day);
  t.ok('Asia/Tokyo のホスト: 夜の整理の AI へ渡す「書いた日」と今日が日本の日付', tokyo.written === '2026-12-15' && tokyo.prompt === true, JSON.stringify(tokyo));
  t.ok('Asia/Tokyo のホスト: 気がかりの期限切れの走りの印は日本の今日（expiry-2026-12-15）で、期限切れは 1 回で 1 件になる',
    tokyo.expiry === 'expiry-2026-12-15' && tokyo.expired === 1, JSON.stringify(tokyo));
  t.ok('期日の判定: 日本の 01:30 には、期日が昨日（12-14）の記憶は期限切れ・期日が今日（12-15）の記憶はまだ（UTC のホストでは、どちらもまだ）',
    tokyo.yesterdayPastDue === true && tokyo.todayPastDue === false && utc.yesterdayPastDue === false && utc.todayPastDue === false, JSON.stringify({ tokyo, utc }));
}
