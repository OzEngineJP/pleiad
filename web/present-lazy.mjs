// 提示（Visualize の HTML・画像）の本文を、見える近くに来てから取る。
// loadSession は大きい本文（lazy の印）を運ばない。画面は印のままカードの枠だけを描き、枠がスクロールの面に近づいたら
// GET /present-body から本文を取る（記録は追記だけで本文は変わらないので、サーバーは長く覚えさせる。2 回目からは HTTP の覚えから出る）。
// 印を持つ提示は { …, lazy: { i: 提示の通し番号, content?: 長さ, dataUri?: 長さ, sessionId } }（sessionId は描く側が足す）。
// 新しい提示は本文を記録に載せず、原本の情報（file）と提示の id を持つ。原本は GET /present-body?sessionId&id（範囲で読める）か、
// ホストのファイルなら /local-file?path から取る（presentFileUrl）。
// 持っている提示（state.presents）は書き換えない。取った本文は、描いたカードの中だけで使う

import { download } from "./file-actions.mjs";
import { fetchHostMedia, hostDownloadUrl, hostMediaTarget } from "./host-media.mjs";

/** 本文を取る URL。field は "content"（HTML・文字）か "dataUri"（画像。<img src> が直に読める） */
export function presentBodyUrl(ev, field) {
  const query = new URLSearchParams({ sessionId: ev.lazy.sessionId, i: String(ev.lazy.i), field });
  if (ev.at) query.set("at", ev.at);
  return `/present-body?${query}`;
}

/** 本文が印のまま（取りに行く必要がある）か */
export const isLazy = (ev, field) => Boolean(ev?.lazy && ev.lazy[field] !== undefined && ev.lazy.sessionId);

/**
 * 描く側が、本文・原本を取りに行く会話の id を足す（記録の提示は会話の id を持たない）。印（lazy）か原本の情報（file）を持つ提示だけ。
 * 足した先は lazy.sessionId（原本だけの提示は { sessionId } だけの lazy になる。isLazy は本文の長さを見るので本文の印にはならない）
 */
export function withPresentSession(p, sessionId) {
  if (!p || !sessionId || (!p.lazy && !presentFileInfo(p))) return p;
  return { ...p, lazy: { ...p.lazy, sessionId } };
}

/** 本文・原本を取りに行く会話の id（描く側が足した lazy.sessionId か、ライブのイベントの sessionId） */
export const presentSession = (ev) => ev?.lazy?.sessionId ?? ev?.sessionId ?? null;

/**
 * 提示の原本の情報（記録の file。core/present-file.mjs）。持たない提示（古い記録・原本の無い提示）は null。
 * タイムラインの表示の判定はこれを読む: { name, mime, type, size, sha256?, store, mtimeMs?, pixels?: { width, height }, tooLarge? }
 *   type  image | html | markdown | code | text | table | pdf | video | audio | other
 *   store blob（Pleiad が写した原本）| upload（添付の置き場）| path（ホストのファイル。今の中身）
 *   tooLarge 500,000,000 バイトを超えた（保存していない。画面は［保存］だけ）
 */
export function presentFileInfo(ev) {
  const file = ev?.file;
  return file && typeof file === "object" && typeof file.store === "string" ? file : null;
}

/**
 * 原本の URL（GET・HEAD・範囲を受ける）。写した原本・添付は /present-body?sessionId&id、ホストのファイル（path）は /local-file?path。
 * 会話の id か提示の id が無ければ null。download は保存用（content-disposition: attachment）
 */
export function presentFileUrl(ev, { download = false } = {}) {
  const file = presentFileInfo(ev);
  const sessionId = presentSession(ev);
  if (!file) return null;
  if (file.store === "path") {
    if (!ev.path) return null;
    const query = new URLSearchParams({ path: ev.path });
    if (download) query.set("download", "1");
    if (sessionId) query.set("sessionId", sessionId);
    return `/local-file?${query}`;
  }
  if (!ev.id || !sessionId) return null;
  const query = new URLSearchParams({ sessionId, id: ev.id });
  if (download) query.set("download", "1");
  return `/present-body?${query}`;
}

