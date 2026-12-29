import { fakeCallRoute } from '../lib/fake-openrouter.mjs';
import { postCallSummary } from '../../core/bots/call-reply.mjs';
import { OWNER as RECORD_OWNER } from '../../core/call/record-format.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createDb, memoryStateTable } from '../../core/db.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces } from '../lib/places.mjs';
import { createCallJournal } from '../../core/call/journal.mjs';
import * as contract from '../../core/call/contract.mjs';
import { POST_LIMIT, TEXT_LIMIT, parseCallOutput } from '../../core/call/contract.mjs';
import { createCallFakes, fixtures, transcriptPages } from '../lib/call-contract.mjs';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../../core/ops/index.mjs';
import { createCallRecords } from '../../core/call/records.mjs';
import { createCallPages, titleParts } from '../../core/call/pages.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { storePages } from '../../core/place/pages.mjs';
import { createCallPagesSync } from '../../web/call/pages.mjs';
import { ownHostIdOrNull, setOwnHostSource } from '../../web/host-ref.mjs';
import { createSecretMasker } from '../../core/secret-mask.mjs';
import { setBeforeCut } from '../../web/before-cut.mjs';

export const name = 'call-pages';
export const title = '終わった通話をページに残す: 控えと終わりの行・ページを作る・組織が止めると作らない・投稿の直し/消しが行に写る・消したページ・設定 OFF・操作・画面の同期';

const HUMAN = { by: 'human', via: 'ui', local: true };
const OWNER = 'uid-owner-1';
const MEMBER = 'uid-member-2';
const ORG = 'ws-org-1';
const T0 = Date.UTC(2026, 11, 10, 1, 0, 0);
const MIN = 60_000;
const SUMMARY = { v: 1, model: 'm', at: new Date(0).toISOString(), sections: [{ kind: 'topics', items: [{ text: '要約', cites: [] }] }] };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'call-pages-'));
const pageT = (full, params, key = full.replace(/^agent:/, '')) => ({ 'callPages.parent': '通話の記録', 'callPages.channel': 'チャンネル' }[key]
  ?? (key === 'channels:call.v2.task.record' ? params.title + ' ' + params.status : undefined)
  ?? (key === 'callPages.title' ? `${params.channel}の通話 ${params.date} ${params.time}` : key));

function withStore(dir, fn) {
  const store = openWorkspaceStore(dir);
  try { return fn(store); } finally { store.close(); }
}
/** この PC の保存先の操作を呼ぶ口（本体の place host と同じく、呼ぶたびに開いて閉じる） */
const localRun = dir => async (operation, input) => withStore(dir, store => store[operation](input));
const pcOf = (dir, name, run = localRun(dir)) => createCallPages({ file: path.join(dir, name + '.json'), openPages: () => run, enabled: () => true, t: pageT });
const blockOf = (dir, pageId) => withStore(dir, (s) => s.getPage({ id: pageId }).blocks.find((b) => b.type === 'notetaker'));

/** チャンネルの投稿（ホストの形） */
const post = (id, at, author, text, extra = {}) => ({ id, at, author, text, threadId: 'th1', ...extra });
const human = (uid) => ({ kind: 'human', uid });
const bot = (botId) => ({ kind: 'bot', botId });

