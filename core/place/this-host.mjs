// 正本（core/place/）の中で、このホストを指す id。物に付ける印（bot のメインのホスト・ルーティンを動かすホスト・記憶と ToDo の印など）は、どれもここから取る。
//
// id はホストの鍵から決まり、鍵はログインする人ごとに違う。だから動いている間に変わる: 初めてログインした・人が替わった・鍵を作り直した。
// 覚えるファイル（<data>/place-host.json）は、人（uid。ログインしたことが無ければ ''）ごとに今の id を持つ。
//   同じ人のまま id が変わった   … 印を前の id から今の id へ付け替える
//   人が替わった                 … 付け替えない（前の人の物は、前の人の id のまま）。元の人に戻れば、id も元に戻る
//   初めてログインした           … それまでの鍵を引き継ぐ人なので、'' と同じ人として扱う（core/remote/）
//
// 鍵とログインは、起動の途中では読めない（デスクトップ版の鍵は、待ち受けの後につながる main が開く）。読めるまでは最後に使っていた人の id のままで、
// ファイルも書かない。前の版から上げた最初の起動は覚えた id が無いので、stableId で始めて、読めた時に付け替える。
//
// id は先に替え、付け替えはその後にする（以後の書き込みが古い印にならない）。付け替えが済むまでの前の id は `was` に残し、このホストと数える。
// つながらない所は、つながるまで残して試す。チームで書けないと断られた所は、そこで諦める（古い印の物は、ほかのホストの物として残る）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { botHostId } from '../../relay/items/contract.mjs';
import { writeAtomic } from '../atomic-file.mjs';
import { NONE, PC } from './index.mjs';

export const THIS_HOST_FILE = 'place-host.json';
const VERSION = 1;
const RETRY_MS = 60_000;

/** 記憶とその履歴の中身。履歴は、変える前後の記憶も持つ */
function remembered(data, old, id) {
  const kept = Object.entries(data).filter(([key, value]) => ['entry', 'before', 'after'].includes(key) && old(value?.h));
  return { ...data, h: id, ...Object.fromEntries(kept.map(([key, value]) => [key, { ...value, h: id }])) };
}

/** 移行後に PC に残した物と、書き込み先の物で同じ印を付ける。 */
export function withHostMark(item, old, id) {
  const { kind, data } = item;
  if (kind === 'bot' && old(data.usualHostId)) return { ...item, data: { ...data, usualHostId: id } };
  if ((kind === 'routine' || kind === 'bot_host') && old(data.hostId)) {
    return { ...item, id: kind === 'bot_host' ? botHostId(data.botId, id) : item.id, data: { ...data, hostId: id } };
  }
  if (kind === 'todo') {
    const followUp = data.external?.followUp, thread = old(followUp?.threadHostId);
    if (thread || old(data.h)) return { ...item, data: {
      ...data, ...(old(data.h) ? { h: id } : {}), ...(thread ? { external: { ...data.external, followUp: { ...followUp, threadHostId: id } } } : {}),
    } };
  }
  if (['memory', 'memory_log', 'memory_use'].includes(kind) && old(data.h)) return { ...item, data: remembered(data, old, id) };
  return item;
}

/** 前の id（was。新しい物ほど後ろ）の印を、今の id へ付け替える書き込み */
function renamed(mirror, was, id) {
  const old = mark => was.includes(mark);
  const rows = mirror.list('bot_host').filter(({ data }) => old(data.hostId)).sort((a, b) => was.indexOf(a.data.hostId) - was.indexOf(b.data.hostId));
  // 今の id の行がもうあれば、そちらが新しい
  const hosts = new Map(rows.filter(({ data }) => !mirror.get('bot_host', botHostId(data.botId, id))).map(({ data }) => [data.botId, data]));
  return [
    ...rows.map(row => mirror.change('bot_host', row.id, null)),
    ...[...hosts].map(([botId, data]) => mirror.change('bot_host', botHostId(botId, id), { ...data, hostId: id })),
    ...['bot', 'routine', 'memory', 'memory_log', 'memory_use', 'todo'].flatMap(kind => mirror.list(kind).flatMap(row => {
      const marked = withHostMark({ kind, ...row }, old, id);
      return marked.data === row.data ? [] : [mirror.change(kind, row.id, marked.data)];
    })),
  ];
}

const markers = one => ({ hostId: () => one().id, isThisHost: id => Boolean(id) && (id === one().id || one().was.includes(id)) });

/** 最後に使っていた人の id。ファイルが無い・読めなければ null */
export const savedHostId = async dataDir => thisHostIn(await fs.readFile(path.join(dataDir, THIS_HOST_FILE), 'utf8').catch(() => null)).hostId();

/** 止まっているホストのファイルから読む（core/stopped-read/） @param {string|null} text ファイルの中身。無ければ null */
export function thisHostIn(text) {
  let saved = null;
  try { saved = JSON.parse(text); } catch { /* 壊れていれば、無いのと同じ */ }
  const one = saved?.people[saved.now] ?? { id: null, was: [] };
  return markers(() => one);
}

