// Claude の実行ファイルの切り替え: 設定を変えたときに呼ぶ restartExecutable がモデル一覧の目印・キャッシュを捨て、
// TTL の中でも新しい実行ファイルの一覧を引き直すこと。実際の CLI・LLM は呼ばない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backend as claude, setClaudeSdkForTest } from '../../core/backends/claude.mjs';

export const name = 'claude-cli-switch';
export const title = 'Claude の実行ファイルの切り替え: パスが変わったらモデル一覧を引き直す';

export default async function (t) {
  const sel = claude.cliSelection;
  t.ok('prefKey は claudeCliPath', sel.prefKey === 'claudeCliPath', sel.prefKey);
  t.ok('Claude は走っている会話を待つ保留を持たない（deferSwitch: false）', sel.deferSwitch === false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-cli-switch-'));
  try {
    const exe1 = path.join(dir, 'claude-1');
    const exe2 = path.join(dir, 'claude-2');
    fs.writeFileSync(exe1, 'one');
    fs.writeFileSync(exe2, 'two');
    let current = exe1;
    let probes = 0;
    const restore = setClaudeSdkForTest({
      executable: () => current,
      cliSigThrottleMs: 60_000,   // 通常は数秒間引く。切り替えの直後は間引かずに引き直す
      probe: async () => { probes++; return { rows: [{ value: probes === 1 ? 'claude-old' : 'claude-opus-5-5', resolvedModel: 'x', description: 'x' }], efforts: {}, applied: true }; },
    });
    try {
      let models = await claude.models(process.cwd());
      t.ok('初回は古い実行ファイルの一覧を引く', probes === 1 && Object.hasOwn(models, 'claude-old'), Object.keys(models).join(','));
      current = exe2;
      await claude.restartExecutable();
      models = await claude.models(process.cwd());
      t.ok('切り替えの直後は間引きの時間内でも新しい実行ファイルの一覧を引く', probes === 2 && Object.hasOwn(models, 'claude-opus-5-5'), Object.keys(models).join(','));
    } finally { restore(); }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