async function journalTests(t, dir) {
  const file = path.join(dir, 'journal.sqlite');
  let db = createDb(file);
  const events = [];
  const channels = createChannelService({ places: memoryPlaces(), dir: path.join(dir, 'channels'), emit: e => events.push(e) });
  try {
    await channels.start();
    const { id: channelId } = await channels.create({ name: 'journal' }, human(null));
    const viewer = { uid: null };
    let allowed = true;
    let keep = true;
    let clock = T0 + MIN;
    const opts = {
      writeNotice: channels.writeCallNotice, t: pageT,
      policy: async workspaceId => ({ keep: workspaceId !== ORG || keep }),
      canRead: () => allowed, channelName: () => 'journal', now: () => clock,
    };
    const journal = createCallJournal({ ...opts, db });
    const room = { kind: 'channel', channelId };
    const by = { uid: MEMBER, name: 'Member', avatarVersion: 2 };
    const begin = { callId: 'silent', by, room, startedAt: T0, workspaceId: ORG };
    const finish = { callId: 'silent', endedAt: clock, people: [null, MEMBER, MEMBER] };
    const { startId, chat } = await journal.begin(begin);
    const beforeEnd = await channels.getPost({ channelId, postId: startId });
    t.ok('開始投稿の著者はシステムのまま、始めた人の顔を残す', beforeEnd.author.kind === 'system' &&
      beforeEnd.notice.by.uid === by.uid && beforeEnd.notice.by.name === by.name && beforeEnd.notice.by.avatarVersion === by.avatarVersion);
    const fake = await createCallFakes().begin(begin);
    t.ok('開始投稿がチャットの親', chat.threadId === startId && fake.chat.channelId === chat.channelId);
    const forged = await channels.post({ ...chat, text: 'chat', notice: fixtures.notices[0] }, { kind: 'human' });
    t.ok('一般の投稿に通話の情報は付かない', !forged.notice);
    await Promise.all([journal.finish(finish), journal.finish(finish)]);
    const root = await channels.getPost({ channelId, postId: startId });
    t.ok('終了情報を付けても開始投稿の本文は変わらず編集済みにならない',
      root.text === beforeEnd.text && !Object.hasOwn(root, 'editedAt'));
    const added = events.filter(e => e.op === 'add' && e.post?.notice?.call === 'silent');
    t.ok('無言でも開始と終了が各一つ、親にも重複を除いた人数', added.length === 2 &&
      added[1].post.threadId === startId && root.callEnd.count === 2 && root.notice.kind === 'callStarted');
    const read = (callId, offset = 0) => ({ version: 6, callId, offset, limit: 1 });
    t.ok('チャットは記録に含めない', !(await journal.transcript(read('silent'), viewer)).posts.length);

    const notices = [];
    const make = () => createCallJournal({ ...opts, db, writeNotice: async input => {
      const post = { ...input, id: 'notice-' + notices.length };
      notices.push(post);
      return post;
    } });
    const j = make();
    const thread = { ...room, kind: 'thread', threadId: startId };
    const row = fixtures.view.rows[0];
    for (const callId of ['one', 'two']) {
      const args = { ...begin, room: thread, callId };
      const started = await j.begin(args);
      t.ok('元の親に返信 ' + callId, started.chat.threadId === startId);
      await j.finish({ ...finish, callId });
    }
    await j.appendFinal({ callId: 'one', row });
    await j.appendFinal({ callId: 'one', row });
    await j.appendFinal({ callId: 'one', row: { ...row, id: 'last', text: 'late' } });
    const first = parseCallOutput('call.transcript', read('one'), await j.transcript(read('one'), viewer));
    t.ok('遅れた最後の行も前回だけに入り、投稿は開始と終了のみ', first.nextOffset === 1 &&
      (await j.transcript(read('one', 1), viewer)).posts[0].text === 'late' &&
      !(await j.transcript(read('two'), viewer)).posts.length && notices.length === 4 &&
      notices.every(p => p.threadId === startId && !p.text.includes(row.text)));
    const work = { ...row, id: 'work', text: '', speaker: { ...row.speaker, kind: 'bot' } };
    for (const [rev, status] of [[1, 'accepted'], [3, 'done'], [2, 'working']]) {
      await j.appendFinal({ callId: 'two', row: { ...work, rev, task: { title: 'Report', status } } });
    }
    const record = await j.transcript(read('two'), viewer);
    t.ok('作業の札は最新の状態で一行だけ保存する', record.posts[0]?.text === 'Report channels:call.v2.task.status.done' && !record.nextOffset);
    const recap = { ...begin, room: thread, callId: 'recap' };
    await journal.begin(recap);
    await journal.appendFinal({ callId: recap.callId, row: { ...row, text: 'Discuss Friday' } });
    await journal.appendFinal({ callId: recap.callId, row: { ...work, rev: 1, task: { title: 'Report', status: 'done' } } });
    let generated = 0, prompt;
    const deps = { channels, policy: opts.policy, enabled: async () => true,
      replyRoute: () => fakeCallRoute(input => { generated++; prompt = input; return 'Friday agreed'; }) };
    const close = () => journal.finish({ ...finish, callId: recap.callId });
    const records = (await Promise.all([close(), close()])).filter(Boolean);
    await postCallSummary(records[0], { ...deps, enabled: async () => false });
    t.ok('通話を残さない設定なら生成しない', !generated);
    for (const data of records) await postCallSummary(data, deps);
    const recaps = (await channels.read(chat)).posts.filter(p => p.text === 'Friday agreed');
    t.ok('確定発言と依頼の状態から元スレッドにシステム投稿を一度だけ残す',
      generated === 1 && prompt.includes('Discuss Friday') && prompt.includes('Report channels:call.v2.task.status.done')
      && recaps.length === 1 && recaps[0].author.kind === 'system' && !recaps[0].mentions.length);
    {
      const TOKEN = 'MaskRecapXabcdefgh';
      const HEAD = TOKEN.slice(0, 8);
      const masker = createSecretMasker();
      masker.set([TOKEN]);
      setBeforeCut((text) => masker.json(text));
      try {
        let secretPrompt;
        await postCallSummary({
          channelId, threadId: startId, workspaceId: null,
          rows: () => [{ author: { name: `Member ${TOKEN}` }, text: `決定 ${TOKEN}` }],
        }, {
          channels, policy: opts.policy, enabled: async () => true,
          replyRoute: () => fakeCallRoute((input) => { secretPrompt = input; return 'recap'; }),
        });
        t.ok('終わった通話のまとめに載せる発言と名前の秘密の値を伏せる',
          Boolean(secretPrompt) && !secretPrompt.includes(HEAD) && secretPrompt.includes('***'));
      } finally {
        setBeforeCut(null);
      }
    }
    const dm = { ...begin, callId: 'dm', room: { kind: 'dm', channelId: 'dm-channel' } };
    await j.begin(dm);
    j.remember({ callId: 'dm', uid: MEMBER, guest: true });
    await j.appendFinal({ callId: 'dm', row: { ...row, speaker: { ...row.speaker, id: RECORD_OWNER, name: 'Me' }, text: 'あ'.repeat(TEXT_LIMIT - 1) + '🌸' } });
    await j.finish({ ...finish, callId: 'dm' });
    const denied = async (who, code) => {
      await assert.rejects(j.transcript(read('dm'), who), { code });
    };
    await denied({ uid: MEMBER }, 'CALL_NOT_MEMBER');
    await denied({ uid: 'absent' }, 'CALL_NOT_MEMBER');
    allowed = false;
    await denied(viewer, 'CALL_NOT_MEMBER');
    allowed = true;
    const request = fixtures.requests['call.ended'];
    const list = parseCallOutput('call.ended', request, await j.ended(request, viewer));
    const call = list.calls.find(c => c.callId === 'dm');
    t.ok('前の版の DM の通話の記録も読める', call.threadId === null && notices.slice(-2).every(n => n.threadId === null));
    const pages = pcOf(dir, 'call-pages');
    const chunk = { hostId: 'host', call, selfId: RECORD_OWNER, selfName: 'Alex', offset: 0, complete: false, dm: true,
      posts: (await j.transcript(read('dm'), viewer)).posts };
    await pages.save(chunk);
    await pages.save(chunk);
    t.ok('途中の再送でページは作らない', !(await pages.info(['dm'])).length);
    const tail = { ...chunk, offset: 1, complete: true, posts: (await j.transcript(read('dm', 1), viewer)).posts };
    const saved = await pages.save(tail);
    const block = blockOf(dir, saved.pageId);
    t.ok('自分の記録は表示名を優先する', Object.values(block.attrs.transcript.speakers)[0].name === 'Alex');
    const info = (await pages.info(['dm']))[0];
    t.ok('DMの出所と分割した全文がページに残る', info.room.kind === 'dm' && info.threadId === null &&
      block.attrs.origin.dm === true && block.attrs.origin.thread === call.startId && block.attrs.transcript.rows.map(r => r.text).join('') === 'あ'.repeat(TEXT_LIMIT - 1) + '🌸');
    // 組織に共有していない PC でも、通話のページは手元の個人の保存先に残す。
    const remote = 'cloud'.padEnd(26, 'z');
    const previousOwn = ownHostIdOrNull();
    setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73');
    for (const [kind, place] of [['channel', 'channel'], ['thread', 'channel'], ['channel', 'dm'], ['thread', 'direct'], ['dm', 'dm']]) {
      const room = { kind, channelId: call.channelId, ...(kind === 'thread' && { threadId: 'original' }) };
      const record = { ...call, callId: ['op', kind, place].join('-'), room, threadId: kind === 'dm' ? null : room.threadId ?? call.startId };
      let opened;
      const sync = createCallPagesSync({
        conversationCalls: { contract, selfName: () => 'Me' },
        openPage(id) { opened = id; },
        async invokeOn(at, op, args) {
          if (at !== remote) throw new Error('unshared');
          if (op === 'call.ended') return { calls: [record] };
          if (op === 'channels.get') return { id: args.channelId, kind: place };
          if (op === 'call.transcript') return { callId: record.callId, selfId: chunk.selfId,
            posts: args.offset ? tail.posts : chunk.posts, nextOffset: args.offset ? null : 1 };
          throw new Error(op);
        },
        async invokeBase(op, args) {
          const response = await registry.invoke(HUMAN, op, args, { callPages: pages, locale: 'ja' });
          assert.equal(response.ok, true, op + ' ' + response.code);
          return registry.get(op).output.parse(response.result);
        },
      }, { setTimeout: () => null, setInterval: () => null });
      await sync.sync(remote);
      const page = sync.saved(record.callId, remote);
      await page?.open();
      t.ok(kind + '（' + place + '）の保存・照会の操作を通して分割記録を開く', page?.room?.kind === kind &&
        blockOf(dir, opened).attrs.origin.dm === (place === 'channel' ? undefined : true) &&
        page.startId === record.startId && opened === page.pageId && blockOf(dir, opened).attrs.transcript.rows.map(r => r.text).join('') === chunk.posts[0].text + tail.posts[0].text);
      sync.dispose();
    }
    setOwnHostSource(() => previousOwn ?? '');
    const other = await pages.save({ ...chunk, hostId: 'other', complete: true });
    t.ok('別ホストの同じ通話IDは別ページ', other.pageId !== saved.pageId);
    await sharedPageTests(t, dir, { ...chunk, complete: true });
    withStore(dir, store => {
      const page = store.getPage({ id: other.pageId });
      const { blockId, transcript } = page.blocks[0].attrs;
      Object.values(transcript.speakers)[0].name = 'Edited';
      store.editBlocks({ id: page.id, ifRevision: page.revision, edits: [
        { type: 'attributes', blockId, attributes: { transcript, summary: SUMMARY } },
      ] });
    });
    await pages.save({ ...chunk, hostId: 'other' });
    await pages.save({ ...tail, hostId: 'other' });
    const edited = blockOf(dir, other.pageId).attrs;
    t.ok('追記しても話者の編集と要約を残す', Object.values(edited.transcript.speakers)[0].name === 'Edited' &&
      edited.summary.model === SUMMARY.model && edited.transcript.rows.at(-1).text === '🌸');
    const stopped = await pages.save({ ...chunk, complete: true, hostId: 'blocked', call: { ...call, keep: false } });
    t.ok('保存禁止の通話は新しいページを作らない', stopped.reason === 'org' && !stopped.pageId);
    const parts = transcriptPages();
    const large = { ...chunk, hostId: 'large', posts: parts[0].output.posts };
    await pages.save(large);
    const result = await pages.save({ ...large, complete: true, offset: parts[1].input.offset, posts: parts[1].output.posts });
    const blocks = withStore(dir, store => store.getPage({ id: result.pageId }).blocks);
    const rows = blocks.flatMap(b => b.attrs.transcript.rows);
    const ids = new Set(rows.map(r => r.post));
    const original = parts.flatMap(p => p.output.posts);
    t.ok('8,001件の発言と分割した長文が最後まで同じページに残る', original.length === POST_LIMIT + 1 &&
      original.every(p => ids.has(p.id)) && rows.map(r => r.text).join('') === original.map(p => p.text).join(''));
    await j.begin({ ...dm, callId: 'off' });
    await j.appendFinal({ callId: 'off', row });
    const table = memoryStateTable(db);
    keep = false;
    await j.appendFinal({ callId: 'off', row: { ...row, id: 'blocked' } });
    t.ok('組織の設定で停止中は新たに行を貯めない', Object.keys(table.ofKind('call.v2.row', '["off"]:')).length === 1);
    t.ok('組織が保存を止めたらまとめの材料を返さない', !await j.finish({ ...finish, callId: 'off' }));
    t.ok('終了時に停止していたら本文と重複判定の情報を消し、終了行にも反映する',
      !notices.at(-1).notice.keep && !Object.keys(table.ofKind('call.v2.row', '["off"]:')).length &&
      !Object.keys(table.ofKind('call.v2.final', '["off"]:')).length);
    t.ok('停止前に終了した通話は保存可のまま', (await j.ended(request, viewer)).calls.find(c => c.callId === 'dm').keep &&
      (await j.transcript(read('dm'), viewer)).posts.length === 1);
    await j.begin({ ...dm, callId: 'disabled' });
    keep = true;
    await j.appendFinal({ callId: 'disabled', row });
    await j.finish({ ...finish, callId: 'disabled' });
    for (const callId of ['off', 'disabled']) {
      t.ok('設定を戻しても保存不可のまま ' + callId, !(await j.ended(request, viewer)).calls.find(c => c.callId === callId).keep);
      await assert.rejects(j.transcript(read(callId), viewer), { code: 'CALL_PAGES_POLICY_DENIED' });
    }
    t.ok('停止した通話の本文は保存せず、会話や記憶の履歴に書き込まない',
      ['off', 'disabled'].every(id => !Object.keys(table.ofKind('call.v2.row', JSON.stringify([id]) + ':')).length) && !JSON.stringify(table.ofKind('memory.log')).includes(row.text));
    await j.begin({ ...dm, callId: 'resumed' });
    keep = false;
    await j.appendFinal({ callId: 'resumed', row });
    keep = true;
    await j.appendFinal({ callId: 'resumed', row: { ...row, id: 'after' } });
    await j.finish({ ...finish, callId: 'resumed' });
    const resumed = await j.transcript(read('resumed'), viewer);
    t.ok('通話中に保存を再開しても停止中の発言は残さない', resumed.posts[0].id === 'after' && resumed.nextOffset === null);
    const failed = createCallJournal({ ...opts, db, writeNotice: async () => { throw new Error('failed'); } });
    await assert.rejects(failed.begin({ ...begin, callId: 'never' }), /failed/);
    t.ok('開始の書き込み失敗で状態を消す', !table.get('call.v2.session', '["never"]'));
    await journal.begin({ ...begin, callId: 'temporary' });
    await journal.appendFinal({ callId: 'temporary', row });
    await createCallJournal({ ...opts, db, log() {}, policy: async () => { throw Object.assign(new Error(), { code: 'EACCES' }); } }).recover();
    t.ok('保存の可否を読めないときは確定行を残す', table.get('call.v2.session', '["temporary"]')?.size === 1);
    await journal.begin({ ...begin, callId: 'gone' });
    await journal.appendFinal({ callId: 'gone', row });
    // 開始の投稿はあるが、投稿 ID を記録する前にプロセスが落ちた状態。
    table.save([['call.v2.session', '["restart"]', { ...begin, callId: 'restart', status: 'starting',
      people: [], guests: [], size: 0, keep: true }]]);
    await channels.writeCallNotice({ channelId, threadId: null, text: 'start',
      notice: { kind: 'callStarted', call: 'restart', room, startedAt: T0 } });
    const crash = createCallJournal({ ...opts, db, writeNotice: async input => {
      await channels.writeCallNotice(input);
      throw new Error('interrupted');
    } });
    await journal.begin({ ...begin, callId: 'restart-end' });
    await assert.rejects(crash.finish({ ...finish, callId: 'restart-end' }), /interrupted/);
    db.close();
    db = createDb(file);
    const logs = [];
    const recovered = createCallJournal({ ...opts, db, log: (...args) => logs.push(args), writeNotice: async input => {
      if (input.notice.call === 'gone') throw Object.assign(new Error(row.text), { code: 'CHANNEL_NOT_FOUND' });
      return channels.writeCallNotice(input);
    } });
    await recovered.recover();
    const after = memoryStateTable(db);
    t.ok('読み取り復旧後に同じ記録を確定する', after.get('call.v2.session', '["temporary"]')?.status === 'done');
    t.ok('復旧に失敗した通話は管理情報・本文・重複判定の情報をすべて消す',
      !after.get('call.v2.session', '["gone"]') && !Object.keys(after.ofKind('call.v2.row', '["gone"]:')).length &&
      !Object.keys(after.ofKind('call.v2.final', '["gone"]:')).length);
    t.ok('一件の失敗後も次の通話を同じ起動で片付ける', after.get('call.v2.session', '["restart"]').status === 'done');
    await recovered.recover();
    assert.deepEqual(logs, [['call.recover_failed', { code: 'CHANNEL_NOT_FOUND' }]]);
    t.ok('始まらなかった通話を再起動後に投稿しない', !events.some(e => e.post?.notice?.call === 'never'));
    t.ok('開始投稿直後の中断を補い、再起動しても二重に書かない',
      events.filter(e => e.op === 'add' && e.post?.notice?.call === 'restart').length === 2);
    t.ok('終了投稿直後の中断でも再投稿せず記録を読める',
      events.filter(e => e.op === 'add' && e.post?.notice?.call === 'restart-end').length === 2 &&
      (await recovered.ended(request, viewer)).calls.some(c => c.callId === 'restart-end'));
    clock += 15 * 86400_000;
    await recovered.recover();
    t.ok('14日を過ぎると管理情報と本文を両方除く', !Object.keys(memoryStateTable(db).ofKind('call.v2.row')).length &&
      !(await recovered.ended(request, viewer)).calls.length);
  } finally {
    await channels.close();
    db.close();
  }
}

