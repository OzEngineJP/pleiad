// サーバーが作った実物に、試験から別ホストの出来事と Chrome の操作待ちを渡す。
import { EventEmitter } from 'node:events';
import { createBotHost as bots } from '../../../core/bots-host.mjs';
import { registerHooks } from 'node:module';
import { createRemoteDelegation as delegate } from '../../../core/remote-delegation.mjs';
import { createChromeHandoffs as handoffs } from '../../../core/chrome/handoff.mjs';
export { parentPortRemoteAgent } from '../../../core/remote-delegation.mjs';
export { handoffTitleLine } from '../../../core/chrome/handoff.mjs';

export const ports = { stopped: [] };
export function createRemoteDelegation(options) {
  ports.cards = options.cards;
  ports.tasks = options.tasks;
  const remote = delegate(options);
  remote.cancelHost = async row => { ports.stopped.push(row.taskId); return true; };
  return remote;
}
export function createBotHost(options) {
  const host = bots(options);
  ports.channels = host.opsDeps().channels;
  return host;
}
export function createChromeHandoffs(options) {
  return ports.handoffs = handoffs({ ...options, connection: { state: () => ({ state: 'connected' }) } });
}

export async function start() {
  const main = process.parentPort = new EventEmitter();
  main.postMessage = message => {
    if (message.type === 'secret') queueMicrotask(() => main.emit('message', { data: { type: 'secret',
      id: message.id, ok: true, value: message.op === 'status' ? { available: false, backend: 'test' } : message.value } }));
    if (message.type === 'chrome-os-ready-request') {
      const supported = Boolean(process.env.PLEIAD_CHROME_USER_DATA);
      queueMicrotask(() => main.emit('message', { data: { type: 'chrome-os-ready', supported, reason: supported ? null : 'platform' } }));
    }
    main.emit(message.type, message);
  };
  ports.lock = () => new Promise(resolve => {
    main.once('update-lock', ({ ok }) => {
      if (ok) main.emit('message', { data: { type: 'update-unlock', leaseId: 'fixture' } });
      resolve(ok);
    });
    main.emit('message', { data: { type: 'update-lock', id: 'fixture', leaseId: 'fixture' } });
  });
  // 更新の門を、更新と同じ preserveTurns で叩く。答えの全部（ok・reason・止めている会話）を返す
  ports.lockInfo = () => new Promise(resolve => {
    main.once('update-lock', message => {
      if (message.ok) main.emit('message', { data: { type: 'update-unlock', leaseId: 'fixture' } });
      resolve(message);
    });
    main.emit('message', { data: { type: 'update-lock', id: 'fixture', leaseId: 'fixture', preserveTurns: true } });
  });
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith('/core/server.mjs') && ['./bots-host.mjs', './remote-delegation.mjs', './chrome/handoff.mjs'].includes(specifier))
        return { url: import.meta.url, shortCircuit: true };
      return next(specifier, context);
    },
  });
  try { return await import('../../../core/server.mjs'); }
  finally { hooks.deregister(); }
}
