// ノートテイカーの「話者を分ける」の切り替え先: OpenRouter の microsoft/mai-transcribe-2（diarize）。
// 主は PC の中の CAM++（voiceprint.mjs）。PC で動かせない・追いつかないときに、人が同意したときだけ使う（音を外へ送るため）。
// 送るのは、録った間にメモリーにだけ置いた行ごとの音を、出どころ（マイク・PC の音）ごとにつないだもの。返った語の話し手を、時刻の重なりで行に当てる。
// 結果は、話し手ごとに 1 つの乱数の向き（長さ 1）を「声の特徴」として返し、PC の中で分けたときと同じまとめ方（diarize.mjs）に通す。
// 向きは呼ぶたびに新しく作る（別の回の「話し手 0」どうしを同じ人とみなさない）。
import { postOpenRouter } from './openrouter.mjs';
import { wavFromS16 } from './pcm.mjs';
import { unit } from '../notetaker/diarize.mjs';

export const CLOUD_MODEL = 'microsoft/mai-transcribe-2';
export const CLOUD_VOICE_MODEL = 'openrouter-mai-transcribe-2';   // 置き場所に書く「モデル」（PC の中の特徴と混ぜない）
export const CLOUD_DIM = 64;
/** 1 回に送れる長さ（出どころごと）。上流の上限（約 25 MB）に base64 で収まる長さ */
export const CLOUD_MAX_MS = 8 * 60_000;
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

/**
 * 出どころごとに送り、diarize.mjs に通せる「声の特徴」にする。
 * @param {{ id: string, source: 'mic'|'system', pcm: Uint8Array, d: number, l: number }[]} rows
 * @param {{ sources: string[], language?: string, signal?: AbortSignal, log?: Function, random?: () => number }} options
 * @returns {Promise<Map<string, { e: Float32Array, d: number, l: number }>>}
 */
export async function cloudVoices(config, rows, { sources, language, signal, log, random = Math.random }) {
  const voices = new Map();
  for (const source of sources) {
    const own = rows.filter(row => row.source === source);
    if (!own.length) continue;
    const speakers = await cloudSpeakers(config, own, { language, signal, log });
    const directions = new Map();
    for (const row of own) {
      const speaker = speakers.get(row.id);
      if (speaker === undefined) continue;
      if (!directions.has(speaker)) directions.set(speaker, randomDirection(random));
      voices.set(row.id, { e: directions.get(speaker), d: row.d, l: row.l });
    }
  }
  return voices;
}
