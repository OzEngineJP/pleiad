// 使用量の上限で休んでいる bot（「休憩中」）と、休みの間に届いた @ の送信待ち。使うのは core/bots/dispatch.mjs、
// 見せるのは bots.overview の restingUntil。休みは bot ごと（key は bot の id）。
//
// 休みは候補ごとの上限の記録（core/slot-limits.mjs の limitedSlots・heldSlots）と使用量から dispatch が求めた
// 解除の時刻で持つ。一番早く解ける候補の時刻にするのは dispatch の仕事。ここは受け取った時刻を覚えて、過ぎたら捨てるだけ。
// メモリだけでなくファイル（<data>/channels/resting.json）にも書くので、開き直しても休みと送信待ちが残る。
//
//   createResting({ now, onChange, dir }) → Resting
//     rest(bot, resetsAt): number|null        … 上限に当たった。解除の時刻（ms）まで休む。時刻が分からない・過ぎているなら休まない（null）
//     setUntil(bot, ms): number|null          … 解除の時刻を決め直す（候補から求めた一番早い時刻）。過ぎていれば休みを解く
//     until(bot): number|null                 … 休んでいれば解除の時刻
//     placesOf(bot): string[]                 … この休みで知らせを出した場所（`channelId/threadId`）
//     endedPlaces(bot): string[]              … 休みが明けた場所（1 回だけ。「再開しました」を出す）
//     noticeOnce(bot, place): boolean         … 休憩中の @ を、その場所（スレッド・DM）で知らせるのは休憩 1 回につき 1 回。初めてなら true
//     clear(bot, { announce }): boolean      … 休みを解く（announce: false なら「再開しました」を出さない）
//     entries(): { botId, until }[]          … 休んでいる bot（起動のときの見直しに使う）
//     queue({ botId, channelId, threadId, postId }): Waiting   … 休み中に届いた @ を送信待ちにする（同じ投稿は 1 つ）
//     waiting({ botId?, channelId?, threadId? }): Waiting[]    … 送信待ち（保存順）
//     unqueue(ids): Waiting[]                … 送信待ちから外す（外したものを返す）
//     key(bot): string                       … その bot の休みの key
//     stop(): void
//   onChange(botId) … 休み始めた・時刻が変わった・休み終えた（dispatch が botsChanged を出す）
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../atomic-file.mjs';
import { MAX_TIMER_MS } from '../timer-limit.mjs';

const VERSION = 1;
const KEEP_WAITING = 200;

export const restKey = (bot) => bot?.id ?? '';

