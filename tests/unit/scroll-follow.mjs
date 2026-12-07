// 会話の末尾への追従（web/scroll-follow.mjs）。
// followBottom() の直後でも stop() が落ちず、止めた後に scrollTop を書かないことを確かめる
// （Chats の dispose() は追従が動いている間に呼ばれうる。web/conversation-view.mjs）。
import { createScrollFollow } from "../../web/scroll-follow.mjs";

export const name = "scroll-follow";
export const title = "末尾への追従: followBottom の直後の stop で落ちず、止めた後は scrollTop を書かない";

export default async function (t) {
  const frames = [];
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  let writes = 0, top = 0;
  const log = {
    scrollHeight: 1000,
    clientHeight: 400,
    get scrollTop() { return top; },
    set scrollTop(v) { writes++; top = Math.min(v, this.scrollHeight - this.clientHeight); },
    addEventListener() {},
  };

  const follow = createScrollFollow(log);
  let error = null;
  try {
    follow.followBottom();
    follow.stop();
  } catch (e) {
    error = e;
  }
  t.ok("followBottom の直後の stop で落ちない", error === null, error ? String(error) : "");

  // 止めた後に残っているコマを回しても、位置を書き直さない
  const before = writes;
  while (frames.length) frames.shift()();
  t.ok("止めた後は scrollTop を書かない", writes === before, `${writes - before} 回書いた`);

  // 止めた後にもう一度呼べば、また追従を始める
  follow.followBottom();
  t.ok("止めた後も followBottom をやり直せる", writes > before);
  follow.stop();
}