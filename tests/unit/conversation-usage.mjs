import assert from 'node:assert/strict';
import { N } from '../lib/dom-stub.mjs';
import { contextMetrics, conversationMenuItems, menuMeter } from '../../web/conversation-usage.mjs';
import { setupHeaderUsage } from '../../web/header-usage.mjs';

export const name = 'conversation-usage';
export const title = 'スマホの会話: メニューの入口・アイコン・バーと圧縮の情報';
export default async function(t) {
  const previous = globalThis.document, previousWindow = globalThis.window, previousMedia = globalThis.matchMedia;
  const pagehide = [];
  globalThis.document = { createElement: tag => new N(tag), createElementNS: (_ns, tag) => new N(tag) };
  try {
    const options = Object.fromEntries(['todo', 'plugins', 'git', 'browser', 'usage', 'compact', 'copy'].map(label => [label, { label }]));
    const items = conversationMenuItems(options);
    assert.deepEqual(items.map(item => item.label), Object.keys(options));
    for (const item of items) {
      assert.equal(item.icon.tagName, 'SVG');
      assert.equal(item.icon.getAttribute('aria-hidden'), 'true');
      assert.ok(item.icon.children.length);
    }
    assert.deepEqual(conversationMenuItems({ ...options, todo: false, plugins: false, git: false, browser: false }).map(item => item.label), ['usage', 'compact', 'copy']);
    t.ok('利用可能な入口だけを順に並べ、全行に線画のアイコンを付ける', true);

    assert.equal(menuMeter(null), null);
    assert.equal(menuMeter(NaN), null);
    assert.equal(menuMeter(73).querySelector('i').style.width, '73%');
    assert.equal(menuMeter(140).querySelector('i').style.width, '100%');
    assert.ok(menuMeter(99.6).textContent.includes('99%'), 'a quota below its limit must not read 100%');
    const info = { usage: { usedTokens: 60000, windowTokens: 200000 }, auto: { enabled: true, minTokens: 150000 }, compact: true, session: {} };
    assert.equal(contextMetrics(info).percent, 30);
    assert.equal(contextMetrics(info).remaining, 90000);
    assert.equal(contextMetrics({ ...info, session: { autoCompactionOff: true } }).remaining, null);
    assert.equal(contextMetrics({ ...info, compact: false }).remaining, null);
    assert.equal(contextMetrics({ ...info, usage: { usedTokens: 0, windowTokens: 0 } }).percent, null);
    assert.equal(contextMetrics({ ...info, usage: null }).percent, null);
    assert.equal(contextMetrics({ ...info, usage: { usedTokens: 170000, windowTokens: 200000 } }).remaining, 0);
    t.ok('文脈の率と自動圧縮までの残りを分け、値が不明な棒は出さない', true);
    const doc = globalThis.document;
    const events = new EventTarget();
    doc.body = new N('body'); doc.documentElement = { clientWidth: 390 };
    doc.addEventListener = events.addEventListener.bind(events);
    doc.removeEventListener = events.removeEventListener.bind(events);
    doc.removeEventListener = events.removeEventListener.bind(events);
    doc.createElement = tag => {
      const node = new N(tag);
      if (tag === 'dialog') {
        Object.defineProperty(node, 'open', { value: false, writable: true });
        node.showModal = () => { node.open = true; };
        node.close = () => { node.open = false; node.dispatchEvent(new Event('close')); };
      }
      return node;
    };
    globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
    globalThis.window = { addEventListener: (name, fn) => { if (name === 'pagehide') pagehide.push(fn); },
      removeEventListener: (name, fn) => { if (name === 'pagehide' && pagehide.includes(fn)) pagehide.splice(pagehide.indexOf(fn), 1); } };
    const chip = new N('button'), pop = new N('div'); pop.hidden = true;
    const callbacks = [];
    const source = { onResult: fn => callbacks.push(fn), onState() {}, state: () => ({}),
      async load(backend) {
        const result = { label: backend, quota: { windows: [{ label: 'window', usedPercent: backend === 'current' ? 38 : 81 }] } };
        callbacks.forEach(fn => fn(backend, result)); return result;
      } };
    source.ensure = source.load;
    const ui = setupHeaderUsage({ $: id => id === 'usageChip' ? chip : pop, source,
      getBackends: () => [{ id: 'current' }, { id: 'other' }], openSettings() {} });
    ui.show({ backend: 'current' }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(ui.currentPercent(), 38, 'other agent usage must not replace current usage');
    ui.open();
    assert.ok(doc.body.querySelector('.conversation-sheet'));
    assert.equal(pop.querySelector('.conversation-context'), null);
    assert.equal(pop.querySelector('.usage-other-agents').hasAttribute('open'), false);
    assert.equal(pop.querySelector('.usage-other-agents').querySelectorAll('.usage-agent').length, 1);
    assert.equal(pop.querySelectorAll('.conversation-graph').length, 0);
    assert.ok(pop.querySelector('.usage-other-agents').textContent.includes('81%'));
    const outside = new Event('pointerdown', { cancelable: true });
    events.dispatchEvent(outside);
    assert.equal(outside.defaultPrevented, true);
    assert.equal(pop.hidden, true);
    assert.equal(pop.getAttribute('role'), 'dialog');
    t.ok('スマホの使用量シートは使用枠だけを出し（コンテキストは別のシート）、他のエージェントを畳む。PC用の役割に戻して閉じる', true);
  } finally {
    [...pagehide].forEach(stop => stop());
    globalThis.document = previous; globalThis.window = previousWindow; globalThis.matchMedia = previousMedia;
  }
}
