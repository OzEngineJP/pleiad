// チャンネル・DM の定義と既読（index.json）、チャンネルごとの追記だけの操作の記録（<channelId>.jsonl）とその畳み込み（S1）。
//   <data>/channels/index.json       { version: 1, channels: Channel[], reads: { [channelId]: { readAt, mentionAt } } }
//   <data>/channels/thread-statuses.json { version: 1, threadStatuses: { [チャンネルの id か、前の版のワークスペースの鍵]: ThreadStatus[] }, threadStatusVersion }
//                                     … index.json の外に置く（前の版が index.json を書き直しても消えない）
//   <data>/channels/<channelId>.jsonl 1 行 1 操作（ChannelOp。post・edit・delete・react・gather）。読むときに畳んで投稿の並びにする
// index.json は writeAtomic で全体を置き換える（全体で 1 つの直列化キュー）。.jsonl は fs.appendFile（チャンネルごとの直列化キュー）。
// ルーティンが毎日書くチャンネルでも、1 投稿の保存が 1 行の追記で済む。
//
// 壊れた行: 最後の行が途中で切れていても（クラッシュ・書き込み中の電源断）、読めない行を飛ばして続きを読む。次の追記は先に改行を足して、
// 壊れた行を単独の行に隔てる（新しい操作を壊れた行の後ろにつなげない）。飛ばした行の数は stats(channelId).skipped。
// index.json の読めない版・壊れた JSON は、上書きせずに投げる（壊れたまま新しい状態で消さない）。
//
//   createChannelStore({ dir, now }) → ChannelStore
//     channels(): Promise<Channel[]>・channel(id): Promise<Channel|null>
//     saveChannel(channel): Promise<Channel>                 … 追加か置き換え（id が同じ）
//     updateChannel(id, fn): Promise<Channel|null>           … 定義を 1 か所だけ直す（直列化の中で読んで書く。fn は写しを受け取って新しい定義を返す）
//     removeChannel(id): Promise<void>                       … 定義・既読・投稿の記録を消す（チャンネルの削除）
//     readState(channelId): Promise<{ readAt, mentionAt }>・allReadStates(): Promise<{ [channelId]: {...} }>
//     setReadState(channelId, { readAt, mentionAt }): Promise<{ readAt, mentionAt }>   … 進める向きにだけ動く
//     append(channelId, op): Promise<Post|null>              … 追記して畳み込みへ反映し、その操作の対象の投稿（写し）を返す。
//                                                               op は関数でもよい（追記の順番が来てから、保存済みの投稿 Map を見て操作を決める）
//     snapshot(channelId): Promise<Post[]>                   … 畳んだ投稿の並び（追記の順）。読むだけ（書き換えない）。呼び出し側が返すときは写しを作る
//     stats(channelId): Promise<{ posts: number, skipped: number }>
//   foldOp(posts: Map<string, Post>, op) … 畳み込みの 1 手（テスト用に出す）
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../atomic-file.mjs';
import { authorKey, isId } from './types.mjs';

// 保存済みの bot 投稿から旧機能のコメントを除き、本文・引用・検索に出さない。
const postText = (author, text) => author?.kind === 'bot' && typeof text === 'string'
  ? text.replace(/<!--\s*pleiad-question\s+[\s\S]*?\s*-->/g, '')
  : text;

/**
 * bot との DM の、まだスレッドになっていない流れの投稿（返信のある投稿・ルーティンの実行の投稿・取り下げた投稿は、それぞれのままにする）。
 * rootId の投稿は、返信が付いていても集める先として数える
 */
export function gatherable(posts, rootId = null) {
  const all = [...posts.values()].filter((post) => !post.withdrawnAt);
  const roots = new Set(all.map((post) => post.threadId));
  return all.filter((post) => post.threadId === null && !post.routine && (post.id === rootId || !roots.has(post.id)));
}

