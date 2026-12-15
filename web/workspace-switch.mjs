// ワークスペースの切り替えの後に、会話の画面がどうなるかを決める小さな決まり。
// 一覧の読み直しと画面の配線は web/client-wire/session.mjs が行う（ここは決めるところだけ）。

/**
 * 切り替えの後に開き直す会話の id。そのワークスペースで前に開いていた会話が、読み直した一覧にまだあるときだけ返す。
 * 無い・消えている・知らない形のときは null（画面は今の会話を閉じて空の状態へ）。
 */
export function reopenAfterWorkspaceSwitch(sessions, lastSessionId) {
  if (typeof lastSessionId !== 'string' || !lastSessionId || !Array.isArray(sessions)) return null;
  return sessions.some(row => row?.id === lastSessionId) ? lastSessionId : null;
}

/**
 * The detail for pleiad:workspace-switched when a list event says the workspace was switched (the host's marker, sent to
 * every window of this PC). null when it is not a switch this screen can follow. switchId tells the windows apart from the
 * answer the switching window already handled: the same switch must not run twice.
 */
export function workspaceSwitchDetail(change) {
  if (!change || typeof change.workspaceId !== 'string' || !change.workspaceId) return null;
  const lastSessionId = typeof change.lastSessionId === 'string' && change.lastSessionId ? change.lastSessionId : null;
  return { workspaceId: change.workspaceId, lastSessionId,
    ...(typeof change.switchId === 'number' ? { switchId: change.switchId } : {}) };
}

// 選択の HTTP 応答と全画面への通知は同じ入口に通す。通信を持たない画面ではそのまま知らせる。
export function announceWorkspaceSwitch(change, doc = globalThis.document) {
  if (!doc) return;
  const detail = { change, ready: undefined };
  doc.dispatchEvent(new CustomEvent('pleiad:workspace-reconnect', { detail }));
  if (detail.ready) return detail.ready;
  doc.dispatchEvent(new CustomEvent('pleiad:workspace-switched', { detail: change }));
}

// 再接続の途中で次の選択が届いたら、最後の選択だけが一覧を読み直す。
// 通知から会話を開く側も、新しい接続が使えるまで select の完了を待てるようにする。
export function wireWorkspaceReconnect({ doc, reconnect, reconnectPeers, hold, signal = undefined }) {
  let lastId = 0;
  let pending;
  doc.addEventListener('pleiad:workspace-reconnect', ({ detail }) => {
    const { change } = detail;
    const id = change.switchId;
    if (typeof id === 'number' && id <= lastId) {
      detail.ready = id === lastId && pending ? pending.ready : Promise.resolve(id === lastId);
      return;
    }
    if (typeof id === 'number') lastId = id;
    pending?.finish(false);
    const { promise: ready, resolve } = Promise.withResolvers();
    // 接続の再試行は続く。待っている側だけを解放し、同じ切替の失敗は一度だけ知らせる。
    let failed = false;
    function fail() {
      if (failed || pending?.ready !== ready) return;
      failed = true;
      resolve(false);
      doc.dispatchEvent(new CustomEvent('pleiad:workspace-reconnect-failed'));
    }
    const release = hold('connection', change.workspaceId, fail);
    pending = { change, ready, fail, finish(current) { release(); resolve(current); } };
    detail.ready = ready;
    try {
      reconnectPeers();
      reconnect();
    } catch { queueMicrotask(fail); }
  }, { signal });
  function connected(latest) {
    // 切断中に別の窓がもう一度選んでいたら、この接続はすでにその選択に属する。
    const newer = latest?.switchId > lastId && workspaceSwitchDetail(latest);
    if (!pending && !newer) return false;
    if (newer) lastId = newer.switchId;
    if (!pending) reconnectPeers();
    const change = newer || pending.change;
    const finish = pending?.finish;
    pending = undefined;
    try {
      doc.dispatchEvent(new CustomEvent('pleiad:workspace-switched', { detail: change }));
    } finally {
      finish?.(!newer);
    }
    return true;
  }
  connected.disconnected = () => pending?.fail();
  return connected;
}

