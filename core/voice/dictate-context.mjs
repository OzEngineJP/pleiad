// 音声入力の文字を整えるときに添える、話している場所の文脈（docs/specs/web.md。承認済み 2026-12-28）。
// 集める所はここだけ（プロンプトは dictate-polish.mjs）。聞き違いを固有名詞から直すための材料で、中身はそのスレッド（会話）の境界の中だけ:
//   - スレッド・DM: そのスレッドの直近の投稿（消した・取り下げた・外から来た文・通知・作業中は除く。通話の要点と同じ基準）、
//     スレッドの題、チャンネル名、そのスレッドで動いている bot と下書きで @ された bot の名前、作業フォルダーの名前
//   - チャット: その会話の直近の発言、会話の題、作業フォルダーの名前
//   - まだ投稿の無い新しいスレッド: チャンネル名・@ された bot の名前・作業フォルダーの名前だけ
// ほかのスレッドや会話の題・投稿、bot の記憶は読まない。読み取りは read（この接続の人の画面の操作）だけを通し、
// 読めない場所は null（文脈なしで整える）。中身はログに書かない。
import { stripInjectedContext, stripMetaLeadingNotes } from '../system-messages.mjs';

export const MAX_DICTATION_CONTEXT = 4000;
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

const folderName = (cwd) => (typeof cwd === 'string' ? cwd.split(/[\\/]/).filter(Boolean).pop() ?? '' : '');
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

async function botNames(read) {
  const list = await read('bots.list', {}).catch(() => null);
  return new Map((list?.bots ?? []).map((bot) => [bot.id, bot.name]));
}

async function channelContext({ channelId, threadId }, { read, mentions }) {
  const channel = await read('channels.get', { channelId });
  const names = await botNames(read);
  if (!threadId) {
    return compact({
      channel: channel.name,
      bots: unique(mentions.map((id) => names.get(id)), NAMES),
      folders: unique([folderName(channel.cwd)], FOLDERS),
    });
  }
  const page = await read('channels.read', { channelId, threadId, limit: POSTS });
  const thread = page.threads?.[0] ?? {};
  const posts = page.posts.filter((p) => (p.id === threadId || p.threadId === threadId) &&
    !p.deletedAt && !p.withdrawnAt && !p.taint && !p.notice && p.state !== 'working' && p.text);
  const speaker = (author) => (author?.kind === 'bot' ? names.get(author.botId) ?? 'bot' : author?.kind === 'human' ? 'person' : 'other');
  const running = [...Object.keys(thread.sessions ?? {}), ...posts.filter((p) => p.author?.kind === 'bot').map((p) => p.author.botId)];
  // このスレッドの bot の会話が実際に動いている場所（場所を選んでいないスレッドは bot の既定の場所で動く）
  const sessions = await Promise.all(Object.values(thread.sessions ?? {}).slice(0, FOLDERS)
    .map((sessionId) => read('sessions.get', { sessionId }).catch(() => null)));
  return compact({
    channel: channel.name,
    thread: thread.title || thread.autoTitle,
    bots: unique([...running, ...mentions].map((id) => names.get(id)), NAMES),
    folders: unique([...sessions.map((s) => s?.cwd), ...Object.values(thread.placeChoice ?? {}).map((p) => p?.cwd), thread.initialCwd, channel.cwd].map(folderName), FOLDERS),
    messages: recent(posts.map((p) => ({ from: speaker(p.author), text: p.text }))),
  });
}

async function chatContext({ sessionId }, { read }) {
  const session = await read('sessions.get', { sessionId });
  const page = await read('sessions.read', { sessionId, before: MESSAGES, after: 0, maxChars: EACH }).catch(() => null);
  const messages = (page?.messages ?? [])
    .map((m) => ({ from: m.role === 'user' ? 'person' : 'assistant', text: stripInjectedContext(stripMetaLeadingNotes(m.text)).trim() }))
    // Pleiad が添えた知らせ（<…> で始まる行）は発言ではない
    .filter((m) => m.text && !m.text.startsWith('<'));
  return compact({
    title: session.title === '(no title)' ? '' : session.title,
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
