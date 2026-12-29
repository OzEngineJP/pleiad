// 止まっている会話でチップを替えて（予約）から送ると、入力欄の上の帯（#nextSettings）が一瞬出ないこと。
// 再現（temporary/investigations/send-status-flash）と同じ順: 止まっている間は帯が無い → 予約を消す知らせ
// → 取り直し（refresh）が戻る前に「走っている」が帯を描く。Node に DOM は無いので、hidden の代入が
// attributeFilter: ['hidden'] の MutationObserver へ届く要素で、帯が見えたかを記録する。
import { N } from '../lib/dom-stub.mjs';
import { mountMainSessionSettings } from '../../web/ui/data/session-settings.mjs';
import { createClientSessionList, createSessionListSync } from '../../web/session-list-sync.mjs';
import { createClientTaskCards } from '../../web/task-cards.mjs';
import { createClientInterrupt } from '../../web/interrupt.mjs';
import { testRows } from '../lib/conversation-rows.mjs';

export const name = 'send-status-flash';
export const title = '止まっている会話から送った瞬間に、予約の帯が一瞬も出ない';

class MutationObserver {
  constructor(callback) { this.callback = callback; }
  observe(target, options = {}) {
    (target._mo ??= []).push({ obs: this, filter: options.attributeFilter ?? null, attributes: options.attributes !== false });
  }
  disconnect() {}
}

/** hidden の変化だけを属性の変更として知らせる（ブラウザーの hidden 属性と同じ観察） */
function bindHidden(node, initial = true) {
  let value = Boolean(initial);
  if (value) node.setAttribute('hidden', '');
  Object.defineProperty(node, 'hidden', {
    configurable: true,
    get() { return value; },
    set(next) {
      const on = Boolean(next);
      if (on === value) return;
      value = on;
      if (on) node.setAttribute('hidden', '');
      else node.removeAttribute('hidden');
      const record = { type: 'attributes', attributeName: 'hidden', target: node };
      for (const reg of node._mo ?? []) {
        if (!reg.attributes || (reg.filter && !reg.filter.includes('hidden'))) continue;
        reg.obs.callback([record], reg.obs);
      }
    },
  });
  return node;
}

const reservation = () => ({
  backend: 'codex', model: 'new-model', effort: 'high', mode: 'plan', cwd: 'D:/other', account: 'acc-2', endpoint: 'ep-2',
});
const row = (id, extra = {}) => ({
  id, backend: 'claude', model: 'old-model', effort: 'low', mode: 'default', cwd: 'D:/work',
  claudeAccount: 'acc-1', compatEndpoint: 'ep-1', nextSettings: reservation(), ...extra,
});

