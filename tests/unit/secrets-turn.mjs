import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSecrets } from '../../core/secrets.mjs';
import { createSecretsReader, readIfChanged } from '../../core/secrets-turn.mjs';
import { shellSecretsNotice, turnSecretsPrompt } from '../../core/secrets-prompt.mjs';
import { freezeNotice, freezeParts } from '../../core/prompt-freeze.mjs';

export const name = 'secrets-turn';
export const title = '会話の秘密情報と変数の一時的な読み取り失敗と再試行';

export default async function (t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'secrets-turn-'));
  const cwd = path.join(dataDir, 'work'), main = path.join(dataDir, 'main');
  const stalled = () => new Promise(() => {});
  {
    let attempts = 0;
    const blocked = createSecretsReader({ generation: () => 0, waitMs: 50, secrets: {
      envFor: () => { attempts++; return stalled(); },
    } });
    await blocked.read(cwd);
    for (const call of [1, 2]) {
      const read = await Promise.race([blocked.read(cwd, { cachedOnly: true }), new Promise(resolve => setImmediate(resolve))]);
      t.ok('伏せ字用の読みは再試行を待たない ' + call, read?.failed && !Object.keys(read.vars).length && attempts === 1);
    }
  }
  const fail = () => { throw new Error('private-detail'); };
  let root = fail, gen = 0;
  const reasons = [];
  let error;
  const saved = new Map();
  const values = {
    set: async (key, value) => saved.set(key, value),
    delete: async key => saved.delete(key),
    get: async key => { if (error) throw error; return saved.get(key) ?? null; },
  };
  const store = createSecrets({ dataDir, values, log: (event, fields) => reasons.push({ event, ...fields }), repoRoot: () => root(), placeWaitMs: 10, onChange: () => gen++ });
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
    // 前回は ANYWHERE だけ一時的に失敗。即時返却を避け、今回読めた値と補完した値を一緒に確かめる。
    root = () => main;
    const previous = await store.envFor(cwd);
    delete previous.vars.ANYWHERE;
    previous.entries = previous.entries.filter(e => e.name !== 'ANYWHERE');
    previous.unreadable = previous.errored = ['ANYWHERE'];
    load = () => previous;
    await reader.read(cwd);
    const incomplete = await reader.read(cwd, { cachedOnly: true });
    t.ok('一部だけ読めた場合は渡せた値だけを残す', !incomplete.failed && incomplete.vars.HERE === 'local' && !('ANYWHERE' in incomplete.vars));
    root = fail;
    load = (...args) => store.envFor(...args);
    const partial = await reader.read(cwd);
    t.ok('場所の判定だけ失敗したときも前回の勝者を使う', partial.vars.ANYWHERE === 'global' &&
      partial.vars.SHADOW === 'local' && !partial.unreadable.length && !partial.transient.length);
    await reader.read(cwd, { only });
    load = stalled;
    t.ok('同じ絞り込みなら順不同で前回値を使う', Boolean((await reader.read(cwd, { only: new Set([...only].reverse()) })).vars.HERE));
    load = fail;
    only.delete(local.id);
    t.ok('絞り込みから外した値を渡さない', Boolean((await reader.read(cwd, { only })).failed));
    t.ok('別の場所の値を渡さない', Boolean((await reader.read(main)).failed));
    gen++;
    const stale = await reader.read(cwd, { cachedOnly: true });
    t.ok('設定の変更後は前の世代の値を残さない', stale.failed && !Object.keys(stale.vars).length);
    load = () => previous;
    await reader.read(cwd);
    load = () => ({ vars: { ANYWHERE: 'global' }, entries: [{ name: 'ANYWHERE' }], unreadable: ['HERE'], errored: ['HERE'] });
    const recovered = await reader.read(cwd);
    t.ok('一部の値を読めなくても同じ設定なら補う', recovered.vars.ANYWHERE === 'global' &&
      recovered.vars.HERE === 'local' && !recovered.unreadable.length && !recovered.transient.length);
    load = fail;
    await store.remove(all.id);
    t.ok('削除後は古い値を渡さない', Boolean((await reader.read(cwd)).failed));
    load = async () => { gen++; return { vars: { OLD: 'local' }, entries: [], unreadable: [] }; };
    t.ok('読み取り途中の変更でも古い値を返さない', !(await reader.read(cwd)).vars.OLD);
    t.ok('ログに例外の本文や値を含めない', logs.length > 0 && !/private-detail|local|global/.test(logs.join()));
    root = () => main;
    load = (...args) => store.envFor(...args);
    const register = name => store.create({ kind: 'secret', label: name, value: 'dummy', env: { name, scope: 'all' } });
    await register('ABSENT');
    saved.clear();
    const missing = await reader.read(cwd);
    const present = await reader.read(cwd, { cachedOnly: true });
    t.ok('この端末に値のない項目と渡せた値を区別する', !present.failed && present.vars.HERE === 'local' && !('ABSENT' in present.vars));
    const prompt = turnSecretsPrompt(missing, 'ja');
    t.ok('値がない項目は一覧で伝え、シェルで再試行を案内しない', prompt.instructions?.includes('ABSENT') &&
      !prompt.incomplete && !shellSecretsNotice(missing, 'ja'));
    const current = {};
    await readIfChanged(current, () => gen, async () => missing);
    t.ok('値がないだけなら起動前に読み直さない', current.secretsGen === gen);
    load = stalled;
    const pending = reader.read(cwd);
    await Promise.resolve();
    const quickMissing = await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve(null)))]);
    t.ok('値のない項目があっても更新を待たず読めない名前とほかの値を返す',
      quickMissing?.unreadable.join() === 'ABSENT' && quickMissing.vars.HERE === 'local' && !quickMissing.transient.length);
    load = (...args) => store.envFor(...args);
    const freeze = async record => {
      const runtime = turnSecretsPrompt(await reader.read(cwd), 'ja');
      return freezeParts(record, 'test', { secrets: runtime.instructions }, {}, { keep: runtime.incomplete ? ['secrets'] : [] });
    };
    const before = await freeze(null);
    const extra = await register('EXTRA');
    t.ok('追加した項目は読み取れる', Object.hasOwn((await reader.read(cwd)).vars, 'EXTRA'));
    const added = await freeze(before.next);
    await store.remove(extra.id);
    const removed = await freeze(added.next);
    t.ok('値のない項目があっても追加と削除が伝わる', added.changes[0]?.text?.includes('EXTRA') &&
      removed.changes[0]?.text?.includes('ABSENT') && !removed.changes[0].text.includes('EXTRA'));
    for (const [code, pending, retry] of [['SECRET_UNDECRYPTABLE', false, false], ['SECRET_LOCKED', false, false],
      ['SECRET_LOCKED', true, true], ['EIO', false, true]]) {
      error = Object.assign(new Error('private-detail'), { code, pending });
      gen++;   // 各失敗を前回分でなく今回の読みで判定する
      const result = await reader.read(cwd);
      const runtime = turnSecretsPrompt(result, 'ja');
      t.ok(code + ' の再試行判定 ' + pending, runtime.incomplete === retry && Boolean(shellSecretsNotice(result, 'ja')) === retry);
      t.ok('名前と理由だけを記録する ' + code, reasons.at(-1)?.name === 'ABSENT' && reasons.at(-1)?.code === code &&
        !JSON.stringify(reasons).includes('private-detail'));
      if (retry) {
        const held = await freeze(before.next);
        t.ok('一覧を保ったターンでも今回の失敗を伝える', !held.changes.length &&
          freezeNotice('ja', held.changes, runtime.unavailable)?.includes('ABSENT'));
      }
    }
    const late = Promise.withResolvers();
    const result = name => ({ vars: { [name]: 'dummy' }, entries: [{ name }], unreadable: [] });
    load = () => late.promise;
    const started = reader.read(main);
    await Promise.resolve();
    gen++;
    load = () => result('NEWER');
    await reader.read(main);
    late.resolve(result('EARLIER'));
    await started;
    load = fail;
    t.ok('遅れて完了した古い読みで新しい成功を上書きしない', Object.hasOwn((await reader.read(main)).vars, 'NEWER'));
  } finally { await fs.rm(dataDir, { recursive: true, force: true }); }

  const turn = {};
  const read = transient => readIfChanged(turn, () => gen, async () => ({ vars: {}, transient }));
  await read(['MISSING']);
  t.ok('読めなかったら同じ世代でも再試行し、成功後は省く', await read([]) !== null && await read([]) === null);
  const empty = freezeParts(null, 'test', { secrets: null }, {}, { keep: ['secrets'] });
  t.ok('初回の失敗は前の一覧を使った扱いにしない', empty.used.secrets === null && !empty.changes.length);
  const heading = 'ANYWHERE';
  const first = freezeParts(null, 'test', { secrets: heading });
  const kept = freezeParts(first.next, 'test', { secrets: null }, {}, { keep: ['secrets'] });
  t.ok('失敗時に一覧を取り消さず、回復時に重ねて知らせない', kept.used.secrets === heading && !kept.changes.length &&
    !freezeParts(kept.next, 'test', { secrets: heading }).changes.length);
  t.ok('本当に削除したときは伝える', freezeParts(kept.next, 'test', { secrets: null }).changes.length === 1);

  const fresh = name => ({ vars: { [name]: 'cached-dummy' }, entries: [{ name }], unreadable: [] });
  let cacheGen = 0, cacheReads = 0, loadNow = () => { cacheReads++; return fresh('FIRST'); };
  const cachedReader = createSecretsReader({ secrets: { envFor: () => loadNow() }, generation: () => cacheGen, waitMs: 100 });
  await cachedReader.read(cwd);
  t.ok('初回は読んで覚える', cacheReads === 1);
  const refreshing = Promise.withResolvers();
  loadNow = () => { cacheReads++; return refreshing.promise; };
  const quick = cachedReader.read(cwd);
  let quickSettled = false;
  quick.then(() => { quickSettled = true; });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  t.ok('全部そろった覚えがあれば、読み直しを待たずに前の値を返す', quickSettled && cacheReads === 2 && (await quick).vars.FIRST === 'cached-dummy');
  refreshing.resolve(fresh('SECOND'));
  await new Promise(resolve => setImmediate(resolve));
  t.ok('裏の読み直しで覚えを新しくする', (await cachedReader.read(cwd)).vars.SECOND === 'cached-dummy');

  cacheGen++;
  const changed = Promise.withResolvers();
  loadNow = () => changed.promise;
  const reread = cachedReader.read(cwd);
  let rereadSettled = false;
  reread.then(() => { rereadSettled = true; });
  await new Promise(resolve => setImmediate(resolve));
  t.ok('世代が進んだら覚えを返さず読み直す', !rereadSettled);
  changed.resolve(fresh('CHANGED'));
  t.ok('読み直した世代の値を返す', (await reread).vars.CHANGED === 'cached-dummy');

  let sharedReads = 0;
  const shared = Promise.withResolvers();
  const sharedReader = createSecretsReader({
    secrets: { envFor: () => { sharedReads++; return shared.promise; } },
    generation: () => cacheGen,
    waitMs: 100,
  });
  const firstShared = sharedReader.read(cwd);
  const secondShared = sharedReader.read(cwd);
  await Promise.resolve();
  t.ok('同じ条件の同時の読みは 1 本にする', sharedReads === 1, `reads=${sharedReads}`);
  shared.resolve(fresh('SHARED'));
  await Promise.all([firstShared, secondShared]);

  const lateRead = Promise.withResolvers();
  let attempts = 0;
  const limited = createSecretsReader({
    secrets: { envFor: () => { attempts++; return lateRead.promise; } },
    generation: () => cacheGen, waitMs: 10,
  });
  const timedOut = await limited.read(cwd);
  const next = limited.read(cwd);
  await Promise.resolve();
  lateRead.resolve(fresh('LATE'));
  t.ok('時間切れ後も未完了の読みを共有する', timedOut.failed === 'SECRETS_TIMEOUT' &&
    Object.hasOwn((await next).vars, 'LATE') && attempts === 1);

  // readScoped: 読んでいる間に設定が変わったら、絞り込みを決める所から読み直す
  const ids = { KEPT: 'kept', DROPPED: 'dropped' };
  let scopedGen = 0, scopedReads = 0, allowed = null, onRead = null;
  const scopedLogs = [];
  const scopedReader = createSecretsReader({ generation: () => scopedGen, waitMs: 1000, log: s => scopedLogs.push(s), secrets: {
    envFor: async (_cwd, { only }) => {
      scopedReads++;
      onRead?.();
      const names = Object.keys(ids).filter(n => !only || only.has(ids[n]));
      return { vars: Object.fromEntries(names.map(n => [n, 'dummy'])), entries: names.map(n => ({ name: n })), unreadable: [] };
    },
  } });
  const readScoped = () => scopedReader.readScoped(cwd, async () => allowed && new Set(allowed));
  // 最初の読みの最中に、共有の登録が next へ変わる（保存で世代が進む）
  const changeOnFirstRead = (next) => { scopedGen++; onRead = () => { onRead = null; allowed = next; scopedGen++; }; };

  allowed = [ids.KEPT, ids.DROPPED];
  changeOnFirstRead([ids.KEPT]);
  t.ok('読んでいる間に絞り込みから外れた値は渡さない', Object.keys((await readScoped()).vars).join() === 'KEPT');

  allowed = null;
  changeOnFirstRead([ids.KEPT]);
  t.ok('読んでいる間に絞り込みが決まったら、決まった id だけを返す', Object.keys((await readScoped()).vars).join() === 'KEPT');

  allowed = null;
  changeOnFirstRead(null);
  scopedReads = 0;
  scopedLogs.length = 0;
  const settled = await readScoped();
  t.ok('世代が変わっただけなら読み直して返し、渡せなかった記録を残さない', !settled.failed &&
    Object.keys(settled.vars).join() === 'KEPT,DROPPED' && scopedReads === 2 && !scopedLogs.length);

  scopedGen++;
  onRead = () => { scopedGen++; };
  scopedReads = 0;
  const unsettled = await readScoped();
  t.ok('読むたびに変わるなら上限で止まり、値は空', unsettled.failed === 'SECRETS_CHANGED' &&
    !Object.keys(unsettled.vars).length && scopedReads === 3 && scopedLogs.join() === 'NOT_PASSED SECRETS_CHANGED');
}
