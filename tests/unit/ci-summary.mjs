// CI のまとめジョブ（scripts/ci-summary.mjs）: PR では速い検査だけ、merge_group・push・手動では全部の検査を必要にする判定。
import { evaluateNeeds } from '../../scripts/ci-summary.mjs';
import { chromiumInstallChanged } from '../../scripts/ci-chromium-install-changed.mjs';
import { prefetchUbuntu } from '../../scripts/ci-install-chromium.mjs';

export const name = 'ci-summary';
export const title = 'CI のまとめは PR の速い検査と merge_group の全部の検査をイベントごとに確かめる';

const needs = (success, skipped) => Object.fromEntries([
  ...success.map(name => [name, { result: 'success' }]),
  ...skipped.map(name => [name, { result: 'skipped' }]),
]);
const heavy = ['test', 'safe-storage', 'browser', 'windows-installers'];
const quick = () => needs(['decision-ledger', 'test-pr', 'ui'], heavy);
const full = () => needs(['decision-ledger', 'ui', ...heavy], ['test-pr']);

export default async function (t) {
  const sha = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const plan = `'http://azure.archive.ubuntu.com/ubuntu/pool/main/f/font_1%2b2.deb' font_1%3a1+2_all.deb 3 SHA256:${sha}`;
  const saved = [];
  const save = (name, data) => saved.push([name, data.toString()]);
  const calls = [];
  const request = async (url, options) => {
    calls.push([url, options.redirect, options.signal instanceof AbortSignal]);
    return new Response('abc');
  };
  await prefetchUbuntu('Need to get 0 B/21.1 MB of archives.', save, request);
  await prefetchUbuntu(plan.replace('azure.archive.ubuntu.com', 'example.org'), save, request);
  await prefetchUbuntu(plan.replace('SHA256:', 'MD5Sum:'), save, request);
  t.ok('キャッシュ済み・別の配布元・SHA256 なしでは取得しない', calls.length === 0);
  await prefetchUbuntu(plan, save, request);
  t.ok('Ubuntu 本家から転送を許さず取得し、apt 指定のファイル名で保存する',
    JSON.stringify(calls) === JSON.stringify([['https://archive.ubuntu.com/ubuntu/pool/main/f/font_1%2b2.deb', 'error', true]]) &&
    JSON.stringify(saved) === JSON.stringify([['font_1%3a1+2_all.deb', 'abc']]));
  await prefetchUbuntu(plan, save, async () => new Response('xyz'));
  await prefetchUbuntu(plan, save, async () => { throw new Error('timeout'); });
  t.ok('同じ長さでもハッシュが違う場合と時間切れは保存せず apt に戻す', saved.length === 1);
  t.ok('PR: decision-ledger・test-pr・ui が success で、重いジョブが skipped なら通る', evaluateNeeds({ eventName: 'pull_request', needs: quick() }).length === 0);
  // Chromium の入れ方を変える PR だけ browser を流す（test.yml の browser.if）。流したなら success でよく、落ちたら落とす。ほかの重いジョブは PR で success にならない
  const withBrowser = { ...quick(), browser: { result: 'success' } };
  t.ok('PR: browser を流して success なら通る', evaluateNeeds({ eventName: 'pull_request', needs: withBrowser }).length === 0);
  const browserFailed = evaluateNeeds({ eventName: 'pull_request', needs: { ...quick(), browser: { result: 'failure' } } });
  t.ok('PR: browser を流して failure なら落とす', browserFailed.includes('browser: expected skipped in pull_request, got failure'), JSON.stringify(browserFailed));
  const testRan = evaluateNeeds({ eventName: 'pull_request', needs: { ...quick(), test: { result: 'success' } } });
  t.ok('PR: browser 以外の重いジョブ（test）が success なら落とす', testRan.includes('test: expected skipped in pull_request, got success'), JSON.stringify(testRan));
  t.ok('Chromium の入れ方の変更: 入れる script・action の変更は true', chromiumInstallChanged('docs/desktop-releases.md\nscripts/ci-install-chromium.mjs\n', '') && chromiumInstallChanged('.github/actions/install-chromium/action.yml\n', '') && chromiumInstallChanged('.github/actions/drop-microsoft-apt/action.yml\n', ''));
  t.ok('Chromium の入れ方の変更: test.yml の Playwright の入れ方の行を変えたときだけ true', chromiumInstallChanged('.github/workflows/test.yml\n', '+      - uses: ./.github/actions/install-chromium\n') && !chromiumInstallChanged('.github/workflows/test.yml\n', '+    timeout-minutes: 20\n'));
  t.ok('Chromium の入れ方の変更: 関係ない変更は false', !chromiumInstallChanged('src/a.ts\ndocs/ci-install-chromium.md\n', ''));
  for (const eventName of ['push', 'merge_group', 'workflow_dispatch']) {
    t.ok(`${eventName}: 全部の重いジョブが success で、test-pr が skipped なら通る`, evaluateNeeds({ eventName, needs: full() }).length === 0, JSON.stringify(evaluateNeeds({ eventName, needs: full() })));
  }

  for (const eventName of ['pull_request', 'push', 'merge_group', 'workflow_dispatch']) {
    const base = eventName === 'pull_request' ? quick() : full();
    for (const [name, job] of Object.entries(base)) {
      if (job.result !== 'success') continue;
      const partial = { ...base };
      delete partial[name];
      const errors = evaluateNeeds({ eventName, needs: partial });
      t.ok(`${eventName}: 必須の ${name} が needs に無ければ落とす`, errors.includes(`${name}: missing`), JSON.stringify(errors));
    }
  }
  const ledgerOnly = evaluateNeeds({ eventName: 'pull_request', needs: needs(['decision-ledger'], []) });
  t.ok('PR: decision-ledger だけでは test-pr と ui の両方が不足する', ledgerOnly.includes('test-pr: missing') && ledgerOnly.includes('ui: missing'), JSON.stringify(ledgerOnly));

  const prHeavyRan = quick();
  prHeavyRan.test = { result: 'success' };
  const prFailures = evaluateNeeds({ eventName: 'pull_request', needs: prHeavyRan });
  t.ok('PR: 重いジョブが走ったら落とす（PR の CI を速く保つ）', prFailures.some(x => x === 'test: expected skipped in pull_request, got success'), JSON.stringify(prFailures));
  const prFailed = quick();
  prFailed['test-pr'] = { result: 'failure' };
  t.ok('PR: test-pr の failure は failure のまま落とす', evaluateNeeds({ eventName: 'pull_request', needs: prFailed }).some(x => x.includes('test-pr: expected success, got failure')));

  const fullMissing = full();
  fullMissing.browser = { result: 'skipped' };
  const fullFailures = evaluateNeeds({ eventName: 'merge_group', needs: fullMissing });
  t.ok('merge_group: browser が飛ばされていれば落とす（全部の試験が必須）', fullFailures.some(x => x === 'browser: expected success, got skipped'), JSON.stringify(fullFailures));
  const fullSeveralFailed = full();
  fullSeveralFailed.browser = { result: 'failure' };
  fullSeveralFailed['safe-storage'] = { result: 'failure' };
  const severalErrors = evaluateNeeds({ eventName: 'merge_group', needs: fullSeveralFailed });
  t.ok('merge_group: 複数の重いジョブの失敗を個別に集計する',
    severalErrors.includes('browser: expected success, got failure') && severalErrors.includes('safe-storage: expected success, got failure'), JSON.stringify(severalErrors));
  const fullPrRan = full();
  fullPrRan['test-pr'] = { result: 'success' };
  t.ok('merge_group: PR 専用の test-pr が走れば落とす（同じ試験を重ねない）', evaluateNeeds({ eventName: 'merge_group', needs: fullPrRan }).some(x => x.includes('test-pr: expected skipped in merge_group, got success')));
  t.ok('schedule など未知のイベントは落とす', evaluateNeeds({ eventName: 'schedule', needs: full() }).some(x => x.startsWith('unsupported event')));
  t.ok('空の needs は落とす', evaluateNeeds({ eventName: 'merge_group', needs: {} }).length > 0);
  for (const eventName of ['pull_request', 'merge_group']) {
    const base = eventName === 'pull_request' ? quick() : full();
    for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
      const errors = evaluateNeeds({ eventName, needs: { ...base, extra: { result } } });
      t.ok(`${eventName}: 追加ジョブが ${result} のとき成功だけを通す`, result === 'success' ? !errors.length : errors.some(x => x.startsWith('extra:')));
    }
  }
}
