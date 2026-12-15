// スレッドと空間モデルの画面試験（tests/browser/thread-deck.cjs）を、サーバーとブラウザーを立てて最後まで流す。PR・夜間の CI（test.yml の ui-thread-deck）と手元用。
// 中身は playwright-cli の run-code 用の式（.cjs）のままにして、ここでは rig の page と url を渡して呼ぶだけ。
// 実行: npm run build:web のあと node tests/browser/thread-deck.mjs
import '../lib/source-read-guard.cjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { startRig } from '../lib/child-modal-rig.mjs';

const source = fs.readFileSync(new URL('./thread-deck.cjs', import.meta.url), 'utf8');
const run = new Function(`return (${source}\n)`)();

// PLEIAD_FAKE_SLOW_STEER が無いと、止める・書き足しの検査が通らない
const rig = await startRig({
  tag: 'thread-deck',
  env: { PLEIAD_FAKE_USAGE: '1', PLEIAD_FAKE_SLOW_STEER: '1', PLEIAD_WORKTREES: 'off' },
  viewport: { width: 1280, height: 820 },
  executablePath: process.env.PW_CHROMIUM ?? null,
});
try {
  const results = await run(rig.page, { url: rig.url });
  assert(results.length > 0, 'no checks ran');
  assert.deepEqual(rig.pageErrors, []);
  console.log(`thread-deck: ${results.length} checks passed`);
} finally {
  await rig.close();
}
