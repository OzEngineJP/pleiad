// Antigravity の会話の控え。**Pleiad が自分で書く。**
//
// **なぜ Pleiad が持つのか**（docs/specs/host.md）:
// `agy` には一覧も履歴の取り出し口も無い。`agy --help` のサブコマンドは
// `agent(s)` / `models` / `mcp` / `plugin` / `remote-control` / `update` / `changelog` /
// `install` / `help` だけで、会話を列挙するものが無い（実機で確認）。
// 会話そのものは `~/.gemini/antigravity-cli/` に残るが、要約は SQLite
// （`conversation_summaries.db`、スキーマ非公開）で、読み方の保証が無い。
//
// gemini では本体が書いた記録を**読んだ**（gemini-sessions.mjs）。
// agy では読めるものが無いので、**ターンの最中に見た正規化メッセージをそのまま控える**。
// ターンの終わりを待たず、途中から書き足す（runTurn。失敗・中断・打ち切りのターンも残す）。
// 置き場は Pleiad の sidecar と同じ `AGENT_HOST_DATA`（既定 `~/.agent-host`）。
//
// 控えなので、`agy` 側で消えた会話が残ることはありうる。`--conversation <id>` が
// 撥ねられた時点で分かるので、そのときに落とす（runTurn の責任）。
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { dataDir } from "../paths.cjs";
import { writeAtomic } from "../atomic-file.mjs";
import { MAX_RESULT_CHARS, cutText } from "./shared.mjs";
import { t } from "../i18n.mjs";
import { promptTitle } from "../prompt-title.mjs";

/** 控えの置き場。**agy がらみの控えはすべてここに揃える**。 */
export function dir() {
  return path.join(dataDir(), "antigravity");
}

/** conversation_id はサーバ生成の id。念のためファイル名に使える文字だけに落とす。 */
function fileFor(conversationId) {
  const safe = String(conversationId).replace(/[^A-Za-z0-9._-]/g, "_");
  if (!safe || safe === "." || safe === "..") throw new Error(t("antigravity.errors.badConversationId", { id: conversationId }));
  return path.join(dir(), `${safe}.json`);
}

async function read(conversationId, { strict = false } = {}) {
  try {
    const raw = JSON.parse(await fs.readFile(fileFor(conversationId), "utf8"));
    // 控えの形をしていないものは「控えが無い」と同じに扱う。
    // 同じ置き場には、以前の版が置いた pid の控え（pids.json）が残っていることがあるので、一覧が拾わないように
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray(raw.messages)) return null;
    return {
      conversationId: raw.conversationId ?? conversationId,
      cwd: raw.cwd ?? null,
      createdAt: raw.createdAt ?? null,
      lastModified: raw.lastModified ?? null,
      messages: raw.messages,
      turnResults: Array.isArray(raw.turnResults) ? raw.turnResults : [],
    };
  } catch (error) {
    if (strict) throw error;
    return null;   // 無い・壊れている。どちらも「控えが無い」と同じ
  }
}

/**
 * 一時ファイルへ書いてから置き換える。途中で落ちても前のものを壊さない。
 * Windows では、一覧の読み取りやウイルス対策が置き換え先を開いている間だけ rename が EPERM になる。
 * 素の rename だと最後の本文（ターンの終わりの書き込み）が捨てられるので、やり直しのある writeAtomic で置き換える
 */
async function write(record) {
  await fs.mkdir(dir(), { recursive: true });
  await writeAtomic(fileFor(record.conversationId), JSON.stringify(record, null, 2));
}

/**
 * 会話ごとの書き込みの列。**控えの read-modify-write を重ねない。**
 * runTurn はターンの途中から何度も書く（ツールの完了・本文の区切り・終わり）。重なると後から読んだ側が
 * 先の書き込みを消し、同じ一時ファイルの名前もぶつかる。forget も同じ列に並べ、書きかけが消した控えを作り直さないようにする
 */
const queues = new Map();   // conversationId -> 最後に積んだ処理の Promise

