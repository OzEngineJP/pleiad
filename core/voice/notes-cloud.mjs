// ノートテイカーの「話者を分ける」の切り替え先: OpenRouter の microsoft/mai-transcribe-2（diarize）。
// 主は PC の中の CAM++（voiceprint.mjs）。PC で動かせない・追いつかないときに、人が同意したときだけ使う（音を外へ送るため）。
// 送るのは、録った間にメモリーにだけ置いた行ごとの音を、出どころ（マイク・PC の音）ごとにつないだもの。返った語の話し手を、時刻の重なりで行に当てる。
// 1 回に送れるのは 8 分まで（上流の約 25 MB）。長い録音は 8 分ずつに切り、隣どうしを 1 分重ねて順に送り、重なった行で話し手をつなぐ。
// 結果は、話し手ごとに 1 つの乱数の向き（長さ 1）を「声の特徴」として返し、PC の中で分けたときと同じまとめ方（diarize.mjs）に通す。
// 向きは呼ぶたびに新しく作る（別の回の「話し手 0」どうしを同じ人とみなさない）。
import { postOpenRouter } from './openrouter.mjs';
import { wavFromS16 } from './pcm.mjs';
import { unit } from '../notetaker/diarize.mjs';

export const CLOUD_MODEL = 'microsoft/mai-transcribe-2';
export const CLOUD_VOICE_MODEL = 'openrouter-mai-transcribe-2';   // 置き場所に書く「モデル」（PC の中の特徴と混ぜない）
export const CLOUD_DIM = 64;
/** 1 回に送れる長さ。上流の上限（約 25 MB）に base64 で収まる長さ。これより長い録音は切って順に送る（cloudChunks） */
export const CLOUD_MAX_MS = 8 * 60_000;
/** 切れ目どうしを重ねる長さ（重なった行の多数決で、前の切れ目の話し手とつなぐ） */
export const CLOUD_OVERLAP_MS = 60_000;
/** 切れ目を同時に送る数 */
const CLOUD_PARALLEL = 3;
/** 送るために持っておく音の合計の上限（出どころを合わせて。約 173 MB）。越えたら持つのをやめ、OpenRouter へ送る提案は出さない */
export const CLOUD_KEEP_MS = 90 * 60_000;
const SAMPLE_RATE = 16000;
const GAP_MS = 300;
const HEADERS_TIMEOUT_MS = 120_000;

const msToBytes = ms => Math.round(ms * SAMPLE_RATE / 1000) * 2;

/** 乱数の向き（64 次元の乱数どうしは、ほぼ直交する） */
function randomDirection(random) {
  const v = new Float32Array(CLOUD_DIM);
  for (let i = 0; i < CLOUD_DIM; i++) v[i] = random() * 2 - 1;
  return unit(v);
}

/**
 * 1 つの出どころの行をつないで送り、行ごとの話し手の番号を返す。
 * @param {{ id: string, pcm: Uint8Array }[]} rows 話した順
 * @returns {Promise<Map<string, string>>} 行の id → 上流の話し手の番号（語が無かった行は入らない）
 */
export async function cloudSpeakers(config, rows, { language = '', signal, log = () => {} } = {}) {
  const gap = new Uint8Array(msToBytes(GAP_MS));
  const spans = [];
  let length = 0;
  for (const row of rows) {
    const start = length / 2 / SAMPLE_RATE;
    length += row.pcm.length - (row.pcm.length % 2);
    spans.push({ id: row.id, start, end: length / 2 / SAMPLE_RATE });
    length += gap.length;
  }
  const joined = new Uint8Array(length);
  let at = 0;
  for (const row of rows) { joined.set(row.pcm.subarray(0, row.pcm.length - (row.pcm.length % 2)), at); at += row.pcm.length - (row.pcm.length % 2) + gap.length; }
  const wav = wavFromS16(joined, SAMPLE_RATE);
  const body = { model: CLOUD_MODEL, input_audio: { data: Buffer.from(wav).toString('base64'), format: 'wav' }, ...(language ? { language } : {}),
    response_format: 'verbose_json', timestamp_granularities: ['word', 'segment'], diarize: true };
  const startedAt = Date.now();
  const { response } = await postOpenRouter(config, '/audio/transcriptions', body, { headersTimeoutMs: HEADERS_TIMEOUT_MS, signal, retry: true });
  const json = await response.json().catch(() => null);
  const pieces = (Array.isArray(json?.words) && json.words.length ? json.words : Array.isArray(json?.segments) ? json.segments : [])
    .filter(piece => Number.isFinite(piece?.start) && Number.isFinite(piece?.end) && piece.speaker !== undefined && piece.speaker !== null);
  log('notes.cloud_diarize', { rows: rows.length, audioMs: Math.round(joined.length / 2 / SAMPLE_RATE * 1000), pieces: pieces.length, tookMs: Date.now() - startedAt, cost: json?.usage?.cost ?? null });
  const out = new Map();
  for (const span of spans) {
    const weight = new Map();
    for (const piece of pieces) {
      const overlap = Math.min(span.end, piece.end) - Math.max(span.start, piece.start);
      if (overlap > 0) weight.set(String(piece.speaker), (weight.get(String(piece.speaker)) ?? 0) + overlap);
    }
    const best = [...weight].sort((a, b) => b[1] - a[1])[0];
    if (best) out.set(span.id, best[0]);
  }
  return out;
}

