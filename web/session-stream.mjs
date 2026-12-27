// Only display events are replayed: settings, permissions and other commands
// keep their ordinary delivery path. Shared with the server's live snapshot.
export const streamEvents = new Set([
  // 配達の合図も replay する（開き直したときに、渡り終えた発言が「渡していない」まま固まらないように）
  "userMessage", "userMessage.delivered", "userMessage.dropped", "taskInstruction", "text.delta", "text.end", "thinking.start", "thinking.delta",
  "tool.start", "tool.result", "activity", "present", "turnResult", "turnEnd", "taskNotice", "channelEvent", "interruptionNote", "modelSwitch", "compaction", "contextRebuild", "contextWindow",
]);

/** Keep events until the history has been painted (branch junctions are placed afterwards). */
export function createSessionLoads() {
  const pending = new Set();
  return {
    /** 持っている読み込みを全部捨てる（実例を閉じるとき。流し直しは active() が偽になって止まる） */
    cancel() { pending.clear(); },
    begin(id) {
      const load = { id, events: [] };
      pending.add(load);
      return load;
    },
    capture(event, current) {
      if (!streamEvents.has(event.type)) return false;
      let defer = false;
      for (const load of pending) {
        if (load.id !== event.sessionId) continue;
        load.events.push(event);
        if (current === load.id) defer = true;
      }
      return defer;
    },
    finish(load, data) {
      pending.delete(load);
      return [...(data.stream?.events ?? []),
        ...load.events.filter(e => e.streamSeq > data.streamCursor)];
    },
    /** Restore in bounded tasks while new display events stay behind the snapshot. */
    async replay(load, data, { apply, paint = fn => fn(), current = () => true,
      yieldTask = () => new Promise(resolve => setTimeout(resolve, 0)), now = () => performance.now(), budget = 8 } = {}) {
      const snapshot = data.stream?.events ?? [];
      let head = 0, received = 0;
      const active = () => pending.has(load) && current();
      try {
        if (snapshot.length > 64) await yieldTask();
        while (active()) {
          paint(() => {
            const started = now();
            let count = 0;
            while (active()) {
              let event;
              if (head < snapshot.length) event = snapshot[head++];
              else if (received < load.events.length) {
                event = load.events[received++];
                if (!(event.streamSeq > data.streamCursor)) continue;
              } else break;
              apply(event);
              // A count bound also protects against coarse or stubbed clocks.
              if (++count >= 64 || now() - started >= budget) break;
            }
          });
          if (!active()) return false;
          if (head === snapshot.length && received === load.events.length) return true;
          await yieldTask();
        }
        return false;
      } finally { pending.delete(load); }
    },
    isPending(load) { return pending.has(load); },
    cancel(load) { pending.delete(load); },
  };
}

export function createMainSessionRouting(ports) {
  const {
    state,
  } = ports;

  /**
   * このイベントを今の画面に描いてよいか。
   * サーバは全部のタブに配るので、別セッションの流れが混ざりうる。
   * 自分が走らせているターンのものか、いま開いているセッションのものだけを描く。
   * ※ tests/unit/stream-routing.mjs に同じ規則を写してある。変えたら合わせること。
   */
  function isMine(ev) {
    if (ev.type === "running") return true;      // 全体の状況。セッションに紐づかない
    const id = ev.sessionId;
    if (!id) return true;                       // セッションに紐づかないものは通す

    // 基準は「実行中かどうか」ではなく「いま何を表示しているか」。
    if (state.current) return id === state.current;

    // 新規セッションは最初の session イベントまで id が分からない。
    // 自分が送った直後だけ、しかも `first` の付いた session からのみ採用する
    // （本文の流れから拾うと、別タブが走らせたターンを取り違えうる。first の無い session は
    // 再開ターンのモデル通知でも流れるので、それを掴むと他所の id を自分のものにしてしまう）。
    if (state.awaitingSession && ev.type === "session" && ev.first) {
      state.current = id;
      ports.syncWorkEntry();
      state.awaitingSession = false;
      // 自分が走らせたターン。サーバの running が id を載せて来るまでの間も「走っている」扱いにする
      // （ここで止まっていると見なすと、追記中の発言が途中で閉じられる）
      (ports.currentActivity?.() ?? state).runningIds.add(id);
      state.submitting = false;
      ports.syncTopbar();
      return true;
    }
    return false;
  }

  function turnEnd(ev, replay, sourceHost) {
    if (ev.type !== 'turnEnd' || !ev.sessionId) return;
    if (ev.sessionId === state.current && !ev.requeued) ports.mainView.settleSending();
    const session = state.sessions.find(row => row.id === ev.sessionId);
    // 送信待ちに戻った場合は完了時刻と既読を更新しない。
    if (session && !ev.requeued) {
      session.completedAt = ev.completedAt;
      if ('interrupted' in ev) session.interrupted = ev.interrupted ?? null;
    }
    if (ev.sessionId === state.current && !state.loadingSession && !ev.requeued) {
      ports.displayed.acknowledge(ev.sessionId, ev.completedAt);
    }
    (ports.currentActivity?.(sourceHost) ?? state).runningIds.delete(ev.sessionId);
    // ほかのホストの会話は手元の一覧を取り直せないので、開いている行だけを読み直す（題は最初のターンの終わりに付く）
    if (sourceHost && ev.sessionId === state.current && !ev.requeued) ports.openRemote?.refresh?.(ev.sessionId, sourceHost);
    if (!replay && !ev.requeued) ports.headerUsage.turnEnded(session?.backend);
    ports.renderSessions();
    if (ev.sessionId !== state.current) ports.scheduleRefresh().catch(() => {});
  }

  function adoptSession(ev) {
    if (ev.sessionId && state.current !== ev.sessionId) {
      state.current = ev.sessionId;
      ports.syncTopbar();
    }
  }

  function rewind(ev) {
    // 自分の送り直しは、送った側が終わってから履歴を読み直す。
    if (ports.rewindingNow !== ev.sessionId) ports.select(ev.sessionId, { reload: true }).catch(() => {});
  }

  return { isMine, turnEnd, adoptSession, rewind };
}