/** 畳み込みの 1 手。投稿の無い id への編集・削除・リアクションは何もしない（先の行が壊れて飛ばされたときも安全） */
export function foldOp(posts, op) {
  if (!op || typeof op !== 'object') return null;
  if (op.op === 'post') {
    const p = op.post;
    if (!p || typeof p.id !== 'string' || posts.has(p.id)) return null;
    const post = { ...p, reactions: p.reactions && typeof p.reactions === 'object' ? p.reactions : {}, mentions: Array.isArray(p.mentions) ? p.mentions : [] };
    post.text = postText(post.author, post.text);
    posts.set(post.id, post);
    return post;
  }
  // 前の版の DM（流れに続けて書く形）を 1 本のスレッドに集める（core/dm-threads-migration.mjs が 1 回だけ足す）。
  // id = 根（無ければ集めるものが無い）、to = 人の投稿の宛先の bot
  if (op.op === 'gather') {
    if (posts.has(op.id)) for (const post of gatherable(posts, op.id)) if (post.id !== op.id) post.threadId = op.id;
    for (const post of posts.values()) if (post.author?.kind === 'human') post.to ??= op.to;
    return null;
  }
  const post = posts.get(op.id);
  if (!post) return null;
  if (op.op === 'edit') {
    if (post.deletedAt) return null;
    if (op.text !== undefined) {
      // 「編集済み」は本文が実際に変わったときだけ。同じ本文での書き直し（付帯情報だけの更新）と、bot のターンの投稿が進捗や返答で埋まるのは数えない
      const text = postText(post.author, op.text);
      if (text !== post.text && !post.turn) post.editedAt = op.at;
      post.text = text;
    }
    if (op.taint === 'webhook') post.taint = op.taint;
    if (op.state !== undefined) post.state = op.state;
    if (post.turn && Number.isFinite(op.completedAt)) post.completedAt = Math.max(post.completedAt ?? 0, op.completedAt);
    if (op.failedWithBody === true && post.turn) post.failedWithBody = true;
    if (typeof op.failure === 'string' && post.turn) post.failure = op.failure;
    if (op.notice !== undefined) post.notice = op.notice;
    if (op.presents !== undefined) post.presents = op.presents;
    if (op.callEnd && post.notice?.kind === 'callStarted' && op.callEnd.call === post.notice.call) post.callEnd = op.callEnd;
    if (op.attachments !== undefined) post.attachments = op.attachments;
    if (op.mentions !== undefined) post.mentions = op.mentions;
    return post;
  }
  // 取り下げ（channels.resend）: 送り直した投稿とその後ろ。流れ・スレッド・bot に渡す文脈・宛先の決め方のどれからも消える
  if (op.op === 'withdraw') {
    if (post.withdrawnAt) return post;
    post.withdrawnAt = op.at;
    return post;
  }
  if (op.op === 'delete') {
    if (post.deletedAt) return post;
    post.deletedAt = op.at;
    post.text = '';
    // 作業中のまま消された投稿（何も言わずに終えたターンの投稿）が、作業中として数え続けられないようにする
    if (post.state === 'working' || post.state === 'waiting') delete post.state;
    post.reactions = {};
    delete post.presents;
    delete post.attachments;
    return post;
  }
  if (op.op === 'react') {
    if (post.deletedAt || typeof op.emoji !== 'string' || !op.emoji) return null;
    const key = authorKey(op.by);
    if (!key) return null;
    const list = post.reactions[op.emoji] ?? [];
    const at = list.findIndex((a) => authorKey(a) === key);
    if (op.on && at < 0) list.push(op.by);
    else if (!op.on && at >= 0) list.splice(at, 1);
    if (list.length) post.reactions[op.emoji] = list; else delete post.reactions[op.emoji];
    return post;
  }
  return null;
}

/** .jsonl の本文を畳む。読めない行は飛ばして数える */
export function foldLines(text) {
  const posts = new Map();
  let skipped = 0;
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    let op;
    try { op = JSON.parse(line); } catch { skipped++; continue; }
    if (!op || typeof op !== 'object' || Array.isArray(op)) { skipped++; continue; }
    foldOp(posts, op);
  }
  return { posts, skipped };
}

const emptyRead = () => ({ readAt: 0, mentionAt: 0 });