// タイムラインで「ボタンだけ」にする大きさの判定。プレビュー刷新の決まり（2026-12-16）をここだけに置く。
// 画像はバイト数か画素数のどちらかを超えたら押すまで読まない。動画と PDF は画面の中へ自動では読まない。
export const PRESENT_PRESS_BYTES = Object.freeze({
  image: 512 * 1024,
  html: 256 * 1024,
  markdown: 64 * 1024,
  code: 16 * 1024,
  text: 16 * 1024,
  table: 16 * 1024,
});
export const PRESENT_PRESS_PIXELS = 4_000_000;
const PRESS_ALWAYS = new Set(["video", "pdf"]);

/**
 * 原本を押すまで取らない理由。'tooLarge' は 500 MB を超えて保存していないもの（画面は［保存］だけ）。
 * 原本の情報の無い提示（古い記録）は null。大きさが分からない file は 'unknown'。
 */
export function pressReason(ev) {
  const raw = ev?.file;
  if (!raw || typeof raw !== "object" || typeof raw.store !== "string") return null;
  if (raw.tooLarge) return "tooLarge";
  if (!Number.isFinite(raw.size)) return "unknown";
  if (PRESS_ALWAYS.has(raw.type)) return "type";
  if (raw.type === "image" && raw.pixels && raw.pixels.width * raw.pixels.height > PRESENT_PRESS_PIXELS) return "size";
  const limit = PRESENT_PRESS_BYTES[raw.type];
  return limit && raw.size > limit ? "size" : null;
}

/** 原本を押すまで取らないか。原本の情報の無い提示は false（古い記録は従来どおりその場に出す） */
export function needsPress(ev) {
  return Boolean(pressReason(ev));
}

/** 原本を保存する（人が押した操作）。ほかのホストの会話のものは、その会話のホストの口から取ってから保存する（web/host-media.mjs） */
export async function savePresentFile(ev) {
  const url = presentFileUrl(ev, { download: true });
  if (!url) return false;
  const scope = { hostId: ev.mediaHost ?? null, sessionId: presentSession(ev) };
  let href = url, release = null;
  if (hostMediaTarget(url, scope)) ({ url: href, release } = await hostDownloadUrl(url, scope));
  download(href, presentFileInfo(ev).name || "file");
  if (release) setTimeout(release, 60_000);
  return true;
}

const KEEP = 6;
const bodies = new Map();

/** 本文（文字）を取る。同じ提示を続けて頼まれたら 1 度だけ取る。直近の KEEP 件だけ覚える
 * @param {string} url
 * @returns {Promise<string>}
 */
export function fetchPresentBody(url, scope = {}) {
  // ほかのホストの会話の提示は、その会話のホストの口から取る（web/host-media.mjs）。覚えはホストごとに分ける
  const host = hostMediaTarget(url, scope);
  const key = host ? `${host}\n${url}` : url;
  let hit = bodies.get(key);
  if (hit) { bodies.delete(key); bodies.set(key, hit); return hit; }
  hit = (host ? fetchHostMedia(url, scope) : fetch(url, { credentials: "same-origin" })).then((res) => {
    if (!res.ok) throw new Error(String(res.status));
    return res.text();
  });
  hit.catch(() => { if (bodies.get(key) === hit) bodies.delete(key); });
  bodies.set(key, hit);
  while (bodies.size > KEEP) bodies.delete(bodies.keys().next().value);
  return hit;
}

/**
 * 人が押して開いた原本を、読んだバイト数を知らせながら取る。ホストの口（範囲を配る口）でも fetch と同じ Reader で読める。
 * 覚えない（大きい原本を重ねて開いても、直近の少数に縛らない）。onProgress は受け取れたバイト数と Content-Length（無ければ 0）。
 * @param {string} url
 * @param {{ hostId?: string|null, sessionId?: string|null }} [scope]
 * @param {null | ((loaded: number, total: number) => void)} [onProgress]
 */
export async function fetchPresentBlob(url, scope = {}, onProgress = null) {
  const { chunks, type } = await readChunks(url, scope, onProgress);
  return new Blob(chunks, { type: type || undefined });
}

