// push 前のフック（.githooks/pre-push）: このリポジトリの core.hooksPath=.githooks が、PC 全体（global）の core.hooksPath の pre-push を
// 隠さないよう、あれば同じ引数・標準入力で引き継ぎ、その終了コードを返す。一時のリポジトリと bare の push 先（本物の push 先は要らない）、
// GIT_CONFIG_GLOBAL で指す一時の global 設定と偽の global pre-push で、
//   - 引き継ぐ: 偽の pre-push が引数（push 先の名前と URL）・標準入力（push する ref の一覧）を受けて走る
//   - 止める: それが 1 を返すと push が止まる（push 先は動かない）
//   - 往復しない: 偽の pre-push が、検査のあとでリポジトリ本来の pre-push へ引き継ぎ直しても、global へ戻らない（1 回だけ走る）
//   - 通す: global の設定が無い・global の hooksPath に pre-push が無い・global の hooksPath がこのリポジトリのフック自身
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../lib/server.mjs';

export const name = 'pre-push-hook';
export const title = 'push 前のフック: global の pre-push があれば引数・標準入力ごと引き継いで終了コードを返し、往復せず、無ければ通す';

const fake = `#!/bin/sh
n=$(cat "$FAKE_DIR/count" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "$FAKE_DIR/count"
[ "$n" -gt 3 ] && exit 99
printf '%s\\n' "$@" > "$FAKE_DIR/args"
cat > "$FAKE_DIR/stdin"
echo "\${PLEIAD_GLOBAL_PRE_PUSH-unset}" > "$FAKE_DIR/mark"
case "$(cat "$FAKE_DIR/mode")" in
  fail) exit 1 ;;
  handoff)
    # pushguard と同じ: 検査のあと、リポジトリ本来の pre-push へ同じ引数・標準入力で引き継ぐ
    repo=$(GIT_CONFIG_GLOBAL=/dev/null git rev-parse --path-format=absolute --git-path hooks)
    "$repo/pre-push" "$@" < "$FAKE_DIR/stdin"
    exit $?
    ;;
esac
exit 0
`;

