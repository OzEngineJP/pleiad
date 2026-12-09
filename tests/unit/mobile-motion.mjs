// スマホの殻の切り替えの口（mobile/www/motion.js）: 隠す動きの間は hidden が外れていても isShown は false・
// 変わるときだけ動かす・入れ替えは隠れてから出す・動きを減らす設定では動かさない・隠している途中で出し直せる（Issue #184）
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const name = 'mobile-motion';
export const title = 'スマホの殻の切り替えの口: 出し隠し・入れ替え・動きを減らす設定';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'mobile/www/motion.js'), 'utf8');

function load({ reduced = false } = {}) {
  const window = {};
  vm.runInNewContext(SOURCE, {
    window, WeakMap, Promise, Number, String,
    matchMedia: () => ({ matches: reduced }),
    document: { documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: () => '', opacity: '1' }),
  });
  return window.shellMotion;
}

/** animate を持つ部品の身代わり。finish() で動きを終える */
function part({ hidden = false, animate = true } = {}) {
  const runs = [];
  const el = {
    hidden, isConnected: true, runs,
    ...(animate ? {
      animate(frames, options) {
        const run = { frames, options, cancelled: false };
        run.finished = new Promise((resolve, reject) => { run.finish = () => resolve(); run.cancel = () => { run.cancelled = true; reject(new Error('cancelled')); }; });
        run.finished.catch(() => {});
        runs.push(run);
        return { finished: run.finished, cancel: run.cancel };
      },
    } : {}),
  };
  return el;
}
const tick = () => new Promise(resolve => setImmediate(resolve));

export default async function (t) {
  const m = load();

  // 1. 隠す: 動いている間は hidden が外れたまま・頼んだ状態は isShown で読める・終わってから hidden
  let el = part();
  m.setShown(el, false);
  t.ok('隠すと頼んだ直後は isShown が false、hidden は動きが終わるまで外れたまま', m.isShown(el) === false && el.hidden === false && el.runs.length === 1);
  el.runs[0].finish();
  await tick();
  t.ok('動きが終わると hidden になる', el.hidden === true);

  // 2. 同じ状態を頼み続けても動きを繰り返さない
  m.setShown(el, false);
  t.ok('すでに隠れているものを隠しても動かさない', el.runs.length === 1);
  el = part({ hidden: true });
  m.setShown(el, false);
  t.ok('最初から隠してあるものを隠しても動かさない', el.runs.length === 0 && el.hidden === true);

  // 3. 出す: すぐ hidden が外れ、薄い所から現れる
  m.setShown(el, true);
  t.ok('出すと hidden が外れて現れる動きが 1 本', el.hidden === false && el.runs.length === 1 && m.isShown(el) === true);
  el.runs[0].finish();
  await tick();
  m.setShown(el, true);
  t.ok('出ているものを出しても動かさない', el.runs.length === 1);

  // 4. 隠している途中で出し直すと、隠す動きを外して出る（hidden は付かない）
  el = part();
  m.setShown(el, false);
  m.setShown(el, true);
  el.runs[0].finish?.();
  await tick();
  t.ok('隠している途中で出し直すと hidden は付かず、isShown は true', el.hidden === false && m.isShown(el) === true);

  // 5. 入れ替え: 出ている方を先に隠し、終わってから入れる方を出す
  const out = part(), incoming = part({ hidden: true });
  const done = m.exchange([out], incoming);
  t.ok('入れ替えの始めは入れる方を出さない', incoming.hidden === true && incoming.runs.length === 0);
  t.ok('頼んだ状態は入れる方が出・出ていた方が消', m.isShown(incoming) === true && m.isShown(out) === false);
  out.runs[0].finish();
  await tick();
  t.ok('隠れ終わってから入れる方が出る', out.hidden === true && incoming.hidden === false && incoming.runs.length === 1);
  incoming.runs[0].finish();
  await done;
  const again = part({ hidden: true });
  const second = m.exchange([out], [again, incoming]);
  await tick();
  t.ok('すでに出ている方は入れ替えでまた出さない', incoming.runs.length === 1 && again.runs.length === 1);
  again.runs[0].finish();
  await second;

  // 6. 動かせないとき（animate が無い・動きを減らす設定）はその場で切り替える
  el = part({ animate: false });
  m.setShown(el, false);
  t.ok('animate が無ければその場で隠れる', el.hidden === true && m.isShown(el) === false);
  const calm = load({ reduced: true });
  el = part();
  calm.setShown(el, false);
  t.ok('動きを減らす設定では動かさずに隠れる', el.hidden === true && el.runs.length === 0);
  calm.setShown(el, true);
  t.ok('動きを減らす設定では動かさずに出る', el.hidden === false && el.runs.length === 0);
  const a = part(), b = part({ hidden: true });
  await calm.exchange([a], b);
  t.ok('動きを減らす設定の入れ替えは待たずにその場で替わる', a.hidden === true && b.hidden === false && a.runs.length + b.runs.length === 0);
}
