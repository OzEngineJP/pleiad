// ノートテイカーのブロック（notetaker）の記録の形。ページのノートテイカー。
// ページの本文の検証（core/workspace-data/document.mjs）・Markdown への書き出し・画面（web/ui/workspace-pages/notetaker）が使う。Node の部品は読まない（画面も読む）。
//
// ブロックの attrs（すべて JSON。録っている途中・要約を作っている途中は画面だけの状態で、記録には残さない）
//   title        見出し
//   language     'auto' か言語の符号（'ja'・'en' など）。auto は設定 › 聞き取りの言語
//   format       要約の形 'auto' | 'team' | 'standup' | 'sales' | 'custom'。formatNote = custom のときの指示
//   memo         [{ id?, at?, text, checked? }]  会議の中で書いたメモ。画面は文字起こしの at の位置に混ぜて出す（at が無いメモは先頭）。
//                  id = 要約の根拠（cites）が指す名前。at = 1 字目を打った時の、録り始めからの ms（録る前に書いたものには無い）。
//                  checked（真偽）があれば済みの印付きの行（前の作りの「[ ] 」の書き方。新しくは作らない）
//   startedAt / endedAt  ISO の日時。durationMs = 録った長さの合計（続けて録ると足す）
//   transcript   { v: 1, rows: [{ id, at, end, source, speaker, text, post? }], speakers: { [key]: { name?, kind?, ref? } }, me? }
//                  at・end は始まりからの ms。source は行の出どころ（mic = この PC のマイク、system = PC の音、file = 音声ファイル、call = 通話のスレッドの投稿）。
//                  speaker は話し手の鍵。行の形は出どころに縛られない（出どころと話し手を分けて持つ）:
//                    - 録った行は出どころから決めた既定（mic → m1、ほか → p1）で始まる。声で分ける仕組みが、マイクの行も PC の音の行も
//                      applySpeakers で後から差し替える（何度でも。分け直し・「相手だけ」に戻すも同じ口）
//                    - 通話の行は投稿した人（bot も）の鍵（c1・c2…）。speakers[key] に名前・kind（person | bot）・ref（投稿した人の id）を持つ
//                  me は「自分」と出す鍵（無ければ m1）。「自分」の入れ替えは me を変えるだけで、全部の行と要約の担当（鍵で持つ）が付いてくる。
//                  名前（speakers[key].name）が無い鍵は、画面が既定の名前（自分・相手・相手 n・同席 n）を出す（speakerLabel）
//                  post は通話の行の元の投稿の id。投稿が直った・消えたら addPost・removePost で行を追う
//   summary      { v: 1, agent?, fallback?, model, at, sections: [{ kind: 'decisions' | 'todos' | 'topics', items: [{ text, done?, owner?, cites: [rowId] }] }] }
//                  owner は話し手の鍵。cites は根拠の行かメモの id（消えた行・メモの id は画面が飛ばす）
//   split        マイクの行も声で分けるか。'them'（相手だけ。既定）| 'all'（全員）
//   origin       ブロックの出どころが通話のとき { kind: 'call', thread, call?, channel?, org?, host?, name?, dm? }（無ければこの PC で録った。name はチャンネルの名前、host は通話のホスト）。
//                  thread は、PC が閉じていた間に直った・消えた投稿を、次に同期したときに追うため
//   voices       声の特徴（音ではない）の置き場所 { v: 1, model, dim, ref }。1 行 dim 個の数を、行の id ごとに、この PC のデータの場所の
//                  notetaker-voices/<ref>.json に置く（ページの文書にも同期にも入れない。core/voice/notes-voices.mjs）。
//                  分け直しに使う（ファイルのある録った PC でだけ）。分け直すたびに新しい ref になる。どのブロックにも指されなくなった
//                  ファイルは、録った PC の整理が消す（文字起こしを消す clearedRecording・ブロックやページを消す・ほかの PC や AI が消す、のどれでも）

