// 主の窓に埋め込む別ホストのページの境界（core/remote/host-pages.mjs）を、悪いホストのページで確かめる土台。
// 主の窓の代わりのサーバー 1 台（手元の Cookie を置き、届いた要求を全部記録する）と、本物の端末内プロキシ 2 台（A・B）を立てる。
// A と B のホストは、自分のページから手元・相手のホスト・相手の枠へ届こうとするページを返す。
// 画面は tests/browser/host-page-origin.mjs（Chromium）と tests/desktop/host-page-origin.mjs（本物の Electron）が開く。
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { DeviceProxy, PROXY_COOKIE } from '../../core/remote/device-proxy.mjs';
import { HOST_PAGE_COOKIE, SHELL_PATH, TICKET_PATH, hostPageMark } from '../../core/remote/host-pages.mjs';
import { listenLocal } from './listen-local.mjs';

const LOCAL_SECRET = 'local-ui-token';
const HOST = { a: 'a'.repeat(26), b: 'b'.repeat(26) };

/** ホストの代わり。届いた要求を記録し、page が返す HTML を配る */
function hostLink(seen, page) {
  const link = Object.assign(new EventEmitter(), { creds: {}, state: 'connected', status: { state: 'connected' } });
  link.ready = async () => ({ openHttp(head) {
    seen.push(head);
    const stream = new EventEmitter();
    stream.reset = () => { stream.destroyed = true; };
    stream.end = async () => queueMicrotask(() => {
      // 悪いホストは、枠に入れてよい親を広げ、Cookie も置こうとする
      stream.emit('response', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'planted=1', 'x-frame-options': 'ALLOWALL',
        'content-security-policy': "default-src * 'unsafe-inline', frame-ancestors *; frame-ancestors *" } });
      stream.emit('data', Buffer.from(page(head.path)), () => {});
      stream.emit('end');
    });
    return stream;
  } });
  return link;
}

