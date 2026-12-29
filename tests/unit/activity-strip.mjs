import { keepProps } from '../lib/keep-props.mjs';
// 稼働表示（web/client.mjs の activity）は会話の筋の末尾の節。入力欄の上の帯（#contextStrip）には入れない。
// 帯は作業ボタン・文脈・使用量だけで出し入れし、稼働表示の有無で変えない。
import { withReactHistory } from '../lib/history-react.mjs';
import { conversationView } from '../lib/conversation-page.mjs';
import { el } from '../../web/dom.mjs';
import { createContextStrip } from '../../web/context-strip.mjs';
import { t as translate } from '../../web/i18n.mjs';
import { testRows } from '../lib/conversation-rows.mjs';

export const name = 'activity-strip';
export const title = '稼働表示は筋の末尾の節（弧・衛星）。入力欄の上の帯は作業とメーターだけで出し入れする';

export default withReactHistory(async function(t) {
  document.body.insertAdjacentHTML('beforeend', `<div id="contextStrip"><div id="contextMeterWrap"><button id="contextMeter"></button></div>
    <div id="contextMeterPop"></div><div id="contextStripStatus"></div>
    <button hidden id="usageChip"></button><div hidden id="workEntry"></div></div>`);
  const get = id => document.getElementById(id);
  const strip = get('contextStrip'), usageChip = get('usageChip'), workEntry = get('workEntry');
  const state = { current: 's' };
  const restore = keepProps(globalThis, ['matchMedia', 'ResizeObserver']);
  globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
  globalThis.ResizeObserver = class { observe() {} };
  try {
    checkStrip(t, state, strip, usageChip, workEntry);
  } finally {
    restore();
  }
});

