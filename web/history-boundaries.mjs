/** Place compaction and rebuild summaries between the visible conversation messages. */
export function paintHistoryBoundaries({ thread, floor, compactions, rebuilds, handoff, append, compactionBoundary, rebuildBoundary, handoffBoundary }) {
  // 作り直しても、開いていた「要約を表示」は開いたままにする
  const open = new Set();
  for (const old of thread.querySelectorAll('.mw[data-compaction-id]')) {
    if (old.querySelector('details')?.open) open.add(old.dataset.compactionId);
    old.remove();
  }
  // 手前の発言をまだ描いていないとき（窓の手前を読んでいない・手前を足している最中）、描いた最初の発言より前の区切りは描かない
  // （最初の発言の上に出ると、手前の発言が無いのに区切りだけが見える）
  const messages = [...thread.querySelectorAll('.mw:not([data-compaction-id]):not([data-closed-question]):not([data-origin-head])')];
  const byId = new Map();
  for (const message of messages) {
    const uuid = message.querySelector('.m[data-uuid]')?.dataset.uuid;
    if (uuid) byId.set(uuid, message);
  }
  // 量の分からない自動圧縮が続けて起きた分は、最後の 1 つだけ出す（Devin が要求ごとに内部で圧縮する。2026-10-24）
  const tokenlessAuto = e => e?.phase === 'complete' && e.trigger !== 'manual' && !Number.isFinite(e.beforeTokens) && !Number.isFinite(e.afterTokens);
  // 圧縮の区切りは記録の並びのまま、記録からの組み立て直しの区切りは時刻で間に挿す
  // （圧縮の記録は一部に実測の時刻が無いものがあり、時刻で並べ替えると順序が逆転する。2026-11-05）
  const rebuildEntries = (rebuilds ?? []).slice().sort((a, b) => a.at - b.at);
  const boundaries = [];
  let ri = 0;
  for (const [index, entry] of compactions.entries()) {
    while (ri < rebuildEntries.length && Number.isFinite(rebuildEntries[ri].at) && Number.isFinite(entry.at) && rebuildEntries[ri].at <= entry.at)
      boundaries.push({ entry: rebuildEntries[ri++], rebuild: true });
    boundaries.push({ entry, next: compactions[index + 1], rebuild: false });
  }
  while (ri < rebuildEntries.length) boundaries.push({ entry: rebuildEntries[ri++], rebuild: true });
  for (const { entry, next, rebuild } of boundaries) {
    // 記録からの組み立て中（start）は、その区切りの位置に動く印だけを出す。圧縮の start は出さない
    if (!['complete', 'failed'].includes(entry.phase) && !(rebuild && entry.phase === 'start')) continue;
    if (!rebuild && tokenlessAuto(entry) && tokenlessAuto(next)) continue;
    const before = byId.get(entry.beforeMessageId);
    const previous = byId.get(entry.afterMessageId);
    // Item order locates boundaries even when every message in a turn has the same timestamp.
    if (floor && (entry.beforeMessageId || entry.afterMessageId)) {
      if ((!before && !previous) || (before === messages[0] && !previous)) continue;
    } else if (floor && Number.isFinite(floor.at) && !(entry.at > floor.at)) continue;
    const row = append(rebuild ? rebuildBoundary(entry) : compactionBoundary(entry, open.has(entry.id)), `${rebuild ? 'rebuild' : 'compaction'}:${entry.id}`);
    row.classList.add('compaction-boundary'); row.dataset.compactionId = entry.id;
    if (rebuild && open.has(entry.id)) { const details = row.querySelector('details'); if (details) details.open = true; }
    const after = before ?? (previous ? messages[messages.indexOf(previous) + 1] : messages.find(message => {
      const at = message.querySelector('.m[data-at]')?.dataset.at;
      return at && Date.parse(at) > entry.at;
    }));
    after?.before(row);
    // 区切りの後ろの AI の発言は、前の発言の続き（見出しを省いた形）にしない。要約の行が間に無くなったので
    if (after?.classList.contains('cont')) {
      after.classList.replace('cont', 'node');
      after.querySelector(':scope .m.ai.cont')?.classList.remove('cont');
    }
  }
  // 外で作った会話を Pleiad で続けた所（Pleiad から送った最初の発言の手前）。圧縮の区切りと違って面を持たない 1 行で、印は青い節だけ
  const first = handoff?.beforeMessageId ? byId.get(handoff.beforeMessageId) : null;
  if (first && handoffBoundary && !(floor && first === messages[0])) {
    const row = append(handoffBoundary(), 'handoff');
    row.classList.add('handoff'); row.dataset.compactionId = 'handoff';
    first.before(row);
  }
}
