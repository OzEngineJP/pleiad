// node tests/run-browser.mjs [--list pr] [--retry-failed 0|1] [--dry-run] 1/4 または node tests/run-browser.mjs <ファイル名>
// --retry-failed 1: 落ちたファイルだけを新しいプロセスで 1 回流し直し、通れば緑にする（tests/run.mjs の --retry-failed と同じ。CI 用）。
//   流し直しで通ったファイルは、ログ・::warning・GITHUB_STEP_SUMMARY に「流し直しで通った: <ファイル>」を必ず出す（揺れを後で直す記録）。
//   落ちたのが 3 本を超えるときは流し直さず赤にする。
import './lib/source-read-guard.cjs';
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import ci from './browser-ci.json' with { type: 'json' };
import pr from './browser-pr.json' with { type: 'json' };

const { values, positionals } = parseArgs({
  options: { list: { type: 'string', default: 'ci' }, 'retry-failed': { type: 'string', default: '0' }, 'dry-run': { type: 'boolean' } },
  allowPositionals: true,
});
const retryFailed = Number(values['retry-failed']);
if (!['ci', 'pr'].includes(values.list) || positionals.length !== 1 || !(retryFailed === 0 || retryFailed === 1)) {
  throw Error('Expected [--list ci|pr] [--retry-failed 0|1] [--dry-run] <shard or file>');
}
const weights = values.list === 'pr' ? pr : ci;
const seconds = file => weights[file].seconds ?? weights[file];

function select(arg) {
  if (Object.hasOwn(weights, arg)) return [arg];
  const [index, count] = arg.split('/').map(Number);
  if (!(index >= 1 && index <= count && count <= Object.keys(weights).length)) throw Error(arg);
  const groups = Array.from({ length: count }, () => ({ seconds: 0, files: [] }));
  for (const file of Object.keys(weights).sort((a, b) => seconds(b) - seconds(a))) {
    const group = groups.reduce((a, b) => a.seconds <= b.seconds ? a : b);
    group.seconds += seconds(file);
    group.files.push(file);
  }
  return groups[index - 1].files;
}

const selected = select(positionals[0]);
if (values['dry-run']) {
  console.log(selected.join('\n'));
  console.log(selected.reduce((sum, file) => sum + seconds(file), 0), 's');
  process.exit(0);
}

// 1 ファイルを新しいプロセスで 1 回流す。通れば null、落ちたら理由（status・signal・error）を返す
function runFile(file, attempt) {
  const { suite, node, env, agentBrowser } = weights[file];
  const direct = node || file.endsWith('.mjs');
  const session = agentBrowser && process.env.CI ? 'ci-' + file.split('.')[0] : null;
  const args = suite ? ['tests/run.mjs', '--jobs', '1', suite]
    : direct ? ['tests/browser/' + file] : ['tests/lib/run-browser-case.mjs', file];
  console.log('::group::' + file + (attempt > 1 ? '（流し直し）' : ''));
  const start = Date.now();
  const result = spawnSync(process.execPath, args, {
    stdio: 'inherit', timeout: 480_000,
    env: { PW_CORE: 'playwright-core', PLAYWRIGHT_MODULE: 'playwright-core', SHOTS_DIR: 'temporary/screenshots',
      ...process.env, ...env, ...(session && { AGENT_BROWSER_SESSION: session }) },
  });
  if (session) spawnSync('agent-browser', ['--session', session, 'close'], { timeout: 15_000 });
  console.log('::endgroup::');
  console.log(file, Date.now() - start, 'ms');
  if (result.status === 0) return null;
  return { reason: String(result.error ?? result.signal ?? result.status), timedOut: result.error?.code === 'ETIMEDOUT' };
}

const failed = new Map();
for (const file of selected) {
  const failure = runFile(file, 1);
  if (failure) {
    console.error(file, '落ちた:', failure.reason);
    failed.set(file, failure);
  }
}

// --retry-failed 1: 全部を流した後、落ちたファイルだけを新しいプロセスで 1 回流し直す（tests/run.mjs と同じ考え方）。通れば緑にするが、流し直したことは必ず残す。
// 流し直さない（赤のまま）: 落ちたのが MAX_RETRY_FILES 本を超えるとき（起動できないなど全体の壊れ。倍の時間をかけない）／上限時間で止めたファイル（もう一度待つと、ジョブの時間切れになる）
const MAX_RETRY_FILES = 3;
const passedOnRetry = [];
if (retryFailed > 0 && failed.size > 0) {
  if (failed.size > MAX_RETRY_FILES) {
    console.error(`落ちたファイルが ${failed.size} 本（${MAX_RETRY_FILES} 本を超える）。全体の壊れとみなして流し直さない`);
  } else {
    const targets = [...failed].filter(([, failure]) => !failure.timedOut).map(([file]) => file);
    for (const [file, failure] of failed) if (failure.timedOut) console.error(file, '上限時間で止めたので流し直さない');
    if (targets.length) console.log(`\n══ 流し直し: 1 回目に落ちた ${targets.length} 本を、新しいプロセスで 1 回だけ走らせ直す（${targets.join(', ')}）`);
    for (const file of targets) {
      const again = runFile(file, 2);
      if (again) {
        console.error(file, '流し直しでも落ちた:', again.reason);
        failed.set(file, { ...failed.get(file), second: again.reason });
      } else {
        passedOnRetry.push({ file, first: failed.get(file).reason });
        failed.delete(file);
      }
    }
  }
}

for (const [file, failure] of failed) {
  console.error('::error::' + file, failure.reason);
  process.exitCode = 1;
}
if (passedOnRetry.length) {
  for (const { file, first } of passedOnRetry) console.log('流し直しで通った: ' + file + '（1 回目: ' + first + '。緑として扱っている）');
  if (process.env.GITHUB_ACTIONS === 'true') {
    const where = `${process.platform} / node ${process.version} / ${positionals[0]}`;
    for (const { file, first } of passedOnRetry) {
      console.log(`::warning title=ブラウザー試験を流し直した (${where})::流し直しで通った: ${file}（1 回目に落ちたが、流し直しで通った。緑として扱っている。1 回目: ${first}）`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      const md = [`### ブラウザー試験を流し直した（${where}）`, '', `1 回目に落ちたファイルだけを 1 回流し直し、通ったもの（**緑として扱っている**）: ${passedOnRetry.length} 本`, '',
        '| ファイル | 1 回目 |', '|---|---|', ...passedOnRetry.map(({ file, first }) => `| 流し直しで通った: ${file} | ${first.replace(/\|/g, '\\|')} |`), ''];
      try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n') + '\n'); } catch { /* まとめが書けなくても、注釈と端末の出力は残る */ }
    }
  }
}
