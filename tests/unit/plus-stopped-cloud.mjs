// 止まったクラウドのワークスペースをブラウザー版（Plus）で開いたときの、起動の配線の試験。
// Plus の cloud-host が stopped を返すとき、接続（plusHost）は error に化けず cloud-stopped になり、送信は止まらず、
// エージェント欄には止まったクラウドの仮の一覧（Pleiad Agent）が出る。
// β.146 で、自分のホストの口を追う配線（web/client-wire/lists.mjs → web/own-host-sync.mjs）が状態の知らせの中で
// 例外を投げ、それが接続の失敗に化けて「つなげませんでした」になる後退が入った。
// 実際の部品（plus-host-transport・host-connection・stopped-cloud-read・own-host-sync・plus-host-link）を
// 本番と同じ順に組み、止まったクラウドが cloud-stopped のまま読めることを確かめる。
import { createTransport } from '../../web/transport.mjs';
import { createPlusHostTransport } from '../../web/plus-host-transport.mjs';
import { createHostMemory } from '../../web/plus-host-memory.mjs';
import { createHostConnections } from '../../web/host-connection.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { mountOwnHostSync } from '../../web/own-host-sync.mjs';
import { setOwnHostSource, ownHostIdOrNull } from '../../web/host-ref.mjs';
import { noticeOf, createPlusHostLink } from '../../web/plus-host-link.mjs';
import { createConnectionStatus } from '../../web/connection-status.mjs';

export const name = 'plus-stopped-cloud';
export const title = 'Plus の cloud-host が stopped のとき、ブラウザー版の接続が error にならず cloud-stopped になり、送信が止まらず、エージェント欄に Pleiad Agent が出る';

const team = { id: 'team', name: 'Team', kind: 'organization', role: 'member' };
// 自分のホストの ID は実 ID の形（26 文字の base32）でないと口を張れない（web/host-ref.mjs の isHostId）
const cloudId = 'cloudhostzzzzzzzzzzzzzzzzz';
const cloud = { id: cloudId, name: 'Cloud', kind: 'cloud', status: 'offline', publicKey: 'host-key', origin: 'https://cloud.example.test' };
const account = { accountId: 'owner', csrf: 'csrf', tenants: [team], cloudEnabled: true };
const json = (value, status = 200) => Response.json(value, { status });
const settle = () => new Promise(resolve => setImmediate(resolve));

