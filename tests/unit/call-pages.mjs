// 終わった通話をページに残す（docs/specs/host.md「終わった通話をページに残す」）:
//   通話のホストの控え（core/call/records.mjs）・この PC のページ（core/call/pages.mjs。本物のページの置き場所を一時フォルダーに開く）・
//   操作（call.transcript・call.pagesPolicy・call.setPagesPolicy・callPages.save）・画面の同期（web/call/pages.mjs。偽のホスト）
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createDb, memoryStateTable } from '../../core/db.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createCallJournal } from '../../core/call/journal.mjs';
import * as contract from '../../core/call/contract.mjs';
import { POST_LIMIT, TEXT_LIMIT, parseCallOutput } from '../../core/call/contract.mjs';
import { createCallFakes, fixtures, transcriptPages } from '../lib/call-contract.mjs';
import os from 'node:os';
import path from 'node:path';
import { registry } from '../../core/ops/index.mjs';
import { createCallRecords, transcriptPosts, OWNER as RECORD_OWNER } from '../../core/call/records.mjs';
import { createCallPages } from '../../core/call/pages.mjs';
import { openWorkspaceStore } from '../../core/workspace-data/index.mjs';
import { normalizeVoiceSettings } from '../../core/voice/settings.mjs';
import { createCallPagesSync } from '../../web/call/pages.mjs';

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
const fakeT = (_lng, key, params) => `${key}${params ? ' ' + JSON.stringify(params) : ''}`;
const pageT = (full, params, key = full.replace(/^agent:/, '')) => ({ 'callPages.parent': '通話の記録', 'callPages.channel': 'チャンネル' }[key]
  ?? (key === 'callPages.title' ? `${params.channel}の通話 ${params.date} ${params.time}` : key));

function withStore(dir, fn) {
  const store = openWorkspaceStore(dir);
  try { return fn(store); } finally { store.close(); }
}
const allPages = (dir) => withStore(dir, (s) => s.listPages({ all: true, showInternal: true }));
const blockOf = (dir, pageId) => withStore(dir, (s) => s.getPage({ id: pageId }).blocks.find((b) => b.type === 'notetaker'));

/** チャンネルの投稿（ホストの形） */
const post = (id, at, author, text, extra = {}) => ({ id, at, author, text, threadId: 'th1', ...extra });
const human = (uid) => ({ kind: 'human', uid });
const bot = (botId) => ({ kind: 'bot', botId });

