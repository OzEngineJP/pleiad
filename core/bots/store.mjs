// bot の定義の保存（<data>/bots.json。`{ version: 1, bots: Bot[] }`）。形の正本は core/channels/types.mjs の Bot。
// 保存は core/atomic-file.mjs の writeAtomic、書き込みは全体で 1 本の直列化キュー。読めない版・壊れた JSON は読み込まずに止める
// （`BotStoreError`。上書きして消さない。hooks.json の parseConfig と同じ方針）。
// bot の workspaceId は bots.json の行と、隣の bots.workspaces.json の控えの両方に持つ（旧版の書き直しで消えても戻す）。
//
//   createBotStore({ file }) → BotStore
//     load(): Promise<void>                … 読む（無ければ空）。読めなければ BotStoreError を投げ、以後の書き込みも断る
//     list(): Bot[]・get(id): Bot|null・byName(name): Bot|null（名前は nameKey で比べる）
//     put(bot): Promise<Bot>               … 追加か置き換え（id で）
//     update(id, fn): Promise<Bot>         … fn(現在の bot の写し) が返した bot で置き換える。直列化の中で読み直すので、競合しない
//     seedMemory(memory): Promise<number>  … 記憶の自動整理の設定（memory）を持たずに読んだ bot へ、全体の設定の写しを入れる（1 回だけ）。入れた数を返す
//     remove(id): Promise<Bot|null>
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../atomic-file.mjs';
import { EMOJI_RE } from '../../web/emoji.mjs';
import { validateBotRouting } from './routing.mjs';

export const BOTS_VERSION = 1;
export const BOT_COLOR_COUNT = 8;
// ウイルス対策などが一時的に開いている間の読み取りの失敗（再試行で通ることが多い）
const TRANSIENT_READ = new Set(['EBUSY', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE']);
const READ_RETRIES = [60, 200, 500];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** code は BOTS_CORRUPT・BOTS_UNSUPPORTED_VERSION・BOTS_UNREADABLE（読めない。読み取りの失敗も含む）／ BOT_NOT_FOUND・BOT_NAME_TAKEN・BOT_INVALID・INVALID（操作の失敗。ops が OpError にする） */
export class BotStoreError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = 'BotStoreError'; this.code = code; Object.assign(this, extra); }
}

/** 名前の比較キー（NFKC・大小を区別しない。@ の解析と同じ規則）。名前はチャンネルを通して一意 */
export const nameKey = (name) => String(name ?? '').normalize('NFKC').trim().toLowerCase();

