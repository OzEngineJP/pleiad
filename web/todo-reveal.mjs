// 通知の一覧（web/notification-inbox.mjs）の「あなた待ち」の ToDo の行から、その項目へ飛ぶための受け渡し。
// 行を押すと、会話・スレッドを開き終えたところで request する。開いた先の ToDo（web/session-todo.mjs）のうち、
// 画面に出ていて、その項目を持っているものが take して、リストで見せて光らせる。項目の一覧を読み終えていなければ、読んだ後に拾う。
// 拾われないまま古くなった頼みは捨てる（別の会話へ移った後に、思わぬ所で開かない）

const STALE_MS = 15000;
/** @type {{ itemId: string, scope: { kind: string, id: string } | null, sessionId: string | null, at: number } | null} */
let pending = null;
const listeners = new Set();

/**
 * sessionId は通知の会話（項目を作った会話）。今の一覧に項目が無いとき、その会話を出している ToDo だけがタブを切り替えて探す
 * @param {{ itemId: string, scope?: { kind: string, id: string } | null, sessionId?: string | null }} request
 */
export function requestTodoReveal({ itemId, scope = null, sessionId = null }) {
  if (!itemId) return;
  pending = { itemId, scope, sessionId, at: Date.now() };
  for (const fn of [...listeners]) fn();
}

/** 今の頼み（古ければ捨てて null）。拾う側が受けるかを決める */
export function peekTodoReveal() {
  if (pending && Date.now() - pending.at > STALE_MS) pending = null;
  return pending;
}

/** 拾った頼みを消す（同じ頼みのときだけ） */
export function takeTodoReveal(request) {
  if (pending === request) pending = null;
}

/** 頼みが来たら呼ぶ。戻りは外す関数 */
export function onTodoReveal(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
