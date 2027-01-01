// bot へ届ける前の出来事の保存（S4）。<data>/channels/inbox.json = { version: 1, items: InboxItem[] }。
// 投稿から bot を起こすとき、まずここへ `pending` で保存してから会話へ渡す（保存できなければ受け付けない。委譲のタスクと同じ）。
// 状態: pending（未送）→ delivering（渡している最中）→ sent（渡った）/ unknown（結果が分からない。自動では送り直さない）。
// 起動時は、引き継いだターンに属さない delivering を unknown にして、pending を配り直す（recover）。
//
//   createInboxStore({ dir, now }) → { load, add, list, mark, remove, recover }
//     add({ sessionId, botId, channelId, threadId, postId, caller?, bySession?, reply?, inner?, notice?, heard?, heardTo?, reaction?, nextAction?, actor?, notBefore? }): Promise<InboxItem>
//       notBefore = 候補の全部が使用量の上限で止まって預かった時刻（ms。いちばん早い解除の見込み）。預かった項目だけなら、この時刻まで配らない
//       nextAction は、人の投稿を名前指定または DM の直接の依頼として届けた印
//       actor = この出来事で起きるターンの払い手 { uid, workspace }（B1-3。オーナーでない人の投稿、またはその人のターンから呼ばれた bot の投稿のとき）。
//         無ければオーナーのターン。払い手の違う項目は同じターンにまとめない（1 ターンの払い手は 1 人）
//       heard = @ の無い人の投稿を、宛先でない bot に聞こえた投稿として届ける（包みに heard="true"。返事をするかは bot が決める）
//       heardTo = 聞こえた投稿が誰との話の続きか（bot の id。包みに to="<bot の名前>"。heard のときだけ）
//       reaction = bot の投稿（postId）に付いたリアクション { emoji, by: Author, byKey, at, quiet? }。quiet なら配らず、次に起きたときに一緒に渡す
//       caller = 起こした投稿を書いた bot の id（その会話のターンが終わったとき返事を返す相手）、reply = 呼んだ bot への返事として届ける投稿を書いた bot の id、
//       inner = 自分の心拍から起きた出来事（postId は null。{ why, text, actSeq?, taint? }。途中送信せず、新しいターンで <pleiad-inner> として渡す）
//       notice = 使用量の上限で次の候補へ替えたとき、前の候補が何も始めずに終えた内部のターン（子の完了の知らせなど）の入力 { prompt }（postId は null）。
//         途中送信せず、次の候補が空いたら新しいターンで、そのまま渡す（人の投稿と同じ列で待つ。時間では諦めない。#250）
//     list({ sessionId?, status?, channelId?, threadId? }): Promise<InboxItem[]>      … 保存順
//     mark(ids, status, extra?): Promise<InboxItem[]>                                  … 変わったもの
//     remove(ids): Promise<number>
//     recover(keptIds?): Promise<{ demoted: number, sessions: string[] }>            … 引き継いだ項目以外の delivering → unknown。pending の会話の id を返す
// InboxItem: { id: 'i_…', sessionId, botId, channelId, threadId: string|null, postId: string|null, caller?, reply?, inner?, notice?, heard?, heardTo?, reaction?, actor?, status, at, updatedAt, error? }
// 読めない版・壊れた JSON は上書きせずに投げる（threads.json と同じ方針）。送り終えた（sent）・結果不明のものは新しい 100 件だけ残す。
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../atomic-file.mjs';
import { newId } from '../channels/types.mjs';
import { actorArgs, actorFromArgs } from '../remote/shared-host.mjs';

export const INBOX_STATUSES = Object.freeze(['pending', 'delivering', 'sent', 'unknown']);
const KEEP_DONE = 100;