// 保存先を同じくする 2 台（控え call-pages.json は別々）
async function sharedPageTests(t, root, base) {
  const dir = path.join(root, 'shared');
  const inputOf = (callId, extra = {}) => ({ ...base, hostId: 'shared-host', call: { ...base.call, callId }, ...extra });
  const all = () => withStore(dir, store => store.listPages({ all: true, showInternal: true }));
  const pageOf = id => withStore(dir, store => store.getPage({ id }));
  const remove = id => withStore(dir, store => store.deletePage({ id, ifRevision: store.getPage({ id }).revision }));
  const purge = id => withStore(dir, store => store.purgeTrash({ deletionId: store.listTrash().find(entry => entry.pageIds.includes(id)).deletionId }));

  const a = pcOf(dir, 'a');
  const first = await a.save(inputOf('same'));
  const second = await pcOf(dir, 'b').save(inputOf('same'));
  t.ok('2 台が同じ通話を同期しても同じページに寄る', first.created && !second.created && first.pageId === second.pageId && all().length === 2);
  const [left, right] = await Promise.all([pcOf(dir, 'c').save(inputOf('race')), pcOf(dir, 'd').save(inputOf('race'))]);
  const parentId = pageOf(left.pageId).parentId;
  t.ok('2 台が同時に作っても親もページも本文も 1 つ', left.pageId === right.pageId && all().length === 3
    && pageOf(left.pageId).blocks.filter(b => b.type === 'notetaker').length === 1
    && pageOf(parentId).blocks.filter(b => b.attrs.pageId === left.pageId).length === 1);

  const counted = () => {
    const seen = { listPages: 0 };
    const run = localRun(dir);
    return { seen, openPages: () => (operation, input) => { if (operation === 'listPages') seen.listPages++; return run(operation, input); } };
  };
  const spy = counted();
  const many = createCallPages({ file: path.join(dir, 'count.json'), openPages: spy.openPages, enabled: () => true, t: pageT });
  await many.info(['count-1']);
  await many.save(inputOf('count-1'));
  const one = spy.seen.listPages;
  await many.save(inputOf('count-2'));
  const same = spy.seen.listPages;
  await many.info(['count-3']);
  withStore(dir, store => store.deletePage({ id: parentId, ifRevision: store.getPage({ id: parentId }).revision, subtree: true }));
  withStore(dir, store => store.restorePage({ deletionId: store.listTrash().find(entry => entry.pageId === parentId).deletionId }));
  t.ok('ページの一覧は、1 回の保存で 1 回まで、同じ同期の次の通話では読み直さない', one === 1 && same === 1);

  // 人が親の名前を変え、別のページを「通話の記録」にしても、控えのある PC は控えの親を使う
  const rename = (id, title) => withStore(dir, store => store.updatePage({ id, title }));
  rename(parentId, '会議アーカイブ');
  const decoy = '33333333-3333-4333-8333-333333333333';
  withStore(dir, store => store.createPage({ id: decoy, title: '通話の記録', parentId: null }));
  const stayed = await a.save(inputOf('kept-parent'));
  t.ok('親は、控えの親があれば見出しの合う別のページより先に使う', pageOf(stayed.pageId).parentId === parentId);
  rename(parentId, pageT('agent:callPages.parent'));
  for (const id of [decoy, stayed.pageId]) remove(id);
  for (const callId of ['count-1', 'count-2']) remove((await many.info([callId]))[0].pageId);

  withStore(dir, store => store.updatePage({ id: first.pageId, parentId: null }));
  await pcOf(dir, 'e').save(inputOf('same'));
  t.ok('人が移したページは、控えの無い PC も移し直さない', pageOf(first.pageId).parentId === null);

  remove(first.pageId);
  const inTrash = await pcOf(dir, 'f').save(inputOf('same'));
  t.ok('ゴミ箱にある記録は別の PC の同期でも作り直さない', inTrash.reason === 'gone' && all().length === 2);
  purge(first.pageId);
  const purged = await pcOf(dir, 'g').save(inputOf('same'));
  t.ok('完全に消した記録も、控えの無い PC の同期で作り直さない', purged.reason === 'gone' && all().length === 2);

  remove(parentId);
  const next = await pcOf(dir, 'h').save(inputOf('after-parent'));
  const other = await pcOf(dir, 'i').save(inputOf('after-parent-2'));
  const newParent = pageOf(next.pageId).parentId;
  t.ok('親の「通話の記録」を消した後は作り直し、2 台が同じ親を使う', next.created && newParent && newParent !== parentId
    && pageOf(other.pageId).parentId === newParent && all().length === 3);
  withStore(dir, store => store.restorePage({ deletionId: store.listTrash().find(entry => entry.pageId === parentId).deletionId }));
  t.ok('消した親はゴミ箱から戻せる', Boolean(pageOf(parentId)));

  // 前の版が作ったページ（id が通話から決まらず、origin に host が無い）
  const legacy = (callId, id) => withStore(dir, store => {
    const parent = store.listPages({ all: true }).find(page => page.id === newParent);
    const page = store.createPage({ id, title: 'チャンネルの通話 ' + callId, parentId: parent.id });
    store.editBlocks({ id, ifRevision: page.revision, edits: [{ type: 'insert', at: 0, block: { type: 'notetaker', attrs: {
      title: page.title, startedAt: new Date(base.call.startedAt).toISOString(), endedAt: new Date(base.call.endedAt).toISOString(), durationMs: 1,
      memo: [], origin: { kind: 'call', thread: 'th', call: callId, channel: base.call.channelId }, transcript: { v: 1, rows: [], speakers: {}, me: 'self' },
    } } }] });
  });
  const restored = all().length;
  const oldId = '11111111-1111-4111-8111-111111111111';
  legacy('legacy', oldId);
  const reused = await pcOf(dir, 'j').save(inputOf('legacy', { posts: [] }));
  t.ok('控えの無い PC でも、前の版が作った記録を origin で引いて使う', reused.pageId === oldId && !reused.created && all().length === restored + 1);
  const trashedId = '22222222-2222-4222-8222-222222222222';
  legacy('legacy-trashed', trashedId);
  const titled = inputOf('legacy-trashed');
  titled.call.channelName = 'old';
  const { date, time } = titleParts(titled.call.startedAt);
  withStore(dir, store => store.updatePage({ id: trashedId, title: pageT('agent:callPages.title', { channel: titled.call.channelName || 'チャンネル', date, time }) }));
  remove(trashedId);
  const skipped = await pcOf(dir, 'k').save(titled);
  t.ok('前の版が作ってゴミ箱にある記録も作り直さない', skipped.reason === 'gone' && all().length === restored + 1);
  t.ok('見出しだけで当たった通話は控えに残さない', !fs.existsSync(path.join(dir, 'k.json')));

  // 保存先を移すとページの id が替わる
  const moved = path.join(root, 'moved');
  const port = at => storePages(localRun(at));
  const mine = pcOf(dir, 'mine');
  const made = await mine.save(inputOf('moved'));
  const ids = await port(moved).import(await port(dir).export(), '00000000-0000-4000-8000-00000000000a');
  const count = () => withStore(moved, store => store.listPages({ all: true, showInternal: true }).length);
  const before = count();
  await mine.adoptPages(ids);
  const fresh = await pcOf(dir, 'l', localRun(moved)).save(inputOf('moved'));
  t.ok('移した先では、控えの無い PC も id の替わった記録を使う', fresh.pageId === ids[made.pageId] && !fresh.created && count() === before);
  const owner = createCallPages({ file: path.join(dir, 'mine.json'), openPages: () => localRun(moved), enabled: () => true, t: pageT });
  const kept = await owner.save(inputOf('moved'));
  t.ok('控えのある PC は、移した後の id を使う', kept.pageId === ids[made.pageId] && !kept.created && count() === before
    && (await owner.info(['moved']))[0].pageId === ids[made.pageId]);
}

