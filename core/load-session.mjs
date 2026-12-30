import { createLoadTiming } from './load-timing.mjs';
import { t } from './i18n.mjs';
import { decorateScheduled } from './send-schedule.mjs';
import { mergeCompactionHistory, attachCompactSummaries, withoutSummaries } from './compaction-history.mjs';
import { liveSnapshot } from './live-snapshot.mjs';
import { sniffImage, imageSize } from './image-import.mjs';
import { serveHistory, subagentToolSet } from '../web/history-sync.mjs';
import { beforeCutValue } from '../web/before-cut.mjs';
import { digestOf } from '../web/outline.mjs';

function placeBotStartFailures(messages, failures) {
  if (!failures?.length) return messages;
  const rows = [...messages];
  for (const failure of failures) {
    const at = Date.parse(failure.at);
    const next = rows.findIndex(row => Date.parse(row.at) > at);
    rows.splice(next < 0 ? rows.length : next, 0, failure);
  }
  return rows;
}

/**
 * 履歴の行に、入力欄の `!`（走らせた分の終了コード・渡していない分・走っている分）と送信予定の時刻を足す。
 * 止まっているホストの読み取りも使う
 */
export function decorateRows(sessionId, messages, sidecar, { backend, shellRuns }) {
  const rows = [...shellRuns.placeKept(shellRuns.decorate(messages, sidecar, backend), sidecar), ...shellRuns.rows(sessionId, sidecar)];
  // 送信予定で送った発言には、予定の時刻を付ける（画面は遅れて送ったものにだけ「9:00 の予定を 9:32 に送りました」を出す）
  return decorateScheduled(rows, sidecar.scheduledSends);
}

