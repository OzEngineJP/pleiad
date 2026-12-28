// Windows の更新の入れ替えの後に Pleiad が起動し直らないときの、起動だけのやり直し（Issue #1469）。
// 本体（desktop/main.cjs）が、更新の適用のために閉じる直前にデータ置き場へ印を置き、起きた本体が消す。
// 更新の間も動き続ける保持役（core/holder/main.mjs）が印を見て、次が全部揃ったときだけ、新しい実行ファイルを 1 回起こす:
//   一定の時間がたった・インストーラーが居ない・本体もサーバーも動いていない・実行ファイルがあり版が適用しようとした版。
// インストーラーの入れ直しはしない。
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { mainLinkPipeName, readLinkFile } from '../main-link.mjs';
import { windowsRoot } from '../win-system.mjs';
import marks from './relaunch-mark.cjs';

export const { relaunchMarkPath, armRelaunch, clearRelaunch } = marks;
/** 閉じてから待つ時間。起動し直るまでは約 2 分、遅いときは入れ替えに 4 分かかった */
export const RELAUNCH_DELAY_MS = 5 * 60_000;
/** これより古い印では起こさない（スリープをまたいだ等で、忘れたころに起動しない） */
export const RELAUNCH_EXPIRE_MS = 30 * 60_000;
export const RELAUNCH_POLL_MS = 15_000;

/** 印を読む。無ければ null、壊れていれば {} */
function readMark(dataDir) {
  let text;
  try { text = fs.readFileSync(relaunchMarkPath(dataDir), 'utf8'); } catch { return null; }
  try {
    const mark = JSON.parse(text);
    if ([mark?.exe, mark?.version, mark?.installer].every(v => typeof v === 'string' && v) && Number.isFinite(mark.armedAt)) return mark;
  } catch { /* 下で壊れた印として扱う */ }
  return {};
}

/** 起こすかどうかをまだ決めていない印があるか（その間、保持役は idle で終わらない） */
export function relaunchPending(dataDir, { now = Date.now(), expireMs = RELAUNCH_EXPIRE_MS } = {}) {
  const mark = readMark(dataDir);
  return Boolean(mark?.exe) && now - mark.armedAt <= expireMs;
}

function installedVersion(exe) {
  try {
    if (!fs.statSync(exe).isFile()) return null;
    return JSON.parse(fs.readFileSync(path.join(path.dirname(exe), 'resources', 'app', 'package.json'), 'utf8')).version ?? null;
  } catch { return null; }
}

async function listImages() {
  const { listProcesses } = await import('../agent-browser.mjs');
  return listProcesses();
}

function serverListening(dataDir) {
  return new Promise(resolve => {
    const socket = net.connect(readLinkFile(dataDir)?.pipe ?? mainLinkPipeName(dataDir));
    const done = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(2000, () => done(true));   // 応答が遅いだけかもしれない。居るものとして扱う
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** explorer.exe に開かせる。保持役の環境変数を引き継がせず、利用者の普段の権限で起動する */
async function launchByExplorer(exe) {
  const { detach } = await import('../process.mjs');
  await detach(path.join(windowsRoot(process.env), 'explorer.exe'), [`"${exe}"`], { windowsHide: false, windowsVerbatimArguments: true });
}

/**
 * 1 回分の確かめ。'none'（印が無い）・'wait'（まだ決めない）・'drop'（起こさないと決めて印を消した）・'launched'・'failed'（起こせなかった。繰り返さない）
 */
export async function checkRelaunch({ dataDir, now = Date.now, delayMs = RELAUNCH_DELAY_MS, expireMs = RELAUNCH_EXPIRE_MS,
  processes = listImages, serverRunning = serverListening, launch = launchByExplorer, log = () => {} }) {
  const mark = readMark(dataDir);
  if (!mark) return 'none';
  const drop = reason => {
    if (!clearRelaunch(dataDir)) return 'none';
    log(`relaunch after update: not started (${reason})`);
    return 'drop';
  };
  if (!mark.exe) return drop('the mark is broken');
  const age = now() - mark.armedAt;
  if (age > expireMs) return drop('the mark is too old');
  if (age < delayMs) return 'wait';

  const running = await processes();
  if (!running) return 'wait';
  const images = new Set([...running.values()].map(name => name.toLowerCase()));
  if (images.has(path.basename(mark.installer).toLowerCase())) return 'wait';
  if (images.has(path.basename(mark.exe).toLowerCase()) || await serverRunning(dataDir)) return drop('Pleiad is running');
  const installed = installedVersion(mark.exe);
  if (installed !== mark.version) return drop(`expected version ${mark.version}, found ${installed ?? 'no application'}`);

  // 起こす前に印を消す。消せなければ（起きた本体や重なった確かめが先に消した）起こさない
  if (!clearRelaunch(dataDir)) return 'none';
  try { await launch(mark.exe); }
  catch (error) {
    log(`relaunch after update: could not start ${path.basename(mark.exe)} ${mark.version}: ${error?.message ?? error}`);
    return 'failed';
  }
  log(`relaunch after update: started ${path.basename(mark.exe)} ${mark.version} because Pleiad did not come back`);
  return 'launched';
}

/** 印を見張る。印が無い間はファイルを 1 つ読むだけ */
export function watchRelaunch({ pollMs = RELAUNCH_POLL_MS, log = () => {}, ...options }) {
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    try { await checkRelaunch({ ...options, log }); }
    catch (error) { log(`relaunch after update: check failed: ${error?.message ?? error}`); }
    finally { checking = false; }
  }, pollMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
