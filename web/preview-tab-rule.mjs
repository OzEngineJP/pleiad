// プレビューの窓へ入れてよいタブの決まり。PC 版（desktop/preview-windows-logic.cjs）とブラウザー版（web/preview-window.mjs の ?tabs=）が同じものを使う。
// docs/specs/desktop.md

export const PARTITION = /^persist:remote-[A-Za-z0-9_-]{1,64}$/;
const SAFE_URL = /^https?:\/\//i;
const MAX_URL = 4096;
// 会話の印（AI のブラウザーのタブが、どの会話の Chrome かを指す）
export const SESSION_ID = /^[\w.:-]{1,128}$/;
// プレビューのコメントの束の scope（会話の id、子の会話の id、チャンネルのスレッドの `thread:<channelId>/<threadId>`）
export const COMMENT_SCOPE = /^[\w.:/-]{1,200}$/;

// 隔離の origin の名前（<印>.localhost。web/page-tabs.mjs の MARK と同じ形）
const MARK_HOST = /^[a-z0-9][a-z0-9-]{0,61}\.localhost$/;
const portOf = u => Number(u.port || (u.protocol === 'https:' ? 443 : 80));
const validPort = p => Number.isInteger(p) && p > 0 && p <= 65535;

/**
 * 窓の iframe に入れてよい行き先か。画面を配ったホストと、その隔離の origin だけ。資格情報つきの URL は断る。
 * 隔離の origin（<印>.localhost・localhost）は、ポートが主の画面のものか、主の画面が知らせた隔離のリスナーのもの（ports）だけ。
 * 手元のほかのサービス（localhost の別のポート）は入れない
 * @param {number[]} [ports]  主の画面が使う隔離のリスナーのポート（caps.browserUnify.isolated）
 */
export function frameUrlAllowed(url, origin, ports = []) {
  if (typeof url !== 'string' || !SAFE_URL.test(url) || url.length > MAX_URL) return false;
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    if (u.origin === origin) return true;
    if (u.protocol !== 'http:' || (u.hostname !== 'localhost' && !MARK_HOST.test(u.hostname))) return false;
    let main = null;
    try { main = portOf(new URL(origin)); } catch { /* origin が無い */ }
    const allowed = [main, ...(Array.isArray(ports) ? ports : [])].filter(validPort);
    return allowed.includes(portOf(u));
  } catch { return false; }
}

/**
 * タブとして開けるもの（未信頼の入力を検査して整える。通さないものは null）。
 * frame は同じ origin の画面へ iframe、view はリモートの partition の WebContentsView（allowView を渡した PC 版だけ）。
 * chrome は AI のブラウザー（会話の Chrome）の映像のタブ（allowChrome を渡した PC 版だけ）。中身は主の画面が中継する映像なので、
 * URL は見出しに出すだけで読み込まない（http(s) でなくてもよい。about:blank など）
 * @param {any} raw
 * @param {{ origin?: string, allowView?: boolean, allowChrome?: boolean, ports?: number[] }} [options]
 */
export function sanitizeTab(raw, { origin, allowView = true, allowChrome = false, ports = [] } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 200) : '';
  const id = typeof raw.id === 'string' && /^[\w-]{1,64}$/.test(raw.id) ? raw.id : null;
  if (raw.kind === 'chrome') {
    if (!allowChrome || !SESSION_ID.test(String(raw.sessionId))) return null;
    const shown = typeof raw.url === 'string' && raw.url.length <= MAX_URL ? raw.url : '';
    const target = typeof raw.target === 'string' && /^[\w.:-]{1,64}$/.test(raw.target) ? raw.target : null;
    return { id, kind: 'chrome', url: shown, title, sessionId: raw.sessionId, target };
  }
  const url = typeof raw.url === 'string' ? raw.url : '';
  if (!SAFE_URL.test(url) || url.length > MAX_URL) return null;
  if (raw.kind === 'view') {
    if (!allowView || !PARTITION.test(String(raw.partition))) return null;
    return { id, kind: 'view', url, title, partition: raw.partition, hostId: typeof raw.hostId === 'string' ? raw.hostId : null };
  }
  const commentScope = typeof raw.commentScope === 'string' && COMMENT_SCOPE.test(raw.commentScope) ? raw.commentScope : null;
  return frameUrlAllowed(url, origin, ports)
    ? { id, kind: 'frame', url, title, sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null, ...(commentScope ? { commentScope } : {}) } : null;
}
