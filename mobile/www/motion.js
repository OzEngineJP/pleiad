// スマホの殻の切り替えの口（Issue #184）。web/motion.mjs の出す・隠す・入れ替えと同じ考え方を、殻の中に小さく持つ。
// 殻に入るのは mobile/www だけで、app.js は ES module ではなく素の script なので、web/motion.mjs はそのまま読めない。
// - 長さと曲線は tokens.css の --dur・--dur-fast・--ease-out（読めなければ web/motion.mjs と同じ既定）
// - 動きを減らす設定と、animate の無い環境（試験の DOM の身代わり）では、動かさずにその場で切り替える
// - 同じ部品を付け外ししない。出す・隠すは hidden と opacity / transform だけを替え、途中で逆向きにしたら今の見た目から返す
// - 隠す動きの間は hidden がまだ外れているので、今どちらを頼んだかは isShown() で読む（hidden を直に読まない）。
//   出し隠しは全部この口を通す（hidden を直に替えると、次に隠す頼みが効かなくなる）
(function () {
  const DEFAULTS = { dur: 240, fast: 120, ease: 'cubic-bezier(.2,.7,.2,1)' };

  function reducedMotion() {
    try { return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches === true; }
    catch { return false; }
  }
  function rootToken(name) {
    try { return String(getComputedStyle(document.documentElement).getPropertyValue(name) ?? '').trim(); } catch { return ''; }
  }
  function timing(kind) {
    const text = rootToken(kind === 'fast' ? '--dur-fast' : '--dur');
    const seconds = text.endsWith('ms') ? parseFloat(text) / 1000 : parseFloat(text);
    const duration = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULTS[kind === 'fast' ? 'fast' : 'dur'];
    return { duration, easing: rootToken('--ease-out') || DEFAULTS.ease, fill: 'none' };
  }

  const playing = new WeakMap(); // 部品 → 今動いている Animation
  const asked = new WeakMap(); // 部品 → 最後に頼んだ「出す・隠す」
  const exchanges = new WeakMap(); // 部品 → 最後に始めた入れ替え（古い入れ替えが後から出さないための印）

  const canAnimate = el => !reducedMotion() && typeof el?.animate === 'function' && el.isConnected !== false;
  function interrupt(el) {
    const running = playing.get(el);
    if (!running) return null;
    let opacity = null;
    try { const value = parseFloat(getComputedStyle(el).opacity); opacity = Number.isFinite(value) ? value : null; } catch {}
    playing.delete(el);
    try { running.cancel(); } catch {}
    return opacity;
  }
  function play(el, frames, kind, done) {
    let animation;
    try { animation = el.animate(frames, timing(kind)); } catch { animation = null; }
    if (!animation) { done?.(); return Promise.resolve(false); }
    playing.set(el, animation);
    return Promise.resolve(animation.finished).then(
      () => { if (playing.get(el) === animation) { playing.delete(el); done?.(); } return true; },
      () => false);
  }

  function doShow(el, kind) {
    const from = interrupt(el);
    el.hidden = false;
    if (!canAnimate(el)) return Promise.resolve(false);
    return play(el, [{ opacity: from ?? 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], kind);
  }
  function doHide(el, kind) {
    if (el.hidden && !playing.has(el)) return Promise.resolve(false);
    const from = interrupt(el);
    if (!canAnimate(el)) { el.hidden = true; return Promise.resolve(false); }
    return play(el, [{ opacity: from ?? 1, transform: 'none' }, { opacity: 0, transform: 'translateY(4px)' }], kind, () => { el.hidden = true; });
  }

  /** 今、出ている（頼まれている）か。隠す動きの途中は、hidden がまだ外れていても false */
  function isShown(el) {
    if (!el) return false;
    return asked.has(el) ? asked.get(el) : !el.hidden;
  }
  /** 出す・隠すを真偽で頼む。状態が変わるときだけ動かす（描き直しのたびに呼んでよい） */
  function setShown(el, on, { kind = 'dur' } = {}) {
    if (!el) return Promise.resolve(false);
    const want = Boolean(on);
    const was = isShown(el);
    asked.set(el, want);
    exchanges.delete(el);
    if (was === want) return Promise.resolve(false);
    return want ? doShow(el, kind) : doHide(el, kind);
  }
  /** 入れ替える。出ているものを先に薄くして隠し、終わってから入れるものを出す（同じ場所で重ならない） */
  function exchange(outgoing, incoming, { kind = 'fast' } = {}) {
    const outs = [outgoing].flat().filter(el => el && isShown(el));
    const ins = [incoming].flat().filter(Boolean);
    const fresh = ins.filter(el => !isShown(el));
    const mine = {};
    for (const el of [...outs, ...ins]) exchanges.set(el, mine);
    for (const el of outs) asked.set(el, false);
    for (const el of ins) asked.set(el, true);
    const waits = outs.map(el => doHide(el, kind));
    const enter = () => Promise.all(fresh.filter(el => exchanges.get(el) === mine).map(el => doShow(el, kind))).then(() => true);
    // 動かさずに隠れた（動きを減らす設定・animate が無い・付く前）ときは、待たずにその場で入れ替える
    return outs.some(el => playing.has(el)) ? Promise.all(waits).then(enter) : enter();
  }

  window.shellMotion = Object.freeze({ isShown, setShown, exchange });
})();
