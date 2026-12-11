// Codex の会話一覧（backend.listSessions の strict = ホストが 10 秒ごとに引き直す経路）の使い回し（core/backends/codex-list.mjs）。
// Codex の app-server は thread/list のたびに古い rollout を開き直す（.zst は展開し直す）ので、毎回 500 件を頼むと CPU とディスクを使い続けた。
// rollout（sessions/年/月/日/rollout-…-<id>.jsonl[.zst]）と名前の索引が前と同じなら頼まず、動いた thread があるだけなら先頭のページだけを読んで重ねる。
// app-server は偽物（ページは 100 件・cursor は位置）で、頼んだ回数を数える。置き場は一時フォルダー
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { listThreads, createThreadListMemo, codexSessionsStamp } from '../../core/backends/codex-list.mjs';
import { createCodexBackend } from '../../core/backends/codex.mjs';

export const name = 'codex-thread-list-memo';
export const title = 'Codex の会話一覧: rollout が前と同じなら thread/list を頼まず、動いた会話があれば先頭のページだけ読み、消えた・期限が来たら全部読む';

const PAGE = 100;
const LIMIT = 500;
const TOTAL = 250;
const MAX_AGE_MS = 60_000;

// key: 並べる時刻。Codex は sortKey を渡さないと作成時刻（createdAt）の順に返す（0.169・0.170 の実機で確認）
function fakeRpc(threads, { key = 'updatedAt' } = {}) {
  const rpc = {
    threads, asked: 0, fail: null, params: [],
    // createCodexBackend が作るときに付ける口（使わない）
    onNotify: () => () => {}, onDown: () => () => {}, onStart: () => () => {},
    async request(method, params) {
      if (method !== 'thread/list') throw new Error(`unexpected ${method}`);
      rpc.asked++;
      rpc.params.push(params);
      if (rpc.fail) throw rpc.fail;
      const sorted = [...rpc.threads].sort((a, b) => b[key] - a[key]);
      const start = Number(params.cursor ?? 0);
      const end = start + Math.min(params.limit, PAGE);
      return { data: sorted.slice(start, end).map(row => ({ ...row })), nextCursor: end < sorted.length ? String(end) : null };
    },
  };
  return rpc;
}

const dayDir = (home, i) => path.join(home, 'sessions', '2026', String(1 + (i % 2)).padStart(2, '0'), String(1 + (i % 3)).padStart(2, '0'));
const rolloutOf = (home, thread, i) => path.join(dayDir(home, i), `rollout-2026-01-01T00-00-00-${thread.id}.jsonl${i % 2 ? '.zst' : ''}`);

