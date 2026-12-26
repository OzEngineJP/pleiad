// 個人のデータの保存先を、本物のサーバー（core/server.mjs）で通す: 前の版からの作り変え。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLACE_SCHEMA } from '../../core/place/first-run.mjs';
import { oldHome } from '../lib/old-home.mjs';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'place-server';
export const title = 'データの保存先（本物のサーバー）: 前の版のデータから起動し、止まっても失わない';

const env = { PLEIAD_BACKENDS: 'fake' };
const schemaOf = dir => JSON.parse(fs.readFileSync(path.join(dir, 'data-schema.json'), 'utf8')).schema;

/** 1 回起動して fn に操作の口を渡し、止める */
async function serve(dataDir, fn) {
  const server = await startServer({ env, dataDir, timeoutMs: 60_000 });
  const host = await open({ port: server.port, token: server.token });
  try { return await fn({ server, host, invoke: (op, args = {}) => host.cmd('invoke', { op, args }) }); }
  finally { host.close(); await server.stop(); }
}

/** 画面が読む操作で見える、個人の物の名前 */
async function seen(invoke) {
  const { items } = await invoke('items.read', { kinds: ['channel', 'bot', 'heading', 'routine', 'todo'] });
  return items.map(({ kind, id }) => `${kind}/${id}`).sort();
}

async function checkFirstRun(t, dir) {
  await oldHome(dir);
  const index = path.join(dir, 'channels', 'index.json'), kept = fs.readFileSync(index);
  fs.writeFileSync(index, '{');
  const failed = await serve(dir, () => '').catch(error => error.message);
  t.ok('前のファイルが読めない時は、起動を止めて理由を出し、番号を上げない', failed.includes('サーバが起動前に終了した') && failed.includes('新しい形式へ移行できませんでした') && schemaOf(dir) === PLACE_SCHEMA - 1, failed.slice(-600));
  fs.writeFileSync(index, kept);

  const first = await serve(dir, ({ invoke }) => seen(invoke));
  t.ok('直した後の起動で、前の版の物が全部見える', ['channel/c_room', 'channel/c_dm', 'bot/b_owl', 'heading/進行中', 'heading/済み', 'routine/r_own'].every(key => first.includes(key))
    && first.some(key => key.startsWith('todo/')) && !first.includes('bot/b_fox') && schemaOf(dir) === PLACE_SCHEMA, first.join());
  const second = await serve(dir, ({ invoke }) => seen(invoke));
  t.ok('次の起動でも同じ物が見える', JSON.stringify(first) === JSON.stringify(second), second.join());
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'place-server-'));
  try {
    await checkFirstRun(t, path.join(root, 'old'));
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
}
