// PR の merge queue 待ち（scripts/pr-wait.mjs）: GraphQL の状態から merged・removed・timeout を判定する。
import { classifyPr, parseArgs, waitForPr, DEFAULT_TIMEOUT_MINUTES, DEFAULT_INTERVAL_SECONDS } from '../../scripts/pr-wait.mjs';

export const name = 'pr-wait';
export const title = 'PR の待ち道具は main に入ったか merge queue から外されたかを返す';

const PR = {
  number: 123,
  state: 'OPEN',
  merged: false,
  url: 'https://github.com/OzEngineJP/pleiad/pull/123',
  headRefOid: 'a'.repeat(40),
  mergeCommit: null,
  autoMergeRequest: null,
  mergeQueueEntry: null,
  timelineItems: { nodes: [] },
};
const removal = (reason, id = 'r1') => ({ __typename: 'RemovedFromMergeQueueEvent', id, createdAt: '2026-12-13T00:00:00Z', reason, actor: { login: 'github-actions' } });
const repoOf = pr => ({ defaultBranchRef: { name: 'main', target: { oid: 'b'.repeat(40) } }, pullRequest: pr });
const clock = () => {
  let now = 0;
  return { now: () => now, sleep: async ms => { now += ms; } };
};

export default async function (t) {
  t.ok('open・queue entry が無ければ not-queued で待つ', classifyPr(PR).done === false && classifyPr(PR).status === 'not-queued');
  const entry = { state: 'AWAITING_CHECKS', position: 2, enqueuedAt: '2026-12-13T00:00:00Z', estimatedTimeToMerge: 900, headCommit: { oid: 'c'.repeat(40) }, baseCommit: { oid: 'b'.repeat(40) } };
  {
    const seen = [];
    const c = clock();
    const branch = 'batch/12-123-12345678-1234-1234-1234-123456789abc';
    const result = await waitForPr({
      read: () => repoOf({ ...PR, timelineItems: { nodes: [removal('manual')] } }),
      batches: () => c.now() === 0 ? [{ number: 88, branch }] : [{ number: 89, branch: branch.replace('123-', '1234-') }],
      timeoutMs: 5000, intervalMs: 1000, ...c, onStatus: s => seen.push(s.status ?? s.result),
    });
    t.ok('手動の除外は該当するまとめを待ち、閉じたら removed になる',
      seen.join() === 'batch #88,removed' && result.result === 'removed' && c.now() === 2000);
    const next = clock();
    const after = await waitForPr({
      read: () => repoOf(next.now() === 2000 ? { ...PR, state: 'MERGED' }
        : { ...PR, timelineItems: { nodes: [removal('manual')] } }),
      batches: () => next.now() === 0 ? [{ number: 88, branch }] : [],
      timeoutMs: 5000, intervalMs: 1000, ...next,
    });
    t.ok('まとめが消えた次の間隔で取り込みが反映されれば merged', after.result === 'merged' && next.now() === 2000);
  }
  {
    const c = clock();
    let reads = 0;
    const result = await waitForPr({
      read() {
        reads++;
        if (reads === 5) return repoOf({ ...PR, mergeQueueEntry: entry });
        if (reads === 10) return repoOf({ ...PR, state: 'MERGED' });
        throw Error('502');
      },
      timeoutMs: 20000, intervalMs: 1000, ...c,
    });
    t.ok('4回失敗して復帰すると次の4回も待てる', result.result === 'merged' && reads === 10 && c.now() === 9000);
    const limit = clock();
    let failures = 0;
    let stopped = false;
    try {
      await waitForPr({ read() { failures++; throw Error('502'); }, timeoutMs: 20000, intervalMs: 1000, ...limit });
    } catch (err) { stopped = err.message === '502'; }
    t.ok('6回連続で失敗したら元の例外を返す', stopped && failures === 6 && limit.now() === 5000);
  }
  const queued = classifyPr({ ...PR, mergeQueueEntry: entry });
  t.ok('queue entry があればその state（AWAITING_CHECKS）で待つ', queued.done === false && queued.status === 'AWAITING_CHECKS' && queued.entry.position === 2, JSON.stringify(queued));
  const requeued = classifyPr({ ...PR, mergeQueueEntry: entry, timelineItems: { nodes: [removal('failed-checks')] } });
  t.ok('再登録後は以前の除外理由で終了せず、現在の検査を待つ', !requeued.done && requeued.status === entry.state && requeued.entry === entry);
  const merged = classifyPr({ ...PR, state: 'MERGED', merged: true, mergeCommit: { oid: 'd'.repeat(40) } });
  t.ok('merged なら終わり（result=merged）', merged.done === true && merged.result === 'merged' && merged.mergeCommit === 'd'.repeat(40));
  const removed = classifyPr({ ...PR, timelineItems: { nodes: [removal('failed-checks')] } });
  t.ok('merged でない removal があれば queue から外れた理由つきで終わる', removed.done === true && removed.result === 'removed' && removed.removal.reason === 'failed-checks', JSON.stringify(removed));
  const merging = classifyPr({ ...PR, timelineItems: { nodes: [removal('merged')] } });
  t.ok('reason=merged の removal だけで state が追いつかないときは待つ（GitHub の反映順）', merging.done === false && merging.status === 'merging');
  t.ok('closed なら merged 以外で終わる', classifyPr({ ...PR, state: 'CLOSED' }).result === 'closed');
  t.ok('PR が無ければ missing', classifyPr(null).result === 'missing');

  {
    let i = 0;
    const states = [repoOf({ ...PR, mergeQueueEntry: entry }), repoOf({ ...PR, state: 'MERGED', merged: true, mergeCommit: { oid: 'd'.repeat(40) } })];
    const c = clock();
    const seen = [];
    const result = await waitForPr({ read: async () => states[Math.min(i++, states.length - 1)], repo: 'OzEngineJP/pleiad', number: 123, timeoutMs: 10_000, intervalMs: 1_000, ...c, onStatus: s => seen.push(s.status ?? s.result) });
    t.ok('待ち本体: queued → merged で result=merged', result.result === 'merged' && result.main.head === 'b'.repeat(40) && c.now() === 1_000, JSON.stringify([result, c.now()]));
    t.ok('待ち本体: 状態が変わったときだけ通知する', seen.join(',') === 'AWAITING_CHECKS,merged', seen.join(','));
  }
  {
    const c = clock();
    const result = await waitForPr({ read: async () => repoOf(PR), repo: 'OzEngineJP/pleiad', number: 123, timeoutMs: 2_000, intervalMs: 1_000, ...c });
    t.ok('待ち本体: 期限では result=timeout（ merged 扱いにしない）', result.result === 'timeout' && c.now() === 2_000, JSON.stringify([result.result, c.now()]));
  }
  {
    const c = clock();
    const result = await waitForPr({ read: async () => repoOf({ ...PR, timelineItems: { nodes: [removal('checks-timed-out')] } }), repo: 'OzEngineJP/pleiad', number: 123, timeoutMs: 2_000, intervalMs: 1_000, ...c });
    t.ok('待ち本体: queue から外れていれば理由を返してすぐ終わる', result.result === 'removed' && result.removal.reason === 'checks-timed-out' && c.now() === 0, JSON.stringify(result));
  }

  {
    const open = { ...PR, id: 'pr', baseRefName: 'main', mergeable: 'MERGEABLE', isDraft: false };
    const waiting = { ...open, mergeQueueEntry: entry };
    const dropped = (reason, id) => ({ ...open, timelineItems: { nodes: [removal(reason, id)] } });
    const invalid = dropped('invalid_merge_commit');
    const done = { ...open, state: 'MERGED', merged: true };
    const run = async (states, enabled = true) => {
      const calls = [];
      const result = await waitForPr({
        read: async () => repoOf(states.shift() ?? done),
        retryInvalid: enabled ? async (id, head) => calls.push([id, head]) : undefined,
        ...clock(), timeoutMs: 10_000, intervalMs: 1_000,
      });
      return { calls, result };
    };
    const recovered = await run([waiting, { ...invalid, mergeable: 'UNKNOWN' }, invalid, waiting, done]);
    t.ok('同じ先端の無効化だけを再登録し、取り込みまで待つ', recovered.result.result === 'merged'
      && recovered.result.retried && recovered.calls.length === 1
      && recovered.calls[0][0] === open.id && recovered.calls[0][1] === open.headRefOid);
    const again = dropped('invalid_merge_commit', 'r2');
    const twice = await run([waiting, invalid, invalid, waiting, again, again]);
    t.ok('同じ監視で再登録は一度だけ', twice.calls.length === 1 && twice.result.removal.id === 'r2' && twice.result.result === 'removed');
    t.ok('指定しないと読み取りだけ', (await run([waiting, invalid, invalid], false)).calls.length === 0);
    t.ok('監視開始前の除外を戻さない', (await run([invalid, invalid])).calls.length === 0);
    t.ok('再登録済みなら競合しない', (await run([waiting, invalid, waiting, done])).calls.length === 0);
    t.ok('自動マージの再予約中は古い除外で終了しない', !classifyPr({ ...invalid, autoMergeRequest: {} }).done);
    for (const [label, next] of Object.entries({
      manual: dropped('manual', 'r2'), failed: dropped('failed_checks', 'r2'),
      conflict: { ...invalid, mergeable: 'CONFLICTING' }, unknown: { ...invalid, mergeable: 'UNKNOWN' },
      changed: { ...invalid, headRefOid: 'e'.repeat(40) }, draft: { ...invalid, isDraft: true },
      base: { ...invalid, baseRefName: 'other' }, closed: { ...invalid, state: 'CLOSED' },
    })) {
      t.ok(`再確認で ${label} なら戻さない`, (await run([waiting, invalid, next])).calls.length === 0);
    }
  }
  t.ok('再登録は明示指定したときだけ', parseArgs(['123', '--retry-invalid'])['retry-invalid'] && !parseArgs(['123'])['retry-invalid']);
  const args = parseArgs(['123', '--repo', 'OzEngineJP/pleiad', '--timeout-minutes', '3', '--interval-seconds', '5', '--json']);
  t.ok('引数: 番号とオプションを読む', args.positional.join() === '123' && args.repo === 'OzEngineJP/pleiad' && args['timeout-minutes'] === '3' && args['interval-seconds'] === '5' && args.json === true, JSON.stringify(args));
  t.ok('既定値は queue の 180 分の上限に合わせ、30 秒ごとに読む', DEFAULT_TIMEOUT_MINUTES === 180 && DEFAULT_INTERVAL_SECONDS === 30);
  let rejected = 0;
  for (const argv of [['--unknown', '1'], ['123', '--repo'], ['123', '--repo', 'a/b', '--repo', 'a/b']]) {
    try { parseArgs(argv); } catch { rejected += 1; }
  }
  t.ok('引数: 知らない名前・値なし・重複は拒む', rejected === 3, rejected);
}