function serial(conversationId, job) {
  const key = String(conversationId);
  const run = (queues.get(key) ?? Promise.resolve()).then(job);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

/** forget した会話（この起動の間）。agy 側に無い会話なので、後から届いた書き込みで作り直さない */
const forgotten = new Set();

/**
 * 発言を控えに足す。runTurn はターンの途中から同じ uuid の発言を何度も書き直す。
 *
 * `messages` は正規化済みの NormalizedMessage（history.mjs と同じ形）。
 * 同じ uuid が既にあれば差し替える（ターンの途中の書き直しでも二重にならない）。
 * `create: false` なら、控えが無いときに作らない（再開した会話の途中の書き込み。forget した控えを作り直さない）。
 * `drop` の uuid の発言は控えから外す（agy が何も実行せずに断ったターンの発言。送り直しで二重に入らないように。runTurn）。
 */
export function appendMessages(conversationId, { cwd, messages = [], create = true, turnResult = null, drop = [] }) {
  if (!conversationId || (!messages?.length && !drop?.length && !turnResult)) return Promise.resolve();
  return serial(conversationId, async () => {
    if (forgotten.has(String(conversationId))) return;
    const now = new Date().toISOString();
    const existing = await read(conversationId);
    if (!existing && !create) return;
    const record = existing ?? {
      conversationId, cwd: cwd ?? null, createdAt: now, lastModified: now, messages: [],
    };
    if (cwd) record.cwd = cwd;
    record.lastModified = now;

    for (const message of messages ?? []) {
      const at = message.uuid ? record.messages.findIndex((m) => m.uuid === message.uuid) : -1;
      if (at >= 0) record.messages[at] = message;
      else record.messages.push(message);
    }
    if (drop?.length) record.messages = record.messages.filter((m) => !drop.includes(m.uuid));
    // 生の result.status は会話本文・使用量には残らない。終わりの経路を会話ごとに少数だけ控える。
    if (turnResult) {
      const previous = record.turnResults ?? [];
      record.turnResults = [...previous.filter((r) => r.sentAt !== turnResult.sentAt), turnResult].slice(-32);
    }
    await write(record);
  });
}

/** Pleiad が控えた会話か（控えのファイルがある）。agy の要約 DB の会話のうち、Pleiad の会話を外の会話に数えないために引く */
export function hasRecord(conversationId) {
  try { return existsSync(fileFor(conversationId)); } catch { return false; }
}

/** 1 本ぶんの控え。無ければ null。 */
export async function getRecord(conversationId) {
  return conversationId ? read(conversationId) : null;
}

/** 控えの本文。長いツール結果は表示用に切る（fullResults なら切らない）。 */
export async function getMessages(conversationId, { fullResults = false } = {}) {
  const record = await read(conversationId);
  if (!record) return [];
  const messages = structuredClone(record.messages);
  if (!fullResults) {
    for (const m of messages) {
      for (const call of m.toolCalls ?? []) {
        if (call.result?.text?.length > MAX_RESULT_CHARS) {
          call.result.text = cutText(call.result.text, MAX_RESULT_CHARS, t("antigravity.truncated"));
          call.result.truncated = true;
        }
      }
    }
  }
  return messages;
}

/** 控えのある会話を新しい順に返す。 */
const listRows = new Map();
export async function listRecords({ limit = 100, strict = false } = {}) {
  const directory = dir();
  let names;
  try {
    const files = await fs.readdir(directory, { withFileTypes: true });
    names = files.filter(file => (file.isFile() || file.isSymbolicLink()) && file.name.endsWith('.json')).map(file => file.name);
  } catch (error) {
    if (strict && (error?.code !== 'ENOENT' || listRows.size)) throw error;
    return [];
  }
  const rows = [];
  for (const name of names) {
    const id = name.slice(0, -".json".length);
    if (strict) {
      const file = path.join(directory, name);
      const { mtimeMs, ctimeMs, size, ino } = await fs.stat(file);
      const stamp = `${mtimeMs}:${ctimeMs}:${size}:${ino}`;
      let cached = listRows.get(file);
      if (cached?.stamp !== stamp) {
        const record = await read(id, { strict: true });
        const row = record?.messages.length ? toRow(record) : null;
        // 一覧に載っていた控えが途中までしか読めないときは、削除として扱わない。
        if (!row && cached?.row) throw new Error('Incomplete Antigravity conversation record');
        cached = { stamp, row };
        listRows.set(file, cached);
      }
      if (cached.row) rows.push(cached.row);
      continue;
    }
    const record = await read(id);
    // 発言の無い控え（最初のターンを agy が何も実行せずに断った会話）は出さない。引き継ぎの送り直しで起こした会話なら
    // 採用も戻っている（conversations.mjs）ので、一覧に別の会話として出てしまう。Pleiad で始めた会話は sidecar の行で出る
    if (!record || !record.messages.length) continue;
    rows.push(toRow(record));
  }
  if (strict) {
    const present = new Set(names);
    for (const file of listRows.keys()) if (path.dirname(file) === directory && !present.has(path.basename(file))) listRows.delete(file);
  }
  return rows
    .sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0))
    .slice(0, limit);
}

/** 控えを捨てる（`agy` 側にもう無い会話）。 */
export async function forget(conversationId) {
  if (!conversationId) return;
  forgotten.add(String(conversationId));
  await serial(conversationId, () => fs.rm(fileFor(conversationId), { force: true })).catch(() => {});
}

const toMs = (v) => {
  if (!v) return null;
  const ms = new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
};

/** 控え -> バックエンド共通のセッション行。 */
export function toRow(record) {
  return {
    sessionId: record.conversationId,
    // agy にタイトルの口は無い。最初の発言を見出しに使う（sidecar が正本）
    title: promptTitle(firstUserText(record.messages)) || null,
    cwd: record.cwd ?? null,
    createdAt: record.createdAt ?? null,
    lastModified: toMs(record.lastModified ?? record.createdAt),
    tag: null,   // 状態タグも持てない。sidecar が正本
  };
}

function firstUserText(messages) {
  for (const m of messages) {
    if (m?.role === "user" && String(m.text ?? "").trim()) return String(m.text).trim();
  }
  return "";
}
