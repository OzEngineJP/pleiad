// Pleiad の外（ターミナルの agy）で人が使った Antigravity の会話の一覧。**読むだけ**で、agy の記録は書き換えない。
//
// agy に一覧の口は無いが、要約は ~/.gemini/antigravity-cli/conversation_summaries.db（SQLite）に残る。ここから、一覧の 1 行を作るのに要る
// 列（題・最後の更新・作業ディレクトリ・ステップ数）だけを読む。本文（会話の中身）は読まない（開いた面はこの数字だけを出す。docs/specs/host.md）。
// 人が使った会話は agent_name が空で、親の会話が無いもの。Pleiad が走らせる内部の会話や、サブエージェントの子は agent_name・親を持つので外す。
// Pleiad が自分で控えた会話（antigravity-store.mjs）は Pleiad の会話なので、ここでは数えない。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSqlite } from '../db.mjs';
import { promptTitle } from '../prompt-title.mjs';

/** agy が `~` として見る場所（antigravity-acp.mjs の agyHome と同じ） */
const agyHome = () => process.env.USERPROFILE || process.env.HOME || os.homedir();

export const summariesDb = (home = agyHome()) => path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db');

// "2026-12-07 10:50:24.0162981+00:00" -> ms。小数は 3 桁に切らないと Date が読めない
export function summaryTime(value) {
  if (typeof value !== 'string' || !value) return null;
  const at = Date.parse(value.replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1'));
  return Number.isFinite(at) ? at : null;
}

/** workspace_uris（JSON の配列。"file:///work/x"）の先頭を作業ディレクトリにする。読めなければ null */
export function summaryCwd(value) {
  try {
    const uri = JSON.parse(value)?.find?.((item) => typeof item === 'string' && item.startsWith('file:'));
    return uri ? fileURLToPath(uri) : null;
  } catch { return null; }
}

const COLUMNS = 'conversation_id, title, preview, step_count, last_modified_time, workspace_uris';
// 人が使った会話: agent_name が空・親が無い・入れ子でない
const HUMAN = "coalesce(agent_name, '') = '' and coalesce(parent_conversation_id, '') = '' and coalesce(nesting_depth, 0) = 0";

function toRow(record) {
  const id = String(record.conversation_id ?? '');
  if (!id) return null;
  const modified = summaryTime(record.last_modified_time);
  return {
    sessionId: id,
    title: String(record.title ?? '').trim() || promptTitle(record.preview) || null,
    cwd: summaryCwd(record.workspace_uris),
    createdAt: null,
    lastModified: modified,
    tag: null,
    origin: { by: 'external', place: 'terminal' },
    viewOnly: true,
    stepCount: Number.isFinite(record.step_count) ? record.step_count : null,
  };
}

/** 1 回に読む行の最少。Pleiad が控えた会話（isOwn）を外した後で limit 件に足りなければ、次のページを読む */
const PAGE_MIN = 64;
/** 1 回に読む行の最多（全部を頼まれたとき＝limit が MAX_SAFE_INTEGER でも、頁に分けて読む） */
const PAGE_MAX = 2000;

/**
 * 人が使った会話を新しい順に limit 件まで。isOwn(id) が真の会話（Pleiad が控えた会話）は外す。
 * 全行を読まず、limit に足りるまでページで読む（一覧の 10 秒ごとの読み直しで、要約の DB の全行を並べ替えて読まない）。
 * DB が無ければ []。有るのに読めないときは、strict なら投げる（一覧の読み直しは前の行を残す）、そうでなければ []
 */
export function listExternalAntigravity({ limit = 100, strict = false, isOwn = () => false, file = summariesDb() } = {}) {
  if (!fs.existsSync(file)) return [];
  let db;
  try {
    const { DatabaseSync } = loadSqlite();
    db = new DatabaseSync(file, { readOnly: true });
    // 同じ時刻の行の並びが頁ごとに揺れないよう、id でも並べる
    const page = db.prepare(`select ${COLUMNS} from conversation_summaries where ${HUMAN} order by last_modified_time desc, conversation_id limit ? offset ?`);
    const size = Math.max(PAGE_MIN, Math.min(limit, PAGE_MAX));
    const out = [];
    for (let offset = 0; out.length < limit; offset += size) {
      const records = page.all(size, offset);
      for (const record of records) {
        const row = toRow(record);
        if (!row || isOwn(row.sessionId)) continue;
        out.push(row);
        if (out.length >= limit) break;
      }
      if (records.length < size) break;
    }
    return out;
  } catch (error) {
    if (strict) throw error;
    return [];
  } finally {
    try { db?.close(); } catch { /* 閉じられなくても一覧は返す */ }
  }
}

/** 1 本。人が使った会話でなければ（内部の会話・Pleiad の会話）null */
export function getExternalAntigravity(sessionId, { isOwn = () => false, file = summariesDb() } = {}) {
  if (!sessionId || !fs.existsSync(file) || isOwn(sessionId)) return null;
  let db;
  try {
    const { DatabaseSync } = loadSqlite();
    db = new DatabaseSync(file, { readOnly: true });
    const record = db.prepare(`select ${COLUMNS} from conversation_summaries where conversation_id = ? and ${HUMAN}`).get(String(sessionId));
    return record ? toRow(record) : null;
  } catch { return null; }
  finally { try { db?.close(); } catch { /* 同上 */ } }
}
