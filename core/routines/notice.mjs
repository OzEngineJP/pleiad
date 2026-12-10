// ルーティンの実行の知らせ（受信箱・この PC・スマホ）を、ルーティンの notify（core/routines/store.mjs の ROUTINE_NOTIFY）で出し分ける。
//   all       … 毎回（今までどおり）
//   attention … 何事もない完了は知らせない。要確認（スレッドに state: 'checking' の投稿）の完了・失敗・あなた待ち・@あなたは知らせる
//   off       … あなた待ち（承認・質問）だけ知らせる。答えないと承認の期限（approvalTimeoutMin）で止まるため
// 人がそのスレッドに書いた後のやり取りは、ふつうの会話と同じに知らせる（ルーティンの設定で人の会話を黙らせない）。
// チャンネルの未読の数・スレッドの状態の印は、この設定によらず付く（知らせを止めるだけで、記録は変えない）。

/**
 * 知らせを止めるか。kind は 'done'（完了）・'failed'（失敗）・'mention'（@あなた）・'wait'（あなた待ち）
 * @param {'all'|'attention'|'off'} level
 * @param {'done'|'failed'|'mention'|'wait'} kind
 * @param {{ checking?: boolean, humanJoined?: boolean }} [thread]
 */
export function routineNoticeQuiet(level, kind, { checking = false, humanJoined = false } = {}) {
  if (level !== 'attention' && level !== 'off') return false;
  if (kind === 'wait' || humanJoined) return false;
  if (level === 'off') return true;
  return kind === 'done' && !checking;
}
