// ルーティンの出し入れ。定義の正本は中継側（relay/items/contract.mjs の `routine`）で、ここは写しから同期で読む。
// 最後に動いた時刻（last）と、予定を数え始める時刻（armedAt）は、動かすホストの <data>/routines.host.json に置く。
// 返すのは 2 つを重ねた Routine（形の正本は core/channels/types.mjs）。
//
//   createRoutineStore({ dataDir, places, hostId }) → RoutineStore
//     load(): Promise<void>               … このホストに残す物を読む。読めなければ RoutineStoreError を投げ、以後の書き込みも断る
//     list(): Routine[]・get(id): Routine|null・isOwn(routine) … このホストが動かすルーティンか
//     put(routine, workspaceId) / update(id, fn) / remove(id)   … 定義を正本へ書く
//     adopt(id, at?) / fired(id, at) / setLast(id, fn) / forget(id) … このホストに残す物だけを変える
//
// last の任意の欄: postId（その実行の根の投稿。Pleiad が止まって終わりを記録できなかった実行を、起動時に stopped にするのに使う）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../atomic-file.mjs';
import { APPROVAL_TIMEOUT_DEFAULT_MIN, APPROVAL_TIMEOUT_MAX_MIN } from '../execution-limits.mjs';
import { isAuthor, POST_STATES } from '../channels/types.mjs';
import { validateTrigger, TriggerError } from '../../web/channels/routine-schedule.mjs';

export const ROUTINES_VERSION = 1;
// 承認待ちの既定・最大（分）は core/execution-limits.mjs の台帳
export { APPROVAL_TIMEOUT_DEFAULT_MIN, APPROVAL_TIMEOUT_MAX_MIN };
export const NAME_MAX = 80;
/** ルーティンの実行の知らせ（受信箱・この PC・スマホ）の出し方。all = 毎回、attention = 要確認・失敗・あなた待ち・@あなただけ、off = あなた待ちだけ。既定は all */
export const ROUTINE_NOTIFY = Object.freeze(['all', 'attention', 'off']);
export const ROUTINE_NOTIFY_DEFAULT = 'all';
export const PROMPT_MAX = 12000;
const TRANSIENT_READ = new Set(['EBUSY', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE']);
const READ_RETRIES = [60, 200, 500];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** code は ROUTINES_CORRUPT・ROUTINES_UNSUPPORTED_VERSION・ROUTINES_UNREADABLE（読めない）／ ROUTINE_NOT_FOUND・ROUTINE_INVALID（操作の失敗。ops が OpError にする） */
export class RoutineStoreError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = 'RoutineStoreError'; this.code = code; Object.assign(this, extra); }
}

const str = (v, d = '') => (typeof v === 'string' ? v : d);

/** 名前・指示・待つ時間の検査。問題があれば理由の文（英語の短い説明。ops が INVALID の detail に使う）、無ければ null */
export function nameProblem(name) {
  if (typeof name !== 'string' || !name.trim()) return 'name: required';
  if (/[\r\n]/.test(name)) return 'name: must be a single line';
  if ([...name.trim()].length > NAME_MAX) return `name: at most ${NAME_MAX} characters`;
  return null;
}
export const promptProblem = (prompt) => (typeof prompt !== 'string' || !prompt.trim() ? 'prompt: required'
  : [...prompt].length > PROMPT_MAX ? `prompt: at most ${PROMPT_MAX} characters` : null);
export const timeoutProblem = (min) => (Number.isInteger(min) && min >= 1 && min <= APPROVAL_TIMEOUT_MAX_MIN ? null : `approvalTimeoutMin: an integer 1-${APPROVAL_TIMEOUT_MAX_MIN}`);

function normalizeLast(last) {
  if (!last || typeof last !== 'object' || !Number.isFinite(last.at) || typeof last.runId !== 'string') return undefined;
  return {
    at: last.at, runId: last.runId, state: POST_STATES.includes(last.state) ? last.state : 'stopped',
    ...(typeof last.postId === 'string' && last.postId ? { postId: last.postId } : {}),
  };
}

