// 隔離の origin の中身（core/isolated-routes.mjs・html-keys.mjs）。
//   - /viz/<束のハッシュ>/<相対パス>: 目録から引いた中身を、応答のヘッダーの CSP（sandbox・束のパスだけの読み先）で返す。
//     入口は ?embed= で会話の枠と同じ包み（meta の CSP は書かない）。?once=<印> の出どころだけ足す
//   - /f/<鍵>/<相対パス>: HTML のファイルのフォルダーの下だけ。外・ドットで始まる名前・データ置き場・期限切れの鍵は 404
//   - `..`・区切りの混じり・知らない束は 404。HEAD は中身なし。Host が違えば 421（リスナー）
//   - 実際のサーバー: 可視化の行が束を持ち、隔離の port がその束を配る
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createIsolatedRoutes, relativeSegments } from '../../core/isolated-routes.mjs';
import { startIsolatedServer } from '../../core/isolated-server.mjs';
import { createHtmlKeys } from '../../core/html-keys.mjs';
import { APP_SANDBOX } from '../../core/preview-policy.mjs';
import { fileMark, vizMark } from '../../core/isolated-origins.mjs';
import crypto from 'node:crypto';
import { collectBundle } from '../../core/viz-bundle.mjs';
import { storeOriginal, PRESENT_MAX_BYTES } from '../../core/present-file.mjs';
import { TEXT_LIMIT } from '../../core/file-preview.mjs';
import { waitFor } from '../lib/holder-harness.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { VISUALIZE_START as S, VISUALIZE_END as E } from '../../web/visualize-reference.mjs';

export const name = 'isolated-routes';
export const title = '隔離の origin の可視化の束と HTML のファイル（ヘッダーの CSP・フォルダーの外・鍵の期限・一度だけの印・実際のサーバー）';

