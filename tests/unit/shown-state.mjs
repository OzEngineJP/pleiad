// 画面が何度も描き直すところの出し隠し（web/ui/shown-state.mjs の setShownOnChange）。Issue #184 段 3。
// 同じ状態を続けて頼んでも動きを流し直さない・隠している途中で聞き直しても重ねない・最初の 1 回は動かさずに替わる
import assert from 'node:assert/strict';
import { setReducedMotion } from '../../web/motion.mjs';
import { setShownOnChange } from '../../web/ui/shown-state.mjs';

export const name = 'shown-state';
export const title = '出し隠しの変わり目だけ: 同じ状態の頼み直しは動かさない・動いている途中の聞き直しで重ねない・動きを減らす設定ではその場で替わる';

// animate を持つ身代わり。finish() で今の動きを終える
function stage(extra = {}) {
  const calls = [];
  const el = {
    hidden: false, ...extra,
    animate(frames, options) {
      let resolve;
      const finished = new Promise(a => { resolve = a; });
      const animation = { frames, options, finished, finish() { resolve(); }, cancel() {} };
      calls.push(animation);
      return animation;
    },
  };
  return { el, calls };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

export default async function (t) {
  const saved = { gcs: globalThis.getComputedStyle };
  try {
    setReducedMotion(false);

    // ---- 見えている部品に「出す」を何度頼んでも動かない ----
    {
      const { el, calls } = stage();
      for (let k = 0; k < 3; k++) await setShownOnChange(el, true);
      assert.equal(calls.length, 0, '変わらないので動きは流れない');
      assert.equal(el.hidden, false);
      t.ok('見えているものへ「出す」を繰り返しても、動きを流し直さない', true);
    }

    // ---- 隠す → 動いている途中の「隠す」は重ねない → 終わると hidden ----
    {
      const { el, calls } = stage();
      const first = setShownOnChange(el, false);
      assert.equal(calls.length, 1);
      assert.equal(el.hidden, false, '動いている間は hidden にしない');
      const again = setShownOnChange(el, false);
      assert.equal(calls.length, 1, '動いている途中の聞き直しで、もう 1 本流さない');
      assert.equal(await again, false);
      calls[0].finish(); await first; await settle();
      assert.equal(el.hidden, true, '終わったら hidden');
      assert.equal(await setShownOnChange(el, false), false, '隠れたあとの聞き直しも何もしない');
      assert.equal(calls.length, 1);
      t.ok('隠している途中・隠れたあとの聞き直しは重ねない。終わって hidden', true);
    }

    // ---- 隠している途中で「出す」へ戻すと、出す動きが 1 本流れる ----
    {
      const { el, calls } = stage();
      void setShownOnChange(el, false);
      void setShownOnChange(el, true);
      assert.equal(calls.length, 2, '隠す 1 本・出す 1 本');
      assert.equal(el.hidden, false);
      t.ok('隠している途中で出し直すと、出す動きが流れて見えたままになる', true);
    }

    // ---- 隠れているものを出す ----
    {
      const { el, calls } = stage({ hidden: true });
      const done = setShownOnChange(el, true);
      calls[0].finish(); await done;
      assert.equal(el.hidden, false);
      assert.equal(calls.length, 1);
      t.ok('隠れているものを出すと、hidden が外れて動きが 1 本流れる', true);
    }

    // ---- 動きを減らす設定・animate の無い部品: その場で替わる ----
    {
      setReducedMotion(true);
      const reduced = stage();
      await setShownOnChange(reduced.el, false);
      assert.equal(reduced.el.hidden, true); assert.equal(reduced.calls.length, 0);
      await setShownOnChange(reduced.el, true);
      assert.equal(reduced.el.hidden, false); assert.equal(reduced.calls.length, 0);
      setReducedMotion(false);
      const plain = { hidden: false };
      await setShownOnChange(plain, false);
      assert.equal(plain.hidden, true);
      assert.equal(await setShownOnChange(null, true), false, '部品が無ければ何もしない');
      t.ok('動きを減らす設定と animate の無い部品では、動かさずその場で替わる', true);
    }
  } finally {
    setReducedMotion(null);
    if (saved.gcs) globalThis.getComputedStyle = saved.gcs; else delete globalThis.getComputedStyle;
  }
}
