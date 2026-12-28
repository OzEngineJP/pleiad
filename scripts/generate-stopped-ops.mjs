// 止まっているクラウドの扱いのうち、web/ が core/ を読めないために写して持つ 2 つを作る。
//   1. web/stopped-ops.generated.mjs … 各 op の whenStopped（core/ops の defineOp）。実行時の正本は defineOp の欄のまま
//   2. web/stopped-agents.generated.mjs … クラウドのホストが agents.list で返す一覧（正本は core/backends の describeBackends）。
//      止まっているクラウドは agents.list を答えられないので、起きている時と同じ形の一覧をここから返す（エージェントの名前・能力を web に二重に書かない）
// 生成ファイルは編集元と同じコミットに含める。
// 使い方: node scripts/generate-stopped-ops.mjs（--check は古ければ失敗する。tests/unit/stopped-ops.mjs が同じ確認をする）
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { treatmentsIn } from '../web/stopped-when.mjs';

const targets = {
  ops: new URL('../web/stopped-ops.generated.mjs', import.meta.url),
  agents: new URL('../web/stopped-agents.generated.mjs', import.meta.url),
};
const banner = '// 生成ファイル。直さない。node scripts/generate-stopped-ops.mjs で、core/ops の defineOp の whenStopped から作る。\n';
const agentsBanner = '// 生成ファイル。直さない。node scripts/generate-stopped-ops.mjs で、クラウドのホストの describeBackends（core/backends）から作る。\n'
  + '// 止まっているクラウドの agents.list の答え（起きている時と同じ形）。\n';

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
  const queries = (await uiOps()).filter((op) => op.risk === 'read' && !op.riskOf && treatmentsIn(op.whenStopped).includes('wake'));
  return `${banner}export const STOPPED_OPS = {\n${lines.join('\n')}\n};\n`
    + `// 起こす扱いのうち、読むだけの op（画面の読み直しでも呼ばれる）\nexport const WAKING_QUERIES = [\n${queries.map((op) => `  '${op.id}',\n`).join('')}];\n`;
}

/** クラウドのホストの agents.list と同じ一覧を作る。PLEIAD_KIND は読み込み時に 1 度だけ読まれるので、別のプロセスで作る */
export function cloudAgents() {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('./describe-cloud-agents.mjs', import.meta.url))],
    { encoding: 'utf8', env: { ...process.env, PLEIAD_KIND: 'cloud' }, maxBuffer: 16 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`describe-cloud-agents failed: ${run.stderr || run.error?.message || run.status}`);
  return JSON.parse(run.stdout);
}

export function stoppedAgentsSource() {
  return `${agentsBanner}export const STOPPED_CLOUD_AGENTS = ${JSON.stringify(cloudAgents(), null, 2)};\n`;
}

export async function generateStoppedOps({ check = false } = {}) {
  let changed = false;
  for (const [key, source] of [['ops', await stoppedOpsSource()], ['agents', stoppedAgentsSource()]]) {
    const path = fileURLToPath(targets[key]);
    const current = existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : null;
    if (current === source) continue;
    if (check) throw new Error(`web/stopped-${key}.generated.mjs is out of date. Run node scripts/generate-stopped-ops.mjs.`);
    writeFileSync(path, source);
    changed = true;
  }
  return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const changed = await generateStoppedOps({ check: process.argv.includes('--check') });
  console.log(changed ? 'updated web/stopped-*.generated.mjs' : 'web/stopped-*.generated.mjs is up to date');
}
