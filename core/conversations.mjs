// Host-owned conversations. Native sessions remain execution segments, never portable IDs.
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "./store.mjs";
import { cutToolResult } from "./backends/shared.mjs";
import { readPresents, keepPresents, seedPresents } from "./history.mjs";
import { copyWindowShot, windowShotFolder } from "./chrome/window-shots.mjs";
import { applyRewindMark, markIsLive, nativeUuid, keptPresentIndexes, removedSummary } from "./rewind.mjs";
import { buildItems } from "../web/timeline.mjs";
import { t, agentT } from "./i18n.mjs";
import { createConversationBodies } from "./conversation-bodies.mjs";
import { readConversationText, writeConversationText, compressPlainFiles } from "./conversation-file.mjs";
import { writeAtomic } from "./atomic-file.mjs";
import { openData } from "./data-schema.mjs";
import { conversationTable, deletedNativeTable } from "./db.mjs";
import { classifySystemMessages, BOT_RECENT_TAG } from "./system-messages.mjs";
import { promptTitle } from "./prompt-title.mjs";
import { WORK_NOTES_VERSION } from "./brain/inner.mjs";
import { isChannelThreadConversation } from "./channels/types.mjs";
import { historyGaveUp, readWithRetry, transientStorageError } from "./history-retry.mjs";
import { rebuildEnabled, buildRebuildPackage } from "./context-rebuild.mjs";
import { inWorkspace, storedWorkspace } from "../web/workspace-key.mjs";

// 会話の索引（本文を除いたメタ情報）は SQLite の conversations（1 会話 1 行。core/db.mjs）、本文は
// conversations/<id>.json（会話ごとに 1 ファイル。zstd で圧縮した JSON。形は core/conversation-file.mjs だけが知る）。索引は変えた会話の行だけを書く。本文はまだ変更のたびに 1 会話分を丸ごと書く
// （会話の長さに比例する。tests/unit/data-writes.mjs の許可リストに既知の例外として載せている）
// 本文は使う会話の分だけメモリに載せる（core/conversation-bodies.mjs）。records の行は、本文（messages・presents・nativeTail）を持たないことがある
const convDir = path.join(store.dataDir, "conversations");
let records;
let loading;
let table = null;
let handle = null;
let writes = Promise.resolve();
const indexSaved = new Map();   // 索引に最後に書けた JSON（id -> 文字列）。変わった会話だけを書くための比べ元
// 消した会話（deleteConversation）が持っていたネイティブの id。backend -> Set<nativeId>。一覧から隠す
const deletedNatives = new Map();
let deletedTable = null;
const isDeletedNative = (backend, nativeId) => Boolean(deletedNatives.get(backend)?.has(nativeId));
const indexOf = ({ messages, presents, nativeTail, _dirty, ...meta }) => JSON.stringify(meta);
const indexListeners = new Set();

// The persisted index has the conversation metadata without loading its transcript.
export async function subscribeConversationIndex(listener) {
  await all();
  for (const [id, json] of indexSaved) listener(id, JSON.parse(json));
  indexListeners.add(listener);
}

function conversationIndexSaved(id, json) {
  for (const listener of indexListeners) listener(id, json ? JSON.parse(json) : null);
}

/** 引き継ぎの文（HISTORY）が指す、履歴の写しのファイル（会話ごとに 1 つ。次の引き継ぎで書き直す） */
const handoffPath = id => path.join(store.dataDir, `handoff-${crypto.createHash("sha256").update(id).digest("hex")}.json`);

const HANDOFF_FILE = /^handoff-([0-9a-f]{64})\.json$/;
const handoffHash = id => crypto.createHash("sha256").update(id).digest("hex");

/** 引き継ぎの写しの名前（データ置き場の直下）。画面の「渡した全文を開く」が、その会話の分だけを開けるように使う（core/server.mjs） */
export const handoffFileName = id => path.basename(handoffPath(id));

/** 写しも会話もこの期間動いていなければ、写しを消す */
const HANDOFF_IDLE_MS = 30 * 24 * 60 * 60 * 1000;

/** 提示の記録。会話の記録に写した分が先頭、続けて sidecar の JSONL の分 */
const presentsOf = async (id, r) => [...structuredClone(r?.presents ?? []), ...await readPresents(id, { strict: true })];

/** 引き継ぎの写しの中身（推論を除いた発言と、提示）。contextStart より前は入れない。end は発言をどこまで入れるか */
async function handoffContent(id, r, end) {
  const presents = (await presentsOf(id, r)).filter((p) => !r.contextSince || p.at >= r.contextSince);
  const messages = r.messages.slice(r.contextStart ?? 0, end).map(({ thinking, ...m }) => m);
  return { messages, presents };
}

/** 記録から作り直せる写しを持つ会話か。送った引き継ぎの文（injected）が写しを指していて、渡した発言は base より前にある */
const rebuildableHandoff = r => Boolean(r?.injected && (r.base ?? 0) > (r.contextStart ?? 0));

/**
 * 消した引き継ぎの写しを、記録から同じ場所へ作り直す。写しがある・作る元が無いときは何もしない。
 * 写しを指すネイティブの会話が動く前（送信）、発言が減る前（巻き戻し）、画面で開く前に呼ぶ。失敗しても投げない
 */
export async function ensureHandoffFile(id) {
  try {
    if (!rebuildableHandoff(await conversationMeta(id))) return;
    // 先に留める。掃除（expireHandoffFiles）は、留まっている会話の写しを消さない
    await bodies.holding(id, async () => {
      const file = handoffPath(id);
      try { await fs.access(file); return; } catch (e) { if (e.code !== "ENOENT") throw e; }
      const r = await conversation(id);
      const content = await handoffContent(id, r, r.base);
      if (content.messages.length) await writeAtomic(file, JSON.stringify(content));
    });
  } catch (error) {
    // i18n-ignore: サーバーのログ
    console.error("  conversations: 引き継ぎの写しを作り直せなかった:", String(error?.message ?? error).slice(0, 200));
  }
}

/** need の要素が、同じ中身・同じ順で have にすべてあるか */
function containsInOrder(have, need) {
  const rows = have.map((item) => JSON.stringify(item));
  let from = 0;
  return need.every((item) => {
    const at = rows.indexOf(JSON.stringify(item), from);
    from = at + 1;
    return at >= 0;
  });
}

/**
 * 30 日動きの無い会話の引き継ぎの写しを消す（要るときに ensureHandoffFile が作り直す）。
 * 消すのは、写しの発言と提示が、記録から作り直した物に全部あると確かめた分だけ。本文が無い・壊れている・発言が残っていない写しは残す
 */
async function expireHandoffFiles(signal) {
  const entries = await all();
  const before = Date.now() - HANDOFF_IDLE_MS;
  let removed = 0, bytes = 0;
  for (const [id, meta] of Object.entries(entries)) {
    if (signal.aborted) break;
    if (!rebuildableHandoff(meta)) continue;
    const file = handoffPath(id);
    const inUse = () => !records[id] || bodies.inUse(id) || Boolean(records[id]._dirty);
    try {
      const copy = await fs.stat(file);
      if (copy.mtimeMs > before || inUse()) continue;
      // 会話が動いた時刻は画面の一覧と同じ lastModified。本文のファイルの更新日時は圧縮の置き換えでも変わるので、無いときだけ使う
      const moved = (await store.get(id)).lastModified ?? (await fs.stat(sessionFilePath(id))).mtimeMs;
      if (!(new Date(moved).getTime() <= before)) continue;
      const stored = JSON.parse(await fs.readFile(file, "utf8"));
      const body = await readBody(id);
      const rebuilt = await handoffContent(id, { ...meta, ...body }, meta.base);
      if (!Array.isArray(stored.messages) || !containsInOrder(rebuilt.messages, stored.messages)
        || !containsInOrder(rebuilt.presents, stored.presents ?? [])) continue;
      // ここから消すまで await を挟まない。送信は、この前に本文を留めているか、後で「無い」と見て作り直す
      if (inUse() || fsSync.statSync(file).mtimeMs !== copy.mtimeMs) continue;
      fsSync.unlinkSync(file);
      removed++;
      bytes += copy.size;
    } catch (error) {
      // i18n-ignore: サーバーのログ
      if (error.code !== "ENOENT") console.error(`  conversations: ${path.basename(file)} を残す:`, String(error?.message ?? error).slice(0, 200));
    }
  }
  // i18n-ignore: サーバーのログ
  if (removed) console.log(`  conversations: 30 日動きの無い会話の引き継ぎの写しを ${removed} 件消した（${Math.round(bytes / 1e6)} MB）`);
}

/**
 * 引き継ぎの写し（推論を除いた全文）のうち、どの会話にも対応しないものだけを片付ける（取りこぼしの掃除）。
 * 会話が残っているものは、その会話を引き継いだネイティブの会話のプロンプトが指しているので、ここでは残す（古い分は expireHandoffFiles）。
 */
async function cleanupHandoffFiles(entries) {
  let names;
  try { names = await fs.readdir(store.dataDir); } catch { return; }
  const owners = new Set(Object.keys(entries).map(handoffHash));
  await Promise.all(names.map(async name => {
    const match = HANDOFF_FILE.exec(name);
    if (!match || owners.has(match[1])) return;
    await fs.rm(path.join(store.dataDir, name), { force: true }).catch(() => {});
  }));
}

export function sessionFilePath(id, dir = convDir) {
  const safe = String(id).replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(dir, `${safe}.json`);
}

function sanitizeToolResult(result) {
  if (!result || typeof result.text !== "string") return;
  if (result.text.length > 10000 && result.text.includes('"imageGeneration"')) {
    try {
      const parsed = JSON.parse(result.text);
      if (parsed.type === "imageGeneration" && parsed.savedPath && typeof parsed.result === "string" && parsed.result.length > 1000) {
        parsed.result = `[image saved to ${parsed.savedPath}]`;
        result.text = JSON.stringify(parsed);
      }
    } catch {}
  }
}

async function readBody(id) {
  try {
    const raw = await readConversationText(sessionFilePath(id));
    const data = JSON.parse(raw);
    return {
      chars: raw.length,
      messages: Array.isArray(data.messages) ? data.messages : [],
      ...(Array.isArray(data.presents) ? { presents: data.presents } : {}),
      ...(data.nativeTail && typeof data.nativeTail === "object" ? { nativeTail: data.nativeTail } : {}),
    };
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return { chars: 0, messages: [] };
  }
}

const bodies = createConversationBodies({
  current: id => (records && Object.hasOwn(records, id) ? records[id] : undefined),
  read: readBody,
  flush: () => save(),
});

/** 試験用: 本文を残す上限を変える・本文が載っている会話の id を見る */
export const setConversationBodyLimit = chars => bodies.setLimit(chars);
export const loadedConversationIds = () => bodies.loadedIds();

async function all() {
  loading ??= (async () => {
    handle = openData(store.dataDir);
    table = conversationTable(handle.db);
    records = {};
    for (const [id, json] of table.loadRows()) { records[id] = JSON.parse(json); indexSaved.set(id, json); }
    deletedTable = deletedNativeTable(handle.db);
    for (const [backend, nativeId] of deletedTable.loadAll()) noteDeleted(backend, nativeId);
    // 既存データのマイグレーション（旧 conversations.json に messages がある場合、個別ファイルへ切り離す）
    let needsMigration = false;
    for (const r of Object.values(records)) {
      if (Array.isArray(r?.messages)) { needsMigration = true; break; }
    }
    if (needsMigration) {
      await fs.mkdir(convDir, { recursive: true });
      const upserts = [];
      for (const [id, r] of Object.entries(records)) {
        const { messages = [], presents, ...meta } = r;
        for (const m of messages) {
          for (const c of m.toolCalls ?? []) if (c.result) sanitizeToolResult(c.result);
        }
        const payload = { messages, ...(presents ? { presents } : {}) };
        await writeConversationText(sessionFilePath(id), JSON.stringify(payload));
        upserts.push([id, JSON.stringify(meta)]);
        records[id] = meta;
      }
      table.save(upserts);
      for (const [id, json] of upserts) indexSaved.set(id, json);
    }
    await cleanupHandoffFiles(records);
    return records;
  })();
  return loading;
}

async function save(additions = {}) {
  const next = writes.then(async () => {
    const entries = await all();
    Object.assign(entries, additions);
    await fs.mkdir(convDir, { recursive: true });
    const targetIds = new Set(Object.keys(additions));
    const upserts = [];
    const releases = [];
    try {
      for (const [id, r] of Object.entries(entries)) {
        if (!r._dirty && !targetIds.has(id)) continue;
        // 索引に書けるまで本文を外さない（失敗したら同じ本文を次の保存でもう一度書く）
        releases.push(bodies.pin(id));
        // 印は書く前に外す。書いている間に足された分にはまた印が付き、次の保存が書く
        r._dirty = false;
        // 本文を載せていない行は、本文を変えていない。空で上書きせず、ファイルをそのまま残して索引だけ書く
        if (Array.isArray(r.messages)) {
          const body = JSON.stringify({
            messages: r.messages,
            ...(r.presents ? { presents: r.presents } : {}),
            // 末尾から読むための控え（wrapBackend の noteTail）。本文と一緒に読み書きする
            ...(r.nativeTail ? { nativeTail: r.nativeTail } : {}),
          });
          try { await writeConversationText(sessionFilePath(id), body); }
          catch (e) { r._dirty = true; throw e; }
          bodies.written(id, r, body.length);
        }
        const json = indexOf(r);
        if (indexSaved.get(id) !== json) upserts.push([id, json]);
      }
      const removals = [...indexSaved.keys()].filter(id => !Object.hasOwn(entries, id));
      if (upserts.length || removals.length) {
        table.save(upserts, removals);
        for (const [id, json] of upserts) indexSaved.set(id, json);
        for (const id of removals) indexSaved.delete(id);
        for (const [id, json] of upserts) conversationIndexSaved(id, json);
        for (const id of removals) conversationIndexSaved(id, null);
      }
      bodies.saved();
    } catch (e) {
      // 索引に書けなかった会話は、次の保存で本文と索引をもう一度書く
      for (const [id, json] of upserts) if (entries[id] && indexSaved.get(id) !== json) entries[id]._dirty = true;
      throw e;
    } finally {
      for (const release of releases) release();
    }
  });
  writes = next.catch(() => {});
  return next;
}

