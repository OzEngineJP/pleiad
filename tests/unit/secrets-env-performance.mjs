import { createHook } from 'node:async_hooks';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSecrets } from '../../core/secrets.mjs';
import { createSecretsReader } from '../../core/secrets-turn.mjs';
import { createSecretStore } from '../../core/secret-store.mjs';

export const name = 'secrets-env-performance';
export const title = '会話へ渡す秘密情報の読み取り回数が、項目数に比例しない';

async function measureOps(count) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'secrets-env-performance-'));
  try {
    const cwd = path.join(dir, 'work');
    await fs.mkdir(cwd, { recursive: true });
    const values = createSecretStore({ file: path.join(dir, 'secret-values.json') });
    const secrets = createSecrets({ dataDir: dir, values, repoRoot: async () => cwd });
    for (let i = 0; i < count; i++) {
      await secrets.create({ kind: 'secret', label: `S${i}`, value: `dummy-${i}`, env: { name: `DUMMY_${i}`, scope: 'all' } });
    }
    await secrets.envFor(cwd);
    let ops = 0;
    const hook = createHook({ init(_id, type) { if (/^(FSREQ|FILEHANDLE)/.test(type)) ops++; } });
    hook.enable();
    try { await secrets.envFor(cwd); } finally { hook.disable(); }
    return ops;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export default async function (t) {
  const small = await measureOps(3);
  const large = await measureOps(27);
  t.ok('envFor 1 回のファイル操作の数は秘密の数に比例しない', small > 0 && large === small && large <= 6, `3 個: ${small} 回・27 個: ${large} 回`);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'secrets-env-write-'));
  try {
    let gen = 0, broken = false;
    const values = createSecretStore({
      file: path.join(dir, 'secret-values.json'), onWrite: () => gen++,
      cipher: {
        status: async () => ({ encrypted: true }), encrypt: async text => text,
        decrypt: async text => {
          if (broken && text.includes('dummy-a')) throw Object.assign(new Error(), { code: 'SECRET_UNDECRYPTABLE' });
          return text;
        },
      },
    });
    const secrets = createSecrets({ dataDir: dir, values, repoRoot: async () => null, onChange: () => gen++ });
    await secrets.create({ kind: 'var', label: 'LOCAL', value: 'dummy', env: { name: 'LOCAL', scope: 'all' } });
    await secrets.create({ kind: 'secret', label: 'OTHER', value: 'dummy', env: { name: 'OTHER', scope: { folders: [path.join(dir, 'other')] } } });
    const snapshot = values.snapshot;
    const blocked = Promise.withResolvers();
    let started = false;
    values.snapshot = () => { started = true; return blocked.promise; };
    const local = await Promise.race([secrets.envFor(dir), new Promise(resolve => setImmediate(() => resolve(null)))]);
    t.ok('別フォルダーの秘密の先読みを待たず変数を渡す', started && local?.vars.LOCAL === 'dummy');
    blocked.reject(new Error());
    await new Promise(resolve => setImmediate(resolve));
    values.snapshot = snapshot;
    const add = name => secrets.create({ kind: 'secret', label: name, value: 'dummy-' + name.toLowerCase(), env: { name, scope: 'all' } }, { layer: 'host' });
    await add('A');
    const b = await add('B');
    broken = true;
    const partial = await secrets.envFor(dir);
    t.ok('1 件が復号できなくてもほかの値は渡す', partial.unreadable.join() === 'A' && Object.hasOwn(partial.vars, 'B'));
    broken = false;
    const reader = createSecretsReader({ secrets, generation: () => gen, waitMs: 1000 });
    await reader.read(dir);
    // 値だけ保存でき、台帳の書き換えが失敗して変更通知が届かない状況を作る。
    const ledger = path.join(dir, 'secrets.json');
    await fs.rename(ledger, ledger + '.saved');
    await fs.mkdir(ledger);
    const replacement = 'dummy-replaced';
    const failed = await secrets.update(b.id, { secretValue: replacement }).then(() => false, () => true);
    t.ok('台帳の保存に失敗しても置き換え前の値を再利用しない', failed && (await reader.read(dir)).vars.B === replacement);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
