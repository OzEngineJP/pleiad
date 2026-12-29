import crypto from 'node:crypto';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { DeviceProxy, PROXY_COOKIE } from '../../core/remote/device-proxy.mjs';
import { HOST_PAGE_COOKIE, HostPageGate, SHELL_PATH, TICKET_MS, TICKET_PATH, hostPageMark, isHostPageName } from '../../core/remote/host-pages.mjs';
import { LOCALHOST_MARK, fileMark, vizMark } from '../../core/isolated-origins.mjs';

export const name = 'host-page-gate';
export const title = '主の窓に埋め込む別ホストのページの口: 名前・券・Cookie・出どころ・枠の親';

const MAIN = 'http://127.0.0.1:41000', HOST_A = 'a'.repeat(26), HOST_B = 'b'.repeat(26);

export default async function(t) {
  const heads = [];
  const link = Object.assign(new EventEmitter(), { creds: {}, state: 'connected', status: { state: 'connected' } });
  link.ready = async () => ({ openHttp(head) {
    heads.push(head);
    const stream = new EventEmitter();
    stream.reset = () => { stream.destroyed = true; };
    stream.end = async () => queueMicrotask(() => {
      stream.emit('response', { status: 200, headers: { 'content-security-policy': "default-src 'self'; frame-ancestors 'none'", 'x-frame-options': 'DENY', 'set-cookie': 'x=1' } });
      stream.emit('end');
    });
    return stream;
  } });
  const proxy = new DeviceProxy({ link });
  proxy.hostId = HOST_A;
  await proxy.start();
  const name = `${hostPageMark(HOST_A)}.localhost:${proxy.isolatedPort}`, origin = `http://${name}`;
  const ask = (path, { method = 'GET', host = name, headers = {}, body = '' } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxy.isolatedPort, path, method, agent: false, headers: { host, ...headers } }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', chunk => { text += chunk; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject); req.end(body);
  });
  const PAGE = '/_pleiad/s/s1/file?path=a.md', INSIDE = { 'sec-fetch-site': 'same-origin' }, FRAME = { 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'cross-site' };
  const redeem = (ticket, headers = { ...INSIDE, origin }) => ask(TICKET_PATH, { method: 'POST', headers, body: ticket });
  try {
    t.ok('名前はホストごとに違い、localhost の印の形で、隔離のページの印とは重ならない', hostPageMark(HOST_A) !== hostPageMark(HOST_B) && LOCALHOST_MARK.test(`${hostPageMark(HOST_A)}.localhost`)
      && isHostPageName(name) && !isHostPageName(`${vizMark('a'.repeat(64))}.localhost:1`) && !isHostPageName(`${fileMark('k', '/x')}.localhost:1`) && !isHostPageName('localhost:1'));
    t.ok('主の窓が頼むまで、ページの名前には何も答えない', (await ask(SHELL_PATH, { headers: FRAME })).status === 403 && (await ask(PAGE, { headers: INSIDE })).status === 403);

    const gate = proxy.openPages(MAIN);
    t.ok('枠の親は 127.0.0.1 の画面だけ', ['http://evil.example', 'https://127.0.0.1:1', 'http://127.0.0.1:1/x', 'http://localhost:1', '*'].every(value => { try { gate.allowParent(value); return false; } catch { return true; } }) && gate.parent === MAIN);
    const shell = await ask(SHELL_PATH, { headers: FRAME });
    t.ok('外枠は資格なしで配り、主の窓だけが枠に入れられる。秘密は含まない', shell.status === 200 && / frame-ancestors http:\/\/127\.0\.0\.1:41000$/.test(shell.headers['content-security-policy'])
      && !shell.headers['set-cookie'] && !shell.text.includes(proxy.token) && heads.length === 0);
    // Windows の配布版はファイルが CRLF になり、外枠にする関数の文字も CRLF になる。どちらでも、ブラウザーが改行を直した後の中身と CSP のハッシュが合う
    const plain = Function.prototype.toString;
    for (const [label, eol] of [['LF', '\n'], ['CRLF', '\r\n']]) {
      const gated = new HostPageGate({ hostId: HOST_A, port: 1 });
      gated.allowParent(MAIN);
      let policy = '', html = '';
      const res = { writeHead(_status, headers) { policy = headers['content-security-policy']; }, end(text) { html = text; } };
      Function.prototype.toString = function() { return plain.call(this).replace(/\r?\n/g, eol); };
      try { await gated.handle({ method: 'GET', headers: FRAME }, res, SHELL_PATH); } finally { Function.prototype.toString = plain; }
      const run = /<script>([\s\S]*)<\/script>/.exec(html)[1].replace(/\r\n?/g, '\n');
      t.ok(`ファイルの改行が ${label} でも、外枠のスクリプトは CSP で止まらない`, policy.includes(`'sha256-${crypto.createHash('sha256').update(run).digest('base64')}'`), policy);
    }
    t.ok('外枠は枠の中だけで開ける', (await ask(SHELL_PATH, { headers: { 'sec-fetch-dest': 'document' } })).status === 403);
    t.ok('資格の無いページの要求は断る（端末内プロキシの資格でも通さない）', (await ask(PAGE, { headers: INSIDE })).status === 401
      && (await ask(PAGE, { headers: { ...INSIDE, cookie: `${PROXY_COOKIE}=${proxy.token}; ${HOST_PAGE_COOKIE}=${proxy.token}` } })).status === 401
      && (await ask(`${PAGE}&token=${proxy.token}`, { headers: INSIDE })).status === 401);

    t.ok('知らない券・長すぎる券は断る', (await redeem('unknown')).status === 401 && (await redeem('x'.repeat(4096))).status === 413);
    const refusedSites = await Promise.all([{ 'sec-fetch-site': 'cross-site', origin }, { 'sec-fetch-site': 'same-site', origin }, { ...INSIDE, origin: MAIN }, INSIDE, { origin }].map(headers => redeem(gate.issue(), headers)));
    t.ok('券は外枠の origin からだけ引き換えられる', refusedSites.every(reply => reply.status === 403), refusedSites.map(reply => reply.status).join());
    const ticket = gate.issue(), opened = await redeem(ticket), again = await redeem(ticket);
    const set = opened.headers['set-cookie']?.[0] ?? '';
    t.ok('券は 1 回だけ Cookie に替わる', opened.status === 204 && again.status === 401 && !again.headers['set-cookie']);
    t.ok('Cookie は JS から見えず、このホストの名前だけに置かれ、プロキシのトークンとは別の値', ['HttpOnly', 'Secure', 'SameSite=None', 'Path=/_pleiad/'].every(part => set.includes(part)) && !/domain/i.test(set) && !set.includes(proxy.token));
    let now = 0;
    const timed = new HostPageGate({ hostId: HOST_A, port: 1, now: () => now }), old = timed.issue();
    now = TICKET_MS;
    t.ok('券は短い時間で切れ、ほかのホストの口では使えない', !timed.redeem(old) && !new HostPageGate({ hostId: HOST_B, port: 1 }).redeem(gate.issue()));

    const cookie = { cookie: set.split(';')[0] };
    const page = await ask(PAGE, { headers: { ...INSIDE, ...cookie } }), policy = page.headers['content-security-policy'];
    t.ok('資格のあるページの要求はホストへ流し、Cookie は渡さない', page.status === 200 && heads.at(-1).path === PAGE && !JSON.stringify(heads).includes(cookie.cookie.split('=')[1]) && heads.at(-1).headers['sec-fetch-site'] === 'same-origin' && !page.headers['set-cookie']);
    t.ok('ページを枠に入れられるのは、外枠と主の窓だけ', policy.includes(`frame-ancestors 'self' ${MAIN}`) && !policy.includes("frame-ancestors 'none'") && policy.includes("default-src 'self'") && !page.headers['x-frame-options'], policy);
    const sent = heads.length;
    const crossed = await Promise.all(['cross-site', 'same-site', 'none', undefined].map(site => ask(PAGE, { headers: { ...cookie, ...(site ? { 'sec-fetch-site': site } : {}) } })));
    t.ok('資格の Cookie が付いていても、ほかの origin から始まった要求は断る', crossed.every(reply => reply.status === 403), crossed.map(reply => reply.status).join());
    const other = `${hostPageMark(HOST_B)}.localhost:${proxy.isolatedPort}`;
    t.ok('ほかのホストの名前では、ページも隔離のページも返さない', (await ask(PAGE, { host: other, headers: { ...INSIDE, ...cookie } })).status === 403 && (await ask('/viz/key/index.html', { host: other })).status === 403);
    t.ok('ページの名前では、ページのほかの道・書き込みを通さない', (await Promise.all(['/', '/ws', '/viz/key/index.html', '/api/env', '/workspace-data/x', '/_pleiad/../api/env'].map(path => ask(path, { headers: { ...INSIDE, ...cookie } })))).every(reply => reply.status === 403)
      && (await ask(PAGE, { method: 'POST', headers: { ...INSIDE, ...cookie, origin } })).status === 405 && heads.length === sent);
    t.ok('隔離のページの配り方は変わらない', (await ask('/viz/key/index.html', { host: `localhost:${proxy.isolatedPort}` })).status === 200 && heads.at(-1).destination === 'isolated');
  } finally { await proxy.close(); }
}
