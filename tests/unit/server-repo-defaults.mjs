// フォルダーの範囲の設定（人が選んだもの）を、新しい会話の作成・送る前の場所替え・worktree の予約を通して確かめる。
// 送っただけでは記録しない（docs/specs/host.md「設定の範囲」）。前の版の送ったリポジトリの記憶は、移行でフォルダーの範囲へ移る。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'server-repo-defaults';
export const title = 'フォルダーの設定: 送っても記録しない・人が選んだ値・同じ場所と別の場所の優先順位・worktree の予約・前の版の記憶の移行';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });

export default async function(t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-repo-defaults-')));
  const a = path.join(tmp, 'a'), b = path.join(tmp, 'b'), plain = path.join(tmp, 'plain');
  // Git のリポジトリのキーは git が返す / 区切りのパス（Windows でも）。Git 管理外は path.resolve のまま
  const aKey = a.replaceAll('\\', '/'), bKey = b.replaceAll('\\', '/');
  await fs.mkdir(path.join(a, 'sub'), { recursive: true });
  await fs.mkdir(b);
  await fs.mkdir(plain);
  for (const dir of [a, b]) {
    git(dir, 'init', '-q', '-b', 'main');
    await fs.writeFile(path.join(dir, 'a.txt'), 'a\n');
    git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'first');
  }
  const server = await startServer({ dataDir: path.join(tmp, 'data'), env: { PLEIAD_BACKENDS: 'fake,codex', PLEIAD_WORKTREES: 'on',
    PLEIAD_CODEX_BIN: `node "${path.join(ROOT, 'tests/lib/fake-codex.mjs')}"` } });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const row = async id => (await c.cmd('listSessions')).find(s => s.id === id);
  const folders = async () => (await c.cmd('prefs')).scopes?.folders ?? {};
  const invoke = (op, args) => c.cmd('invoke', { op, args });
  const setAt = (folder, key, value, extra = {}) => invoke('settings.set', { key, value, scope: 'folder', folder, ...extra });
  try {
    const first = (await c.cmd('newSession', { backend: 'fake', cwd: a })).sessionId;
    await c.cmd('setTurnSettings', { sessionId: first, model: 'fast', effort: 'low', mode: 'auto' });
    await c.runTurn({ sessionId: first, prompt: 'echo:a' });
    const direct = path.join(tmp, 'direct');
    await fs.mkdir(direct);
    await c.runTurn({ backend: 'fake', cwd: direct, prompt: 'echo:direct' });
    const sent = await c.cmd('prefs');
    t.ok('送っただけではフォルダーに記録しない（会話から送る・送信時に会話を作る入口とも）',
      !Object.keys(sent.scopes?.folders ?? {}).length && !sent.repoDefaults?.[aKey] && !sent.repoDefaults?.[direct], JSON.stringify(sent.scopes?.folders));

    // 人がフォルダーで選ぶ。サブフォルダーを渡しても本体のリポジトリのキーへまとめ、エージェントごとの値はそのエージェントの行へ
    await setAt(a, 'backend', 'fake');
    await setAt(a, 'model', 'fast');
    await setAt(path.join(a, 'sub'), 'effort', 'low');
    await setAt(a, 'mode', 'auto');
    const rowA = (await folders())[aKey];
    t.ok('フォルダーの値は本体のリポジトリのキーで、エージェントの行に入る',
      rowA?.backend === 'fake' && rowA.backends?.fake?.model === 'fast' && rowA.backends.fake.effort === 'low' && rowA.backends.fake.mode === 'auto'
        && Object.keys(await folders()).length === 1, JSON.stringify(await folders()));
    const got = await invoke('settings.get', { key: 'model', scope: 'folder', folder: path.join(a, 'sub') });
    t.ok('フォルダーの範囲で読むと、値と出どころ（folder）', got.value === 'fast' && got.source === 'folder', JSON.stringify(got));
    const gotB = await invoke('settings.get', { key: 'model', scope: 'folder', folder: b });
    t.ok('値を持たないフォルダーは広い範囲から（出どころは folder 以外）', gotB.source !== 'folder', JSON.stringify(gotB));
    let refused = '';
    await setAt('relative/path', 'model', 'fast').catch(e => { refused = e.message; });
    t.ok('フォルダーは絶対パスだけ', /absolute/.test(refused), refused);
    refused = '';
    await invoke('settings.set', { key: 'worktree', value: true, scope: 'host' }).catch(e => { refused = e.message; });
    t.ok('フォルダーにしか置けない設定を別の範囲へは書けない', /scope/.test(refused), refused);

    const sub = (await c.cmd('newSession', { cwd: path.join(a, 'sub') })).sessionId;
    t.ok('同じリポジトリのサブフォルダーはフォルダーの設定を使う',
      (await row(sub)).backend === 'fake' && (await row(sub)).model === 'fast' && (await row(sub)).effort === 'low' && (await row(sub)).mode === 'auto',
      JSON.stringify(await row(sub)));

    const other = (await c.cmd('newSession', { backend: 'fake', cwd: b })).sessionId;
    await c.cmd('setTurnSettings', { sessionId: other, model: 'smart' });
    const cross = (await c.cmd('newSession', { sourceSessionId: other, cwd: a })).sessionId;
    t.ok('＋で別リポジトリへ移ると移動先のフォルダーの設定を優先', (await row(cross)).model === 'fast', (await row(cross)).model);
    const same = (await c.cmd('newSession', { sourceSessionId: other, cwd: b })).sessionId;
    t.ok('＋で同じリポジトリなら元の会話を継ぐ', (await row(same)).model === 'smart', (await row(same)).model);

    await setAt(b, 'model', 'smart', { backend: 'fake' });
    t.ok('エージェントを渡せば、フォルダーのエージェントが無くてもその行に書く', (await folders())[bKey]?.backends?.fake?.model === 'smart', JSON.stringify((await folders())[bKey]));
    await c.cmd('setTurnSettings', { sessionId: cross, model: 'fast' });
    await c.cmd('setTurnSettings', { sessionId: cross, cwd: b });
    t.ok('未送信の場所替えは手で選んだモデルを保持', (await row(cross)).nextSettings?.model === 'fast', JSON.stringify((await row(cross)).nextSettings));
    await c.cmd('setTurnSettings', { sessionId: sub, cwd: b });
    t.ok('未送信の場所替えは移動先のフォルダーの設定を使う', (await row(sub)).nextSettings?.model === 'smart', JSON.stringify((await row(sub)).nextSettings));

    // worktree の予約。worktree のパスを渡しても本体のリポジトリのキーへまとめる
    const split = await c.cmd('worktreeSplit', { sessionId: first, cwd: a });
    await setAt(split.cwd, 'worktree', true);
    t.ok('worktree のパスで選んでも本体のキーに入る', (await folders())[aKey]?.worktree === true && Object.keys(await folders()).length === 2,
      JSON.stringify(Object.keys(await folders())));
    await c.cmd('setTurnSettings', { sessionId: first, cwd: split.cwd });
    await c.runTurn({ sessionId: first, prompt: 'echo:worktree' });
    const pending = (await c.cmd('newSession', { cwd: a })).sessionId;
    t.ok('新しい会話は送る前に worktree を予約し、まだ作らない', (await row(pending)).worktreePending === true);
    await c.cmd('setTurnSettings', { sessionId: pending, worktreePending: false });
    t.ok('× でその会話の予定だけを外す', !(await row(pending)).worktreePending && (await folders())[aKey]?.worktree === true);
    await c.cmd('setTurnSettings', { sessionId: pending, cwd: b });
    await c.cmd('setTurnSettings', { sessionId: pending, cwd: a });
    t.ok('× で外した会話は場所を選び直しても予定を戻さない', !(await row(pending)).worktreePending);
    await c.runTurn({ sessionId: pending, prompt: 'echo:original' });
    t.ok('元の場所から送ってもフォルダーの設定は変えない', (await folders())[aKey]?.worktree === true);

    const reset = await invoke('settings.reset', { key: 'worktree', scope: 'folder', folder: a });
    t.ok('settings.reset でフォルダーの値を外すと既定に戻る', reset.changed === true && reset.value === false && reset.source !== 'folder'
      && (await folders())[aKey]?.worktree === undefined && (await folders())[aKey]?.backends?.fake?.model === 'fast', JSON.stringify(reset));
    const unreserved = (await c.cmd('newSession', { cwd: a })).sessionId;
    t.ok('外した後の新しい会話は worktree を予約しない', !(await row(unreserved)).worktreePending);
    await invoke('settings.reset', { key: 'model', scope: 'folder', folder: b, backend: 'fake' });
    t.ok('エージェントの行の最後の値を外すとフォルダーの行ごと消える', !(await folders())[bKey], JSON.stringify(await folders()));

    await setAt(plain, 'model', 'fast', { backend: 'fake' });
    t.ok('Git 管理外はフォルダー自身をキーにする', (await folders())[plain]?.backends?.fake?.model === 'fast', JSON.stringify(Object.keys(await folders())));
    const plainNew = (await c.cmd('newSession', { backend: 'fake', cwd: plain })).sessionId;
    t.ok('Git 管理外のフォルダーの新しい会話もその値を使う', (await row(plainNew)).model === 'fast');

    await setAt(b, 'backend', 'codex');
    const codexNew = (await c.cmd('newSession', { cwd: b })).sessionId;
    const codexSource = (await c.cmd('newSession', { backend: 'codex', cwd: b })).sessionId;
    const backToA = (await c.cmd('newSession', { sourceSessionId: codexSource, cwd: a })).sessionId;
    t.ok('フォルダーで選んだ backend を使い、＋で別リポジトリなら移動先の backend を選ぶ',
      (await row(codexNew)).backend === 'codex' && (await row(backToA)).backend === 'fake');
  } finally {
    c.close(); await server.stop();
  }

  // 前の版の送ったリポジトリの記憶（repoDefaults）は、起動の移行でフォルダーの範囲へ移る。記録の無い場所へ替えると全体の既定のエージェント
  // になる。引いた既定の承認モード・モデルが替えた先に無ければ替えた先の既定に戻す（送れなくしない）。手で選んだものは今までどおり断る
  const fresh = path.join(tmp, 'fresh');
  await fs.mkdir(fresh);
  const dataDir = path.join(tmp, 'data-fallback');
  await fs.mkdir(dataDir);
  await fs.writeFile(path.join(dataDir, 'prefs.json'), JSON.stringify({ backend: 'codex', mode: 'bypass', model: 'fast', backends: { fake: { mode: 'bypass' }, codex: { mode: 'bypass', model: 'no-such-model' } },
    repoDefaults: { [aKey]: { backend: 'fake', mode: 'bypass', model: 'fast' } } }));
  const server2 = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake,codex',
    PLEIAD_CODEX_BIN: `node "${path.join(ROOT, 'tests/lib/fake-codex.mjs')}"` } });
  const c2 = await open({ port: server2.port, token: server2.token, autoAllow: true });
  try {
    const migrated = await c2.cmd('prefs');
    t.ok('前の版の記憶はフォルダーの範囲へ移り、前の版のために repoDefaults も残す',
      migrated.scopes?.folders?.[aKey]?.backend === 'fake' && migrated.scopes.folders[aKey].backends?.fake?.mode === 'bypass'
        && migrated.repoDefaults?.[aKey]?.model === 'fast', JSON.stringify(migrated.scopes?.folders));
    const migratedGet = await c2.cmd('invoke', { op: 'settings.get', args: { key: 'model', scope: 'folder', folder: a } });
    t.ok('移った値（エージェントの行にだけある）も、フォルダーの範囲で読むと出どころは folder', migratedGet.value === 'fast' && migratedGet.source === 'folder', JSON.stringify(migratedGet));
    const s = (await c2.cmd('newSession', { cwd: a })).sessionId;
    t.ok('記録した場所の会話は記録のエージェント・承認モード', (await c2.cmd('listSessions')).find(r => r.id === s)?.mode === 'bypass');
    const next = await c2.cmd('setTurnSettings', { sessionId: s, cwd: fresh });
    t.ok('記録の無い場所へ替えたとき、替えた先に無い承認モード・モデルは既定（Codex の最初の ask・既定のモデル）に戻す',
      next?.backend === 'codex' && next.cwd === fresh && next.mode === 'ask' && next.model === '');
    let refused = '';
    await c2.cmd('setTurnSettings', { sessionId: s, cwd: a }).catch(() => {});
    await c2.cmd('setTurnSettings', { sessionId: s, cwd: fresh, mode: 'bypass' }).catch(e => { refused = e.message; });
    t.ok('手で選んだ承認モードが替えた先に無ければ断る', /承認モード|mode/i.test(refused));
  } finally {
    c2.close(); await server2.stop();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