/** 読んだ 1 件を Routine の形に整える。必須の欄が足りない・トリガが読めないものは null（読み込まず、ログへ出す） */
export function normalizeRoutine(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !raw.id || nameProblem(raw.name) || typeof raw.botId !== 'string' || !raw.botId
    || typeof raw.channelId !== 'string' || !raw.channelId || promptProblem(raw.prompt)) return null;
  let trigger;
  try { trigger = validateTrigger(raw.trigger); } catch (e) { if (e instanceof TriggerError) return null; throw e; }
  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : now;
  const last = normalizeLast(raw.last);
  return {
    id: raw.id, name: raw.name.trim(), botId: raw.botId, channelId: raw.channelId, hostId: str(raw.hostId), prompt: raw.prompt, trigger,
    mode: str(raw.mode),
    approvalTimeoutMin: timeoutProblem(raw.approvalTimeoutMin) ? APPROVAL_TIMEOUT_DEFAULT_MIN : raw.approvalTimeoutMin,
    notify: ROUTINE_NOTIFY.includes(raw.notify) ? raw.notify : ROUTINE_NOTIFY_DEFAULT,
    paused: raw.paused === true,
    createdBy: isAuthor(raw.createdBy) ? raw.createdBy : { kind: 'human' },
    createdAt,
    ...(Number.isFinite(raw.movedAt) ? { movedAt: raw.movedAt } : {}),
    ...(Number.isFinite(raw.armedAt) ? { armedAt: raw.armedAt } : {}),
    ...(last ? { last } : {}),
  };
}

async function readRows(file) {
  const name = path.basename(file);
  let text;
  for (let attempt = 0; ; attempt++) {
    try { text = await fs.readFile(file, 'utf8'); break; }
    catch (e) {
      if (e.code === 'ENOENT') return null;
      if (TRANSIENT_READ.has(e.code) && attempt < READ_RETRIES.length) { await wait(READ_RETRIES[attempt]); continue; }
      // 読めなかっただけで「0 件」と見なさない（次の保存で空で上書きしてしまう）。読み直すには再起動する
      throw new RoutineStoreError('ROUTINES_UNREADABLE', `${name} could not be read (${e.code ?? e.message}); check whether another program has it open: ${file}`);
    }
  }
  let data;
  try { data = JSON.parse(text); }
  catch { throw new RoutineStoreError('ROUTINES_CORRUPT', `${name} is not valid JSON: ${file}`); }
  if (data?.version !== ROUTINES_VERSION || !data.routines || typeof data.routines !== 'object') {
    throw new RoutineStoreError('ROUTINES_UNSUPPORTED_VERSION', `${name} has an unsupported version (${data?.version}): ${file}`);
  }
  return data;
}

/** 前の形のファイル（routines.json）のルーティン。無ければ [] */
export async function readOldRoutines(dataDir) {
  const rows = (await readRows(path.join(dataDir, 'routines.json')))?.routines;
  if (!Array.isArray(rows)) return [];
  const routines = rows.map((r) => normalizeRoutine(r)).filter(Boolean);
  if (routines.length < rows.length) console.error(`  routines: ${rows.length - routines.length} row(s) of routines.json could not be read and were dropped`);
  return routines;
}

const PLACE_FIELDS = ['name', 'botId', 'channelId', 'hostId', 'prompt', 'trigger', 'mode', 'approvalTimeoutMin', 'notify', 'paused', 'createdBy', 'createdAt', 'movedAt'];
/** 正本に置く欄だけ @returns {import('../../relay/items/contract.mjs').RoutineData} */
export const placeRoutine = (routine) => Object.fromEntries(PLACE_FIELDS.filter((key) => routine[key] !== undefined).map((key) => [key, routine[key]]));
/** 予定の数え始めを決める中身。変わったら、変える前の予定で「取りこぼし」を数えないよう、数え直す */
const scheduleOf = (routine) => JSON.stringify([routine.trigger, routine.paused]);

/**
 * @param {{ dataDir: string, hostId: string,
 *   isThisHost?: (id: string) => boolean,   // 画面やほかのホストが、このホストを指して使う id か（リモートを有効にした直後は hostId と違う）
 *   places: { of: (workspaceId: string|null) => object, all: (kind: string) => { workspaceId: string|null, id: string, rev: number, data: object }[] } }} o
 */
