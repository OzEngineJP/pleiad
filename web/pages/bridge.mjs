import { t, setLanguage } from '../i18n.mjs';
import { commentScopeFor, readScopes } from '../preview-comment-scope.mjs';

const match = /^\/_pleiad\/s\/([^/]+)\/([^/]+)$/.exec(location.pathname);
export const sessionId = match ? decodeURIComponent(match[1]) : '';
export const page = match?.[2] ?? 'new';
export const prefix = `/_pleiad/s/${encodeURIComponent(sessionId)}/`;
export const query = new URLSearchParams(location.search);
let panelReturn = page === 'file' && /^[a-f0-9]{16}$/.test(query.get('panelReturn') ?? '') ? query.get('panelReturn') : null;
const initial = panelReturn && document.getElementById('panel-return');
const returned = initial ? JSON.parse(initial.textContent || 'null') : null;
initial?.remove();
if (panelReturn) {
  query.delete('panelReturn');
  history.replaceState(null, '', location.pathname + '?' + query + location.hash);
}
export const text = (key, options) => String(t(`pages:${key}`, options));
/** @param {string} kind @param {string | null} [path] @param {Record<string,string>} [extra] */
export const pageUrl = (kind, path = null, extra = {}) => {
  const q = new URLSearchParams(extra); if (path != null) q.set('path', path);
  return `${prefix}${kind}${q.size ? `?${q}` : ''}`;
};
// 更新前の中継には旧名だけがある。送信の戻り値では届いたか判断できない。
function pageBinding() {
  if (typeof globalThis.pleiadPage === 'function') return globalThis.pleiadPage;
  if (typeof globalThis.plyPage === 'function') return globalThis.plyPage;
}
export const hosted = () => parent !== window || Boolean(pageBinding());
// コメントの道具を出すか。束（CommentTray）が見えている会話（メイン・子の会話・スレッド）のページだけで、ホストが知らせるまでは出さない（単体で開いたタブでも出さない）
let commentsAllowed = false;
// コメントと書き込みの置き場（束の scope）。スレッドの束は bot の会話ではなく `thread:<channelId>/<threadId>` なので、ホストが知らせる。
// 一度知らされたら持ち続ける（束が見えなくなっても書き込みの置き場を替えない。替えると書いた線が消えて見える）
let commentScopeKnown = '';
/** @type {Set<() => void>} */
const commentWatchers = new Set();
/** @param {() => void} listener */
export function watchComments(listener) { commentWatchers.add(listener); return () => { commentWatchers.delete(listener); }; }
export const previewComments = () => commentsAllowed;
/** コメントと書き込みの置き場。ホストが知らせていなければ、このページの会話 */
export const previewCommentScope = () => commentScopeKnown || sessionId;
/** @param {unknown} allowed @param {unknown} scope */
function setComments(allowed, scope) {
  const nextScope = typeof scope === 'string' && scope ? scope : commentScopeKnown;
  const nextAllowed = typeof allowed === 'boolean' ? allowed : commentsAllowed;
  if (nextAllowed === commentsAllowed && nextScope === commentScopeKnown) return;
  commentsAllowed = nextAllowed; commentScopeKnown = nextScope;
  for (const listener of commentWatchers) listener();
}
// ホストの pleiad:env は読み込みの直後に届くことがあるので、initializeEnv を待たずに受け取る
// 読み込みの時に走るので、parent の無い所（Node の試験が import する）でも落ちないようにする
if (typeof parent !== 'undefined' && parent !== window) {
  window.addEventListener('message', event => {
    if (event.source !== parent || event.origin !== location.origin || event.data?.type !== 'pleiad:env') return;
    setComments(event.data.env?.comments, event.data.env?.commentScope);
  });
  // このモジュールは動的に読まれるので、枠の load でホストが送った pleiad:env が届く前に読み込みが終わることがある。聞けるようになってからもう一度頼む
  parent.postMessage({ type:'pleiad:env-wanted' }, location.origin);
}
// 別ホストのページを開いた view（desktop/preview-view-preload.cjs）には親の枠が無く、pleiad:env が届かない。
// main がホストごとに中継する pleiad.preview を聞き、窓の iframe と同じ決まりでコメントの道具を出す。
if (typeof parent !== 'undefined' && parent === window && /** @type {any} */ (globalThis).pleiadPreviewView === true && typeof BroadcastChannel === 'function') {
  const channel = new BroadcastChannel('pleiad.preview');
  channel.addEventListener('message', event => {
    if (event.data?.type !== 'session') return;
    const scope = commentScopeFor(sessionId, typeof event.data.sessionId === 'string' ? event.data.sessionId : null, readScopes(event.data.scopes));
    setComments(Boolean(scope), scope);
  });
  channel.postMessage({ type:'session-wanted' });
}
// プレビューの OS の窓の中で開かれているか。iframe は窓（web/ui/preview-window）が pleiad:preview-window で知らせ、
// 別ホストの view（desktop/preview-view-preload.cjs）は pleiadPreviewView の印と pleiadPreviewWindow の口で同じ状態をやり取りする。
// 同じ読み取り専用ページが右パネルと窓の両方に出るので、窓の側だけ共通のプレビューを where="modal" と win で描かせる。
function viewWindowBinding() {
  return typeof /** @type {any} */ (globalThis).pleiadPreviewWindow === 'function' ? /** @type {any} */ (globalThis).pleiadPreviewWindow : null;
}
const inPreviewView = () => typeof parent !== 'undefined' && parent === window && /** @type {any} */ (globalThis).pleiadPreviewView === true;
/** @type {{ max: boolean | null } | null} */
let windowContext = inPreviewView() ? { max: viewWindowBinding() ? false : null } : null;
/** @type {Set<() => void>} */
const windowWatchers = new Set();
/** @param {() => void} listener */
export function watchWindow(listener) { windowWatchers.add(listener); return () => { windowWatchers.delete(listener); }; }
export const previewWindow = () => windowContext;
/** @param {unknown} raw */
function setWindowContext(raw) {
  const max = /** @type {any} */ (raw)?.max;
  const next = { max: typeof max === 'boolean' ? max : null };
  if (windowContext && windowContext.max === next.max) return;
  windowContext = next;
  for (const listener of windowWatchers) listener();
}
/** 窓へ頼む（窓が決める: タブを閉じる・右パネルへ入れる・最大化の切り替え）。窓の外では何もしない */
export function sendWindowAction(/** @type {'toPanel' | 'max' | 'close'} */ action) {
  if (!windowContext) return;
  if (parent !== window) { parent.postMessage({ type:'pleiad:preview-window-action', action }, location.origin); return; }
  viewWindowBinding()?.(action);
}
if (typeof parent !== 'undefined' && parent !== window) {
  window.addEventListener('message', event => {
    if (event.source !== parent || event.origin !== location.origin || event.data?.type !== 'pleiad:preview-window') return;
    setWindowContext(event.data.window);
  });
  // 窓の load の知らせより、このモジュールの読み込みが遅いことがあるので、聞けるようになってから状態を頼む
  parent.postMessage({ type:'pleiad:preview-window-hello' }, location.origin);
} else if (inPreviewView()) {
  window.addEventListener('pleiad:preview-window', event => setWindowContext(/** @type {CustomEvent} */ (event).detail));
  viewWindowBinding()?.('hello');
}
export function followPageLink(event, href) {
  if (event.defaultPrevented || (event.button !== 0 && event.button !== 1) || parent === window) return;
  const url = new URL(href, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith(prefix)) return;
  event.preventDefault();
  parent.postMessage({ type:'pleiad:page-open', sessionId, url:url.href,
    newTab:event.ctrlKey || event.metaKey || event.button === 1 }, location.origin);
}
export const reportPageState = state => {
  if (state === 'ready' || state === 'failed') panelReturn = null;
  if (parent !== window) parent.postMessage({ type:'pleiad:page-state', state }, location.origin);
};