function checkStrip(t, state, strip, usageChip, workEntry) {
  let narrow = true, live = 0, running = true, behind = null;
  const stripApi = createContextStrip({ state, isNarrow: () => narrow, currentRow: testRows(state).current });
  const { syncStripVisible } = stripApi;
  const paintContextStrip = () => stripApi.paintContextStrip(false);
  const { view, thread } = conversationView('main', {
    isBusy: () => true, isRunning: () => running, behind: () => behind,
    turnStart: () => 1, backgroundCounts: () => ({ live }), onActivity: syncStripVisible,
  });
  const { activity: a, runningTools } = view.liveTurn;
  const say = text => view.append(el('div', 'm ai', text));

  say('こんにちは');
  syncStripVisible();
  t.ok('スマホで表示対象がなければ帯を隠す', strip.hidden);
  a.show('working');
  const first = a.el, row = first.closest('.mw');
  t.ok('稼働表示は筋（#thread）の最後の子の節で、帯には入れない',
    row.parentNode === thread && thread.lastChild === row && row.classList.contains('activity'));
  t.ok('待ちだけでは帯を出さない（帯は稼働表示に左右されない）', strip.hidden);
  t.ok('節の点は溝が描き、印・文言・経過は本文の列に並ぶ',
    row.children[0].className === 'mw-gutter' && row.children[0].children.length === 0 &&
    [...first.children].map(c => c.className).join(' ') === 'activity-tip txt el');
  t.ok('走っている間は弧（270° の道 1 本）', first.querySelector('.activity-tip').children[0]?.getAttribute("class") === 'run' &&
    first.querySelectorAll('path').length === 1 && first.querySelectorAll('circle').length === 0);
  t.ok('点滅するドット・帯の印は使わない', !first.querySelector('.wait-dot') && !first.querySelector('.wait-mark') && !row.querySelector('.wait-band'));
  say('次の発言');
  t.ok('新しい発言は稼働表示の手前に入り、稼働表示は末尾のまま', thread.lastChild === row && [...thread.children].at(-2).querySelector('.m').textContent === '次の発言');

  behind = { n: 2, label: 'waiting for children' };
  a.sync();
  t.ok('裏の結果待ちは同じ行のまま衛星（点 2 個）に替わる', a.el === first && first.querySelector('.txt').textContent === behind.label &&
    first.querySelector('.activity-tip').children[0]?.getAttribute("class") === 'run sat' && first.querySelectorAll('circle').length === 2);
  behind = { n: 5, label: 'waiting for children' };
  a.sync();
  t.ok('衛星の点は 3 個まで', first.querySelectorAll('circle').length === 3);

  workEntry.hidden = false;
  syncStripVisible();
  t.ok('作業があれば帯を出す', !strip.hidden);
  a.hide();
  t.ok('待ちが消えれば筋から節を外し、作業のある帯は残す', ![...thread.children].some(c => c.classList?.contains('activity')) && !strip.hidden && a.timer === null);
  workEntry.hidden = true;
  syncStripVisible();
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
  syncStripVisible();
  t.ok('PCでも何も無ければ帯を隠す', strip.hidden);

  behind = { n: 2, label: 'waiting for children' };
  runningTools.cards.add(el("div"));
  a.show('writing');
  t.ok('親のツール行は子の待ちより優先し、汎用表示を重ねない', a.behind === null && a.el.classList.contains('tools-active') && [...a.el.children].includes(runningTools.el));
  a.show('thinking');
  t.ok('本文や思考が続いても同じ末尾とツールの入れ物を保つ', [...a.el.children].includes(runningTools.el) && a.text === 'thinking');
  runningTools.cards.clear();
  running = false;
  for (const label of [translate('activity.waitingApproval'), translate('activity.waitingAnswer'), translate('activity.waitingChrome')]) {
    a.show(label);
    t.ok(`${label}: 親のターンが終わっていても子を待つ衛星 2 個を残す`,
      a.el.querySelectorAll('circle').length === 2 && a.shape === 'sat:2');
    a.afterPermission();
    a.sync();
    t.ok(`${label}: 答えた後は裏の作業待ちに戻り、同期しても衛星を保つ`,
      a.text === translate('activity.waitingBackground') && a.el.querySelector('.txt').textContent === behind.label && a.shape === 'sat:2');
  }
  a.show(translate('activity.waitingApproval'));
  a.afterPermission(undefined, { suspend: true });
  t.ok('行内の承認に答えた後も、親が終了していれば子を待つ衛星に戻す',
    a.text === translate('activity.waitingBackground') && a.shape === 'sat:2');
  running = true;
  a.show(translate('activity.waitingApproval'));
  a.suspend();
  t.ok('子を待つ親の承認カードがツール行を使っても衛星を残す', a.shape === 'sat:2');
  runningTools.cards.add(el("div"));
  a.afterPermission(translate('activity.runningTool'));
  t.ok('親のツールが 1 本でも走れば衛星を出さず弧に戻す',
    a.behind === null && a.shape === 'run' && a.el.querySelectorAll('circle').length === 0);
  runningTools.cards.clear();
  behind = null;
  for (const label of [translate('activity.waitingApproval'), translate('activity.waitingAnswer'), translate('activity.waitingChrome')]) {
    a.show(label);
    t.ok(`${label}: 親自身の承認・回答・操作待ちは回る印を出さない`, a.shape === 'none' && a.el.querySelectorAll('.run').length === 0);
  }
  a.suspend();
  t.ok('親自身の承認カードが状態を語る間は稼働表示を外す', a.el === null);
  a.afterPermission(undefined, { suspend: true });
  t.ok('親自身の行内承認を許可しても汎用の稼働表示を重ねない', a.el === null);
  a.afterPermission();
  t.ok('親自身の回答後は実行中の弧に戻す', a.text === translate('activity.continuing') && a.shape === 'run');
  a.hide();
  behind = null; live = 1; running = false;
  a.show('background');
  t.ok('待てない端末だけなら動く印と時計を出さない', a.el.querySelectorAll('.run').length === 0 && a.el.querySelector('.el').hidden);
  a.suspend();
  t.ok('ツールが状態を伝える間は汎用の稼働表示を外す', a.el === null && ![...thread.children].some(c => c.classList?.contains('activity')));
  a.hide();
  view.dispose();
}
