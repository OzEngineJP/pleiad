// 応急の直し（2026-12-17）: bot は使用量の上限で休まない（従量課金で CLI が動けることがあるので、Pleiad が手前で止めない）。
// core/bots/resting.mjs は関数の形を残したまま、休みを設定せず、送信待ちも積まず、前に保存した休みと送信待ちを読まない（古い依頼を実行しない）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createResting } from '../../core/bots/resting.mjs';

export const name = 'bots-resting-expiry';
export const title = '上限で休まない: rest・setUntil は休みを設定しない・送信待ちを積まない・前の resting.json を読まない';

const bot = { id: 'b_1' };

export default async function (t) {
  {
    const now = 1_000_000;
    const changes = [];
    const r = createResting({ now: () => now, onChange: (id) => changes.push(id) });
    t.ok('rest は休みを設定せず null を返す', r.rest(bot, now + 3_600_000) === null && r.until(bot) === null);
    t.ok('setUntil も休みを設定せず null を返す', r.setUntil(bot, now + 3_600_000) === null && r.until(bot) === null && r.entries().length === 0);
    const queued = r.queue({ botId: 'b_1', channelId: 'c_1', threadId: 't_1', postId: 'p_1' });
    t.ok('queue は積まない（呼び出し元には項目の形を返す）', queued?.postId === 'p_1' && r.waiting().length === 0);
    t.ok('休みが無いので知らせ（onChange）も出ない', changes.length === 0, JSON.stringify(changes));
    r.stop();
  }
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-resting-'));
    try {
      const body = JSON.stringify({ version: 1, bots: { b_1: { until: Date.now() + 3_600_000, places: ['c_1/t_1'] } },
        waiting: [{ id: 'rq_old', botId: 'b_1', channelId: 'c_1', threadId: 't_1', postId: 'p_old', at: 1 }] });
      await fs.writeFile(path.join(dir, 'resting.json'), body);
      const r = createResting({ dir });
      t.ok('前に保存した休みと送信待ちは読まない（古い依頼を実行しない）', r.until(bot) === null && r.waiting().length === 0 && r.entries().length === 0);
      r.queue({ botId: 'b_1', channelId: 'c_1', threadId: 't_1', postId: 'p_new' });
      await r.flush();
      t.ok('resting.json は書き換えない', await fs.readFile(path.join(dir, 'resting.json'), 'utf8') === body);
      r.stop();
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
