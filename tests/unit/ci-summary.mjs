// CI のまとめジョブ（scripts/ci-summary.mjs）: PR では速い検査だけ、merge_group・push・手動では全部の検査を必要にする判定。
import { evaluateNeeds } from '../../scripts/ci-summary.mjs';

export const name = 'ci-summary';
export const title = 'CI のまとめは PR の速い検査と merge_group の全部の検査をイベントごとに確かめる';

const needs = (success, skipped) => Object.fromEntries([
  ...success.map(name => [name, { result: 'success' }]),
  ...skipped.map(name => [name, { result: 'skipped' }]),
]);
const heavy = ['test', 'safe-storage', 'browser', 'windows-revert', 'windows-forward'];
const quick = () => needs(['decision-ledger', 'test-pr', 'ui-web', 'ui-browser', 'ui'], heavy);
const full = () => needs(['decision-ledger', 'ui-web', 'ui-browser', 'ui', ...heavy], ['test-pr']);

export default async function (t) {
  t.ok('PR: decision-ledger・test-pr・ui-web・ui-browser・ui が success で、重いジョブが skipped なら通る', evaluateNeeds({ eventName: 'pull_request', needs: quick() }).length === 0);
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
