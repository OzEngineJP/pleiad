// test.yml の test-summary が、イベントごとに必要なジョブの結果を確かめる。
// GitHub Actions の needs は、依存が落ちた・飛ばされただけでは後のジョブを走らせない。
// そのため test-summary は always に近い条件で起き、このスクリプトが success / skipped の期待を自分で判定する。
//
//   NEEDS_JSON='{"decision-ledger":{"result":"success"}}' GITHUB_EVENT_NAME=pull_request node scripts/ci-summary.mjs
//
// PR では速い検査（decision-ledger・test-pr・ui）だけが通ったことを確かめ、重いジョブが skipped であることも確かめる。
// merge_group・push（integ/* と α のタグ）・workflow_dispatch では、その逆に全部の重いジョブが通り、PR 専用の test-pr が skipped であることを確かめる。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const QUICK_SUCCESS_JOBS = Object.freeze(['decision-ledger', 'test-pr', 'ui']);
export const FULL_SUCCESS_JOBS = Object.freeze(['decision-ledger', 'test', 'safe-storage', 'ui', 'browser', 'windows-revert', 'windows-forward']);
export const QUICK_SKIPPED_JOBS = Object.freeze(['test', 'safe-storage', 'browser', 'windows-revert', 'windows-forward']);
export const FULL_SKIPPED_JOBS = Object.freeze(['test-pr']);
export const FULL_EVENTS = Object.freeze(['push', 'merge_group', 'workflow_dispatch']);

function resultOf(needs, name) {
  return needs?.[name]?.result ?? 'missing';
}

/** needs（GitHub Actions の toJSON(needs) を parse したもの）を検査する。失敗の理由の配列を返す。 */
export function evaluateNeeds({ eventName, needs }) {
  if (eventName === 'pull_request') {
    const failures = [];
    for (const name of QUICK_SUCCESS_JOBS) {
      const result = resultOf(needs, name);
      if (result !== 'success') failures.push(`${name}: expected success, got ${result}`);
    }
    for (const name of QUICK_SKIPPED_JOBS) {
      const result = resultOf(needs, name);
      if (result !== 'skipped') failures.push(`${name}: expected skipped in pull_request, got ${result}`);
    }
    return failures;
  }
  if (FULL_EVENTS.includes(eventName)) {
    const failures = [];
    for (const name of FULL_SUCCESS_JOBS) {
      const result = resultOf(needs, name);
      if (result !== 'success') failures.push(`${name}: expected success, got ${result}`);
    }
    for (const name of FULL_SKIPPED_JOBS) {
      const result = resultOf(needs, name);
      if (result !== 'skipped') failures.push(`${name}: expected skipped in ${eventName}, got ${result}`);
    }
    return failures;
  }
  return [`unsupported event: ${eventName || 'missing'}`];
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
  console.log(eventName === 'pull_request'
    ? 'ci-summary: decision-ledger、test-pr、ui が通り、重いジョブは PR では飛ばされた'
    : `ci-summary: ${eventName} の全部のジョブが通り、PR 専用の test-pr は飛ばされた`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    main();
  } catch (err) {
    console.error(`ci-summary: ${err.message}`);
    process.exitCode = 2;
  }
}
