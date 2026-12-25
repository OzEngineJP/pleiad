import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSecrets } from '../../core/secrets.mjs';
import { createSecretsReader, readIfChanged } from '../../core/secrets-turn.mjs';
import { freezeParts } from '../../core/prompt-freeze.mjs';

export const name = 'secrets-turn';
export const title = '会話の秘密情報と変数の一時的な読み取り失敗と再試行';

export default async function (t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'secrets-turn-'));
  const cwd = path.join(dataDir, 'work'), main = path.join(dataDir, 'main');
  const stalled = () => new Promise(() => {});
  const fail = () => { throw new Error('private-detail'); };
  let root = fail, gen = 0;
  const store = createSecrets({ dataDir, repoRoot: () => root(), placeWaitMs: 10, onChange: () => gen++ });
  const add = (key, folder, layer = 'host') => store.create({ kind: 'var', label: key, value: folder ? 'local' : 'global',
    env: { name: key, scope: folder ? { folders: [folder] } : 'all' } }, { layer });
  try {
    const all = await add('ANYWHERE'), local = await add('HERE', cwd);
    await add('SHADOW', null, 'account');
    await add('SHADOW', main);
    await add('PRIORITY');
    await add('PRIORITY', main, 'account');
    for (root of [fail, stalled]) {
      const read = await store.envFor(cwd);
      t.ok('場所が不明でも全会話・作業場所・優先する層が確定したものは渡す',
        read.vars.ANYWHERE && read.vars.HERE && read.vars.PRIORITY === 'global');
      t.ok('別の層が勝つ可能性のある名前だけを保留', !read.vars.SHADOW && read.unreadable.join() === 'SHADOW');
    }
    const only = new Set([all.id, local.id]);
    const logs = [];
    let load = (...args) => store.envFor(...args);
    const reader = createSecretsReader({ secrets: { envFor: (...args) => load(...args) }, generation: () => gen, waitMs: 100, log: s => logs.push(s) });
    load = fail;
    const firstRead = await reader.read(cwd);
    t.ok('初回の読み取り失敗は空の登録と区別する', Boolean(firstRead.failed) && !Object.keys(firstRead.vars).length);
    load = (...args) => store.envFor(...args);
    root = () => main;
    await reader.read(cwd);
    root = fail;
    const partial = await reader.read(cwd);
    t.ok('場所の判定だけ失敗したときも前回の勝者を使う', partial.vars.SHADOW === 'local' && !partial.unreadable.length);
    await reader.read(cwd, { only });
    load = stalled;
    t.ok('同じ絞り込みなら順不同で前回値を使う', Boolean((await reader.read(cwd, { only: new Set([...only].reverse()) })).vars.HERE));
    load = fail;
    only.delete(local.id);
    t.ok('絞り込みから外した値を渡さない', Boolean((await reader.read(cwd, { only })).failed));
    t.ok('別の場所の値を渡さない', Boolean((await reader.read(main)).failed));
    load = async () => ({ vars: {}, entries: [], unreadable: ['HERE'], errored: ['HERE'] });
    t.ok('一部の値を読めなくても同じ設定なら補う', (await reader.read(cwd)).vars.HERE === 'local');
    load = fail;
    await store.remove(all.id);
    t.ok('削除後は古い値を渡さない', Boolean((await reader.read(cwd)).failed));
    load = async () => { gen++; return { vars: { OLD: 'local' }, entries: [], unreadable: [] }; };
    t.ok('読み取り途中の変更でも古い値を返さない', !(await reader.read(cwd)).vars.OLD);
    t.ok('ログに例外の本文や値を含めない', logs.length > 0 && !/private-detail|local|global/.test(logs.join()));
  } finally { await fs.rm(dataDir, { recursive: true, force: true }); }

  const turn = {};
  const read = unreadable => readIfChanged(turn, () => gen, async () => ({ vars: {}, unreadable }));
  await read(['MISSING']);
  t.ok('読めなかったら同じ世代でも再試行し、成功後は省く', await read([]) !== null && await read([]) === null);
  const empty = freezeParts(null, 'test', { secrets: null }, {}, { keep: ['secrets'] });
  t.ok('初回の失敗は前の一覧を使った扱いにしない', !empty.kept.length && !empty.changes.length);
  const heading = 'ANYWHERE';
  const first = freezeParts(null, 'test', { secrets: heading });
  const kept = freezeParts(first.next, 'test', { secrets: null }, {}, { keep: ['secrets'] });
  t.ok('失敗時に一覧を取り消さず、回復時に重ねて知らせない', kept.used.secrets === heading && !kept.changes.length &&
    !freezeParts(kept.next, 'test', { secrets: heading }).changes.length);
  t.ok('本当に削除したときは伝える', freezeParts(kept.next, 'test', { secrets: null }).changes.length === 1);
}
