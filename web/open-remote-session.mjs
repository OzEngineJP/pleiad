/**
 * ほかのホストで開いている会話の行（設定: エージェント・モデル・エフォート・モード・次のターンの予約など）。
 * ほかのホストの会話は手元の一覧に無いので、入力欄はこの 1 行をそのホストの sessions.get から読む。
 * 持つのは画面に開いている 1 つの会話の分だけで、ほかの会話へ移ったら捨てる（開いていない会話の分は読まない）。
 * 読めない（古いホスト・会話だけの権限の接続）ときは null のままで、入力欄はそのホストの既定を出す。
 *
 * @param {object} o
 * @param {(command: string, args: object) => Promise<any>} o.request ホストを選ぶ口（hostId 付きで送る）
 * @param {(sessionId: string) => void} o.changed 読めた・予約が変わったときの描き直し（まだ同じ会話を開いているときだけ呼ぶ）
 */
export function createOpenRemoteSession({ request, changed }) {
  /** @type {{ id: string, hostId: string, row: object | null } | null} */
  let held = null;

  /**
   * 開いている会話の行。まだ読んでいなければ読み始めて null を返し、読めたら changed で知らせる。
   * hostId が空（手元の会話・新しい会話の欄）なら持っている分を捨てる
   */
  function read(entry) {
    entry.reading = true;
    const settle = () => {
      entry.reading = false;
      if (entry.queued) { entry.queued = false; read(entry); return true; }
      return false;
    };
    Promise.resolve(request('invoke', { op: 'sessions.get', args: { sessionId: entry.id }, hostId: entry.hostId })).then((row) => {
      if (held !== entry || row?.id !== entry.id) return;
      entry.row = row;
      entry.read = true;
      if (!settle()) changed(entry.id);
    }, () => { if (held === entry) settle(); });
  }

  function rowOf(sessionId, hostId) {
    if (!sessionId || !hostId) { held = null; return null; }
    if (held?.id === sessionId && held.hostId === hostId) {
      // 作成の応答で先に分かった行を出している間も、ホストの行で確かめる
      if (held.row && !held.read && !held.reading) read(held);
      return held.row;
    }
    const entry = { id: sessionId, hostId, row: null, read: false, reading: false };
    held = entry;
    read(entry);
    return null;
  }

  /** そのホストから届いた予約・適用の知らせ（nextSettings）を、開いている会話の行に重ねる */
  function patch(sessionId, fields) {
    if (held?.id !== sessionId || !held.row) return false;
    held.row = { ...held.row, ...fields };
    return true;
  }

  /** 作成の応答・ホストの一覧で分かった行を、開いている会話の行にする。読み直しは rowOf が続ける。display は脇の行の表示の値だけを使う印 */
  function adopt(row, hostId, { display = false } = {}) {
    if (display) {
      const source = row;
      row = { id: source?.id };
      for (const key of ['title', 'status', 'state', 'lastModified', 'completedAt', 'readAt', 'unsent']) {
        if (source?.[key] !== undefined) row[key] = source[key];
      }
    }
    if (!row?.id || !hostId) return false;
    if (held && (held.id !== row.id || held.hostId !== hostId)) return false;
    // 脇の一覧の表示の値は、ホストから読んだ（または作成の応答で得た）行へだけ重ねる。欠けた行を読めた会話と間違えない
    if (display && !held?.row) return false;
    if (!held) held = { id: row.id, hostId, row: null, read: false, reading: false };
    if (held.id !== row.id || held.hostId !== hostId) return false;
    if (held.row && (row.lastModified ?? 0) < (held.row.lastModified ?? 0)) return false;
    const before = JSON.stringify(held.row);
    held.row = { ...(held.row ?? {}), ...row };
    return JSON.stringify(held.row) !== before;
  }

  /** ターンの終わりなど、ホスト側の行が変わった直後に読み直す。手元の会話の一覧の取り直しにあたる */
  function refresh(sessionId, hostId) {
    if (held?.id !== sessionId || held.hostId !== hostId) return false;
    held.read = false;
    if (held.reading) held.queued = true;
    else read(held);
    return true;
  }

  return {
    rowOf,
    patch,
    adopt,
    refresh,
    /** 停止中に開いた会話だけを再接続時に読み直す。古い応答は rowOf の entry の照合で捨てる */
    retry(hostId) {
      if (!held || held.hostId !== hostId || held.row) return;
      const { id } = held;
      held = null;
      rowOf(id, hostId);
    },
    /** 持っている行（同期。読まない） */
    peek: (sessionId, hostId = held?.hostId) => (held?.id === sessionId && held.hostId === hostId ? held.row : null),
    forget() { held = null; },
  };
}