async function journalTests(t, dir) {
  const file = path.join(dir, 'journal.sqlite');
  let db = createDb(file);
  const events = [];
  const channels = createChannelService({ dir: path.join(dir, 'channels'), emit: e => events.push(e) });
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
    const read = (callId, offset = 0) => ({ version: 2, callId, offset, limit: 1 });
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
    const dm = { ...begin, callId: 'dm', room: { kind: 'dm', channelId: 'dm-channel' } };
    await j.begin(dm);
    j.remember({ callId: 'dm', uid: MEMBER, guest: true });
    await j.appendFinal({ callId: 'dm', row: { ...row, text: 'あ'.repeat(TEXT_LIMIT - 1) + '🌸' } });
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
    t.ok('DMは本文に開始・終了を残す', call.threadId === null && notices.slice(-2).every(n => n.threadId === null));
    const pages = createCallPages({ file: path.join(dir, 'call-pages.json'), openLocal: () => openWorkspaceStore(dir), enabled: () => true, t: pageT });
    const chunk = { hostId: 'host', call, selfId: RECORD_OWNER, selfName: 'Me', offset: 0, complete: false,
      posts: (await j.transcript(read('dm'), viewer)).posts };
    await pages.save(chunk);
    await pages.save(chunk);
    t.ok('途中の再送でページは作らない', !(await pages.info(['dm'])).length);
    const tail = { ...chunk, offset: 1, complete: true, posts: (await j.transcript(read('dm', 1), viewer)).posts };
    const saved = await pages.save(tail);
    const block = blockOf(dir, saved.pageId);
    const info = (await pages.info(['dm']))[0];
    t.ok('DMの出所と分割した全文がページに残る', info.room.kind === 'dm' && info.threadId === null &&
      block.attrs.origin.thread === call.startId && block.attrs.transcript.rows.map(r => r.text).join('') === 'あ'.repeat(TEXT_LIMIT - 1) + '🌸');
    for (const kind of ['channel', 'thread', 'dm']) {
      const room = { kind, channelId: call.channelId, ...(kind === 'thread' && { threadId: 'original' }) };
      const record = { ...call, callId: 'op-' + kind, room, threadId: kind === 'dm' ? null : room.threadId ?? call.startId };
      let opened;
      const sync = createCallPagesSync({
        conversationCalls: { contract, selfName: () => 'Me' },
        openPage(id) { opened = id; },
        async invokeOn(at, op, args) {
          if (op === 'call.ended') return { calls: [record] };
          if (op === 'call.transcript') return { callId: record.callId, selfId: chunk.selfId,
            posts: args.offset ? tail.posts : chunk.posts, nextOffset: args.offset ? null : 1 };
          const response = await registry.invoke(HUMAN, op, args, { callPages: pages, locale: 'ja' });
          assert.equal(response.ok, true, op + ' ' + response.code);
          return registry.get(op).output.parse(response.result);
        },
      }, { setTimeout: () => null, setInterval: () => null });
      await sync.sync('host');
      const page = sync.saved(record.callId, 'host');
      await page?.open();
      t.ok(kind + ' の保存・照会の操作を通して分割記録を開く', page?.room?.kind === kind &&
        page.startId === record.startId && opened === page.pageId && blockOf(dir, opened).attrs.transcript.rows.map(r => r.text).join('') === chunk.posts[0].text + tail.posts[0].text);
      sync.dispose();
    }
    const other = await pages.save({ ...chunk, hostId: 'other', complete: true });
    t.ok('別ホストの同じ通話IDは別ページ', other.pageId !== saved.pageId);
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
    await j.finish({ ...finish, callId: 'off' });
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
      Object.keys(table.ofKind('call.v2.row')).length === 4 && !JSON.stringify(table.ofKind('memory.log')).includes(row.text));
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

