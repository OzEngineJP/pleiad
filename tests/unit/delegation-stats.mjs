import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { aggregate, joinRecords, judgeKind, summarizeRecords } from '../../core/delegation-stats.mjs';
import { registry } from '../../core/ops/index.mjs';
import { narrowDelegation } from '../../core/ops/workspace-scope.mjs';

export const name = 'delegation-stats';
export const title = '委譲の選択と結果を 1 件に結ぶ・レベル / 実行先 / 種類ごとに集計する（delegation.stats）・終わった時刻を残す';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, label) { for (let i = 0; i < 400; i++) { if (await fn()) return; await sleep(5); } throw new Error(label); }

const auto = (tier, over = {}) => ({ mode: 'auto', kind: 'implement', judge: 'google/judge', difficulty: 'mid', tier, tierName: `L-${tier}`, baseTier: tier, fallback: null, target: { backend: 'claude', model: 'm' }, ...over });
const attempt = (taskId, createdAt, over = {}) => ({ taskId, parentSessionId: 'P', sessionId: `S-${taskId}`, status: 'completed', host: false, backend: 'claude', model: 'm', effort: 'high',
  routing: auto('t2'), createdAt, endedAt: createdAt + 1000, followUps: 0, taskKey: taskId, ...over });
const turn = (sessionId, over = {}) => ({ sessionId, inputTokens: 100, outputTokens: 10, cachedTokens: 50, costUsd: 0.5, ...over });
const human = { by: 'human', via: 'ui', local: true };

