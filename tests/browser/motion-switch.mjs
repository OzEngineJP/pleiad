// 切り替えに動きが本当に付いていることを、本物の画面（身代わりのバックエンドのサーバー・Chromium）で確かめる
// （Issue #184 段 2、docs/design-system.md §8「切り替えには動きを付ける」。web/motion.mjs の show / hide / openDialog / closeDialog / swap / exchange）。
// コマの画像は撮らない。切り替えごとに次を数で確かめる:
//   1. 切り替えた直後に、その部品へ動き（getAnimations）が付いている
//   2. 動きの中ほど（currentTime を長さの半分に置く）の opacity が、前と後の間にある
//   3. 同じ部品が付け外しされない（MutationObserver で childList の削除が無い）
//   4. 動きを減らす設定（emulateMedia）では動きが付かず、その場で終わりの状態になる
// 場面 A: 「モデルの切り替え」の行（見本に置き換えた web/model-switch.mjs の modelSwitchNode。［使う］⇄［取り消す］）を本物の画面に置く
// 場面 B: 同じページで、口（/motion.mjs）の出す・隠す・逆向き・ダイアログ・入れ替えを本物の <dialog> と hidden で
// tests/unit/motion-switch-browser.mjs から B1_BROWSER_TEST=1 のときだけ呼ぶ。手で回す確かめで、CI には入れない。利用者のデータ置き場・本物の Chrome は使わない
// 前もって npm run build:web が要る（web/generated が無いと画面の入口が 404 になる）。回し方: B1_BROWSER_TEST=1 node tests/run.mjs motion-switch-browser
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';

async function prepare(page, base) {
  // 初回の案内の窓は閉じる口が無く、使えるエージェントが無いと開く。この試験の対象ではないので出さない
  await page.addInitScript(() => {
    for (const key of ['showModal', 'show']) { const original = HTMLDialogElement.prototype[key]; HTMLDialogElement.prototype[key] = function(...args) { if (this.id === 'onboardingDialog') return undefined; return original.apply(this, args); }; }
  });
  await page.goto(base);
  await page.locator('#prompt').waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
}

/** ページの中に量りの道具を入れる。target の動き・中ほどの値・付け外しの数 */
const install = (page) => page.evaluate(() => {
  if (window.__m) return;
  const own = (el) => document.getAnimations().filter(a => a.effect?.target === el && !a.effect.pseudoElement);
  const pseudo = (el) => document.getAnimations().filter(a => a.effect?.target === el && a.effect.pseudoElement === '::backdrop');
  const style = (el) => { const s = getComputedStyle(el); return { opacity: Number(s.opacity), transform: s.transform }; };
  /** 動きを止めて長さの半分に置き、その部品の見た目を読む（動きは止めたまま。release で終わらせる） */
  const half = (el) => {
    const list = own(el);
    for (const a of list) { a.pause(); a.currentTime = Number(a.effect.getComputedTiming().duration) / 2; }
    return { count: list.length, ...style(el) };
  };
  const start = (el) => {
    const list = own(el);
    for (const a of list) { a.pause(); a.currentTime = 0; }
    return { count: list.length, ...style(el) };
  };
  const release = (el) => { for (const a of [...own(el), ...pseudo(el)]) { try { a.finish(); } catch { /* 外れたものは無視 */ } } };
  // 部品そのものの付け外しだけ数える（subtree なし＝parent の直下の子。中身の文字を替える更新は数えない）
  const watch = (parent, subtree = true) => {
    const log = { removed: 0, added: 0 };
    const observer = new MutationObserver(records => { for (const r of records) { log.removed += r.removedNodes.length; log.added += r.addedNodes.length; } });
    observer.observe(parent, { childList: true, subtree });
    log.stop = () => { for (const r of observer.takeRecords()) { log.removed += r.removedNodes.length; log.added += r.addedNodes.length; } observer.disconnect(); };
    return log;
  };
  window.__m = { own, pseudo, style, half, start, release, watch, watching: new Map() };
});

const between = (v, a, b) => v > Math.min(a, b) + 0.02 && v < Math.max(a, b) - 0.02;