export function createResting({ now = Date.now, onChange = () => {}, dir = null } = {}) {
  const file = dir ? path.join(dir, 'resting.json') : null;
  /** botId -> { until, places: Set<string> } */
  const bots = new Map();
  /** [{ id, botId, channelId, threadId, postId, at }] */
  let waiting = [];
  const timers = new Map();
  /** botId -> Set<place>: 休みが明けたときに「再開しました」を出す場所（endedPlaces で読んで消す） */
  const ended = new Map();
  let seq = 0;
  let stopped = false;

  // 応急の直し（2026-12-17）: bot は使用量の上限で休まない。前に保存した休みと送信待ちは読まない（古い依頼を実行しない）。
  // rest・setUntil は休みを設定せず null を返し、queue は積まない。休憩の仕組みそのものは後の直しで外す
  const disabled = true;
  function load() {
    if (!file || disabled) return;
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e?.code !== 'ENOENT') console.error('  resting: could not read', file, String(e?.message ?? e));
      return;
    }
    try {
      const data = JSON.parse(raw);
      if (data?.version !== VERSION) { setAside(`unknown version ${JSON.stringify(data?.version)}`); return; }
      for (const [botId, r] of Object.entries(data.bots ?? {})) {
        const until = Number(r?.until);
        if (Number.isFinite(until) && until > now()) bots.set(botId, { until, places: new Set(Array.isArray(r?.places) ? r.places.filter((p) => typeof p === 'string') : []) });
      }
      waiting = (Array.isArray(data.waiting) ? data.waiting : []).filter((w) => w && typeof w.botId === 'string' && typeof w.postId === 'string'
        && typeof w.channelId === 'string').map((w) => ({ ...w, id: String(w.id ?? ''), threadId: w.threadId ?? null, at: Number(w.at) || 0 }));
    } catch (e) { setAside(String(e?.message ?? e)); }
  }

  /** 読めない・知らない版のファイルは、次の保存で上書きする前に脇へ移して残す（送信待ちを黙って失わない） */
  function setAside(why) {
    const kept = `${file}.unreadable`;
    try { fs.renameSync(file, kept); } catch (e) { console.error('  resting: could not set aside', file, String(e?.message ?? e)); return; }
    console.error('  resting: could not use', file, `(${why}); kept as`, kept);
  }

  let saving = Promise.resolve();
  function save() {
    if (!file) return saving;
    const snapshot = {
      version: VERSION,
      bots: Object.fromEntries([...bots].map(([id, r]) => [id, { until: r.until, places: [...r.places] }])),
      waiting: waiting.map((w) => ({ ...w })),
    };
    saving = saving.then(async () => {
      await fsp.mkdir(dir, { recursive: true });
      await writeAtomic(file, JSON.stringify(snapshot, null, 2));
    }).catch((e) => console.error('  resting: could not save', file, String(e?.message ?? e)));
    return saving;
  }

  load();
  for (const id of bots.keys()) arm(id, bots.get(id).until);

  /** 休みを終える（時刻が来た・解いた）。知らせた場所を ended に残す */
  function endRest(botId, announce = true) {
    const rec = bots.get(botId);
    if (!rec) return;
    if (announce && rec.places.size) {
      const set = ended.get(botId) ?? new Set();
      for (const place of rec.places) set.add(place);
      ended.set(botId, set);
    }
    bots.delete(botId);
  }

  /**
   * 時刻が過ぎて休みが明けた（until・entries・タイマーのどれが先に気付いても、ここを通る）。
   * 気付いた人が捨てるだけで知らせないと、休みで待っている知らせ・送信待ちを配り直す出来事（onChange）が起きず、
   * 休みは明けているのに何も届かないままになる（Issue #529）。読む側の中で onChange を呼ばないよう、次の出来事で知らせる
   */
  function expire(botId) {
    endRest(botId);
    clearTimeout(timers.get(botId));
    timers.delete(botId);
    save();
    queueMicrotask(() => { if (!stopped) onChange(botId); });
  }

  function arm(botId, until) {
    clearTimeout(timers.get(botId));
    timers.delete(botId);
    if (stopped) return;
    const timer = setTimeout(() => {
      timers.delete(botId);
      const rec = bots.get(botId);
      if (!rec) return;
      // タイマーは時計（now）より早く鳴ることがある。解く前に時計で確かめ、まだなら掛け直す（取りこぼさない）
      if (rec.until <= now()) expire(botId);
      else arm(botId, rec.until);
    }, Math.min(Math.max(until - now(), 0), MAX_TIMER_MS));
    timer.unref?.();
    timers.set(botId, timer);
  }

  function set(bot, until) {
    const id = restKey(bot);
    if (!id) return null;
    const current = self.until(bot);
    if (!Number.isFinite(until) || until <= now()) {
      if (current != null) self.clear(bot);
      return null;
    }
    if (current === until) return until;
    const rec = bots.get(id) ?? { until, places: new Set() };
    ended.delete(id);
    rec.until = until;
    bots.set(id, rec);
    arm(id, until);
    save();
    onChange(id);
    return until;
  }

  const self = {
    rest(bot, resetsAt) {
      if (disabled) return null;
      if (!Number.isFinite(resetsAt) || resetsAt <= now()) return self.until(bot) ?? null;
      return set(bot, Math.min(resetsAt, self.until(bot) ?? resetsAt));
    },
    setUntil(bot, ms) { return disabled ? null : set(bot, ms); },
    until(bot) {
      const id = restKey(bot);
      const rec = id ? bots.get(id) : null;
      if (!rec) return null;
      if (rec.until <= now()) { expire(id); return null; }
      return rec.until;
    },
    placesOf(bot) { const rec = bots.get(restKey(bot)); return rec ? [...rec.places] : []; },
    /** 休みが明けた場所（`channelId/threadId`。知らせを出した所）を 1 回だけ返す */
    endedPlaces(bot) {
      const id = restKey(bot);
      const set = ended.get(id);
      if (!set) return [];
      ended.delete(id);
      return [...set];
    },
    noticeOnce(bot, place) {
      if (!self.until(bot)) return false;
      const rec = bots.get(restKey(bot));
      if (rec.places.has(place)) return false;
      rec.places.add(place);
      save();
      return true;
    },
    clear(bot, { announce = true } = {}) {
      const id = restKey(bot);
      if (!bots.has(id)) return false;
      endRest(id, announce);
      clearTimeout(timers.get(id));
      timers.delete(id);
      save();
      onChange(id);
      return true;
    },
    entries() {
      const at = now(), out = [];
      for (const [botId, rec] of [...bots]) {
        if (rec.until > at) out.push({ botId, until: rec.until });
        else expire(botId);
      }
      return out;
    },
    queue({ botId, channelId, threadId = null, postId, ...extra }) {
      const found = waiting.find((w) => w.botId === botId && w.postId === postId);
      if (found) return { ...found };
      const at = now();
      const item = { id: `rq_${at.toString(36)}_${++seq}`, botId, channelId, threadId, postId, at, ...extra };
      if (disabled) return { ...item };
      waiting.push(item);
      if (waiting.length > KEEP_WAITING) waiting = waiting.slice(-KEEP_WAITING);
      save();
      return { ...item };
    },
    waiting({ botId, channelId, threadId } = {}) {
      return waiting.filter((w) => (!botId || w.botId === botId) && (!channelId || w.channelId === channelId)
        && (threadId === undefined || w.threadId === threadId)).map((w) => ({ ...w }));
    },
    unqueue(ids) {
      const wanted = new Set(ids), out = waiting.filter((w) => wanted.has(w.id));
      if (!out.length) return [];
      waiting = waiting.filter((w) => !wanted.has(w.id));
      save();
      return out.map((w) => ({ ...w }));
    },
    key: restKey,
    flush: () => saving,
    stop() { stopped = true; for (const t of timers.values()) clearTimeout(t); timers.clear(); },
  };
  return self;
}