function request({ port, pathname = '/', method = 'GET', host = `localhost:${port}`, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, agent: false, headers: { host, ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, raw, body: raw.toString('utf8') });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

const csp = res => res.headers['content-security-policy'] ?? '';
const directive = (res, name) => csp(res).split('; ').find(part => part.startsWith(`${name} `)) ?? '';

async function routeChecks(t, scratch) {
  const dataDir = path.join(scratch, 'data');
  const access = { dataDir, uploadDir: path.join(dataDir, 'uploads') };
  await fs.mkdir(access.uploadDir, { recursive: true });
  await fs.writeFile(path.join(dataDir, 'secret.txt'), 'secret');
  const work = path.join(scratch, 'work');
  const outside = path.join(scratch, 'outside');
  await fs.mkdir(path.join(work, 'assets'), { recursive: true });
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'o.txt'), 'outside');
  const entry = path.join(work, 'chart.html');
  const html = '<!doctype html><html><head><title>c</title></head><body><img src="assets/a.png"><video src="assets/clip.mp4"></video><script>fetch("assets/d.json")</script></body></html>';
  await fs.writeFile(entry, html);
  await fs.writeFile(path.join(work, 'assets', 'a.png'), 'PNG');
  await fs.writeFile(path.join(work, 'assets', 'd.json'), '{"d":1}');
  // 頭出しの試験用: バイトの値が位置で決まる 3000 バイト（動画・音声の代わり）
  const clip = Buffer.from(Array.from({ length: 3000 }, (_, i) => i % 251));
  await fs.writeFile(path.join(work, 'assets', 'clip.mp4'), clip);
  // 32 MiB を超える動画（疎なファイル）。束の上限（1 ファイル 8 MiB）に入らないよう、別のフォルダーに置く
  const big = path.join(scratch, 'big');
  await fs.mkdir(big);
  await fs.writeFile(path.join(big, 'index.html'), '<video src="huge.mp4"></video>');
  for (const name of ['huge.mp4', 'huge.bin']) {
    await fs.writeFile(path.join(big, name), '');
    await fs.truncate(path.join(big, name), 33 * 1024 * 1024);
  }
  for (const [name, size] of [['large.html', TEXT_LIMIT + 1], ['edge.html', PRESENT_MAX_BYTES], ['over.html', PRESENT_MAX_BYTES + 1]]) {
    await fs.writeFile(path.join(big, name), '<!doctype html><html><body>boundary</body></html>');
    await fs.truncate(path.join(big, name), size);
  }
  await fs.writeFile(path.join(work, 'page2.html'), '<p>two</p>');
  await fs.writeFile(path.join(work, '.env'), 'SECRET=1');
  // Shift_JIS の「表」（0x95 0x5C）。UTF-8 としては読めない
  await fs.writeFile(path.join(work, 'sjis.html'), Buffer.concat([Buffer.from('<meta charset="Shift_JIS"><p>'), Buffer.from([0x95, 0x5c]), Buffer.from('</p>')]));
  await fs.symlink(dataDir, path.join(work, 'data-link'), 'junction');
  await fs.symlink(outside, path.join(work, 'out-link'), 'junction');

  const bundle = await collectBundle(entry, access, { dataDir, stored: await storeOriginal(dataDir, entry, { utf8: true }) });
  let prefs = {};
  let clock = Date.now();
  const secret = crypto.randomBytes(32);
  const sessions = new Set(['s1']);
  const store = {
    getPrefs: async () => prefs,
    get: async id => { if (!sessions.has(id)) throw new Error('no such session'); return { id }; },
    peek: id => (sessions.has(id) ? { id } : null),
  };
  const htmlKeys = createHtmlKeys({ secret, now: () => clock });
  const routes = createIsolatedRoutes({ dataDir, store, htmlKeys, secret, fileAccessFor: () => access, sweepDelayMs: null, now: () => clock });
  const server = await startIsolatedServer({ routes });
  const port = server.port;
  const viz = rest => `/viz/${bundle.hash}/${rest}`;
  try {
    const conv = await request({ port, pathname: viz('chart.html?embed=conversation&theme=dark') });
    t.ok('入口は会話の枠と同じ包みで、CSP は応答のヘッダー（アプリの sandbox・専用の出どころなので allow-same-origin あり）だけ',
      conv.status === 200 && csp(conv).startsWith(`sandbox ${APP_SANDBOX}; `) && csp(conv).includes('allow-same-origin')
      && !conv.body.includes('http-equiv="Content-Security-Policy"') && conv.body.includes('pleiad-visualize-height') && conv.body.includes('color-scheme:dark')
      && conv.body.includes('pleiad-preview-blocked') && !conv.body.includes("'localStorage'") && conv.headers['content-type'] === 'text/html; charset=utf-8');
    t.ok('読み先は束のパスだけ（img・connect。localhost と印の出どころの両方）。ほかの束・本体の port は入らない',
      directive(conv, 'img-src') === `img-src http://localhost:*/viz/${bundle.hash}/ http://*.localhost:*/viz/${bundle.hash}/ https: data: blob:`
      && directive(conv, 'connect-src') === `connect-src http://localhost:*/viz/${bundle.hash}/ http://*.localhost:*/viz/${bundle.hash}/ https:`);
    t.ok('ヘッダー: CORP cross-origin・Permissions-Policy・no-referrer・nosniff・HTML は保存しない',
      conv.headers['cross-origin-resource-policy'] === 'cross-origin' && /camera=\(\)/.test(conv.headers['permissions-policy'])
      && conv.headers['referrer-policy'] === 'no-referrer' && conv.headers['x-content-type-options'] === 'nosniff' && conv.headers['cache-control'] === 'no-store');
    const tab = await request({ port, pathname: viz('chart.html?embed=tab'), headers: { 'sec-fetch-dest': 'document' } });
    t.ok('別のタブ（embed=tab）は高さの知らせも橋も入れない', tab.status === 200 && !tab.body.includes('pleiad-visualize-height') && !tab.body.includes('pleiad-preview-blocked'));
    const paper = await request({ port, pathname: viz('chart.html?embed=preview'), headers: { 'sec-fetch-dest': 'iframe' } });
    t.ok('共通のプレビューの紙（embed=preview）は、上限の無い高さとホイールの橋を入れ、会話の高さの知らせ・会話の見た目は入れない',
      paper.status === 200 && paper.body.includes('pleiad-preview-size') && paper.body.includes('pleiad-preview-wheel') && paper.body.includes('pleiad-preview-open-link')
      && !paper.body.includes('pleiad-visualize-height') && !paper.body.includes('data-more') && !conv.body.includes('pleiad-preview-size'));
    const bridgeScripts = [...paper.body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
    const bridgeErrors = [];
    for (const script of bridgeScripts) { try { new Function(script); } catch (error) { bridgeErrors.push(String(error?.message ?? error)); } }
    t.ok('紙に埋め込む橋のスクリプトはどれも構文が正しい（途中で切れていない）',
      bridgeScripts.length > 0 && bridgeErrors.length === 0 && paper.body.includes('pleiad-preview-capture'), bridgeErrors.join(' / '));
    const titled = await request({ port, pathname: viz(`chart.html?embed=tab&title=${encodeURIComponent('売上 <b>')}`), headers: { 'sec-fetch-dest': 'document' } });
    const framedTitle = await request({ port, pathname: viz('chart.html?embed=panel&title=x'), headers: { 'sec-fetch-dest': 'iframe' } });
    t.ok('別のタブは題を包みの <title> にする（エスケープする）。枠の中では付けない',
      titled.body.includes('<title>売上 &#60;b&#62;</title>') && !framedTitle.body.includes('<title>x</title>'));
    const page2 = await request({ port, pathname: viz('page2.html'), headers: { 'sec-fetch-dest': 'iframe' } });
    t.ok('束の中の別の HTML（枠の中で開いた）には、頭に橋を差し込む', page2.status === 200 && page2.body.startsWith('<script>') && page2.body.includes('pleiad-preview-open-link') && page2.body.endsWith('<p>two</p>'));
    const raw = await request({ port, pathname: viz('chart.html'), headers: { 'sec-fetch-dest': 'document' } });
    t.ok('枠の外で開いた HTML はそのまま（橋も保存庫の代わりも入れない）', raw.body === html && !raw.body.includes('pleiad-preview-blocked'));

    const png = await request({ port, pathname: viz('assets/a.png') });
    const cached = await request({ port, pathname: viz('assets/a.png'), headers: { 'if-none-match': png.headers.etag } });
    t.ok('束の中のファイルは型と etag 付きで返し、同じなら 304', png.status === 200 && png.body === 'PNG' && png.headers['content-type'] === 'image/png'
      && png.headers['access-control-allow-origin'] === '*' && cached.status === 304 && cached.raw.length === 0);
    const rangeKey = htmlKeys.issue({ sessionId: 's1', path: entry });
    const bigKey = htmlKeys.issue({ sessionId: 's1', path: path.join(big, 'index.html') });
    // 動画・音声の頭出し（Range）: HTML 以外は Accept-Ranges: bytes で、単一の範囲に 206 と Content-Range で応える
    const ranged = async (base, extra = {}) => {
      const ask = (range, more = {}) => request({ port, pathname: base, headers: { range, ...extra, ...more } });
      const whole = await request({ port, pathname: base, headers: extra });
      const mid = await ask('bytes=1000-1999');
      const open = await ask('bytes=2900-');
      const tail = await ask('bytes=-100');
      const past = await ask('bytes=3000-');
      const inverted = await ask('bytes=5-2');
      const multi = await ask('bytes=0-1,5-6');
      const garbage = await ask('items=0-1');
      const head = await request({ port, pathname: base, method: 'HEAD', headers: { range: 'bytes=0-9', ...extra } });
      const clamp = await ask('bytes=2990-99999');
      return { whole, mid, open, tail, past, inverted, multi, garbage, head, clamp };
    };
    for (const [label, base] of [['/viz/', viz('assets/clip.mp4')], ['/f/', `/f/${rangeKey}/assets/clip.mp4`]]) {
      const r = await ranged(base);
      t.ok(`${label}: 範囲なしは 200 で全体、Accept-Ranges: bytes を付ける`,
        r.whole.status === 200 && r.whole.raw.equals(clip) && r.whole.headers['accept-ranges'] === 'bytes' && r.whole.headers['content-length'] === '3000');
      t.ok(`${label}: bytes=a-b は 206・Content-Range・その範囲だけ（CSP などの保護は同じまま）`,
        r.mid.status === 206 && r.mid.headers['content-range'] === 'bytes 1000-1999/3000' && r.mid.headers['content-length'] === '1000'
        && r.mid.raw.equals(clip.subarray(1000, 2000)) && r.mid.headers['accept-ranges'] === 'bytes' && r.mid.headers['content-type'] === 'video/mp4'
        && csp(r.mid).startsWith('sandbox ') && r.mid.headers['x-content-type-options'] === 'nosniff');
      t.ok(`${label}: bytes=a- は終端まで、bytes=-n は末尾 n バイト、終端を超える指定は縮める`,
        r.open.status === 206 && r.open.headers['content-range'] === 'bytes 2900-2999/3000' && r.open.raw.equals(clip.subarray(2900))
        && r.tail.status === 206 && r.tail.headers['content-range'] === 'bytes 2900-2999/3000' && r.tail.raw.equals(clip.subarray(2900))
        && r.clamp.status === 206 && r.clamp.headers['content-range'] === 'bytes 2990-2999/3000');
      t.ok(`${label}: 範囲外は 416 と Content-Range: bytes */<長さ>（a > b は壊れた指定なので無視して 200）`,
        r.past.status === 416 && r.past.headers['content-range'] === 'bytes */3000' && r.inverted.status === 200 && r.inverted.raw.equals(clip));
      t.ok(`${label}: 複数の範囲・知らない単位は無視して 200 で全体`,
        r.multi.status === 200 && r.multi.raw.equals(clip) && r.garbage.status === 200 && r.garbage.raw.equals(clip));
      t.ok(`${label}: HEAD の範囲は中身なしで 206 と長さだけ`, r.head.status === 206 && r.head.raw.length === 0 && r.head.headers['content-length'] === '10');
    }
    const vizEtag = (await request({ port, pathname: viz('assets/clip.mp4') })).headers.etag;
    const ifRangeOk = await request({ port, pathname: viz('assets/clip.mp4'), headers: { range: 'bytes=0-9', 'if-range': vizEtag } });
    const ifRangeStale = await request({ port, pathname: viz('assets/clip.mp4'), headers: { range: 'bytes=0-9', 'if-range': '"stale"' } });
    t.ok('/viz/: If-Range が etag と合えば 206、合わなければ全体の 200', ifRangeOk.status === 206 && ifRangeStale.status === 200 && ifRangeStale.raw.equals(clip));
    const htmlRange = await request({ port, pathname: `/f/${rangeKey}/page2.html`, headers: { range: 'bytes=0-2' } });
    const vizHtmlRange = await request({ port, pathname: viz('chart.html'), headers: { range: 'bytes=0-2', 'sec-fetch-dest': 'document' } });
    t.ok('中身を書き換えて返す HTML は範囲の対象にしない（200 で全体・Accept-Ranges なし）',
      htmlRange.status === 200 && htmlRange.body.endsWith('<p>two</p></body></html>') && !htmlRange.headers['accept-ranges']
      && vizHtmlRange.status === 200 && vizHtmlRange.body === html && !vizHtmlRange.headers['accept-ranges']);
    const hugeRange = await request({ port, pathname: `/f/${bigKey}/huge.mp4`, headers: { range: `bytes=${32 * 1024 * 1024 + 10}-${32 * 1024 * 1024 + 19}` } });
    const hugeTail = await request({ port, pathname: `/f/${bigKey}/huge.mp4`, headers: { range: 'bytes=-5' } });
    const hugeBin = await request({ port, pathname: `/f/${bigKey}/huge.bin`, headers: { range: 'bytes=0-9' } });
    t.ok('32 MiB を超える動画は範囲の応答なら返せる（動画・音声の上限は外す）。動画・音声以外は今まで通り 413',
      hugeRange.status === 206 && hugeRange.raw.length === 10 && hugeRange.headers['content-range'] === `bytes ${32 * 1024 * 1024 + 10}-${32 * 1024 * 1024 + 19}/${33 * 1024 * 1024}`
      && hugeTail.status === 206 && hugeTail.raw.length === 5 && hugeBin.status === 413);
    const entryKey = name => htmlKeys.issue({ sessionId:'s1', path:path.join(big, name) });
    const neighbor = await request({ port, pathname: `/f/${bigKey}/large.html`, method:'HEAD' });
    t.ok('隣の HTML は文字の上限を維持する', neighbor.status === 413);
    const largeHtml = await request({ port, pathname: `/f/${entryKey('large.html')}/large.html?embed=preview`, headers: { 'sec-fetch-dest': 'iframe' } });
    const edgeHead = await request({ port, pathname: `/f/${entryKey('edge.html')}/edge.html?embed=preview`, method: 'HEAD', headers: { 'sec-fetch-dest': 'iframe' } });
    const edgeSource = await request({ port, pathname: `/f/${entryKey('edge.html')}/edge.html?view=source` });
    const overHtml = await request({ port, pathname: `/f/${entryKey('over.html')}/over.html` });
    const edgeLength = Number(edgeHead.headers['content-length'] ?? 0);
    t.ok('HTML は 8 MiB+1・500,000,000 では橋を頭に足して原本を流し、500,000,001 は 413。大きい原文は案内だけを返す',
      largeHtml.status === 200 && largeHtml.raw.length > TEXT_LIMIT + 1 && largeHtml.body.startsWith('<!doctype html><script>') && largeHtml.body.includes('pleiad-preview-size')
      && edgeHead.status === 200 && edgeHead.raw.length === 0 && edgeLength > PRESENT_MAX_BYTES && edgeLength < PRESENT_MAX_BYTES + 50_000
      && edgeSource.status === 200 && edgeSource.headers['content-type'].startsWith('text/plain') && edgeSource.raw.length < 200
      && overHtml.status === 413,
      JSON.stringify({ large:largeHtml.status, largeLength:largeHtml.raw.length, edge:edgeHead.status, edgeLength, source:edgeSource.raw.length, over:overHtml.status }));
    const rangeDenied = await Promise.all([`/f/${rangeKey}/.env`, `/f/${rangeKey}/out-link/o.txt`, `/f/${rangeKey}/%2e%2e/outside/o.txt`]
      .map(pathname => request({ port, pathname, headers: { range: 'bytes=0-2' } })));
    t.ok('Range を付けても、ドットの名前・フォルダーの外は 404 のまま', rangeDenied.every(res => res.status === 404), rangeDenied.map(res => res.status).join(','));
    const json = await request({ port, pathname: viz('assets/d.json') });
    t.ok('文字のファイルは utf-8', json.headers['content-type'] === 'application/json; charset=utf-8' && json.body === '{"d":1}');
    const upper = await request({ port, pathname: viz('ASSETS/A.PNG') });
    t.ok('大小文字の違いは、1 つに決まるなら引く', upper.status === 200 && upper.body === 'PNG');
    const head = await request({ port, pathname: viz('assets/a.png'), method: 'HEAD' });
    t.ok('HEAD は中身なしで長さだけ', head.status === 200 && head.raw.length === 0 && head.headers['content-length'] === '3');

    const notFound = await Promise.all([
      viz(''), viz('%2e%2e/secret.txt'), viz('assets%2Fa.png'), viz('assets%5Ca.png'), viz('.env'), viz('missing.png'),
      `/viz/${'0'.repeat(64)}/chart.html`, '/viz/nothex/chart.html', '/viz/', '/other', `/viz/${bundle.hash}/%E0%A4%A`,
    ].map(pathname => request({ port, pathname })));
    t.ok('`..`・区切りの混じり・束に無いもの・知らない束・壊れた %・知らない場所は 404', notFound.every(res => res.status === 404), notFound.map(res => res.status).join(','));
    t.ok('相対パスの部分の検査', JSON.stringify(relativeSegments(['a', 'b%20c'])) === '["a","b c"]' && relativeSegments(['..']) === null
      && relativeSegments(['a', '']) === null && relativeSegments(['C:']) === null && relativeSegments(['a%00']) === null);
    const wrongHost = await request({ port, pathname: viz('chart.html'), host: `127.0.0.1:${port}` });
    const markedHost = await request({ port, pathname: viz('chart.html'), host: `${vizMark(bundle.hash)}.localhost:${port}` });
    const forgedHost = await request({ port, pathname: viz('chart.html'), host: `evil.example:${port}` });
    const otherPort = await request({ port, pathname: viz('chart.html'), host: `${vizMark(bundle.hash)}.localhost:${port + 1}` });
    t.ok('Host は localhost:<port> か <印>.localhost:<port>（印の出どころ）。それ以外・違う port は 421（リスナー）',
      wrongHost.status === 421 && markedHost.status === 200 && forgedHost.status === 421 && otherPort.status === 421);

    // Host の印と中身の結び付け: 別の印の出どころでは中身を動かせない（localStorage・Cookie は印ごとに分かれる）
    const otherMark = `v${'1'.repeat(24)}`;   // 別の束の印の形（LOCALHOST_MARK は通るが、この束の印ではない）
    const [bAtA, evilMark, fileAtVizMark] = await Promise.all([
      request({ port, pathname: viz('chart.html'), host: `${otherMark}.localhost:${port}` }),
      request({ port, pathname: viz('chart.html'), host: `evil.localhost:${port}` }),
      request({ port, pathname: viz('chart.html'), host: `${fileMark(secret, work)}.localhost:${port}` }),
    ]);
    t.ok('束は自分の印（vizMark(ハッシュ)）の出どころでだけ返す。別の束の印・勝手な印・フォルダーの印は 404（印なし localhost は端末の道として残る）',
      bAtA.status === 404 && evilMark.status === 404 && fileAtVizMark.status === 404 && markedHost.status === 200
      && (await request({ port, pathname: viz('chart.html') })).status === 200);

    // 確認あり: 許した出どころと、一度だけの印の出どころだけ
    prefs = { confirmExternalLoads: true, externalSitePermissions: [{ origin: 'https://always.example', mode: 'always' }] };
    const token = routes.once(['https://once.example/x', 'http://plain.example']);
    const withOnce = await request({ port, pathname: viz(`chart.html?embed=panel&once=${token}`) });
    const withoutOnce = await request({ port, pathname: viz('chart.html?embed=panel') });
    const forged = await request({ port, pathname: viz('chart.html?embed=panel&once=https%3A%2F%2Fevil.example') });
    t.ok('確認ありなら、許した出どころと一度だけの印の出どころだけを読み先にする（印でない値は無視）',
      directive(withOnce, 'img-src').includes('https://once.example') && directive(withOnce, 'img-src').includes('https://always.example')
      && !directive(withoutOnce, 'img-src').includes('https://once.example') && !csp(forged).includes('evil') && !csp(withoutOnce).includes(' https:;'));
    t.ok('一度だけの印は https が無ければ作らない', routes.once(['http://plain.example']) === null);
    prefs = {};

    // HTML のファイル（/f/<鍵>/）
    t.ok('鍵は絶対パスの HTML のファイルにだけ出す', htmlKeys.issue({ path: path.join(work, 'assets', 'd.json') }) === null && htmlKeys.issue({ path: 'chart.html' }) === null);
    const key = htmlKeys.issue({ sessionId: 's1', path: entry });
    t.ok('同じファイルにもう一度出すと同じ鍵（AES-GCM で閉じた文。経路に載せられる形）', /^[A-Za-z0-9_-]{40,}$/.test(key) && htmlKeys.issue({ sessionId: 's1', path: entry }) === key);
    const file = await request({ port, pathname: `/f/${key}/` });
    t.ok('/f/<鍵>/ は入口の HTML をアプリの sandbox のヘッダーで返し、枠の中なら橋を差し込む',
      file.status === 200 && csp(file).startsWith(`sandbox ${APP_SANDBOX}; `)
      && directive(file, 'img-src').startsWith(`img-src http://localhost:*/f/${key}/ http://*.localhost:*/f/${key}/ `) && file.body.includes('pleiad-preview-blocked') && file.body.endsWith('</html>'));
    const filePaper = await request({ port, pathname: `/f/${key}/?embed=preview`, headers: { 'sec-fetch-dest': 'iframe' } });
    const filePaperTab = await request({ port, pathname: `/f/${key}/?embed=preview`, headers: { 'sec-fetch-dest': 'document' } });
    t.ok('/f/ の ?embed=preview（共通のプレビューの紙）は、枠の中でだけ高さとホイールの橋も差し込む。ふだんの枠には入れない',
      filePaper.status === 200 && filePaper.body.includes('pleiad-preview-size') && filePaper.body.includes('pleiad-preview-blocked') && filePaper.body.endsWith('</html>')
      && !file.body.includes('pleiad-preview-size') && filePaperTab.body === html);
    const fragment = '<!-- <body> に貼る --><style>p::before{content:"<html>"}</style><script>const tag = "<body>"</script><header class="card">A</header>';
    await fs.writeFile(path.join(work, 'fragment.html'), fragment);
    const readFragment = query => request({ port, pathname: `/f/${key}/fragment.html?${query}`, headers: { 'sec-fetch-dest': 'iframe' } });
    const tabFragment = await readFragment('theme=dark');
    const paperFragment = await readFragment('embed=preview&theme=light');
    const sourceFragment = await readFragment('view=source');
    t.ok('コメント・style・script に文書タグがある断片も可視化の配色で包み、タブとプレビューの操作の知らせを保つ',
      !filePaper.body.includes('--viz-series-1') && tabFragment.body.includes('--viz-series-1') && tabFragment.body.includes('color-scheme:dark')
      && tabFragment.body.includes(fragment) && !tabFragment.body.includes('pleiad-visualize-height') && !tabFragment.body.includes('pleiad-preview-size')
      && paperFragment.body.includes('color-scheme:light}') && paperFragment.body.includes('pleiad-preview-size')
      && ['pleiad-preview-blocked', 'pleiad-preview-open-link', 'pleiad:page-activity'].every(type => paperFragment.body.includes(type) && tabFragment.body.includes(type)));
    t.ok('HTML 断片の原文には配色も橋も付けない', sourceFragment.body === fragment && sourceFragment.headers['content-type'].startsWith('text/plain'));
    const fileSource = await request({ port, pathname: `/f/${key}/?view=source`, headers: { 'sec-fetch-dest': 'iframe' } });
    const sjisSource = await request({ port, pathname: `/f/${key}/sjis.html?view=source` });
    t.ok('?view=source は橋を差し込まず原文を text/plain で返す（アドレスバーの「原文」の表示。charset は文書のもの）',
      fileSource.status === 200 && fileSource.headers['content-type'] === 'text/plain; charset=utf-8' && fileSource.body === html && !fileSource.body.includes('pleiad-preview-blocked')
      && sjisSource.headers['content-type'] === 'text/plain; charset=Shift_JIS' && sjisSource.raw.includes(Buffer.from([0x95, 0x5c])));
    const fileAsset = await request({ port, pathname: `/f/${key}/assets/a.png` });
    t.ok('鍵のフォルダーの下のファイルは読める', fileAsset.status === 200 && fileAsset.body === 'PNG' && fileAsset.headers['content-type'] === 'image/png');
    const sjis = await request({ port, pathname: `/f/${key}/sjis.html` });
    t.ok('UTF-8 で読めない HTML は文書の meta charset で返す', sjis.headers['content-type'] === 'text/html; charset=Shift_JIS' && sjis.raw.includes(Buffer.from([0x95, 0x5c])));
    const denied = await Promise.all([
      `/f/${key}/.env`, `/f/${key}/%2e%2e/outside/o.txt`, `/f/${key}/data-link/secret.txt`, `/f/${key}/out-link/o.txt`, `/f/${key}/assets`,
      `/f/${key}/missing.html`, `/f/${'A'.repeat(22)}/`, '/f/short/', '/f/',
    ].map(pathname => request({ port, pathname })));
    t.ok('ドットで始まる名前・フォルダーの外（`..`・ジャンクション）・データ置き場・フォルダー・無いもの・知らない鍵は 404',
      denied.every(res => res.status === 404), denied.map(res => res.status).join(','));
    const onceKey = htmlKeys.issue({ sessionId: 's1', path: entry, once: ['https://o.example', 'http://p.example'] });
    prefs = { confirmExternalLoads: true };
    const onceFile = await request({ port, pathname: `/f/${onceKey}/` });
    const plainFile = await request({ port, pathname: `/f/${key}/` });
    t.ok('「一度だけ読み込む」は別の鍵で、その鍵だけが出どころ（https）を持つ',
      onceKey !== key && directive(onceFile, 'img-src').includes('https://o.example') && !csp(onceFile).includes('p.example') && !csp(plainFile).includes('o.example'));
    prefs = {};

    // HTML のファイルの印と中身の結び付け: 鍵のフォルダーの印（fileMark）の出どころでだけ返す
    const folderMark = fileMark(secret, work);
    const [fOwn, fWrongFolder, fVizMark, fEvil] = await Promise.all([
      request({ port, pathname: `/f/${key}/`, host: `${folderMark}.localhost:${port}` }),
      request({ port, pathname: `/f/${key}/`, host: `${fileMark(secret, outside)}.localhost:${port}` }),
      request({ port, pathname: `/f/${key}/`, host: `${vizMark(bundle.hash)}.localhost:${port}` }),
      request({ port, pathname: `/f/${key}/`, host: `evil.localhost:${port}` }),
    ]);
    t.ok('HTML のファイルは鍵のフォルダーの印の出どころでだけ返す。別のフォルダーの印・束の印・勝手な印は 404',
      fOwn.status === 200 && fWrongFolder.status === 404 && fVizMark.status === 404 && fEvil.status === 404);

    // 会話を消したら鍵は効かない（残った URL から消した会話のファイルを読めない）
    const liveKey = htmlKeys.issue({ sessionId: 'gone', path: entry });
    t.ok('消えた会話の鍵は 404（発行した時点で会話が無い）',
      (await request({ port, pathname: `/f/${liveKey}/` })).status === 404);
    const doomed = htmlKeys.issue({ sessionId: 's2', path: entry });
    sessions.add('s2');
    const before = await request({ port, pathname: `/f/${doomed}/` });
    sessions.delete('s2');
    const after = await request({ port, pathname: `/f/${doomed}/` });
    t.ok('会話を消したあとは、その会話の鍵（残った URL）も 404', before.status === 200 && after.status === 404);
    clock += 24 * 60 * 60 * 1000;
    const expired = await request({ port, pathname: `/f/${key}/` });
    t.ok('鍵は 24 時間で消える', expired.status === 404 && htmlKeys.resolve(key) === null);
    const fresh = htmlKeys.issue({ sessionId: 's1', path: entry });
    htmlKeys.close();
    t.ok('鍵は自己完結の文: close（使い回しの控えを捨てる）の後も引ける。別の issuer は別の秘密なら引けない',
      htmlKeys.resolve(fresh)?.entry === 'chart.html' && createHtmlKeys({ now: () => clock }).resolve(fresh) === null);
    const restartSecret = crypto.randomBytes(32);
    const first = createHtmlKeys({ secret: restartSecret, now: () => clock });
    const restartKey = first.issue({ sessionId: 's1', path: entry });
    first.close();
    const restarted = createHtmlKeys({ secret: restartSecret, now: () => clock });   // サーバーの入れ替え（秘密は page-secrets.json に残る）
    t.ok('同じ秘密の issuer なら、入れ替わったあとも鍵は引ける（残ったタブがそのまま読める）',
      restarted.resolve(restartKey)?.root === path.dirname(entry) && restarted.resolve(restartKey)?.entry === 'chart.html');
  } finally {
    routes.close();
    await server.close();
  }
}