let compression = null;

/** 起動してから、平文の会話のファイルを圧縮し始めるまで。起動直後の読み込み（検索の索引・可視化の片付け）と重ねない */
const COMPRESSION_DELAY_MS = 60_000;

/**
 * 起動の後の、裏の片付け。サーバーが起動で 1 回だけ呼ぶ。古い引き継ぎの写しを消し（expireHandoffFiles）、続けて
 * 前の版が平文で書いた会話のファイルを、少しずつ圧縮した形に置き換える（core/conversation-file.mjs）。
 * 使っている会話は飛ばす（保存すれば圧縮した形になる）
 */
export function startConversationCompression({ delayMs = COMPRESSION_DELAY_MS, ...options } = {}) {
  if (compression) return compression.done;
  const stop = new AbortController();
  const run = async () => {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, delayMs);
      timer.unref();
      stop.signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    if (stop.signal.aborted) return null;
    // i18n-ignore: サーバーのログ
    await expireHandoffFiles(stop.signal).catch(error => console.error("  conversations: 引き継ぎの写しの片付けをやめた:", String(error?.message ?? error).slice(0, 200)));
    const owners = new Map(Object.keys(await all()).map(id => [path.basename(sessionFilePath(id)), id]));
    const result = await compressPlainFiles({
      dir: convDir, signal: stop.signal, ...options,
      busy: name => owners.has(name) && (bodies.inUse(owners.get(name)) || Boolean(records[owners.get(name)]?._dirty)),
      // 保存と同じ列に並べる。待っている間に消された会話のファイルを作り直さない
      replace: (name, commit) => {
        const next = writes.then(() => (owners.has(name) && !Object.hasOwn(records, owners.get(name)) ? false : commit()));
        writes = next.catch(() => {});
        return next;
      },
      // i18n-ignore: サーバーのログ
      log: (name, error) => console.error(`  conversations: ${name} を圧縮できなかった（元のファイルはそのまま）:`, String(error?.message ?? error).slice(0, 200)),
    });
    // i18n-ignore: サーバーのログ
    if (result.converted) console.log(`  conversations: ${result.converted} 件のファイルを圧縮した（${Math.round(result.before / 1e6)} MB → ${Math.round(result.after / 1e6)} MB）`);
    return result;
  };
  // i18n-ignore: サーバーのログ
  const done = run().catch(error => { console.error("  conversations: ファイルの圧縮をやめた:", String(error?.message ?? error).slice(0, 200)); return null; });
  compression = { stop, done };
  return done;
}

/** サーバーを終える前に呼ぶ。裏の圧縮を止め（途中の 1 件は待たない。元のファイルが残る）、始まっている保存だけを書き終える */
export async function settleConversationWrites() {
  compression?.stop.abort();
  await writes;
}

/** DB の接続を離す（データ置き場を消す前。テストの後片付け用）。書き込み中の保存を待ってから離す。以後に呼べば開き直す */
export async function closeConversations() {
  bodies.stop();
  compression?.stop.abort();
  await compression?.done;
  compression = null;
  await writes;
  handle?.release();
  handle = null; table = null; loading = undefined; records = undefined;
  bodies.clear();
  indexSaved.clear();
  deletedTable = null; deletedNatives.clear();
}

/** ファイルを開く前に、検索が読む保存分と実行区間を決める。 */
export async function searchHistoryReference(id) {
  const records = await all();
  if (!Object.hasOwn(records, id)) return null;
  const record = records[id];
  const { nativeId, base, forkIds, injected, original } = record;
  return { file: sessionFilePath(id), nativeId, base, forkIds, injected, original };
}

/** 本文を読まない会話の行（nativeId・segments・info などのメタだけを見る所が使う）。messages・presents・nativeTail は載っていないことがあるので見ない */
export async function conversationMeta(id) {
  const entries = await all();
  return Object.hasOwn(entries, id) ? entries[id] : null;
}

/**
 * 本文を載せた会話の行。本文は後で外れる（core/conversation-bodies.mjs）ので、await をまたいで本文を使う処理は、先に bodies.holding で留める。
 * retain: false の読み（検索の索引づくり）は、この読みで載せた本文を残さない
 */
export async function conversation(id, { retain = true } = {}) {
  const r = await conversationMeta(id);
  if (r) await bodies.load(id, r, { retain });
  return r;
}

/**
 * 次のターンで、これまでの履歴を引き継ぎの文（HISTORY）として渡し直すか。バックエンドの切り替え直後と、
 * ホスト側で履歴を写した分岐の最初のターンがそう（下の runTurn）。相手に届くのは写しの JSON で、長ければ一部だけになり、
 * 元のツールの返りがそのまま手元に残るとは限らない（core/server.mjs が渡し済みの控えを捨てるのに使う）
 */
export async function pendingHandoff(id) {
  const r = id ? await conversation(id) : null;
  return Boolean(r && !r.nativeId && r.messages.length);
}

export async function conversationBackend(id) {
  const entries = await all();
  return entries[id]?.backend;
}

/**
 * ネイティブの会話 id → Pleiad の会話 id の対応（今の nativeId と、切り替え・巻き戻しの前の segments の両方）。
 * ネイティブの id を直接指定されたときに、その会話の印（bot など）を host 側で引くために使う（Issue #180）
 */
function indexOwners(entries) {
  const index = new Map();
  for (const [id, r] of Object.entries(entries)) {
    if (r.nativeId) index.set(r.nativeId, id);
    for (const segment of r.segments ?? []) if (segment?.nativeId) index.set(segment.nativeId, id);
  }
  return index;
}

export async function nativeOwnerIndex() {
  return indexOwners(await all());
}

export async function conversationWorkspaceAccess(workspaceId) {
  return conversationScope(await all()).access(workspaceId);
}

/** ownsChats(記録（無ければ null）, 会話の id): 個人の会話を、今の人に見せるか */
export function conversationScope(entries, ownsChats) {
  const owners = indexOwners(entries);
  const recordOf = id => {
    const owner = Object.hasOwn(entries, id) ? id : owners.get(id) ?? id;
    return Object.hasOwn(entries, owner) ? entries[owner] : null;
  };
  const infoOf = id => recordOf(id)?.info;
  const workspaceOf = id => storedWorkspace(infoOf(id)?.workspaceId);
  const access = workspaceId => id => typeof id === 'string' && !!id && inWorkspace(infoOf(id), workspaceId)
    && (!ownsChats || workspaceOf(id) || ownsChats(recordOf(id), owners.get(id) ?? id));
  return { workspaceOf, access };
}

/** 会話の記録があるか（found）と、その会話のワークスペース（記録が無い・個人は null）。AI の料金を払う先を決めるときは、「記録があって workspaceId が無い」（個人）と「記録が読めない・無い」を区別する */
export async function conversationWorkspaceLookup(id) {
  const entries = await all();
  const owner = Object.hasOwn(entries, id) ? id : await hostConversationOfNative(id);
  if (!owner || !Object.hasOwn(entries, owner)) return { found: false, workspaceId: null };
  return { found: true, workspaceId: storedWorkspace(entries[owner].info?.workspaceId) };
}

export async function conversationWorkspaceId(id) {
  return (await conversationWorkspaceLookup(id)).workspaceId;
}

/** ネイティブの会話 id を持つ Pleiad の会話 id。無ければ null */
export async function hostConversationOfNative(nativeId) {
  if (!nativeId) return null;
  return (await nativeOwnerIndex()).get(nativeId) ?? null;
}

export async function conversationForCreation(requestId) {
  for (const [id, row] of Object.entries(await all())) {
    if (row.info?.creation?.requestId === requestId) return { id, backend: row.backend, creation: row.info.creation };
  }
  return null;
}

let personalHold;
export function setConversationHold(current) {
  personalHold = current;
}

export async function createConversation(backend, info, messages = []) {
  const hold = info?.workspaceId ? undefined : personalHold?.();
  const id = crypto.randomUUID();
  (await all())[id] = { ...(hold && { hold }), backend: backend.id, nativeId: null, base: messages.length, messages, segments: [], info, _dirty: true };
  try { await save(); } catch (e) { delete records[id]; throw e; }
  return id;
}

export async function deleteUnsentConversation(id) {
  const r = await conversation(id);
  if (!r) return; // A previous attempt may have saved this file before the sidecar failed.
  if (r.nativeId || r.messages.length) throw new Error(t("conversations.deleteSent"));
  delete records[id];
  try {
    await save();
    await fs.rm(sessionFilePath(id), { force: true }).catch(() => {});
  } catch (e) {
    records[id] = r;
    throw e;
  }
}

function noteDeleted(backend, nativeId) {
  if (!deletedNatives.has(backend)) deletedNatives.set(backend, new Set());
  deletedNatives.get(backend).add(nativeId);
}

/** 会話が持つネイティブの会話（今のものと、エージェントの切り替え・巻き戻しの前の区間）。[[nativeId, backendId]] */
function nativesOf(r) {
  const natives = new Map(r.segments.map(s => [s.nativeId, s.backend]));
  if (r.nativeId) natives.set(r.nativeId, r.backend);
  natives.delete(null); natives.delete(undefined);
  return natives;
}

/**
 * 会話を Pleiad の記録から消す（sessions.delete。送った会話も）。消したら true、記録が無ければ false。
 * ネイティブの会話（Claude の transcript・Codex の rollout・Antigravity の控え）は消さない（claude --resume・使用量の調査から見えるように）。
 * 残したネイティブの会話が一覧にネイティブだけの行として戻らないよう、持っていたネイティブの id を DB（deleted_natives）に覚えて隠す。
 * Pleiad の記録を持たない会話（ネイティブだけの行。id がネイティブの id）は、nativeBackend（その行のエージェント）で隠す。
 * sidecar（store）と、会話に付いたほかの記録は呼び出し側が消す（core/server.mjs の deleteSessionOf）
 */
export async function deleteConversation(id, nativeBackend = null) {
  const entries = await all();
  const r = entries[id];
  const natives = r ? nativesOf(r) : new Map(nativeBackend ? [[id, nativeBackend]] : []);
  // DB を先に。書けなければ投げて、メモリも会話の記録も変えない
  const rows = [...natives].map(([nativeId, backend]) => [backend, nativeId]);
  if (rows.length) {
    deletedTable.add(rows, id);
    for (const [backend, nativeId] of rows) noteDeleted(backend, nativeId);
    for (const listener of indexListeners) listener(id, undefined, rows.map(([, nativeId]) => nativeId));
  }
  if (!r) return false;
  delete records[id];
  try {
    await save();
    await fs.rm(sessionFilePath(id), { force: true }).catch(() => {});
    await fs.rm(handoffPath(id), { force: true }).catch(() => {});
  } catch (e) {
    records[id] = r;
    throw e;
  }
  return true;
}

/**
 * ネイティブ側に transcript が無くて、会話そのものを読み書き・削除できなかった失敗か。
 * Claude の SDK（@anthropic-ai/claude-agent-sdk 0.3.288）は `~/.claude/projects` 配下の `<id>.jsonl` が無いか 0 バイトのとき、
 * renameSession・tagSession・deleteSession が `Session <id> not found in any project directory`（dir 指定時は `... not found in project directory for <dir>`）を投げる（2026-10-06）。
 * 失敗の種類を示す印が文面しか無いので、ここだけ文面に頼る。ネイティブに書く物が無いだけなので、Pleiad 側の記録（題・状態・会話）は通してよい
 */
function nativeSessionMissing(e) {
  return /not found in (?:any )?project directory/.test(String(e?.message ?? e));
}
async function tolerateMissing(call) {
  try { await call(); } catch (e) { if (!nativeSessionMissing(e)) throw e; }
}

/**
 * 人に見せない隠れた会話（夜の整理・心拍）を、ネイティブの会話ごと消す。消したら true。
 * ネイティブの会話を消せないバックエンド（deleteSession を持たない）なら何もせず false。host の記録だけを消すと、
 * 隠していたネイティブの会話が一覧に出てくる（wrapBackend の listSessions は、host の記録が持つネイティブの id だけを隠す）。
 * backendOf(id) はバックエンドの id から、deleteSession を持つバックエンドを返す。sidecar（store）は呼び出し側が消す
 */
export async function deleteHiddenConversation(id, backendOf) {
  const r = await conversationMeta(id);
  if (!r) return false;
  const natives = nativesOf(r);
  for (const backendId of natives.values()) if (typeof backendOf(backendId)?.deleteSession !== "function") return false;
  // transcript の無いネイティブの会話は、消す物が無いので消せたとみなす（nativeSessionMissing）
  for (const [nativeId, backendId] of natives) await tolerateMissing(() => backendOf(backendId).deleteSession(nativeId));
  delete records[id];
  try {
    await save();
    await fs.rm(sessionFilePath(id), { force: true }).catch(() => {});
  } catch (e) {
    records[id] = r;
    throw e;
  }
  return true;
}

// A native fork keeps the copied messages' visible IDs so that lineage and attachments still resolve.
function executionMessageIds(record, backend) {
  const fork = record.forkIds;
  const inherited = fork && fork.nativeId === record.nativeId
    ? new Map(Object.entries(fork.messages).map(([raw, visible]) => [visible, raw])) : null;
  return uuid => nativeUuid(uuid, backend, record.nativeId) ?? inherited?.get(uuid) ?? null;
}

