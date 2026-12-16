import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withChannel } from '../lib/channels-page.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { buildSamples } from './stopped-read-samples.mjs';
import { createStoppedReader } from '../../core/stopped-read/reader.mjs';
import { parseCliArgs } from '../../core/stopped-read/cli.mjs';
import { readAgentHistory, historyMessages } from '../../core/backends/pleiad-agent.mjs';
import { acquire, conversationTable, sessionTable } from '../../core/db.mjs';
import { conversationScope } from '../../core/conversations.mjs';
import { DATA_SCHEMA } from '../../core/data-schema.mjs';
import { registry } from '../../core/ops/index.mjs';
import { createFixedScopeNarrow } from '../../core/ops/workspace-scope.mjs';
import { sanitizeBotRow, sanitizeChannelRow } from '../../core/stopped-read/sanitize.mjs';

export const name = 'stopped-read';
export const title = '停止中の読み取りと実行中のホストの可視範囲・保存内容が一致する';

async function snapshot(root) {
  const files = {};
  for (const rel of await fs.readdir(root, { recursive: true })) {
    const file = path.join(root, rel);
    const stat = await fs.stat(file, { bigint: true });
    if (stat.isFile()) files[rel] = [stat.mtimeNs, createHash('sha256').update(await fs.readFile(file)).digest('hex')];
  }
  return files;
}

const json = (file, value) => fs.writeFile(file, JSON.stringify(value));
const ids = rows => rows.map(r => r.id).sort();

