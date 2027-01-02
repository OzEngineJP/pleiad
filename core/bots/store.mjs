// bot の定義の出し入れ。正本は中継側（relay/items/contract.mjs の `bot` と、ホストごとの動かし方の `bot_host`）で、ここは写しから同期で読む。
// 返すのは「このホストから見た bot」（core/channels/types.mjs の Bot）: bot の欄に、このホストの動かし方・フォルダーと、このホストに残す欄を重ねた平らな形。
//
// 動かし方（候補の並び・承認モード・接続先）は、次のどれか 1 つから読む。
//   メインのホスト（usualHostId がこのホスト）… bot.run と、このホストの行の account・endpoint
//   このホスト専用（行の own）              … このホストの行の run・account・endpoint
//   メインのホストと同じ（既定）             … bot.run と、メインのホストの行の account・endpoint。写しは作らず、ここからは変えられない（BOT_FOLLOWS_MAIN）
// アカウントの登録の番号は PC ごとに違うので、同じ人（組織とメールが一致）の、このホストの番号に読み替える。分からなければ番号をそのまま残し、
// 候補選びが「無いアカウント」として飛ばす（別のアカウントでは動かさない）。書き戻す時は元の番号に戻す。
//
// このホストに残す物（<data>/bots.host.json）: 組み込みの bot（plain）・顔の画像・消している途中の印・DM を作った人。
//
//   createBotStore({ dataDir, places, hostId, isThisHost, people }) → BotStore（hostId・isThisHost は core/place/this-host.mjs）
//     load(): Promise<void>                … このホストに残す物を読む。読めなければ BotStoreError を投げ、以後の書き込みも断る
//     list(): Bot[]・get(id): Bot|null・byName(name): Bot|null（名前は nameKey で比べる）
//     put(bot): Promise<Bot>               … 足す（plain はこのホストだけに置く）
//     update(id, fn, also?): Promise<Bot>  … fn(今の bot の写し) が返した bot に変える。食い違えば読み直して fn をもう一度呼ぶ。also(mirror, before, next) の返す物も同じ書き込みに入れる
//     claim(id)                            … メインのホストが決まっていない bot の、メインのホストになる
//     setHost(id, { own, main })           … このホストの動かし方の読み方を変える
//     runChangeReaches(mirror, id, host)   … このホストで書いた動かし方の変更が、host で動くルーティンに効くか
//     hosts(id): { hostId, main, own }[]   … この bot を動かしたことのあるホスト
//     setLocal(id, patch)                  … このホストに残す欄だけを変える。patch が null なら捨てる
//     remove(id, also): Promise<void>      … bot と、also(mirror) が返した物を 1 回で書く
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { botHostId } from '../../relay/items/contract.mjs';
import { writeAtomic } from '../atomic-file.mjs';
import { EMOJI_RE } from '../../web/emoji.mjs';
import { recordWorkspace, storedWorkspace } from '../../web/workspace-key.mjs';
import { candidateId, parseCandidate } from '../delegation-routing.mjs';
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

/** 「メインのホストと同じ」のホストで、動かし方を変えようとした */
export const followsMain = (id) => new BotStoreError('BOT_FOLLOWS_MAIN', 'this host uses the settings of the main host', { id });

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
    // 顔の色（1〜8。色だけを選べ、絵文字・画像は残っていても画面では読まない）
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
    dmChannelId: str(raw.dmChannelId),
    createdAt: num(raw.createdAt, now), updatedAt: num(raw.updatedAt, num(raw.createdAt, now)),
    // 組み込みの bot（チャンネルのスレッドの「bot なし」。人格・記憶・心拍を持たず、名前で呼べない）
    ...(raw.plain === true ? { plain: true } : {}),
    ...(raw.deletionPending === true ? { deletionPending: true } : {}),
    ...(typeof raw.dmCreatorUid === 'string' && raw.dmCreatorUid ? { dmCreatorUid: raw.dmCreatorUid } : {}),
    // 属するワークスペース（Plus の tenant の id）。無ければ個人
    ...(typeof raw.workspaceId === 'string' && raw.workspaceId ? { workspaceId: raw.workspaceId } : {}),
  };
}

