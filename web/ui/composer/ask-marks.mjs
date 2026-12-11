// 会話・スレッドの中の、文字の質問をした発言の印（承認済みのモック temporary/mockups/waiting-for-you の 02・03）。
// 待ちが開いている間は発言者の名前の後ろに ◆、この画面で答えて決着したら「◇ 回答済み」に変える。
// 元は入力欄の上の「あなた待ち」と同じ（waits-hub.mjs の waitsSnapshot。サーバーの開いた待ちの一覧）。
// ここはどの発言にどの印を付けるかだけを決める。描いた発言の DOM に付け外しするのは web/md-decorations.mjs の paintAskMarks。
// 履歴は描き直されるので、待ちが変わったときと、発言の行が足されたときに描き直す（同じなら DOM を触らない）。
import { paintAskMarks } from '../../md-decorations.mjs';
import { askedTarget, plainKey, subscribeWaits, waitsSnapshot } from './waits-hub.mjs';

/** 印の種類（open: ◆、answered: ◇ 回答済み） */
const OPEN = 'open', ANSWERED = 'answered';

/**
 * 印を付ける発言の鍵 → 印の種類。開いた文字の質問は open。前に見えていて 'answered' で決着した質問は answered
 * @param {Array<{ id: string, wait?: { ask?: string, askedIn?: string } }>} items
 * @param {Record<string, string>} outcomes
 * @param {Map<string, string>} seen 前に見えた行の id → 質問した発言の鍵（呼ぶたびに足す）
 */
export function askMarks(items, outcomes, seen) {
  /** @type {Map<string, string>} */
  const marks = new Map();
  for (const row of items) {
    if (row.wait?.ask !== 'text' || !row.wait.askedIn) continue;
    const key = plainKey(row.wait.askedIn);
    seen.set(row.id, key);
    marks.set(key, OPEN);
  }
  for (const [id, outcome] of Object.entries(outcomes ?? {})) {
    const key = seen.get(id);
    if (outcome === 'answered' && key && !marks.has(key)) marks.set(key, ANSWERED);
  }
  return marks;
}

/**
 * 画面（root。web/client-wire/panels.mjs が本体の画面を渡す）に付ける。待ちが変わったとき・行が足されたときに次のコマで描き直す。
 * 外すときは返した関数を呼ぶ
 * @param {ParentNode & Node} root
 */
export function mountAskMarks(root) {
  /** @type {Map<string, string>} */
  const seen = new Map();
  let frame = 0;
  let marks = new Map();
  let painted = 0;
  const paint = () => {
    frame = 0;
    const snap = waitsSnapshot();
    marks = askMarks(snap.items, snap.outcomes, seen);
    painted = paintAskMarks(root, marks, askedTarget);
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
  const unsubscribe = subscribeWaits(schedule);
  // 印が 1 つも無ければ、行が足されても描き直さない（流れている返答の文字では描き直さない）
  const observer = new MutationObserver(() => { if (marks.size || painted) schedule(); });
  observer.observe(root, { childList: true, subtree: true });
  schedule();
  return () => { unsubscribe(); observer.disconnect(); if (frame) cancelAnimationFrame(frame); };
}
