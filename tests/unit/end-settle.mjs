// 末尾へ送る部品（web/end-settle.mjs）の、高さの変化への追従（ResizeObserver）。
//   末尾に居たときに高さが伸びれば（画像・添付の読み込み）末尾に合わせ直し、上へ読み返しているときは動かさない。
//   合わせ直しの繰り返し（scrollToEnd）が終わったあとでも付いていく。
import { createEndSettle } from "../../web/end-settle.mjs";

export const name = "end-settle";
export const title = "末尾へ送る部品: 末尾に居る間は高さの変化に付いていき、読み返している所は動かさない";

export default async function (t) {
  const resizeObservers = [];
  const RealResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.targets = new Set(); resizeObservers.push(this); }
    observe(target) { this.targets.add(target); }
    disconnect() { this.targets.clear(); }
  };
  try {
    let top = 0, writes = 0;
    const child = {};
    const log = {
      scrollHeight: 1000,
      clientHeight: 400,
      children: [child],
      get scrollTop() { return top; },
      set scrollTop(v) { writes++; top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
      addEventListener() {},
    };
    createEndSettle({ log, atBottom: () => true });
    t.ok("log の直接の子を見張る", resizeObservers.length === 1 && resizeObservers[0].targets.has(child));
    const fire = () => resizeObservers[0].cb([]);
    // 末尾に居る（scrollHeight - clientHeight = 600）ときに高さが 143px 伸びる: 末尾に合わせ直す
    top = 600;
    log.scrollHeight = 1143;
    writes = 0;
    fire();
    t.ok("末尾に居たまま高さが伸びれば末尾に合わせ直す", top === 743, `top ${top}`);
    t.ok("合わせ直しは 1 回の書き込みで済む（scrollToEnd の繰り返しが動いていなくても付いていく）", writes === 1, `${writes} 回書いた`);
    // 上へ読み返しているときに高さが伸びても動かさない
    top = 300;
    log.scrollHeight = 1300;
    fire();
    t.ok("読み返しているときは動かさない", top === 300, `top ${top}`);
    // 末尾へ戻れば、また付いていく
    top = 900;
    log.scrollHeight = 1450;
    fire();
    t.ok("末尾へ戻ればまた付いていく", top === 1050, `top ${top}`);
    // 末尾に居ても高さが変わっていなければ（横幅だけの変化）書かない
    writes = 0;
    fire();
    t.ok("高さが変わっていなければ書かない", writes === 0, `${writes} 回書いた`);
    // 末尾と見なす距離は呼び出し側が決める（bottomPx）
    let top2 = 0;
    const log2 = {
      scrollHeight: 1000,
      clientHeight: 400,
      children: [{}],
      get scrollTop() { return top2; },
      set scrollTop(v) { top2 = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); },
      addEventListener() {},
    };
    createEndSettle({ log: log2, atBottom: () => true, bottomPx: 100 });
    top2 = 560; // 末尾まで 40px
    log2.scrollHeight = 1100;
    resizeObservers[1].cb([]);
    t.ok("末尾と見なす距離（bottomPx）の内なら付いていく", top2 === 700, `top ${top2}`);
  } finally {
    globalThis.ResizeObserver = RealResizeObserver;
  }
}
