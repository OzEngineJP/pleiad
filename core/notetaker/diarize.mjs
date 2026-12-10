// ノートテイカーの「話者を分ける」: 行ごとの声の特徴（話者の埋め込み。音ではない）を、話し手ごとの群にまとめ、行に話し手の鍵を当てる。
// 特徴を取るのは core/voice/voiceprint.mjs（PC の中の CAM++）。ここは数だけを扱い、Node の部品は読まない（試験と画面の側の当て直しも使う）。
//
// まとめ方（2026-12 に録った会議で手法を比べて決めた「long1s @ 0.55」）:
//   - 声が 1 秒以上ある行だけを、コサインの平均連結（average linkage）でまとめ、似ている度合い 0.55 で切る
//   - 声の合計が 4 秒に満たない群（相づちだけの群など）は、いちばん近い大きな群へ寄せる
//   - 1 秒に満たない行（相づち）は、いちばん近い群の中心へ寄せる
// マイクの行と PC の音の行は別々にまとめる（マイク = m1・m2…、PC の音 = p1・p2…）。マイク = 自分・PC の音 = 相手 はいつも守る。
import { applySpeakers } from './record.mjs';

export const CLUSTER_THRESHOLD = 0.55;
export const LONG_ROW_MS = 1000;
export const MIN_CLUSTER_MS = 4000;

const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

/** 長さ 1 にそろえる（コサインを内積で測るため） */
export function unit(vector) {
  let n = 0;
  for (let i = 0; i < vector.length; i++) n += vector[i] * vector[i];
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = vector[i] / n;
  return out;
}

/** 平均連結の木（NN-chain。O(n²)）。返すのは [a, b, 距離] のつなぎの並び（距離の小さい順） */
function linkage(vectors) {
  const n = vectors.length;
  const D = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) D[i * n + j] = D[j * n + i] = 1 - dot(vectors[i], vectors[j]);
  const size = new Int32Array(n).fill(1);
  const active = new Uint8Array(n).fill(1);
  const merges = [];
  const chain = [];
  for (let alive = n; alive > 1;) {
    if (!chain.length) chain.push(active.indexOf(1));
    const a = chain[chain.length - 1];
    const prev = chain.length >= 2 ? chain[chain.length - 2] : -1;
    let best = prev, bd = prev >= 0 ? D[a * n + prev] : Infinity;
    for (let j = 0; j < n; j++) if (active[j] && j !== a && D[a * n + j] < bd) { bd = D[a * n + j]; best = j; }
    if (best !== prev) { chain.push(best); continue; }
    chain.pop(); chain.pop();
    const na = size[a], nb = size[prev];
    for (let k = 0; k < n; k++) {
      if (!active[k] || k === a || k === prev) continue;
      D[a * n + k] = D[k * n + a] = (na * D[a * n + k] + nb * D[prev * n + k]) / (na + nb);
    }
    active[prev] = 0;
    size[a] = na + nb;
    alive--;
    merges.push([a, prev, bd]);
  }
  return merges.sort((x, y) => x[2] - y[2]);
}

function cut(n, merges, threshold) {
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (const [a, b, h] of merges) { if (h > 1 - threshold) break; parent[find(b)] = find(a); }
  const dense = new Map();
  return Array.from({ length: n }, (_, i) => { const r = find(i); if (!dense.has(r)) dense.set(r, dense.size); return dense.get(r); });
}

function centroids(vectors, labels, k) {
  const sums = Array.from({ length: k }, () => new Float64Array(vectors[0].length));
  vectors.forEach((v, i) => { const s = sums[labels[i]]; for (let d = 0; d < v.length; d++) s[d] += v[d]; });
  return sums.map(unit);
}

const nearest = (vector, centers, among = centers.map((_, i) => i)) => {
  let best = among[0], score = -Infinity;
  for (const c of among) { const s = dot(vector, centers[c]); if (s > score) { score = s; best = c; } }
  return best;
};

/**
 * 声の特徴を群に分ける。items = [{ e: 長さ 1 の数の並び, d: 声のあった ms }]。返すのは items と同じ順の群の番号（0 から、最初に出た順）
 * @param {{ e: ArrayLike<number>, d: number }[]} items
 */
export function clusterVoices(items, { threshold = CLUSTER_THRESHOLD } = {}) {
  if (!items.length) return [];
  const longs = items.map((item, i) => item.d >= LONG_ROW_MS ? i : -1).filter(i => i >= 0);
  // 長い行が 1 つも無ければ、全部の行でまとめる（短い相づちだけの会議）
  const base = longs.length ? longs : items.map((_, i) => i);
  const vectors = base.map(i => items[i].e);
  let labels = base.length > 1 ? cut(base.length, linkage(vectors), threshold) : [0];
  let k = Math.max(...labels) + 1;
  const voiced = new Float64Array(k);
  base.forEach((i, j) => { voiced[labels[j]] += items[i].d; });
  const big = [...voiced.keys()].filter(c => voiced[c] >= MIN_CLUSTER_MS);
  if (big.length && big.length < k) {
    const centers = centroids(vectors, labels, k);
    labels = labels.map(c => voiced[c] >= MIN_CLUSTER_MS ? c : nearest(centers[c], centers, big));
  }
  const centers = centroids(vectors, labels, k);
  const full = new Array(items.length).fill(-1);
  base.forEach((i, j) => { full[i] = labels[j]; });
  const present = [...new Set(labels)];
  for (let i = 0; i < items.length; i++) if (full[i] < 0) full[i] = nearest(items[i].e, centers, present);
  // 最初に出た順の番号に振り直す
  const order = new Map();
  return full.map(c => { if (!order.has(c)) order.set(c, order.size); return order.get(c); });
}

