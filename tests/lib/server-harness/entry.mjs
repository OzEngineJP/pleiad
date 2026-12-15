import { registry } from '../../../core/ops/index.mjs';
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { ports, start } from './ports.mjs';
import { setSessionData } from '../../../core/store.mjs';
import { remoteOwnerId } from '../../../core/remote/agent-protocol.mjs';

const ready = start();
let release, entered, drainingLock, deleteFinished;
let card, answer, relay, updated, childAnswer;
async function run({ action, sessionId, extra }) {
  const { askPermission, remoteAgentPort, steerNotice, claudeAccounts, claudeAccountConnectors, restoreTurn } = await ready;
  switch (action) {
    case 'remoteChild': {
      const author = { kind: 'human' };
      const { id: channelId } = await ports.channels.create({ name: 'remote' }, author);
      const { id: threadId } = await ports.channels.post({ channelId, text: 'fixture' }, author);
      await ports.channels.threads.update(channelId, threadId, { sessions: { owl: sessionId } });
      const taskId = 'ply-task-' + crypto.randomUUID();
      await ports.tasks().adopt({ taskId, parentSessionId: sessionId, title: 'remote', status: 'running',
        host: { hostId: 'pc-b', name: 'PC B' } }, 'ja');
      return { channelId, threadId, taskId };
    }
    case 'stopped': return ports.stopped;
    case 'holdDelete': {
      deleteFinished = false;
      entered = Promise.withResolvers();
      release = Promise.withResolvers();
      const invoke = registry.invoke;
      registry.invoke = async (...args) => {
        if (args[1] === 'sessions.delete') {
          registry.invoke = invoke;
          entered.resolve();
          await release.promise;
          const result = await invoke(...args);
          deleteFinished = true;
          return result;
        }
        return invoke(...args);
      };
      return true;
    }
    case 'duringDelete': await entered.promise; return ports.lock();
    case 'release': release.resolve(); return true;
    case 'lock': return ports.lock();
    case 'lockInfo': return ports.lockInfo();
    // 削除は WebSocket、更新準備は親プロセスから届くので、送信順だけでは削除が先とは限らない。
    case 'drainLock': {
      await entered.promise;
      // 親が返事を読む順序ではなく、ロックの応答時点で削除が終わっていたかを記録する。
      drainingLock = ports.lockInfo().then(result => ({ ...result, deleteFinished }));
      return true;
    }
    case 'finishDrain':
      release.resolve();
      return drainingLock;
    // ホストの子の承認の写し（別の PC の子の承認を、この PC の依頼元の会話に出すカード）
    case 'remoteCard': return ports.cards.open({ kind: 'tool', toolName: 'Bash', input: {}, sessionId, hostId: 'other', hostName: 'Other',
      relayId: 'fixture', taskId: 'ply-task-fixture' });
    // この PC の子の承認（祖先の会話へ複製が出る）。sessionId の会話を extra（親の会話）の委譲の子として置いて、承認を出す
    case 'localChildCard':
      await setSessionData(sessionId, 'delegation', { parentSessionId: extra, taskId: 'ply-task-' + crypto.randomUUID() });
      askPermission({ sessionId, locale: 'ja', toolName: 'Bash', input: {}, toolUseID: 'fixture-tool' }).catch(() => {});
      return true;
    case 'localChildWithdrawableCard':
      await setSessionData(sessionId, 'delegation', { parentSessionId: extra, taskId: 'ply-task-' + crypto.randomUUID() });
      childAnswer = askPermission({ sessionId, locale: 'ja', toolName: 'pleiad_shell', input: {}, toolUseID: 'fixture-withdrawable', withdrawable: true })
        .catch(error => ({ error: String(error?.message ?? error) }));
      return true;
    case 'childAnswer': return childAnswer ?? null;
    // detached の承認カード（extra: setting / secret / thread）。ターンを止めないので更新も止めない
    case 'detachedCard': {
      const agent = { id: 'fake', label: 'fake' };
      askPermission({ sessionId, locale: 'ja', toolName: 'pleiad_control', input: {}, toolUseID: 'fixture-detached-' + extra, detached: true,
        title: 'detached fixture',
        ...(extra === 'setting' ? { settingChange: { op: 'settings.write', key: 'fixture', requestId: 'fixture-setting', rows: [], agent } } : {}),
        ...(extra === 'secret' ? { secretRequest: { requestId: 'fixture-secret', kind: 'login', sites: ['example.com'], label: 'example', reason: 'fixture', agent } } : {}),
        ...(extra === 'thread' ? { thread: { channelId: 'fixture-channel', threadId: 'fixture-thread' } } : {}),
      }).catch(() => {});
      return true;
    }
    case 'handoff': return Boolean(ports.handoffs.ask(sessionId, { reason: 'login', message: 'login' }));
    case 'current': return ports.handoffs.current(sessionId);
    case 'receive': return ports.cards.open({ ...relay.payload, sessionId, hostId: 'other', hostName: 'Other',
      relayId: 'fixture', taskId: relay.taskId });
    case 'restore': {
      const get = mock.method(claudeAccounts, 'get');
      const read = mock.method(claudeAccountConnectors.settings, 'read');
      const block = () => { throw new Error('unexpected authentication'); };
      const auth = [claudeAccounts, claudeAccountConnectors].map(obj => mock.method(obj, 'resolve', block));
      try {
        // 実行中の会話を作らず、アカウントを読んだ後の開始時刻の照合で止める。
        await assert.rejects(restoreTurn({ v: 1, key: 'fixture', sessionId: 'fixture', presentKey: 'key',
          connectionTokens: { context: 'a'.repeat(64) }, backend: 'claude', settings: { accountId: sessionId } }, {}), /turn mismatch/);
        return { name: (await get.mock.calls[0]?.result)?.name, enabled: (await read.mock.calls[0]?.result)?.enabled,
          auth: auth.reduce((n, f) => n + f.mock.callCount(), 0) };
      } finally { mock.restoreAll(); }
    }
    case 'throw': {
      const invoke = registry.invoke;
      registry.invoke = async (...args) => {
        if (args[1] !== 'sessions.list') return invoke(...args);
        registry.invoke = invoke;
        throw Object.assign(new Error('fixture failure'), { code: 'FIXTURE' });
      };
      return true;
    }
    case 'open': {
      await setSessionData(sessionId, 'delegation', { parentSessionId: remoteOwnerId('device', 'parent'), taskId: 'remote' });
      remoteAgentPort.relayOpen = args => {
        relay = args;
        return { update(wait) { updated = wait; }, end() {} };
      };
      const browserHandoff = { reason: 'login', state: 'setup', message: 'x'.repeat(500) };
      const opened = Promise.withResolvers();
      answer = askPermission({ sessionId, locale: 'ja', toolName: 'hand_to_user', input: {}, browserHandoff,
        onOpen(c) { card = c; queueMicrotask(() => opened.resolve({ id: c.id, wait: relay?.payload.chromeWait })); } });
      answer.catch(opened.reject);
      return opened.promise;
    }
    case 'update':
      card.update({ state: 'permission' });
      return updated;
    case 'allow': return relay.answer({ allow: true });
    case 'answer':
      relay.answer({ allow: false });
      return answer;
    case 'notice': return steerNotice({ control: { steer: async () => true } }, sessionId, 'completed fixture', []);
    default: throw new Error(action);
  }
}
process.on('message', request => run(request).then(value => process.send({ value }), e => process.send({ error: e.stack })));
