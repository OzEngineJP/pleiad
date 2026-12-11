// 動きの共通の口（docs/design-system.md §8「動きの語彙」。Issue #184 の段 0 の最初の形）。
// - ばね: 弾み b と応答の長さ d（秒）で決める（ω₀ = 2π/d、ζ = 1 − b）。式で解くので、途中で目標を替えても
//   今の位置と速さから続く（逆向きにしても跳ばない）
// - 値は web/tokens.css の --spring-<name>-response / --spring-<name>-bounce から読む（smooth・snappy）
// - 動きを減らす設定の判定はここの reducedMotion() 1 か所。減らすときと、rAF の無い環境（試験の DOM の身代わり）では、
//   その場で終わりの値へ替える
// 時計は 1 本の rAF。撮影と試験のために、止めて決まった時間だけ進められる（motionClock）

/** 既定の値（tokens.css が読めないときに使う。tokens.css と同じ値） */
export const SPRING_DEFAULTS = Object.freeze({
  smooth: Object.freeze({ response: 0.45, bounce: 0 }),
  snappy: Object.freeze({ response: 0.3, bounce: 0.15 }),
});

let reduceOverride = null;
/** 動きを減らす設定か。試験と撮影では setReducedMotion(true / false) で上書きできる（null で OS の設定へ戻す） */
export function reducedMotion() {
  if (reduceOverride != null) return reduceOverride;
  try { return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches === true; }
  catch { return false; }
}
export function setReducedMotion(value) {
  reduceOverride = value == null ? null : Boolean(value);
  if (reduceOverride) finishAll();
}

const parseSeconds = (text) => {
  const value = String(text ?? '').trim();
  if (!value) return NaN;
  const number = parseFloat(value);
  return value.endsWith('ms') ? number / 1000 : number;
};
/** 画面の根の計算済みスタイル（トークンを読む唯一の入口。DOM が無い試験では null） */
function rootStyle() {
  try {
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    return root && typeof getComputedStyle === 'function' ? getComputedStyle(root) : null;
  } catch { return null; }
}
/** ばねの値（{ response 秒, bounce }）。tokens.css の変数を読み、無ければ既定の値 */
export function springPreset(name = 'smooth') {
  const fallback = SPRING_DEFAULTS[name] ?? SPRING_DEFAULTS.smooth;
  if (typeof name === 'object' && name) return { response: name.response ?? fallback.response, bounce: name.bounce ?? fallback.bounce };
  const style = rootStyle();
  const read = (key) => (typeof style?.getPropertyValue === 'function' ? style.getPropertyValue(`--spring-${name}-${key}`) : '');
  const response = parseSeconds(read('response')), bounce = parseFloat(String(read('bounce') ?? '').trim());
  return {
    response: Number.isFinite(response) && response > 0 ? response : fallback.response,
    bounce: Number.isFinite(bounce) ? Math.min(0.9, Math.max(0, bounce)) : fallback.bounce,
  };
}

/** 目標からのずれ x0・速さ v0 で始めたばねの、t 秒後のずれと速さ [x, v]（臨界減衰と不足減衰） */
export function solveSpring({ response, bounce }, x0, v0, t) {
  const w = (2 * Math.PI) / response, z = 1 - bounce;
  if (z >= 1) {
    const B = v0 + w * x0, e = Math.exp(-w * t);
    return [(x0 + B * t) * e, (B - w * (x0 + B * t)) * e];
  }
  const wd = w * Math.sqrt(1 - z * z), B = (v0 + z * w * x0) / wd, e = Math.exp(-z * w * t), c = Math.cos(wd * t), s = Math.sin(wd * t);
  const x = e * (x0 * c + B * s);
  return [x, -z * w * x + e * (-x0 * wd * s + B * wd * c)];
}

// ---- 時計（rAF 1 本。動いているばねがあるときだけ回す） ----
const live = new Set();
const clock = { manual: false, raf: 0, last: null };
const hasRaf = () => typeof requestAnimationFrame === 'function';

