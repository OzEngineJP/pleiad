// スレッドの索引（core/channels/service.mjs の threads・setThreadStatus・markRead の threadId。docs/specs/host.md）。
// 脇の 2 つの並べ方（チャンネル｜状態）の材料: チャンネルごとの最近のスレッド・件数・未読・状態。実ファイルを一時ディレクトリに置いて確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ChannelError, createChannelService, THREADS_PER_CHANNEL } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { applyThreadPatch, emptyThread, threadTitle } from '../../core/channels/threads.mjs';
import { footTitle } from '../../web/channels/foot-title.mjs';

export const name = 'channels-threads-index';
export const title = 'スレッドの索引: チャンネルごとの最近のスレッド・件数・未読・状態・スレッドの既読';

const HUMAN = { kind: 'human' };
const BOT = { kind: 'bot', botId: 'b_owl' };
const codeOf = async (fn) => { try { await fn(); return null; } catch (e) { return e instanceof ChannelError ? e.code : `other:${e.message}`; } };

export default async function (t) {
  // ---- 題・状態の欄（純粋）
  const bots = ['マイケル', 'a', 'b', 'Owl', 'Kit'].map(name => ({ id: name, name }));
  t.ok('題は冒頭の宛先を外し、残りの複数行から作る', threadTitle('@マイケル \n本文', { bots }) === '本文' && threadTitle('@Owl @Kit  依存を更新して\n詳しく', { bots }) === '依存を更新して 詳しく');
  t.ok('題は連続した宛先・文中の @・添付だけ・空を決められた形にする', threadTitle('@a @b 本文') === '本文' && threadTitle('本文中の @ を残す') === '本文中の @ を残す'
    && threadTitle('[添付] D:/work/report.pdf') === 'report.pdf' && threadTitle('') === '新しいスレッド' && threadTitle('\n\n@Owl') === '新しいスレッド');
  const base = emptyThread('c_a', 'p_1', 1);
  t.ok('status は付けて・外せる（空・null）', applyThreadPatch(base, { status: ' レビュー ' }, 2).status === 'レビュー'
    && !('status' in applyThreadPatch({ ...base, status: 'x' }, { status: '' }, 2)) && !('status' in applyThreadPatch({ ...base, status: 'x' }, { status: null }, 2)));
  t.ok('status は 60 字まで', (() => { try { applyThreadPatch(base, { status: 'あ'.repeat(61) }, 2); return false; } catch { return true; } })());
  // 題の出どころ（titleSource）: AI の題は人の題を書き換えず、人が付けた・消した題は印を 'human' にする
  const aiTitled = applyThreadPatch(applyThreadPatch(base, { titleSource: 'pending' }, 2), { aiTitle: ' AI の  題 ' }, 3);
  t.ok('AI の題は印が pending のスレッドに付き、印が auto になる（空白は詰める）', aiTitled.title === 'AI の 題' && aiTitled.titleSource === 'auto');
  const humanTitled = applyThreadPatch(base, { title: '人の題' }, 2);
  t.ok('人が題を付けたら印は human。AI の題は書き換えない', humanTitled.titleSource === 'human' && applyThreadPatch(humanTitled, { aiTitle: 'AI の題' }, 3).title === '人の題');
  const cleared = applyThreadPatch(aiTitled, { title: null }, 4);
  t.ok('人が題を消したら題は外れて印は human のまま。AI の題はもう付かない', !('title' in cleared) && cleared.titleSource === 'human' && !('title' in applyThreadPatch(cleared, { aiTitle: 'AI の題' }, 5)));
  t.ok('failed は印だけを残し、題は付かない', (() => { const f = applyThreadPatch(base, { titleSource: 'failed' }, 2); return f.titleSource === 'failed' && !('title' in f); })());
  t.ok('titleSource は pending / failed だけ、aiTitle は空・長すぎるものを断る', (() => {
    const bad = (patch) => { try { applyThreadPatch(base, patch, 2); return false; } catch { return true; } };
    return bad({ titleSource: 'human' }) && bad({ titleSource: 'auto' }) && bad({ aiTitle: '  ' }) && bad({ aiTitle: 'あ'.repeat(121) });
  })());
  t.ok('足元の題: 1 行目と同じ（空白の違いだけ）・空・autoTitle の無い行は出さない', footTitle({ title: ' 仕事  1 ', autoTitle: '仕事 1' }) === ''
    && footTitle({ title: '', autoTitle: '仕事 1' }) === '' && footTitle({ title: 'AI の題' }) === '' && footTitle(null) === ''
    && footTitle({ title: 'AI の題', autoTitle: '仕事 1' }) === 'AI の題');
  t.ok('readAt は進める向きにだけ動く', applyThreadPatch({ ...base, readAt: 500 }, { readAt: 300 }, 2).readAt === 500 && applyThreadPatch(base, { readAt: 300 }, 2).readAt === 300);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channels-threads-index-'));
  let clock = 1_000;
  const events = [];
  const member = { uid: 'u_member', name: '花子' };
  const places = memoryPlaces();
  const service = createChannelService({
    places,
    dir: path.join(tmp, 'channels'), now: () => ++clock, emit: (e) => events.push(e),
    listBots: () => bots, listPeople: () => [member], ownerUid: () => 'u_owner',
  });
  try {
    await service.start();
    const a = (await service.create({ name: 'alpha' }, HUMAN)).id ?? (await service.list()).find((c) => c.name === 'alpha').id;
    const b = (await service.create({ name: 'beta' }, HUMAN)).id ?? (await service.list()).find((c) => c.name === 'beta').id;
    const post = async (channelId, text, threadId = null, author = HUMAN) => (await service.post({ channelId, threadId, text }, author)).id;
    // alpha: 根 7 本。そのうち 6 本に返信（最後の返信の時刻がばらける）、1 本は返信なし（スレッドではない）
    const roots = [];
    for (let i = 0; i < 7; i++) roots.push(await post(a, `@Owl 仕事 ${i}`));
    for (let i = 0; i < 6; i++) await post(a, `返信 ${i}`, roots[i], BOT);
    await service.post({ channelId: a, threadId: roots[2], text: '最後の返信', attachments: [{ path: 'D:/work/report.png' }] }, BOT);
    // beta: 返信 1 本
    const bRoot = await post(b, 'ベータの根');
    await post(b, 'ベータの返信', bRoot, BOT);

    const bounded = await service.threadIndex({ channelId: a, perChannel: 2 });
    t.ok('指定した上限を守り、総数も返す', bounded.threads.length === 2 && bounded.totals[a] === 6);
    const single = await service.list({ channelId: a });
    t.ok('指定したチャンネルだけ未読を数える', single.length === 1 && single[0].id === a && single[0].unreadThreads === 6);
    const summary = (await service.list()).find(row => row.id === a);
    t.ok('先頭 2 件より後も含めて未読スレッドを数え、同じスレッドの返信はまとめる', summary.unreadThreads === 6);
    const center = await service.read({ channelId: a, channelFeed: true, around: roots[2], limit: 3 });
    t.ok('指定した親の前後だけに状態を同梱する', center.posts.map(p => p.id).join() === roots.slice(1, 4).join()
      && center.rows.length === 3 && center.rows.every(row => roots.slice(1, 4).includes(row.threadId)));
    const earlier = await service.read({ channelId: a, before: center.nextBefore, limit: 2 });
    const nextPage = await service.read({ channelId: a, after: center.nextAfter, limit: 2 });
    t.ok('前後どちらも境界を重ねない', earlier.posts.map(p => p.id).join() === roots[0]
      && nextPage.posts.map(p => p.id).join() === roots.slice(4, 6).join());
    const firstReply = (await service.read({ channelId: a, threadId: roots[2] })).posts[1];
    const near = await service.read({ channelId: a, threadId: roots[2], around: firstReply.id, limit: 1 });
    const rest = await service.read({ channelId: a, threadId: roots[2], after: near.nextAfter, limit: 1 });
    t.ok('返信の前後取得は初回だけ親を含む', near.posts.length === 2 && near.nextAfter === firstReply.id
      && rest.threads.length === 0 && rest.posts.length === 1 && rest.posts[0].text === '最後の返信');
    const idx = await service.threadIndex();
    const alpha = idx.threads.filter((x) => x.channelId === a);
    t.ok('返信のある根だけがスレッド（返信の無い根は入れない）', idx.totals[a] === 6 && idx.totals[b] === 1, JSON.stringify(idx.totals));
    t.ok(`チャンネルごとに既定 ${THREADS_PER_CHANNEL} 件・最後の動きの新しい順`, alpha.length === THREADS_PER_CHANNEL && alpha[0].threadId === roots[2]
      && alpha.every((x, i) => i === 0 || alpha[i - 1].lastAt >= x.lastAt), JSON.stringify(alpha.map((x) => x.title)));
    t.ok('行の形: 題（@ を外す）・返信の数・未読・状態。添付の合計は読まない', alpha[0].title === '仕事 2' && alpha[0].count === 2 && alpha[0].unread === true && alpha[0].state === 'idle' && Array.isArray(alpha[0].bots) && !('files' in alpha[0]));
    t.ok('指定した上限まで読む', (await service.threadIndex({ perChannel: 50 })).threads.filter((x) => x.channelId === a).length === 6);
    t.ok('channelId でそのチャンネルだけ', (await service.threadIndex({ channelId: b })).threads.map((x) => x.threadId).join() === bRoot);
    t.ok('知らないチャンネルは断る', await codeOf(() => service.threadIndex({ channelId: 'c_nope' })) === 'CHANNEL_NOT_FOUND');

    // ---- 進行中の通話の開始の投稿は、返信が無くてもスレッドとして出る（終わったら外れる。ほかの system の投稿は今までどおり出ない）
    const g = (await service.create({ name: 'gamma' }, HUMAN)).id ?? (await service.list()).find((c) => c.name === 'gamma').id;
    const room = { kind: 'channel', channelId: g };
    const startedAt = 1_000;
    const callStart = (call) => ({ kind: 'callStarted', call, room, startedAt });
    const live = await service.writeCallNotice({ channelId: g, threadId: null, text: '通話が始まりました', notice: callStart('call-live') });
    const done = await service.writeCallNotice({ channelId: g, threadId: null, text: '通話が始まりました', notice: callStart('call-done') });
    await service.writeCallNotice({ channelId: g, threadId: done.id, text: '通話が終わりました',
      notice: { kind: 'callEnded', call: 'call-done', startId: done.id, startedAt, endedAt: 2_000, keep: false, count: 1 } });
    const plain = await service.post({ channelId: g, text: '知らせ' }, { kind: 'system' });
    const gammaRows = (await service.threadIndex({ channelId: g, perChannel: 50 })).threads;
    t.ok('進行中の通話の開始の投稿は返信 0 件でもスレッドの一覧に出る', gammaRows.some((x) => x.threadId === live.id && x.count === 0));
    t.ok('終わった通話は一覧に出る（リカップが返信）が、ほかの system の投稿は出ない', gammaRows.some((x) => x.threadId === done.id && x.count === 1) && !gammaRows.some((x) => x.threadId === plain.id));
    t.ok('進行中の通話の投稿は全チャンネルの一覧にも出る', (await service.threadIndex({ perChannel: 50 })).threads.some((x) => x.channelId === g && x.threadId === live.id));

    // ---- 状態（チャンネルのスレッドはチャンネルの状態の組。会話の状態とは別）
    const st = await service.setThreadStatus({ channelId: a, threadId: roots[2], status: 'レビュー' }, HUMAN);
    const statusIdOfRow = async (threadId, channelId = a) => (await service.threadIndex({ channelId, perChannel: 50 })).threads.find((x) => x.threadId === threadId)?.statusId;
    t.ok('無い名前を付けると組に状態ができ、索引に id で出る・出来事 channelThread', st.status === 'レビュー' && Boolean(st.statusId)
      && (await service.get({ channelId: a })).threadStatuses.map((s) => s.name).join() === 'レビュー'
      && await statusIdOfRow(roots[2]) === st.statusId
      && events.some((e) => e.type === 'channelThread' && e.threadId === roots[2] && e.thread.statusId === st.statusId));
    t.ok('同じワークスペースの別のチャンネルの組は変わらない', (await service.get({ channelId: b })).threadStatuses.length === 0);
    await service.setThreadStatus({ channelId: a, threadId: roots[2], status: '' }, HUMAN);
    t.ok('空にすると外れる', !await statusIdOfRow(roots[2]));
    t.ok('根でない投稿・知らない投稿は断る', await codeOf(() => service.setThreadStatus({ channelId: a, threadId: 'p_nope', status: 'x' }, HUMAN)) === 'POST_NOT_FOUND');
    t.ok('組に無い statusId は断る', await codeOf(() => service.setThreadStatus({ channelId: a, threadId: roots[2], statusId: 'nope' }, HUMAN)) === 'INVALID');
    // 状態だけ付いた（返信の無い）根も、状態を持つのでスレッドとして出る
    const later6 = await service.setThreadStatus({ channelId: a, threadId: roots[6], status: 'あとで' }, HUMAN);
    t.ok('状態を持つ根は返信が無くても索引に出る', (await service.threadIndex({ channelId: a, perChannel: 50 })).threads.some((x) => x.threadId === roots[6] && x.statusId === later6.statusId && x.count === 0));
    // 人がスレッドを始める投稿に状態を付けられる。チャンネルでは組にある名前だけ（会話の状態の絞り込みから状態を作らない）
    const bReview = (await service.organizeThreads({ channelId: b, action: 'createStatus', name: 'レビュー' })).changed.status;
    const started = (await service.post({ channelId: b, text: '状態つきの根', status: 'レビュー' }, HUMAN)).id;
    const unknown = (await service.post({ channelId: b, text: '知らない状態の根', status: '作業中' }, HUMAN)).id;
    t.ok('人がスレッドを始める投稿の status は、そのチャンネルの組にあればそのスレッドの状態になる', await statusIdOfRow(started, b) === bReview.id && bReview.id !== st.statusId);
    t.ok('組に無い名前では状態を作らない', !await statusIdOfRow(unknown, b) && !(await service.get({ channelId: b })).threadStatuses.some((s) => s.name === '作業中'));
    t.ok('返信・bot の投稿の status は断る', await codeOf(() => service.post({ channelId: b, threadId: started, text: 'x', status: '作業中' }, HUMAN)) === 'INVALID'
      && await codeOf(() => service.post({ channelId: b, text: 'x', status: '作業中' }, BOT)) === 'INVALID');
    t.ok('固定の名前（アーカイブ）はアーカイブへ移す', (await service.setThreadStatus({ channelId: b, threadId: unknown, status: 'アーカイブ' }, HUMAN)).statusId === 'archive');

    // ---- 題（根の投稿は変えない）
    const titled = await service.setThreadTitle({ channelId: a, threadId: roots[3], title: '  依存の  更新 ' }, HUMAN);
    t.ok('題を付けると索引の題が替わる（空白は詰める）', titled.title === '依存の 更新' && (await service.threadIndex({ channelId: a, perChannel: 50 })).threads.find((x) => x.threadId === roots[3]).title === '依存の 更新');
    const titleArgs = { channelId: a, threadId: roots[3] };
    t.ok('スレッドを読むと手入力の題と自動の題を受け取る', (await service.read(titleArgs)).threads[0].title === titled.title);
    await service.setThreadTitle({ ...titleArgs, title: '' }, HUMAN);
    let shown = (await service.read(titleArgs)).threads[0];
    t.ok('空にすると見出しも索引も自動の題に戻る', !shown.title && shown.autoTitle === '仕事 3'
      && (await service.threadIndex({ channelId: a, perChannel: 50 })).threads.find((x) => x.threadId === roots[3]).title === shown.autoTitle);
    await service.edit({ channelId: a, postId: roots[3], text: '@Owl\n編集後の本文' }, HUMAN);
    shown = (await service.read(titleArgs)).threads[0];
    t.ok('根の投稿の編集は開いているスレッドにも自動の題を配る', shown.autoTitle === '編集後の本文'
      && events.some(e => e.type === 'channelPost' && e.post.id === roots[3] && e.autoTitle === shown.autoTitle));
    // 流れの投稿の下の題（web/channels/foot-title.mjs）は、行の title と autoTitle だけで決める（本文は読まない）
    const rowOf = async (threadId) => (await service.threadIndex({ channelId: a, perChannel: 50 })).threads.find((x) => x.threadId === threadId);
    const untitled = await rowOf(roots[3]);
    await service.setThreadTitle({ ...titleArgs, title: '依存の更新' }, HUMAN);
    const retitled = await rowOf(roots[3]);
    t.ok('索引の行は 1 行目から作る題（autoTitle）も持つ。題が無ければ title と同じ', untitled.autoTitle === '編集後の本文' && untitled.title === untitled.autoTitle
      && retitled.autoTitle === '編集後の本文' && retitled.title === '依存の更新');
    t.ok('足元の題は、1 行目と違う題があるときだけ', footTitle(retitled) === '依存の更新' && footTitle(untitled) === '');

    // ---- スレッドの既読
    const before = (await service.threadIndex({ channelId: a, perChannel: 50 })).threads.find((x) => x.threadId === roots[0]);
    await service.markRead({ channelId: a, threadId: roots[0], at: clock });
    const after = await service.threadIndex({ channelId: a, perChannel: 50 });
    t.ok('スレッドを読むと、その行の未読が消える', before.unread === true && after.threads.find((x) => x.threadId === roots[0]).unread === false);
    const later = await post(a, '新しい返信', roots[1], BOT);
    t.ok('読んだ後の返信は未読', Boolean(later) && (await service.threadIndex({ channelId: a, perChannel: 50 })).threads.find((x) => x.threadId === roots[1]).unread === true);

    const sessionId = 's_completion';
    const turn = { botId: BOT.botId, sessionId };
    const reply = await service.post({ channelId: a, threadId: roots[0], text: '途中の返信', turn, state: 'working' }, BOT);
    const direct = await service.post({ channelId: a, text: 'チャンネル直下の投稿' }, BOT);
    const unread = async (threadId) => (await service.threadIndex({ channelId: a, perChannel: 50 })).threads.find(row => row.threadId === threadId).unread;
    await service.markRead({ channelId: a, threadId: roots[0], at: reply.at });
    t.ok('途中の返信を読み、別スレッドとチャンネル直下の未読を残す',
      !await unread(roots[0]) && await unread(roots[1]) && (await service.list()).find(c => c.id === a).directUnread === 1);
    await service.edit({ channelId: a, postId: reply.id, state: 'done' }, BOT);
    const completedAt = ++clock;
    const saved = await service.completePost({ channelId: a, postId: reply.id, sessionId, completedAt });
    t.ok('投稿時刻はそのまま、先に読んで離れた返信は完了時刻で再び未読になる',
      saved.at === reply.at && saved.completedAt === completedAt && await unread(roots[0]));
    await service.markRead({ channelId: a, threadId: roots[0], at: completedAt });
    t.ok('完了を表示したスレッドだけ既読になる',
      !await unread(roots[0]) && await unread(roots[1]) && (await service.list()).find(c => c.id === a).directUnread === 1);
    await service.markRead({ channelId: a, at: direct.at });
    await service.withdraw({ channelId: a, postIds: [direct.id] });

    const organize = (action, args = {}) => service.organizeThreads({ channelId: a, action, ...args });
    // 状態ごとのスレッドの id（索引から。'' = 状態なし）
    const grouped = async (svc = service) => {
      const { threads } = await svc.threadIndex({ channelId: a, perChannel: 50, everyRoot: true });
      const map = new Map();
      for (const row of threads) map.set(row.statusId ?? '', [...(map.get(row.statusId ?? '') ?? []), row.threadId]);
      return map;
    };
    const names = (channel) => channel.threadStatuses.map((s) => s.name).join();
    t.ok('everyRoot では返信も状態も無い根も出る（取り下げた投稿は出ない）', (await service.threadIndex({ channelId: a, perChannel: 50, everyRoot: true })).threads.length === roots.length);
    const created = await organize('createStatus', { name: 'First', icon: '🚧' });
    const first = created.changed.status.id;
    const second = (await organize('createFolder', { name: 'Second' })).changed.status.id;
    await organize('renameStatus', { statusId: first, name: 'Renamed' });
    const reordered = await organize('moveFolder', { folderId: second, beforeId: first });
    t.ok('状態の作成・改名・並べ替え（前の版の名前でも同じ）', names(reordered) === 'レビュー,あとで,Second,Renamed'
      && reordered.threadStatuses.find((s) => s.id === first).icon === '🚧');
    t.ok('アイコンを変え・外せる', (await organize('setStatusIcon', { statusId: first, icon: '' })).threadStatuses.find((s) => s.id === first).icon === undefined
      && (await organize('setStatusIcon', { statusId: first, icon: '✅' })).threadStatuses.find((s) => s.id === first).icon === '✅');
    t.ok('同じ名前・固定の名前・空の名前は断る', await codeOf(() => organize('createStatus', { name: 'renamed' })) === 'INVALID'
      && await codeOf(() => organize('createStatus', { name: 'アーカイブ' })) === 'INVALID'
      && await codeOf(() => organize('renameStatus', { statusId: first, name: '状態なし' })) === 'INVALID');
    await organize('moveThread', { threadId: roots[6], statusId: first });
    await organize('moveThread', { threadId: roots[3], folderId: first });
    t.ok('スレッドを状態へ移す', (await grouped()).get(first).sort().join() === [roots[3], roots[6]].sort().join());

    const archive = () => organize('moveThread', { threadId: roots[6], statusId: 'archive' });
    await service.threads.update(a, roots[6], { sessions: { b_owl: 's_active' }, state: 'working' });
    await archive();
    t.ok('応答中もアーカイブへ移せる', (await grouped()).get('archive').includes(roots[6]));
    await organize('restoreThread', { threadId: roots[6] });
    t.ok('アーカイブから前の状態へ戻せる', (await grouped()).get(first).includes(roots[6]));
    await service.threads.update(a, roots[6], { state: 'waiting', live: { b_owl: 'waiting' } });
    await archive();
    t.ok('あなた待ちもアーカイブへ移せる', (await grouped()).get('archive').includes(roots[6])
      && (await service.threadIndex({ channelId: a, perChannel: 50 })).threads.find((r) => r.threadId === roots[6]).restoreTo === first);
    const readFeed = (args = {}) => service.read({ channelId: a, channelFeed: true, ...args });
    const newest = await readFeed({ limit: 2 });
    t.ok('Feed excludes archived roots before limiting results, and default reads retain them',
      newest.posts.map(p => p.id).join() === [roots[4], roots[5]].join()
      && (await service.read({ channelId: a, limit: 1 })).posts[0]?.id === roots[6]);
    await organize('moveThread', { threadId: newest.nextBefore, statusId: 'archive' });
    const older = await readFeed({ before: newest.nextBefore, limit: 2 });
    t.ok('Archived cursor still resolves to the original boundary',
      older.posts.map(p => p.id).join() === [roots[2], roots[3]].join());
    const refreshed = await readFeed({ feedThrough: newest.nextBefore });
    t.ok('An open feed can refresh through the archived cursor',
      refreshed.posts.map(p => p.id).join() === roots[5] && refreshed.nextBefore === newest.nextBefore);
    await organize('restoreThread', { threadId: newest.nextBefore });
    t.ok('An open feed gets the restored post in timeline order',
      (await readFeed({ feedThrough: newest.nextBefore })).posts.map(p => p.id).join() === [roots[4], roots[5]].join());
    await service.threads.update(a, roots[6], { state: 'working', live: { b_owl: 'working' } });
    t.ok('アーカイブ内で作業を再開しても所属が変わらない', (await grouped()).get('archive').includes(roots[6]));
    const reader = createChannelService({ places, dir: path.join(tmp, 'channels') });
    try {
      await reader.start();
      const saved = (await reader.list()).find(channel => channel.id === a);
      const index = await reader.threadIndex({ channelId: a, perChannel: 50 });
      t.ok('保存を読み直してもアーカイブ・並び・戻り先が残る',
        (await grouped(reader)).get('archive').join() === roots[6]
        && names(saved) === 'レビュー,あとで,Second,Renamed'
        && index.threads.find(row => row.threadId === roots[6]).restoreTo === first);
      t.ok('アーカイブしたスレッドを検索と直接読み取りで開ける',
        (await reader.search({ channelId: a, query: '仕事 6' })).hits.some(hit => hit.threadId === roots[6] && hit.postId === roots[6])
        && (await reader.read({ channelId: a, threadId: roots[6] })).posts[0]?.id === roots[6]);
    } finally {
      await reader.close();
    }
    await organize('restoreThread', { threadId: roots[6] });
    t.ok('アーカイブから元の状態へ戻せる', (await grouped()).get(first).sort().join() === [roots[3], roots[6]].sort().join());
    await organize('moveThread', { threadId: roots[6], statusId: second });
    await organize('moveThread', { threadId: roots[6], folderId: 'root' });
    t.ok('別の状態を経由して状態なしへ移せる', (await grouped()).get('').includes(roots[6]) && !(await grouped()).get(second));

    // 状態を消すと、その状態のスレッドは状態なしへ。返った removed で元に戻せる
    const removed = (await organize('deleteStatus', { statusId: first })).changed.removed;
    t.ok('状態を消すとスレッドは状態なしへ移り、どれを動かしたかが返る', removed.status.name === 'Renamed' && removed.index === 3
      && removed.threads.map((x) => x.threadId).join() === roots[3] && (await grouped()).get('').includes(roots[3]));
    const back = await organize('restoreStatus', { status: removed.status, index: removed.index, threads: removed.threads });
    t.ok('消した状態を同じ id・位置に戻し、スレッドも戻る', names(back) === 'レビュー,あとで,Second,Renamed' && back.threadStatuses[3].id === first
      && (await grouped()).get(first).join() === roots[3]);
    for (const threadId of roots) await organize('moveThread', { threadId, statusId: 'archive' });
    const empty = await readFeed();
    t.ok('A feed with every thread archived is empty and has no next page', !empty.posts.length && !empty.nextBefore);

    // includeArchived: false はアーカイブを件数で切る前に除く（新しい順の先頭がアーカイブで埋まっても、未アーカイブが押し出されない）
    const sorted = (await service.create({ name: 'sorted' }, HUMAN)).id;
    const kept = [await post(sorted, '@Owl 残す 0'), await post(sorted, '@Owl 残す 1')];
    await post(sorted, '返信', kept[0], BOT);
    const archived = [];
    for (let i = 0; i < 3; i++) {
      const root = await post(sorted, `@Owl 片付け ${i}`);
      await post(sorted, '返信', root, BOT);
      await service.organizeThreads({ channelId: sorted, action: 'moveThread', threadId: root, statusId: 'archive' });
      archived.push(root);
    }
    const ids = (index) => index.threads.map((row) => row.threadId).sort().join();
    const legacy = await service.threadIndex({ channelId: sorted, perChannel: 2, everyRoot: true });
    t.ok('includeArchived を省くと従来どおりアーカイブも含めて件数で切る', ids(legacy) === archived.slice(1).sort().join() && legacy.totals[sorted] === 5);
    t.ok('includeArchived: true も従来どおり', ids(await service.threadIndex({ channelId: sorted, perChannel: 2, everyRoot: true, includeArchived: true })) === ids(legacy));
    const unarchived = await service.threadIndex({ channelId: sorted, perChannel: 2, everyRoot: true, includeArchived: false });
    t.ok('includeArchived: false は未アーカイブだけを返し、件数と totals も除いた後で数える', ids(unarchived) === [...kept].sort().join()
      && unarchived.totals[sorted] === 2 && unarchived.threads.every((row) => row.statusId !== 'archive'));

    // 状態ごとの頁: 件数は頁で切る前の数、並びは画面と同じ activeAt（ここではアーカイブした時刻が返信より新しい）
    const archiveFirst = await service.threadIndex({ channelId: sorted, perChannel: 2, everyRoot: true, statusId: 'archive' });
    t.ok('状態を指定するとその状態だけを activeAt の新しい順に返す', archiveFirst.threads.map((row) => row.threadId).join() === [archived[2], archived[1]].join()
      && archiveFirst.totals[sorted] === 3 && archiveFirst.nextOffset === 2);
    t.ok('状態ごとの本当の件数を返す（アーカイブを除く読みでも変わらない）', archiveFirst.statusTotals[sorted][''] === 2 && archiveFirst.statusTotals[sorted].archive === 3
      && unarchived.statusTotals[sorted].archive === 3);
    const archiveLast = await service.threadIndex({ channelId: sorted, perChannel: 2, everyRoot: true, statusId: 'archive', offset: 2 });
    t.ok('状態ごとの続きの頁を返す', archiveLast.threads.map((row) => row.threadId).join() === String(archived[0]) && archiveLast.nextOffset === null);
    const noStatus = await service.threadIndex({ channelId: sorted, perChannel: 2, everyRoot: true, statusId: '' });
    t.ok('状態なしだけを読める', noStatus.totals[sorted] === 2 && noStatus.threads.every((row) => !row.statusId) && ids(noStatus) === [...kept].sort().join());
    const firstPage = await service.threadIndex({ channelId: sorted, perChannel: 1, everyRoot: true, includeArchived: false });
    const secondPage = await service.threadIndex({ channelId: sorted, offset: firstPage.nextOffset, perChannel: 1, everyRoot: true, includeArchived: false });
    t.ok('アーカイブを除いた順で次の 1 件へ進む', firstPage.nextOffset === 1 && secondPage.nextOffset === null
      && ids({ threads: [...firstPage.threads, ...secondPage.threads] }) === ids(unarchived));
    const withoutEveryRoot = await service.threadIndex({ channelId: sorted, perChannel: 50, includeArchived: false });
    t.ok('everyRoot なしでも効く（返信の無い根は従来どおり入れない）', ids(withoutEveryRoot) === kept[0] && withoutEveryRoot.totals[sorted] === 1);
    const across = await service.threadIndex({ perChannel: 50, includeArchived: false });
    t.ok('channelId を省いても各チャンネルでアーカイブを除く', across.threads.every((row) => row.statusId !== 'archive') && across.totals[sorted] === 1 && across.totals[a] === 0);

    const channelId = (await service.create({ name: 'board' }, HUMAN)).id;
    await service.update({ channelId, people: [{ uid: member.uid, addedBy: 'u_owner', addedAt: clock }] }, HUMAN);
    const threadId = await post(channelId, '@あなた @花子 最初の投稿', null, BOT);
    await post(channelId, '返信', threadId, BOT);
    const counts = async (uid) => (await service.list({ uid })).find(c => c.id === channelId);
    const readers = [[undefined, 'オーナー'], [member.uid, 'メンバー']];
    for (const [uid, who] of readers) {
      const feedAt = await service.readPosition({ channelId, uid });
      const initial = await counts(uid);
      t.ok(who + 'は読む前に最初の投稿と返信で未読スレッド1件・メンション1件', initial.unread === 1 && initial.directUnread === 1 && initial.mentions === 1);
      await service.markRead({ channelId, threadId, uid, at: clock });
      const read = await counts(uid);
      t.ok(who + 'がボードでスレッドを読むと最初の投稿も既読になる', read.unread === 0 && read.directUnread === 0 && read.mentions === 0);
      const all = await service.markAllRead({ uid, at: clock, visible: c => c.id === channelId });
      t.ok(who + 'の投稿一覧の既読は一括既読でも進まない', all.marked === 0 && await service.readPosition({ channelId, uid }) === feedAt);
    }
    await post(channelId, '次の返信', threadId, BOT);
    for (const [uid, who] of readers) {
      const next = await counts(uid);
      t.ok(who + 'は新しい返信だけが未読', next.unread === 1 && next.directUnread === 0);
    }
  } finally {
    await service.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