/**
 * @param {object} o
 * @param {string} o.dataDir
 * @param {Awaited<ReturnType<import('./index.mjs').openPlaces>>} o.places
 * @param {() => string|null|undefined} o.person 今の鍵を使っている人の uid。ログインしたことが無ければ null、保管してあるログインをまだ読めていなければ undefined
 * @param {() => Promise<string|null>} o.keyId その人の鍵の id。鍵がまだ無ければ null、読めなければ投げる。読めるまで待ってもよい（follow だけが待つ）
 * @param {string|null} o.stableId 鍵が無い間の id
 * @param {() => boolean} [o.ready] 組織の置き場（この PC の中を除く）に、今の id で書けるか。このホストの登録が済むまで書けない
 * @param {(line: string) => void} [o.log] 物の題・名前や id は渡さない
 * @returns 鍵を待たずに返る。最初の follow までは、最後に使っていた人の id
 */
export async function openThisHost({ dataDir, places, person, keyId, stableId, ready = () => true, log = () => {}, retryMs = RETRY_MS }) {
  const file = path.join(dataDir, THIS_HOST_FILE);
  const listeners = new Set();
  let people = {};                    // uid → { id, was }
  let now = { id: stableId, was: [] };   // 読む前は、覚えている最後の人
  let tail = Promise.resolve(), sweeping = Promise.resolve(), saving = Promise.resolve();
  let timer = null, closed = false, unreadable = null, unsaved = false;
  let refused = new Set();            // 断られたワークスペース（null は個人）。id が変わるまで試さない

  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    now = saved.people[saved.now] ?? now;
    people = saved.people;
  } catch (error) { if (error.code !== 'ENOENT') log(`could not read ${THIS_HOST_FILE} (${error.code ?? error.name})`); }

  /** 鍵を読む間に人が替わったら、読み直す */
  async function read() {
    for (;;) {
      const uid = person();
      if (uid === undefined) return null;
      let id;
      try { id = await keyId() ?? stableId; unreadable = null; } catch (error) {
        const code = error?.code ?? error?.name;
        if (code !== unreadable) log(`could not read the host key (${code})`);
        unreadable = code;
      }
      if (person() === uid) return { uid: uid ?? '', id };
    }
  }

  async function save(uid, one) {
    // 初めてログインした人が '' を引き継いだら、'' はもう誰でもない
    const { '': _none, ...rest } = people;
    people = { ...(uid ? rest : people), [uid]: one };
    now = one;
    saving = writeAtomic(file, `${JSON.stringify({ version: VERSION, now: uid, people })}\n`).then(() => { unsaved = false; }, (error) => {
      log(`could not save ${THIS_HOST_FILE} (${error?.code ?? error?.name})`);
      unsaved = true;
      retryLater();
    });
    await saving;
    for (const listener of listeners) listener();
  }

  function retryLater() {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => { void follow(); }, retryMs);
    timer.unref?.();
  }

  /** 今の鍵の id にする */
  const advance = () => {
    const run = tail.then(async () => {
      const found = await read();
      if (!found || closed) return;
      const { uid } = found, known = people[uid] ?? (Object.keys(people).some(Boolean) ? undefined : now);
      if (known === now && found.id === undefined) return;   // 鍵を読めないだけ
      const id = found.id ?? known?.id ?? stableId;
      if (known === now && known.id === id && people[uid] && !unsaved) return;
      refused = new Set();
      await save(uid, { id, was: known ? [...new Set([...known.was, known.id])].filter(old => old !== id) : [] });
    });
    tail = run.catch(() => {});
    return run;
  };

  /** 残っている前の印を付け替える */
  async function sweep() {
    const one = now;
    if (!one.was.length || closed) return;
    let done = true;
    for (const workspaceId of places.workspaces()) {
      const view = places.of(workspaceId);
      // PC の残件だけ先に読み替える。権限のない物を Plus に書き戻さない。
      const mirror = view.forHost?.(one.id) ?? view;
      if (refused.has(workspaceId)) continue;
      if (!mirror.online || mirror.key === NONE || (workspaceId !== null && mirror.key !== PC && !ready())) { done = false; continue; }
      const build = at => (now === one ? renamed(at, one.was, one.id) : []);
      try { if (build(mirror).length) await mirror.write(build); } catch (error) {
        if (now !== one) return;
        log(`could not move the marks to the new host id in ${workspaceId === null ? 'the personal place' : 'a team place'} (${error?.code ?? error?.name})`);
        if (error?.code === 'FORBIDDEN') refused.add(workspaceId); else done = false;
      }
      if (now !== one || closed) return;   // 途中で変わった。変えた側が、もう一度付け替える
    }
    if (done) {
      const run = tail.then(() => (now === one ? save(Object.keys(people).find(uid => people[uid] === one), { id: one.id, was: [] }) : undefined));
      tail = run.catch(() => {});
      return run;
    }
    retryLater();
  }
  const settle = () => { sweeping = sweeping.then(sweep).catch(error => log(`could not move the marks (${error?.code ?? error?.name})`)); return sweeping; };
  async function follow() { await advance(); await settle(); }

  return {
    ...markers(() => now),
    /** 鍵・人・登録が変わったかもしれない時に呼ぶ。何度呼んでもよい。返る約束は、付け替えを試し終えた時 */
    follow,
    /** このホストの id か、このホストと数える id が変わった @param {() => void} listener 返り値でやめる */
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async close() {
      closed = true;
      clearTimeout(timer);
      await saving;   // 鍵を待っている follow は待たない
    },
  };
}
