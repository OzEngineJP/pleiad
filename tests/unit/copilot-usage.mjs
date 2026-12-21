import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCase, summarize } from '../lib/harness.mjs';
import { copilotQuota, copilotToken, readCopilotUsage, COPILOT_TOKEN_ENV } from '../../core/backends/copilot-usage.mjs';
import { t as translate } from '../../core/i18n.mjs';

export const name = 'copilot-usage';
export const title = 'Copilot の使用枠: トークンの探し方・copilot_internal/user の応答 → 枠・失敗の理由';

const snapshot = (over = {}) => ({ entitlement: 300, remaining: 150, percent_remaining: 50, unlimited: false, has_quota: true, ...over });
const user = (snapshots, over = {}) => ({ copilot_plan: 'individual', quota_reset_date_utc: '2027-01-01T00:00:00.000Z', quota_snapshots: snapshots, ...over });
const noGh = async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); };

export default async function testCopilotUsage(t) {
  // 枠の変換: 残率 → 使用率。CLI で使う premium_interactions と chat だけ。委譲の振り分けを狂わせる provider は付けない
  const quota = copilotQuota(user({ premium_interactions: snapshot(), chat: snapshot({ percent_remaining: 99.7 }), completions: snapshot() }), { keys: ['premium_interactions', 'chat'], provider: null });
  assert.equal(quota.plan, 'individual');
  assert.equal(quota.windows.length, 2);
  assert.equal(quota.windows[0].usedPercent, 50);
  assert.equal(quota.windows[0].resetsAt, '2027-01-01T00:00:00.000Z');
  assert.ok(quota.windows.every(w => !('provider' in w)));
  // opencode 向けの既定は従来どおり提供元を付け、4 つの枠すべてを読む
  const all = copilotQuota(user({ premium_interactions: snapshot(), premium_models: snapshot(), chat: snapshot(), completions: snapshot() }));
  assert.equal(all.windows.length, 4);
  assert.ok(all.windows.every(w => w.provider === 'github-copilot'));
  t.ok('残率を使用率の枠に変え、読む枠と提供元は呼び出し側で決める', true);

  // 枠の無い契約（has_quota: false・entitlement 0）と無制限は「使い切り」に見えないよう出さない
  const none = copilotQuota(user({
    premium_interactions: snapshot({ entitlement: 0, remaining: 0, percent_remaining: 0, has_quota: false }),
    chat: snapshot({ unlimited: true, entitlement: -1 }),
  }), { keys: ['premium_interactions', 'chat'], provider: null });
  assert.equal(none.windows.length, 0);
  assert.equal(none.message, translate('opencode.usage.copilotUnavailable'));
  // 残率が無ければ remaining / entitlement から、各枠のリセット時刻は枠自身を優先
  const derived = copilotQuota(user({ chat: { entitlement: 200, remaining: 150, quota_reset_at: '2026-12-31T00:00:00.000Z' } }), { keys: ['chat'], provider: null });
  assert.equal(derived.windows[0].usedPercent, 25);
  assert.equal(derived.windows[0].resetsAt, '2026-12-31T00:00:00.000Z');
  t.ok('枠の無い契約・無制限は枠にせず、残率が無ければ残量から求める', true);

  // トークンの探し方: CLI と同じ順（環境変数 → gh のログイン）。値は返り値の中だけ
  assert.deepEqual([...COPILOT_TOKEN_ENV], ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']);
  assert.equal(await copilotToken({ env: { GITHUB_TOKEN: 'c', GH_TOKEN: 'b', COPILOT_GITHUB_TOKEN: 'a' }, gh: noGh }), 'a');
  assert.equal(await copilotToken({ env: { GITHUB_TOKEN: 'c', GH_TOKEN: 'b' }, gh: noGh }), 'b');
  assert.equal(await copilotToken({ env: { COPILOT_GITHUB_TOKEN: '  ' }, gh: noGh }), null);
  let ghArgs = null;
  assert.equal(await copilotToken({ env: {}, gh: async args => { ghArgs = args; return 'gho_x\n'; } }), 'gho_x');
  assert.deepEqual(ghArgs, ['auth', 'token', '--hostname', 'github.com']);
  assert.equal(await copilotToken({ env: {}, gh: async () => '' }), null);
  t.ok('環境変数の優先順のあと gh のログインから取り、無ければ null', true);

  // 読む: トークンなし・拒否（401）はログインの要る行、そのほかの失敗は理由つき。トークンは fetcher にだけ渡る
  const signedOut = await readCopilotUsage({ env: {}, gh: noGh, fetcher: async () => { throw new Error('unexpected'); } });
  assert.equal(signedOut.reason, 'no-login');
  assert.deepEqual(signedOut.windows, []);
  assert.equal(signedOut.message, translate('copilot.usageNoCredentials'));
  const denied = await readCopilotUsage({ env: { GH_TOKEN: 'x' }, gh: noGh, fetcher: async () => { throw Object.assign(new Error('HTTP 401'), { status: 401 }); } });
  assert.equal(denied.reason, 'no-login');
  const limited = await readCopilotUsage({ env: { GH_TOKEN: 'x' }, gh: noGh, fetcher: async () => { throw Object.assign(new Error('HTTP 429'), { status: 429 }); } });
  assert.equal(limited.reason, 'rate-limited');
  assert.equal(limited.message, translate('copilot.usageFetchFailed'));
  const slow = await readCopilotUsage({ env: { GH_TOKEN: 'x' }, gh: noGh, fetcher: async () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }); } });
  assert.equal(slow.reason, 'timeout');
  const broken = await readCopilotUsage({ env: { GH_TOKEN: 'x' }, gh: noGh, fetcher: async () => { throw new Error('socket'); } });
  assert.equal(broken.reason, 'error');
  assert.ok(![signedOut, denied, limited, slow, broken].some(r => JSON.stringify(r).includes('"x"')));
  t.ok('トークンなし・拒否・制限・時間切れ・通信失敗を、枠を作らず理由つきの行にする', true);

  // 取れたとき: 実値の枠・プラン・読んだ時刻。枠が空の契約は理由なしの文だけ（失敗ではない）
  let seen = null;
  const ok = await readCopilotUsage({ env: { COPILOT_GITHUB_TOKEN: 'tok' }, gh: noGh,
    fetcher: async (token, signal) => { seen = { token, aborted: signal.aborted }; return user({ chat: snapshot({ percent_remaining: 80 }), completions: snapshot() }); } });
  assert.deepEqual(seen, { token: 'tok', aborted: false });
  assert.equal(ok.windows.length, 1);
  assert.equal(ok.windows[0].usedPercent, 20);
  assert.equal(ok.plan, 'individual');
  assert.equal(typeof ok.checkedAt, 'number');
  assert.equal(ok.reason, undefined);
  const empty = await readCopilotUsage({ env: { GH_TOKEN: 'x' }, gh: noGh, fetcher: async () => user({ premium_interactions: snapshot({ entitlement: 0, has_quota: false }) }) });
  assert.equal(empty.windows.length, 0);
  assert.equal(empty.reason, undefined);
  assert.equal(empty.checkedAt, null);
  assert.equal(empty.message, translate('copilot.usageUnavailable'));
  t.ok('取れた枠は使用率・プラン・時刻つき、枠の無い契約は失敗にしない', true);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = summarize([await runCase({ name, title, default: testCopilotUsage })]);