/** 1 本の onUpdate・onEnd が投げても、ほかのばねと時計は止めない（その 1 本は外して終わらせ、例外は出す） */
function guard(spring, run) {
  try { run(); }
  catch (error) { console.error('ばねの更新で例外が出たので、そのばねを止めました', error); spring._fail(); }
}
function stepAll(ms) {
  const dt = ms / 1000;
  for (const spring of [...live]) guard(spring, () => spring._step(dt));
}
function tick(now) {
  clock.raf = 0;
  const dt = clock.last == null ? 0 : Math.min(64, Math.max(0, now - clock.last));
  clock.last = now;
  stepAll(dt);
  if (live.size && !clock.manual) clock.raf = requestAnimationFrame(tick);
}
function kick() {
  if (clock.manual || clock.raf || !hasRaf()) return;
  clock.last = null;
  clock.raf = requestAnimationFrame(tick);
}
function finishAll() { for (const spring of [...live]) guard(spring, () => spring.finish()); }

/** 撮影と試験用: 時計を止める・決まった時間だけ進める（8ms 刻み）・戻す・動いているものを全部終える */
export const motionClock = Object.freeze({
  freeze() { clock.manual = true; if (clock.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(clock.raf); clock.raf = 0; },
  advance(ms) { let left = ms; while (left > 0) { const d = Math.min(8, left); stepAll(d); left -= d; } },
  thaw() { clock.manual = false; if (live.size) kick(); },
  finishAll,
  get moving() { return live.size; },
});

// ---- 切り替え（出す・隠す・ダイアログの開閉・中身の入れ替え。Issue #184 段 2） ----
// 切り替えの動きはここを通す。口の外で hidden・dialog.showModal() / close()・style.display を直接替えない（tests/lint-motion.mjs が数える）。
// - 長さと曲線は tokens.css の --dur・--dur-fast・--ease-out を読む（読めなければ同じ値の既定）
// - 動きを減らす設定と、animate の無い環境（試験の DOM の身代わり）では、動かさずにその場で切り替える
// - 同じ部品を付け外ししない。出す・隠すは hidden と opacity / transform だけを替え、途中で逆向きにしたら今の見た目から返す
// - 返す Promise は切り替えが終わった（または別の切り替えに替わった）ら解ける。待たなくてよい
export const SWITCH_DEFAULTS = Object.freeze({ dur: 240, fast: 120, ease: 'cubic-bezier(.2,.7,.2,1)' });

function rootToken(name) {
  try { return String(rootStyle()?.getPropertyValue?.(name) ?? '').trim(); } catch { return ''; }
}
/** 切り替えの長さ（ミリ秒）と曲線。'dur'（開閉・出現）か 'fast'（ホバー級）。 */
export function switchTiming(kind = 'dur') {
  const seconds = parseSeconds(rootToken(kind === 'fast' ? '--dur-fast' : '--dur'));
  const duration = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : SWITCH_DEFAULTS[kind === 'fast' ? 'fast' : 'dur'];
  return { duration, easing: rootToken('--ease-out') || SWITCH_DEFAULTS.ease };
}

const playing = new WeakMap(); // 部品 → 今動いている切り替えの Animation の集まり（本体と ::backdrop）
const held = new WeakMap(); // 部品 → 終わりの見た目を保っている Animation の集まり（閉じ切るか逆向きにするまで残す）
// まだ文書に付いていない部品（作った直後）は動かさない（見えていないので、その場で状態を決めるだけ）
const canAnimate = (el) => !reducedMotion() && typeof el?.animate === 'function' && el.isConnected !== false;
const currentOpacity = (el) => {
  try { const value = parseFloat(getComputedStyle(el).opacity); return Number.isFinite(value) ? value : null; } catch { return null; }
};
function cancelAll(el, animations) {
  for (const animation of animations ?? []) {
    try { animation.cancel(); } catch { /* 外せなくても次の動きで置き換わる */ }
  }
}
function releaseHeld(el) {
  cancelAll(el, held.get(el));
  held.delete(el);
}
/** el の動いている切り替えを外す。外す直前の opacity を返す（途中から逆向きにするため）。 */
function interrupt(el) {
  const running = playing.get(el);
  const keeping = held.get(el);
  if (!running?.size && !keeping?.size) return null;
  const opacity = currentOpacity(el);
  playing.delete(el);
  held.delete(el);
  cancelAll(el, running);
  cancelAll(el, keeping);
  return opacity;
}
/** frames を 1 本流す。終わったら done() を呼ぶ（別の切り替えに替わったときは呼ばない）。Promise は終わり・替わりで解ける。 */
function play(el, frames, timing, done, options = {}) {
  let animation;
  try { animation = el.animate(frames, { ...timing, fill: 'none', ...options }); } catch { animation = null; }
  if (!animation) { done?.(); return Promise.resolve(false); }
  let set = playing.get(el);
  if (!set) playing.set(el, set = new Set());
  set.add(animation);
  if (options.fill === 'forwards') {
    let keeping = held.get(el);
    if (!keeping) held.set(el, keeping = new Set());
    keeping.add(animation);
  }
  return Promise.resolve(animation.finished).then(
    () => {
      const current = playing.get(el);
      if (!current?.has(animation)) return true;
      current.delete(animation);
      if (!current.size) playing.delete(el);
      done?.();
      return true;
    },
    () => false);
}
const rise = (from) => [{ opacity: from, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }];
const fall = (from) => [{ opacity: from, transform: 'none' }, { opacity: 0, transform: 'translateY(4px)' }];

/** 出す。hidden を外して、薄いところから現れる。 */
export function show(el, { kind = 'dur' } = {}) {
  if (!el) return Promise.resolve(false);
  const from = interrupt(el);
  el.hidden = false;
  if (!canAnimate(el)) return Promise.resolve(false);
  return play(el, rise(from ?? 0), switchTiming(kind));
}
/** 隠す。薄くなって、終わってから hidden にする（remove: true なら取り除く）。 */
export function hide(el, { kind = 'dur', remove = false } = {}) {
  if (!el) return Promise.resolve(false);
  const finish = () => { if (remove) el.remove?.(); else el.hidden = true; };
  if (el.hidden && !playing.has(el)) { if (remove) el.remove?.(); return Promise.resolve(false); }
  const from = interrupt(el);
  if (!canAnimate(el)) { finish(); return Promise.resolve(false); }
  return play(el, fall(from ?? 1), switchTiming(kind), finish);
}
/** 出し隠しを真偽で切り替える口（hidden = !on の置き換え）。 */
export function setShown(el, on, options) { return on ? show(el, options) : hide(el, options); }

const exchanges = new WeakMap(); // 部品 → 最後に始めた入れ替え（古い入れ替えが後から出さないための印）
/** 入れ替える。出ているものを先に薄くして隠し、終わってから、入れるものを出す（同じ場所で重ならない）。途中で逆向きにしたら古い方は出さない。 */
export function exchange(outgoing, incoming, { kind = 'fast' } = {}) {
  const outs = [outgoing].flat().filter(Boolean), ins = [incoming].flat().filter(Boolean);
  const mine = {};
  for (const el of [...outs, ...ins]) exchanges.set(el, mine);
  const waits = outs.map(el => hide(el, { kind }));
  const enter = () => (ins.every(el => exchanges.get(el) === mine) ? Promise.all(ins.map(el => show(el, { kind }))).then(() => true) : Promise.resolve(false));
  // 動かさずに隠れた（動きを減らす設定・animate が無い・付く前）ときは、待たずにその場で入れ替える
  return outs.some(el => playing.has(el)) ? Promise.all(waits).then(enter) : enter();
}

/** ダイアログを開く。modal は showModal、そうでなければ show。背景（::backdrop）も一緒に現れる。 */
export function openDialog(dialog, { modal = true } = {}) {
  if (!dialog) return Promise.resolve(false);
  const from = interrupt(dialog);
  if (!dialog.open) { if (modal && typeof dialog.showModal === 'function') dialog.showModal(); else dialog.show?.(); }
  if (!canAnimate(dialog)) return Promise.resolve(false);
  const timing = switchTiming('dur');
  if (modal) play(dialog, [{ opacity: 0 }, { opacity: 1 }], timing, null, { pseudoElement: '::backdrop' });
  return play(dialog, [{ opacity: from ?? 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], timing);
}
/** ダイアログを閉じる。薄くなって、終わってから close(returnValue)。close が遅れる環境では、実際に閉じるまで待つ。 */
export function closeDialog(dialog, returnValue) {
  if (!dialog) return Promise.resolve(false);
  const finish = () => { if (dialog.open) dialog.close(returnValue); };
  if (!dialog.open && !playing.has(dialog)) return Promise.resolve(false);
  const from = interrupt(dialog);
  if (!canAnimate(dialog)) { finish(); return Promise.resolve(false); }
  const timing = switchTiming('dur');
  play(dialog, [{ opacity: 1 }, { opacity: 0 }], timing, null, { pseudoElement: '::backdrop', fill: 'forwards' });
  const closed = play(dialog, [{ opacity: from ?? 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px)' }], timing, finish, { fill: 'forwards' });
  return closed.then(done => {
    if (!done) return false;
    if (!dialog.open || typeof dialog.addEventListener !== 'function') { releaseHeld(dialog); return true; }
    return new Promise(resolve => dialog.addEventListener('close', () => { releaseHeld(dialog); resolve(true); }, { once: true }));
  });
}

/** 中身を入れ替える。同じ部品のまま、薄くなって update() で中身を替え、戻る（付け外ししない）。update が Promise なら待つ。 */
export async function swap(el, update, { kind = 'fast' } = {}) {
  if (!el || !canAnimate(el)) { await update?.(); return false; }
  const timing = switchTiming(kind);
  const from = interrupt(el);
  await play(el, [{ opacity: from ?? 1 }, { opacity: 0 }], timing);
  await update?.();
  await play(el, [{ opacity: 0 }, { opacity: 1 }], timing);
  return true;
}

/**
 * ばね 1 本。onUpdate(value) は値が変わるたびに呼ぶ。epsilon は「止まった」とみなすずれ（値の単位）。
 * to(target, { preset, onEnd }) で目標へ向かう（動いている途中なら今の位置と速さから続ける）。
 * set(value) は動かさずに置く。stop() はその場で止める。finish() は目標へ飛ばして終える。
 * onFail は、onUpdate・onEnd が投げてばねを外したとき（_fail）の後始末。動いている間だけ付けた印などを外す（既定は何もしない）
 */
export function createSpring(value = 0, { preset = 'smooth', onUpdate = null, epsilon = 0.5, onFail = null } = {}) {
  let x = value, v = 0, target = value, x0 = 0, v0 = 0, t = 0, params = springPreset(preset), end = null, moving = false;
  const emit = () => { onUpdate?.(x); };
  const settle = () => {
    x = target; v = 0; moving = false; live.delete(spring);
    emit();
    const done = end; end = null; done?.();
  };
  const spring = {
    get value() { return x; },
    get velocity() { return v; },
    get target() { return target; },
    get moving() { return moving; },
    to(next, { preset: name, onEnd = null } = {}) {
      if (name) params = springPreset(name);
      end = onEnd;
      target = next;
      if (reducedMotion() || !hasRaf()) { settle(); return spring; }
      if (!moving && Math.abs(x - next) < epsilon && Math.abs(v) < epsilon * 8) { settle(); return spring; }
      x0 = x - next; v0 = v; t = 0; moving = true;
      live.add(spring); kick();
      return spring;
    },
    set(next) { live.delete(spring); moving = false; end = null; x = target = next; v = 0; emit(); return spring; },
    stop() { live.delete(spring); moving = false; end = null; target = x; v = 0; return spring; },
    finish() { if (moving || end) settle(); return spring; },
    /** 投げたばね: 目標に置いて外し、まだ呼んでいない onEnd を呼ぶ（後片付けの onEnd を飛ばさない） */
    _fail() {
      live.delete(spring); moving = false; x = target; v = 0;
      const done = end; end = null;
      try { done?.(); } catch (error) { console.error('ばねの終わりの処理で例外が出ました', error); }
      try { onFail?.(); } catch (error) { console.error('ばねの失敗の後始末で例外が出ました', error); }
    },
    _step(dt) {
      if (!moving) { live.delete(spring); return; }
      t += dt;
      const [dx, dv] = solveSpring(params, x0, v0, t);
      x = target + dx; v = dv;
      if (Math.abs(dx) < epsilon && Math.abs(dv) < epsilon * 8) { settle(); return; }
      emit();
    },
  };
  return spring;
}
