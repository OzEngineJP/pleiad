// userData の移動（desktop/identity-move.cjs）を、本物の Electron（Windows）で確かめる（#134 の計画 §1.1 #5〜#8・§9）。
//
//   node tests/desktop/identity-move.cjs          （npm run test:identity-move。Windows のほかでは何もせず 0 で終わる）
//
// 確かめること（それぞれ別の Electron の起動）:
//   B 冷えた起動: 旧い名前で暗号化した鍵（Local State）が、フォルダーと一緒に移って新しい場所で読める
//   C 2 回目の起動: 新しい場所を使い、旧い場所のフォルダーを作り直さない
//   D 旧い版が動いている（旧い場所のロックを持っている）間は、新しい版は何も移さない
//   E 中のファイルが開いている（共有に Delete を含めずに開いた）と rename は EPERM になり、旧い場所のまま動いて秘密も読める。閉じたあとの起動で移る
// 結果は 1 行の JSON。終了コードは 0 = 全部通った、1 = 落ちた、2 = 途中で止まった。一時のフォルダーしか使わない。
require('../lib/source-read-guard.cjs');
const { OLD_NAME } = require('../../desktop/identity-move.cjs');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WORKER = path.join(__dirname, 'identity-move-worker.cjs');
/** 1 つの起動が終わるまでの上限。Electron が応答しないときに実行枠を占有し続けない */
const STEP_TIMEOUT_MS = 90_000; // wait: Electron の起動が止まったときの打ち切り

function electronPath() {
  try { return require('electron'); } catch { return null; }
}

/** 子を起こし、標準出力の行を溜める。waitFor(述語) でその行が出るのを待つ（時間ではなく出来事で待つ） */
function launch(electron, extra) {
  const env = { ...process.env, ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [WORKER], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const lines = []; const waiting = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let index; (index = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1);
      let value = null; try { value = JSON.parse(line); } catch { /* Electron のログの行 */ }
      if (value) { lines.push(value); for (const w of waiting.splice(0)) w(); }
    }
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  const timer = setTimeout(() => child.kill(), STEP_TIMEOUT_MS);
  exited.then(() => clearTimeout(timer));
  const waitFor = (predicate) => new Promise((resolve, reject) => {
    const check = () => { const hit = lines.find(predicate); if (hit) resolve(hit); else if (child.exitCode !== null) reject(new Error(`exited before the line appeared (${child.exitCode}) ${stderr}`)); else waiting.push(check); };
    child.on('exit', () => { for (const w of waiting.splice(0)) w(); });
    check();
  });
  return { child, lines, exited, waitFor, stop: () => { try { child.stdin.end(); } catch { /* 終わっている */ } } };
}

async function run(electron, extra, op) {
  const p = launch(electron, extra);
  p.stop();
  await p.exited;
  const hit = p.lines.find((line) => line.op === op);
  if (!hit) throw new Error(`no ${op} line: ${JSON.stringify(p.lines)}`);
  return hit;
}

/** 共有に Delete を含めずにファイルを開いたまま持つ（Chromium など多くのアプリの開き方）。Node の open は Delete を共有するので使えない */
function holdOpen(file) {
  const script = "$f=[IO.File]::Open($env:IM_HOLD,'Open','ReadWrite','ReadWrite'); [Console]::Out.WriteLine('ready'); [Console]::Out.Flush(); [void][Console]::In.ReadLine(); $f.Close()";
  const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, IM_HOLD: file }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  child.stdin.on('error', () => { /* 子が先に終わった */ });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => { if (String(chunk).includes('ready')) resolve(); });
    child.on('exit', () => reject(new Error('the holder exited before opening the file')));
  });
  return {
    ready,
    release: async () => {
      if (child.exitCode === null) {
        try { child.stdin.end('\n'); } catch { /* 終わっている */ }
      }
      await exited;
    },
  };
}

