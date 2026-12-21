// 脇の検索（チャットと bot の同じ検索欄）がホストをまたいで探すための、DOM に触らない部分。
// 1 ホストへの問い合わせとまとめは web/session-search-merge.mjs、ここは「どのホストへ問い合わせるか」と「結果を行の形にするか」だけを持つ。
import { newHostPage, unreachedPage, fillHostPages, mergeSearchPage } from './session-search-merge.mjs';

export const SIDEBAR_SEARCH_LIMIT = 50;
/** 問い合わせを張ってよい口の状態。止まったクラウド・未承認・権限無しなどは張らず、最初から「届かなかった」側に回す（contract-multi-host.md） */
const ASKABLE = new Set(['ready', 'connecting']);

/** Plus のホストの一覧の 1 件 → 口の状態の 8 分類（または ready / connecting） */
export function plusHostState(host, remote = null) {
  if (host.updateRequired) return 'update-required';
  // 起動時の Plus 一覧が古くても、同じ PC への委譲の接続が復旧したら一覧を問い合わせられる。
  if (host.kind === 'pc' && host.status === 'offline' && remote?.online === true) return 'ready';
  if (host.status === 'offline') return 'offline';
  if (host.kind === 'cloud' && host.status !== 'ready' && host.status !== 'online') return 'cloud-stopped';
  if (['approval-required', 'sign-in-required', 'no-access'].includes(host.status)) return host.status;
  return host.status === 'ready' || host.status === 'online' ? 'ready' : 'connecting';
}

/**
 * 検索が問い合わせるホストの一覧。先頭は手元（自分のホスト）。
 * @param {object} o
 * @param {{ id: string, name?: string, state: string }} o.local 手元
 * @param {string} [o.ownHostId] Plus の土台のホストの ID（手元と同じものなので重ねない）
 * @param {readonly object[]} [o.plusHosts] Plus のホストの一覧（ブラウザーだけ）
 * @param {Record<string, { name?: string, online?: boolean }>} [o.remoteHosts] 委譲でつないでいるホスト
 * @param {(hostId: string) => string | undefined} [o.stateOf] すでに張ってある口の状態
 */
export function searchHostList({ local, ownHostId = '', plusHosts = [], remoteHosts = {}, stateOf = () => undefined }) {
  const out = [];
  const seen = new Set();
  const add = (id, name, state, extra = {}) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ id, name: name || id, state, askable: ASKABLE.has(state), ...extra });
  };
  add(local.id, local.name, local.state);
  for (const host of plusHosts ?? []) {
    if (!host?.id || host.id === ownHostId) continue;
    add(host.id, host.name, stateOf(host.id) ?? plusHostState(host, remoteHosts?.[host.id]), Array.isArray(host.workspaces) ? { workspaces: host.workspaces } : {});
  }
  for (const [id, host] of Object.entries(remoteHosts ?? {})) {
    if (id === ownHostId) continue;
    // 止まった WSL のディストロは、止まったクラウドと同じに問い合わせない（起こさない）
    add(id, host?.name, stateOf(id) ?? (host?.online === false ? (host?.wsl === true ? 'cloud-stopped' : 'offline') : 'ready'));
  }
  return out;
}

/**
 * 条件に合う会話を、問い合わせてよい全部のホストから探してまとめる。
 * @param {object} o
 * @param {readonly { id: string, name: string, state: string, askable: boolean }[]} o.hosts
 * @param {(hostId: string, input: object) => Promise<object>} o.search 1 ホストの sessions.search
 * @param {object} o.input sessions.search の引数（cursor・limit はここで足す）
 */
export async function searchAcrossHosts({ hosts, search, input, limit = SIDEBAR_SEARCH_LIMIT, timeoutMs }) {
  const pages = hosts.map((host) => host.askable ? newHostPage(host.id) : unreachedPage(host.id, { state: host.state }));
  const request = (hostId, { cursor, limit: n }) => search(hostId, { ...input, ...(cursor ? { cursor } : {}), limit: n });
  const filled = await fillHostPages(pages, request, { limit, timeoutMs });
  const view = mergeSearchPage(filled, { sort: input.sort, limit });
  return {
    sessions: view.rows,
    total: view.total,
    partial: view.partial,
    unreached: view.unreached,
    hostNames: Object.fromEntries(hosts.map((host) => [host.id, host.name])),
  };
}