export default async function (t) {
  const hookSrc = path.join(ROOT, '.githooks', 'pre-push');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-pre-push-'));
  try {
    const fwd = (p) => p.replace(/\\/g, '/');
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
    for (const k of Object.keys(env)) if (/^(GIT_(DIR|WORK_TREE|INDEX_FILE|CONFIG_GLOBAL)|PLEIAD_GLOBAL_PRE_PUSH)$/.test(k)) delete env[k];
    const globalConfig = path.join(tmp, 'global.gitconfig');
    const ghooks = fwd(path.join(tmp, 'ghooks'));
    const fakeDir = fwd(path.join(tmp, 'fake'));
    fs.mkdirSync(ghooks);
    fs.mkdirSync(fakeDir);
    const sh = (args, cwd, extra = {}) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...env, GIT_CONFIG_GLOBAL: globalConfig, FAKE_DIR: fakeDir, ...extra }, windowsHide: true });
      return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, stdout: String(r.stdout ?? '').trim() };
    };
    const git = (cwd, ...args) => { const r = sh(args, cwd); if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`); return r.stdout; };
    const fakeRead = (file) => { try { return fs.readFileSync(`${fakeDir}/${file}`, 'utf8'); } catch { return null; } };
    const fakeReset = (mode) => {
      for (const f of ['count', 'args', 'stdin', 'mark']) fs.rmSync(`${fakeDir}/${f}`, { force: true });
      fs.writeFileSync(`${fakeDir}/mode`, mode);
    };
    const setGlobal = (hooksPath) => fs.writeFileSync(globalConfig, hooksPath == null ? '' : `[core]\n\thooksPath = ${hooksPath}\n`);

    t.ok('フックは LF の POSIX sh で、実行できる印と .gitattributes の LF 固定が付いている', (() => {
      const text = fs.readFileSync(hookSrc, 'utf8');
      const mode = git(ROOT, 'ls-files', '-s', '.githooks/pre-push').split(/\s+/)[0];
      const attrs = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
      return text.startsWith('#!/bin/sh\n') && !text.includes('\r') && mode === '100755' && /^\.githooks\/pre-push text eol=lf$/m.test(attrs);
    })());
    t.ok('フックのファイルに個人のパス・ユーザー名・メールを書かない', !/[A-Za-z]:[\\/]|\/Users\/|\/home\/|[\w.+-]+@[\w-]+\./.test(fs.readFileSync(hookSrc, 'utf8')));

    const remote = path.join(tmp, 'remote.git');
    const work = path.join(tmp, 'work');
    fs.mkdirSync(remote);
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    fs.mkdirSync(work);
    git(work, 'init', '-q', '-b', 'main');
    for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.com'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(work, 'config', k, v);
    fs.mkdirSync(path.join(work, '.githooks'));
    // 本物と同じ LF のまま写す（CRLF だと sh が読めない）
    fs.writeFileSync(path.join(work, '.githooks', 'pre-push'), fs.readFileSync(hookSrc, 'utf8').replace(/\r\n/g, '\n'), { mode: 0o755 });
    git(work, 'config', 'core.hooksPath', '.githooks');
    git(work, 'remote', 'add', 'origin', remote);
    let n = 0;
    const commit = () => { fs.writeFileSync(path.join(work, 'f.txt'), `${++n}\n`); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', `c${n}`); return git(work, 'rev-parse', 'HEAD'); };
    const remoteTopic = () => sh(['rev-parse', '--verify', '-q', 'refs/heads/topic'], remote).stdout;
    const push = () => sh(['push', 'origin', 'HEAD:refs/heads/topic'], work);

    fs.writeFileSync(`${ghooks}/pre-push`, fake, { mode: 0o755 });
    setGlobal(ghooks);

    // (a) 引き継ぐ: 引数と標準入力が届く
    fakeReset('ok');
    const c1 = commit();
    {
      const r = push();
      const args = (fakeRead('args') ?? '').split('\n');
      const stdin = fakeRead('stdin') ?? '';
      t.ok('global の pre-push が走り、push は通る', r.code === 0 && remoteTopic() === c1 && fakeRead('count')?.trim() === '1', r.out);
      t.ok('引数（push 先の名前と URL）がそのまま届く', args[0] === 'origin' && args[1]?.replace(/\\/g, '/').endsWith('remote.git'), JSON.stringify(args));
      t.ok('標準入力（push する ref の一覧）がそのまま届く', stdin.startsWith('HEAD ' + c1 + ' refs/heads/topic '), stdin);
      t.ok('global へ引き継ぐときは印（PLEIAD_GLOBAL_PRE_PUSH=1）を立てる', fakeRead('mark')?.trim() === '1');
    }

    // (b) 止める: 1 を返すと push は止まる
    fakeReset('fail');
    const c2 = commit();
    {
      const r = push();
      t.ok('global の pre-push が 1 を返すと push が止まる（push 先は動かない）', r.code !== 0 && remoteTopic() === c1 && fakeRead('count')?.trim() === '1', r.out);
    }

    // (c) 往復しない: pushguard と同じく、検査のあとでリポジトリ本来の pre-push へ引き継ぎ直す
    fakeReset('handoff');
    {
      const r = push();
      t.ok('global がリポジトリ本来の pre-push へ引き継ぎ直しても往復せず、global は 1 回だけ走って push は通る', r.code === 0 && remoteTopic() === c2 && fakeRead('count')?.trim() === '1', r.out);
      t.ok('引き継ぎ直しでも、リポジトリ本来の pre-push には印が立ったまま届く（global へ戻らない）', fakeRead('mark')?.trim() === '1');
    }

    // (d) 通す: global の設定が無い・pre-push が無い・自分自身
    const c3 = commit();
    fakeReset('fail');
    setGlobal(null);
    {
      const r = push();
      t.ok('global の core.hooksPath が無ければ何もせず通る', r.code === 0 && remoteTopic() === c3 && fakeRead('count') === null, r.out);
    }
    const c4 = commit();
    fs.mkdirSync(path.join(tmp, 'empty-hooks'));
    setGlobal(fwd(path.join(tmp, 'empty-hooks')));
    {
      const r = push();
      t.ok('global の hooksPath に pre-push が無ければ通る', r.code === 0 && remoteTopic() === c4 && fakeRead('count') === null, r.out);
    }
    const c5 = commit();
    setGlobal(fwd(path.join(work, '.githooks')));
    {
      const r = push();
      t.ok('global の hooksPath がこのリポジトリのフック自身なら、自分を呼び直さず通る', r.code === 0 && remoteTopic() === c5 && fakeRead('count') === null, r.out);
    }
    const c6 = commit();
    fs.rmSync(globalConfig);
    {
      const r = push();
      t.ok('global の設定ファイルそのものが無くても通る', r.code === 0 && remoteTopic() === c6 && fakeRead('count') === null, r.out);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
