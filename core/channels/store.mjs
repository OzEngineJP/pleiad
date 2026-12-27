// チャンネル・DM の定義と、このホストに残す既読・作業フォルダー・投稿（S1）。
// 定義とスレッドの状態の組の正本は中継側にあり（relay/items/contract.mjs の `channel`）、ここは写し（core/place/index.mjs）から読む。
//   <data>/channels/host.json         { version: 1, reads: { [channelId]: { readAt, mentionAt } }, lastPostAt: { [channelId]: ms }, cwd: { [channelId]: path }, gone: channelId[] }
//                                     … オーナーの既読・最後の投稿の時刻・このホストでの作業フォルダー（フルパスなので、正本へは書かない）・ほかで消されて、まだ片付けていないチャンネル
//   <data>/channels/<channelId>.jsonl 1 行 1 操作（ChannelOp。post・edit・delete・react・gather）。読むときに畳んで投稿の並びにする
// host.json は writeAtomic で全体を置き換える（1 つの直列化キュー）。.jsonl は fs.appendFile（チャンネルごとの直列化キュー）。
// ルーティンが毎日書くチャンネルでも、1 投稿の保存が 1 行の追記で済む。
//
// 壊れた行: 最後の行が途中で切れていても（クラッシュ・書き込み中の電源断）、読めない行を飛ばして続きを読む。次の追記は先に改行を足して、
// 壊れた行を単独の行に隔てる（新しい操作を壊れた行の後ろにつなげない）。飛ばした行の数は stats(channelId).skipped。
// host.json の読めない版・壊れた JSON は、上書きせずに投げる（壊れたまま新しい状態で消さない）。
//
//   createChannelStore({ dir, places }) → ChannelStore
//     channels(): Promise<Channel[]>・channel(id): Promise<Channel|null>
//     put(workspaceId, make): Promise<Channel>               … make(そのワークスペースの Channel[]) が返した物を書く。受け取った物をそのまま返せば書かない。
//                                                               ほかのホストと食い違えば、読み直して make をもう一度呼ぶ。cwd は書かない（setCwd）
//     remove(id): Promise<boolean>                           … 定義と、そこへ投稿するルーティンを 1 回で消す。今の保存先に無ければ false
//     setCwd(id, cwd): Promise<void>                         … このホストでの作業フォルダー。null で消す
//     forget(id): Promise<void>                              … このホストの既読・作業フォルダー・投稿の記録を消す
//     gone(): Promise<string[]>・markGone(id, on = true): Promise<void> … ほかで消されて、片付けの済んでいない id（forget でも外れる）
//     readState(channelId): Promise<{ readAt, mentionAt }>・allReadStates(): Promise<{ [channelId]: {...} }>
//     setReadState(channelId, { readAt, mentionAt }): Promise<{ readAt, mentionAt }>   … 進める向きにだけ動く
//     posted(channelId, at): Promise<void>                   … 最後の投稿の時刻を進める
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

const origin = Symbol('hold');

