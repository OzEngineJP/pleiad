import { isOwnHost } from './host-ref.mjs';
// 状態の見出しの改名・削除を、届かなかったホストへ後から揃える（純粋な関数。画面 U-4-3 が各ホストの答えを集めて渡し、返った行動を実行する）。
// 改名の時にオフラインだったホストは旧名のまま残る。各ホストが持つ改名の記録（statuses.renames。core/store.mjs の status-renames.json。90 日分）を
// 突き合わせて、旧名が「今ある」ホストだけを新しい名前に直す。直す・直さないの決めはここ、実行（statuses.rename を repair: true で呼ぶ）は画面。
//
// 入力: ホストごとに { hostId, statuses, renames }（届いたホスト）か { hostId, unreached: { state } }（届かなかったホスト）。
//   statuses … 状態の名前の配列、か statuses.list の行（{ status, currentCount?, kept?, activeAt?, lastUsedAt?, statusChangedAt?, createdAt? }）の配列。
//   renames  … [{ from, to, at, by }]（to が null は削除）
//   options.targets … 修復してよい hostId の集合（届かない→届くに変わったホストだけ。省くと自分のホスト以外の全ホスト）
// 出力: { actions, skipped }
//   actions … [{ hostId, from, to }]（to が null は削除。statuses.rename には to: '' と repair: true で渡す）。hostId → from の順
//   skipped … [{ hostId, state }]。届かなかった・更新が必要（update-required）のホストは直さない。理由はそのホストの状態
//
// 決まり:
//   - この PC のホスト（自分のホスト）と、その改名の記録を既に持つホスト自身には送らない
//   - 「今ある名前」だけを対象にする（currentCount > 0 または kept === true。履歴の回数 count だけでは対象にしない）
//   - 同じ旧名への記録が複数あれば、新しい方（at が後）が勝つ。A→B の後に B→C があれば A も C まで進める（輪になる記録は止める）
//   - 削除（to が null）も直す。記録の後に付け直した・作り直した名前（activeAt / statusChangedAt / createdAt / lastUsedAt が記録の at より後）は直さない（firstUsedAt は見ない）
//   - AI の操作の記録（by が human でない）は使わない

const MAX_CHAIN = 20;
const RECORD_MATCH_SKEW_MS = 60_000;

const timeOf = (v) => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

const workspaceOf = (value, fallback = null) => typeof value === 'string' && value ? value : fallback;

function cleanHostRenames(renames, hostWorkspaceId = null) {
  const out = [];
  for (const r of renames ?? []) {
    const at = timeOf(r?.at);
    if (typeof r?.from !== 'string' || !r.from || at === null || (r.by && r.by !== 'human')) continue;
    const to = typeof r.to === 'string' && r.to ? r.to : null;
    out.push({ from: r.from, to, at, workspaceId: workspaceOf(r.workspaceId, hostWorkspaceId) });
  }
  return out;
}

function cleanRecords(hosts, workspaceId) {
  const seen = new Set();
  const out = [];
  for (const host of hosts) {
    for (const r of cleanHostRenames(host.renames, storedWorkspace(host.workspaceId))) {
      if (r.workspaceId !== workspaceId) continue;
      const key = `${r.workspaceId}\0${r.from}\0${r.to}\0${r.at}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

/**
 * 旧名から、記録をたどって行き着く先 { to（null は削除）, firstTo, at（旧名を最初に離れた記録の時刻） }。たどれる記録が無ければ undefined（直さない）
 * 旧名を離れる記録が複数なら、新しい方が勝つ
 */
function resolve(from, records) {
  const first = records.filter((r) => r.from === from).sort((a, b) => b.at - a.at)[0];
  if (!first) return undefined;
  let to = first.to;
  let after = first.at;
  const visited = new Set([from]);
  for (let step = 0; step < MAX_CHAIN && to !== null && !visited.has(to); step++) {
    visited.add(to);
    // 行き先の名前を、さらに後で離れた記録（A→B の後の B→C）。複数なら新しい方
    const next = records.filter((r) => r.from === to && r.at > after).sort((a, b) => b.at - a.at)[0];
    if (!next) break;
    to = next.to;
    after = next.at;
  }
  return { to, firstTo: first.to, at: first.at };
}

/** statuses.list の行が「今このホストにある名前」か（履歴にだけ残る旧名は false） */
function isPresent(row) {
  if (typeof row === 'string') return Boolean(row);
  if (!row || typeof row !== 'object' || typeof row.status !== 'string' || !row.status) return false;
  if (Number.isFinite(row.currentCount)) return row.currentCount > 0 || row.kept === true;
  if (typeof row.kept === 'boolean') return row.kept;
  return true;
}

/** 記録の後に付け直した・作り直したかを比べる時刻（firstUsedAt は初めて使った時刻なので使わない） */
function latestActiveTime(row) {
  if (!row || typeof row !== 'object') return null;
  const times = [row.activeAt, row.statusChangedAt, row.createdAt, row.lastUsedAt]
    .map(timeOf)
    .filter((v) => v !== null);
  return times.length ? Math.max(...times) : null;
}

/** そのホスト自身が、この改名・削除の記録を既に持っているか（fanout 時のわずかな時刻差も吸収する） */
function hostAlreadyRecorded(ownRenames, from, found) {
  return ownRenames.some((r) => r.from === from
    && (r.to === found.to || r.to === found.firstTo)
    && r.at >= found.at - RECORD_MATCH_SKEW_MS);
}

import { storedWorkspace } from './workspace-key.mjs';

export function planStatusRepair(hosts, { targets = null, workspaceId = null } = {}) {
  const wantedWorkspace = typeof workspaceId === 'string' && workspaceId ? workspaceId : null;
  const list = (Array.isArray(hosts) ? hosts : []).filter((h) => typeof h?.hostId === 'string' && h.hostId);
  const targetSet = targets ? new Set(targets) : null;
  const skipped = [];
  const usable = [];
  for (const host of list) {
    if (host.unreached) skipped.push({ hostId: host.hostId, state: String(host.unreached.state ?? 'error') });
    else usable.push(host);
  }
  const records = cleanRecords(usable, wantedWorkspace);
  const actions = [];
  for (const host of usable) {
    if (isOwnHost(host.hostId)) continue;
    if (targetSet && !targetSet.has(host.hostId)) continue;
    const own = cleanHostRenames(host.renames, storedWorkspace(host.workspaceId)).filter((r) => r.workspaceId === wantedWorkspace);
    for (const row of host.statuses ?? []) {
      if (!isPresent(row)) continue;
      const name = typeof row === 'string' ? row : row.status;
      const found = resolve(name, records);
      if (!found || found.to === name) continue;
      if (hostAlreadyRecorded(own, name, found)) continue;
      // 記録より後に付け直された・作り直された同じ名前は直さない
      const latest = latestActiveTime(row);
      if (latest !== null && latest > found.at) continue;
      actions.push({ hostId: host.hostId, from: name, to: found.to, workspaceId: wantedWorkspace });
    }
  }
  actions.sort((a, b) => (a.hostId < b.hostId ? -1 : a.hostId > b.hostId ? 1 : a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  skipped.sort((a, b) => (a.hostId < b.hostId ? -1 : 1));
  return { actions, skipped };
}