export default async function (t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-codex-list-'));
  try {
    // ---- 印（codexSessionsStamp）
    const empty = await codexSessionsStamp(home);
    t.ok('印: sessions が無ければ空（投げない）', empty.files.size === 0 && empty.index === 'none');

    const threads = Array.from({ length: TOTAL }, (_, i) => ({ id: crypto.randomUUID(), name: `会話 ${i}`, updatedAt: 1_000_000 - i }));
    const files = new Map();
    for (const [i, thread] of threads.entries()) {
      const file = rolloutOf(home, thread, i);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, '{"type":"session_meta"}\n');
      files.set(thread.id, file);
    }
    await fs.writeFile(path.join(dayDir(home, 0), 'notes.txt'), 'rollout ではない');
    await fs.writeFile(path.join(home, 'session_index.jsonl'), '');
    const first = await codexSessionsStamp(home);
    t.ok('印: rollout（.jsonl と .jsonl.zst）を thread の id ごとに拾い、ほかのファイルは数えない',
      first.files.size === TOTAL && threads.every(thread => first.files.has(thread.id)), String(first.files.size));

    // ---- 使い回し
    let clock = 1_000;
    let stampFails = false;
    const rpc = fakeRpc(threads);
    const memo = createThreadListMemo({
      stamp: () => (stampFails ? Promise.reject(new Error('unreadable')) : codexSessionsStamp(home)),
      maxAgeMs: MAX_AGE_MS, now: () => clock,
    });
    const load = until => listThreads(rpc, { limit: LIMIT, strict: true, until });
    const get = () => memo.get(LIMIT, load);
    const full = () => [...rpc.threads].sort((a, b) => b.updatedAt - a.updatedAt).map(row => row.id).join();
    const ids = rows => rows.map(row => row.id).join();

    const r1 = await get();
    t.ok('初めは全部を読む（250 件 = 3 ページ）', rpc.asked === 3 && ids(r1) === full(), String(rpc.asked));
    const r2 = await get();
    t.ok('rollout も索引も同じなら thread/list を頼まない', rpc.asked === 3 && ids(r2) === full(), String(rpc.asked));

    // 古い会話が動いた（rollout に書き足し）: 先頭へ上がる。先頭のページだけ読む
    const moved = threads[200];
    moved.updatedAt = 2_000_000;
    await fs.appendFile(files.get(moved.id), '{"type":"event_msg"}\n');
    rpc.asked = 0;
    const r3 = await get();
    t.ok('動いた会話があれば、前の一覧の動いていない行に届いたページで止める（1 ページ）', rpc.asked === 1, String(rpc.asked));
    t.ok('重ねた一覧は、全部を読んだのと同じ並び・件数', ids(r3) === full() && r3.length === TOTAL && r3[0].updatedAt === 2_000_000);

    // 新しい会話ができた
    const added = { id: crypto.randomUUID(), name: '新しい会話', updatedAt: 3_000_000 };
    rpc.threads.push(added);
    await fs.writeFile(rolloutOf(home, added, 0), '{"type":"session_meta"}\n');
    files.set(added.id, rolloutOf(home, added, 0));
    rpc.asked = 0;
    const r4 = await get();
    t.ok('新しい会話は、先頭のページだけで一覧に入る', rpc.asked === 1 && ids(r4) === full() && r4.length === TOTAL + 1, String(rpc.asked));
    rpc.asked = 0;
    await get();
    t.ok('重ねた後も、何も動かなければ頼まない', rpc.asked === 0);

    // 消えた会話（アーカイブで rollout が sessions から出た）: 全部を読み直す
    const gone = threads[120];
    rpc.threads = rpc.threads.filter(row => row.id !== gone.id);
    await fs.rm(files.get(gone.id));
    rpc.asked = 0;
    const r5 = await get();
    t.ok('消えた会話があれば全部を読み直す（3 ページ）', rpc.asked === 3 && ids(r5) === full() && !r5.some(row => row.id === gone.id), String(rpc.asked));

    // 名前の索引が変わった（名前を付け直した）: 全部を読み直す
    rpc.threads[0].name = '付け直した名前';
    await fs.appendFile(path.join(home, 'session_index.jsonl'), `{"id":"${rpc.threads[0].id}","thread_name":"付け直した名前"}\n`);
    rpc.asked = 0;
    const r6 = await get();
    t.ok('名前の索引が変われば全部を読み直す', rpc.asked === 3 && r6.some(row => row.name === '付け直した名前'), String(rpc.asked));

    // 期限: 書き足しで重ねていても、最後に全部を読んだ時から maxAgeMs で全部を読み直す
    clock += MAX_AGE_MS - 1;
    rpc.asked = 0;
    await get();
    t.ok('期限の手前までは使い回す', rpc.asked === 0);
    clock += 1;
    await get();
    t.ok('期限が来たら、何も動いていなくても全部を読み直す（拾い損ねの上限）', rpc.asked === 3, String(rpc.asked));

    // 印が取れない: 覚えずに毎回読む
    stampFails = true;
    rpc.asked = 0;
    await get();
    await get();
    t.ok('印が取れなければ毎回読む', rpc.asked === 6, String(rpc.asked));
    stampFails = false;

    // 読めなかった: 覚えていた分も捨て、次は全部を読む
    await get();
    rpc.fail = new Error('app-server が落ちた');
    await fs.appendFile(files.get(rpc.threads[0].id), '{"type":"event_msg"}\n');
    rpc.threads[0].updatedAt += 1;
    let failed = false;
    try { await get(); } catch { failed = true; }
    rpc.fail = null;
    rpc.asked = 0;
    const r7 = await get();
    t.ok('読めなければ投げ、次は全部を読む', failed && rpc.asked === 3 && ids(r7) === full(), String(rpc.asked));

    // rollout が置き場に無い会話が混じる: 動いても気づけないので覚えない
    const stray = { id: crypto.randomUUID(), name: '置き場の外', updatedAt: 4_000_000 };
    rpc.threads.push(stray);
    const fresh = createThreadListMemo({ stamp: () => codexSessionsStamp(home), maxAgeMs: MAX_AGE_MS, now: () => clock });
    rpc.asked = 0;
    await fresh.get(LIMIT, load);
    await fresh.get(LIMIT, load);
    t.ok('rollout が置き場に無い会話が一覧にあれば、覚えずに毎回全部を読む', rpc.asked === 6, String(rpc.asked));

    // until そのもの: 合う行を含むページで止まる
    const plain = fakeRpc(threads.map(row => ({ ...row })));
    const target = [...plain.threads].sort((a, b) => b.updatedAt - a.updatedAt)[PAGE + 5];
    const upTo = await listThreads(plain, { limit: LIMIT, until: row => row.id === target.id });
    t.ok('until: 合う行を含むページまで読んで止める（2 ページ）', plain.asked === 2 && upTo.length === 2 * PAGE, `${plain.asked} ${upTo.length}`);

    // ---- 作成時刻の順（sortKey を渡さないときの Codex の既定）でも、動いた行を取りこぼさない
    // 古く作られて今も動いている会話は、作成時刻の順では下のページに残る。先頭のページで止めると、題・更新時刻が古いまま残る
    const homeC = path.join(home, 'by-created');
    const created = Array.from({ length: TOTAL }, (_, i) => ({ id: crypto.randomUUID(), name: `作成順 ${i}`, createdAt: 1_000_000 - i, updatedAt: 1_000_000 - i }));
    const filesC = new Map();
    for (const [i, thread] of created.entries()) {
      const file = rolloutOf(homeC, thread, i);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, '{"type":"session_meta"}\n');
      filesC.set(thread.id, file);
    }
    const rpcC = fakeRpc(created, { key: 'createdAt' });
    const memoC = createThreadListMemo({ stamp: () => codexSessionsStamp(homeC), maxAgeMs: MAX_AGE_MS, now: () => clock });
    const loadC = until => listThreads(rpcC, { limit: LIMIT, strict: true, until });
    const byCreated = () => [...rpcC.threads].sort((a, b) => b.createdAt - a.createdAt).map(row => `${row.id}:${row.name}:${row.updatedAt}`).join();
    const shape = rows => rows.map(row => `${row.id}:${row.name}:${row.updatedAt}`).join();
    await memoC.get(LIMIT, loadC);
    const deep = created[220];
    deep.updatedAt = 2_000_000;
    deep.name = '動いた古い会話';
    await fs.appendFile(filesC.get(deep.id), '{"type":"event_msg"}\n');
    rpcC.asked = 0;
    const c1 = await memoC.get(LIMIT, loadC);
    t.ok('作成時刻の順: 動いた行が 3 ページ目にあれば、そこまで読み直す（先頭のページで止めない）',
      rpcC.asked === 3 && shape(c1) === byCreated(), String(rpcC.asked));
    const near = created[10];
    near.updatedAt = 2_000_001;
    near.name = '動いた新しめの会話';
    await fs.appendFile(filesC.get(near.id), '{"type":"event_msg"}\n');
    rpcC.asked = 0;
    const c2 = await memoC.get(LIMIT, loadC);
    t.ok('作成時刻の順: 動いた行が先頭のページにあれば、1 ページで止める', rpcC.asked === 1 && shape(c2) === byCreated(), String(rpcC.asked));
    const newer = { id: crypto.randomUUID(), name: '作成順の新しい会話', createdAt: 3_000_000, updatedAt: 3_000_000 };
    rpcC.threads.push(newer);
    await fs.writeFile(rolloutOf(homeC, newer, 0), '{"type":"session_meta"}\n');
    rpcC.asked = 0;
    const c3 = await memoC.get(LIMIT, loadC);
    t.ok('作成時刻の順: 新しい会話は先頭のページだけで一覧に入る', rpcC.asked === 1 && shape(c3) === byCreated() && c3.length === TOTAL + 1, String(rpcC.asked));

    // ---- バックエンド: 一覧は更新時刻の順を頼み、覚えの印はこのバックエンドの置き場（env の CODEX_HOME）で取る
    const rpcB = fakeRpc(created.map(row => ({ ...row })));
    const { backend: accountBackend } = createCodexBackend({ rpc: rpcB, env: { CODEX_HOME: homeC } });
    const listed = await accountBackend.listSessions({ limit: LIMIT, strict: true });
    t.ok('バックエンド: thread/list に sortKey: updated_at と sortDirection: desc を渡す',
      listed.length === rpcB.threads.length && rpcB.params.every(p => p.sortKey === 'updated_at' && p.sortDirection === 'desc'),
      JSON.stringify(rpcB.params[0]));
    rpcB.asked = 0;
    await accountBackend.listSessions({ limit: LIMIT, strict: true });
    t.ok('バックエンド: env の CODEX_HOME の rollout が同じなら頼まない（既定の ~/.codex ではなく、この置き場を見る）', rpcB.asked === 0, String(rpcB.asked));
    await fs.appendFile(filesC.get(created[0].id), '{"type":"event_msg"}\n');
    await accountBackend.listSessions({ limit: LIMIT, strict: true });
    t.ok('バックエンド: env の CODEX_HOME の rollout が動けば読み直す', rpcB.asked === 1, String(rpcB.asked));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}
