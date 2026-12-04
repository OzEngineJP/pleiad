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
const FLAG = '--pleiad-legacy-secrets';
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
 * main から呼ぶ入口。safeStorage は app の ready の後でないと使えない。
 * @param {object} o
 * @param {{ exit(code: number): void, whenReady(): Promise<void>, dock?: { hide(): void } }} o.app
 */
async function runLegacySecrets({ app, safeStorage, stdin = process.stdin, stdout = process.stdout, options }) {
  let result, code = 0;
  try {
    app.dock?.hide?.();
    const input = await readInput(stdin, options);
    await app.whenReady();
    result = decryptItems({ safeStorage, input });
  } catch (error) {
    result = { ok: false, error: error?.code === 'input-timeout' || error?.code === 'invalid-input' ? error.code : 'unavailable' };
  }
  if (!result.ok) code = 1;
  await new Promise(resolve => stdout.write(`${JSON.stringify(result)}\n`, resolve));
  app.exit(code);
}

module.exports = { FLAG, isLegacySecretsMode, decryptItems, readInput, runLegacySecrets };
