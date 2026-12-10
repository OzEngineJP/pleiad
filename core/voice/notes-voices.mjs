// ノートテイカーの声の特徴（音ではない）の置き場所。この PC のデータの場所の notetaker-voices/<ref>.json に、ブロックごとに 1 つ。
// ページの文書にも同期にも入れない（ブロックの attrs には置き場所 voices = { v, model, dim, ref } だけを書く。core/notetaker/record.mjs）。
// 中身: { v: 1, model, dim, rows: { [行の id]: { e: 数の並び（Float32 の base64）, l: 声の大きさ, d: 声のあった ms } } }
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { NOTETAKER_LIMITS } from '../notetaker/record.mjs';

const REF = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;   // record.mjs の voices.ref と同じ形（道の外へ出ない）
const ROW_ID = /^[a-z0-9-]{1,40}$/i;

export const isVoicesRef = ref => typeof ref === 'string' && REF.test(ref);

const encode = vector => Buffer.from(Float32Array.from(vector).buffer).toString('base64');
function decode(text, dim) {
  const bytes = Buffer.from(String(text), 'base64');
  if (bytes.length !== dim * 4) return null;
  const out = new Float32Array(dim);
  for (let i = 0; i < dim; i++) out[i] = bytes.readFloatLE(i * 4);
  return out;
}

/** @param {{ dir: string, log?: Function }} d */
export function createVoicesStore({ dir, log = () => {} }) {
  const file = ref => path.join(dir, `${ref}.json`);
  return {
    /** ref の特徴を読む（無い・壊れている・モデルが違えば空）。Map<行の id, { e, l, d }> */
    read(ref, { model, dim }) {
      const out = new Map();
      if (!isVoicesRef(ref)) return out;
      let json;
      try { json = JSON.parse(fs.readFileSync(file(ref), 'utf8')); } catch { return out; }
      if (json?.v !== 1 || json.model !== model || json.dim !== dim || !json.rows || typeof json.rows !== 'object') return out;
      for (const [id, row] of Object.entries(json.rows).slice(0, NOTETAKER_LIMITS.rows)) {
        const e = ROW_ID.test(id) ? decode(row?.e, dim) : null;
        if (e) out.set(id, { e, l: Number(row.l) || 0, d: Number(row.d) || 0 });
      }
      return out;
    },
    /** 特徴を書く（keep に無い行は落とす = 消えた行の特徴を残さない）。ref が無ければ新しく作る。書いた ref を返す */
    write(ref, { model, dim }, voices, keep) {
      const target = isVoicesRef(ref) ? ref : randomUUID();
      const rows = {};
      let count = 0;
      for (const [id, voice] of voices) {
        if (!ROW_ID.test(id) || (keep && !keep.has(id)) || voice?.e?.length !== dim) continue;
        if (++count > NOTETAKER_LIMITS.rows) break;
        rows[id] = { e: encode(voice.e), l: Math.round((voice.l ?? 0) * 1e5) / 1e5, d: Math.round(voice.d ?? 0) };
      }
      fs.mkdirSync(dir, { recursive: true });
      const pending = path.join(dir, `.${randomUUID()}.part`);
      try {
        fs.writeFileSync(pending, JSON.stringify({ v: 1, model, dim, rows }));
        fs.renameSync(pending, file(target));
      } finally { fs.rmSync(pending, { force: true }); }
      log('notes.voices_written', { rows: count });
      return target;
    },
    /** 消す（文字起こしを消した・ブロックを消した）。無くてもよい */
    remove(ref) {
      if (!isVoicesRef(ref)) return false;
      fs.rmSync(file(ref), { force: true });
      log('notes.voices_removed', {});
      return true;
    },
  };
}
