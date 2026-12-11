// くり返す図の動かし方。トップ（main.js の任せる・外から・bot とルーティン）と /plus/（plus.js の任せる）が使う。
// 3 割見えたら動かし、最後の形で HOLD 止めてから中身を薄くし（is-rewind）、見えない間に最初の形へ戻して（is-snap の間だけ動きを切る）、
// 濃くしてもう一度。画面の外に出たら（/plus/ のカルーセルで横に送って見えなくなったときも）止めて最初の形に戻し、戻ったら最初から。
// 回ごとに番号を持ち、古い回の待ちの続きは捨てる（外に出た後に続きが走って形が崩れない）。動きを減らす設定では最後の形のまま止める。
// 薄くする中身と動きを切る範囲は、図ごとに styles.css の is-rewind・is-snap に書く
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const HOLD = 3500;
export const FADE = 560; // 薄くする・濃くする長さ。styles.css の is-rewind（--dur-slow）と同じ
const STALE = Symbol('stale');

// first: 最初の形に置く。last: 最後の形に置く（動きを減らす設定）。play(step, live): 1 回分を動かす。待つのは step(ms)（古い回ならそこで抜ける）
export function loop(el, { first, last, play }) {
  if (reduce) { last(); return; }
  let run = 0;
  let on = false;
  // 動きを切って最初の形に置く。faded なら薄いまま（濃くするのは呼んだ側）
  const reset = (faded) => {
    el.classList.add('is-snap');
    if (!faded) el.classList.remove('is-rewind');
    first();
    void el.offsetWidth; // 動きを切ったまま、最初の形を描かせる
    el.classList.remove('is-snap');
  };
  const go = async (n) => {
    const live = () => n === run;
    const step = async (ms) => { await wait(ms); if (!live()) throw STALE; };
    try {
      for (;;) {
        await play(step, live);
        await step(HOLD);
        el.classList.add('is-rewind');
        await step(FADE);
        reset(true);
        el.classList.remove('is-rewind');
        await step(FADE);
      }
    } catch (err) {
      if (err !== STALE) throw err;
    }
  };
  reset(false);
  new IntersectionObserver(([e]) => {
    if (e.intersectionRatio >= 0.3 && !on) {
      on = true;
      go(++run);
    } else if (!e.isIntersecting && on) {
      on = false;
      run++;
      reset(false);
    }
  }, { threshold: [0, 0.3] }).observe(el);
}

// 任せる: 使用量が満ちてから決まる。出現が落ち着いてから棒を伸ばし（1.2s）、伸び切ったら飛ばす・使うを決める。
// トップの .dg と /plus/ の .v-deleg が、同じ is-fill → is-decided で動く
export const loopDelegate = (el) => loop(el, {
  first: () => el.classList.remove('is-fill', 'is-decided'),
  last: () => el.classList.add('is-fill', 'is-decided'),
  play: async (step) => {
    await step(500);
    el.classList.add('is-fill');
    await step(1400);
    el.classList.add('is-decided');
    await step(FADE); // 決まった形が出そろうまで
  },
});
