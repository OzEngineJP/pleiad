// 稼働表示（web/client.mjs の activity）は会話の筋の末尾の節。入力欄の上の帯（#contextStrip）には入れない。
// 帯は作業ボタン・文脈・使用量だけで出し入れし、稼働表示の有無で変えない。
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import vm from 'node:vm';
import { N } from '../lib/dom-stub.mjs';
import { el } from '../../web/dom.mjs';
import { runMark, satMark } from '../../web/arc.mjs';
import { readLiveTurn, readConversationView, cutFunction } from '../lib/cut-source.mjs';

export const name = 'activity-strip';
export const title = '稼働表示は筋の末尾の節（弧・衛星）。入力欄の上の帯は作業とメーターだけで出し入れする';

// dom-stub の matches は 1 つの class だけ。wrap が使う「.m.activity」「.m:not(.sys):not(.cont):not(.activity)」を読めるようにする
const matches = (node, sel) => sel.split(',').some(one => {
  const not = [...one.matchAll(/:not\(\.([\w-]+)\)/g)].map(m => m[1]);
  const has = one.replace(/:not\([^)]*\)/g, '').split('.').filter(Boolean);
  const classes = node._classes?.() ?? [];
  return has.every(c => classes.includes(c)) && not.every(c => !classes.includes(c));
});

