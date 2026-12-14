// 複数のホストの Channels・bot・状態の見出しを、1 つの並びにまとめる純粋な関数（画面 U-4-3 が各ホストの答えを集めて渡す）。
// 外の部品（ネットワーク・DOM・保存）を持たない。会話の検索のまとめ（web/session-search-merge.mjs）とは別物で、お互いを読み込まない。
//
// 入力: ホストごとに { hostId, channels, bots, statuses }（届いたホスト）か { hostId, unreached: { state, reason? } }（届かなかったホスト）。
//   channels … channels.list の行（{ id, name, ... }）、bots … bots.list の行（{ id, createdAt, color, plain, ... }）、
//   statuses … statuses.list の行（{ status, count, icon, ... }）
// 出力: { channels, bots, statusHeadings, unreached }
//   channels … 名前（数字は数として・大小とアクセントを区別しない）→ hostId の順。行は { ...元の行, hostId }。同じ名前でも (hostId, id) が違えば別の行
//   bots … 作った順（createdAt）→ hostId → botId。行は { ...元の行, hostId, color, hostColor }。
//          色は (hostId, botId) の順に 1〜8 を割り当て直す（ホストごとに 1 から始まる色が重なって別人が同じ色にならない）。元の色は hostColor。
//          組み込みの bot（plain）は色を割り当て直さない（色を持たない）
//   statusHeadings … 同じ名前の見出しを 1 つにして、持っているホストの一覧（hosts。hostId 順）と件数の合計（count）。アイコンは hostId が先のホストのもの。
//          並びは既出順（いちばん早い firstUsedAt。無いものは後ろ）、同じなら名前
//   unreached … 届かなかったホストの { hostId, state, reason? }。行には混ぜない
// 同じ (hostId, id) が 2 回来たら先のものだけ残す（ホストが同じ答えを 2 回返しても行が増えない）。hostId が無いホストは捨てる
//
// ホストの状態（HOST_STATES）: 接続中・オフライン・クラウド停止中・承認待ち・サインインが必要・権限なし・更新が必要・エラー。
// 画面が決める。この関数は届かなかった理由を並べるだけ（state が一覧に無ければ error にする）

import { placeKey } from './host-ref.mjs';

export const HOST_STATES = Object.freeze([
  'connecting', 'offline', 'cloud-stopped', 'approval-required', 'sign-in-required', 'no-access', 'update-required', 'error',
]);

/** 色は 1〜8（web/channels/bot-icon.mjs の BOT_COLOR_COUNT と同じ） */
export const COLOR_COUNT = 8;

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
  const channels = [];
  const bots = [];
  const headings = new Map();
  const unreached = [];
  const seenChannels = new Set();
  const seenBots = new Set();
  const seenHosts = new Set();

  // 入ってきた順に左右されないよう hostId 順で読む（アイコンの「最初に見つけたもの」・同じ hostId の重複の「先のもの」が決まる）
  const ordered = (Array.isArray(hosts) ? [...hosts] : []).sort((a, b) => byText(text(a?.hostId), text(b?.hostId)));
  for (const host of ordered) {
    const hostId = text(host?.hostId);
    if (!hostId || seenHosts.has(hostId)) continue;
    seenHosts.add(hostId);
    if (host.unreached) {
      unreached.push({ hostId, state: stateOf(host.unreached.state), ...(host.unreached.reason ? { reason: String(host.unreached.reason) } : {}) });
      if (!host.partial) continue;
    }
    for (const channel of host.channels ?? []) {
      const key = placeKey(hostId, channel?.id);
      if (!channel?.id || seenChannels.has(key)) continue;
      seenChannels.add(key);
      channels.push({ ...channel, hostId });
    }
    for (const bot of host.bots ?? []) {
      const key = placeKey(hostId, bot?.id);
      if (!bot?.id || seenBots.has(key)) continue;
      seenBots.add(key);
      bots.push({ ...bot, hostId });
    }
    for (const row of host.statuses ?? []) {
      const name = text(row?.status);
      if (!name) continue;
      // statuses.list は補完候補なので、過去にだけ使われた状態も入る。見出しにするのは、
      // 今そのホストに会話があるもの・人が作った器（kept）だけ。旧版は currentCount を返さないので count で推す
      const alive = row.kept === true || (Number.isFinite(row.currentCount) ? row.currentCount > 0 : Number.isFinite(row.count) && row.count > 0);
      if (!alive) continue;
      const heading = headings.get(name) ?? { name, hosts: [], count: 0, hostCounts: {}, icon: null, firstUsedAt: null };
      if (!heading.hosts.includes(hostId)) heading.hosts.push(hostId);
      heading.count += Number.isFinite(row.count) ? row.count : 0;
      if (Number.isFinite(row.currentCount)) heading.hostCounts[hostId] = row.currentCount;
      heading.icon ??= text(row.icon) || null;
      const first = text(row.firstUsedAt);
      if (first && (!heading.firstUsedAt || first < heading.firstUsedAt)) heading.firstUsedAt = first;
      headings.set(name, heading);
    }
  }

  channels.sort((a, b) => collator.compare(text(a.name), text(b.name)) || byText(a.hostId, b.hostId) || byText(a.id, b.id));

  // 色: (hostId, botId) の順に 1〜8 を順に割り当てる。並びの順（作った順）とは独立（並びが変わっても色は変わらない）
  const colored = bots.filter((b) => !b.plain).sort((a, b) => byText(a.hostId, b.hostId) || byText(a.id, b.id));
  const colorOf = new Map(colored.map((b, i) => [placeKey(b.hostId, b.id), (i % COLOR_COUNT) + 1]));
  const botRows = bots.map((b) => (b.plain ? b : { ...b, hostColor: b.color ?? null, color: colorOf.get(placeKey(b.hostId, b.id)) }));
  botRows.sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt) || byText(a.hostId, b.hostId) || byText(a.id, b.id));

  // 見出しは既出順（いちばん早い firstUsedAt）。時刻が無いものは後ろ・同じなら名前
  const statusHeadings = [...headings.values()].sort((a, b) => (a.firstUsedAt ?? '￿').localeCompare(b.firstUsedAt ?? '￿') || collator.compare(a.name, b.name))
    .map((h) => ({ ...h, hosts: [...h.hosts].sort(byText) }));
  unreached.sort((a, b) => byText(a.hostId, b.hostId));
  return { channels, bots: botRows, statusHeadings, unreached };
}
