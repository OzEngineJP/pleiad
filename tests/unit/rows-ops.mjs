// つながっているホストに直接聞く一覧の行（core/ops/rows.mjs・core/rows/views.mjs）。LLM もネットワークも使わない。
// 誰に見えるかは、本物のチャンネルの表と本物の絞り込み（createFixedScopeNarrow）で、channels.threads の答えと比べる。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createChannelService } from '../../core/channels/service.mjs';
import { createFixedScopeNarrow } from '../../core/ops/workspace-scope.mjs';
import { registry } from '../../core/ops/index.mjs';
import { createHostPlace } from '../../core/rows/place.mjs';
import { createRowViews } from '../../core/rows/views.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';

export const name = 'rows-ops';
export const title = 'つながっているホストに聞く一覧の行: チームの行は見える人にだけ出る・外れたら消える・合図は頼んだ接続にだけ届く';

const OWNER = 'u_owner', MEMBER = 'u_member', OTHER = 'u_other';
const ROSTER = [OWNER, MEMBER, OTHER].map(uid => ({ uid, role: 'member', name: uid }));
const HUMAN = { by: 'human', via: 'ui', local: true };

async function checkTeam(t, dir) {
  let clock = 1000;
  const chatReads = [];
  const views = createRowViews({ hostId: () => 'host-a', open: ({ workspaceId, uid, visible }) => createHostPlace({
    workspaceId, uid, hostId: () => 'host-a', mask: title => title, onError: error => { throw error; },
    sessions: async () => (workspaceId === 'w1' ? [{ id: 'team-chat', backend: 'fake', title: 'チームの会話', cwd: '/srv/app', lastModified: 5 }] : []),
    activity: () => ({ runningIds: new Set(), waitingIds: new Set(), bgWaiting: new Map() }),
    threads: ids => service.threadRows(ids, { visible, uid }),
    readChat: async () => { chatReads.push(uid); },
    readThread: (channelId, threadId, at) => service.markRead({ channelId, threadId, at, ...(uid ? { uid } : {}) }),
  }) });
  const service = createChannelService({ dir: path.join(dir, 'channels'), now: () => (clock += 10), ownerUid: () => OWNER, onEvent: () => {} });
  await service.start();
  const screens = new Map([OWNER, MEMBER, OTHER].map(uid => [uid, { nudges: 0 }]));
  const ask = async (uid, op, args = {}, workspaceId = 'w1') => {
    const screen = screens.get(uid);
    const reply = await registry.invoke(HUMAN, op, args, {
      locale: 'ja', channels: service, botOfSession: async () => null, audit: () => {}, ownerUid: () => OWNER, directory: async () => ROSTER, sharedHost: true,
      actorWorkspaceId: workspaceId, actorUid: uid === OWNER ? null : uid, rows: views.for(screen, () => { screen.nudges++; }),
      narrow: createFixedScopeNarrow({ workspaceId, actorUid: uid, nonOwner: uid !== OWNER, access: async () => () => true, canManageBots: async () => true,
        belongings: { channel: id => service.get({ channelId: id }) } }),
    });
    if (!reply.ok) throw new Error(`${op}: ${reply.error}`);
    return reply.result;
  };
  const post = async (uid, channelId, ws) => {
    const root = await ask(uid, 'channels.post', { channelId, text: `題 ${channelId}` }, ws);
    await ask(uid, 'channels.post', { channelId, threadId: root.id, text: '返信' }, ws);
    return root.id;
  };
  try {
    const shared = await ask(OWNER, 'channels.create', { name: 'shared' });
    await ask(OWNER, 'channels.update', { channelId: shared.id, people: [MEMBER] });
    const closed = await ask(OWNER, 'channels.create', { name: 'closed' });
    const direct = await ask(MEMBER, 'channels.direct', { uid: OTHER });
    const own = await ask(OWNER, 'channels.create', { name: 'own' }, null);
    const thread = { shared: await post(OWNER, shared.id), closed: await post(OWNER, closed.id), direct: await post(MEMBER, direct.id), own: await post(OWNER, own.id, null) };
    const names = new Map([...Object.entries(thread).map(([k, id]) => [id, k]), ['team-chat', 'chat']]);
    const seen = async (uid, ws) => (await ask(uid, 'rows.list', {}, ws)).rows.map(r => names.get(r.id)).sort().join();
    const indexed = async (uid, ws) => (await ask(uid, 'channels.threads', {}, ws)).threads.map(r => names.get(r.threadId));

    t.ok('入っていないチャンネルと、ほかの 2 人の DM のスレッドは出ない',
      await seen(OWNER) === 'chat,closed,shared' && await seen(MEMBER) === 'chat,direct,shared' && await seen(OTHER) === 'chat,direct',
      [await seen(OWNER), await seen(MEMBER), await seen(OTHER)].join(' / '));
    let same = true;
    for (const [uid, ws] of [[OWNER, 'w1'], [MEMBER, 'w1'], [OTHER, 'w1'], [OWNER, null]]) {
      same &&= (await seen(uid, ws)) === [...await indexed(uid, ws), ...(ws ? ['chat'] : [])].sort().join();
    }
    t.ok('見えるスレッドは、channels.threads と同じ', same);
    t.ok('ほかのワークスペースの行は混ざらない', await seen(OWNER, null) === 'own' && await seen(OWNER, 'w2') === '');

    let mine = await ask(MEMBER, 'rows.list');
    t.ok('どのワークスペースの行かと、つながっているホストが付く', mine.rows.every(r => r.workspaceId === 'w1' && r.hostId === 'host-a') && mine.hosts[0].hostId === 'host-a' && mine.hosts[0].online);
    const readAt = async uid => (await ask(uid, 'rows.list')).rows.find(r => r.id === thread.shared).readAt;
    const [ownerRead, memberRead, now] = [await readAt(OWNER), await readAt(MEMBER), Date.now() + 1000];
    await ask(MEMBER, 'rows.read', { reads: [thread.shared, thread.closed, 'team-chat'].map(id => ({ hostId: 'host-a', id, readAt: now })) });
    t.ok('既読は人ごとで、見えないスレッドとチャットの分は捨てる', memberRead < now && await readAt(MEMBER) === now && await readAt(OWNER) === ownerRead
      && (await ask(OWNER, 'rows.list')).rows.find(r => r.id === thread.closed).readAt < now && !chatReads.length);
    await ask(OWNER, 'rows.read', { reads: [{ hostId: 'host-a', id: 'team-chat', readAt: now }] });
    t.ok('ホストに 1 つのチャットの既読は、持ち主だけが動かせる', chatReads.length === 1 && chatReads[0] === null);

    mine = await ask(MEMBER, 'rows.list');
    await ask(MEMBER, 'rows.watch', { on: true });
    await ask(OWNER, 'channels.update', { channelId: shared.id, people: [OWNER] });
    views.touchThreads();
    await sleep(600);
    const change = await ask(MEMBER, 'rows.changes', { epoch: mine.epoch, since: mine.seq });
    t.ok('チャンネルから外れた人には、消えた行として届く', change.removed.some(r => r.id === thread.shared) && await seen(MEMBER) === 'chat,direct', JSON.stringify(change));
    t.ok('合図は、頼んだ接続にだけ届く', screens.get(MEMBER).nudges === 1 && screens.get(OWNER).nudges === 0);
    await ask(MEMBER, 'rows.watch', { on: false });
    views.touch();
    views.release(screens.get(MEMBER));
    await sleep(600);
    t.ok('やめた後は届かない', screens.get(MEMBER).nudges === 1);
    t.ok('置き場を捨てた後の続きは、読み直しになる', (await ask(MEMBER, 'rows.changes', { epoch: change.epoch, since: change.seq })).reset === true);
  } finally {
    await service.close?.();
  }
}

