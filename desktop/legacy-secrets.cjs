// --pleiad-legacy-secrets（#134 計画 §1.4）。mac の橋が残した旧い版（<appData>/Pleiad/legacy-app/Pleiad.app）を、子として起こすための入口。
//
// 製品 id が替わると、新しい版は旧い版の鍵束の項目（safeStorage の鍵）を読めない（別のアプリの項目なので確認が出る・読めない）。
// そこで新しい版（N+1 の PR-6）が旧い版をこの引数で起こし、暗号文を渡して、旧い版の safeStorage で復号した平文を受け取る。
//
//   入力  stdin に JSON 1 つ  {"items":[{"id":"<呼び出し側の印>","ciphertext":"<base64>"}, …]}
//   出力  stdout に JSON 1 行  {"ok":true,"items":[{"id":"…","value":"<平文>"} | {"id":"…","error":"decrypt-failed"}, …]}
//         全体が失敗したときは {"ok":false,"error":"unavailable|invalid-input|input-timeout"} を出して終了コード 1
//   終了  出したら app.exit（0 = ok:true）。窓は作らない・Dock に出さない・単一起動の鎖を取らない（新しい版と並んで動けるように）
//
// 平文はパイプ（stdout）だけを通る。ファイルへは書かず、ログにも出さない（失敗の理由は固定の語だけ）。
// この版はその入口だけを持つ。呼ぶ側は N+1 の PR-6。
//
// 呼んだ側の確かめ（checkLegacyCaller）。頼まれなくても平文を返す口なので、次が全部そろったときだけ答える（違えば {"ok":false,"error":"forbidden"}）:
//   macOS・自分が <appData>/Pleiad/legacy-app/Pleiad.app の中の実行ファイル（/Applications の版は答えない）・
//   親のプロセスが新しい id（dev.pleiad.desktop）と Team で署名された実物（codesign -R=<要件> <親の pid>）
// 残るリスク: 署名された親が ELECTRON_RUN_AS_NODE（この製品自身が使うので fuse で閉じられない）で別のコードを走らせて呼ぶ道は、この関所では塞げない。
// だから PR-6 の受け入れ条件は「移行が済んだら legacy-app を直ちに消す」（入口を開けておく時間を移行の間だけにする）。docs/desktop-releases.md を参照。
const nodeFs = require('node:fs');
const nodePath = require('node:path');
const { run: runProcess } = require('./process.cjs');
const { LEGACY_DIR, LEGACY_APP_NAME, appPathOf, requirementString } = require('./mac-bridge.cjs');

const FLAG = '--pleiad-legacy-secrets';
const CALLER_CHECK_TIMEOUT_MS = 10 * 1000;
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_ITEMS = 1000;
const INPUT_TIMEOUT_MS = 30 * 1000;

function isLegacySecretsMode(argv) { return Array.isArray(argv) && argv.includes(FLAG); }

/** 入力の文字列 → 出力のオブジェクト（純粋な部分。safeStorage は Electron のもの・試験では身代わり） */
function decryptItems({ safeStorage, input }) {
  let parsed;
  try { parsed = JSON.parse(input); } catch { return { ok: false, error: 'invalid-input' }; }
  const items = parsed?.items;
  if (!Array.isArray(items) || items.length > MAX_ITEMS) return { ok: false, error: 'invalid-input' };
  let available = false;
  try { available = Boolean(safeStorage?.isEncryptionAvailable?.()); } catch { available = false; }
  if (!available) return { ok: false, error: 'unavailable' };
  const out = items.map(item => {
    const id = typeof item?.id === 'string' ? item.id : '';
    if (typeof item?.ciphertext !== 'string') return { id, error: 'invalid-item' };
    try { return { id, value: safeStorage.decryptString(Buffer.from(item.ciphertext, 'base64')) }; }
    // 例外の文面に値が混じらないよう、固定の語にする
    catch { return { id, error: 'decrypt-failed' }; }
  });
  return { ok: true, items: out };
}

