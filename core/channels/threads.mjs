// スレッドの状態（ThreadState）は SQLite の channel_threads に 1 スレッド 1 行で保存する。キーは channelId/rootPostId。
// 行単位で保存するので、状態の更新でスレッド一覧全体を書き直さずに済む。
// スレッドの本体（投稿）は channels/<channelId>.jsonl。ここにあるのは「どの bot がどの会話で・作業中か・止めた印」だけ。
//
//   createThreadStore({ dir, dataDir?, now }) → { get, list, update, load, close }
//     get(channelId, threadId): Promise<ThreadState|null>
//     list(channelId?): Promise<ThreadState[]>
//     update(channelId, threadId, patch | (current) => patch): Promise<ThreadState>
//         … 無ければ空のスレッドから作る。patch の欄: title（人の題。titleSource を 'human' にする）・aiTitle（AI の題。人の題があれば書かない）・titleSource（'pending' | 'failed'）・sessions（bot ごとに足す）・sessionPredecessors（送り直しで外した直前の会話。bot ごとに足し、null で外す）・state・live（動いている bot ごとの状態 { [botId]: 'working'|'waiting' }。丸ごと置き換える。空で外す）・calls・stopped・origin（{ channelId, threadId }。bot が自分のスレッドから起こして新しくできたスレッドの、起こした元。null で外す）・statusId（チャンネルの状態の組の id。'archive' はアーカイブ。空で状態なし）・prevStatusId（アーカイブの前の状態。戻し先）・statusAt（状態を変えた時刻）・unopened（まだ始まっていないスレッドの印。false で外す）。
//           関数で渡すと、直列化された中で今の値（写し）を受け取って patch を返す（起こした回数の足し算など、読んでから書く更新はこちら）
//   emptyThread(channelId, threadId, now) → ThreadState
import path from 'node:path';
import { openData } from '../data-schema.mjs';
import { threadTable } from '../db.mjs';
import { beforeCut } from '../../web/before-cut.mjs';
import { promptTitle } from '../prompt-title.mjs';
import { stripLeadingMentions } from './mentions.mjs';
import { THREAD_STATES, isAuthor } from './types.mjs';

export const THREAD_TITLE_MAX = 120;

/** 索引と見出しに返す自動の題。最初の宛先を外してチャットと同じ処理に通す。 */
export function threadTitle(text, { bots = [], attachments = [] } = {}) {
  const title = promptTitle(stripLeadingMentions(text, bots), { limit: THREAD_TITLE_MAX });
  // i18n-ignore: 言語を持たない索引の既定の題
  return title || [...beforeCut(attachments[0]?.name ?? '')].slice(0, THREAD_TITLE_MAX).join('') || '新しいスレッド';
}

/**
 * ThreadState.titleSource: 題の出どころ。無い = 自動生成の前（既存データも同じ）、'pending' = AI で作っている最中、'auto' = AI が付けた、
 * 'failed' = AI で付けられなかった（根の投稿から作る題のまま。繰り返さない）、'human' = 人が付けた・消した（AI で付け直さない）
 */
export const AUTO_TITLE_STATES = ['pending', 'failed'];

export const threadKey =(channelId, threadId) => `${channelId}/${threadId}`;

/** スレッドの状態の名前の字数の上限（会話の状態と同じ） */
export const THREAD_STATUS_MAX = 60;
/** スレッドの状態の id（チャンネルの状態の組の id）の字数の上限 */
export const THREAD_STATUS_ID_MAX = 100;

export function emptyThread(channelId, threadId, now = Date.now()) {
  return { channelId, threadId, sessions: {}, state: 'idle', calls: 0, stopped: null, updatedAt: now };
}

const num = (v, fallback) => (Number.isFinite(v) && v >= 0 ? v : fallback);

