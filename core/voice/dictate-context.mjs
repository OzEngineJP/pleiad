// 音声入力の文字を整えるときに添える、話している場所の文脈（docs/specs/web.md。承認済み 2026-12-28）。
// 集める所はここだけ（プロンプトは dictate-polish.mjs）。聞き違いを固有名詞から直すための材料で、中身はそのスレッド（会話）の境界の中だけ:
//   - スレッド・DM: そのスレッドの直近の投稿（消した・取り下げた・外から来た文・通知・作業中は除く。通話の要点と同じ基準）、
//     スレッドの題、チャンネル名、そのスレッドで動いている bot と下書きで @ された bot の名前、作業フォルダーの名前
//   - チャット: その会話の直近の発言、会話の題、作業フォルダーの名前
//   - まだ投稿の無い新しいスレッド: チャンネル名・@ された bot の名前・作業フォルダーの名前だけ
// そのスレッドで動いている bot と @ された bot の記憶からは、その場所で渡しうる記憶の英字の名前だけを抜く（記憶の文は渡さない）。
// ほかのスレッドや会話の題・投稿は読まない。読み取りは read（この接続の人の画面の操作）だけを通し、
// 読めない場所は null（文脈なしで整える）。中身はログに書かない。
import { memoryForTerms } from '../memory/service.mjs';
import { stripInjectedContext, stripMetaLeadingNotes } from '../system-messages.mjs';
import { beforeCut } from '../../web/before-cut.mjs';

export const MAX_DICTATION_CONTEXT = 4000;
/** 固有名詞の一覧の上限（語と字数）。直前の投稿の上限とは別に数える */
export const MAX_DICTATION_TERMS = 150;
export const MAX_DICTATION_TERM_CHARS = 1500;
const POSTS = 40;
const MESSAGES = 12;
const EACH = 1000;
const NAMES = 8;
const FOLDERS = 3;
const ID = /^[\w.:-]{1,200}$/;

/** 画面が名指した場所（{ sessionId } か { channelId, threadId? }）。ほかの欄は捨てる。形が違えば null */
export function dictationPlace(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = (value) => (typeof value === 'string' && ID.test(value) ? value : null);
  if (id(raw.sessionId)) return { sessionId: raw.sessionId };
  if (!id(raw.channelId)) return null;
  if (raw.threadId === undefined || raw.threadId === null) return { channelId: raw.channelId };
  return id(raw.threadId) ? { channelId: raw.channelId, threadId: raw.threadId } : null;
}

/** 下書きで @ された bot の id（画面が名指す）。名前はホストの bot の一覧から引く */
export function dictationMentions(raw) {
  return Array.isArray(raw) ? [...new Set(raw.filter((id) => typeof id === 'string' && ID.test(id)))].slice(0, NAMES) : [];
}

const folderName = (cwd) => (typeof cwd === 'string' ? beforeCut(cwd).split(/[\\/]/).filter(Boolean).pop() ?? '' : '');
const unique = (list, max) => [...new Set(list.filter(Boolean))].slice(0, max);

/** 新しい方から上限の字数まで残し、古い順に並べる */
function recent(rows) {
  const out = [];
  let left = MAX_DICTATION_CONTEXT;
  for (let i = rows.length - 1; i >= 0 && left > 0; i--) {
    const text = rows[i].text.slice(-Math.min(EACH, left));
    left -= text.length;
    out.unshift({ ...rows[i], text });
  }
  return out;
}

const compact = (context) => Object.fromEntries(Object.entries(context).filter(([, v]) => (Array.isArray(v) ? v.length : v)));

