import { mountChromeSurfaceFixture } from '../lib/chrome-surface-fixture.mjs';
import { createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
import { setupChromePanel, createWindowTable } from '../../web/chrome-panel.mjs';
import { N } from '../lib/dom-stub.mjs';

export const name = 'chrome-panel-lifecycle';
export const title = '右パネル「Chrome の窓」の見始め: 窓がまだ無い会話で開く・窓が閉じて新しい窓ができたら映像が戻る（DOM の代役）';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function rig() {
  let root;
  const commands = [];
  const windows = createWindowTable();
  let panelOpen = false;
  const preview = { openPanel: options => { root = options.body; panelOpen = true; }, panelOpen: () => panelOpen, close: () => { panelOpen = false; } };
  const panel = setupChromePanel({ mountSurface: mountChromeSurfaceFixture, operations: createSideToolOperations({ request: async (name, args) => { commands.push([name, args]); return name === 'browserScreencast' ? { state: { suspended: false } } : {}; } }).browser,
    hostOfSession: id => id === 'far' ? 'B' : 'A', preview, session: () => 'conv', windows });
  // 右パネルにはいつもタブ列とアドレスバーがある（web/browser-unify.mjs）ので、窓が無くても開ける
  const header = new N('div'), slot = new N('div');
  panel.mountBrowserChrome(header, slot);
  const starts = () => commands.filter(([name]) => name === 'browserScreencast').length;
  const frame = seq => {
    const img = root.querySelector('.cp-frame');
    Object.defineProperty(img, 'src', { configurable: true, set(value) { this.setAttribute('src', value); } });
    panel.onMessage({ source: 'chrome', sessionId: 'conv', type: 'frame', seq, data: 'AAAA', metadata: { deviceWidth: 390, deviceHeight: 700 } });
  };
  return { ghost: () => root.querySelector('.cp-ghost').getAttribute('src'), panel, windows, commands, starts, frame };
}

export default async function (t) {
  const old = { raf: globalThis.requestAnimationFrame, rect: N.prototype.getBoundingClientRect, toggle: N.prototype.toggleAttribute, window: globalThis.window, perf: globalThis.performance };
  globalThis.requestAnimationFrame = fn => { queueMicrotask(fn); return 1; };
  N.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 });
  N.prototype.toggleAttribute = function (name, on) { if (on) this.setAttribute(name, ''); else this.removeAttribute(name); };
  globalThis.window = { innerHeight: 800, devicePixelRatio: 1 };
  try {
    for (const target of ['child', 'far']) {
      const r = rig();
      r.windows.apply({ sessionId: 'conv', windows: 1 });
      r.panel.open();
      await flush();
      r.frame(1);
      r.panel.open(null, { target });
      t.ok('前の画像を重ねるのは同じホストの子だけ ' + target, Boolean(r.ghost()) === (target === 'child'));
      r.panel.close();
    }
    // 窓がまだ無い会話で開く → 窓ができたら見始める
    {
      const r = rig();
      r.panel.open();
      await flush();
      t.ok('窓が無い会話で開いても、映像は始めず「接続中」のままにしない', r.starts() === 0);
      r.windows.apply({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
      r.panel.windowEvent({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
      await flush();
      t.ok('後から窓ができたら、見始める', r.starts() === 1);
    }

    // 見ている間に窓が閉じ、新しい窓ができる → 映像が戻る
    {
      const r = rig();
      r.windows.apply({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
      r.panel.open();
      await flush();
      r.frame(1);
      t.ok('窓があれば開いて見始める', r.starts() === 1);
      r.windows.apply({ sessionId: 'conv', windows: 0 });
      r.panel.windowEvent({ sessionId: 'conv', windows: 0 });
      r.panel.onMessage({ source: 'chrome', sessionId: 'conv', type: 'ended' });
      r.windows.apply({ sessionId: 'conv', windows: 1, windowIds: [9], currentWindowId: 9 });
      r.panel.windowEvent({ sessionId: 'conv', windows: 1, windowIds: [9], currentWindowId: 9 });
      await flush();
      t.ok('窓が閉じて新しい窓ができたら、古いフレームが残っていても見直す', r.starts() === 2);
      r.frame(2);
      r.windows.apply({ sessionId: 'conv', windows: 2, windowIds: [9, 10], currentWindowId: 9 });
      r.panel.windowEvent({ sessionId: 'conv', windows: 2, windowIds: [9, 10], currentWindowId: 9 });
      await flush();
      t.ok('映像が流れている間の窓の数の変化では、見直さない', r.starts() === 2);
    }

    // 選んでいるタブをもう一度押しても、見ている映像を最初からにしない
    {
      const r = rig();
      r.windows.apply({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
      r.panel.open();
      await flush();
      r.frame(1);
      r.panel.open();
      await flush();
      t.ok('開いて映像が流れているときの open は、見直さない（映像が最初からにならない）', r.starts() === 1);
      r.panel.onMessage({ source: 'chrome', sessionId: 'conv', type: 'ended' });
      r.panel.open();
      await flush();
      t.ok('映像が止まったあとの open は、見直す', r.starts() === 2);
    }

    // カードの「画面を開く」（openAiTab）: 人が選んでいたタブの固定を外し、AI のタブを映す
    {
      const r = rig();
      r.windows.apply({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
      r.panel.open();
      await flush();
      r.frame(1);
      r.panel.onMessage({ source: 'chrome', sessionId: 'conv', type: 'state', state: { sequence: 5, tabId: 'H', agentTabId: 'A', pinnedTabId: 'H' } });
      const pins = () => r.commands.filter(([name]) => name === 'chromePinWindow');
      await r.panel.openAiTab('conv');
      t.ok('「画面を開く」は、前に選んだタブの固定を外す（tabId なしで固定し直す）', pins().length === 1 && pins()[0][1].tabId === null && pins()[0][1].windowId === null, JSON.stringify(pins()));
    }

    // カードがタブの id を持っていれば、ほかのタブにピンがあっても、そのタブを固定して映す（AI が渡したタブ）
    {
      const r = rig();
      r.windows.apply({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
      r.panel.open();
      await flush();
      r.frame(1);
      const list = [{ tabId: 'A', windowId: 7, title: 'form' }, { tabId: 'H', windowId: 7, title: 'other' }];
      r.panel.onMessage({ source: 'chrome', sessionId: 'conv', type: 'state', state: { sequence: 5, tabId: 'H', agentTabId: 'Z', pinnedTabId: 'H', list } });
      const pins = () => r.commands.filter(([name]) => name === 'chromePinWindow');
      await r.panel.openAiTab('conv', { tabId: 'A' });
      t.ok('カードのタブの id で「画面を開く」を押すと、ほかのタブにピンがあってもそのタブを固定する', pins().length === 1 && pins()[0][1].tabId === 'A', JSON.stringify(pins()));
    }

    // カードのタブが閉じていれば（一覧に無い）、今までどおり固定を外して AI のタブを映す
    {
      const r = rig();
      r.windows.apply({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
      r.panel.open();
      await flush();
      r.frame(1);
      r.panel.onMessage({ source: 'chrome', sessionId: 'conv', type: 'state', state: { sequence: 5, tabId: 'H', agentTabId: 'Z', pinnedTabId: 'H', list: [{ tabId: 'H', windowId: 7, title: 'other' }, { tabId: 'Z', windowId: 7, title: 'ai' }] } });
      const pins = () => r.commands.filter(([name]) => name === 'chromePinWindow');
      await r.panel.openAiTab('conv', { tabId: 'A' });
      t.ok('カードのタブが閉じていたら、固定を外して AI のタブを映す', pins().length === 1 && pins()[0][1].tabId === null, JSON.stringify(pins()));
    }

    // 映し始める前に押した（開始待ち）: 映し始めるまでにタブが閉じていたら固定せず、無ければそのタブを固定する
    {
      const r = rig();
      r.windows.apply({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
      await r.panel.openAiTab('conv', { tabId: 'A' });
      await flush();
      const pins = () => r.commands.filter(([name]) => name === 'chromePinWindow');
      t.ok('開いた直後の「画面を開く」は、映し始めてからカードのタブを固定する', pins().length === 1 && pins()[0][1].tabId === 'A', JSON.stringify(pins()));
    }

    // 窓が閉じても、タブ列とアドレスバーから開き直せるので、パネルは残る（PC もリモートも）
    {
      const r = rig();
      r.windows.apply({ sessionId: 'conv', windows: 1, windowIds: [7], currentWindowId: 7 });
      r.panel.open();
      await flush();
      r.frame(1);
      r.panel.windowEvent({ sessionId: 'conv', windows: 0 });
      t.ok('窓が閉じても、パネルは残り、閉じた表示になる', r.panel.isOpen() === true);
    }
  } finally {
    globalThis.requestAnimationFrame = old.raf; N.prototype.getBoundingClientRect = old.rect; N.prototype.toggleAttribute = old.toggle;
    if (old.window === undefined) delete globalThis.window; else globalThis.window = old.window;
  }
}
