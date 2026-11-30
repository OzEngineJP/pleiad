// 実データ（データ置き場）の写しを作る。測る・画面を見るために、実データを汚さず・本物の接続を追い出さずに立てるための道具。
//
//   node scripts/copy-data-dir.mjs <写し先> [--source <元>] [--keep-tasks] [--light]
//
// 元は既定で AGENT_HOST_DATA、無ければ ~/.agent-host。**元は読むだけ**（DB は読み取り専用の接続で VACUUM INTO する。
// 動いているサーバーの DB のファイルをそのままコピーしない。WAL に未反映の分が -wal にあり、途中の写しは壊れる）。
//   写さないもの: remote/（同じホストの鍵で中継へつなぎ、本物のホストの接続を追い出す）・名前に secret を含むもの（秘密の値。下の isSecret）・
//                 *.lock・pleiad.lock*（データ置き場のロック）・control.json（接続情報）・search-index.db（検索の索引。写した先で作り直す。ADR 0349）・
//                 worktrees.json（worktree の台帳。下の skipFile）・devin/mcp-off-kept/（Devin の設定・認証情報の控え。下の SKIP_PATHS）
//   --keep-tasks  写しの agent_tasks（委譲のタスク）を残す。既定は空にする（委譲の続きを走らせない）。
//                 委譲のタスクが載る送信量（running など）を測るときだけ使う
//   --light       conversations/（会話の本文）・handoff-*.json・uploads/・presents/ などの大きなものを写さない（移行や 1 回の更新の時間を測るだけなら要らない）
// 写しには会話の中身が入る。測り終えたら消すこと。写し先は temporary/ の下に置く（コミットしない）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const dst = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--source');
if (!dst) { console.error('usage: node scripts/copy-data-dir.mjs <destination> [--source <dir>] [--keep-tasks] [--light]'); process.exit(2); }
const src = path.resolve(option('--source') ?? process.env.AGENT_HOST_DATA ?? path.join(os.homedir(), '.agent-host'));
const out = path.resolve(dst);
if (out === src || out.startsWith(src + path.sep) || src.startsWith(out + path.sep)) throw new Error('destination must be a separate directory (not inside or around the source)');
if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`destination is not empty: ${out}`);
fs.mkdirSync(out, { recursive: true });

const WORKSPACE_ATTACHMENTS = 'workspace-attachments';
const SKIP_DIRS = new Set(['remote', WORKSPACE_ATTACHMENTS]);
// 秘密の値の置き場は、名前に secret を含むものを階層を問わずすべて写さない（大小を区別しない。ファイルもフォルダーも）。
// 以前は `*-secrets.json` の形だけを除いていて、秘密情報と変数の値（secret-values.json。ADR 0217）がその形に当たらず写っていた。
// 名前を 1 つずつ挙げるやり方は、次に足される秘密の置き場（名前の形が違うもの・書きかけの .tmp）を黙って写す。広く除けば、
// 外れたときに起きるのは「写しに無害なファイルが 1 つ足りない」だけで、秘密が漏れる向きには外れない（写しは画面と測定にしか使わない）
const isSecret = name => /secret/i.test(name);
// 場所で除くフォルダー（データ置き場からの相対。区切りは /）。devin/mcp-off-kept は、Devin の写しの置き場から本物へ運べなかった・置き換える前の
// 設定と認証情報（credentials.toml など）の控えで、名前に secret を含まなくても秘密を含みうる（ADR 0336）
const SKIP_PATHS = new Set(['devin/mcp-off-kept']);
const LIGHT_SKIP_DIRS = new Set(['conversations', 'uploads', 'presents', 'context-snapshots', 'agent-browser', 'claude-login-tmp', 'mcp-locks', 'computer-use', 'antigravity', 'claude-usage', 'run', 'hooks-runtime']);
// worktree の台帳は写さない。写すと、写しで立てたサーバーが起動の後の整理（core/worktrees.mjs の reconcile・sweep）で本物のリポジトリの
// worktree を自分のものとして片付けに行く（git worktree prune・取り込み済みのブランチの削除・変更の無い worktree の削除。2026-10-18 に起きた）
const skipFile = name => isSecret(name) || /\.lock$/.test(name) || /^pleiad\.lock/.test(name) || name === 'control.json' || name === 'worktrees.json' || /^(pleiad\.db|search-index\.db)(-wal|-shm)?$/.test(name)
  || (flag('--light') && name.startsWith('handoff-')) || (!flag('--keep-tasks') && name === 'agent-tasks.json');
let files = 0, bytes = 0;
function copyDir(from, to, rel = '') {
  const top = rel === '';
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name), target = path.join(to, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      const at = top ? entry.name : `${rel}/${entry.name}`;
      if (isSecret(entry.name) || SKIP_PATHS.has(at.toLowerCase())) continue;
      if (top && (SKIP_DIRS.has(entry.name) || (flag('--light') && LIGHT_SKIP_DIRS.has(entry.name)))) continue;
      copyDir(source, target, at);
    } else if (entry.isFile() && !skipFile(entry.name)) {
      fs.copyFileSync(source, target);
      files++; bytes += fs.statSync(target).size;
    }
  }
}
copyDir(src, out);

// DB は読み取り専用の接続で VACUUM INTO する（node:sqlite の警告は、この 1 回の読み込みの間だけ捨てる）
const dbFile = path.join(src, 'pleiad.db');
if (fs.existsSync(dbFile)) {
  const original = process.emitWarning;
  process.emitWarning = function (warning, ...rest) { return /SQLite/i.test(String(warning?.message ?? warning)) ? undefined : original.call(this, warning, ...rest); };
  let sqlite;
  try { sqlite = createRequire(import.meta.url)('node:sqlite'); } finally { process.emitWarning = original; }
  const reader = new sqlite.DatabaseSync(dbFile, { readOnly: true });
  try {
    reader.exec(`VACUUM INTO '${path.join(out, 'pleiad.db').replaceAll("'", "''")}'`);
  } finally { reader.close(); }
  const copy = new sqlite.DatabaseSync(path.join(out, 'pleiad.db'));
  try {
    if (!flag('--keep-tasks')) copy.exec('DELETE FROM agent_tasks');
    if (copy.prepare("SELECT 1 FROM sqlite_master WHERE name = 'workspace_attachments'").get()) {
      // Files are immutable and installed before their manifest is committed.
      for (const { digest, size } of copy.prepare('SELECT DISTINCT digest, size FROM workspace_attachments').iterate()) {
        if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid workspace attachment digest');
        const name = path.join(src, WORKSPACE_ATTACHMENTS, digest);
        if (!fs.lstatSync(name).isFile()) throw new Error('Invalid workspace attachment file');
        const content = fs.readFileSync(name);
        if (content.length !== size || createHash('sha256').update(content).digest('hex') !== digest) {
          throw new Error('Damaged workspace attachment');
        }
        const dir = path.join(out, WORKSPACE_ATTACHMENTS);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, digest), content);
        files++; bytes += size;
      }
    }
  } finally { copy.close(); }
  bytes += fs.statSync(path.join(out, 'pleiad.db')).size; files++;
}
console.log(JSON.stringify({ source: src, destination: out, files, bytes, keepTasks: flag('--keep-tasks'), light: flag('--light') }));