function readInput(stdin, { limit = MAX_INPUT_BYTES, timeoutMs = INPUT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => reject(Object.assign(new Error('input timeout'), { code: 'input-timeout' })), timeoutMs);
    stdin.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { clearTimeout(timer); reject(Object.assign(new Error('input too large'), { code: 'invalid-input' })); return; }
      chunks.push(chunk);
    });
    stdin.once('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks).toString('utf8')); });
    stdin.once('error', error => { clearTimeout(timer); reject(error); });
  });
}

/**
 * 呼んだ側が、新しい id で署名された Pleiad か確かめる（この入口は、頼まれなくても平文を返すため。入れる前の最後の関所）。
 * 全部そろったときだけ true:
 *   1. macOS（darwin）である
 *   2. 自分の実行ファイルが <supportDir>/legacy-app/Pleiad.app/Contents/MacOS/ の中にある（/Applications の版は答えない。symlink は実体で比べる）
 *   3. 親のプロセス（呼んだ側）が、新しい id・Team で署名された実物である（codesign -R=<要件> <親の pid>。pid を指すので、動いている実物を確かめる）
 * 3 が本当の関所。1・2 は、旧い版以外の場所の実行ファイルが答えないための絞り込み。
 */
async function checkLegacyCaller({ platform = process.platform, execPath = process.execPath, supportDir, ppid = process.ppid, currentPpid = () => process.ppid, config, fs = nodeFs, run = runProcess }) {
  if (platform !== 'darwin' || !supportDir || !config) return false;
  // darwin だけで使うので、path は posix 固定（試験は Windows でも、posix の path と身代わりの fs で同じ判定を通す）
  const posix = nodePath.posix;
  let real, root;
  try { real = fs.realpathSync(execPath); root = fs.realpathSync(posix.join(supportDir, LEGACY_DIR)); } catch { return false; }
  if (appPathOf(real) !== posix.join(root, LEGACY_APP_NAME)) return false;
  if (!Number.isInteger(ppid) || ppid <= 1) return false;
  const result = await run('/usr/bin/codesign', ['--verify', `-R=${requirementString(config)}`, String(ppid)], { timeoutMs: CALLER_CHECK_TIMEOUT_MS });
  if (result.startError || result.timedOut || result.exitCode !== 0) return false;
  // codesign が返るまでに親が入れ替わっていないか（確かめたのは最初の pid の実物。親が終わって子が引き取られた・pid が変わったなら答えない）
  let after;
  try { after = currentPpid(); } catch { return false; }
  return after === ppid;
}

/**
 * main から呼ぶ入口。safeStorage は app の ready の後でないと使えない。
 * guard は stdin を読む前に呼ぶ（checkLegacyCaller を包んだ関数）。通らなければ何も読まず {"ok":false,"error":"forbidden"} を出して終わる。guard が無ければ答えない
 * @param {object} o
 * @param {{ exit(code: number): void, whenReady(): Promise<void>, dock?: { hide(): void } }} o.app
 * @param {() => Promise<boolean>|boolean} [o.guard]
 */
async function runLegacySecrets({ app, safeStorage, stdin = process.stdin, stdout = process.stdout, options, guard = () => false }) {
  let result, code = 0;
  try {
    app.dock?.hide?.();
    let allowed = false;
    try { allowed = (await guard()) === true; } catch { allowed = false; }
    if (!allowed) {
      result = { ok: false, error: 'forbidden' };
    } else {
      const input = await readInput(stdin, options);
      await app.whenReady();
      result = decryptItems({ safeStorage, input });
    }
  } catch (error) {
    result = { ok: false, error: error?.code === 'input-timeout' || error?.code === 'invalid-input' ? error.code : 'unavailable' };
  }
  if (!result.ok) code = 1;
  await new Promise(resolve => stdout.write(`${JSON.stringify(result)}\n`, resolve));
  app.exit(code);
}

module.exports = { FLAG, isLegacySecretsMode, decryptItems, readInput, checkLegacyCaller, runLegacySecrets };
