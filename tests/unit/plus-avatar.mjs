import {
  AVATAR_MAX_BYTES, AVATAR_PAN_LIMIT, AVATAR_ZOOM, AvatarError, avatarFailure, avatarVersionOf, browserAvatarActions, clampPan, clampZoom,
  cropRect, desktopAvatarActions, mobileAvatarActions, previewRect,
} from '../../web/plus-avatar.mjs';
import { avatarBytes, avatarType, createPlusAvatar, serveAvatar } from '../../core/plus/avatar.mjs';
import { PlusError, createPlusClient } from '../../core/plus/client.mjs';

export const name = 'plus-avatar';
export const title = 'プロフィール画像: 切り抜きの計算・失敗の種類・デスクトップ版・ブラウザー版・スマホのアプリの口・core の検査と HTTP の口';

const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 0, 0, 0]), Buffer.from('WEBP'), Buffer.from('VP8 data')]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

async function failureOf(run) {
  try { await run(); } catch (error) { return error; }
  return null;
}

export default async function (t) {
  // 版の値: null は「画像なし」、正の整数は版、そのほかは「この Plus は画像を持たない」
  t.ok('版: null・正の整数だけ通し、0・負・小数・文字列は undefined',
    avatarVersionOf(null) === null && avatarVersionOf(3) === 3 && avatarVersionOf(0) === undefined && avatarVersionOf(-1) === undefined
    && avatarVersionOf(1.5) === undefined && avatarVersionOf('3') === undefined && avatarVersionOf(undefined) === undefined);

  // HTTP の状態 → 画面の失敗の種類
  t.ok('失敗の種類: 413・400・409・429・503・そのほか', [[413, 'tooLarge'], [400, 'image'], [409, 'noGooglePhoto'], [429, 'busy'], [503, 'unavailable'], [500, 'failed'], [undefined, 'failed']]
    .every(([status, code]) => avatarFailure(status) instanceof AvatarError && avatarFailure(status).code === code));

  // 切り抜き: つまみと位置は幅の中に収まり、書き出す正方形は画像の外に出ない
  t.ok('拡大: 幅の外・数でない値は幅の中へ', clampZoom(0) === AVATAR_ZOOM.min && clampZoom(9) === AVATAR_ZOOM.max && clampZoom(NaN) === AVATAR_ZOOM.initial && clampZoom(1.5) === 1.5);
  const wide = { width: 1600, height: 800 };
  const square = { width: 800, height: 800 };
  t.ok('位置: 画像なしなら上限の幅、画像があれば短い辺の向きはほとんど動かせない',
    clampPan({ x: 9, y: -9 }).x === AVATAR_PAN_LIMIT && clampPan({ x: 9, y: -9 }).y === -AVATAR_PAN_LIMIT
    && Math.abs(clampPan({ x: 0, y: 9 }, wide, 1).y) < 0.1 && clampPan({ x: 9, y: 0 }, wide, 1).x > 0.3
    && clampPan({ x: NaN, y: NaN }).x === 0);
  for (const image of [wide, square, { width: 600, height: 1200 }]) {
    for (const view of [{ zoom: 1, x: 0, y: 0 }, { zoom: 2.5, x: 9, y: 9 }, { zoom: 1.25, x: -9, y: -9 }, { zoom: 9, x: 0.2, y: -0.2 }]) {
      const rect = cropRect(image, view);
      t.ok(`切り抜き ${image.width}×${image.height} zoom ${view.zoom}: 正方形が画像の中に収まる`,
        rect.side > 0 && rect.sx >= 0 && rect.sy >= 0 && rect.sx + rect.side <= image.width + 1e-6 && rect.sy + rect.side <= image.height + 1e-6);
    }
  }
  const small = cropRect(square, { zoom: 2.5, x: 0, y: 0 });
  const big = cropRect(square, { zoom: 1, x: 0, y: 0 });
  t.ok('拡大すると切り抜きの正方形は小さくなり、真ん中を指す', small.side < big.side && Math.abs(small.sx + small.side / 2 - 400) < 1e-6);
  const preview = previewRect(wide, { zoom: 1, x: 0, y: 0 }, 320);
  t.ok('枠の絵: 短い辺が枠いっぱいで真ん中', preview.height === 320 && preview.width === 640 && preview.dx === -160 && preview.dy === 0);

  // デスクトップ版の口
  const calls = [];
  const changes = [];
  const desktop = desktopAvatarActions(async (command, args) => { calls.push([command, args]); return { avatarVersion: command === 'plusAvatarDelete' ? null : 7 }; }, v => changes.push(v));
  await desktop.set(new Blob([webp], { type: 'image/webp' }));
  await desktop.google();
  await desktop.remove();
  t.ok('デスクトップ: 変えたら新しい版（消したら null）を表示へ知らせる',
    JSON.stringify(calls.map(c => c[0])) === JSON.stringify(['plusAvatarSet', 'plusAvatarGoogle', 'plusAvatarDelete'])
    && typeof calls[0][1].image === 'string' && Buffer.from(calls[0][1].image, 'base64').equals(webp)
    && JSON.stringify(changes) === JSON.stringify([7, 7, null]));
  t.ok('デスクトップ: 画像の URL は uid と版を持つ', desktop.url('a b', 4) === '/plus-avatar/a%20b?v=4');
  const refused = desktopAvatarActions(async () => { throw Object.assign(new Error('x'), { code: 'too_large' }); }, v => changes.push(v));
  const refusal = await failureOf(() => refused.google());
  t.ok('デスクトップ: Plus の誤りの code から失敗の種類を戻す（表示は変えない）', refusal instanceof AvatarError && refusal.code === 'tooLarge' && changes.length === 3);

  // ブラウザー版の口
  const sent = [];
  const browserChanges = [];
  const account = { csrf: 'csrf-1', avatarVersion: null };
  const reply = { ok: true, status: 200, json: async () => ({ avatarVersion: 5 }) };
  const browser = browserAvatarActions({ loadSession: async () => ({ account }) }, { fetch: async (path, init) => { sent.push([path, init]); return reply; }, changed: v => browserChanges.push(v) });
  await browser.set(new Blob([webp]));
  await browser.google();
  t.ok('ブラウザー: CSRF の札付きで同じオリジンの口を呼び、新しい版を session に書き戻す',
    sent[0][0] === '/session/account/avatar' && sent[0][1].method === 'PUT' && sent[0][1].headers['X-CSRF-Token'] === 'csrf-1' && sent[0][1].credentials === 'same-origin'
    && sent[1][0] === '/session/account/avatar/google' && sent[1][1].method === 'POST' && !('Content-Type' in sent[1][1].headers)
    && account.avatarVersion === 5 && JSON.stringify(browserChanges) === JSON.stringify([5, 5]));
  const deniedBrowser = browserAvatarActions({ loadSession: async () => ({ account }) }, { fetch: async () => ({ ok: false, status: 413, json: async () => ({}) }), changed: v => browserChanges.push(v) });
  const denied = await failureOf(() => deniedBrowser.set(new Blob([webp])));
  const offline = await failureOf(() => browserAvatarActions({ loadSession: async () => ({ account }) }, { fetch: async () => { throw new TypeError('offline'); }, changed() {} }).remove());
  t.ok('ブラウザー: 413 は大きすぎ、つながらないときは failed', denied?.code === 'tooLarge' && offline?.code === 'failed' && browserChanges.length === 2);

  // スマホのアプリの中の口（plyRemote.account.avatar）
  const bridgeCalls = [];
  const mobileChanges = [];
  const dataUrl = `data:image/webp;base64,${webp.toString('base64')}`;
  const bridge = {
    image: async version => { bridgeCalls.push(['image', version]); return { src: version === 3 ? dataUrl : version === 4 ? 'javascript:alert(1)' : null }; },
    set: async image => { bridgeCalls.push(['set', image]); return { avatarVersion: 8 }; },
    google: async () => { bridgeCalls.push(['google']); return { avatarVersion: 9 }; },
    remove: async () => { bridgeCalls.push(['remove']); return { avatarVersion: null }; },
  };
  const mobile = mobileAvatarActions(bridge, v => mobileChanges.push(v));
  t.ok('スマホ: 読むまで URL は空', mobile.url('u1', 3) === '');
  const loaded = await mobile.load('u1', 3);
  await mobile.load('u1', 3);
  t.ok('スマホ: 殻から data: の URL を読み、同じ uid・版は覚えて読み直さない',
    loaded === dataUrl && mobile.url('u1', 3) === dataUrl && mobile.url('u2', 3) === '' && bridgeCalls.filter(c => c[0] === 'image').length === 1);
  t.ok('スマホ: 画像でない URL・無い画像は使わない', await mobile.load('u1', 4) === undefined && await mobile.load('u1', 5) === undefined && mobile.url('u1', 4) === '');
  await mobile.set(new Blob([webp], { type: 'image/webp' }));
  await mobile.google();
  await mobile.remove();
  t.ok('スマホ: 送る画像は base64、変えたら新しい版（消したら null）を表示へ知らせる',
    Buffer.from(bridgeCalls.find(c => c[0] === 'set')[1], 'base64').equals(webp) && JSON.stringify(mobileChanges) === JSON.stringify([8, 9, null]));
  const mobileFailure = async reply => failureOf(() => mobileAvatarActions({ ...bridge, google: reply }, v => mobileChanges.push(v)).google());
  const [tooBig, unreachable, timedOut, thrown] = await Promise.all([
    mobileFailure(async () => ({ status: 413 })), mobileFailure(async () => ({ status: 0 })), mobileFailure(async () => null),
    mobileFailure(async () => { throw new Error('bridge'); }),
  ]);
  t.ok('スマホ: 殻の状態 413 は大きすぎ、届かない・返事が無い・殻の誤りは failed（表示は変えない）',
    tooBig?.code === 'tooLarge' && unreachable?.code === 'failed' && timedOut?.code === 'failed' && thrown?.code === 'failed' && mobileChanges.length === 3);
  const brokenImage = mobileAvatarActions({ ...bridge, image: async () => { throw new Error('x'); } }, () => {});
  t.ok('スマホ: 画像を読む殻の誤りは undefined（顔は 1 字のまま）', await brokenImage.load('u1', 3) === undefined);

  // core の検査: 形と大きさ
  t.ok('形: WebP・JPEG は通し、SVG・短すぎる物は通さない', avatarType(webp) === 'image/webp' && avatarType(jpeg) === 'image/jpeg' && avatarType(svg) === null && avatarType(Buffer.alloc(4)) === null);
  const bad = value => failureOf(() => avatarBytes(value));
  const badReasons = await Promise.all([bad(undefined), bad('***'), bad(''), bad(svg.toString('base64')), bad(Buffer.alloc(AVATAR_MAX_BYTES + 1, 1).toString('base64'))]);
  t.ok('base64: 画像でない・空・大きすぎる物は bad_request', badReasons.every(error => error instanceof PlusError && error.code === 'bad_request'));
  t.ok('base64: WebP は通る', avatarBytes(webp.toString('base64')).equals(webp));

  // core の口: Plus へ送り、session に版を覚えさせる
  const noted = [];
  const requests = [];
  let status = { signedIn: true, uid: 'u1', account: { uid: 'u1', avatarVersion: 9 } };
  const session = {
    snapshot: () => status,
    noteAvatar: (uid, version) => noted.push([uid, version]),
    client: { request: async (method, path, options) => {
      requests.push([method, path, options]);
      if (method === 'GET') return { bytes: webp, contentType: 'image/webp' };
      return { avatarVersion: method === 'DELETE' ? null : 9 };
    } },
  };
  const avatar = createPlusAvatar({ session });
  t.ok('set: 検査した画像を raw で送り、返った版を覚える', (await avatar.set({ image: webp.toString('base64') })).avatarVersion === 9
    && requests[0][0] === 'PUT' && requests[0][1] === '/v1/account/avatar' && requests[0][2].raw.equals(webp) && requests[0][2].expectedUid === 'u1');
  t.ok('remove: 版を null にする', (await avatar.remove()).avatarVersion === null && JSON.stringify(noted.at(-1)) === JSON.stringify(['u1', null]));
  await avatar.google();
  t.ok('google: Plus の POST', requests.at(-1)[0] === 'POST' && requests.at(-1)[1] === '/v1/account/avatar/google');
  const found = await avatar.read('u1', '9');
  const stale = await avatar.read('u1', '8');
  t.ok('read: 今の版は長く覚えさせ、古い版は覚えさせない', found.current === true && found.contentType === 'image/webp' && stale.current === false);
  t.ok('read: 不正な uid・ログアウト中は null', await avatar.read('../x', '1') === null && await createPlusAvatar({ session: { ...session, snapshot: () => ({ signedIn: false }) } }).read('u1', '1') === null);
  const signedOut = await failureOf(() => createPlusAvatar({ session: { ...session, snapshot: () => ({ signedIn: false }) } }).remove());
  t.ok('ログアウト中の変更は 401', signedOut instanceof PlusError && signedOut.status === 401);
  const mismatch = createPlusAvatar({ session: { ...session, client: { request: async () => ({ bytes: svg, contentType: 'image/svg+xml' }) } } });
  t.ok('read: Plus が画像でない物を返したら null', await mismatch.read('u1', '1') === null);
  status = { signedIn: true, uid: 'u1', account: { uid: 'u1', avatarVersion: 10 } };
  t.ok('read: 自分の画像の版が変わっていたら、古い版は覚えさせない', (await avatar.read('u1', '9')).current === false);

  t.ok('read: 本文の上限を Plus の client に渡す', requests.some(([method, , options]) => method === 'GET' && options.binary === true && options.maxBytes === AVATAR_MAX_BYTES));

  // Plus の client: 上限を超える本文は、全部読む前にやめる
  const clientWith = (response) => createPlusClient({ config: { apiBase: 'http://plus.test' }, getIdToken: async () => 'id', fetchFn: async () => response() });
  const streamOf = (chunks, headers = {}) => {
    const state = { pulled: 0, cancelled: false };
    const body = new ReadableStream({
      pull(controller) {
        if (state.pulled >= chunks.length) return controller.close();
        controller.enqueue(chunks[state.pulled++]);
      },
      cancel() { state.cancelled = true; },
    });
    return { state, response: () => new Response(body, { status: 200, headers: { 'content-type': 'image/webp', ...headers } }) };
  };
  const chunk = new Uint8Array(32 * 1024);
  const declared = streamOf([chunk, chunk, chunk, chunk, chunk, chunk], { 'content-length': String(6 * chunk.length) });
  const refusedDeclared = await failureOf(() => clientWith(declared.response).request('GET', '/v1/avatars/u1', { binary: true, maxBytes: AVATAR_MAX_BYTES }));
  t.ok('client: Content-Length が上限を超えるなら、本文を読まずに止めて too_large（6 個のうち、流れの先読みの 1 個まで）', refusedDeclared instanceof PlusError && refusedDeclared.code === 'too_large'
    && declared.state.pulled <= 1 && declared.state.cancelled === true, JSON.stringify({ code: refusedDeclared?.code, ...declared.state }));
  const undeclared = streamOf(Array.from({ length: 100 }, () => chunk));
  const refusedStream = await failureOf(() => clientWith(undeclared.response).request('GET', '/v1/avatars/u1', { binary: true, maxBytes: AVATAR_MAX_BYTES }));
  t.ok('client: Content-Length が無くても、上限を超えた時点で読むのをやめる（100 個のうち最初の数個だけ）', refusedStream?.code === 'too_large'
    && undeclared.state.pulled <= 6 && undeclared.state.cancelled === true, JSON.stringify({ code: refusedStream?.code, ...undeclared.state }));
  const tinyBody = streamOf([webp], { 'content-length': String(webp.length) });
  const readSmall = await clientWith(tinyBody.response).request('GET', '/v1/avatars/u1', { binary: true, maxBytes: AVATAR_MAX_BYTES });
  t.ok('client: 上限の内なら今までどおり { bytes, contentType }', Buffer.from(readSmall.bytes).equals(webp) && readSmall.contentType === 'image/webp');
  const exact = streamOf([new Uint8Array(AVATAR_MAX_BYTES)]);
  t.ok('client: ちょうど上限の本文は通す', (await clientWith(exact.response).request('GET', '/v1/avatars/u1', { binary: true, maxBytes: AVATAR_MAX_BYTES })).bytes.length === AVATAR_MAX_BYTES);
  const tooBigForAvatar = createPlusAvatar({ session: { ...session, client: { request: (...args) => clientWith(declared.response).request(...args) } } });
  t.ok('read: 上限を超える本文は null（誤りにしない）', await tooBigForAvatar.read('u1', '1') === null);

  // HTTP の口
  const serve = async (method, path) => {
    const out = { headers: null, status: 0, body: undefined };
    const res = { writeHead: (code, headers) => { out.status = code; out.headers = headers; }, end: body => { out.body = body; } };
    const url = new URL(path, 'http://localhost');
    out.handled = await serveAvatar(avatar, { method }, res, url);
    return out;
  };
  const okay = await serve('GET', '/plus-avatar/u1?v=10');
  t.ok('HTTP: 画像は sandbox の CSP と nosniff 付き・版付きは immutable', okay.status === 200 && okay.headers['content-type'] === 'image/webp'
    && okay.headers['cache-control'].includes('immutable') && okay.headers['x-content-type-options'] === 'nosniff' && okay.headers['content-security-policy'].startsWith('sandbox'));
  t.ok('HTTP: HEAD は本文なし・POST は 405・口の外は扱わない・版の無い要求は覚えさせない',
    (await serve('HEAD', '/plus-avatar/u1?v=10')).body === undefined && (await serve('POST', '/plus-avatar/u1')).status === 405
    && (await serve('GET', '/other/u1')).handled === false && (await serve('GET', '/plus-avatar/u1')).headers['cache-control'] === 'private, no-cache');
  t.ok('HTTP: 見せられない画像は 404', (await serve('GET', '/plus-avatar/..%2Fx?v=1')).status === 404 || (await serve('GET', '/plus-avatar/..%2Fx?v=1')).handled === false);
}
