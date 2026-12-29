// 中断と再開の画面の部品（web/interrupt.mjs）。
// 三角の未読・既読、理由の文言、再開ボタンの出し方、更新で止めた会話の数え方、更新の確認に並べる作業、中断の進み。
import { groupMarkState, rowMarkState } from '../../web/sidebar-marks.mjs';
import { withReactHistory, historyBodies } from '../lib/history-react.mjs';
import { mountUpdateDraftFlush } from '../../web/ui/data/conversation-writes.mjs';
import { createClientRuntime } from '../../web/client-runtime.mjs';
import { createTurnPresentation } from '../../web/history/turn.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { JSDOM, VirtualConsole } from 'jsdom';
import desktopSwitch from '../../desktop/switch.cjs';
import { readFileSync } from 'node:fs';
import {
  createClientInterrupt, REASONS, reasonOf, isInterrupted, interruptUnread, interruptReadPoint, showsReasonInMeta, interruptLabel, interruptLineText,
  warnMark, pausedCount, resumeLabel, resumeNoteText, resumeVisible, updateInterrupted,
  limitLineNote, limitTime, versionReload, createResumeController, createResumeStrip,
} from '../../web/interrupt.mjs';
import { createMainSessionRouting } from '../../web/session-stream.mjs';
import { createClientWorkStatus } from '../../web/work-status.mjs';
import { createConversationSupportOperations } from '../../web/ui/data/conversation-support.mjs';
import { updateStopsOf, updateStopsLabel, updateProgress } from '../../web/ui/data/update-settings.mjs';
import { reloadForVersion } from '../../web/connection-status.mjs';
import { setReducedMotion } from '../../web/motion.mjs';
import { testRows } from '../lib/conversation-rows.mjs';

export const name = 'web-interrupt';
export const title = '中断と再開の画面: 三角の未読・理由の文言・再開ボタン・更新で止めた会話・更新の確認の作業一覧と進み';