/** 読んだ JSON の `{ version: 1, [key]: [] }`。無ければ null。読めなければ BotStoreError */
async function readRows(file, key, readText) {
  const name = path.basename(file);
  let text;
  for (let attempt = 0; ; attempt++) {
    try { text = await readText(file); break; }
    catch (e) {
      if (e?.code === 'UNSAFE_PATH' || e?.code === 'TOO_LARGE') throw e;
      if (e.code === 'ENOENT') return null;
      if (TRANSIENT_READ.has(e.code) && attempt < READ_RETRIES.length) { await wait(READ_RETRIES[attempt]); continue; }
      // 読めなかっただけで「0 件」と見なさない（次の保存で空の一覧を上書きしてしまう）。読み直すには再起動する
      throw new BotStoreError('BOTS_UNREADABLE', `${name} could not be read (${e.code ?? e.message}); check whether another program has it open: ${file}`);
    }
  }
  let data;
  try { data = JSON.parse(text); }
  catch { throw new BotStoreError('BOTS_CORRUPT', `${name} is not valid JSON: ${file}`); }
  if (data?.version !== BOTS_VERSION || !data[key] || typeof data[key] !== 'object') {
    throw new BotStoreError('BOTS_UNSUPPORTED_VERSION', `${name} has an unsupported version (${data?.version}): ${file}`);
  }
  return data;
}

/** 正本へ移す bot（組み込みを除く）。どのワークスペースの物か読めなければ止める（組織の bot を個人の物として移さない） */
export async function readMovableBots(dataDir, options) {
  const bots = (await readOldBots(dataDir, options)).filter((bot) => !bot.plain);
  if (bots.some((bot) => bot.workspaceUnavailable)) throw new BotStoreError('BOTS_UNREADABLE', 'bots.workspaces.json could not be read');
  return bots;
}

/**
 * 前の形のファイル（bots.json と、workspaceId の控え bots.workspaces.json）の bot。無ければ []。
 * learning は、記憶の自動整理の設定を持たない行へ入れる値（bot ごとの設定になる前の、全体の設定）
 */
export async function readOldBots(dataDir, { readText = (file) => fs.readFile(file, 'utf8'), learning = null } = {}) {
  const data = await readRows(path.join(dataDir, 'bots.json'), 'bots', readText);
  if (!data) return [];
  // 控えが読めないと、組織の bot か個人の bot かが分からない。行に印を付け、中身を決めつけない
  let owners = {}, unreadable = false;
  try { owners = JSON.parse(await readText(path.join(dataDir, 'bots.workspaces.json')))?.bots ?? {}; }
  catch (e) { unreadable = e?.code !== 'ENOENT'; }
  // 1 度写した後に設定の消えた行（古い版が書き直した）は、止めたままにする
  const seeded = await readText(path.join(dataDir, 'bots.memory-seeded')).then(() => true, () => false);
  const rows = Array.isArray(data.bots) ? data.bots : [];
  const bots = rows.map((raw) => normalizeBot({ ...raw, workspaceId: raw?.workspaceId || owners[raw?.id], memory: raw?.memory ?? (seeded ? null : learning) })).filter(Boolean);
  if (bots.length < rows.length) console.error(`  bots: ${rows.length - bots.length} row(s) of bots.json have no id or name and were dropped`);
  // 色を持たない前の版の bot には、作った順の色を付ける
  const byCreation = bots.filter((b) => !b.plain).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  byCreation.forEach((b, i) => { if (!colorValue(b.color)) b.color = (i % BOT_COLOR_COUNT) + 1; });
  if (unreadable) for (const b of byCreation) if (!b.workspaceId) b.workspaceUnavailable = true;
  return bots;
}

