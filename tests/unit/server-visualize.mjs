import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { VISUALIZE_START as S, VISUALIZE_END as E } from '../../web/visualize-reference.mjs';
export const name = 'server-visualize';
export const title = '共通参照の表示・保存・再開とMCP廃止を実際のサーバーで確認';
export default async function(t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-viz-server-')));
  const config = { env:{ PLEIAD_BACKENDS:'codex', PLEIAD_CODEX_BIN:`node "${path.join(ROOT,'tests/lib/fake-codex.mjs')}"`, PLEIAD_OS_OPEN:'dry' }, dataDir:path.join(scratch,'data') };
  const server = await startServer(config), c = await open({...server,autoAllow:true});
  try {
    const file = path.join(scratch,'chart.html');
    const cwd = path.join(scratch, 'work');
    await fs.mkdir(cwd);
    await fs.writeFile(file,'<input type="range"><p>first</p>');
    const id = (await c.cmd('newSession',{backend:'codex',cwd})).sessionId;
    const prompt = `\n${S}${JSON.stringify({path:file,mode:'wide'})}${E}`;
    const auth = { headers:{ cookie:`pleiad_token=${server.token}` } };
    // 原本（本文）は記録とイベントに載せず、/present-body?sessionId&id で取る
    const original = (session, presentId, headers = {}, method = 'GET') => fetch(`http://127.0.0.1:${server.port}/present-body?${new URLSearchParams({ sessionId:session, id:presentId })}`,
      { method, headers:{ ...auth.headers, ...headers } });
    const first = await c.runTurn({sessionId:id,prompt});
    const events = first.events.filter(e=>e.type==='present');
    assert.equal(events.length,1); assert.equal(events[0].sessionId,id);
    assert.equal(events[0].kind,'visualization'); assert(!('content' in events[0]));
    assert.equal(events[0].file?.store,'blob'); assert.equal(events[0].file.type,'html'); assert.equal(events[0].file.size,32);
    assert((await (await original(id, events[0].id)).text()).includes('first'), 'ライブのイベントの id で原本が取れる');
    assert(first.events.indexOf(events[0]) < first.events.findIndex(e=>e.type==='turnEnd'));
    await fs.writeFile(file,'<p>second</p>');
    const second = await c.runTurn({sessionId:id,prompt});
    const secondEvent = second.events.find(e=>e.kind==='visualization');
    assert.equal(await (await original(id, secondEvent.id)).text(), '<p>second</p>');
    await fs.unlink(file);
    const saved = await c.cmd('loadSession',{sessionId:id});
    assert.equal(saved.presents.length,2); assert(!('content' in saved.presents[0]));
    assert((await (await original(id, saved.presents[0].id)).text()).includes('first'));
    assert.equal(saved.presents[1].mode,'wide');
    t.ok('作業場所外の HTML を会話に配信し、再開・削除後も各版を保存（記録とイベントは原本の情報だけ）',true);

    // 原本の配信: 範囲（206）・範囲の外（416）・If-Range の不一致（200 で全体）・HEAD・別の会話と認証の無い要求は断る
    {
      const presentId = saved.presents[0].id, etag = `"${saved.presents[0].file.sha256}"`;
      const whole = await original(id, presentId);
      const ranged = await original(id, presentId, { range:'bytes=0-5' });
      const tail = await original(id, presentId, { range:'bytes=-6' });
      const outside = await original(id, presentId, { range:'bytes=9999-' });
      const stale = await original(id, presentId, { range:'bytes=0-5', 'if-range':'"0000"' });
      const fresh = await original(id, presentId, { range:'bytes=0-5', 'if-range':etag });
      const head = await original(id, presentId, {}, 'HEAD');
      const cached = await original(id, presentId, { 'if-none-match':etag });
      assert(whole.status === 200 && whole.headers.get('etag') === etag && whole.headers.get('accept-ranges') === 'bytes'
        && whole.headers.get('content-length') === '32' && whole.headers.get('x-content-type-options') === 'nosniff');
      assert(ranged.status === 206 && ranged.headers.get('content-range') === 'bytes 0-5/32' && (await ranged.text()) === '<input');
      assert(tail.status === 206 && tail.headers.get('content-range') === 'bytes 26-31/32');
      assert(outside.status === 416 && outside.headers.get('content-range') === 'bytes */32');
      assert(stale.status === 200 && (await stale.text()).length === 32, 'If-Range が合わなければ全体を 200 で返す（版を混ぜない）');
      assert(fresh.status === 206);
      assert(head.status === 200 && head.headers.get('content-length') === '32' && (await head.text()) === '');
      assert.equal(cached.status, 304);
      const other = (await c.cmd('newSession', { backend:'codex', cwd })).sessionId;
      const otherSession = await original(other, presentId);
      const noAuth = await fetch(`http://127.0.0.1:${server.port}/present-body?${new URLSearchParams({ sessionId:id, id:presentId })}`);
      const unknown = await original(id, crypto.randomUUID());
      const notId = await original(id, '../x');
      assert.equal(otherSession.status, 404, '別の会話からは同じ id でも読めない');
      assert.equal(noAuth.status, 401);
      assert.equal(unknown.status, 404); assert.equal(notId.status, 400);
      const download = await fetch(`http://127.0.0.1:${server.port}/present-body?${new URLSearchParams({ sessionId:id, id:presentId, download:'1' })}`, auth);
      assert(/^attachment;/.test(download.headers.get('content-disposition') ?? ''), download.headers.get('content-disposition'));
      t.ok('原本は範囲で配り（206・416・If-Range の不一致は 200・HEAD・304）、会話の記録にある id だけを認証つきで返す', true);
    }

    // 「ブラウザーで開く」は隔離の origin の束（/viz/<hash>/）を開く。内蔵ブラウザー向けの写し（/visualization-snapshot・openVisualization）は無くした
    assert(saved.presents[0].id, '新しい可視化の記録は id を持つ');
    const retired = await fetch(`http://127.0.0.1:${server.port}/visualization-snapshot?sessionId=${id}&id=${saved.presents[0].id}`, auth);
    assert.notEqual(retired.status, 200, '写しの口は無い');
    await assert.rejects(c.cmd('openVisualization', { sessionId:id, id:saved.presents[0].id }), '写しを開くコマンドは無い');
    // 元のファイルが消えていても、在り処と作業ディレクトリは分かる（見出しの下の相対パス）
    const where = await c.cmd('resolvePath', { path:file, sessionId:id, lenient:true });
    assert.equal(path.resolve(where.path), path.resolve(file)); assert.equal(path.resolve(where.cwd), path.resolve(cwd));
    await assert.rejects(c.cmd('resolvePath', { path:file, sessionId:id }), '読むときは今までどおり実在を確かめる');
    t.ok('写しの口は無く、消えた元のファイルも在り処だけは引ける', true);

    // 会話に保存した束の中身（api/viz。「HTML を保存」が取る）: 会話の記録にある束の目録の実体だけ。認証・会話の束・HTML の入口を確かめる
    const bundle = saved.presents[0].bundle;
    assert(bundle?.hash && bundle?.entry, '記録の可視化は束（hash・entry）を持つ');
    const vizApi = (session, params) => fetch(`http://127.0.0.1:${server.port}/_pleiad/s/${session}/api/viz?${new URLSearchParams(params)}`, auth);
    assert.equal((await fetch(`http://127.0.0.1:${server.port}/_pleiad/s/${id}/api/viz?hash=${bundle.hash}&entry=${encodeURIComponent(bundle.entry)}`)).status, 401, 'Cookie の無い要求は断る');
    const body = await vizApi(id, { hash:bundle.hash, entry:bundle.entry });
    assert.equal(body.status, 200); assert((await body.text()).includes('first'));
    const other = (await c.cmd('newSession', { backend:'codex', cwd })).sessionId;
    const denied = await Promise.all([
      vizApi(id, { hash:bundle.hash, entry:'other.html' }),
      vizApi(id, { hash:'f'.repeat(64), entry:bundle.entry }),
      vizApi(id, { hash:'not-a-hash', entry:bundle.entry }),
      vizApi(id, { hash:bundle.hash, entry:'data.txt' }),
      vizApi(other, { hash:bundle.hash, entry:bundle.entry }),
    ]);
    assert(denied.every(r => r.status === 404), '別の入口・別の印・形の外・ほかの会話の束は出さない');
    t.ok('api/viz は会話の記録の束の HTML の入口だけを認証つきで返す', true);

    const third = await c.runTurn({sessionId:id,prompt});
    assert(third.events.some(e=>e.kind==='visualization'&&e.error));
    t.ok('欠損ファイルはエラーカードになり、ターンは終了する',true);
    const twins = path.join(scratch, 'twins');
    await fs.mkdir(twins);
    const a = path.join(twins, 'a.html'), b = path.join(twins, 'b.html');
    await fs.writeFile(a, '<h1>saved A</h1>'); await fs.writeFile(b, '<h1>saved B</h1>');
    const paired = await c.runTurn({ sessionId:id, prompt:[a, b].map(path => `\n${S}${JSON.stringify({path})}${E}`).join('\n') });
    const entries = paired.events.filter(e => e.kind === 'visualization' && !e.error);
    assert.equal(entries.length, 2); assert.equal(entries[0].bundle.hash, entries[1].bundle.hash);
    await c.cmd('watchSession', {sessionId:id});
    for (const [i, file] of [a,b].entries()) {
      const { hash, entry } = entries[i].bundle;
      const opened = await c.cmd('pageOpen', { sessionId:id, kind:'viz', hash, entry });
      assert.equal(path.resolve(opened.path), path.resolve(file));
      const response = await vizApi(id, { hash, entry });
      assert.equal(response.status, 200); assert((await response.text()).includes(i ? 'saved B' : 'saved A'));
    }
    t.ok('同じ束の別 HTML は入口ごとに保存内容と元ファイルを区別する', true);
    const response = await fetch(`http://127.0.0.1:${server.port}/mcp/ply`,{method:'POST',headers:{Authorization:'Bearer retired'}});
    assert.notEqual(response.status,200);
    t.ok('旧presentのMCPエンドポイントは利用不可',true);
  } finally { c.close(); await server.stop(); await fs.rm(scratch,{recursive:true,force:true}); }
}
