// 記憶の索引（派生）。node:sqlite の FTS5（tokenize='trigram'）で候補を引き、順位づけは JS で行う。
// node:sqlite は Node 22.16 以降（package.json の engines）で使える。それでも読み込めない・FTS5 の trigram が無い・ファイルが壊れた
// ときは、メモリ上の走査に切り替える（件数は数百〜数千。と同じ作り）。どちらの道でも候補は同じ集合になり、
// 最後の絞り込みと順位づけは同じ JS の関数を通るので、結果は同じになる。壊れた索引ファイルは捨てて markdown から作り直す。
//
// createMemoryIndex({ file, loadSqlite, log }) → {
//   sync(entries, hash)                          … 正本の写しを渡す。hash が前と違えば索引を作り直す（sqlite を使うときだけ重い）
//   search({ query, layers?, limit, accept? })            … どれかの語に当たれば返し、当たった語の多い順（3 文字未満の語は LIKE）。MemoryEntry[]（順位順）
//   related({ text, layers?, exclude?, limit, accept? })  … 文章に関係する記憶（スレッドの作業場所の候補など）。{ entry, score }[]
//     accept(entry) … 呼び出し側の絞り込み（保存だけ・ほかの作業場所の記憶を外す）。順位づけと件数の上限の前に外すので、外した分で件数が減らない
//   mode(): 'sqlite' | 'scan' | 'unknown'        … 今どちらの道か（テスト・診断用）
//   close() }
import fs from 'node:fs/promises';
import { loadSqlite as loadSqliteQuietly } from '../db.mjs';

/** 既定の読み込み（node:sqlite の ExperimentalWarning は、core/db.mjs の loadSqlite が読み込みの間だけ捨てる）。PLEIAD_TEST_MEMORY_NO_SQLITE=1 で、読み込めない状態を作れる（フォールバックの確認用） */
const defaultLoadSqlite = async () => {
  if (process.env.PLEIAD_TEST_MEMORY_NO_SQLITE) throw new Error('node:sqlite disabled by PLEIAD_TEST_MEMORY_NO_SQLITE');
  return loadSqliteQuietly();
};

/** 照合用の正規化: NFKC・小文字 */
export const fold = (text) => String(text ?? '').normalize('NFKC').toLowerCase();

const MAX_QUERY_TERMS = 8;
const TRIGRAM = 3;
const STOP = new Set(('the and for that with this have from you your are was were will would can could should not but all any one our out use '
  + 'has had its let may how why who what when where which them they then than into about there their been being just also more some such only over').split(' '));
const HIRAGANA_ONLY = /^[\p{Script=Hiragana}ー]+$/u;
const ASCII_ONLY = /^[\x00-\x7f]+$/;

