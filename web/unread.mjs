// 完了はサーバーのもの（completedAt）、確認もサーバーのもの（readAt）。ホストに 1 つで、どの窓・どの端末から見ても同じ
// ここはその写しと、まだ届いていない確認の送り待ちを持つ。
//
// 旧版は確認済みをブラウザーの localStorage（READ_STORE）に持っていた。残っていれば送り待ちに入れ、
// 最初につながったときにサーバーへ 1 度だけ送る（大きい方で合わさる）。受け取られたら消す。
export const READ_STORE = "pleiad-read-completions";

const valid = (id, at) => typeof id === "string" && id !== "" && Number.isFinite(at) && at > 0;

export const isUnreadCompletion = (completedAt, readAt = 0) => Number.isFinite(completedAt) && completedAt > readAt;

/** Visibility and host events are supplied by the application lifecycle. */
export function createDisplayedCompletions({ reads, isVisible, onChange, onRead }) {
  const completed = new Map();
  const shown = new Map();
  let disposed = false;
  function noteCompletion(id, at) {
    if (!disposed && valid(id, at)) completed.set(id, Math.max(completed.get(id) ?? 0, at));
  }
  function acknowledge(id, at) {
    if (disposed) return;
    noteCompletion(id, at);
    if (isVisible()) reads.mark(id, completed.get(id));
    onChange();
  }
  return {
    acknowledge,
    noteCompletion,
    noteShown(id, at) {
      if (!disposed && valid(id, at)) shown.set(id, Math.max(shown.get(id) ?? 0, at));
    },
    shownUpTo: id => shown.get(id) ?? null,
    clearShown: id => shown.delete(id),
    foregroundChanged({ sessionId, loading }) {
      if (sessionId && !loading && isVisible()) acknowledge(sessionId);
    },
    onEvent(event) {
      if (disposed || event.type !== 'read') return false;
      if (reads.apply(event.reads)) onChange();
      onRead?.(event.reads);
      return true;
    },
    dispose() { disposed = true; completed.clear(); shown.clear(); },
  };
}

/**
 * @param {object} o
 * @param {Storage} [o.storage] 旧版の確認済みを読む（移したら消す）
 * @param {(reads: [string, number][]) => Promise<unknown>} [o.send] サーバーへ送る（markRead）。つながっていなければ reject
 */
export function createReadCompletions({ storage, send } = {}) {
  const read = new Map();       // 確認済み（サーバーの readAt と、送った／送る分）
  const pending = new Map();    // まだサーバーが受け取っていない分
  let legacy = false;           // 旧版の分が送り待ちにある
  let flushing = null;

  const put = (map, id, at) => { if (valid(id, at) && at > (map.get(id) ?? 0)) { map.set(id, at); return true; } return false; };

  try {
    for (const [id, at] of JSON.parse(storage?.getItem(READ_STORE) ?? "[]")) {
      put(read, id, at);
      if (put(pending, id, at)) legacy = true;
    }
  } catch { /* Unavailable or corrupt storage must not prevent opening a conversation. */ }

  /** 送り待ちをまとめて送る。失敗したら残して、次につながったときに送り直す */
  const flush = () => {
    if (flushing || !pending.size || !send) return flushing ?? Promise.resolve();
    const batch = [...pending];
    const withLegacy = legacy;
    let ok = false;
    flushing = Promise.resolve().then(() => send(batch)).then(() => {
      ok = true;
      for (const [id, at] of batch) if ((pending.get(id) ?? 0) <= at) pending.delete(id);
      if (withLegacy) { legacy = false; try { storage?.removeItem(READ_STORE); } catch {} }
    }, () => {}).finally(() => {
      flushing = null;
      // 送っている間に増えた分。失敗したときは送り直さない（次につながったときに flush する）
      if (ok && pending.size) flush();
    });
    return flushing;
  };

  return {
    flush,
    /** サーバーの一覧（readAt）とread イベントの分を取り込む。巻き戻さない。変わったら true */
    apply(reads) {
      let changed = false;
      for (const pair of reads ?? []) if (Array.isArray(pair) && put(read, pair[0], pair[1])) changed = true;
      return changed;
    },
    fromSessions(sessions) {
      return this.apply((sessions ?? []).map(s => [s?.id, s?.readAt]));
    },
    mark(id, at) {
      // 既に確認済み（ホストから届いた分・送った分）なら送らない。送れなかった分は pending に残っている
      if (!put(read, id, at)) return;
      put(pending, id, at);
      flush();
    },
    /** 確認済みの完了時刻（無ければ 0）。中断の三角の未読・既読に使う（web/interrupt.mjs） */
    readAt(id) {
      return read.get(id) ?? 0;
    },
    hasUnread(session) {
      return isUnreadCompletion(session.completedAt, read.get(session.id));
    },
  };
}

export function createConversationReadState(ports) {
  const {
    readStorage,
  } = ports;

  // 確認済みはホストのもの（markRead / read イベント / 一覧の readAt）。どの窓・端末から見ても同じ（web/unread.mjs）
  const readCompletions = createReadCompletions({ storage: readStorage, send: reads => ports.conversationSupport.markCompletionsRead(reads) });
  const displayed = createDisplayedCompletions({
    reads: readCompletions,
    isVisible: () => document.visibilityState === "visible",
    onChange: () => ports.renderSessions(),
    onRead(reads) {
      // 他の端末で一覧の範囲外まで既読になったら、範囲外の集計も更新する。
      if (ports.sessionList?.externalState().unread && reads?.some(([id]) => !ports.sessions.some(row => row.id === id))) {
        void ports.scheduleRefresh().catch(() => {});
      }
    },
  });
  const { acknowledge: acknowledgeDisplayed, noteShown } = displayed;

  return {
    readCompletions, displayed, acknowledgeDisplayed, noteShown,
  };
}

export function watchDisplayedCompletions({ displayed, state }) {
  // 会話 → 描き終えた履歴の時点（loadSession の返事の shownAt。サーバーの時計）。閲覧状況の報告（presence）に載せ、
  // ホストは通知の一覧をここまでだけ既読にする。読み込みを始めたら消し、描き終えたら付ける（読み込みに失敗した会話は既読にしない）
  document.addEventListener("visibilitychange", () => {
    displayed.foregroundChanged({ sessionId: state.current, loading: state.loadingSession });
  });
}
