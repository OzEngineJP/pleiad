import { registry } from '../../../core/ops/index.mjs';
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { askPermission, remoteAgentPort, steerNotice, claudeAccounts, claudeAccountConnectors, restoreTurn } from '../../../core/server.mjs';
import { setSessionData } from '../../../core/store.mjs';
import { remoteOwnerId } from '../../../core/remote/agent-protocol.mjs';

let card, answer, relay, updated;
async function run({ action, sessionId }) {
  switch (action) {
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