const URLS = /[a-z][a-z0-9+.-]*:\/\/[^\s「」『』（）、。<>"'`]+/gi;
// 丸ごと除く並び: メールアドレス・\ を含む並び・パス（/ . ~ やドライブ名で始まる、/ が 2 つ以上、/ と拡張子）・ドメイン。
// 一部が切り出されて残らないよう、語に分ける前に除く
const SKIP_RUN = /@|\\|^(?:[~./]|[a-z]:)|\/.*\/|\/.*\.|\..*\/|(?:[a-z0-9-]+\.)+(?:com|dev|jp|net|org|io|app|ai|co|me|info|xyz|sh|cloud)(?![a-z0-9-])/i;
/** id・ハッシュ・鍵のような並びか */
const opaque = (word) => word.length > 32 || /^(?:b|p|c|th|todo)_[0-9a-z]+$/i.test(word) || word.split(/[._+-]/).some((s) =>
  s.length >= 20 || (/\d/.test(s) && ((s.length >= 8 && /[a-z]/i.test(s)) || (s.length >= 7 && /^[0-9a-f]+$/i.test(s)))));

const WORD = /[a-z0-9]+(?:[._+'’-][a-z0-9]+)*/gi;
const LOWER = /^[a-z'’]+$/;
/** 本文の先頭か、. ! ? : や改行の後か（箇条書き・引用・括弧の記号は飛ばす） */
function startsSentence(text, index) {
  let i = index - 1;
  for (; i >= 0 && /[\s\-*•>#"'`([{_]/.test(text[i]); i--) if (text[i] === '\n') return true;
  return i < 0 || /[.!?:。！？：]/.test(text[i]);
}
/**
 * 英語の文の一部か（記憶の文が語に分かれて送られないように。辞書は持たない）。小文字だけの語は、空白だけを挟んだ隣に
 * 英字の語があれば文の語。文の始まりの先頭だけ大文字の語は、小文字の語が空白で続けば文の語。
 */
function inSentence(text, words, i) {
  const [word] = words[i], { index } = words[i];
  const joined = (a, b) => Boolean(a && b) && /^\s+$/.test(text.slice(a.index + a[0].length, b.index));
  const prev = words[i - 1], next = words[i + 1];
  const nextJoined = joined(words[i], next) && /[a-z]/i.test(next[0]);
  if (LOWER.test(word)) return nextJoined || (joined(prev, words[i]) && /[a-z]/i.test(prev[0]));
  return /^[A-Z][a-z'’]+$/.test(word) && nextJoined && LOWER.test(next[0]) && startsSentence(text, index);
}

/** 記憶の文から英字の名前だけを抜き、多くの記憶に出る順に返す。texts は記憶 1 件ずつの本文 */
export function dictationTerms(texts) {
  const found = new Map();
  for (const text of texts) {
    const seen = new Set();
    // 除いた並びは語でも空白でもない字に置き換える（前後の語を隣どうしにしない）
    const clean = String(text).replace(URLS, '、').replace(/[!-~]+/g, (run) =>
      (SKIP_RUN.test(run.replace(/^[([{<"'`*]+|[)\]}>"'`*.,;:!?]+$/g, '')) ? '、' : run));
    const words = [...clean.matchAll(WORD)];
    for (let i = 0; i < words.length; i++) {
      const word = words[i][0].replace(/['’]s$/i, '');
      const key = word.toLowerCase();
      if (seen.has(key) || key === 'pleiad' || (word.match(/[a-z]/gi)?.length ?? 0) < 2 || opaque(word) || inSentence(clean, words, i)) continue;
      seen.add(key);
      const row = found.get(key) ?? { word, count: 0 };
      row.count++;
      found.set(key, row);
    }
  }
  const terms = [];
  let chars = 0;
  for (const { word } of [...found.values()].sort((a, b) => b.count - a.count)) {
    chars += word.length + (terms.length ? 2 : 0);
    if (terms.length >= MAX_DICTATION_TERMS || chars > MAX_DICTATION_TERM_CHARS) break;
    terms.push(word);
  }
  return terms;
}

async function botMap(read) {
  const list = await read('bots.list', {}).catch(() => null);
  return new Map((list?.bots ?? []).map((bot) => [bot.id, { ...bot, name: beforeCut(bot.name) }]));
}

/** bot の記憶の名前の一覧。見えない bot・読めない記憶は混ぜない */
async function memoryTerms(ids, { read, bots, cwds, channelCwd }) {
  const layers = await Promise.all(unique(ids.filter((id) => bots.has(id)), NAMES).map(async (id) => {
    const entries = await read('memory.list', { layer: id }).catch(() => []);
    const usable = await memoryForTerms(entries, { sessionCwd: cwds.get(id), channelCwd: channelCwd || bots.get(id).folders?.[0]?.path });
    return usable.map((entry) => beforeCut(entry.text));
  }));
  return dictationTerms(layers.flat());
}

async function channelContext({ channelId, threadId }, { read, mentions }) {
  const channel = await read('channels.get', { channelId });
  const bots = await botMap(read);
  const names = new Map([...bots].map(([id, bot]) => [id, bot.name]));
  if (!threadId) {
    return compact({
      channel: beforeCut(channel.name),
      bots: unique(mentions.map((id) => names.get(id)), NAMES),
      folders: unique([folderName(channel.cwd)], FOLDERS),
      terms: await memoryTerms(mentions, { read, bots, cwds: new Map(), channelCwd: channel.cwd }),
    });
  }
  const page = await read('channels.read', { channelId, threadId, limit: POSTS });
  const thread = page.threads?.[0] ?? {};
  const posts = page.posts.filter((p) => (p.id === threadId || p.threadId === threadId) &&
    !p.deletedAt && !p.withdrawnAt && !p.taint && !p.notice && p.state !== 'working' && p.text);
  const speaker = (author) => (author?.kind === 'bot' ? names.get(author.botId) ?? 'bot' : author?.kind === 'human' ? 'person' : 'other');
  const running = [...Object.keys(thread.sessions ?? {}), ...posts.filter((p) => p.author?.kind === 'bot').map((p) => p.author.botId)];
  // このスレッドの bot の会話が実際に動いている場所（場所を選んでいないスレッドは bot の既定の場所で動く）
  const cwds = new Map(await Promise.all(Object.entries(thread.sessions ?? {}).slice(0, NAMES)
    .map(async ([botId, sessionId]) => [botId, (await read('sessions.get', { sessionId }).catch(() => null))?.cwd])));
  return compact({
    channel: beforeCut(channel.name),
    thread: beforeCut(thread.title || thread.autoTitle),
    bots: unique([...running, ...mentions].map((id) => names.get(id)), NAMES),
    folders: unique([...cwds.values(), ...Object.values(thread.placeChoice ?? {}).map((p) => p?.cwd), thread.initialCwd, channel.cwd].map(folderName), FOLDERS),
    messages: recent(posts.map((p) => ({ from: speaker(p.author), text: beforeCut(p.text) }))),
    // 記憶は、このスレッドに会話を持つ bot と @ された bot の分だけ
    terms: await memoryTerms([...Object.keys(thread.sessions ?? {}), ...mentions], { read, bots, cwds, channelCwd: channel.cwd }),
  });
}

async function chatContext({ sessionId }, { read }) {
  const session = await read('sessions.get', { sessionId });
  // 伏せ字のために先まで読み、最新の発言を含む最大 13 件 × 3,000 字を合計上限の 40,000 字に収める。
  const page = await read('sessions.read', { sessionId, before: MESSAGES, after: 0, maxChars: 3000 }).catch(() => null);
  const messages = (page?.messages ?? [])
    .map((m) => ({
      from: m.role === 'user' ? 'person' : 'assistant',
      text: stripInjectedContext(stripMetaLeadingNotes(beforeCut(m.text).slice(0, EACH))).trim(),
    }))
    // Pleiad が添えた知らせ（<…> で始まる行）は発言ではない
    .filter((m) => m.text && !m.text.startsWith('<'));
  return compact({
    title: session.title === '(no title)' ? '' : beforeCut(session.title),
    folders: unique([folderName(session.cwd)], FOLDERS),
    messages: recent(messages),
  });
}

/**
 * @param {ReturnType<typeof dictationPlace>} place
 * @param {object} o
 * @param {(opId: string, input: object) => Promise<any>} o.read  この接続の人の画面の読み取り（読めなければ投げる）
 * @param {string[]} [o.mentions]
 * @returns {Promise<object|null>} 読めない・何も無いときは null
 */
export async function readDictationContext(place, { read, mentions = [] }) {
  if (!place) return null;
  try {
    const context = await (place.sessionId ? chatContext(place, { read }) : channelContext(place, { read, mentions }));
    return Object.keys(context).length ? context : null;
  } catch {
    return null;
  }
}