/** 実際のサーバー: 可視化の行が束を持ち、隔離の port が束を配る */
async function serverChecks(t, scratch) {
  const work = path.join(scratch, 'srv-work');
  await fs.mkdir(path.join(work, 'img'), { recursive: true });
  const file = path.join(work, 'chart.html');
  await fs.writeFile(file, '<img src="img/a.svg"><p>first</p>');
  await fs.writeFile(path.join(work, 'img', 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const prompt = `\n${S}${JSON.stringify({ path: file })}${E}`;
  const env = { PLEIAD_BACKENDS: 'codex', PLEIAD_CODEX_BIN: `node "${path.join(ROOT, 'tests/lib/fake-codex.mjs')}"`, PLEIAD_OS_OPEN: 'dry' };
  {
    const server = await startServer({ env, dataDir: path.join(scratch, 'srv') });
    const client = await open({ ...server, autoAllow: true });
    try {
      const sessionId = (await client.cmd('newSession', { backend: 'codex', cwd: work })).sessionId;
      const turn = await client.runTurn({ sessionId, prompt });
      const present = turn.events.find(event => event.type === 'present' && event.kind === 'visualization');
      let caps;
      await waitFor(async () => { caps = await client.cmd('hostCapabilities'); return caps.browserUnify?.isolated > 0; }, 15_000, 'isolated port');
      const saved = await client.cmd('loadSession', { sessionId });
      const bundle = present?.bundle;
      t.ok('可視化の行（配信と保存の両方）が束を持つ', bundle?.entry === 'chart.html' && bundle.files.map(f => f.path).join(',') === 'chart.html,img/a.svg'
        && saved.presents[0].bundle?.hash === bundle.hash);
      const isolated = caps.browserUnify.isolated;
      const entry = await request({ port: isolated, pathname: `/viz/${bundle.hash}/chart.html?embed=conversation` });
      const svg = await request({ port: isolated, pathname: `/viz/${bundle.hash}/img/a.svg` });
      t.ok('隔離の port がその束を配る（入口と隣のファイル）', entry.status === 200 && entry.body.includes('first') && svg.status === 200
        && svg.headers['content-type'] === 'image/svg+xml; charset=utf-8');
    } finally {
      client.close();
      await server.stop();
    }
  }
}

/** 手元に無い束だけを forwardViz（同じ PC の WSL のサーバーへの中継）へ渡す */
async function forwardChecks(t, scratch) {
  const dataDir = path.join(scratch, 'fwd-data');
  await fs.mkdir(dataDir, { recursive: true });
  const work = path.join(scratch, 'fwd-work');
  await fs.mkdir(work, { recursive: true });
  const entry = path.join(work, 'here.html');
  await fs.writeFile(entry, '<p>here</p>');
  const access = { dataDir, uploadDir: path.join(dataDir, 'uploads') };
  const stored = await storeOriginal(dataDir, entry, { utf8: true });
  const bundle = await collectBundle(entry, access, { dataDir, stored });
  const forwarded = [];
  let answer = true;
  const routes = createIsolatedRoutes({ dataDir, sweepDelayMs: null,
    forwardViz: async (req, res, url) => {
      forwarded.push(url.pathname);
      if (!answer) return false;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<p>from wsl</p>');
      return true;
    } });
  const server = await startIsolatedServer({ routes });
  try {
    const local = await request({ port: server.port, pathname: `/viz/${bundle.hash}/here.html?embed=conversation` });
    t.ok('手元にある束は中継しない', local.status === 200 && local.body.includes('here') && forwarded.length === 0);
    const other = 'c'.repeat(64);
    const far = await request({ port: server.port, pathname: `/viz/${other}/a.html?embed=conversation`, host: `${vizMark(other)}.localhost:${server.port}` });
    t.ok('手元に無い束は WSL のサーバーへの中継が答える', far.status === 200 && far.body === '<p>from wsl</p>' && forwarded.at(-1) === `/viz/${other}/a.html`);
    answer = false;
    const none = await request({ port: server.port, pathname: `/viz/${other}/a.html` });
    t.ok('中継も持たなければ手元の「見つからない」', none.status === 404);
    const wrongMark = await request({ port: server.port, pathname: `/viz/${other}/a.html`, host: `${vizMark('d'.repeat(64))}.localhost:${server.port}` });
    t.ok('別の束の印の出どころからは中継しない', wrongMark.status === 404 && forwarded.length === 2);
  } finally {
    await server.close();
    routes.close();
  }
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ply-isolated-routes-')));
  try {
    await forwardChecks(t, scratch);
    await routeChecks(t, scratch);
    await serverChecks(t, scratch);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
