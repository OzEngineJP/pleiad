// 設定の版の行の［更新］（WS の cliUpdate → agents.updateCli）を server 越しに確かめる。
// 実行ファイルも公開中の版の問い合わせ先も偽物で、本物の claude・codex は起こさない。
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pathKey } from '../../core/cli-launcher.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { waitFor } from '../lib/holder-harness.mjs';
import { open } from '../lib/ws-client.mjs';
import { setUpdateMode, updateRuns, writeUpdatableCli } from '../lib/fake-updatable-cli.mjs';

export const name = 'server-cli-update';
export const title = 'CLI の更新: 重なっても 1 回だけ走り、状態を全部の画面へ流し、モデルの一覧を引き直させる。Codex は切り替え待ちに乗る';

// この PC に入っている本物より必ず新しい版にして、偽の方だけが選ばれるようにする
const OLD = '99.0.0';
const NEW = '99.0.1';
const WAIT = 20_000;

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-server-cli-update-')));
  const home = path.join(scratch, 'home');
  const claudeDir = path.join(scratch, 'claude-bin');
  const codexDir = path.join(scratch, 'codex-bin');
  const stateDir = path.join(scratch, 'codex-state');
  for (const dir of [home, stateDir]) await fs.mkdir(dir, { recursive: true });
  const fakeCodex = pathToFileURL(path.join(ROOT, 'tests', 'lib', 'fake-codex.mjs')).href;
  const claude = writeUpdatableCli(claudeDir, 'claude', OLD, NEW);
  writeUpdatableCli(codexDir, 'codex', OLD, NEW, fakeCodex);
  setUpdateMode(claudeDir, 'denied');
  setUpdateMode(codexDir, 'ok');

  let asked = 0;
  const registry = http.createServer((_req, res) => { asked++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ latest: NEW })); });
  await new Promise(resolve => registry.listen(0, '127.0.0.1', resolve));
  const env = {
    PLEIAD_BACKENDS: 'claude,codex', PLEIAD_CLI_PUBLISHED_REGISTRY: `http://127.0.0.1:${registry.address().port}`,
    HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    // Windows のストアにある実物は候補に含めない。
    LOCALAPPDATA: '', APPDATA: path.join(home, 'AppData', 'Roaming'),
    [pathKey(process.env)]: [claudeDir, codexDir].join(path.delimiter), PLEIAD_CODEX_BIN: '', PLEIAD_CLAUDE_BIN: '',
    FAKE_CODEX_LOG: path.join(scratch, 'fake-codex.jsonl'), FAKE_CODEX_STATE_DIR: stateDir,
  };
  const dataDir = path.join(scratch, 'data');
  let server = await startServer({ env, dataDir, timeoutMs: 30_000 });
  const clients = [];
  const connect = async () => { const c = await open({ port: server.port, token: server.token }); clients.push(c); return c; };
  const statusEvent = (backend, test) => (ev) => ev.type === 'cliSelection' && ev.backend === backend && ev.status && test(ev.status);
  try {
    const a = await connect(), b = await connect();
    // ---- 公開中の版は、設定もモデルの一覧も開かなくても起動時に取る
    const until = Date.now() + WAIT;
    while (asked < 2 && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));
    t.ok('起動時: 画面が何も頼まなくても、公開中の版を取りに行く', asked === 2, String(asked));
    let status = await a.cmd('cliSelectionStatus', { backend: 'claude' });
    if (!status.newerVersion) status = (await a.waitFor(statusEvent('claude', s => s.newerVersion), { ms: WAIT, from: 0 })).status;
    t.ok('古い版: 更新できると分かる', status.effective.version === OLD && status.newerVersion === NEW && status.update?.state === 'ready', JSON.stringify(status.update));

    // ---- 失敗（権限）
    status = await a.cmd('cliUpdate', { backend: 'claude' });
    t.ok('権限が無い: 分類と、公式の入れ直しのコマンドだけを返す', status.update?.state === 'denied' && /claude\.ai\/install/.test(status.update.command) && !JSON.stringify(status.update).includes('EACCES'), JSON.stringify(status.update));
    setUpdateMode(claudeDir, 'same');
    status = await a.cmd('cliUpdate', { backend: 'claude' });
    t.ok('正常に終わっても版が同じ: 失敗と、自分で打つコマンド', status.update?.state === 'failed' && status.update.command === 'claude update', JSON.stringify(status.update));

    // ---- 二度押し・別の画面からの同時の操作
    setUpdateMode(claudeDir, 'wait');
    const before = updateRuns(claudeDir).length, fromA = a.mark(), fromB = b.mark();
    const pressed = [a.cmd('cliUpdate', { backend: 'claude' }), a.cmd('cliUpdate', { backend: 'claude' }), b.cmd('cliUpdate', { backend: 'claude' })];
    await b.waitFor(statusEvent('claude', s => s.update?.state === 'running'), { ms: WAIT, from: fromB });
    t.ok('更新中は、押していない画面にも出る', true);
    await waitFor(() => updateRuns(claudeDir).length > before);
    await fs.unlink(claude);
    try {
      const during = await b.cmd('cliSelectionStatus', { backend: 'claude' });
      const auth = await b.cmd('authStatus', { backend: 'claude', probe: true });
      const setup = await b.cmd('onboardingStatus');
      t.ok('入れ替え中も更新前の版を返す', during.effective?.version === OLD);
      t.ok('入れ替え中も認証の確認で未インストールにしない', auth.installed === true);
      t.ok('入れ替え中もセットアップではインストール済み', setup.agents.find(x => x.id === 'claude')?.installed === true);
    } finally {
      await fs.writeFile(path.join(claudeDir, 'go'), '');
    }
    const results = await Promise.all(pressed);
    t.ok('重なった操作: 1 回だけ走り、全部が同じ結果を受け取る', updateRuns(claudeDir).length === before + 1 && results.every(r => r.effective.version === NEW && r.update === null && r.newerVersion === null),
      JSON.stringify({ runs: updateRuns(claudeDir).length - before, results: results.map(r => r.update) }));
    await b.waitFor(statusEvent('claude', s => s.effective?.version === NEW && s.update === null), { ms: WAIT, from: fromB });
    t.ok('終わり: 押していない画面にも新しい版が届く', true);
    t.ok('終わり: モデルの一覧を引き直す知らせが流れる', a.since(fromA).some(ev => ev.type === 'claudeAccountsChanged'));
    await a.cmd('cliUpdate', { backend: 'claude' });
    t.ok('古くないとき: 押されても走らせない', updateRuns(claudeDir).length === before + 1);

    // ---- 画面から渡したコマンド・パス・引数は使わない
    writeUpdatableCli(claudeDir, 'claude', OLD, NEW);
    await a.cmd('cliUpdate', { backend: 'claude', path: 'other', args: ['install'], command: 'other' });
    t.ok('余分な引数: 走るのは update だけ', JSON.stringify(updateRuns(claudeDir).at(-1).args) === '["update"]');
    const unknown = await a.cmd('cliUpdate', { backend: 'fake' }).then(() => null, error => error);
    t.ok('更新の仕方を持たないエージェント: 断る', unknown !== null);

    // ---- Codex: 動いている app-server に裏の端末があるので、新しい版への切り替えは待つ
    const first = await a.runTurn({ prompt: 'bgterm first', sessionId: null, cwd: ROOT, backend: 'codex', mode: 'auto' }, { ms: WAIT });
    t.ok('Codex の会話が終わる', first.outcome === 'ok', JSON.stringify({ outcome: first.outcome, error: first.error }));
    status = await a.cmd('cliUpdate', { backend: 'codex' });
    t.ok('Codex: 版は上がり、動いている app-server の切り替えは待つ', status.effective.version === NEW && status.update === null && status.pending?.automatic === true && status.runningExecutable?.version === OLD,
      JSON.stringify({ effective: status.effective, pending: status.pending, running: status.runningExecutable }));

    // ---- 手で選んだ実行ファイル（自動の判定には載らない）でも、切り替え待ちに乗る
    await a.cmd('cliSelectionSwitchNow', { backend: 'codex' });
    const codex = writeUpdatableCli(codexDir, 'codex', OLD, NEW, fakeCodex);
    await a.cmd('cliSelectionSelect', { backend: 'codex', path: codex });
    await a.runTurn({ prompt: 'bgterm second', sessionId: null, cwd: ROOT, backend: 'codex', mode: 'auto' }, { ms: WAIT });
    status = await a.cmd('cliSelectionStatus', { backend: 'codex' });
    t.ok('手で選んだ古い版で動いている', status.mode === 'custom' && status.effective.version === OLD && Boolean(status.runningExecutable?.path), JSON.stringify({ mode: status.mode, running: status.runningExecutable }));
    status = await a.cmd('cliUpdate', { backend: 'codex' });
    t.ok('手で選んだ実行ファイル: 選んだパスのまま、切り替えを待つ', status.effective.version === NEW && status.mode === 'custom' && status.pending?.automatic === false && status.pending.path === status.selected, JSON.stringify({ pending: status.pending, running: status.runningExecutable }));

    writeUpdatableCli(claudeDir, 'claude', OLD, NEW);
    setUpdateMode(claudeDir, 'remove');
    status = await a.cmd('cliUpdate', { backend: 'claude' });
    const missing = await b.cmd('authStatus', { backend: 'claude' });
    t.ok('失敗してファイルが戻らなければ未インストールになる', !status.effective && missing.installed === false);

    // ---- 環境変数で固定した実行ファイルには出さず、呼ばれても走らせない。前の失敗・更新中も残らない
    writeUpdatableCli(claudeDir, 'claude', OLD, NEW);
    for (const c of clients.splice(0)) c.close();
    await server.stop();
    server = await startServer({ env: { ...env, PLEIAD_CLAUDE_BIN: claude }, dataDir, timeoutMs: 30_000 });
    const c = await connect();
    const runs = updateRuns(claudeDir).length;
    status = await c.cmd('cliUpdate', { backend: 'claude' });
    t.ok('環境変数で固定: ［更新］を出さず、走らせない', status.mode === 'env' && status.update === null && updateRuns(claudeDir).length === runs, JSON.stringify(status.update));
  } finally {
    for (const c of clients) c.close();
    await server.stop();
    registry.close();
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
