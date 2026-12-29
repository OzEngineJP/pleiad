// 画面から来た共有・許可の操作を、受けたサーバーが自分あてかを確かめて断る（core/ops/policy.mjs の HOST_TARGET）。
// 本物のサーバーと中継を立て、画面と同じ WebSocket で、宛先が無い・別の PC・今の id・接続のときに名乗った id の 4 通りを送る。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRelay } from '../../relay/server.mjs';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { pairDevice } from '../lib/remote-device.mjs';
import { HOST_TARGET, HUMAN_ONLY_COMMANDS, isForAnotherHost } from '../../core/ops/policy.mjs';
import { registry } from '../../core/ops/index.mjs';

export const name = 'host-target';
export const title = '共有・許可の操作は、画面が見ている PC あてのときだけ、受けたサーバーが行う';

const OTHER = 'b'.repeat(26);
const code = p => p.then(() => 'ok', e => e.code ?? e.message);

export default async function run(t) {
  // ---- 表と判定
  const { widening, narrowing } = HOST_TARGET;
  const call = (type, name, hostId) => (type === 'ops' ? ['invoke', { op: name, args: { hostId: OTHER }, hostId }] : [name, { hostId }]);
  for (const type of ['commands', 'ops']) {
    const verdict = (name, hostId) => isForAnotherHost(...call(type, name, hostId), ['now', 'announced', null]);
    t.ok(`${type}: 範囲を広げる操作は、今の id か名乗った id のときだけ通す`,
      widening[type].every(n => !verdict(n, 'now') && !verdict(n, 'announced') && [OTHER, undefined, null, ''].every(id => verdict(n, id))));
    t.ok(`${type}: 止める・取り消す操作は、別の PC の id のときだけ断る`,
      narrowing[type].every(n => verdict(n, OTHER) && ['now', 'announced', undefined, null].every(id => !verdict(n, id))));
  }
  t.ok('ほかの操作の宛先は見ない', !isForAnotherHost('remoteStatus', { hostId: OTHER }, ['now']) && !isForAnotherHost('invoke', { op: 'plus.syncNow', hostId: OTHER }, ['now']));
  // AI・CLI からは元から使えない操作だけを載せる。だから、宛先が無いことで断られるようになる AI・CLI の操作は無い
  t.ok('載せる命令は人だけの操作、op はこの PC の画面だけの操作',
    [...widening.commands, ...narrowing.commands].every(c => HUMAN_ONLY_COMMANDS.has(c))
    && [...widening.ops, ...narrowing.ops].every(id => {
      const op = registry.ops.find(o => o.id === id);
      return op?.hostScreenOnly && !op.surfaces.mcp && !op.surfaces.cli;
    }));

  // ---- 本物のサーバー
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-host-target-')));
  const enrollSecret = crypto.randomBytes(32).toString('base64url');
  const relay = createRelay({ enrollSecret, trustProxy: false, logger: () => {} });
  const { port } = await relay.listen(0, '127.0.0.1');
  const servers = [], clients = [];
  const boot = async dataDir => {
    const server = await startServer({ dataDir, env: { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS: '0' }, timeoutMs: 30_000 });
    servers.push(server);
    return server;
  };
  const screen = async server => {
    const c = await open({ port: server.port, token: server.token });
    clients.push(c);
    return c;
  };
  try {
    const server = await boot(path.join(root, 'data'));
    const c = await screen(server);
    const announced = c.ready.hostId;
    const now = async () => (await c.cmd('hostCapabilities')).hostId;
    const connected = from => c.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from, ms: 15_000 });
    const state = async () => {
      const { enabled, hostName, hostId, devices, pairing } = await c.cmd('remoteStatus');
      return JSON.stringify({ enabled, hostName, hostId, devices: devices.map(d => d.id), pairing, now: await now(), shared: await c.cmd('sharedHostPolicy') });
    };
    /** 広げる操作の全部を、宛先が無い・別の PC の 2 通りで送る。どれも断られ、値が変わらない */
    const refuseAll = async (when) => {
      const before = await state();
      const inputs = { setRemoteSettings: { enabled: true, hostName: 'changed' }, sharedHostPolicySet: { consent: true }, remotePairingApprove: { id: 'nothing' } };
      const opInput = { hostId: OTHER, code: '123456', enabled: true, keyId: 'k' };
      for (const [label, hostId] of [['宛先が無い', undefined], ['別の PC の id の', OTHER]]) {
        const got = [];
        for (const command of widening.commands) got.push([command, await code(c.cmd(command, { ...inputs[command], hostId }))]);
        for (const op of widening.ops) got.push([op, await code(c.cmd('invoke', { op, args: opInput, hostId }))]);
        const passed = got.filter(([, result]) => result !== 'wrong_host');
        t.ok(`${when}: ${label}とき、範囲を広げる操作は全部断る`, passed.length === 0, JSON.stringify(passed));
      }
      const after = await state();
      t.ok(`${when}: 断った操作は、設定・端末・共有・この PC の id を変えない`, after === before, `${before}\n${after}`);
    };
    /** QR を出し、端末からの申し込みを許可する */
    const pair = async (hostId, deviceName) => {
      const offer = await c.cmd('remotePairingStart', { hostId });
      const from = c.mark();
      const device = pairDevice({ payload: offer.payload, name: deviceName, platform: 'android' });
      const { request } = await c.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from, ms: 15_000 });
      const refused = await code(c.cmd('remotePairingApprove', { id: request.id, hostId: OTHER }));
      const early = (await c.cmd('remoteStatus')).devices.some(d => d.name === deviceName);
      const added = await c.cmd('remotePairingApprove', { id: request.id, hostId });
      await device.result;
      t.ok(`${deviceName}: 別の PC の id の許可では端末を足さず、この PC の id なら足す`,
        refused === 'wrong_host' && !early && (await c.cmd('remoteStatus')).devices.some(d => d.id === added.id), refused);
      return added.id;
    };

    await refuseAll('リモートを使う前');
    const sync = await code(c.cmd('invoke', { op: 'plus.syncSetEnabled', args: { enabled: false }, hostId: announced }));
    t.ok('invoke の操作も、この PC の id なら宛先では断らない', sync !== 'wrong_host', sync);

    // ---- 初めて有効にする。サーバーの id は中継の鍵の id に変わるが、画面はつなぎ直すまで前に名乗られた id しか知らない
    let from = c.mark();
    await c.cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${port}`, enrollSecret, enabled: true, hostName: 'desk', hostId: announced });
    await connected(from);
    const first = await now();
    t.ok('有効にすると、名乗った id と今の id が食い違う', Boolean(announced && first) && first !== announced);
    const phone = await pair(announced, 'phone');
    const tablet = await pair(first, 'tablet');
    await refuseAll('リモートを使っている間');

    // ---- 端末の取り消しは、宛先が無くても止められる
    const wrong = await code(c.cmd('remoteRevoke', { id: phone, hostId: OTHER }));
    const kept = (await c.cmd('remoteStatus')).devices.some(d => d.id === phone);
    await c.cmd('remoteRevoke', { id: phone, hostId: undefined });
    const left = (await c.cmd('remoteStatus')).devices.map(d => d.id);
    t.ok('端末の取り消しは、別の PC の id では何もせず、宛先が無ければ取り消す', wrong === 'wrong_host' && kept && left.join() === tablet, `${wrong} ${left}`);

    // ---- 鍵を作り直した直後（id がもう一度変わる）
    from = c.mark();
    await c.cmd('plusHostRebind', { hostId: announced });
    await connected(from);
    const second = await now();
    t.ok('鍵を作り直すと今の id が変わる', second !== first && second !== announced);
    await pair(announced, 'phone again');
    await pair(second, 'tablet again');
    const stale = await code(c.cmd('remotePairingStart', { hostId: first }));
    t.ok('作り直す前の id は、この接続で名乗っていなければ、この PC とみなさない', stale === 'wrong_host', stale);
    const fresh = await screen(server);
    const old = await code(fresh.cmd('sharedHostPolicySet', { consent: false, hostId: announced }));
    const current = await code(fresh.cmd('sharedHostPolicySet', { consent: false, hostId: second }));
    t.ok('つなぎ直した画面には今の id を名乗り、前の接続で名乗った id では受けない',
      fresh.ready.hostId === second && old === 'wrong_host' && current === 'ok', `${old} ${current}`);

    // ---- id を作れない PC（own-host-id を読み書きできない）は、何も名乗らない
    const nameless = path.join(root, 'nameless');
    await fs.mkdir(path.join(nameless, 'own-host-id'), { recursive: true });
    const n = await screen(await boot(nameless));
    const got = [undefined, OTHER].map(hostId => code(n.cmd('setRemoteSettings', { enabled: true, hostId })));
    const cancel = await code(n.cmd('remotePairingCancel'));
    t.ok('id を名乗らない接続では、広げる操作は断り、止める操作は通す',
      n.ready.hostId === undefined && (await Promise.all(got)).every(r => r === 'wrong_host') && cancel === 'ok'
      && (await n.cmd('remoteStatus')).enabled === false, `${await Promise.all(got)} ${cancel}`);
  } finally {
    for (const c of clients) c.close();
    for (const server of servers) await server.stop().catch(e => t.note(e.message));
    await relay.close().catch(() => {});
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