async function readChunks(url, scope, onProgress) {
  const res = await (fetchHostMedia(url, scope, {}, { wake: true }) ?? fetch(url, { credentials: "same-origin" }));
  if (!res.ok) throw new Error(String(res.status));
  const total = Number(res.headers.get("content-length")) || 0;
  const type = res.headers.get("content-type") || "";
  if (!res.body?.getReader) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    onProgress?.(bytes.byteLength, total || bytes.byteLength);
    return { chunks: [bytes], type };
  }
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress?.(loaded, total);
  }
  return { chunks, type };
}

/**
 * 文字の原本を進捗つきで取る（fetchPresentBlob と同じ読み方。Blob を経ずに UTF-8 として読む）
 * @param {string} url
 * @param {{ hostId?: string|null, sessionId?: string|null }} [scope]
 * @param {null | ((loaded: number, total: number) => void)} [onProgress]
 */
export async function fetchPresentText(url, scope = {}, onProgress = null) {
  const { chunks } = await readChunks(url, scope, onProgress);
  const decoder = new TextDecoder();
  return chunks.map((chunk, index) => decoder.decode(chunk, { stream: index < chunks.length - 1 })).join("");
}

// 面ごとに 1 つ: #log の中は #log をスクロールの面に、その外（チャンネルの引用カードなど）は画面全体を面にする
let logObserver = null;
let pageObserver = null;
// 見張る要素 → 近づいたら呼ぶものの集まり（同じ畳み・先見せの中の図・画像は、入れ物 1 つを一緒に待つ）
const waiting = new WeakMap();
const MARGIN = 0;

// コールバックの this には頼らない（呼び方によっては undefined）。作った observer を変数で持つ
const watching = (root) => {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const runs = waiting.get(entry.target);
      waiting.delete(entry.target);
      for (const fn of runs ?? []) fn();
    }
  }, { root, rootMargin: `${MARGIN}px 0px` });
  return observer;
};

// 中を切り抜いて頭だけ見せる入れ物: 共通の畳み（web/fold.mjs）と、チャンネルの流れの根の投稿の先見せ（web/channels/preview-clamp.mjs）
const PEEK = ".fold-rest, .post-body.preview";

/**
 * 見張る要素。頭だけ見せる入れ物は中を切り抜くので、隠れた所の node は、入れ物が画面にあっても交わらない
 * （根の投稿に貼った引用カードの、本文の下の図は、枠のまま取られなかった）。入れ物の中の node は、いちばん外の入れ物を見張る
 */
function nearTarget(node) {
  let target = node;
  for (let peek = node.parentElement?.closest?.(PEEK); peek; peek = peek.parentElement?.closest(PEEK)) target = peek;
  return target;
}

/**
 * node がスクロールの面（#log。その外にある node は画面全体）の margin 分まで近づいたら、1 度だけ run を呼ぶ。見える前に取り始めて、見えたときには出来上がっているようにする。
 * 畳み・先見せの中の node は、その入れ物が近づいたら呼ぶ（開いたときに出来上がっているように）。
 * IntersectionObserver が無い環境（試験の簡易 DOM）は、すぐ呼ぶ。表示が外れたら戻り値で監視を外す
 */
export function whenNear(node, run) {
  if (typeof IntersectionObserver === "undefined" || typeof document === "undefined") { run(); return; }
  const target = nearTarget(node);
  const log = document.getElementById("log");
  let observer;
  if (log && target.closest?.("#log")) observer = logObserver ??= watching(log);
  else observer = pageObserver ??= watching(null);
  // 呼び出しごとに別のもの（同じ run を 2 回渡しても、片方を外したときにもう片方が残る）
  const once = () => run();
  let runs = waiting.get(target);
  if (!runs) {
    runs = new Set();
    waiting.set(target, runs);
    observer.observe(target);
  }
  runs.add(once);
  return () => {
    const now = waiting.get(target);
    if (!now?.delete(once) || now.size) return;
    waiting.delete(target);
    observer.unobserve(target);
  };
}
