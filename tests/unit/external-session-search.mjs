// 検索の「作成元」の絞り込みと、結果の行に付く作成元の印（core/session-search.mjs の filters.origin）。見本の会話は作り物。
// 外で作った会話（人が打たずに走った会話も含む）だけ・Pleiad の会話だけに絞れること。絞らなければどちらも出ること。
import { createSessionSearch, normalizeInput } from '../../core/session-search.mjs';

export const name = 'external-session-search';
export const title = '検索の作成元: 外で作った会話だけ・Pleiad の会話だけに絞る・結果の行に作成元が付く';

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const DAY = 86_400_000;

export default async function (t) {
  const rows = [
    { id: 'own', title: 'Pleiad の会話 デプロイ', backend: 'claude', cwd: 'D:\\dev\\app', lastModified: NOW - DAY },
    { id: 'term', title: 'ターミナルの会話 デプロイ', backend: 'claude', cwd: 'D:\\dev\\app', lastModified: NOW - 2 * DAY, origin: { by: 'external', place: 'terminal' } },
    { id: 'auto', title: '自動で走った会話 デプロイ', backend: 'codex', cwd: 'D:\\dev\\app', lastModified: NOW - 3 * DAY, origin: { by: 'automated', place: 'terminal' } },
    { id: 'agy', title: '閲覧用の会話 デプロイ', backend: 'antigravity', cwd: 'D:\\dev\\app', lastModified: NOW - 4 * DAY, origin: { by: 'external', place: 'terminal' } },
  ].map(row => ({ status: null, delegation: null, ...row }));
  const search = createSessionSearch({
    listSessions: async () => rows.map(row => ({ ...row })),
    readStored: async () => [],
    readFull: async () => [],
    now: () => NOW,
  });
  await search.search({ query: '' });
  await search.idle();
  const ask = async (filters) => (await search.search({ query: 'デプロイ', filters })).sessions;
  const ids = list => list.map(item => item.sessionId).sort().join();

  t.ok('絞らなければ、Pleiad の会話も外の会話も出る', ids(await ask({})) === 'agy,auto,own,term', ids(await ask({})));
  t.ok('origin: external は外で作った会話（自動で走った会話も含む）', ids(await ask({ origin: 'external' })) === 'agy,auto,term', ids(await ask({ origin: 'external' })));
  t.ok('origin: pleiad は Pleiad の会話だけ', ids(await ask({ origin: 'pleiad' })) === 'own');
  t.ok('エージェントの絞り込みと重ねられる', ids(await ask({ origin: 'external', backends: ['antigravity'] })) === 'agy');
  const found = await ask({});
  t.ok('結果の行に作成元が付く（Pleiad の会話には付かない）', found.find(item => item.sessionId === 'term')?.origin?.place === 'terminal'
    && found.find(item => item.sessionId === 'auto')?.origin?.by === 'automated' && !('origin' in found.find(item => item.sessionId === 'own')));
  t.ok('作成元の指定が正しくなければ断る', (() => { try { normalizeInput({ query: 'x', filters: { origin: 'cloud' } }); return false; } catch (error) { return error instanceof TypeError; } })());
  t.ok('指定しなければ絞らない（null）', normalizeInput({ query: 'x' }).filters.origin === null);
}
