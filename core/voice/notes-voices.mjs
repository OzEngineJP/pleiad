// ノートテイカーの声の特徴（音ではない）の置き場所。この PC のデータの場所の notetaker-voices/<ref>.json に、分けた回ごとに 1 つ。
// ページの文書にも同期にも入れない（ブロックの attrs には置き場所 voices = { v, model, dim, ref } だけを書く。core/notetaker/record.mjs）。
// 中身: { v: 1, model, dim, owner?, rows: { [行の id]: { e: 数の並び（Float32 の base64）, l: 声の大きさ, d: 声のあった ms } } }
//   owner = 書いたときのブロックの場所 { place: 'pc' | 'plus', page, block, tenant? }（整理で消してよいかの手がかり。無ければ消さない）
//
// 書くたびに新しい ref にする（前のファイルは書き換えない・消さない）。ブロックの複製・取り消し・ほかの PC との同期で、
// 同じ ref を 2 つのブロックが指していても、片方の分け直しがもう片方の特徴を壊さない。
// 消すのは整理（sweep）だけ: どのブロックにも指されていないと SWEEP_GRACE_MS 続けて分かったファイルを消す
// （ページの取り消しが効く 7 日より長く待つ。ページ・ブロックを消した・文字起こしを消した・ほかの PC や AI が消した、のどれでも同じ道で片付く）。
// 「指されていない」と言い切れるのは、この PC で書いたファイルが、この PC のページ（ゴミ箱も）を全部読んで見つからないときだけ
// （voicesReferenceCheck）。Plus へ出ていく ref は、出す前に pin して（owner を外して）ずっと残す。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { NOTETAKER_LIMITS } from '../notetaker/record.mjs';

const REF = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;   // record.mjs の voices.ref と同じ形（道の外へ出ない）
const ROW_ID = /^[a-z0-9-]{1,40}$/i;
const PAGE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const SWEEP_FILE = '.sweep.json';
/** 指されていないと分かってから消すまで（ページの取り消しが効く 7 日 + 1 日）。新しく書いたファイルも、この間は確かめない */
export const SWEEP_GRACE_MS = 8 * 24 * 60 * 60_000;
const PART_STALE_MS = 24 * 60 * 60_000;

export const isVoicesRef = ref => typeof ref === 'string' && REF.test(ref);

/** 画面から来た owner を決まった形に整える（形が違えば null。null のファイルは整理で消さない） */
export function voicesOwner(owner) {
  if (!owner || typeof owner !== 'object') return null;
  const { place, page, block, tenant } = owner;
  if (!['pc', 'plus'].includes(place) || typeof page !== 'string' || !PAGE_ID.test(page) || typeof block !== 'string' || !PAGE_ID.test(block)) return null;
  return { place, page, block, ...(place === 'plus' && typeof tenant === 'string' && PAGE_ID.test(tenant) ? { tenant } : {}) };
}

/** ページの本文（ブロックの並び。入れ子も見る）から、ノートテイカーの声の特徴の ref を集める */
export function voicesRefsOfBlocks(blocks, into = new Set()) {
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.type === 'notetaker') {
      let voices = block.attrs?.voices;
      if (typeof voices === 'string') { try { voices = JSON.parse(voices); } catch { voices = null; } }
      if (isVoicesRef(voices?.ref)) into.add(voices.ref);
    }
    if (Array.isArray(block?.content)) voicesRefsOfBlocks(block.content, into);
  }
  return into;
}

const REF_IN_TEXT = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
/**
 * 値（入れ子の object・配列・文字列。JSON の文字列や Markdown の中も）に出てくる ref の形の文字を全部集める。
 * Plus へ書く前に、この PC の特徴のファイルを pin するため（ほかの id を多めに拾っても、この PC に無い ref は何もしない）
 */
export function voicesRefsIn(value, into = new Set()) {
  const stack = [value], seen = new Set();
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === 'string') { for (const found of item.matchAll(REF_IN_TEXT)) into.add(found[0].toLowerCase()); continue; }
    if (!item || typeof item !== 'object' || seen.has(item) || ArrayBuffer.isView(item)) continue;
    seen.add(item);
    if (Array.isArray(item)) { for (const child of item) stack.push(child); continue; }
    for (const [key, child] of Object.entries(item)) { stack.push(key, child); }
  }
  return into;
}

/**
 * 整理の判定（core/server.mjs が使う）。refs = この PC のページ（ゴミ箱の中も）が指している ref、complete = その全部を読めたか。
 * false（消してよい）は、この PC で書いたファイル（owner.place = 'pc'）が、全部読めたこの PC のどこにも指されていないときだけ。
 * Plus で書いたファイル・owner の無いファイル（古いもの・pin したもの）・読めないページがあった回は null（消さない）。
 * Plus のページは確かめない（Plus のゴミ箱は読めないので、指されていないと言い切れない）
 */
export function voicesReferenceCheck({ refs, complete }) {
  return ({ ref, owner }) => refs.has(ref) ? true : complete && owner?.place === 'pc' ? false : null;
}

/**
 * この PC のページの店（core/workspace-data の openWorkspaceStore）の全部を一度にたどって、整理の判定を作る（core/server.mjs が使う）。
 * 読めないページ・ゴミ箱の中身が 1 つでもあれば、その回は「全部読めた」としない（false を出さない）
 */
export function voicesReferenceCheckOf(stores, log = () => {}) {
  const refs = new Set();
  let skipped = 0;
  for (const pages of stores) skipped += pages.transfer.eachPageBlocks(blocks => voicesRefsOfBlocks(blocks, refs)).skipped;
  if (skipped) log('notes.voices_sweep_partial', { skipped });
  return voicesReferenceCheck({ refs, complete: skipped === 0 });
}

