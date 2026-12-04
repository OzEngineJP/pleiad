// 長い Codex の会話（作り物: fake の app-server の "bulk:<件数>x<1 件のバイト数>"。本物の長い委譲の子と同じく 1 ターンに 1,800 件・6 MB）を、
// サーバー全体を通して開く。記録に写した返答から後ろだけを読む（core/conversations.mjs の readNativeRows・core/backends/codex-history.mjs の readThreadTail）。LLM は呼ばない
//   1. 最初の取り込み（ターンの終わり）は全体を読む。その後に会話を開く・次のターンの終わりの読みは、履歴の長さによらず同じ量で頭打ちになる（600 件と 1,800 件で比べる）
//   2. 末尾だけを読んで重ねても、行が重複・欠落しない（返答の並び・id が全体を読んだ形と同じ）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'server-codex-tail-read';
export const title = '長い Codex の会話（1,800 件・6 MB）: 開くたび・ターンの終わりの読みは末尾だけで、履歴の長さによらず頭打ちになり、行が重複・欠落しない';

// 本物の長い委譲の子（2026-12 の実測: 1,746 件・6,370,795 バイト）に合わせた 1 件の出力の大きさ
const ITEM_BYTES = 3600;
const HISTORY_METHODS = new Set(['thread/read', 'thread/items/list', 'thread/turns/list']);

