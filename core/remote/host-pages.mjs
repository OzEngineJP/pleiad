// 主の窓の右パネルに、別ホストのファイルのページ（/_pleiad/…）を出すための口（docs/specs/remote-relay.md）。
// 端末内プロキシ（device-proxy.mjs）の 2 つ目の待ち受けで、ホストごとの名前 http://h<印>.localhost:<port> だけに答える。
//
// - 127.0.0.1 で配らない。Cookie は port で分かれないので、主の窓（127.0.0.1）の Cookie とこのページの Cookie が混ざる。
//   <名前>.localhost は 127.0.0.1 とも、ほかの <名前>.localhost とも別のサイトなので、手元の Cookie はどちらの向きにも付かない
// - 主の窓は外枠（SHELL_PATH。ホストからは取らず、プロキシが配る）を iframe に入れ、本物のページは外枠の中の同じ origin の枠に出す。
//   ホストのページは「同じ origin の親」とだけ話す作り（web/pages/bridge.mjs）なので、版の違うホストのページもそのまま動く
// - 資格は 1 回きりの券で渡す。主の窓が main から受け取り、宛先の origin を決めた postMessage で外枠へ渡し、外枠が POST の本文で引き換える。
//   URL・Referer・記録には載らない。引き換えた Cookie は、このプロキシのトークンとは別の乱数
import crypto from 'node:crypto';

export const SHELL_PATH = '/_pleiad-shell';
export const TICKET_PATH = '/_pleiad-shell/ticket';
export const HOST_PAGE_COOKIE = 'pleiad_host_page';
/** 券は、外枠が読み込まれてから引き換えるまでの間だけ使えればよい */
export const TICKET_MS = 30_000;
const MAX_TICKETS = 64;
const PAGE_NAME = /^h[0-9a-f]{24}\.localhost(?::|$)/;
/** 外枠が親と写し合うコメント類の BroadcastChannel（web/ui/preview/ の comments・ink・html-paper・shot） */
export const SHELL_CHANNELS = Object.freeze(['pleiad-preview-comments', 'pleiad-preview-ink', 'pleiad-preview-paper', 'pleiad-preview-shot']);

/** ホストごとの名前。隔離のページの印（v…・f…。core/isolated-origins.mjs）とは頭の字で分かれる */
export const hostPageMark = hostId => `h${crypto.createHash('sha256').update(`host-page:${hostId}`).digest('hex').slice(0, 24)}`;
/** どれかのホストのページの名前か。違うホストの名前で来た要求を、隔離のページとして通さないために使う */
export const isHostPageName = header => typeof header === 'string' && PAGE_NAME.test(header.toLowerCase());

const same = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** ホストの CSP から、枠に入れてよい親の決まりだけを外す（親は、下の limitHeaders が別の 1 本で決める） */
const withoutFrameAncestors = csp => String(csp ?? '').split(';').map(part => part.trim()).filter(part => part && !/^frame-ancestors(?:\s|$)/i.test(part)).join('; ');

/**
 * 外枠の中身（そのまま文字にしてページへ入れる。外の名前は使わない）。
 * ホストのページはこの外枠と同じ origin なので、ここから親へ出る知らせも、親（web/host-page-frame.mjs・web/browser-unify.mjs）は未信頼として検査する
 */
/* c8 ignore start */
function shell(parentOrigin, ticketPath, names) {
  const PAGE = /^\/_pleiad\/s\/[^/]+\/[^/]+$/;
  const up = message => parent.postMessage(message, parentOrigin);
  const channels = new Map();
  let frame = null, scrolledAt = 0;
  const target = value => {
    try { const url = new URL(value, location.origin); return url.origin === location.origin && PAGE.test(url.pathname) ? url.href : null; } catch { return null; }
  };
  // 手元のページで親が直接見ているもの（中の URL・触った印）を、代わりに見て知らせる
  const follow = () => {
    let doc, href;
    try { doc = frame.contentDocument; href = frame.contentWindow.location.href; } catch { return; }
    if (!doc || !target(href)) return;
    const touch = event => {
      const input = event.type === 'input' || event.type === 'change';
      if (event.type === 'scroll') { const now = Date.now(); if (now - scrolledAt < 200) return; scrolledAt = now; }
      up({ type: 'pleiad:page-activity', input });
    };
    for (const type of ['pointerdown', 'scroll', 'selectionchange', 'input', 'change']) doc.addEventListener(type, touch, { capture: true, passive: true });
    up({ type: 'pleiad:shell-load', href });
  };
  const go = value => {
    const url = target(value);
    if (!url) return;
    if (!frame) {
      frame = document.createElement('iframe');
      frame.addEventListener('load', follow);
      frame.src = url;
      document.body.append(frame);
    } else if (frame.contentWindow.location.href === url) frame.contentWindow.location.reload();
    else frame.contentWindow.location.replace(url);
  };
  const carry = on => {
    for (const channel of channels.values()) channel.close();
    channels.clear();
    if (on) for (const name of names) {
      const channel = new BroadcastChannel(name);
      channel.addEventListener('message', event => up({ type: 'pleiad:shell-channel', channel: name, data: event.data }));
      channels.set(name, channel);
    }
  };
  addEventListener('message', async event => {
    const data = event.data, type = data?.type;
    if (typeof type !== 'string') return;
    if (event.source === parent && event.origin === parentOrigin) {
      if (type === 'pleiad:shell-open') {
        const reply = await fetch(ticketPath, { method: 'POST', body: String(data.ticket), credentials: 'same-origin' }).catch(() => null);
        if (reply?.ok) go(data.url); else up({ type: 'pleiad:shell-refused' });
      } else if (type === 'pleiad:shell-go') go(data.url);
      else if (type === 'pleiad:shell-carry') carry(data.on === true);
      else if (type === 'pleiad:shell-channel') channels.get(data.channel)?.postMessage(data.data);
      else if (type.startsWith('pleiad:')) frame?.contentWindow?.postMessage(data, location.origin);
      return;
    }
    if (frame && event.source === frame.contentWindow && event.origin === location.origin && type.startsWith('pleiad:') && !type.startsWith('pleiad:shell-')) up(data);
  });
  up({ type: 'pleiad:shell-hello' });
}
/* c8 ignore stop */

