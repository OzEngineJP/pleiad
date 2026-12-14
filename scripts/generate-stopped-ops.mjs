// 各 op の whenStopped（core/ops の defineOp）を、web/ が読める形に写す。web/ の生のファイルは core/ を読めないため、
// 実行時の正本は defineOp の欄のまま、ここで web/stopped-ops.generated.mjs を作る（生成ファイルは編集元と同じコミットに含める）。
// 使い方: node scripts/generate-stopped-ops.mjs（--check は古ければ失敗する。tests/unit/stopped-ops.mjs が同じ確認をする）
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const target = new URL('../web/stopped-ops.generated.mjs', import.meta.url);
const banner = '// 生成ファイル。直さない。node scripts/generate-stopped-ops.mjs で、core/ops の defineOp の whenStopped から作る。\n';

// registry の読み込みは重いので、必要になるまで読まない
async function uiOps() {
  const { registry } = await import('../core/ops/index.mjs');
  const { probeOps } = await import('../core/ops/probe.mjs');
  // 検査用の op（fake バックエンドのテストだけが載せる）は画面に出ないので写さない
  const testOnly = new Set(probeOps.map((op) => op.id));
  return registry.ops.filter((op) => op.surfaces.ui === true && !testOnly.has(op.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** 生成する中身（試験からも使う） */
export async function stoppedOpsSource() {
  const lines = (await uiOps()).map((op) => `  '${op.id}': ${JSON.stringify(op.whenStopped).replace(/"/g, "'").replace(/'(\w+)':/g, '$1:')},`);
  return `${banner}export const STOPPED_OPS = {\n${lines.join('\n')}\n};\n`;
}

export async function generateStoppedOps({ check = false } = {}) {
  const source = await stoppedOpsSource();
  const path = fileURLToPath(target);
  const current = existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : null;
  if (current === source) return false;
  if (check) throw new Error('web/stopped-ops.generated.mjs is out of date. Run node scripts/generate-stopped-ops.mjs.');
  writeFileSync(path, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const changed = await generateStoppedOps({ check: process.argv.includes('--check') });
  console.log(changed ? 'updated web/stopped-ops.generated.mjs' : 'web/stopped-ops.generated.mjs is up to date');
}
