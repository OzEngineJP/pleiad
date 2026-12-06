/**
 * 会話を開いてから最新の発言が見えるまでの印（子のモーダル・サブエージェントの欄・本体の会話）。
 * 押した時刻から、最新が描かれた後のコマまでを測り、遅かった（1 秒以上）か、最新より先に古い行が見えたときだけ
 * slow-commands.log の history-open へ渡す（web/slow-client.mjs の recordHistoryOpen → app.reportSlow）。
 * 本文・パス・題名は持たない。id・数・時間だけ
 */
import { replyWatch } from './transport.mjs';

export const HISTORY_OPEN_SLOW_MS = 1000;
/** 最新が見えた後も長い仕事（long task）を数え続ける間。見えた直後の後片付け（実寸の確定・手前の足し）も開く重さに入れる */
export const HISTORY_OPEN_TAIL_MS = 2000;
/** 見えないまま待つ上限。越えたら、そこまでの分を「見えないまま終わった」で出す */
const GIVE_UP_MS = 60_000;

const clock = () => globalThis.performance?.now?.() ?? Date.now();
const frame = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 16));
const cancelFrame = (id) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id));
/** 描いたコマの後（rAF の中の setTimeout は、そのコマの描画の後に回る） */
const afterPaint = (fn) => frame(() => setTimeout(fn, 0));

const probes = new Set();

/** 手前の発言の読み足しを数える（web/history-pane.mjs の loadOlder から）。開いている印のうち、同じ会話のものに足す */
export function noteOlderLoad(sessionId) {
  for (const probe of probes) probe.older(sessionId);
}

/** 末尾へ送った後に残ってよい隙間（モーダルの底の張り付け pinModalBottomOnResize と同じ幅） */
const LATEST_SLACK_PX = 60;

/** 欄（log・モーダルの本文。どちらも自分で巻く）が行であふれていて、末尾（最新）が下の外にある＝手前の行が見えている */
export function oldRowsShowing(log) {
  const height = log?.clientHeight, full = log?.scrollHeight;
  if (!(height > 0) || !(full > height + 1)) return false;
  return full - log.scrollTop - height > LATEST_SLACK_PX;
}

const IDLE = Object.freeze({ load() {}, build() {}, paint() {}, shown() {}, cancel() {}, older() {} });

/**
 * 開く 1 回分の印を始める。
 * record: slowClient.recordHistoryOpen。pane: child | task | host | main | subagent | thread。
 * sessionId（サブエージェントは親の会話、ホストの子は taskId、スレッドはスレッド）・agentId。
 * thread のときは channelId も渡す（そのチャンネルの channels.read の回数・バイト・時間をまとめて数える）。
 * from: 入口（card | list | thread | tool | other）。at: 押した時刻（performance.now）。log: 行を描く欄（古い行が先に見えたかを見る）。
 * alive: 開いた画面がまだ同じか（閉じた・替わったら、見えないまま終わった印で出す）。
 * phase: open（開いた）| reread（走っているサブエージェントの読み直し。作り直しの時間 buildMs が 1 秒以上のときだけ出す）
 *        | older（スレッドで手前を読んだ。paint で描いた行数を渡す）
 */
