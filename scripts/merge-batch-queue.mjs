import { setTimeout as sleep } from 'node:timers/promises';
import { latestRemoval, retryRead, waitForPr, DEFAULT_INTERVAL_SECONDS, DEFAULT_TIMEOUT_MINUTES } from './pr-wait.mjs';
import { failedSuitesFromLog, ghGraphql, ghTextArgs, parsePrFromRef } from './comment-merge-group-failure.mjs';

const intervalMs = DEFAULT_INTERVAL_SECONDS * 1000;
const timeoutMs = DEFAULT_TIMEOUT_MINUTES * 60_000;

export function github(repo, gh, graphql = ghGraphql) {
  const [owner, name] = repo.split('/');
  const query = (fields, number) => graphql('query($owner:String!,$name:String!' +
    (number ? ',$number:Int!' : '') + '){repository(owner:$owner,name:$name){' + fields + '}}',
    { owner, name, ...(number ? { number } : {}) }).repository;
  return {
    read: number => query('pullRequest(number:$number){' +
      'id number title body state isDraft headRefName headRefOid headRepositoryOwner{login} isCrossRepository ' +
      'baseRefName mergeable mergeQueueEntry{state headCommit{oid}} additions deletions ' +
      'timelineItems(last:100,itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT]){' +
      'pageInfo{hasPreviousPage} nodes{__typename ... on RemovedFromMergeQueueEvent{id reason}}}}', number).pullRequest,
    queue() {
      const entries = query('mergeQueue(branch:"main"){entries(first:100){pageInfo{hasNextPage} ' +
        'nodes{position state pullRequest{number headRefOid}}}}').mergeQueue.entries;
      if (entries.pageInfo.hasNextPage) throw Error('列が長すぎて全件を確認できません');
      return entries.nodes.sort((a, b) => a.position - b.position);
    },
    openBatch() {
      const pages = JSON.parse(gh('api', '--paginate', '--slurp', 'repos/' + repo + '/pulls?state=open&per_page=100'));
      return pages.flat().find(p => p.head.ref.startsWith('batch/'));
    },
    checks(number) {
      let output;
      try {
        output = gh('pr', 'checks', String(number), '-R', repo, '--required', '--json', 'bucket,name');
      } catch (err) {
        if (/no (required )?checks reported/i.test(err.stderr)) return { pending: true };
        if (![1, 8].includes(err.status) || !err.stdout) throw err;
        output = err.stdout;
      }
      const rows = JSON.parse(output);
      const failed = rows.filter(r => !['pass', 'pending'].includes(r.bucket)).map(r => r.name);
      return { pending: !rows.length || rows.some(r => r.bucket === 'pending'), failed };
    },
    runs: () => JSON.parse(gh('run', 'list', '-R', repo, '--workflow', 'test.yml', '--event', 'merge_group',
      '--limit', '50', '--json', 'databaseId,headBranch,headSha,status,createdAt,conclusion,url')),
    enqueue(id, head) {
      const data = graphql('mutation($id:ID!,$head:GitObjectID!){enqueuePullRequest(input:{' +
        'pullRequestId:$id,expectedHeadOid:$head}){mergeQueueEntry{id}}}', { id, head });
      if (!data.enqueuePullRequest?.mergeQueueEntry?.id) throw Error('列への登録を確認できません');
    },
    dequeue(id) {
      const data = graphql('mutation($id:ID!){dequeuePullRequest(input:{pullRequestId:$id}){clientMutationId}}', { id });
      if (!data.dequeuePullRequest) throw Error('列からの除外を確認できません');
    },
    report(number, sha) {
      const run = this.runs().find(r => parsePrFromRef(r.headBranch)?.pr === number && (!sha || r.headSha === sha));
      if (!run) return console.error('列の試験記録が見つかりません #' + number);
      console.error(run.url);
      const jobs = JSON.parse(gh('api', 'repos/' + repo + '/actions/runs/' + run.databaseId + '/jobs?per_page=100')).jobs;
      for (const job of jobs.filter(j => ['failure', 'timed_out', 'cancelled'].includes(j.conclusion))) {
        console.error(job.name, job.html_url);
        try {
          const log = gh(...ghTextArgs('repos/' + repo + '/actions/jobs/' + job.id + '/logs'));
          console.error('失敗した試験', failedSuitesFromLog(log).join(', ') || 'ログに試験名なし');
        } catch { console.error('ログを取得できません'); }
      }
    },
  };
}