export default async function (t) {
  // ── 終わった時刻（endedAt）: 動いている間は無く、止まった時刻が付き、追加の指示で動き出したら外れる ──
  {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-stats-'));
    const map = new Map();
    const finishers = new Map();
    const manager = await createAgentTasks({ dataDir: dir, taskStorage: { map, loadRows: () => [...map], save: async list => { for (const [id, json] of list) map.set(id, json); } },
      log: () => {}, silenceMinutes: 0, commandMinutes: 0, backgroundMinutes: 0, canStart: () => true, waiting: () => false,
      prepare: async (_owner, _args, taskId) => ({ sessionId: `child-${taskId}`, backend: 'fake', cwd: 'D:/work' }),
      execute: async (task, _prepared, signal) => new Promise(resolve => { finishers.set(task.taskId, resolve); signal.addEventListener('abort', () => resolve({ outcome: 'aborted' }), { once: true }); }),
      deliver: async () => 'ok' });
    try {
      const made = await manager.call('parent', 'pleiad_delegate', { backend: 'fake', task: '同じ依頼', title: 'a' });
      await until(() => finishers.has(made.taskId), '走らない');
      let [a] = manager.attempts();
      t.ok('動いている間は endedAt が無い', a.taskId === made.taskId && a.endedAt === null && a.followUps === 0 && a.sessionId === `child-${made.taskId}`, JSON.stringify(a));
      finishers.get(made.taskId)({ outcome: 'ok', text: 'done' });
      await until(() => manager.get(made.taskId).status === 'completed', '終わらない');
      [a] = manager.attempts();
      t.ok('終わると endedAt が付く', typeof a.endedAt === 'number' && a.endedAt >= a.createdAt, JSON.stringify(a));
      const ended = a.endedAt;
      // 読み取りの印で updatedAt が動いても、終わった時刻は動かない
      await manager.call('parent', 'pleiad_task_status', { taskId: made.taskId });
      t.ok('結果を読んでも endedAt は動かない', manager.attempts()[0].endedAt === ended);
      finishers.delete(made.taskId);
      await manager.call('parent', 'pleiad_task_send', { taskId: made.taskId, message: 'もう一度' });
      await until(() => finishers.has(made.taskId), '追加の指示で走らない');
      t.ok('追加の指示で動き出したら endedAt が外れ、追加の指示が数えられる', manager.attempts()[0].endedAt === null && manager.attempts()[0].followUps === 1);
      finishers.get(made.taskId)({ outcome: 'ok', text: 'again' });
      await until(() => manager.get(made.taskId).status === 'completed', '2 回目が終わらない');
      t.ok('次に止まった時刻で付け直される', manager.attempts()[0].endedAt >= ended);
      t.ok('期間は作った時刻で絞れる', manager.attempts({ since: made.createdAt + 1 }).length === 0 && manager.attempts({ until: made.createdAt + 1 }).length === 1 && manager.attempts({ until: made.createdAt }).length === 0);
      t.ok('依頼の本文は載せず、同じ依頼の指紋だけ載る', !JSON.stringify(manager.attempts()).includes('同じ依頼') && /^[0-9a-f]{12}$/.test(manager.attempts()[0].taskKey));
    } finally { await manager.close(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
  }

  // ── 結ぶ ──
  {
    const attempts = [
      attempt('a', 1000, { followUps: 2 }),
      attempt('b', 2000, { status: 'failed', routing: auto('t4', { difficulty: 'high' }), model: 'big' }),
      attempt('c', 3000, { status: 'running', endedAt: null, routing: auto('t2', { judge: 'parent' }) }),
      attempt('d', 4000, { parentSessionId: 'P', taskKey: 'b', routing: auto('t4', { retry: { of: 'b' } }) }),   // b の出し直し（人のやり直し）
      attempt('e', 5000, { taskKey: 'a' }),                                                                      // a と同じ依頼を同じ会話から後で出し直した
      attempt('h', 6000, { host: true, sessionId: 'Shost' }),
      attempt('p', 7000, { routing: { mode: 'pinned', kind: 'review', judge: null, difficulty: null, tier: null, target: { backend: 'codex', model: null } }, backend: 'codex', model: null, effort: null }),
    ];
    const rows = [turn('S-a'), turn('S-a', { costUsd: 0.25 }), turn('S-b', { costUsd: null, cachedTokens: undefined }), turn('Shost'), turn('S-d', { costUsd: 2 }), { sessionId: null, costUsd: 9 }];
    const recs = joinRecords(attempts, rows);
    const by = id => recs.find(r => r.taskId === id);
    t.ok('選んだもの（種類・難しさ・レベル・実行先・モデル・思考の強さ・判定役）が 1 件に載る', by('a').kind === 'implement' && by('a').difficulty === 'mid' && by('a').level === 't2' && by('a').backend === 'claude'
      && by('a').model === 'm' && by('a').effort === 'high' && by('a').judge === 'model' && by('p').mode === 'pinned' && by('p').level === null, JSON.stringify(by('a')));
    t.ok('結果（状態・所要時間・追加の指示の数）が載る。動いているものの所要時間は無い', by('a').outcome === 'completed' && by('a').durationMs === 1000 && by('a').followUps === 2 && by('b').outcome === 'failed' && by('c').outcome === 'active' && by('c').durationMs === null);
    t.ok('使用量は子の会話ごとに足す（測れていない項目は null のまま）', by('a').usage.turns === 2 && by('a').usage.inputTokens === 200 && by('a').usage.costUsd === 0.75 && by('b').usage.costUsd === null && by('b').usage.measured.costUsd === 0 && by('b').usage.cachedTokens === null);
    t.ok('使用量の記録が無いものとホストの子は usage が null', by('c').usage === null && by('h').usage === null);
    t.ok('出し直し: 人のやり直し（retry.of）と同じ依頼の出し直しを見分ける', by('b').reissued && by('d').reissue && by('a').reissued && by('e').reissue && !by('c').reissue && !by('c').reissued && !by('e').reissued);
    t.ok('判定役は、外部の判定モデル・親の指定・使わない、を見分ける', judgeKind({ judge: 'google/judge' }) === 'model' && judgeKind({ judge: 'parent' }) === 'parent' && judgeKind({ judge: 'none' }) === 'none' && judgeKind({ judge: null }) === 'none' && judgeKind(null) === 'none');

    const byLevel = aggregate(recs, ['level']);
    const g = level => byLevel.find(x => x.key.level === level);
    t.ok('レベルごとに数える（件数・結果・名前）', g('t2').count === 4 && g('t4').count === 2 && g('t4').outcomes.failed === 1 && g('t4').levelName === 'L-t4' && g(null).count === 1, JSON.stringify(byLevel.map(x => [x.key, x.count])));
    t.ok('完了の割合は、終わったものだけが分母（動いているものを入れない）', g('t2').completionRate === 1 && g('t4').completionRate === 0.5, JSON.stringify([g('t2').completionRate, g('t4').completionRate]));
    t.ok('使用量は項目ごとに、測れた委譲の分だけを足す（測れなければ null）', g('t2').usage.costUsd.total === 0.75 && g('t2').usage.costUsd.delegations === 1 && g('t4').usage.costUsd.total === 2 && g('t4').usage.costUsd.delegations === 1
      && g('t4').usage.outputTokens.total === 20 && g(null).usage.delegations === 0 && g(null).usage.costUsd.total === null);
    t.ok('所要時間・追加の指示・出し直し・判定役の数', g('t2').durationMs.mean === 1000 && g('t2').followUps.total === 2 && g('t2').judgeUsed === 3 && g('t2').parentDifficulty === 1 && g('t4').reissued === 1 && g('t4').reissues === 1 && g('t2').reissues === 1);
    const two = aggregate(recs, ['backend', 'kind']);
    t.ok('軸は重ねられる（実行先 × 種類）。多い順', two[0].key.backend === 'claude' && two.some(x => x.key.backend === 'codex' && x.key.kind === 'review' && x.count === 1), JSON.stringify(two.map(x => x.key)));
    t.ok('軸なしは全体の 1 行', aggregate(recs, []).length === 1 && aggregate(recs, [])[0].count === 7);
    const sum = summarizeRecords(recs, { groupBy: ['level'], includeRecords: true, limit: 3 });
    t.ok('records を付けると、委譲ごとの記録が新しい順に limit 件、省いた数も返る', sum.records.length === 3 && sum.records[0].taskId === 'p' && sum.recordsOmitted === 4 && sum.total.count === 7 && !('records' in summarizeRecords(recs)));
    t.ok('依頼の本文・結果は集計にも記録にも載らない', !/同じ依頼|result/.test(JSON.stringify(sum)));
  }

  // ── op: 期間・軸・ワークスペースの絞り込み ──
  {
    const attempts = [attempt('a', 1000), attempt('b', 2000, { parentSessionId: 'OUT', sessionId: 'S-out' }), attempt('c', 3000, { routing: auto('t4') })];
    const calls = [];
    const base = {
      attempts: ({ since, until } = {}) => { calls.push({ since, until }); return attempts.filter(a => (since == null || a.createdAt >= since) && (until == null || a.createdAt < until)); },
      usageOf: async (ids, since) => { calls.push({ ids: [...ids].sort().join(), since }); return ids.map(id => turn(id)); },
      list: () => [],
    };
    const run = (who, args, delegation = base) => registry.invoke(who, 'delegation.stats', args, { locale: 'ja', delegation });
    const all = await run(human, {});
    t.ok('既定はレベルごと。期間なしは全部', all.ok !== false && all.result.groupBy.join() === 'level' && all.result.total.count === 3 && all.result.groups.length === 2, JSON.stringify(all).slice(0, 300));
    calls.length = 0;
    const ranged = await run(human, { since: 1500, until: '1970-01-01T00:00:10Z', groupBy: ['backend'] });
    t.ok('期間（ミリ秒と ISO）で絞り、使用量は絞った委譲の子の会話だけ引く', ranged.result.total.count === 2 && ranged.result.since === 1500 && ranged.result.until === 10000 && calls.some(c => c.ids === 'S-c,S-out' && c.since === 2000), JSON.stringify(calls));
    t.ok('日時が読めなければ INVALID', (await run(human, { since: 'きのう' })).code === 'INVALID');
    t.ok('軸は 3 つまで・知らない軸は断る', (await run(human, { groupBy: ['level', 'backend', 'kind', 'model'] })).ok === false && (await run(human, { groupBy: ['nope'] })).ok === false);
    const inside = narrowDelegation(base, id => id === 'P', { workspaceId: 'W', agent: true });
    const narrowed = await run({ by: 'agent', via: 'mcp', sessionId: 'P' }, {}, inside);
    t.ok('ワークスペースの外の会話から委譲したものは数えない', narrowed.result.total.count === 2, JSON.stringify(narrowed).slice(0, 300));
    t.ok('読むだけの操作で、AI の道具（pleiad_control）にも出る', registry.get('delegation.stats').risk === 'read' && registry.get('delegation.stats').surfaces.mcp === 'catalog');
  }
}
