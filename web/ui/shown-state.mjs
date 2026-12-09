import { setShown } from '../motion.mjs';

// 部品 → 最後に頼んだ「出す・隠す」。隠す動きの間は hidden がまだ外れているので、hidden だけでは今の頼みが分からない
const asked = new WeakMap();

/**
 * 描き直しのたびに呼ばれる所（`el.hidden = !on` を毎回書いていた所）向けの口。
 * 出す・隠すが変わるときだけ web/motion.mjs の setShown を呼ぶので、同じ状態のまま呼び続けても動きを繰り返さない。
 * 初めて呼ぶときの「今の状態」は hidden から読む（最初から隠してある部品を、また隠す動きにしない）。
 * ほかの所が hidden を直に替えていたら、それに合わせて頼み直す。
 */
export function setShownOnChange(el, on, options) {
  if (!el) return Promise.resolve(false);
  const was = asked.has(el) ? asked.get(el) && !el.hidden : !el.hidden;
  asked.set(el, Boolean(on));
  if (was === Boolean(on)) return Promise.resolve(false);
  return setShown(el, Boolean(on), options);
}
