// 会話が何千件・合計で数 GB ある置き場でも、内部サーバーが起動後のヒープの上限で落ちないことを確かめる（Issue #225 の回帰）。
//
//   node tests/perf/server-heap.mjs [--conversations 3000] [--native 800] [--mb 1] [--cap-mb 512] [--watch 150] [--search-deadline 240] [--keep]
//
// 偽の置き場（会話の本文・presents・viz-blobs。本物のデータは使わない）を一時フォルダーに作り、
// 旧式の保存先を読む fake バックエンドだけで core/server.mjs を起こす（エージェントの CLI は起こさない）。
// node のヒープの上限を --cap-mb に絞って（NODE_OPTIONS=--max-old-space-size）--watch 秒の間見張り、
// --watch の後は --search-deadline 秒の期限まで検索を繰り返す（索引づくりは数千件では --watch 秒では終わらない）。
// 落ちる（OOM は終了コード 134）か、期限までにヒットが返らなければ失敗にする。
//   - 3 秒後: 検索の索引づくり（core/session-search.mjs が会話を 1 件ずつ読み、ディスクの索引 search-index.db へ書く）
//   - 60 秒後: viz-blobs の片付け（core/viz-bundle.mjs の sweepVizBlobs）
// 直す前（0.43.0-beta.15 より前）は、どちらも置き場の大きさに比例してヒープを使い、上限で落ちた。
// --native 件は、ネイティブの会話の番号を持ち、バックエンドに searchTranscript が無い会話（Devin などと同じ）。索引を「会話より古い」状態で先に作っておくので、
// 起動後の読み直しは内部サーバーの getMessages を通る（本文は core/conversations.mjs が読む）。中身はツールの結果 1 つ（索引に入らず、メモリには載る）。読んだ本文を持ち続けると、件数に比例して上限で落ちる。
// 索引の読み直しが済んだことは、その会話にだけある文言で全件がヒットすることで確かめる。
// 本文を持ち続けていた版は、--native の読み直しで起動の数秒後に上限に達して落ちた。
// 上限 512 MB は、直した後の実測（この置き場で 256 MB の上限でも通る）の 2 倍。直す前は 1 GB の上限でも、検索の写しは 5 秒・viz-blobs の片付けは約 63 秒で落ちた。
// これは push のたびの npm test には入れない（数 GB の置き場を作って数分かかる）。.github/workflows/server-heap.yml が回す。
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, waitForTestHolders } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { writeConversationIndex, writeSessions } from '../lib/data-store.mjs';
import { blobDir } from '../../core/viz-bundle.mjs';
import { INDEX_FILE, openSearchIndex } from '../../core/session-search-index.mjs';

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : Number(process.argv[at + 1]);
};
const CONVERSATIONS = arg('conversations', 3000);
const NATIVE = arg('native', 800);
const MB = arg('mb', 1);
const CAP_MB = arg('cap-mb', 512);
const WATCH_SEC = arg('watch', 150);
const SEARCH_DEADLINE_SEC = arg('search-deadline', 240);
const KEEP = process.argv.includes('--keep');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hex = () => crypto.randomBytes(32).toString('hex');

/** 1 件分の本文（base64 の乱数。8 KB ずつの発言）。会話ごとに同じものを使い回して作る時間を抑える（メモリは会話ごとに別の文字として読まれる） */
function sharedTail() {
  const parts = [];
  for (let i = 1; i * 8 * 1024 < MB * 1024 * 1024; i++) {
    const role = i % 2 ? 'assistant' : 'user';
    parts.push(JSON.stringify({ role, text: crypto.randomBytes(6 * 1024).toString('base64'), uuid: `claude:n:${i}`, at: new Date(1_700_000_000_000 + i * 1000).toISOString(), backend: 'claude' }));
  }
  return Buffer.from(`,${parts.join(',')}]}`);
}

/**
 * ネイティブの番号を持つ会話の残り。中身はツールの結果 1 つに置く: メモリには本文と同じだけ載るが、索引には入らないので、
 * 索引の読み直しの時間が件数分だけで済む（実データで大きいのもツールの結果）
 */
