import assert from 'node:assert/strict';
import { createConversationSchedules } from '../../web/ui/data/conversation-writes.mjs';
import { createConversationSupportOperations } from '../../web/ui/data/conversation-support.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { createHostActivity } from '../../web/host-activity.mjs';
import { hostAt } from '../../web/channels/host-at.mjs';
import { createPageRequestHandler, createSideToolOperations } from '../../web/ui/data/side-tools.mjs';
import * as routines from '../../web/channels/routine-store.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'host-parity-flow';
export const title = '予約・外部起動・子の経過と取り込み依頼は、元の会話のホストを保つ';

export default async function (t) {
  setOwnHostSource(() => 'a'.repeat(26));
  try { await verify(t); } finally { setOwnHostSource(null); }
}

async function verify(t) {
  const own = 'a'.repeat(26), other = 'b'.repeat(26);
  const activity = createHostActivity();
  const entry = { id: 'schedule', kind: 'send', sessionId: 'same', at: 100 };
  let target = own;
  const calls = [];
  const request = async (op, args) => {
    calls.push([op, args]);
    return { enabled: args.hostId === own, resident: { available: true } };
  };
  const support = createConversationSupportOperations(request, { currentHostId: () => target });
  const schedules = createConversationSchedules({ invoke: support.invoke, hostFor: () => target,
    remoteEntries: id => activity.forHost(id).sendEntries });
  schedules.receive([{ ...entry, prompt: own }]);
  activity.setSchedules(other, [{ ...entry, prompt: 'first' }]);
  activity.setSchedules(other, [{ ...entry, prompt: other }]);
  const actions = createChannelActions(request, { zoneFor: id => id === own ? 'UTC' : 'Asia/Tokyo' });
  const tree = createSideToolOperations({ request }).worktrees;
  for (const hostId of [own, other]) {
    target = hostId;
    const [item] = schedules.forSession('same');
    assert.equal(item.prompt, hostId);
    t.ok('予約に宛先を保持する ' + hostId, item.hostId === hostId);
    schedules.arm('same', hostId);
    for (const action of [schedules.sendNow, schedules.cancel]) {
      await action(item.id, item.hostId);
      t.ok(calls.at(-1)[1].op + ' ' + hostId, calls.at(-1)[1].hostId === hostId);
    }
    const host = hostAt({ scheduleEnvironment: actions.scheduleEnvironment, viewHostId: () => own }, () => hostId);
    const env = await host.scheduleEnvironment('UTC');
    t.ok('予約先の時差と常駐 ' + hostId, env.persistent === (hostId === own) && env.hostZone === (hostId === own ? 'UTC' : 'Asia/Tokyo') && calls.at(-1)[1].hostId === hostId);
    await support.hostTaskView({ taskId: 'task', hostId: 'third' }, { offset: 1 }, hostId);
    t.ok('依頼元から経過を読む ' + hostId, calls.at(-1)[1].hostId === hostId);
    assert.equal(calls.at(-1)[1].args.hostId, 'third');
    await tree.ask(hostId, 'parent', 'message', 'merge');
    t.ok('取り込み ' + hostId, calls.at(-1)[0] === 'sendMessage' && calls.at(-1)[1].hostId === hostId);
    await tree.unask(hostId, 'parent', 'message');
    t.ok('取り消し ' + hostId, calls.at(-1)[0] === 'messageAction' && calls.at(-1)[1].hostId === hostId);
    const context = { sessionId: 'source' };
    const handle = createPageRequestHandler({
      hostOfSession: () => target,
      operations: { git: async (_, args) => {
        assert.equal(args.hostId, hostId);
        target = hostId === own ? other : own;
        return { worktrees: { rows: [{ leftover: { id: 'tree', mergeSessionId: 'unlisted' } }] } };
      } },
      worktrees: {
        ask: (row, at) => ({ sessionId: row.mergeSessionId, hostId: at, messageId: 'receipt' }),
        unask: receipt => receipt.hostId === hostId && receipt.sessionId === 'unlisted',
      },
    });
    const receipt = await handle({ type: 'worktree', action: 'ask', row: { id: 'tree' } }, context);
    t.ok('読み込み中にホストを切り替えても取得元に取り消しを送る', await handle({ type: 'worktree', action: 'unask', ask: receipt }, context));
    t.ok('起動先 ' + hostId, routines.routineHookUrl(hostId, 'hook', 'https://example.org') === (hostId === own ? 'https://example.org/hooks/hook' : null));
  }
  target = own;
  assert.equal(schedules.armed('same'), own);
  activity.drop(other);
  target = other;
  assert.deepEqual(schedules.forSession('same'), []);
}
