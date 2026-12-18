// 通知の一覧: 書き込み（重複を作らない・いま見ている会話は既読で載せる）・絞り込みとページ・件数・既読の整合（通知ごと・会話の既読・チャンネルの既読・見た会話）・
// あなた待ちの決着・再起動で残る・上限（件数・日数）・会話の削除とチャンネルのアーカイブで消える・出来事から行を作る規則（完了・失敗・あなた待ち・@あなた）。
// 保存は一時のデータ置き場の DB（notifications 表）、会話・チャンネルは身代わり。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createNotifications, completionKind, permissionOutcome, NOTIFICATION_MAX, NOTIFICATION_KEEP_MS, matchesSearch, searchTerms } from '../../core/notifications.mjs';
import { createNotificationSources } from '../../core/notification-sources.mjs';
import { HIDDEN_BOT_KINDS } from '../../core/channels/types.mjs';
import { createTodos, TODO_WAIT_ADOPT_MS } from '../../core/todos.mjs';
import { openData } from '../../core/data-schema.mjs';
import { todoTable } from '../../core/db.mjs';

export const name = 'notification-inbox';
export const title = '通知の一覧: 重複しない・見ている会話は既読・絞り込みとページ・既読の整合（通知・会話・チャンネル）・あなた待ちの決着・再起動で残る・上限・削除で消える・出来事から作る規則・ToDo の返事待ち・前の版が古い返事待ちへ載せた行の片付け';

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notifications-'));
  let clock = new Date(2026, 9, 6, 12, 0, 0).getTime();
  const now = () => clock;
  const events = [];
  let inbox = createNotifications({ dataDir: dir, emit: (e) => events.push(e), now });
  try {
    // ---- 載せる・重複
    const a = inbox.add({ kind: 'done', dedupeKey: 'done:s1:100', at: 100 + clock, sessionId: 's1', data: { title: 'ログイン画面のバグ調査', uuid: 'u-1' } });
    t.ok('完了を載せる（未読・飛び先の会話と発言の uuid・会話の題）', a && a.unread === true && a.target.sessionId === 's1' && a.target.uuid === 'u-1' && a.title === 'ログイン画面のバグ調査');
    t.ok('同じ dedupeKey は載せない（null）。件数は 1 のまま', inbox.add({ kind: 'done', dedupeKey: 'done:s1:100', at: clock, sessionId: 's1', data: {} }) === null && inbox.counts().unread === 1);
    t.ok('載せるたびに notificationsChanged が { unread, waiting } で出る（重複では出ない）', events.length === 1 && events[0].type === 'notificationsChanged' && events[0].unread === 1 && events[0].waiting === 0);
    t.ok('種類が決まりの外・dedupeKey なしは投げる', (() => { try { inbox.add({ kind: 'routine', dedupeKey: 'x', data: {} }); return false; } catch { return true; } })() && (() => { try { inbox.add({ kind: 'done', data: {} }); return false; } catch { return true; } })());
    const seen = inbox.add({ kind: 'failed', dedupeKey: 'failed:s2:1', at: clock, sessionId: 's2', viewing: true, data: { title: '見ている会話' } });
    t.ok('いま見ている会話で起きたものは既読で載せる（未読の件数は増えない）', seen && seen.unread === false && inbox.counts().unread === 1);

    // ---- あなた待ち・決着
    const w = inbox.add({ kind: 'wait', dedupeKey: 'wait:card-1', sessionId: 's3', data: { ask: 'approval', actor: { kind: 'bot', name: 'Owl', icon: '🦉' }, title: '依存の更新' } });
    t.ok('あなた待ちは未読の「待っている」件数に数える（waiting）', w && inbox.counts().waiting === 1 && inbox.counts().unread === 2 && w.actor.name === 'Owl' && w.ask === 'approval');
    t.ok('決着すると resolvedAt・outcome が付き、既読になる。waiting は 0。決着済みを重ねて決着させても false', inbox.settle('wait:card-1', 'allowed') === true && inbox.settle('wait:card-1', 'denied') === false
      && inbox.counts().waiting === 0 && inbox.counts().unread === 1 && (() => { const x = inbox.list({ filter: 'wait' }).items[0]; return x.resolvedAt != null && x.outcome === 'allowed' && x.unread === false; })());

    // ---- @あなた・絞り込み・並び
    clock += 1000;
    inbox.add({ kind: 'mention', dedupeKey: 'mention:p1', at: clock, channelId: 'c1', data: { threadId: 't1', postId: 'p1', actor: { kind: 'bot', name: 'Lynx' }, channelName: 'release-ci', threadTitle: 'CI が落ちています' } });
    const all = inbox.list();
    t.ok('載せた順の逆（新しいものが先）で返る', all.items.length === 4 && all.items.every((x, i) => i === 0 || all.items[i - 1].seq > x.seq) && all.items[0].kind === 'mention');
    t.ok('飛び先（チャンネル・スレッド・投稿）と名前の控えが載る', all.items[0].target.channelId === 'c1' && all.items[0].target.threadId === 't1' && all.items[0].target.postId === 'p1' && all.items[0].channelName === 'release-ci' && all.items[0].threadTitle === 'CI が落ちています');
    t.ok('絞り込み: あなた待ち・@あなた', inbox.list({ filter: 'wait' }).items.map((x) => x.kind).join() === 'wait' && inbox.list({ filter: 'mention' }).items.map((x) => x.kind).join() === 'mention');
    // 通知の画面の入力: 完了・失敗（done）・未読だけ（unread）・検索語（q。画面に出る文字列だけ・空白で分けた語が全部入る行）
    t.ok('絞り込み: 完了・失敗（done）は完了と失敗の両方、あなた待ち・@あなたは含まない', inbox.list({ filter: 'done' }).items.map((x) => x.kind).sort().join() === 'done,failed');
    t.ok('未読だけ（unread）: 既読の行は出ない。種類の絞り込みと重ねられる', inbox.list({ unread: true }).items.every((x) => x.unread) && inbox.list({ unread: true }).items.length === 2
      && inbox.list({ unread: true, filter: 'done' }).items.map((x) => x.kind).join() === 'done');
    t.ok('検索（q）: 題・チャンネル名・スレッド名・相手の名前を見る。大文字小文字は区別しない',
      inbox.list({ q: 'バグ調査' }).items.length === 1 && inbox.list({ q: 'RELEASE' }).items.length === 1 && inbox.list({ q: 'ci が' }).items.length === 1 && inbox.list({ q: 'owl' }).items.map((x) => x.kind).join() === 'wait');
    t.ok('検索（q）: 空白で分けた語が全部入る行だけ。1 つでも入らなければ出ない。空白だけは絞らない',
      inbox.list({ q: 'release 落ちて' }).items.length === 1 && inbox.list({ q: 'release バグ' }).items.length === 0 && inbox.list({ q: '   ' }).items.length === 4);
    t.ok('検索（q）: % と _ は文字として探す。種類・未読・ページと重ねられる',
      inbox.list({ q: '%' }).items.length === 0 && inbox.list({ q: '_' }).items.length === 0 && inbox.list({ q: 'release', unread: true, filter: 'mention' }).items.length === 1 && inbox.list({ q: 'release', filter: 'wait' }).items.length === 0);
    t.ok('検索（q）: 関所の絞り込み（JS の matchesSearch）と DB の絞り込みは同じ答え',
      ['バグ調査', 'release', 'ci が', 'owl', 'release 落ちて', 'release バグ', '%', 'lynx', 'zzz', ''].every((q) => inbox.list({ q }).items.map((x) => x.id).join() === inbox.list().items.filter((x) => matchesSearch(x, searchTerms(q))).map((x) => x.id).join()));
    const page1 = inbox.list({ limit: 2 });
    const page2 = inbox.list({ limit: 2, before: page1.items.at(-1).seq });
    t.ok('ページ: limit で区切り、before（seq）で続きを取る。hasMore で続きがあるか分かる', page1.items.length === 2 && page1.hasMore === true && page2.items.length === 2 && page2.hasMore === false
      && new Set([...page1.items, ...page2.items].map((x) => x.id)).size === 4);

    // ---- 既読の整合
    t.ok('通知ごとの既読（ids）。既読済みを重ねても変えない', inbox.markRead({ ids: [all.items[0].id] }).changed === 1 && inbox.markRead({ ids: [all.items[0].id] }).changed === 0);
    inbox.add({ kind: 'done', dedupeKey: 'done:s4:1', at: clock, sessionId: 's4', data: { title: 'A' } });
    inbox.add({ kind: 'failed', dedupeKey: 'failed:s4:2', at: clock + 10, sessionId: 's4', data: { title: 'A' } });
    t.ok('会話の既読が進むと、その会話の完了・失敗の通知を upTo まで既読にする（それより後の分は未読のまま）', inbox.markSession('s4', clock + 5) === 1
      && inbox.list().items.find((x) => x.id && x.target.sessionId === 's4' && x.kind === 'failed').unread === true);
    inbox.add({ kind: 'wait', dedupeKey: 'wait:card-2', sessionId: 's5', data: { ask: 'question' } });
    t.ok('markSession は既定で完了・失敗だけ。あなた待ちには効かない', inbox.markSession('s5', Number.MAX_SAFE_INTEGER) === 0 && inbox.counts().waiting === 1);
    t.ok('表示した位置（upTo）が無い viewSession は何も既読にしない', inbox.viewSession('s5') === 0 && inbox.viewSession('s5', null) === 0);
    inbox.add({ kind: 'done', dedupeKey: 'done:s5:later', at: clock + 1000, sessionId: 's5', data: { title: 'B' } });
    t.ok('その会話を upTo まで見たら（viewSession）、あなた待ちも含めて upTo までを既読にする（後の分は未読のまま）', inbox.viewSession('s5', clock + 500) === 1 && inbox.counts().waiting === 1
      && inbox.list().items.find((x) => x.target.sessionId === 's5' && x.kind === 'done').unread === true);
    t.ok('upTo を進めれば、後の分も既読になる', inbox.viewSession('s5', clock + 1000) === 1);
    inbox.add({ kind: 'mention', dedupeKey: 'mention:p9', at: clock + 50, channelId: 'c2', data: { threadId: 't9', postId: 'p9' } });
    inbox.add({ kind: 'failed', dedupeKey: 'failed:s6:1', at: clock + 20, sessionId: 's6', channelId: 'c2', data: { threadId: 't9' } });
    t.ok('スレッドの既読が進むと、同じスレッドの通知を readAt まで既読にする（bot の失敗も）', inbox.markChannel('c2', clock + 30, 't9') === 1
      && inbox.list().items.find((x) => x.target.postId === 'p9').unread === true && inbox.list().items.find((x) => x.target.sessionId === 's6').unread === false);
    inbox.add({ kind: 'failed', dedupeKey: 'failed:dm:1', at: clock + 20, channelId: 'dm', data: { threadId: null, postId: 'dm_post' } });
    t.ok('DM の投稿一覧の既読は、スレッドに属さない失敗の通知も既読にする', inbox.markChannel('dm', clock + 30) === 1);
    t.ok('すべて既読（all）で未読は 0', inbox.markRead({ all: true }).changed > 0 && inbox.counts().unread === 0 && inbox.counts().waiting === 1);

    // ---- 再起動
    const before = inbox.list().items.map((x) => x.id).join();
    inbox.close();
    inbox = createNotifications({ dataDir: dir, emit: (e) => events.push(e), now });
    t.ok('再起動（DB を開き直し）しても行・既読・決着が残る', inbox.list().items.map((x) => x.id).join() === before && inbox.list({ filter: 'wait' }).items.some((x) => x.outcome === 'allowed'));
    inbox.add({ kind: 'wait', dedupeKey: 'wait:old', sessionId: 's7', data: { ask: 'approval' } });
    t.ok('起動時に、決着していないあなた待ちを（既読のものも）取り消しで決着させる（承認はメモリにしか無い）', inbox.settleAllWaiting('cancelled') === 2 && inbox.counts().waiting === 0 && inbox.list({ filter: 'wait' }).items.find((x) => x.target.sessionId === 's7').outcome === 'cancelled');
    // reopen: 再起動で作り直した中継の承認は、同じ行を未決着に戻す（無い鍵・待ち以外は false）
    const waitRowsBeforeReopen = inbox.list({ filter: 'wait' }).items.length;
    t.ok('reopen: 無い鍵や待ち以外の鍵は false、決着済みのあなた待ちは同じ行のまま未決着へ戻す（行は増えず waiting が 1 に戻る）',
      inbox.reopen('wait:missing') === false && inbox.reopen('done:s1:100') === false
      && inbox.reopen('wait:old') === true && inbox.counts().waiting === 1
      && inbox.list({ filter: 'wait' }).items.length === waitRowsBeforeReopen
      && (() => { const x = inbox.list({ filter: 'wait' }).items.find((r) => r.target.sessionId === 's7'); return x && x.resolvedAt == null && x.outcome === undefined; })());
    t.ok('reopen: 既に開いているあなた待ちへ重ねて呼んでも true（二重にしない）', inbox.reopen('wait:old') === true && inbox.counts().waiting === 1);
    inbox.settle('wait:old', 'allowed');

    // ---- 削除
    const n = inbox.counts();
    t.ok('会話を消すとその会話の行が消える', inbox.removeSession('s4') === 2 && inbox.list().items.every((x) => x.target.sessionId !== 's4') && n.unread === 0);
    t.ok('チャンネルをアーカイブすると（removeChannel）そのチャンネルの行が消える', inbox.removeChannel('c2') === 2 && inbox.list().items.every((x) => x.target.channelId !== 'c2'));

    // ---- 続いている待ち（standing。同期の鍵を待つ PC など、会話の外で人を待つもの）
    const standingRows = () => inbox.list({ filter: 'wait', limit: 100 }).items.filter((x) => x.ask === 'syncApproval');
    const s1 = inbox.standing('syncApproval', { version: 'v1', at: clock, data: { ask: 'syncApproval', count: 2, settings: 'sync' } });
    t.ok('standing: 未読のあなた待ちとして 1 行載る。飛び先は設定（target.settings）・件数（count）', s1 && s1.unread === true && s1.kind === 'wait' && s1.count === 2 && s1.target.settings === 'sync' && standingRows().length === 1);
    const unreadBefore = inbox.counts().unread;
    inbox.markRead({ ids: [s1.id] });
    const s1b = inbox.standing('syncApproval', { version: 'v1', at: clock, data: { ask: 'syncApproval', count: 1, settings: 'sync' } });
    t.ok('standing: 同じ版で件数だけ変わったら、同じ行の件数を直す（既読のまま。行は増えない）', s1b.id === s1.id && s1b.count === 1 && s1b.unread === false && standingRows().length === 1 && standingRows()[0].count === 1 && inbox.counts().unread === unreadBefore - 1);
    clock += 1000;
    const s2 = inbox.standing('syncApproval', { version: 'v2', at: clock, data: { ask: 'syncApproval', count: 3, settings: 'sync' } });
    t.ok('standing: 新しい版（新しく届いた）は、前の行を消して未読で載せ直す', s2 && s2.id !== s1.id && s2.unread === true && standingRows().length === 1 && standingRows()[0].count === 3);
    t.ok('standing: 起動時の settleAllWaiting では決着させない（承認と違い、待ちは DB の外に残っている）', (inbox.settleAllWaiting('cancelled'), standingRows()[0].resolvedAt == null) && inbox.counts().waiting === 1);
    t.ok('standing: null で行を消す', inbox.standing('syncApproval', null) === null && standingRows().length === 0 && inbox.counts().waiting === 0);
    const old = inbox.standing('syncApproval', { version: 'v3', at: clock - NOTIFICATION_KEEP_MS - 1000, data: { ask: 'syncApproval', count: 1, settings: 'sync' } });
    t.ok('standing: 残す日数より古い時刻の版は、いまの時刻で載せる（すぐ消されない）', old && old.at === clock);
    inbox.standing('syncApproval', null);

    // ---- 上限
    const room = await fs.mkdtemp(path.join(os.tmpdir(), 'notifications-cap-'));
    const cap = createNotifications({ dataDir: room, now });
    try {
      const allRows = () => { const rows = []; let before = null; for (;;) { const p = cap.list({ limit: 100, before }); rows.push(...p.items); if (!p.hasMore) break; before = p.items.at(-1).seq; } return rows; };
      for (let i = 0; i < NOTIFICATION_MAX + 20; i++) { clock += 1; cap.add({ kind: 'done', dedupeKey: `done:c:${i}`, at: clock, sessionId: `c${i}`, viewing: i >= 15 && i < 25, data: {} }); }
      t.ok(`件数は ${NOTIFICATION_MAX} 件まで。新しい方を残す`, allRows().length === NOTIFICATION_MAX && allRows()[0].target.sessionId === `c${NOTIFICATION_MAX + 19}`);
      t.ok('捨てるのは古い方から（既読かどうかで順番を変えない）', (() => { const ids = allRows().map((x) => x.target.sessionId); return ['c15', 'c16', 'c17', 'c18', 'c19'].every((id) => !ids.includes(id)) && ['c20', 'c21', 'c22', 'c23', 'c24'].every((id) => ids.includes(id)); })());
      clock += 1;
      cap.add({ kind: 'done', dedupeKey: 'done:plain-chat:1', at: clock, sessionId: 'plain-chat', viewing: true, data: {} });
      clock += 1;
      cap.add({ kind: 'done', dedupeKey: 'done:channel-flood:1', at: clock, sessionId: 'thread-1', channelId: 'c_busy', data: {} });
      t.ok('上限を超えても、載せたばかりの既読の完了を古い未読より先に捨てない', allRows().some((x) => x.target.sessionId === 'plain-chat'));
      const liveWait = cap.add({ kind: 'wait', dedupeKey: 'wait:keep', at: clock, sessionId: 'keep', viewing: true, data: { ask: 'approval' } });
      for (let i = 0; i < NOTIFICATION_MAX; i++) { clock += 1; cap.add({ kind: 'done', dedupeKey: `overflow:${i}`, at: clock, data: {} }); }
      t.ok('既読の未解決の待ちは通知の件数上限でも消さない', cap.counts().waiting === 1 && cap.list({ filter: 'wait' }).items.some(x => x.id === liveWait.id));
      cap.settle('wait:keep', 'allowed');
      cap.add({ kind: 'done', dedupeKey: 'overflow:after', at: ++clock, data: {} });
      clock += NOTIFICATION_KEEP_MS + 1000;
      t.ok(`${NOTIFICATION_KEEP_MS / 86_400_000} 日より古い行は、次に載せるとき消える。古い at の出来事は載せない`,
        cap.add({ kind: 'done', dedupeKey: 'done:ancient', at: 1, sessionId: 'z', data: {} }) === null
        && cap.add({ kind: 'done', dedupeKey: 'done:fresh', at: clock, sessionId: 'z', data: {} }) !== null && cap.list({ limit: 100 }).items.length === 1);
    } finally { cap.close(); await fs.rm(room, { recursive: true, force: true }); }

    // ---- 規則
    t.ok('completionKind: 通常の会話は完了=done・失敗=failed。中断は載せない', completionKind({ outcome: 'ok' }) === 'done' && completionKind({ outcome: 'error' }) === 'failed' && completionKind({ outcome: 'aborted' }) === null);
    t.ok('completionKind: bot の会話は失敗だけ。隠れた会話・委譲の子は載せない', completionKind({ outcome: 'ok', bot: { kind: 'thread' } }) === null && completionKind({ outcome: 'error', bot: { kind: 'thread' }, hiddenKinds: HIDDEN_BOT_KINDS }) === 'failed'
      && completionKind({ outcome: 'error', bot: { kind: 'pulse' }, hiddenKinds: HIDDEN_BOT_KINDS }) === null && completionKind({ outcome: 'error', delegation: { parentSessionId: 'p' } }) === null);
    const routinePost = { channelId: 'c_ops', threadId: 'p_run', postId: 'p_summary' };
    t.ok('completionKind: ルーティンの実行は、投稿が残った成功だけ done。黙った成功は載せず、失敗は failed',
      completionKind({ outcome: 'ok', bot: { kind: 'routine' }, channelPost: routinePost }) === 'done'
      && completionKind({ outcome: 'ok', bot: { kind: 'routine' } }) === null
      && completionKind({ outcome: 'error', bot: { kind: 'routine' }, hiddenKinds: HIDDEN_BOT_KINDS }) === 'failed');
    t.ok('completionKind: 投稿を書かない種類（pulse）は、投稿が付いても成功を載せない',
      completionKind({ outcome: 'ok', bot: { kind: 'pulse' }, channelPost: routinePost }) === null);
    t.ok('permissionOutcome: 許可=allowed・質問に答えた=answered・拒否=denied・ターンの終了・中断=cancelled', permissionOutcome({ allow: true }) === 'allowed' && permissionOutcome({ allow: true }, { kind: 'question' }) === 'answered'
      && permissionOutcome({ allow: false }) === 'denied' && permissionOutcome({ allow: false, messageKey: 'aborted' }) === 'cancelled');

    // ---- 出来事から作る（sources）
    const sessions = {
      chat: { title: 'ホームの会話' },
      bot: { bot: { botId: 'b_kit', kind: 'thread', channelId: 'c_dev', threadId: 'p_root' } },
      pulse: { bot: { botId: 'b_kit', kind: 'pulse', channelId: null, threadId: null } },
      child: { delegation: { parentSessionId: 'chat' } },
    };
    const lookups = { views: new Set() };
    const store = { get: async (id) => sessions[id] ?? {} };
    const channels = {
      get: async ({ channelId }) => ({ id: channelId, kind: 'channel', name: 'dev' }),
      getPost: async ({ postId }) => ({ id: postId, text: '\n  ヘッダーの余白を揃える\n詳細' }),
    };
    const bots = { get: async ({ botId }) => ({ id: botId, name: 'Kit', icon: '🦊' }) };
    const sources = createNotificationSources({ inbox, store, viewing: (id) => lookups.views.has(id), titleOf: async (id) => (id === 'chat' ? 'ログイン画面のバグ調査' : ''), channels: () => channels, bots: () => bots, hiddenKinds: HIDDEN_BOT_KINDS });
    clock += 1000;
    await sources.completion({ sessionId: 'chat', outcome: 'ok', completedAt: clock, uuid: 'uu-1' });
    await sources.completion({ sessionId: 'chat', outcome: 'ok', completedAt: clock, uuid: 'uu-1' });
    const done = inbox.list().items.find((x) => x.target.uuid === 'uu-1');
    t.ok('完了: 会話の題と最後の発言の uuid を持つ行が 1 件（同じ completedAt の再通知は重複しない）', done && done.kind === 'done' && done.title === 'ログイン画面のバグ調査' && done.at === clock && inbox.list().items.filter((x) => x.target.uuid === 'uu-1').length === 1);
    lookups.views.add('chat');
    await sources.completion({ sessionId: 'chat', outcome: 'error', completedAt: clock + 5 });
    t.ok('見ている会話の失敗は既読で載る', inbox.list().items.find((x) => x.kind === 'failed' && x.at === clock + 5)?.unread === false);
    const beforeCount = inbox.list({ limit: 100 }).items.length;
    await sources.completion({ sessionId: 'child', outcome: 'error', completedAt: clock + 6 });
    await sources.completion({ sessionId: 'pulse', outcome: 'error', completedAt: clock + 7 });
    await sources.completion({ sessionId: 'bot', outcome: 'ok', completedAt: clock + 8 });
    t.ok('委譲の子・隠れた bot の会話・bot の完了は載せない', inbox.list({ limit: 100 }).items.length === beforeCount);
    await sources.completion({ sessionId: 'bot', outcome: 'error', completedAt: clock + 9, uuid: 'uu-bot' });
    const botFail = inbox.list().items.find((x) => x.kind === 'failed' && x.at === clock + 9);
    t.ok('bot の会話の失敗は、返事の投稿を引けなくてもチャンネル・スレッドへ飛ぶ（会話の uuid は持たない）。bot の名前・チャンネル名・スレッドの題（根の投稿の最初の行）を控える',
      botFail && botFail.target.channelId === 'c_dev' && botFail.target.threadId === 'p_root' && !botFail.target.postId && !botFail.target.uuid && botFail.actor?.name === 'Kit' && botFail.channelName === 'dev' && botFail.threadTitle === 'ヘッダーの余白を揃える');

    const replyPost = (postId, excerpt) => ({ channelId: 'c_dev', threadId: 'p_root', postId, title: 'ヘッダーの余白を揃える', excerpt, actor: { kind: 'bot', name: 'Kit', icon: '🦊' } });
    const firstReply = await sources.completion({ sessionId: 'bot', outcome: 'ok', completedAt: clock + 10, channelPost: replyPost('p_r1', '調べた結果です') });
    await sources.completion({ sessionId: 'bot', outcome: 'ok', completedAt: clock + 11, channelPost: replyPost('p_r2', '直しました') });
    const everyRow = () => {
      const rows = [];
      for (let before = null; ;) {
        const page = inbox.list({ limit: 100, before });
        rows.push(...page.items);
        before = page.items.at(-1)?.seq;
        if (!page.hasMore || before == null) return rows;
      }
    };
    const replyRows = () => everyRow().filter((x) => x.reply && x.target.threadId === 'p_root');
    t.ok('bot の返信の完了は投稿の書き出しを持つ。同じスレッドの未読の行は増えず、最新の投稿へ書き替わる',
      firstReply?.reply === true && firstReply.excerpt === '調べた結果です' && replyRows().length === 1 && replyRows()[0].id === firstReply.id
      && replyRows()[0].excerpt === '直しました' && replyRows()[0].target.postId === 'p_r2' && replyRows()[0].at === clock + 11, JSON.stringify(replyRows()));
    inbox.markRead({ ids: [firstReply.id] });
    await sources.completion({ sessionId: 'bot', outcome: 'ok', completedAt: clock + 12, channelPost: replyPost('p_r3', 'もう一度直しました') });
    t.ok('既読の返信の行は残し、新しい返信は別の行にする', replyRows().length === 2 && replyRows()[0].target.postId === 'p_r3' && replyRows()[1].target.postId === 'p_r2');

    lookups.views.delete('chat');
    await sources.permissionOpened({ id: 'card-9', sessionId: 'child', kind: 'tool', via: 'chat' });
    const asked = inbox.list({ filter: 'wait' }).items.find((x) => x.target.sessionId === 'chat' && x.outcome === undefined);
    t.ok('あなた待ち: 委譲の子の承認は、カードが出ている依頼元の会話へ飛ぶ。未読', asked && asked.unread === true && asked.ask === 'approval');
    await sources.permissionSettled({ id: 'card-9', answer: { allow: true }, kind: 'tool' });
    t.ok('決着で「承認済み」（allowed）・既読', (() => { const x = inbox.list({ filter: 'wait' }).items.find((r) => r.id === asked.id); return x.outcome === 'allowed' && x.unread === false && x.resolvedAt != null; })());
    const waitBefore = inbox.counts();
    await sources.permissionOpened({ id: 'card-hidden', sessionId: 'pulse', kind: 'tool' });
    t.ok('隠れた会話の承認は載せない', inbox.counts().waiting === waitBefore.waiting);
    // permissionOpened の非同期完了より先に permissionSettled が来ても、未決着のまま残らない
    const openFast = sources.permissionOpened({ id: 'card-race', sessionId: 'chat', kind: 'tool' });
    await sources.permissionSettled({ id: 'card-race', answer: { allow: false, messageKey: 'aborted' }, kind: 'tool' });
    await openFast;
    t.ok('permissionOpened の途中で permissionSettled が届いても未決着のまま残らない', inbox.counts().waiting === waitBefore.waiting
      && inbox.list({ filter: 'wait' }).items.find((x) => x.wait?.source?.card === 'card-race')?.outcome === 'cancelled');

    const post = (over = {}) => ({ type: 'channelPost', op: 'add', post: { id: 'p_m1', channelId: 'c_dev', threadId: 'p_root', at: clock + 100, author: { kind: 'bot', botId: 'b_kit' }, text: 'どうぞ @あなた', mentions: ['you'], ...over } });
    await sources.observe(post());
    await sources.observe(post({ op: 'edit' }));
    const men = inbox.list({ filter: 'mention' }).items;
    t.ok('@あなた: 人以外の投稿で 1 件（編集で重複しない）。書いた bot・チャンネル・スレッドの題・投稿へ飛ぶ', men.length === 1 && men[0].actor.name === 'Kit' && men[0].channelName === 'dev' && men[0].threadTitle === 'ヘッダーの余白を揃える' && men[0].target.postId === 'p_m1' && men[0].target.threadId === 'p_root');
    await sources.observe(post({ op: 'add', post: undefined }));
    await sources.observe({ type: 'channelPost', op: 'add', post: { ...post().post, id: 'p_h', author: { kind: 'human' } } });
    await sources.observe({ type: 'channelPost', op: 'add', post: { ...post().post, id: 'p_d', deletedAt: 1 } });
    await sources.observe({ type: 'channelPost', op: 'add', post: { ...post().post, id: 'p_n', mentions: ['b_kit'] } });
    t.ok('人の投稿・削除済み・@あなた でない投稿は載せない', inbox.list({ filter: 'mention' }).items.length === 1);
    await sources.observe({ type: 'channelPost', op: 'add', post: { ...post().post, id: 'p_top', threadId: null } });
    t.ok('流れの根の投稿（threadId なし）への @あなた は、その投稿がスレッドの根', inbox.list({ filter: 'mention' }).items.find((x) => x.target.postId === 'p_top')?.target.threadId === 'p_top');
    await sources.observe({ type: 'channelRead', channelId: 'c_dev', readAt: clock + 1000 });
    const mentionUnread = (id) => inbox.list({ filter: 'mention' }).items.find((x) => x.target.postId === id)?.unread;
    t.ok('投稿一覧を既読にすると根の通知だけが既読になる', mentionUnread('p_top') === false && mentionUnread('p_m1') === true);
    await sources.observe(post({ id: 'p_other_reply', threadId: 'p_other' }));
    await sources.observe({ type: 'channelRead', channelId: 'c_dev', threadId: 'p_root', readAt: clock + 1000 });
    t.ok('スレッドを既読にするとそのスレッドの通知だけが既読になる', mentionUnread('p_m1') === false && mentionUnread('p_other_reply') === true
      && inbox.list().items.find((x) => x.target.threadId === 'p_root' && x.kind === 'failed').unread === false);
    const quietSources = createNotificationSources({ inbox, store, channels: () => channels, bots: () => bots, mentionQuiet: async (channelId, threadId) => channelId === 'c_dev' && threadId === 'p_quiet' });
    await quietSources.observe(post({ id: 'p_q1', threadId: 'p_quiet' }));
    await quietSources.observe(post({ id: 'p_q2', threadId: 'p_loud' }));
    t.ok('@あなた: mentionQuiet が true のスレッド（ルーティンの通知オフ）は載せない・ほかのスレッドは載せる', !inbox.list({ filter: 'mention' }).items.some((x) => x.target.postId === 'p_q1') && inbox.list({ filter: 'mention' }).items.some((x) => x.target.postId === 'p_q2'));
    // 消した投稿を指す @ の通知は外す（ほかの投稿の通知は残す）
    await sources.observe({ type: 'channelPost', channelId: 'c_dev', op: 'delete', post: { id: 'p_q2', channelId: 'c_dev', threadId: 'p_loud', deletedAt: clock + 2000, text: '' } });
    t.ok('@あなた: 投稿を消すと、その投稿を指す通知を外す（ほかの投稿の通知は残す）', !inbox.list({ filter: 'mention' }).items.some((x) => x.target.postId === 'p_q2')
      && inbox.list({ filter: 'mention' }).items.some((x) => x.target.postId === 'p_m1'));
    await sources.observe({ type: 'channelsChanged', channel: { id: 'c_dev', archivedAt: 5 } });
    t.ok('channelsChanged でアーカイブされたチャンネルの行は消える', inbox.list({ limit: 100 }).items.every((x) => x.target.channelId !== 'c_dev'));
    await sources.sessionRemoved('chat');
    t.ok('会話を消すと（sessionRemoved）その会話の行が消える', inbox.list({ limit: 100 }).items.every((x) => x.target.sessionId !== 'chat'));

    // ---- ToDo の人の返事待ち（todoWaits）: 1 項目に 1 行。外れたら回答済み、題が変われば直す。会話の無い項目・隠れた会話は載せない
    const todoRows = () => inbox.list({ filter: 'wait', limit: 100 }).items.filter((x) => x.ask === 'todo');
    const waitOf = (over = {}) => ({ scope: { kind: 'session', id: 'todoChat' }, id: 'todo_a', title: '公開してよいか', text: '', sessionIds: ['todoChat'], ...over });
    await sources.todoWaits([waitOf(), waitOf({ id: 'todo_list', scope: { kind: 'list', id: 'l1' }, sessionIds: [] }),
      waitOf({ id: 'todo_hidden', scope: { kind: 'bot', id: 'b_kit' }, sessionIds: ['pulse'] })]);
    const tw = todoRows();
    t.ok('ToDo の返事待ち: 会話のある項目だけ、未読のあなた待ちの行になる（項目の題と持ち主つき）。会話の無い項目・隠れた会話は載せない',
      tw.length === 1 && tw[0].unread === true && tw[0].target.sessionId === 'todoChat' && tw[0].todoTitle === '公開してよいか'
      && tw[0].todo.id === 'todo_a' && tw[0].todo.scope.kind === 'session' && tw[0].todo.scope.id === 'todoChat', JSON.stringify(tw));
    const waitingWithTodo = inbox.counts().waiting;
    await sources.todoWaits([waitOf({ title: '公開してよいか（本番）' })]);
    t.ok('同じ項目は重ねて載せず、題が変われば行の題を直す', todoRows().length === 1 && todoRows()[0].todoTitle === '公開してよいか（本番）' && inbox.counts().waiting === waitingWithTodo);
    inbox.settleAllWaiting('cancelled');
    t.ok('起動時の決着（settleAllWaiting）でも ToDo の返事待ちの行は残る（ToDo の表が正本）', todoRows()[0].resolvedAt == null && inbox.counts().waiting === waitingWithTodo);
    await sources.todoWaits([]);
    const answered = todoRows()[0];
    t.ok('返事待ちが外れると回答済み（answered）で決着し、既読になる', answered.outcome === 'answered' && answered.unread === false && answered.resolvedAt != null
      && inbox.counts().waiting === waitingWithTodo - 1);
    await sources.todoWaits([waitOf()]);
    t.ok('もう一度返事待ちになれば、新しい行を載せる', todoRows().length === 2 && todoRows().filter((x) => x.resolvedAt == null).length === 1);
    const longTitle = 'あ'.repeat(300);
    await sources.todoWaits([waitOf({ title: longTitle })]);
    t.ok('通知の行に写す題は 200 字まで（項目の題は変えない）', [...todoRows()[0].todoTitle].length === 200);

    // ---- 前の版（0.49.1-alpha.7・8）が起動時に、外し忘れた古い返事待ちへ載せた行を、起動時に消す（adoptTodoWaits と todos の adoptWait）。
    // 古い項目は返事待ちにした時刻（humanWaitingAt）を持たない。最後の変更よりずっと後に載った行は消し、変更の直後に載った行は残して時刻を項目へ写す
    await sources.todoWaits([]);
    const todos = createTodos({ dataDir: dir, now });
    const chatScope = { kind: 'session', id: 'todoChat' };
    const legacy = (id, text, order, updatedAt) => ({ id, text, status: 'todo', order, after: [], links: [], external: { humanWaiting: true }, createdAt: 1, updatedAt });
    const handle = openData(dir);
    try {
      todoTable(handle.db).replace('session', 'todoChat', [legacy('todo_old', '外し忘れた質問', 1, clock - TODO_WAIT_ADOPT_MS * 1000), legacy('todo_live', '前の版で今聞いた質問', 2, clock)]);
    } finally { handle.release(); }
    // 前の版の集め直し（時刻を見ずに載せた）
    await sources.todoWaits([waitOf({ id: 'todo_old', title: '外し忘れた質問' }), waitOf({ id: 'todo_live', title: '前の版で今聞いた質問' })]);
    const unreadBeforeAdopt = inbox.counts().unread;
    const revBeforeAdopt = todos.list(chatScope).rev;
    const removedOld = sources.adoptTodoWaits((ref) => todos.adoptWait(ref));
    const openTodo = () => todoRows().filter((x) => x.resolvedAt == null);
    t.ok('起動時の片付け: 古い返事待ちへ載せた行だけ消え、未読も減る。変更の直後に載った行は残る',
      removedOld === 1 && openTodo().length === 1 && openTodo()[0].todo.id === 'todo_live' && !todoRows().some((x) => x.todo.id === 'todo_old') && inbox.counts().unread === unreadBeforeAdopt - 1, JSON.stringify(todoRows()));
    t.ok('残した行の時刻を項目へ写す（ToDo の版は上げない）。古い項目は今の決まりの返事待ちに入らない',
      todos.humanWaits().map((w) => w.id).join() === 'todo_live' && todos.list(chatScope).rev === revBeforeAdopt && todos.list(chatScope).items.find((x) => x.id === 'todo_old').humanWaiting === true);
    await sources.todoWaits(todos.humanWaits());
    t.ok('今の決まりの集め直しでも、残した 1 行のまま（古い項目の行は戻らない）。もう一度片付けても何も消さない',
      openTodo().length === 1 && openTodo()[0].todo.id === 'todo_live' && !todoRows().some((x) => x.todo.id === 'todo_old') && sources.adoptTodoWaits((ref) => todos.adoptWait(ref)) === 0);
    todos.close();
    const broken = createNotificationSources({ inbox: { add() { throw new Error('boom'); } }, store, log: () => {} });
    t.ok('書き込みの失敗は呼び出し元へ投げない（ターン・承認・投稿を止めない）', (await broken.completion({ sessionId: 'chat', outcome: 'ok', completedAt: 1 })) === null);
  } finally {
    inbox.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
