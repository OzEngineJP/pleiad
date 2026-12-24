import { isOwnHost } from './host-ref.mjs';
// ほかのホストの会話の画像・本文（/local-file・/present-body）を、その会話のホストの口から読む。
// 画面を配ったホストのサーバーは、ほかのホストの会話のファイルを持たない（docs/decisions/single-screen-multi-host.md）。
// <img src="/local-file?…"> のまま描くと手元のサーバーへ行き、出ない（同じパスの手元のファイルが出ることもある）。
// ほかのホストの分だけ、ルーターの口（web/host-router.mjs の fetchForHost。ファイルプレビューと同じ道）で取って blob の URL にする。
// 読める場所の制限はホストの側の /local-file・/present-body がそのまま守る（会話だけの接続は会話の添付だけ。core/server.mjs）。
// 手元（ホスト 1 つ・手元の会話）はこれまでどおり、URL を変えずに描く。

const HOST_MEDIA = /^\/(?:local-file|present-body)\?/;
// 覚えておく blob の数。追い出した blob の URL は放す（描いた <img> は読み終えているので消えない）
const KEEP = 120;

/** @type {null | { knownHostOfSession(id: string): string|null, fetchForHost(hostId: string, path: string, init?: object): Promise<any>, readonly currentHostId: string|null, readonly currentSessionId: string|null }} */
let router = null;
const blobs = new Map();

/** 入口（web/client-wire/hosts.mjs）が、ルーターができたところで 1 度呼ぶ。無ければ全部手元として描く（単体の画面・試験） */
export function installHostMedia(next) {
  router = next ?? null;
  resetHostMedia();
}

export const isHostMediaUrl = (url) => typeof url === 'string' && HOST_MEDIA.test(url);

const queryOf = (url) => new URLSearchParams(url.slice(url.indexOf('?') + 1));

/**
 * URL を読むホスト。手元から読むもの（ホスト 1 つ・手元の会話・/local-file・/present-body でない URL）は null。
 * 決め方: 描く面が明示したホスト（チャンネルなど）→ 会話（scope.sessionId か URL の sessionId）のホスト → 今開いている会話のホスト
 * @param {string} url
 * @param {{ hostId?: string|null, sessionId?: string|null }} [scope]
 */
export function hostMediaTarget(url, scope = {}) {
  if (!router || !isHostMediaUrl(url)) return null;
  let host = scope?.hostId || null;
  if (!host) {
    const sessionId = scope?.sessionId || queryOf(url).get('sessionId');
    host = sessionId ? router.knownHostOfSession(sessionId) : null;
  }
  host ??= router.currentHostId;
  return host && !isOwnHost(host) ? host : null;
}

/** ほかのホストへ送る URL。会話だけの接続（Plus のブラウザー）は会話の添付しか読ませないので、会話が分かれば sessionId を付ける */
function hostPath(url, host, scope) {
  const query = queryOf(url);
  if (query.get('sessionId')) return url;
  const sessionId = scope?.sessionId || (router.currentHostId === host ? router.currentSessionId : null);
  if (!sessionId) return url;
  query.set('sessionId', sessionId);
  return `${url.slice(0, url.indexOf('?'))}?${query}`;
}

/**
 * ホストの口から取る（返り値は fetch の Response と同じ形）。手元から読むものは null（呼び手がこれまでどおり fetch する）。
 * wake: 人が押した保存・開く操作のときだけ true（止まったクラウドを起こしてから取る）。画像のインライン表示などの自動の取得は起こさない
 */
export function fetchHostMedia(url, scope = {}, init = {}, { wake = false } = {}) {
  const host = hostMediaTarget(url, scope);
  return host ? router.fetchForHost(host, hostPath(url, host, scope), init, { wake }) : null;
}

/**
 * 会話のもの（URL の sessionId の会話）を、その会話のホストの口から取る。手元の会話・ルーターの無い画面は素の fetch。
 * ツールの入力の全文（/tool-input）・圧縮の要約（/compaction-summary）・右パネルのツリー（/file-preview）など、
 * 履歴を頭だけ運んで後から取るものは、会話を持つホストにしか無い（WSL の会話は WSL のサーバーにある）
 */
export function fetchForSessionUrl(url, init = {}, { wake = false } = {}) {
  const sessionId = queryOf(url).get('sessionId');
  const host = router && sessionId ? router.knownHostOfSession(sessionId) : null;
  if (host && !isOwnHost(host)) return router.fetchForHost(host, url, init, { wake });
  return fetch(url, { credentials: 'same-origin', ...init });
}

/** fetchForSessionUrl で取ったものを画面で覚えるときの鍵。同じ URL でも、取り先のホストが違えば別のもの */
export function sessionUrlKey(url) {
  const sessionId = queryOf(url).get('sessionId');
  return `${(router && sessionId ? router.knownHostOfSession(sessionId) : null) ?? ''}\n${url}`;
}

function release(hit) {
  hit.then((blobUrl) => URL.revokeObjectURL(blobUrl), () => {});
}

