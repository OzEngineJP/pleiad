// stdio の外部 MCP の遅延起動が、作業フォルダーの違う会話とサーバーの起こし直しをまたいで効くか（本物の SQLite の控え・保持役・偽の MCP）。
//
// 起きていたこと: 控えの鍵（= プロセスの鍵）に作業フォルダーが入る一方、掃除が同じサーバー id の別フォルダーの行を全部消していて、
// フォルダーの違う会話が互いの控えを消し合い、会話の始まりのたびに MCP が起動していた。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startHolder, waitFor, isAlive } from '../lib/holder-harness.mjs';
import { createContextBridge } from '../../core/context-bridge.mjs';
import { createMcpToolCache } from '../../core/mcp-tool-cache.mjs';
import { ensureDataSchema, openData } from '../../core/data-schema.mjs';
import { hash } from '../../core/context-runtime.mjs';

export const name = 'context-lazy-cwd';
export const title = 'stdio の MCP の遅延起動: 作業フォルダーの違う会話・起こし直し・定義の変更・フォルダーで一覧が変わる MCP';

const FIXTURE = fileURLToPath(new URL('../lib/stdio-mcp.mjs', import.meta.url));
const IDLE_MS = 100;
const toolName = (id, tool) => `m_${hash([id, tool]).slice(0, 24)}`;