/** memory.search の語: 空白で分け、前後の引用符・括弧を落とす */
export function queryTerms(query) {
  const terms = fold(query).split(/\s+/).map((w) => w.replace(/^["'「『(（]+|["'」』)）]+$/g, '')).filter(Boolean);
  return [...new Set(terms)].slice(0, MAX_QUERY_TERMS);
}

const RELATED_SCAN_MAX = 20000;   // 文章から集める語の上限（とても長い文章でも、集める手間を抑える）
/**
 * 文章から、記憶と突き合わせる語を取る。英数字の語（3 字以上・重み 2）と、日本語などの 3 文字の窓（ひらがなだけのものは除く・重み 1）。
 * 語が max を超えるときは、先頭の枠は「最初に出た順」、末尾の枠は「最後に出た順」で別々に取り、重複を除いて max に収める
 * （長いログを貼って末尾で質問したとき、ログの途中で初めて出た語が質問にもう一度出ても、末尾の枠で拾うため）
 */
export function relatedTerms(text, max = 48) {
  const terms = new Map();   // 最初に出た順
  const lastSeen = new Map();   // 最後に出た順（出るたびに末尾へ動かす。溜めすぎない）
  const add = (term, weight) => {
    if (terms.size < RELATED_SCAN_MAX && !terms.has(term)) terms.set(term, weight);
    lastSeen.delete(term);
    lastSeen.set(term, weight);
    if (lastSeen.size > RELATED_SCAN_MAX) lastSeen.delete(lastSeen.keys().next().value);
  };
  for (const word of fold(text).match(/[\p{L}\p{N}_]+/gu) ?? []) {
    if (ASCII_ONLY.test(word)) {
      if (word.length >= TRIGRAM && !STOP.has(word) && !/^\d+$/.test(word)) add(word, 2);
      continue;
    }
    const chars = [...word];
    for (let i = 0; i + TRIGRAM <= chars.length; i++) {
      const gram = chars.slice(i, i + TRIGRAM).join('');
      if (!HIRAGANA_ONLY.test(gram)) add(gram, 1);
    }
  }
  if (terms.size <= max) return terms;
  const head = Math.ceil(max / 2);
  const picked = new Map([...terms].slice(0, head));
  const tailKeys = [...lastSeen.keys()];
  for (const key of tailKeys.slice(Math.max(0, tailKeys.length - (max - head)))) if (picked.size < max) picked.set(key, lastSeen.get(key));
  return picked;
}

const RELATED_MIN_SCORE = 2;
const hayOf = (entry) => ({ text: fold(entry.text), why: fold(entry.why ?? '') });
const occurrences = (hay, term) => { let n = 0; for (let i = hay.indexOf(term); i >= 0 && n < 5; i = hay.indexOf(term, i + term.length)) n++; return n; };
const byRecency = (a, b) => (b.updatedAt - a.updatedAt) || (b.at - a.at) || (a.id < b.id ? -1 : 1);

/** 1 語に当たったときの基本点。当たった語の数が多いものを、出現回数の多さより先に並べる（出現回数の点は 1 語で最大 5 × 3 + 5 = 20 点） */
const TERM_HIT_SCORE = 100;

/** 検索の最後の絞り込みと順位。どれかの語に当たれば返し、当たった語が多いものを先に、同じなら本文での一致を理由での一致より重く */
export function rankSearch(entries, terms) {
  if (!terms.length) return [];
  return entries.map((entry) => {
    const hay = hayOf(entry);
    let score = 0;
    for (const t of terms) {
      const inText = occurrences(hay.text, t), inWhy = occurrences(hay.why, t);
      if (inText || inWhy) score += TERM_HIT_SCORE + inText * 3 + inWhy;
    }
    return score ? { entry, score } : null;
  }).filter(Boolean).sort((a, b) => (b.score - a.score) || byRecency(a.entry, b.entry));
}

/** 関係する記憶の最後の絞り込みと順位。重みの合計が RELATED_MIN_SCORE 以上 */
export function rankRelated(entries, terms) {
  return entries.map((entry) => {
    const hay = hayOf(entry);
    let score = 0;
    for (const [term, weight] of terms) if (hay.text.includes(term) || hay.why.includes(term)) score += weight;
    return score >= RELATED_MIN_SCORE ? { entry, score } : null;
  }).filter(Boolean).sort((a, b) => (b.score - a.score) || byRecency(a.entry, b.entry));
}

const ftsPhrase = (term) => `"${term.replace(/"/g, '""')}"`;
const likePattern = (term) => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function createMemoryIndex({ file, loadSqlite = defaultLoadSqlite, log = () => {} } = {}) {
  let db = null;
  let state = 'unknown';          // 'unknown' | 'sqlite' | 'scan'
  let entries = [];               // 正本の写し（どちらの道でも最後の絞り込みに使う）
  let byId = new Map();
  let stale = false;              // 実行時に壊れたと分かった（次の sync で作り直す）

  const removeFiles = () => Promise.all(['', '-wal', '-shm', '-journal'].map((suffix) => fs.rm(`${file}${suffix}`, { force: true }).catch(() => {})));

  async function openDb() {
    let DatabaseSync;
    try { ({ DatabaseSync } = await loadSqlite()); } catch (e) { log(`memory index: node:sqlite is unavailable (falling back to a scan): ${e?.message ?? e}`); return null; }
    if (typeof DatabaseSync !== 'function') return null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let handle = null;
      try {
        handle = new DatabaseSync(file);
        handle.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS mem USING fts5(id UNINDEXED, layer UNINDEXED, text, why, tokenize='trigram')`);
        handle.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
        handle.prepare('SELECT count(*) AS n FROM mem').get();
        return handle;
      } catch (e) {
        try { handle?.close(); } catch { /* 閉じられなくてもよい */ }
        if (attempt === 0) { log(`memory index: rebuilding the index: ${e?.message ?? e}`); await removeFiles(); continue; }
        log(`memory index: sqlite is unavailable (falling back to a scan): ${e?.message ?? e}`);
        return null;
      }
    }
    return null;
  }

  async function ensureOpen() {
    if (state !== 'unknown') return;
    db = await openDb();
    state = db ? 'sqlite' : 'scan';
  }

  /** sqlite の中身を entries で置き換える。失敗（壊れた）したら 1 度だけファイルを捨てて作り直し、それでも駄目なら走査へ */
  async function rebuild(hash) {
    for (let attempt = 0; attempt < 2 && db; attempt++) {
      try {
        db.exec('BEGIN');
        db.exec('DELETE FROM mem');
        const insert = db.prepare('INSERT INTO mem (id, layer, text, why) VALUES (?, ?, ?, ?)');
        for (const e of entries) insert.run(e.id, e.layer, fold(e.text), fold(e.why ?? ''));
        db.prepare("INSERT INTO meta (key, value) VALUES ('hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(hash);
        db.exec('COMMIT');
        return;
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* 始まっていない */ }
        try { db.close(); } catch { /* 閉じられなくてもよい */ }
        log(`memory index: write failed (${e?.message ?? e})`);
        await removeFiles();
        db = attempt === 0 ? await openDb() : null;
      }
    }
    if (!db) state = 'scan';
  }

  /** 候補の id（sqlite の道）。null は「走査」（全部が候補） */
  function candidateIds({ match, likes, layers }) {
    if (state !== 'sqlite' || !db) return null;
    try {
      // どれかの語に当たれば候補。FTS の MATCH は OR で LIKE と束ねられないので、別々に引いて合わせる
      const layerWhere = layers?.length ? ` AND layer IN (${layers.map(() => '?').join(',')})` : '';
      const layerParams = layers?.length ? layers : [];
      const ids = new Set();
      if (match) for (const r of db.prepare(`SELECT id FROM mem WHERE mem MATCH ?${layerWhere}`).all(match, ...layerParams)) ids.add(r.id);
      for (const like of likes) {
        const sql = `SELECT id FROM mem WHERE (text LIKE ? ESCAPE '\\' OR why LIKE ? ESCAPE '\\')${layerWhere}`;
        for (const r of db.prepare(sql).all(likePattern(like), likePattern(like), ...layerParams)) ids.add(r.id);
      }
      return ids;
    } catch (e) {
      // 実行時に壊れた。次の sync で作り直す（それまで今回は走査で答える）
      log(`memory index: search failed (${e?.message ?? e}); it is rebuilt on the next sync`);
      stale = true;
      return null;
    }
  }

  const inLayers = (layers) => (layers?.length ? entries.filter((e) => layers.includes(e.layer)) : entries);
  // accept は呼び出し側の絞り込み（段・作業場所で外す。何も渡さなければ全部）。順位づけの前に外す
  const pick = (ids, layers, accept) => {
    const list = ids ? inLayers(layers).filter((e) => ids.has(e.id)) : inLayers(layers);
    return typeof accept === 'function' ? list.filter(accept) : list;
  };

  return {
    mode: () => state,

    async sync(list, hash) {
      entries = list; byId = new Map(list.map((e) => [e.id, e]));
      await ensureOpen();
      if (state !== 'sqlite') return;
      let stored = null;
      try { stored = db.prepare("SELECT value FROM meta WHERE key = 'hash'").get()?.value ?? null; } catch { stored = null; }
      if (stored !== hash || stale) { stale = false; await rebuild(hash); }
    },

    async search({ query, layers, limit = 5, accept } = {}) {
      const terms = queryTerms(query);
      if (!terms.length) return [];
      await ensureOpen();
      const long = terms.filter((t) => [...t].length >= TRIGRAM);
      const short = terms.filter((t) => [...t].length < TRIGRAM);
      const ids = candidateIds({ match: long.length ? long.map(ftsPhrase).join(' OR ') : null, likes: short, layers });
      return rankSearch(pick(ids, layers, accept), terms).slice(0, limit).map((r) => r.entry);
    },

    async related({ text, layers, exclude = [], limit = 5, accept } = {}) {
      const terms = relatedTerms(text);
      if (!terms.size) return [];
      await ensureOpen();
      const skip = new Set(exclude);
      const ids = candidateIds({ match: [...terms.keys()].map(ftsPhrase).join(' OR '), likes: [], layers });
      return rankRelated(pick(ids, layers, accept).filter((e) => !skip.has(e.id)), terms).slice(0, limit);
    },

    get: (id) => byId.get(id) ?? null,
    async reset() {
      db?.close(); db = null; state = 'unknown'; stale = false;
      entries = []; byId.clear();
      for (const suffix of ['', '-wal', '-shm', '-journal']) await fs.unlink(`${file}${suffix}`).catch(e => { if (e.code !== 'ENOENT') throw e; });
    },
    close() { try { db?.close(); } catch { /* 閉じられなくてもよい */ } db = null; state = 'unknown'; stale = false; },
  };
}
