// 端末の画面ファイルの個別配信と、旧端末向けの束（docs/specs/remote-relay.md）。
// 中継をこのプロセスで、fake バックエンドのサーバーを別プロセスで立てる。LLM もネットワークも使わない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRelay } from '../../relay/server.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { encodeBundle, bundleKey, STATIC_FILES_HEADER } from '../../core/remote/static-bundle.mjs';
import { decodeBundle } from '../lib/static-bundle.mjs';
import { createStaticBundle } from '../../core/static-bundle.mjs';

export const name = 'remote-static-bundle';
export const title = 'リモート画面の個別配信・中継を通る要求数とバイト数・旧ホストと旧端末との互換';

const SECRET = crypto.randomBytes(32).toString('base64url');
const MIME = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function within(p, ms, label) {
  let timer;
  return Promise.race([
    Promise.resolve(p).finally(() => clearTimeout(timer)),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} が ${ms}ms で終わらない`)), ms); }),
  ]);
}
const throws = fn => { try { fn(); return null; } catch (e) { return e; } };

function request(port, pathname, { method = 'GET', headers = {}, timeoutMs = 15_000, onFirstByte } = {}) {
  return within(new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, agent: false, headers }, res => {
      const parts = [];
      if (onFirstByte) res.once('data', onFirstByte);
      res.on('data', c => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  }), timeoutMs, `${method} ${pathname}`);
}

/** プロキシがホストへ流した要求（パスと応答の状態）を記録する。チャネルを張り直したら付け直す */
function recordHostRequests(proxy) {
  const seen = [];
  const ch = proxy.link.channel;
  const orig = ch.openHttp.bind(ch);
  const simulate = { holdBundle: true, legacyHost: false };
  ch.openHttp = opts => {
    const entry = { path: opts.path, bodyBytes: 0 };
    seen.push(entry);
    if (simulate.holdBundle && opts.path.startsWith('/static-bundle')) {
      // If a regression starts waiting for the bundle, its response never arrives.
      const withheld = new EventEmitter();
      withheld.end = withheld.reset = () => {};
      return withheld;
    }
    const headers = { ...opts.headers };
    if (simulate.legacyHost) delete headers[STATIC_FILES_HEADER];
    const stream = orig({ ...opts, headers });
    stream.on('data', chunk => { entry.bodyBytes += chunk.length; });
    return stream;
  };
  return { seen, simulate };
}

function waitConnected(device, hostId, ms = 10_000) {
  return within(new Promise(resolve => {
    const on = s => { if (s.hostId === hostId && s.state === 'connected') { device.off('status', on); resolve(); } };
    device.on('status', on);
    device.proxy(hostId).then(px => { if (px?.status.state === 'connected') { device.off('status', on); resolve(); } });
  }), ms, 'つながる');
}

export default async function (t) {
  // ---- 束の形
  const files = [
    { path: '/index.html', type: MIME['.html'], body: Buffer.from('<!doctype html><title>x</title>') },
    { path: '/a/b.mjs', type: MIME['.mjs'], body: Buffer.from('export const x = 1;\n') },
    { path: '/empty.css', type: MIME['.css'], body: Buffer.alloc(0) },
  ];
  const enc = encodeBundle(files);
  const dec = decodeBundle(enc.body);
  t.ok('束を作って読み戻すと、パス・型・中身が同じで key も合う',
    dec.key === enc.key && dec.key === bundleKey(files) && dec.files.size === 3 && dec.files.get('/a/b.mjs').body.equals(files[1].body)
    && dec.files.get('/empty.css').body.length === 0 && dec.files.get('/index.html').type === MIME['.html']);
  const flipped = Buffer.from(enc.body); flipped[flipped.length - 3] ^= 1;
  const truncated = enc.body.subarray(0, enc.body.length - 1);
  const evil = encodeBundle([{ path: '/../secret', type: 'text/plain', body: Buffer.from('x') }]);
  t.ok('中身が 1 バイト違う・途中で切れた・パスに .. がある束は読まない',
    /key mismatch/.test(throws(() => decodeBundle(flipped))?.message) && throws(() => decodeBundle(truncated)) != null
    && throws(() => decodeBundle(evil.body)) != null && throws(() => decodeBundle(Buffer.from('nope'))) != null);
  t.ok('key は中身だけで決まる（同じ中身なら同じ、1 字違えば違う）',
    bundleKey(files) === bundleKey(files.map(f => ({ ...f, body: Buffer.from(f.body) })))
    && bundleKey(files) !== bundleKey([files[0], { ...files[1], body: Buffer.from('export const x = 2;\n') }, files[2]]));

  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-static-bundle-')));
  try {
    // ---- ホストの束（web/ をディスクから読み直す開発の流れ）
    const web = path.join(scratch, 'web');
    await fs.mkdir(path.join(web, 'locales', 'ja'), { recursive: true });
    await fs.writeFile(path.join(web, 'index.html'), '<meta name="pleiad-build" content="">');
    await fs.writeFile(path.join(web, 'app.mjs'), 'export default 1;\n');
    await fs.writeFile(path.join(web, 'locales', 'ja', 'ui.json'), '{"a":"あ"}');
    await fs.writeFile(path.join(web, 'README.md'), 'not served in the bundle');
    const vendor = path.join(scratch, 'vendor.mjs');
    await fs.writeFile(vendor, 'export const i18n = 1;\n');
    const sb = createStaticBundle({
      webDir: web, mime: MIME,
      extra: () => [{ path: '/vendor/i18next.mjs', file: vendor, type: MIME['.mjs'] }],
      transform: (p, body) => (p === '/index.html' ? Buffer.from(String(body).replace('content=""', 'content="9.9.9+b"')) : body),
    });
    const b1 = await sb.current();
    const d1 = decodeBundle(b1.body);
    t.ok('束には MIME の分かる web/ のファイルと /vendor/i18next.mjs が入り、それ以外（README.md）は入らない',
      [...d1.files.keys()].sort().join(',') === '/app.mjs,/index.html,/locales/ja/ui.json,/vendor/i18next.mjs', [...d1.files.keys()].join(','));
    t.ok('index.html は配るときと同じく版を埋めてから束ねる', d1.files.get('/index.html').body.toString() === '<meta name="pleiad-build" content="9.9.9+b">');
    t.ok('変わっていなければ同じ束を使い回す', (await sb.current()) === b1);
    await new Promise(r => setTimeout(r, 20));
    await fs.writeFile(path.join(web, 'app.mjs'), 'export default 2;\n');
    const b2 = await sb.current();
    t.ok('web/ のファイルを書き換えると、再起動なしで次の束の key が変わり、中身も新しい',
      b2.key !== b1.key && decodeBundle(b2.body).files.get('/app.mjs').body.toString() === 'export default 2;\n');
    await fs.writeFile(path.join(web, 'new.css'), 'a{}');
    const b3 = await sb.current();
    t.ok('ファイルを足しても key が変わる', b3.key !== b2.key && decodeBundle(b3.body).files.has('/new.css'));

    // ---- 本物のホスト・中継・端末
    const relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
    const relayPort = (await relay.listen(0, '127.0.0.1')).port;
    const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir: path.join(scratch, 'data'), timeoutMs: 30_000 });
    const c = await within(open({ port: server.port, token: server.token }), 10_000, 'サーバーへの接続');
    const cmd = (command, args = {}) => within(c.cmd(command, args), 15_000, `コマンド ${command}`);
    const devices = [];
    const newDevice = (dir, proxyOptions = {}) => {
      const d = createRemoteDevice({ dir, app: 'test', name: 'phone', platform: 'android',
        proxyOptions: { backoff: { minMs: 200, maxMs: 1000, stableMs: 1000 }, connectTimeoutMs: 5000, requestWaitMs: 5000, ...proxyOptions } });
      devices.push(d);
      return d;
    };
    try {
      // ホストの口（直の接続）: 認証・304・縮め。ふつうの静的ファイルの応答は変わらない
      const noAuth = await request(server.port, '/static-bundle');
      t.ok('/static-bundle もホストの UI トークンが無ければ 401', noAuth.status === 401, String(noAuth.status));
      const auth = { cookie: `pleiad_token=${encodeURIComponent(server.token)}` };
      const full = await request(server.port, '/static-bundle', { headers: auth });
      const hostBundle = decodeBundle(full.body);
      const clientFile = await fs.readFile(path.join(ROOT, 'web', 'client.mjs'));
      const generatedClientFile = await fs.readFile(path.join(ROOT, 'web', 'generated', 'client.mjs'));
      t.ok('リモート配信に初回描画と共通読取の新旧名がそろう',
        ['/index.html', '/shell-bridge.mjs'].every(file => {
          const source = hostBundle.files.get(file)?.body.toString();
          return ['pleiadDesktop', 'plyDesktop', 'pleiadRemote', 'plyRemote'].every(key => source?.includes(key));
        }));
      t.ok('200 で束が返り、key の見出しと中身（client.mjs・辞書・i18next・版を埋めた index.html）が合う',
        full.status === 200 && full.headers['x-pleiad-bundle-key'] === hostBundle.key && !full.headers['content-encoding']
        && hostBundle.files.get('/generated/client.mjs').body.equals(generatedClientFile) && hostBundle.files.has('/locales/ja/ui.json') && hostBundle.files.has('/vendor/i18next.mjs')
        && /<meta name="pleiad-build" content="[^"]+">/.test(hostBundle.files.get('/index.html').body.toString()), `${full.status} ${full.body.length}`);
      const gzipped = await request(server.port, '/static-bundle', { headers: { ...auth, 'accept-encoding': 'gzip, deflate' } });
      t.ok('accept-encoding に gzip があれば /bulk/ と同じく content-encoding: gzip で縮めて返し、戻すと同じ束',
        gzipped.headers['content-encoding'] === 'gzip' && /accept-encoding/i.test(gzipped.headers.vary ?? '')
        && gzipped.body.length < full.body.length / 2 && zlib.gunzipSync(gzipped.body).equals(full.body), `${gzipped.body.length}/${full.body.length}`);
      const same = await request(server.port, `/static-bundle?have=${hostBundle.key}`, { headers: auth });
      t.ok('have が今の key なら 304（本文なし）', same.status === 304 && same.body.length === 0 && same.headers['x-pleiad-bundle-key'] === hostBundle.key, String(same.status));
      const direct = await request(server.port, '/client.mjs', { headers: auth });
      t.ok('直の接続（デスクトップ・ブラウザー）の静的ファイルは今までどおり 1 本ずつ同じ応答', direct.status === 200 && direct.body.equals(clientFile)
        && direct.headers['content-type'] === 'text/javascript; charset=utf-8' && !direct.headers['x-pleiad-bundle-key']);

      let from = c.mark();
      await cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${relayPort}`, enrollSecret: SECRET, enabled: true, hostName: 'desk-test' });
      await c.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from, ms: 10_000 });

      async function pairDevice(device) {
        const offer = await cmd('remotePairingStart');
        from = c.mark();
        const pairing = device.pair(offer.payload);
        pairing.catch(() => {});
        const req = await c.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from, ms: 10_000 });
        await cmd('remotePairingApprove', { id: req.request.id });
        return (await within(pairing, 15_000, 'ペアリング')).hostId;
      }

      const deviceDir = path.join(scratch, 'device');
      const device = newDevice(deviceDir);
      const hostId = await pairDevice(device);
      const proxy = await within(device.open(hostId), 10_000, 'プロキシを開く');
      await waitConnected(device, hostId);
      const { seen, simulate } = recordHostRequests(proxy);
      const navigate = `/?token=${proxy.token}`;
      let firstBytePaths;
      const root = await request(proxy.port, navigate, {
        headers: { accept: 'text/html', 'accept-encoding': 'gzip' },
        timeoutMs: 5000,
        onFirstByte: () => { firstBytePaths = seen.map(entry => entry.path); },
      });
      t.ok('束の応答を止めても HTML の最初のバイトが届く。そこまでに中継を通る要求は HTML の 1 件',
        root.status === 200 && firstBytePaths?.join(',') === '/', JSON.stringify(firstBytePaths));
      const setCookie = [root.headers['set-cookie'] ?? []].flat().join('\n');
      const html = zlib.gunzipSync(root.body).toString();
      t.ok('HTML は圧縮し、再利用せず、ホストの秘密を含めない',
        root.headers['cache-control'] === 'no-store' && root.headers['content-encoding'] === 'gzip'
        && /pleiad_remote_token=[^;]+; HttpOnly; SameSite=Strict; Path=\//.test(setCookie)
        && !setCookie.includes('pleiad_token') && !html.includes(server.token));
      const script = /src="(\/_static\/[^/]+\/generated\/client\.mjs)"/.exec(html)?.[1];
      const prefix = script?.split('/').slice(0, 3).join('/');
      t.ok('HTML にあるスクリプト・スタイル・import map の URL は同じ版',
        Boolean(prefix) && html.includes(`href="${prefix}/style.css"`) && html.includes(`"i18next": "${prefix}/vendor/i18next.mjs"`));
      const cookie = `pleiad_remote_token=${encodeURIComponent(proxy.token)}`;
      const filesForFrame = [script, `${prefix}/style.css`];
      const needed = await Promise.all(filesForFrame.map(file => request(proxy.port, file, { headers: { cookie } })));
      const deliveredBytes = seen.reduce((sum, entry) => sum + entry.bodyBytes, 0);
      t.ok('HTML と要求した画面ファイル 2 件だけを中継する。バイト数は 3 応答の本文の合計',
        seen.length === 3 && filesForFrame.every(file => seen.some(entry => entry.path === file))
        && needed.every(response => response.status === 200) && needed[0].body.equals(generatedClientFile)
        && needed[1].body.equals(hostBundle.files.get('/style.css').body)
        && seen[0].bodyBytes === root.body.length
        && deliveredBytes === root.body.length + needed[0].body.length + needed[1].body.length
        && deliveredBytes < gzipped.body.length, `${JSON.stringify(seen)}, bundle=${gzipped.body.length}`);
      const withoutCookie = await request(proxy.port, script);
      const stale = await request(proxy.port, '/_static/previous/generated/client.mjs', { headers: { cookie } });
      const head = await request(proxy.port, script, { method: 'HEAD', headers: { cookie } });
      t.ok('版の付いたファイルも認証が必要。異なる版には現行ファイルを返さず HEAD の本文は 0 バイト',
        withoutCookie.status === 401 && stale.status === 404 && head.status === 200 && !head.body.length
        && Number(head.headers['content-length']) === generatedClientFile.length);

      // Older hosts drop the capability header at their forwarding boundary.
      simulate.legacyHost = true;
      const oldHostRoot = await request(proxy.port, navigate);
      const oldHostAsset = await request(proxy.port, '/generated/client.mjs', { headers: { cookie } });
      // 共通の束には人の印を入れず、窓ごとに配る HTML にだけ最初の持ち主の印を入れる。
      const bundledHtml = hostBundle.files.get('/index.html').body.toString();
      const firstOwnerHtml = bundledHtml.replace('</head>', '<meta name="pleiad-person" content=""></head>');
      t.ok('新端末と旧ホストは通常の HTML と個別 URL で開く',
        !bundledHtml.includes('name="pleiad-person"') && firstOwnerHtml !== bundledHtml
        && oldHostRoot.status === 200 && oldHostRoot.body.equals(Buffer.from(firstOwnerHtml))
        && oldHostAsset.status === 200 && oldHostAsset.body.equals(generatedClientFile));

      // An already shipped device asks for the bundle and sends the stored key on its next open.
      simulate.holdBundle = false;
      const oldDevice = await request(proxy.port, '/static-bundle?have=', { headers: { cookie, 'accept-encoding': 'gzip' } });
      const oldDeviceReload = await request(proxy.port, `/static-bundle?have=${hostBundle.key}`, { headers: { cookie } });
      t.ok('旧端末と新ホストは従来の束と 304 で開く',
        oldDevice.status === 200 && oldDevice.headers['content-encoding'] === 'gzip'
        && zlib.gunzipSync(oldDevice.body).equals(full.body) && oldDeviceReload.status === 304 && !oldDeviceReload.body.length);
    } finally {
      for (const d of devices) await within(d.closeAll(), 5000, 'プロキシを閉じる').catch(e => t.note(e.message));
      c.close();
      await within(server.stop(), 15_000, 'サーバーの停止').catch(e => t.note(e.message));
      await within(relay.close(), 5000, '中継の停止').catch(e => t.note(e.message));
    }
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