const median = values => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};
const keyNumber = (key, prefix) => { const m = new RegExp(`^${prefix}(\\d+)$`).exec(key); return m ? Number(m[1]) : 0; };

/**
 * 1 つの出どころ（マイクか PC の音）の行に鍵を当てる。
 * fresh = 今の鍵を見ずに分け直す（マイクの分け直し）。そうでなければ、前に当てた行（old）の鍵を群の多数で引き継ぎ、新しい群には次の番号を付ける。
 * selfFirst = 新しく番号を振るとき、マイクにいちばん大きく入った群（声の大きさの中央値が最大）を 1 番（= 自分）にする
 */
function assignChannel(rows, voices, prefix, { fresh, selfFirst }) {
  const items = rows.filter(row => voices.has(row.id));
  if (!items.length) return {};
  const labels = clusterVoices(items.map(row => voices.get(row.id)));
  const k = Math.max(...labels) + 1;
  const members = Array.from({ length: k }, () => []);
  items.forEach((row, i) => members[labels[i]].push(row));
  const keys = new Array(k).fill(null);
  const taken = new Set();
  if (!fresh) {
    // 前に当てた鍵を引き継ぐ: 大きい群から順に、群の中の前の行でいちばん多い鍵（まだ使っていないもの）
    const bySize = [...members.keys()].sort((a, b) => members[b].length - members[a].length);
    for (const c of bySize) {
      const counts = new Map();
      for (const row of members[c]) if (row.old && keyNumber(row.speaker, prefix)) counts.set(row.speaker, (counts.get(row.speaker) ?? 0) + 1);
      const best = [...counts].filter(([key]) => !taken.has(key)).sort((a, b) => b[1] - a[1])[0];
      if (best) { keys[c] = best[0]; taken.add(best[0]); }
    }
  }
  let next = Math.max(0, ...[...taken].map(key => keyNumber(key, prefix)), ...(fresh ? [] : rows.filter(row => row.old).map(row => keyNumber(row.speaker, prefix)))) + 1;
  const open = [...members.keys()].filter(c => keys[c] === null);
  if (selfFirst && !taken.size && open.length) {
    const loud = open.reduce((best, c) => median(members[c].map(row => voices.get(row.id).l ?? 0)) > median(members[best].map(row => voices.get(row.id).l ?? 0)) ? c : best, open[0]);
    keys[loud] = prefix + next++;
  }
  for (const c of open) if (keys[c] === null) keys[c] = prefix + next++;
  const assign = {};
  // 引き継ぐときは、前に当てた行の鍵は変えない（見直した後の行を動かさない）
  items.forEach((row, i) => { if (fresh || !row.old) assign[row.id] = keys[labels[i]]; });
  return assign;
}

/**
 * 行に話し手の鍵を当てる案を作る（core/notetaker/record.mjs の applySpeakers に渡す）。
 * @param {{ rows: { id: string, source: string, speaker: string, old?: boolean }[], voices: Map<string, { e: ArrayLike<number>, d: number, l?: number }>,
 *   split: 'them' | 'all', mic?: 'keep' | 'fresh', pc?: boolean }} d
 *   old = この録音より前に当てた行。mic: 'fresh' = マイクの行を今の鍵を見ずに分け直す（⋯ の「話者を分ける」を変えたとき）。pc: false = PC の音の行は変えない
 * @returns {{ assign: Record<string, string>, me: string | null, resetMic: boolean }}
 *   me = 「自分」にする鍵（null は変えない）。resetMic = マイク側の名前と「自分」の入れ替えを外す
 */
export function planSpeakers({ rows, voices, split, mic = 'keep', pc = true }) {
  const assign = {};
  if (pc) Object.assign(assign, assignChannel(rows.filter(row => row.source === 'system'), voices, 'p', { fresh: false, selfFirst: false }));
  const micRows = rows.filter(row => row.source === 'mic');
  if (split !== 'all') {
    // 相手だけ: マイクの行は全部「自分」（m1）
    for (const row of micRows) if (mic === 'fresh' || !row.old) assign[row.id] = 'm1';
    return { assign, me: mic === 'fresh' ? 'm1' : null, resetMic: mic === 'fresh' };
  }
  const fresh = mic === 'fresh' || !micRows.some(row => row.old);
  Object.assign(assign, assignChannel(micRows, voices, 'm', { fresh, selfFirst: true }));
  return { assign, me: fresh && micRows.some(row => assign[row.id]) ? 'm1' : null, resetMic: fresh };
}

/**
 * 当てる案を記録に当てる（画面が使う）。resetMic なら、マイク側の鍵（m で始まる）の名前を外し、「自分」を m1 に戻す
 * @param {{ rows: object[], speakers?: Record<string, object>, me?: string }} transcript
 * @param {{ assign: Record<string, string>, me: string | null, resetMic: boolean }} plan
 */
export function applyPlan(transcript, plan) {
  const valid = /^[a-z][a-z0-9-]{0,31}$/;
  const { rows } = applySpeakers(transcript, plan.assign);
  let speakers = transcript.speakers ?? {};
  if (plan.resetMic) speakers = Object.fromEntries(Object.entries(speakers).filter(([key]) => !/^m\d+$/.test(key) || key === 'm1'));
  const me = plan.me && valid.test(plan.me) ? plan.me : transcript.me;
  return { ...transcript, rows, speakers, ...(me ? { me } : {}) };
}
