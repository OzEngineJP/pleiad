// 中断と再開の画面の部品（web/interrupt.mjs、docs/design-system.md「中断と再開」）。
// 三角の未読・既読、理由の文言、再開ボタンの出し方、更新で止めた会話の数え方、更新の確認に並べる作業、中断の進み。
// 配線（client.mjs・side.mjs・updates.mjs・index.html・style.css・辞書）は文字列で確かめる。ブラウザーでは tests/browser/interrupt-resume.cjs
import { readFileSync } from 'node:fs';
import {
  REASONS, reasonOf, isInterrupted, interruptUnread, interruptReadPoint, showsReasonInMeta, interruptLabel, interruptLineText,
  warnMark, pausedCount, resumeLabel, resumeNoteText, resumeVisible, updateInterrupted,
  limitLineNote, limitTime, versionReload, createResumeController, createResumeStrip,
} from '../../web/interrupt.mjs';
import { readClient } from '../lib/cut-source.mjs';
import { createClientInterrupt } from '../../web/interrupt.mjs';
import { setReducedMotion } from '../../web/motion.mjs';

export const name = 'web-interrupt';
export const title = '中断と再開の画面: 三角の未読・理由の文言・再開ボタン・更新で止めた会話・更新の確認の作業一覧と進み';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

export default async function (t) {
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
  // 上限で止まった会話（docs/design-system.md「中断と再開」）。解除時刻は末尾の 2 行目に載せる情報だけ。再開は先回りして待たせない。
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
    const ui = JSON.parse(read(`web/locales/${lng}/ui.json`));
    t.ok(`${lng}: 理由ごとの短い字と一行`, REASONS.every(r => ui.interrupt.label[r] && ui.interrupt.line[r]));
    t.ok(`${lng}: 保留があるときの欄の下の一行（複数形）`, ui.interrupt.resumeNoteHeld_other?.includes('{{count}}') && (lng === 'ja' || ui.interrupt.resumeNoteHeld_one?.includes('{{count}}')));
    const server = JSON.parse(read(`web/locales/${lng}/server.json`));
    t.ok(`${lng}: 結果不明の未送信で再開を断る文`, Boolean(server.resume.outboxUnknown));
  }

  // ---- 配線
  const client = readClient(), side = read('web/side.mjs'), updates = read('web/ui/data/update-settings.mjs');
  const interrupt = read('web/interrupt.mjs'), status = read('web/work-status.mjs');
  const writes = read('web/ui/data/conversation-writes.mjs');   // 更新前の下書きの保存（mountUpdateDraftFlush）は入口の分割で client.mjs から移った
  const html = read('web/index.html'), css = read('web/style.css');
  const support = read('web/ui/data/conversation-support.mjs'), strip = read('web/ui/conversation-support/ResumeStrip.tsx');
  t.ok('再開は WS resume。更新はデスクトップが要求する共通処理で下書きを保存する',
    interrupt.includes('conversationSupport.resume(sessionId)') && support.includes("request('resume', { sessionId })") && updates.includes("desktop.update(name, name === 'install' ? state?.target : value)") &&
    writes.includes('onUpdateDrafts?.(') && writes.includes('await flushUpdateDrafts()'));
  t.ok('turnEnd の interrupted を会話に写し、ターンが始まれば消す', read('web/session-stream.mjs').includes("session.interrupted = ev.interrupted ?? null") && /running\.has\(s\.id\)\) \{ s\.interrupted = null/.test(status));
  t.ok('ライブの中断も保存された中断と同じ一行で描く（二重に出さない）', read('web/conversation-view.mjs').includes('paintInterruptLine({ at: ev.at ?? Date.now(),') && !client.includes('chat.sys.aborted'));
  // 脇の行・畳んだ見出し・器の要約の三角は、印の決め方（web/sidebar-marks.mjs）と描き方（side.mjs の markNode）の 1 か所を通す
  const marks = read('web/sidebar-marks.mjs');
  t.ok('脇の行・畳んだ見出し・器の要約に三角', marks.includes('stoppedList.some(') && side.includes('function markNode(') &&
    (side.match(/warnMark\(/g) ?? []).length >= 2 && ['rowMarkState(', 'groupMarkState(', 'markNode('].every(x => side.includes(x)));
  t.ok('中断の隣に再開、欄の下の一行、脇の下に React の再開表示。切り替え確認の一覧はない',
    ['id="resume"', 'id="resumeNote"', 'id="resumeStripHost"'].every(x => html.includes(x)) && strip.includes('id="resumeStrip"') && !html.includes('updateWork'));
  t.ok('style.css: 三角は --ink、既読は --ink-weak（差し色は使わない）', /\.warn-mark\{[^}]*color:var\(--ink\)/.test(css) && /\.warn-mark\.read\{color:var\(--ink-weak\)\}/.test(css) && !/\.warn-mark[^{]*\{[^}]*--ink-mark/.test(css));
  t.ok('旧サーバーの通常停止には 30 秒の上限がある', read('desktop/switch.cjs').includes('STOP_TIMEOUT_MS = 30_000'));
  // 再開の後、中断の印はターンの開始（applyRunning・turnEnd）まで下ろさない。ボタンは送っている間押せない
  const pendingResume = createResumeController({ resume: async () => {} });
  const resumable = sessions.find(session => session.id === 'u1');
  const started = pendingResume.start(resumable.id);
  const pendingOnSend = pendingResume.pending(resumable.id);
  await started;
  t.ok('再開で中断の印を先に下ろさない', pendingOnSend && pendingResume.pending(resumable.id) && isInterrupted(resumable));
  pendingResume.dispose();
  t.ok('ターンの開始・終わりで再開の受け付けを解く', /for \(const id of running\) if \(dependencies\.resumeSettled\(id\)\)/.test(status) && read('web/history/turn.mjs').includes('resumeSettled(ev.sessionId)'));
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
  const resumeStrip = createResumeStrip({
    resume, sessions: () => rows, startedAt: () => 5, applying: () => applying,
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
    t.ok('更新の後の一行にはサーバーの起動時刻を渡す',
      interrupt.includes('startedAt: () => dependencies.runtime.serverStartedAt') && interrupt.includes('updatesUi?.applying')
        && read('web/client-runtime.mjs').includes('Number.isFinite(ready.startedAt)'));
  } finally {
    resumeStrip.dispose();
    resume.dispose();
  }
  t.ok('更新の確認に実行作業の一覧や中断確認を持たない', !updates.includes('stopWork') && !updates.includes('workRows') && !html.includes('updatePromptWork'));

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
      $: id => parts[id], state, retiredHere: () => false, freshSessionId: 'fresh', submittingMessages: new Set(), uploadsHere: () => [], outboxes: new Map(),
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
  const server = read('core/server.mjs');
  t.ok('サーバーは index.html の pleiad-build に「<版>+<ビルド>」を埋め、ready に build を載せる',
    html.includes('<meta name="pleiad-build" content="">') && server.includes('<meta name="pleiad-build" content="${APP_VERSION}+${BUILD ?? ') && /version: APP_VERSION,\s*build: BUILD,/.test(server));
  const readyFn = client.slice(client.indexOf('if (m.kind === "ready")'), client.indexOf('runtime.receiveClock(m)'));
  t.ok('画面: protocolVersion を確かめた後、初期化の前に読み直しを判定する', readyFn.includes('m.protocolVersion !== PROTOCOL') && readyFn.indexOf('reloadForVersion(app.SERVED_BUILD, m, app.saveDraft, app.reloadView)') > readyFn.indexOf('m.protocolVersion !== PROTOCOL'));
  const connection = read('web/connection-status.mjs');
  const reloadFn = connection.slice(connection.indexOf('function reloadForVersion('), connection.indexOf('function watchRemoteReason('));
  t.ok('画面: 印を sessionStorage に残してから、下書きを保存して読み直す（印を残せなければ読み直さない）',
    reloadFn.indexOf('sessionStorage.setItem("pleiad-version-reload", key)') < reloadFn.indexOf('saveDraft()') && reloadFn.includes('catch { return false; }') && reloadFn.includes('.finally(reload)'));
  t.ok('画面の旧更新待ちコメントを持たない', !client.includes('載らない作業が終わるのを main が待つ'));
}
