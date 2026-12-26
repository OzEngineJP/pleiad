// tests/unit/local-day.mjs が別プロセスで起こす。親が決めた TZ のもとで、「今日の日付」を作る処理が返す値を JSON で出す。
// TZ はプロセスが起きるときに決まるので、同じプロセスで切り替えず、環境ごとにプロセスを分ける。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { localDay } from '../../core/local-day.mjs';
import { sortItemOf, sortPrompt } from '../../core/memory/sort.mjs';
import { createBrainStore } from '../../core/brain/store.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { memoryPlaces } from './memory-places.mjs';

// 2026-12-14 16:30 UTC = 日本の 2026-12-15 01:30（0:00〜9:00 の間。UTC の日付は 1 日前になる）
const NOW = Date.UTC(2026, 11, 14, 16, 30);
const DAY = 86_400_000;

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'local-day-probe-'));
try {
  const brain = createBrainStore({ dataDir: dir, now: () => NOW });
  brain.applyLoops('b1', [{ op: 'add', id: 'old', sources: [{ channelId: 'c1', threadId: 'p1' }], text: '期限あり', due: NOW - 8 * DAY }]);
  brain.expireConcerns();
  const expiry = brain.lastExpiry();
  const expired = brain.loops('b1', 'expired').length;
  brain.close();
  // 期日（expires）が昨日の bot の記憶。日本の 01:30 には、期日が過ぎている（UTC の今日は 12-14 のままなので、UTC の日付だと過ぎていない）
  const memory = createMemoryService({ dataDir: path.join(dir, 'mem'), places: await memoryPlaces(['b_owl12345']), now: () => NOW });
  await memory.start();
  const bot = { kind: 'bot', botId: 'b_owl12345' };
  // 試験の主題は日付だけ。記憶の置き場は brain とは別のフォルダーにする（同じ dataDir の pleiad.db を二重に開かない）
  const dated = await memory.store.add({ layer: 'b_owl12345', text: '昨日までの予定', by: bot, use: 'dated', expires: '2026-12-14' });
  const today = await memory.store.add({ layer: 'b_owl12345', text: '今日までの予定', by: bot, use: 'dated', expires: '2026-12-15' });
  const { forget } = await memory.forgettable({ layers: ['b_owl12345'] });
  const pastDue = forget.filter((f) => f.reason === 'expired').map((f) => f.id);
  memory.stop();
  console.log(JSON.stringify({
    day: localDay(NOW),
    written: sortItemOf({ id: 'm_1', text: 'x', at: NOW }).written,
    prompt: sortPrompt([], localDay(NOW)).includes('Today is 2026-12-15'),
    expiry,
    expired,
    yesterdayPastDue: pastDue.includes(dated.entry.id),
    todayPastDue: pastDue.includes(today.entry.id),
  }));
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}