// 再開時は、まとめがすでに列から外れた場合も先に復旧対象を拾う。
export async function monitor(api, batch, numbers, { pause = sleep, now = Date.now, resume = false } = {}) {
  const removed = new Map();
  const read = number => retryRead(() => api.read(number), intervalMs, pause);
  try {
    if (resume && batch.state !== 'MERGED') {
      for (const number of numbers) {
        const p = await read(number);
        if (p.state === 'OPEN' && !p.mergeQueueEntry && latestRemoval(p)?.reason === 'manual') removed.set(number, p);
      }
    }
    await waitForBatch(api, batch, pause, now, async () => {
      for (const number of numbers) {
        const p = await read(number);
        if (p.state !== 'OPEN' || p.mergeQueueEntry?.state !== 'QUEUED') continue;
        if (api.includesHead && !api.includesHead(p)) throw Error('#' + number + ' の先端が変わりました');
        api.dequeue(p.id);
        removed.set(number, p);
        console.log('列から外しました #' + number);
      }
    });
  } catch (error) {
    if (!removed.size) throw error;
    const restore = numbers.filter(n => removed.has(n));
    // 読み取りの打ち切りや時間切れだけでは、列から外れたとは限らない。
    let current;
    try { current = await api.read(batch.number); } catch { /* 確認できなければ再開に任せる */ }
    if (!(current?.state === 'CLOSED' || (current?.state === 'OPEN' && current.mergeQueueEntry === null))) {
      console.error('列から外したまま', restore.map(n => '#' + n).join(' '),
        '再開: node scripts/merge-batch.mjs --resume ' + batch.number);
      throw error;
    }
    for (const number of restore) {
      const original = removed.get(number);
      try {
        const p = await read(number);
        if (p.state !== 'OPEN' || p.mergeQueueEntry) continue;
        if (p.headRefOid !== original.headRefOid || p.baseRefName !== 'main') throw Error('先端または取り込み先が変わりました');
        api.enqueue(original.id, original.headRefOid);
        console.log('列に戻しました #' + original.number);
      } catch (err) {
        console.error('列に戻せませんでした #' + original.number, err.message);
      }
    }
    throw error;
  }
}

async function waitForBatch(api, batch, pause, now, replaceQueued) {
  const deadline = now() + timeoutMs;
  const read = () => api.read(batch.number);
  const validate = p => {
    if (p.headRefOid !== batch.headRefOid || p.baseRefName !== 'main' || p.isDraft || p.id !== batch.id)
      throw Error('まとめの PR が変わりました');
  };
  let first;
  for (;;) {
    const p = await retryRead(read, intervalMs, pause);
    validate(p);
    if (p.state !== 'OPEN' || p.mergeQueueEntry || p.timelineItems.nodes.length) {
      if (p.state === 'OPEN' && p.mergeQueueEntry) api.beforeEnqueue?.();
      first = p;
      break;
    }
    if (p.mergeable === 'CONFLICTING') throw Error('まとめの PR が競合しています');
    const { pending, failed } = await retryRead(() => api.checks(p.number), intervalMs, pause);
    if (failed?.length) throw Error('必須検査の失敗 ' + failed.join(', '));
    if (!pending && p.mergeable === 'MERGEABLE') {
      api.beforeEnqueue?.();
      api.enqueue(p.id, p.headRefOid);
      // 登録直後、最初の読み取りより前に外れた場合も今回の除外として扱う。
      first = { ...p, mergeQueueEntry: { state: 'QUEUED' } };
      break;
    }
    if (now() >= deadline) throw Error('登録待ちが時間切れです');
    await pause(intervalMs);
  }
  if (first.state === 'OPEN' && first.mergeQueueEntry) await replaceQueued();
  let sha;
  // 再開時には過去の除外も数え、二度目の再登録をしない。
  const result = await waitForPr({
    validate,
    async read() {
      const p = first ?? await read();
      first = null;
      sha = p.mergeQueueEntry?.headCommit?.oid ?? sha;
      return { pullRequest: p };
    },
    retryInvalid: batch.timelineItems.nodes.length ? undefined : (id, head) => {
      api.beforeEnqueue?.();
      api.enqueue(id, head);
    },
    sleep: pause, now, intervalMs, timeoutMs,
    onStatus: s => console.log('#' + batch.number, s.status ?? s.result),
  });
  if (result.result !== 'merged') {
    if (result.result === 'removed') api.report(batch.number, sha);
    throw Error('取り込み未完了 ' + (result.removal?.reason ?? result.result));
  }
}