function toolResultTail() {
  const text = crypto.randomBytes(MB * 768 * 1024).toString('base64');
  return Buffer.from(`,${JSON.stringify({ role: 'assistant', text: '', uuid: 'claude:n:1', at: new Date(1_700_000_000_000).toISOString(), backend: 'claude',
    toolCalls: [{ id: 'call-1', name: 'Bash', input: { command: 'cat log' }, result: { text } }] })}]}`);
}

async function seed(dir, cwd) {
  await fs.mkdir(path.join(dir, 'conversations'), { recursive: true });
  await fs.mkdir(path.join(dir, 'presents'), { recursive: true });
  await fs.mkdir(blobDir(dir), { recursive: true });
  await fs.mkdir(cwd, { recursive: true });
  const tail = sharedTail(), nativeTail = toolResultTail();
  const records = {}, sessions = {};
  const now = Date.now();
  // 束（viz-blobs）の名前は、会話ではなく presents が指す。会話の本文には、どの束にも無い 64 桁の 16 進だけが入る
  const blobs = Array.from({ length: 200 }, hex);
  for (const hash of blobs) await fs.writeFile(path.join(blobDir(dir), hash), `blob ${hash}`);
  for (let i = 0; i < blobs.length; i += 4) {
    const lines = blobs.slice(i, i + 4).map((hash, n) => JSON.stringify({ id: `p${i + n}`, title: 'present', bundle: { hash, entry: 'index.html', files: [] }, pad: 'x'.repeat(100_000) }));
    await fs.writeFile(path.join(dir, 'presents', `heap-p${i}.jsonl`), `${lines.join('\n')}\n`);
  }
  let bytes = 0;
  // ネイティブの番号を持つ会話は新しい側に置く（起動後の読み込みは新しい順なので、先に読み直される）
  const native = Array.from({ length: NATIVE }, (_, i) => ({ id: `heap-native-${i}`, text: `zznative transcript ${i}`, nativeId: `n-heap-native-${i}` }));
  const plain = Array.from({ length: CONVERSATIONS }, (_, i) => ({ id: `heap-${i}`, text: `heap test conversation ${i}`, nativeId: null }));
  for (const [order, { id, text, nativeId }] of [...native, ...plain].entries()) {
    const at = now - (order + 1) * 60_000;
    const head = Buffer.from(`{"messages":[${JSON.stringify({ role: 'user', text: `${text} ref ${hex()}`, uuid: 'claude:n:0', at: new Date(at).toISOString(), backend: 'claude' })}`);
    const file = await fs.open(path.join(dir, 'conversations', `${id}.json`), 'w');
    const rest = nativeId ? nativeTail : tail;
    await file.write(head);
    await file.write(rest);
    await file.close();
    bytes += head.length + rest.length;
    const info = { sessionId: id, title: `heap ${order}`, cwd, createdAt: at, lastModified: at };
    records[id] = { segments: [{ backend: nativeId ? 'fake' : 'claude', nativeId: nativeId ?? `n-${id}` }], info, backend: 'fake', nativeId, base: 1 };
    sessions[id] = { backend: 'fake', title: info.title, cwd, status: null, statusChangedAt: new Date(at).toISOString(), createdAt: at, lastModified: at };
  }
  writeConversationIndex(dir, records);
  writeSessions(dir, sessions);
  // 会話より古い時刻（sig = 1）の索引の行。起動後の start() がこれを「会話より古い」と見て、全部を読み直す
  const index = openSearchIndex({ file: path.join(dir, INDEX_FILE) });
  for (const { id } of native) index.write(id, 1, [], []);
  index.close();
  return bytes;
}