export function startHistoryOpen({
  record, pane, sessionId, agentId = null, from = null, running = false, backend = null, channelId = null,
  at = clock(), log = null, alive = () => true, phase = 'open',
} = {}) {
  if (typeof record !== 'function' || !sessionId || !pane) return IDLE;
  const facts = {
    pane, sessionId, ...(agentId ? { agentId } : {}), ...(from ? { from } : {}), phase,
    running: Boolean(running), ...(backend ? { backend } : {}), relay: replyWatch.relay === true,
  };
  // スレッドは 1 回の開きで複数の channels.read を出す（本体・枝の元・兄弟の件数）。
  // 会話の loadSession と同じく、待ち時間と大きさをまとめて数え、描いた行数も載せる
  const thread = pane === 'thread' && typeof channelId === 'string' && channelId.length > 0;
  let reply = null, counts = null, buildMs = null, olderAuto = 0, oldFirst = false;
  let readCount = 0, readMs = 0, readBytes = 0, painted = 0;
  let shownAt = null, ended = false, sampler = null, tail = null, settle = null;
  const tasks = [];

  // 返事の待ち時間と大きさ。会話は最初に返った同じ会話の読み込みだけ（手前の読み足し・枝の要約は除く）。
  // スレッドは、このチャンネルの channels.read をまとめて数える。開くときは手前を読まない（before 無し）、
  // 手前の読み足しは before 付きの 1 回だけ（開く印と older の印で二重に数えない）
  const matches = thread
    ? (r) => r.command === 'invoke' && r.args?.op === 'channels.read' && r.args?.args?.channelId === channelId
      && (phase === 'older') === (r.args?.args?.before !== undefined)
    : pane === 'subagent'
      ? (r) => r.command === 'loadSubagent' && r.args?.sessionId === sessionId && r.args?.agentId === agentId
      : pane === 'host'
        ? (r) => r.command === 'invoke' && r.args?.op === 'delegation.hostView' && r.args?.args?.taskId === sessionId
        : (r) => r.command === 'loadSession' && r.args?.sessionId === sessionId && !r.args?.older && !r.args?.outline;
  const onReply = (r) => {
    if (!matches(r)) return;
    if (thread) { readCount += 1; readMs += r.ms; readBytes += r.bytes; return; }
    if (!reply) reply = { ms: r.ms, bytes: r.bytes };
  };
  replyWatch.listeners.add(onReply);

  // 長い仕事（50ms 以上の主スレッドの塞がり）。押す前から溜まった分は時刻で除く
  let observer = null;
  if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes?.('longtask')) {
    try {
      observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) tasks.push({ start: e.startTime, ms: e.duration }); });
      observer.observe({ type: 'longtask', buffered: true });
    } catch { observer = null; }
  }

  const probe = {
    /** 読めた返事（served = 渡った件数、total = 会話の全体の件数、serverMs = サーバーが作るのにかかった時間） */
    load(data) {
      const served = Array.isArray(data?.messages) ? data.messages.length : undefined;
      const base = Number.isInteger(data?.base) ? data.base : 0;
      const total = Number.isInteger(data?.total) ? data.total : served === undefined ? undefined : base + served;
      counts = {
        ...(served !== undefined ? { served } : {}), ...(total !== undefined ? { total } : {}),
        ...(Number.isFinite(data?.serverMs) ? { serverMs: data.serverMs } : {}),
      };
    },
    /** 行を作って差し替えた時間（読み直しの重さ） */
    build(ms) { if (Number.isFinite(ms)) buildMs = ms; },
    /** 描いた行の数（スレッド。開いたとき・手前を読んだとき） */
    paint(rows) { if (Number.isSafeInteger(rows) && rows > 0) painted += rows; },
    /** 最新を描いて末尾へ送った。描いたコマの後を「見えた」時刻にする */
    shown() {
      if (ended || settle) return;
      settle = afterPaint(() => {
        if (ended) return;
        shownAt = clock();
        stopSampling();
        if (phase === 'open') tail = setTimeout(() => finish(), HISTORY_OPEN_TAIL_MS);
        else finish();
      });
    },
    /** 読めなかった（失敗は別の印が持つ）。出さずに片付ける */
    cancel() { if (!ended) { ended = true; cleanup(); } },
    older(id) { if (!ended && id === sessionId && (shownAt === null || clock() - shownAt < HISTORY_OPEN_TAIL_MS)) olderAuto += 1; },
  };
  probes.add(probe);

  function stopSampling() { if (sampler !== null) { cancelFrame(sampler); sampler = null; } }
  function cleanup() {
    stopSampling();
    clearTimeout(tail);
    replyWatch.listeners.delete(onReply);
    observer?.disconnect();
    probes.delete(probe);
  }
  // 見えるまで、コマごとに「古い行が先に見えている」か・閉じたかを見る
  function sample() {
    sampler = null;
    if (ended || shownAt !== null) return;
    if (!alive() || clock() - at > GIVE_UP_MS) { finish({ closed: true }); return; }
    // 読めた後（この会話の行を描き始めてから）だけ見る。読む前の欄は前に開いていた会話のまま
    if (!oldFirst && phase === 'open' && counts && log && oldRowsShowing(log)) oldFirst = true;
    sampler = frame(sample);
  }
  // 読み直しは見ている画面のまま行うので、コマごとには見ない（呼ぶ側が shown か cancel で必ず閉じる）
  if (phase === 'open') sampler = frame(sample);

  function finish({ closed = false } = {}) {
    if (ended) return;
    if (observer) for (const e of observer.takeRecords?.() ?? []) tasks.push({ start: e.startTime, ms: e.duration });
    ended = true;
    cleanup();
    const end = shownAt ?? clock();
    const ms = end - at;
    const slow = phase === 'reread' ? buildMs !== null && buildMs >= HISTORY_OPEN_SLOW_MS : ms >= HISTORY_OPEN_SLOW_MS || (phase === 'open' && oldFirst);
    if (!slow) return;
    const until = shownAt === null ? end : shownAt + (phase === 'open' ? HISTORY_OPEN_TAIL_MS : 0);
    const within = tasks.filter(task => task.start >= at && task.start < until);
    const longTaskMs = within.reduce((sum, task) => sum + task.ms, 0);
    const longTaskMaxMs = within.reduce((max, task) => Math.max(max, task.ms), 0);
    try {
      record({
        ...facts, ms: Math.round(ms),
        ...(counts ?? {}),
        ...(thread ? { reads: readCount, ...(readBytes ? { bytes: readBytes } : {}), ...(readMs ? { readMs: Math.round(readMs) } : {}), ...(painted ? { painted } : {}) } : {}),
        ...(reply ? { replyMs: Math.round(reply.ms), bytes: reply.bytes } : {}),
        ...(buildMs !== null ? { buildMs: Math.round(buildMs) } : {}),
        ...(phase === 'open' ? { olderAuto, oldFirst } : {}),
        ...(observer ? { longTasks: within.length, longTaskMs: Math.round(longTaskMs), longTaskMaxMs: Math.round(longTaskMaxMs) } : {}),
        ...(closed ? { closed: true } : {}),
      });
    } catch { /* 印が落ちても画面は止めない */ }
  }

  return probe;
}
