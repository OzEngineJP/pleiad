import assert from 'node:assert/strict';
import { N } from '../lib/dom-stub.mjs';
import { makeEnv } from '../lib/window-env.mjs';
import { loadReactView } from '../lib/load-react-view.mjs';
import { createRoot } from 'react-dom/client';
import { contextInfoOf, contextMetrics, conversationMenuItems, menuMeter } from '../../web/conversation-usage.mjs';
import { setupHeaderUsage } from '../../web/header-usage.mjs';
import { PHONE_PATH } from '../../web/voice/view.mjs';

export const name = 'conversation-usage';
export const title = 'スマホの会話: メニューの入口・アイコン・バーと圧縮の情報';
export default async function(t) {
  const shared = contextInfoOf({ usage: { used: 10 }, auto: { enabled: true, codex: { enabled: false } },
    backend: { idleCompaction: 'codex' }, session: 's1', compact: true, agent: 'Codex' });
  assert.equal(shared.auto.enabled, false, '接続先の自動圧縮が無ければ自動は無効');
  assert.equal(shared.scheduled, null);
  assert.equal(contextInfoOf({ auto: { enabled: true, codex: { enabled: true } }, backend: { idleCompaction: 'codex' } }).auto.enabled, true);
  t.ok('会話のコンテキストの情報は、チャットとスレッドで同じ組み立て（contextInfoOf）を使う', true);
  const previous = globalThis.document, previousWindow = globalThis.window, previousMedia = globalThis.matchMedia;
  let env, ui;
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

    // スマホの ⋮（検索あり）: 通話は ToDo の次。スレッドの ⋮ と同じ並び。入力欄に通話のボタンは無いので、ここが入口
    const phoneItems = conversationMenuItems({ ...options, phone: true, search: { label: 'search' }, call: { label: 'call' } });
    assert.deepEqual(phoneItems.map(item => item.label), ['search', 'browser', 'todo', 'call', 'plugins', 'git', 'usage', 'compact', 'copy']);
    const callIcon = phoneItems.find(item => item.label === 'call').icon;
    assert.equal(callIcon.getAttribute('class'), 'conversation-menu-icon');
    assert.deepEqual(callIcon.children.map(path => path.getAttribute('d')), [PHONE_PATH], 'the call row draws the header button\'s phone');
    assert.deepEqual(conversationMenuItems({ ...options, phone: true, search: { label: 'search' }, call: false }).map(item => item.label).includes('call'), false);
    // 一覧に載る前の新しい会話: 検索・ToDo・プラグイン・git・圧縮・コピーは無い。通話は残る（スマホの通話の入口は ⋮ だけ）
    const fresh = conversationMenuItems({ phone: true, search: false, todo: false, call: { label: 'call' }, plugins: false, git: false, browser: false, usage: { label: 'usage' }, compact: false, copy: false });
    assert.deepEqual(fresh.map(item => item.label), ['call', 'usage']);
    t.ok('スマホの ⋮ に通話を始める（ToDo の次。新しい会話でも出す。通話のボタンが隠れているときは出さない）', true);

    assert.equal(menuMeter(null), null);
    assert.equal(menuMeter(NaN), null);
    assert.equal(menuMeter(73).querySelector('i').style.width, '73%');
    assert.equal(menuMeter(140).querySelector('i').style.width, '100%');
    assert.ok(menuMeter(99.6).textContent.includes('99%'), 'a quota below its limit must not read 100%');
    const info = { usage: { usedTokens: 60000, windowTokens: 200000 }, auto: { enabled: true, minTokens: 150000 }, compact: true, session: {} };
    // 分母は「自動圧縮が始まる線」。選んでいなければモデルの長さ（bot は 500k）、選んでいればその線
    assert.equal(contextMetrics(info).percent, 30);
    assert.equal(contextMetrics(info).remaining, null);
    assert.equal(contextMetrics({ ...info, session: { contextLimit: 300000 } }).remaining, null);
    const bot = { ...info, session: { bot: true }, usage: { usedTokens: 60000, windowTokens: 1000000 } };
    assert.equal(contextMetrics(bot).remaining, 440000);
    assert.equal(contextMetrics({ ...bot, usage: { usedTokens: 60000, windowTokens: 128000 } }).remaining, null);
    // 既定の線 50 万より短いモデル（27 万）の bot は、分母がモデルの長さになる
    const short = contextMetrics({ ...bot, usage: { usedTokens: 60000, windowTokens: 270000 } });
    assert.deepEqual([short.line, short.remaining], [270000, null]);
    const chosen = contextMetrics({ ...info, session: { contextLimit: 150000 } });
    assert.equal(chosen.percent, 40);
    assert.equal(chosen.remaining, 90000);
    assert.equal(contextMetrics({ ...info, session: { contextLimit: 300000 } }).percent, 30, 'a line above the model length is capped at the model length');
    assert.equal(contextMetrics({ ...info, session: { autoCompactionOff: true } }).remaining, null);
    assert.equal(contextMetrics({ ...info, compact: false }).remaining, null);
    assert.equal(contextMetrics({ ...info, usage: { usedTokens: 0, windowTokens: 0 } }).percent, null);
    assert.equal(contextMetrics({ ...info, usage: null }).percent, null);
    assert.equal(contextMetrics({ ...info, session: { contextLimit: 150000 }, usage: { usedTokens: 170000, windowTokens: 200000 } }).remaining, 0);
    t.ok('文脈の率と自動圧縮までの残りを分け、値が不明な棒は出さない', true);
    const { mountHeaderUsage } = await loadReactView(new URL('../../web/ui/composer/HeaderUsage.tsx', import.meta.url));
    env = makeEnv({ width: 390 });
    const { window, document: doc } = env;
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new window.Event('close')); };
    globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
    const chip = doc.createElement('button'), pop = doc.createElement('div'); pop.hidden = true;
    doc.body.append(chip, pop);
    const callbacks = [];
    const source = { onResult: fn => callbacks.push(fn), onState() {}, state: () => ({}),
      async load(backend) {
        const result = { label: backend, quota: { windows: [{ label: 'window', usedPercent: backend === 'current' ? 38 : 81 }] } };
        callbacks.forEach(fn => fn(backend, result)); return result;
      } };
    source.ensure = source.load;
    ui = setupHeaderUsage({ $: id => id === 'usageChip' ? chip : pop, source, mount: (...hosts) => mountHeaderUsage(createRoot, ...hosts),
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
    const outside = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true });
    doc.body.dispatchEvent(outside);
    assert.equal(outside.defaultPrevented, true);
    assert.equal(pop.hidden, true);
    assert.equal(pop.getAttribute('role'), 'dialog');
    t.ok('スマホの使用量シートは使用枠だけを出し（コンテキストは別のシート）、他のエージェントを畳む。PC用の役割に戻して閉じる', true);
  } finally {
    ui?.dispose();
    if (env) await new Promise(resolve => setImmediate(resolve));
    env?.restore();
    globalThis.document = previous; globalThis.window = previousWindow; globalThis.matchMedia = previousMedia;
  }
}