export function createChannelStore({ dir, now = Date.now, readOnly = false, readFile = null } = {}) {
  if (!dir) throw new Error('createChannelStore: dir is required');
  const readText = (file, kind) => (readFile ? readFile(file, kind) : fs.readFile(file, 'utf8'));
  const refuseWrite = () => { if (readOnly) throw new Error('channel store is read-only'); };
  const indexFile = path.join(dir, 'index.json');
  const chains = new Map();
  /** key ごとの直列化。前の失敗は次を止めない */
  const serial = (key, fn) => {
    const prev = chains.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    chains.set(key, run.then(() => {}, () => {}));
    return run;
  };

  let index = null;
  async function loadIndex() {
    if (index) return index;
    let raw;
    try { raw = await readText(indexFile, 'index'); }
    catch (e) { if (e?.code === 'ENOENT') return (index = { version: 1, channels: [], reads: {} }); throw e; }
    let data;
    try { data = JSON.parse(raw); } catch (e) { throw new Error(`cannot read channels/index.json (${e.message}); check whether it is damaged: ${indexFile}`); }
    if (data?.version !== 1 || !Array.isArray(data.channels)) throw new Error(`channels/index.json has version ${data?.version}, which this Pleiad cannot read: ${indexFile}`);
    return (index = { version: 1, channels: data.channels, reads: data.reads && typeof data.reads === 'object' ? data.reads : {} });
  }

  // スレッドの状態の組（チャンネルごと。前の版のワークスペースごとの組も残す）と、フォルダーから読み替えた印は index.json の外（thread-statuses.json）に置く。
  // 前の版は index.json を { version, channels, reads } だけで書き直すので、同じファイルに置くと 1 回で組も印も消える
  const statusFile = path.join(dir, 'thread-statuses.json');
  let statusSetsData = null;
  async function loadStatusSets() {
    if (statusSetsData) return statusSetsData;
    let raw;
    try { raw = await readText(statusFile, 'index'); }
    catch (e) { if (e?.code === 'ENOENT') return (statusSetsData = { sets: {}, version: 0 }); throw e; }
    let data;
    try { data = JSON.parse(raw); } catch (e) { throw new Error(`cannot read channels/thread-statuses.json (${e.message}); check whether it is damaged: ${statusFile}`); }
    if (data?.version !== 1) throw new Error(`channels/thread-statuses.json has version ${data?.version}, which this Pleiad cannot read: ${statusFile}`);
    const sets = data.threadStatuses && typeof data.threadStatuses === 'object' && !Array.isArray(data.threadStatuses) ? data.threadStatuses : {};
    return (statusSetsData = { sets, version: Number.isFinite(data.threadStatusVersion) ? data.threadStatusVersion : 0 });
  }
  async function saveStatusSets(next) {
    refuseWrite();
    await fs.mkdir(dir, { recursive: true });
    await writeAtomic(statusFile, JSON.stringify({ version: 1, threadStatuses: next.sets, threadStatusVersion: next.version }, null, 2));
    statusSetsData = next;
  }
  async function saveIndex(next) {
    refuseWrite();
    await fs.mkdir(dir, { recursive: true });
    await writeAtomic(indexFile, JSON.stringify(next, null, 2));
    index = next;
  }
  /** index.json の読み → 変更 → 保存。fn は index の写しを受け取って新しい index を返す */
  const mutateIndex = (fn) => serial('index', async () => {
    refuseWrite();
    const current = await loadIndex();
    const next = fn(structuredClone(current));
    await saveIndex(next);
    return next;
  });

  const logFile = (channelId) => {
    if (!isId(channelId, 'channel')) throw new Error(`invalid channel id: ${channelId}`);
    return path.join(dir, `${channelId}.jsonl`);
  };
  const folded = new Map(); // channelId → { posts: Map, skipped }
  async function loadLog(channelId) {
    let entry = folded.get(channelId);
    if (entry) return entry;
    let text = '';
    try { text = await readText(logFile(channelId), 'log'); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
    entry = foldLines(text);
    folded.set(channelId, entry);
    return entry;
  }
  async function endsWithNewline(file) {
    const st = await fs.stat(file).catch(() => null);
    if (!st || st.size === 0) return true;
    const fh = await fs.open(file, 'r');
    try {
      const buf = Buffer.alloc(1);
      await fh.read(buf, 0, 1, st.size - 1);
      return buf[0] === 0x0a;
    } finally { await fh.close(); }
  }

  return {
    channels: () => serial('index', async () => structuredClone((await loadIndex()).channels)),
    channel: (id) => serial('index', async () => { const c = (await loadIndex()).channels.find((x) => x.id === id); return c ? structuredClone(c) : null; }),
    // 配信時には、その出来事を作るために既に読んだ索引を使う
    directPeople: id => index?.channels.find(c => c.id === id && c.kind === 'direct')?.people,
    async saveChannel(channel) {
      await mutateIndex((idx) => {
        const at = idx.channels.findIndex((c) => c.id === channel.id);
        if (at >= 0) idx.channels[at] = channel; else idx.channels.push(channel);
        return idx;
      });
      return structuredClone(channel);
    },
    /** 定義を 1 か所だけ直す（読み → 変更 → 保存を 1 つの直列化の中で）。fn は写しを受け取って新しい定義を返す。無ければ null */
    async updateChannel(id, fn) {
      let result = null;
      await mutateIndex((idx) => {
        const at = idx.channels.findIndex((c) => c.id === id);
        if (at >= 0) { idx.channels[at] = fn(idx.channels[at]); result = idx.channels[at]; }
        return idx;
      });
      return result ? structuredClone(result) : null;
    },
    /** 投稿の記録を先に消し、失敗したときはチャンネルを再度削除できるようにする */
    removeChannel: (id) => serial(`log:${id}`, async () => {
      refuseWrite();
      await fs.rm(logFile(id), { force: true });
      folded.delete(id);
      await mutateIndex((idx) => {
        const at = idx.channels.findIndex((c) => c.id === id);
        if (at >= 0) idx.channels.splice(at, 1);
        delete idx.reads[id];
        return idx;
      });
    }),
    /** スレッドの状態の組 { sets: { [チャンネルの id か、前の版のワークスペースの鍵]: ThreadStatus[] }, version }（version は読み替えの印。無ければ 0）。thread-statuses.json */
    statusSets: () => serial('statuses', async () => structuredClone(await loadStatusSets())),
    /** 状態の組を読み → 変える → 保存する。fn は { sets, version } の写しを受け取り、新しい値（または undefined で保存しない）を返す */
    updateStatusSets: (fn) => serial('statuses', async () => {
      refuseWrite();
      const cur = await loadStatusSets();
      const next = fn(structuredClone(cur));
      if (next) await saveStatusSets({ sets: next.sets, version: next.version });
      return structuredClone(next ?? cur);
    }),
    allReadStates: () => serial('index', async () => structuredClone((await loadIndex()).reads)),
    readState: (channelId) => serial('index', async () => ({ ...emptyRead(), ...(await loadIndex()).reads[channelId] })),
    async setReadState(channelId, { readAt, mentionAt }) {
      let result;
      await mutateIndex((idx) => {
        const cur = { ...emptyRead(), ...idx.reads[channelId] };
        // 以前のチャンネル共通の既読は引き継ぎ、以後の投稿一覧の既読から切り離す。
        result = { readAt: Math.max(cur.readAt, readAt ?? 0), mentionAt: Math.max(cur.mentionAt, mentionAt ?? 0),
          legacyThreadReadAt: cur.legacyThreadReadAt ?? cur.readAt };
        if (idx.channels.some(c => c.id === channelId)) idx.reads[channelId] = result;
        return idx;
      });
      return result;
    },

    append: (channelId, op) => serial(`log:${channelId}`, async () => {
      refuseWrite();
      const file = logFile(channelId);
      if (!await serial('index', async () => (await loadIndex()).channels.some(c => c.id === channelId))) {
        throw new Error(`channel is missing: ${channelId}`);
      }
      const entry = await loadLog(channelId);
      if (typeof op === 'function') op = op(entry.posts);
      await fs.mkdir(dir, { recursive: true });
      const prefix = (await endsWithNewline(file)) ? '' : '\n';
      await fs.appendFile(file, `${prefix}${JSON.stringify(op)}\n`, 'utf8');
      const post = foldOp(entry.posts, op);
      if (post?.author?.kind === 'bot') entry.lastBot = null;
      return post ? structuredClone(post) : null;
    }),
    // 候補と bot の投稿が同じ間は、直前の問い合わせの答えだけを再利用する。
    lastBot: (channelId, candidates) => serial(`log:${channelId}`, async () => {
      const entry = await loadLog(channelId);
      const key = JSON.stringify([...candidates]);
      if (entry.lastBot?.key === key) return entry.lastBot.id;
      let id = null;
      for (const p of entry.posts.values()) {
        if (!p.withdrawnAt && !p.deletedAt && p.author?.kind === 'bot' && candidates.has(p.author.botId)) id = p.author.botId;
      }
      entry.lastBot = { key, id };
      return id;
    }),
    snapshot: (channelId) => serial(`log:${channelId}`, async () => [...(await loadLog(channelId)).posts.values()].filter((p) => !p.withdrawnAt)),
    stats: (channelId) => serial(`log:${channelId}`, async () => { const e = await loadLog(channelId); return { posts: e.posts.size, skipped: e.skipped }; }),
    now,
  };
}
