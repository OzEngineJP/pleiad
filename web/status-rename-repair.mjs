// 状態の見出しの改名・削除を、届かなかったホストへ後から揃える（純粋な関数。画面 U-4-3 が各ホストの答えを集めて渡し、返った行動を実行する）。
// 改名の時にオフラインだったホストは旧名のまま残る。各ホストが持つ改名の記録（statuses.renames。core/store.mjs の status-renames.json。90 日分）を
// 突き合わせて、旧名がまだあるホストだけを新しい名前に直す。直す・直さないの決めはここ、実行（statuses.rename を呼ぶ）は画面。
//
// 入力: ホストごとに { hostId, statuses, renames }（届いたホスト）か { hostId, unreached: { state } }（届かなかったホスト）。
//   statuses … 状態の名前の配列、か statuses.list の行（{ status, firstUsedAt? }）の配列。renames … [{ from, to, at, by }]（to が null は削除）
// 出力: { actions, skipped }
//   actions … [{ hostId, from, to }]（to が null は削除。statuses.rename には to: '' で渡す）。hostId → from の順
//   skipped … [{ hostId, state }]。届かなかった・更新が必要（update-required。改名の記録の口が無い版）のホストは直さない。理由はそのホストの状態
//
// 決まり:
//   - 旧名がまだあるホストだけを直す（もう無いホスト・新しい名前だけのホストには何もしない）
//   - 同じ旧名への記録が複数あれば、新しい方（at が後）が勝つ。A→B の後に B→C があれば A も C まで進める（途中の名前は at が増える間だけ。輪になる記録は止める）
//   - 削除（to が null）も直す。削除の後に同じ名前が作り直されたホスト（firstUsedAt が記録の at より後）は、新しく作った名前なので直さない
//   - AI の操作の記録（by が human でない）は使わない（そもそも残さないが、来ても無視する）

const MAX_CHAIN = 20;

const timeOf = (v) => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

function cleanRecords(hosts) {
  const seen = new Set();
  const out = [];
  for (const host of hosts) {
    for (const r of host.renames ?? []) {
      const at = timeOf(r?.at);
      if (typeof r?.from !== 'string' || !r.from || at === null || (r.by && r.by !== 'human')) continue;
      const to = typeof r.to === 'string' && r.to ? r.to : null;
      const key = `${r.from}\0${to}\0${at}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ from: r.from, to, at });
    }
  }
  return out;
}

/**
 * 旧名から、記録をたどって行き着く先 { to（null は削除）, at（旧名を最初に離れた記録の時刻） }。たどれる記録が無ければ undefined（直さない）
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
  return { to, at: first.at };
}

export function planStatusRepair(hosts) {
  const list = (Array.isArray(hosts) ? hosts : []).filter((h) => typeof h?.hostId === 'string' && h.hostId);
  const skipped = [];
  const usable = [];
  for (const host of list) {
    if (host.unreached) skipped.push({ hostId: host.hostId, state: String(host.unreached.state ?? 'error') });
    else usable.push(host);
  }
  const records = cleanRecords(usable);
  const actions = [];
  for (const host of usable) {
    for (const row of host.statuses ?? []) {
      const name = typeof row === 'string' ? row : row?.status;
      if (typeof name !== 'string' || !name) continue;
      const found = resolve(name, records);
      if (!found || found.to === name) continue;
      // 記録より後に作り直された同じ名前は直さない
      const created = timeOf(typeof row === 'object' ? row.firstUsedAt : null);
      if (created !== null && created > found.at) continue;
      actions.push({ hostId: host.hostId, from: name, to: found.to });
    }
  }
  actions.sort((a, b) => (a.hostId < b.hostId ? -1 : a.hostId > b.hostId ? 1 : a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  skipped.sort((a, b) => (a.hostId < b.hostId ? -1 : 1));
  return { actions, skipped };
}