export default async function (t) {
  const seen = [];
  const syncs = [];
  const notice = bindHidden(new N('div'), true);
  notice.append(new N('b'));
  const behind = bindHidden(new N('div'), true);
  const apply = bindHidden(new N('button'), true);
  const text = new N('div');
  const cancel = new N('button');
  const nodes = new Map([
    ['nextSettings', notice],
    ['nextSettingsBehind', behind],
    ['nextSettingsText', text],
    ['nextHandoff', new N('div')],
    ['cancelSettings', cancel],
    ['applySettings', apply],
    ['settingsError', new N('div')],
  ]);
  new MutationObserver((records) => {
    for (const record of records) if (record.attributeName === 'hidden') seen.push(record.target.hidden);
  }).observe(notice, { attributes: true, attributeFilter: ['hidden'] });

  const state = {
    current: 's1', sessions: [], runningIds: new Set(), submitting: false, work: { turns: [] },
    models: {}, modes: {}, backends: [], draft: {},
  };
  // web/dom.mjs と session-settings.mjs は実物を使うので、最小の document だけを用意する（要素はこのファイルの N）
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: (tag) => new N(tag),
    createElementNS: (_ns, tag) => new N(tag),
    createTextNode: (value) => ({ textContent: String(value), outerHTML: String(value), shown: String(value), children: [], parent: null, dataset: {}, matches: () => false, remove() {} }),
  };
  try {
  const list = createSessionListSync();
  const taskCards = createClientTaskCards({ state });
  const interrupt = createClientInterrupt({ state });
  const listPorts = {
    list, state,
    sidebarActions: {}, titleSaves: {}, sidebarWrites: {}, turnSettings: {}, renameHandoffCards: () => {},
    syncSettingsHold: () => {}, readCompletions: { fromSessions: () => {} }, composerWait: { mode: null, idle() {}, release() {}, hold() {} },
    $: (id) => nodes.get(id), listLoaded: {}, renderSessions: () => {}, syncTopbar: async () => {}, panels: { refreshPreviewConfirmation() {} },
    loadBackends: () => {}, applyRunning: () => {}, inputSettings: { receivePrefs() {} }, autoCompactionSettings: { receivePrefs() {} },
    browserSettings: { receivePrefs() {} }, deviceSettings: { receivePrefs() {} },
  };
  const sessionList = createClientSessionList(listPorts);
  const ports = {
    transport: { request: async () => ({}), generation: 0 },
    state, conversationRows: testRows(state),
    composerWait: listPorts.composerWait,
    $: (id) => nodes.get(id),
    labelOf: (id) => id,
    worktreeNextText: () => null,
    capsOf: () => ({}),
    conversationRequests: { applyTurnSettingsNow: async () => {} },
    syncTopbar: () => { syncs.push(structuredClone(state.sessions.find(s => s.id === state.current))); return Promise.resolve(); },
    syncWorkResume: () => {},
    applySessionListDelta: sessionList.applySessionListDelta,
    shellComposer: { sync: () => {} },
    paintWorktreeLines: () => {},
    scheduleSessionPaint: () => {},
    controls: { paint() {} },
    belongsHere: taskCards.belongsHere,
    isRunningHere: interrupt.isRunningHere,
    compatEndpoints: { get: () => null },
    endpointLabel: (id) => id,
    accountLabel: (id) => id,
    refresh: () => new Promise(() => {}),
  };
  const settings = mountMainSessionSettings(ports);
  const paintSettingsNotice = () => settings.paintSettingsNotice();
  const receiveNextSettings = (event) => settings.receiveNextSettings(event);

  function begin(session, { running = false, phase = null } = {}) {
    state.current = session.id;
    state.sessions = [session];
    state.runningIds = running ? new Set([session.id]) : new Set();
    state.submitting = false;
    state.work = { turns: phase ? [{ sessionId: session.id, phase }] : [] };
    apply.hidden = true;
    behind.hidden = true;
    notice.hidden = true;
    paintSettingsNotice();
    seen.length = 0;
    syncs.length = 0;
  }

  // ---------------------------------------------------------------- 止まっている会話から送る（取り直しは戻さない）
  begin(row('s1'));
  t.ok('止まっている間は、予約があっても帯を出さない', notice.hidden === true && !seen.includes(false));
  receiveNextSettings({ type: "nextSettings", sessionId: "s1", nextSettings: null, applied: true });
  const clearedNow = state.sessions[0].nextSettings == null;
  state.runningIds.add('s1');
  state.work = { turns: [{ sessionId: 's1', phase: 'running' }] };
  paintSettingsNotice();
  t.ok('予約を消す知らせは、取り直しを待たずに行へ載る', clearedNow, JSON.stringify(state.sessions[0].nextSettings));
  // nextSettingsFields publishes the applied values before the chip refresh. Check
  // those values, rather than preventing the refresh needed after switching agents.
  const shown = syncs[0];
  t.ok('Applied settings refresh the chip once with the new agent and model, never the old values',
    syncs.length === 1 && shown?.nextSettings == null && shown.backend === 'codex'
    && shown.model === 'new-model' && shown.effort === 'high' && shown.mode === 'plan'
    && shown.cwd === 'D:/other' && shown.claudeAccount === 'acc-2' && shown.compatEndpoint === 'ep-2', JSON.stringify(syncs));
  t.ok('止まっている会話から送った瞬間、帯は一度も出ない', notice.hidden === true && !seen.includes(false), JSON.stringify(seen));

  // 新しい会話を作っている間に選んで、最初に送る（sendDraftSettings の予約が同じ知らせで消える）
  begin(row('s-new'));
  receiveNextSettings({ type: "nextSettings", sessionId: "s-new", nextSettings: null, applied: true });
  state.runningIds.add('s-new');
  state.work = { turns: [{ sessionId: 's-new', phase: 'running' }] };
  paintSettingsNotice();
  t.ok('新しい会話の最初の送信でも、帯は一度も出ない', notice.hidden === true && !seen.includes(false) && state.sessions[0].nextSettings == null, JSON.stringify(seen));

  // ---------------------------------------------------------------- チップ変更の取り直しが、送信より前に始まって後から届く
  begin(row('s1'));
  const snapshot = list.beginSnapshot();
  receiveNextSettings({ type: "nextSettings", sessionId: "s1", nextSettings: null, applied: true });
  state.sessions = snapshot.finish([row('s1')]);
  const stale = state.sessions[0];
  state.runningIds = new Set(['s1']);
  state.work = { turns: [{ sessionId: 's1', phase: 'running' }] };
  seen.length = 0;
  paintSettingsNotice();
  t.ok('書く前に始まった取り直しが後から届いても、帯は出ず、行は送った予約の値になる',
    notice.hidden === true && !seen.includes(false) && stale.nextSettings == null
    && stale.backend === 'codex' && stale.model === 'new-model' && stale.effort === 'high' && stale.mode === 'plan'
    && stale.cwd === 'D:/other' && stale.claudeAccount === 'acc-2' && stale.compatEndpoint === 'ep-2',
    JSON.stringify({ hidden: notice.hidden, seen, model: stale.model, next: stale.nextSettings, account: stale.claudeAccount, endpoint: stale.compatEndpoint }));
  const fresh = row('s1', {
    backend: 'codex', model: 'new-model', effort: 'high', mode: 'plan', cwd: 'D:/other',
    claudeAccount: 'acc-2', compatEndpoint: 'ep-2', nextSettings: null,
  });
  state.sessions = [fresh];
  state.sessions = list.beginSnapshot().finish([fresh]);
  t.ok('その後に始まった取り直しは、サーバーの一覧を正本にして控えを捨てる',
    state.sessions[0] === fresh && fresh.nextSettings == null && fresh.model === 'new-model');

  // ---------------------------------------------------------------- 取り消しは、消した予約を会話の値へ写さない
  begin(row('s1'));
  const cancelledSnapshot = list.beginSnapshot();
  receiveNextSettings({ type: "nextSettings", sessionId: "s1", nextSettings: null });
  state.sessions = cancelledSnapshot.finish([row('s1')]);
  const cancelled = state.sessions[0];
  state.runningIds = new Set(['s1']);
  state.work = { turns: [{ sessionId: 's1', phase: 'running' }] };
  seen.length = 0;
  paintSettingsNotice();
  t.ok('取り消しの後に古い取り直しが届いても、帯は出ず、行は予約の前の値のまま',
    notice.hidden === true && !seen.includes(false) && cancelled.nextSettings == null
    && cancelled.model === 'old-model' && cancelled.backend === 'claude' && cancelled.claudeAccount === 'acc-1' && cancelled.compatEndpoint === 'ep-1',
    JSON.stringify({ model: cancelled.model, next: cancelled.nextSettings, account: cancelled.claudeAccount }));

  // ---------------------------------------------------------------- Opus → Sonnet → Opus と選び直す（読み直しが重なっても Sonnet に戻らない）
  // Sonnet の予約を書いたあと Opus を選び直すと、サーバーは今の値に戻した予約を消す。これは効いて消えたのではないので applied は付かない。
  // そのあと書く前に始まった読み直しが Sonnet の予約のまま届いても、チップと行のモデルを Sonnet にしない。
  const sonnet = { backend: 'claude', model: 'sonnet' };
  begin(row('s1', { model: 'opus', nextSettings: null }));
  const overlapping = [list.beginSnapshot(), list.beginSnapshot()];
  receiveNextSettings({ type: "nextSettings", sessionId: "s1", nextSettings: sonnet });
  receiveNextSettings({ type: "nextSettings", sessionId: "s1", nextSettings: null });
  const rereads = overlapping.map(snapshot => snapshot.finish([row('s1', { model: 'opus', nextSettings: sonnet })])[0]);
  t.ok('Opus → Sonnet → Opus と選び、読み直しを重ねても、チップと行のモデルは一度も Sonnet に戻らない',
    rereads.every((r) => r.model === 'opus' && r.nextSettings == null), JSON.stringify(rereads.map((r) => ({ model: r.model, next: r.nextSettings }))));

  // ---------------------------------------------------------------- 走っている間の予約・worktree・裏の作業待ちは残す
  begin(row('s1', { nextSettings: null }), { running: true, phase: 'running' });
  receiveNextSettings({ type: "nextSettings", sessionId: "s1", nextSettings: reservation(), worktreePending: false });
  t.ok('走っている間に選んだ予約は、取り直しを待たずに帯へ出る', notice.hidden === false && seen.includes(false), JSON.stringify(seen));
  t.ok('［今すぐ変える］は、走っている間の予約で残る', apply.hidden === false);
  t.ok('予約の知らせはチップを描き直す', syncs.length === 1, JSON.stringify(syncs));

  begin(row('s1', { nextSettings: null, unsent: true, worktreePending: true }));
  t.ok('送信前の worktree の予定は、止まっていても帯に残る', notice.hidden === false && notice.classList.contains('wt-compact'));

  begin(row('s1'), { phase: 'waiting' });
  t.ok('裏の作業待ちの間は、帯と注記を残し、［今すぐ変える］は出さない',
    notice.hidden === false && behind.hidden === false && apply.hidden === true);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
}
