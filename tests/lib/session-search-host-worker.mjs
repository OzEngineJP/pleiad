// セッション検索をこのホストの保存先につなぐ部分（core/session-search-host.mjs）。
// store はデータ置き場を読み込み時に決めるので、使い捨ての置き場を持つ別プロセスで確かめる。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { writeConversationIndex } from "./data-store.mjs";

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-search-"));
process.env.AGENT_HOST_DATA = scratch;
await fs.mkdir(path.join(scratch, "conversations"), { recursive: true });

const NOTICE = "[完了通知] 子の作業が終わりました: 秘密の通知語";
const index = {
  hosted: { backend: "fake", nativeId: null, base: 0, segments: [], info: { title: "保存済みの会話" } },
  empty: { backend: "fake", nativeId: null, base: 0, segments: [], info: { title: "空の会話" } },
  team: { backend: "fake", nativeId: null, base: 0, segments: [], info: { title: "チームの会話", workspaceId: "tenant-a" } },
};
const stored = {
  team: { messages: [{ role: "user", uuid: "t1", text: "チームだけの本文 team-only-word", at: "2026-10-01T00:00:00Z" }] },
  hosted: { messages: [
    { role: "user", uuid: "h1", text: "保存分の本文 alpha", at: "2026-10-01T00:00:00Z" },
    { role: "user", uuid: "h2", text: "<command-name>/model</command-name>\n<command-message>model</command-message>", at: "2026-10-01T00:00:01Z" },
    { role: "user", uuid: "h3", text: NOTICE, at: "2026-10-01T00:00:02Z" },
    { role: "assistant", uuid: "h4", text: "", toolCalls: [{ id: "t", name: "Bash", input: { command: "npm test" }, result: { text: "tool-output-word" } }], at: "2026-10-01T00:00:03Z" },
  ] },
};
writeConversationIndex(scratch, index);
await fs.writeFile(path.join(scratch, "conversations", "hosted.json"), JSON.stringify(stored.hosted));
await fs.writeFile(path.join(scratch, "conversations", "team.json"), JSON.stringify(stored.team));

const store = await import("../../core/store.mjs");
await store.setSessionData("hosted", "taskNotices", [crypto.createHash("sha256").update(NOTICE).digest("hex")]);
const { createHostSessionSearch } = await import("../../core/session-search-host.mjs");
const { conversation } = await import("../../core/conversations.mjs");

const reads = [];
let nativeText = "ネイティブの本文 beta";
let gate;
let entered;
const backend = { async getMessages(id) {
  reads.push(id);
  if (id !== "native") return [];
  const row = { role: "user", uuid: "n1", text: nativeText };
  entered?.();
  await gate;
  return [row];
} };
const titles = { hosted: "保存済みの会話", empty: "空の会話", native: "native", team: "チームの会話" };
const rows = ["hosted", "empty", "native", "team"].map((id) => ({ id, title: titles[id], status: null, cwd: "D:\dev\app", backend: "fake", lastModified: Date.now() - 60_000, delegation: null }));
let worker;
let clock = 1_000_000;
const refreshPosts = [];
const OPEN_DELAY = 40;
const search = createHostSessionSearch({
  file: path.join(scratch, "search-index.db"),
  listSessions: async () => rows, resolveBackend: async () => backend,
  workspaceOf: (id) => (id === "team" ? "tenant-a" : null),
  openDelayMs: OPEN_DELAY, openGapMs: 60_000, now: () => clock,
  createWorker: options => {
    worker = new Worker(new URL('../../core/session-search-worker.mjs', import.meta.url), options);
    const post = worker.postMessage.bind(worker);
    worker.postMessage = message => { if (message?.method === "refresh") refreshPosts.push(message.args[0]); return post(message); };
    return worker;
  },
});
await search.search({ query: "" });
await search.idle();
const ids = async (query, filters) => (await search.search({ query, filters })).sessions.map((s) => s.sessionId).sort().join();

