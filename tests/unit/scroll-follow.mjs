// 会話の末尾への追従（web/scroll-follow.mjs）。
// followBottom() の直後でも stop() が落ちず、止めた後に scrollTop を書かないことを確かめる
// （Chats の dispose() は追従が動いている間に呼ばれうる。web/conversation-view.mjs）。
// あわせて、末尾に居る間は高さの変化に付いていく見張り（ResizeObserver）を確かめる:
//   末尾に居たときに高さが伸びれば末尾に合わせ直し、上へ読み返しているときは動かさない。
import { createScrollFollow } from "../../web/scroll-follow.mjs";

export const name = "scroll-follow";
export const title = "末尾への追従: followBottom の直後の stop で落ちず、止めた後は scrollTop を書かない。末尾に居る間は高さの変化に付いていく";

export default async function (t) {
  const frames = [];
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  let writes = 0, top = 0;
  const log = {
    scrollHeight: 1000,
    clientHeight: 400,
    get scrollTop() { return top; },
    set scrollTop(v) { writes++; top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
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

  // ---------------------------------------------------------------- 高さの変化への追従（ResizeObserver）
  // 偽の ResizeObserver を仕掛けてから作り直す（見張りは作ったときに張られる）
  const resizeObservers = [];
  const RealResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.targets = new Set(); resizeObservers.push(this); }
    observe(target) { this.targets.add(target); }
    disconnect() { this.targets.clear(); }
  };
  try {
    const child = {};
    const log2 = {
      scrollHeight: 1000,
      clientHeight: 400,
      children: [child],
      get scrollTop() { return top; },
      set scrollTop(v) { writes++; top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
      addEventListener() {},
    };
    createScrollFollow(log2);
    t.ok("log の直接の子を見張る", resizeObservers.length === 1 && resizeObservers[0].targets.has(child));
    const fire = () => resizeObservers[0].cb([]);
    // 末尾に居る（scrollHeight - clientHeight = 600）ときに高さが 143px 伸びる: 末尾に合わせ直す
    top = 600;
    log2.scrollHeight = 1143;
    writes = 0;
    fire();
    t.ok("末尾に居たまま高さが伸びれば末尾に合わせ直す", top === 743, `top ${top}`);
    // 追従の繰り返し（scrollToEnd / followBottom）を動かしていなくても付いていく
    t.ok("合わせ直しは 1 回の書き込みで済む", writes === 1, `${writes} 回書いた`);
    // 上へ読み返しているときに高さが伸びても動かさない
    top = 300;
    log2.scrollHeight = 1300;
    fire();
    t.ok("読み返しているときは動かさない", top === 300, `top ${top}`);
    // 末尾へ戻れば、また付いていく
    top = 900;
    log2.scrollHeight = 1450;
    fire();
    t.ok("末尾へ戻ればまた付いていく", top === 1050, `top ${top}`);
    // 末尾に居ても高さが変わっていなければ（横幅だけの変化）書かない
    writes = 0;
    fire();
    t.ok("高さが変わっていなければ書かない", writes === 0, `${writes} 回書いた`);
    // scrollTop は小数、scrollHeight・clientHeight は整数なので、末尾でも変化前の高さとの差が -0.5 などになりうる
    top = 1050.5;
    log2.scrollHeight = 1500;
    fire();
    t.ok("末尾の小数の scrollTop でも高さに付いていく", top === 1100, `top ${top}`);
    // 読み返している行を保つために scrollTop が前の高さの末尾を越えているときは、末尾へ引き戻さない
    top = 1300;
    log2.scrollHeight = 2000;
    fire();
    t.ok("位置合わせで進んだ scrollTop を末尾へ引き戻さない", top === 1300, `top ${top}`);
    // 会話欄の表示の高さ（clientHeight）が高さの変化と同時に広がっても、末尾に居たものとして付いていく。
    // 前の末尾は「前の高さ - 前の clientHeight」。今の clientHeight（456）で引くと -56px となり、位置合わせで進んだ読み返しと見分けがつかない
    top = 1600;
    fire();
    log2.clientHeight = 456;
    log2.scrollHeight = 2400;
    fire();
    t.ok("表示の高さが広がると同時に高さが伸びても、末尾に居たものとして付いていく", top === 1944, `top ${top}`);
    log2.clientHeight = 400;
    log2.scrollHeight = 2400;
    fire();
    // 子の大きさは変わらず clientHeight だけが伸び（ブラウザーが scrollTop を詰める）、observer は鳴らない。その後で中身が伸びても、末尾に居たなら付いていく
    // （前に見た clientHeight は古いまま。clientHeight の増えた分が bottomPx 以上でも、今の clientHeight で測れば末尾に居る）
    log2.clientHeight = 400;
    log2.scrollHeight = 2300;
    top = 1900;
    fire();
    log2.clientHeight = 500;
    top = 1800;
    log2.scrollHeight = 2600;
    fire();
    t.ok("clientHeight だけが伸びて scrollTop が詰められた後に中身が伸びても、末尾に付いていく", top === 2100, `top ${top}`);
    log2.clientHeight = 400;
    // 末尾と見なす距離は呼び出し側が決める（bottomPx。スレッドは NEAR_BOTTOM を渡す）
    let top3 = 0;
    const log3 = {
      scrollHeight: 1000,
      clientHeight: 400,
      children: [{}],
      get scrollTop() { return top3; },
      set scrollTop(v) { top3 = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
      addEventListener() {},
    };
    createScrollFollow(log3, { bottomPx: 100 });
    top3 = 560; // 末尾まで 40px
    log3.scrollHeight = 1100;
    resizeObservers[1].cb([]);
    t.ok("末尾と見なす距離（bottomPx）の内なら付いていく", top3 === 700, `top ${top3}`);
  } finally {
    globalThis.ResizeObserver = RealResizeObserver;
  }
}