/** 畳み込みの 1 手。投稿の無い id への編集・削除・リアクションは何もしない（先の行が壊れて飛ばされたときも安全） */
export function foldOp(posts, op) {
  if (!op || typeof op !== 'object') return null;
  if (op.op === 'post') {
    const p = op.post;
    if (!p || typeof p.id !== 'string' || posts.has(p.id)) return null;
    const post = { ...p, reactions: p.reactions && typeof p.reactions === 'object' ? p.reactions : {}, mentions: Array.isArray(p.mentions) ? p.mentions : [] };
    post.text = postText(post.author, post.text);
    if (op.hold) post[origin] = op.hold;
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

/** スレッドの状態の組（web/channels/thread-statuses.mjs）を持つか。一時チャットと人どうしの DM のスレッドは持たない */
export const usesStatusSet = (channel) => Boolean(channel) && channel.kind !== 'direct' && !channel.home;

/** 正本の 1 件を、ホストが扱う形（types.mjs の Channel）にする。最後の投稿の時刻と作業フォルダーは、このホストの物 */
function channelOf({ workspaceId, id, data }, { lastPostAt, cwd }) {
  const { statuses, ...rest } = structuredClone(data);
  return { id, ...rest, ...(workspaceId ? { workspaceId } : {}), ...(usesStatusSet(data) ? { threadStatuses: statuses ?? [] } : {}), cwd: cwd[id] ?? null, lastPostAt: lastPostAt[id] ?? data.createdAt };
}
/** channelOf の逆。知らない欄は残す */
function dataOf({ id: _id, workspaceId: _workspaceId, lastPostAt: _lastPostAt, cwd: _cwd, threadStatuses, ...data }) {
  return { ...data, statuses: threadStatuses ?? null };
}

const emptyRead = () => ({ readAt: 0, mentionAt: 0 });
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** <data>/channels の { version: 1 } の JSON。無ければ null。壊れている・知らない版なら投げる */
export async function readChannelFile(dir, name, readText = (file) => fs.readFile(file, 'utf8')) {
  const file = path.join(dir, name);
  let raw;
  try { raw = await readText(file, 'index'); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
  let data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error(`cannot read channels/${name} (${e.message}); check whether it is damaged: ${file}`); }
  if (data?.version !== 1) throw new Error(`channels/${name} has version ${data?.version}, which this Pleiad cannot read: ${file}`);
  return data;
}

/**
 * idNow は、付け替えたチャンネルの id を今の id にする（service.mjs の adopt）
 * @param {{ dir: string, idNow?: (id: string) => string, places: { of: (workspaceId: string|null) => object, all: (kind: string) => { workspaceId: string|null, id: string, data: object }[] } }} o */
export function createChannelStore({ dir, places, chats, readOnly = false, readFile = null, idNow = (id) => id } = {}) {
  if (!dir || !places) throw new Error('createChannelStore: dir and places are required');
  const readText = (file, kind) => (readFile ? readFile(file, kind) : fs.readFile(file, 'utf8'));
  const refuseWrite = () => { if (readOnly) throw new Error('channel store is read-only'); };
  const hostFile = path.join(dir, 'host.json');
  const chains = new Map();
  /** key ごとの直列化。前の失敗は次を止めない */
  const serial = (key, fn) => {
    const prev = chains.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    chains.set(key, run.then(() => {}, () => {}));
    return run;
  };

  let host = null;
  async function loadHost() {
    if (host) return host;
    let data = await readChannelFile(dir, 'host.json', readText);
    if (!data) {
      // 初めて開く時だけ、定義と一緒だった頃の index.json から取る（index.json は変えない）
      const old = await readChannelFile(dir, 'index.json', readText);
      const channels = old?.channels ?? [];
      data = { reads: old?.reads, lastPostAt: Object.fromEntries(channels.map((c) => [c.id, c.lastPostAt])), cwd: Object.fromEntries(channels.filter((c) => c.cwd).map((c) => [c.id, c.cwd])) };
    }
    return (host = { version: 1, reads: isObject(data.reads) ? data.reads : {}, lastPostAt: isObject(data.lastPostAt) ? data.lastPostAt : {},
      cwd: isObject(data.cwd) ? data.cwd : {}, gone: Array.isArray(data.gone) ? data.gone : [] });
  }
  /** host.json の読み → 変更 → 保存。fn は写しを受け取って書き換える */
  const mutateHost = (fn) => serial('host', async () => {
    refuseWrite();
    const next = structuredClone(await loadHost());
    fn(next);
    await fs.mkdir(dir, { recursive: true });
    await writeAtomic(hostFile, JSON.stringify(next, null, 2));
    host = next;
  });

  const find = (given) => { const id = idNow(given); return places.all('channel').find((item) => item.id === id); };
  /** 投稿の記録を読み書きする順番待ち。待つ間に付け替わったら、今のチャンネルの順番に並び直す */
  const logged = (id, fn) => serial(`log:${id}`, () => (idNow(id) === id ? fn(id) : logged(idNow(id), fn)));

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
  // 印はログの操作に置く。投稿の写しを配る時にアカウントやサーバー名を出さない。
  const visible = (entry, post, owns) => !post.withdrawnAt && (!owns || owns((post.threadId ? entry.posts.get(post.threadId) : post)?.[origin]));
  const filterOf = id => {
    if (!chats || chats.on === false) return null;
    const channel = find(id);
    if (!channel) return () => false;
    return channel.workspaceId ? null : chats.ownsChats;
  };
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
    channels: () => serial('host', async () => { const mine = await loadHost(); return places.all('channel').map((item) => channelOf(item, mine)); }),
    channel: (id) => serial('host', async () => { const mine = await loadHost(); const item = find(id); return item ? channelOf(item, mine) : null; }),
    // 出来事の配信が、相手を選ぶのに同期で読む
    directPeople: (id) => { const data = find(id)?.data; return data?.kind === 'direct' ? data.people : undefined; },
    async put(workspaceId, make) {
      refuseWrite();
      const mine = await serial('host', loadHost);
      const read = (item) => channelOf({ workspaceId, ...item }, mine);
      let next;
      await places.of(workspaceId).write((mirror) => {
        const here = mirror.list('channel').map(read);
        next = make(here);
        return here.includes(next) ? [] : [mirror.change('channel', next.id, dataOf(next))];
      });
      return read({ id: next.id, data: dataOf(next) });
    },
    async remove(id) {
      refuseWrite();
      const item = find(id);
      if (!item) return false;
      await places.of(item.workspaceId).write((mirror) => (mirror.get('channel', id)
        ? [mirror.change('channel', id, null), ...mirror.list('routine').filter((routine) => routine.data.channelId === id).map((routine) => mirror.change('routine', routine.id, null))]
        : []));
      return true;
    },
    setCwd: (given, cwd) => mutateHost((next) => { const id = idNow(given); if (cwd && find(id)) next.cwd[id] = cwd; else delete next.cwd[id]; }),
    /** 投稿の記録を先に消し、失敗したときは片付けをやり直せるようにする */
    forget: (id) => serial(`log:${id}`, async () => {
      refuseWrite();
      await fs.rm(logFile(id), { force: true });
      folded.delete(id);
      await mutateHost((next) => { delete next.reads[id]; delete next.lastPostAt[id]; delete next.cwd[id]; next.gone = next.gone.filter((x) => x !== id); });
    }),
    gone: () => serial('host', async () => [...(await loadHost()).gone]),
    markGone: (id, on = true) => mutateHost((next) => { next.gone = [...next.gone.filter((x) => x !== id), ...(on ? [id] : [])]; }),
    allReadStates: () => serial('host', async () => structuredClone((await loadHost()).reads)),
    readState: (channelId) => serial('host', async () => ({ ...emptyRead(), ...(await loadHost()).reads[idNow(channelId)] })),
    async setReadState(given, { readAt, mentionAt }) {
      let result;
      await mutateHost((next) => {
        const channelId = idNow(given);
        const cur = { ...emptyRead(), ...next.reads[channelId] };
        // 以前のチャンネル共通の既読は引き継ぎ、以後の投稿一覧の既読から切り離す。
        result = { readAt: Math.max(cur.readAt, readAt ?? 0), mentionAt: Math.max(cur.mentionAt, mentionAt ?? 0),
          legacyThreadReadAt: cur.legacyThreadReadAt ?? cur.readAt };
        if (find(channelId)) next.reads[channelId] = result;
      });
      return result;
    },
    posted: (given, at) => mutateHost((next) => { const channelId = idNow(given); if (find(channelId)) next.lastPostAt[channelId] = Math.max(next.lastPostAt[channelId] ?? 0, at); }),

    append: (given, op) => logged(given, async (channelId) => {
      refuseWrite();
      const file = logFile(channelId);
      if (!find(channelId)) throw new Error(`channel is missing: ${channelId}`);
      const entry = await loadLog(channelId);
      if (typeof op === 'function') op = op(entry.posts);
      const owns = filterOf(channelId);
      if (owns) {
        const target = op.op === 'post' ? op.post.threadId : op.id;
        if (target && entry.posts.has(target) && !visible(entry, entry.posts.get(target), owns)) throw new Error('post not found');
        if (op.op === 'post' && !target) op = { ...op, hold: chats.origin() };
      }
      if (given !== channelId) op = JSON.parse(JSON.stringify(op).replaceAll(given, channelId));
      await fs.mkdir(dir, { recursive: true });
      const prefix = (await endsWithNewline(file)) ? '' : '\n';
      const batch = Array.isArray(op) ? op : [op];
      await fs.appendFile(file, prefix + batch.map(row => JSON.stringify(row) + '\n').join(''), 'utf8');
      let post;
      for (const row of batch) {
        post = foldOp(entry.posts, row);
        if (post?.author?.kind === 'bot') entry.lastBot = null;
      }
      return post ? structuredClone(post) : null;
    }),
    // 候補と bot の投稿が同じ間は、直前の問い合わせの答えだけを再利用する。
    lastBot: (given, candidates) => logged(given, async (channelId) => {
      const entry = await loadLog(channelId);
      const owns = filterOf(channelId);
      const key = JSON.stringify([owns && chats.at, ...candidates]);
      if (entry.lastBot?.key === key) return entry.lastBot.id;
      let id = null;
      for (const p of entry.posts.values()) {
        if (visible(entry, p, owns) && !p.deletedAt && p.author?.kind === 'bot' && candidates.has(p.author.botId)) id = p.author.botId;
      }
      entry.lastBot = { key, id };
      return id;
    }),
    snapshot: (given, owns) => logged(given, async (channelId) => {
      const entry = await loadLog(channelId), filter = owns ?? filterOf(channelId);
      return [...entry.posts.values()].filter(p => visible(entry, p, filter));
    }),
    canSee: (id, threadId, hold) => {
      const owns = filterOf(idNow(id));
      if (!owns) return true;
      const root = folded.get(idNow(id))?.posts.get(threadId);
      return owns(root ? root[origin] : hold);
    },
    stats: (given) => logged(given, async (channelId) => { const e = await loadLog(channelId); return { posts: e.posts.size, skipped: e.skipped }; }),
    /** 2 つのチャンネルの記録と host.json を、ほかに読み書きさせずに fn が書き換える。終わったら読み直す */
    rewrite: (ids, fn) => serial(`log:${ids[0]}`, () => serial(`log:${ids[1]}`, () => serial('host', async () => {
      refuseWrite();
      try { return await fn(); } finally { for (const id of ids) folded.delete(id); host = null; }
    }))),
  };
}
