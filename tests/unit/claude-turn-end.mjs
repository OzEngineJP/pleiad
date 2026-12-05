// Claude のターンの終わり方。委譲の子が「報告を書いたのに running のまま」残った件（2026-09-27）の形を、
// SDK の query を身代わりに差し替えて（setClaudeSdkForTest）CLI も LLM も呼ばずに流す。
//   - Stop フック（exit 2 で続きを書かせる型）の続きは同じ query の中で流れ、result は最後に 1 回。これだけならターンは終わる
//   - 120 秒で終わらず CLI が裏へ回したコマンド（local_bash）が生きている間は、main が止まってもターンは終わらない（phase: waiting）
//   - 止める口（stopBackground -> Query.stopTask）で止めると、完了通知の後に入力を閉じてターンが終わる
// サーバー全体で委譲のタスクが running のまま残らないことは tests/unit/server-delegation-background.mjs が見る
import { backend as claude, setClaudeSdkForTest } from "../../core/backends/claude.mjs";

export const name = "claude-turn-end";
export const title = "Claude: Stop フックの続きと、裏へ回ったまま終わらないコマンドがあるターンの終わり方";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SESSION = "11111111-2222-4333-8444-555555555555";

/** SDK の Query の身代わり。入力（CLI の stdin）が閉じたら自分で終わる。stopTask は onStop に渡す */
function fakeSdk({ onStop } = {}) {
  const inbox = [];
  let wake = null, ended = false;
  const poke = () => { const w = wake; wake = null; w?.(); };
  const q = {
    inputClosed: false,
    stopped: [],
    push(...ms) { inbox.push(...ms); poke(); },
    async stopTask(taskId) { q.stopped.push(taskId); onStop?.(taskId, q); },
    interrupt() { return Promise.resolve({}); },
    close() {},
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (inbox.length) { yield inbox.shift(); continue; }
        if (ended) return;
        await new Promise((r) => { wake = r; });
      }
    },
  };
  const query = ({ prompt }) => {
    (async () => { for await (const _ of prompt) { /* 最初のプロンプトと途中送信 */ } q.inputClosed = true; ended = true; poke(); })();
    return q;
  };
  return { q, restore: setClaudeSdkForTest({ query, executable: () => "claude-fake", resumeGraceMs: 30 }) };
}

// SDK のメッセージの形（sdk.d.ts）。main の 1 回の応答は message_start … message_delta(stop_reason)
const init = () => ({ type: "system", subtype: "init", session_id: SESSION, model: "claude-test" });
const start = () => ({ type: "stream_event", parent_tool_use_id: null, session_id: SESSION, event: { type: "message_start" } });
const stop = (reason) => ({ type: "stream_event", parent_tool_use_id: null, session_id: SESSION, event: { type: "message_delta", delta: { stop_reason: reason } } });
const text = (s) => ({ type: "assistant", parent_tool_use_id: null, session_id: SESSION, uuid: crypto.randomUUID(), message: { role: "assistant", content: [{ type: "text", text: s }] } });
const toolUse = (id, name) => ({ type: "assistant", parent_tool_use_id: null, session_id: SESSION, uuid: crypto.randomUUID(), message: { role: "assistant", content: [{ type: "tool_use", id, name, input: {} }] } });
const toolResult = (id, s) => ({ type: "user", parent_tool_use_id: null, session_id: SESSION, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: s }] } });
const result = () => ({ type: "result", subtype: "success", session_id: SESSION, num_turns: 1, total_cost_usd: 0 });
// API が使用量の上限（429）で断ったターンの result。subtype は success のまま is_error が立つ
const errorResult = () => ({ type: "result", subtype: "success", is_error: true, api_error_status: 429, result: "limit", session_id: SESSION, num_turns: 1, total_cost_usd: 0 });
// 報告 → Stop フックが続きを書かせる → ツールを 2 回呼んで一言 → result（2026-09-27 の子の transcript の末尾と同じ並び）
const reportThenStopHook = () => [
  start(), text("報告: 作業を終えた"), stop("end_turn"),
  start(), toolUse("toolu_search", "ToolSearch"), stop("tool_use"), toolResult("toolu_search", "ok"),
  start(), toolUse("toolu_skill", "mcp__pleiad_context__load_skill"), stop("tool_use"), toolResult("toolu_skill", "skill"),
  start(), text("ナレッジ化対象なし"), stop("end_turn"),
  result(),
];