/** patch を検査して現在の値へ重ねる（知らない欄は捨てる） */
export function applyThreadPatch(current, patch, now) {
  const next = structuredClone(current);
  if (patch.unopened !== undefined) { if (patch.unopened) next.unopened = true; else delete next.unopened; }
  if (patch.initialCwd === null || (typeof patch.initialCwd === 'string' && patch.initialCwd)) next.initialCwd = patch.initialCwd;
  if (patch.placeChoice !== undefined) {
    // 入力欄の作業場所で人が選んだもの（bot ごと。選んだフォルダーと「子にも許可」のホスト）。null でその bot の分を外す。
    // 使うかどうかは dispatch が決める（実パスで bot の触れてよいフォルダーの中か見る）。ここは形だけ検査する
    if (!patch.placeChoice || typeof patch.placeChoice !== 'object' || Array.isArray(patch.placeChoice)) throw new Error('placeChoice must be an object');
    next.placeChoice ??= {};
    for (const [botId, entry] of Object.entries(patch.placeChoice)) {
      if (entry === null) { delete next.placeChoice[botId]; continue; }
      const merged = { ...next.placeChoice[botId] };
      if (entry?.cwd !== undefined) {
        if (entry.cwd === null) delete merged.cwd;
        else if (typeof entry.cwd === 'string' && entry.cwd && entry.cwd.length <= 4096 && !entry.cwd.includes('\0')) merged.cwd = entry.cwd;
        else throw new Error('placeChoice.cwd must be a path string or null');
      }
      if (entry?.childHosts !== undefined) {
        if (entry.childHosts === null) delete merged.childHosts;
        else if (Array.isArray(entry.childHosts) && entry.childHosts.length <= 100 && entry.childHosts.every((h) => typeof h === 'string' && h && h.length <= 200)) merged.childHosts = [...new Set(entry.childHosts)];
        else throw new Error('placeChoice.childHosts must be a list of host ids or null');
      }
      if (Object.keys(merged).length) next.placeChoice[botId] = merged; else delete next.placeChoice[botId];
    }
    if (!Object.keys(next.placeChoice).length) delete next.placeChoice;
  }
  if (patch.deletedBot !== undefined) {
    if (!patch.deletedBot?.id || typeof patch.deletedBot.name !== 'string') throw new Error('deletedBot must identify the deleted bot');
    next.deletedBot = { id: patch.deletedBot.id, name: patch.deletedBot.name };
  }
  if (patch.sessions && typeof patch.sessions === 'object') {
    for (const [botId, sessionId] of Object.entries(patch.sessions)) {
      if (typeof sessionId === 'string' && sessionId) next.sessions[botId] = sessionId;
      else if (sessionId === null) delete next.sessions[botId];
    }
  }
  if (patch.sessionPredecessors !== undefined) {
    // 送り直しで巻き戻せずスレッドから外した直前の会話（bot ごと）。次に作る会話へ supersededBy でつなぐまで残す
    if (!patch.sessionPredecessors || typeof patch.sessionPredecessors !== 'object' || Array.isArray(patch.sessionPredecessors)) throw new Error('sessionPredecessors must be an object');
    next.sessionPredecessors ??= {};
    for (const [botId, sessionId] of Object.entries(patch.sessionPredecessors)) {
      if (sessionId === null) delete next.sessionPredecessors[botId];
      else if (typeof sessionId === 'string' && sessionId) next.sessionPredecessors[botId] = sessionId;
      else throw new Error('sessionPredecessors values must be session ids or null');
    }
    if (!Object.keys(next.sessionPredecessors).length) delete next.sessionPredecessors;
  }
  if (patch.state !== undefined) {
    if (!THREAD_STATES.includes(patch.state)) throw new Error(`thread state must be one of ${THREAD_STATES.join(' / ')}: ${patch.state}`);
    next.state = patch.state;
  }
  if (patch.live !== undefined) {
    if (!patch.live || typeof patch.live !== 'object' || Array.isArray(patch.live)) throw new Error('live must be an object');
    const live = {};
    for (const [botId, state] of Object.entries(patch.live)) {
      if (state !== 'working' && state !== 'waiting') throw new Error('live state must be working or waiting');
      live[botId] = state;
    }
    if (Object.keys(live).length) next.live = live; else delete next.live;
  }
  if (patch.liveSince !== undefined) {
    const entries = Object.entries(patch.liveSince).filter(([botId, at]) => next.live?.[botId] && Number.isFinite(at));
    if (entries.length) next.liveSince = Object.fromEntries(entries);
    else delete next.liveSince;
  }
  if (patch.calls !== undefined) next.calls = num(patch.calls, next.calls);
  if (patch.digest !== undefined) {
    if (!patch.digest || typeof patch.digest !== 'object' || Array.isArray(patch.digest)) throw new Error('digest must be an object');
    next.digest ??= {};
    for (const [botId, entry] of Object.entries(patch.digest)) {
      if (entry === null) { delete next.digest[botId]; continue; }
      if (typeof entry?.text !== 'string' || [...entry.text].length > 500 || !Number.isFinite(entry.at) || !Number.isFinite(entry.lastAt) || typeof entry.fingerprint !== 'string') throw new Error('invalid thread digest');
      next.digest[botId] = { text: entry.text, at: entry.at, lastAt: entry.lastAt, fingerprint: entry.fingerprint };
    }
  }
  if (patch.origin !== undefined) {
    if (patch.origin !== null && !(typeof patch.origin?.channelId === 'string' && patch.origin.channelId && typeof patch.origin?.threadId === 'string' && patch.origin.threadId)) throw new Error('origin must be null or { channelId: string, threadId: string }');
    if (patch.origin === null) delete next.origin; else next.origin = { channelId: patch.origin.channelId, threadId: patch.origin.threadId };
  }
  if (patch.status !== undefined) {
    // 利用者の状態（脇の「状態」の並べ方のグループ。会話の status と同じ名前の器）。空・null は外す
    if (patch.status !== null && !(typeof patch.status === 'string' && [...patch.status.trim()].length <= THREAD_STATUS_MAX)) throw new Error(`status must be null or a string up to ${THREAD_STATUS_MAX} characters`);
    const status = patch.status === null ? '' : patch.status.trim();
    if (status) next.status = status; else delete next.status;
    if (status) next.statusAt = now; else delete next.statusAt;
  }
  // チャンネル（bot との DM も。一時チャット・人どうしの DM を除く）のスレッドの状態。そのチャンネルの状態の組の id（'archive' は固定のアーカイブ、無い = 状態なし）。
  // prevStatusId はアーカイブする前の状態（戻すときの行き先）、statusAt は状態を変えた時刻（ボードの並びの「最後の動き」）
  for (const key of ['statusId', 'prevStatusId']) {
    if (patch[key] === undefined) continue;
    if (patch[key] !== null && !(typeof patch[key] === 'string' && patch[key].length <= THREAD_STATUS_ID_MAX)) throw new Error(`${key} must be null or a status id`);
    if (patch[key]) next[key] = patch[key]; else delete next[key];
  }
  if (patch.statusAt !== undefined) {
    if (Number.isFinite(patch.statusAt)) next.statusAt = patch.statusAt; else delete next.statusAt;
  }
  if (patch.title !== undefined) {
    // 人が付けたスレッドの題（根の投稿は変えない）。空・null は外す（根の投稿の最初の行に戻る）
    if (patch.title !== null && !(typeof patch.title === 'string' && [...patch.title.trim()].length <= THREAD_TITLE_MAX)) throw new Error(`title must be null or a string up to ${THREAD_TITLE_MAX} characters`);
    const title = patch.title === null ? '' : patch.title.replace(/\s+/g, ' ').trim();
    if (title) next.title = title; else delete next.title;
    // 人が付ける・消した題。以後は AI で付けない（消した題も付け直さない）
    next.titleSource = 'human';
  }
  if (patch.titleSource !== undefined) {
    // 自動の題の進み具合（人の題は patch.title が決める）。pending = 作っている最中の予約、failed = 失敗（繰り返さない）
    if (!AUTO_TITLE_STATES.includes(patch.titleSource)) throw new Error(`titleSource must be one of ${AUTO_TITLE_STATES.join(' / ')}: ${patch.titleSource}`);
    next.titleSource = patch.titleSource;
  }
  if (patch.aiTitle !== undefined) {
    // AI が付けた題。人の題は書き換えない（呼ぶ側が書く直前に確かめるが、ここでも守る）
    const title = typeof patch.aiTitle === 'string' ? patch.aiTitle.replace(/\s+/g, ' ').trim() : '';
    if (!title || [...title].length > THREAD_TITLE_MAX) throw new Error(`aiTitle must be a non-empty string up to ${THREAD_TITLE_MAX} characters`);
    if (next.titleSource !== 'human' && !next.title) { next.title = title; next.titleSource = 'auto'; }
  }
  if (patch.readAt !== undefined) {
    // このスレッドを読んだ時刻（進める向きにだけ動く）
    if (!(Number.isFinite(patch.readAt) && patch.readAt >= 0)) throw new Error('readAt must be a number');
    next.readAt = Math.max(next.readAt ?? 0, patch.readAt);
  }
  if (patch.stopped !== undefined) {
    if (patch.stopped !== null && !(isAuthor(patch.stopped?.by) && Number.isFinite(patch.stopped?.at))) throw new Error('stopped must be null or { by: Author, at: number }');
    next.stopped = patch.stopped;
  }
  // 最後のターンがログイン切れで失敗したときの、切れた接続先（null で外す）。足元の札を「ログイン切れ」にする
  if (patch.failedLoginExpired !== undefined) {
    const v = patch.failedLoginExpired;
    if (v === null) delete next.failedLoginExpired;
    else if (typeof v?.backend === 'string' && v.backend) next.failedLoginExpired = { backend: v.backend, account: typeof v.account === 'string' ? v.account : '', name: typeof v.name === 'string' ? v.name : '' };
    else throw new Error('failedLoginExpired must be null or { backend, account, name }');
  }
  next.updatedAt = now;
  return next;
}

