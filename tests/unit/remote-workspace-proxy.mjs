// ワークスペースの券で先に開いた口が、あとから保存されたホストの共有の線へ移ること（docs/specs/remote-relay.md）。
// 埋め込みのつなぎがホストの保存より先にワークスペースの線を作ると、その線は一覧の元になる links に入らない。
// 記録ができたあともその線を使い回すと、窓の案内（reapprove）と一覧の行が食い違うので、ここで移行を縛る。
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRemoteDevice } from '../../core/remote/device.mjs';
import { unavailablePage, DeviceProxy } from '../../core/remote/device-proxy.mjs';
import { generateKeyPair, hostIdFor } from '../../core/remote/noise.mjs';
import { hostLine } from '../../web/remote-hosts.mjs';

export const name = 'remote-workspace-proxy';
export const title = 'ワークスペースの券で開いた口の、保存済みホストの共有の線への移行';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms, label) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() >= end) throw new Error(`timeout: ${label}`);
    await sleep(10);
  }
}
function portRefused(port) {
  return new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    socket.setTimeout(300, () => { socket.destroy(); resolve(false); });
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(true));
  });
}

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-workspace-proxy-')));
  const device = createRemoteDevice({
    dir: scratch, app: 'test', name: 'tester', platform: 'desktop',
    plusAuth: () => ({ getIdToken: async () => 'id-token', getTicket: async () => null }),
    proxyOptions: { connectTimeoutMs: 100, backoff: { minMs: 20, maxMs: 40 }, requestWaitMs: 50 },
    log: () => {},
  });
  const statuses = [];
  device.on('status', s => statuses.push(s));
  try {
    const hostKeys = generateKeyPair();
    const hostId = hostIdFor(hostKeys.publicKey);
    const relayUrl = 'http://127.0.0.1:9';
    const scope = {
      tenantId: 'tenant-a', name: 'workspace host', relayUrl,
      hostPublicKey: hostKeys.publicKey.toString('base64url'),
      ticket: async () => ({ relay: 'relay-ticket', admission: 'admission-ticket', origin: 'https://plus.example.com' }),
    };

    const px = await device.open(hostId, scope);
    const workspaceLink = px.link;
    t.ok('ワークスペースの券で開いた口は、その券の線で始まる',
      px.workspaceId === scope.tenantId && px.link === workspaceLink);
    t.ok('ホストの記録が無い間は、開き直しても同じワークスペースの線を使う',
      (await device.open(hostId)) === px && px.link === workspaceLink);

    const deviceKeys = generateKeyPair();
    await device.store.saveHost({
      hostId, hostPublicKey: hostKeys.publicKey, relayUrl,
      deviceId: 'device-workspace-proxy-test', token: 'device-token', hostName: 'workspace host',
      via: 'plus', uid: 'user-workspace-proxy-test', keyPair: deviceKeys,
    });

    const statusCount = statuses.length;
    await device.agentSync();
    await until(() => !px.workspaceId, 2000, 'workspace proxy migration');
    const agent = device.agent(hostId);
    t.ok('ホストの記録ができたあとは、開いている口を共有の線へ移し、移行を状態として知らせる',
      Boolean(agent) && px.link === agent.link && px.link !== workspaceLink && statuses.slice(statusCount).some(s => s.migrated === true));
    t.ok('移したあとのワークスペースの線は止め、その状態をホストの状態として送らない',
      !workspaceLink.running && !statuses.slice(statusCount).some(s => s.state === 'stopped'),
      JSON.stringify(statuses.slice(statusCount)));

    const reopened = await device.open(hostId);
    t.ok('開き直しも止まったワークスペースの線へ戻らず、共有の線を使う',
      reopened === px && reopened.link === agent.link);
    const row = (await device.list()).find(h => h.hostId === hostId);
    t.ok('開いている窓と一覧は同じ共有の線の状態を見る',
      row?.open === true && row.state === px.status.state,
      JSON.stringify(row));

    const page = unavailablePage({ state: 'reapprove', hostName: 'workspace host' });
    const reapproveLine = hostLine({ hostId, name: 'workspace host', via: 'plus', state: 'reapprove' });
    const unpairedLine = hostLine({ hostId, name: 'workspace host', via: 'plus', state: 'unpaired' });
    t.ok('もう一度の許可を案内するページでは、一覧の行も許可を頼める状態になる',
      page.includes('data-remote-state="reapprove"') && reapproveLine.needsApproval && unpairedLine.needsApproval);

    const secondKeys = generateKeyPair();
    const secondId = hostIdFor(secondKeys.publicKey);
    await device.store.saveHost({
      hostId: secondId, hostPublicKey: secondKeys.publicKey, relayUrl,
      deviceId: 'device-workspace-proxy-test-2', token: 'device-token', hostName: 'saved host',
      via: 'plus', uid: 'user-workspace-proxy-test', keyPair: generateKeyPair(),
    });
    let secondTickets = 0;
    const second = await device.open(secondId, {
      ...scope, tenantId: 'tenant-a', hostPublicKey: secondKeys.publicKey.toString('base64url'),
      ticket: async () => { secondTickets++; return { relay: 'relay-ticket', admission: 'admission-ticket', origin: 'https://plus.example.com' }; },
    });
    const secondAgent = device.agent(secondId);
    t.ok('開き始める前にホストの記録があれば、ワークスペースの線を張らず共有の線を使う',
      Boolean(secondAgent) && !second.workspaceId && second.link === secondAgent.link && secondTickets === 0,
      `tickets=${secondTickets}`);

    const thirdKeys = generateKeyPair();
    const thirdId = hostIdFor(thirdKeys.publicKey);
    const started = [];
    const originalStart = DeviceProxy.prototype.start;
    DeviceProxy.prototype.start = async function () { started.push(this); return originalStart.call(this); };
    try {
      await fs.writeFile(path.join(scratch, 'hosts.json'), '{broken', 'utf8');
      const failure = await device.open(thirdId, {
        ...scope, hostPublicKey: thirdKeys.publicKey.toString('base64url'),
      }).then(() => null, error => error);
      const ports = [started[0]?.port, started[0]?.isolatedPort].filter(Boolean);
      const refused = await Promise.all(ports.map(portRefused));
      t.ok('共有の線への移行に失敗したら、開き始めた口の待受を閉じる',
        Boolean(failure) && started.length === 1 && ports.length > 0 && refused.every(Boolean),
        JSON.stringify({ failure: failure?.message, started: started.length, ports, refused, closed: started[0]?.closed }));
    } finally {
      DeviceProxy.prototype.start = originalStart;
    }
  } finally {
    await device.closeAll().catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