async function checkServer(t, dir) {
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir: path.join(dir, 'data'), timeoutMs: 30_000 });
  let screen, other;
  try {
    screen = await open({ port: server.port, token: server.token });
    other = await open({ port: server.port, token: server.token });
    const { sessionId } = await screen.runTurn({ prompt: 'echo:会話', sessionId: null, cwd: ROOT, backend: 'fake', mode: 'default' }, { ms: 20_000 });
    const rows = (op, args, extra = { workspaceId: null }) => screen.cmd('invoke', { op, args, ...extra });
    const list = await rows('rows.list', { limit: 1 });
    t.ok('本物のサーバーが、会話の行を返す', list.rows[0]?.id === sessionId && list.rows[0].agent === 'fake' && list.hosts[0].hostId === list.rows[0].hostId, JSON.stringify(list));
    t.ok('ほかのワークスペースとして聞くと、個人の行は出ない', !(await rows('rows.list', {}, { workspaceId: 'org-1' })).rows.length);

    await rows('rows.list', {});
    await rows('rows.watch', { on: true });
    const mark = screen.mark(), otherMark = other.mark();
    const at = Date.now();
    await other.cmd('invoke', { op: 'sessions.setTitle', args: { sessionId, title: '付け直した題' } });
    await screen.waitFor(e => e.type === 'rowsChanged', { from: mark, ms: 5000 });
    const change = await rows('rows.changes', { epoch: list.epoch, since: list.seq });
    t.ok('題を変えると、2 秒以内に合図が来て、変わった行が読める', change.rows.some(r => r.title === '付け直した題') && Date.now() - at < 2000, `${Date.now() - at}ms`);
    t.ok('頼んでいない接続には、合図を送らない', !other.since(otherMark).some(e => e.type === 'rowsChanged'));
  } finally {
    screen?.close();
    other?.close();
    await server.stop();
  }
}

export default async function (t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-rows-ops-')));
  try {
    await checkTeam(t, dir);
    await checkServer(t, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
