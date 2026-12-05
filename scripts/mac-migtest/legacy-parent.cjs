// mac-migtest の e 項で、署名済みの新しい app（ELECTRON_RUN_AS_NODE）から legacy-app の子を呼ぶ親。
// 子の stdout の平文は比較だけに使い、結果ファイルへは写さない。確認の窓で止まった場合は timeout-or-prompt として記録する。
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const TIMEOUT_MS = 45 * 1000;
const EXPECTED = 'mac-migtest secret roundtrip';

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function main() {
  const [child, ciphertextFile, outputFile] = process.argv.slice(2);
  if (!child || !ciphertextFile || !outputFile) throw new Error('usage: legacy-parent.cjs <child> <ciphertext-json> <output-json>');
  const { ciphertext } = JSON.parse(fs.readFileSync(ciphertextFile, 'utf8'));
  const input = JSON.stringify({ items: [{ id: 'roundtrip', ciphertext }] });
  // 子は Electron として起こす（親は ELECTRON_RUN_AS_NODE で動いているので、子には渡さない）
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(child, ['--pleiad-legacy-secrets'], { input, encoding: 'utf8', timeout: TIMEOUT_MS, killSignal: 'SIGKILL', env });
  if (result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGKILL') {
    writeJson(outputFile, { ok: false, error: 'timeout-or-prompt' });
    return;
  }
  let parsed = null;
  try { parsed = JSON.parse(String(result.stdout ?? '').trim()); } catch {}
  const item = parsed?.items?.find(entry => entry.id === 'roundtrip');
  writeJson(outputFile, {
    ok: parsed?.ok === true && item?.value === EXPECTED,
    childError: parsed?.ok === false ? parsed.error : null,
    itemError: item?.error ?? null,
    exitCode: result.status,
  });
}

try { main(); } catch (error) { console.error(error?.stack ?? error); process.exit(1); }