// 中身が同じか（JSON にしたときに同じになるか。値が undefined の鍵は無いものとみなし、鍵の順は見ない）。
// 会話を開くたびの読み直しで、変わっていない記録を保存の対象にしない（mergeMessages）
function sameJson(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJson(a[i], b[i])) return false;
    return true;
  }
  let keys = 0;
  for (const key in a) {
    if (a[key] === undefined) continue;
    keys++;
    if (!sameJson(a[key], b[key])) return false;
  }
  for (const key in b) if (b[key] !== undefined) keys--;
  return keys === 0;
}

// 記録の行の写し（配列と素のオブジェクトは作り直し、文字列は共有する。文字列は変えられないので共有しても記録は変わらない）。
// structuredClone はツールの結果の本文まで写すので、6.7 MB の記録で開くたびに 10 ms かかっていた。
// 記録は JSON の形だが、それ以外のもの（Date など）が混じっていたら structuredClone で写す
function copyRows(value) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(copyRows);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return structuredClone(value);
  const out = {};
  for (const key of Object.keys(value)) {
    // ツールの入力などに "__proto__" という鍵があっても、代入で原型を差し替えず自分の鍵として写す
    if (key === "__proto__") Object.defineProperty(out, key, { value: copyRows(value[key]), enumerable: true, writable: true, configurable: true });
    else out[key] = copyRows(value[key]);
  }
  return out;
}

/**
 * 記録に残る、今のネイティブの読みがもう返さない近似の行のうち、読みの行に中身が全部含まれるものの uuid（読み出しで落とす。記録は書き換えない）。
 * 圧縮の前の返答を読めるようにする前（#612 より前）の取り込みは、保存した区間のツール呼び出しを 1 つの assistant 行に連ねて記録していた。
 * 今の読みは区間を元の順の行に戻すので、その行が重複として並ぶ。ツール呼び出しの id が全部、今の読みの別の行にあり、本文・思考が
 * 無いか今の読みの返答に含まれるものだけを、同じものとみなす（ネイティブが捨てて今は読めない行は、id が読みに無いので残る）。
 * recent は全体の読み（末尾だけの読みでは使わない）。rawOf は記録の uuid → ネイティブの uuid（ネイティブの行でなければ null）
 */
export function coveredRowIds(rows, recent, rawOf) {
  const fresh = new Set(recent.map(m => m.uuid).filter(Boolean));
  const texts = [], thoughts = [];
  for (const m of recent) {
    if (m.role === "assistant" && m.text) texts.push(m.text);
    if (m.role === "assistant" && m.thinking) thoughts.push(m.thinking);
  }
  // 今の読みの行として rows に残っている行（生の uuid が今の読みにある行）が持つツール呼び出しの id。
  // 今の読みに同じ id があっても、その行が記録の行に当たって（Devin など ACP は、ライブの uuid の記録の行へ中身を更新する）
  // rows に今の読みの行として残っていないなら、この行がそのツール呼び出しの唯一の行。落とすと画面からツール呼び出しが消える
  const calls = new Set();
  for (const m of rows) {
    if (m.role !== "assistant" || !m.uuid || !m.toolCalls?.length || !fresh.has(rawOf(m.uuid))) continue;
    for (const call of m.toolCalls) if (call?.id) calls.add(call.id);
  }
  const dropped = new Set();
  for (const m of rows) {
    if (m.role !== "assistant" || m.kind || !m.uuid || !m.toolCalls?.length) continue;
    const raw = rawOf(m.uuid);
    if (!raw || fresh.has(raw)) continue;
    if (!m.toolCalls.every(call => call?.id && calls.has(call.id))) continue;
    if (m.text && !texts.some(text => text.includes(m.text))) continue;
    if (m.thinking && !thoughts.some(text => text.includes(m.thinking))) continue;
    dropped.add(m.uuid);
  }
  return dropped;
}

// 同じ発言の候補（前から順の通し番号）のうち、まだ使っていない最初の番号。無ければ -1。used は増えるだけなので、各候補の先頭は戻らない
function firstUnused(used, ...lists) {
  let best = -1;
  for (const list of lists) {
    if (!list) continue;
    while (list.next < list.rows.length && used.has(list.rows[list.next])) list.next++;
    const index = list.rows[list.next];
    if (index !== undefined && (best < 0 || index < best)) best = index;
  }
  return best;
}
function addRow(map, key, index) {
  const list = map.get(key);
  if (list) list.rows.push(index); else map.set(key, { rows: [index], next: 0 });
}

// Preserve messages the native engine has compacted away; refresh matching messages in place.
// 記録が変わったときだけ保存の印（_dirty）を付ける。開くたびの読み直しで、同じ履歴を書き直さない
export function mergeMessages(record, recent, backend, stats = null) {
  const segment = record.messages.slice(record.base);
  const fork = record.forkIds;
  const inherited = fork && fork.nativeId === record.nativeId ? fork.messages : null;
  const rows = recent.map((raw) => {
    const m = { ...raw, backend };
    if (Array.isArray(m.toolCalls)) {
      for (const call of m.toolCalls) {
        if (call?.result) sanitizeToolResult(call.result);
      }
    }
    // ACP のライブの行は、位置の uuid の代わりにターンの乱数の入った uuid で記録する（位置は圧縮でずれる。alignPositional）
    if (typeof m.liveUuid === "string") m.uuid = m.liveUuid;
    delete m.liveUuid;
    // Native engines may reuse item IDs in a new execution segment.
    if (m.uuid && record.nativeId) {
      m.uuid = inherited && Object.hasOwn(inherited, m.uuid) ? inherited[m.uuid] : `${backend}:${record.nativeId}:${m.uuid}`;
    }
    // 送った全文（指示を前に足したもの）はハッシュだけを残す。再生の全文を原文に戻すのに使う（alignPositional）
    if (m.role === "user" && typeof m.sent === "string") m.promptHash = promptHash(m.sent);
    delete m.sent;
    // 再生の user 行は送った全文そのもの。書き換える前の全文のハッシュで原文に戻す（alignPositional）。引き継ぎの文は、全文が一致するときだけ戻す
    // （ハッシュの無い記録の行は原文で入っている。末尾だけの書き換えは、全文のまま入った記録の行と合わなくなるのでかけない）
    if (m.role === "user" && m.positional) {
      m.promptHash = promptHash(m.text);
      if (typeof record.injected === "string" && record.injected && m.text === record.injected) m.text = record.original;
    } else if (m.role === "user") m.text = restoreHandoff(record, m.text);
    return { m, raw };
  });
  if (rows.some(({ m }) => m.positional)) {
    const aligned = alignPositional(segment, rows.map(({ m }) => m), stats);
    if (aligned.length === segment.length && aligned.every((m, i) => sameJson(m, segment[i]))) return;
    record.messages = [...record.messages.slice(0, record.base), ...aligned];
    record._dirty = true;
    return;
  }
  // 同じ発言は、uuid が有れば uuid（読み直した行の元の uuid でも）、無ければ uuid の無い記録の行から役割と本文で探す。
  // 前から順に、まだ使っていない最初の行に当てる。足した行・当てた行は以後の候補にしない
  const byUuid = new Map(), byText = new Map();
  segment.forEach((old, index) => {
    addRow(byUuid, old.uuid, index);
    if (old.uuid) return;
    let texts = byText.get(old.role);
    if (!texts) byText.set(old.role, texts = new Map());
    addRow(texts, old.text, index);
  });
  const used = new Set();
  let changed = false;
  // 当たらなかった行は、後ろに当たった行があれば、前の行（当たった行・差した行）の直後に差す（記録に無かった古い行を元の位置へ戻す。
  // 圧縮の前の返答を後から取り込む場合）。後ろに当たった行が無ければ今までどおり末尾へ足す。同じ位置への差し込みは読んだ順
  for (const row of rows) {
    const { m, raw } = row;
    const at = m.uuid ? firstUnused(used, byUuid.get(m.uuid), raw.uuid !== m.uuid ? byUuid.get(raw.uuid) : null)
      : firstUnused(used, byText.get(m.role)?.get(m.text));
    if (at < 0) continue;
    used.add(at);
    row.at = at;
  }
  const lastMatched = rows.findLastIndex(row => row.at !== undefined);
  const firstMatched = rows.findIndex(row => row.at !== undefined);
  const inserts = new Map();
  let after = -1;
  for (const [i, { m, at }] of rows.entries()) {
    if (at === undefined) {
      if (i > lastMatched) { segment.push(m); changed = true; continue; }
      // 先頭より前の行（まだ前に当たった行が無い）は、最初に当たった行の手前
      const key = after >= 0 ? after : rows[firstMatched].at - 1;
      if (!inserts.has(key)) inserts.set(key, []);
      inserts.get(key).push(m);
      changed = true;
      continue;
    }
    after = at;
    m.uuid = segment[at].uuid;
    if (!sameJson(m, segment[at])) { segment[at] = m; changed = true; }
  }
  if (!changed) return;
  const placed = inserts.size ? segment.flatMap((old, i) => [...(i === 0 && inserts.has(-1) ? inserts.get(-1) : []), old, ...(inserts.get(i) ?? [])]) : segment;
  record.messages = [...record.messages.slice(0, record.base), ...placed];
  record._dirty = true;
}

// 引き継ぎの文を人が書いた原文に戻す。先頭のメモや `!` の結果が前に付いた行（ACP の行。人が書いた分を "\n\n" でつなぐ）も、末尾の引き継ぎの文だけを戻す
function restoreHandoff(record, text) {
  const injected = record.injected;
  if (typeof injected !== "string" || !injected || typeof text !== "string") return text;
  if (text === injected) return record.original;
  return text.endsWith(`\n\n${injected}`) ? `${text.slice(0, -injected.length)}${record.original}` : text;
}

// ホスト記録の無いネイティブの会話の発言から、記録に重ねるときだけ使う印（ACP の mapper。送った全文・再生の印・ライブの uuid）を外す
export const nativeView = (messages) => messages.map(({ sent, positional, liveUuid, ...m }) => m);
const nativeEvent = ({ liveUuid, ...event }) => event;
// 改行コードの違い（CRLF / LF）だけは同じ本文として扱う。空白は詰めない（コードの字下げなど、空白だけが違う別の本文を取り違えない）
const lf = (text) => String(text ?? "").replace(/\r\n/g, "\n");
/**
 * 本文が、順に並んだ断片でちょうど埋め尽くせるか（断片の境は無しか空行 1 つだけ）。
 * 再生が途中送信の前後で分けた発言を、ライブの行が 1 行に連結したとき（Devin は折り込んだ途中送信を
 * user_message_chunk で流さない）、境はツールを挟んだ所が空行、挟まない所が連結になる
 * 前の断片まで一致した末尾の位置をすべて引き継ぐ。改行を読み飛ばせるのは断片の間だけ。
 * 空の断片でも位置 0 は有効。候補が尽きたら後ろに何を足しても一致しない。
 */
function extendMatch(target, piece, previous, stats) {
  const end = new Set();
  const tryAt = pos => {
    if (stats) stats.comparisons++;
    if (target.startsWith(piece, pos)) end.add(pos + piece.length);
  };
  if (!previous) tryAt(0);
  else for (const pos of previous) {
    tryAt(pos);
    if (target[pos] === "\n") {
      tryAt(pos + 1);
      if (target[pos + 1] === "\n") tryAt(pos + 2);
    }
  }
  return end;
}
const promptHash = (text) => crypto.createHash("sha256").update(lf(text)).digest("hex");
// 照合の鍵。同じ本文でもツールの呼び出し（id）が違えば別の行
const rowKey = (m) => JSON.stringify([m.role, lf(m.text), (m.toolCalls ?? []).map((call) => String(call?.id ?? ""))]);
// 再生の行と記録の行の最長共通部分列を表で解く上限（セル数）。超えたら末尾から貪欲に当てる
const ALIGN_MAX_CELLS = 4_000_000;
const ALIGN_LOOKBACK = 64;

/**
 * ACP の再生の行（positional。core/backends/devin-normalize.mjs）を記録に当てる（#97）。
 * 再生の行の uuid は配列の位置から作るので、圧縮で位置がずれると別の発言を指す。uuid では当てず、順序と中身で当てる。
 * - ライブの行（このプロセスが送ったターン。uuid にターンの乱数が入る）は uuid で当てる
 * - 再生の行は、記録の末尾の窓と順序を保って 1 対 1 に当てる。どれを取っても同じ数なら末尾側を取る（圧縮は古い側を落とすので、再生に残るのは新しい側）。
 *   role と本文で全体を重複排除しない（正当な「OK」「続けて」の繰り返しを消さない）
 * - 当たるのは鍵（role・本文・ツールの id）が同じ行だけ。当たった行は記録の uuid を保って中身を更新する。
 *   当たらない再生の行は直前に当たった行の後に、当たらないライブの行は末尾に足す。当たらなかった記録の行は消さない（圧縮で落ちた発言を残す）
 * - 例外: 記録の行が、連続する同じ役の再生の行（2 行以上）の連結と本文・思考・ツールがまったく同じときは外す。
 *   Devin は折り込んだ途中送信をライブの user_message_chunk で流さないので、途中送信の前後でネイティブが分けた
 *   発言がライブでは 1 行に連結され、再生の行と二重に並ぶ。その行は再生の並びを正とする（中身が全部再生側に残るので失わない）。
 *   Grok・Devin が返答を「文・道具・文」に分けるようになる前の記録（1 行にまとまっている）も、この例外で 3 行に置き換わる。
 *   外す行の uuid は、置き換わった最初の行が引き継ぐ。道具も考えた内容も無い行は、本文の断片が 2 つ以上のときだけ連結とみなす（「文・道具・文」の返答の末尾の文が、同じ本文の別ターンの行を外さないため）。
 *   1 行との一致は「OK」「続けて」のような正当な繰り返しと区別が付かないので、2 行以上の連結に限る
 * - 例外 2: 当たらなかった記録の末尾の窓の user 行と、当たらなかった再生の user 行が同じ発言のときは、記録の行を外して再生の行に uuid を引き継ぐ
 *   （折り込んだ途中送信の位置がライブと再生で違う。順序を保つ当て方では取りこぼす）
 */
