// スレッドの索引（core/channels/service.mjs の threads・setThreadStatus・markRead の threadId。docs/specs/host.md「操作」）。
// 脇の 2 つの並べ方（チャンネル｜状態）の材料: チャンネルごとの最近のスレッド・件数・未読・状態。実ファイルを一時ディレクトリに置いて確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ChannelError, createChannelService, THREADS_PER_CHANNEL } from '../../core/channels/service.mjs';
import { applyThreadPatch, emptyThread, threadTitle } from '../../core/channels/threads.mjs';
import { ARCHIVE_FOLDER, ROOT_FOLDER, threadGroups } from '../../web/channels/thread-folders.mjs';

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
  t.ok('readAt は進める向きにだけ動く', applyThreadPatch({ ...base, readAt: 500 }, { readAt: 300 }, 2).readAt === 500 && applyThreadPatch(base, { readAt: 300 }, 2).readAt === 300);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channels-threads-index-'));
  let clock = 1_000;
  const events = [];
  const service = createChannelService({ dir: path.join(tmp, 'channels'), now: () => ++clock, emit: (e) => events.push(e), listBots: () => bots });
  try {
    await service.start();
    const a = (await service.create({ name: 'alpha' }, HUMAN)).id ?? (await service.list()).find((c) => c.name === 'alpha').id;
    const b = (await service.create({ name: 'beta' }, HUMAN)).id ?? (await service.list()).find((c) => c.name === 'beta').id;
    const post = async (channelId, text, threadId = null, author = HUMAN) => (await service.post({ channelId, threadId, text }, author)).id;
    // alpha: 根 7 本。そのうち 6 本に返信（最後の返信の時刻がばらける）、1 本は返信なし（スレッドではない）
    const roots = [];
    for (let i = 0; i < 7; i++) roots.push(await post(a, `@Owl 仕事 ${i}`));
    for (let i = 0; i < 6; i++) await post(a, `返信 ${i}`, roots[i], BOT);
    await post(a, '最後の返信', roots[2], BOT);
    // beta: 返信 1 本
    const bRoot = await post(b, 'ベータの根');
    await post(b, 'ベータの返信', bRoot, BOT);

    const idx = await service.threadIndex();
    const alpha = idx.threads.filter((x) => x.channelId === a);
    t.ok('返信のある根だけがスレッド（返信の無い根は入れない）', idx.totals[a] === 6 && idx.totals[b] === 1, JSON.stringify(idx.totals));
    t.ok(`チャンネルごとに既定 ${THREADS_PER_CHANNEL} 件・最後の動きの新しい順`, alpha.length === THREADS_PER_CHANNEL && alpha[0].threadId === roots[2]
      && alpha.every((x, i) => i === 0 || alpha[i - 1].lastAt >= x.lastAt), JSON.stringify(alpha.map((x) => x.title)));
    t.ok('行の形: 題（@ を外す）・返信の数・未読・状態', alpha[0].title === '仕事 2' && alpha[0].count === 2 && alpha[0].unread === true && alpha[0].state === 'idle' && Array.isArray(alpha[0].bots));
    t.ok('all で全部', (await service.threadIndex({ all: true })).threads.filter((x) => x.channelId === a).length === 6);
    t.ok('channelId でそのチャンネルだけ', (await service.threadIndex({ channelId: b })).threads.map((x) => x.threadId).join() === bRoot);
    t.ok('知らないチャンネルは断る', await codeOf(() => service.threadIndex({ channelId: 'c_nope' })) === 'CHANNEL_NOT_FOUND');

    // ---- 状態
    const st = await service.setThreadStatus({ channelId: a, threadId: roots[2], status: 'レビュー' }, HUMAN);
    t.ok('状態を付けると索引に出る・出来事 channelThread', st.status === 'レビュー' && (await service.threadIndex({ channelId: a })).threads.find((x) => x.threadId === roots[2]).status === 'レビュー'
      && events.some((e) => e.type === 'channelThread' && e.threadId === roots[2] && e.thread.status === 'レビュー'));
    await service.setThreadStatus({ channelId: a, threadId: roots[2], status: '' }, HUMAN);
    t.ok('空にすると外れる', !('status' in (await service.threadIndex({ channelId: a })).threads.find((x) => x.threadId === roots[2])));
    t.ok('根でない投稿・知らない投稿は断る', await codeOf(() => service.setThreadStatus({ channelId: a, threadId: 'p_nope', status: 'x' }, HUMAN)) === 'POST_NOT_FOUND');
    // 状態だけ付いた（返信の無い）根も、状態を持つのでスレッドとして出る
    await service.setThreadStatus({ channelId: a, threadId: roots[6], status: 'あとで' }, HUMAN);
    t.ok('状態を持つ根は返信が無くても索引に出る', (await service.threadIndex({ channelId: a, all: true })).threads.some((x) => x.threadId === roots[6] && x.status === 'あとで' && x.count === 0));
    // 人がスレッドを始める投稿に状態を付けられる（脇の状態の絞り込みを引き継ぐ）。返信・bot の投稿には付けられない
    const started = (await service.post({ channelId: b, text: '状態つきの根', status: '作業中' }, HUMAN)).id;
    t.ok('人がスレッドを始める投稿の status は、そのスレッドの状態になる', (await service.threadIndex({ channelId: b, all: true })).threads.some((x) => x.threadId === started && x.status === '作業中'));
    t.ok('返信・bot の投稿の status は断る', await codeOf(() => service.post({ channelId: b, threadId: started, text: 'x', status: '作業中' }, HUMAN)) === 'INVALID'
      && await codeOf(() => service.post({ channelId: b, text: 'x', status: '作業中' }, BOT)) === 'INVALID');

    // ---- 題（根の投稿は変えない）
    const titled = await service.setThreadTitle({ channelId: a, threadId: roots[3], title: '  依存の  更新 ' }, HUMAN);
    t.ok('題を付けると索引の題が替わる（空白は詰める）', titled.title === '依存の 更新' && (await service.threadIndex({ channelId: a, all: true })).threads.find((x) => x.threadId === roots[3]).title === '依存の 更新');
    const titleArgs = { channelId: a, threadId: roots[3] };
    t.ok('スレッドを読むと手入力の題と自動の題を受け取る', (await service.read(titleArgs)).threads[0].title === titled.title);
    await service.setThreadTitle({ ...titleArgs, title: '' }, HUMAN);
    let shown = (await service.read(titleArgs)).threads[0];
    t.ok('空にすると見出しも索引も自動の題に戻る', !shown.title && shown.autoTitle === '仕事 3'
      && (await service.threadIndex({ channelId: a, all: true })).threads.find((x) => x.threadId === roots[3]).title === shown.autoTitle);
    await service.edit({ channelId: a, postId: roots[3], text: '@Owl\n編集後の本文' }, HUMAN);
    shown = (await service.read(titleArgs)).threads[0];
    t.ok('根の投稿の編集は開いているスレッドにも自動の題を配る', shown.autoTitle === '編集後の本文'
      && events.some(e => e.type === 'channelPost' && e.post.id === roots[3] && e.autoTitle === shown.autoTitle));

    // ---- スレッドの既読
    const before = (await service.threadIndex({ channelId: a, all: true })).threads.find((x) => x.threadId === roots[0]);
    await service.markRead({ channelId: a, threadId: roots[0], at: clock });
    const after = await service.threadIndex({ channelId: a, all: true });
    t.ok('スレッドを読むと、その行の未読が消える（チャンネルの既読も同じ値へ進む）', before.unread === true && after.threads.find((x) => x.threadId === roots[0]).unread === false);
    const later = await post(a, '新しい返信', roots[1], BOT);
    t.ok('読んだ後の返信は未読', Boolean(later) && (await service.threadIndex({ channelId: a, all: true })).threads.find((x) => x.threadId === roots[1]).unread === true);

    const sessionId = 's_completion';
    const turn = { botId: BOT.botId, sessionId };
    const reply = await service.post({ channelId: a, threadId: roots[0], text: '途中の返信', turn, state: 'working' }, BOT);
    const direct = await service.post({ channelId: a, text: 'チャンネル直下の投稿' }, BOT);
    const unread = async (threadId) => (await service.threadIndex({ channelId: a, all: true })).threads.find(row => row.threadId === threadId).unread;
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
    const ordered = async (channel) => {
      const { threads } = await service.threadIndex({ channelId: a, all: true });
      return new Map([...threadGroups(channel.threadFolders, threads)].map(([id, members]) => [id, members.map(row => row.threadId)]));
    };
    t.ok('フォルダー情報のないチャンネルでは全件が直下に出る', (await ordered({})).get(ROOT_FOLDER).length === 7);
    const created = await organize('createFolder', { name: 'First' });
    const first = created.threadFolders.folders[0].id;
    const second = (await organize('createFolder', { name: 'Second' })).threadFolders.folders[1].id;
    await organize('renameFolder', { folderId: first, name: 'Renamed' });
    const reordered = await organize('moveFolder', { folderId: second, beforeId: first });
    t.ok('フォルダーの作成・改名・並べ替え', reordered.threadFolders.folders.map(folder => folder.name).join() === 'Second,Renamed');
    await organize('moveThread', { threadId: roots[6], folderId: first });
    const inserted = await organize('moveThread', { threadId: roots[3], folderId: first, beforeId: roots[6] });
    t.ok('直下からフォルダーへ移して間に挿入', (await ordered(inserted)).get(first).join() === [roots[3], roots[6]].join());

    const archive = () => organize('moveThread', { threadId: roots[6], folderId: ARCHIVE_FOLDER });
    await service.threads.update(a, roots[6], { sessions: { b_owl: 's_active' }, state: 'working' });
    t.ok('応答中もアーカイブへ移せる', (await ordered(await archive())).get(ARCHIVE_FOLDER).includes(roots[6]));
    await organize('restoreThread', { threadId: roots[6] });
    await service.threads.update(a, roots[6], { state: 'waiting', live: { b_owl: 'waiting' } });
    const archived = await archive();
    t.ok('あなた待ちもアーカイブへ移せる', (await ordered(archived)).get(ARCHIVE_FOLDER).includes(roots[6]));
    const readFeed = (args = {}) => service.read({ channelId: a, channelFeed: true, ...args });
    const newest = await readFeed({ limit: 2 });
    t.ok('Feed excludes archived roots before limiting results, and default reads retain them',
      newest.posts.map(p => p.id).join() === [roots[4], roots[5]].join()
      && (await service.read({ channelId: a, limit: 1 })).posts[0]?.id === roots[6]);
    await organize('moveThread', { threadId: newest.nextBefore, folderId: ARCHIVE_FOLDER });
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
    t.ok('アーカイブ内で作業を再開しても所属が変わらない',
      (await ordered(await service.get({ channelId: a }))).get(ARCHIVE_FOLDER).includes(roots[6]));
    const reader = createChannelService({ dir: path.join(tmp, 'channels') });
    try {
      await reader.start();
      const saved = (await reader.list()).find(channel => channel.id === a);
      const index = await reader.threadIndex({ channelId: a, all: true });
      t.ok('保存を読み直してもアーカイブ・並び・既存の状態が残る',
        (await ordered(saved)).get(ARCHIVE_FOLDER).join() === roots[6]
        && index.threads.find(row => row.threadId === roots[6]).status === 'あとで'
        && saved.threadFolders.folders[0].id === second
        && archived.threadFolders.restore[roots[6]].folderId === first);
      t.ok('アーカイブしたスレッドを検索と直接読み取りで開ける',
        (await reader.search({ channelId: a, query: '仕事 6' })).hits.some(hit => hit.threadId === roots[6] && hit.postId === roots[6])
        && (await reader.read({ channelId: a, threadId: roots[6] })).posts[0]?.id === roots[6]);
    } finally {
      await reader.close();
    }
    const restored = await organize('restoreThread', { threadId: roots[6] });
    t.ok('アーカイブから元の位置へ戻せる', (await ordered(restored)).get(first).join() === [roots[3], roots[6]].join());
    await organize('moveThread', { threadId: roots[6], folderId: second });
    const atRoot = await organize('moveThread', { threadId: roots[6], folderId: ROOT_FOLDER, beforeId: roots[2] });
    t.ok('別のフォルダーを経由して直下に移せる', (await ordered(atRoot)).get(ROOT_FOLDER).includes(roots[6])
      && !(await ordered(atRoot)).get(second).length);
    for (const threadId of roots) await organize('moveThread', { threadId, folderId: ARCHIVE_FOLDER });
    const empty = await readFeed();
    t.ok('A feed with every thread archived is empty and has no next page', !empty.posts.length && !empty.nextBefore);
  } finally {
    await service.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
