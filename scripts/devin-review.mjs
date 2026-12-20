import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// 12/13〜19 の実測に余裕を足す。先行ジョブ中もレビューが進む。
const reviewBudget = 5 * 60_000;
const pollInterval = 15_000;
const bot = 'devin-ai-integration';

const query = `query($owner:String!, $repo:String!, $number:Int!, $cursor:String) {
  repository(owner:$owner, name:$repo) {
    pullRequest(number:$number) {
      headRefOid
      reviewThreads(first:100, after:$cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved comments(first:1) { nodes { author { login } body url } } }
      }
    }
  }
}`;

async function github(path, body) {
  const response = await fetch('https://api.github.com/' + path, {
    headers: { Authorization: 'Bearer ' + process.env.GH_TOKEN, 'Content-Type': 'application/json' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(pollInterval),
  });
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status);
  const result = await response.json();
  if (result.errors?.length) throw new Error(result.errors[0].message);
  return result;
}

async function latestStatus(api, base, sha) {
  for (let page = 1; ; page++) {
    const rows = await api(base + '/commits/' + sha + '/statuses?per_page=100&page=' + page);
    const latest = rows.find(row => row.context === 'Devin Review' && row.creator?.login === bot + '[bot]');
    if (latest || rows.length < 100) return latest;
  }
}

async function unresolved(api, repository, number, sha) {
  const [owner, repo] = repository.split('/');
  const issues = [];
  let cursor = null;
  do {
    const result = await api('graphql', { query, variables: { owner, repo, number, cursor } });
    const pr = result.data.repository.pullRequest;
    if (pr.headRefOid !== sha) throw new Error('PR が更新されました。最新の検査を確認してください。');
    for (const thread of pr.reviewThreads.nodes) {
      if (thread.isResolved) continue;
      const root = thread.comments.nodes[0];
      if (root.author?.login !== bot) continue;
      const title = root.body.replace(/<!--[\s\S]*?-->/g, '').trim().split(/[\r\n]/, 1)[0];
      if (title.includes('【重大】')) issues.push(root.url + ' ' + title);
    }
    const { hasNextPage, endCursor } = pr.reviewThreads.pageInfo;
    if (hasNextPage && !endCursor) throw new Error('レビューの続きを取得できません。');
    cursor = hasNextPage ? endCursor : null;
  } while (cursor);
  return issues;
}

export async function check({ repository, number, sha, run, api = github, now = Date.now, wait = sleep }) {
  const base = 'repos/' + repository;
  const started = Date.parse((await api(base + '/actions/runs/' + run)).run_started_at);
  if (!Number.isFinite(started)) throw new Error('検査の開始時刻が不明です。');
  for (;;) {
    const status = await latestStatus(api, base, sha);
    if (status?.state === 'success') break;
    const remaining = Math.max(started, Date.parse(status?.created_at) || 0) + reviewBudget - now();
    if (remaining <= 0) {
      console.warn('::warning::Devin Review が時間内に完了しませんでした。既存の指摘は検査します。');
      break;
    }
    await wait(Math.min(remaining, pollInterval));
  }
  const issues = await unresolved(api, repository, number, sha);
  if (issues.length) {
    throw new Error([
      'Devin の未解決の指摘',
      ...issues,
      '通常利用や、まれでも起こる別の窓・端末との競合、再試行、通信失敗、更新途中の問題は直してください。',
      '手作りのファイルやサポート外の旧版との混在など、作った条件でしか起きない場合は理由を返信してスレッドを閉じてください。',
      '修正を push するか、解決後に gh run rerun ' + run + ' --failed で再検査してください。',
    ].join('\n'));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY: repository, PR_NUMBER, PR_SHA: sha, GITHUB_RUN_ID: run } = process.env;
  await check({ repository, number: Number(PR_NUMBER), sha, run });
}
