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