export function createThreadStore({ dir, dataDir = path.dirname(dir), now = Date.now, beforeWrite, chats, canSee, readOnly = false, db = null, idNow = (id) => id } = {}) {
  // 保存は SQLite の channel_threads（1 スレッド 1 行。core/db.mjs）。更新したスレッドの行だけを書き、DB を先に書いてからメモリへ反映する
  // （書けなければ投げて、メモリは変えない）。読みは最初の 1 回で全部をメモリへ持つ。dataDir は DB のあるデータ置き場（既定は dir の 1 つ上）
  let handle = null;
  let table = null;
  let cache = null;
  // ToDo の持ち主にはチャンネルの番号が無い。スレッドの番号から直接、今の会話を引けるようにする。
  const threadKeys = new Map();
  let queue = Promise.resolve();
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.then(() => {}, () => {}); return run; };

  function load() {
    if (cache) return cache;
    if (readOnly) {
      table = db ? threadTable(db, { ensure: false }) : null;
    } else {
      handle = openData(dataDir);
      table = threadTable(handle.db);
    }
    cache = table ? table.loadAll() : {};
    threadKeys.clear();
    for (const key in cache) threadKeys.set(cache[key].threadId, key);
    return cache;
  }

  const visible = t => !canSee || canSee(t.channelId, t.threadId, t.hold);
  const copy = ({ hold: _hold, ...thread }) => structuredClone(thread);
  return {
    load: () => serial(async () => { load(); }),
    currentSession(botId, threadId) {
      const t = cache?.[threadKeys.get(threadId)];
      if (!t || !visible(t)) return null;
      return t.sessions?.[botId] ?? t.sessionPredecessors?.[botId] ?? null;
    },
    /** 読み込み済みのスレッドの状態を同期で返す（開いているスレッドの許可範囲など）。未読み込み・不在は null */
    peek: (channelId, threadId) => { const t = cache?.[threadKey(idNow(channelId), threadId)]; return t && visible(t) ? copy(t) : null; },
    originOf: (channelId, threadId) => cache?.[threadKey(idNow(channelId), threadId)]?.hold,
    get: (channelId, threadId) => serial(async () => { const t = load()[threadKey(idNow(channelId), threadId)]; return t && visible(t) ? copy(t) : null; }),
    list: (channelId, owns) => serial(async () => Object.values(load()).filter((t) =>
      (!channelId || t.channelId === idNow(channelId)) && (owns ? owns(t.hold) : visible(t))).map(copy)),
    update: (given, threadId, patch) => serial(async () => {
      const channelId = idNow(given);
      if (readOnly) throw new Error('thread store is read-only');
      if (beforeWrite) await beforeWrite(channelId);
      const data = load();
      const key = threadKey(channelId, threadId);
      const current = data[key] ?? emptyThread(channelId, threadId, now());
      if (!data[key] && chats) current.hold = chats.origin(channelId);
      if (!visible(current)) throw new Error('thread not found');
      const resolved = typeof patch === 'function' ? patch(structuredClone(current)) : patch;
      const next = applyThreadPatch(current, resolved ?? {}, now());
      table.put(key, channelId, JSON.stringify(next));
      data[key] = next;
      threadKeys.set(threadId, key);
      return copy(next);
    }),
    /** 始まらなかったスレッドの状態を消す（心拍から話しかける会話が黙って終えた） */
    remove: (channelId, threadId) => serial(async () => {
      if (readOnly) throw new Error('thread store is read-only');
      const data = load();
      const key = threadKey(idNow(channelId), threadId);
      if (data[key] && !visible(data[key])) return;
      table.remove(key);
      delete data[key];
      if (threadKeys.get(threadId) === key) threadKeys.delete(threadId);
    }),
    removeChannel: (channelId) => serial(async () => {
      if (readOnly) throw new Error('thread store is read-only');
      const data = load();
      table.removeChannel(channelId);
      for (const [key, thread] of Object.entries(data)) if (thread.channelId === channelId) {
        delete data[key];
        threadKeys.delete(thread.threadId);
      }
    }),
    /** 表を、ほかに読み書きさせずに fn が書き換える。終わったら読み直す */
    rewrite: (fn) => serial(async () => { try { return await fn(); } finally { cache = null; load(); } }),
    /** DB の接続を離す（データ置き場を消す前。以後に呼べば開き直す） */
    close: () => serial(async () => { handle?.release(); handle = null; table = null; cache = null; threadKeys.clear(); }),
  };
}
