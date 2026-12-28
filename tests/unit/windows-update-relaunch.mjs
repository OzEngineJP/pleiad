// Windows の更新の入れ替えの後、Pleiad が起動し直らないときのやり直し（Issue #1469）。
// インストーラーの中（build/installer.nsh の StartApp）は静的に確かめ、外（保持役の core/holder/relaunch.mjs）は実際に動かす。
// 起こすのは全部の条件が揃ったときだけで、1 回だけ。プロセスの一覧・サーバーの応答・起動は身代わりを渡す（本物の Pleiad には触れない）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { armRelaunch, clearRelaunch, checkRelaunch, relaunchPending, relaunchMarkPath, watchRelaunch, RELAUNCH_DELAY_MS, RELAUNCH_EXPIRE_MS } from '../../core/holder/relaunch.mjs';
import { startHolder, tempDir, removeDir, sleep, waitFor } from '../lib/holder-harness.mjs';

export const name = 'windows-update-relaunch';
export const title = 'Windows の更新の後に起動し直らないとき: インストーラーは起動に失敗したら 1 回やり直して記録し、保持役は条件が全部揃ったときだけ 1 回起こす';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');

/** 偽の入れ先（exe と resources/app/package.json）とデータ置き場 */
function scene({ installed = '2.0.0', target = '2.0.0', withExe = true } = {}) {
  const dir = tempDir();
  const dataDir = path.join(dir, 'data');
  const appDir = path.join(dir, 'install', 'resources', 'app');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ version: installed }));
  const exe = path.join(dir, 'install', 'Pleiad.exe');
  if (withExe) fs.writeFileSync(exe, '');
  const installer = path.join(dir, 'pending', 'Pleiad-2.0.0-win-x64.exe');
  const start = 1_000_000;
  const state = { now: start, processes: new Map([[4, 'System']]), server: false, launched: [], logs: [] };
  const deps = {
    dataDir, now: () => state.now,
    processes: async () => state.processes, serverRunning: async () => state.server,
    launch: async file => { state.launched.push(file); }, log: line => state.logs.push(line),
  };
  armRelaunch({ dataDir, exe, version: target, installer, now: start });
  return { dir, dataDir, exe, installer, start, state, deps, mark: relaunchMarkPath(dataDir), after: ms => { state.now = start + ms; } };
}

async function withScene(options, fn) {
  const s = scene(options);
  try { await fn(s); } finally { removeDir(s.dir); }
}

const DUE = RELAUNCH_DELAY_MS + 1000;

