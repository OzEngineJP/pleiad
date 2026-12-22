// 同じ PC の WSL の会話のページを WSL のサーバーへ中継する口（core/wsl-page-forward.mjs）。
// 偽の WSL のサーバーを立て、手元の会話は回さない・持ち主を確かめて回す・Cookie と同じオリジンの印を付ける・宛先は 127.0.0.1 だけ、を確かめる
import http from 'node:http';
import { createWslPageForward } from '../../core/wsl-page-forward.mjs';

export const name = 'wsl-page-forward';
export const title = 'WSL の会話のページの中継: 手元の会話は回さない・持ち主へ回す・WSL の Cookie で送る・宛先は main の 127.0.0.1 だけ';

const TOKEN = 'f'.repeat(32);

function fakeWsl() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie, site: req.headers['sec-fetch-site'] });
    if (!String(req.headers.cookie).includes(`pleiad_token=${TOKEN}`)) { res.writeHead(401); res.end(); return; }
    const known = req.url.startsWith('/_pleiad/s/wsl1/');
    if (!known) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"code":"session-not-found"}}'); return; }
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'pleiad_token=leak', 'content-security-policy': "frame-ancestors 'self'" });
    res.end(JSON.stringify({ path: req.url }));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

/** forward.handle を通す小さな口。回さなければ 299 で答える（手元で答えた印） */
function front(forward) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (await forward.handle(req, res, url)) return;
    res.writeHead(299); res.end('local');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

const get = (port, path) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path }, res => {
    let body = '';
    res.on('data', chunk => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});

export default async function (t) {
  const wsl = await fakeWsl();
  const forward = createWslPageForward({ hasSession: id => id === 'local1' });
  const local = await front(forward);
  try {
    let r = await get(local.port, '/_pleiad/s/wsl1/api/env');
    t.ok('宛先が無いうちは手元で答える', r.status === 299);

    // 127.0.0.1 の http 以外は宛先にしない
    forward.setTargets([{ hostId: 'h'.repeat(26), origin: 'http://example.com:80', token: TOKEN }, { hostId: 'x', origin: `https://127.0.0.1:${wsl.port}`, token: TOKEN }]);
    t.ok('127.0.0.1 の http でない宛先は受けない', forward.size === 0);

    forward.setTargets([{ hostId: 'u'.repeat(26), origin: `http://127.0.0.1:${wsl.port}`, token: TOKEN }]);
    r = await get(local.port, '/_pleiad/s/local1/api/env');
    t.ok('手元の会話は回さない', r.status === 299 && wsl.seen.length === 0);

    r = await get(local.port, '/_pleiad/s/wsl1/file?path=%2Fhome%2Fa.md');
    t.ok('WSL の会話のページは、そのサーバーの答えをそのまま返す', r.status === 200 && JSON.parse(r.body).path === '/_pleiad/s/wsl1/file?path=%2Fhome%2Fa.md', r.body);
    t.ok('WSL の Cookie と同じオリジンの印を付けて送る', wsl.seen.every(s => s.cookie === `pleiad_token=${TOKEN}` && s.site === 'same-origin'));
    t.ok('WSL の Cookie はこの PC の画面へ渡さない', !r.headers['set-cookie'] && r.headers['content-security-policy'] === "frame-ancestors 'self'");
    const probes = wsl.seen.filter(s => s.url.endsWith('/api/env')).length;
    await get(local.port, '/_pleiad/s/wsl1/api/dir?path=%2F');
    t.ok('持ち主は覚え、2 回目からは確かめ直さない', wsl.seen.filter(s => s.url.endsWith('/api/env')).length === probes);

    r = await get(local.port, '/_pleiad/s/nobody/api/env');
    t.ok('どこにも無い会話は手元で答える（手元の「見つからない」）', r.status === 299);

    forward.setTargets([]);
    r = await get(local.port, '/_pleiad/s/wsl1/api/env');
    t.ok('WSL が止まって宛先が消えたら、回さない', r.status === 299);
  } finally {
    local.server.close();
    wsl.server.close();
  }
}
