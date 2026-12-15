// Pleiad の外のターミナルで使った Antigravity の会話を、server 越しに見る。**本物の agy は起動しない**（偽の agy）。
// 要約の DB（~/.gemini/antigravity-cli/conversation_summaries.db）は、一時の home に作った見本（作り物）を読む。
// 一覧に出て作成元・閲覧用・ステップ数が付くこと、開いても本文を持たないこと、続ける操作は server が断ること、
// 「一覧から外す」が agy の DB を書き換えないことを見る。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startServer, ROOT } from "../lib/server.mjs";
import { open } from "../lib/ws-client.mjs";
import { loadSqlite } from "../../core/db.mjs";

export const name = "server-external-antigravity";
export const title = "外の Antigravity の会話: 一覧に出る・開くと本文を持たない・続ける操作は断る・一覧から外しても agy の記録は残る";

const failure = async (promise) => { try { await promise; return null; } catch (error) { return error; } };

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-ext-agy-")));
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
  const recent = new Date(Date.now() - 3600_000).toISOString().replace("T", " ").replace("Z", "+00:00");
  insert.run("ext-human", "ターミナルで進めた作業", "", 12, recent, uris, null, null, 0);
  insert.run("ext-internal", "内部の会話", "", 3, recent, uris, "pleiad-internal", null, 0);
  // 開く前の確かめ用（1 つ断ると、その操作が覚えを付けてしまうので、操作ごとに別の会話を使う）
  insert.run("ext-fresh-compact", "まだ開いていない会話 1", "", 5, recent, uris, null, null, 0);
  insert.run("ext-fresh-title", "まだ開いていない会話 2", "", 5, recent, uris, null, null, 0);
  // 最初の 500 件より後に ext-human が来るようにする。
  db.exec("begin");
  for (let i = 0; i < 500; i++) insert.run("a-" + i, "先頭", "", 1, recent, uris, null, null, 0);
  db.exec("commit");
  db.close();
  const before = await fs.readFile(dbFile);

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
    // 開く前（一覧にも出さず、loadSession もしていない。どのエージェントの会話かの覚えがまだ無い）に、ops の経路で名指しで書こうとしても断る。
    // 画面の送信（WS の sendMessage）は先にエージェントを決めるので、覚えが無くても断れていた。覚えを前提にした判定だけが抜けていた
    const early = await failure(c.cmd("compactConversation", { sessionId: "ext-fresh-compact" }));
    t.ok("開く前の外の会話の圧縮（ops の経路）も READ_ONLY で断る", early?.code === "READ_ONLY", `${early?.code} ${early?.message}`);
    const earlyTitle = await failure(c.cmd("suggestTitle", { sessionId: "ext-fresh-title" }));
    t.ok("開く前の外の会話の題の提案も READ_ONLY で断る", earlyTitle?.code === "READ_ONLY", `${earlyTitle?.code} ${earlyTitle?.message}`);
    t.ok("断っても agy の記録（要約の DB）は書き換えない", (await fs.readFile(dbFile)).equals(before));

    const hidden = await c.cmd("listSessions", {});
    t.ok("externalLimit を付けなければ、外の会話は出さない", !hidden.some((row) => row.id === "ext-human"), hidden.map((row) => row.id).join());

    // 差分の印（since）の無い頼みは、外の会話の読み足しを待たずに今ある分を返す（起動直後の一覧の初描きを遅らせない）。
    const query = { externalLimit: 510, delta: true };
    let from;
    const first = await c.cmd("listSessions", query, { onReply: () => { from = c.mark(); } });
    t.ok("読み足す前の一覧が先に届く", first.rows.length === 500 && !first.rows.some(item => item.id === "ext-human"), String(first.rows.length));
    await c.waitFor(event => event.type === "sessionsChanged" && event.sessionId === null, { from, ms: 5000 });
    const { rows } = await c.cmd("listSessions", { ...query, since: first.seq });
    const row = rows.find((item) => item.id === "ext-human");
    t.ok("externalLimit を付けると、人が使った外の会話が出る", Boolean(row), rows.map((item) => item.id).join());
    t.ok("内部の会話（agent_name あり）は出さない", !rows.some((item) => item.id === "ext-internal"));
    t.ok("行に作成元・閲覧用・ステップ数・作業ディレクトリ・題が付く", row?.origin?.by === "external" && row.origin.place === "terminal" && row.viewOnly === true
      && row.stepCount === 12 && row.cwd === work && row.title === "ターミナルで進めた作業", JSON.stringify(row));
    t.ok("backend は antigravity", row?.backend === "antigravity");

    // 開く: 本文は持たない（段 2）。落ちずに空で返る
    const loaded = await c.cmd("loadSession", { sessionId: "ext-human" });
    t.ok("開いても落ちない・本文は持たない", Array.isArray(loaded?.messages) && loaded.messages.length === 0, JSON.stringify(loaded).slice(0, 200));

    // 開くとどのエージェントの会話かの覚えが付く（resolveBackendForSession）。それで一覧に居座らず、件数の指定に従い続ける
    const reopened = await c.cmd("listSessions", { externalLimit: 0 });
    t.ok("開いた後も、外の会話は件数の指定（0 件）に従って出ない", !reopened.some((item) => item.id === "ext-human"), reopened.map((item) => item.id).join());

    // 続ける操作は server が断る（画面が出さなくても、直接叩かれても書かない）
    const refused = await failure(c.cmd("sendMessage", { sessionId: "ext-human", messageId: "send-0001-ext", prompt: "続きをお願いします" }));
    t.ok("閲覧用の会話へ送ると READ_ONLY で断る", refused?.code === "READ_ONLY", `${refused?.code} ${refused?.message}`);
    t.ok("断る文言は閲覧用だと伝える", /Antigravity/.test(refused?.message ?? "") && /続けられません/.test(refused?.message ?? ""), refused?.message);
    const compaction = await failure(c.cmd("compactConversation", { sessionId: "ext-human" }));
    t.ok("圧縮なども READ_ONLY で断る", compaction === null ? false : compaction.code === "READ_ONLY", `${compaction?.code} ${compaction?.message}`);

    // 一覧から外す: 既存の削除をそのまま使い、agy の記録（DB）は書き換えない
    await c.cmd("deleteSession", { sessionId: "ext-human" });
    const after = await c.cmd("listSessions", { externalLimit: 510 });
    t.ok("一覧から外すと、一覧に出なくなる", !after.some((item) => item.id === "ext-human"), after.map((item) => item.id).join());
    t.ok("agy の記録（要約の DB）は書き換えない", (await fs.readFile(dbFile)).equals(before));
  } finally {
    c.close();
    await server.stop().catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