// 読み始めた時点のターンを保持し、返す時点の流れの通し番号を使う。
export async function loadSession(msg, reply, {
  ws, setWatch, browserScope, browserRemote, browserUnifyWs,
  runtime, liveReads, resolveBackendForSession, getBackend, store, isInternalSessionId,
  usageStore, pleiadAgentBackend, interruptedOf, history, sessionSearch, shellRuns,
  compactionScheduler, getStreamSequence, makeTiming = createLoadTiming,
}) {
  const { sessionId } = msg.args ?? {};
  // watch: この接続がいま開いている会話（sendTo の watching）。読み出しを待つ前に決める。
  // 以後の流れはこの会話の分だけが届き、読み出しの間に来た分は streamCursor で重複を除く
  if (msg.args?.watch) {
    // 会話の無い読み込み（新しい会話の空の画面）は「どの会話も見ていない」の宣言（取り下げではない）
    setWatch(ws, "main", typeof sessionId === "string" ? sessionId : "");
    if (!browserScope || browserRemote) browserUnifyWs.snapshot(ws, sessionId);
  }
  if (!sessionId) return reply(true, { messages: [], presents: [] });
  // Hold the reference even if the turn ends during the asynchronous reads.
  const read = { sessionId, turn: runtime.turns.get(sessionId) };
  if (msg.args?.live) liveReads.add(read);
  // 遅い読みの行に、会話の id・バックエンド・読み方・件数を載せる（画面の history-open の行と sessionId で突き合わせる）
  const timing = makeTiming({ sid: sessionId });
  const loadReply = (ok, payload) => {
    const start = performance.now();
    try { return reply(ok, payload); } finally { timing.add('send', performance.now() - start); }
  };
  const serve = (...args) => {
    const start = performance.now();
    try {
      const served = serveHistory(...args);
      for (const present of served.presents ?? []) {
        if (!present.lazy?.dataUri) continue;
        const uri = args[0].presents[present.lazy.i]?.dataUri;
        if (!uri) continue;
        const from = uri.indexOf(',') + 1;
        const header = Buffer.from(uri.slice(from, from + 65536), 'base64');
        const kind = sniffImage(header);
        const size = kind && imageSize(header, kind);
        if (size?.width && size.height) present.lazy.size = size;
      }
      timing.note({ served: served?.messages?.length, total: served?.total ?? args[0]?.messages?.length });
      return served;
    } finally { timing.add('window', performance.now() - start); }
  };
  try {
    const backend = await timing.run('resolve', () => resolveBackendForSession(sessionId));
    timing.note({ backend: backend?.id });
    const retired = backend?.retired ? { retired: backend.retired } : {};
    // 委譲（サブエージェント）の呼び出しは、発言を出したエージェントの申告（subagentTools）で見分ける。
    // 発言に backend が無ければ会話の持ち主、対応を終えた・申告の無いエージェントは既定の一覧で拾う
    const subagentToolNames = new Map();
    const subagentToolsOf = (id) => {
      const key = id ?? backend?.id ?? "";
      if (!subagentToolNames.has(key)) subagentToolNames.set(key, subagentToolSet(getBackend(key)?.subagentTools));
      return subagentToolNames.get(key);
    };
    // 入力を頭だけにして運ぶとき（lazyInput）、編集・書き込みの量の種類は発言を出したエージェントの申告（toolHints の shape）で決める
    const toolHintsOf = (id) => getBackend(id ?? backend?.id ?? "")?.toolHints;
    // A later completion cannot be acknowledged by an older history snapshot.
    const sidecar = await timing.run('sidecar', () => store.get(sessionId));
    // 確実な旧内部会話は通常の読み出しに返さない（Issue #180。ネイティブ id の直接指定でも同じ境界）
    if (await isInternalSessionId(sessionId)) return loadReply(false, t('session.notFound'), 'SESSION_NOT_FOUND');
    // 会話を読める接続に、この会話の Pleiad Agent の合計だけを返す。履歴本文は読み直さない。
    if (msg.args?.conversationCost === true) {
      const records = await usageStore.records({ sessionIds: [sessionId] });
      const turns = records.filter(row => row.backend === pleiadAgentBackend.id);
      // ChatGPT 接続など、費用の記録がないターンは加算しない。
      const costUsd = turns.length
        ? turns.reduce((sum, row) => Number.isFinite(row.costUsd) ? sum + row.costUsd : sum, 0) : null;
      return loadReply(true, { costUsd });
    }
    const completedAt = sidecar.completedAt ?? null;
    // 中断の印（一覧の行と同じ形）。会話の末尾の「中断しました」を保存された状態から描くため
    const interrupted = runtime.turns.has(sessionId) ? null : interruptedOf((await store.get(sessionId)).interrupted);
    const readStarted = Date.now();
    const { compactSummaries, ...data } = await timing.run('transcript', () => history.loadTranscript(sessionId, backend, { timing: timing.add }));
    // 会話を開いたら、検索用のワーカーにも読み直しを頼む（開いた直後の読み込みが済んでから。続けて開き直しても 1 回）。
    // 窓の手前を遡る読み（older）では頼まない。開いたときに頼んである
    const decorating = performance.now();
    // 読んだ履歴を渡し、Codex のように記録を自分で読めない相手の履歴をもう一度読ませない。
    if (!msg.args?.outline && !msg.args?.older) sessionSearch.refreshOpened(sessionId, data.messages);
    // 入力欄の `!` と送信予定の印。系譜の照合（outline）には行も時刻も足さない
    data.messages = msg.args?.outline ? shellRuns.decorate(data.messages, sidecar, backend)
      : decorateRows(sessionId, data.messages, sidecar, { backend, shellRuns });
    timing.add('decorate', performance.now() - decorating);
    // 系譜の照合（web/branches.mjs）は uuid・役割・本文・ツール名しか見ない。
    // ツール結果や提示まで載せると、家族を開くたびに数十MBが流れて画面が止まる。
    // `outline: { digest: true }` で頼まれたら、本文も運ばず、本文とツール名の指紋と人の発言の抜粋だけを返す（web/outline.mjs）。
    // `outline: true`（古い画面）は今までの形。本文・ツール名を返す
    if (msg.args?.outline) {
      timing.note({ served: data.messages.length, total: data.messages.length });
      const messages = data.messages.map(m => {
        const row = { uuid: m.uuid, role: m.role, text: m.text,
          ...(m.toolCalls ? { toolCalls: m.toolCalls.map(call => ({ name: call.name })) } : {}) };
        return msg.args.outline.digest === true ? digestOf(beforeCutValue(row)) : row;
      });
      return loadReply(true, { messages });
    }
    data.messages = placeBotStartFailures(data.messages, sidecar.botStartFailures);
    const draft = (await store.get(sessionId)).draft ?? null;
    const nativeCompactions = backend.getCompactions ? await timing.run('compactions', () => backend.getCompactions(sessionId).catch(() => [])) : [];
    const savedCompactions = await store.getCompactions(sessionId);
    // 圧縮の要約は発言として出さず、区切りの「要約を表示」に入れる
    const allCompactions = attachCompactSummaries(compactSummaries, mergeCompactionHistory(nativeCompactions, savedCompactions));
    // lazySummary を付けた頼み（今の画面）には要約の本文を載せない。区切りの多い会話では要約だけで数 MB になる。
    // 「要約を表示」を開いたときに GET /compaction-summary から取る。付けない頼み（古い画面）は今までどおり本文つき
    const compactions = msg.args?.lazySummary === true ? withoutSummaries(allCompactions) : allCompactions;
    // 外で作った会話を Pleiad で続けた所（画面は「ここから Pleiad で続けています」を差す）
    const handoff = backend.handoffOf ? await timing.run('handoff', () => backend.handoffOf(sessionId).catch(() => null)) : null;
    const compactionData = { deletedBot: sidecar.deletedBot ?? null, compactions, contextWindow: read.turn?.contextWindow ?? sidecar.contextWindow ?? null,
      compactionAt: compactionScheduler.get(sessionId), autoCompactionOff: Boolean(sidecar.autoCompactionOff),
      rebuilds: sidecar.rebuilds ?? [], closedQuestions: sidecar.closedQuestions ?? [], handoff };
    // from・check（web/history-sync.mjs）を付けて頼まれたら、持っている先頭が合うときだけ続きを返す。合わなければ全量。
    // tail・lazy・older を付けて頼まれたら、末尾の窓・提示の本文の印・手前の分だけを返す
    // 走っているターンの頭は畳んだ発言（core/live-snapshot.mjs）。窓・手前の読み込みは同じ並び（ターン前の履歴＋畳んだ発言）の通し番号で数える
    const liveBody = (turn) => {
      const live = turn.stream;
      // 利用者の発言が無いターン（user が無い）もある
      const user = live.user
        ? data.messages.slice(live.messages.length).find(m => m.role === "user" && m.text === live.user.text) ?? live.user
        : null;
      const snap = liveSnapshot(live, { backend: turn.backend?.id ?? null, model: turn.info?.model || null });
      // Use a fixed pre-turn history, never an independently sampled partial
      // transcript: it may overlap the events or lag behind them.
      const messages = [...shellRuns.placeKept([...live.messages, ...(user ? [user] : []), ...snap.messages], sidecar), ...shellRuns.rows(sessionId, sidecar)];
      return { messages: placeBotStartFailures(messages, sidecar.botStartFailures),
        presents: [...live.presents, ...snap.presents], events: snap.events };
    };
    if (msg.args?.older && read.turn && !msg.args?.live) {
      const { messages, presents } = liveBody(read.turn);
      return loadReply(true, serve({ messages, presents }, msg.args, subagentToolsOf, toolHintsOf));
    }
    if (!msg.args?.live) return loadReply(true, serve({ ...data, completedAt, interrupted, draft, ...compactionData, ...retired }, msg.args, subagentToolsOf, toolHintsOf));
    const turn = read.turn;
    if (turn) {
      const { messages, presents, events } = liveBody(turn);
      return loadReply(true, serve({
        messages, presents, completedAt, interrupted: null, draft, ...compactionData,
        stream: { events }, streamCursor: getStreamSequence(), shownAt: readStarted,
        initialMessageId: turn.stream.initialMessageId,
      }, msg.args, subagentToolsOf, toolHintsOf));
    }
    // shownAt: この返事が映す履歴の時点（読み始めた時刻）。画面は描き終えたら presence でこれを返し、通知の一覧はここまでを既読にする
    return loadReply(true, serve({ ...data, completedAt, interrupted, draft, ...compactionData, streamCursor: getStreamSequence(), shownAt: readStarted, ...retired }, msg.args, subagentToolsOf, toolHintsOf));
  } finally {
    liveReads.delete(read);
    timing.finish(msg.args?.outline ? 'outline' : msg.args?.older ? 'older' : msg.args?.live ? 'live' : 'open');
  }
}