const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-server-heap-')));
let server = null, failure = null;
try {
  const dataDir = path.join(scratch, 'data');
  const t0 = Date.now();
  const bytes = await seed(dataDir, path.join(scratch, 'cwd'));
  console.log(`seeded ${CONVERSATIONS} + ${NATIVE} native conversations (${(bytes / 1024 ** 3).toFixed(2)} GiB) in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${dataDir}`);

  server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', NODE_OPTIONS: `--max-old-space-size=${CAP_MB}` }, dataDir, timeoutMs: 60_000 });
  console.log(`server up (heap cap ${CAP_MB} MB); watching ${WATCH_SEC} s, searching until ${SEARCH_DEADLINE_SEC} s`);
  const started = Date.now();
  const elapsed = () => Math.round((Date.now() - started) / 1000);
  const exited = () => server.child.exitCode !== null || server.child.signalCode !== null;
  while (Date.now() - started < WATCH_SEC * 1000) {
    if (exited()) {
      failure = `server exited after ${elapsed()} s (exit ${server.child.exitCode ?? server.child.signalCode})\n${server.tail(30)}`;
      break;
    }
    await sleep(1000);
  }
  if (!failure) {
    const client = await open({ port: server.port, token: server.token });
    let found = null, reread = null;
    try {
      // 索引づくりは起動と並行に進む（3 秒後に始まる）。数千件では --watch 秒では終わらないので、固定の 1 回勝負をやめ、期限まで繰り返す
      while (Date.now() - started < SEARCH_DEADLINE_SEC * 1000) {
        if (exited()) {
          failure = `server exited after ${elapsed()} s (exit ${server.child.exitCode ?? server.child.signalCode})\n${server.tail(30)}`;
          break;
        }
        found = await client.cmd('invoke', { op: 'sessions.search', args: { query: 'heap test conversation 7' } });
        if (NATIVE) reread = await client.cmd('invoke', { op: 'sessions.search', args: { query: 'zznative' } });
        if (found.total > 0 && (!NATIVE || reread.total >= NATIVE)) break;
        await sleep(5000);
      }
    } catch (error) {
      // 落ちたサーバーは接続が先に切れる。プロセスが終わるのを少し待ち、末尾のログ（ヒープの上限なら node の OOM の行）を出す
      for (let i = 0; i < 30 && !exited(); i++) await sleep(1000);
      failure = `sessions.search failed after ${elapsed()} s: ${error.message}${exited() ? ` (server exit ${server.child.exitCode ?? server.child.signalCode})` : ''}
${server.tail(60)}`;
    }
    if (!failure && NATIVE && !(reread?.total >= NATIVE)) {
      failure = `only ${reread?.total ?? 0} of ${NATIVE} native conversations were re-read by ${SEARCH_DEADLINE_SEC} s
${server.tail(60)}`;
    }
    if (!failure && !(found?.total > 0)) {
      // 期限切れのとき、索引が止まったのか極端に遅いだけなのかを次に読めるよう、partial・索引の手がかり（本文に必ずある ref）・サーバーの末尾のログを出す
      let indexHint = 'index hint unavailable';
      try {
        const ref = await client.cmd('invoke', { op: 'sessions.search', args: { query: 'ref' } });
        indexHint = `ref search: ${ref.total} hits, partial ${ref.partial}`;
      } catch (error) { indexHint = `ref search failed: ${error.message}`; }
      failure = `sessions.search returned no hit by ${SEARCH_DEADLINE_SEC} s (last total ${found?.total ?? 'none'}, partial ${found?.partial ?? 'none'}; ${indexHint})\n${server.tail(60)}`;
    }
    if (!failure) console.log(`sessions.search ok (${found.total} hits, ${reread?.total ?? 0} native re-read, partial ${found.partial}) after ${elapsed()} s`);
    client.close();
  }
} catch (error) {
  failure = String(error?.stack ?? error);
} finally {
  await server?.stop().catch(error => { failure ??= String(error.message ?? error); });
  await waitForTestHolders().catch(() => {});
  if (KEEP) console.log(`kept ${scratch}`);
  else await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
}
if (failure) { console.error(`FAIL: ${failure}`); process.exit(1); }
console.log('PASS: the server stayed up under the heap cap');