export default async function (t) {
  t.ok('待つ時間は 5 分以上（閉じてから起動まで約 2 分・遅い入れ替えで 4 分より長い）', RELAUNCH_DELAY_MS >= 5 * 60_000 && RELAUNCH_EXPIRE_MS > RELAUNCH_DELAY_MS);

  await withScene({}, async s => {
    s.after(DUE);
    const first = await checkRelaunch(s.deps);
    const second = await checkRelaunch(s.deps);
    t.ok('全部の条件が揃ったら、新しい実行ファイルを起こして記録を 1 行残す', first === 'launched' && s.state.launched[0] === s.exe && s.state.logs.length === 1 && s.state.logs[0].includes('2.0.0'));
    t.ok('起こすのは 1 回だけ（印は起こす前に消える）', second === 'none' && s.state.launched.length === 1 && !fs.existsSync(s.mark));
  });

  await withScene({}, async s => {
    s.after(DUE);
    const results = await Promise.all([checkRelaunch(s.deps), checkRelaunch(s.deps)]);
    t.ok('確かめが重なっても 1 回しか起こさない', s.state.launched.length === 1 && results.filter(r => r === 'launched').length === 1);
  });

  await withScene({}, async s => {
    clearRelaunch(s.dataDir);
    s.after(DUE);
    t.ok('印が無い（更新の適用で閉じたのではない・新しい版がもう起きた）なら起こさない', await checkRelaunch(s.deps) === 'none' && s.state.launched.length === 0);
  });

  await withScene({}, async s => {
    s.after(RELAUNCH_DELAY_MS - 1000);
    t.ok('一定の時間がたつまで起こさない', await checkRelaunch(s.deps) === 'wait' && s.state.launched.length === 0 && fs.existsSync(s.mark));
  });

  await withScene({}, async s => {
    s.state.processes = new Map([[10, 'pleiad-2.0.0-win-x64.exe']]);
    s.after(DUE);
    const during = await checkRelaunch(s.deps);
    s.state.processes = new Map();
    const afterwards = await checkRelaunch(s.deps);
    t.ok('インストーラーが動いている間は待ち、居なくなってから起こす', during === 'wait' && afterwards === 'launched' && s.state.launched.length === 1);
  });

  await withScene({}, async s => {
    s.state.processes = null;
    s.after(DUE);
    t.ok('プロセスの一覧が取れないときは起こさない', await checkRelaunch(s.deps) === 'wait' && s.state.launched.length === 0);
  });

  await withScene({}, async s => {
    s.state.processes = new Map([[11, 'Pleiad.exe']]);
    s.after(DUE);
    const first = await checkRelaunch(s.deps);
    s.state.processes = new Map();
    t.ok('本体が動いていたら起こさない（その後に人が終えても起こさない）', first === 'drop' && await checkRelaunch(s.deps) === 'none' && s.state.launched.length === 0);
  });

  await withScene({}, async s => {
    s.state.server = true;
    s.after(DUE);
    t.ok('サーバーが応答したら起こさない', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && !fs.existsSync(s.mark));
  });

  await withScene({ withExe: false }, async s => {
    s.after(DUE);
    t.ok('実行ファイルが無ければ起こさない', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && s.state.logs.length === 1);
  });

  await withScene({ installed: '1.9.0' }, async s => {
    s.after(DUE);
    t.ok('版が適用しようとした版と違えば起こさない', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && s.state.logs.length === 1);
  });

  await withScene({}, async s => {
    s.after(RELAUNCH_EXPIRE_MS + 1000);
    t.ok('古い印（スリープをまたいだ等）では起こさず、印を消す', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && !fs.existsSync(s.mark));
  });

  await withScene({}, async s => {
    s.deps.launch = async () => { s.state.launched.push('x'); throw new Error('ENOENT'); };
    s.after(DUE);
    t.ok('起こすのに失敗しても繰り返さない', await checkRelaunch(s.deps) === 'failed' && await checkRelaunch(s.deps) === 'none' && s.state.launched.length === 1);
  });

  await withScene({}, async s => {
    fs.writeFileSync(s.mark, '{broken');
    s.after(DUE);
    t.ok('壊れた印では起こさず、印を消す', await checkRelaunch(s.deps) === 'drop' && s.state.launched.length === 0 && !fs.existsSync(s.mark));
  });

  await withScene({}, async s => {
    t.ok('印が生きている間だけ「待っている」', relaunchPending(s.dataDir, { now: s.start + DUE }) && !relaunchPending(s.dataDir, { now: s.start + RELAUNCH_EXPIRE_MS + 1000 }));
    s.after(DUE);
    const watch = watchRelaunch({ ...s.deps, pollMs: 10 });
    try {
      await waitFor(() => s.state.launched.length > 0, 8000, 'relaunch by watch');
      await sleep(150);
      t.ok('見張り: 時間がたてば自分で 1 回起こし、繰り返さない', s.state.launched.length === 1 && !relaunchPending(s.dataDir, { now: s.state.now }));
    } finally { watch.stop(); }
  });

  // ---- 保持役は、印を待っている間は idle で終わらない
  {
    let pending = true;
    let idled = 0;
    const h = await startHolder({ idleMs: 80, keepAlive: () => pending, onIdle: () => { idled++; } });
    try {
      await sleep(350);
      const held = idled === 0;
      pending = false;
      await waitFor(() => idled > 0, 8000, 'idle after the mark is gone').catch(() => {});
      t.ok('保持役: 印がある間は idle で終わらず、無くなれば終わる', held && idled > 0);
    } finally { await h.stop(); }
  }

  // ---- インストーラーの中の起動（静的。実際の NSIS の動きは試験用の組み立てが要るので、ここでは書き方を固定する）
  {
    const nsh = read('build/installer.nsh');
    const start = (nsh.split('Function StartApp\n')[1]?.split('FunctionEnd')[0] ?? '').replace(/^\s*;.*$/gm, '');
    const call = start.indexOf('${StdUtils.ExecShellAsUser} $0');
    const save = start.indexOf('StrCpy $2 $0');
    const admin = start.indexOf('${UAC_IsAdmin}');
    t.ok('起動の結果を、$0 を上書きする UAC の確かめより前に控える', call >= 0 && save > call && admin > save);
    t.ok('失敗（ok・fallback 以外）のときだけやり直す', /\$\{if\} \$2 != "ok"\s*\$\{andIf\} \$2 != "fallback"/.test(start));
    t.ok('やり直しは利用者の権限のまま: 昇格していれば explorer.exe に渡し、していなければ直接起こす', /\$\{if\} \$\{UAC_IsAdmin\}\s*Exec '"\$WINDIR\\explorer\.exe" "\$appExe"'\s*\$\{else\}\s*Exec '"\$appExe" \$1'/.test(start));
    t.ok('やり直しは 1 回だけ（繰り返しもインストーラーの再実行も無い）', (start.match(/^\s*Exec(Wait|Shell)?\s/gm) ?? []).length === 2 && !/\$\{do\}|\$\{while\}|Goto|\$EXEPATH/.test(start) && (start.match(/ExecShellAsUser/g) ?? []).length === 1);
    t.ok('結果を、アプリの更新の記録（userData の logs\\updater.log）に 1 行残す', start.includes('SetShellVarContext current') && start.includes('$APPDATA\\${PRODUCT_NAME}\\logs\\updater.log') && /FileWrite \$\w+ ".*start app: result=\$2/.test(start));
    t.ok('入れ先が全員用のときは、後で全員用の場所に戻す', /\$installMode == "all"\s*SetShellVarContext all/.test(start));
  }
}