export function createRoutineStore({ dataDir, places, hostId: ownId, isThisHost = (id) => id === ownId }) {
  const file = path.join(dataDir, 'routines.host.json');
  // このホストの id。変わった時は、正本の行を付け替える（rehost）までは前の id のまま動く（core/bots/store.mjs と同じ）
  let hostId = ownId;
  let local = {};               // ルーティンの id → { armedAt?, last?, schedule }
  let loaded = false;           // まだなら、書き込みは先に読む（読む前に書くと、ファイルの既存の行を消す）
  let broken = null;            // 読めなかった理由（RoutineStoreError）。立っている間は書かない
  let queue = Promise.resolve();
  const serial = (fn) => { const task = queue.catch(() => {}).then(fn); queue = task; return task; };

  async function load() {
    try {
      const saved = await readRows(file);
      hostId = saved?.hostId ?? ownId;
      // 初めて開く時だけ、前の形のファイルからこのホストに残す物を取る
      const old = saved ? [] : await readOldRoutines(dataDir);
      local = saved?.routines ?? Object.fromEntries(old.map((r) => [r.id, { armedAt: r.armedAt ?? r.createdAt, ...(r.last ? { last: r.last } : {}), schedule: scheduleOf(r) }]));
      broken = null;
      loaded = true;
      if (old.length) await save();
    } catch (e) {
      if (e instanceof RoutineStoreError) broken = e;
      throw e;
    }
  }
  const save = () => writeAtomic(file, `${JSON.stringify({ version: ROUTINES_VERSION, hostId, routines: local }, null, 2)}\n`);

  const view = ({ id, data }) => normalizeRoutine({ ...data, id, armedAt: local[id]?.armedAt, last: local[id]?.last });
  const items = () => places.all('routine');
  const find = (id) => items().find((item) => item.id === id);
  const get = (id) => { const item = find(id); return item ? view(item) : null; };
  const missing = (id) => new RoutineStoreError('ROUTINE_NOT_FOUND', `no such routine: ${id}`, { id });
  const isOwn = (routine) => routine.hostId === hostId || isThisHost(routine.hostId);

  /** このホストに残す欄を変える。fn(今の欄) が null を返したら書かない */
  const setLocal = (id, fn) => serial(async () => {
    if (!loaded && !broken) await load();
    if (broken) throw broken;
    const before = local;
    const { [id]: now, ...rest } = local;
    const next = fn(now);
    if (next === null) return get(id);
    local = next ? { ...rest, [id]: next } : rest;
    try { await fs.mkdir(dataDir, { recursive: true }); await save(); } catch (e) { local = before; throw e; }
    return get(id);
  });

  return {
    file,
    get problem() { return broken; },
    load: () => serial(load),
    /** このホストの id が変わっていたら、このホストが動かすルーティンを今の id へ付け替える */
    async rehost() {
      const from = hostId;
      if (broken || from === ownId) return;
      for (const workspaceId of new Set(items().map((item) => item.workspaceId))) {
        const build = (mirror) => mirror.list('routine').filter(({ data }) => data.hostId === from).map(({ id, data }) => mirror.change('routine', id, { ...data, hostId: ownId }));
        const mirror = places.of(workspaceId);
        if (build(mirror).length) await mirror.write(build);
      }
      await serial(async () => {
        hostId = ownId;
        try { await save(); } catch (e) { hostId = from; throw e; }
      });
    },
    list: () => items().map(view).filter(Boolean),
    get,
    isOwn,
    async put(routine, workspaceId) {
      if (broken) throw broken;
      const next = normalizeRoutine({ ...routine, hostId }, routine?.createdAt);
      if (!next) throw new RoutineStoreError('ROUTINE_INVALID', 'routine is missing a required field or has an unreadable trigger');
      await places.of(workspaceId).write((mirror) => [mirror.change('routine', next.id, placeRoutine(next))]);
      return get(next.id);
    },
    /** 定義を変える。fn(今の写し) が null を返したら書かない。食い違えば読み直して fn をもう一度呼ぶ */
    async update(id, fn) {
      if (broken) throw broken;
      const item = find(id);
      if (!item) throw missing(id);
      const mirror = places.of(item.workspaceId);
      const build = () => {
        const now = mirror.get('routine', id);
        if (!now) throw missing(id);
        const current = view(now);
        const changed = fn(structuredClone(current));
        if (!changed) return [];
        const next = normalizeRoutine(changed, current.createdAt);
        if (!next || next.id !== id) throw new RoutineStoreError('ROUTINE_INVALID', 'update must keep a valid routine with the same id');
        return [mirror.change('routine', id, { ...now.data, ...placeRoutine(next) })];
      };
      if (build().length) await mirror.write(build);
      return get(id);
    },
    /** 予定の中身が、このホストが最後に数え始めた時から変わっていれば、at（無ければ定義が変わった時刻）から数え直す */
    adopt(id, at) {
      const item = find(id);
      const schedule = item && scheduleOf(item.data);
      return setLocal(id, (now) => (!item ? undefined : now?.schedule === schedule ? null : { ...now, armedAt: at ?? Math.min(item.rev, Date.now()), schedule }));
    },
    /** 発火した時刻を、数え始めにする */
    fired: (id, at) => setLocal(id, (now) => ({ ...now, armedAt: at })),
    /** 最後の実行。fn(今の last) が null を返したら書かない */
    setLast: (id, fn) => setLocal(id, (now) => { const last = fn(now?.last); return last && { ...now, last }; }),
    forget: (id) => (local[id] ? setLocal(id, () => undefined) : null),
    async remove(id) {
      if (broken) throw broken;
      const item = find(id);
      if (!item) return;
      await places.of(item.workspaceId).write((mirror) => [mirror.change('routine', id, null)]);
    },
  };
}
