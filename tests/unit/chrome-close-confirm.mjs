import { closeRiskOf, confirmCloseWindow } from '../../web/task-chrome.mjs';
import { delegatedChromeWindows } from '../../core/chrome/delegation.mjs';

export const name = 'chrome-close-confirm';
export const title = 'Chrome の窓を閉じる前の確かめ: 引き継ぎ中・依頼待ちだけ確かめる';

const words = { 'pending.cancel': 'やめる', 'taskChrome.confirmClose': 'ウィンドウを閉じる', 'taskChrome.confirmHuman': '引き継ぎ中です', 'taskChrome.confirmWaiting': '待っています' };
const tr = key => words[key] ?? key;

export default async function (t) {
  t.ok('引き継ぎ中は human、依頼待ちは waiting、それ以外は確かめない',
    closeRiskOf({ state: 'paused' }) === 'human' && closeRiskOf({ state: 'running', waiting: true }) === 'waiting'
    && closeRiskOf({ state: 'paused', waiting: true }) === 'human' && closeRiskOf({ state: 'running' }) === null && closeRiskOf() === null);

  {
    const menus = [];
    let ran = 0;
    const showMenu = (x, y, items, title) => menus.push({ x, y, items, title });
    const anchor = { getBoundingClientRect: () => ({ left: 40, bottom: 20 }) };
    confirmCloseWindow({ risk: null, run: () => { ran++; }, showMenu, anchor, t: tr });
    t.ok('確かめが要らない窓は、そのまま閉じる', ran === 1 && menus.length === 0);
    confirmCloseWindow({ risk: 'human', run: () => { ran++; }, showMenu, anchor, t: tr });
    t.ok('引き継ぎ中の窓は、閉じずに確かめを出す（押した場所の下・全文を折り返す見出し）', ran === 1 && menus.length === 1 && menus[0].x === 40 && menus[0].y === 24
      && menus[0].title.text === '引き継ぎ中です' && menus[0].title.wrap === true);
    menus[0].items[0].onClick();
    t.ok('「やめる」では閉じない', ran === 1);
    menus[0].items[1].onClick();
    t.ok('「窓を閉じる」で初めて閉じる', ran === 2);
    confirmCloseWindow({ risk: 'waiting', run: () => { ran++; }, showMenu, anchor, t: tr });
    t.ok('依頼待ちの窓は、依頼待ちの文で確かめる', menus[1].title.text === '待っています' && ran === 2);
  }

  {
    const rows = [{ taskId: 'ta', parentSessionId: 'parent', sessionId: 'a' }, { taskId: 'tb', parentSessionId: 'parent', sessionId: 'b' }];
    const listing = delegatedChromeWindows('parent', { rows: () => rows, sessions: () => ['a', 'b'], summary: () => ({ windows: 1 }), profile: () => null,
      state: () => 'running', waiting: id => id === 'b' });
    t.ok('窓の一覧は、人への依頼を待っている窓に waiting の印を付ける', listing.find(r => r.sessionId === 'a').waiting === false && listing.find(r => r.sessionId === 'b').waiting === true);
  }
}
