// 端末の依頼元に出る、ホストの Chrome の操作待ちのカード（docs/remote.md §4.5・docs/design-system.md §4.5、ADR 0204）。
// ホストの子が Chrome の準備・許可・操作を待っている間、依頼元の会話に 1 会話 1 枚だけ出る。
// 最初の 1 行で「どの PC の Chrome で何をするか」を言い、ホストの状態（setup → permission → denied）が変わると同じカードの中身を差し替える。
// 「許可」は出さない（ここから許可しても、つながるのはホストの Chrome の側で、進まない）。押せるのは「Chrome を使わずに続けてもらう」だけ。
// 枠（見出し・置き場・名簿への登録・決着の畳み）は client.mjs の chromeWaitCard、中身とボタンはここが持つ。


// i18n-dynamic: ui:chat.chromeWait.
const K = 'chat.chromeWait.';

/** 待った分数。1 分に満たなければ null（「待って 0 分」は出さない） */
export function waitedMinutes(since, nowMs) {
  const at = Date.parse(since ?? '');
  if (!Number.isFinite(at)) return null;
  const minutes = Math.floor((nowMs - at) / 60_000);
  return minutes >= 1 ? minutes : null;
}

/** 状態の名前（描き分けの単位）。知らない値は、ふつうの「操作してください」に倒す */
export function waitState(w) {
  if (w?.reason === 'connect') return ['setup', 'permission', 'denied'].includes(w.state) ? w.state : 'setup';
  return w?.state === 'operating' ? 'operating' : 'asked';
}

/** 決着の 1 行（時刻は付けない）。ev は { by, allow, reason }。reason は依頼の種類（chromeWait.reason） */
export function chromeSettledLine(t, { by, allow, reason, host }) {
  if (by === 'abort') return t(`${K}done.aborted`);
  if (allow === true) return reason === 'connect' ? t(`${K}done.connected`, { host }) : t(`${K}done.resumed`, { host });
  if (by === 'device') return t(`${K}done.skipped`);
  return t(`${K}done.declined`, { host });
}
