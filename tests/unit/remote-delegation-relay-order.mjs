// ホストの子は始まってすぐ承認を聞くことがあり、その中継は、依頼側が delegate の応答から写しの行を作るより先に届く。
// 行が無いからと捨てると、つなぎ直すまで誰も承認できないので、行ができた時に出す。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentTasks } from '../../core/agent-tasks.mjs';
import { createRemoteDelegation } from '../../core/remote-delegation.mjs';
import { agentT } from '../../core/i18n.mjs';

export const name = 'remote-delegation-relay-order';
export const title = '写しの行より先に届いたホストの子の承認の中継を、行ができた時に出す';
const id = n => `ply-task-${String(n).padStart(8, '0')}-0000-0000-0000-000000000000`;

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-remote-relay-order-'));
  const manager = await createAgentTasks({ dataDir: dir, silenceMinutes: 0, commandMinutes: 0, backgroundMinutes: 0, log: () => {},
    prepare: async () => ({ sessionId: 'local', backend: 'fake' }), execute: async () => ({ outcome: 'ok' }),
    ready: async () => true, deliver: async () => 'ok' });
  const events = [];
  const opened = [];
  let taskNo = 0;
  let beforeResponse = () => [];
  const bridge = {
    hosts: [{ hostId: 'h1', name: 'MSI', state: 'ready', allowed: true }],
    connected: true,
    onEvent: f => { events.push(f); return () => {}; }, onState: () => () => {}, onReady: () => () => {}, onHosts: () => () => {},
    refresh: async () => {}, sync: async () => true,
    // 応答を返す前に、ホストの便りを流す
    request: async () => {
      const taskId = id(++taskNo);
      for (const ev of beforeResponse(taskId)) for (const f of events) f('h1', ev);
      return { task: { taskId, status: 'running', updatedAt: 1 } };
    },
  };
  const remote = createRemoteDelegation({ bridge, tasks: () => manager, agentT, locale: () => 'ja', log: () => {},
    cards: { online: () => {}, open: card => { opened.push(card); return `card-${opened.length}`; }, close: () => {}, update: () => {} } });
  remote.start();
  const relay = (taskId, extra = {}) => ({ id: `relay-${taskId}`, taskId, requesterSessionId: 'parent', kind: 'tool', toolName: 'fake_write', input: {}, receipt: 'r', ...extra });
  const delegate = async events => {
    beforeResponse = events;
    opened.length = 0;
    const out = await remote.delegate({ owner: 'parent', args: { host: 'MSI', task: 'ask' }, lng: 'ja' });
    return { taskId: out.taskId, cards: [...opened] };
  };
  try {
    const early = await delegate(taskId => [{ t: 'relay', relay: relay(taskId) }]);
    t.ok('delegate の応答より先に届いた承認も、行ができた時にカードを 1 枚出す',
      early.cards.length === 1 && early.cards[0].taskId === early.taskId && early.cards[0].sessionId === 'parent' && early.cards[0].toolName === 'fake_write', JSON.stringify(early.cards));

    const listed = await delegate(taskId => [{ t: 'relays', relays: [relay(taskId)] }]);
    t.ok('待っている承認の一覧（relays）が先に届いた分も出す', listed.cards.length === 1 && listed.cards[0].taskId === listed.taskId, JSON.stringify(listed.cards));

    const ended = await delegate(taskId => [{ t: 'relay', relay: relay(taskId) }, { t: 'relayEnd', id: `relay-${taskId}`, by: 'host', allow: true }]);
    t.ok('行ができる前に決着した承認は出さない', ended.cards.length === 0, JSON.stringify(ended.cards));

    const gone = await delegate(taskId => [{ t: 'relay', relay: relay(taskId) }, { t: 'relays', relays: [] }]);
    t.ok('行ができる前に、待っている一覧から消えた承認は出さない', gone.cards.length === 0, JSON.stringify(gone.cards));

    const wait = state => ({ reason: 'login', state });
    const updated = await delegate(taskId => [{ t: 'relay', relay: relay(taskId, { chromeWait: wait('waiting') }) }, { t: 'relayUpdate', id: `relay-${taskId}`, chromeWait: wait('handedOff') }]);
    t.ok('行ができる前に変わった Chrome の操作待ちは、新しい状態でカードを出す', updated.cards.length === 1 && updated.cards[0].chromeWait?.state === 'handedOff', JSON.stringify(updated.cards));

    const foreign = await delegate(taskId => [{ t: 'relay', relay: relay(taskId, { requesterSessionId: 'someone-else' }) }, { t: 'relay', relay: relay(id(999)) }]);
    t.ok('別の会話宛て・任せていないタスクの承認は、取っておいても出さない', foreign.cards.length === 0, JSON.stringify(foreign.cards));
  } finally { await manager.close(); await fs.rm(dir, { recursive: true, force: true }); }
}
