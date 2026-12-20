import assert from 'node:assert/strict';
import { check } from '../../scripts/devin-review.mjs';

export const name = 'devin-review';
export const title = 'Devin のレビュー完了と未解決の重大な指摘';

const bot = 'devin-ai-integration';
const created_at = new Date(0).toISOString();
const status = state => ({ state, context: 'Devin Review', creator: { login: bot + '[bot]' }, created_at });
function thread(body, login = bot, isResolved = false) {
  return { isResolved, comments: { nodes: [{ body, author: { login }, url: 'https://example.org/1' }] } };
}

function fixture(states, pages, headRefOid = 'head', start = 0) {
  let time = start;
  return {
    repository: 'org/repo', number: 1, sha: 'head', run: 42,
    now: () => time,
    wait: ms => { time += ms; },
    api(path, body) {
      if (path.endsWith('/actions/runs/42')) return { created_at, run_started_at: new Date(start).toISOString() };
      if (path.includes('/commits/head/statuses?')) return states.shift() ?? [];
      assert.equal(path, 'graphql');
      const index = Number(body.variables.cursor);
      const pageInfo = { hasNextPage: index + 1 < pages.length, endCursor: String(index + 1) };
      const reviewThreads = { pageInfo, nodes: pages[index] };
      return { data: { repository: { pullRequest: { headRefOid, reviewThreads } } } };
    },
  };
}

async function blocked(options, reason) {
  try {
    await check(options);
    return false;
  } catch (error) {
    return reason.test(error.message);
  }
}

export default async function (t) {
  {
    const start = 3_600_000;
    const options = fixture([], [[]], 'head', start);
    await check(options);
    t.ok('再実行は今回の開始から5分待つ', options.now() === start + 5 * 60_000);
  }
  {
    const ok = status('success');
    const options = fixture([[{ ...ok, creator: null }, status('pending'), ok], [ok]], [[
      thread('【重大】', 'other'), thread('【重大】', bot, true), thread('通常\n【重大】'),
    ]]);
    await check(options);
    t.ok('同名の別人や古い成功を使わず最新の完了を待つ', options.now() === 15000);
  }

  {
    const options = fixture([[status('success')]], [[], [
      thread('<!-- metadata -->\n\n🧠 **Agent Harness Review: 【重大】競合**\n本文'),
      thread('【重大】通信'),
    ]]);
    t.ok('完了しても次ページの未解決の題とリンクをすべて案内する',
      await blocked(options, /example.org\/1 .*【重大】競合\*\*\nhttps:.*【重大】通信[\s\S]+gh run rerun 42 --failed/));
  }

  {
    const options = fixture([], [[]]);
    await check(options);
    assert.equal(options.now(), 5 * 60_000);
    t.ok('通知がなくても期限で進み、未解決だけは通さない',
      await blocked(fixture([], [[thread('【重大】残り')]]), /残り/));
  }

  {
    await assert.rejects(check(fixture([[status('success')]], [[]], 'new')), /更新/);
    t.ok('更新前の結果や取得失敗で通さない',
      await blocked({ ...fixture([], []), api() { throw new Error('HTTP 403'); } }, /403/));
  }
}
