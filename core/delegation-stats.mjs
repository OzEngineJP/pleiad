// 委譲ごとの「選んだもの」と「結果」を 1 件に結び、レベル・実行先・仕事の種類ごとに集計する（Issue #583）。
// 新しい保存は持たない。選んだもの = タスクの記録（routing・backend・model・effort）、結果 = 状態・時刻・追加の指示の数、
// 使用量 = 使用量の記録（core/usage.mjs）を子の会話 id で結んだもの。ここは入れ物を受け取るだけの純粋な関数
// （読み出しは core/server.mjs の opsDelegation）。依頼の本文・結果は扱わない。

export const GROUPS = ['level', 'backend', 'kind', 'model', 'effort', 'difficulty', 'mode', 'judge'];
export const OUTCOMES = ['completed', 'failed', 'cancelled', 'active', 'other'];
const USAGE_KEYS = ['inputTokens', 'outputTokens', 'cachedTokens', 'costUsd'];

const outcomeOf = status => status === 'completed' || status === 'failed' ? status
  : status === 'cancelled' || status === 'cancelling' ? 'cancelled'
  : status === 'queued' || status === 'running' ? 'active' : 'other';

const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;

/** 判定役の使い方。model = 外部の判定モデルが難しさを決めた、parent = 親が難しさを渡した、none = 使わなかった（同じレベル・失敗・未設定など） */
export function judgeKind(routing) {
  const judge = routing?.judge;
  if (judge === 'parent') return 'parent';
  return typeof judge === 'string' && judge && judge !== 'none' ? 'model' : 'none';
}

/** 使用量の行を子の会話ごとに足す。値が無い（測れていない）項目は null のまま、測れた行の数を measured に残す */
function usageBySession(rows) {
  const by = new Map();
  for (const row of rows ?? []) {
    if (typeof row?.sessionId !== 'string') continue;
    const sum = by.get(row.sessionId) ?? { turns: 0, ...Object.fromEntries(USAGE_KEYS.map(k => [k, { value: null, measured: 0 }])) };
    sum.turns++;
    for (const key of USAGE_KEYS) { const v = num(row[key]); if (v != null) { sum[key].value = (sum[key].value ?? 0) + v; sum[key].measured++; } }
    by.set(row.sessionId, sum);
  }
  return by;
}

/**
 * 委譲 1 件ごとの記録。attempts は agentTasks.attempts() の行、usageRows は使用量の記録（sessionId 付き）。
 * 再依頼: 人が別の候補でやり直した（routing.retry.of）か、同じ会話から同じ依頼の本文を後で出し直した行は reissue、
 * 出し直された元の行は reissued。ホストに任せた子の使用量はこの PC に無いので usage は null（測れていない）
 */
export function joinRecords(attempts, usageRows) {
  const usage = usageBySession(usageRows);
  const sorted = [...attempts].sort((a, b) => a.createdAt - b.createdAt);
  const firstOf = new Map(), reissued = new Set();
  const byTask = new Map();
  for (const a of sorted) {
    if (a.routing?.retry?.of) reissued.add(a.routing.retry.of);
    const key = a.parentSessionId && a.taskKey ? `${a.parentSessionId} ${a.taskKey}` : null;
    if (!key) continue;
    if (byTask.has(key)) { reissued.add(byTask.get(key)); firstOf.set(a.taskId, byTask.get(key)); }
    byTask.set(key, a.taskId);
  }
  return sorted.map(a => {
    const routing = a.routing ?? {};
    const outcome = outcomeOf(a.status);
    const level = routing.tier ?? routing.baseTier ?? null;
    const sums = !a.host && a.sessionId ? usage.get(a.sessionId) ?? null : null;
    return {
      taskId: a.taskId, createdAt: a.createdAt, endedAt: outcome === 'active' ? null : a.endedAt ?? null,
      durationMs: outcome !== 'active' && a.endedAt != null && a.createdAt != null ? Math.max(0, a.endedAt - a.createdAt) : null,
      status: a.status, outcome,
      kind: routing.kind ?? null, difficulty: routing.difficulty ?? null, level, levelName: routing.tierName ?? null, mode: routing.mode ?? null,
      judge: judgeKind(routing), judgeFallback: routing.fallback ?? null,
      backend: a.backend ?? routing.target?.backend ?? null, model: a.model ?? routing.target?.model ?? null, effort: a.effort ?? null,
      host: a.host,
      followUps: a.followUps ?? 0,
      reissue: Boolean(routing.retry?.of) || firstOf.has(a.taskId), reissued: reissued.has(a.taskId),
      // 使用量の記録が 1 行も無い（ホストの子・まだ 1 ターンも走っていない・古い記録）ときは null
      usage: sums ? { turns: sums.turns, ...Object.fromEntries(USAGE_KEYS.map(k => [k, sums[k].value])), measured: Object.fromEntries(USAGE_KEYS.map(k => [k, sums[k].measured])) } : null,
    };
  });
}

const groupValue = (record, by) => record[by] ?? null;

const median = values => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b), mid = s.length >> 1;
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};

function summarize(records) {
  const outcomes = Object.fromEntries(OUTCOMES.map(o => [o, 0]));
  for (const r of records) outcomes[r.outcome]++;
  const settled = outcomes.completed + outcomes.failed + outcomes.cancelled;
  const durations = records.map(r => r.durationMs).filter(v => v != null);
  const used = records.filter(r => r.usage);
  const usage = { delegations: used.length, turns: used.reduce((s, r) => s + r.usage.turns, 0) };
  for (const key of USAGE_KEYS) {
    const known = used.filter(r => r.usage[key] != null);
    usage[key] = { total: known.length ? known.reduce((s, r) => s + r.usage[key], 0) : null, delegations: known.length,
      perDelegation: known.length ? known.reduce((s, r) => s + r.usage[key], 0) / known.length : null };
  }
  return {
    count: records.length, outcomes,
    // 完了の割合は、終わったもの（完了・失敗・止めた）に対する割合。動いているものは分母に入れない
    completionRate: settled ? outcomes.completed / settled : null,
    durationMs: { count: durations.length, mean: durations.length ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length) : null, median: median(durations) },
    followUps: { total: records.reduce((s, r) => s + r.followUps, 0), delegations: records.filter(r => r.followUps > 0).length },
    reissued: records.filter(r => r.reissued).length, reissues: records.filter(r => r.reissue).length,
    judgeUsed: records.filter(r => r.judge === 'model').length, parentDifficulty: records.filter(r => r.judge === 'parent').length,
    usage,
  };
}

/** groupBy（GROUPS の名前の並び。空なら全体の 1 行）ごとの集計。多い順（同数なら名前順） */
export function aggregate(records, groupBy = []) {
  const groups = new Map();
  for (const r of records) {
    const key = Object.fromEntries(groupBy.map(by => [by, groupValue(r, by)]));
    const id = JSON.stringify(key);
    if (!groups.has(id)) groups.set(id, { key, records: [] });
    groups.get(id).records.push(r);
  }
  return [...groups.values()].map(g => ({ key: g.key, ...(g.key.level != null && g.records.find(r => r.levelName) ? { levelName: g.records.find(r => r.levelName).levelName } : {}), ...summarize(g.records) }))
    .sort((a, b) => b.count - a.count || JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
}

export function summarizeRecords(records, { groupBy = [], includeRecords = false, limit = 200 } = {}) {
  return { total: summarize(records), groups: aggregate(records, groupBy),
    ...(includeRecords ? { records: records.slice(-limit).reverse(), recordsOmitted: Math.max(0, records.length - limit) } : {}) };
}
