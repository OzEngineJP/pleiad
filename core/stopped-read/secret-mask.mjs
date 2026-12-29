// 止まっているクラウドの読み取りの伏せ字。起きている時と同じ伏せる値（core/secrets.mjs の maskValues）と同じ口
// （core/secret-mask.mjs の createSecretMasker）を、台帳と値を読むだけで作る（何も書かない・移行もしない）。
// 値を読めない・台帳が壊れている時は例外にする（呼ぶ側は、伏せないまま返さない）。
import path from 'node:path';
import { createSecretMasker } from '../secret-mask.mjs';
import { createSecretStore } from '../secret-store.mjs';
import { createSecrets } from '../secrets.mjs';
import { readOnlyApiKeys } from '../api-keys.mjs';
import { READ_FILE_CAP, readTextSafe } from './safe-fs.mjs';

export async function stoppedSecretMasker(dataDir) {
  const readFile = file => readTextSafe(dataDir, file, READ_FILE_CAP);
  const store = name => createSecretStore({ file: path.join(dataDir, name), readFile });
  const apiKeys = readOnlyApiKeys({ dataDir, secrets: store('api-key-secrets.json'), readFile });
  const secrets = createSecrets({ dataDir, values: store('secret-values.json'), apiKeys: () => apiKeys, readFile });
  const masker = createSecretMasker();
  masker.set(await secrets.maskValues({ strict: true }));
  return masker;
}

/** 読み取りの答えを、起きている時の送り口と同じ形（JSON にした文字列）で伏せる。伏せる所が無ければ同じものを返す */
export function maskAnswer(masker, answer) {
  if (!masker.size) return answer;
  const json = JSON.stringify(answer);
  const masked = masker.json(json);
  return masked === json ? answer : JSON.parse(masked);
}