function alignPositional(segment, rows, stats = null) {
  // 再生の user 行は送った全文。記録の同じハッシュの行の本文（人が書いた分）に戻す。全文が一致したときだけ
  const originals = new Map();
  for (const old of segment) if (old.role === "user" && old.promptHash) originals.set(old.promptHash, old.text);
  for (const m of rows) {
    if (m.positional && m.role === "user" && originals.has(m.promptHash)) m.text = originals.get(m.promptHash);
  }
  const match = rows.map(() => -1), taken = new Set();
  rows.forEach((m, i) => {
    if (m.positional || !m.uuid) return;
    const at = segment.findIndex((old, j) => !taken.has(j) && old.uuid === m.uuid);
    if (at >= 0) { match[i] = at; taken.add(at); }
  });
  const replay = rows.flatMap((m, i) => (m.positional ? [i] : []));
  const window = [];
  for (let j = Math.max(0, segment.length - (replay.length * 2 + 64)); j < segment.length; j++) if (!taken.has(j)) window.push(j);
  const ids = new Map(), id = (m) => { const key = rowKey(m); if (!ids.has(key)) ids.set(key, ids.size); return ids.get(key); };
  const a = replay.map((i) => id(rows[i])), b = window.map((j) => id(segment[j]));
  const pair = (i, j) => { match[replay[i]] = window[j]; };
  // 末尾の共通部分は、そのまま最長共通部分列の一部になる（ふつうの再生は記録の末尾と一致するので、ここで済む）
  let n = a.length, w = b.length;
  while (n > 0 && w > 0 && a[n - 1] === b[w - 1]) pair(--n, --w);
  if (n * w <= ALIGN_MAX_CELLS) {
    const width = w + 1, dp = new Uint32Array((n + 1) * width);
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= w; j++) {
        dp[i * width + j] = a[i - 1] === b[j - 1] ? dp[(i - 1) * width + j - 1] + 1 : Math.max(dp[(i - 1) * width + j], dp[i * width + j - 1]);
      }
    }
    for (let i = n, j = w; i > 0 && j > 0;) {
      if (a[i - 1] === b[j - 1]) pair(--i, --j);
      else if (dp[(i - 1) * width + j] >= dp[i * width + j - 1]) i--;
      else j--;
    }
  } else {
    // 長すぎる残りは、末尾から順に近くの同じ鍵の行へ当てる（当てそこねた行は足されるだけで、記録の行は失わない）
    for (let i = n - 1, j = w; i >= 0 && j > 0; i--) {
      for (let k = j - 1; k >= Math.max(0, j - ALIGN_LOOKBACK); k--) {
        if (a[i] === b[k]) { pair(i, k); j = k; break; }
      }
    }
  }
  const merged = segment.slice(), after = new Map(), uuids = new Set(segment.map((m) => m.uuid).filter(Boolean));
  const first = match.find((j) => j >= 0);
  let cursor = first === undefined ? segment.length - 1 : first - 1;
  const replayed = new Set();
  rows.forEach((m, i) => {
    const positional = m.positional;
    delete m.positional;
    if (positional) replayed.add(m);
    const at = match[i];
    if (at >= 0) {
      m.uuid = segment[at].uuid;
      if (m.at == null && segment[at].at != null) m.at = segment[at].at;
      if (m.role === "user" && !m.promptHash && segment[at].promptHash) m.promptHash = segment[at].promptHash;
      merged[at] = m;
      cursor = at;
      return;
    }
    if (!positional) cursor = segment.length - 1;
    if (m.uuid && uuids.has(m.uuid)) {
      let k = 1;
      while (uuids.has(`${m.uuid}#${k}`)) k++;
      m.uuid = `${m.uuid}#${k}`;
    }
    if (m.uuid) uuids.add(m.uuid);
    if (!after.has(cursor)) after.set(cursor, []);
    after.get(cursor).push(m);
  });
  const out = [...(after.get(-1) ?? [])];
  merged.forEach((m, j) => out.push(m, ...(after.get(j) ?? [])));
  // 連結されたライブの行を外す（上の docstring の例外）。当たらなかった記録の行だけを調べる
  const hit = new Set(match.filter(j => j >= 0)), drop = new Set();
  const matchedRows = new Set(rows.filter((_, i) => match[i] >= 0));
  const partsByRole = new Map();
  merged.forEach((m, j) => {
    if (hit.has(j)) return;
    if (!partsByRole.has(m.role)) {
      const parts = out.filter(p => replayed.has(p) && p.role === m.role).map(row => ({
        row,
        text: lf(row.text),
        thinking: lf(row.thinking ?? ''),
        tools: (row.toolCalls ?? []).map(c => String(c?.id ?? '')),
      }));
      partsByRole.set(m.role, { parts, available: new Set(parts.flatMap(p => p.tools)) });
    }
    const { parts, available } = partsByRole.get(m.role);
    if (parts.length < 2) return;
    // 圧縮で再生から消えたツールを含む行は、どの区間でも置き換えられない。
    const tools = (m.toolCalls ?? []).map(c => String(c?.id ?? ''));
    if (tools.some(id => !available.has(id))) return;
    const text = lf(m.text), thinking = lf(m.thinking);
    for (let a = 0; a + 1 < parts.length; a++) {
      const covered = new Set();
      let textEnd, thinkingEnd, nonEmptyText = 0;
      for (let b = a; b < parts.length; b++) {
        const part = parts[b];
        textEnd = extendMatch(text, part.text, textEnd, stats);
        if (!textEnd.size) break;
        thinkingEnd = extendMatch(thinking, part.thinking, thinkingEnd, stats);
        if (!thinkingEnd.size) break;
        if (part.text !== "") nonEmptyText++;
        for (const id of part.tools) covered.add(id);
        // 道具も考えた内容も持たず、本文の断片が 1 つしか無いなら、同じ本文の別ターンの返答と区別が付かない（道具だけの行は断片に数えない）
        const solid = tools.length > 0 || thinking !== "" || nonEmptyText >= 2;
        if (b === a || !solid || !textEnd.has(text.length) || !thinkingEnd.has(thinking.length)
          || !tools.every(id => covered.has(id))) continue;
        const first = parts[a].row;
        if (first.at == null && m.at != null) first.at = m.at;
        // 外す行の id（分岐・しおりなどが指している）は、分けた 1 件目が引き継ぐ。当たった行は記録の id をすでに持っている
        if (!matchedRows.has(first) && m.uuid) first.uuid = m.uuid;
        drop.add(m);
        return;
      }
    }
  });
  // 位置が入れ替わった発言: Devin の折り込んだ途中送信は、ライブでは回の末尾、再生では折り込みの位置に立つ。
  // 順序を保った当て方（最長共通部分列）ではどちらも当たらず二重に並ぶので、記録の末尾の窓にある同じ発言（user）の行は外し、再生の行が uuid を引き継ぐ
  const recent = new Set(window), claimed = new Set();
  merged.forEach((m, j) => {
    if (hit.has(j) || drop.has(m) || m.role !== "user" || !recent.has(j)) return;
    const key = rowKey(m);
    const twin = out.find(p => replayed.has(p) && p.role === "user" && !matchedRows.has(p) && !claimed.has(p) && rowKey(p) === key);
    if (!twin) return;
    claimed.add(twin);
    if (m.uuid) twin.uuid = m.uuid;
    if (twin.at == null && m.at != null) twin.at = m.at;
    if (!twin.promptHash && m.promptHash) twin.promptHash = m.promptHash;
    drop.add(m);
  });
  return drop.size ? out.filter(m => !drop.has(m)) : out;
}

export function switchBackend(id, source, target, options) {
  return bodies.holding(id, () => switchHeld(id, source, target, options));
}

async function switchHeld(id, source, target, { restart = false } = {}) {
  const existing = await conversation(id);
  if (!restart && (existing?.backend ?? source.id) === target.id) return;
  const nativeInfo = await source.getSession(id);
  if (!nativeInfo) throw new Error(t("conversations.switchUnreadable"));
  const meta = await store.get(id);
  const info = { ...nativeInfo, cwd: meta.cwd ?? nativeInfo.cwd,
    title: source.capabilities?.title ? nativeInfo.title ?? meta.title : meta.title ?? nativeInfo.title,
    tag: source.capabilities?.tag ? nativeInfo.tag : meta.status };
  const messages = await source.getMessages(id, { fullResults: true });
  for (const m of messages) m.backend ??= source.id;
  if (!messages.length && !existing) throw new Error(t("conversations.switchEmpty"));
  const entry = structuredClone(existing ?? { segments: [{ backend: source.id, nativeId: id }], messages, info });
  entry.messages = messages;
  entry.backend = target.id;
  entry.nativeId = null;
  delete entry.nativeTail;
  entry.base = messages.length;
  // 試験的な機能「会話の区切りで、記録から組み立て直す」が入っていれば、次の送信の引き継ぎを記録から組み立てる印
  if (rebuildEnabled(await store.getPrefs())) entry.rebuild = { kind: 'switch', beforeTokens: meta.contextWindow?.usedTokens ?? null };
  else delete entry.rebuild;
  entry._dirty = true;
  (await all())[id] = entry;
  // 索引に書けずに戻すときは、本文のファイルが新しい中身になりうるので、戻した行を書き直す対象にする
  try { await save(); } catch (e) { if (existing) records[id] = Object.assign(existing, { _dirty: true }); else delete records[id]; throw e; }
  await store.setMeta(id, { backend: target.id, title: info.title, cwd: info.cwd });
  await store.setModel(id, "");
  await store.setSessionData(id, "effort", "");
  await store.setMode(id, Object.keys(target.modes())[0] ?? "default");
}

// ACP のライブの発言の id（liveUuid）は、記録の行（mergeMessages）と同じ形に直して渡す。通知の飛び先や画面の行の照合が記録の行に当たるように
function hostEvent({ liveUuid, ...event }, id, nativeId, backend) {
  if (event.type === 'text.end' && typeof liveUuid !== 'string') liveUuid = event.uuid;
  return { ...event,
    ...(typeof liveUuid === 'string' && nativeId ? { uuid: `${backend}:${nativeId}:${liveUuid}` } : {}),
    ...(['userMessage.delivered', 'userMessage.dropped'].includes(event.type) && typeof event.nativeId === 'string' && nativeId
      ? { nativeId: `${backend}:${nativeId}:${event.nativeId}` } : {}),
    ...(event.sessionId === undefined || event.sessionId === nativeId ? { sessionId: id } : {}),
    ...(event.type === 'session' ? { first: false } : {}),
  };
}

// 会話の記録 -> 最後の巻き戻しの保存が終わる約束。記録を切ってから保留の印を置き終えるまでは、ネイティブの行がまだ切れて見えないので、
// 重なった読みがそれを取り込むと、捨てた発言が記録に戻る
const rewinds = new WeakMap();

/** 記録の行を画面に出す形にする（システム側の行を分けて置き換え、ツールの結果を切る）。止まっているホストの読み取りも使う。渡した行は書き換える */
export function presentedRows(rows, { fullResults = false, locale } = {}) {
  const messages = classifySystemMessages(rows);
  if (!fullResults) for (const m of messages) for (const call of m.toolCalls ?? []) {
    if (call.result) call.result = cutToolResult(call.name, call.result, t("conversations.truncated", locale ? { lng: locale } : undefined));
  }
  return messages;
}

