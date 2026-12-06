// sessions.search（core/ops/sessions.mjs）を WS の invoke 越しに通す。fake バックエンドと種のデータ置き場で、LLM もネットワークも要らない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { seedSearchData } from '../lib/search-seed.mjs';
import { registry } from '../../core/ops/index.mjs';

export const name = 'sessions-search-op';
export const title = 'sessions.search: invoke で本文まで探せる・委譲の子と期間と発言者の絞り込み・壊れた入力は INVALID・口の出し方';

export default async function (t) {
  const op = registry.get('sessions.search');
  t.ok('read の操作で、画面・MCP（直に）・CLI（sessions search の位置引数 query）に出す',
    op?.risk === 'read' && op.surfaces.ui === true && op.surfaces.mcp === 'direct'
    && op.surfaces.cli.path.join(' ') === 'sessions search' && op.surfaces.cli.positional === 'query');

  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-sessions-search-')));
  const dataDir = path.join(scratch, 'data');
  seedSearchData(dataDir, path.join(scratch, 'cwd'));
  const indexFile = path.join(dataDir, 'conversations.json');
  const sessionFile = path.join(dataDir, 'sessions.json');
  const saved = JSON.parse(await fs.readFile(indexFile, 'utf8'));
  const sessions = JSON.parse(await fs.readFile(sessionFile, 'utf8'));
  for (const id of ['ss-rebuilding-1', 'ss-rebuilding-2']) {
    sessions[id] = { ...sessions['ss-search'], title: id, lastModified: Date.now() };
    saved[id] = { ...saved['ss-search'], info: { ...sessions[id], sessionId: id } };
    const text = 'rebuild repetition '.repeat(100);
    const messages = Array.from({ length: 2400 }, (_, i) => ({ role: 'user', uuid: `${id}-${i}`, text }));
    await fs.writeFile(path.join(dataDir, 'conversations', `${id}.json`), JSON.stringify({ messages }));
  }
  // 個人のデスクトップから見えてはいけない、チームの会話（info.workspaceId）。本文は ss-gateway と同じ語を持つ
  sessions['ss-team'] = { ...sessions['ss-gateway'], title: 'team gateway' };
  saved['ss-team'] = { ...saved['ss-gateway'], info: { ...saved['ss-gateway'].info, sessionId: 'ss-team', title: 'team gateway', workspaceId: 'tenant-a' } };
  await fs.copyFile(path.join(dataDir, 'conversations', 'ss-gateway.json'), path.join(dataDir, 'conversations', 'ss-team.json'));
  await fs.writeFile(indexFile, JSON.stringify(saved));
  await fs.writeFile(sessionFile, JSON.stringify(sessions));
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir, timeoutMs: 30_000 });
  const c = await open({ port: server.port, token: server.token });
  const search = (args) => c.cmd('invoke', { op: 'sessions.search', args });
  const settled = async (args) => {
    // 裏の読み込みが終わるまで（partial が false になるまで）待つ
    for (let i = 0; i < 100; i++) { const r = await search(args); if (!r.partial) return r; await new Promise((res) => setTimeout(res, 100)); }
    throw new Error('partial のまま');
  };
  try {
    const during = await search({ query: 'rebuilding', filters: { sessionIds: ['ss-rebuilding-1', 'ss-rebuilding-2'] } });
    t.ok('再構築中の検索は途中結果を返す', during.partial === true);
    const { sessionId } = await c.cmd('newSession', { backend: 'fake', cwd: scratch });
    const from = c.mark();
    await c.cmd('sendMessage', { sessionId, messageId: 'search-rebuild-send-1', prompt: 'echo:rebuild-received' });
    const sent = await c.waitFor(e => e.type === 'turnEnd' && e.sessionId === sessionId, { from, ms: 10000 });
    t.ok('再構築中も会話の作成と送信を受け付ける', sent.outcome === 'ok');
    const gw = await settled({ query: 'gateway' });
    const ids = gw.sessions.map((s) => s.sessionId);
    t.ok('本文の語で当たる（題に無い会話も）', ids.includes('ss-paid') && ids.includes('ss-gateway'), ids.join());
    t.ok('委譲の子は既定で含めない', !ids.includes('ss-price'), ids.join());
    const hit = gw.sessions.find((s) => s.sessionId === 'ss-paid');
    t.ok('抜粋は誰の発言か・飛び先の uuid・一致の範囲を持つ', ['user', 'assistant'].includes(hit.hits[0].role) && hit.hits[0].uuid.startsWith('claude:n:')
      && hit.hits[0].ranges.length > 0 && hit.hits[0].excerpt.slice(...hit.hits[0].ranges[0]).toLowerCase() === 'gateway' && hit.hitCount >= 2, JSON.stringify(hit.hits[0]));

    // 委譲の子を含める探し方は、別の読み込みが裏で続くことがある（並列の全件で partial のまま返った）。終わるまで待つ
    const withKids = await settled({ query: 'gateway', filters: { includeDelegated: true } });
    const kid = withKids.sessions.find((s) => s.sessionId === 'ss-price');
    t.ok('includeDelegated で委譲の子が出て、依頼元の会話の id を持つ', kid?.parentSessionId === 'ss-paid', JSON.stringify(kid));

    const mine = await search({ query: 'gateway', filters: { speaker: 'user' } });
    t.ok('speaker: user で自分の発言だけに当てる', mine.sessions.every((s) => s.hits.every((h) => h.role === 'user')) && mine.sessions.length > 0, JSON.stringify(mine.sessions.map((s) => s.sessionId)));

    t.ok('ツールの入力は既定で対象外・includeToolInputs で当たる',
      (await search({ query: 'createLogger' })).total === 0 && (await search({ query: 'createLogger', filters: { includeToolInputs: true } })).sessions[0]?.hits[0].role === 'tool');

    const recent = await search({ query: '', filters: { since: Date.now() - 3 * 86_400_000 }, sort: 'recent' });
    t.ok('語が空でも期間で絞れる（40 日前の会話は出ない）・新しい順', recent.total > 0 && !recent.sessions.some((s) => s.sessionId === 'ss-nightly')
      && recent.sessions.every((s, i, a) => i === 0 || a[i - 1].lastModified >= s.lastModified), recent.sessions.map((s) => s.sessionId).join());
    t.ok('NFKC: 全角の ＣＩ に ci で当たる', (await search({ query: 'ci' })).sessions.some((s) => s.sessionId === 'ss-nightly'));
    t.ok('場所はフォルダー名だけ（パスの途中の語では当たらない）', (await search({ query: 'cwd' })).total === 0 && (await search({ query: 'shop-app' })).total > 0);

    // ---- ワークスペースの隔て（人の画面の経路）。個人のデスクトップは、チームの会話に当たらない・名指しても在ることを明かさない
    const teamSearch = await settled({ query: 'gateway', filters: { includeDelegated: true } });
    t.ok('画面の sessions.search はチームの会話を返さない（同じ語・同じ本文でも）',
      !teamSearch.sessions.some((s) => s.sessionId === 'ss-team') && teamSearch.sessions.some((s) => s.sessionId === 'ss-gateway'), teamSearch.sessions.map((s) => s.sessionId).join());
    const teamPeek = await search({ query: 'gateway', filters: { sessionIds: ['ss-team'] } });
    const teamNone = await search({ query: 'gateway', filters: { sessionIds: ['no-such-conversation'] } });
    t.ok('チームの会話を名指しても、無い会話を指したときと同じ 0 件', teamPeek.total === 0 && JSON.stringify(teamPeek) === JSON.stringify(teamNone), JSON.stringify([teamPeek, teamNone]).slice(0, 300));
    const teamList = await settled({ query: '', sort: 'recent', limit: 100 });
    t.ok('語が空の一覧にもチームの会話は出ない・total は出る行と同じ数（外の会話を数えない）',
      teamList.sessions.length > 0 && !teamList.sessions.some((s) => s.sessionId === 'ss-team') && teamList.total === teamList.sessions.length, JSON.stringify([teamList.total, teamList.sessions.length]));
    // ホストの絞り込みは画面が持つ。サーバーは受けない（ほかのホストへ問い合わせることはしない）
    const hostFilter = await search({ query: 'a', hosts: ['other'] }).catch((e) => e);
    const hostInFilters = await search({ query: 'a', filters: { hostId: 'other' } }).catch((e) => e);
    t.ok('ホストの絞り込みを送ると INVALID（画面が各ホストへ別々に問い合わせて混ぜる）', hostFilter.code === 'INVALID' && hostInFilters.code === 'INVALID', `${hostFilter.code} ${hostInFilters.code}`);

    const bad = await search({ query: Array.from({ length: 13 }, (_, i) => `w${i}`).join(' ') }).catch((e) => e);
    t.ok('語が多すぎるときは INVALID（落ちない）', bad.code === 'INVALID', `${bad.code} ${bad.message}`);
    const badCursor = await search({ query: 'a', cursor: '!!' }).catch((e) => e);
    t.ok('壊れた cursor は INVALID', badCursor.code === 'INVALID', `${badCursor.code}`);
    const unknown = await search({ query: 'a', filters: { surprise: 1 } }).catch((e) => e);
    t.ok('未知の絞り込みは INVALID と issues', unknown.code === 'INVALID' && Array.isArray(unknown.issues), JSON.stringify(unknown.issues));
    t.ok('失敗の後も接続は生きている', (await search({ query: 'gateway' })).total === gw.total);
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
