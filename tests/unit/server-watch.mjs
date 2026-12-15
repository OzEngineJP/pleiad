// 開いている会話の宣言（loadSession の watch・watchSession）と、会話の一覧の使い回し（docs/specs/host.md）。
// fake バックエンドでサーバーを立て、宣言した接続と宣言していない接続の 2 本で確かめる。LLM もネットワークも要らない。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startServer, ROOT } from "../lib/server.mjs";
import { open, sleep } from "../lib/ws-client.mjs";
import { streamEvents } from "../../web/session-stream.mjs";

export const name = "server-watch";
export const title = "流れの出来事は開いている会話の分だけ届き、一覧は使い回しても古くならない";

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agent-host-watch-")));
  const server = await startServer({ env: { PLEIAD_BACKENDS: "fake" }, dataDir: path.join(scratch, "data"), timeoutMs: 30_000 });
  const runner = await open({ port: server.port, token: server.token });
  const phone = await open({ port: server.port, token: server.token });
  const turn = { cwd: ROOT, backend: "fake", mode: "default" };
  const endOf = (c, id, from) => c.waitFor((e) => e.type === "turnEnd" && e.sessionId === id, { ms: 20_000, from });
  const deltas = (c, from, id) => c.since(from).filter((e) => e.type === "text.delta" && e.sessionId === id).length;

  try {
    const x = (await runner.runTurn({ ...turn, prompt: "echo:ひとつめの会話", sessionId: null }, { ms: 20_000 })).sessionId;
    const y = (await runner.runTurn({ ...turn, prompt: "echo:ふたつめの会話", sessionId: null }, { ms: 20_000 })).sessionId;
    t.ok("会話が 2 つできる", Boolean(x && y && x !== y), JSON.stringify({ x, y }));

    // ---- 宣言した接続には、開いている会話の流れだけが届く ----
    await phone.cmd("loadSession", { sessionId: x, live: true, watch: true });
    let from = phone.mark(), runFrom = runner.mark();
    await runner.cmd("runTurn", { ...turn, prompt: "echo:開いていない会話の返答", sessionId: y });
    await endOf(phone, y, from);
    await sleep(50);
    t.ok("開いていない会話の本文の流れは届かない", deltas(phone, from, y) === 0, String(deltas(phone, from, y)));
    t.ok("開いていない会話の完了（turnEnd）は届く", phone.since(from).some((e) => e.type === "turnEnd" && e.sessionId === y));
    from = phone.mark();
    await runner.cmd("runTurn", { ...turn, prompt: "echo:開いている会話の返答", sessionId: x });
    await endOf(phone, x, from);
    t.ok("開いている会話の流れは届く", deltas(phone, from, x) > 0, String(deltas(phone, from, x)));
    t.ok("購読を宣言しない旧クライアントにも両方の会話の途中イベントを送る",
      deltas(runner, runFrom, x) > 0 && deltas(runner, runFrom, y) > 0);

    // ---- watchSession で開き直すと、届く会話が替わる ----
    t.ok("従来の watchSession は ok を返す", await phone.cmd("watchSession", { sessionId: y }) === "ok");
    from = phone.mark();
    await runner.cmd("runTurn", { ...turn, prompt: "echo:移った先の返答", sessionId: y });
    await runner.cmd("runTurn", { ...turn, prompt: "echo:移る前の会話の返答", sessionId: x }).catch(() => {});
    await Promise.all([endOf(phone, y, from), endOf(phone, x, from)]);
    await sleep(50);
    t.ok("watchSession の後は移った先の流れが届く", deltas(phone, from, y) > 0, String(deltas(phone, from, y)));
    t.ok("移る前の会話の流れは届かない", deltas(phone, from, x) === 0, String(deltas(phone, from, x)));

    const existing = await phone.cmd("watchSession", { sessionId: y, checkEmpty: true });
    t.ok("発言がある会話では履歴を読む必要がある", existing.empty === false);

    // ---- main の窓口だけを宣言した接続（modal を開いていない）でも、流れ以外の出来事は、宣言していない接続と同じだけ届く ----
    // remoteStatus などは両方に配られても、受信する時刻はずれる。タイトル変更の一斉通知を
    // 両端の目印にして、各接続でその間に届いた分だけを比べる。目印自体は件数に入れない。
    async function measureTurn(client, sessionId, prompt) {
      const clients = [client, runner];
      async function boundary(title) {
        const marks = clients.map((c) => c.mark());
        await runner.cmd("setTitle", { sessionId, title });
        return Promise.all(clients.map(async (c, i) => {
          const marker = await c.waitFor((e) => e.type === "title" && e.sessionId === sessionId && e.title === title,
            { from: marks[i], ms: 20_000 });
          return c.events.indexOf(marker, marks[i]);
        }));
      }
      const start = await boundary("計測開始");
      await runner.cmd("runTurn", { ...turn, prompt, sessionId });
      await Promise.all(clients.map((c, i) => endOf(c, sessionId, start[i] + 1)));
      // turnEnd の後に配る完了通知まで含める。比較先で欠けた場合は件数の差として検出する。
      await runner.waitFor((e) => e.type === "completionReady" && e.sessionId === sessionId,
        { from: start[1] + 1, ms: 20_000 });
      const end = await boundary("計測終了");
      return clients.map((c, i) => c.events.slice(start[i] + 1, end[i]));
    }
    function countsOf(events) {
      const counts = {};
      for (const e of events) {
        if (streamEvents.has(e.type) || e.type === "reply") continue;
        const key = e.sessionId ? `${e.type}@${e.sessionId}` : e.type;
        counts[key] = (counts[key] || 0) + 1;
      }
      return counts;
    }
    {
      const [forPhone, forRunner] = (await measureTurn(phone, x, "echo:開いていない会話の分の出来事")).map(countsOf);
      t.ok("開いていない会話の、流れ以外の出来事（一覧・使用量・通知など）が届く", Object.keys(forRunner).some((k) => k.endsWith(`@${x}`)), JSON.stringify(forRunner));
      t.ok("main の窓口だけの接続にも、流れ以外の出来事が宣言していない接続と同じだけ届く", JSON.stringify(forPhone) === JSON.stringify(forRunner), JSON.stringify({ forPhone, forRunner }));
    }

    // ---- 窓口は 2 つ（main と modal）: 作業のダイアログが映す会話の流れも、メインの会話と並んで届く ----
    await phone.cmd("watchSession", { sessionId: x, slot: "modal" });
    from = phone.mark();
    await runner.cmd("runTurn", { ...turn, prompt: "echo:メインの返答", sessionId: y });
    await runner.cmd("runTurn", { ...turn, prompt: "echo:モーダルの返答", sessionId: x });
    await Promise.all([endOf(phone, y, from), endOf(phone, x, from)]);
    t.ok("modal の窓口の会話の流れも届く（main の窓口と並ぶ）", deltas(phone, from, x) > 0 && deltas(phone, from, y) > 0, JSON.stringify({ x: deltas(phone, from, x), y: deltas(phone, from, y) }));
    await phone.cmd("watchSession", { sessionId: null, slot: "modal" });
    from = phone.mark();
    await runner.cmd("runTurn", { ...turn, prompt: "echo:窓口を空にした後の返答", sessionId: x });
    await endOf(phone, x, from);
    await sleep(50);
    t.ok("modal の窓口を空にしたら、その会話の流れは届かない（main は変わらない）", deltas(phone, from, x) === 0, String(deltas(phone, from, x)));
    from = phone.mark();
    await runner.cmd("runTurn", { ...turn, prompt: "echo:メインはそのまま", sessionId: y });
    await endOf(phone, y, from);
    t.ok("modal を空にしても main の会話の流れは届き続ける", deltas(phone, from, y) > 0, String(deltas(phone, from, y)));

    // ---- modal の窓口だけを宣言した接続（main を宣言していない）は絞られない。後から main を宣言すると modal も効き始める ----
    const lone = await open({ port: server.port, token: server.token });
    try {
      await lone.cmd("watchSession", { sessionId: x, slot: "modal" });
      from = lone.mark();
      await runner.cmd("runTurn", { ...turn, prompt: "echo:modal だけの接続への返答", sessionId: y });
      await endOf(lone, y, from);
      t.ok("main を宣言していない接続は、modal だけ宣言しても今までどおり全部届く", deltas(lone, from, y) > 0, String(deltas(lone, from, y)));
      const w = (await runner.runTurn({ ...turn, prompt: "echo:main に宣言する会話", sessionId: null }, { ms: 20_000 })).sessionId;
      await lone.cmd("watchSession", { sessionId: w, slot: "main" });
      from = lone.mark();
      await runner.cmd("runTurn", { ...turn, prompt: "echo:main を宣言した後の返答", sessionId: y });
      await runner.cmd("runTurn", { ...turn, prompt: "echo:modal の枠の会話の返答", sessionId: x });
      await Promise.all([endOf(lone, y, from), endOf(lone, x, from)]);
      await sleep(50);
      t.ok("main を宣言すると絞られ、modal の枠の会話だけが並んで届く", deltas(lone, from, y) === 0 && deltas(lone, from, x) > 0, JSON.stringify({ x: deltas(lone, from, x), y: deltas(lone, from, y) }));
    } finally { lone.close(); }

    // ---- main を空で宣言した接続（会話を開いていない画面・開いている会話が別のホストの口）は、どの会話の流れも受けない ----
    // 完了（turnEnd）と流れ以外の出来事は、宣言していない接続と同じだけ届く（一覧・通知が古くならない）
    const idle = await open({ port: server.port, token: server.token });
    try {
      t.ok("空の watchSession は ok を返す", await idle.cmd("watchSession", { sessionId: "" }) === "ok");
      const [idleEvents, runnerEvents] = await measureTurn(idle, y, "echo:どの会話も開いていない接続への返答");
      const runnerDeltas = runnerEvents.filter((e) => e.type === "text.delta" && e.sessionId === y).length;
      t.ok("空で宣言した接続には、どの会話の本文の流れも届かない",
        idleEvents.filter((e) => streamEvents.has(e.type) && e.type !== "turnEnd" && e.sessionId).length === 0,
        JSON.stringify(idleEvents.filter((e) => streamEvents.has(e.type)).map((e) => e.type)));
      t.ok("空で宣言した接続にも完了（turnEnd）は届く", idleEvents.some((e) => e.type === "turnEnd" && e.sessionId === y));
      t.ok("宣言していない接続には今までどおり本文の流れが届く", runnerDeltas > 0, String(runnerDeltas));
      const forIdle = countsOf(idleEvents), forRunner = countsOf(runnerEvents);
      t.ok("空で宣言した接続にも、流れ以外の出来事が宣言していない接続と同じだけ届く", JSON.stringify(forIdle) === JSON.stringify(forRunner), JSON.stringify({ forIdle, forRunner }));

      // 空の main に modal の枠を重ねると、その会話の流れだけが届く
      await idle.cmd("watchSession", { sessionId: x, slot: "modal" });
      from = idle.mark();
      await runner.cmd("runTurn", { ...turn, prompt: "echo:空の main のときの modal の返答", sessionId: x });
      await runner.cmd("runTurn", { ...turn, prompt: "echo:空の main のときのほかの返答", sessionId: y });
      await Promise.all([endOf(idle, x, from), endOf(idle, y, from)]);
      await sleep(50);
      t.ok("空の main でも modal の枠の会話の流れは届き、ほかは届かない", deltas(idle, from, x) > 0 && deltas(idle, from, y) === 0, JSON.stringify({ x: deltas(idle, from, x), y: deltas(idle, from, y) }));

      // loadSession の watch で空を宣言しても同じ（開いていた会話を閉じた画面）
      await idle.cmd("watchSession", { sessionId: null, slot: "modal" });
      await idle.cmd("loadSession", { sessionId: y, live: true, watch: true });
      await idle.cmd("loadSession", { sessionId: "", watch: true });
      from = idle.mark();
      await runner.cmd("runTurn", { ...turn, prompt: "echo:閉じた後の返答", sessionId: y });
      await endOf(idle, y, from);
      await sleep(50);
      t.ok("loadSession の空の watch の後も、本文の流れは届かない", deltas(idle, from, y) === 0, String(deltas(idle, from, y)));

      // null の watchSession は宣言の取り下げ（見張りを外す）。宣言していない接続と同じく、全部の会話の流れが届く形に戻る
      await idle.cmd("watchSession", { sessionId: null });
      from = idle.mark();
      await runner.cmd("runTurn", { ...turn, prompt: "echo:取り下げた後の返答", sessionId: y });
      await endOf(idle, y, from);
      await sleep(50);
      t.ok("null で宣言を取り下げると、本文の流れがまた届く", deltas(idle, from, y) > 0, String(deltas(idle, from, y)));
    } finally { idle.close(); }

    // ---- 一覧の使い回し: 変えた直後の一覧に載る ----
    await runner.cmd("listSessions");
    await runner.cmd("setTitle", { sessionId: x, title: "付け直したタイトル" });
    const row = (await runner.cmd("listSessions")).find((s) => s.id === x);
    t.ok("タイトルを変えた直後の一覧に新しいタイトルが載る", row?.title === "付け直したタイトル", JSON.stringify(row?.title));
    const z = (await runner.runTurn({ ...turn, prompt: "echo:みっつめの会話", sessionId: null }, { ms: 20_000 })).sessionId;
    t.ok("作った直後の会話が一覧に載る", (await runner.cmd("listSessions")).some((s) => s.id === z));
    const fork = await runner.cmd("fork", { sessionId: z });
    const lineage = await runner.cmd("lineage", { sessionId: z });
    t.ok("分けた直後の枝が系譜に載る", lineage.sessions.some((s) => s.id === fork.sessionId), JSON.stringify(lineage.sessions.map((s) => s.id)));
  } finally {
    runner.close();
    phone.close();
    await server.stop().catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