/** 画面の中で表示（プレビュー/原文）を切り替えた: この文書の URL に ?view= を残し、親（タブ・アドレスバー）にも知らせる */
export const reportPageView = view => {
  const url = new URL(location.href);
  if (view === 'source') url.searchParams.set('view', 'source'); else url.searchParams.delete('view');
  history.replaceState(history.state, '', url);
  if (parent !== window) parent.postMessage({ type:'pleiad:page-view', view }, location.origin);
};

/** @param {string} name @param {Record<string,string> | string[][]} [params] @param {AbortSignal} [signal] */
export async function api(name, params = {}, signal) {
  if (returned?.env && name === 'env') { const env = returned.env; delete returned.env; return env; }
  const q = new URLSearchParams(params);
  if (returned?.file && name === 'preview' && q.get('content') === 'raw' && q.get('path') === query.get('path')) {
    const file = returned.file; delete returned.file; return file;
  }
  if (panelReturn && (name === 'env' || name === 'preview')) q.set('panelReturn', panelReturn);
  // Each page API read belongs to the tab that opened this page. The server
  // uses this owner to release file watches when the tab closes.
  if (query.has('watchOwner') && !q.has('watchOwner')) q.set('watchOwner', query.get('watchOwner'));
  const res = await fetch(`${prefix}api/${name}${q.size ? `?${q}` : ''}`, { credentials:'same-origin', cache:'no-store', signal });
  const result = await res.json();
  if (!res.ok) throw Object.assign(new Error(result.error?.code ?? 'read-failed'), { code:result.error?.code ?? 'read-failed' });
  return result;
}
export const RAW_LIMIT = 32 * 1024 * 1024;
/** @param {any} file @param {AbortSignal} [signal] */
export async function loadContent(file, signal) {
  if (!file.content) return file;
  const response = await fetch(pageUrl('api/raw', file.path, panelReturn ? { panelReturn } : {}), { credentials:'same-origin', cache:'no-store', signal });
  if (!response.ok) throw Object.assign(new Error('read-failed'), { code:'read-failed' });
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > (file.content.binary ? RAW_LIMIT : 8 * 1024 * 1024)) throw Object.assign(new Error('over-limit'), { code:'over-limit' });
  if (file.content.binary) file.bytes = bytes;
  if (file.content.text) file.text = new TextDecoder('utf-8', { fatal:true }).decode(bytes);
  return file;
}
// These are requests for the host's menu/confirmation, never write operations.
export function request(type, detail = /** @type {Record<string, unknown>} */ ({})) {
  if (!['file-menu', 'use-file', 'commit', 'use-text', 'worktree', 'jump', 'open-viz', 'mermaid'].includes(type)) return;
  const message = { ...detail, type, sessionId };
  const send = pageBinding();
  if (send) return send(JSON.stringify(message));
  if (parent !== window) parent.postMessage({ type:'pleiad:page-request', request:message }, location.origin);
}
const pending = new Map();
// Browser bindings and postMessage have no return value. Writes wait for the
// host's completion event, rather than treating delivery as acknowledgement.
export function requestResult(type, detail = /** @type {Record<string, unknown>} */ ({})) {
  if (pending.size >= 50) return Promise.reject(new Error('unavailable'));
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish({ ok:false, error:'unavailable' }), 300000);
    const finish = reply => {
      if (!pending.delete(requestId)) return;
      clearTimeout(timer);
      if (reply.ok === true) resolve(reply.result); else reject(new Error(reply.error || 'unavailable'));
    };
    pending.set(requestId, finish);
    try {
      const result = request(type, { ...detail, requestId });
      if (result != null) Promise.resolve(result).then(value => finish({ ok:true, result:value }), error => finish({ ok:false, error:error?.message }));
    } catch (error) { finish({ ok:false, error:error?.message }); }
  });
}
const receiveResult = reply => pending.get(reply?.requestId)?.(reply);
window.addEventListener('pleiad:page-result', event => receiveResult(event.detail));
export function size(value) { return value < 1024 ? `${value} B` : value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 / 1024).toFixed(1)} MB`; }
export function date(value) { const d = new Date(value); return Number.isNaN(+d) ? '' : d.toLocaleString(document.documentElement.lang, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' }); }

const media = matchMedia('(prefers-color-scheme: dark)');
let theme = 'auto';
export const pageTheme = () => theme === 'auto' ? media.matches ? 'dark' : 'light' : theme;
async function applyEnv(env) {
  if (env.lang && ['ja', 'en'].includes(env.lang)) { await setLanguage(env.lang); document.documentElement.lang = env.lang; }
  if (env.theme != null) theme = ['light', 'dark'].includes(env.theme) ? env.theme : 'auto';
  document.documentElement.dataset.theme = pageTheme();
}
media.addEventListener('change', () => {
  if (theme !== 'auto') return;
  document.documentElement.dataset.theme = pageTheme();
  window.dispatchEvent(new Event('pleiad:theme'));
});
/** @param {AbortSignal} [signal] */
export async function initializeEnv(signal) {
  const env = await api('env', {}, signal); await applyEnv(env);
  if (signal?.aborted) return env;
  // The relay dispatches this event in the page; iframe hosts use the message below.
  window.addEventListener('pleiad:env', async event => { await applyEnv(event.detail ?? {}); window.dispatchEvent(new Event('pleiad:refresh')); }, { signal });
  window.addEventListener('message', async event => {
    if (parent === window || event.source !== parent || event.origin !== location.origin) return;
    if (event.data?.type === 'pleiad:page-result') receiveResult(event.data);
    if (event.data?.type === 'pleiad:env') { await applyEnv(event.data.env ?? {}); window.dispatchEvent(new Event('pleiad:refresh')); }
    if (event.data?.type === 'pleiad:page-command') window.dispatchEvent(new CustomEvent('pleiad:page-command', { detail:event.data.command }));
  }, { signal });
  return env;
}