/** 1 つのデータ置き場と保持役。server() は Pleiad のサーバー 1 回分（橋と控え）を立てる */
async function withData(fn) {
  const h = await startHolder();
  const saved = { root: process.env.PLEIAD_RUNTIME_ROOT, mcp: process.env.PLEIAD_MCP_HOLDER };
  process.env.PLEIAD_RUNTIME_ROOT = h.root;
  delete process.env.PLEIAD_MCP_HOLDER;
  const servers = [];
  const starts = [];   // 起動の記録を読むログ
  try {
    await ensureDataSchema(h.dataDir);
    const dir = async (folderName, fixture) => {
      const folder = path.join(h.dir, folderName);
      await fs.mkdir(folder, { recursive: true });
      if (fixture) await fs.writeFile(path.join(folder, 'mcp-fixture.json'), JSON.stringify(fixture));
      return folder;
    };
    const item = (id, { env = {}, args = [] } = {}) => {
      const log = path.join(h.dir, `${id}.jsonl`);
      if (!starts.includes(log)) starts.push(log);
      return { id, name: id, origins: [{ source: 'claude' }], definition: { command: process.execPath, args: [FIXTURE, ...args], env: { MCP_TEST_LOG: log, ...env } } };
    };
    const lines = async () => (await Promise.all(starts.map(async log => (await fs.readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => ({ log, ...JSON.parse(line) }))))).flat();
    /** これまでに起動したプロセスの数（initialize を受けた数） */
    const started = async () => (await lines()).filter(line => line.method === 'initialize').length;
    /** 起こしたプロセスが idle で全部止まるのを待つ */
    const settled = () => waitFor(async () => (await lines()).every(line => !isAlive(line.pid)), 15_000, 'idle MCP processes stopped');
    const server = async () => {
      const snapshots = createMcpToolCache({ dataDir: h.dataDir });
      const bridge = createContextBridge({ dataDir: h.dataDir, warmIdleMs: IDLE_MS, snapshots });
      const host = http.createServer(bridge.handle);
      await new Promise(r => host.listen(0, '127.0.0.1', r));
      const origin = `http://127.0.0.1:${host.address().port}`;
      let open_ = true;
      const stop = async () => {
        if (!open_) return;
        open_ = false;
        await bridge.dispose();
        snapshots.release();
        host.closeAllConnections();
        await new Promise(r => host.close(r));
      };
      /** 会話 1 つの始まり */
      const open = async (cwd, items) => {
        const report = { entries: items.map(({ id }) => ({ id })) };
        const port = await bridge.open({ runtime: { owners: { mcp: 'ply' }, policy: { cwd }, prompt: '', skills: [], servers: items, report }, origin, isActive: () => true });
        const rpc = async (method, params = {}) => (await (await fetch(port.url, { method: 'POST', headers: { ...port.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
        const tools = async () => (await rpc('tools/list')).result.tools.map(tool => tool.name).filter(n => n.startsWith('m_'));
        const call = (id, tool = 'echo') => rpc('tools/call', { name: toolName(id, tool), arguments: {} });
        const status = id => report.entries.find(row => row.id === id).status;
        return { port, rpc, tools, call, status, close: () => port.close() };
      };
      servers.push(stop);
      return { bridge, open, stop };
    };
    await fn({ h, dir, item, server, started, settled });
  } finally {
    for (const stop of servers) await stop().catch(() => {});
    if (saved.root === undefined) delete process.env.PLEIAD_RUNTIME_ROOT; else process.env.PLEIAD_RUNTIME_ROOT = saved.root;
    if (saved.mcp !== undefined) process.env.PLEIAD_MCP_HOLDER = saved.mcp;
    await h.stop();
  }
}

const metadataServer = item => item('abc', { env: { MCP_TEST_METADATA: '1' } });

// Claude Code が会話の始まりに送る順。中身を読むときにも使える識別子を返す。
async function startup(c) {
  assert.ok((await c.rpc('initialize')).result);
  assert.deepEqual(await c.tools(), [toolName('abc', 'echo')]);
  const { resources } = (await c.rpc('resources/list')).result;
  const { prompts } = (await c.rpc('prompts/list')).result;
  return { resources, prompts };
}

export default async function (t) {
  // 一覧の写しそのもの（core/mcp-tool-cache.mjs）
  await withData(async ({ h }) => {
    const first = createMcpToolCache({ dataDir: h.dataDir });
    first.put('s1:aaa', 's1', { tools: [{ name: 'a' }], caps: {} });
    first.put('s1:bbb', 's1', { tools: [], caps: { resources: {} } });
    first.delete('s1:bbb');
    first.release();
    const next = createMcpToolCache({ dataDir: h.dataDir });
    try {
      assert.deepEqual(next.get('s1:aaa'), { tools: [{ name: 'a' }], caps: {} });
      assert.equal(next.get('s1:bbb'), undefined);
    } finally { next.release(); }
    t.ok('一覧の写しは開き直しても残り、キーごとに消せる', true);
  });

  // 作業フォルダーの違う 2 つの会話を交互に開く
  await withData(async ({ dir, item, server, started, settled }) => {
    const a = await dir('a'), b = await dir('b'), s = await server(), viewer = metadataServer(item);
    let c = await s.open(a, [viewer]);
    const live = await startup(c);
    assert.equal(live.resources[0].name, 'Guide');
    assert.equal(live.prompts.length, 1);
    await c.close(); await settled();
    assert.equal(await started(), 1);
    const before = await started();
    for (const cwd of [b, a, b, a]) {
      c = await s.open(cwd, [viewer]);
      assert.deepEqual(await startup(c), live);
      await c.close(); await settled();
    }
    t.ok('一度覚えた stdio の MCP は、フォルダーを交互に変えて会話を開いても起動しない（道具の一覧は出る）', await started() === before, JSON.stringify({ before, after: await started() }));
  });

  // 同じ時に始まった 2 つの会話。片方の MCP の起動が遅いと、互いの控えを消し合って 1 行も残らなかった
  await withData(async ({ h, dir, item, server, started, settled }) => {
    const a = await dir('a'), b = await dir('b'), third = await dir('c'), s = await server();
    const items = [item('viewer'), item('slow', { env: { MCP_TEST_INIT_DELAY_MS: '600' } })];
    const first = s.open(a, items);
    await waitFor(async () => await started() >= 2, 8000, 'the first conversation spawned both');
    const [one, two] = await Promise.all([first, s.open(b, items)]);
    await one.close(); await two.close(); await settled();
    // 控えに残った行（サーバーごと）
    const rows = () => { const { db, release } = openData(h.dataDir); try { return JSON.stringify(db.prepare('SELECT server_id AS id, COUNT(*) AS n FROM mcp_tool_cache GROUP BY server_id').all()); } finally { release(); } };
    const kept = rows();
    const before = await started();
    for (const cwd of [a, b, third]) {
      const c = await s.open(cwd, items);
      assert.equal((await c.tools()).length, 2);
      await c.close(); await settled();
    }
    t.ok('同時に始まった会話の後も、どのフォルダーの会話も MCP を起動しない', await started() === before, JSON.stringify({ before, after: await started(), rowsAfterConcurrentOpen: kept }));
  });

  // サーバーを起こし直した後。呼ばれたら起きて成功し、使い終われば止まる
  await withData(async ({ dir, item, server, started, settled }) => {
    const a = await dir('a'), b = await dir('b'), viewer = metadataServer(item);
    const first = await server();
    await (await first.open(a, [viewer])).close();
    await first.stop(); await settled();
    const before = await started();
    const second = await server();
    const c = await second.open(b, [viewer]);
    const listed = await startup(c);
    t.ok('起こし直したサーバーの、別のフォルダーの会話でも、道具を呼ぶまで起動しない', await started() === before && c.status('abc') === 'standby', JSON.stringify({ before, after: await started(), status: c.status('abc') }));
    const read = await c.rpc('resources/read', { uri: listed.resources[0].uri });
    assert.equal(read.result.contents[0].text, 'guide text');
    assert.equal(await started(), before + 1);
    assert.deepEqual(await startup(c), listed);
    const reply = await c.call('abc');
    assert.equal(reply.result?.content?.[0]?.text, 'stdio-result');
    t.ok('呼ぶと起動して、その呼び出しが成功する', await started() === before + 1, JSON.stringify({ before, after: await started() }));
    await c.close(); await settled();
    t.ok('使い終わって idle の時間が過ぎると止まる', true);
  });

  // 旧版の写し。道具の取り直しが失敗しても資料は直接取得できる。
  await withData(async ({ h, dir, item, server, started, settled }) => {
    const a = await dir('a', { empty: true }), b = await dir('b', { failList: true });
    const viewer = metadataServer(item), first = await server();
    await (await first.open(a, [viewer])).close();
    await first.stop(); await settled();
    const { db, release } = openData(h.dataDir);
    try { db.exec("UPDATE mcp_tool_cache SET snapshot = json_remove(snapshot, '$.resources', '$.prompts')"); }
    finally { release(); }
    const s = await server();
    const broken = await s.open(b, [viewer]);
    const resources = (await broken.rpc('resources/list')).result.resources;
    t.ok('旧版の写しで起こして道具の取得が失敗しても資料を返す', resources[0]?.name === 'Guide');
    await broken.close(); await settled();
    for (const cwd of [a, a]) {
      const c = await s.open(cwd, [viewer]);
      assert.deepEqual((await startup(c)).prompts, []);
      assert.equal(await started(), 3);
      await c.close(); await settled();
    }
    t.ok('旧版から一度だけ起動して空の一覧も覚える', true);
  });

  for (const promptError of [-32601, -32603]) {
    await withData(async ({ h, dir, item, server, started, settled }) => {
      const a = await dir('a', { promptError }), viewer = metadataServer(item), s = await server();
      await (await s.open(a, [viewer])).close(); await settled();
      const transient = promptError === -32603;
      const { db, release } = openData(h.dataDir);
      try {
        for (const row of db.prepare('SELECT snapshot FROM mcp_tool_cache').all()) {
          assert.deepEqual(JSON.parse(row.snapshot).prompts, transient ? undefined : []);
        }
      } finally { release(); }
      if (transient) await dir('a', {});
      const counts = [], sizes = [];
      for (let i = 0; i < 2; i++) {
        const c = await s.open(a, [viewer]);
        assert.equal(c.status('abc'), 'standby');
        sizes.push((await startup(c)).prompts.length);
        counts.push(await started());
        await c.close(); await settled();
      }
      t.ok(transient ? '定型文の一時的な失敗は次の一覧要求で一度だけ起こして覚え直す' : '未実装の定型文は空の一覧として覚え、次から起こさない',
        counts.every(n => n === (transient ? 2 : 1)) && sizes.every(n => n === (transient ? 1 : 0)), JSON.stringify({ counts, sizes }));
    });
  }

  await withData(async ({ dir, item, server, started, settled }) => {
    const a = await dir('a'), b = await dir('b', { guide: 'Local' }), third = await dir('c');
    const s = await server(), viewer = metadataServer(item);
    await (await s.open(a, [viewer])).close(); await settled();
    const c = await s.open(b, [viewer]);
    assert.equal((await startup(c)).resources[0].name, 'Guide');
    await c.call('abc');
    assert.equal((await startup(c)).resources[0].name, 'Local');
    await c.close(); await settled();
    const own = await s.open(b, [viewer]);
    assert.equal((await startup(own)).resources[0].name, 'Local');
    assert.equal(await started(), 2);
    await own.close();
    const next = await s.open(third, [viewer]);
    assert.equal(await started(), 3);
    await next.close();
    t.ok('資料だけが違う場合も、実際の一覧に差し替え、別のフォルダーには貸さない', true);
  });

  // 定義の変更（引数・参照する環境変数）は古い控えを使わない
  await withData(async ({ dir, item, server, started, settled }) => {
    const a = await dir('a'), s = await server();
    const reference = { MCP_TEST_VALUE: '${env:PLEIAD_TEST_LAZY_REF}' };
    const savedRef = process.env.PLEIAD_TEST_LAZY_REF;
    try {
      const visit = async items => { const c = await s.open(a, items); await c.close(); await settled(); };
      process.env.PLEIAD_TEST_LAZY_REF = 'one';
      await visit([item('viewer', { env: reference })]);
      await visit([item('viewer', { env: reference, args: ['--changed'] })]);
      const afterArgs = await started();
      process.env.PLEIAD_TEST_LAZY_REF = 'two';
      await visit([item('viewer', { env: reference, args: ['--changed'] })]);
      t.ok('引数・参照する環境変数を変えると、古い控えを使わずにつなぎ直して覚える', afterArgs === 2 && await started() === 3, JSON.stringify({ afterArgs, after: await started() }));
      await visit([item('viewer', { env: reference, args: ['--changed'] })]);
      t.ok('変えた後の定義も、次の会話からは起動しない', await started() === 3, String(await started()));
    } finally { if (savedRef === undefined) delete process.env.PLEIAD_TEST_LAZY_REF; else process.env.PLEIAD_TEST_LAZY_REF = savedRef; }
  });

  // フォルダーで一覧が変わる MCP（版は同じ）
  await withData(async ({ dir, item, server, started, settled }) => {
    const a = await dir('a', { tools: ['alpha'] }), b = await dir('b', { tools: ['beta'] }), third = await dir('c', { tools: ['gamma'] });
    const s = await server(), tool = item('per-folder');
    const names = (...list) => ['echo', ...list].map(n => toolName('per-folder', n));
    let c = await s.open(a, [tool]); await c.close(); await settled();
    c = await s.open(b, [tool]);
    const sameConnection = await s.open(b, [tool]);   // 同じフォルダーの会話は、同じ接続を使う
    await c.call('per-folder');
    await waitFor(async () => (await c.tools()).includes(toolName('per-folder', 'beta')), 8000, 'the list of this folder replaced the borrowed one');
    assert.deepEqual(await c.tools(), names('beta'));
    t.ok('別のフォルダーで起きたら、その場で、このフォルダーの一覧に差し替わる', true);
    const others = await sameConnection.tools();
    t.ok('同じ接続を使う、呼んでいない会話の一覧も差し替わる', others.join() === names('beta').join(), JSON.stringify({ others, expected: names('beta') }));
    await c.close(); await sameConnection.close(); await settled();
    const before = await started();
    c = await s.open(third, [tool]);
    t.ok('フォルダーで変わると分かった MCP は、初めてのフォルダーでは他の一覧を借りずに 1 回つなぐ', await started() === before + 1 && (await c.tools()).join() === names('gamma').join(), JSON.stringify({ before, after: await started() }));
    await c.close(); await settled();
    for (const [cwd, own] of [[a, 'alpha'], [b, 'beta'], [third, 'gamma']]) {
      c = await s.open(cwd, [tool]);
      assert.deepEqual(await c.tools(), names(own), own);
      await c.close(); await settled();
    }
    t.ok('覚えたフォルダーは自分の一覧を出し、起動しない', await started() === before + 1, JSON.stringify({ before, after: await started() }));
  });

  // 道具が 0 件になるフォルダーも、フォルダーで一覧が変わる MCP
  await withData(async ({ dir, item, server, started, settled }) => {
    const a = await dir('a', { tools: ['alpha'] }), b = await dir('b', { noEcho: true }), third = await dir('c');
    const s = await server(), tool = item('empty-somewhere');
    let c = await s.open(a, [tool]); await c.close(); await settled();
    c = await s.open(b, [tool]); await c.call('empty-somewhere');
    await waitFor(async () => (await c.tools()).length === 0, 8000, 'the empty list of this folder');
    await c.close(); await settled();
    const before = await started();
    c = await s.open(third, [tool]);
    t.ok('あるフォルダーで 0 件と分かった MCP も、初めてのフォルダーでは他の一覧を借りない', await started() === before + 1, JSON.stringify({ before, after: await started() }));
    await c.close();
  });

  // 一覧の取り直しに失敗したフォルダーがあっても、他のフォルダーに貸す写しは残る
  await withData(async ({ dir, item, server, started, settled }) => {
    const a = await dir('a'), broken = await dir('b', { failList: true }), third = await dir('c');
    const s = await server(), tool = item('broken-somewhere');
    let c = await s.open(a, [tool]); await c.close(); await settled();
    c = await s.open(broken, [tool]); await c.call('broken-somewhere'); await c.close(); await settled();
    const before = await started();
    c = await s.open(third, [tool]);
    t.ok('別のフォルダーで一覧の取得に失敗しても、初めてのフォルダーは起動しない', await started() === before, JSON.stringify({ before, after: await started() }));
    await c.close();
  });

  // 版が上がって一覧が変わるのは、フォルダーの違いではない
  await withData(async ({ dir, item, server, started, settled }) => {
    const a = await dir('a', { version: '1', tools: ['old'] }), b = await dir('b', { version: '2', tools: ['new'] }), third = await dir('c', { version: '2', tools: ['new'] });
    const s = await server(), tool = item('upgraded');
    let c = await s.open(a, [tool]); await c.close(); await settled();
    c = await s.open(b, [tool]); await c.call('upgraded');
    await waitFor(async () => (await c.tools()).includes(toolName('upgraded', 'new')), 8000, 'the newer list');
    await c.close(); await settled();
    const before = await started();
    c = await s.open(third, [tool]);
    t.ok('版が上がって一覧が変わった後も、初めてのフォルダーは起動せず新しい版の一覧を出す', await started() === before && (await c.tools()).includes(toolName('upgraded', 'new')), JSON.stringify({ before, after: await started() }));
    await c.close();
  });

  // 起動の仕方がフォルダーを指す MCP（相対の引数）は、一覧を借りない
  await withData(async ({ dir, item, server, started, settled }) => {
    const a = await dir('a'), b = await dir('b'), s = await server(), local = item('local', { args: ['./project.json'] });
    let c = await s.open(a, [local]); await c.close(); await settled();
    c = await s.open(b, [local]); await c.close(); await settled();
    t.ok('相対の引数を持つ MCP は、フォルダーごとに 1 回つないで覚える', await started() === 2, String(await started()));
    for (const cwd of [a, b]) { c = await s.open(cwd, [local]); await c.close(); await settled(); }
    t.ok('覚えたフォルダーでは起動しない', await started() === 2, String(await started()));
  });
}