export default async function (t) {
  const requests = [];
  const statuses = [];
  const log = [];
  const transport = createPlusHostTransport({
    createTransport, protocolVersion: 4, message: key => key, hostMemory: createHostMemory({ storage: null }),
    plusBrowser: { loadSession: async () => ({ account, tenant: team }) },
    async fetch(path) {
      requests.push(path);
      if (path.startsWith('/session/hosts?')) return json({ hosts: [cloud], updatesRequired: [] });
      if (/^\/session\/cloud-host\/[^/]+$/.test(path)) return json({ state: 'stopped' });
      return json({}, 404);
    },
    mountHost() { throw new Error('止まったクラウドは、開いただけでは起こさない'); },
    wait: async (_ms, signal) => signal.throwIfAborted(),
  });
  // 自分のホストの ID（web/client-wire/hosts.mjs の ownHostId と同じ形。Plus のブラウザーでは土台のクラウドのホスト）
  const ownHostId = () => transport.helloHostId || transport.status?.host?.id || '';
  setOwnHostSource(ownHostId);
  // 止まったクラウドの読み取り（本番は /session/cloud-host/<tenant>/stopped/... を読む。ここでは答えだけ返す）
  const stoppedRead = createStoppedCloudAccess({
    read: async (hostId, kind, params) => {
      requests.push(`stopped:${kind}:${params?.part ?? ''}`);
      if (kind === 'lists') return { state: 'ready', sessions: [], channels: [], bots: [] };
      return { state: 'ready' };
    },
  });
  const hostConnections = createHostConnections({ localHostId: ownHostId, local: transport, plus: transport, stoppedRead });
  // 入口の表 app（web/client-app.mjs）のうち、この配線が触る所と同じ形。
  // state.backends はエージェント欄の候補（web/client-wire/conversation.mjs の getter が app.agents.backends() を返す）
  let agents = [];
  let sessions = null;
  const app = {
    hostConnections,
    state: { sessions: [], get backends() { return agents; } },
    controls: { paint() { log.push('paint'); } },
    submittingMessages: new Map(),
    renderSessions: () => log.push('render'),
    paintOutbox: () => log.push('paintOutbox'),
    sessionList: {
      invalidate() { log.push('invalidate'); },
      async refresh(options) {
        log.push(`refresh:${JSON.stringify(options)}`);
        sessions = await hostConnections.hostConnection(ownHostId()).command('listSessions', {});
      },
    },
    listLoaded: { sessions: false, stoppedRetry: null },
    async reloadBackends(options) {
      log.push(`reloadBackends:${JSON.stringify(options)}`);
      // 本物の reloadBackends と同じく、エージェントの一覧をホストの口から読む（止まったクラウドでは stopped-read の agents.list）
      agents = await hostConnections.hostConnection(ownHostId()).command('backends', {});
    },
  };
  // 自分のホストの口の同期（web/client-wire/lists.mjs の wireLists が渡す ports と同じ形）
  const disposeSync = mountOwnHostSync({
    ownHostId: ownHostIdOrNull,
    connectionOf: id => app.hostConnections.hostConnection(id),
    subscribeFrames: listener => transport.subscribe?.(listener),
    subscribeStatus: listener => transport.subscribeStatus(listener),
    get sessionList() { return app.sessionList; },
    get listLoaded() { return app.listLoaded; },
    get state() { return app.state; },
    renderSessions: () => app.renderSessions(),
    reloadBackends: options => app.reloadBackends(options),
    onPlusState: () => {
      app.controls.paint();
      app.renderSessions();
      if (app.submittingMessages.has(null)) app.paintOutbox();
    },
  });
  // 入口の「接続の状態」と plus-host-link（本番と同じく wireLists の後に作る。この順で状態の知らせが届く）
  const connStatus = createConnectionStatus({
    t: key => key, time: () => '00:00',
    present: view => log.push(`present:${view.kind}`), announce: () => {},
    check: async () => 'ok', reconnect: () => log.push('reconnect'),
    setTimer: () => 0, clearTimer: () => {},
  });
  const plusLink = createPlusHostLink({
    plusHost: transport, connStatus, offline: () => log.push('offline'), online: () => log.push('online'),
    versionMismatch: () => log.push('versionMismatch'), setTimer: () => 0, clearTimer: () => {}, now: () => 0,
  });
  transport.subscribeStatus(status => statuses.push(status.state));
  try {
    await transport.connect();   // 入口の plusLink.enter() が idle のときに呼ぶのと同じ
    await settle();
    await settle();
    const { state, reason, httpStatus } = transport.status;
    t.ok('Plus の cloud-host が stopped なら、接続は cloud-stopped になる（error に化けない）', state === 'cloud-stopped',
      JSON.stringify({ state, reason, httpStatus, statuses }));
    t.ok('止まったクラウドは案内にしない（noticeOf が null。送ると起こす）', noticeOf(transport.status) === null,
      JSON.stringify(noticeOf(transport.status)));
    t.ok('入力欄の送信を止めない', !connStatus.blocksSend());
    const conn = hostConnections.hostConnection(ownHostId());
    t.ok('自分のホストの口（どこで走らせるかのクラウドの行）は cloud-stopped で、止まったまま読める',
      conn.state === 'cloud-stopped' && conn.canReadStopped === true,
      JSON.stringify({ state: conn.state, canReadStopped: conn.canReadStopped }));
    t.ok('会話の一覧を止まったクラウドから読む（骨組みのままにならない）',
      log.includes('refresh:{"sessionsOnly":true}') && Array.isArray(sessions), log.join());
    t.ok('エージェント欄の候補に Pleiad Agent が出る（止まったクラウドの仮の一覧。クラウドへは読みに行かない）',
      agents.some(a => a.id === 'pleiad-agent' && a.label === 'Pleiad Agent')
        && requests.filter(path => path.startsWith('stopped:lists')).length === 1 && requests.includes('stopped:lists:') && !requests.some(p => p.startsWith('stopped:agents')),
      JSON.stringify({ agents: agents.map(a => a.label), requests }));
  } finally {
    plusLink.dispose();
    disposeSync();
    transport.close();
  }
}
