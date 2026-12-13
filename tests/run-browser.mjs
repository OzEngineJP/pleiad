// node tests/run-browser.mjs 1/8 または node tests/run-browser.mjs mobile-boot.cjs
import './lib/source-read-guard.cjs';
import { spawnSync } from 'node:child_process';
import weights from './browser-ci.json' with { type: 'json' };

const suites = {
  'motion-switch.mjs': 'motion-switch-browser',
  'right-panel-tabs.mjs': 'right-panel-tabs',
  'browser-pages.cjs': 'browser-pages',
  'chrome-downloads.cjs': 'chrome-downloads-ui',
};

function select(arg) {
  if (Object.hasOwn(weights, arg)) return [arg];
  const [index, count] = arg.split('/').map(Number);
  if (!(index >= 1 && index <= count && count <= Object.keys(weights).length)) throw Error(arg);
  const groups = Array.from({ length: count }, () => ({ seconds: 0, files: [] }));
  for (const file of Object.keys(weights).sort((a, b) => weights[b] - weights[a])) {
    const group = groups.reduce((a, b) => a.seconds <= b.seconds ? a : b);
    group.seconds += weights[file];
    group.files.push(file);
  }
  return groups[index - 1].files;
}

for (const file of select(process.argv[2])) {
  const suite = suites[file];
  const direct = file.endsWith('.mjs') || ['remote-other-plus.cjs', 'pleiad-agent-picker.cjs'].includes(file);
  const args = suite ? ['tests/run.mjs', '--jobs', '1', suite]
    : direct ? ['tests/browser/' + file] : ['tests/lib/run-browser-case.mjs', file];
  console.log('::group::' + file);
  const start = Date.now();
  const result = spawnSync(process.execPath, args, {
    stdio: 'inherit', timeout: 480_000,
    env: { PW_CORE: 'playwright-core', PLAYWRIGHT_MODULE: 'playwright-core', SHOTS_DIR: 'temporary/screenshots',
      ...process.env, ...(suite && { B1_BROWSER_TEST: '1', BROWSER_PAGES_TEST: '1' }) },
  });
  console.log('::endgroup::');
  console.log(file, Date.now() - start, 'ms');
  if (result.status !== 0) {
    console.error('::error::' + file, result.error ?? result.signal ?? result.status);
    process.exitCode = 1;
  }
}
