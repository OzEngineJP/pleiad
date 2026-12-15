import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startPlusHost } from '../lib/plus-host.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { createTransport } from '../../web/transport.mjs';
import { announceWorkspaceSwitch, wireWorkspaceReconnect } from '../../web/workspace-switch.mjs';

export const name = 'workspace-reconnect';
export const title = '個人と組織を往復するたびにホストの接続を張り直す';

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-reconnect-'));
  const server = await startPlusHost({ dataDir: path.join(root, 'host'), env: { PLEIAD_BACKENDS: 'fake' } });
  const fake = installFakePlusWorkspace(server.plus, { dir: path.join(root, 'plus') });
  const transport = createTransport({ message: key => key, canSend: () => true });
  const doc = new EventTarget();
  const shown = [];
  const initial = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const host = '127.0.0.1:' + server.port;
  const connect = () => {
    const socket = new WebSocket(`ws://${host}/ws?token=${encodeURIComponent(server.token)}${transport.generation ? '&workspaceEvents=1' : ''}`);
    transport.attach(socket, { open() {}, close() { closed.resolve(); } });
  };
  const connected = wireWorkspaceReconnect({
    doc, hold: () => () => {}, reconnectPeers() {},
    reconnect() { transport.retire(); connect(); },
  });
  doc.addEventListener('pleiad:workspace-switched', event => shown.push(event.detail.workspaceId));
  transport.subscribe(frame => {
    if (frame.kind === 'ready') {
      connected(frame.workspaceSwitch);
      initial.resolve();
    }
    if (frame.event?.workspaceSwitch) void announceWorkspaceSwitch(frame.event.workspaceSwitch, doc);
  });
  const deadline = AbortSignal.timeout(30000);
  const expired = new Promise((_, reject) => deadline.addEventListener('abort', () => reject(deadline.reason)));
  try {
    const org = fake.addWorkspace({ name: 'Acme', role: 'owner' });
    connect();
    await Promise.race([initial.promise, expired]);
    for (const id of [org.tenantId, fake.state.tenantId]) {
      const response = await fetch(`http://${host}/workspace-data/selectWorkspace`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: 'pleiad_token=' + server.token },
        body: JSON.stringify({ id }), signal: deadline,
      });
      if (!response.ok) throw new Error('selectWorkspace ' + response.status);
      const { switchId, lastSessionId } = await response.json();
      await Promise.race([announceWorkspaceSwitch({ workspaceId: id, lastSessionId, switchId }, doc), expired]);
      t.ok('選択の答えと接続開始の知らせが一致する', transport.ready?.workspaceSwitch?.switchId === switchId
        && transport.ready.workspaceSwitch.workspaceId === id);
    }
    t.ok('二度の選択で二度だけ接続し直す', transport.generation === 3 && shown.join() === [org.tenantId, fake.state.tenantId].join());
    const logout = transport.request('plusLogout').catch(() => null);
    const late = transport.request('listSessions').catch(error => error.disconnected);
    const result = await Promise.race([logout, expired]);
    await Promise.race([closed.promise, expired]);
    t.ok('ログアウト中の一覧は受け取らない', await Promise.race([late, expired]) === true);
    t.ok('切替後のログアウトは切断より先に成功を返す', result?.signedIn === false && result.uid === null);
  } finally {
    transport.retire();
    fake.close();
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