const RUN_FIELDS = ['backend', 'model', 'effort', 'mode'];
const SETTING_FIELDS = [...RUN_FIELDS, 'routing', 'account', 'endpoint'];
const SHARED_FIELDS = ['name', 'icon', 'color', 'persona', 'sendToOthers', 'pulse', 'memory', 'createdAt', 'updatedAt'];
// name と workspaceId は、消した後の片付けが使う、会話に残す名前とあった場所（deletionPending と一緒に入れる）
const HOST_FIELDS = ['iconImage', 'deletionPending', 'name', 'workspaceId', 'dmCreatorUid'];
/** 消すのをやめた時に setLocal へ渡す物 */
export const NOT_REMOVING = Object.freeze({ deletionPending: false, name: '', workspaceId: '' });
const pick = (from, keys) => Object.fromEntries(keys.filter((key) => from[key] !== undefined).map((key) => [key, from[key]]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const localFieldsOf = (fields) => Object.fromEntries(Object.entries(pick(fields, HOST_FIELDS)).filter(([, value]) => value));
const localPartOf = ({ iconImage, deletionPending, dmCreatorUid }) => localFieldsOf({ iconImage, deletionPending, dmCreatorUid });

/** 平らな bot を、正本の 2 つの物に分ける @returns {{ bot: import('../../relay/items/contract.mjs').BotData, host: import('../../relay/items/contract.mjs').BotHostData }} */
export function placeBot(bot, hostId) {
  const run = { ...pick(bot, RUN_FIELDS), ...(bot.routing ? { routing: bot.routing } : {}) };
  return {
    bot: { ...pick(bot, SHARED_FIELDS), run, usualHostId: hostId },
    host: { botId: bot.id, hostId, own: false, run: null, account: bot.account, endpoint: bot.endpoint, folders: bot.folders },
  };
}

/** アカウントの持ち主の目印（組織とメールの両方が分かる時だけ）。中身を置き場へ出さないため、要約値にする */
const personKey = ({ org, email } = {}) => (org && email ? crypto.createHash('sha256').update(`${org}\n${email.toLowerCase()}`).digest('hex') : null);

/** 動かし方の中のアカウントを、全部 swap(エージェント, 番号) に変える */
function swapAccounts({ run, account }, swap) {
  const candidate = (id) => {
    const parsed = parseCandidate(id, { allowDefault: true });
    return parsed && !parsed.endpoint ? candidateId(parsed.backend, parsed.model, swap(parsed.backend, parsed.account ?? '')) : id;
  };
  const byLevel = (levels) => Object.fromEntries(Object.entries(levels).map(([level, values]) => [level, Object.fromEntries(Object.entries(values).map(([id, value]) => [candidate(id), value]))]));
  const { routing } = run;
  return {
    account: swap(run.backend, account),
    run: routing ? { ...run, routing: {
      ...routing,
      tiers: Object.fromEntries(Object.entries(routing.tiers).map(([level, ids]) => [level, [...new Set(ids.map(candidate))]])),
      efforts: byLevel(routing.efforts),
      ...(routing.contexts ? { contexts: byLevel(routing.contexts) } : {}),
    } } : run,
  };
}

/**
 * @param {object} o
 * @param {{ of: (workspaceId: string|null) => object, all: (kind: string) => { workspaceId: string|null, id: string, data: object }[] }} o.places
 * @param {() => string} o.hostId 今のこのホストの id。物に付けるのはこれ
 * @param {(id: string) => boolean} [o.isThisHost] このホストを指す id か（付け替えが済んでいない前の id も）
 * @param {(backend: string) => { account: string, org?: string, email?: string }[]} [o.people] このホストのアカウント（'' はログイン中）と、その持ち主
 */
export function createBotStore({ dataDir, places, hostId, isThisHost = (id) => id === hostId(), people = () => [], readOnly = false, readFile = null, fitRun = (run) => run }) {
  const file = path.join(dataDir, 'bots.host.json');
  const readText = (target) => (readFile ? readFile(target, 'index') : fs.readFile(target, 'utf8'));
  let plain = [];               // 組み込みの bot
  let local = {};               // bot の id → HOST_FIELDS
  let loaded = false;           // まだなら、書き込みは先に読む（読む前に書くと、ファイルの既存の行を消す）
  let broken = null;            // 読めなかった理由（BotStoreError）。立っている間は書かない
  let queue = Promise.resolve();
  const serial = (fn) => { const task = queue.catch(() => {}).then(fn); queue = task; return task; };

  async function load() {
    try {
      const data = await readRows(file, 'bots', readText);
      // 初めて開く時だけ、前の形のファイルからこのホストに残す物を取る
      const old = data ? null : await readOldBots(dataDir, { readText });
      plain = old ? old.filter((b) => b.plain) : (data.plain ?? []).map((b) => normalizeBot(b)).filter(Boolean);
      local = old ? Object.fromEntries(old.filter((b) => !b.plain).map((b) => [b.id, localPartOf(b)]).filter(([, fields]) => Object.keys(fields).length)) : data.bots;
      broken = null;
      loaded = true;
      if (old?.length && !readOnly) await save();
    } catch (e) {
      if (e instanceof BotStoreError) broken = e;
      throw e;
    }
  }
  const save = () => writeAtomic(file, `${JSON.stringify({ version: BOTS_VERSION, plain, bots: local }, null, 2)}\n`);
  /** このホストに残す物を変える。保存に失敗したら戻す */
  const changeLocal = (fn) => serial(async () => {
    if (readOnly) throw new Error('bot store is read-only');
    if (!loaded && !broken) await load();
    if (broken) throw broken;
    const before = { plain, local };
    const result = fn();
    try { await fs.mkdir(dataDir, { recursive: true }); await save(); } catch (e) { ({ plain, local } = before); throw e; }
    return result;
  });
  const setLocal = (id, patch) => changeLocal(() => {
    const { [id]: now, ...rest } = local;
    const fields = patch && localFieldsOf({ ...now, ...patch });
    local = fields && Object.keys(fields).length ? { ...rest, [id]: fields } : rest;
  });

  const hostRow = (mirror, id, host) => mirror.get('bot_host', botHostId(id, host))?.data;
  /** このホストの行。まだ付け替えていない前の id の行も、今の id の行として読む */
  function ownRow(mirror, id) {
    const row = hostRow(mirror, id, hostId()) ?? mirror.list('bot_host').find(({ data }) => data.botId === id && isThisHost(data.hostId))?.data;
    return row && { ...row, hostId: hostId() };
  }
  /** 動かし方をどこから読むか。{ run, account, endpoint } は置き場の番号のまま */
  function sourceOf(mirror, id, data) {
    const mine = ownRow(mirror, id);
    const main = data.usualHostId !== null && isThisHost(data.usualHostId);
    const own = !main && Boolean(mine?.own && mine.run);
    const row = main || own ? mine : data.usualHostId ? hostRow(mirror, id, data.usualHostId) : null;
    return { mine, main, own, run: own ? mine.run : data.run, account: row?.account ?? '', endpoint: row?.endpoint ?? '' };
  }
  /** このホストで書いた動かし方の変更が、routineHost で動くルーティンに効くか */
  function runChangeReaches(mirror, id, routineHost) {
    const data = mirror.get('bot', id)?.data;
    if (!data || typeof routineHost !== 'string' || !routineHost) return false;
    const source = sourceOf(mirror, id, data);
    if (source.own) return isThisHost(routineHost);
    if (!source.main) return false;
    const storedHost = (mark) => (mark !== null && isThisHost(mark) ? hostId() : mark);
    const host = storedHost(routineHost);
    if (host === storedHost(data.usualHostId)) return true;
    const row = hostRow(mirror, id, host);
    return !(row?.own && row.run);
  }
  const fitForHost = (run, account, endpoint) => {
    const { account: nextAccount = '', endpoint: nextEndpoint = '', ...nextRun } = fitRun({ ...run, account, endpoint });
    return { run: nextRun, account: nextAccount, endpoint: nextEndpoint };
  };
  const registered = (backend, account) => people(backend).some((row) => row.account === account);
  /** 置き場の番号 → このホストの番号 */
  const toLocal = (run) => (backend, account) => {
    if (!account || registered(backend, account)) return account;
    const key = run.accounts?.[account];
    return (key && people(backend).find((row) => personKey(row) === key)?.account) ?? account;
  };

  function view({ workspaceId, id, data }) {
    const mirror = places.of(workspaceId);
    const source = sourceOf(mirror, id, data);
    const swapped = swapAccounts(source, toLocal(source.run));
    const { run, account, endpoint } = source.own ? fitForHost(swapped.run, swapped.account, source.endpoint) : { ...swapped, endpoint: source.endpoint };
    const dm = mirror.list('channel').find((c) => c.data.kind === 'dm' && c.data.botId === id);
    return {
      ...normalizeBot({
        ...local[id], ...pick(data, SHARED_FIELDS), id, ...pick(run, [...RUN_FIELDS, 'routing']), account, endpoint, folders: source.mine?.folders,
        dmChannelId: dm?.id, workspaceId,
      }),
      usualHostId: source.main ? hostId() : data.usualHostId, onMainHost: source.main, ownRun: source.own,
    };
  }

  /** 平らな bot の変更を、正本の書き込みにする。変わった物だけ */
  function changes(mirror, item, before, next) {
    const source = sourceOf(mirror, item.id, item.data);
    const runs = source.main || source.own;
    if (!runs && !same(pick(next, SETTING_FIELDS), pick(before, SETTING_FIELDS))) {
      throw followsMain(item.id);
    }
    let bot = { ...item.data, ...pick(next, SHARED_FIELDS) };
    let host = { ...(source.mine ?? { botId: item.id, hostId: hostId(), own: false, run: null, account: '', endpoint: '' }), folders: next.folders };
    if (runs) {
      // 読み替えて見せた番号を、置き場の番号へ戻す
      const raw = new Map();
      swapAccounts(source, (backend, account) => { raw.set(`${backend}\n${toLocal(source.run)(backend, account)}`, account); return account; });
      const accounts = {};
      const back = swapAccounts({ run: { ...pick(next, RUN_FIELDS), ...(next.routing ? { routing: next.routing } : {}) }, account: next.account }, (backend, account) => {
        const id = raw.get(`${backend}\n${account}`) ?? account;
        const key = personKey(people(backend).find((row) => row.account === id)) ?? source.run.accounts?.[id];
        if (id && key) accounts[id] = key;
        return id;
      });
      const run = { ...back.run, ...(Object.keys(accounts).length ? { accounts } : {}) };
      host = { ...host, account: back.account, endpoint: next.endpoint, ...(source.own ? { run } : {}) };
      if (source.main) bot = { ...bot, run };
    }
    return [
      ...(same(bot, item.data) ? [] : [mirror.change('bot', item.id, bot)]),
      ...(same(host, source.mine) || (!source.mine && !runs && !host.folders.length) ? [] : [mirror.change('bot_host', botHostId(item.id, hostId()), host)]),
    ];
  }

  const items = () => places.all('bot');
  const find = (id) => items().find((item) => item.id === id);
  const get = (id) => { const row = plain.find((b) => b.id === id) ?? null; const item = row ? null : find(id); return item ? view(item) : structuredClone(row); };
  const missing = (id) => new BotStoreError('BOT_NOT_FOUND', `no such bot: ${id}`, { id });
  // 名前はチャンネルを通して一意（組み込みの bot は名前で呼ばれないので、重なってよい）
  const checkName = ({ id, name }) => {
    if (items().some((item) => item.id !== id && nameKey(item.data.name) === nameKey(name))) throw new BotStoreError('BOT_NAME_TAKEN', `the name is already used: ${name}`, { name });
  };
  async function write(workspaceId, build) {
    if (readOnly) throw new Error('bot store is read-only');
    if (broken) throw broken;
    const mirror = places.of(workspaceId);
    if (build(mirror).length) await mirror.write(build);
  }

  return {
    file,
    /** 読めなかった理由（BotStoreError）。読めているなら null。画面へ出して止める材料 */
    get problem() { return broken; },
    load: () => serial(load),
    list: () => [...plain.map((b) => structuredClone(b)), ...items().map(view)],
    get,
    byName: (name) => { const key = nameKey(name); const item = key && items().find((x) => nameKey(x.data.name) === key); return item ? view(item) : null; },
    async put(bot) {
      const next = normalizeBot(bot, bot?.createdAt);
      if (!next) throw new BotStoreError('BOT_INVALID', 'bot needs id and name');
      if (next.plain) return changeLocal(() => { plain = [...plain.filter((b) => b.id !== next.id), next]; return structuredClone(next); });
      const fields = localPartOf(next);
      if (Object.keys(fields).length) await setLocal(next.id, fields);
      try {
        await write(storedWorkspace(recordWorkspace(next)), (mirror) => {
          checkName(next);
          const parts = placeBot(next, hostId());
          return [mirror.change('bot', next.id, parts.bot), mirror.change('bot_host', botHostId(next.id, parts.host.hostId), parts.host)];
        });
      } catch (e) { if (local[next.id]) await setLocal(next.id, null).catch(() => {}); throw e; }
      return get(next.id);
    },
    async update(id, fn, also = null) {
      const item = find(id);
      if (!item) throw missing(id);
      let next;
      await write(item.workspaceId, (mirror) => {
        const now = mirror.get('bot', id);
        if (!now) throw missing(id);
        const before = view({ ...now, workspaceId: item.workspaceId });
        next = normalizeBot(fn(structuredClone(before)), before.createdAt);
        if (!next || next.id !== id) throw new BotStoreError('BOT_INVALID', 'update must keep the bot id');
        checkName(next);
        return [...changes(mirror, now, before, next), ...(also ? also(mirror, before, next) : [])];
      });
      if (next.iconImage !== (local[id]?.iconImage ?? '')) await setLocal(id, { iconImage: next.iconImage });
      return get(id);
    },
    /** 空いているメインのホストになる。先に決まっていれば何もしない */
    async claim(id) {
      const item = find(id);
      await write(item.workspaceId, (mirror) => {
        const data = mirror.get('bot', id)?.data;
        return data && !data.usualHostId ? [mirror.change('bot', id, { ...data, usualHostId: hostId() })] : [];
      });
    },
    async setHost(id, { own, main }, at) {
      const item = find(id);
      if (!item) throw missing(id);
      await write(item.workspaceId, (mirror) => {
        const now = mirror.get('bot', id);
        if (!now) throw missing(id);
        const { data } = now;
        const source = sourceOf(mirror, id, data);
        const row = source.mine ?? { botId: id, hostId: hostId(), own: false, run: null, account: '', endpoint: '', folders: [] };
        const current = { run: source.run, account: source.account, endpoint: source.endpoint };
        const dedicated = fitForHost(source.run, source.account, source.endpoint);
        const put = (host, value) => mirror.change('bot_host', botHostId(id, host), value);
        if (main) {
          if (source.main) return [];
          const old = data.usualHostId;
          const oldRow = old && hostRow(mirror, id, old);
          return [
            mirror.change('bot', id, { ...data, run: (source.own ? dedicated : current).run, usualHostId: hostId(), updatedAt: at }),
            put(hostId(), { ...row, own: false, account: (source.own ? dedicated : current).account, endpoint: (source.own ? dedicated : current).endpoint }),
            // 専用の動かし方でメインになる時は、前のメインが今のまま動くように、その動かし方を専用として残す
            ...(source.own && oldRow ? [put(old, { ...oldRow, own: true, run: data.run })] : []),
          ];
        }
        if (source.main) throw new BotStoreError('INVALID', 'own: this is the main host; its settings are the shared ones');
        if (own === row.own) return [];
        // 前に専用にしたことがあれば、その時の物へ戻す。初めてなら、今のメインの写しから始める
        return [mirror.change('bot', id, { ...data, updatedAt: at }), put(hostId(), { ...row, ...(own && !row.run ? dedicated : {}), own })];
      });
      return get(id);
    },
    runChangeReaches,
    hosts(id) {
      const item = find(id);
      if (!item) return [];
      const now = (host) => (host !== null && isThisHost(host) ? hostId() : host);
      const usualHostId = now(item.data.usualHostId);
      const rows = places.of(item.workspaceId).list('bot_host').filter((row) => row.data.botId === id).map((row) => ({ ...row.data, hostId: now(row.data.hostId) }));
      return [...new Set([usualHostId, hostId(), ...rows.map((row) => row.hostId)])].filter(Boolean)
        .map((host) => ({ hostId: host, main: host === usualHostId, own: host !== usualHostId && Boolean(rows.find((row) => row.hostId === host)?.own) }));
    },
    /** このホストに残した欄（bot が消えた後の片付けが読む） */
    localOf: (id) => structuredClone(local[id] ?? {}),
    pendingRemovals: () => Object.entries(local).filter(([, fields]) => fields.deletionPending).map(([id]) => id),
    setLocal,
    async remove(id, also) {
      const item = find(id);
      if (!item) throw missing(id);
      await write(item.workspaceId, (mirror) => (mirror.get('bot', id) ? [mirror.change('bot', id, null), ...also(mirror)] : []));
    },
  };
}
