// Pleiad の外で作った会話の「作成元」の判定。外の履歴は読むだけで、書き換えない。
//
// 作成元は会話を作ったときに記録へ刻まれる値で、あとから変わらない（Pleiad から続けても変わらない）。
//   Claude   記録（projects/<場所>/<id>.jsonl）の先頭の発言の entrypoint（cli・claude-vscode・claude-desktop・sdk-ts・sdk-cli ...）
//   Codex    記録（rollout）の先頭 session_meta の originator（Pleiad = agent-host・codex_exec・codex_cli_rs ...）と source
// 判定の結果は { by, place } で、by は次のどれか。
//   'pleiad'     Pleiad が作った会話。印を付けない（今までどおり）
//   'external'   人が Pleiad の外のアプリで作った会話。place は 'terminal' | 'app' | 'vscode' | 'unknown'
//   'automated'  人が打たずに走った会話（codex exec・claude -p など）。一覧には出さず、検索と絞り込みからだけ届く
import fs from 'node:fs/promises';
import path from 'node:path';

export const ORIGIN_PLACES = Object.freeze(['terminal', 'app', 'vscode', 'unknown']);

const PLEIAD = Object.freeze({ by: 'pleiad' });
const external = (place) => ({ by: 'external', place });
const automated = (place = 'terminal') => ({ by: 'automated', place });

/**
 * 人が打たずに走った会話か（作成元 origin を見る）。一覧には出さない会話の判定で、画面の一覧（core/session-list.mjs）と
 * AI が読む一覧（core/ops/sessions.mjs の sessions.list）が同じこれで外す。検索と作成元の絞り込みでは外さない
 */
export const isAutomatedOrigin = (origin) => origin?.by === 'automated';

/** Claude の entrypoint -> 作成元。entrypoint の無い古い記録は「Pleiad の外」（place: unknown） */
export function claudeOrigin(entrypoint) {
  const ep = String(entrypoint ?? '').toLowerCase();
  if (!ep) return external('unknown');
  if (ep === 'sdk-ts') return PLEIAD;                      // Pleiad が Claude Agent SDK で走らせる入口
  if (ep === 'cli') return external('terminal');
  if (ep.includes('vscode') || ep.includes('jetbrains') || ep.includes('ide')) return external('vscode');
  if (ep.includes('desktop') || ep === 'app') return external('app');
  if (ep.startsWith('sdk') || ep.includes('print') || ep.includes('action') || ep === 'mcp' || ep === 'remote') return automated();
  return external('unknown');
}

/** Codex の originator・source -> 作成元 */
export function codexOrigin({ originator, source } = {}) {
  const by = String(originator ?? '').toLowerCase();
  const src = typeof source === 'string' ? source.toLowerCase() : '';
  if (by === 'agent-host') return PLEIAD;
  // サブエージェントのスレッド（source がオブジェクト）は人が開いた会話ではない
  if (source && typeof source === 'object') return automated();
  if (by.includes('exec') || src === 'exec') return automated();
  if (by.includes('vscode') || by.includes('ide')) return external('vscode');
  if (by.includes('desktop') || by.includes('app')) return external('app');
  if (by.includes('cli') || by.includes('tui')) return external('terminal');
  if (src === 'cli') return external('terminal');
  if (src === 'vscode') return external('vscode');
  if (src === 'mcp' || src === 'app-server' || src === 'appserver') return external('app');
  return external('unknown');
}

const HEAD_BYTES = 256 * 1024;

/** ファイルの先頭だけを読む（書き換えない）。読めなければ null */
export async function readHead(file, bytes = HEAD_BYTES) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } catch { return null; }
  finally { await handle?.close().catch(() => {}); }
}

/** 先頭の字から、完全な行だけを JSON にして順に渡す。切れた最後の行は渡さない */
function* jsonLines(text) {
  const lines = text.split('\n');
  const complete = lines.length > 1 ? lines.length - 1 : 0;
  for (let i = 0; i < complete; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try { yield JSON.parse(line); } catch { /* 壊れた行は読み飛ばす */ }
  }
}

/**
 * Claude の記録の先頭から entrypoint を探す。
 * 発言（user・assistant の行）があるのに entrypoint が無い古い記録は ''（Pleiad の外・場所は分からない）。
 * まだ発言の行が無い記録（書きかけ。summary・file-history-snapshot の行だけ）は null で、決めずにあとで読み直す
 */
export function claudeEntrypointOf(head) {
  if (!head) return null;
  let spoke = false;
  for (const entry of jsonLines(head)) {
    if (typeof entry?.entrypoint === 'string' && entry.entrypoint) return entry.entrypoint;
    if (entry?.type === 'user' || entry?.type === 'assistant') spoke = true;
  }
  // 1 行目が head より長いと完全な行が無い。entrypoint は発言の行の先頭近くに書かれるので、字面から拾う
  const m = /"entrypoint":"([^"\\]{1,40})"/.exec(head);
  if (m) return m[1];
  return spoke || /"type":"(?:user|assistant)"/.test(head) ? '' : null;
}

export function codexMetaOf(head) {
  if (!head) return null;
  for (const entry of jsonLines(head)) {
    if (entry?.type === 'session_meta' && entry.payload) return { originator: entry.payload.originator, source: entry.payload.source };
  }
  const first = /"originator":"([^"\\]{1,60})"/.exec(head);
  const src = /"source":"([^"\\]{1,40})"/.exec(head);
  return first || src ? { originator: first?.[1], source: src?.[1] } : null;
}