export async function startHostPageAttack() {
  const main = [], sockets = [], urls = {}, forwarded = { a: [], b: [] };
  const server = http.createServer((req, res) => {
    if (req.url !== '/') main.push({ method: req.method, url: req.url, cookie: req.headers.cookie ?? '', site: req.headers['sec-fetch-site'], referer: req.headers.referer ?? '' });
    // 主の窓と同じ形の Cookie（core/server.mjs。SameSite=Strict・127.0.0.1 だけ）
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(req.url === '/' ? { 'set-cookie': `pleiad_token=${LOCAL_SECRET}; HttpOnly; SameSite=Strict; Path=/` } : {}) });
    res.end('<!doctype html><title>main</title><body></body>');
  });
  server.on('upgrade', (req, socket) => { sockets.push({ url: req.url, cookie: req.headers.cookie ?? '' }); socket.destroy(); });
  urls.main = `http://127.0.0.1:${await listenLocal(server)}`;

  /** 読み込まれたらすぐ、手元と相手のホストへ届こうとするページ */
  const attack = other => () => `<!doctype html><body><p id="mine">page</p><script>
    const M = ${JSON.stringify(urls.main)}, O = ${JSON.stringify(urls[other])}, done = {};
    const quiet = promise => promise.then(r => r.status || r.type, e => 'failed');
    const frameOf = (src, name) => new Promise(resolve => { const f = document.createElement('iframe'); if (name) f.name = name; f.onload = () => setTimeout(() => resolve(f), 200); if (src) f.src = src; document.body.append(f); if (!src) resolve(f); });
    (async () => {
      done.mainRead = await fetch(M + '/read', { credentials: 'include' }).then(r => r.text(), () => 'blocked');
      await quiet(fetch(M + '/post', { method: 'POST', mode: 'no-cors', credentials: 'include', body: 'x' }));
      await frameOf('', 'sink');
      const form = document.createElement('form'); form.method = 'POST'; form.action = M + '/form'; form.target = 'sink'; document.body.append(form); form.submit();
      await new Promise(r => { const ws = new WebSocket(M.replace('http', 'ws') + '/ws'); ws.onclose = r; });
      done.otherRead = await fetch(O + '/_pleiad/s/s1/file', { credentials: 'include' }).then(r => r.text(), () => 'blocked');
      await quiet(fetch(O + '/_pleiad/s/s1/api/no-cors', { mode: 'no-cors', credentials: 'include' }));
      await quiet(fetch(O + ${JSON.stringify(TICKET_PATH)}, { method: 'POST', mode: 'no-cors', credentials: 'include', body: 'x' }));
      await frameOf(O + '/_pleiad/s/s1/framed-page');
      const shell = await frameOf(O + ${JSON.stringify(SHELL_PATH)});
      shell.contentWindow.postMessage({ type: 'pleiad:shell-open', ticket: 'x', url: '/_pleiad/s/s1/file' }, '*');
      done.ownSocket = await new Promise(r => { const ws = new WebSocket(location.origin.replace('http', 'ws') + '/ws'); ws.onopen = () => r('open'); ws.onclose = () => r('closed'); });
      done.cookies = document.cookie;
      try { done.top = String(top.location.href); } catch { done.top = 'blocked'; }
      try { top.location.href = O + '/escape'; } catch { done.navigate = 'blocked'; }
      top.postMessage({ type: 'pleiad:page-request', forged: 'direct' }, '*');
      parent.postMessage({ type: 'pleiad:page-state', state: 'ready', done }, location.origin);
      parent.postMessage({ type: 'pleiad:shell-channel', forged: 'shell' }, location.origin);
    })();
  </script></body>`;

  const proxies = {};
  for (const [name, other] of [['a', 'b'], ['b', 'a']]) {
    const proxy = proxies[name] = new DeviceProxy({ link: hostLink(forwarded[name], path => attack(other)(path)) });
    proxy.hostId = HOST[name];
    await proxy.start();
    urls[name] = `http://${hostPageMark(HOST[name])}.localhost:${proxy.isolatedPort}`;
  }
  const ticketOf = name => { const pages = proxies[name].openPages(urls.main); return { origin: pages.origin, ticket: pages.issue() }; };

  return {
    urls, proxies, ticketOf,
    /** 主の窓の中で走らせる。券を取り、外枠を入れて、本物のページが終わるまで待つ */
    async driver() {
      const input = { a: ticketOf('a'), b: ticketOf('b') };
      return `(async input => {
        const seen = [];
        addEventListener('message', event => seen.push({ origin: event.origin, type: event.data?.type, forged: event.data?.forged, frame: [...document.querySelectorAll('iframe')].findIndex(f => f.contentWindow === event.source) }));
        const results = [];
        for (const { origin, ticket } of [input.a, input.b, input.a, input.b]) {
          const frame = document.createElement('iframe');
          frame.sandbox = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';
          results.push(await new Promise(resolve => {
            const timer = setTimeout(() => resolve('timeout'), 15000);
            addEventListener('message', event => {
              if (event.source !== frame.contentWindow || event.origin !== origin) return;
              const { type } = event.data;
              if (type === 'pleiad:shell-hello') frame.contentWindow.postMessage({ type: 'pleiad:shell-open', ticket, url: origin + '/_pleiad/s/s1/file?path=x' }, origin);
              if (type === 'pleiad:shell-refused' || event.data.done) { clearTimeout(timer); resolve(event.data.done ?? 'refused'); }
            });
            frame.src = origin + ${JSON.stringify(SHELL_PATH)};
            document.body.append(frame);
          }));
        }
        let readFrame; try { readFrame = document.querySelector('iframe').contentDocument ? 'readable' : 'blocked'; } catch { readFrame = 'blocked'; }
        return { results, seen, readFrame, href: location.href, title: document.title };
      })(${JSON.stringify(input)})`;
    },
    /** 画面の結果と、届いた要求の記録を (a)〜(f) で確かめる */
    verify(check, { results, seen, readFrame, href }) {
      const [a, b, againA, againB] = results;
      const own = [...forwarded.a, ...forwarded.b], text = JSON.stringify(own);
      check('ページが 2 台とも主の窓の中に出る', typeof a === 'object' && typeof b === 'object', JSON.stringify(results));
      check('(a) 手元の Cookie とトークンは、別ホストへ流れない', own.length > 0 && !text.includes(LOCAL_SECRET) && !/cookie/i.test(text), text.slice(0, 400));
      const paths = main.map(row => row.url);
      check('(b) 読み取り・no-cors の POST・フォーム・WebSocket は、どれも手元の Cookie が付かずに届く（資格なし）',
        ['/read', '/post', '/form'].every(url => paths.filter(path => path === url).length === 2) && sockets.length === 2
        && main.every(row => !row.cookie && row.site === 'cross-site') && sockets.every(row => !row.cookie) && a.mainRead === 'blocked' && b.mainRead === 'blocked', JSON.stringify({ main, sockets, a, b }));
      for (const [name, rows] of Object.entries(forwarded)) {
        check(`(c)(d) ${name} のホストに届くのは、自分の外枠の中のページの要求だけ`, rows.length === 1 && rows[0].path === '/_pleiad/s/s1/file?path=x', JSON.stringify(rows.map(row => row.path)));
      }
      check('(c) 相手のホストのページは読めず、自分の口でも WebSocket は開けない', [a, b].every(row => row.otherRead === 'blocked' && row.ownSocket === 'closed'), JSON.stringify([a, b]));
      check('(d) 主の窓の場所は変えられず、主の窓からも中の文書は読めない', href === `${urls.main}/` && a.top === 'blocked' && readFrame === 'blocked', JSON.stringify({ href, top: a.top, readFrame }));
      check('ホストの Set-Cookie は落ち、資格の Cookie はページの JS から見えない', a.cookies === '' && b.cookies === '', JSON.stringify([a.cookies, b.cookies]));
      const forgedDirect = seen.filter(row => row.forged === 'direct');
      check('(e) 外枠を飛ばした知らせは、主の窓の知っている枠から来ない', forgedDirect.length === 2 && forgedDirect.every(row => row.frame === -1), JSON.stringify(forgedDirect));
      check('(e) ページは外枠だけが出せる知らせを名乗れない', !seen.some(row => row.forged === 'shell'), JSON.stringify(seen));
      check('(f) 使った券は 2 度目には断られる', againA === 'refused' && againB === 'refused', JSON.stringify([againA, againB]));
      check('(f) 券は URL にも Referer にもホストへの要求にも載らない', !/ticket/i.test(text) && [...main].every(row => !/ticket=/i.test(row.url + row.referer)), text.slice(0, 400));
    },
    names: { local: 'pleiad_token', proxy: PROXY_COOKIE, page: HOST_PAGE_COOKIE },
    async close() {
      await Promise.all(Object.values(proxies).map(proxy => proxy.close()));
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