assert.equal(await ids("alpha"), "hosted", "Pleiad が持つ会話は保存分から読む");
assert.equal(await ids("beta"), "native", "それ以外の会話はバックエンドの getMessages で読む");
assert.deepEqual(reads.filter((id) => id === "hosted"), [], "保存分があるものはネイティブを読まない");
assert.equal(await ids("秘密の通知語"), "", "委譲の完了通知として送った発言は対象外");
assert.equal(await ids("model"), "", "コマンドの行（kind が付くもの）は対象外");
assert.equal(await ids("tool-output-word", { includeToolInputs: true }), "", "ツールの出力は対象外");
assert.equal(await ids("npm", { includeToolInputs: true }), "hosted", "ツールの入力は含めると当たる");
assert.equal(await ids("npm"), "", "ツールの入力は既定で対象外");
const empty = (await search.search({ query: "空の会話" })).sessions[0];
assert.equal(empty?.sessionId, "empty", "本文の無い会話も題には当たる");
assert.equal(search.status().pending, 0, "全部写した");

// ワークスペースの隔て: 範囲（scope.workspaceId）を渡すと、そのワークスペースの会話だけを探す。個人は null
const inScope = async (query, workspaceId, filters) => (await search.search({ query, filters }, { workspaceId })).sessions.map((s) => s.sessionId).sort().join();
assert.equal(await ids("team-only-word"), "team", "範囲を渡さなければ全部から探す（今までどおり）");
assert.equal(await inScope("team-only-word", null), "", "個人の範囲ではチームの会話に当たらない");
assert.equal(await inScope("team-only-word", "tenant-b"), "", "ほかのチームの範囲でも当たらない");
assert.equal(await inScope("team-only-word", "tenant-a"), "team", "そのチームの範囲では当たる");
assert.equal(await inScope("alpha", "tenant-a"), "", "チームの範囲に個人の会話は出ない");
assert.equal(await inScope("alpha", null), "hosted", "個人の範囲には個人の会話が出る");
assert.equal(await inScope("チームの会話", null), "", "題でも当たらない");
assert.equal(await inScope("team-only-word", null, { sessionIds: ["team"] }), "", "範囲の外の会話を名指しても、当たりは無い（無い会話を指したときと同じ）");
assert.equal(await inScope("team-only-word", null, { sessionIds: ["no-such-conversation"] }), "");
const personalList = await search.search({ query: "" }, { workspaceId: null });
assert.ok(!personalList.sessions.some((s) => s.sessionId === "team") && personalList.sessions.some((s) => s.sessionId === "hosted"), "語が空の一覧にも範囲の外の会話は出ない");
assert.equal(personalList.total, personalList.sessions.length, "total は範囲の中の数（外の会話を数えて在ることを明かさない）");
assert.equal(JSON.stringify(await search.search({ query: "team-only-word", filters: { sessionIds: ["team"] } }, { workspaceId: null })),
  JSON.stringify(await search.search({ query: "team-only-word", filters: { sessionIds: ["no-such-conversation"] } }, { workspaceId: null })), "範囲の外の会話の名指しと無い会話の名指しは同じ答え");

// 読んだだけでは conversations の記録に本文を持ち続けない（本文が二重にメモリへ載らない）
const { readStoredMessages } = await import("../../core/conversations.mjs");
assert.equal((await readStoredMessages("hosted")).length, 4);
assert.equal(await readStoredMessages("native"), null, "Pleiad が持たない会話は null");
const record = await conversation("hosted");
assert.equal(record.messages.length, 4, "conversation() は従来どおり読める");

// ターンの終わり（refresh）は全量を読み直して写しを置き換える
nativeText = "ターンで進んだ本文 gamma";
search.refresh("native");
await search.idle();
assert.equal(await ids("gamma"), "native", "refresh で読み直した本文に当たる");
assert.equal(await ids("beta"), "", "置き換えた古い本文には当たらない");
// 会話を開いたとき（loadSession）は、読んだ履歴を渡す。記録を自分で読めない相手（Codex）の履歴をもう一度読まない
const before = reads.length;
search.refresh("native", [{ role: "user", uuid: "n1", text: "opened-epsilon" }]);
await search.idle();
assert.equal(await ids("opened-epsilon"), "native", "渡した履歴で写しを置き換える");
assert.equal(reads.length, before, "渡した履歴があれば getMessages を読まない");
search.refresh("native");
await search.idle();
assert.equal(await ids("gamma"), "native", "渡さない refresh は読み直す（前に渡した履歴を使い回さない）");