export const NOTETAKER_LIMITS = Object.freeze({
  title: 200,
  text: 4000,          // 1 行・1 項目の文字
  memoRows: 500,
  rows: 8000,          // 3 時間でおよそ 2,000 行
  speakers: 32,
  speakerName: 60,
  items: 100,          // 要約の 1 つの節の項目
  cites: 20,
  formatNote: 500,
  ref: 120,            // 投稿・スレッド・人の id
  voiceDim: 4096,
});
/** これより短い会議は要約しない（中身が足りず、作り話になりやすい。画面も、要約の入口を出すか決めるのに読む） */
export const MIN_SUMMARY_MS = 60_000;
export const FORMATS =Object.freeze(['auto', 'team', 'standup', 'sales', 'custom']);
export const SOURCES = Object.freeze(['mic', 'system', 'file', 'call']);
export const SECTION_KINDS = Object.freeze(['decisions', 'todos', 'topics']);
export const SPLITS = Object.freeze(['them', 'all']);
export const SPEAKER_KINDS = Object.freeze(['person', 'bot']);
const SPEAKER_KEY = /^[a-z][a-z0-9-]{0,31}$/;
const ROW_ID = /^[a-z0-9-]{1,40}$/i;
const LANGUAGE = /^(auto|[a-z]{2,3}(-[A-Za-z0-9]{2,8})?)$/;
const FILE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;   // 添付と同じ（core/workspace-data-core/validation.mjs の isId）
const SELF_DEFAULT = 'm1';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value, max = NOTETAKER_LIMITS.text) => typeof value === 'string' && value.length <= max && !value.includes('\0');
const isRef = value => isText(value, NOTETAKER_LIMITS.ref) && value.length > 0 && !/[\x00-\x1f]/.test(value);
const isMs = value => Number.isFinite(value) && value >= 0;
const isDate = value => typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
const optional = (value, test) => value === undefined || test(value);

/** 既定の話し手。行の出どころからだけ決める（声で分ける前） */
export const defaultSpeaker = source => source === 'mic' ? SELF_DEFAULT : 'p1';

export const emptyTranscript = () => ({ v: 1, rows: [], speakers: {}, me: SELF_DEFAULT });

/** 「自分」と出す鍵 */
export const selfKey = transcript => transcript?.me ?? SELF_DEFAULT;

/** 文字起こしを消すときの attrs の差分（声の特徴の別のファイルも、この差分を書くときに一緒に消す） */
export const clearedRecording = () => ({ transcript: null, summary: null, voices: null, startedAt: null, endedAt: null, durationMs: null });

function validSpeaker(value) {
  return isObject(value) && optional(value.name, name => isText(name, NOTETAKER_LIMITS.speakerName))
    && optional(value.kind, kind => SPEAKER_KINDS.includes(kind)) && optional(value.ref, isRef);
}

function validTranscript(value) {
  if (!isObject(value) || value.v !== 1 || !Array.isArray(value.rows) || value.rows.length > NOTETAKER_LIMITS.rows || !isObject(value.speakers ?? {})) return false;
  if (!optional(value.me, key => SPEAKER_KEY.test(key))) return false;
  const speakers = Object.entries(value.speakers ?? {});
  if (speakers.length > NOTETAKER_LIMITS.speakers || !speakers.every(([key, speaker]) => SPEAKER_KEY.test(key) && validSpeaker(speaker))) return false;
  return value.rows.every(row => isObject(row) && ROW_ID.test(row.id) && isMs(row.at) && isMs(row.end) && row.end >= row.at
    && SOURCES.includes(row.source) && SPEAKER_KEY.test(row.speaker) && isText(row.text) && optional(row.post, isRef));
}

