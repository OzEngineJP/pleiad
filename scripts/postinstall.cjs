// npm install / npm ci の後の初期化。どちらの失敗でもインストール自体を止めない。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { fixSpawnHelperMode } = require('./node-pty-mode.cjs');

fixSpawnHelperMode(path.join(__dirname, '..', 'node_modules'));

try {
  const root = path.resolve(__dirname, '..');
  const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (inside === 'true' && fs.existsSync(path.join(root, '.githooks'))) {
    execFileSync('git', ['config', 'core.hooksPath', '.githooks'], {
      cwd: root, stdio: ['ignore', 'ignore', 'ignore'],
    });
  }
} catch {
  // Git 管理外の展開・読み取り専用の環境・CI では、フックの設定だけでインストールを失敗させない。
}