const encode = vector =>Buffer.from(Float32Array.from(vector).buffer).toString('base64');
function decode(text, dim) {
  const bytes = Buffer.from(String(text), 'base64');
  if (bytes.length !== dim * 4) return null;
  const out = new Float32Array(dim);
  for (let i = 0; i < dim; i++) out[i] = bytes.readFloatLE(i * 4);
  return out;
}

/** @param {{ dir: string, log?: Function, now?: () => number }} d */
export function createVoicesStore({ dir, log = () => {}, now = Date.now }) {
  const file = ref => path.join(dir, `${ref}.json`);
  const readJson = (target) => { try { return JSON.parse(fs.readFileSync(target, 'utf8')); } catch { return null; } };
  function writeAtomic(target, text) {
    fs.mkdirSync(dir, { recursive: true });
    const pending = path.join(dir, `.${randomUUID()}.part`);
    try {
      fs.writeFileSync(pending, text);
      fs.renameSync(pending, target);
    } finally { fs.rmSync(pending, { force: true }); }
  }

  return {
    /** この PC に ref のファイルがあるか（無ければ、録った PC が別） */
    has(ref) { return isVoicesRef(ref) && fs.existsSync(file(ref)); },
    /** ref の特徴を読む（無い・壊れている・モデルが違えば空）。Map<行の id, { e, l, d }> */
    read(ref, { model, dim }) {
      const out = new Map();
      if (!isVoicesRef(ref)) return out;
      const json = readJson(file(ref));
      if (json?.v !== 1 || json.model !== model || json.dim !== dim || !json.rows || typeof json.rows !== 'object') return out;
      for (const [id, row] of Object.entries(json.rows).slice(0, NOTETAKER_LIMITS.rows)) {
        const e = ROW_ID.test(id) ? decode(row?.e, dim) : null;
        if (e) out.set(id, { e, l: Number(row.l) || 0, d: Number(row.d) || 0 });
      }
      return out;
    },
    /** 特徴を新しい ref に書く（keep に無い行は落とす = 消えた行の特徴を残さない）。書いた ref を返す */
    write({ model, dim }, voices, keep, owner = null) {
      const target = randomUUID();
      const rows = {};
      let count = 0;
      for (const [id, voice] of voices) {
        if (!ROW_ID.test(id) || (keep && !keep.has(id)) || voice?.e?.length !== dim) continue;
        if (++count > NOTETAKER_LIMITS.rows) break;
        rows[id] = { e: encode(voice.e), l: Math.round((voice.l ?? 0) * 1e5) / 1e5, d: Math.round(voice.d ?? 0) };
      }
      const placed = voicesOwner(owner);
      writeAtomic(file(target), JSON.stringify({ v: 1, model, dim, ...(placed ? { owner: placed } : {}), rows }));
      log('notes.voices_written', { rows: count });
      return target;
    },
    /**
     * ずっと残す印を付ける（owner を外して書き直す。owner の無いファイルは整理で消さない）。
     * この PC の外（Plus）へ ref を書く前に呼ぶ: ページを Plus へ移した・Plus のページへブロックを書いた、のどれでも。無いファイルは false
     */
    pin(ref) {
      if (!isVoicesRef(ref)) return false;
      const json = readJson(file(ref));
      if (!json || typeof json !== 'object') return false;
      if (!('owner' in json)) return true;
      const { owner: _owner, ...rest } = json;
      writeAtomic(file(ref), JSON.stringify(rest));
      log('notes.voices_pinned', {});
      return true;
    },
    /**
     * 整理: どのブロックにも指されていないファイルを消す。isReferenced(item) は true（指されている）| false（指されていない）| null（分からない。消さない）。
     * 指されていないと初めて分かった時刻を .sweep.json に覚え、SWEEP_GRACE_MS 続いたら消す。書いてから SWEEP_GRACE_MS 経たないファイルは確かめない
     * @param {{ isReferenced: (item: { ref: string, owner: object|null }) => Promise<boolean|null>|boolean|null, graceMs?: number }} d
     */
    async sweep({ isReferenced, graceMs = SWEEP_GRACE_MS }) {
      let names;
      try { names = fs.readdirSync(dir); } catch { return { checked: 0, removed: 0 }; }
      const t = now();
      const state = readJson(path.join(dir, SWEEP_FILE));
      const unseen = state?.v === 1 && state.unseen && typeof state.unseen === 'object' ? state.unseen : {};
      const next = {};
      let checked = 0, removed = 0;
      for (const name of names) {
        const target = path.join(dir, name);
        let stat;
        try { stat = fs.statSync(target); } catch { continue; }
        if (name.endsWith('.part')) { if (t - stat.mtimeMs > PART_STALE_MS) fs.rmSync(target, { force: true }); continue; }
        const ref = name.endsWith('.json') ? name.slice(0, -5) : '';
        if (!isVoicesRef(ref) || t - stat.mtimeMs < graceMs) continue;
        checked++;
        let verdict = null;
        try { verdict = await isReferenced({ ref, owner: voicesOwner(readJson(target)?.owner) }); } catch { verdict = null; }
        if (verdict !== false) continue;
        const since = Number.isFinite(unseen[ref]) ? unseen[ref] : t;
        if (t - since >= graceMs) { fs.rmSync(target, { force: true }); removed++; }
        else next[ref] = since;
      }
      try { writeAtomic(path.join(dir, SWEEP_FILE), JSON.stringify({ v: 1, unseen: next })); } catch { /* 覚えられなければ次の回に数え直す */ }
      log('notes.voices_swept', { checked, removed });
      return { checked, removed };
    },
  };
}