export default async function motionSwitch({ browser, check }) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-motion-switch-'));
  const dataDir = path.join(scratch, 'data'), ws = path.join(scratch, 'ms-ws');
  await fs.mkdir(ws, { recursive: true });
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir });
  const base = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  const errors = [];
  try {
    for (const reduce of [false, true]) {
      const tag = reduce ? '[動きを減らす]' : '[通常]';
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'ja-JP', reducedMotion: reduce ? 'reduce' : 'no-preference' });
      const page = await ctx.newPage();
      page.on('pageerror', e => errors.push(`${tag} ${e.message}`));
      await prepare(page, base);
      await page.locator('#cwdChip').click();
      await page.locator('#cwdPop .cpath').fill(ws);
      await page.locator('#cwdPop .cpath').press('Enter');

      // ---- 場面 A: 本物の会話の「モデルの切り替え」の行。［使う］⇄［取り消す］ ----
      // 身代わりのバックエンドのモデル一覧には切り替え先が無く、会話の行には［使う］が出ない（web/history/model-switch.mjs の modelKeyFor）。
      // 行の部品（web/model-switch.mjs の modelSwitchNode）をそのまま本物の画面に置き、押したときの動きを見る
      await install(page);
      await page.evaluate(async () => {
        const { modelSwitchNode } = await import('/model-switch.mjs');
        const mount = document.createElement('div'); mount.id = '__rowmount';
        mount.style.cssText = 'position:fixed;right:20px;top:120px;width:420px;z-index:99998;background:#fff';
        mount.append(modelSwitchNode({ phase: 'switched', from: 'claude-fable-5-2', to: 'claude-opus-4-8', notice: '応答が止まりました。', count: 1 }, { onUse: () => {} }));
        document.body.append(mount);
      });
      await page.locator('#__rowmount .model-switch [data-act=use]').waitFor({ timeout: 10000 });
      await page.evaluate(() => {
        const row = document.querySelector('#__rowmount .model-switch .sw-acts');
        window.__m.rowLog = window.__m.watch(row);
        window.__m.use = row.querySelector('[data-act=use]'); window.__m.undo = row.querySelector('[data-act=undo]'); window.__m.done = row.querySelector('.done');
      });
      const initial = await page.evaluate(() => ({ use: !window.__m.use.hidden, done: window.__m.done.hidden, undo: window.__m.undo.hidden }));
      check(`${tag} A: 初めは［使う］だけが見えている（付く前に隠した「使います」・［取り消す］）`, initial.use && initial.done && initial.undo, JSON.stringify(initial));

      // ［使う］を押す: 薄くなって隠れ、そのあと「使います」と［取り消す］が現れる
      await page.evaluate(() => { window.__m.before = window.__m.style(window.__m.use); window.__m.use.click(); });
      const out = await page.evaluate(() => {
        const m = window.__m;
        const anims = m.own(m.use).length;
        const mid = anims ? m.half(m.use) : null;
        return { anims, mid, hiddenYet: m.use.hidden, rowAnims: document.getAnimations().filter(a => m.use.parentElement.contains(a.effect?.target)).length };
      });
      if (!reduce) {
        check(`${tag} A: ［使う］を押した直後に、その部品へ動きが付いている`, out.anims > 0, `動き ${out.anims} 本`);
        check(`${tag} A: 動きの中ほどの opacity が、前（1）と後（0）の間にある`, !!out.mid && between(out.mid.opacity, 1, 0), JSON.stringify(out.mid));
        check(`${tag} A: 動いている間は［使う］は隠れていない（終わってから hidden）`, out.hiddenYet === false);
        await page.evaluate(() => window.__m.release(window.__m.use));
        await page.waitForFunction(() => window.__m.use.hidden && !window.__m.done.hidden, null, { timeout: 5000 });
        const inn = await page.evaluate(() => {
          const m = window.__m;
          const anims = m.own(m.done).length + m.own(m.undo).length;
          const mid = m.own(m.done).length ? m.half(m.done) : null;
          const start = m.own(m.undo).length ? m.start(m.undo) : null;
          return { anims, mid, start };
        });
        check(`${tag} A: ［使う］が隠れてから「使います」と［取り消す］が現れる動きが付く`, inn.anims >= 2, `動き ${inn.anims} 本`);
        check(`${tag} A: 現れる動きの中ほどは 0 と 1 の間・始めは薄い`, !!inn.mid && between(inn.mid.opacity, 0, 1) && !!inn.start && inn.start.opacity < 0.2, JSON.stringify(inn));
        await page.evaluate(() => { window.__m.release(window.__m.done); window.__m.release(window.__m.undo); });
      } else {
        check(`${tag} A: ［使う］を押しても動きは付かず、その場で入れ替わる`, out.anims === 0 && out.rowAnims === 0, `動き ${out.anims}/${out.rowAnims} 本`);
      }
      const after = await page.evaluate(() => ({ use: window.__m.use.hidden, done: window.__m.done.hidden, undo: window.__m.undo.hidden }));
      check(`${tag} A: 終わりの状態は［使う］が隠れ、「使います」と［取り消す］が見える`, after.use && !after.done && !after.undo, JSON.stringify(after));
      const log = await page.evaluate(() => { window.__m.rowLog.stop(); return { removed: window.__m.rowLog.removed, added: window.__m.rowLog.added, same: window.__m.use.isConnected && window.__m.done.isConnected }; });
      check(`${tag} A: 切り替えで部品を付け外ししない（同じ部品のまま）`, log.removed === 0 && log.added === 0 && log.same, JSON.stringify(log));

      // 取り消すで元に戻る
      await page.evaluate(() => window.__m.undo.click());
      if (!reduce) await page.evaluate(() => { for (const el of [window.__m.use, window.__m.done, window.__m.undo]) window.__m.release(el); });
      await page.waitForFunction(() => !window.__m.use.hidden && window.__m.done.hidden && window.__m.undo.hidden, null, { timeout: 5000 });
      if (!reduce) {
        await page.evaluate(() => { for (const el of [window.__m.use, window.__m.done, window.__m.undo]) window.__m.release(el); });
        await page.waitForTimeout(100);
      }
      check(`${tag} A: ［取り消す］で元の状態（［使う］だけ）に戻る`, true);

      // ---- 場面 B: 口そのもの（本物の <dialog> と hidden） ----
      await page.evaluate(async () => {
        const motion = await import('/motion.mjs');
        const stage = document.createElement('div'); stage.id = '__stage';
        stage.style.cssText = 'position:fixed;left:20px;top:20px;width:300px;z-index:99999;background:#fff';
        stage.innerHTML = '<div id="__panel" hidden style="height:40px;background:#ddd">panel</div><div id="__swap" style="height:30px">before</div><dialog id="__dlg" style="padding:20px">dialog</dialog>';
        document.body.append(stage);
        window.__m.motion = motion; window.__m.stage = stage;
      });
      const B = await page.evaluate(async () => {
        const m = window.__m, { show, hide, openDialog, closeDialog, swap } = m.motion;
        const panel = document.getElementById('__panel'), dlg = document.getElementById('__dlg'), sw = document.getElementById('__swap');
        const out = {};
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
        out.reduced = reduced;
        // 出す
        const shown = show(panel);
        out.show = { hidden: panel.hidden, anims: m.own(panel).length, mid: m.own(panel).length ? m.half(panel) : null };
        m.release(panel); await shown;
        out.showEnd = { hidden: panel.hidden, opacity: m.style(panel).opacity };
        // 隠す（途中で逆向き）
        const hiding = hide(panel);
        out.hide = { hiddenYet: panel.hidden, anims: m.own(panel).length, mid: m.own(panel).length ? m.half(panel) : null };
        const midOpacity = out.hide.mid?.opacity ?? null;
        const back = show(panel);
        out.reverse = { hidden: panel.hidden, anims: m.own(panel).length, start: m.own(panel).length ? m.start(panel) : null, midOpacity };
        m.release(panel); await back; await hiding; await new Promise(r => setTimeout(r, 30));
        out.reverseEnd = { hidden: panel.hidden, opacity: m.style(panel).opacity };
        const hid = hide(panel); m.release(panel); await hid; await new Promise(r => setTimeout(r, 30));
        out.hideEnd = { hidden: panel.hidden };
        // ダイアログ
        const opened = openDialog(dlg);
        out.open = { open: dlg.open, anims: m.own(dlg).length, backdrop: m.pseudo(dlg).length, mid: m.own(dlg).length ? m.half(dlg) : null };
        m.release(dlg); await opened;
        const closing = closeDialog(dlg, 'x');
        out.close = { openYet: dlg.open, anims: m.own(dlg).length, backdrop: m.pseudo(dlg).length, mid: m.own(dlg).length ? m.half(dlg) : null };
        m.release(dlg); await closing; await new Promise(r => setTimeout(r, 30));
        out.closeEnd = { open: dlg.open, returnValue: dlg.returnValue };
        // 入れ替え（同じ部品のまま）
        const log = m.watch(m.stage, false);
        let updated = null;
        const swapped = swap(sw, () => { updated = m.own(sw).length; sw.textContent = 'after'; });
        out.swapOut = { anims: m.own(sw).length, mid: m.own(sw).length ? m.half(sw) : null };
        m.release(sw);
        await new Promise(r => setTimeout(r, 60));
        out.swapIn = { text: sw.textContent, anims: m.own(sw).length, mid: m.own(sw).length ? m.half(sw) : null };
        m.release(sw); await swapped; log.stop();
        out.swapEnd = { text: sw.textContent, removed: log.removed, added: log.added, same: sw.isConnected, opacity: m.style(sw).opacity };
        return out;
      });
      if (!reduce) {
        check(`${tag} B 出す: 直後に動きが付き、中ほどの opacity が 0 と 1 の間・終わりは 1`, !B.show.hidden && B.show.anims > 0 && between(B.show.mid.opacity, 0, 1) && B.showEnd.opacity === 1, JSON.stringify(B.show));
        check(`${tag} B 出す: 位置（transform）も動く（中ほどは none ではない）`, B.show.mid.transform !== 'none', B.show.mid.transform);
        check(`${tag} B 隠す: 動いている間は hidden にならず、中ほどが 1 と 0 の間・終わってから hidden`, B.hide.hiddenYet === false && B.hide.anims > 0 && between(B.hide.mid.opacity, 1, 0) && B.hideEnd.hidden === true, JSON.stringify(B.hide));
        check(`${tag} B 途中で逆向き: 出し直す動きの始めが、隠している途中の透明度から続く（0 へ跳ばない）`, B.reverse.anims > 0 && Math.abs(B.reverse.start.opacity - B.reverse.midOpacity) < 0.15 && between(B.reverse.start.opacity, 0, 1) && B.reverseEnd.hidden === false && B.reverseEnd.opacity === 1, JSON.stringify(B.reverse));
        check(`${tag} B ダイアログを開く: 本体と背景の動きが付き、中ほどが 0 と 1 の間`, B.open.open && B.open.anims > 0 && B.open.backdrop > 0 && between(B.open.mid.opacity, 0, 1), JSON.stringify(B.open));
        check(`${tag} B ダイアログを閉じる: 動いている間は開いたまま・終わってから close（returnValue も渡る）`, B.close.openYet && B.close.anims > 0 && B.close.backdrop > 0 && between(B.close.mid.opacity, 1, 0) && B.closeEnd.open === false && B.closeEnd.returnValue === 'x', JSON.stringify([B.close, B.closeEnd]));
        check(`${tag} B 入れ替え: 薄くなってから中身が替わり、また現れる（途中で 0 と 1 の間）`, B.swapOut.anims > 0 && between(B.swapOut.mid.opacity, 1, 0) && B.swapIn.text === 'after' && B.swapIn.anims > 0 && between(B.swapIn.mid.opacity, 0, 1) && B.swapEnd.opacity === 1, JSON.stringify([B.swapOut, B.swapIn]));
        check(`${tag} B 入れ替え: 同じ部品のまま（付け外し 0）`, B.swapEnd.removed === 0 && B.swapEnd.added === 0 && B.swapEnd.same, JSON.stringify(B.swapEnd));
      } else {
        check(`${tag} B: 出す・隠す・開く・閉じる・入れ替えのどれにも動きが付かない`, B.reduced && [B.show.anims, B.hide.anims, B.open.anims, B.open.backdrop, B.close.anims, B.close.backdrop, B.swapOut.anims, B.swapIn.anims].every(n => n === 0), JSON.stringify(B));
        check(`${tag} B: その場で終わりの状態になる（出る・隠れる・開く・閉じる・中身が替わる）`, B.show.hidden === false && B.hideEnd.hidden === true && B.open.open === true && B.closeEnd.open === false && B.swapEnd.text === 'after' && B.swapEnd.removed === 0, JSON.stringify([B.showEnd, B.hideEnd, B.open, B.closeEnd, B.swapEnd]));
      }
      await ctx.close();
    }
    check('画面のエラーが出ない', errors.length === 0, errors.join(' | '));
  } finally {
    await server.stop?.();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
