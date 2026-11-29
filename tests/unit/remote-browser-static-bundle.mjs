import { gzipSync } from 'node:zlib';
import { encodeBundle } from '../../core/remote/static-bundle.mjs';
import { BUNDLE_KEY_HEADER, BUNDLE_PATH } from '../../web/remote/browser-wire.mjs';
import { checkBundle, clearBundles } from '../../web/remote/browser-static-bundle.mjs';

export const name = 'remote-browser-static-bundle';
export const title = 'ブラウザー端末: 画面の束の再確認と保存領域の失効';

export default async function (t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const stores = new Map();
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: {
    keys: async () => [...stores.keys()],
    delete: async name => stores.delete(name),
    open: async name => {
      if (!stores.has(name)) stores.set(name, new Map());
      const entries = stores.get(name);
      return {
        match: async path => entries.get(path)?.clone(),
        put: async (path, response) => { entries.set(path, response); },
        delete: async path => entries.delete(path),
      };
    },
  } });
  const create = text => encodeBundle([
    { path: '/index.html', type: 'text/html', body: Buffer.from(text) },
    { path: '/client.mjs', type: 'text/javascript', body: Buffer.from('export {};') },
  ]);
  let current = create('first');
  const requests = [];
  const fetchBundle = async have => {
    const status = have === current.key ? 304 : 200;
    requests.push({ have, status });
    return new Response(status === 304 ? null : gzipSync(current.body), { status, headers: {
      [BUNDLE_KEY_HEADER]: current.key, 'content-encoding': 'gzip',
    } });
  };
  const check = (host, workspace = 'personal') => checkBundle({ host, workspace, fetchBundle, isActive: () => true });
  const html = bundle => new TextDecoder().decode(bundle.files.get('/index.html').body);
  try {
    const first = await check('desk');
    const reopened = await check('desk');
    t.ok('初回は gzip の束を保存し、次は 304 の 1 往復で保存済みの画面を返す',
      html(first) === 'first' && html(reopened) === 'first' && requests.length === 2 &&
      requests[0].have === '' && requests[1].have === first.key && requests[1].status === 304);
    current = create('updated');
    t.ok('版が変わると新しい束に差し替える',
      html(await check('desk')) === 'updated' && requests.at(-1).status === 200 &&
      requests.at(-1).have === first.key);
    await check('cloud');
    const newHost = requests.at(-1).have === '';
    await check('desk', 'organization');
    t.ok('同じ版でも別のホストとワークスペースは束を共有しない', newHost && requests.at(-1).have === '');
    await clearBundles('desk', 'organization');
    await check('desk');
    t.ok('権限を変更したワークスペースの束だけ消せる', requests.at(-1).status === 304 && stores.size === 2);
    await clearBundles('desk');
    await check('cloud');
    t.ok('取り消したホストの束を消しても別のホストは 304 で使える',
      stores.size === 1 && requests.at(-1).status === 304);
    [...stores.values()][0].set(BUNDLE_PATH, new Response('corrupt', { headers: { [BUNDLE_KEY_HEADER]: current.key } }));
    t.ok('保存した束が壊れていれば空の版で取り直す',
      html(await check('cloud')) === 'updated' && requests.at(-1).have === '');
    const start = requests.length;
    const retry = await checkBundle({ host: 'cloud', workspace: 'personal', isActive: () => true, fetchBundle: have => have
      ? new Response(null, { status: 304, headers: { [BUNDLE_KEY_HEADER]: first.key } }) : fetchBundle(have) });
    t.ok('304 の版が一致しなければ保存を捨てて取り直す', html(retry) === 'updated' && requests.length === start + 1 &&
      requests.at(-1).have === '');
    let active = true;
    const revoked = await checkBundle({ host: 'desk', workspace: 'personal', isActive: () => active, async fetchBundle(have) {
      active = false;
      await clearBundles('desk');
      return fetchBundle(have);
    } });
    t.ok('束の取得中に取り消すと保存領域を作り直さない', revoked === null && stores.size === 1);
  } finally {
    if (original) Object.defineProperty(globalThis, 'caches', original);
    else delete globalThis.caches;
  }
}