export function wrapBackend(native) {
  const wrapped = { ...native, capabilities: { ...native.capabilities, fork: true, forkMessage: true } };
  wrapped.listNativeSessions = async (limit) => {
    await all();
    return native.listSessions({ limit, strict: true });
  };
  wrapped.isDeletedNative = id => isDeletedNative(native.id, id);
  wrapped.getPresents = async id => presentsOf(id, await conversation(id));
  wrapped.listSessions = async (args) => {
    const entries = Object.entries(await all());
    const hidden = new Set(entries.flatMap(([id, r]) => [id, ...r.segments.filter(s => s.backend === native.id).map(s => s.nativeId)]));
    // 消した会話のネイティブの会話（残してある）も出さない
    const rows = (await native.listSessions(args)).filter(s => !hidden.has(s.sessionId) && !isDeletedNative(native.id, s.sessionId));
    for (const [id, r] of entries) if (r.backend === native.id) rows.push(await wrapped.getSession(id));
    return rows;
  };
  wrapped.getSession = async (id) => {
    const entries = await all();
    const r = entries[id];
    if (!r) return isDeletedNative(native.id, id) ? null : native.getSession(id);
    if (r.backend !== native.id) return null;
    const meta = await store.get(id);
    return { ...r.info, ...meta, sessionId: id, tag: Object.hasOwn(meta, "status") ? meta.status : r.info.tag,
      ...(meta.externalMarks?.origin ? { origin: meta.externalMarks.origin } : {}) };
  };
  // 外で作った会話の印と、Pleiad で続けた位置。ネイティブの transcript にだけあると、transcript が消えたときに印まで消えるので、
  // 見つかったときは小さな印だけ sidecar に残す（本文は写さない）。ネイティブの id は会話の id に訳してから問い合わせる
  const externalNativeId = (r, id) => r?.nativeId ?? r?.rebuild?.from
    ?? [...(r?.segments ?? [])].reverse().find(segment => segment?.backend === native.id)?.nativeId ?? id;
  const rememberExternalMark = async (id, key, value) => {
    if (!value) return;
    const meta = await store.get(id).catch(() => null);
    if (!meta) return;
    const marks = meta.externalMarks ?? {};
    if (sameJson(marks[key], value)) return;
    await store.setSessionData(id, 'externalMarks', { ...marks, [key]: value }).catch(() => {});
  };
  if (native.originOf) wrapped.originOf = async (id) => {
    const r = await conversationMeta(id);
    const nativeId = externalNativeId(r, id);
    const direct = await native.originOf(nativeId).catch(() => null);
    if (r && direct) await rememberExternalMark(id, 'origin', direct);
    return direct ?? (r ? (await store.get(id).catch(() => null))?.externalMarks?.origin ?? null : null);
  };
  if (native.handoffOf) wrapped.handoffOf = async (id) => {
    const r = await conversationMeta(id);
    const nativeId = externalNativeId(r, id);
    const scope = (mark) => mark?.beforeMessageId && r ? { beforeMessageId: `${native.id}:${nativeId}:${mark.beforeMessageId}` } : mark;
    const direct = await native.handoffOf(nativeId).catch(() => null);
    if (r && direct?.beforeMessageId) await rememberExternalMark(id, 'handoff', { nativeId, beforeMessageId: direct.beforeMessageId });
    if (direct) return scope(direct);
    const kept = r ? (await store.get(id).catch(() => null))?.externalMarks?.handoff : null;
    return kept?.nativeId ? scope(kept) : null;
  };
  // 保留の巻き戻し（core/rewind.mjs。Claude は次のターンまで JSONL が動かない）。今のネイティブの会話のものだけ
  const pendingMark = async (id, nativeId) => {
    const mark = nativeId ? (await store.get(id)).rewind : null;
    return mark && mark.backend === native.id && mark.nativeId === nativeId ? mark : null;
  };
  // 保留の巻き戻しのうち、捨てる発言がまだ鎖に残っている（次のターンで resumeSessionAt を渡すべき）もの。鎖から消えていれば印を捨てる
  const liveRewindMark = async (id, nativeId) => {
    const mark = await pendingMark(id, nativeId);
    if (!mark) return null;
    const messages = await native.getMessages(nativeId, { fullResults: true }).catch(() => []);
    if (markIsLive(messages, mark)) return mark;
    await store.setSessionData(id, "rewind", null, { durable: true }).catch(() => {});
    return null;
  };
  // ---- 末尾だけを読む（native.readTail。Codex）
  // 会話を開くたび・ターンの終わりに、記録に写してある分をネイティブから読み直さない。記録の最後の返答を起点に、その後ろだけを読んで重ねる
  // （mergeMessages は、前の行が変わらなければ、後ろだけを重ねても全体を重ねたのと同じ結果になる）。
  // 起点は前の読みで覚えた返答（nativeTail.last。item id とターンの id）。読んだ起点が記録の行と id・ターン・本文・時刻で合い、
  // 後ろの行に記録の起点までの行と同じ id が無い（id を使い回す版でない）ときだけ使う。合わなければ全体を読み直す。
  // 圧縮の境目は全体を読んだときの一覧を記録の本文に持ち（nativeTail.compactions。ネイティブの id のまま）、末尾の読みで見つかった分を足す
  const tailAnchor = (r) => {
    const rawOf = executionMessageIds(r, native.id);
    const segment = r.messages.slice(r.base ?? 0);
    let anchor = null;
    for (let i = 0; i < segment.length; i++) {
      const m = segment[i];
      // 終わっていない行（走っている `!`・結果の無いツール）は読み直して終わった形に直す。その後ろの返答は起点にしない
      if (m.running || m.toolCalls?.some(c => !c?.result)) break;
      // 返答の行だけ（ツールだけの行・ターンの終わりの思考の行・システム側の行は、ネイティブの返答の id を持たない）
      if (m.role !== "assistant" || m.kind || (m.toolCalls?.length && !m.textAfterTools)) continue;
      const raw = rawOf(m.uuid);
      if (raw && !raw.endsWith("-thinking")) anchor = { index: i, raw };
    }
    return { anchor, segment, rawOf };
  };
  const tailFits = ({ anchor, segment, rawOf }, last, read) => {
    const row = segment[anchor.index];
    if (read.from.id !== last.id || read.from.turn !== last.turn || read.from.text !== row.text || read.from.at !== row.at) return false;
    const seen = new Set();
    for (const m of segment.slice(0, anchor.index + 1)) {
      if (m.uuid) seen.add(rawOf(m.uuid) ?? m.uuid);
      for (const call of m.toolCalls ?? []) if (call?.id) seen.add(call.id);
    }
    return !read.messages.some(m => seen.has(m.uuid) || m.toolCalls?.some(call => call?.id && seen.has(call.id)));
  };
  // ネイティブの行を読む。返り値 { messages, from }。from が null なら全体を読んだ。tail: false は全体を読む（保留の巻き戻しの印があるとき）
  const readNativeRows = async (r, { tail = true, timing } = {}) => {
    if (!native.readTail) return { messages: await native.getMessages(r.nativeId, { fullResults: true, timing }), from: null };
    const last = tail && r.nativeTail?.nativeId === r.nativeId ? r.nativeTail.last : null;
    const plan = last ? tailAnchor(r) : null;
    const usable = Boolean(plan?.anchor && plan.anchor.raw === last.id);
    const read = await native.readTail(r.nativeId, { anchors: usable ? [last.id] : [], fullResults: true, timing });
    if (!read.from || (usable && tailFits(plan, last, read))) return read;
    return native.readTail(r.nativeId, { anchors: [], fullResults: true, timing });
  };
  // 読んだ後（重ねた後）に、次の読みの起点と圧縮の境目を覚える。変わったときだけ保存の印を付ける
  const noteTail = (r, read) => {
    if (!native.readTail || !read?.replies || !r.nativeId) return;
    const kept = r.nativeTail?.nativeId === r.nativeId ? r.nativeTail : null;
    let compactions = read.compactions ?? [];
    if (read.from && kept) {
      const byId = new Map(kept.compactions.map(c => [c.id, c]));
      for (const c of compactions) byId.set(c.id, c);
      compactions = [...byId.values()];
    }
    const { anchor } = tailAnchor(r);
    const turn = anchor ? read.replies.findLast(([itemId]) => itemId === anchor.raw)?.[1] : null;
    const next = { nativeId: r.nativeId, compactions, last: anchor && turn ? { id: anchor.raw, turn } : null };
    if (sameJson(next, r.nativeTail)) return;
    r.nativeTail = next;
    r._dirty = true;
  };
  wrapped.getMessages = (id, options) => bodies.holding(id, () => readMessages(id, options));
  const readMessages = async (id, options) => {
    const reading = performance.now();
    const r = await conversation(id, { retain: options?.retain !== false });
    options?.timing?.('conversation.read', performance.now() - reading);
    if (!r) {
      const direct = performance.now();
      const rows = await native.getMessages(id, options);
      options?.timing?.('read.full', performance.now() - direct);
      return applyRewindMark(nativeView(rows), await pendingMark(id, id));
    }
    // 読み方（core/load-timing.mjs の read.<tail|full|saved>）。ネイティブを読まない会話は saved
    if (!r.nativeId) options?.timing?.('read.saved', 0);
    let whole = null;   // 全体を読んだときの行（記録の近似の重複を落とす元）
    if (r.nativeId) {
      let rewound, mark, read;
      const nativeStart = performance.now();
      // 読んでいる間に巻き戻しが入ったら、読んだ行は切る前の物なので読み直す
      do {
        rewound = rewinds.get(r);
        await rewound;
        mark = await pendingMark(id, r.nativeId);
        read = await readNativeRows(r, { tail: !mark, timing: options?.timing });
      } while (rewinds.get(r) !== rewound);
      options?.timing?.(read.from ? 'read.tail' : 'read.full', performance.now() - nativeStart);
      const recent = applyRewindMark(read.messages, mark);
      if (!read.from && recent.length) whole = recent;
      if (recent.length) {
        const start = performance.now();
        mergeMessages(r, recent, native.id);
        options?.timing?.('conversation.merge', performance.now() - start);
      }
      noteTail(r, read);
    }
    // 保存分には、見分けを足す前に保存したシステム側の行（圧縮の要約・コマンドの行・中断など）が生のまま残っている。
    // 読むたびに文面で見分ける（core/system-messages.mjs。kind の付いた発言は触らない）
    const preparing = performance.now();
    let shown = r.messages;
    // 全体を読んだときだけ。落とすのは、ツール呼び出しの id・本文が今の読みの別の行に全部ある近似の行だけ（coveredRowIds が構造で絞る）なので、
    // エージェントの種類では分けない。#612 より前の連ねた行を持たない記録では何も落とさない
    if (whole) {
      const dropped = coveredRowIds(shown, whole, executionMessageIds(r, native.id));
      if (dropped.size) shown = shown.filter(m => !dropped.has(m.uuid));
    }
    const copied = copyRows(shown);
    options?.timing?.('conversation.copy', performance.now() - preparing);
    const messages = presentedRows(copied, options);
    options?.timing?.('conversation.prepare', performance.now() - preparing);
    return messages;
  };
  // 入力欄の `!` をエージェントが走らせるバックエンド（Codex）。会話の id をネイティブの id に訳す。
  // ネイティブの会話がまだ無い（最初の発言の前・切り替えた直後）ときは走らせられない（shellReady が false）
  if (native.shell) {
    wrapped.shellReady = async id => { const r = await conversationMeta(id); return r ? r.backend === native.id && Boolean(r.nativeId) : true; };
    wrapped.shell = async args => {
      const r = args.sessionId && await conversationMeta(args.sessionId);
      if (!r) return native.shell(args);
      if (r.backend !== native.id) throw new Error(t('conversations.backendMismatch'));
      if (!r.nativeId) throw new Error(t('shell.notStarted'));
      return native.shell({ ...args, sessionId: r.nativeId });
    };
  }
  if (native.getCompactions) wrapped.getCompactions = async id => {
    const r = await conversation(id);
    if (!r) return native.getCompactions(id);
    if (r.backend !== native.id) throw new Error(t('conversations.backendMismatch'));
    if (!r.nativeId) return [];
    const messageIds = new Set(r.messages.slice(r.base).map(m => m.uuid));
    // 末尾から読むバックエンドは、直前の読み（getMessages）が覚えた一覧を使う（全体を読み直さない）
    const kept = native.readTail && r.nativeTail?.nativeId === r.nativeId ? structuredClone(r.nativeTail.compactions) : null;
    return (kept ?? await native.getCompactions(r.nativeId)).map(entry => {
      const boundary = { ...entry };
      for (const key of ['beforeMessageId', 'afterMessageId']) {
        if (!boundary[key]) continue;
        const scoped = `${native.id}:${r.nativeId}:${boundary[key]}`;
        boundary[key] = messageIds.has(scoped) || !messageIds.has(boundary[key]) ? scoped : boundary[key];
      }
      return boundary;
    });
  };
  if (native.compact) wrapped.compact = async args => {
    const id = args.sessionId;
    const r = id && await conversationMeta(id);
    if (!r) return native.compact(args);
    if (r.backend !== native.id) throw new Error(t('conversations.backendMismatch'));
    if (!r.nativeId) throw new Error(t('compaction.notStarted'));
    return native.compact({ ...args, sessionId: r.nativeId, hostSessionId: id, hostBackend: wrapped,
      askPermission: req => args.askPermission({ ...req, sessionId: id }),
      emit: event => args.emit(hostEvent(event, id, r.nativeId, native.id)),
    });
  };
  for (const [method, field] of [["setTitle", "title"], ["setTag", "status"]]) {
    if (native[method]) wrapped[method] = async (id, value) => {
      const entries = await all();
      const r = entries[id];
      if (!r) return tolerateMissing(() => native[method](id, value));
      await store.setMeta(id, { [field]: value });
      // Pleiad 側の記録（上の setMeta）は書けている。transcript の無いネイティブの会話には書く物が無いので、その失敗は見せない（nativeSessionMissing）
      if (r.nativeId) await tolerateMissing(() => native[method](r.nativeId, value));
    };
  }
  for (const method of ["listSubagents", "getSubagentMessages", "getSubagentSummary", "getSubagentOrigin", "getSubagentState"]) {
    if (native[method]) wrapped[method] = async (id, ...args) => {
      const entries = await all();
      const r = entries[id];
      if (r && !r.nativeId) return method === "listSubagents" || method === "getSubagentMessages" ? [] : null;
      return native[method](r?.nativeId ?? id, ...args);
    };
  }
  // 切り口（at 番目の発言）までに出た提示。画面と同じ置き方（発言の後に出た添付も含む）で選ぶ
  function presentsThrough(messages, presents, at) {
    if (at >= messages.length - 1) return presents;
    for (const p of presents) {
      if (p.by === "ai" && (!p.at || !messages[at].at)) {
        throw new Error(t("conversations.presentNoTime"));
      }
    }
    // Use the same attachment placement as the UI, including attachments emitted after their user message.
    const items = buildItems(messages, presents);
    const end = items.findIndex(item => item.kind === "msg" && item.mi === at);
    return items.filter((item, i) => item.kind === "present" &&
      (i < end || item.anchorMi === at)).map(item => item.p);
  }
  // 閉じた Chrome の窓の静止画は会話ごとの置き場にあり、元の会話を消すと一緒に消える。分岐した会話は自分の置き場へ複製して指す
  const copyShots = (presents, from, to) => Promise.all(presents.map(async p => p?.kind === "chromeClosed" && p.path
    ? { ...p, path: await copyWindowShot({ dataDir: store.dataDir, from, to, file: p.path }) }
    : p));

  wrapped.fork = (id, options) => bodies.holding(id, () => forkHeld(id, options));
  const forkHeld = async (id, options = {}) => {
    const r = await conversation(id);
    const before = options.beforeMessageId;
    if (before !== undefined && (typeof before !== 'string' || !before || options.upToMessageId !== undefined)) {
      throw new Error(t('conversations.forkPointAmbiguous'));
    }
    // Claude supports exact message boundaries; Codex only supports whole turns.
    // 会話全体だけを複製できるネイティブ API（forkWhole。Grok）は、切り口の無い全体の分岐にだけ使う
    // （指定を落として全履歴を子へ漏らさない。切り口つきは下の Pleiad の写しで分ける）
    const whole = native.forkWhole === true && options.upToMessageId === undefined;
    if ((before === undefined || native.forkBefore) && !options.snapshot && !r && native.fork && (native.capabilities?.forkMessage === true || whole)) {
      // SDK の分岐は transcript だけを写す（UUID は付け直し）。提示は会話ごとの記録（core/history.mjs）にあるので、切り口までの分を選んでおき、子へ写す
      let carried = await readPresents(id, { strict: true });
      let sourceMessages = null;
      let parent;
      if (carried.length || before !== undefined) {
        const full = await wrapped.getMessages(id);
        const boundary = before ?? options.upToMessageId;
        const index = boundary === undefined ? full.length - 1 : full.findIndex(m => m.uuid === boundary);
        if (boundary !== undefined && index < 0) throw new Error(t("conversations.forkMessageNotFound"));
        const at = before === undefined ? index : index - 1;
        carried = at < 0 ? [] : presentsThrough(full, carried, at);
        sourceMessages = full.slice(0, at + 1);
        if (before !== undefined) parent = { sessionId: id, atMessage: full[at]?.uuid ?? null, beforeMessage: before };
      }
      const result = await native.fork(id, options);
      await store.inheritSettings(id, result.sessionId);
      if (carried.length) {
        // 人の添付は発言の UUID に結び付いている。写した発言は同じ並びなので、並びで新しい UUID へ移す（並びが合わなければ添付の印の行で結び直す）
        const childMessages = await wrapped.getMessages(result.sessionId).catch(() => []);
        const renamed = childMessages.length === sourceMessages.length
          ? new Map(sourceMessages.map((m, i) => [m.uuid, childMessages[i].uuid])) : new Map();
        const rows = (await copyShots(carried, id, result.sessionId)).map(p => {
          if (!p.messageId) return p;
          const { messageId, ...rest } = p;
          return renamed.has(messageId) ? { ...rest, messageId: renamed.get(messageId) } : rest;
        });
        await seedPresents(result.sessionId, rows);
      }
      return parent ? { ...result, parent } : result;
    }
    const source = await wrapped.getSession(id);
    if (!source) throw new Error(t("conversations.forkSourceUnreadable"));
    const meta = await store.get(id);
    const child = crypto.randomUUID();
    const allMessages = structuredClone(await wrapped.getMessages(id, { fullResults: true }));
    if (!allMessages.length) throw new Error(t("conversations.forkEmpty"));
    let messages = allMessages;
    let presents = await wrapped.getPresents(id);
    let beforeAt = before === undefined ? -1 : messages.findIndex(m => m.uuid === before);
    if (before !== undefined && beforeAt < 0) throw new Error(options.snapshot
      ? t('conversations.messageNotSaved')
      : t('conversations.forkMessageNotFound'));
    // bot の会話は 1 つの発言を記憶・文脈・包みの行に分けて持つ（core/system-messages.mjs の groupUuid）。
    // 発言の手前で切るときは、そのまとまりの先頭で切る（分けた兄弟の行を、切り口の前に残さない）
    const group = beforeAt > 0 ? messages[beforeAt].groupUuid : null;
    if (group) beforeAt = Math.max(0, messages.findIndex(m => m.groupUuid === group));
    const cutId = before === undefined ? options.upToMessageId : messages[beforeAt - 1]?.uuid;
    const boundary = cutId ?? messages.at(-1)?.uuid;
    // A live turn may already have published attachments while its messages are
    // not persisted yet. They do not belong to a fork of the pre-turn history.
    if (options.snapshot?.messageIds?.includes(boundary)) presents = structuredClone(options.snapshot.presents);
    if (beforeAt === 0) {
      messages = [];
      presents = [];
    } else if (before !== undefined || cutId) {
      const at = before !== undefined ? beforeAt - 1 : messages.findIndex(m => m.uuid === cutId);
      if (at < 0) throw new Error(options.snapshot
        ? t("conversations.messageNotSavedFork")
        : t("conversations.forkMessageNotFound"));
      presents = presentsThrough(messages, presents, at);
      messages = messages.slice(0, at + 1);
    }
    if (options.snapshot) {
      // A pending tool is not a completed historical result.
      if (messages.some(m => m.toolCalls?.some(call => !call.result))) {
        throw new Error(t("conversations.toolRunning"));
      }
    }
    presents = await copyShots(presents, id, child);
    const now = Date.now();
    const parent = { sessionId: id, atMessage: cutId ?? null,
      ...(before !== undefined ? { beforeMessage: before } : {}) };
    const workspaceId = await conversationWorkspaceId(id);
    const info = { ...source, sessionId: child, backend: native.id, parent,
      ...(workspaceId ? { workspaceId } : {}),
      title: options.title ?? (native.capabilities?.title ? source.title ?? meta.title : meta.title ?? source.title),
      tag: native.capabilities?.tag ? source.tag : meta.status ?? source.tag,
      cwd: meta.cwd ?? source.cwd, createdAt: now, lastModified: now };
    // One atomic record owns the ID, lineage, metadata, complete messages and attachments.
    // Publish only after persistence succeeds: a failed fork cannot appear in the list.
    let forkIds;
    try {
      await store.inheritSettings(id, child);
      if (native.forkBefore && r?.nativeId && r.base === 0 && !options.snapshot) {
        const rawOf = executionMessageIds(r, native.id);
        const boundaryId = before ?? options.upToMessageId;
        const rawBoundary = rawOf(boundaryId);
        if (boundaryId === undefined || rawBoundary) {
          const forked = await native.fork(r.nativeId, { title: options.title,
            ...(before !== undefined ? { beforeMessageId: rawBoundary } : options.upToMessageId ? { upToMessageId: rawBoundary } : {}) });
          forkIds = { nativeId: forked.sessionId, messages: Object.fromEntries(messages.flatMap(m => {
            const raw = rawOf(m.uuid);
            return raw ? [[raw, m.uuid]] : [];
          })) };
        }
      }
      await save({ [child]: { ...(r?.hold && { hold: r.hold }), backend: native.id, nativeId: forkIds?.nativeId ?? null, base: forkIds ? 0 : messages.length,
        messages: structuredClone(messages), presents: structuredClone(presents),
        segments: forkIds ? [{ backend: native.id, nativeId: forkIds.nativeId }] : [], ...(forkIds ? { forkIds } : {}), info,
        ...(r?.contextStart ? { contextStart: Math.min(classifySystemMessages(r.messages.slice(0, r.contextStart)).length, messages.length), contextSince: r.contextSince } : {}), _dirty: true } });
    } catch (error) {
      delete (await all())[child];
      if (forkIds) {
        await deleteConversation(forkIds.nativeId, native.id).catch(() => noteDeleted(native.id, forkIds.nativeId));
      }
      await fs.rm(windowShotFolder(store.dataDir, child), { recursive: true, force: true }).catch(() => {});
      await fs.rm(sessionFilePath(child), { force: true }).catch(() => {});
      await store.removeSession(child);
      throw error;
    }
    return { sessionId: child, parent, persisted: true };
  };
  /**
   * 巻き戻せるかの検証と、切り口・方式の決定（何も変えない）。wrapped.rewind がこれを通ってから書き換える。
   * server は、走っているターンを止める・委譲の子を取り消すより前に wrapped.rewindPlan で断られるかを確かめる（止めてから断られると戻せない）。
   * 断る: 起点が見つからない・同じ id の発言が複数ある（どれか決められない）・自分の発言でない・AI の提示に時刻が無く境界を決められない
   */
  async function planRewind(id, beforeMessageId) {
    if (typeof beforeMessageId !== "string" || !beforeMessageId) throw new Error(t("conversations.rewindMessageNotFound"));
    const existing = await conversation(id);
    if (existing && existing.backend !== native.id) throw new Error(t("conversations.backendMismatch"));
    const full = await wrapped.getMessages(id, { fullResults: true });
    let at = full.findIndex(m => m.uuid === beforeMessageId);
    if (at < 0) throw new Error(t("conversations.rewindMessageNotFound"));
    // ネイティブが item id を使い回すと、どの発言か決められない（最初に当たった発言で切ると、残すべき履歴まで消える）
    if (full.some((m, i) => i !== at && m.uuid === beforeMessageId)) throw new Error(t("conversations.rewindAmbiguous"));
    const target = full[at];
    // bot の会話の、包みだけのまとまり（最後の行がチャンネルの出来事）も自分の発言として扱う（スレッドの送り直し）
    if ((target.role !== "user" || target.kind) && target.kind !== "channelEvent") throw new Error(t("conversations.rewindNotUser"));
    // 1 つの発言から分けた行（中断の文・記憶・文脈・包み）は、まとまりの先頭で切る。ネイティブの切り口は元の発言の uuid
    const group = target.groupUuid ?? null;
    if (group) at = Math.max(0, full.findIndex(m => m.groupUuid === group));
    const presents = await wrapped.getPresents(id);
    const keep = keptPresentIndexes(full, presents, at - 1);
    const nativeId = existing ? existing.nativeId : id;
    const rawOf = existing ? executionMessageIds(existing, native.id) : uuid => uuid;
    const rawTarget = rawOf(group ?? target.uuid), rawBefore = at > 0 ? rawOf(full[at - 1].groupUuid ?? full[at - 1].uuid) : null;
    const how = native.capabilities?.rewind;
    // Claude の切り口は「残す最後の発言」の uuid。ツール呼びだけの発言は連続するエントリを 1 つに束ねて先頭の uuid を持つので、
    // その後ろが落ちて中途半端な枝から続く。本文のある返答が切り口のときだけ使う（ほかはホスト管理）
    const before = at > 0 ? full[at - 1] : null;
    const cutable = how !== "resumeAt" || Boolean(before?.role === "assistant" && String(before.text ?? "").trim());
    const base = existing?.base ?? 0;
    const hasBoundary = (at > base && rawBefore) || (at === base && native.rewindFirst);
    const inSegment = Boolean(nativeId && rawTarget && hasBoundary && cutable);
    return { existing, full, at, target, keep, nativeId, rawTarget, rawBefore, how, inSegment, removed: removedSummary(full, at), since: Date.parse(target.at ?? "") };
  }
  wrapped.rewindPlan = async (id, { beforeMessageId } = {}) => {
    const { removed, since, inSegment, how } = await planRewind(id, beforeMessageId);
    return { removed, since, mode: inSegment ? (how === "thread" ? "thread" : "resume") : "host" };
  };

  /**
   * 会話を、ある発言（beforeMessageId。自分の発言）の手前まで巻き戻す。会話の id は変わらない。
   * 方式はバックエンドで違う（capabilities.rewind）:
   *   resumeAt … Claude。次のターンが resume + resumeSessionAt + resumeDropsTurn で葉を付け替える。それまでの間は保留の印（sidecar の rewind）で
   *              履歴を見かけ上切る
   *   thread   … Codex。今すぐスレッドの履歴を置き換える（thread/revert。legacy のスレッドは thread/fork { beforeTurnId } で別スレッドに差し替える）
   *   無し     … Antigravity。Pleiad の履歴を切り、次のターンで引き継ぐ（ホスト管理）
   * 最初の発言・今のネイティブの区間の外の発言・ネイティブが断ったときも、ホスト管理（nativeId = null + 引き継ぎ）に落とす。
   * 書き込みは、落ちても残すほうに倒れる順（記録の写しを先に切って保存 → 提示 → 保留の印）。途中で落ちたら記録を元に戻して投げる。
   * 返り値 { mode: "resume" | "thread" | "host", renumbered, removed: { messages, userMessages, replies } }。
   * renumbered は残る発言の uuid が変わったか（Codex が別スレッドに差し替えたとき。画面は読み直す）
   */
  wrapped.rewind = (id, options) => bodies.holding(id, () => rewindHeld(id, options));
  const rewindHeld = async (id, { beforeMessageId } = {}) => {
    // 消した写しは、発言が減る前に作り直しておく
    await ensureHandoffFile(id);
    const { existing, full, at, keep, nativeId, rawTarget, rawBefore, how, inSegment, removed } = await planRewind(id, beforeMessageId);
    // 提示（記録に写した分と、sidecar の JSONL の分）。記録の分が先頭、続けて JSONL の並び（getPresents と同じ）
    const copied = existing?.presents?.length ?? 0;
    const keptCopied = (existing?.presents ?? []).filter((_, i) => keep.has(i));
    const keepFile = () => keepPresents(id, new Set([...keep].filter(i => i >= copied).map(i => i - copied)));
    let mode = null, renumbered = false, changedNativeId = null;
    if (inSegment && how === "thread") {
      try {
        const result = await native.rewind(nativeId, { beforeMessageId: rawTarget });
        mode = "thread";
        if (result?.sessionId && result.sessionId !== nativeId) { changedNativeId = result.sessionId; renumbered = true; }
      } catch (error) {
        console.error(`  rewind: ${native.id} のスレッドを巻き戻せないのでホスト管理に落とす:`, String(error?.message ?? error).slice(0, 200));
      }
    } else if (inSegment && how === "resumeAt") mode = "resume";
    if (!mode) {
      await becomeHostManaged(id, existing, full.slice(0, at), keptCopied, { firstMessage: at === 0 });
      await keepFile();
      return { mode: "host", renumbered, removed };
    }
    // ネイティブ（Codex）はもう切れている。記録は切った形をメモリに持ち、保存に失敗しても次の保存が直す（_dirty）
    const snapshot = existing && mode === "resume" ? structuredClone({ messages: existing.messages, presents: existing.presents, nativeId: existing.nativeId, base: existing.base, segments: existing.segments }) : null;
    const settled = Promise.withResolvers();
    if (existing) rewinds.set(existing, settled.promise);
    try {
      if (existing) {
        existing.messages = existing.messages.slice(0, existing.messages.findIndex(m => m.uuid === beforeMessageId));
        existing.presents = keptCopied;
        // 末尾読みの起点と圧縮の境目は、切った後ろを指しうる。次の読みは全体を読み直して覚え直す
        delete existing.nativeTail;
        if (changedNativeId) {
          // 差し替えた先のスレッドは、残す分の履歴を丸ごと持つ。今の区間の写しは捨て、読むたびに差し替え先から取り込む
          existing.messages = existing.messages.slice(0, existing.base);
          existing.nativeId = changedNativeId;
          existing.segments.push({ backend: native.id, nativeId: changedNativeId });
        }
        existing._dirty = true;
        await save();
      } else if (changedNativeId) {
        const info = await rewoundInfo(id, false);
        (await all())[id] = { backend: native.id, nativeId: changedNativeId, base: 0, messages: [], segments: [
          { backend: native.id, nativeId: id }, { backend: native.id, nativeId: changedNativeId }], info, _dirty: true };
        try { await save(); } catch (e) { delete records[id]; throw e; }
      }
      await keepFile();
      // 保留の印は最後（先に置くと、記録の写しが切れていない間は捨てた発言が表示に残って次のターンの後ろへ足される）
      if (mode === "resume") await store.setSessionData(id, "rewind", { backend: native.id, nativeId, at: rawBefore, drops: rawTarget }, { durable: true });
    } catch (error) {
      if (snapshot) {
        Object.assign(existing, snapshot, { _dirty: true });
        await save().catch(() => {});
      }
      throw error;
    } finally { settled.resolve(); }
    return { mode, renumbered, removed };
  };

  /** ネイティブだけの会話の、一覧に出す情報（switchBackend と同じ作り）。titleReset なら題を空にする */
  async function rewoundInfo(id, titleReset) {
    const nativeInfo = (await native.getSession(id)) ?? {};
    const meta = await store.get(id);
    const info = { ...nativeInfo, cwd: meta.cwd ?? nativeInfo.cwd,
      title: native.capabilities?.title ? nativeInfo.title ?? meta.title : meta.title ?? nativeInfo.title,
      tag: native.capabilities?.tag ? nativeInfo.tag : meta.status };
    if (titleReset) info.title = null;
    return info;
  }

  /**
   * ホスト管理に変える: 履歴を切って、nativeId = null にする（次のターンが引き継ぎで新しいネイティブの会話を起こす）。
   * 会話の id は変えない。ネイティブだけだった会話は、同じ id の記録を作る（switchBackend と同じ。元のネイティブの id は一覧から隠れる）。
   * 巻き戻しの拒否・失敗で落ちてきた会話（resumeDropsTurn）は、すでに切ってある履歴のまま呼ぶ。
   * 保存に失敗したら、メモリの記録は元のまま（作り替えは複製の上で行う）
   */
  function becomeHostManaged(id, existing, messages, presents, options) {
    return bodies.holding(id, () => hostManage(id, existing, messages, presents, options));
  }
  async function hostManage(id, existing, messages, presents, { firstMessage = false } = {}) {
    // 呼び出し側が本文を読んでから await を挟んで渡すことがあるので、留めた上で載せ直す
    if (existing) await bodies.load(id, existing);
    const meta = await store.get(id);
    // 最初の発言をやり直したときは、その発言から付いた題を付け直す（人が付けた題は残す）
    const humanTitle = (meta.history ?? []).some(h => h.field === "title" && h.by === "human");
    const titleReset = firstMessage && !humanTitle;
    const nativeId = existing ? existing.nativeId : id;
    const entry = existing ? structuredClone(existing) : { backend: native.id, segments: [{ backend: native.id, nativeId: id }], info: await rewoundInfo(id, titleReset) };
    if (existing?.contextStart) entry.contextStart = Math.min(classifySystemMessages(existing.messages.slice(0, existing.contextStart)).length, messages.length);
    entry.messages = structuredClone(messages);
    entry.presents = structuredClone(presents);
    entry.nativeId = null;
    delete entry.nativeTail;
    entry.base = entry.messages.length;
    if (titleReset && existing) entry.info = { ...entry.info, title: null };
    entry._dirty = true;
    (await all())[id] = entry;
    try { await save(); } catch (e) { if (existing) records[id] = Object.assign(existing, { _dirty: true }); else delete records[id]; throw e; }
    await store.setSessionData(id, "rewind", null, { durable: true });
    if (titleReset && meta.title) await store.setMeta(id, { title: null });
    // 生きているネイティブのプロセス（antigravity は 1 会話 1 プロセスを生かしておく）は使わない
    if (nativeId) await Promise.resolve(native.releaseConversation?.(nativeId)).catch(() => {});
  }
  /**
   * 放置後の送信の区切り: 今のネイティブの会話を捨て、次の送信を記録からの引き継ぎで新しいネイティブの会話として始める印。
   * 戻せるように捨てる id と base を rebuild に残す（組み立てに失敗したときは元の続きに戻す）。
   * 記録が要るのはこの印（rebuild）なので、Pleiad の記録の無いネイティブだけの会話は、先にホスト管理へ変える（becomeHostManaged。
   * 切り替えや巻き戻しの救済と同じ作り）。会話が無い・本文が無い・すでに区切りにあるときは何もしない
   */
  wrapped.markForRebuild = async (id, { kind, beforeTokens = null } = {}) => {
    const existing = await conversation(id);
    if (existing && !existing.nativeId) return false;
    let r = existing;
    const from = existing ? existing.nativeId : id;
    const previousBase = existing ? (existing.base ?? 0) : null;
    if (!r) {
      // ネイティブだけの会話は、履歴を持ったままホスト管理へ変える（一覧の見え方・発言の重なりは切り替えと同じになる）
      const messages = await wrapped.getMessages(id, { fullResults: true });
      if (!Array.isArray(messages) || !messages.length) return false;
      await becomeHostManaged(id, null, messages, await wrapped.getPresents(id));
      r = await conversation(id);
    }
    if (!r || !Array.isArray(r.messages) || !r.messages.length) return false;
    r.rebuild = { kind, from, base: previousBase ?? (r.base ?? 0), ...(Number.isFinite(beforeTokens) ? { beforeTokens } : {}) };
    if (kind === 'recover' && from) r.segments = (r.segments ?? []).filter((segment) => segment?.nativeId !== from);
    r.nativeId = null;
    r.base = r.messages.length;
    r._dirty = true;
    await save();
    return true;
  };
  // 巻き戻した次のターン。resumeDropsTurn が拒否したら（切り口が合わない。拒否の文面には依らず、バックエンドが rewindRejected を付けたもの）、
  // ホスト管理に落として一度だけやり直す。拒否は繰り返し再試行しない（SDK の注意）。拒否はプロンプトを渡す前に起きるので、やり直しても二重に送らない。
  // ネイティブの会話がもう使えない（バックエンドが nativeUnusable を付けた。agy の思考の署名が通らない会話。docs/specs/host.md）ときも同じ形で、
  // 記録を新しいネイティブの会話へ引き継いで一度だけやり直す（区切りの印 recover）。断りは何も実行する前に起き、発言はバックエンドが控えから外している。
  // やり直しは新しい会話なので同じ印は付かず、また断られたらそのまま失敗になる（送信待ちの「失敗」。同じ会話へ送り続けない）
  wrapped.runTurn = async (args) => {
    try { return await runOnce(args); }
    catch (error) {
      const recover = error?.nativeUnusable && args.sessionId
        ? await wrapped.markForRebuild(args.sessionId, { kind: 'recover' }).catch((e) => {
          // i18n-ignore: サーバーのログ
          console.error("  conversations: 使えない会話を作り直す印を付けられなかった:", String(e?.message ?? e).slice(0, 200));
          return false;
        }) : false;
      if (recover) {
        // i18n-ignore: サーバーのログ
        console.error("  conversations: ネイティブの会話が使えないので、記録を新しい会話へ引き継いでやり直す:", String(error.message).slice(0, 200));
        return runOnce(args);
      }
      if (!error?.rewindRejected || !args.sessionId) throw error;
      console.error("  rewind: 巻き戻しを拒否されたのでホスト管理に落とす:", String(error.message).slice(0, 200));
      await becomeHostManaged(args.sessionId, await conversation(args.sessionId), await wrapped.getMessages(args.sessionId, { fullResults: true }),
        await wrapped.getPresents(args.sessionId));
      return runOnce(args);
    }
  };
  // 付け直したターン（無停止の更新 2b-7）。会話の id をネイティブの id に訳して流す（委譲の子・新規の下書きから始めた会話は、会話の id とネイティブの id が違う）。
  // ネイティブの会話はターンの始まりの session の出来事で採用済み（旧サーバーが checkpoint で保存している）。履歴の取り込みは、会話を読むとき getMessages が行う
  if (native.adoptTurn) wrapped.adoptTurn = async (args) => {
    const id = args.sessionId;
    const r = id && await conversationMeta(id);
    if (!r) return native.adoptTurn(args);
    if (r.backend !== native.id) throw new Error(t("conversations.backendMismatch"));
    if (!r.nativeId) throw new Error('adopt: the conversation has no native session');
    return native.adoptTurn({ ...args, sessionId: r.nativeId, hostSessionId: id, hostBackend: wrapped,
      onPromptDelivered: value => args.onPromptDelivered?.(typeof value === 'string' && r.nativeId ? `${native.id}:${r.nativeId}:${value}` : value),
      askPermission: req => args.askPermission({ ...req, sessionId: id }),
      emit: (ev, opts) => args.emit(hostEvent(ev, id, r.nativeId, native.id), opts) });
  };
  wrapped.prepareTurn = (id) => bodies.holding(id, () => prepareHeld(id));
  const prepareHeld = async (id) => {
    const r = id && await conversation(id);
    if (r && r.backend === native.id) {
      // 引き継ぎを受けたネイティブの会話は写しを読む。消していれば、エージェントが動く前に作り直す
      await ensureHandoffFile(id);
      const meta = await store.get(id);
      const bot = meta.bot;
      if (isChannelThreadConversation(bot) && bot.workNotesVersion !== WORK_NOTES_VERSION) {
        await wrapped.getMessages(id, { fullResults: true });
        const messages = r.messages;
        if (messages.some((m) => (m.kind === 'contextNote' && m.tag === 'inner') || (m.role === 'user' && /<pleiad-inner(?:\s|>)/.test(m.text ?? '')))) {
          // Preserve the visible history, but start a new execution segment without replaying the legacy prompt.
          const previous = r.nativeId;
          r.messages = messages;
          r.contextStart = messages.length;
          r.contextSince = new Date().toISOString();
          r.base = messages.length;
          r.nativeId = null;
          delete r.injected; delete r.original;
          r._dirty = true;
          await save();
          await store.setSessionData(id, 'rewind', null, { durable: true });
          if (previous) await Promise.resolve(native.releaseConversation?.(previous)).catch(() => {});
          await store.setSessionData(id, 'bot', { ...bot, snapshotDue: true, delivered: [], ownPostsCursor: null, workNotesVersion: WORK_NOTES_VERSION }, { durable: true });
        } else {
          await store.setSessionData(id, 'bot', { ...bot, workNotesVersion: WORK_NOTES_VERSION }, { durable: true });
        }
      }
      // 存在しない nativeId を resume し続ける会話の救済。Claude Code は transcript の無い id の resume を `No conversation found with session ID` で断り、
      // Devin は夜の整理（core/backends/devin-retention.mjs）が古い会話を消す。失敗の文面には頼らず、resume の前に記録があるか確かめる
      // （確かめる口 transcriptFileMissing を持つ接続先だけ。持たなければ何もしない）。Pleiad 側の記録に本文が残る会話は、使えない会話の作り直し（recover）と
      // 同じ道で記録から組み立て直して新しい会話へ引き継ぐ。読めなかった・無いと言い切れないときは外さない
      if (r.nativeId && await nativeTranscriptMissing(r.nativeId, r.messages.length > 0)) {
        // i18n-ignore: サーバーのログ
        console.error("  conversations: transcript の無い nativeId を外して新しく始める:", r.nativeId);
        if (r.messages.length) await wrapped.markForRebuild(id, { kind: 'recover' });
        else {
          const missing = r.nativeId;
          r.segments = (r.segments ?? []).filter((segment) => segment?.nativeId !== missing);
          r.nativeId = null;
          r._dirty = true;
          await save();
        }
        const bot = (await store.get(id).catch(() => null))?.bot;
        if (bot) await store.setSessionData(id, 'bot', { ...bot, snapshotDue: true, delivered: [], todoVersions: {}, botTodoVersions: {}, otherThreadsVersions: {}, ownPostsCursor: null }, { durable: true });
      }
    }
  };
  // resume の前に、nativeId の transcript のファイルが無いと言い切れるか。読めなかった・不明なときは「ある」側に倒す（外すと履歴が消えたように見える）
  // hasMessages: Pleiad 側の記録に発言があるか（Devin は最初の発言を送るまで記録の行を作らないので、発言の無い会話は「消えた」と見なさない）
  async function nativeTranscriptMissing(nativeId, hasMessages = true) {
    if (typeof native.transcriptFileMissing !== "function") return false;
    return await native.transcriptFileMissing(nativeId, { hasMessages }).catch(() => null) === true;
  }
  // ターンの間は、この会話の本文を外さない（始まりで読んだ行に、終わりまで書き足す）
  function runOnce(args) {
    return bodies.holding(args.sessionId, () => runHeld(args));
  }
  async function runHeld(args) {
    const id = args.sessionId;
    await wrapped.prepareTurn(id);
    const r = id && await conversation(id);
    const mark = id && native.capabilities?.rewind === "resumeAt" ? await liveRewindMark(id, r ? r.nativeId : id) : null;
    // 同じ印で何度も失敗する（拒否の形が想定と違った）ときは、無限に残さずホスト管理に落とす（3 回目は渡さない）
    if (mark && (mark.tries ?? 0) >= 2) throw Object.assign(new Error("rewind kept failing"), { rewindRejected: true });
    if (mark) await store.setSessionData(id, "rewind", { ...mark, tries: (mark.tries ?? 0) + 1 }, { durable: true });
    const rewind = mark ? { at: mark.at, drops: mark.drops } : undefined;
    // ホスト記録の無い会話は、ネイティブの行の uuid（位置）のまま。記録に重ねるときだけ使う liveUuid は外して渡す
    if (!r) return native.runTurn({ ...args, ...(rewind ? { rewind } : {}),
      ...(args.emit ? { emit: (ev, ...rest) => args.emit(ev && typeof ev.liveUuid === "string" ? nativeEvent(ev) : ev, ...rest) } : {}) });
    if (r.backend !== native.id) throw new Error(t("conversations.backendMismatch"));
    let prompt = args.prompt;
    if (!r.nativeId && r.contextStart) {
      const recent = classifySystemMessages(r.messages.slice(0, r.contextStart))
        .filter((m) => m.kind === 'channelEvent' || ((m.role === 'user' || m.role === 'assistant') && !m.kind && m.text && !m.text.startsWith('API Error:')))
        .slice(-12).map((m) => ({ from: m.from ?? m.role, text: String(m.body ?? m.text).slice(0, 2000) }));
      if (recent.length) {
        const body = agentT(args.locale, 'brain.inner.recent', { context: JSON.stringify(recent) }).replace(/</g, '&lt;');
        args = { ...args, notes: [...(args.notes ?? []), `<${BOT_RECENT_TAG}>\n${body}\n</${BOT_RECENT_TAG}>`] };
      }
    }
    let checkpoint = Promise.resolve();
    let pendingDeliveryId = null;
    let pendingRebuildComplete = null;
    const reportRebuild = (info) => Promise.resolve(args.onContextRebuild?.(info)).catch(() => {});
    const promptDelivered = nativeMessageId => {
      if (typeof nativeMessageId === 'string' && !r.nativeId) { pendingDeliveryId = nativeMessageId; return; }
      args.onPromptDelivered?.(typeof nativeMessageId === 'string' && r.nativeId ? `${native.id}:${r.nativeId}:${nativeMessageId}` : nativeMessageId);
    };
    if (!r.nativeId && r.messages.length > (r.contextStart ?? 0)) {
      // Full transcript stays on disk; bounded input plus a readable reference for long conversations.
      const { messages, presents } = await handoffContent(id, r);
      const transcript = JSON.stringify({ messages, presents });
      const ref = handoffPath(id);
      // 試験的な機能「会話の区切りで、記録から組み立て直す」。切り替え・放置後の送信で立てた印（rebuild）があれば、
      // JSON の写しではなく、人の発言・索引・直近のやりとりに畳んだ引き継ぎを渡す。組み立てに失敗したら今の経路に戻す
      const rebuildMark = r.rebuild && typeof r.rebuild === 'object' ? r.rebuild : null;
      // 使えなくなった会話の作り直し（recover）は設定に関係なく記録から組み立て直す。試験的な機能の入切は、人が選んだ区切り（switch・idle）にだけ効かせる
      const kind = rebuildMark && (rebuildMark.kind === 'recover' || rebuildEnabled(await store.getPrefs())) ? (rebuildMark.kind ?? 'switch') : null;
      const rebuildId = kind ? crypto.randomUUID() : null;
      let context = null;
      if (kind) {
        try {
          await reportRebuild({ id: rebuildId, kind, phase: 'start' });
          const sessionMeta = await store.get(id).catch(() => null);
          const taskNotices = sessionMeta?.taskNotices ?? [];
          // 画面と同じ分類（classifySystemMessages）を掛けてから渡す。`!` の入出力・コマンド・要約は人の発言に混ざらない。
          // bot の会話では包み（channelEvent）を発言の代わりとして組み立てる
          const built = buildRebuildPackage({ messages: classifySystemMessages(messages), presents, taskNotices, ref, locale: args.locale, bot: Boolean(sessionMeta?.bot) });
          context = built.context;
          await fs.writeFile(ref, transcript);
          // 組み立てが済んだだけでは区切りにしない。新しい会話を採用（session イベント）したときに complete を残す
          // （ターンの開始に失敗しても印が残るので、次の送信で重複せずにやり直せる）
          pendingRebuildComplete = { id: rebuildId, kind, phase: 'complete', stats: built.stats, ref,
            beforeTokens: Number.isFinite(rebuildMark.beforeTokens) ? rebuildMark.beforeTokens : null,
            // 実測は次のターンの contextWindow で後から置き換える。それまでは試し（context-rebuild-probe.md）の 0.70 トークン/字で見積もる
            afterTokens: Math.max(1, Math.round(context.length * 0.70)), afterEstimated: true };
        } catch (e) {
          // 使えなくなった会話の作り直し（recover）は、前の会話へ戻れない。失敗の区切りは出さず、下の JSON の写しで新しい会話へ引き継ぐ
          if (kind === 'recover') {
            // i18n-ignore: サーバーのログ
            console.error("  conversations: 作り直す会話の組み立てに失敗したので、記録の写しで引き継ぐ:", String(e?.message ?? e).slice(0, 200));
          } else await reportRebuild({ id: rebuildId, kind, phase: 'failed', reason: String(e?.message ?? e) });
          if (rebuildMark.from && kind !== 'recover') {
            // 放置後の送信の区切り: 組み立てられなかったので、捨てる前の会話へ戻してそのまま続ける
            r.nativeId = rebuildMark.from;
            r.base = rebuildMark.base;
            delete r.rebuild;
            r._dirty = true;
            await save().catch(() => {});
          }
        }
      }
      if (!r.nativeId) {
        if (context === null) {
          await fs.writeFile(ref, transcript);
          context = transcript.length <= 60000 ? transcript : JSON.stringify({
            partial: true,
            instructionsPreview: messages.filter(m => m.role === "user").map(m => m.text).join("\n").slice(0, 20000),
            recent: messages.slice(-12).map(m => ({ role: m.role, text: m.text?.slice(0, 2500) })),
            note: agentT(args.locale, 'handoff.partialNote'),
          });
        }
        // Avoid implying a write request in the handoff boilerplate: an agent's intent
        // heuristic may pair "editing" with the .json reference below.
        // 引き継ぎの文はエージェントが読むので会話の言語（args.locale。core/server.mjs が渡す）で
        prompt = agentT(args.locale, 'handoff.prompt', { ref, context, prompt: String(args.prompt ?? '') });
        r.injected = prompt;
        r.original = String(args.prompt ?? "");
        // 使えなくなった会話の作り直し（recover）は、記録から組み立て直す機能を切っていても区切りを残す（新しい会話になったことを 1 行で知らせる）
        if (rebuildMark?.kind === 'recover' && !pendingRebuildComplete) pendingRebuildComplete = { id: rebuildId ?? undefined, kind: 'recover', phase: 'complete', ref };
      }
    }
    // このターンの中で初めて nativeId を採用したか（ターン前に nativeId が無かった）。採用した id の transcript が無ければ戻す（finally）
    const before = { nativeId: r.nativeId, segments: r.segments?.length ?? 0 };
    let turnFailed = false;
    let turnError = null;
    try {
      return await native.runTurn({ ...args, prompt, sessionId: r.nativeId, ...(rewind ? { rewind } : {}),
        hostSessionId: id, hostBackend: wrapped,
        onPromptDelivered: promptDelivered,
        askPermission: req => args.askPermission({ ...req, sessionId: id }),
        emit: ev => {
          if (ev.type === "session" && ev.sessionId && ev.sessionId !== r.nativeId) {
            r.nativeId = ev.sessionId;
            delete r.rebuild;   // 組み立て直しの印は、新しい会話を採用したこの区切りで使い切る
            if (pendingRebuildComplete) { const pending = pendingRebuildComplete; pendingRebuildComplete = null; reportRebuild(pending); }
            r.segments.push({ backend: native.id, nativeId: ev.sessionId });
            r._dirty = true;
            checkpoint = save();
            checkpoint.catch(() => {});
          }
          if (ev.type === 'session' && r.nativeId && pendingDeliveryId) { const pending = pendingDeliveryId; pendingDeliveryId = null; promptDelivered(pending); }
          args.emit(hostEvent(ev, id, r.nativeId, native.id));
          if (ev.type === 'session') return checkpoint;
        },
      });
    } catch (e) {
      turnFailed = true;
      turnError = e;
      throw e;
    } finally {
      await checkpoint;
      // 何も実行せずに断られたターンの発言（バックエンドが控えから外し、retracted で返す）は、ターンの途中に会話を読んだ取り込み
      // （getMessages の mergeMessages）で記録に入っていても外す。送り直しの引き継ぎと画面に二重に並ばない
      if (Array.isArray(turnError?.retracted) && turnError.retracted.length) {
        const gone = new Set(turnError.retracted.flatMap((uuid) => [uuid, ...(r.nativeId ? [`${native.id}:${r.nativeId}:${uuid}`] : [])]));
        r.messages = [...r.messages.slice(0, r.base), ...r.messages.slice(r.base).filter((m) => !gone.has(m.uuid))];
        r._dirty = true;   // この後の取り込みが投げても、外して読み直す前に保存する
      }
      // ターンの後の取り込み。一時的な SQLite のエラー（Codex の `(code: 1546) disk I/O error`）なら間を空けて読み直し、
      // それでも読めなければ取り込みはこの回は見送る（ターンを失敗にしない。次に会話を読むとき getMessages が取り込む）。
      // 2026-09-27 以降、作業と報告を終えた Codex の委譲の子が、ここで投げたエラーで「失敗」になっていた（core/history-retry.mjs）
      // 末尾から読めるバックエンド（Codex）は、記録の最後の返答から後ろだけを読む（read.from が付く。付かなければ全体を読んだ）
      const read = r.nativeId ? await readWithRetry(() => readNativeRows(r, { tail: !mark }), {
        // i18n-ignore: サーバーのログ
        onRetry: (e, n, ms) => console.error(`  conversations: ターンの後の履歴を読めなかったので ${ms}ms 後に読み直す（${n} 回目）:`, String(e?.message ?? e).slice(0, 300)),
      }).catch((e) => {
        // Codex の履歴が大きすぎる・応答が無いとき（historyGaveUp）も同じく見送る
        if (!transientStorageError(e) && !historyGaveUp(e)) throw e;
        // i18n-ignore: サーバーのログ
        console.error("  conversations: ターンの後の履歴を読み直しても読めなかったので、取り込みを次に読むときへ回す:", String(e?.message ?? e).slice(0, 300));
        return null;
      }) : null;
      // プロンプトを渡す前に中断・失敗したターンでも、CLI は session_id 付きのメッセージを先に返す（2026-10-06、@anthropic-ai/claude-agent-sdk 0.3.288。
      // 遅らせたプロンプトを渡す前に abort すると、session_id は届くのに ~/.claude/projects/<cwd>/<id>.jsonl は作られない）。
      // その id を採用したままだと、次のターンが無い transcript を resume して毎回落ちる。
      // このターンで初めて採用した id の transcript が無いときは、採用をターン前に戻して保存する。
      // 失敗・中断で終わったターンは元の結果をそのまま返す（historyUnreadable で上書きしない）。成功したのに transcript が無いのだけが historyUnreadable
      // 末尾だけを読んで新しい行が無いのは「空」ではない（起点の返答までは記録にある）
      const nativeEmpty = Boolean(read && !read.from && !read.messages.length);
      const unadopted = Boolean(nativeEmpty && r.nativeId && !before.nativeId);
      if (unadopted) {
        r.nativeId = null;
        r.segments.length = before.segments;
        // i18n-ignore: サーバーのログ
        console.error("  conversations: このターンで採用した nativeId の transcript が無いので、採用を戻した");
        // server は AbortController（turn.ac）を渡す。バックエンドと同じく .signal を見る
        if (!turnFailed && !(args.signal?.signal ?? args.signal)?.aborted) {
          r._dirty = true;
          await save();
          throw new Error(t("conversations.historyUnreadable"));
        }
      }
      // 失敗したターンの後に transcript が空なのは、失敗の結果（例: 無い id の resume を断られた）。取り込まず、元の失敗を historyUnreadable で上書きしない
      if (read && !unadopted && !(turnFailed && nativeEmpty)) {
        // 巻き戻しを拒否されたターンは、鎖がまだ古い葉のまま。切ってから取り込む（捨てた発言が戻らないように）
        const messages = applyRewindMark(read.messages, mark);
        if (!read.from && !messages.length) throw new Error(t("conversations.historyUnreadable"));
        if (messages.length) mergeMessages(r, messages, native.id);
        noteTail(r, read);
        // Preallocated conversations start with a placeholder in the sidecar.
        // Adopt the native initial title once, without renaming later turns or handoffs.
        if (r.base === 0) {
          const info = await native.getSession(r.nativeId).catch(() => null);
          const meta = await store.get(id);
          if ((!meta.title || meta.title === "新しいセッション") && !meta.history?.some(h => h.field === "title")) { // i18n-ignore: 過去の記録の既定タイトルとの照合
            // 入力欄の `!` の結果は発言の前に渡る。その行（<bash-input>・CLI が題に使う `! コマンド`）は題にせず、最初の人の発言を使う
            const nativeTitle = info?.title?.trim();
            const title = (nativeTitle && !/^(<[a-z-]+>|! )/.test(nativeTitle) ? nativeTitle : '')
              || promptTitle(classifySystemMessages(read.from ? structuredClone(r.messages.slice(r.base)) : messages).find(m => m.role === "user" && !m.kind && m.text)?.text);
            if (title) await store.setMeta(id, { title });
          }
        }
      }
      r._dirty = true;
      await save();
    }
  };
  return wrapped;
}