export default async function (t) {
  const dir = tmp();
  try {
    await journalTests(t, dir);
    const file = path.join(dir, 'call-records.json');
    const calls = [{ callId: 'previous' }];
    fs.writeFileSync(file, JSON.stringify({ calls, orgs: { [ORG]: { keep: false } } }));
    const records = createCallRecords({ file });
  const channels = {
    get: async ({ channelId }) => ({ id: channelId, kind: 'channel', name: channelId === 'c_org' ? 'design' : 'solo', people: [{ uid: MEMBER }] }),
    workspaceOf: async (channelId) => (channelId === 'c_org' ? ORG : null),
  };
  const roster = [{ uid: OWNER, role: 'owner', name: '輝' }, { uid: MEMBER, role: 'member', name: '花子' }];
  const ctx = (actorUid = null) => ({ locale: 'ja', channels, ownerUid: () => OWNER, actorUid, sharedHost: true,
    directory: async () => roster, bots: { get: async ({ botId }) => ({ botId, name: 'Owl' }) }, call: { records } });
  const policyMember = await registry.invoke(HUMAN, 'call.pagesPolicy', { channelId: 'c_org' }, ctx(MEMBER));
  const denied = await registry.invoke(HUMAN, 'call.setPagesPolicy', { channelId: 'c_org', keep: true }, ctx(MEMBER));
  t.ok('組織の決まり: member は読めるが変えられない（CALL_PAGES_POLICY_DENIED）', policyMember.ok && policyMember.result.org === true
    && policyMember.result.keep === false && policyMember.result.canEdit === false && !denied.ok && denied.code === 'CALL_PAGES_POLICY_DENIED');
  const allowed = await registry.invoke(HUMAN, 'call.setPagesPolicy', { channelId: 'c_org', keep: true }, ctx(null));
  const policyOwner = await registry.invoke(HUMAN, 'call.pagesPolicy', { channelId: 'c_org' }, ctx(null));
  t.ok('組織の決まり: owner は変えられる（既定の「残す」へ戻す）', allowed.ok && allowed.result.keep === true
    && policyOwner.result.canEdit === true && policyOwner.result.keep === true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)).calls, calls);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