/** 呼びかけと集団宛ての語は bot の名前にできない */
export const RESERVED_NAMES = Object.freeze(['you', 'あなた', 'here', 'everyone']);   // i18n-ignore: @ の解析が受ける語（名前の予約。表示しない）
export const NAME_MAX = 32;
// 空白・@・タグの記号・文の区切りは、@ の解析（名前の後ろは空白・句読点・行末）と食い違うので名前に入れない
const NAME_RX = /^[^\s@<>"'`.,;:!?、。，．！？：；()（）[\]{}「」『』]+$/u;
export const PERSONA_MAX_CHARS = 6000;   // 人格は 1.5k トークンまで（estimateTokens の上限の目安。日本語は 1 字 ≒ 1 トークン弱なので字数でも抑える）
export const FOLDERS_MAX = 20;
/** 心拍の間隔（分）。既定 10。下限 5 はコードで持つ（bot が決めても 5 分より短くしない） */
export const PULSE_MIN_MINUTES = 5;
export const PULSE_MAX_MINUTES = 60;
export const PULSE_DEFAULT_MINUTES = 10;

const oneEmoji = (s) => { const m = String(s ?? '').match(EMOJI_RE); return Boolean(m) && m.length === 1 && m[0] === s; };

/** 名前の検査。問題があれば理由の文（英語の短い説明。画面・ops が INVALID の detail に使う）、無ければ null */
export function nameProblem(name) {
  if (typeof name !== 'string' || !name.trim()) return 'name: required';
  if (name !== name.trim()) return 'name: must not start or end with a space';
  if ([...name].length > NAME_MAX) return `name: at most ${NAME_MAX} characters`;
  if (!NAME_RX.test(name)) return 'name: must not contain spaces, @, quotes, brackets or sentence punctuation';
  if (RESERVED_NAMES.includes(nameKey(name))) return 'name: reserved';
  return null;
}
export const iconProblem = (icon) => (icon === '' || oneEmoji(icon) ? null : 'icon: empty or a single emoji');
export const colorValue = (color) => (Number.isInteger(color) && color >= 1 && color <= BOT_COLOR_COUNT ? color : null);
export const colorProblem = (color) => (colorValue(color) ? null : `color: integer 1-${BOT_COLOR_COUNT}`);
export const personaProblem = (persona) => (typeof persona !== 'string' ? 'persona: string'
  : [...persona].length > PERSONA_MAX_CHARS ? `persona: at most ${PERSONA_MAX_CHARS} characters` : null);

const str = (v, d = '') => (typeof v === 'string' ? v : d);
const num = (v, d) => (Number.isFinite(v) ? v : d);

/** 心拍の設定を整える。on は true のときだけ（既定は止めたまま）。間隔は 5〜60 分に丸める */
export function normalizePulse(raw) {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const every = Math.round(num(p.everyMin, PULSE_DEFAULT_MINUTES));
  return { on: p.on !== false, everyMin: Math.min(PULSE_MAX_MINUTES, Math.max(PULSE_MIN_MINUTES, every)), backend: str(p.backend), model: str(p.model), channelId: str(p.channelId) };
}

/** 記憶の自動整理の既定の時刻 */
export const MEMORY_LEARN_DEFAULT_AT = '02:00';
const TIME_RX = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * 記憶の自動整理の設定を整える（bot ごと。以前は全体の設定だった memoryAutoLearn・memoryLearnPaused・memoryLearnAt・memoryLearnBackend）。
 * autoLearn・paused は true のときだけ（既定は止めたまま）。at は HH:MM（読めなければ既定）、backend は整理に使うエージェント（'' = 会話の既定）。
 * since は autoLearn を入れた時刻（ms。入れ直すたびに替わる世代の目印。夜の整理の世代は学習全体で 1 つ（動いている bot の since の最大）で、
 * 読む発言の範囲は直近の一定期間。since より前に静かになったスレッドは追いかけない判定にだけ使う）
 */
export function normalizeBotMemory(raw) {
  const m = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return { autoLearn: m.autoLearn === true, paused: m.paused === true, at: TIME_RX.test(m.at ?? '') ? m.at : MEMORY_LEARN_DEFAULT_AT,
    backend: str(m.backend), since: Number.isFinite(m.since) && m.since > 0 ? m.since : 0 };
}

/** フォルダーの並び（先頭が既定の作業場所）。パスの重複（区切り・末尾の / ・Windows の大小）は先のものを残す */
export function normalizeFolders(list) {
  const seen = new Set(), out = [];
  for (const f of Array.isArray(list) ? list : []) {
    const p = typeof f === 'string' ? f : f?.path;
    if (typeof p !== 'string' || !p.trim()) continue;
    const key = folderKey(p);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: p.trim(), access: f?.access === 'ro' ? 'ro' : 'rw' });
  }
  return out.slice(0, FOLDERS_MAX);
}
/** パスの比較キー。Windows は大小を区別せず、区切りと末尾の区切りを揃える */
export function folderKey(p) {
  let s = path.normalize(String(p).trim());
  if (s.length > 1) s = s.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

/** 読んだ 1 件を Bot の形に整える（足りない欄は既定、知らない欄は捨てる）。id と name が無ければ null */
export function normalizeBot(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string' || !raw.name) return null;
  const routing = raw.routing ? validateBotRouting(raw.routing) : null;
  return {
    id: raw.id, name: raw.name, icon: str(raw.icon), iconImage: str(raw.iconImage), persona: str(raw.persona),
    // 顔の色（1〜8。無い行は load が作った順に補う。色だけを選べ、絵文字・画像は残っていても画面では読まない）
    color: colorValue(raw.color),
    backend: str(raw.backend), model: str(raw.model), effort: str(raw.effort), mode: str(raw.mode),
    // bot のエージェントのアカウントの id（'' = ログイン中のアカウント）。人だけが bots.setAccount で変える。capabilities.accounts を持たない backend では使わない
    account: str(raw.account),
    // bot のエージェントの互換の接続先の id（'' = 公式）。account と同じく人だけが bots.setAccount で変える。接続先を選べない backend では使わない。
    // 古い bots.json には無いので、足りなければ ''（版は上げない）
    endpoint: str(raw.endpoint),
    ...(routing ? { routing } : {}),
    folders: normalizeFolders(raw.folders),
    sendToOthers: raw.sendToOthers !== false,
    pulse: normalizePulse(raw.pulse),
    // 記憶の自動整理（古い版が bots.json を書き直すと消える。そのときは止めたまま）
    memory: normalizeBotMemory(raw.memory),
    dmChannelId: str(raw.dmChannelId), dmSessionId: typeof raw.dmSessionId === 'string' && raw.dmSessionId ? raw.dmSessionId : null,
    createdAt: num(raw.createdAt, now), updatedAt: num(raw.updatedAt, num(raw.createdAt, now)),
    // 組み込みの bot（チャンネルのスレッドの「bot なし」。人格・記憶・心拍を持たず、名前で呼べない）
    ...(raw.plain === true ? { plain: true } : {}),
    ...(raw.deletionPending === true ? { deletionPending: true } : {}),
    // 属するワークスペース（Plus の tenant の id）。無ければ個人。古い版が書き直すと消えるので、
    // 隣の bots.workspaces.json にも控え、読むときに戻す（createBotStore の load）
    ...(typeof raw.dmCreatorUid === 'string' && raw.dmCreatorUid ? { dmCreatorUid: raw.dmCreatorUid } : {}),
    ...(typeof raw.workspaceId === 'string' && raw.workspaceId ? { workspaceId: raw.workspaceId } : {}),
  };
}

export function createBotStore({ file, readOnly = false, readFile = null } = {}) {
  if (!file) throw new Error('createBotStore: file is required');
  const readText = (target) => (readFile ? readFile(target, 'index') : fs.readFile(target, 'utf8'));
  const refuseWrite = () => { if (readOnly) throw new Error('bot store is read-only'); };
  let bots = [];
  let loaded = false;           // load() が一度成功したか。まだなら、書き込みは先に読む（読む前に書くと、ファイルの既存の行を消す）
  let broken = null;            // 読めなかった理由（BotStoreError）。立っている間は書かない
  let unseeded = new Set();     // 読んだとき memory（記憶の自動整理の設定）を持たなかった bot の id
  const seededMarker = path.join(path.dirname(file), 'bots.memory-seeded');   // 全体の設定を bot へ写し終えた印（bots.json の外。旧版が bots.json を書き直しても残る）
  // bot の workspaceId の控え（`{ version: 1, bots: { [botId]: workspaceId } }`）。bots.json の外に置くのは、旧版が bots.json を
  // 書き直すと normalizeBot に無い欄が消えるため。読むとき、workspaceId の無い行へ控えから戻す。控えが読めなければ戻さない（個人のまま）
  const workspaceFile = path.join(path.dirname(file), 'bots.workspaces.json');
  let workspaceSaved = '';      // 最後に書いた（読んだ）控えの中身。同じなら書かない
  const workspaceMap = () => Object.fromEntries(bots.filter((b) => b.workspaceId).map((b) => [b.id, b.workspaceId]));
  const saveWorkspaces = async () => {
    const map = workspaceMap();
    const text = JSON.stringify(map);
    if (text === workspaceSaved) return;
    try {
      if (!Object.keys(map).length) await fs.rm(workspaceFile, { force: true });
      else await writeAtomic(workspaceFile, `${JSON.stringify({ version: 1, bots: map }, null, 2)}\n`);
      workspaceSaved = text;
    } catch (e) { console.error(`  bots: could not save the bot workspaces (${e.code ?? e.message}): ${workspaceFile}`); }
  };
  // 控えが読めなかった（無い以外の失敗）間は、workspaceId の無い行が個人かどうか分からない。AI の料金の払い先を個人へ寄せないよう、
  // 返す写しに workspaceUnavailable を立てる（保存する行には載せない。normalizeBot が通さない）
  let workspaceUnreadable = false;
  const readWorkspaces = async () => {
    try {
      const data = JSON.parse(await readText(workspaceFile));
      const map = data?.version === 1 && data.bots && typeof data.bots === 'object' ? data.bots : {};
      workspaceUnreadable = false;
      return Object.fromEntries(Object.entries(map).filter(([id, ws]) => id && typeof ws === 'string' && ws));
    } catch (e) {
      if (e?.code === 'UNSAFE_PATH' || e?.code === 'TOO_LARGE') throw e;
      workspaceUnreadable = e?.code !== 'ENOENT';
      return {};
    }
  };
  let queue = Promise.resolve();
  const serial = (fn) => { const task = queue.catch(() => {}).then(fn); queue = task; return task; };
  const copy = (b) => {
    const c = structuredClone(b);
    if (workspaceUnreadable && !c.workspaceId) c.workspaceUnavailable = true;
    return c;
  };
  const guard = () => { if (broken) throw broken; };
  // 書き込みの前に、まだ読んでいなければ読む（キューの中で呼ぶ）。起動の load より先に来た作成が、ファイルの既存の行を上書きして消さない
  const ready = async () => { if (!loaded && !broken) await load(); guard(); };
  // 名前はチャンネルを通して一意。直列化の中で確かめるので、同時の作成でも重ならない
  const taken = (bot) => {
    if (bot.plain) return;   // 組み込みの bot は名前で呼ばれない（人の bot と同じ名前でもよい）
    if (bots.some((x) => x.id !== bot.id && !x.plain && nameKey(x.name) === nameKey(bot.name))) throw new BotStoreError('BOT_NAME_TAKEN', `the name is already used: ${bot.name}`, { name: bot.name });
  };
  const save = async () => {
    refuseWrite();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, `${JSON.stringify({ version: BOTS_VERSION, bots }, null, 2)}\n`);
    await saveWorkspaces();
  };

  // 読み込みも書き込みと同じ直列化キューに並べる。キューの外で走ると、起動中に作られた行（put が mkdir を待っている間）や、読んでいる間に作られた行を、読み込みの結果で丸ごと置き換えて消す
  const load = async () => {
    let text;
    for (let attempt = 0; ; attempt++) {
      try { text = await readText(file); break; }
      catch (e) {
        if (e?.code === 'UNSAFE_PATH' || e?.code === 'TOO_LARGE') throw e;
        if (e.code === 'ENOENT') { bots = []; broken = null; loaded = true; workspaceSaved = JSON.stringify(await readWorkspaces()); return; }
        if (TRANSIENT_READ.has(e.code) && attempt < READ_RETRIES.length) { await wait(READ_RETRIES[attempt]); continue; }
        // 読めなかっただけで「bot が 0 件」と見なさない（次の保存で bots.json を空の一覧で上書きしてしまう）。読み直すには再起動する
        broken = new BotStoreError('BOTS_UNREADABLE', `bots.json could not be read (${e.code ?? e.message}); check whether another program has it open: ${file}`);
        throw broken;
      }
    }
    let data;
    try { data = JSON.parse(text); }
    catch { broken = new BotStoreError('BOTS_CORRUPT', `bots.json is not valid JSON: ${file}`); throw broken; }
    if (data?.version !== BOTS_VERSION || !Array.isArray(data.bots)) {
      broken = new BotStoreError('BOTS_UNSUPPORTED_VERSION', `bots.json has an unsupported version (${data?.version}): ${file}`);
      throw broken;
    }
    broken = null;
    loaded = true;
    bots = data.bots.map((b) => normalizeBot(b)).filter(Boolean);
    // 旧版が書き直して workspaceId が消えた行へ、控えから戻す（メモリで埋めるだけ。次の保存で bots.json にも残る）
    const savedWorkspaces = await readWorkspaces();
    workspaceSaved = JSON.stringify(savedWorkspaces);
    for (const b of bots) if (!b.workspaceId && Object.hasOwn(savedWorkspaces, b.id)) b.workspaceId = savedWorkspaces[b.id];
    // 記憶の自動整理の設定を持たない行（前の版が書いた行・前の版が書き直して消えた行）。seedMemory が全体の設定から写す
    unseeded = new Set(data.bots.filter((b) => b && typeof b === 'object' && typeof b.id === 'string' && !(b.memory && typeof b.memory === 'object')).map((b) => b.id));
    // 色を持たない前の版の bot には、作った順の色を付ける。メモリで埋めるだけでここでは書かないが、
    // 次の保存でそのまま残るので、消した bot の分で既存の bot の色がずれない
    const byCreation = [...bots].filter((b) => !b.plain).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    byCreation.forEach((b, i) => { if (!colorValue(b.color)) b.color = (i % BOT_COLOR_COUNT) + 1; });
    // id か name が無い行は読み込まれず、次の保存で消える。黙って消さずにログへ残す
    if (bots.length < data.bots.length) console.error(`  bots: ${data.bots.length - bots.length} row(s) of bots.json have no id or name and were dropped: ${file}`);
  };

  return {
    file,
    /** 読めなかった理由（BotStoreError）。読めているなら null。画面へ出して止める材料 */
    get problem() { return broken; },
    load: () => serial(load),
    list: () => bots.map(copy),
    get: (id) => { const b = bots.find((x) => x.id === id); return b ? copy(b) : null; },
    byName: (name) => { const key = nameKey(name); const b = key ? bots.find((x) => !x.plain && nameKey(x.name) === key) : null; return b ? copy(b) : null; },
    put(bot) {
      return serial(async () => {
        refuseWrite();
        await ready();
        const next = normalizeBot(bot, bot?.createdAt);
        if (!next) throw new BotStoreError('BOT_INVALID', 'bot needs id and name');
        taken(next);
        const i = bots.findIndex((x) => x.id === next.id);
        const before = bots;
        bots = i < 0 ? [...bots, next] : bots.map((x, j) => (j === i ? next : x));
        try { await save(); } catch (e) { bots = before; throw e; }
        return copy(next);
      });
    },
    update(id, fn) {
      return serial(async () => {
        refuseWrite();
        await ready();
        const i = bots.findIndex((x) => x.id === id);
        if (i < 0) throw new BotStoreError('BOT_NOT_FOUND', `no such bot: ${id}`);
        const next = normalizeBot(await fn(copy(bots[i])), bots[i].createdAt);
        if (!next || next.id !== id) throw new BotStoreError('BOT_INVALID', 'update must keep the bot id');
        taken(next);
        const before = bots;
        bots = bots.map((x, j) => (j === i ? next : x));
        try { await save(); } catch (e) { bots = before; throw e; }
        return copy(next);
      });
    },
    /**
     * 記憶の自動整理の設定を持たない bot（読んだとき memory が無かった行）へ、全体の設定の写しを 1 回だけ入れる。
     * 「写した」印は bots.json の外（隣の bots.memory-seeded）に持つ。前の版が bots.json を書き直して memory を消しても、
     * 新しい版へ戻ったとき、まだ残っている古い全体の設定を再び写さない（止めた bot が ON に戻らない）。印があるときに memory の無い行は、止めたまま入れる。
     * memory が null（全体の設定を読めなかった）なら何もしない（印も付けず、次の起動でやり直す）。返りは入れた bot の数
     */
    seedMemory(memory) {
      return serial(async () => {
        refuseWrite();
        await ready();
        if (!memory) return 0;
        const marked = await fs.access(seededMarker).then(() => true, () => false);
        const targets = bots.filter((x) => unseeded.has(x.id) && !x.plain);
        unseeded = new Set();
        if (targets.length) {
          const seeded = normalizeBotMemory(marked ? { ...memory, autoLearn: false, paused: false, since: 0 } : memory);
          const before = bots;
          bots = bots.map((x) => (targets.includes(x) ? { ...x, memory: seeded } : x));
          try { await save(); } catch (e) { bots = before; unseeded = new Set(targets.map((x) => x.id)); throw e; }
        }
        if (!marked) {
          await fs.mkdir(path.dirname(file), { recursive: true });
          await writeAtomic(seededMarker, `${JSON.stringify({ at: Date.now() })}\n`);
        }
        return marked ? 0 : targets.length;
      });
    },
    remove(id) {
      return serial(async () => {
        refuseWrite();
        await ready();
        const found = bots.find((x) => x.id === id);
        if (!found) return null;
        const before = bots;
        bots = bots.filter((x) => x.id !== id);
        try { await save(); } catch (e) { bots = before; throw e; }
        return copy(found);
      });
    },
  };
}
