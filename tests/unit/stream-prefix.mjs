import { renderAssistantMarkdown } from "../../web/render.mjs";
import { withReactHistory } from '../lib/history-react.mjs';
import { liveTurnProbe } from '../lib/live-turn-probe.mjs';

export const name = "stream-prefix";
export const title = "閉じた発言の後もストリーミング本文の先頭を保持する";

export default withReactHistory(async function (t) {
  for (const closed of [false, true]) {
    const probe = liveTurnProbe({ paintStream: (target, raw) => { target.innerHTML = renderAssistantMarkdown(raw); } });
    try {
      // 実際の createLiveTurn を動かし、状態遷移による先頭断片の消失を検出する。コマは待たず同期で描かせる
      probe.live.turnClosed = closed;
      probe.live.appendText("こんに");
      probe.live.appendText("ちは！👋");
      probe.live.flushStream();
      const firstTurn = probe.live.turnEl;
      const firstBody = probe.live.streamEl;
      t.ok(`先頭から全文を表示する（前の発言が閉じた状態: ${closed}）`,
        firstBody?.outerHTML.includes("こんにちは！👋") && firstBody.dataset.raw === "こんにちは！👋", firstBody?.outerHTML);

      // text.end と同じ状態から次の本文へ進む。前の本文を壊さず新しく作る
      probe.live.endStream();
      probe.live.turnClosed = true;
      probe.live.appendText("次の発言");
      probe.live.flushStream();
      const secondTurn = probe.live.turnEl;
      const secondBody = probe.live.streamEl;
      t.ok("次の発言でも null を追加せず、前の全文を保持する",
        secondTurn !== firstTurn && firstBody?.isConnected && secondBody?.isConnected
        && firstBody.outerHTML.includes("こんにちは！👋") && secondBody.outerHTML.includes("次の発言"),
        `${firstBody?.outerHTML}\n---\n${secondBody?.outerHTML}`);
    } finally {
      probe.dispose();
    }
  }
});