async function pool(items, size, job) {
  let next = 0;
  const run = async () => { while (next < items.length) { const i = next++; await job(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
}

const CACHE_MAX = 20_000;
function remember(cache, key, value) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

/**
 * Claude の会話の作成元を、記録の先頭から引く。先頭は書き換わらないので、会話の id ごとに覚える。
 * projects: 記録の置き場（SDK が読む所）を返す関数
 */
export function createClaudeOrigins({ projects, concurrency = 16 }) {
  const known = new Map();       // sessionId -> origin
  const files = new Map();       // sessionId -> 記録のパス
  const handoffs = new Map();    // sessionId -> { offset, rest, found }（続きの印の探し途中。記録は後ろへ足されるだけなので、足された分だけ読む）

  async function scan(root, wanted) {
    let dirs;
    try { dirs = await fs.readdir(root); } catch { return; }
    await pool(dirs, concurrency, async (dir) => {
      let names;
      try { names = await fs.readdir(path.join(root, dir)); } catch { return; }
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue;
        const id = name.slice(0, -6);
        if (wanted.has(id)) files.set(id, path.join(root, dir, name));
      }
    });
  }

  async function lookup(ids) {
    const out = new Map();
    const missing = [];
    for (const id of ids) {
      const hit = known.get(id);
      if (hit) out.set(id, hit);
      else missing.push(id);
    }
    if (!missing.length) return out;
    const root = projects();
    const unfound = new Set(missing.filter(id => !files.has(id)));
    if (unfound.size) await scan(root, unfound);
    await pool(missing, concurrency, async (id) => {
      const file = files.get(id);
      if (!file) return;
      const entrypoint = claudeEntrypointOf(await readHead(file));
      // 記録がまだ空（作りかけ）のときは、あとでもう一度読む
      if (entrypoint === null) return;
      const origin = claudeOrigin(entrypoint);
      remember(known, id, origin);
      out.set(id, origin);
    });
    return out;
  }

  /**
   * 外で作った会話を Pleiad で続けた最初の発言（入口が sdk-ts の人の発言）の uuid。続けていなければ null。
   * 画面は、この発言の手前に「ここから Pleiad で続けています」を差す。
   * 記録は後ろへ足されるだけなので、前に読んだ所から先だけを読む。見つかったら覚えて、もう読まない
   */
  async function handoff(sessionId) {
    let state = handoffs.get(sessionId);
    if (state?.found) return state.found;
    if (!files.has(sessionId)) await scan(projects(), new Set([sessionId]));
    const file = files.get(sessionId);
    if (!file) return null;
    state ??= { offset: 0, rest: '', found: null };
    handoffs.set(sessionId, state);
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const { size } = await handle.stat();
      if (size < state.offset) Object.assign(state, { offset: 0, rest: '' });   // 書き直された（縮んだ）ら最初から
      while (state.offset < size && !state.found) {
        const buffer = Buffer.alloc(Math.min(HANDOFF_CHUNK_BYTES, size - state.offset));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, state.offset);
        if (!bytesRead) break;
        state.offset += bytesRead;
        const lines = (state.rest + buffer.toString('utf8', 0, bytesRead)).split('\n');
        state.rest = lines.pop();
        for (const line of lines) {
          const uuid = handoffUuidOf(line);
          if (uuid) { state.found = { beforeMessageId: uuid }; break; }
        }
      }
    } catch { /* 読めなければ続きの印は出さない */ }
    finally { await handle?.close().catch(() => {}); }
    return state.found;
  }

  return { lookup, handoff, forget: () => { known.clear(); files.clear(); handoffs.clear(); } };
}

const HANDOFF_CHUNK_BYTES = 4 * 1024 * 1024;

/** 記録の 1 行が、Pleiad（入口 sdk-ts）から送った人の発言なら、その uuid */
export function handoffUuidOf(line) {
  // 大半の行は対象外。JSON にする前に字面で絞る
  if (!line.includes('"sdk-ts"')) return null;
  let entry;
  try { entry = JSON.parse(line); } catch { return null; }
  if (entry?.type !== 'user' || entry.entrypoint !== 'sdk-ts' || entry.isMeta || entry.isSidechain) return null;
  const content = entry.message?.content;
  const typed = typeof content === 'string' ? content.trim() !== '' : Array.isArray(content) && content.some(part => part?.type === 'text' || part?.type === 'image');
  return typed && typeof entry.uuid === 'string' && entry.uuid ? entry.uuid : null;
}

/**
 * Codex の会話の作成元。thread/list の行は originator と source を持つ（0.169 で確認）。
 * originator の無い版は、rollout（行の path）の先頭の session_meta から読む
 */
export function createCodexOrigins({ concurrency = 16 } = {}) {
  const known = new Map();       // rollout のパス -> origin

  async function one({ originator, source, path: rolloutPath }) {
    if (typeof originator === 'string' && originator) return codexOrigin({ originator, source });
    if (typeof rolloutPath !== 'string' || !rolloutPath) return codexOrigin({ source });
    const hit = known.get(rolloutPath);
    if (hit) return hit;
    const meta = codexMetaOf(await readHead(rolloutPath));
    if (!meta) return codexOrigin({ source });
    const origin = codexOrigin({ originator: meta.originator, source: meta.source ?? source });
    remember(known, rolloutPath, origin);
    return origin;
  }

  /** rows: thread/list の行（id・originator・source・path）-> Map(id -> origin) */
  async function lookup(rows) {
    const out = new Map();
    await pool(rows, concurrency, async (row) => { out.set(row.id, await one(row)); });
    return out;
  }

  return { lookup, one };
}
