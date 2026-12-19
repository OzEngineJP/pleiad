// チャンネルの［流れ｜スレッド］の境目（web/channels/deck-ratio.mjs）の既定・範囲・保存と復元・ドラッグ・キーボード・ダブルクリック・幅の変化。
// 本物の画面での位置と見え方は tests/browser/thread-deck.cjs。
import { JSDOM } from 'jsdom';
import {
  DECK_RATIO_DEFAULT, DECK_RATIO_KEY, clampDeckRatio, deckRatioRange, mountDeckRatio, readDeckRatio, saveDeckRatio,
} from '../../web/channels/deck-ratio.mjs';
import { SOLO_BELOW } from '../../web/channels/deck.mjs';

export const name = 'channel-deck-ratio';
export const title = 'チャンネルの流れとスレッドの境目: 既定 4:6・範囲・保存と復元・ドラッグとキーボード・幅の変化';

const near = (a, b) => Math.abs(a - b) < 1e-9;
const memory = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};

export default async function (t) {
  // ---- 範囲
  const wide = deckRatioRange(2000);
  t.ok('広い窓では割合の上下限（20%〜70%）', near(wide.min, 0.2) && near(wide.max, 0.7));
  const edge = deckRatioRange(SOLO_BELOW);
  t.ok('split になる最小の幅（900px）でも、流れ 280px・スレッド 360px を残し、既定 40% が範囲に入る',
    near(edge.min, 280 / 900) && near(edge.max, 1 - 360 / 900) && edge.min <= DECK_RATIO_DEFAULT && DECK_RATIO_DEFAULT <= edge.max);
  const tiny = deckRatioRange(500);
  t.ok('両側の最小幅が重ならない狭い窓でも、範囲は壊れない（上限に寄せる）', tiny.min === tiny.max && tiny.min >= 0.2 && tiny.min < 1);
  t.ok('既定は 0.4。数でないものは既定', clampDeckRatio(NaN, 1280) === 0.4 && clampDeckRatio(undefined, 1280) === 0.4 && clampDeckRatio('x', 1280) === 0.4 && clampDeckRatio(null) === 0.4);
  t.ok('範囲の外は端へ収める（1280px: 下限 280/1280 → 0.22、上限 0.7）', near(clampDeckRatio(0.05, 1280), 280 / 1280) && clampDeckRatio(0.95, 1280) === 0.7);
  t.ok('幅を省くと割合の上下限だけで収める', clampDeckRatio(0.1) === 0.2 && clampDeckRatio(0.9) === 0.7 && clampDeckRatio(0.55) === 0.55);

  // ---- 保存と復元
  t.ok('覚えていなければ既定', readDeckRatio(memory()) === 0.4 && readDeckRatio(undefined) === 0.4);
  t.ok('覚えた割合を読む', readDeckRatio(memory({ [DECK_RATIO_KEY]: '0.55' })) === 0.55);
  t.ok('壊れた値・0〜1 の外は既定', ['abc', '', '0', '1', '-0.3', '42', 'NaN', 'Infinity'].every((v) => readDeckRatio(memory({ [DECK_RATIO_KEY]: v })) === 0.4));
  t.ok('0〜1 の中でも上下限の外なら端へ収める', readDeckRatio(memory({ [DECK_RATIO_KEY]: '0.1' })) === 0.2 && readDeckRatio(memory({ [DECK_RATIO_KEY]: '0.9' })) === 0.7);
  t.ok('読めない端末（例外を投げる）でも既定', readDeckRatio({ getItem() { throw new Error('denied'); } }) === 0.4);
  const st = memory();
  saveDeckRatio(0.123456, st);
  t.ok('保存は小数 4 桁まで', st.getItem(DECK_RATIO_KEY) === '0.1235');
  saveDeckRatio(0.4, st);
  t.ok('既定へ戻したら記録を消す', st.getItem(DECK_RATIO_KEY) === null);
  let threw = false;
  try { saveDeckRatio(0.5, { setItem() { throw new Error('quota'); } }); } catch { threw = true; }
  t.ok('書けない端末でも例外を出さない', !threw);

  // ---- 部品（jsdom。deck の幅は getBoundingClientRect を差し替えて与える）
  const dom = new JSDOM('<!doctype html><html><body><div class="deck" data-deck="split"><div id="chFeed"></div><div class="deck-resize" role="separator"></div></div></body></html>', { url: 'http://localhost/' });
  const { window } = dom;
  window.HTMLElement.prototype.setPointerCapture ??= function () {};
  const observers = [];
  window.ResizeObserver = class { constructor(fn) { this.fn = fn; observers.push(this); } observe() {} disconnect() { this.off = true; } };
  const deck = window.document.querySelector('.deck');
  const handle = window.document.querySelector('.deck-resize');
  const root = window.document.documentElement;
  let width = 1000;
  deck.getBoundingClientRect = () => ({ left: 0, width });
  const storage = memory({ [DECK_RATIO_KEY]: '0.5' });
  let changes = 0;
  const mounted = mountDeckRatio({ deck, handle, root, storage, win: window, onChange: () => { changes++; } });
  const feedVar = () => deck.style.getPropertyValue('--deck-feed');
  t.ok('覚えた割合で始め、--deck-feed（cqw）と aria の値に出す', feedVar() === '50cqw' && handle.getAttribute('aria-valuenow') === '50'
    && handle.getAttribute('aria-valuemin') === '28' && handle.getAttribute('aria-valuemax') === '64');

  handle.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 500 }));
  const grabbing = root.classList.contains('side-resizing') && handle.classList.contains('dragging');
  handle.onpointermove?.(new window.MouseEvent('pointermove', { bubbles: true, clientX: 600 }));
  const live = feedVar();
  handle.onpointerup?.(new window.MouseEvent('pointerup', { bubbles: true, clientX: 600 }));
  t.ok('ドラッグで割合が動き（500→600px で 50%→60%）、離したら保存する', live === '60cqw' && storage.getItem(DECK_RATIO_KEY) === '0.6' && changes === 1);
  t.ok('掴んでいる間だけ side-resizing と dragging が付く', grabbing && !root.classList.contains('side-resizing') && !handle.classList.contains('dragging'));

  handle.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 600 }));
  handle.onpointermove?.(new window.MouseEvent('pointermove', { bubbles: true, clientX: 990 }));
  handle.onpointerup?.(new window.MouseEvent('pointerup', { bubbles: true }));
  t.ok('右へ引き切っても、スレッドの 360px を残す（1000px で 64%）', mounted.ratio() === 0.64 && storage.getItem(DECK_RATIO_KEY) === '0.64');
  handle.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 640 }));
  handle.onpointermove?.(new window.MouseEvent('pointermove', { bubbles: true, clientX: 0 }));
  handle.onpointerup?.(new window.MouseEvent('pointerup', { bubbles: true }));
  t.ok('左へ引き切っても、流れの 280px を残す（1000px で 28%）', near(mounted.ratio(), 0.28) && handle.getAttribute('aria-valuenow') === '28');

  const key = (k) => handle.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: k }));
  key('ArrowRight');
  t.ok('右矢印で 2% 広げて保存する', near(mounted.ratio(), 0.3) && storage.getItem(DECK_RATIO_KEY) === '0.3');
  key('ArrowLeft'); key('ArrowLeft');
  t.ok('左矢印で 2% ずつ狭め、下限で止まる', near(mounted.ratio(), 0.28));
  key('End');
  t.ok('End は上限', near(mounted.ratio(), 0.64));
  key('Home');
  t.ok('Home は下限', near(mounted.ratio(), 0.28));
  handle.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  t.ok('ダブルクリックで既定の 40% に戻し、記録を消す', mounted.ratio() === 0.4 && feedVar() === '40cqw' && storage.getItem(DECK_RATIO_KEY) === null);

  // ---- 幅の変化: 覚えた割合は変えず、見せる割合だけを収め直す
  key('End');   // 1000px で 64%
  const kept = mounted.preferred();
  width = 1400;
  observers.forEach((o) => !o.off && o.fn());
  t.ok('窓を広げても、覚えた割合（64%）のまま', near(mounted.ratio(), kept) && near(mounted.ratio(), 0.64));
  width = 900;
  observers.forEach((o) => !o.off && o.fn());
  t.ok('窓を狭めたら見せる割合だけ上限へ（900px で 60%）。覚えた割合は変えない', near(mounted.ratio(), 0.6) && near(mounted.preferred(), kept) && storage.getItem(DECK_RATIO_KEY) === '0.64');
  // 狭めた窓で、幅を変えない操作をしても覚えた割合を上書きしない
  const savedChanges = changes;
  handle.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 500 }));
  handle.onpointerup?.(new window.MouseEvent('pointerup', { bubbles: true, clientX: 500 }));
  t.ok('狭めた窓で境目を掴んで離しただけなら、覚えた割合（64%）を変えない', storage.getItem(DECK_RATIO_KEY) === '0.64' && near(mounted.preferred(), kept) && changes === savedChanges);
  key('ArrowRight'); key('End');
  t.ok('狭めた窓で上限からさらに右・End を押しても、覚えた割合を変えない', storage.getItem(DECK_RATIO_KEY) === '0.64' && near(mounted.preferred(), kept) && near(mounted.ratio(), 0.6));
  width = 1400;
  observers.forEach((o) => !o.off && o.fn());
  t.ok('広げ直すと覚えた割合へ戻る', near(mounted.ratio(), 0.64));
  // 同じ端末の別の窓で変えたら追う
  storage.setItem(DECK_RATIO_KEY, '0.5');
  window.dispatchEvent(new window.StorageEvent('storage', { key: DECK_RATIO_KEY, newValue: '0.5' }));
  t.ok('別の窓で変えた割合を storage イベントで追う', near(mounted.ratio(), 0.5) && near(mounted.preferred(), 0.5));
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'other-key', newValue: 'x' }));
  t.ok('別の鍵の storage イベントでは変えない', near(mounted.ratio(), 0.5));
  storage.setItem(DECK_RATIO_KEY, '0.64');
  window.dispatchEvent(new window.StorageEvent('storage', { key: DECK_RATIO_KEY, newValue: '0.64' }));
  width = 0;
  observers.forEach((o) => !o.off && o.fn());
  t.ok('見えていない間（幅 0）は値を変えない', near(mounted.ratio(), 0.64) && feedVar() === '64cqw');
  width = 1400;

  // ---- split 以外・滑っている間は掴めない・キーも効かない
  const before = mounted.ratio();
  for (const state of ['feed', 'solo']) {
    deck.dataset.deck = state;
    key('Home');
    handle.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 500 }));
    handle.onpointermove?.(new window.MouseEvent('pointermove', { bubbles: true, clientX: 100 }));
  }
  t.ok('feed・solo では境目は動かない', mounted.ratio() === before && !handle.onpointermove);
  deck.dataset.deck = 'split';
  deck.classList.add('moving');
  key('Home');
  handle.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
  t.ok('板が滑っている間も動かない', mounted.ratio() === before);
  deck.classList.remove('moving');

  mounted.dispose();
  t.ok('外したら ResizeObserver も止める', observers.every((o) => o.off));
  window.close();
}