export default async function (t) {
  assert.throws(() => parseCliArgs([], {}), /dataDir is required/);
  assert.equal(parseCliArgs([], { PLEIAD_DATA: 'host' }).dataDir, 'host');
  assert.equal(parseCliArgs([], { PLEIAD_DATA: 'host', STOPPED_READ_DATA_DIR: 'reader' }).dataDir, 'reader');
  assert.equal(parseCliArgs(['--data-dir', 'explicit'], { STOPPED_READ_DATA_DIR: 'reader' }).dataDir, 'explicit');
  t.ok('データ置き場は引数・読み取り専用の環境変数・ホストの環境変数の順で、未指定なら起動しない', true);
  await buildSamples(async ({ tmp, dataDir, answers, channelIds, aliases, owner, rosters, channels, ctxOf, belongings }) => {
    const agentDir = path.join(tmp, 'agent');
    const scratchDir = path.join(tmp, 'scratch');
    const schema = path.join(dataDir, 'data-schema.json');
    const options = { agentDir, dataDir, scratchDir };
    await fs.mkdir(scratchDir);
    await fs.mkdir(path.join(dataDir, 'conversations'));
    await json(schema, { schema: DATA_SCHEMA });
    const { db, release } = acquire(dataDir);
    const backend = 'pleiad-agent';
    const entries = {};
    const dir = id => path.join(agentDir, '.pleiad-agent', 'sessions', id);
    const saved = { role: 'assistant', uuid: 'kept', at: 12, ts: 12, text: 'stored' };
    for (const [id, workspaceId, nativeId] of [
      ['chat', 'org_a', 'native'], ['personal', null], ['stored', 'org_b'], ['missing', 'org_a', 'absent'],
      ['locked', 'org_a', 'encrypted'], ['large', 'org_a', 'big'], ['empty', 'org_a'], ['other', 'org_a', 'other'],
      ['bot', 'org_a'], ['broken', 'org_a', 'broken'],
    ]) {
      entries[id] = { backend, info: { workspaceId }, nativeId };
      sessionTable(db).writeAll(id, { title: id, backend: id === 'other' ? 'fake' : backend, bot: id === 'bot', unsent: id === 'empty' });
      if (!nativeId) await json(path.join(dataDir, 'conversations', id + '.json'), { messages: id === 'empty' ? [] : [{ ...saved, extra: 'hidden' }] });
      else await fs.mkdir(dir(nativeId), { recursive: true });
    }
    conversationTable(db).save(Object.entries(entries).map(([id, record]) => [id, JSON.stringify(record)]));
    release();
    await json(path.join(dir('native'), 'meta.json'), { id: 'native' });
    await json(path.join(dir('native'), 'snapshot.json'), { messages: ['user', 'assistant'].map((role, i) =>
      ({ role, id: 'm' + i, createdAt: i, content: [{ kind: 'text', text: role }] })) });
    await fs.writeFile(path.join(dir('encrypted'), 'snapshot.json'), 'PLEIADEA');
    await fs.writeFile(path.join(dir('broken'), 'snapshot.json'), '{');
    const big = await fs.open(path.join(dir('big'), 'snapshot.json'), 'w');
    await big.truncate(64 * 1024 * 1024 + 1);
    await big.close();
    const general = channelIds.find(id => aliases.get(id) === 'c_general');
    const root = await channels.post({ channelId: general, text: 'first', presents: [{ html: 'hidden' }] }, { kind: 'human' });
    const reply = uid => channels.post({ channelId: general, threadId: root.id, text: 'reply' }, { kind: 'human', uid });
    await reply('bob');
    await reply('alice');
    const last = await reply('bob');
    await json(path.join(dataDir, 'statuses.json'), { version: 2, workspaces: { org_a: { sample: { createdAt: 1 } } } });
    const nativeMessages = historyMessages((await readAgentHistory('native', agentDir)).messages);
    const before = await snapshot(tmp);
    assert.ok(before[path.join('data', 'pleiad.db-wal')]);
    const reader = createStoppedReader(options);
    const ownerA = { uid: owner, hostOwnerUid: owner, owner: true, workspaceId: 'org_a' };
    try {
      const bad = createStoppedReader({ ...options, scratchDir: dataDir });
      await assert.rejects(bad.handle({ ...ownerA, kind: 'lists' }), /scratchDir/);
      await bad.close();
      assert.deepEqual(reader.allowedOps(), new Set(registry.ops.filter(op => op.whenStopped === 'read').map(op => op.id)));
      for (const op of ['channels.post', 'bots.get', 'unknown']) assert.equal((await reader.handle({ op })).code, 'OP_NOT_ALLOWED');
      assert.equal((await reader.handle({ command: 'deleteSession' })).code, 'COMMAND_NOT_ALLOWED');
      const { access } = conversationScope(entries);
      const guest = { ...ownerA, uid: 'guest', owner: false };
      for (const workspaceId of [null, 'personal']) {
        const who = { ...guest, workspaceId };
        assert.deepEqual((await reader.handle({ ...who, kind: 'lists' })).sessions, []);
        assert.equal((await reader.handle({ ...who, kind: 'chat', sessionId: 'personal' })).reason, 'not_found');
        assert.deepEqual(ids((await reader.handle({ ...ownerA, workspaceId, kind: 'lists' })).sessions), ['personal']);
        assert.deepEqual((await reader.handle({ ...ownerA, workspaceId, kind: 'chat', sessionId: 'personal' })).messages, [saved]);
      }
      t.ok('個人の指定がどちらの形式でも、所有者だけが個人の会話を読める', true);
      for (const { uid, workspaceId, owner: isOwner, bots, channels: listed, people } of answers) {
        const who = { uid, workspaceId, owner: isOwner, hostOwnerUid: owner };
        const ask = q => reader.handle({ ...who, ...q });
        const live = { ...ctxOf({ uid: isOwner ? null : uid, workspaceId }),
          narrow: createFixedScopeNarrow({ workspaceId, access, belongings, nonOwner: !isOwner, actorUid: uid, locale: 'ja' }) };
        const lists = await ask({ kind: 'lists' });
        assert.deepEqual(lists.bots, bots.map(sanitizeBotRow));
        assert.deepEqual(ids(lists.channels), ids(listed));
        assert.deepEqual((await ask({ kind: 'lists', offset: 1 })).channels, lists.channels.slice(1));
        assert.deepEqual((await ask({ op: 'bots.list' })).result.bots, lists.bots);
        // lists の part・after・channelId・channelSummary（Plus の停止中読み取りと同じ答え）。part なしの全部入りと突き合わせる
        const part = (kind, query = {}) => ask({ kind: 'lists', part: kind, ...query });
        const shown = new Set(ids(lists.channels));
        const dm = new Map(lists.channels.filter(c => c.kind === 'dm' && c.botId).map(c => [c.botId, c.id]));
        const crawled = [];
        for (let cursor = null, more = true; more;) {
          const page = await part('channels', { limit: 1, ...(cursor ? { after: cursor } : {}) });
          assert.deepEqual([page.part, page.sessions, page.moreSessions], ['channels', [], 0]);
          assert.ok(page.channels.length <= 1);
          crawled.push(...page.channels);
          cursor = page.channels.at(-1)?.id;
          more = page.moreChannels > 0;
          assert.equal(more, Boolean(cursor) && crawled.length < lists.channels.length);
        }
        assert.deepEqual(crawled, lists.channels);
        assert.deepEqual((await part('channels', { after: 'missing' })).channels, []);
        assert.deepEqual((await part('channels', { offset: 1, limit: 200 })).channels, lists.channels.slice(1));
        const home = lists.channels.filter(c => c.home);
        const summary = await part('channelSummary');
        assert.deepEqual([summary.part, summary.channels, summary.moreChannels], ['channelSummary', home, lists.channels.length - home.length]);
        const sessionsOnly = await part('sessions');
        assert.deepEqual([sessionsOnly.sessions, sessionsOnly.bots, sessionsOnly.channels], [lists.sessions, [], []]);
        const botsOnly = await part('bots');
        assert.deepEqual([botsOnly.sessions, botsOnly.channels, botsOnly.moreChannels], [[], [], 0]);
        assert.deepEqual(botsOnly.bots, lists.bots.map(bot => dm.has(bot.id) ? { ...bot, dmChannelId: dm.get(bot.id) } : bot));
        for (const channelId of channelIds) {
          const one = await part('channels', { channelId, limit: 1 });
          assert.deepEqual(one.channels, shown.has(channelId) ? [lists.channels.find(c => c.id === channelId)] : []);
          const check = await part('channelSummary', { channelId });
          assert.deepEqual([check.included, check.channels], [shown.has(channelId), []]);
          assert.deepEqual((await part('channels', { after: channelId, limit: 200 })).channels,
            shown.has(channelId) ? lists.channels.slice(lists.channels.findIndex(c => c.id === channelId) + 1) : []);
        }
        for (const bad of [{ part: 'other' }, { part: 'channels', channelId: '../x' }, { part: 'channelSummary', after: 7 }]) {
          assert.equal((await ask({ kind: 'lists', ...bad })).code, 'INVALID_REQUEST');
        }
        // 新しい読み方（part つき）と古い Plus（part を無視して全部入りを返す）で、画面が受け取る答えが同じ
        const dropped = new Set(['part', 'channelId', 'after']);
        const modern = createStoppedCloudAccess({ read: (_, kind, params) => ask({ kind, ...params }) });
        const legacy = createStoppedCloudAccess({ read: (_, kind, params) => ask({ kind, ...Object.fromEntries(Object.entries(params).filter(([key]) => !dropped.has(key))) }) });
        const same = async (op, args) => assert.deepEqual(await modern.request('host', op, args), await legacy.request('host', op, args), op);
        await same('bots.list', {});
        await same('channels.list', { summaryOnly: true });
        await same('channels.list', { limit: 200 });
        for (const channelId of channelIds) {
          await same('channels.get', { channelId });
          await same('channels.list', { channelId, summaryOnly: true });
        }
        for (let cursor, more = true; more;) {
          const args = { limit: 1, ...(cursor ? { after: cursor } : {}) };
          await same('channels.list', args);
          cursor = (await modern.request('host', 'channels.list', args)).next;
          more = Boolean(cursor);
        }
        assert.deepEqual(ids((await ask({ op: 'channels.list' })).result.channels), ids(listed));
        if (listed.length > 1) {
          const first = (await ask({ op: 'channels.list', args: { limit: 1 } })).result;
          assert.equal(first.next, first.channels[0].id);
          const next = (await ask({ op: 'channels.list', args: { limit: 1, after: first.next } })).result;
          assert.notEqual(next.channels[0].id, first.next);
          const check = await ask({ op: 'channels.list', args: { channelId: first.next, summaryOnly: true } });
          assert.deepEqual(check.result, { channels: [], included: true });
        }
        assert.ok(!JSON.stringify(lists).match(/"(persona|folders|iconImage|memo|createdBy)":/));
        for (const channelId of channelIds) {
          const args = { channelId };
          const get = await ask({ op: 'channels.get', args });
          const read = await ask({ op: 'channels.read', args });
          const channel = await ask({ kind: 'channel', channelId });
          const members = await ask({ kind: 'people', channelId });
          const visible = listed.find(c => c.id === channelId);
          if (!visible) {
            assert.equal(get.ok, false);
            assert.equal(read.ok, false);
            assert.equal(channel.reason, 'not_found');
            assert.equal(members.reason, 'not_found');
            continue;
          }
          const invoke = op => registry.invoke(live.principal, op, args, live);
          const expectedChannel = sanitizeChannelRow((await invoke('channels.get')).result);
          assert.deepEqual(get.result, expectedChannel);
          assert.deepEqual(lists.channels.find(c => c.id === channelId), expectedChannel);
          const { posts, summaries } = (await invoke('channels.read')).result;
          assert.deepEqual(channel.summaries, summaries);
          assert.deepEqual(read.result.summaries, summaries);
          assert.deepEqual(channel.posts, posts.map(({ presents, ...post }) =>
            presents?.length ? { ...post, presentsOmitted: true } : post));
          assert.deepEqual(read.result.posts, channel.posts);
          if (channelId === general) {
            assert.equal(summaries[root.id].count, 3);
            assert.equal(summaries[root.id].lastAt, last.at);
            assert.deepEqual(summaries[root.id].authors, [last.author]);
            const access = createStoppedCloudAccess({ read: (_, kind, params) => ask({ kind, ...params }) });
            const stoppedRead = params => access.request('host', 'channels.read', params);
            const stopped = await stoppedRead(args);
            assert.deepEqual(stopped.summaries, summaries);
            const liveRead = async params => (await registry.invoke(live.principal, 'channels.read', params, live)).result;
            for (const [page, readPage] of [[{ posts, summaries }, liveRead], [stopped, stoppedRead]]) {
              await withChannel(async ({ host, pane }) => {
                const fallback = host.invoke;
                host.invoke = (op, params) => op === 'channels.read' ? readPage(params) : fallback(op, params);
                let opening;
                host.openThread = (...params) => { opening = pane.openThread(...params); };
                const button = document.querySelector(`#chFeed [data-post-id="${root.id}"] .thread-summary`);
                assert.match(button.textContent, /3/);
                button.click();
                await opening;
                assert.equal(document.querySelector('#chThread .th-root [data-post-id]')?.dataset.postId, root.id);
                assert.equal(document.querySelectorAll('#chThread .th-replies [data-post-id]').length, 3);
                assert.match(document.querySelector('#chThread .th-rdiv').textContent, /3/);
              }, page);
            }
            const thread = { channelId, threadId: root.id, limit: 2 };
            const first = await stoppedRead(thread);
            assert.deepEqual([first.posts[0].id, first.posts.length, first.total, first.nextBefore], [root.id, 3, 3, 1]);
            const older = await stoppedRead({ ...thread, before: first.nextBefore });
            assert.equal(older.posts.length, 1);
            assert.equal(older.posts[0].threadId, root.id);
            assert.equal(older.nextBefore, null);
            assert.equal(channel.posts[0].presentsOmitted, true);
            assert.ok(!('presents' in channel.posts[0]));
          }
          const expected = people[channelId];
          assert.deepEqual(members.people, expected.people.map(({ uid, addedBy, addedAt }) => ({ uid, addedBy, addedAt })));
          assert.equal(members.enabled, expected.enabled);
          const full = await ask({ op: 'channels.people', args, roster: rosters[workspaceId] });
          assert.deepEqual(full.result, { ...expected, canRemove: false });
        }
        const visible = access(workspaceId);
        assert.deepEqual(ids(lists.sessions), Object.keys(entries).filter(id => visible(id) && !['bot', 'empty'].includes(id)).sort());
        assert.deepEqual((await ask({ command: 'listSessions' })).result.sessions, lists.sessions);
        for (const sessionId of Object.keys(entries)) {
          const chat = await ask({ kind: 'chat', sessionId, limit: 1 });
          const load = await ask({ command: 'loadSession', args: { sessionId, limit: 1 } });
          const reason = !visible(sessionId) || sessionId === 'bot' ? 'not_found' :
            ({ missing: 'no_snapshot', locked: 'encrypted', large: 'too_large', broken: 'no_snapshot', other: 'unsupported_backend' })[sessionId];
          assert.equal(chat.reason, reason, sessionId);
          assert.equal(load.reason, reason);
          if (reason) continue;
          assert.deepEqual(chat, { state: 'ready', ...load.result });
          if (sessionId === 'chat') {
            assert.deepEqual(chat.messages, nativeMessages.slice(-1));
            assert.equal(chat.messages[0].text, 'assistant');
            assert.equal(chat.nextBefore, 1);
            assert.equal((await ask({ kind: 'chat', sessionId, before: 1 })).messages[0].text, 'user');
          } else assert.deepEqual(chat.messages, sessionId === 'empty' ? [] : [saved]);
        }
        const statuses = await ask({ op: 'statuses.list' });
        assert.equal(statuses.ok, true);
        assert.equal(JSON.stringify(statuses.result).includes('sample'), workspaceId === 'org_a');
        assert.equal((await ask({ op: 'statuses.renames' })).ok, true);
      }
      t.ok('全閲覧者・全チャンネル・全 bot・全会話を照合', true);
    } finally { await reader.close(); }
    const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../../core/stopped-read/cli.mjs', import.meta.url)),
      '--data-dir', dataDir, '--scratch-dir', scratchDir, '--agent-dir', agentDir],
    { encoding: 'utf8', input: ['{', JSON.stringify({ ...ownerA, kind: 'lists' }), JSON.stringify({ ...ownerA, kind: 'chat', sessionId: 'chat' })].join('\n') });
    assert.equal(cli.status, 0, cli.stderr);
    const replies = cli.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(replies[0].code, 'INVALID_JSON');
    assert.equal(replies[1].sessions.length, 6);
    assert.equal(replies[2].total, 2);
    assert.deepEqual(await snapshot(tmp), before);
    t.ok('読み取り前後で全ファイルの内容・更新時刻が同じで、一時コピーも残らない', true);
    for (const version of [1, 5, 6, 7, 8, DATA_SCHEMA + 1]) {
      await json(schema, { schema: version });
      const r = createStoppedReader(options);
      try {
        const answer = await r.handle({ ...ownerA, kind: 'lists' });
        if (version < 6 || version > DATA_SCHEMA) {
          assert.equal(answer.state, 'unavailable');
          assert.equal(answer.reason, version < 6 ? 'schema_too_old' : 'schema_too_new');
        } else assert.equal(answer.sessions.length, 6);
      } finally { await r.close(); }
      assert.equal(JSON.parse(await fs.readFile(schema)).schema, version);
    }
    t.ok('形式 6・7・8 はそのまま読み、範囲外は拒否', true);
  });
}