function validSummary(value) {
  if (!isObject(value) || value.v !== 1 || !Array.isArray(value.sections) || value.sections.length > SECTION_KINDS.length) return false;
  if (value.agent !== undefined && !isText(value.agent, 120)) return false;
  const reason = value.fallback;
  if (reason !== undefined && (!isObject(reason) || !isText(reason.agent, 120)
    || (reason.until != null && !Number.isFinite(reason.until)) || (reason.limited !== undefined && typeof reason.limited !== 'boolean'))) return false;
  if (value.model !== undefined && !isText(value.model, 120)) return false;
  if (value.at !== undefined && !isDate(value.at)) return false;
  return value.sections.every(section => isObject(section) && SECTION_KINDS.includes(section.kind) && Array.isArray(section.items)
    && section.items.length <= NOTETAKER_LIMITS.items && section.items.every(item => isObject(item) && isText(item.text)
      && (item.done === undefined || typeof item.done === 'boolean') && (item.owner === undefined || SPEAKER_KEY.test(item.owner))
      && Array.isArray(item.cites) && item.cites.length <= NOTETAKER_LIMITS.cites && item.cites.every(id => ROW_ID.test(id))));
}

const validOrigin = value => isObject(value) && value.kind === 'call' && isRef(value.thread)
  && ['call', 'channel', 'org', 'host'].every(key => optional(value[key], isRef)) && optional(value.name, v => isText(v, 200))
  && optional(value.dm, v => typeof v === 'boolean');

const validVoices = value => isObject(value) && value.v === 1 && isText(value.model, 120) && Number.isSafeInteger(value.dim)
  && value.dim > 0 && value.dim <= NOTETAKER_LIMITS.voiceDim && typeof value.ref === 'string' && FILE_ID.test(value.ref);

/** ブロックの attrs が記録の形に合うか（ページの本文の検証が使う。足りない項目は既定で読むので、無くてよい） */
export function isNotetakerAttrs(attrs) {
  if (!isObject(attrs)) return false;
  const { title, language, format, formatNote, memo, startedAt, endedAt, durationMs, transcript, summary, split, origin, voices } = attrs;
  if (title !== undefined && !isText(title, NOTETAKER_LIMITS.title)) return false;
  if (language !== undefined && !(typeof language === 'string' && LANGUAGE.test(language))) return false;
  if (format !== undefined && !FORMATS.includes(format)) return false;
  if (formatNote !== undefined && !isText(formatNote, NOTETAKER_LIMITS.formatNote)) return false;
  if (memo !== undefined && !(Array.isArray(memo) && memo.length <= NOTETAKER_LIMITS.memoRows
    && memo.every(row => isObject(row) && isText(row.text) && (row.checked === undefined || typeof row.checked === 'boolean')
      && optional(row.id, value => typeof value === 'string' && ROW_ID.test(value)) && optional(row.at, isMs)))) return false;
  if (startedAt !== undefined && !isDate(startedAt)) return false;
  if (endedAt !== undefined && !isDate(endedAt)) return false;
  if (durationMs !== undefined && !isMs(durationMs)) return false;
  if (transcript !== undefined && !validTranscript(transcript)) return false;
  if (summary !== undefined && !validSummary(summary)) return false;
  if (!optional(split, value => SPLITS.includes(value))) return false;
  if (!optional(origin, validOrigin)) return false;
  if (!optional(voices, validVoices)) return false;
  return true;
}

/** 2 文字ずつの重なり（Dice）。0〜1。空白・記号は見ない */
export function similarity(a, b) {
  const grams = text => {
    const plain = String(text).toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const out = new Map();
    for (let i = 0; i < plain.length - 1; i++) out.set(plain.slice(i, i + 2), (out.get(plain.slice(i, i + 2)) ?? 0) + 1);
    return out;
  };
  const x = grams(a), y = grams(b);
  let shared = 0, total = 0;
  for (const count of x.values()) total += count;
  for (const count of y.values()) total += count;
  for (const [gram, count] of x) shared += Math.min(count, y.get(gram) ?? 0);
  return total ? (2 * shared) / total : 0;
}

const ECHO_SIMILARITY = 0.6;
const ECHO_SLACK_MS = 1500;
/** マイクの行が PC の音の行の拾い直し（スピーカーから出た相手の声をマイクが拾ったもの）か。時刻が重なり、文字がよく似ている */
const echoOf = (mic, system) => mic.at <= system.end + ECHO_SLACK_MS && system.at <= mic.end + ECHO_SLACK_MS
  && similarity(mic.text, system.text) >= ECHO_SIMILARITY;

