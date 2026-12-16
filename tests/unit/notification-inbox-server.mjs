// 通知の一覧をサーバー越しに（fake バックエンド）: 完了・失敗・あなた待ち（承認の成立と決着）が行になり、会話の既読・見ている会話（presence）で既読になる・
// bot の @あなた（チャンネルの投稿）が行になり、チャンネルの既読で既読になる・出来事 notificationsChanged が全接続へ・ops（notifications.list / count / markRead）・
// 再起動しても残り、再起動で消えた承認は決着する・会話を消すと行も消える。LLM もネットワークも使わない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { channelNoticeId } from '../../web/view-address.mjs';

export const name = 'notification-inbox-server';
export const title = '通知の一覧をサーバー越しに: 完了・失敗・あなた待ち・@あなた が行になる・既読の整合・再起動で残る・会話を消すと消える・ops';

const until = async (fn, { ms = 15_000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(40); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 600)}`);
};

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'notification-inbox-server-')));
  const servers = [], clients = [];
  try {
    const dataDir = path.join(tmp, 'data');
    const gates = await createFakeGates(tmp);
    const boot = async () => {
      const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_NOTIFY_MIN_TURN_MS: '0', ...gates.env }, dataDir, timeoutMs: 60_000 });
      const host = await open({ port: server.port, token: server.token });
      servers.push(server); clients.push(host);
      return { server, host, call: (op, args) => host.cmd('invoke', { op, args }) };
    };
    let { server, host, call } = await boot();
    const run = (prompt, sessionId = null) => host.runTurn({ prompt, sessionId, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 30_000 });
    const list = (args) => call('notifications.list', args);

    // ---- 完了
    let from = host.mark();
    const done = await run('echo:終わった');
    const completedAt = host.since(from).find((e) => e.type === 'turnEnd' && e.sessionId === done.sessionId)?.completedAt;
    const doneRow = await until(async () => (await list()).items.find((x) => x.kind === 'done' && x.target.sessionId === done.sessionId), { label: '完了の行' });
    // 会話の題は控えた時点で決まっていなければ無い（最初のターンの終わりは題の生成より早いことがある）。画面は会話の一覧の題を先に使う
    t.ok('ターンの完了が行になる（未読・最後の発言の uuid・時刻は completedAt）', doneRow.unread === true && (doneRow.title === undefined || doneRow.title === 'echo:終わった') && typeof doneRow.target.uuid === 'string' && doneRow.at === completedAt, JSON.stringify(doneRow));
    const changed = host.since(from).find((e) => e.type === 'notificationsChanged');
    t.ok('notificationsChanged が { unread, waiting } で全接続へ（会話の一覧は作り直さない）', changed && changed.unread === 1 && changed.waiting === 0 && changed.sessionId === null, JSON.stringify(changed));
    t.ok('notifications.count が同じ件数を返す', JSON.stringify(await call('notifications.count', {})) === JSON.stringify({ unread: 1, waiting: 0 }));

    // 会話の既読（markRead）で通知も既読
    await host.cmd('markRead', { reads: [[done.sessionId, completedAt]] });
    t.ok('会話の既読（markRead）で、その完了の通知も既読になる', (await list()).items.find((x) => x.id === doneRow.id).unread === false && (await call('notifications.count', {})).unread === 0);

    // ---- あなた待ち（承認）
    from = host.mark();
    const asking = run('ask');
    const perm = await host.waitFor((e) => e.type === 'permission' && !e.relay, { from, ms: 15_000 });
    const waitRow = await until(async () => (await list({ filter: 'wait' })).items.find((x) => x.target.sessionId === perm.sessionId), { label: 'あなた待ちの行' });
    t.ok('承認が成立すると、あなた待ちの行（未読・待っている）になる。件数の waiting も 1', waitRow.unread === true && waitRow.ask === 'approval' && waitRow.resolvedAt === undefined && (await call('notifications.count', {})).waiting === 1);
    await call('notifications.markRead', { ids: [waitRow.id] });
    t.ok('通知を既読にしても承認の waiting は残る', (await call('notifications.count', {})).waiting === 1);
    await call('notifications.markRead', { all: true });
    t.ok('すべて既読は件数だけ消し、解決前の waiting は残る', (await call('notifications.count', {})).unread === 0 && (await call('notifications.count', {})).waiting === 1);
    await host.cmd('resolvePermission', { id: perm.id, allow: true });
    await asking;
    const settled = await until(async () => { const x = (await list({ filter: 'wait' })).items.find((r) => r.id === waitRow.id); return x?.outcome ? x : null; }, { label: '決着' });
    t.ok('許可すると決着（outcome: allowed）。既読になり、waiting は 0', settled.outcome === 'allowed' && settled.unread === false && settled.resolvedAt > 0 && (await call('notifications.count', {})).waiting === 0);

    // 拒否・ターンの終了で取り消し
    from = host.mark();
    const denying = run('ask');
    const perm2 = await host.waitFor((e) => e.type === 'permission' && !e.relay, { from, ms: 15_000 });
    await host.cmd('resolvePermission', { id: perm2.id, allow: false });
    await denying;
    t.ok('拒否は denied', (await until(async () => (await list({ filter: 'wait' })).items.find((x) => x.outcome === 'denied'), { label: '拒否' })) !== null);

    // ---- 失敗
    const failed = await run('fail');
    const failRow = await until(async () => (await list()).items.find((x) => x.kind === 'failed' && x.target.sessionId === failed.sessionId), { label: '失敗の行' });
    t.ok('失敗が行になる（未読）', failRow.unread === true);

    // ---- 見ている会話: 描き終えた位置（presence の shownAt）までの通知（あなた待ち・完了・失敗）が既読になる
    const before = (await call('notifications.count', {})).unread;
    const unreadOf = async (id) => (await list()).items.find((x) => x.id === id)?.unread;
    // 読み込み中・読み込みに失敗した画面（shownAt を付けない）の報告では既読にしない。プッシュの判定（server-push-notify）はこの報告のまま
    await host.cmd('presence', { visible: true, sessionId: failed.sessionId });
    await sleep(150);
    t.ok('読み込みに失敗した画面の presence（shownAt なし）では、その会話の通知を既読にしない', await unreadOf(failRow.id) === true);
    const shown = await host.cmd('loadSession', { sessionId: failed.sessionId, live: true });
    t.ok('live の loadSession は、映す履歴の時点（shownAt。サーバーの時計）を返す', Number.isFinite(shown?.shownAt) && shown.shownAt >= failRow.at, String(shown?.shownAt));
    // 古い取得結果（失敗より前の時点）を描いた画面: その位置より後の通知は既読にしない
    await host.cmd('presence', { visible: true, sessionId: failed.sessionId, shownAt: failRow.at - 1 });
    await sleep(150);
    t.ok('表示した位置より後の通知は既読にしない（古い取得結果が遅れて描かれた）', await unreadOf(failRow.id) === true);
    await host.cmd('presence', { visible: true, sessionId: failed.sessionId, shownAt: shown.shownAt });
    t.ok('描き終えた位置（shownAt）まで見ると、その会話の未読の通知が既読になる', (await until(async () => await unreadOf(failRow.id) === false, { label: '既読' })) && (await call('notifications.count', {})).unread < before);
    const watched = await run('echo:見ている', failed.sessionId);
    const watchedRow = await until(async () => (await list()).items.find((x) => x.kind === 'done' && x.target.sessionId === failed.sessionId), { label: '見ている会話の完了' });
    t.ok('描き終えて見ている会話で終わったターンは、最初から既読で載る', watchedRow.unread === false && watched.sessionId === failed.sessionId);
    // 読み直し中（shownAt なし）の画面には映っていない。その間に終わったターンは未読で載る
    await host.cmd('presence', { visible: true, sessionId: failed.sessionId });
    await run('echo:読み込み中', failed.sessionId);
    const loadingRow = await until(async () => (await list()).items.find((x) => x.kind === 'done' && x.target.sessionId === failed.sessionId && x.id !== watchedRow.id), { label: '読み込み中の完了' });
    t.ok('描き終えていない画面を見ている間に終わったターンは、未読で載る', loadingRow.unread === true, JSON.stringify(loadingRow));
    await host.cmd('presence', { visible: false, sessionId: failed.sessionId });
    await call('notifications.markRead', { ids: [loadingRow.id] });

    // ---- ops: ids・all・ページ
    const fresh = await run('fail');
    await until(async () => (await list()).items.find((x) => x.kind === 'failed' && x.target.sessionId === fresh.sessionId), { label: '2 つ目の失敗' });
    const unreadIds = (await list()).items.filter((x) => x.unread).map((x) => x.id);
    const marked = await call('notifications.markRead', { ids: [unreadIds[0]] });
    t.ok('notifications.markRead（ids）で 1 件だけ既読。件数も返る', marked.changed === 1 && marked.unread === (await call('notifications.count', {})).unread);
    const page = await list({ limit: 2 });
    t.ok('notifications.list のページ（limit・hasMore・before）', page.items.length === 2 && page.hasMore === true && (await list({ limit: 2, before: page.items[1].seq })).items.every((x) => x.seq < page.items[1].seq));
    t.ok('不正な引数（limit 0・filter 違い）は INVALID で断る', await call('notifications.list', { limit: 0 }).then(() => false, () => true) && await call('notifications.list', { filter: 'x' }).then(() => false, () => true));

    // ---- @あなた（bot の返信）。スレッドの既読で既読
    await call('settings.set', { key: 'botEnabled', value: true });
    const owl = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const dev = await call('channels.create', { name: 'dev', members: [owl.id] });
    from = host.mark();
    const root = await call('channels.post', { channelId: dev.id, text: '@Owl echo:@あなた 確認してください' });
    const mention = await until(async () => (await list({ filter: 'mention' })).items.find((x) => x.target.channelId === dev.id), { ms: 20_000, label: '@あなた' });
    t.ok('bot の @あなた が行になる（書いた bot・チャンネル名・スレッドの題・投稿へ飛ぶ。未読）', mention.unread === true && mention.actor?.name === 'Owl' && mention.channelName === 'dev' && mention.target.threadId === root.id && typeof mention.target.postId === 'string' && mention.threadTitle.includes('@Owl'), JSON.stringify(mention));
    await call('channels.markRead', { channelId: dev.id, threadId: root.id, at: Date.now() });
    t.ok('スレッドを既読にすると、その通知も既読になる', (await until(async () => (await list({ filter: 'mention' })).items.find((x) => x.id === mention.id && x.unread === false), { label: '既読' })) !== null);

    // ---- bot の返事の失敗: 通知は、bot の中の会話でなく、失敗した返事のあるスレッドと返事の投稿を指す
    const rootFail = await call('channels.post', { channelId: dev.id, text: '@Owl fail' });
    const botFail = await until(async () => (await list()).items.find((x) => x.kind === 'failed' && x.target.channelId === dev.id), { ms: 20_000, label: 'bot の失敗の通知' });
    const failedPosts = (await call('channels.read', { channelId: dev.id, threadId: rootFail.id })).posts.filter((p) => p.state === 'failed' && p.turn);
    t.ok('bot の返事の失敗の通知は、元のスレッドと失敗した返事の投稿を指す（書いた bot つき・未読）',
      botFail.target.threadId === rootFail.id && failedPosts.length === 1 && botFail.target.postId === failedPosts[0].id && botFail.actor?.name === 'Owl' && botFail.unread === true,
      JSON.stringify([botFail, failedPosts.map((p) => p.id)]));

    // ---- bot のスレッドで、ターンが始まる前に失敗（contextBridge.open が断る）: 返事の投稿の保存を待たず、失敗の通知が出る
    const overflow = path.join(tmp, 'mcp-overflow');
    await fs.mkdir(path.join(overflow, '.git'), { recursive: true });
    await fs.writeFile(path.join(overflow, '.mcp.json'), JSON.stringify({ mcpServers: Object.fromEntries(
      Array.from({ length: 33 }, (_, i) => [`fixture${i}`, { command: process.execPath, args: ['--version'] }])) }));
    await host.cmd('setContextSettings', { cwd: overflow, place: overflow, kind: 'mcp', value: {
      owner: 'ply', user: { sources: [], excludePaths: [] }, directory: { sources: ['claude'], excludePaths: [] },
    } });
    const mole = await call('bots.create', { name: 'Mole', icon: '🐹', backend: 'fake' });
    await call('bots.update', { botId: mole.id, folders: [{ path: overflow, access: 'rw' }] });
    const broken = await call('channels.create', { name: 'broken-ci', members: [mole.id] });
    const rootStartFail = await call('channels.post', { channelId: broken.id, text: '@Mole echo:始まらない' });
    const startFail = await until(async () => (await list()).items.find((x) => x.kind === 'failed' && x.target.channelId === broken.id && x.target.threadId === rootStartFail.id), { ms: 20_000, label: '始まる前の失敗の通知' });
    t.ok('bot のスレッドで始まる前に失敗しても、失敗の通知はスレッドを指す（投稿の保存を待たない）',
      startFail.actor?.name === 'Mole' && startFail.unread === true && typeof startFail.target.sessionId === 'string', JSON.stringify(startFail));

    // ---- ルーティンの実行: 投稿を残した成功は bot のスレッドと同じく行と completionReady（投稿の行き先つき）になる。黙った成功は出さない。失敗は今までどおり
    // 名前は fake の台本（実行の本文は「名前\n指示」）。echo:… は返事を書く・"echo:" + [[no-reply]] は黙る印だけを返す・fail は失敗する
    const ops = await call('channels.create', { name: 'ops' });
    const routineRoots = async () => (await call('channels.read', { channelId: ops.id })).posts.filter((p) => p.author.kind === 'routine');
    const runRoutine = async (name, prompt) => {
      const routine = await call('routines.create', { name, botId: owl.id, channelId: ops.id, prompt, trigger: { kind: 'daily', at: '03:00', weekdaysOnly: false } });
      const started = host.mark();
      const ran = await call('routines.run', { routineId: routine.id });
      const root = await until(async () => { const p = (await routineRoots()).find((x) => x.id === ran.postId); return p && p.state !== 'working' && p.state !== 'waiting' ? p : null; }, { ms: 20_000, label: `${name} の実行の終わり` });
      return { root, started };
    };
    const posted = await runRoutine('echo:朝のまとめ', '今日のタスク');
    const routineDone = await until(async () => (await list()).items.find((x) => x.kind === 'done' && x.target.threadId === posted.root.id), { ms: 20_000, label: 'ルーティンの完了の行' });
    const routineReply = (await call('channels.read', { channelId: ops.id, threadId: posted.root.id })).posts.find((p) => p.turn?.botId === owl.id);
    const routineEvent = await until(() => host.since(posted.started).find((e) => e.type === 'completionReady' && e.channelPost?.threadId === posted.root.id), { label: 'ルーティンの completionReady' });
    t.ok('ルーティンが投稿を残して成功すると、一覧に完了の行（実行のスレッドと bot の投稿を指す・書いた bot つき・未読）が載る',
      routineDone.unread === true && routineDone.target.channelId === ops.id && routineDone.target.postId === routineReply?.id && routineDone.actor?.name === 'Owl'
      && routineReply.text.includes('今日のタスク'), JSON.stringify([routineDone, routineReply?.id]));
    t.ok('PC の通知の元になる completionReady に、実行のスレッドの投稿（channelPost）が付く',
      routineEvent.outcome === 'ok' && routineEvent.bot === 'routine' && routineEvent.channelPost.channelId === ops.id && routineEvent.channelPost.postId === routineReply.id, JSON.stringify(routineEvent));
    const silent = await runRoutine('echo:', '[[no-reply]]');
    await sleep(800);
    const silentPosts = (await call('channels.read', { channelId: ops.id, threadId: silent.root.id })).posts.filter((p) => p.turn?.botId === owl.id && p.state !== 'withdrawn');
    t.ok('ルーティンが何も投稿せずに成功すると、一覧にも completionReady（投稿つき）にも出ない',
      silent.root.state === 'done' && silentPosts.length === 0
      && !(await list()).items.some((x) => x.target.threadId === silent.root.id)
      && !host.since(silent.started).some((e) => e.type === 'completionReady' && (e.channelPost?.threadId === silent.root.id || e.outcome === 'ok' && e.bot === 'routine')),
      JSON.stringify([silent.root.state, silentPosts.map((p) => [p.state, p.text])]));
    const failing = await runRoutine('fail', '調べて');
    const routineFail = await until(async () => (await list()).items.find((x) => x.kind === 'failed' && x.target.threadId === failing.root.id), { ms: 20_000, label: 'ルーティンの失敗の行' });
    t.ok('ルーティンの失敗は今までどおり失敗の行（実行のスレッドを指す・未読）になる', routineFail.unread === true && routineFail.target.channelId === ops.id, JSON.stringify(routineFail));

    // ---- チャンネルの通知を切る（notify: false）: 完了・失敗・@あなた は一覧に載らず、completionReady は quiet（スマホ・この PC にも出さない）
    const hush = await call('channels.create', { name: 'hush', members: [owl.id] });
    await call('channels.update', { channelId: hush.id, notify: false });
    // 失敗の completionReady には投稿（channelPost）が付かない（会話の bot の居場所でチャンネルを引く）。始めてから来たものを outcome で見る
    const hushTurn = async (text, outcome) => {
      const started = host.mark();
      await call('channels.post', { channelId: hush.id, text });
      return until(() => host.since(started).find((e) => e.type === 'completionReady' && e.bot === 'thread' && e.outcome === outcome), { ms: 20_000, label: `通知を切ったチャンネルの completionReady（${outcome}）` });
    };
    const hushEvents = [await hushTurn('@Owl echo:@あなた 静かに', 'ok'), await hushTurn('@Owl fail', 'error')];
    t.ok('通知を切ったチャンネルの完了・失敗は completionReady に quiet: true が付く（スマホ・PC の通知を出さない）', hushEvents.every((e) => e.quiet === true), JSON.stringify(hushEvents));
    await call('channels.update', { channelId: hush.id, notify: true });
    const loudFrom = host.mark();
    const loud = await call('channels.post', { channelId: hush.id, text: '@Owl echo:@あなた また知らせて' });
    const loudEvent = await until(() => host.since(loudFrom).find((e) => e.type === 'completionReady' && e.channelPost?.threadId === loud.id), { ms: 20_000, label: '通知を戻した completionReady' });
    const loudMention = await until(async () => (await list({ filter: 'mention' })).items.find((x) => x.target.threadId === loud.id), { ms: 20_000, label: '通知を戻した @あなた' });
    t.ok('通知を入れ直すと、完了は quiet なしで知らせ、@あなた も一覧に載る', !('quiet' in loudEvent) && loudMention.unread === true, JSON.stringify([loudEvent, loudMention]));
    // 後から入れた知らせが載った時点で、切っていた間の分はもう載らない
    const hushRows = (await call('notifications.list', { limit: 100 })).items.filter((x) => x.target.channelId === hush.id && x.target.threadId !== loud.id);
    t.ok('通知を切っていた間の完了・失敗・@あなた は通知の一覧に載らない', hushRows.length === 0, JSON.stringify(hushRows));

    // ---- 作業中に見たスレッドは、離れていれば完了時に未読に戻る
    for (const visible of [false, true]) {
      const gate = visible ? 'stay' : 'leave';
      const started = host.mark();
      const thread = await call('channels.post', { channelId: dev.id, text: `@Owl bg 1 gate:${gate}` });
      const address = { channelId: dev.id, threadId: thread.id };
      const progress = await until(async () => (await call('channels.read', address)).posts
        .find(p => p.turn && p.state === 'working'), { label: '途中の返信' });
      if (!visible) {
        await call('channels.organizeThreads', { ...address, action: 'moveThread', statusId: 'archive' });
        const moved = (await call('channels.threads', { channelId: dev.id, perChannel: 50 })).threads.find(x => x.threadId === thread.id);
        t.ok('応答中のスレッドをアーカイブに移動できる', moved?.statusId === 'archive');
      }
      await call('channels.markRead', { ...address, at: progress.at });
      if (visible) await host.cmd('presence', { slot: 'channel', sessionId: channelNoticeId(address), visible, shownAt: progress.at });
      await gates.open(gate);
      const event = await until(() => host.since(started).find(e => e.type === 'completionReady'
        && e.channelPost?.threadId === thread.id), { label: 'bot の完了' });
      const row = await until(async () => (await list()).items.find(x => x.kind === 'done'
        && x.target.threadId === thread.id), { label: 'bot の通知一覧' });
      const completed = (await call('channels.read', address)).posts.find(p => p.id === row.target.postId);
      t.ok(visible ? '返信を表示中の完了通知は最初から既読' : '離れた後の完了通知は未読で返信を指す',
        row.unread === !visible && row.threadTitle.includes(gate) && row.at === completed?.completedAt
        && row.at === event.completedAt && completed.completedAt > progress.at, JSON.stringify(row));
      if (!visible) {
        const index = await call('channels.threads', { channelId: row.target.channelId, perChannel: 50 });
        t.ok('完了後もアーカイブに残り、通知のスレッドは未読になる',
          index.threads.some(x => x.threadId === row.target.threadId && x.statusId === 'archive' && x.unread));
      }
    }
    await host.cmd('presence', { slot: 'channel', sessionId: null, visible: false });

    // ---- 文字の質問（ToDo の humanWaiting）: 入力欄の上の「あなた待ち」の元（notifications.waits）に載り、
    // 人が同じ会話に送ると（リンクが無くても）消え、ToDo の返事待ちも外れる（双方向）
    const asker = await run('echo:公開してよいですか');
    await call('todos.add', { sessionId: asker.sessionId, items: [{ text: '公開してよいか', humanWaiting: true }] });
    const textWait = await until(async () => (await call('notifications.waits', {})).items.find((x) => x.wait.ask === 'text' && x.target.sessionId === asker.sessionId), { label: '文字の質問' });
    t.ok('ToDo の返事待ちは文字の質問として notifications.waits に載る（場所は会話、askedIn は止まったターンの最後の AI の発言）',
      textWait.wait.place.id === `s/${asker.sessionId}` && /^s\/[^/]+\/[^/]+$/.test(textWait.wait.askedIn ?? '') && textWait.wait.askedIn.startsWith(`s/${asker.sessionId}/`)
      && (await call('notifications.waits', {})).waiting === (await call('notifications.count', {})).waiting, JSON.stringify(textWait.wait));
    from = host.mark();
    await host.cmd('sendMessage', { sessionId: asker.sessionId, messageId: 'answer-text-0001', prompt: 'echo:はい、公開して' });
    await host.waitFor((e) => e.type === 'turnEnd' && e.sessionId === asker.sessionId, { from, ms: 30_000 });
    await until(async () => !(await call('notifications.waits', {})).items.some((x) => x.id === textWait.id), { label: '発言で答えた' });
    const answeredItem = (await call('todos.list', { sessionId: asker.sessionId })).items.find((x) => x.text === '公開してよいか');
    t.ok('同じ会話に人が送ると文字の質問は消え（回答済み）、ToDo の返事待ちも外れる', answeredItem && !answeredItem.humanWaiting, JSON.stringify(answeredItem));
    const settledText = await call('notifications.waits', { known: [textWait.id] });
    t.ok('notifications.waits {known}: 消えた待ちの決着は answered', settledText.settled?.find((x) => x.id === textWait.id)?.outcome === 'answered', JSON.stringify(settledText.settled));

    // ---- 再起動
    const ids = (await list({ limit: 100 })).items.map((x) => x.id).join();
    await server.stop();
    ({ server, host, call } = await boot());
    t.ok('再起動しても通知の一覧が残る', (await call('notifications.list', { limit: 100 })).items.map((x) => x.id).join() === ids);

    // 再起動で消えた承認（メモリにしか無い）は、決着させて起動する
    from = host.mark();
    const pending = run('ask');
    const perm3 = await host.waitFor((e) => e.type === 'permission' && !e.relay, { from, ms: 15_000 });
    pending.catch(() => {});
    await until(async () => (await call('notifications.count', {})).waiting === 1, { label: '承認の待ち' });
    await server.stop();
    ({ server, host, call } = await boot());
    const afterRestart = await call('notifications.list', { filter: 'wait', limit: 100 });
    t.ok('再起動で承認は消える。待っていたあなた待ちは取り消し（cancelled）で決着し、waiting は 0', afterRestart.waiting === 0 && afterRestart.items.find((x) => x.target.sessionId === perm3.sessionId)?.outcome === 'cancelled', JSON.stringify(afterRestart.items.map((x) => x.outcome)));

    // ---- 会話を消すと行も消える
    const all = (await call('notifications.list', { limit: 100 })).items;
    const victim = all.find((x) => x.kind === 'done' && x.target.sessionId === done.sessionId);
    t.ok('（前提）消す会話の行がある', !!victim);
    await host.cmd('deleteSession', { sessionId: done.sessionId });
    t.ok('会話を消すと、その会話の通知の行も消える', (await until(async () => (await call('notifications.list', { limit: 100 })).items.every((x) => x.target.sessionId !== done.sessionId), { label: '削除' })) === true);

    // ---- チャンネルをアーカイブすると行が消える
    await call('channels.archive', { channelId: dev.id, on: true });
    t.ok('チャンネルをアーカイブすると、そのチャンネルの通知の行も消える', (await until(async () => (await call('notifications.list', { limit: 100 })).items.every((x) => x.target.channelId !== dev.id), { label: 'アーカイブ' })) === true);
  } finally {
    for (const c of clients) c.close();
    for (const s of servers) await s.stop().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