async function main() {
  if (process.platform !== 'win32') { process.stdout.write(`${JSON.stringify({ ok: true, skipped: `win32 only (${process.platform})` })}\n`); return 0; }
  const electron = electronPath();
  if (!electron) { process.stdout.write(`${JSON.stringify({ ok: false, error: 'electron is not installed' })}\n`); return 2; }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-identity-move-'));
  const appData = path.join(tmp, 'AppData'); const oldDir = path.join(appData, OLD_NAME); const newDir = path.join(appData, 'Pleiad');
  const cipher = path.join(tmp, 'cipher.txt');
  fs.mkdirSync(appData);
  const base = { IM_APPDATA: appData, IM_FILE: cipher };
  const checks = {};
  const check = (label, pass) => { checks[label] = Boolean(pass); };

  try {
    // A: 旧い名前・旧い場所で暗号化（今の配布版の代わり）
    const enc = await run(electron, { ...base, IM_ROLE: 'enc', IM_NAME: OLD_NAME, IM_UD: oldDir }, 'enc');
    check('A: old name encrypts at the old location', enc.ok && enc.available && fs.existsSync(path.join(oldDir, 'Local State')));

    // B: 冷えた起動
    const cold = await run(electron, { ...base, IM_ROLE: 'move' }, 'move');
    check('B: cold start moves the folder', cold.result.action === 'moved' && !fs.existsSync(oldDir) && fs.existsSync(path.join(newDir, 'Local State')));
    check('B: the key moved with the folder (decrypts under the new location)', cold.plain === 'secret-agent-host' && !cold.decryptError);
    check('B: userData is the new location and the new lock is taken', cold.userData === newDir && cold.newLock === true);
    check('B: the identity marker is written', fs.existsSync(path.join(newDir, 'pleiad-identity.json')));

    // C: 2 回目
    const second = await run(electron, { ...base, IM_ROLE: 'move' }, 'move');
    check('C: second start uses the new location', second.result.action === 'use-new' && second.plain === 'secret-agent-host');
    check('C: the old folder is not recreated', !fs.existsSync(oldDir));

    // D: 旧い版が動いている間は何も移さない
    fs.renameSync(newDir, oldDir);
    const holder = launch(electron, { ...base, IM_ROLE: 'lock', IM_NAME: OLD_NAME, IM_UD: oldDir });
    try {
      const locked = await holder.waitFor((line) => line.op === 'lock');
      check('D: the stand-in old instance holds the lock', locked.got === true);
      const blocked = await run(electron, { ...base, IM_ROLE: 'move' }, 'move');
      check('D: the new version moves nothing while the old one holds the lock', blocked.result.action === 'old-alive' && blocked.result.reason === 'lock' && fs.existsSync(path.join(oldDir, 'Local State')) && !fs.existsSync(newDir));
    } finally {
      try { holder.child.kill(); } catch { /* 終わっている */ }
      await holder.exited;
    }

    // E: 中のファイルが開いている → EPERM（または EBUSY）。旧い場所のまま動き、秘密は読める。閉じたあとの起動で移る
    const hold = holdOpen(path.join(oldDir, 'Local State'));
    try {
      await hold.ready;
      const stuck = await run(electron, { ...base, IM_ROLE: 'move' }, 'move');
      check('E: rename fails with EPERM/EBUSY while a file is open', stuck.result.action === 'retry-later' && ['EPERM', 'EBUSY'].includes(stuck.result.code));
      check('E: it keeps using the old location and the key still decrypts', stuck.userData === oldDir && stuck.plain === 'secret-agent-host' && fs.existsSync(oldDir) && !fs.existsSync(newDir));
    } finally {
      await hold.release();
    }
    const retried = await run(electron, { ...base, IM_ROLE: 'move' }, 'move');
    check('E: the next start (file closed) moves it', retried.result.action === 'moved' && retried.plain === 'secret-agent-host' && !fs.existsSync(oldDir));
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String(error?.message ?? error), checks })}\n`);
    return 2;
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 一時のフォルダー */ }
  }
  const failed = Object.entries(checks).filter(([, pass]) => !pass).map(([label]) => label);
  process.stdout.write(`${JSON.stringify({ ok: !failed.length, platform: process.platform, checks, ...(failed.length ? { failed } : {}) })}\n`);
  return failed.length ? 1 : 0;
}

main().then((code) => process.exit(code), (error) => { process.stdout.write(`${JSON.stringify({ ok: false, error: String(error?.message ?? error) })}\n`); process.exit(2); });