export function createInboxStore({ dir, now = Date.now, idNow = (id) => id } = {}) {
  const file = path.join(dir, 'inbox.json');
  let cache = null;
  let queue = Promise.resolve();
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.then(() => {}, () => {}); return run; };

  async function load() {
    if (cache) return cache;
    let raw;
    try { raw = await fs.readFile(file, 'utf8'); }
    catch (e) { if (e?.code === 'ENOENT') return (cache = { version: 1, items: [] }); throw e; }
    let data;
    try { data = JSON.parse(raw); } catch (e) { throw new Error(`cannot read channels/inbox.json (${e.message}); check whether it is damaged: ${file}`); }
    if (data?.version !== 1 || !Array.isArray(data.items)) throw new Error(`channels/inbox.json has version ${data?.version}, which this Pleiad cannot read: ${file}`);
    return (cache = data);
  }

  /** 送り終えたものが増えすぎたら古い方から捨てて書く。書けなければ元に戻す */
  async function persist(data, before) {
    const done = data.items.filter((i) => i.status === 'sent' || i.status === 'unknown');
    const drop = new Set(done.slice(0, Math.max(0, done.length - KEEP_DONE)).map((i) => i.id));
    const next = { version: 1, items: data.items.filter((i) => !drop.has(i.id)) };
    try {
      await fs.mkdir(dir, { recursive: true });
      await writeAtomic(file, JSON.stringify(next, null, 2));
    } catch (e) { cache = before; throw e; }
    cache = next;
  }

  const clone = (v) => structuredClone(v);
  const mutate = (fn) => serial(async () => {
    const data = await load();
    const before = { version: 1, items: data.items.map(clone) };
    const out = fn(data);
    await persist(data, before);
    return out;
  });

  return {
    file,
    load: () => serial(async () => { await load(); }),
    add: ({ sessionId, botId, channelId, threadId = null, postId = null, caller, bySession, reply, inner, notice, heard, heardTo, reaction, nextAction, actor, notBefore }) => mutate((data) => {
      if (inner?.wakeKeys?.length) {
        const queued = data.items.find(item => item.sessionId === sessionId &&
          inner.wakeKeys.every(key => item.inner?.wakeKeys?.includes(key)));
        if (queued) return clone(queued);
      }
      const at = now();
      const payer = actorFromArgs(actorArgs(actor));
      const item = { id: newId('inbox', at), sessionId, botId, channelId: idNow(channelId), threadId, postId, ...(payer ? { actor: payer } : {}), ...(caller ? { caller } : {}), ...(bySession ? { bySession } : {}), ...(reply ? { reply } : {}), ...(inner ? { inner } : {}), ...(notice ? { notice } : {}), ...(heard ? { heard: true } : {}), ...(heard && heardTo ? { heardTo } : {}), ...(reaction ? { reaction } : {}), ...(nextAction ? { nextAction: true } : {}), ...(notBefore ? { notBefore } : {}), status: 'pending', at, updatedAt: at };
      data.items.push(item);
      return clone(item);
    }),
    list: ({ sessionId, status, channelId, threadId } = {}) => serial(async () => (await load()).items
      .filter((i) => (!sessionId || i.sessionId === sessionId) && (!status || i.status === status)
        && (!channelId || i.channelId === idNow(channelId)) && (threadId === undefined || i.threadId === threadId))
      .map(clone)),
    mark: (ids, status, extra = {}) => mutate((data) => {
      if (!INBOX_STATUSES.includes(status)) throw new Error(`inbox status must be one of ${INBOX_STATUSES.join(' / ')}: ${status}`);
      const wanted = new Set(ids);
      const changed = [];
      for (const item of data.items) {
        if (!wanted.has(item.id) || (item.status === status && Object.entries(extra).every(([key, value]) => (item[key] ?? null) === (value ?? null)))) continue;
        Object.assign(item, extra, { status, updatedAt: now() });
        changed.push(clone(item));
      }
      return changed;
    }),
    /** inbox.json を、ほかに読み書きさせずに fn が書き換える。終わったら読み直す */
    rewrite: (fn) => serial(async () => { try { return await fn(); } finally { cache = null; } }),
    remove: (ids) => mutate((data) => {
      const wanted = new Set(ids);
      const before = data.items.length;
      data.items = data.items.filter((i) => !wanted.has(i.id));
      return before - data.items.length;
    }),
    recover: (keptIds = []) => mutate((data) => {
      const kept = new Set(keptIds);
      let demoted = 0;
      for (const item of data.items) if (item.status === 'delivering' && !kept.has(item.id)) { item.status = 'unknown'; item.updatedAt = now(); demoted++; }
      return { demoted, sessions: [...new Set(data.items.filter((i) => i.status === 'pending').map((i) => i.sessionId))] };
    }),
  };
}
