// プレビューの窓へ入れてよいタブの決まり。PC 版（desktop/preview-windows-logic.cjs）とブラウザー版（web/preview-window.mjs の ?tabs=）が同じものを使う。
// docs/specs/desktop.md

export const PARTITION = /^persist:remote-[A-Za-z0-9_-]{1,64}$/;
const SAFE_URL = /^https?:\/\//i;
const MAX_URL = 4096;

/** 窓の iframe に入れてよい行き先か。画面を配ったホストと、その隔離の origin（<印>.localhost / localhost）だけ。資格情報つきの URL は断る */
export function frameUrlAllowed(url, origin) {
  if (typeof url !== 'string' || !SAFE_URL.test(url) || url.length > MAX_URL) return false;
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    return u.origin === origin || u.hostname === 'localhost' || u.hostname.endsWith('.localhost');
  } catch { return false; }
}

/**
 * タブとして開けるもの（未信頼の入力を検査して整える。通さないものは null）。
 * frame は同じ origin の画面へ iframe、view はリモートの partition の WebContentsView（allowView を渡した PC 版だけ）
 */
export function sanitizeTab(raw, { origin, allowView = true } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const url = typeof raw.url === 'string' ? raw.url : '';
  if (!SAFE_URL.test(url) || url.length > MAX_URL) return null;
  const title = typeof raw.title === 'string' ? raw.title.slice(0, 200) : '';
  const id = typeof raw.id === 'string' && /^[\w-]{1,64}$/.test(raw.id) ? raw.id : null;
  if (raw.kind === 'view') {
    if (!allowView || !PARTITION.test(String(raw.partition))) return null;
    return { id, kind: 'view', url, title, partition: raw.partition, hostId: typeof raw.hostId === 'string' ? raw.hostId : null };
  }
  return frameUrlAllowed(url, origin)
    ? { id, kind: 'frame', url, title, sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null } : null;
}
