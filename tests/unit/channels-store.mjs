// チャンネルの保存（core/channels/store.mjs・threads.mjs・service.mjs）: 定義の正本・host.json・追記だけの .jsonl と畳み込み・壊れた最後の行・
// 既読・threads.json・サービスの投稿/編集/削除/リアクション/スレッド/検索と出来事。実ファイルを一時ディレクトリに置いて確かめる（サーバーは立てない）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChannelStore, foldLines, foldOp } from '../../core/channels/store.mjs';
import { createThreadStore } from '../../core/channels/threads.mjs';
import { ChannelError, createChannelService, isSingleEmoji, normalizeChannelName } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { channelMemoOf, channelMuted, newId } from '../../core/channels/types.mjs';
import { openReadOnly, openRaw, dbPath } from '../../core/db.mjs';

export const name = 'channels-store';
export const title = 'チャンネルの保存: 定義の正本・host.json・.jsonl の追記と畳み込み・壊れた行・既読・threads.json・投稿とリアクションと出来事';

const HUMAN = { kind: 'human' };
const BOT = { kind: 'bot', botId: 'b_owl' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const codeOf = async (fn) => { try { await fn(); return null; } catch (e) { return e instanceof ChannelError ? e.code : `other:${e.message}`; } };
const exists = (p) => fs.stat(p).then(() => true, () => false);

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'channels-store-'));
  const services = [], threadStores = [];
  // 同じ名前で開き直すと、同じ正本を見る
  const opened = new Map();
  const placesOf = (name) => { if (!opened.has(name)) opened.set(name, memoryPlaces()); return opened.get(name); };
  const makeService = (name, options) => { const service = createChannelService({ dir: path.join(tmp, name, 'channels'), places: placesOf(name), ...options }); services.push(service); return service; };
  try {
    {
      let at = 'pc';
      const svc = makeService('owned', { chats: { origin: () => at, ownsChats: (origin = 'pc') => origin === at, get at() { return at; } } });
      await svc.start();
      const { id: channelId } = await svc.create({ name: 'owned' }, HUMAN);
      const root = await svc.post({ channelId, text: 'abc' }, HUMAN);
      const threadId = root.id;
      await svc.post({ channelId, threadId, text: 'def' }, HUMAN);
      await svc.threads.update(channelId, threadId, { title: 'one' });
      at = 'plus:b';
      t.ok('別の人には投稿・状態・一覧を返さない', !await svc.getPost({ channelId, postId: threadId })
        && !await svc.threads.get(channelId, threadId) && !(await svc.threadRows()).get(channelId).length);
      at = 'pc';
      t.ok('元の人にはスレッドが戻る', (await svc.threadRows()).get(channelId).length === 1);
    }
    // ---- 畳み込み（純粋）
    const post = (id, over = {}) => ({ op: 'post', post: { id, channelId: 'c_a', threadId: null, author: HUMAN, text: `本文 ${id}`, mentions: [], at: 1000, reactions: {}, ...over } });
    const folded = foldLines([
      JSON.stringify(post('p_1')),
      JSON.stringify({ op: 'edit', id: 'p_1', text: '直した', at: 2000 }),
      JSON.stringify({ op: 'react', id: 'p_1', emoji: '👍', by: HUMAN, on: true, at: 2100 }),
      JSON.stringify({ op: 'react', id: 'p_1', emoji: '👍', by: HUMAN, on: true, at: 2200 }),
      JSON.stringify({ op: 'react', id: 'p_1', emoji: '👍', by: BOT, on: true, at: 2300 }),
      JSON.stringify({ op: 'react', id: 'p_1', emoji: '🎉', by: BOT, on: true, at: 2400 }),
      JSON.stringify({ op: 'react', id: 'p_1', emoji: '🎉', by: BOT, on: false, at: 2500 }),
      JSON.stringify({ op: 'edit', id: 'p_nope', text: 'x', at: 1 }),
      JSON.stringify(post('p_2')),
      JSON.stringify({ op: 'delete', id: 'p_2', at: 3000 }),
      JSON.stringify({ op: 'edit', id: 'p_2', text: '消した後の編集', at: 3100 }),
      JSON.stringify({ op: 'react', id: 'p_2', emoji: '👍', by: HUMAN, on: true, at: 3200 }),
      JSON.stringify(post('p_1', { text: '同じ id の二重の追加は無視' })),
    ].join('\n'));
    const p1 = folded.posts.get('p_1');
    t.ok('畳み込み: 編集は本文と editedAt・同じ発言者の二重の付けは 1 つ・外すと消える', p1.text === '直した' && p1.editedAt === 2000 && p1.reactions['👍']?.length === 2 && !p1.reactions['🎉'], JSON.stringify(p1.reactions));
    t.ok('畳み込み: 無い投稿への操作・同じ id の二重の追加は何もしない', folded.posts.size === 2 && folded.skipped === 0 && p1.at === 1000);
    const p2 = folded.posts.get('p_2');
    t.ok('畳み込み: 削除は本文とリアクションを空にして deletedAt を残し、その後の編集・リアクションは効かない', p2.deletedAt === 3000 && p2.text === '' && Object.keys(p2.reactions).length === 0);
    const noEdit = foldLines([
      JSON.stringify(post('p_h', { text: '人の投稿' })),
      JSON.stringify({ op: 'edit', id: 'p_h', text: '人の投稿', mentions: ['b_owl'], at: 2000 }), // 本文は同じ（付帯情報だけ）
      JSON.stringify({ op: 'edit', id: 'p_h', state: 'done', at: 2100 }),
      JSON.stringify(post('p_t', { author: BOT, text: '…', state: 'working', turn: { botId: 'b_owl', sessionId: 's' } })),
      JSON.stringify({ op: 'edit', id: 'p_t', text: '返答が入る', state: 'done', at: 2200 }), // bot のターンの投稿が埋まるのは編集ではない
    ].join('\n')).posts;
    t.ok('畳み込み: 本文が変わっていない編集（付帯情報だけ）と bot のターンの投稿が埋まる更新は editedAt を立てない',
      noEdit.get('p_h').editedAt === undefined && noEdit.get('p_h').mentions.join() === 'b_owl' && noEdit.get('p_t').editedAt === undefined && noEdit.get('p_t').text === '返答が入る');
    const posts = new Map();
    t.ok('foldOp: 形の違う操作・知らない op は null', foldOp(posts, null) === null && foldOp(posts, { op: 'zzz', id: 'p_1' }) === null && foldOp(posts, { op: 'post', post: {} }) === null);

    // ---- 壊れた行
    const damaged = foldLines(`${JSON.stringify(post('p_a'))}\nこれは JSON ではない\n${JSON.stringify(post('p_b'))}\n[1,2]\n{"op":"post","post":{"id":"p_c","tex`);
    t.ok('壊れた行（途中で切れた最後の行・JSON でない行）は飛ばして数え、前後の行は読む', [...damaged.posts.keys()].join() === 'p_a,p_b' && damaged.skipped === 3, `${[...damaged.posts.keys()]} ${damaged.skipped}`);

    // ---- ChannelStore: 定義は正本、既読はこのホストの host.json
    const dirA = path.join(tmp, 'a');
    const store = createChannelStore({ dir: dirA, places: placesOf('a') });
    t.ok('何も無ければ空（ファイルも作らない）', (await store.channels()).length === 0 && !(await exists(path.join(dirA, 'host.json'))));
    const ch = { id: newId('channel'), kind: 'channel', name: 'general', purpose: '', members: [], memo: '', threadStatuses: [], createdAt: 1 };
    await store.put(null, () => ch);
    const change = (fn) => store.put(null, (all) => fn(all.find((c) => c.id === ch.id)));
    t.ok('put は同じ id なら置き換える。index.json は作らない', (await change((c) => ({ ...c, name: 'general2' }))).name === 'general2' && (await store.channels()).length === 1
      && (await store.channel(ch.id)).name === 'general2' && !(await exists(path.join(dirA, 'index.json'))));
    let marks = 0;
    const unwatch = placesOf('a').onChange(() => { marks += 1; });
    await change((c) => c);
    unwatch();
    t.ok('受け取った物をそのまま返せば書かない', marks === 0);
    const copy = await store.channel(ch.id);
    copy.name = '書き換え';
    t.ok('返りは写し（呼び出し側が直しても保存の状態は変わらない）', (await store.channel(ch.id)).name === 'general2');
    t.ok('知らない欄を落とさずに、直した所だけを変える', (await change((c) => ({ ...c, later: 1 }))).later === 1 && (await change((c) => ({ ...c, memo: 'm' }))).later === 1);
    t.ok('既読は進める向きにだけ動く', (await store.setReadState(ch.id, { readAt: 500, mentionAt: 400 })).readAt === 500
      && (await store.setReadState(ch.id, { readAt: 100, mentionAt: 900 })).readAt === 500 && (await store.readState(ch.id)).mentionAt === 900 && (await store.readState('c_none0000')).readAt === 0);
    const reopened = createChannelStore({ dir: dirA, places: placesOf('a') });
    t.ok('開き直しても定義と既読が残る', (await reopened.channel(ch.id)).memo === 'm' && (await reopened.readState(ch.id)).readAt === 500);

    // ---- ChannelStore: .jsonl（追記・順序・壊れた最後の行）
    const log = path.join(dirA, `${ch.id}.jsonl`);
    const base = { channelId: ch.id, threadId: null, author: HUMAN, mentions: [], reactions: {} };
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.append(ch.id, { op: 'post', post: { ...base, id: `p_${String(i).padStart(2, '0')}`, text: `t${i}`, at: 1000 + i } })));
    const lines = (await fs.readFile(log, 'utf8')).split('\n').filter(Boolean);
    t.ok('並べて追記しても 1 行 1 操作で、呼んだ順に並ぶ（チャンネルごとの直列化）', lines.length === 20 && lines.every((l) => JSON.parse(l).op === 'post') && JSON.parse(lines[7]).post.id === 'p_07');
    const edited = await store.append(ch.id, { op: 'edit', id: 'p_03', text: '直し', at: 5000 });
    t.ok('append は対象の投稿（写し）を返す。snapshot は追記の順の畳んだ並び', edited.text === '直し' && (await store.snapshot(ch.id)).length === 20 && (await store.snapshot(ch.id))[3].text === '直し');
    await fs.appendFile(log, '{"op":"post","post":{"id":"p_cut","te'); // クラッシュで切れた最後の行（改行なし）
    const afterCrash = createChannelStore({ dir: dirA, places: placesOf('a') });
    t.ok('最後の行が切れていても、それまでを読み、飛ばした数を出す', (await afterCrash.snapshot(ch.id)).length === 20 && (await afterCrash.stats(ch.id)).skipped === 1);
    await afterCrash.append(ch.id, { op: 'post', post: { ...base, id: 'p_after', text: '壊れた後', at: 9000 } });
    const raw = await fs.readFile(log, 'utf8');
    t.ok('次の追記は先に改行を足し、壊れた行を単独の行にとどめる（新しい操作を巻き込まない）', /te\n\{"op":"post",.*"id":"p_after"/.test(raw), raw.slice(-120));
    const again = createChannelStore({ dir: dirA, places: placesOf('a') });
    t.ok('開き直すと、壊れた行 1 つを飛ばして新しい投稿まで読める', (await again.snapshot(ch.id)).at(-1).id === 'p_after' && (await again.stats(ch.id)).skipped === 1);
    t.ok('投稿が無いチャンネルは空（ファイルも作らない）', (await store.snapshot('c_empty000')).length === 0 && !(await exists(path.join(dirA, 'c_empty000.jsonl'))));
    t.ok('不正なチャンネル id は拒む（パスにならない）', (await store.append('../evil', { op: 'post', post: { ...base, id: 'p_x' } }).then(() => 'ok', () => 'rejected')) === 'rejected');

    const lastBot = (...ids) => again.lastBot(ch.id, new Set(ids));
    const addBot = id => again.append(ch.id, { op: 'post', post: { ...base, id, author: { kind: 'bot', botId: id }, text: id } });
    await addBot('owl');
    await addBot('fox');
    t.ok('呼べる候補の最後の投稿を選ぶ', await lastBot('owl') === 'owl' && await lastBot('owl', 'fox') === 'fox');
    await again.append(ch.id, { op: 'delete', id: 'fox', at: 10000 });
    t.ok('投稿の削除後は候補が同じでも選び直す', await lastBot('owl', 'fox') === 'owl');

    t.ok('定義の無いチャンネルには追記しない', (await store.append('c_empty000', { op: 'post', post: { ...base, id: 'p_x' } }).then(() => 'ok', () => 'rejected')) === 'rejected' && !(await exists(path.join(dirA, 'c_empty000.jsonl'))));

    // ---- host.json の壊れ・読めない版は上書きせずに投げる
    const dirB = path.join(tmp, 'b');
    const hostB = path.join(dirB, 'host.json');
    const messageOf = (run) => run().then(() => 'ok', (e) => e.message);
    await fs.mkdir(dirB, { recursive: true });
    await fs.writeFile(hostB, '{壊れた');
    const brokenStore = createChannelStore({ dir: dirB, places: placesOf('a') });
    t.ok('壊れた host.json は読めずに投げ、既読の保存でも書き換えない', (await messageOf(() => brokenStore.channels())).includes('host.json')
      && (await messageOf(() => brokenStore.setReadState(ch.id, { readAt: 1 }))) !== 'ok' && (await fs.readFile(hostB, 'utf8')) === '{壊れた');
    await fs.writeFile(hostB, JSON.stringify({ version: 2 }));
    t.ok('知らない版は読み込まない', (await messageOf(() => createChannelStore({ dir: dirB, places: placesOf('a') }).channels())).includes('version 2'));

    // ---- 前の形の index.json からは、既読と最後の投稿の時刻だけを取る
    const dirC = path.join(tmp, 'c');
    const oldIndex = JSON.stringify({ version: 1, channels: [{ id: ch.id, name: '前の名前', lastPostAt: 70 }], reads: { [ch.id]: { readAt: 60, mentionAt: 50 } } });
    await fs.mkdir(dirC, { recursive: true });
    await fs.writeFile(path.join(dirC, 'index.json'), oldIndex);
    const moved = createChannelStore({ dir: dirC, places: placesOf('a') });
    const seen = await moved.channel(ch.id);
    await moved.posted(ch.id, 80);
    await moved.setReadState(ch.id, { readAt: 65 });
    t.ok('前の index.json から既読と時刻を引き継ぎ、定義は取らない。index.json は書き換えない', seen.name === 'general2' && seen.lastPostAt === 70
      && (await moved.channel(ch.id)).lastPostAt === 80 && (await moved.readState(ch.id)).readAt === 65 && (await moved.readState(ch.id)).mentionAt === 50
      && (await fs.readFile(path.join(dirC, 'index.json'), 'utf8')) === oldIndex);

    // ---- ThreadStore（SQLite の channel_threads）
    const dirT = path.join(tmp, 't', 'channels');
    const threads = createThreadStore({ dir: dirT, now: () => 777 });
    threadStores.push(threads);
    t.ok('無いスレッドは null・一覧は空', (await threads.get('c_a', 'p_1')) === null && (await threads.list()).length === 0);
    const th1 = await threads.update('c_a', 'p_1', { sessions: { b_owl: 's_1' }, state: 'working', calls: 1 });
    t.ok('update は空の状態から作り、欄を重ねる（sessions は bot ごと）', th1.state === 'working' && th1.sessions.b_owl === 's_1' && th1.calls === 1 && th1.updatedAt === 777 && th1.stopped === null);
    const th2 = await threads.update('c_a', 'p_1', (cur) => ({ sessions: { b_lynx: 's_2' }, calls: cur.calls + 1 }));
    t.ok('関数で渡すと今の値から計算できる（起こした回数の足し算）。sessions は足される', th2.sessions.b_owl === 's_1' && th2.sessions.b_lynx === 's_2' && th2.calls === 2);
    t.ok('sessions の null はその bot の会話を外す', !('b_owl' in (await threads.update('c_a', 'p_1', { sessions: { b_owl: null } })).sessions));
    t.ok('不正な state・stopped は投げる（保存しない）', (await threads.update('c_a', 'p_1', { state: 'zzz' }).then(() => 'ok', () => 'rejected')) === 'rejected'
      && (await threads.update('c_a', 'p_1', { stopped: { by: { kind: 'bot' }, at: 1 } }).then(() => 'ok', () => 'rejected')) === 'rejected' && (await threads.get('c_a', 'p_1')).state === 'working');
    // S-3(b): bot が自分のスレッドから起こして新しくできたスレッドの、起こした元（origin）
    const orig = await threads.update('c_a', 'p_child', { origin: { channelId: 'c_a', threadId: 'p_1' } });
    t.ok('origin: { channelId, threadId } を残し、写しを返す。無いスレッドには付かない', orig.origin.threadId === 'p_1' && orig.origin.channelId === 'c_a' && !('origin' in th1) && !('origin' in (await threads.get('c_a', 'p_1'))));
    t.ok('origin は他の更新で消えない・null で外せる', (await threads.update('c_a', 'p_child', { state: 'working' })).origin.threadId === 'p_1' && !('origin' in (await threads.update('c_a', 'p_child', { origin: null }))));
    t.ok('不正な origin は投げる（保存しない）', (await threads.update('c_a', 'p_child', { origin: { channelId: 'c_a' } }).then(() => 'ok', () => 'rejected')) === 'rejected' && !('origin' in (await threads.get('c_a', 'p_child'))));
    await threads.update('c_b', 'p_9', { state: 'waiting' });
    await threads.update('c_a', 'p_child', { state: 'idle' });
    const reThreads = createThreadStore({ dir: dirT });
    threadStores.push(reThreads);
    t.ok('開き直しても残り、channelId で絞れる', (await reThreads.list()).length === 3 && (await reThreads.list('c_b')).length === 1 && (await reThreads.get('c_b', 'p_9')).state === 'waiting');
    t.ok('再読込後も bot とスレッドから今の会話を引ける', reThreads.currentSession('b_lynx', 'p_1') === 's_2' && !reThreads.currentSession('b_owl', 'p_1'));
    await reThreads.update('c_a', 'p_1', { sessions: { b_lynx: null }, sessionPredecessors: { b_lynx: 's_2' } });
    t.ok('送り直し中は直前の会話を使う', reThreads.currentSession('b_lynx', 'p_1') === 's_2');
    await reThreads.update('c_a', 'p_1', { sessions: { b_lynx: 's_3' } });
    t.ok('置き換えたら新しい会話を使う', reThreads.currentSession('b_lynx', 'p_1') === 's_3');
    const rowReader = openReadOnly(path.join(tmp, 't'));
    try {
      const rows = rowReader.prepare('SELECT thread_key, channel_id FROM channel_threads ORDER BY thread_key').all();
      t.ok('スレッドの状態は DB の 1 スレッド 1 行（threads.json は作らない）', rows.length === 3 && rows.every(row => row.thread_key.startsWith(`${row.channel_id}/`)) && !(await fs.stat(path.join(dirT, 'threads.json')).then(() => true, () => false)));
    } finally { rowReader.close(); }
    const failingTable = createThreadStore({ dir: path.join(tmp, 'blocked', 'channels') });
    threadStores.push(failingTable);
    await failingTable.update('c_z', 'p_1', { state: 'working' });
    const blocker = openRaw(dbPath(path.join(tmp, 'blocked')));
    blocker.exec('BEGIN IMMEDIATE');
    const refused = await failingTable.update('c_z', 'p_1', { state: 'idle' }).then(() => 'ok', () => 'rejected');
    blocker.exec('ROLLBACK'); blocker.close();
    t.ok('DB に書けなければ投げ、メモリのスレッドの状態は書く前のまま（DB を先に書く）', refused === 'rejected' && (await failingTable.get('c_z', 'p_1')).state === 'working');

    // ---- サービス
    let clock = 10_000;
    const events = [];
    const hooked = [];
    const botList = [{ id: 'b_owl', name: 'Owl' }, { id: 'b_lynx', name: 'Lynx' }];
    const svc = makeService('s', { emit: (e) => events.push(e), now: () => (clock += 10), listBots: async () => botList, hooks: { posted: (p, c) => hooked.push([p, c]) } });
    await svc.start();
    const types = (...kinds) => events.filter((e) => kinds.includes(e.type));
    t.ok('名前: 先頭の # と前後の空白を除く・空・改行入り・長すぎるのは断る', normalizeChannelName('  # dev-ops ') === 'dev-ops'
      && [' ', '#', 'a\nb', 'x'.repeat(61)].every((n) => { try { normalizeChannelName(n); return false; } catch (e) { return e.code === 'INVALID'; } }));
    t.ok('絵文字は 1 つだけ（複合の絵文字も 1 つ。文字・2 つ・空白つきは断る）', ['👍', '🎉', '👨‍👩‍👧', '🇯🇵', '❤️'].every(isSingleEmoji) && ['', 'a', '👍👍', '👍 ', ' 👍', 'ok', null].every((v) => !isSingleEmoji(v)));

    const general = await svc.create({ name: '#general', purpose: '雑談', cwd: process.platform === 'win32' ? 'C:\\work' : '/work', members: ['b_owl'] }, HUMAN);
    t.ok('create: id は c_・名前は # を除く・channelsChanged が出る', general.id.startsWith('c_') && general.name === 'general' && general.kind === 'channel' && types('channelsChanged').filter((e) => e.channel).every((e) => e.channel.id === general.id)
      && types('channelsChanged').at(-1).channel.cwd === general.cwd && Boolean(general.cwd));
    t.ok('同じ名前（大文字小文字・全角半角を区別しない）は CHANNEL_NAME_TAKEN', (await codeOf(() => svc.create({ name: 'GENERAL' }, HUMAN))) === 'CHANNEL_NAME_TAKEN' && (await codeOf(() => svc.create({ name: 'ｇｅｎｅｒａｌ' }, HUMAN))) === 'CHANNEL_NAME_TAKEN');
    t.ok('知らない bot をメンバーにはできない・相対パスの cwd は断る', (await codeOf(() => svc.create({ name: 'x1', members: ['b_nobody'] }, HUMAN))) === 'INVALID' && (await codeOf(() => svc.create({ name: 'x2', cwd: 'rel/path' }, HUMAN))) === 'INVALID');
    const dm = await svc.createDm({ bot: { id: 'b_owl', name: 'Owl', dmChannelId: newId('channel') } });
    t.ok('createDm は bot ごとに 1 つ（もう一度呼んでも同じ。名前が変わっていれば直す）', dm.kind === 'dm' && dm.botId === 'b_owl' && (await svc.createDm({ bot: { id: 'b_owl', name: 'Owl' } })).id === dm.id
      && (await svc.createDm({ bot: { id: 'b_owl', name: 'Owl2' } })).name === 'Owl2' && (await svc.list()).filter((c) => c.kind === 'dm').length === 1);
    const renamed = await svc.update({ channelId: general.id, name: 'main', memo: '決まり' }, HUMAN);
    t.ok('update: 名前・メモを直す。DM でない名前の衝突は断る', renamed.name === 'main' && renamed.memo === '決まり' && (await codeOf(async () => { await svc.create({ name: 'other' }, HUMAN); await svc.update({ channelId: general.id, name: 'other' }, HUMAN); })) === 'CHANNEL_NAME_TAKEN');
    // DM（bot との 1:1）にはメモ・通知の設定が無い。書き込みは断り、残っている値は読む側が使わない
    const dmMemo = await codeOf(() => svc.update({ channelId: dm.id, memo: '決まり' }, HUMAN));
    const dmNotify = await codeOf(() => svc.update({ channelId: dm.id, notify: false }, HUMAN));
    t.ok('update: DM のメモ・通知は INVALID で断り、DM には何も残らない', dmMemo === 'INVALID' && dmNotify === 'INVALID'
      && !(await svc.get({ channelId: dm.id })).memo && (await svc.get({ channelId: dm.id })).notify !== false);
    t.ok('update: チャンネルの通知は今まで通り直せる（DM だけが断られる）', (await svc.update({ channelId: general.id, notify: false }, HUMAN)).notify === false
      && (await svc.update({ channelId: general.id, notify: true }, HUMAN)).notify === true);
    const stale = { kind: 'dm', memo: '前に書いた決まり', notify: false };
    t.ok('DM に値が残っていても、メモは空・通知は止めない（チャンネルは書いた通り）', channelMemoOf(stale) === '' && !channelMuted(stale)
      && channelMemoOf({ kind: 'channel', memo: '決まり' }) === '決まり' && channelMuted({ kind: 'channel', notify: false }) && !channelMuted({ kind: 'channel' }) && !channelMuted(null) && channelMemoOf(null) === '');
    t.ok('無いチャンネルは CHANNEL_NOT_FOUND',(await codeOf(() => svc.get({ channelId: 'c_nope0000' }))) === 'CHANNEL_NOT_FOUND' && (await codeOf(() => svc.post({ channelId: 'c_nope0000', text: 'x' }, HUMAN))) === 'CHANNEL_NOT_FOUND');

    // 投稿
    events.length = 0;
    const root = await svc.post({ channelId: general.id, text: '@Owl これをお願い @あなた にも見せて' }, HUMAN);
    t.ok('post: 本文の @ を投稿の時点で botId と you に解いて保存する・channelPost(add)・posted の口が呼ばれる', root.id.startsWith('p_') && root.threadId === null && root.mentions.join() === 'b_owl,you' && root.proxy === null
      && types('channelPost').length === 1 && types('channelPost')[0].op === 'add' && types('channelPost')[0].post.id === root.id);
    await new Promise((r) => setImmediate(r));
    t.ok('posted は保存の後に（待たずに）呼ばれ、最新の lastPostAt の定義を渡す', hooked.length === 1 && hooked[0][0].id === root.id && hooked[0][1].lastPostAt === root.at);
    const bad1 = [await codeOf(() => svc.post({ channelId: general.id, text: '   ' }, HUMAN)), await codeOf(() => svc.post({ channelId: general.id, text: 'x'.repeat(20001) }, HUMAN)),
      await codeOf(() => svc.post({ channelId: general.id, text: 'x' }, { kind: 'bot' })), await codeOf(() => svc.post({ channelId: general.id, text: 'x', state: 'zzz' }, HUMAN))];
    t.ok('空・長すぎる本文・不正な発言者・不正な状態は INVALID', bad1.every((c) => c === 'INVALID'), bad1.join());
    t.ok('スレッドへの返信は根の投稿 id で。根が無い・返信を根にはできない', (await codeOf(() => svc.post({ channelId: general.id, threadId: 'p_nope0000', text: 'x' }, HUMAN))) === 'POST_NOT_FOUND');
    const reply1 = await svc.post({ channelId: general.id, threadId: root.id, text: '返信 1' }, HUMAN);
    t.ok('返信は threadId を持つ', reply1.threadId === root.id && (await codeOf(() => svc.post({ channelId: general.id, threadId: reply1.id, text: 'x' }, HUMAN))) === 'INVALID');

    // 作業中のターンの投稿は、同じ bot の書き込みで置き換わる（進捗）
    const turn = await svc.post({ channelId: general.id, threadId: root.id, text: '- [ ] 調べる', state: 'working', turn: { botId: 'b_owl', sessionId: 's_o' } }, BOT);
    t.ok('bot の作業中のターンの投稿は state・turn を持つ', turn.state === 'working' && turn.turn.sessionId === 's_o' && turn.author.botId === 'b_owl');
    events.length = 0;
    const progress = await svc.post({ channelId: general.id, threadId: root.id, text: '- [x] 調べる\n- [ ] 直す' }, BOT);
    t.ok('同じスレッドで bot がもう一度書くと、新しい投稿ではなくそのターンの投稿の本文を置き換える（進捗）', progress.id === turn.id && progress.text.includes('直す')
      && (await svc.read({ channelId: general.id, threadId: root.id })).posts.length === 3 && types('channelPost').every((e) => e.op === 'edit'));
    const elsewhere = await svc.post({ channelId: general.id, threadId: root.id, text: '別会話からの返事', bySession: 's_other' }, BOT);
    t.ok('別会話の bot は同じスレッドの作業中の投稿を置き換えない（hook の無い経路）', elsewhere.id !== turn.id
      && (await svc.getPost({ channelId: general.id, postId: turn.id })).text === progress.text);
    const fresh = await svc.post({ channelId: general.id, threadId: root.id, text: '別の投稿', new: true }, BOT);
    t.ok('new: true なら置き換えずに新しい投稿を作る', fresh.id !== turn.id);
    await svc.edit({ channelId: general.id, postId: turn.id, state: 'done' }, BOT);
    const afterDone = await svc.post({ channelId: general.id, threadId: root.id, text: '終わった後の発言' }, BOT);
    t.ok('ターンが終わった（working でない）後の bot の発言は新しい投稿', afterDone.id !== turn.id);

    // ターンの会話が分かる書き込み: ターンの投稿に入れるかは hooks.botPost（dispatch.claimPost）が決める。入れた返事も posted へ渡す
    {
      const asked = [], posted = [];
      let answer = undefined;
      const claimSvc = makeService('claim', { now: () => (clock += 10), listBots: async () => botList,
        hooks: { botPost: (a) => { asked.push(a); return answer; }, posted: (p, c, extra) => posted.push([p, extra]) } });
      await claimSvc.start();
      const ch = await claimSvc.create({ name: 'claim' }, HUMAN);
      const croot = await claimSvc.post({ channelId: ch.id, text: '根' }, HUMAN);
      const cturn = await claimSvc.post({ channelId: ch.id, threadId: croot.id, text: '…', state: 'working', turn: { botId: 'b_owl', sessionId: 's_o' }, new: true }, BOT);
      t.ok('ターンの投稿そのものを作るときは botPost に聞かない', asked.length === 0);
      const other = await claimSvc.post({ channelId: ch.id, threadId: croot.id, text: '別会話から', bySession: 's_other' }, BOT);
      t.ok('botPost が claim しない別会話の投稿は、同じ bot の作業中でも新しい投稿になる', other.id !== cturn.id
        && (await claimSvc.getPost({ channelId: ch.id, postId: cturn.id })).text === '…');
      answer = { postId: cturn.id };
      await sleep(5);
      posted.length = 0;
      const first = await claimSvc.post({ channelId: ch.id, threadId: croot.id, text: '@Lynx 返事', new: true, bySession: 's_o' }, BOT);
      await sleep(5);
      t.ok('botPost が返した投稿（ターンの投稿）に、new: true でも返事が入る。呼んだ会話の id が渡る', first.id === cturn.id && first.text === '@Lynx 返事'
        && asked.at(-1).sessionId === 's_o' && asked.at(-1).threadId === croot.id && asked.at(-1).botId === 'b_owl', JSON.stringify(asked.at(-1)));
      t.ok('入れた返事も posted へ渡る（extra.filled。@ をここで解く）', posted.length === 1 && posted[0][0].id === cturn.id && posted[0][1].filled === true && posted[0][0].mentions.includes('b_lynx'), JSON.stringify(posted.map((x) => x[1])));
      answer = { postId: null };
      const second = await claimSvc.post({ channelId: ch.id, threadId: croot.id, text: '2 件目', bySession: 's_o' }, BOT);
      t.ok('botPost が null を返したら、new が無くても新しい投稿（前の返事を同じ id で消さない）', second.id !== cturn.id && (await claimSvc.getPost({ channelId: ch.id, postId: cturn.id })).text === '@Lynx 返事');
      const softened = await claimSvc.edit({ channelId: ch.id, postId: cturn.id, state: 'failed', failedWithBody: true }, BOT);
      t.ok('本文のある failed の印は編集後も保存され、画面が区別できる', softened.failedWithBody === true
        && (await claimSvc.getPost({ channelId: ch.id, postId: cturn.id })).failedWithBody === true);
      // 返事の無い失敗の理由（failure）は、ターンの投稿にだけ付き、編集後も保存され、人の投稿には付かない。上限（300 字）で切る
      const lost = await claimSvc.post({ channelId: ch.id, threadId: croot.id, text: '失敗しました: x', state: 'failed', turn: { botId: 'b_owl', sessionId: 's_o' }, failure: 'a'.repeat(400), new: true }, BOT);
      const editedFail = await claimSvc.edit({ channelId: ch.id, postId: lost.id, failure: '理由を直した' }, BOT);
      const humanFail = await claimSvc.post({ channelId: ch.id, threadId: croot.id, text: '人の投稿', failure: '付かない' }, HUMAN);
      t.ok('失敗の理由（failure）はターンの投稿に付き、上限で切れ、編集で直せる。ターンでない投稿には付かない',
        lost.failure.length === 300 && editedFail.failure === '理由を直した'
        && (await claimSvc.getPost({ channelId: ch.id, postId: lost.id })).failure === '理由を直した' && humanFail.failure === undefined);
    }

    // 作業中の更新は 1 秒に 1 回まで配る
    const slowClock = 50_000; // 時計は動かさない（続きの更新は 1 秒後の実時間のタイマーなので、ここでは出ない）
    const slowSvc = makeService('slow', { emit: (e) => events.push(e), now: () => slowClock });
    await slowSvc.start();
    const sc = await slowSvc.create({ name: 'slow' }, HUMAN);
    const sp = await slowSvc.post({ channelId: sc.id, text: '0', state: 'working', turn: { botId: 'b_owl', sessionId: 's' } }, BOT);
    events.length = 0;
    for (let i = 1; i <= 5; i++) { await slowSvc.edit({ channelId: sc.id, postId: sp.id, text: String(i) }, BOT); }
    t.ok('作業中の投稿の更新は、最初の 1 件だけ即座に配る（続きは 1 秒に 1 回まで）', types('channelPost').length === 1 && types('channelPost')[0].post.text === '1', JSON.stringify(types('channelPost').map((e) => e.post.text)));
    await new Promise((r) => setTimeout(r, 1150));
    t.ok('続きは 1 秒後に最後の 1 件（text 5）だけ配る', types('channelPost').length === 2 && types('channelPost')[1].post.text === '5', JSON.stringify(types('channelPost').map((e) => e.post.text)));
    await slowSvc.edit({ channelId: sc.id, postId: sp.id, state: 'done' }, BOT);
    t.ok('確定した（working でない）更新は待たずに配る', types('channelPost').length === 3 && types('channelPost')[2].post.state === 'done' && types('channelPost')[2].post.text === '5');
    slowSvc.stop();

    // 返信の id で場所を指す（前の版の DM の投稿へのリンクは、集めた先のスレッドを知らない）
    const byReply = await svc.read({ channelId: general.id, threadId: reply1.id, limit: 1 });
    const feedAt = await svc.read({ channelId: general.id, around: reply1.id, limit: 1, channelFeed: true });
    t.ok('read: 返信の id を threadId・around に渡すと、その投稿があるスレッド（流れでは根）の場所を返す',
      byReply.posts[0].id === root.id && byReply.posts.some((p) => p.id === reply1.id) && feedAt.posts[0].id === root.id);

    // 編集・削除
    events.length = 0;
    const ed = await svc.edit({ channelId: general.id, postId: reply1.id, text: '返信 1（直し） @Lynx' }, HUMAN);
    t.ok('edit: 本文と editedAt を直し、@ も解き直す', ed.text.includes('直し') && ed.editedAt > 0 && ed.mentions.join() === 'b_lynx' && types('channelPost')[0].op === 'edit');
    await svc.remove({ channelId: general.id, postId: reply1.id }, HUMAN);
    const delRead = await svc.read({ channelId: general.id, threadId: root.id });
    const gone = delRead.posts.find((p) => p.id === reply1.id);
    t.ok('remove: 本文を空にして残す（スレッドの形を保つ）・channelPost(delete)・もう一度消しても何も起きない', gone.deletedAt > 0 && gone.text === '' && types('channelPost').at(-1).op === 'delete'
      && (await svc.remove({ channelId: general.id, postId: reply1.id }, HUMAN)) === undefined && (await codeOf(() => svc.edit({ channelId: general.id, postId: reply1.id, text: 'x' }, HUMAN))) === 'POST_NOT_FOUND');

    // リアクション
    events.length = 0;
    const r1 = await svc.react({ channelId: general.id, postId: root.id, emoji: '👍', on: true }, HUMAN);
    await svc.react({ channelId: general.id, postId: root.id, emoji: '👍', on: true }, BOT);
    t.ok('react: 人も bot も付けられ、channelReaction に全体の reactions が載る', r1.reactions['👍'].length === 1 && types('channelReaction').length === 2 && types('channelReaction')[1].reactions['👍'].length === 2 && types('channelReaction')[1].postId === root.id);
    t.ok('react: 同じ発言者の二重の付けは 1 つ・外せる・全部外すと絵文字ごと消える', (await svc.react({ channelId: general.id, postId: root.id, emoji: '👍', on: true }, HUMAN)).reactions['👍'].length === 2
      && (await svc.react({ channelId: general.id, postId: root.id, emoji: '👍', on: false }, HUMAN)).reactions['👍'].length === 1 && !('👍' in (await svc.react({ channelId: general.id, postId: root.id, emoji: '👍', on: false }, BOT)).reactions));
    t.ok('react: 絵文字 1 つでないもの・消えた投稿は断る', (await codeOf(() => svc.react({ channelId: general.id, postId: root.id, emoji: 'ok', on: true }, HUMAN))) === 'INVALID' && (await codeOf(() => svc.react({ channelId: general.id, postId: root.id, emoji: '👍👍', on: true }, HUMAN))) === 'INVALID'
      && (await codeOf(() => svc.react({ channelId: general.id, postId: reply1.id, emoji: '👍', on: true }, HUMAN))) === 'POST_NOT_FOUND');

    // 読む（ページ・スレッド・要約）
    const feedSvc = makeService('feed', { now: () => (clock += 10) });
    await feedSvc.start();
    const fc = await feedSvc.create({ name: 'feed' }, HUMAN);
    const ids = [];
    for (let i = 0; i < 7; i++) ids.push((await feedSvc.post({ channelId: fc.id, text: `流れ ${i}` }, HUMAN)).id);
    await feedSvc.post({ channelId: fc.id, threadId: ids[2], text: 'スレッド 1' }, BOT);
    await feedSvc.post({ channelId: fc.id, threadId: ids[2], text: 'スレッド 2' }, HUMAN);
    await feedSvc.post({ channelId: fc.id, threadId: ids[2], text: 'スレッド 3' }, HUMAN);
    const pg1 = await feedSvc.read({ channelId: fc.id, limit: 3 });
    const pg2 = await feedSvc.read({ channelId: fc.id, limit: 3, before: pg1.nextBefore });
    const pg3 = await feedSvc.read({ channelId: fc.id, limit: 3, before: pg2.nextBefore });
    t.ok('read: 新しい方から limit 件を時間順で返し、nextBefore で前へ。返信は流れに混ざらない', pg1.posts.map((p) => p.text).join() === '流れ 4,流れ 5,流れ 6' && pg2.posts.map((p) => p.text).join() === '流れ 1,流れ 2,流れ 3'
      && pg3.posts.map((p) => p.text).join() === '流れ 0' && pg3.nextBefore === null && pg1.nextBefore === ids[4], pg1.posts.map((p) => p.text).join());
    t.ok('read: 返信のある根に要約（件数・最後の時刻・発言者）が付く', pg2.summaries[ids[2]]?.count === 3 && pg2.summaries[ids[2]].authors.length === 2 && pg1.summaries[ids[2]] === undefined);
    const th = await feedSvc.read({ channelId: fc.id, threadId: ids[2], limit: 2 });
    const th2b = await feedSvc.read({ channelId: fc.id, threadId: ids[2], limit: 2, before: th.nextBefore });
    t.ok('read(threadId): 最初のページは根が先頭、続きは返信だけ。threads に状態（無ければ空）', th.posts.map((p) => p.text).join() === '流れ 2,スレッド 2,スレッド 3' && th.threads[0].state === 'idle' && th2b.posts.map((p) => p.text).join() === 'スレッド 1' && th2b.nextBefore === null);
    t.ok('read: 返信を根に指す・無い before は POST_NOT_FOUND。limit は 100 まで', (await codeOf(() => feedSvc.read({ channelId: fc.id, threadId: 'p_nope0000' }))) === 'POST_NOT_FOUND' && (await codeOf(() => feedSvc.read({ channelId: fc.id, before: 'p_nope0000' }))) === 'POST_NOT_FOUND'
      && (await feedSvc.read({ channelId: fc.id, limit: 9999 })).posts.length === 7);
    const mutated = await feedSvc.read({ channelId: fc.id });
    mutated.posts[0].text = '書き換え';
    t.ok('read の返りは写し（直しても保存の状態は変わらない）', (await feedSvc.read({ channelId: fc.id })).posts[0].text === '流れ 0');

    // 検索
    const hit = await feedSvc.search({ query: 'ＳＬＥＤ', channelId: fc.id });
    t.ok('search: 大文字小文字・全角半角を区別せず、新しい順。消した投稿は出ない', (await feedSvc.search({ query: 'スレッド' })).hits.map((h) => h.snippet).join() === 'スレッド 3,スレッド 2,スレッド 1' && hit.hits.length === 0
      && (await feedSvc.search({ query: '流れ' })).hits.length === 7 && (await svc.search({ query: '返信 1' })).hits.length === 0 && (await feedSvc.search({ query: '   ' })).hits.length === 0 && (await feedSvc.search({ query: '流れ', limit: 2 })).hits.length === 2);

    const replyRoot = await feedSvc.post({ channelId: fc.id, text: '返信の確認', new: true }, HUMAN);
    const sameThread = { channelId: fc.id, threadId: replyRoot.id };
    const botPost = await feedSvc.post({ ...sameThread, text: '## 確認\n色を選んでください\n<!-- pleiad-question {"label":"旧機能専用の名前"} -->' }, BOT);
    const replyToRoot = await feedSvc.post({ ...sameThread, text: '根への返信', answerTo: replyRoot.id }, HUMAN);
    const replyToHuman = await feedSvc.post({ ...sameThread, text: '人への返信', answerTo: replyToRoot.id }, HUMAN);
    t.ok('answerTo: 根を含む同じスレッドの投稿を人の返信先にできる', replyToRoot.answerTo === replyRoot.id && replyToHuman.answerTo === replyToRoot.id
      && (await codeOf(() => feedSvc.post({ ...sameThread, text: 'x', answerTo: ids[0] }, HUMAN))) === 'INVALID'
      && (await codeOf(() => feedSvc.post({ ...sameThread, text: 'x', answerTo: replyRoot.id }, BOT))) === 'INVALID');
    const replyPage = await feedSvc.read(sameThread);
    const markerSearch = await feedSvc.search({ query: '旧機能専用の名前', channelId: fc.id });
    const textSearch = await feedSvc.search({ query: '色を選んで', channelId: fc.id });
    t.ok('旧機能のコメントを本文・検索結果から除き、見出しは本文に残す', !markerSearch.hits.length
      && textSearch.hits[0]?.snippet.trim() === '## 確認\n色を選んでください'
      && replyPage.posts.find((p) => p.id === botPost.id)?.text.trim() === '## 確認\n色を選んでください'
      && !['questions', 'openQuestions', 'topics'].some((key) => Object.hasOwn(replyPage, key)));
    const branch = await feedSvc.branchCopy({ ...sameThread, atPostId: replyToHuman.id, sessions: {} });
    const copiedAnswer = await feedSvc.getPost({ channelId: fc.id, postId: branch.idMap.get(replyToHuman.id) });
    t.ok('branchCopy: answerTo は写した投稿の id へ付け替える', copiedAnswer?.answerTo === branch.idMap.get(replyToRoot.id));
    const imagePost = await feedSvc.post({
      ...sameThread, text: '[添付] /tmp/sample.png',
      attachments: [{ path: '/tmp/sample.png', name: 'sample.png', kind: 'image', mime: 'image/png' }],
    }, HUMAN);
    await feedSvc.post({ ...sameThread, text: '画像への返信', answerTo: imagePost.id }, HUMAN);
    const lastReply = await feedSvc.read({ ...sameThread, limit: 1 });
    const imageQuote = lastReply.quotes[imagePost.id];
    t.ok('ページ外の画像だけの投稿は画像の印を返し、添付のパスを引用に出さない',
      !lastReply.posts.some((p) => p.id === imagePost.id) && imageQuote?.image && imageQuote.text === '');
    await feedSvc.remove({ channelId: fc.id, postId: imagePost.id }, HUMAN);
    const afterQuoteDelete = await feedSvc.read({ ...sameThread, limit: 1 });
    const deletedQuote = afterQuoteDelete.quotes[imagePost.id];
    t.ok('削除済みの返信先は削除の印だけを返す', deletedQuote?.deleted && !Object.hasOwn(deletedQuote, 'text'));

    // 一覧・既読
    const clockBase = clock;
    const unreadSvc = makeService('unread', { emit: (e) => events.push(e), now: () => (clock += 10), listBots: async () => botList });
    await unreadSvc.start();
    const uc = await unreadSvc.create({ name: 'unread' }, HUMAN);
    await unreadSvc.post({ channelId: uc.id, text: '人の投稿は未読に数えない' }, HUMAN);
    await unreadSvc.post({ channelId: uc.id, text: '報告です' }, BOT);
    const mine = await unreadSvc.post({ channelId: uc.id, text: '@あなた 確認してください' }, BOT);
    const ls = (await unreadSvc.list()).find((c) => c.id === uc.id);
    t.ok('list: 未読は既読の後の人以外の投稿・mentions はそのうち @あなた を含むもの', ls.unread === 2 && ls.mentions === 1 && ls.threadsWorking === 0 && ls.lastPostAt === mine.at, JSON.stringify(ls));
    events.length = 0;
    const read = await unreadSvc.markRead({ channelId: uc.id, at: mine.at });
    const ls2 = (await unreadSvc.list()).find((c) => c.id === uc.id);
    t.ok('markRead: 既読にして channelRead を出す。進める向きだけで、戻らない', read.readAt === mine.at && ls2.unread === 0 && ls2.mentions === 0 && events.some((e) => e.type === 'channelRead' && e.channelId === uc.id && e.readAt === mine.at)
      && (await unreadSvc.markRead({ channelId: uc.id, at: 1 })).readAt === mine.at);
    await unreadSvc.threads.update(uc.id, mine.id, { state: 'working' });
    t.ok('list: threadsWorking は state が working のスレッドの数', (await unreadSvc.list()).find((c) => c.id === uc.id).threadsWorking === 1);
    t.ok('markRead: 数でない at は INVALID', (await codeOf(() => unreadSvc.markRead({ channelId: uc.id, at: 'x' }))) === 'INVALID');

    const legacy = await unreadSvc.post({ channelId: uc.id, threadId: mine.id, text: '以前の返信' }, HUMAN);
    const legacyStore = createChannelStore({ dir: path.join(tmp, 'unread', 'channels'), places: placesOf('unread') });
    const hostPath = path.join(tmp, 'unread', 'channels', 'host.json');
    const legacyHost = JSON.parse(await fs.readFile(hostPath, 'utf8'));
    legacyHost.reads[uc.id] = { readAt: legacy.at, mentionAt: legacy.at };
    await fs.writeFile(hostPath, JSON.stringify(legacyHost));
    const scoped = makeService('unread', { emit: (e) => events.push(e), now: () => (clock += 10), listBots: async () => botList });
    const a = await scoped.post({ channelId: uc.id, text: '先のスレッド' }, HUMAN);
    await scoped.post({ channelId: uc.id, threadId: a.id, text: '@あなた 先の返信' }, BOT);
    const b = await scoped.post({ channelId: uc.id, text: '後のスレッド' }, HUMAN);
    const reply = await scoped.post({ channelId: uc.id, threadId: b.id, text: '後の返信' }, BOT);
    const top = await scoped.post({ channelId: uc.id, text: '新しい投稿' }, BOT);
    const row = async (id) => (await scoped.threadIndex({ channelId: uc.id })).threads.find((th) => th.threadId === id);
    await scoped.markRead({ channelId: uc.id, at: top.at });
    t.ok('投稿一覧の既読はスレッドの未読を消さず、旧データの既読を引き継ぐ',
      (await row(a.id)).unread && (await row(b.id)).unread && !(await row(mine.id)).unread
      && (await legacyStore.readState(uc.id)).legacyThreadReadAt === legacy.at);
    const marked = await scoped.markRead({ channelId: uc.id, threadId: b.id, at: reply.at });
    const after = (await scoped.list()).find((c) => c.id === uc.id);
    t.ok('後のスレッドを読んでも先の未読とあなた宛ては残る',
      marked.readAt === reply.at && (await row(a.id)).unread && !(await row(b.id)).unread
      && after.unread === 1 && after.mentions === 1
      && (await scoped.markRead({ channelId: uc.id, threadId: b.id, at: 1 })).readAt === reply.at
      && events.some((e) => e.type === 'channelRead' && e.channelId === uc.id && e.threadId === b.id && e.readAt === reply.at));
    void clockBase;

    // アーカイブ
    const arch = await svc.archive({ channelId: general.id, on: true }, HUMAN);
    t.ok('archive: archivedAt が付き、新しく書けない（一覧には残る）。戻すと書ける。名前を取られていたら戻せない', arch.archivedAt > 0 && (await codeOf(() => svc.post({ channelId: general.id, text: 'x' }, HUMAN))) === 'CHANNEL_ARCHIVED'
      && (await svc.list()).some((c) => c.id === general.id) && !(await svc.archive({ channelId: general.id, on: false }, HUMAN)).archivedAt && !!(await svc.post({ channelId: general.id, text: '戻った' }, HUMAN)));
    await svc.archive({ channelId: general.id, on: true }, HUMAN);
    const taker = await svc.create({ name: 'main' }, HUMAN);
    t.ok('アーカイブしたチャンネルの名前は、別のチャンネルが使える。そのため戻すときは衝突を断る', taker.name === 'main' && (await codeOf(() => svc.archive({ channelId: general.id, on: false }, HUMAN))) === 'CHANNEL_NAME_TAKEN');

    // スレッドを止める
    const stopSvcCalls = [];
    const stopSvc = makeService('stop', { emit: (e) => events.push(e), now: () => (clock += 10), hooks: { stopThread: async (a, by) => { stopSvcCalls.push([a, by]); } } });
    await stopSvc.start();
    const stc = await stopSvc.create({ name: 'stop' }, HUMAN);
    const str = await stopSvc.post({ channelId: stc.id, text: '起点' }, HUMAN);
    events.length = 0;
    const stopped = await stopSvc.stopThread({ channelId: stc.id, threadId: str.id }, BOT);
    t.ok('stopThread: stopped に止めた主体と時刻を残し、channelThread を出して、止める口（S4）へ渡す', stopped.stopped.by.botId === 'b_owl' && stopped.stopped.at > 0 && types('channelThread').length === 1 && types('channelThread')[0].thread.stopped.by.kind === 'bot'
      && stopSvcCalls.length === 1 && stopSvcCalls[0][0].threadId === str.id && stopSvcCalls[0][1].botId === 'b_owl');
    t.ok('stopThread: 根でない投稿・無いスレッドは POST_NOT_FOUND', (await codeOf(() => stopSvc.stopThread({ channelId: stc.id, threadId: 'p_nope0000' }, HUMAN))) === 'POST_NOT_FOUND');
    await stopSvc.post({ channelId: stc.id, threadId: str.id, text: '止めた後の bot の発言' }, BOT);
    t.ok('bot が書いても止めた印は外れない', (await stopSvc.threads.get(stc.id, str.id)).stopped !== null);
    events.length = 0;
    await stopSvc.post({ channelId: stc.id, threadId: str.id, text: '人がまた書く' }, HUMAN);
    t.ok('人が次に書くと止めた印を外し、channelThread を出す', (await stopSvc.threads.get(stc.id, str.id)).stopped === null && types('channelThread').length === 1);
    const failing = makeService('fail', { now: () => (clock += 10), hooks: { stopThread: async () => { throw new Error('abort failed'); } } });
    await failing.start();
    const fch = await failing.create({ name: 'fail' }, HUMAN);
    const fr = await failing.post({ channelId: fch.id, text: '起点' }, HUMAN);
    t.ok('止める口が失敗したら stopThread も失敗する（止まったと見せない）', (await failing.stopThread({ channelId: fch.id, threadId: fr.id }, HUMAN).then(() => 'ok', (e) => e.message)) === 'abort failed');

    // 確かめている間に状況が変わった［止める］（turns = 確かめを開いた時のターンの印）: 止めるものが無ければ、止めた印も「中断しました」も残さない
    const targetCalls = [];
    let hasTargets = false;
    const markSvcCalls = [];
    const markSvc = makeService('stopmark', { emit: (e) => events.push(e), now: () => (clock += 10),
      hooks: { stopTargets: async (a) => { targetCalls.push(a); return hasTargets; }, stopThread: async (a, by) => { markSvcCalls.push([a, by]); } } });
    await markSvc.start();
    const mkc = await markSvc.create({ name: 'stopmark' }, HUMAN);
    const mkr = await markSvc.post({ channelId: mkc.id, text: '起点' }, HUMAN);
    const postsBefore = (await markSvc.read({ channelId: mkc.id, threadId: mkr.id })).posts.length;
    events.length = 0;
    const nothingToStop = await markSvc.stopThread({ channelId: mkc.id, threadId: mkr.id, turns: { b_owl: 1000 } }, HUMAN);
    const readAfter = await markSvc.read({ channelId: mkc.id, threadId: mkr.id });
    t.ok('stopThread: 印を添えて、止めるものが無ければ何もしない（stopped を残さない・止める口へ渡さない・channelThread も「中断しました」も出さない）',
      nothingToStop.stopped == null && (await markSvc.threads.get(mkc.id, mkr.id))?.stopped == null && markSvcCalls.length === 0 && types('channelThread').length === 0
      && readAfter.posts.length === postsBefore && !readAfter.posts.some((p) => p.text === '中断しました')
      && targetCalls.length === 1 && targetCalls[0].threadId === mkr.id && targetCalls[0].turns.b_owl === 1000, JSON.stringify([nothingToStop, markSvcCalls.length, readAfter.posts.length, postsBefore]));
    t.ok('stopThread: 止めるものが無かったことは stale: true で返す（呼んだ画面が、黙って閉じずに「応答が替わった」と知らせられる）。返すのは今のスレッド', nothingToStop.stale === true && nothingToStop.threadId === mkr.id);
    hasTargets = true;
    const doStop = await markSvc.stopThread({ channelId: mkc.id, threadId: mkr.id, turns: { b_owl: 1000 } }, HUMAN);
    t.ok('stopThread: 印を添えても、止めるものがあれば今までどおり止める（stopped を残し、止める口へ渡す）', doStop.stopped?.by?.kind === 'human' && markSvcCalls.length === 1 && types('channelThread').length === 1);
    t.ok('stopThread: 止めたときは stale を付けない', doStop.stale === undefined);
    hasTargets = false;
    await markSvc.post({ channelId: mkc.id, threadId: mkr.id, text: '人がまた書く' }, HUMAN);
    const targetsBefore = targetCalls.length;
    const noMark = await markSvc.stopThread({ channelId: mkc.id, threadId: mkr.id }, HUMAN);
    t.ok('stopThread: 印の無い呼び出しは止めるものを確かめず、今までどおり止める（デスクトップ・AI の操作はこちら）', targetCalls.length === targetsBefore && noMark.stopped?.by?.kind === 'human' && markSvcCalls.length === 2 && noMark.stale === undefined);

    // posted の後処理の失敗は投稿を巻き込まない
    const flaky = makeService('flaky', { now: () => (clock += 10), hooks: { posted: () => { throw new Error('dispatch down'); } } });
    await flaky.start();
    const flc = await flaky.create({ name: 'flaky' }, HUMAN);
    const origError = console.error;
    console.error = () => {};
    const survived = await flaky.post({ channelId: flc.id, text: '落ちても保存される' }, HUMAN);
    await new Promise((r) => setImmediate(r));
    console.error = origError;
    t.ok('posted が投げても投稿は保存されている', (await flaky.read({ channelId: flc.id })).posts[0].id === survived.id);

    // 添付つきの投稿: 本文の印と対で保存・形をそろえる・印だけでも投稿できる・消すと外れる・開き直しで残る・@ の解析は印の行を見ない
    const attSvc = makeService('att', { now: () => (clock += 10), listBots: async () => botList });
    await attSvc.start();
    const atc = await attSvc.create({ name: 'att' }, HUMAN);
    const img = { path: 'C:\\data\\uploads\\c_x\\a.png', name: 'a.png', kind: 'image', mime: 'image/png', size: 12, origin: 'device', extra: 'x' };
    const withAtt = await attSvc.post({ channelId: atc.id, text: '見て\n[添付] C:\\data\\uploads\\c_x\\a.png', attachments: [img, { path: '/tmp/b.txt' }] }, HUMAN);
    t.ok('attachments は形をそろえて保存する（知らない欄は持たない・名前・種類・出どころの既定）', withAtt.attachments.length === 2 && !('extra' in withAtt.attachments[0])
      && withAtt.attachments[1].name === 'b.txt' && withAtt.attachments[1].kind === 'file' && withAtt.attachments[1].origin === 'host' && withAtt.attachments[1].size === null, JSON.stringify(withAtt.attachments));
    const imageOnly = await attSvc.post({ channelId: atc.id, text: '', attachments: [img] }, HUMAN);
    t.ok('添付があれば本文が空でも投稿できる。添付も本文も無ければ INVALID', imageOnly.attachments.length === 1 && (await codeOf(() => attSvc.post({ channelId: atc.id, text: '' }, HUMAN))) === 'INVALID');
    const turnWithImage = await attSvc.post({ channelId: atc.id, text: '…', state: 'working', turn: { botId: 'b_owl', sessionId: 's1' } }, BOT);
    const filledImage = await attSvc.post({ channelId: atc.id, text: '[添付] /tmp/bot.png', attachments: [{ path: '/tmp/bot.png', kind: 'image' }] }, BOT);
    t.ok('bot の返事をターンの投稿へ入れるときも添付が残る', filledImage.id === turnWithImage.id && filledImage.attachments?.[0]?.path === '/tmp/bot.png');
    t.ok('添付の形が不正（配列でない・パスが無い・多すぎる）は INVALID', (await codeOf(() => attSvc.post({ channelId: atc.id, text: 'x', attachments: 'a' }, HUMAN))) === 'INVALID'
      && (await codeOf(() => attSvc.post({ channelId: atc.id, text: 'x', attachments: [{ name: 'a' }] }, HUMAN))) === 'INVALID'
      && (await codeOf(() => attSvc.post({ channelId: atc.id, text: 'x', attachments: Array.from({ length: 51 }, (_, i) => ({ path: `/f${i}` })) }, HUMAN))) === 'INVALID');
    const botAtt = await attSvc.post({ channelId: atc.id, text: '@Owl これ見て\n[添付] /tmp/b.txt', attachments: [{ path: '/tmp/b.txt' }] }, HUMAN);
    const markOnly = await attSvc.post({ channelId: atc.id, text: '[添付] C:\\Users\\x@Owl\\f.png', attachments: [{ path: 'C:\\Users\\x@Owl\\f.png' }] }, HUMAN);
    t.ok('@ の解析は添付の印の行を見ない（パスの @Owl は呼びかけではない）。本文の @ は数える', markOnly.mentions.length === 0 && botAtt.mentions.join() === 'b_owl', `${markOnly.mentions} / ${botAtt.mentions}`);
    await attSvc.remove({ channelId: atc.id, postId: withAtt.id }, HUMAN);
    const afterDelete = (await attSvc.read({ channelId: atc.id })).posts.find((p) => p.id === withAtt.id);
    t.ok('消した投稿は添付も外れる（スレッドの形だけ残る）', afterDelete.deletedAt && !('attachments' in afterDelete));
    const attReopened = makeService('att', { listBots: async () => botList });
    await attReopened.start();
    t.ok('開き直しても添付が残る', (await attReopened.read({ channelId: atc.id })).posts.find((p) => p.id === imageOnly.id).attachments[0].path === img.path);
    t.ok('ターンの投稿の添付も開き直して残る', (await attReopened.read({ channelId: atc.id })).posts.find((p) => p.id === turnWithImage.id).attachments?.[0]?.path === '/tmp/bot.png');
    attSvc.stop();

    const records = makeService('records', { listBots: async () => botList });
    await records.start();
    const recordedChannel = await records.create({ name: 'records' }, HUMAN);
    const authors = [HUMAN, BOT, { kind: 'agent', sessionId: 's_author' }, { kind: 'routine', routineId: 'r_author' }];
    const recordedPosts = [];
    for (const [index, author] of authors.entries()) {
      recordedPosts.push(await records.post({ channelId: recordedChannel.id, text: index === 0 ? '@Owl 方針' : `投稿 ${index}` }, author));
    }
    const [written, deleted] = recordedPosts;
    await records.edit({ channelId: recordedChannel.id, postId: written.id, text: '@Owl 確定した方針' }, HUMAN);
    await records.react({ channelId: recordedChannel.id, postId: written.id, emoji: '👍', on: true }, BOT);
    await records.remove({ channelId: recordedChannel.id, postId: deleted.id }, BOT);
    const recordsReopened = makeService('records', { listBots: async () => [
      { id: 'b_owl', name: 'Renamed' }, { id: 'b_replacement', name: 'Owl' },
    ] });
    await recordsReopened.start();
    const recovered = (await recordsReopened.read({ channelId: recordedChannel.id })).posts;
    const byId = new Map(recovered.map(post => [post.id, post]));
    const recoveredEdit = byId.get(written.id);
    t.ok('チャンネルだけを開き直しても投稿・編集・削除・リアクションを復元する',
      recovered.length === authors.length && recoveredEdit?.text === '@Owl 確定した方針'
      && recoveredEdit.editedAt > 0 && recoveredEdit.reactions['👍']?.[0]?.botId === BOT.botId
      && byId.get(deleted.id)?.deletedAt > 0 && byId.get(deleted.id).text === '');
    t.ok('bot を改名し旧名を別の bot に割り当てても、メンションは投稿時の識別子を保持する',
      recoveredEdit?.mentions.join() === BOT.botId);
    t.ok('開き直した投稿は人・bot・会話の AI・ルーティンを種類と識別子で保持する',
      recordedPosts.every((post, index) =>
        JSON.stringify(byId.get(post.id)?.author) === JSON.stringify(authors[index])));

    // bot との DM: 投稿ごとにスレッド。@ が無くてもその bot に届く
    {
      const dmSvc = makeService('dm-threads', { listBots: async () => botList });
      await dmSvc.start();
      const bots = await dmSvc.createDm({ bot: { id: 'b_owl', name: 'Owl' } });
      const room = await dmSvc.create({ name: 'room' }, HUMAN);
      const first = await dmSvc.post({ channelId: bots.id, text: 'お願い' }, HUMAN);
      const follow = await dmSvc.post({ channelId: bots.id, threadId: first.id, text: '続き' }, HUMAN);
      const fromAi = await dmSvc.post({ channelId: bots.id, text: 'AI から' }, { kind: 'agent', sessionId: 's_1' });
      const inRoom = await dmSvc.post({ channelId: room.id, text: 'ただの投稿' }, HUMAN);
      t.ok('DM の人の投稿は、始まりも返信も DM の bot が宛先になる。AI の投稿とチャンネルの投稿には付かない',
        first.to === 'b_owl' && follow.to === 'b_owl' && fromAi.to === undefined && inRoom.to === undefined, JSON.stringify([first, follow, fromAi, inRoom]));
      // 心拍から話しかけるスレッド: 会話が先にあり、最初の投稿がその id で始まりになる
      const planned = newId('post');
      await dmSvc.threads.update(bots.id, planned, { sessions: { b_owl: 's_owl' }, unopened: true });
      const [opening, second] = await Promise.all(['どうですか', '2 件目'].map((text) => dmSvc.post({ channelId: bots.id, threadId: planned, text }, { kind: 'bot', botId: 'b_owl' })));
      t.ok('始まりの前のスレッドは、最初の投稿だけがその id の始まりになり、同時の 2 件目は返信になる',
        opening.id === planned && opening.threadId === null && second.id !== planned && second.threadId === planned && !(await dmSvc.threads.get(bots.id, planned)).unopened, JSON.stringify([opening, second]));
      // 始まりの投稿の保存に失敗した: 印は残り、次の投稿が始まりになる（根の無い返信を残さない）
      const early = await dmSvc.createDm({ bot: { id: 'b_lynx', name: 'Lynx' } });
      const retried = newId('post');
      await dmSvc.threads.update(early.id, retried, { sessions: { b_lynx: 's_lynx' }, unopened: true });
      await dmSvc.callHistory(early.id);
      const log = path.join(dmSvc.dir, `${early.id}.jsonl`);
      await fs.mkdir(log);
      const say = (text) => dmSvc.post({ channelId: early.id, threadId: retried, text }, { kind: 'bot', botId: 'b_lynx' });
      const refused = await say('書けない').then(() => false, () => true);
      await fs.rmdir(log);
      const saved = await say('書けた');
      t.ok('始まりの投稿の保存に失敗しても、やり直した投稿が始まりになる', refused && saved.id === retried && saved.threadId === null
        && (await dmSvc.read({ channelId: early.id, threadId: retried })).posts.map((p) => p.text).join() === '書けた', JSON.stringify(saved));
      // 根の行が壊れて読めないスレッド: 状態の記録があっても、返信を始まりにしない
      const broken = newId('post');
      await dmSvc.threads.update(bots.id, broken, { sessions: { b_owl: 's_owl' } });
      t.ok('始まっていた印の無いスレッドへの返信は、根が読めなければ断る', (await codeOf(() => dmSvc.post({ channelId: bots.id, threadId: broken, text: 'x' }, HUMAN))) === 'POST_NOT_FOUND');
      t.ok('スレッドの記録も無い id への返信は、これまでどおり断る', (await codeOf(() => dmSvc.post({ channelId: bots.id, threadId: newId('post'), text: 'x' }, HUMAN))) === 'POST_NOT_FOUND');
    }

    // スレッドの要約の「最後の返事」: 何を数えるかと、書き出しの形
    {
      const lastSvc = makeService('last-reply', { listBots: async () => botList });
      await lastSvc.start();
      const room = await lastSvc.create({ name: 'last' }, HUMAN);
      const root = await lastSvc.post({ channelId: room.id, text: '根' }, HUMAN);
      const OWL = { kind: 'bot', botId: 'b_owl' };
      const say = (text, by = OWL, extra = {}) => lastSvc.post({ channelId: room.id, threadId: root.id, text, new: true, ...extra }, by);
      const last = async () => { const { last: l } = (await lastSvc.read({ channelId: room.id })).summaries[root.id] ?? {}; return l ? [l.author.botId ?? l.author.kind, l.kind ?? null, l.text] : null; };
      const is = async (label, expected) => { const got = await last(); t.ok(`最後の返事: ${label}`, JSON.stringify(got) === JSON.stringify(expected), JSON.stringify(got)); };
      await is('返事が無ければ何も付けない', null);
      const working = await say('…', OWL, { state: 'working', turn: { botId: 'b_owl', sessionId: 's' } });
      await is('書きかけだけなら何も付けない', null);
      await lastSvc.edit({ channelId: room.id, postId: working.id, text: '## まとめ\n\n**12 件**です', state: 'done' }, OWL);
      await is('文のある最初の 1 行。Markdown の記号は外す', ['b_owl', null, 'まとめ']);
      await say('了解です\n続き', HUMAN);
      await is('人の返事も同じ', ['human', null, '了解です']);
      await say('```mermaid\ngraph TD\n```');
      await is('図だけ', ['b_owl', 'diagram', '']);
      await say('```js\nconst a = 1;\n```');
      await is('コードだけ', ['b_owl', 'code', '']);
      await say('```js\na\n```\nこう直しました');
      await is('コードの後に文があれば、その文', ['b_owl', null, 'こう直しました']);
      await say('![画面](https://example.test/a.png)');
      await is('画像だけ（本文の画像）', ['b_owl', 'image', '']);
      await say('', OWL, { presents: [{ kind: 'visualization', caption: '推移' }] });
      await is('図だけ（提示）', ['b_owl', 'diagram', '']);
      const image = await say('[添付] /x/a.png', HUMAN, { attachments: [{ path: '/x/a.png', name: 'a.png', kind: 'image', mime: 'image/png' }] });
      await is('画像だけ（添付）', ['human', 'image', '']);
      await say('モデルを切り替えました', { kind: 'system' });
      await is('Pleiad の知らせの行は数えない', ['human', 'image', '']);
      await say('…', OWL, { state: 'failed', failure: '止まりました', turn: { botId: 'b_owl', sessionId: 's' } });
      await is('本文の無い失敗は数えない', ['human', 'image', '']);
      await lastSvc.remove({ channelId: room.id, postId: image.id }, HUMAN);
      await is('消した返事は数えず、1 つ前に戻る', ['b_owl', 'diagram', '']);
      const long = await say('長'.repeat(200), HUMAN);
      const cut = await last();
      t.ok('最後の返事: 本文を丸ごと送らず、短く切る', [...cut[2]].length === 120 && cut[2].endsWith('…'), cut[2]);
      await lastSvc.withdraw({ channelId: room.id, postIds: [long.id] });
      await is('取り下げた返事は数えない', ['b_owl', 'diagram', '']);
    }

    // 開き直し
    const reopenedSvc = makeService('s', { listBots: async () => botList });
    await reopenedSvc.start();
    t.ok('開き直すと、チャンネル・投稿・リアクション・編集が残っている', (await reopenedSvc.get({ channelId: general.id })).memo === '決まり' && (await reopenedSvc.read({ channelId: general.id })).posts[0].mentions.join() === 'b_owl,you'
      && (await reopenedSvc.read({ channelId: general.id, threadId: root.id })).posts.some((p) => p.id === turn.id && p.state === 'done'));
    svc.stop();
  } finally {
    for (const service of services) await service.close().catch(() => {});
    for (const store of threadStores) await store.close().catch(() => {});
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