/** ホスト 1 台ぶんのページの口。親（主の窓の origin）を教えられるまで、何にも答えない（docs/specs/remote-relay.md） */
export class HostPageGate {
  #secret = crypto.randomBytes(32).toString('base64url');
  #tickets = new Map(); // 券 -> 期限
  #parent = '';

  constructor({ hostId, port, now = Date.now }) {
    this.host = `${hostPageMark(hostId)}.localhost:${port}`;
    this.origin = `http://${this.host}`;
    this.now = now;
  }

  get parent() { return this.#parent; }

  /** 枠に入れてよい主の窓。端末の main だけが呼ぶ（要求の中身からは決めない） */
  allowParent(origin) {
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(String(origin))) throw new Error('invalid parent origin');
    this.#parent = origin;
  }

  /** 1 回きり・短命で、このホストのこの口でだけ使える券 */
  issue() {
    const now = this.now();
    for (const [ticket, until] of this.#tickets) if (until <= now) this.#tickets.delete(ticket);
    while (this.#tickets.size >= MAX_TICKETS) this.#tickets.delete(this.#tickets.keys().next().value);
    const ticket = crypto.randomBytes(32).toString('base64url');
    this.#tickets.set(ticket, now + TICKET_MS);
    return ticket;
  }

  redeem(ticket) {
    const until = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    return until !== undefined && until > this.now();
  }

  cookieOk(header) {
    return String(header ?? '').split(';').some(part => {
      const at = part.indexOf('=');
      return at > 0 && part.slice(0, at).trim() === HOST_PAGE_COOKIE && same(part.slice(at + 1).trim(), this.#secret);
    });
  }

  /** ホストの応答のヘッダーを、このページの origin で配る形に直す（枠に入れてよいのは、外枠と主の窓だけ） */
  limitHeaders(headers) {
    headers['content-security-policy'] = [withoutFrameAncestors(headers['content-security-policy']), `frame-ancestors 'self' ${this.#parent}`].filter(Boolean);
    delete headers['x-frame-options'];   // frame-ancestors が決める
    headers['referrer-policy'] ??= 'no-referrer';
    return headers;
  }

  /**
   * この口に来た要求の入口。外枠と券はここで答えて true を返す。ホストへ流してよいページの要求は false を返す。
   * 主の窓からの要求だけが別サイト（外枠の読み込み）で、ほかは全部この origin の中から来る
   */
  async handle(req, res, pathname) {
    const refuse = status => { res.writeHead(status, this.limitHeaders({ 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })); res.end(); return true; };
    if (!this.#parent) return refuse(403);
    if (pathname === SHELL_PATH) {
      if (req.method !== 'GET' || req.headers['sec-fetch-dest'] !== 'iframe') return refuse(403);
      // Windows の配布版はこのファイルも CRLF になる。ブラウザーは HTML の改行を LF に直してからハッシュを比べるので、先に LF に揃える
      const script = `(${shell})(${JSON.stringify(this.#parent)}, ${JSON.stringify(TICKET_PATH)}, ${JSON.stringify(SHELL_CHANNELS)});`.replace(/\r\n?/g, '\n');
      const hash = crypto.createHash('sha256').update(script).digest('base64');
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
        'content-security-policy': `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${this.#parent}`,
      });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><script>${script}</script></body></html>`);
      return true;
    }
    // ここから先は外枠とページ自身の要求だけ。Cookie は SameSite=None（別サイトの枠の中なので）で、ほかのホストのページからの要求にも付くので、出どころで断る
    if (req.headers['sec-fetch-site'] !== 'same-origin') return refuse(403);
    if (pathname === TICKET_PATH) {
      if (req.method !== 'POST' || req.headers.origin !== this.origin) return refuse(403);
      let ticket = '';
      for await (const chunk of req) { ticket += chunk; if (ticket.length > 128) return refuse(413); }
      if (!this.redeem(ticket)) return refuse(401);
      // 主の窓から見て別サイトの枠の中なので SameSite=None。Partitioned は付けない（ブラウザーがダウンロードの要求に付けず、ページの「保存」が断られる）
      res.writeHead(204, { 'cache-control': 'no-store', 'set-cookie': `${HOST_PAGE_COOKIE}=${this.#secret}; HttpOnly; Secure; SameSite=None; Path=/_pleiad/` });
      res.end();
      return true;
    }
    if (!pathname.startsWith('/_pleiad/')) return refuse(403);
    if (req.method !== 'GET' && req.method !== 'HEAD') return refuse(405);
    return this.cookieOk(req.headers.cookie) ? false : refuse(401);
  }
}