const rowMs = row => (row.pcm.length - (row.pcm.length % 2)) / 2 / SAMPLE_RATE * 1000;

/**
 * 1 回に送れる長さ（つないだ音と間）に収まるように、行を切り分ける。隣どうしは overlapMs ぶんの行を重ねる（重なった行で話し手をつなぐ）。
 * 1 行が maxMs を超えるときは、その行の頭だけを送る。
 * @template {{ pcm: Uint8Array }} T
 * @param {T[]} rows 話した順
 * @returns {T[][]}
 */
export function cloudChunks(rows, { maxMs = CLOUD_MAX_MS, overlapMs = CLOUD_OVERLAP_MS } = {}) {
  const fitted = rows.map(row => rowMs(row) + GAP_MS > maxMs ? { ...row, pcm: row.pcm.subarray(0, msToBytes(maxMs - GAP_MS)) } : row);
  const chunks = [];
  let start = 0;
  while (start < fitted.length) {
    let end = start, total = 0;
    while (end < fitted.length && total + rowMs(fitted[end]) + GAP_MS <= maxMs) { total += rowMs(fitted[end]) + GAP_MS; end++; }
    end = Math.max(end, start + 1);
    chunks.push(fitted.slice(start, end));
    if (end >= fitted.length) break;
    // 次の始まり: 終わりから overlapMs ぶん戻った行（少なくとも 1 行は進む）
    let back = end, kept = 0;
    while (back - 1 > start && kept + rowMs(fitted[back - 1]) + GAP_MS <= overlapMs) { kept += rowMs(fitted[back - 1]) + GAP_MS; back--; }
    start = Math.max(start + 1, back);
  }
  return chunks;
}

/**
 * 前の切れ目までの話し手（全体の番号）と、新しい切れ目の話し手（上流の番号）を、重なった行の多数決でつなぐ。
 * 多く重なった組から順に決め、つなげなかった上流の番号は新しい話し手にする。
 * @param {Map<string, number>} global 行の id → 全体の話し手（書き足す）
 * @param {Map<string, string>} local 行の id → この切れ目の上流の番号
 * @param {() => number} fresh 新しい全体の番号を出す
 */
export function linkSpeakers(global, local, fresh) {
  const votes = new Map();   // `${上流}\u0000${全体}` -> 数
  for (const [id, label] of local) {
    const known = global.get(id);
    if (known === undefined) continue;
    const key = `${label}\u0000${known}`;
    votes.set(key, (votes.get(key) ?? 0) + 1);
  }
  const map = new Map(), used = new Set();
  for (const [key] of [...votes].sort((a, b) => b[1] - a[1])) {
    const [label, known] = key.split('\u0000');
    if (map.has(label) || used.has(Number(known))) continue;
    map.set(label, Number(known)); used.add(Number(known));
  }
  for (const [id, label] of local) {
    if (!map.has(label)) map.set(label, fresh());
    if (!global.has(id)) global.set(id, map.get(label));   // 重なった行は前の切れ目の答えのまま
  }
  return global;
}

/**
 * 出どころごとに送り、diarize.mjs に通せる「声の特徴」にする。長い録音は CLOUD_MAX_MS ずつに切って順に送り、重ねた行で話し手をつなぐ。
 * @param {{ id: string, source: 'mic'|'system', pcm: Uint8Array, d: number, l: number }[]} rows
 * @param {{ sources: string[], language?: string, signal?: AbortSignal, log?: Function, random?: () => number, maxMs?: number, overlapMs?: number }} options
 * @returns {Promise<Map<string, { e: Float32Array, d: number, l: number }>>}
 */
export async function cloudVoices(config, rows, { sources, language, signal, log, random = Math.random, maxMs = CLOUD_MAX_MS, overlapMs = CLOUD_OVERLAP_MS }) {
  const voices = new Map();
  for (const source of sources) {
    const own = rows.filter(row => row.source === source);
    if (!own.length) continue;
    // 切れ目は CLOUD_PARALLEL 本ずつ同時に送り（長い会議でも待ちを短く）、つなぐのは話した順
    const chunks = cloudChunks(own, { maxMs, overlapMs });
    const answers = new Array(chunks.length);
    // 1 つ落ちたら、送っている途中のほかの切れ目も止め、残りは送らない（分けた結果は全部そろったときだけ使う。無駄な費用を掛けない）
    const stop = new AbortController();
    const onAbort = () => stop.abort(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    let next = 0;
    try {
      await Promise.all(Array.from({ length: Math.min(CLOUD_PARALLEL, chunks.length) }, async () => {
        while (next < chunks.length && !stop.signal.aborted) {
          const index = next++;
          try { answers[index] = await cloudSpeakers(config, chunks[index], { language, signal: stop.signal, log }); }
          catch (error) { stop.abort(error); throw error; }
        }
      }));
      // 止められた（呼んだ側の signal）なら、そろっていない答えでつながない
      stop.signal.throwIfAborted();
    } finally { signal?.removeEventListener('abort', onAbort); }
    const global = new Map();
    let count = 0;
    for (const answer of answers) linkSpeakers(global, answer, () => count++);
    const directions = new Map();
    for (const row of own) {
      const speaker = global.get(row.id);
      if (speaker === undefined) continue;
      if (!directions.has(speaker)) directions.set(speaker, randomDirection(random));
      voices.set(row.id, { e: directions.get(speaker), d: row.d, l: row.l });
    }
  }
  return voices;
}
