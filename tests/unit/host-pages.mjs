// 主の画面から開く別ホストのページの行き先（desktop/host-pages.cjs）: 接続の記録だけから決め、接続が無い・切れた・登録を外したら使えない
import assert from 'node:assert/strict';
import { createHostPages } from '../../desktop/host-pages.cjs';

export const name = 'host-pages';
export const title = '別ホストのページの行き先: 接続の記録から決める・資格を partition に入れる・外したら閉じる';

const A = 'a'.repeat(26), B = 'b'.repeat(26);

function setup() {
  const opened = new Set([A]), proxies = new Map(), stale = [], sessions = new Map(), windows = new Map();
  const proxy = (port, { state = 'connected', via = 'own' } = {}) => ({ port, isolatedPort: port + 1, token: 'secret-' + port, status: { state }, link: { via } });
  proxies.set(A, proxy(4100));
  proxies.set(B, proxy(4200));
  const fromPartition = name => {
    if (!sessions.has(name)) sessions.set(name, { set: [], cookies: { set: async value => { sessions.get(name).set.push(value); } }, setPermissionRequestHandler(fn) { this.permission = fn; } });
    return sessions.get(name);
  };
  const pages = createHostPages({ session: { fromPartition }, partitionFor: id => `persist:remote-${id}`, device: async () => ({ proxy: async id => proxies.get(id) ?? null }),
    opened: id => opened.has(id), windowOf: id => windows.get(id) ?? null, onStale: id => stale.push(id) });
  return { pages, opened, proxies, proxy, stale, sessions, windows };
}

export default async function(t) {
  {
    const s = setup();
    assert.equal(s.pages.context(A), null, '用意する前は行き先が無い');
    const ctx = await s.pages.prepare(A);
    assert.deepEqual(ctx, { hostId: A, origin: 'http://127.0.0.1:4100', isolatedPort: 4101, partition: `persist:remote-${A}` });
    const [cookie] = s.sessions.get(`persist:remote-${A}`).set;
    assert.deepEqual({ ...cookie, value: undefined }, { url: 'http://127.0.0.1:4100', name: 'pleiad_remote_token', path: '/', httpOnly: true, sameSite: 'strict', value: undefined });
    assert.equal(JSON.stringify(ctx).includes('secret'), false, '資格は画面側へ渡る値に入れない');
    assert.equal(await s.pages.prepare(B), null, '主の画面が口を開いていないホストは、接続の記録があっても使わない');
    assert.equal(s.sessions.has(`persist:remote-${B}`), false);
    assert.equal(await s.pages.prepare('../x'), null);
    t.ok('主の画面がつないでいるホストだけ、接続の記録から行き先を作る', true);
  }
  {
    const s = setup();
    s.proxies.set(A, s.proxy(4100, { state: 'offline' }));
    assert.equal(await s.pages.prepare(A), null, '切れている間は開かない');
    s.proxies.set(A, s.proxy(4100));
    await s.pages.prepare(A);
    s.proxies.set(A, s.proxy(4300));
    assert.equal((await s.pages.prepare(A)).origin, 'http://127.0.0.1:4300');
    assert.deepEqual(s.stale, [A], '口が作り直されたら、前の口のタブを閉じる');
    s.pages.drop(A);
    assert.equal(s.pages.context(A), null);
    s.pages.drop(A);
    assert.deepEqual(s.stale, [A, A], '用意していないホストには知らせない');
    s.proxies.set(A, s.proxy(4400, { via: 'plus' }));
    await s.pages.prepare(A);
    s.pages.dropVia('own');
    assert.notEqual(s.pages.context(A), null);
    s.pages.dropVia('plus');
    assert.equal(s.pages.context(A), null, 'Plus を使わない設定にしたら、Plus でつないだホストの行き先を忘れる');
    t.ok('切断・登録解除・作り直しの後は、古い行き先を使わない', true);
  }
  {
    // 資格を入れている間に主の画面が口を閉じた
    const s = setup();
    const ses = { cookies: { set: async () => { s.opened.delete(A); } }, setPermissionRequestHandler() {} };
    const pages = createHostPages({ session: { fromPartition: () => ses }, partitionFor: id => id, device: async () => ({ proxy: async () => s.proxies.get(A) }), opened: id => s.opened.has(id) });
    assert.equal(await pages.prepare(A), null);
    assert.equal(pages.context(A), null);
    t.ok('用意の途中で口が閉じたら開かない', true);
  }
  {
    const s = setup();
    await s.pages.prepare(A);
    const ses = s.sessions.get(`persist:remote-${A}`);
    const ask = (permission, requestingUrl, { contents = 'view', isMainFrame = true, mediaTypes } = {}) => {
      let answer; ses.permission(contents, permission, value => { answer = value; }, { isMainFrame, requestingUrl, mediaTypes }); return answer;
    };
    assert.equal(ask('clipboard-sanitized-write', 'http://127.0.0.1:4100/x'), true, 'コピーのボタンは通す');
    assert.equal(ask('clipboard-sanitized-write', 'http://127.0.0.1:4100/x', { isMainFrame: false }), false);
    assert.equal(ask('clipboard-sanitized-write', 'http://v1.localhost:4101/x'), false, '隔離のページには渡さない');
    for (const permission of ['geolocation', 'notifications', 'clipboard-read', 'fullscreen']) assert.equal(ask(permission, 'http://127.0.0.1:4100/x'), false, permission);
    assert.equal(ask('media', 'http://127.0.0.1:4100/x', { mediaTypes: ['audio'] }), false, 'マイクはリモートの窓の本体だけ');
    s.windows.set(A, { origin: 'http://127.0.0.1:4100', contents: 'window' });
    assert.equal(ask('media', 'http://127.0.0.1:4100/x', { contents: 'window', mediaTypes: ['audio'] }), true);
    assert.equal(ask('media', 'http://127.0.0.1:4100/x', { contents: 'window', mediaTypes: ['audio', 'video'] }), false);
    assert.equal(ask('media', 'http://127.0.0.1:4100/x', { contents: 'view', mediaTypes: ['audio'] }), false);
    t.ok('partition の権限は、コピーのボタンのほかは断る（主の窓の権限を渡さない）', true);
  }
}
