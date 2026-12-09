// 外の会話が数万件ある PC で、起動の 3 秒後に外の履歴を読み切らないこと（server 越し）。本物の agy は起動しない（偽の agy）。
// 要約の DB は一時の home に作る見本（作り物）で、30,000 件の外の会話を入れる。
// 前の版は、起動の 3 秒後の検索の索引づくり（sessionSearch.start）が一覧の読み足しを呼び、30,000 件を読み切るまで
// 間を空けずに読み続けた（主スレッドを 1 つの塊で握った）。今は、読み込み済みの分（1 エージェントあたり 500 件）しか見ない。
// 人が外の会話を探したときだけ、間を空けながら読み足す。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startServer, ROOT } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";
import { loadSqlite } from "../../core/db.mjs";

export const name = "server-external-startup";
export const title = "外の会話が 3 万件: 起動の 3 秒後の検索の索引づくりは読み足さない・人が探したときだけ間を空けて読み足す";

const MANY = 30_000;
const STARTUP_SEARCH_DELAY_MS = 3_000;           // core/server.mjs の sessionSearch.start を呼ぶまで
const STARTUP_MARGIN_MS = 2_500;                 // 3 秒後の索引づくりが済むのを待つ余裕
const NATIVE_LIST_LIMIT = 500;                   // 1 エージェントあたり、起動で読む件数（core/session-list.mjs）
const FIRST_SEARCH_MAX = NATIVE_LIST_LIMIT * 2;  // 起動の読み + 探したことで始まる 1 回目の読み足し
const DEEPENED_AT_LEAST = 2_000;                // 探した後、読み足しが進んだと見なす件数（2 回目の読み = 2000）
const DEEPEN_WAIT_MS = 15_000;
const POLL_MS = 1_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-ext-startup-")));
  const home = path.join(scratch, "home");
  const dataDir = path.join(scratch, "data");
  const work = path.join(scratch, "work");
  await fs.mkdir(work, { recursive: true });
  await fs.mkdir(path.join(home, ".gemini", "antigravity-cli"), { recursive: true });
  const dbFile = path.join(home, ".gemini", "antigravity-cli", "conversation_summaries.db");
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(dbFile);
  db.exec(`create table conversation_summaries (
    conversation_id text primary key, title text, preview text, step_count integer, last_modified_time text,
    workspace_uris text, agent_name text, parent_conversation_id text, nesting_depth integer)`);
  const insert = db.prepare("insert into conversation_summaries values (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const uris = JSON.stringify([pathToFileURL(work).href]);
  const base = Date.now() - 3600_000;
  db.exec("begin");
  for (let i = 0; i < MANY; i++) {
    const stamp = new Date(base - i * 1000).toISOString().replace("T", " ").replace("Z", "+00:00");
    insert.run(`ext-${i}`, `外の会話 ${i}`, "", 3, stamp, uris, null, null, 0);
  }
  db.exec("commit");
  db.close();

  const server = await startServer({
    env: {
      PLEIAD_BACKENDS: "antigravity",
      PLEIAD_AGY_BIN: `node "${path.join(ROOT, "tests", "lib", "fake-agy.mjs")}"`,
      USERPROFILE: home,
      HOME: home,
    },
    dataDir,
    timeoutMs: 30_000,
  });
  const c = await open({ port: server.port, token: server.token });
  try {
    // 起動の 3 秒後の索引づくりが済むまで、何も頼まずに待つ（人は何も探していない）
    await sleep(STARTUP_SEARCH_DELAY_MS + STARTUP_MARGIN_MS);

    // 最初に探したときの一覧に、外の会話が何件入っているかで、起動で読み足したかが分かる。
    // 探したこと自体が裏の読み足しを始める（1 回目は間を空けずに 500 → 1000）ので、1 回分の倍までは許す。
    // 前の版は、起動の索引づくりが 30,000 件を読み切っていたので、ここが 30,000 になる
    const listing = { query: "", filters: { origin: "external" }, limit: 1 };
    const first = await c.cmd("invoke", { op: "sessions.search", args: listing });
    t.ok(`起動の索引づくりは、外の履歴を読み切らない（${MANY} 件の中で、最初の探しに入るのは ${FIRST_SEARCH_MAX} 件まで）`,
      first.total > 0 && first.total <= FIRST_SEARCH_MAX, `total=${first.total}`);

    // 人が探したので、裏で読み足しが始まる。回と回の間を空けて、探すたびに広がる
    const deadline = Date.now() + DEEPEN_WAIT_MS;
    let widest = first.total;
    while (widest < DEEPENED_AT_LEAST && Date.now() < deadline) {
      await sleep(POLL_MS);
      const next = await c.cmd("invoke", { op: "sessions.search", args: listing });
      widest = Math.max(widest, next.total);
    }
    t.ok(`人が探したあとは、外の履歴を読み足して広がる（${DEEPENED_AT_LEAST} 件以上）`, widest >= DEEPENED_AT_LEAST, `widest=${widest}`);
  } finally {
    c.close();
    await server.stop().catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