// 会話を開いたとき（refreshOpened）は、開いた直後の読み込みと重ねず後に回し、続けて開き直しても 1 回にまとめる
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const readsBeforeOpen = reads.length;
let posts = refreshPosts.length;
clock += 61_000;
search.refreshOpened("native", [{ role: "user", uuid: "n1", text: "opened-first" }]);
search.refreshOpened("native", [{ role: "user", uuid: "n1", text: "opened-zeta" }]);
await sleep(5);
assert.equal(refreshPosts.length, posts, "開いた直後にはワーカーへ読み直しを頼まない");
assert.equal(await ids("gamma"), "native", "頼むまでは前の写しのまま");
for (let n = 0; refreshPosts.length === posts && n < 100; n++) await sleep(OPEN_DELAY);
assert.equal(refreshPosts.length, posts + 1, "openDelayMs 後に 1 回だけ頼む（idle を待たずに）");
await search.idle();
assert.equal(await ids("opened-zeta"), "native", "最後に開いたときの履歴で写しを置き換える");
assert.equal(await ids("opened-first"), "", "まとめた前の回の履歴は使わない");
assert.equal(reads.length, readsBeforeOpen, "渡した履歴があれば getMessages を読まない");
// 読み直したばかり（openGapMs の内）の会話は、開き直しても頼まない
posts = refreshPosts.length;
clock += 30_000;
search.refreshOpened("native", [{ role: "user", uuid: "n1", text: "opened-too-soon" }]);
await sleep(OPEN_DELAY * 3);
await search.idle();
assert.equal(refreshPosts.length, posts, "直前に読み直した会話は開いても頼まない");
assert.equal(await ids("opened-too-soon"), "");
// ターンの終わりの refresh は待たずに頼み、後に回した開いたときの読み直しを取り消す（全量を読み直す方が新しい）
clock += 61_000;
nativeText = "turn-end-eta";
search.refreshOpened("native", [{ role: "user", uuid: "n1", text: "opened-stale" }]);
search.refresh("native");
await search.idle();
assert.equal(await ids("turn-end-eta"), "native", "ターンの終わりの refresh は開いたときの間引きに関わらず読み直す");
assert.equal(await ids("opened-stale"), "", "取り消した開いたときの履歴は写さない");
await sleep(OPEN_DELAY * 3);
assert.equal(await ids("opened-stale"), "", "取り消した分が後から走らない");
nativeText = "ターンで進んだ本文 gamma";
search.refresh("native");
await search.idle();
let release;
gate = new Promise(resolve => { release = resolve; });
const reading = new Promise(resolve => { entered = resolve; });
search.refresh("native");
await reading;
const during = await search.search({ query: "gamma" });
assert.equal(during.partial, true, "Search responds while the replacement history is still being read");
assert.equal(during.sessions[0]?.sessionId, "native", "The last committed index remains searchable");
nativeText = "recovered-delta";
rows.find(row => row.id === "native").lastModified = Date.now();
const previousWorker = worker;
await previousWorker.terminate();
release();
for (let n = 0; worker === previousWorker && n < 100; n++) await new Promise(resolve => setTimeout(resolve, 30));
assert.notEqual(worker, previousWorker);
await search.idle();
assert.equal(await ids("recovered-delta"), "native");
assert.equal(await ids("gamma"), "");
assert.equal(await ids("alpha"), "hosted", "Commits from before the interruption survive");
gate = new Promise(resolve => { release = resolve; });
const deleting = new Promise(resolve => { entered = resolve; });
nativeText = "must-not-return";
search.refresh("native");
await deleting;
clock += 61_000;
search.refreshOpened("native", [{ role: "user", uuid: "n1", text: "opened-after-remove" }]);
search.remove("native");
rows.splice(rows.findIndex(row => row.id === "native"), 1);
release();
await sleep(OPEN_DELAY * 3);
await search.idle();
assert.equal(await ids("must-not-return"), "");
assert.equal(await ids("opened-after-remove"), "", "消した会話を開いたときの後に回した読み直しは走らない");
await search.stop();
const reopened = createHostSessionSearch({ file: path.join(scratch, "search-index.db"), listSessions: async () => rows, resolveBackend: async () => backend });
await reopened.start();
await reopened.idle();
assert.equal((await reopened.search({ query: "must-not-return" })).total, 0);
assert.equal(reopened.status().indexed, 3,"The deletion remains applied on disk after restart");
await reopened.stop();
await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
console.log("session search host wiring verified");