function readBlobUrl(host, path) {
  const key = `${host}\n${path}`;
  let hit = blobs.get(key);
  if (hit) { blobs.delete(key); blobs.set(key, hit); return hit; }
  hit = router.fetchForHost(host, path).then(async (res) => {
    if (!res.ok) throw new Error(String(res.status));
    return URL.createObjectURL(await res.blob());
  });
  hit.catch(() => { if (blobs.get(key) === hit) blobs.delete(key); });
  blobs.set(key, hit);
  while (blobs.size > KEEP) {
    const [oldest, old] = blobs.entries().next().value;
    blobs.delete(oldest);
    release(old);
  }
  return hit;
}

/** stream のまま読める URL（デスクトップの端末内プロキシ）。無ければ null */
function streamUrl(host, path) {
  return router.mediaUrlForHost?.(host, path) ?? null;
}

/**
 * <img src> に入れる URL。手元から読むものは同じ URL をそのまま返す。ほかのホストのものはその口から取った blob の URL
 * @returns {Promise<string>}
 */
export function resolveHostMediaSrc(url, scope = {}) {
  const host = hostMediaTarget(url, scope);
  if (!host) return Promise.resolve(url);
  const path = hostPath(url, host, scope);
  const direct = streamUrl(host, path);
  return direct ? Promise.resolve(direct) : readBlobUrl(host, path);
}

/**
 * 保存（ダウンロード）用の URL。ほかのホストのものは、その口から取ってから blob の URL にする（覚えない。使い終えたら呼び手が放す）。
 * 端末内プロキシの直読みの URL（別の origin）は返さない: 呼び手は <a download> に渡すが、別 origin の download 属性は無視され、
 * 保存にならず主の窓がその URL へ移る（画像ならその場で表示される）・ファイル名も失われる。取りは fetchForHost の直読み（stream）で行い、同じ origin の blob にする。
 * 人が押した操作なので、止まったクラウドは起こす
 */
export async function hostDownloadUrl(url, scope = {}) {
  const res = await fetchHostMedia(url, scope, {}, { wake: true });
  if (!res) return { url, release: () => {} };
  if (!res.ok) throw new Error(String(res.status));
  const blobUrl = URL.createObjectURL(await res.blob());
  return { url: blobUrl, release: () => URL.revokeObjectURL(blobUrl) };
}

const HOST_MEDIA_IN_HTML = /\/(?:local-file|present-body)\?/;
const IMG_TAG = /<img\b[^>]*>/gi;
const IMG_SRC = /(\s)src="([^"]*)"/i;
const DATA_SRC = /(\s)data-src="([^"]*)"/g;
const unescapeAttr = (value) => value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const escapeAttr = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * 描く前の HTML のうち、ほかのホストから読む画像を、手元へ取りに行かない形にする（文字列だけを書き換える）。
 * <img src> は src を data-host-src に替え、data-media-host にホストを書く（読み込みは web/md-decorations.mjs の loadHostMedia）。
 * 添付の仮の枠（[data-src]。web/attachment-frame.mjs）は data-media-host を書き、会話の sessionId を付けた URL にする（枠の部品 PendingAttachment が読む）。
 * ほかのホストから読むものが無ければ（手元・ホスト 1 つ）、html をそのまま返す
 * @param {string} html @param {{ hostId?: string|null, sessionId?: string|null }} [scope]
 */
export function hostMediaHtml(html, scope = {}) {
  if (!router || typeof html !== 'string' || !HOST_MEDIA_IN_HTML.test(html)) return html;
  return html
    .replace(IMG_TAG, (tag) => tag.replace(IMG_SRC, (whole, space, raw) => {
      const host = hostMediaTarget(unescapeAttr(raw), scope);
      return host ? `${space}data-host-src="${raw}" data-media-host="${escapeAttr(host)}"` : whole;
    }))
    .replace(DATA_SRC, (whole, space, raw) => {
      const url = unescapeAttr(raw);
      const host = hostMediaTarget(url, scope);
      return host ? `${space}data-src="${escapeAttr(hostPath(url, host, scope))}" data-media-host="${escapeAttr(host)}"` : whole;
    });
}

/**
 * hostMediaHtml で data-host-src にした <img> 1 つを、その口から読む（取れたら blob の URL を src に入れ、取れなければ error を送る）
 * @param {HTMLImageElement} img @param {{ hostId?: string|null, sessionId?: string|null }} [scope]
 */
export function loadHostImage(img, scope = {}) {
  const url = img.dataset.hostSrc;
  const host = url && router ? img.dataset.mediaHost || hostMediaTarget(url, scope) : null;
  if (!host || isOwnHost(host)) return;
  const path = hostPath(url, host, scope);
  const direct = streamUrl(host, path);
  if (direct) { img.setAttribute('src', direct); return; }
  readBlobUrl(host, path).then(
    (blobUrl) => { if (img.dataset.hostSrc === url) img.setAttribute('src', blobUrl); },
    () => { if (img.dataset.hostSrc === url) img.dispatchEvent(new Event('error')); },
  );
}

/** 覚えている blob を捨てる（ルーターを替えたとき・試験） */
export function resetHostMedia() {
  for (const hit of blobs.values()) release(hit);
  blobs.clear();
}
