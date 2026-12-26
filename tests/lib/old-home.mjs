// 試験用: 正本（place.db）へ移る前の版が残したデータ置き場の一式。
import fs from 'node:fs';
import path from 'node:path';
import { ensureDataSchema } from '../../core/data-schema.mjs';
import { PLACE_SCHEMA } from '../../core/place/first-run.mjs';
import { createTodos } from '../../core/todos.mjs';
import { writeOldMemory } from './old-memory.mjs';

/** 前の版が残したファイルの一式。個人と、チーム w・見出しだけのチーム v */
export async function oldHome(dir) {
  await ensureDataSchema(dir);
  const json = (name, value) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), JSON.stringify(value)); };
  const by = { kind: 'human' }, room = { kind: 'channel', purpose: '', memo: '', members: [], createdAt: 100, lastPostAt: 900 };
  const bot = { icon: '', persona: '', backend: 'claude', model: '', effort: '', mode: 'full', folders: [], sendToOthers: true, createdAt: 1, updatedAt: 1 };
  const routine = { name: '朝', prompt: 'x', trigger: { kind: 'daily', at: '09:00' }, mode: 'full', approvalTimeoutMin: 5, notify: 'all', paused: false, createdBy: by, createdAt: 1 };
  json('data-schema.json', { schema: PLACE_SCHEMA - 1 });
  json('channels/index.json', { version: 1, channels: [
    { ...room, id: 'c_home0001', name: 'home', home: true }, { ...room, id: 'c_room0001', name: '部屋', members: ['b_owl00001'], cwd: '/work' },
    { ...room, id: 'c_dmowl001', kind: 'dm', name: 'Owl', botId: 'b_owl00001', members: ['b_owl00001'] },
    { ...room, id: 'c_team0001', name: '組の部屋', workspaceId: 'w' }, { ...room, id: 'c_teamdm01', kind: 'dm', name: 'Fox', botId: 'b_fox00001', members: ['b_fox00001'] },
  ] });
  json('channels/thread-statuses.json', { version: 1, threadStatuses: { c_room0001: [{ id: 's1', name: 'レビュー' }] } });
  const memory = id => ({ id: `m_${id.slice(2)}`, text: `${id} の覚え`, at: 5, updatedAt: 5, by });
  await writeOldMemory(dir, {
    bots: [{ ...bot, id: 'b_owl00001', name: 'Owl' }, { ...bot, id: 'b_fox00001', name: 'Fox' }, { ...bot, id: 'b_plain001', name: 'Agent', plain: true }],
    layers: Object.fromEntries(['b_owl00001', 'b_fox00001', 'b_gone0001'].map(id => [id, [memory(id)]])), uses: { m_owl00001: 7 },
    records: ['b_owl00001', 'b_fox00001', 'b_gone0001'].map((layer, n) => ({ rev: n + 1, at: 5, op: 'add', layer, id: `m_${layer.slice(2)}`, text: `${layer} の覚え`, by })),
  });
  json('bots.workspaces.json', { version: 1, bots: { b_fox00001: 'w' } });
  json('statuses.json', { 進行中: { icon: '' }, 済み: {} });
  json('statuses.workspaces.json', { version: 2, workspaces: { w: { 組の見出し: {} }, v: { 別の組: {} } } });
  json('routines.json', { version: 1, routines: [
    { ...routine, id: 'r_own00001', botId: 'b_owl00001', channelId: 'c_room0001' }, { ...routine, id: 'r_plain001', botId: 'b_plain001', channelId: 'c_room0001' },
    { ...routine, id: 'r_team0001', botId: 'b_fox00001', channelId: 'c_team0001' }, { ...routine, id: 'r_teampl01', botId: 'b_plain001', channelId: 'c_team0001' },
  ] });
  const todos = createTodos({ dataDir: dir });
  for (const id of ['b_owl00001', 'b_fox00001', 'b_gone0001']) todos.add({ kind: 'bot', id }, { entries: [{ id: `t_${id}`, title: id }], by });
  todos.close?.();
  return dir;
}