const sorted = (rows, row) => {
  const at = rows.findIndex(other => other.at > row.at);
  return at < 0 ? [...rows, row] : [...rows.slice(0, at), row, ...rows.slice(at)];
};

/**
 * 行を足す（時刻の順に並べる）。マイクが PC の音を拾い直した行は残さない（後から届いたほうを見て、マイクの側を落とす）。
 * 上限の行数を超えたら足さない。新しい記録を返す（元は変えない）
 */
export function addRow(transcript, row) {
  const base = transcript ?? emptyTranscript();
  if (base.rows.length >= NOTETAKER_LIMITS.rows) return base;
  let rows = base.rows;
  if (row.source === 'mic' && rows.some(other => other.source === 'system' && echoOf(row, other))) return base;
  if (row.source === 'system') rows = rows.filter(other => !(other.source === 'mic' && echoOf(other, row)));
  return { ...base, rows: sorted(rows, row) };
}

/** 話し手の名前を変える（その話し手の全部の行と、要約の担当に効く。名前は鍵に付くので、行は書き換えない）。空なら既定の名前に戻す */
export function renameSpeaker(transcript, key, name) {
  const base = transcript ?? emptyTranscript();
  const trimmed = String(name ?? '').trim().slice(0, NOTETAKER_LIMITS.speakerName);
  const { name: _old, ...rest } = base.speakers?.[key] ?? {};
  const speaker = trimmed ? { ...rest, name: trimmed } : rest;
  const speakers = { ...(base.speakers ?? {}) };
  if (Object.keys(speaker).length) speakers[key] = speaker; else delete speakers[key];
  return { ...base, speakers };
}

/** 「自分」を別の話し手と入れ替える。me を変えるだけなので、全部の行と要約の担当が付いてくる */
export const setSelf = (transcript, key) => SPEAKER_KEY.test(key) ? { ...(transcript ?? emptyTranscript()), me: key } : transcript;

/**
 * 声で話し手を分けた結果を当てる（core/notetaker/diarize.mjs の applyPlan が、名前と「自分」の扱いを足して使う）。assignments = { [rowId]: speakerKey }。
 * マイクの行にも PC の音の行にも当てられ、何度でも当て直せる（分け直す・「相手だけ」に戻すと、マイクの行を selfKey に当て直す）。
 * 鍵はマイクの群が m1・m2…、PC の音の群が p1・p2… の形にし、名前は renameSpeaker で付ける。当てない行は今の話し手のまま
 */
export function applySpeakers(transcript, assignments) {
  const valid = Object.fromEntries(Object.entries(assignments ?? {}).filter(([, key]) => SPEAKER_KEY.test(key)));
  return { ...transcript, rows: transcript.rows.map(row => valid[row.id] ? { ...row, speaker: valid[row.id] } : row) };
}

/** 記録にある話し手の鍵（出てきた順） */
export const speakerKeys = transcript => [...new Set((transcript?.rows ?? []).map(row => row.speaker))];

/**
 * 話し手の出し方。名前があれば name、「自分」の鍵なら me、マイクの行だけの話し手は room（同席 n）、ほかは them（相手。2 人以上なら相手 n）。
 * 言葉は呼ぶ側が選ぶ（画面は翻訳、Markdown は speakerName）
 * @returns {{ kind: 'name', name: string } | { kind: 'me' } | { kind: 'room', n: number } | { kind: 'them', n?: number }}
 */
export function speakerLabel(transcript, key) {
  const name = transcript?.speakers?.[key]?.name;
  if (name) return { kind: 'name', name };
  const self = selfKey(transcript);
  if (key === self) return { kind: 'me' };
  const rows = transcript?.rows ?? [];
  const micOnly = other => rows.some(row => row.speaker === other) && rows.every(row => row.speaker !== other || row.source === 'mic');
  const unnamed = speakerKeys(transcript).filter(other => other !== self && !transcript?.speakers?.[other]?.name);
  if (micOnly(key)) return { kind: 'room', n: unnamed.filter(micOnly).indexOf(key) + 1 };
  const them = unnamed.filter(other => !micOnly(other));
  return them.length > 1 ? { kind: 'them', n: them.indexOf(key) + 1 } : { kind: 'them' };
}