export default async function (t) {
  const dir = tmp();
  try { await journalTests(t, dir); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
  // ---- ホストの控え（core/call/records.mjs）
  const record = { startedAt: T0, endedAt: T0 + 27 * MIN, markers: ['m1'] };
  const raw = [
    post('p1', T0 + MIN, human(null), ' こんにちは '),
    post('m1', T0 + 2 * MIN, human(null), '画面を共有しました'),
    post('n1', T0 + 3 * MIN, { kind: 'system' }, '入りました', { notice: { kind: 'callJoined' } }),
    post('p2', T0 + 4 * MIN, bot('b_owl'), '議事を取ります'),
    post('p3', T0 + 5 * MIN, human(MEMBER), '消した文', { deletedAt: T0 + 6 * MIN }),
    post('p4', T0 + 28 * MIN, human(MEMBER), '終わり直後の文'),
    post('p5', T0 + 40 * MIN, human(MEMBER), '後の雑談'),
  ];
  const tx = transcriptPosts(raw, record);
  t.ok('写す投稿: 話した文だけ（共有の印・システムの行・消した投稿・終わりの 2 分より後は除く）',
    JSON.stringify(tx.map((p) => p.id)) === JSON.stringify(['p1', 'p2', 'p4']));
  t.ok('写す投稿: 時刻は通話の始まりからの経過・作者は人と bot・オーナーは owner',
    tx[0].at === MIN && tx[0].author.kind === 'person' && tx[0].author.id === RECORD_OWNER && tx[0].text === 'こんにちは'
    && tx[1].author.kind === 'bot' && tx[1].author.id === 'b_owl');

  const hostDir = tmp();
  const notices = [];
  const records = createCallRecords({
    file: path.join(hostDir, 'call-records.json'),
    postNotice: async (input) => { notices.push(input); return { id: `notice-${notices.length}` }; },
    workspaceOf: async (channelId) => (channelId === 'c_org' ? ORG : null),
    t: fakeT,
  });
  const ended = await records.ended({ channelId: 'c_org', threadId: 'th1', callId: 'call-1', startedAt: T0, endedAt: T0 + 27 * MIN,
    people: [OWNER, MEMBER, MEMBER], markers: ['m1'], lng: 'ja' });
  t.ok('通話が終わると、スレッドに「通話が終わりました · 27 分」の行（通話の印付き）を書き、控えを残す',
    notices.length === 1 && notices[0].text.startsWith('channel.call.ended ') && notices[0].text.includes('"minutes":27')
    && notices[0].notice.kind === 'callEnded' && notices[0].notice.call === 'call-1' && notices[0].notice.keep === true
    && ended?.noticeId === 'notice-1' && JSON.stringify(ended.people) === JSON.stringify([OWNER, MEMBER]));
  t.ok('入った人にだけ控えを返す（入っていない人には返さない）',
    (await records.listFor(MEMBER)).length === 1 && (await records.listFor('uid-outsider')).length === 0);
  await records.setPolicy(ORG, false, OWNER, T0);
  await records.ended({ channelId: 'c_org', threadId: 'th1', callId: 'call-2', startedAt: T0, endedAt: T0 + 5 * MIN, people: [OWNER], lng: 'ja' });
  t.ok('組織が止めた通話: 終わりの行に「残さない」を載せる',
    notices[1].text.startsWith('channel.call.endedNotKept') && notices[1].notice.keep === false && (await records.get('call-2')).keep === false);
  await records.ended({ channelId: 'c_solo', threadId: 'th2', callId: 'call-3', startedAt: T0, endedAt: T0 + MIN, people: [OWNER], lng: 'ja' });
  t.ok('組織の無いチャンネルは、組織の決まりに関わらず残す', notices[2].notice.keep === true);
  await records.flush();

  // ---- この PC のページ（core/call/pages.mjs）
  const pcDir = tmp();
  let on = true;
  const pages = createCallPages({ file: path.join(pcDir, 'call-pages.json'), openLocal: () => openWorkspaceStore(pcDir), enabled: () => on, t: pageT });
  const call = (callId, extra = {}) => ({ callId, channelId: 'c_org', channelName: 'design', threadId: 'th1',
    startedAt: T0, endedAt: T0 + 27 * MIN, workspaceId: ORG, keep: true, ...extra });
  const posts1 = [
    { id: 'p1', at: MIN, author: { kind: 'person', id: OWNER, name: null }, text: 'こんにちは' },
    { id: 'p2', at: 4 * MIN, author: { kind: 'bot', id: 'b_owl', name: 'Owl' }, text: '議事を取ります' },
    { id: 'p4', at: 6 * MIN, author: { kind: 'person', id: MEMBER, name: '花子' }, text: '資料を見ます' },
  ];
  const made = await pages.save({ hostId: null, call: call('call-1'), selfId: OWNER, selfName: '輝', posts: posts1 });
  const listed = allPages(pcDir);
  const parent = listed.find((p) => p.title === '通話の記録');
  const page = listed.find((p) => p.id === made.pageId);
  const d = new Date(T0);
  const want = `designの通話 ${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  t.ok('ページを作る: 「通話の記録」の下に「{チャンネル名}の通話 M/D HH:MM」', made.created === true && made.title === want
    && parent && parent.parentId === null && page?.parentId === parent.id && page.title === want);
  const block = blockOf(pcDir, made.pageId);
  const speakers = Object.values(block?.attrs.transcript.speakers ?? {});
  t.ok('ページにはノートテイカーのブロック 1 つ: 通話の印・行は投稿ごと（postId 付き）・bot は bot・自分の名前',
    block?.attrs.origin.kind === 'call' && block.attrs.origin.call === 'call-1' && block.attrs.origin.thread === 'th1'
    && block.attrs.origin.name === 'design' && block.attrs.durationMs === 27 * MIN && block.attrs.memo.length === 0
    && JSON.stringify(block.attrs.transcript.rows.map((r) => r.post)) === JSON.stringify(['p1', 'p2', 'p4'])
    && speakers.some((s) => s.kind === 'bot' && s.name === 'Owl') && speakers.some((s) => s.ref === OWNER && s.name === '輝'));
  t.ok('親のページに子として並ぶ', withStore(pcDir, (s) => s.getPage({ id: parent.id }).blocks.some((b) => b.type === 'childPage' && b.attrs.pageId === made.pageId)));

  const again = await pages.save({ hostId: null, call: call('call-1'), selfId: OWNER, selfName: '輝', posts: posts1 });
  t.ok('同じ通話をもう一度写しても、ページは増えず書かない', again.pageId === made.pageId && again.created === false && again.updated === false
    && allPages(pcDir).length === 2);

  // 投稿を直す・消す → 行が変わる（要約・メモは残す）
  withStore(pcDir, (s) => {
    const p = s.getPage({ id: made.pageId });
    const b = p.blocks.find((x) => x.type === 'notetaker');
    s.editBlocks({ id: p.id, ifRevision: p.revision, edits: [{ type: 'attributes', blockId: b.attrs.blockId, attributes: { summary: SUMMARY } }] });
  });
  const posts2 = [{ ...posts1[0], text: 'こんにちは（直した）' }, posts1[2]];
  const edited = await pages.save({ hostId: null, call: call('call-1'), selfId: OWNER, selfName: '輝', posts: posts2 });
  const rows2 = blockOf(pcDir, made.pageId).attrs.transcript.rows;
  t.ok('投稿を直すと行の文が変わり、消した投稿の行は外れる', edited.updated === true
    && JSON.stringify(rows2.map((r) => [r.post, r.text])) === JSON.stringify([['p1', 'こんにちは（直した）'], ['p4', '資料を見ます']]));
  t.ok('行を合わせ直しても要約は残す', blockOf(pcDir, made.pageId).attrs.summary?.sections[0].items[0].text === '要約');

  const stopped = await pages.save({ hostId: null, call: call('call-2', { keep: false }), selfId: OWNER, posts: posts1 });
  t.ok('組織が止めた通話はページを作らない（reason: org）', stopped.pageId === null && stopped.reason === 'org' && allPages(pcDir).length === 2);

  on = false;
  const off = await pages.save({ hostId: null, call: call('call-3', { channelId: 'c_solo', workspaceId: null }), selfId: OWNER, posts: posts1 });
  const offUpdate = await pages.save({ hostId: null, call: call('call-1'), selfId: OWNER, posts: [posts1[2]] });
  t.ok('設定 OFF の間は新しく作らない（reason: off）が、写したページは投稿に合わせ続ける', off.pageId === null && off.reason === 'off'
    && offUpdate.updated === true && blockOf(pcDir, made.pageId).attrs.transcript.rows.length === 1);
  on = true;

  withStore(pcDir, (s) => { const p = s.getPage({ id: made.pageId }); s.deletePage({ id: p.id, ifRevision: p.revision }); });
  const gone = await pages.save({ hostId: null, call: call('call-1'), selfId: OWNER, posts: posts1 });
  const goneInfo = await pages.info(['call-1', 'call-9']);
  t.ok('人が消したページは作り直さない（reason: gone）', gone.pageId === null && gone.reason === 'gone'
    && goneInfo.length === 1 && goneInfo[0].pageId === null && !allPages(pcDir).some((p) => p.title === want));

  withStore(pcDir, (s) => { const p = s.getPage({ id: parent.id }); s.deletePage({ id: p.id, ifRevision: p.revision }); });
  const remade = await pages.save({ hostId: 'host-b', call: call('call-4', { startedAt: T0 + 60 * MIN, endedAt: T0 + 70 * MIN }), selfId: OWNER, posts: posts1 });
  const parents = allPages(pcDir).filter((p) => p.title === '通話の記録');
  t.ok('消された「通話の記録」は作り直す', remade.created === true && parents.length === 1 && parents[0].id !== parent.id
    && allPages(pcDir).find((p) => p.id === remade.pageId)?.parentId === parents[0].id);
  t.ok('写した通話のホストを覚える（ブロックの頭からスレッドを開く先）', (await pages.info(['call-4']))[0]?.hostId === 'host-b');

  t.ok('設定 › 通話「終わった通話をページに残す」は既定で ON・OFF を受ける',
    normalizeVoiceSettings({}).callPages === true && normalizeVoiceSettings({ callPages: false }).callPages === false);

  // ---- 操作
  const threadPosts = raw.map((p) => (p.author.kind === 'human' && p.author.uid === null ? { ...p, author: { kind: 'human' } } : p));
  const channels = {
    get: async ({ channelId }) => ({ id: channelId, kind: 'channel', name: channelId === 'c_org' ? 'design' : 'solo', people: [{ uid: MEMBER }] }),
    read: async () => ({ posts: threadPosts, nextBefore: null }),
    workspaceOf: async (channelId) => (channelId === 'c_org' ? ORG : null),
  };
  const roster = [{ uid: OWNER, role: 'owner', name: '輝' }, { uid: MEMBER, role: 'member', name: '花子' }];
  const ctx = (actorUid = null) => ({ locale: 'ja', channels, ownerUid: () => OWNER, actorUid, sharedHost: true,
    directory: async () => roster, bots: { get: async ({ botId }) => ({ botId, name: 'Owl' }) }, call: { records }, callPages: pages });
  const read = await registry.invoke(HUMAN, 'call.transcript', { callId: 'call-1' }, ctx(MEMBER));
  t.ok('call.transcript: 入った人に、話した文を名前付きで返す', read.ok && read.result.selfId === MEMBER
    && JSON.stringify(read.result.posts.map((p) => [p.id, p.author.name])) === JSON.stringify([['p1', '輝'], ['p2', 'Owl'], ['p4', '花子']]));
  const outsider = await registry.invoke(HUMAN, 'call.transcript', { callId: 'call-1' }, ctx('uid-outsider'));
  t.ok('call.transcript: 入っていない人には CALL_NOT_MEMBER', !outsider.ok && outsider.code === 'CALL_NOT_MEMBER');
  const endedList = await registry.invoke(HUMAN, 'call.ended', { since: 0 }, ctx(MEMBER));
  t.ok('call.ended: 入った通話を、チャンネルの名前と組織の決まり付きで返す', endedList.ok
    && endedList.result.calls.some((c) => c.callId === 'call-1' && c.channelName === 'design' && c.keep === true));

  const policyMember = await registry.invoke(HUMAN, 'call.pagesPolicy', { channelId: 'c_org' }, ctx(MEMBER));
  const denied = await registry.invoke(HUMAN, 'call.setPagesPolicy', { channelId: 'c_org', keep: true }, ctx(MEMBER));
  t.ok('組織の決まり: member は読めるが変えられない（CALL_PAGES_POLICY_DENIED）', policyMember.ok && policyMember.result.org === true
    && policyMember.result.keep === false && policyMember.result.canEdit === false && !denied.ok && denied.code === 'CALL_PAGES_POLICY_DENIED');
  const allowed = await registry.invoke(HUMAN, 'call.setPagesPolicy', { channelId: 'c_org', keep: true }, ctx(null));
  const policyOwner = await registry.invoke(HUMAN, 'call.pagesPolicy', { channelId: 'c_org' }, ctx(null));
  t.ok('組織の決まり: owner は変えられる（既定の「残す」へ戻す）', allowed.ok && allowed.result.keep === true
    && policyOwner.result.canEdit === true && policyOwner.result.keep === true);
  const shared = await registry.invoke(HUMAN, 'callPages.save', { call: call('call-5'), selfId: MEMBER, posts: [] }, ctx(MEMBER));
  t.ok('callPages.save: 共有ホストのメンバーの画面からは書かない（CALL_PAGES_UNAVAILABLE）', !shared.ok && shared.code === 'CALL_PAGES_UNAVAILABLE');

  // ---- 画面の同期（web/call/pages.mjs）
  const timers = [];
  const deps = { now: () => T0 + 30 * MIN, setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout: () => {},
    setInterval: () => null, clearInterval: () => {}, target: null };
  const calls = [];
  const local = { saved: new Map() };
  const ended1 = { callId: 'c-a', channelId: 'c_org', channelName: 'design', threadId: 'th1', noticeId: 'n', startedAt: T0, endedAt: T0 + 27 * MIN,
    markers: [], keep: true, workspaceId: ORG };
  let hostCalls = [ended1];
  let transcriptText = '一言目';
  const fakeHost = (overrides = {}) => ({
    plusBrowser: false,
    ownHostId: 'own',
    async invokeOn(hostId, op, args) {
      calls.push([hostId, op]);
      if (op === 'call.ended') return { calls: hostCalls };
      if (op === 'call.transcript') return { callId: args.callId, selfId: OWNER, posts: [{ id: 'p1', at: 0, author: { kind: 'person', id: OWNER, name: null }, text: transcriptText }] };
      if (op === 'callPages.info') return { pages: args.callIds.filter((id) => local.saved.has(id)).map((id) => ({ callId: id, ...local.saved.get(id) })) };
      if (op === 'callPages.save') {
        if (overrides.unavailable) { const e = new Error('no'); e.code = 'CALL_PAGES_UNAVAILABLE'; throw e; }
        local.lastText = args.posts[0].text;
        if (!args.call.keep && !local.saved.has(args.call.callId)) return { pageId: null, reason: 'org' };
        local.saved.set(args.call.callId, { pageId: `page-${args.call.callId}`, title: 'design の通話', hostId: null });
        return { pageId: `page-${args.call.callId}`, title: 'design の通話', created: true, updated: false };
      }
      throw new Error(`unexpected ${op}`);
    },
  });
  /** 走っている同期と、その後にもう一度走る同期が終わるまで */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const sync = createCallPagesSync(fakeHost(), deps);
  let changes = 0;
  sync.subscribe(() => { changes++; });
  sync.onEvent({ type: 'channelPost', op: 'add', hostId: 'own', post: { id: 'n', threadId: 'th1', notice: { kind: 'callEnded', call: 'c-a' } } });
  await settle();
  t.ok('同期: 終わりの行が届くとページを作り、「開く」の行が出る', calls.some(([h, op]) => h === 'local' && op === 'callPages.save')
    && sync.saved('c-a')?.pageId === 'page-c-a' && changes > 0);

  calls.length = 0;
  transcriptText = '直した一言目';
  sync.onEvent({ type: 'channelPost', op: 'edit', hostId: 'local', post: { id: 'p1', threadId: 'th1' } });
  t.ok('同期: 写した通話の投稿が直されると、少し待ってから合わせ直す', timers.length > 0 && !calls.length);
  timers.at(-1)();
  await settle();
  t.ok('同期: 直した文をページへ渡す', calls.some(([, op]) => op === 'callPages.save') && local.lastText === '直した一言目');

  calls.length = 0;
  hostCalls = [{ ...ended1, callId: 'c-b', keep: false }];
  const sync2 = createCallPagesSync(fakeHost(), deps);
  await sync2.sync('local');
  await settle();
  t.ok('同期: 組織が止めた通話は書き起こしも読まず、ページも作らない', !calls.some(([, op]) => op === 'call.transcript' || op === 'callPages.save')
    && sync2.saved('c-b') === null);

  calls.length = 0;
  const plus = createCallPagesSync({ ...fakeHost(), plusBrowser: true }, deps);
  await plus.sync('local');
  t.ok('同期: Plus のブラウザー（PC の無い画面）では何もしない', plus.disabled && calls.length === 0);

  hostCalls = [{ ...ended1, callId: 'c-c' }];
  const member = createCallPagesSync(fakeHost({ unavailable: true }), deps);
  await member.sync('local');
  t.ok('同期: ページを書けない画面（CALL_PAGES_UNAVAILABLE）では止まる', member.disabled === true && member.saved('c-c') === null);

  for (const s of [sync, sync2, plus, member]) s.dispose();
  fs.rmSync(hostDir, { recursive: true, force: true });
  fs.rmSync(pcDir, { recursive: true, force: true });
}