// この試験は帯の表示条件を検査する。React で描く文言はブラウザー試験で検査する。
async function contextStripModule() {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../../web/context-strip.mjs', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false,
    plugins: [{ name: 'unused-context-meter', setup(build) {
      build.onResolve({ filter: /generated\/react\.mjs$/ }, () => ({ path: 'meter', namespace: 'stub' }));
      build.onLoad({ filter: /meter/, namespace: 'stub' }, () => ({
        contents: 'export function mountContextMeterMenu() {} export function mountContextStripMeter() {} export function mountContextStripStatus() { return () => {}; }',
      }));
    } }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

export default async function(t) {
  const viewSrc = readConversationView();   // wrap・place・append の本体は web/conversation-view.mjs（-5）
  const cutView = name => cutFunction(viewSrc, name);
  const liveSrc = readLiveTurn();   // 稼働表示の本体は web/live-turn.mjs（-3）
  const actor = liveSrc.slice(liveSrc.indexOf('const activity = {'), liveSrc.indexOf('// ---------------------------------------------------------------- thinking'));
  const thread = new N('div');
  const dom = new JSDOM(`<div id="contextStrip"><div id="contextMeterWrap"><button id="contextMeter"></button></div>
    <div id="contextMeterPop"></div><div id="contextStripStatus"></div>
    <button hidden id="usageChip"></button><div hidden id="workEntry"></div></div>`);
  const { createContextStrip } = await contextStripModule();
  const get = id => dom.window.document.getElementById(id);
  const strip = get('contextStrip'), usageChip = get('usageChip'), workEntry = get('workEntry');
  const state = { current: 's' };
  let narrow = true, live = 0, running = true, behind = null;
  const globals = { document: dom.window.document, Event: dom.window.Event,
    matchMedia: () => ({ matches: false, addEventListener() {} }), ResizeObserver: class { observe() {} } };
  const withDom = run => {
    const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    try {
      for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
      return run();
    } finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
      }
    }
  };
  const contextStrip = withDom(() => createContextStrip({ state, isNarrow: () => narrow }));
  const syncStripVisible = () => withDom(contextStrip.syncStripVisible);
  const paintContextStrip = () => withDom(() => contextStrip.paintContextStrip(false));
  const timers = new Set();
  const connected = node => { for (let x = node; x; x = x.parent) if (x === thread || x === strip) return true; return false; };
  const make = (...args) => {
    const node = el(...args);
    node.matches = sel => matches(node, sel);
    node.closest = sel => { for (let x = node; x; x = x.parent) if (x.matches?.(sel)) return x; return null; };
    Object.defineProperty(node, 'isConnected', { get: () => connected(node) });
    return node;
  };
  const ctx = vm.createContext({ el: make, runMark, satMark, t: key => key, thread, log: {},
    runningTools: { size: 0, clear() {}, el: new N("div") }, matchMedia: () => ({ matches: true }),
    historyPane: { painting: false, paintBefore: null }, replaying: false, atBottom: () => false, isBusy: () => true,
    get liveTurn() { return { activity: ctx.activity }; },
    painting: () => false, replaying: () => false,   // live-turn.mjs は client の変数を直に読まず、この 2 つで聞く
    Date, setTimeout, clearTimeout, setInterval: fn => { timers.add(fn); return fn; }, clearInterval: fn => timers.delete(fn),
    turnStartHere: () => 1, behindHere: () => behind, stoppingHere: () => false,
    isRunningHere: () => running, backgroundCounts: () => ({ live }), relayoutBranches() {},
    // live-turn.mjs が受ける hooks の名前（client の関数へ通す）
    turnStart: () => 1, behind: () => behind, stopping: () => false, isRunning: () => running, relayout() {},
    toolCards: new Map(), placeRow: (node, key) => ctx.append(node, key), onActivity() { ctx.syncStripVisible(); },
    ACTIVITY_LABEL: { running: 'working' }, clock: String, state: { bundle: null, busy: true }, syncStripVisible,
    syncWorkEntry: syncStripVisible,
    // 動きの口（motion.mjs・shown-state.mjs）の身代わり: DOM の無い環境では、その場で hidden を替えるだけ
    show: node => { node.hidden = false; }, setShownOnChange: (node, on) => { node.hidden = !on; },
  });
  vm.runInContext(`const pinned = new Set();\n${cutView('firstPinned')}\n${cutView('wrap')}\n${cutView('place')}\n${cutView('append')}\n${actor}\nthis.activity = activity;`, ctx);
  const a = ctx.activity;
  const say = text => { const m = make('div', 'm ai'); m.textContent = text; ctx.append(m); return m; };

  say('こんにちは');
  ctx.syncStripVisible();
  t.ok('スマホで表示対象がなければ帯を隠す', strip.hidden);
  a.show('working');
  const first = a.el, row = first.closest('.mw');
  t.ok('稼働表示は筋（#thread）の最後の子の節で、帯には入れない',
    row.parent === thread && thread.lastChild === row && row.classList.contains('activity'));
  t.ok('待ちだけでは帯を出さない（帯は稼働表示に左右されない）', strip.hidden);
  t.ok('節の点は溝が描き、印・文言・経過は本文の列に並ぶ',
    row.children[0].className === 'mw-gutter' && row.children[0].children.length === 0 &&
    first.children.map(c => c.className).join(' ') === 'activity-tip txt el');
  t.ok('走っている間は弧（270° の道 1 本）', first.querySelector('.activity-tip').children[0]?.className === 'run' &&
    first.querySelectorAll('path').length === 1 && first.querySelectorAll('circle').length === 0);
  t.ok('点滅するドット・帯の印は使わない', !first.querySelector('.wait-dot') && !first.querySelector('.wait-mark') && !row.querySelector('.wait-band'));
  say('次の発言');
  t.ok('新しい発言は稼働表示の手前に入り、稼働表示は末尾のまま', thread.lastChild === row && thread.children.at(-2).querySelector('.m').textContent === '次の発言');

  behind = { n: 2, label: 'waiting for children' };
  a.sync();
  t.ok('裏の結果待ちは同じ行のまま衛星（点 2 個）に替わる', a.el === first && first.querySelector('.txt').textContent === behind.label &&
    first.querySelector('.activity-tip').children[0]?.className === 'run sat' && first.querySelectorAll('circle').length === 2);
  behind = { n: 5, label: 'waiting for children' };
  a.sync();
  t.ok('衛星の点は 3 個まで', first.querySelectorAll('circle').length === 3);

  workEntry.hidden = false;
  ctx.syncStripVisible();
  t.ok('作業があれば帯を出す', !strip.hidden);
  a.hide();
  t.ok('待ちが消えれば筋から節を外し、作業のある帯は残す', !thread.children.some(c => c.classList?.contains('activity')) && !strip.hidden && timers.size === 0);
  workEntry.hidden = true;
  ctx.syncStripVisible();
  t.ok('作業もなくなれば帯を隠す', strip.hidden);
  narrow = false; state.rebuildPhase = { phase: 'start' };
  paintContextStrip();
  t.ok('記録からの組み立て中は帯を出さない（動く印は会話の中の区切りの位置だけ）', strip.hidden);
  state.rebuildPhase = null; state.compactionPhase = { phase: 'start' };
  paintContextStrip();
  t.ok('PCでは文脈だけの帯を残す', !strip.hidden);
  state.compactionPhase = null; usageChip.hidden = false;
  paintContextStrip();
  t.ok('PCでは使用量だけの帯も残す', !strip.hidden);
  usageChip.hidden = true;
  ctx.syncStripVisible();
  t.ok('PCでも何も無ければ帯を隠す', strip.hidden);

  behind = { n: 2, label: 'waiting for children' };
  ctx.runningTools.size = 1;
  a.show('writing');
  t.ok('親のツール行は子の待ちより優先し、汎用表示を重ねない', a.behind === null && a.el.classList.contains('tools-active') && a.el.children.includes(ctx.runningTools.el));
  a.show('thinking');
  t.ok('本文や思考が続いても同じ末尾とツールの入れ物を保つ', a.el.children.includes(ctx.runningTools.el) && a.text === 'thinking');
  ctx.runningTools.size = 0;
  running = false;
  for (const label of ['activity.waitingApproval', 'activity.waitingAnswer', 'activity.waitingChrome']) {
    a.show(label);
    t.ok(`${label}: 親のターンが終わっていても子を待つ衛星 2 個を残す`,
      a.el.querySelectorAll('circle').length === 2 && a.shape === 'sat:2');
    a.afterPermission();
    a.sync();
    t.ok(`${label}: 答えた後は裏の作業待ちに戻り、同期しても衛星を保つ`,
      a.text === 'activity.waitingBackground' && a.el.querySelector('.txt').textContent === behind.label && a.shape === 'sat:2');
  }
  a.show('activity.waitingApproval');
  a.afterPermission(undefined, { suspend: true });
  t.ok('行内の承認に答えた後も、親が終了していれば子を待つ衛星に戻す',
    a.text === 'activity.waitingBackground' && a.shape === 'sat:2');
  running = true;
  a.show('activity.waitingApproval');
  a.suspend();
  t.ok('子を待つ親の承認カードがツール行を使っても衛星を残す', a.shape === 'sat:2');
  ctx.runningTools.size = 1;
  a.afterPermission('activity.runningTool');
  t.ok('親のツールが 1 本でも走れば衛星を出さず弧に戻す',
    a.behind === null && a.shape === 'run' && a.el.querySelectorAll('circle').length === 0);
  ctx.runningTools.size = 0;
  behind = null;
  for (const label of ['activity.waitingApproval', 'activity.waitingAnswer', 'activity.waitingChrome']) {
    a.show(label);
    t.ok(`${label}: 親自身の承認・回答・操作待ちは回る印を出さない`, a.shape === 'none' && a.el.querySelectorAll('.run').length === 0);
  }
  a.suspend();
  t.ok('親自身の承認カードが状態を語る間は稼働表示を外す', a.el === null);
  a.afterPermission(undefined, { suspend: true });
  t.ok('親自身の行内承認を許可しても汎用の稼働表示を重ねない', a.el === null);
  a.afterPermission();
  t.ok('親自身の回答後は実行中の弧に戻す', a.text === 'activity.continuing' && a.shape === 'run');
  a.hide();
  behind = null; live = 1; running = false;
  a.show('background');
  t.ok('待てない端末だけなら動く印と時計を出さない', a.el.querySelectorAll('.run').length === 0 && a.el.querySelector('.el').hidden);
  a.suspend();
  t.ok('ツールが状態を伝える間は汎用の稼働表示を外す', a.el === null && !thread.children.some(c => c.classList?.contains('activity')));
  a.hide();
}
