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
  function rowOf(sessionId, hostId) {
    if (!sessionId || !hostId) { held = null; return null; }
    if (held?.id === sessionId && held.hostId === hostId) return held.row;
    const entry = { id: sessionId, hostId, row: null };
    held = entry;
    Promise.resolve(request('invoke', { op: 'sessions.get', args: { sessionId }, hostId })).then((row) => {
      if (held !== entry || row?.id !== sessionId) return;
      entry.row = row;
      changed(sessionId);
    }, () => {});
    return null;
  }

  /** そのホストから届いた予約・適用の知らせ（nextSettings）を、開いている会話の行に重ねる */
  function patch(sessionId, fields) {
    if (held?.id !== sessionId || !held.row) return false;
    held.row = { ...held.row, ...fields };
    return true;
  }

  return {
    rowOf,
    patch,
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