export default async function (t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'ply-interrupt-'));
  let host, client, page;
  try {
    host = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake' } });
    client = await open(host);
    page = await JSDOM.fromURL(`http://127.0.0.1:${host.port}/?token=${host.token}`, {
      resources: 'usable', virtualConsole: new VirtualConsole(),
    });
    const { document: doc, getComputedStyle } = page.window;
    if (doc.readyState !== 'complete') await new Promise(resolve => page.window.addEventListener('load', resolve, { once: true }));
    const { version, build } = client.ready;
    t.ok('配信された画面と接続先の版とビルドが一致する', build !== undefined
      && doc.querySelector('meta[name=pleiad-build]')?.content === version + '+' + (build ?? ''));
    t.ok('配信画面には再開ボタン、補足、まとめて再開する欄がある',
      ['resume', 'resumeNote', 'resumeStripHost'].every(id => doc.getElementById(id)));
    t.ok('更新前に作業一覧の確認欄を出さない', !doc.getElementById('updatePromptWork') && !doc.getElementById('updateWork'));
    const mark = doc.createElement('span');
    doc.body.append(mark);
    mark.className = 'warn-mark';
    const unread = getComputedStyle(mark).color;
    mark.classList.add('read');
    const read = getComputedStyle(mark).color;
    t.ok('中断の三角は既読になると薄くなる', unread === 'var(--ink)' && read === 'var(--ink-weak)', [unread, read].join());
    const row = doc.createElement('div');
    const thread = doc.createElement('div');
    doc.body.append(thread);
    thread.append(row);
    row.className = 'mw';
    thread.id = 'thread';
    const visibility = () => getComputedStyle(row).contentVisibility;
    const main = visibility();
    const height = getComputedStyle(row).containIntrinsicSize;
    row.classList.add('height-ready');
    t.ok('高さが決まるまでは160pxを使い、決まれば省略しない', height === 'auto 160px' && visibility() !== 'auto', height);
    row.classList.remove('height-ready');
    thread.id = '';
    thread.className = 'thread bg-thread live-child';
    const child = visibility();
    thread.classList.remove('live-child');
    t.ok('主とライブの子だけ画面外の行を省く', main === 'auto' && child === 'auto' && visibility() !== 'auto', [main, child, visibility()].join());
  } finally {
    page?.window.close();
    client?.close();
    await host?.stop();
    await rm(dataDir, { recursive: true, force: true });
  }
  // ---- 状態と理由
  t.ok('interrupted が null なら中断ではない', !isInterrupted({ interrupted: null }) && !isInterrupted({}) && isInterrupted({ interrupted: { at: 1, reason: 'user' } }));
  t.ok('知らない理由・欠けた理由は user と読む', reasonOf({ reason: 'nope' }) === 'user' && reasonOf({}) === 'user' && reasonOf(null) === 'user' && reasonOf({ reason: 'update' }) === 'update');
  t.ok('更新・終了・再起動は行の 2 行目に理由の字も出す。自分の中断と接続切れは出さない',
    ['update', 'quit', 'restart'].every(r => showsReasonInMeta({ reason: r })) && !showsReasonInMeta({ reason: 'user' }) && !showsReasonInMeta({ reason: 'hostAway' }));
  t.ok('理由ごとの短い字（三角の title）', interruptLabel({ reason: 'user' }) === '中断' && interruptLabel({ reason: 'update' }) === '更新のため中断');
  t.ok('理由ごとの末尾の一行', interruptLineText({ reason: 'user' }) === '中断しました' && interruptLineText({ reason: 'update' }) === 'Pleiad の更新のため中断しました'
    && interruptLineText({ reason: 'restart' }) === 'Pleiad が再起動したため中断しました');

  // ---- 未読・既読（readAt はサーバーが completedAt までに丸める）
  const s = { id: 'a', completedAt: 1000, interrupted: { at: 1003, reason: 'user' } };
  t.ok('確認していなければ未読', interruptUnread(s, 0));
  t.ok('completedAt まで確認すれば既読（at が数 ms 後でも、丸められた readAt で既読になる）', !interruptUnread(s, 1000));
  t.ok('前の完了までしか確認していなければ未読', interruptUnread(s, 900));
  t.ok('中断でない会話は未読の三角を持たない', !interruptUnread({ completedAt: 5 }, 0));
  const restart = { id: 'b', completedAt: 5000, interrupted: { at: 5000, reason: 'restart' } };
  t.ok('再起動の中断（completedAt = at）も確認すれば既読', interruptUnread(restart, 4000) && !interruptUnread(restart, 5000));
  t.ok('確認として送る時刻は完了と中断の大きい方', interruptReadPoint(s) === 1003 && interruptReadPoint({ completedAt: 7 }) === 7);

  // ---- 三角の印
  const mark = warnMark('更新のため中断');
  t.ok('三角は 14×14・warn-mark・読み上げと title に理由', mark.attrs.viewBox === '0 0 14 14' && mark.attrs.class === 'warn-mark'
    && mark.attrs['aria-label'] === '更新のため中断' && mark.children[0].textContent === '更新のため中断');
  t.ok('既読は .read（--ink-weak）', warnMark('x', { read: true }).attrs.class === 'warn-mark read');

  // ---- 再開ボタン
  t.ok('保留の未送信だけを数える', pausedCount([{ status: 'paused' }, { status: 'queued' }, { status: 'paused' }, null]) === 2 && pausedCount(undefined) === 0);
  t.ok('保留が無ければ「再開」、あれば「保留中の N 件を送って再開」', resumeLabel(0) === '再開' && resumeLabel(2) === '保留中の 2 件を送って再開');
  t.ok('通常中断の注記は保留があるときだけ', resumeNoteText(0) === '' && resumeNoteText(3) === '送ると、保留中の 3 件の後にこの指示で続けます');
  // 上限で止まった会話。解除時刻は末尾の 2 行目に載せる情報だけ。再開は先回りして待たせない。
  // 解除の前でも普通の「再開」（押せる・時計にしない）。まだ上限なら、送ってもう一度止まるだけ
  const nowMs = Date.parse('2026-10-04T10:00:00');
  const soon = nowMs + 2 * 3600_000;
  const week = Date.parse('2026-10-07T09:00:00');
  const limit = { reason: 'limit', at: nowMs, resetsAt: soon };
  t.ok('上限で止まった会話でも、再開ボタンは普通の字（時計・「に解除」にしない）', resumeLabel(0) === '再開' && !/に解除/.test(resumeLabel(0)) && resumeNoteText(0) === '');
  t.ok('今日でない解除は日付つき（週の上限は「10/7（水）9:00」）', /^10\/7（水）/.test(limitTime(week, nowMs)) && limitLineNote({ ...limit, resetsAt: week }, nowMs).startsWith('10/7（水）'));
  t.ok('末尾の 2 行目は解除時刻か、時刻が分からない旨を示す',
    limitLineNote(limit, nowMs) === `${limitTime(soon, nowMs)} に解除` && limitLineNote({ ...limit, resetsAt: null }) === '解除時刻は分かりません');
  t.ok('時刻でない値は解除時刻にしない', limitTime(null) === null && limitTime(undefined) === null && limitTime(Number.NaN) === null);
  const base = { interrupted: true, running: false, waiting: false, text: '', attached: false };
  t.ok('中断状態・走っていない・欄が空なら出す', resumeVisible(base));
  t.ok('欄に字があれば隠す（空白だけなら出す）', !resumeVisible({ ...base, text: '別の指示' }) && resumeVisible({ ...base, text: '  \n' }));
  t.ok('添付があれば隠す', !resumeVisible({ ...base, attached: true }));
  t.ok('走っている・承認待ち・中断でないなら出さない', !resumeVisible({ ...base, running: true }) && !resumeVisible({ ...base, waiting: true }) && !resumeVisible({ ...base, interrupted: false }));

  // ---- 更新で止めた会話（脇の下の一行）
  const sessions = [
    { id: 'gone', deletedBot: { id: 'b_gone', name: 'Gone' }, interrupted: { at: 900, reason: 'update' } },
    { id: 'u1', interrupted: { at: 100, reason: 'update' } },
    { id: 'u2', interrupted: { at: 300, reason: 'update' } },
    { id: 'me', interrupted: { at: 400, reason: 'user' } },
    { id: 'child', delegation: { parent: 'u1' }, interrupted: { at: 500, reason: 'update' } },
    { id: 'none', interrupted: null },
  ];
  const u = updateInterrupted(sessions, 0);
  t.ok('更新による中断だけを数え、委譲の子（一覧に出ない）は数えない', JSON.stringify(u.ids) === '["u1","u2"]' && u.maxAt === 300 && u.show);
  t.ok('× で閉じた後は出さない', !updateInterrupted(sessions, 300).show);
  t.ok('閉じた後に新しい更新の中断があれば、また出す', updateInterrupted([...sessions, { id: 'u3', interrupted: { at: 900, reason: 'update' } }], 300).show);
  t.ok('無ければ出さない', !updateInterrupted([], 0).show);
  // 更新で Pleiad が再起動した後だけ出す（サーバーの起動より前の中断だけ。失敗・30 秒で止まらなかった更新の中断は出さない）
  t.ok('サーバーの起動より前の更新の中断だけを数える', JSON.stringify(updateInterrupted(sessions, 0, { startedAt: 200 }).ids) === '["u1"]');
  t.ok('起動の後の更新の中断（更新が失敗した）だけなら出さない', !updateInterrupted(sessions, 0, { startedAt: 50 }).show);
  t.ok('起動時刻が分からなければ出さない', !updateInterrupted(sessions, 0, { startedAt: null }).show && !updateInterrupted(sessions, 0, { startedAt: 0 }).show);

  // ---- 理由の辞書が全言語にある
  for (const lng of ['ja', 'en']) {
    const ui = JSON.parse(readFileSync(new URL(`../../web/locales/${lng}/ui.json`, import.meta.url), 'utf8'));
    t.ok(`${lng}: 理由ごとの短い字と一行`, REASONS.every(r => ui.interrupt.label[r] && ui.interrupt.line[r]));
    t.ok(`${lng}: 保留があるときの欄の下の一行（複数形）`, ui.interrupt.resumeNoteHeld_other?.includes('{{count}}') && (lng === 'ja' || ui.interrupt.resumeNoteHeld_one?.includes('{{count}}')));
    const server = JSON.parse(readFileSync(new URL(`../../web/locales/${lng}/server.json`, import.meta.url), 'utf8'));
    t.ok(`${lng}: 結果不明の未送信で再開を断る文`, Boolean(server.resume.outboxUnknown));
  }

  // 中断の到着、再開の要求、実行中の一覧の到着は別のタイミング。
  t.ok('通常停止の上限は30秒', desktopSwitch.STOP_TIMEOUT_MS === 30000);
  const marks = { interrupted: new Map([['a', { reason: 'update', unread: false }], ['b', { reason: 'restart', unread: true }]]) };
  const pair = [{ id: 'a' }, { id: 'b' }];
  t.ok('行は中断理由を持ち、畳んだ見出しは未読を優先する',
    rowMarkState(pair[1], marks).stopped.reason === 'restart' && groupMarkState(pair, marks).stopped.unread);
  marks.interrupted.get('b').unread = false;
  t.ok('全て読めば見出しも既読になる', groupMarkState(pair, marks).stopped.unread === false);
  await withReactHistory(async () => {
    const thread = document.querySelector('main');
    const session = { id: 's', interrupted: { reason: 'update', at: 200 } };
    const ui = createClientInterrupt({
      thread, historyBodies: historyBodies(), append: line => thread.append(line),
      state: { current: 's', sessions: [session], runningIds: new Set() }, conversationRows: testRows({ current: 's', sessions: [session] }),
    });
    ui.paintInterruptLine({ reason: 'user', at: 100 });
    ui.paintInterruptLine();
    t.ok('保存した中断理由でライブの一行を更新し、重複しない', thread.querySelectorAll('[data-interrupted]').length === 1
      && thread.textContent.includes(interruptLineText(session.interrupted)));
    let flush, release;
    const steps = [];
    window.plyDesktop = { onUpdateDrafts: (save, done) => { flush = save; release = done; } };
    mountUpdateDraftFlush({ state: { current: 's' }, settingsWrites: new Map(), modeWrites: new Map(),
      saveDraft: async () => { steps.push('save'); }, drafts: { flush: async () => { steps.push('flush'); }, keep: () => true } });
    await flush('update');
    t.ok('更新前に入力を止めて下書きを保存する', document.body.inert && steps.join() === 'save,flush');
    release('update');
    t.ok('更新を取り消すと入力できる', !document.body.inert);
  })(t);

  const resumable = { id: 'r' };
  const state = {
    current: 'r', sessions: [resumable], runningIds: new Set(['r']), stopping: new Set(),
    work: {}, bgWaiting: new Map(),
  };
  const noop = () => {};
  const sent = [];
  const support = createConversationSupportOperations(async (op, args) => sent.push([op, args.sessionId]));
  const pendingResume = createResumeController({ resume: support.resume });
  const ports = {
    state, mainView: { settleSending: noop }, displayed: { acknowledge: noop }, headerUsage: { turnEnded: noop },
    renderSessions: noop, resumeSettled: pendingResume.settle, activity: { sync: noop }, taskIndex: { update: noop },
    worktreeTurnsChanged: noop, syncRunState: noop, paintSettingsNotice: noop, syncWorkEntry: noop,
    restorePastSubagents: noop, restoreChildSubagents: noop, $: () => ({}), paintDelegateCards: noop,
  };
  createMainSessionRouting(ports).turnEnd({
    type: 'turnEnd', sessionId: 'r', interrupted: { reason: 'update', at: 200 }, completedAt: 200,
  });
  t.ok('中断が届いたら未読の更新理由を示す', interruptUnread(resumable, 100) && reasonOf(resumable.interrupted) === 'update');
  const started = pendingResume.start(resumable.id);
  const pendingOnSend = pendingResume.pending(resumable.id);
  await started;
  t.ok('再開で中断の印を先に下ろさない', pendingOnSend && pendingResume.pending(resumable.id) && isInterrupted(resumable));
  t.ok('対象の会話へ再開を送る', JSON.stringify(sent) === '[["resume","r"]]');
  let stops;
  ports.updatesUi = { setRunningTurns: turns => { stops = updateStopsOf(turns); } };
  createClientWorkStatus(ports).applyRunning({ turns: [{ sessionId: 'r', updateStops: 'truncated' }, {}] });
  t.ok('実行開始で再開待ちも中断の印も消える', !pendingResume.pending('r') && !isInterrupted(resumable));
  await pendingResume.start('r');
  createTurnPresentation(ports).onTurnSettled({ type: 'turnEnd', sessionId: 'r' });
  t.ok('開始より先に終了が届いても再開待ちを解く', !pendingResume.pending('r'));
  pendingResume.dispose();
  t.ok('更新時に引き継げない作業だけを数え、記録の欠けを知らせる',
    stops.count === 1 && stops.truncated === 1 && updateStopsLabel(stops) !== updateStopsLabel({ count: 1 }));
  const progress = phase => updateProgress({ phase, progress: 43.6 }, false, (key, args) => args?.percent ?? key);
  t.ok('取得中は進捗率を、適用中は段階を示す', progress('downloading').stage === 44
    && progress('installing').applying && progress('installing').stage === 'updates.stage.installing');
  const rows = ['first', 'already-resumed', 'read-only', 'race', 'after-start'].map((id, index) => ({
    id, interrupted: { at: index + 1, reason: 'update' },
  }));
  const calls = [];
  const resume = createResumeController({ resume: async id => {
    calls.push(id);
    if (id === 'first') {
      rows[1].interrupted = null;
      rows[2].deletedBot = { id: 'gone' };
    }
    if (id === 'race') throw Object.assign(new Error('Already resumed'), { code: 'NOT_INTERRUPTED' });
  } });
  let applying = false;
  let model;
  const runtime = createClientRuntime({ isConnected: () => true });
  runtime.receiveClock({ startedAt: 5, now: Date.now() });
  const resumeStrip = createResumeStrip({
    resume, sessions: () => rows, startedAt: () => runtime.serverStartedAt, applying: () => applying,
    storage: { getItem: () => null }, present: value => { model = value; },
  });
  try {
    resumeStrip.sync();
    const visibleAfterStartup = model.visible;
    applying = true;
    resumeStrip.sync();
    t.ok('更新を進めている間は再開の一行を隠す', visibleAfterStartup && !model.visible);
    applying = false;
    await resumeStrip.startAll();
    t.ok('まとめて再開は、もう続いた会話と閲覧用会話を飛ばし、失敗に数えない',
      JSON.stringify(calls) === '["first","race"]' && !model.failed);
  } finally {
    resumeStrip.dispose();
    resume.dispose();
  }

  // ---- 再開ボタン: 隠している途中に「出す」が来たら、動きが終わっても出たままになる
  {
    const savedGcs = globalThis.getComputedStyle;
    const anims = [];
    const part = (extra = {}) => ({
      hidden: false, textContent: '', title: '', disabled: false, classList: { toggle() {} }, setAttribute() {}, ...extra,
      animate(frames, options) {
        let done;
        const finished = new Promise(r => { done = r; });
        const a = { frames, options, finished, finish() { done(); }, cancel() {} };
        anims.push(a);
        return a;
      },
    });
    const parts = { resume: part(), resumeLabel: part(), resumeNote: part({ hidden: true }), prompt: part({ value: '', placeholder: '' }), settingsError: part() };
    const state = { current: 's1', sessions: [{ id: 's1', interrupted: { at: 1, reason: 'user' } }], attached: [], runningIds: new Set(), waitingCards: new Map(), stopping: new Set() };
    let fits = 0;
    const interrupt = createClientInterrupt({
      $: id => parts[id], state, conversationRows: testRows(state), retiredHere: () => false, freshSessionId: 'fresh', submittingMessages: new Set(), uploadsHere: () => [], outboxes: new Map(),
      belongsHere: () => true, controls: { fit() { fits++; } }, syncSendMore() {}, promptPlaceholder: () => '', workComposer: { childId: null, setResume() {} },
      conversationSupport: { resume: async () => {} },
    });
    const bound = interrupt.bindResume();
    try {
      setReducedMotion(false);
      interrupt.syncResume();
      t.ok('中断中で走っていなければ、再開ボタンは出たまま（動かさない）', parts.resume.hidden === false && anims.length === 0);
      state.runningIds.add('s1');
      interrupt.syncResume();
      t.ok('走り出したら隠す動きが流れ、動いている間は hidden にしない', parts.resume.hidden === false && anims.length >= 1);
      const hiding = anims.at(-1);
      state.runningIds.delete('s1');
      interrupt.syncResume();
      for (const a of anims) a.finish();
      await new Promise(r => setTimeout(r, 0));
      t.ok('隠している途中に再び走っていない状態になったら、動きが終わっても再開ボタンは出ている', parts.resume.hidden === false && hiding !== anims.at(-1));
      state.runningIds.add('s1');
      interrupt.syncResume();
      for (const a of anims) a.finish();
      await new Promise(r => setTimeout(r, 0));
      t.ok('走っている間は最後に隠れる', parts.resume.hidden === true && fits >= 2);
    } finally {
      setReducedMotion(null);
      bound.resume.dispose();
      if (savedGcs) globalThis.getComputedStyle = savedGcs; else delete globalThis.getComputedStyle;
    }
  }

  // ---- 版の違うサーバーにつながったときの読み直し（無停止の更新 1-6。docs/specs/desktop.md）
  t.ok('配った版と同じ版・ビルドなら読み直さない', versionReload('1.0.0+aaaaaaaaaaaa', { version: '1.0.0', build: 'aaaaaaaaaaaa' }) === null);
  t.ok('ビルドが違えば（版が同じでも）読み直す。印は新しい版', versionReload('1.0.0+aaaaaaaaaaaa', { version: '1.0.0', build: 'bbbbbbbbbbbb' }) === '1.0.0+bbbbbbbbbbbb');
  t.ok('版が違えば読み直す', versionReload('1.0.0+', { version: '1.0.1', build: null }) === '1.0.1+');
  t.ok('開発のサーバー（ビルドが null）は版だけで同じと見る', versionReload('0.9.1+', { version: '0.9.1', build: null }) === null);
  t.ok('このタブで同じ版のために読み直し済みなら、もう読み直さない（繰り返さない）', versionReload('1.0.0+a', { version: '1.0.1', build: 'b' }, '1.0.1+b') === null);
  t.ok('読み直した後にさらに別の版になれば、もう 1 回読み直す', versionReload('1.0.0+a', { version: '1.0.2', build: 'c' }, '1.0.1+b') === '1.0.2+c');
  t.ok('配った版が分からない画面（アプリに同梱した画面）は読み直さない（protocolVersion の扱いのまま）', versionReload('', { version: '9.9.9', build: 'z' }) === null && versionReload(undefined, { version: '1' }) === null);
  const previous = globalThis.sessionStorage;
  const order = [];
  try {
    globalThis.sessionStorage = { getItem: () => null, setItem: () => order.push('mark') };
    const reload = () => reloadForVersion('1+a', { version: '2' }, async () => order.push('draft'), () => order.push('reload'));
    reload();
    await new Promise(setImmediate);
    t.ok('再読み込みの印、下書き、再読み込みの順に進む', order.join() === 'mark,draft,reload');
    globalThis.sessionStorage.setItem = () => { throw new Error('blocked'); };
    t.ok('印を保存できないときは読み直さない', !reload() && order.length === 3);
  } finally {
    if (previous === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = previous;
  }
}
