// 心拍のふるい（ADR 0126）。**モデルを呼ぶ前に** コードで決める純粋な関数（SDK も DB も import しない）。
// 通らなければ安いモデルも呼ばず、思考の流れに「静か」の 1 行だけ残す。コスト（0 円で決まるものはモデルに聞かない）と安全（止めた bot）の両方を持つ。
//
//   gate({ now, paused, events, loops, force }) → { pass, reason, loopId?, time? }
//     paused … 人が止めた bot（眠らせた）
//     events … 未読の出来事 [{ threadId, channelId, text, authorKind: 'human'|'bot'|'other', toMe, taint }]（自分の投稿・system は呼ぶ側で除く）
//     loops … 開いている気がかり [{ id, turn: 'own'|'human'|'task'|'time', wakeOn: { thread?, word?, at? } | null, due? }]
//     force … 人が［今すぐ］を押した（ふるいは通すが、止めた bot は越えない）
//   reason: 'paused'（止めた。未読はカーソルを進めず残す）／ 'forced' | 'loop' | 'human'（新しい投稿。人・他の bot） | 'review'（自分の番の見直し）／ 'nothing'（止めた）

const fold = (s) => String(s ?? '').normalize('NFKC').toLowerCase();

/** 気がかりの「起こしてほしい条件」が、この出来事に当たるか。at（時刻）は出来事ではなく時計なので、ここでは見ない（wakeDue） */
export function wakeMatches(wakeOn, event) {
  if (!wakeOn || !event) return false;
  if (wakeOn.thread && event.threadId === wakeOn.thread) return true;
  if (wakeOn.word && fold(event.text).includes(fold(wakeOn.word))) return true;
  return false;
}
/** 時刻の条件が来ているか */
export const wakeDue = (wakeOn, now) => Number.isFinite(wakeOn?.at) && wakeOn.at <= now;
/** 期限が来ているか */
export const duePassed = (loop, now) => Number.isFinite(loop?.due) && loop.due <= now;

export function gate({ now, paused = false, events = [], loops = [], force = false } = {}) {
  if (paused) return { pass: false, reason: 'paused' };
  if (force) return { pass: true, reason: 'forced' };
  for (const loop of loops) {
    if (events.some((e) => wakeMatches(loop.wakeOn, e))) return { pass: true, reason: 'loop', loopId: loop.id };
    if (wakeDue(loop.wakeOn, now)) return { pass: true, reason: 'loop', loopId: loop.id, time: 'wakeOn' };
    if (duePassed(loop, now)) return { pass: true, reason: 'loop', loopId: loop.id, time: 'due' };
  }
  // 新しい投稿（人・他の bot。自分宛てでないもの。自分宛てはふつうの道で賢いモデルが起きる）。書き手が人か bot かでは分けない。
  // reason の名前 'human' は、人の投稿だけを通していた頃のまま（思考の流れの行に残っている）
  if (events.some((e) => (e.authorKind === 'human' || e.authorKind === 'bot') && !e.toMe)) return { pass: true, reason: 'human' };
  // 自分の番の気がかりがあるときだけ、既定の間隔の心拍を見直しに使う。人の返事待ち・子の作業待ち・時刻待ちでは起きない
  const own = loops.find((loop) => (loop.turn ?? 'own') === 'own');
  if (own) return { pass: true, reason: 'review', loopId: own.id };
  return { pass: false, reason: 'nothing' };
}
