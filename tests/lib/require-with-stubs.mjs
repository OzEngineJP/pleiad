import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// 読み込みの間だけ依存先を差し替え、呼び出す前にキャッシュを戻す。
export function requireWithStubs(file, stubs) {
  const entry = require.resolve('../../' + file);
  const saved = new Map([[entry, require.cache[entry]]]);
  try {
    delete require.cache[entry];
    for (const [name, exports] of Object.entries(stubs)) {
      const id = require.resolve('../../scripts/' + name + '.cjs');
      saved.set(id, require.cache[id]);
      require.cache[id] = { loaded: true, exports };
    }
    return require(entry);
  } finally {
    for (const [id, original] of saved) {
      if (original) require.cache[id] = original;
      else delete require.cache[id];
    }
  }
}