const WORDS = Object.freeze({ me: 'Me', them: 'Them', room: 'Room' });
/** 素の文字での話し手の名前（検索・Markdown 用。言葉は words で替えられる） */
export function speakerName(transcript, key, words = WORDS) {
  const label = speakerLabel(transcript, key);
  if (label.kind === 'name') return label.name;
  if (label.kind === 'me') return words.me;
  return label.n ? `${words[label.kind]} ${label.n}` : words[label.kind];
}

// 投稿の id から行の id を決める（同じ投稿はいつも同じ行。同期し直しても重ならない）
function postRowId(postId) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < postId.length; i++) hash = Math.imul(hash ^ postId.charCodeAt(i), 0x01000193) >>> 0;
  return 'c-' + hash.toString(36);
}

/**
 * 通話のスレッドの投稿を行にする（終わった通話をページに写すとき。core/call/pages.mjs）。同じ投稿がもうあれば、文と話し手を差し替える（直した投稿を追う）。
 * post = { id, at（始まりからの ms）, author: { kind: 'person' | 'bot', id, name }, text }。selfId = この PC の持ち主の id（その人の鍵を「自分」にする）
 */
export function addPost(transcript, post, selfId) {
  const base = transcript ?? emptyTranscript();
  if (!isRef(post?.id) || !isRef(post?.author?.id) || !isMs(post.at)) return base;
  const speakers = { ...(base.speakers ?? {}) };
  let key = Object.keys(speakers).find(k => speakers[k].ref === post.author.id);
  if (!key) {
    const used = Object.keys(speakers).map(k => /^c(\d+)$/.exec(k)?.[1]).filter(Boolean).map(Number);
    if (Object.keys(speakers).length >= NOTETAKER_LIMITS.speakers) return base;
    key = 'c' + (Math.max(0, ...used) + 1);
  }
  speakers[key] = { ...speakers[key], name: String(post.author.name ?? '').slice(0, NOTETAKER_LIMITS.speakerName), kind: post.author.kind === 'bot' ? 'bot' : 'person', ref: post.author.id };
  const text = String(post.text ?? '').slice(0, NOTETAKER_LIMITS.text);
  const me = post.author.id === selfId ? key : base.me;
  const existing = base.rows.find(row => row.post === post.id);
  if (existing) return { ...base, speakers, me, rows: base.rows.map(row => row === existing ? { ...row, speaker: key, text } : row) };
  if (base.rows.length >= NOTETAKER_LIMITS.rows) return base;
  const row = { id: postRowId(post.id), at: post.at, end: post.at, source: 'call', speaker: key, text, post: post.id };
  return { ...base, speakers, me, rows: sorted(base.rows, row) };
}

/** 消えた投稿の行を外す（要約の根拠に残った id は、画面が飛ばす） */
export const removePost = (transcript, postId) => transcript ? { ...transcript, rows: transcript.rows.filter(row => row.post !== postId) } : transcript;

/** mm:ss（1 時間を超えたら h:mm:ss） */
export function clock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
  const two = n => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

/**
 * 検索・Markdown に使う素の文字（見出し・メモ・要約・文字起こし）。name は話し手の鍵 → 表示の名前
 * @param {object} attrs
 * @param {(key: string) => string} [name]
 */
export function notetakerText(attrs, name = key => speakerName(attrs?.transcript, key)) {
  const parts = [attrs?.title ?? ''];
  for (const row of attrs?.memo ?? []) parts.push(row.text);
  for (const section of attrs?.summary?.sections ?? []) for (const item of section.items) parts.push(item.text);
  for (const row of attrs?.transcript?.rows ?? []) parts.push(`${name(row.speaker)}: ${row.text}`);
  return parts.filter(Boolean).join('\n');
}
