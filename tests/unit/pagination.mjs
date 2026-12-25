import assert from 'node:assert/strict';
import { z } from 'zod';
import { increases, missing, screen } from '../../scripts/lint-pagination.mjs';
import { checkVolume, deliveries } from '../lib/visible-pages.mjs';

export const name = 'pagination';
export const title = '一覧の取得量とページ送りの検査が、再送と例外の追加を見逃さない';

export default async function (t) {
  const op = { id: 'sample.history', risk: 'read',
    input: z.object({ limit: z.number().int().min(1).max(100).optional(), cursor: z.string().optional() }),
    output: z.object({ rows: z.array(z.string()), next: z.string().nullable() }) };
  assert.deepEqual(missing(op), []);
  assert.deepEqual(missing({ ...op, input: z.object({ limit: z.number().int().min(1).max(100), cursor: z.tuple([z.number(), z.string(), z.string()]).nullable() }),
    output: z.object({ rows: z.array(z.string()), next: z.tuple([z.number(), z.string(), z.string()]).nullable() }) }), []);
  assert.deepEqual(missing({ ...op, input: z.object({ perChannel: z.number().int().min(1).max(50), offset: z.number() }) }), []);
  assert.deepEqual(missing({ ...op, input: z.object({ perChannel: z.number(), offset: z.number() }) }), ['limit']);
  const detail = { ...op, input: z.object({}) };
  assert.deepEqual(missing({ ...detail, paging: { fixed: 'One record' } }), []);
  assert.deepEqual(missing({ ...detail, paging: { fixed: ' ' } }), ['limit', 'cursor']);
  assert.deepEqual(missing({ ...op, input: z.object({ limit: z.number().int().positive(), all: z.boolean() }),
    output: z.array(z.string()) }), ['limit', 'cursor', 'next', 'all']);
  assert.equal(screen('view.mjs', "request('listMessages', {}); invoke('example.list', { 'all': true });").length, 2);
  assert.equal(screen("view.ts", "const args = {all: true}; request('listSessions');").length, 2);
  assert.deepEqual(screen('view.ts', "request('loadSession', { tail: 5 }); request('loadSession', {});"), ['view.ts loadSession limit']);
  assert.deepEqual(screen('view.mjs', "request('agentTasks', { page: { size: n } }); request('agentTasks', { page: {} });"),
    ['view.mjs agentTasks limit']);
  assert.equal(increases({ a: 1 }, { a: 2, b: 1 }).length, 0);
  assert.equal(increases({ a: 3, c: 1 }, { a: 2 }).length, 2);
  t.ok('上限なし・全件指定・例外の追加と引き上げを断る', true);

  const row = { uuid: 'same' };
  const reply = { data: { messages: [row, row] }, bytes: 100 };
  const request = { name: 'loadSession', reply };
  const scene = { requests: [request, request], events: [
    { raw: JSON.stringify({ event: { messages: [row], order: ['a'], tasks: [row], total: 300 } }), bytes: 50 },
  ] };
  assert.deepEqual(deliveries(scene), { counts: { body: 5, order: 1, tasks: 1 }, bytes: 250 });
  const groups = [{ live: 300, rows: [] }, { ended: 100, rows: [row, row] }];
  assert.equal(deliveries({ requests: [{ name: 'agentTasks', reply: { data: { groups }, bytes: 50 } }], events: [] }).counts.tasks, 2);
  const seen = { chat: [row], child: [], sessions: [], tasks: [] };
  assert.throws(() => checkVolume('sample', 'open', seen, null, scene, {}), /sample body: received 5 rows, allowed 3/);
  assert.throws(() => checkVolume('sample', 'open', seen, null, scene, { 'sample body': 5 }), /tasks: received 1 rows, allowed 0/);
  const check = requests => checkVolume('sample', 'open', seen, null, { requests, events: [] }, { 'sample body': 403 });
  assert.throws(() => check([]), /例外を消してください/);
  assert.throws(() => check([request]), /例外を消してください/);
  assert.throws(() => check([request, request]), /例外を 4 件に下げてください/);
  t.ok('取得ゼロ・許容内・超過のまま減少のいずれも例外の更新を求める', true);
  t.ok('同じ行の再送と通知を合計し、閉じた一覧は 0 件にする', true);
}