/** fake の bulk のターンが作る返答の行の数（コマンドはその後の返答に畳まれる。fake-codex.mjs の runBulkTurn と同じ並び） */
function bulkReplies(count) {
  let items = 1, replies = 0;
  while (items < count - 1) {
    items++;
    if (items < count - 1) { items++; replies++; }
  }
  return replies + 1;
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-codex-tail-')));
  const home = path.join(scratch, 'home');
  const work = path.join(scratch, 'work');
  const codexLog = path.join(scratch, 'codex.log');
  await Promise.all([home, work].map(dir => fs.mkdir(dir, { recursive: true })));
  const fake = path.join(ROOT, 'tests', 'lib', 'fake-codex.mjs');
  const server = await startServer({ dataDir: path.join(scratch, 'data'), timeoutMs: 40_000, env: {
    AGENT_HOST_BACKENDS: 'codex', HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    AGENT_HOST_CODEX_BIN: `node "${fake}"`, FAKE_CODEX_LOG: codexLog, FAKE_CODEX_UNIQUE_IDS: '1',
  } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const log = async () => (await fs.readFile(codexLog, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  // 目印から後の、履歴の読みの答えの大きさの合計
  const mark = async () => (await log()).length;
  const readBytes = async (from) => (await log()).slice(from).filter(x => HISTORY_METHODS.has(x.method)).reduce((sum, x) => sum + (x.bytes ?? 0), 0);
  // 失敗したときに見る、読みの並び（"items/list desc ×2" のように数える）
  const readCalls = async (from) => {
    const counts = new Map();
    for (const x of (await log()).slice(from).filter(x => HISTORY_METHODS.has(x.method))) {
      const key = [x.method.replace('thread/', ''), x.sortDirection, x.turnId ? 'turn' : null].filter(Boolean).join(' ');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts].map(([key, n]) => `${key} ×${n}`).join(', ');
  };
  // ターンの終わりの読み（記録への取り込み）は返事の後にも続く。走っている一覧から消え、fake への呼び出しが 0.4 秒止まるまで待つ
  const idle = async (sessionId) => {
    for (let i = 0; i < 400 && (await c.cmd('running')).turns.some(x => x.sessionId === sessionId); i++) await sleep(25);
    for (let i = 0, last = -1, still = 0; i < 400 && still < 8; i++, await sleep(50)) {
      const now = await mark();
      still = now === last ? still + 1 : 0;
      last = now;
    }
  };
  try {
    const sizes = {};
    for (const count of [600, 1800]) {
      const label = text => `[${count} 件] ${text}`;
      // 画面・委譲と同じく、Pleiad の記録を持つ会話にする（newSession。記録の無い Codex だけの会話は今までどおり全体を読む）
      const { sessionId: id } = await c.cmd('newSession', { backend: 'codex', cwd: work });
      let from = await mark();
      await c.runTurn({ sessionId: id, prompt: `bulk:${count}x${ITEM_BYTES}` });
      await idle(id);
      const full = await readBytes(from);
      const calls = { full: await readCalls(from) };
      // 画面と同じ窓（末尾 50 件）で開く
      from = await mark();
      const opened = await c.cmd('loadSession', { sessionId: id, tail: 50 });
      const open1 = await readBytes(from);
      calls.open1 = await readCalls(from);
      t.ok(label('開いた窓の最後は最後の返答'), opened.messages.at(-1)?.text === `bulk:${count} を終えました`, String(opened.messages.at(-1)?.text));
      // 次のターン（ふつうのターン。思考・コマンド・返答）。ターンの終わりの読みも末尾だけ
      from = await mark();
      await c.runTurn({ sessionId: id, prompt: 'next step' });
      await idle(id);
      const turnEnd = await readBytes(from);
      calls.turnEnd = await readCalls(from);
      from = await mark();
      await c.cmd('loadSession', { sessionId: id, tail: 50 });
      const open2 = await readBytes(from);
      calls.open2 = await readCalls(from);
      // 重複・欠落の確かめ（全部の行）
      const all = (await c.cmd('loadSession', { sessionId: id })).messages;
      const uuids = all.map(m => m.uuid);
      const users = all.filter(m => m.role === 'user' && !m.kind).map(m => m.text);
      const replies = all.filter(m => m.role === 'assistant' && !m.kind && m.text);
      t.ok(label('行が重複しない（uuid が一意）'), new Set(uuids).size === uuids.length && uuids.every(Boolean), `${uuids.length} 行・一意 ${new Set(uuids).size}`);
      t.ok(label('人の発言は 2 つで、並びどおり'), users.length === 2 && users[0] === `bulk:${count}x${ITEM_BYTES}` && users[1] === 'next step', JSON.stringify(users).slice(0, 200));
      t.ok(label('返答は全部ある（欠けない）'), replies.length === bulkReplies(count) + 1 && replies.at(-1).text === '了解: next step'
        && replies.at(-2).text === `bulk:${count} を終えました`, `${replies.length} / ${bulkReplies(count) + 1}`);
      const commands = all.flatMap(m => m.toolCalls ?? []).filter(call => String(call.id).startsWith('bc_') && call.result);
      t.ok(label('ツールの結果も全部ある（重複しない）'), commands.length === Math.floor((count - 1) / 2) && new Set(commands.map(call => call.id)).size === commands.length,
        `${commands.length} / ${Math.floor((count - 1) / 2)}`);
      sizes[count] = { full, open1, turnEnd, open2, calls };
    }
    // 読んだバイト数（呼び出しの並びは最初の判定にだけ載せる）
    const report = JSON.stringify(Object.fromEntries(Object.entries(sizes).map(([count, { calls: _calls, ...bytes }]) => [count, bytes])));
    t.ok('最初の取り込みは全体を読む（履歴の長さに比例する）', sizes[600].full > 600 * ITEM_BYTES / 2 && sizes[1800].full > 2.5 * sizes[600].full, JSON.stringify(sizes));
    for (const key of ['open1', 'turnEnd', 'open2']) {
      const small = sizes[600][key], large = sizes[1800][key];
      t.ok(`${key}: 末尾だけを読む（全体の 1% 未満）`, large > 0 && large < sizes[1800].full / 100 && small < sizes[600].full / 30, report);
      t.ok(`${key}: 履歴の長さによらず頭打ち（1,800 件の読みが 600 件の読みと 1 割以内）`, Math.abs(large - small) <= small / 10, report);
    }
  } catch (error) {
    error.message += `\n  server tail: ${server?.tail(20)}`;
    throw error;
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
