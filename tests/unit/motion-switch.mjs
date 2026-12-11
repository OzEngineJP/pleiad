// 動きの口の切り替え（web/motion.mjs の show / hide / openDialog / closeDialog / swap）。Issue #184 段 2。
// DOM の身代わりに animate を持たせて、流れた動き・終わったあとの状態・逆向き・動きを減らす設定・animate の無い環境を確かめる
import assert from 'node:assert/strict';
import { show, hide, setShown, exchange, openDialog, closeDialog, swap, switchTiming, setReducedMotion, SWITCH_DEFAULTS } from '../../web/motion.mjs';

export const name = 'motion-switch';
export const title = '動きの口の切り替え: 出す・隠す・ダイアログ・入れ替えが動く・逆向きで跳ばない・動きを減らす設定と animate の無い環境ではその場で替わる';

// animate を持つ身代わり。flow() で今の動きを終える、cancel() で外す
function stage(extra = {}) {
  const calls = [];
  const el = {
    hidden: false, open: false, removed: false, ...extra,
    animate(frames, options) {
      let resolve, reject;
      const finished = new Promise((a, b) => { resolve = a; reject = b; });
      finished.catch(() => {});
      const animation = { frames, options, cancelled: false, done: false, finished,
        finish() { animation.done = true; resolve(); }, cancel() { animation.cancelled = true; reject(new Error('cancelled')); } };
      calls.push(animation);
      return animation;
    },
    remove() { el.removed = true; },
    showModal() { el.open = true; el.modal = true; },
    show() { el.open = true; },
    listeners: {},
    addEventListener(type, listener) { (el.listeners[type] ??= []).push(listener); },
    close(value) {
      el.open = false; el.returnValue = value;
      for (const listener of el.listeners.close ?? []) listener();
    },
  };
  return { el, calls };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

export default async function (t) {
  const saved = { gcs: globalThis.getComputedStyle };
  try {
    setReducedMotion(false);

    // ---- 出す: hidden を外して、薄いところから現れる ----
    {
      const { el, calls } = stage({ hidden: true });
      const done = show(el);
      assert.equal(el.hidden, false, '出すとすぐ hidden が外れる');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].frames[0].opacity, 0); assert.equal(calls[0].frames[1].opacity, 1);
      assert.equal(calls[0].options.duration, SWITCH_DEFAULTS.dur);
      assert.equal(calls[0].options.easing, SWITCH_DEFAULTS.ease);
      calls[0].finish(); assert.equal(await done, true);
      t.ok('show: hidden を外して opacity 0 → 1 の動きを 1 本流す（長さと曲線は既定の値）', true);
    }

    // ---- 隠す: 薄くなってから hidden。取り除く指定なら remove ----
    {
      const { el, calls } = stage();
      const done = hide(el);
      assert.equal(el.hidden, false, '動いている間は hidden にしない');
      assert.equal(calls[0].frames[1].opacity, 0);
      calls[0].finish(); await done; await settle();
      assert.equal(el.hidden, true, '終わったら hidden');
      const gone = stage();
      const removing = hide(gone.el, { remove: true });
      gone.calls[0].finish(); await removing;
      assert.equal(gone.el.removed, true); assert.equal(gone.el.hidden, false, 'remove のときは hidden を触らない');
      const again = stage({ hidden: true });
      assert.equal(await hide(again.el), false); assert.equal(again.calls.length, 0, 'もう隠れていれば動かさない');
      t.ok('hide: 動いている間は残し、終わってから hidden（remove 指定なら取り除く）。隠れているものは動かさない', true);
    }

    // ---- 途中で逆向き: 隠している途中で出す → 今の見た目から返し、hidden にならない ----
    {
      const { el, calls } = stage();
      globalThis.getComputedStyle = () => ({ opacity: '0.4', getPropertyValue: () => '' });
      const hiding = hide(el);
      const showing = show(el);
      assert.equal(calls[0].cancelled, true, '前の動きは外す');
      assert.equal(calls[1].frames[0].opacity, 0.4, '今の透明度から出し直す（跳ばない）');
      calls[1].finish(); await showing; await hiding; await settle();
      assert.equal(el.hidden, false, '出し直したので hidden にならない');
      // 出している途中で隠す
      const out = hide(el);
      assert.equal(calls[2].frames[0].opacity, 1, '動いていなければ 1 から');
      const back = show(el);
      assert.equal(calls[3].frames[0].opacity, 0.4);
      calls[3].finish(); await back; await out;
      assert.equal(el.hidden, false);
      globalThis.getComputedStyle = saved.gcs;
      if (saved.gcs === undefined) delete globalThis.getComputedStyle;
      t.ok('途中で逆向き: 前の動きを外し、今の透明度から返す・古い動きの終わりで hidden にならない', true);
    }

    // ---- setShown ----
    {
      const { el, calls } = stage({ hidden: true });
      const a = setShown(el, true); calls[0].finish(); await a;
      assert.equal(el.hidden, false);
      const b = setShown(el, false); calls[1].finish(); await b; await settle();
      assert.equal(el.hidden, true);
      t.ok('setShown(el, 真偽) で出し隠しを切り替える', true);
    }

    // ---- ダイアログ: 開く（背景も）・閉じる（終わってから close） ----
    {
      const { el, calls } = stage();
      const opened = openDialog(el);
      assert.equal(el.open, true); assert.equal(el.modal, true, '既定は showModal');
      assert.deepEqual(calls.map(c => c.options.pseudoElement ?? null), ['::backdrop', null], '背景と本体の 2 本');
      calls.forEach(c => c.finish()); await opened;
      const closing = closeDialog(el, 'ok');
      assert.equal(el.open, true, '動いている間は開いたまま');
      calls.slice(2).forEach(c => c.finish()); await closing; await settle();
      assert.equal(el.open, false); assert.equal(el.returnValue, 'ok', 'returnValue を渡す');
      const plain = stage();
      openDialog(plain.el, { modal: false });
      assert.equal(plain.el.modal, undefined, 'modal: false は show');
      assert.deepEqual(plain.calls.map(c => c.options.pseudoElement ?? null), [null], '非モーダルは背景を動かさない');
      assert.equal(await closeDialog(stage().el), false, '開いていなければ何もしない');
      t.ok('openDialog / closeDialog: 背景と本体を動かし、終わってから close(returnValue)・非モーダルは背景なし', true);
    }

    // ---- ダイアログ: close が遅れる環境では、最後の見た目を保ったまま実際に閉じるまで待つ ----
    {
      const { el, calls } = stage();
      const closeNow = el.close.bind(el);
      let releaseClose = null;
      el.close = value => { releaseClose = () => closeNow(value); };
      const opened = openDialog(el);
      calls.forEach(c => c.finish()); await opened;
      const closing = closeDialog(el, 'ok');
      assert.equal(calls[2].options.fill, 'forwards', '背景は終わりの透明度を保つ');
      assert.equal(calls[3].options.fill, 'forwards', '本体は終わりの透明度を保つ');
      calls.slice(2).forEach(c => c.finish());
      await settle();
      let settled = false;
      closing.then(() => { settled = true; });
      assert.equal(typeof releaseClose, 'function', '動きの終わりで close を呼ぶ');
      assert.equal(el.open, true, '遅れている間は開いたまま');
      await settle();
      assert.equal(settled, false, '実際に閉じる前には解けない');
      releaseClose();
      assert.equal(await closing, true);
      assert.equal(el.open, false); assert.equal(el.returnValue, 'ok');
      assert.equal(calls[2].cancelled, true); assert.equal(calls[3].cancelled, true);
      t.ok('closeDialog: close が遅れても fill forwards で再表示せず、close まで待って終わりの動きを外す', true);
    }

    // ---- 入れ替え: 同じ部品のまま、薄くなって中身を替え、戻る ----
    {
      const { el, calls } = stage(); const log = [];
      const done = swap(el, () => { log.push('update'); });
      assert.equal(calls.length, 1); assert.equal(calls[0].frames[1].opacity, 0);
      await settle(); assert.deepEqual(log, [], '薄くなる前に中身を替えない');
      calls[0].finish(); await settle(); await settle();
      assert.deepEqual(log, ['update']); assert.equal(calls.length, 2); assert.equal(calls[1].frames[1].opacity, 1);
      calls[1].finish(); assert.equal(await done, true);
      assert.equal(el.removed, false); assert.equal(el.hidden, false, '付け外し・hidden はしない');
      t.ok('swap: 薄くなってから update()・戻る・部品は付け外ししない', true);
    }

    // ---- 入れ替え（exchange）: 出ているものが薄くなってから、入れるものが出る。途中で逆向きなら古い方は出さない ----
    {
      const a = stage(), b = stage({ hidden: true });
      const done = exchange(a.el, b.el);
      assert.equal(b.el.hidden, true, '出ているものが隠れるまで、入れるものは出さない（重ならない）');
      assert.equal(a.calls.length, 1); assert.equal(b.calls.length, 0);
      a.calls[0].finish(); await settle(); await settle();
      assert.equal(a.el.hidden, true); assert.equal(b.el.hidden, false); assert.equal(b.calls.length, 1);
      b.calls[0].finish(); assert.equal(await done, true);
      // 途中で逆向き: 先の入れ替えは古いので、入れる側を出さない
      const c = stage(), d = stage({ hidden: true });
      const first = exchange(c.el, d.el);
      const second = exchange(d.el, c.el);
      assert.equal(c.calls[0].cancelled, true, '後の入れ替えが、動いている隠しを外して出し直す');
      c.calls[1].finish(); await second; await first; await settle();
      assert.equal(d.el.hidden, true, '古い入れ替えは出さない');
      assert.equal(await first, false);
      assert.equal(c.el.hidden, false);
      // その場で替わる環境（動きを減らす・animate が無い）は待たずに同じ呼び出しの中で入れ替わる
      const plain = { hidden: false }, other = { hidden: true };
      exchange(plain, other);
      assert.equal(plain.hidden, true); assert.equal(other.hidden, false, '同期で替わる');
      t.ok('exchange: 隠れてから出す・重ならない・逆向きで古い方は出さない・動かさない環境では同期で替わる', true);
    }

    // ---- 動きを減らす設定: 動かさずにその場で ----
    {
      setReducedMotion(true);
      const { el, calls } = stage({ hidden: true });
      await show(el); assert.equal(el.hidden, false);
      await hide(el); assert.equal(el.hidden, true);
      await openDialog(el); assert.equal(el.open, true);
      await closeDialog(el); assert.equal(el.open, false);
      let n = 0; await swap(el, () => { n++; }); assert.equal(n, 1);
      assert.equal(calls.length, 0, '動きは 1 本も流さない');
      setReducedMotion(false);
      t.ok('動きを減らす設定: 出す・隠す・開閉・入れ替えがその場で終わり、動きを流さない', true);
    }

    // ---- animate の無い環境（試験の DOM の身代わり） ----
    {
      const el = { hidden: true, open: false, showModal() { this.open = true; }, close() { this.open = false; }, remove() { this.removed = true; } };
      await show(el); assert.equal(el.hidden, false);
      await hide(el); assert.equal(el.hidden, true);
      await openDialog(el); assert.equal(el.open, true);
      await closeDialog(el); assert.equal(el.open, false);
      let n = 0; await swap(el, async () => { n++; }); assert.equal(n, 1);
      assert.equal(await show(null), false);
      t.ok('animate の無い環境: その場で切り替わる・null は何もしない', true);
    }

    // ---- 長さと曲線は tokens.css（--dur・--dur-fast・--ease-out）から読む ----
    {
      globalThis.document.documentElement ??= {};
      globalThis.getComputedStyle = () => ({ getPropertyValue: key => ({ '--dur': ' 300ms', '--dur-fast': '.1s', '--ease-out': ' ease-in ' })[key] ?? '' });
      assert.deepEqual(switchTiming('dur'), { duration: 300, easing: 'ease-in' });
      assert.deepEqual(switchTiming('fast'), { duration: 100, easing: 'ease-in' });
      globalThis.getComputedStyle = () => ({ getPropertyValue: () => '0ms' });
      assert.equal(switchTiming('dur').duration, SWITCH_DEFAULTS.dur, '0ms（動きを減らす）なら既定。動かさない判定は reducedMotion() の仕事');
      t.ok('switchTiming: トークンの長さと曲線を読む・読めなければ既定の値', true);
    }
  } finally {
    setReducedMotion(null);
    if (saved.gcs === undefined) delete globalThis.getComputedStyle; else globalThis.getComputedStyle = saved.gcs;
  }
}
