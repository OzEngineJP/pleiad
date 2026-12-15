// test.yml の test-summary が、イベントごとに必要なジョブの結果を確かめる。
// GitHub Actions の needs は、依存が落ちた・飛ばされただけでは後のジョブを走らせない。
// そのため test-summary は always に近い条件で起き、このスクリプトが success / skipped の期待を自分で判定する。
//
//   NEEDS_JSON='{"decision-ledger":{"result":"success"},"test-pr":{"result":"success"},"ui":{"result":"success"}}' GITHUB_EVENT_NAME=pull_request node scripts/ci-summary.mjs
//
// 提出時とマージ待ちでは速い検査だけを行い、配布時には全項目を要求する。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const common = ['decision-ledger', 'ui'];
const heavy = ['test', 'safe-storage', 'browser', 'windows-installers'];
const full = { required: [...common, ...heavy], skipped: ['test-pr'] };
const checks = new Map([
  ['pull_request', { required: [...common, 'test-pr'], skipped: heavy }],
  ['merge_group', { required: common, skipped: [...heavy, 'test-pr'] }],
  ['push', full],
  ['workflow_dispatch', full],
]);

/** needs に追加されたジョブも、明示的に飛ばすもの以外は成功を必須にする。 */
export function evaluateNeeds({ eventName, needs }) {
  const policy = checks.get(eventName);
  if (!policy) return [`unsupported event: ${eventName || 'missing'}`];
  const { required, skipped } = policy;
  const failures = [];
  for (const name of required) {
    if (!Object.hasOwn(needs ?? {}, name)) failures.push(`${name}: missing`);
  }
  for (const [name, job] of Object.entries(needs ?? {})) {
    const result = job?.result ?? 'missing';
    const skip = skipped.includes(name);
    // browser は PR では外すが、Chromium の入れ方を変える PR だけは流す（test.yml の browser.if）。流したなら通っていること
    if (eventName === 'pull_request' && name === 'browser' && result === 'success') continue;
    if (result !== (skip ? 'skipped' : 'success')) {
      const expected = skip ? `skipped in ${eventName}` : 'success';
      failures.push(`${name}: expected ${expected}, got ${result}`);
    }
  }
  return failures;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.startsWith('--') ? argv[i].slice(2) : null;
    if (!name || !['event', 'needs-json'].includes(name)) throw new Error(`Unknown argument: ${argv[i]}`);
    if (Object.hasOwn(out, name)) throw new Error(`Duplicate argument: --${name}`);
    if (argv[i + 1] == null || argv[i + 1].startsWith('--')) throw new Error(`Missing value for --${name}`);
    out[name] = argv[i + 1];
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const eventName = args.event ?? process.env.GITHUB_EVENT_NAME;
  const rawNeeds = args['needs-json'] ?? process.env.NEEDS_JSON;
  if (!rawNeeds) throw new Error('NEEDS_JSON or --needs-json is required');
  let needs;
  try {
    needs = JSON.parse(rawNeeds);
  } catch (err) {
    throw new Error(`NEEDS_JSON is not JSON: ${err.message}`);
  }
  const failures = evaluateNeeds({ eventName, needs });
  if (failures.length) {
    for (const failure of failures) console.error(`ci-summary: ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log(`ci-summary: ${eventName} の必須検査に合格`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    main();
  } catch (err) {
    console.error(`ci-summary: ${err.message}`);
    process.exitCode = 2;
  }
}
