import assert from 'node:assert/strict';
import { setLanguage } from '../../web/i18n.mjs';
import { N } from '../lib/dom-stub.mjs';

export const name = 'conversation-toc-instances';
export const title = "会話と作業ダイアログの目次を独立して開く";

/** 目次が触る分だけ足した要素 */
class TN extends N {
  inert = false;
  focus() { TN.focused = this; }
  select() {}
  getClientRects() { return [{}]; }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }; }
  closest() { return null; }
  get parentElement() { return this.parent; }
}


export default async function (t) {
  await setLanguage('ja');
  const saved = {};
  for (const k of ['document', 'MutationObserver', 'IntersectionObserver', 'NodeFilter', 'requestAnimationFrame', 'cancelAnimationFrame', 'getSelection']) saved[k] = globalThis[k];
  const docEvents = {};
  const body = new TN('body'), main = new TN('main'), sidebar = new TN('aside');
  globalThis.document = {
    createElement: (tag) => new TN(tag), createElementNS: (_ns, tag) => new TN(tag),
    createDocumentFragment: () => new TN('fragment'),
    body, activeElement: null, hidden: false, documentElement: new TN('html'),
    querySelector: (sel) => (sel === 'body > main' ? main : null),
    getElementById: (id) => (id === 'sidebar' ? sidebar : null),
    addEventListener: type => { (docEvents[type] ??= []).push(type); },
  };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};
  try {
    const { createConversationToc } = await import('../../web/conversation-toc.mjs');
    const listeners = new Set();
    const narrow = {
      matches: true,
      addEventListener(_type, listener) { listeners.add(listener); },
      removeEventListener(_type, listener) { listeners.delete(listener); },
    };   // 狭い画面: 下からのシート
    const preview = { openPanel() {}, close() {}, panelOpen: () => false };
    let navCalls = 0;
    const nav = { turns: () => { navCalls++; return []; }, turnInfo: () => ({ plain: '', pieces: [], at: '' }), currentIndex: () => -1, goTo() {}, scrollToRow() {}, onUpdate() {} };

    const sheets = new Map();
    function openSheetFor(scope) {
      return (body, input, opener, title, label, close) => {
        assert.ok(body.contains(input));
        assert.ok(title);
        assert.ok(label);
        assert.ok(!sheets.has(scope));
        sheets.set(scope, { opener, close });
        return () => sheets.delete(scope);
      };
    }
    let disposed = 0;
    const createRows = () => Object.assign(() => {}, { dispose: () => { disposed++; } });
    const opener = new TN('button');
    let dialogThread = new TN('div');
    const mainToc = createConversationToc({ thread: new TN('div'), log: new TN('div'), nav, preview, narrow,
      openSheet: openSheetFor('main'), createRows });
    const dialogToc = createConversationToc({ thread: () => dialogThread, log: new TN('div'), nav, preview, narrow,
      openSheet: openSheetFor('work'), createRows });

    mainToc.open(opener);
    dialogToc.open();
    assert.equal(sheets.get('main').opener, opener);
    assert.equal(sheets.size, 2);
    assert.equal(docEvents.keydown, undefined);
    sheets.get('work').close();
    assert.equal(dialogToc.isOpen(), false);
    assert.equal(mainToc.isOpen(), true);
    mainToc.reset();
    assert.equal(mainToc.isOpen(), false);
    assert.equal(sheets.size, 0);
    t.ok('Screen controllers open and dispose their own dialog', true);

    dialogThread = null;
    navCalls = 0;
    dialogToc.open();
    assert.equal(navCalls, 0);
    dialogToc.reset();
    assert.equal(sheets.size, 0);
    t.ok('An unopened child conversation has no turns to read', true);
    mainToc.dispose();
    dialogToc.dispose();
    t.ok('Disposing both tables of contents releases their media listeners', listeners.size === 0);
    t.ok('Disposing both tables of contents releases their row presentations', disposed === 2);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
}
