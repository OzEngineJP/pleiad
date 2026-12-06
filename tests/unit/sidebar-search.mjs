// web/sidebar-search.mjs: 脇の検索が問い合わせるホストの一覧・全ホストへの問い合わせとまとめ・届かなかったホストの 1 行。DOM も通信も使わない。
import assert from 'node:assert/strict';
import { plusHostState, searchHostList, searchAcrossHosts, unreachedLine } from '../../web/sidebar-search.mjs';

export const name = 'sidebar-search';
export const title = '脇の検索: 手元が先頭・止まったクラウドと権限の無いホストへは問い合わせない・全ホストの結果を (hostId, sessionId) でまとめる・届かなかったホストは結果の件数の下に出す・委譲の子は子のホストの行';

const row = (sessionId, lastModified, extra = {}) => ({ sessionId, title: sessionId, lastModified, score: 1, ...extra });

export default async function (t) {
  // --- ホストの一覧 ---------------------------------------------------------------------
  t.ok('Plus のホストの状態: 更新が要る・オフライン・止まったクラウド・承認待ち・つながっている・まだ',
    plusHostState({ updateRequired: true }) === 'update-required'
    && plusHostState({ status: 'offline' }) === 'offline'
    && plusHostState({ kind: 'cloud', status: 'stopped' }) === 'cloud-stopped'
    && plusHostState({ status: 'approval-required' }) === 'approval-required'
    && plusHostState({ status: 'online' }) === 'ready'
    && plusHostState({ status: 'starting' }) === 'connecting');

  const hosts = searchHostList({
    local: { id: 'local', name: 'この PC', state: 'ready' },
    ownHostId: 'base',
    plusHosts: [
      { id: 'base', name: '土台' },
      { id: 'cloud', name: 'クラウド', kind: 'cloud', status: 'stopped' },
      { id: 'mac', name: 'Mac', status: 'online' },
      { id: 'locked', name: '他人の PC', status: 'no-access' },
    ],
    remoteHosts: { child: { name: '子', online: true }, gone: { name: '切れた子', online: false } },
    stateOf: (id) => (id === 'mac' ? 'connecting' : undefined),
  });
  t.ok('先頭は手元・土台と同じホストは重ねない', hosts[0].id === 'local' && !hosts.some((h) => h.id === 'base'));
  t.ok('問い合わせてよいのは ready と connecting だけ',
    JSON.stringify(hosts.map((h) => [h.id, h.askable])) === JSON.stringify([['local', true], ['cloud', false], ['mac', true], ['locked', false], ['child', true], ['gone', false]]),
    JSON.stringify(hosts.map((h) => [h.id, h.state, h.askable])));

  // --- 全ホストへの問い合わせとまとめ ---------------------------------------------------------
  const calls = [];
  const data = {
    local: [row('a', 300), row('same', 100)],
    mac: [row('b', 400), row('same', 200)],
    child: [row('kid', 250, { parentSessionId: 'a' })],
  };
  const search = async (hostId, input) => {
    calls.push({ hostId, input });
    return { total: data[hostId].length, sessions: data[hostId] };
  };
  const input = { query: 'x', filters: {}, sort: 'recent' };
  const result = await searchAcrossHosts({ hosts: hosts.filter((h) => h.id !== 'gone'), search, input, limit: 10 });
  t.ok('止まったクラウドと権限の無いホストへは問い合わせない', !calls.some((c) => c.hostId === 'cloud' || c.hostId === 'locked'), JSON.stringify(calls.map((c) => c.hostId)));
  t.ok('問い合わせた 3 ホストの行が新しい順に 1 本にまとまる',
    result.sessions.map((r) => `${r.hostId}:${r.sessionId}`).join(',') === 'mac:b,local:a,child:kid,mac:same,local:same',
    result.sessions.map((r) => `${r.hostId}:${r.sessionId}`).join(','));
  t.ok('同じ sessionId が 2 台にあっても 2 行とも残る（(hostId, sessionId) で別）', result.sessions.filter((r) => r.sessionId === 'same').length === 2);
  t.ok('委譲の子は、子のホストの行として出て、依頼元の会話の id を持つ', result.sessions.find((r) => r.sessionId === 'kid')?.hostId === 'child' && result.sessions.find((r) => r.sessionId === 'kid')?.parentSessionId === 'a');
  t.ok('届かなかったホストは理由の状態つきで返る', JSON.stringify(result.unreached.map((u) => [u.hostId, u.state])) === JSON.stringify([['cloud', 'cloud-stopped'], ['locked', 'no-access']]), JSON.stringify(result.unreached));
  t.ok('届かなかったホストがあるあいだ partial', result.partial === true);
  t.ok('ホスト名の対応を返す', result.hostNames.mac === 'Mac' && result.hostNames.local === 'この PC');

  // 1 ホストが失敗しても、ほかのホストの結果は出す
  const flaky = await searchAcrossHosts({
    hosts: hosts.filter((h) => ['local', 'mac'].includes(h.id)),
    search: async (hostId) => { if (hostId === 'mac') throw Object.assign(new Error('boom'), { hostId, state: 'offline' }); return { total: 1, sessions: data.local }; },
    input, limit: 10,
  });
  t.ok('失敗したホストは届かなかった側へ・残りは出す', flaky.sessions.length === 2 && flaky.unreached[0]?.hostId === 'mac' && flaky.unreached[0]?.state === 'offline', JSON.stringify(flaky));

  // --- 届かなかったホストの 1 行 -----------------------------------------------------------------
  t.ok('届かなかったホストが無ければ空', unreachedLine([], {}, String, (s) => s) === '');
  t.ok('名前（状態）を「、」でつなぐ', unreachedLine(flaky.unreached.concat([{ hostId: 'cloud', state: 'cloud-stopped' }]), { mac: 'Mac', cloud: 'クラウド' }, (s) => `<${s}>`, (s) => `届かない: ${s}`) === '届かない: Mac（<offline>）、クラウド（<cloud-stopped>）');
  assert.ok(true);
}