async function startTurn() {
  const events = [];
  let settled = false;
  const done = claude.runTurn({
    prompt: "work", sessionId: null, cwd: process.cwd(), mode: "bypass",
    emit: (ev) => events.push(ev), askPermission: async () => ({ allow: true }),
    signal: new AbortController(), control: {}, hostSessionId: "host-turn-end",
  }).finally(() => { settled = true; });
  done.catch(() => {});
  return { events, done, settled: () => settled };
}
const until = async (fn, ms = 3000) => { for (let t = 0; t < ms && !fn(); t += 5) await sleep(5); return fn(); };
const results = (events) => events.filter((e) => e.type === "turnResult").map((e) => e.outcome).join();

export default async function (t) {
  // ---- 1. Stop フックの続きだけなら、ターンは終わる
  {
    const { q, restore } = fakeSdk();
    try {
      const turn = await startTurn();
      q.push(init(), ...reportThenStopHook());
      t.ok("Stop フックの続きがあってもターンは終わる", await until(turn.settled), `inputClosed=${q.inputClosed}`);
      t.ok("turnResult は最後に ok が 1 回だけ", results(turn.events) === "ok", results(turn.events));
      const tools = turn.events.filter((e) => e.type === "tool.start").map((e) => e.name).join();
      t.ok("フックの続き（ツールの呼び出し）も同じターンの中で流れる", tools === "ToolSearch,mcp__pleiad_context__load_skill", tools);
    } finally { restore(); }
  }

  // ---- 2. 上限。止まったと数えるのは、ターンが実際に失敗したときだけ。
  //   rate_limit_event（rejected）は枠が埋まったという知らせにすぎず、追加の使用量（従量課金）が有効なら Claude Code はそのまま走り続ける。
  //   成功したターンは、知らせや上限の assistant 行があっても limited に書き換えない
  {
    const { q, restore } = fakeSdk();
    try {
      const turn = await startTurn();
      q.push(init(), { type: 'rate_limit_event', session_id: SESSION,
        rate_limit_info: { status: 'rejected', resetsAt: 1790962200, rateLimitType: 'five_hour' } },
      ...reportThenStopHook());
      t.ok('rate_limit_event（rejected）だけでは止まらず、ターンは成功で終わる',
        await until(turn.settled) && results(turn.events) === 'ok' && !turn.events.some((e) => e.type === 'limit' || e.type === 'limitInfo'),
        JSON.stringify(turn.events.filter((e) => e.type === 'turnResult' || e.type === 'limit' || e.type === 'limitInfo')));
    } finally { restore(); }
  }
  {
    const { q, restore } = fakeSdk();
    try {
      const turn = await startTurn();
      q.push(init(), { type: 'assistant', session_id: SESSION, error: 'rate_limit',
        quotaLimits: { status: 'rejected', resetsAt: 1790962200, rateLimitType: 'five_hour' },
        message: { role: 'assistant', content: [] } }, result());
      t.ok('上限の assistant 行があっても、SDK の result が成功なら成功のまま（limited に書き換えない）',
        await until(turn.settled) && results(turn.events) === 'ok', results(turn.events));
    } finally { restore(); }
  }

  // 実際に失敗したターン（429 の error result）は limited。実際の SDK は先に rate_limit_event（解除の時刻と枠）を出し、
  // 後の上限の assistant 行には quotaLimits が無い。解除の時刻と枠は先の知らせから表示の情報として添える（2026-10-21 の件）
  {
    const { q, restore } = fakeSdk();
    try {
      const turn = await startTurn();
      q.push(init(), { type: 'rate_limit_event', session_id: SESSION,
        rate_limit_info: { status: 'rejected', resetsAt: 1790962200, rateLimitType: 'five_hour' } },
      { type: 'assistant', session_id: SESSION, error: 'rate_limit', message: { role: 'assistant', content: [] } }, errorResult());
      await until(turn.settled);
      const limited = turn.events.filter((e) => e.type === 'turnResult');
      t.ok('ターンが 429 で失敗したら limited。解除の時刻と枠は先の rate_limit_event から残す',
        limited.length === 1 && limited[0].outcome === 'limited' && limited[0].resetsAt === 1790962200_000
          && limited[0].window === 'five_hour' && limited[0].scope === 'account', JSON.stringify(limited));
    } finally { restore(); }
  }
  {
    const { q, restore } = fakeSdk();
    try {
      const turn = await startTurn();
      q.push(init(), { type: 'assistant', session_id: SESSION, error: 'rate_limit', message: { role: 'assistant', content: [] } }, errorResult());
      await until(turn.settled);
      const limited = turn.events.filter((e) => e.type === 'turnResult');
      t.ok('先の知らせが無くても、429 で失敗したターンは limited（解除の時刻は不明）',
        limited.length === 1 && limited[0].outcome === 'limited' && (limited[0].resetsAt ?? null) === null, JSON.stringify(limited));
    } finally { restore(); }
  }
  {
    const { q, restore } = fakeSdk();
    try {
      const turn = await startTurn();
      q.push(init(), errorResult());
      await until(turn.settled);
      t.ok('assistant の行が無くても、result の 429 だけで limited', results(turn.events) === 'limited', results(turn.events));
    } finally { restore(); }
  }

  // 互換の接続先の 402 も limited。合成の発言は text.end の apiError の印つき
  {
    const { q, restore } = fakeSdk();
    try {
      const turn = await startTurn();
      q.push(init(), { type: 'assistant', session_id: SESSION, error: 'unknown', isApiErrorMessage: true, apiErrorStatus: 402, apiErrorType: 'billing_error',
        message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 402 usage cap' }] } },
      { ...errorResult(), api_error_status: 402 });
      await until(turn.settled);
      t.ok('402 の合成の発言だけで終わったターンは limited', results(turn.events) === 'limited', results(turn.events));
      t.ok('合成の発言の text.end に apiError の印が付く', turn.events.find((e) => e.type === 'text.end')?.apiError === true);
    } finally { restore(); }
  }

  // 裏のコマンドが生きている間に上限で断られたら、裏の完了を待たずに入力を閉じ、limited でターンを終える
  // （終わらないと server が次の候補へ切り替えられず、追加の指示も断られた main に積まれたままになった）
  for (const [label, limitRows] of [
    ['429（rate_limit）', () => [{ type: 'assistant', session_id: SESSION, error: 'rate_limit', message: { role: 'assistant', content: [] } }, errorResult()]],
    ['互換の接続先の 402', () => [{ type: 'assistant', session_id: SESSION, error: 'unknown', isApiErrorMessage: true, apiErrorStatus: 402, apiErrorType: 'billing_error',
      message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 402 usage cap' }] } }, { ...errorResult(), api_error_status: 402 }]],
  ]) {
    const { q, restore } = fakeSdk();
    try {
      const turn = await startTurn();
      q.push(init(),
        start(), toolUse("toolu_bash", "Bash"), stop("tool_use"),
        { type: "system", subtype: "task_started", task_id: "bsrv", task_type: "local_bash", description: "npm run dev", tool_use_id: "toolu_bash", session_id: SESSION },
        { type: "system", subtype: "task_updated", task_id: "bsrv", patch: { is_backgrounded: true }, session_id: SESSION },
        { type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bsrv", task_type: "local_bash", description: "npm run dev" }], session_id: SESSION },
        toolResult("toolu_bash", "moved to the background (ID: bsrv)."),
        ...limitRows());
      t.ok(`${label}: 裏のコマンドが生きていても、上限で断られたらターンが終わる`, await until(turn.settled), `settled=${turn.settled()} inputClosed=${q.inputClosed}`);
      t.ok(`${label}: turnResult は limited が 1 回`, results(turn.events) === 'limited', results(turn.events));
      t.ok(`${label}: 裏の作業を止めたので、limited の結果に backgroundStopped の印が付く`,
        turn.events.find((e) => e.type === 'turnResult')?.backgroundStopped === true);
    } finally { restore(); }
  }

  // 裏の作業が無いときの上限では、backgroundStopped の印は付かない
  {
    const { q, restore } = fakeSdk();
    try {
      const turn = await startTurn();
      q.push(init(), { type: 'assistant', session_id: SESSION, error: 'rate_limit', message: { role: 'assistant', content: [] } }, errorResult());
      await until(turn.settled);
      t.ok('裏の作業が無い上限には backgroundStopped の印が付かない', results(turn.events) === 'limited'
        && turn.events.find((e) => e.type === 'turnResult')?.backgroundStopped === undefined);
    } finally { restore(); }
  }

  // ---- 3. 裏へ回ったまま終わらないコマンドが残ると、報告の後もターンは終わらない
  {
    const { q, restore } = fakeSdk({
      // 止めると CLI は stopped の完了通知と一覧の更新を出し、main を再開させる
      onStop: (taskId, q) => q.push(
        { type: "system", subtype: "task_notification", task_id: taskId, status: "stopped", session_id: SESSION },
        { type: "system", subtype: "background_tasks_changed", tasks: [], session_id: SESSION },
        { type: "system", subtype: "init", session_id: SESSION, model: "claude-test" },
        start(), text("裏のコマンドは止められた"), stop("end_turn"), result()),
    });
    try {
      const turn = await startTurn();
      q.push(init(),
        // 前面で始めた Bash が 120 秒で終わらず、CLI が裏へ回した（backgroundTaskId）
        start(), toolUse("toolu_bash", "Bash"), stop("tool_use"),
        { type: "system", subtype: "task_started", task_id: "bko0w1ra2", task_type: "local_bash", description: "playwright-cli run-code", tool_use_id: "toolu_bash", session_id: SESSION },
        { type: "system", subtype: "task_updated", task_id: "bko0w1ra2", patch: { is_backgrounded: true }, session_id: SESSION },
        { type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "bko0w1ra2", task_type: "local_bash", description: "playwright-cli run-code" }], session_id: SESSION },
        toolResult("toolu_bash", "Command did not complete within its 120s timeout and was moved to the background (ID: bko0w1ra2)."),
        ...reportThenStopHook());
      await until(() => turn.events.some((e) => e.type === "phase" && e.state === "waiting"));
      await sleep(200);
      t.ok("報告と result の後も、裏のコマンドが生きている間はターンが終わらない（入力を閉じない）", !turn.settled() && !q.inputClosed,
        `settled=${turn.settled()} inputClosed=${q.inputClosed}`);
      const phases = turn.events.filter((e) => e.type === "phase").map((e) => e.state);
      const bg = turn.events.filter((e) => e.type === "background").at(-1)?.tasks ?? [];
      t.ok("phase: waiting と、裏のコマンド（shell・waitable）の一覧が出る", phases.at(-1) === "waiting" && bg.length === 1 && bg[0].kind === "shell" && bg[0].waitable === true,
        JSON.stringify({ phases, bg }));
      t.ok("result はまだ出さない（query の終わりに 1 回）", results(turn.events) === "", results(turn.events));

      await claude.stopBackground("host-turn-end", "bko0w1ra2");
      t.ok("止める口は Query.stopTask に届く", q.stopped.join() === "bko0w1ra2");
      t.ok("止めた後は完了通知と main の再開を待ってからターンが終わる", await until(turn.settled), `inputClosed=${q.inputClosed}`);
      t.ok("turnResult は ok が 1 回", results(turn.events) === "ok", results(turn.events));
      t.ok("最後は phase: active", turn.events.filter((e) => e.type === "phase").at(-1)?.state === "active");
    } finally { restore(); }
  }
}
