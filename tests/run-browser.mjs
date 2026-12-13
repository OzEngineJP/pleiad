// node tests/run-browser.mjs [--list pr] [--dry-run] 1/4 または node tests/run-browser.mjs <ファイル名>
import './lib/source-read-guard.cjs';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import ci from './browser-ci.json' with { type: 'json' };
import pr from './browser-pr.json' with { type: 'json' };

const { values, positionals } = parseArgs({
  options: { list: { type: 'string', default: 'ci' }, 'dry-run': { type: 'boolean' } },
  allowPositionals: true,
});
if (!['ci', 'pr'].includes(values.list) || positionals.length !== 1) {
  throw Error('Expected [--list ci|pr] [--dry-run] <shard or file>');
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

for (const file of selected) {
  const { suite, node, env, agentBrowser } = weights[file];
  const direct = node || file.endsWith('.mjs');
  const session = agentBrowser && process.env.CI ? 'ci-' + file.split('.')[0] : null;
  const args = suite ? ['tests/run.mjs', '--jobs', '1', suite]
    : direct ? ['tests/browser/' + file] : ['tests/lib/run-browser-case.mjs', file];
  console.log('::group::' + file);
  const start = Date.now();
  const result = spawnSync(process.execPath, args, {
    stdio: 'inherit', timeout: 480_000,
    env: { PW_CORE: 'playwright-core', PLAYWRIGHT_MODULE: 'playwright-core', SHOTS_DIR: 'temporary/screenshots',
      ...process.env, ...env, ...(session && { AGENT_BROWSER_SESSION: session }) },
  });
  if (session) spawnSync('agent-browser', ['--session', session, 'close'], { timeout: 15_000 });
  console.log('::endgroup::');
  console.log(file, Date.now() - start, 'ms');
  if (result.status !== 0) {
    console.error('::error::' + file, result.error ?? result.signal ?? result.status);
    process.exitCode = 1;
  }
}
