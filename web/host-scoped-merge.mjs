// 複数のホストの Channels・bot を、1 つの並びにまとめる純粋な関数（画面 U-4-3 が各ホストの答えを集めて渡す）。
// 外の部品（ネットワーク・DOM・保存）を持たない。会話の検索のまとめ（web/session-search-merge.mjs）とは別物で、お互いを読み込まない。
//
// 入力: ホストごとに { hostId, channels, bots }（届いたホスト）か { hostId, unreached: { state, reason? } }（届かなかったホスト）。
//   channels … channels.list の行（{ id, name, ... }）、bots … bots.list の行（{ id, createdAt, color, plain, ... }）
//   away: true を付けたホスト（今は届かず、前に読めた一覧を使う）は、名前などだけを使う。未読の数は行から数える（web/channels/side-model.mjs の withRowCounts）
// 出力: { channels, bots, unreached }
//   チャンネルと bot はホストに属さないので、同じ id の物は何台が持っていても 1 行。行は { ...元の行, hostId, hosts }。
//     hosts は持っているホスト全部、hostId は元の行のホスト（手元 → 届いているホスト → away の順に先の物）
//   channels … 名前（数字は数として・大小とアクセントを区別しない）→ hostId の順。未読の数は全部のホストの合計。同じ名前でも id が違えば別の行
//   bots … 作った順（createdAt）→ hostId → botId。元の行のほかのホストでの状態は elsewhere に並べる（web/channels/side-model.mjs の botState）。
//          色（color）は bots.list に保存した値をそのまま残す（割り当て直さない。bot のページ・投稿・@ の塊と同じ色になる）
//   unreached … 届かなかったホストの { hostId, state, reason? }。行には混ぜない
// 同じ (hostId, id) が 2 回来たら先のものだけ残す（ホストが同じ答えを 2 回返しても行が増えない）。hostId が無いホストは捨てる
//
// ホストの状態（HOST_STATES）: 接続中・オフライン・クラウド停止中・承認待ち・サインインが必要・権限なし・更新が必要・エラー。
// 画面が決める。この関数は届かなかった理由を並べるだけ（state が一覧に無ければ error にする）

import { HOST_STATES } from './host-connection.mjs';
import { isOwnHost } from './host-ref.mjs';
export { HOST_STATES };

const COUNTS = ['unread', 'directUnread', 'unreadThreads', 'mentions'];
const text = (v) => (typeof v === 'string' ? v : '');
const stateOf = (state) => (HOST_STATES.includes(state) ? state : 'error');

function timeOf(v) {
  if (Number.isFinite(v)) return v;
  const parsed = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * @param {Array<object>} hosts
 * @param {{ locale?: string }} [options] locale は名前の並べ方（既定は実行環境）
 */
export function mergeHostScoped(hosts, { locale } = {}) {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const channels = new Map();
  const bots = new Map();
  const unreached = [];
  const seenHosts = new Set();

  // 入ってきた順に左右されないように並べてから読む（元の行と、同じ hostId の重複の「先のもの」が決まる）
  const rank = (host) => (isOwnHost(host?.hostId) ? 0 : host?.away ? 2 : 1);
  const ordered = (Array.isArray(hosts) ? [...hosts] : []).sort((a, b) => rank(a) - rank(b) || byText(text(a?.hostId), text(b?.hostId)));
  for (const host of ordered) {
    const hostId = text(host?.hostId);
    if (!hostId || seenHosts.has(hostId)) continue;
    seenHosts.add(hostId);
    if (host.unreached) {
      unreached.push({ hostId, state: stateOf(host.unreached.state), ...(host.unreached.reason ? { reason: String(host.unreached.reason) } : {}) });
      if (!host.partial) continue;
    }
    for (const channel of host.channels ?? []) {
      if (!channel?.id) continue;
      const known = channels.get(channel.id);
      if (known?.hosts.includes(hostId)) continue;
      const row = known ?? { ...channel, hostId, hosts: [] };
      row.hosts.push(hostId);
      for (const field of COUNTS) {
        const count = host.away ? 0 : channel[field];
        if (count !== undefined) row[field] = (known?.[field] ?? 0) + count;
      }
      if (channel.lastPostAt > (row.lastPostAt ?? 0)) row.lastPostAt = channel.lastPostAt;
      channels.set(channel.id, row);
    }
    for (const bot of host.bots ?? []) {
      if (!bot?.id) continue;
      const known = bots.get(bot.id);
      if (known?.hosts.includes(hostId)) continue;
      if (!known) { bots.set(bot.id, { ...bot, hostId, hosts: [hostId] }); continue; }
      known.hosts.push(hostId);
      if (!host.away) known.elsewhere = [...known.elsewhere ?? [], bot.rowState ?? bot.state ?? 'idle'];
    }
  }

  const channelRows = [...channels.values()].sort((a, b) => collator.compare(text(a.name), text(b.name)) || byText(a.hostId, b.hostId) || byText(a.id, b.id));

  // bot は作った順。色は bots.list に保存した値をそのまま残す（bot のページ・投稿・@ の塊と同じ色になる）
  const botRows = [...bots.values()].sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt) || byText(a.hostId, b.hostId) || byText(a.id, b.id));

  unreached.sort((a, b) => byText(a.hostId, b.hostId));
  return { channels: channelRows, bots: botRows, unreached };
}
