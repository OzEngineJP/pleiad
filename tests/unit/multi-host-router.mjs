// 1 つの画面から複数ホストの会話を開き、始め、承認・取り消し・能力・HTTP を切り替える契約（U-1-0 / U-3-2b）の試験。
//   - createDesktopHostConnection: /ws 接続・ready の protocolVersion 判定（不一致は update-required、version/build 違いでは読み直さない）・revoked 停止・bulk/HTTP
//   - createHostConnections (desktop): source()・capabilities のホスト分離・ready の遮断・http
//   - resolveConversation: (hostId, sessionId) の解決・自分のホストの実 ID・古いリンク（宛先不明は NO_HOST）・知らないホスト・非 ready
// 手元（自分のホスト）は 'local' の別名ではなく、hello の hostId に当たる実 ID（下の OWN）で呼ぶ（docs: workspace-architecture §5.2）
//   - createHostStartupOperations: ホストごとの hostCapabilities 保持
//   - createHistoryApprovals: ホストごとの waitingCards 分離（互いを消さない）
//   - createHostRouter: newSession（非 ready 時の 8 分類拒否・cloud-stopped の wake・sourceSessionId 非継承）・loadSession・sendMessage・abort・messageAction・resolvePermission・同名 sessionId の混線防止・HTTP プレビュー中継
//   - createWorkspacePlace: 口が ready のホストで canOpen が true になり、folderUnavailable が false になる
import { t as translate } from '../../web/i18n.mjs';
import { createTransport, createHostStartupOperations } from '../../web/transport.mjs';
import { createDesktopHostConnection } from '../../web/desktop-host-transport.mjs';
import { createHostConnections, resolveConversation, HOST_READY } from '../../web/host-connection.mjs';
import { createHistoryApprovals } from '../../web/history-approvals.mjs';
import { failedLoad } from '../../web/channels/retry-load.mjs';
import { createHostRouter, retryBeforeRead } from '../../web/host-router.mjs';
import { createWorkspacePlace } from '../../web/workspace-place.mjs';
import { hostStatusText, keepsSourceSession, pickerHosts } from '../../web/workspace-hosts.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { createSettingsOperations } from '../../web/settings-operations.mjs';
import { createRemoteSettings } from '../../web/remote-settings-source.mjs';
import { registry as opsRegistry } from '../../core/ops/index.mjs';
import { setOwnHostSource, NO_HOST } from '../../web/host-ref.mjs';

// 自分のホスト（この画面を配ったホスト）の実 ID。中継の ID と同じ形（/^[a-z2-7]{26}$/）
const OWN = 'ownhost2'.padEnd(26, 'a');
// ほかのホストの ID も同じ形（/^[a-z2-7]{26}$/）
const HOST_A = 'hostazzzzzzzzzzzzzzw6qh4kg';
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt';
const HOST_OFF = 'hostoffzzzzzzzzzzzztom3zg4';
const HOST_OLD = 'hostoldzzzzzzzzzzzzzzzzzz';
const HOST_UNKNOWN = 'hostunknownzzzzzzzzzzzzzzz';
const HOST_CLOUD = 'cloudzzzzzzzzzzzzzzsuqzjlw';
const HOST_CLOUD_ORG = 'cloudorgzzzzzzzzzzzhrk7qn5';
const HOST_CLOUD1 = 'cloudonezzzzzzzzzzzzzzzzzz';
const HOST_PC1 = 'pconezzzzzzzzzzzzzzzzzzzzz';
const HOST_PC_B = 'pcbzzzzzzzzzzzzzzzzc7vwhhi';
const HOST_PC_C = 'pcczzzzzzzzzzzzzzzzzzzzzzz';

export const name = 'multi-host-router';
export const title = '複数ホストの口切替・デスクトップ口・解決・承認分離・HTTP 中継・作業場所の canOpen';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function createFakeWsFactory() {
  const sockets = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.sent = [];
      sockets.push(this);
    }
    open() {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    }
    receive(frame) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.();
    }
  }
  return { FakeWebSocket, sockets };
}

export default async function (t) {
  const prevWS = globalThis.WebSocket;
  const { FakeWebSocket } = createFakeWsFactory();
  globalThis.WebSocket = FakeWebSocket;
  setOwnHostSource(() => OWN);
  try {
    {
      const { FakeWebSocket: WS, sockets } = createFakeWsFactory();
      for (const raw of ['revoked', 'reapprove', 'removed', 'update']) {
        let notify;
        const peer = createDesktopHostConnection(HOST_B, { bridge: {
          onStatus(fn) { notify = fn; }, async open() { return { ok: false }; },
        }, createTransport, message: k => k, protocolVersion: 4, WebSocketCtor: WS });
        notify({ hostId: HOST_B, status: { state: raw } });
        const expected = raw === 'update' ? 'update-required' : 'no-access';
        t.ok(`${raw} は再接続中にしない`, peer.state === expected && hostStatusText(peer.state) === translate(raw === 'update' ? 'composer.place.status.updateRequired' : 'composer.place.status.noAccess'));
        peer.close();
      }
      const events = new EventTarget();
      let notify, resume;
      const status = state => notify({ hostId: HOST_B, status: { state } });
      const bridge = {
        onStatus(fn) { notify = fn; },
        onResume(fn) { resume = fn; },
        async open() {
          status('connected');
          return { ok: true, url: 'http://localhost/', status: { state: 'connected' } };
        },
      };
      const connections = createHostConnections({ localHostId: OWN, local: {}, desktop: {
        create: id => createDesktopHostConnection(id, { bridge, createTransport, message: k => k,
          protocolVersion: 4, WebSocketCtor: WS, events }),
      } });
      const conn = connections.hostConnection(HOST_B);
      const ready = () => {
        sockets.at(-1).open();
        sockets.at(-1).receive({ kind: 'ready', protocolVersion: 4 });
      };
      const label = () => hostStatusText(conn.state, { reason: connections.hostReasonIfOpen(HOST_B), host: 'Laptop' });
      await settle();
      ready();
      status('offline');
      sockets[0].close();
      const first = label();
      for (const raw of ['connecting', 'stopped', 'connected']) {
        status(raw);
        t.ok(`${raw} は画面の接続が戻るまで再接続中`, label() === translate('chat.sys.pcReconnecting'));
      }
      t.ok('短い切断中はつなぎ直しだけを伝える', conn.reason === 'reconnecting' && first !== hostStatusText('offline'));
      await settle();
      ready();
      t.ok('線が戻れば時計を待たず 1 回だけ開く', sockets.length === 2 && conn.state === 'ready');
      sockets.at(-1).close();
      status('offline');
      await new Promise(resolve => setTimeout(resolve, 1550));
      status('offline');
      const local = label();
      // device-link の公開状態と #scheduleRetry の停止理由。readmit は内部だけで、画面には connecting が届く。
      for (const [raw, key] of [
        ['offline', 'chat.sys.pcDisconnected'], ['host-offline', 'chat.sys.hostOffline'],
        ['paused', 'app.remotePaused'], ['blocked', 'app.remoteStop.blocked.title'], ['limit', 'app.remoteStop.limit.title'],
      ]) {
        status(raw);
        t.ok(`${raw} は切断理由に応じて表示する`, conn.state === 'offline' && conn.reason === raw &&
          label() === translate(key, { host: 'Laptop' }));
      }
      t.ok('狭い行には接続切れの短い案内を出す', hostStatusText('offline', { reason: 'offline', compact: true }) === first);
      const unknown = hostStatusText('offline', { reason: 'unknown', host: 'Laptop' });
      t.ok('理由が未着なら相手が止まったと書かない', unknown === first && !unknown.includes('Laptop'));
      status('host-offline');
      const absent = label();
      status('paused');
      t.ok('理由だけ変わっても自分・相手・Plus の文を分ける',
        new Set([first, local, absent, label()]).size === 4 && absent.includes('Laptop') && !local.includes('Laptop'));
      sockets.at(-1).close();
      status('blocked');
      let count = sockets.length;
      events.dispatchEvent(new Event('online'));
      await settle();
      t.ok('ネットワーク復帰で待ちを打ち切る', sockets.length === count + 1);
      sockets.at(-1).close();
      count = sockets.length;
      resume?.();
      await settle();
      t.ok('スリープ復帰で待ちを打ち切る', sockets.length === count + 1);
      sockets.at(-1).close();
      count = sockets.length;
      const reads = [];
      let shown;
      const retry = failedLoad({ host: { hostConnections: connections }, state: { seq: 1 },
        error: { hostId: HOST_B }, pane: { show(value) { shown = value; } },
        loading: { loading: 'wait' }, message: label, read: () => reads.push(conn.state) });
      conn.onState(next => { if (next === 'ready') retry.ready(); });
      status('limit');
      const request = shown.error.retry();
      await settle();
      t.ok('読み直しはまず再接続だけを始める', sockets.length === count + 1 && reads.length === 0 && shown.loading === 'wait');
      ready();
      await request;
      t.ok('つながってから読む', reads.join() === 'ready');
      sockets.at(-1).close();
      await retryBeforeRead(conn, 5);
      t.ok('上限が来たら、つながらなくても待ちを終える', conn.state === 'offline');
      connections.closeAll();
    }
    // ---------------------------------------------------------------- 1. createDesktopHostConnection
    {
      const { FakeWebSocket: WS, sockets } = createFakeWsFactory();
      let notify;
      const bridge = {
        onStatus(fn) { notify = fn; },
        async open(id, { wake }) {
          if (sockets.length && !wake) return { ok: false, code: 'cloud-stopped' };
          return { ok: true, url: 'http://localhost/' };
        },
      };
      const conn = createDesktopHostConnection(HOST_CLOUD, { isCloud: () => true,
        bridge, createTransport, message: k => k, canSend: () => true, protocolVersion: 4, WebSocketCtor: WS,
      });
      const available = () => pickerHosts({
        local: { id: OWN }, plusHosts: [{ id: HOST_CLOUD, kind: 'cloud', status: 'offline' }],
        stateOf: id => id === HOST_CLOUD ? conn.state : undefined,
      }).find(host => host.id === HOST_CLOUD).available;
      const ready = () => {
        sockets.at(-1).open();
        sockets.at(-1).receive({ kind: 'ready', protocolVersion: 4 });
      };
      await settle();
      ready();
      t.ok('個人のクラウドは接続中に選べる', conn.state === 'ready' && available());
      sockets[0].close();
      t.ok('切断直後は選べない', conn.state === 'offline' && !available());
      await conn.retry();
      t.ok('再接続で停止を確認すると選べる', conn.state === 'cloud-stopped' && available());
      notify({ hostId: HOST_CLOUD, status: { state: 'offline' } });
      t.ok('後から offline が届いても停止状態を保つ', conn.state === 'cloud-stopped');
      t.ok('停止中のクラウドを作業場所に選べる', available());
      await conn.wake();
      ready();
      t.ok('起動後は再び接続して選べる', conn.state === 'ready' && conn.connected && available());
      conn.close();
    }
    {
      const reasons = [];
      const conn = createDesktopHostConnection(HOST_CLOUD, {
        bridge: { async open(id, { wake }) {
          return wake ? { ok: false, code: 'cloud-unavailable', reason: 'tenant_host_limit' } : { ok: false, code: 'cloud-stopped' };
        } },
        onWakeFailure: reason => reasons.push(reason), createTransport, message: k => k, protocolVersion: 4,
      });
      await settle();
      const failed = await conn.wake();
      t.ok('上限で起動できないときは理由を通知して待たずに返し、停止中の読み取りを保つ',
        failed === false && reasons.join() === 'tenant_host_limit' && conn.state === 'cloud-stopped');
      conn.close();
    }
    {
      const opens = [];
      const conn = createDesktopHostConnection(HOST_CLOUD, {
        bridge: { async open(id, { wake }) {
          opens.push(wake);
          if (wake) throw new Error('ipc failed');
          return { ok: false, code: 'cloud-stopped' };
        } },
        createTransport, message: k => k, protocolVersion: 4,
      });
      await settle();
      await conn.wake('notice');
      await conn.retry();
      t.ok('起こして開くのが例外で失敗しても、次のつなぎ直しは起こさない', opens.join() === 'false,true,false', opens.join());
      conn.close();
    }
    {
      const { FakeWebSocket: WS, sockets } = createFakeWsFactory();
      const statusListeners = new Set();
      const httpCalls = [];
      const closeCalls = [];
      const bridge = {
        async open(hostId) { return { ok: true, hostId, url: `http://127.0.0.1:52001/?token=secret-${hostId}`, status: { state: 'connected' } }; },
        async close(hostId) { closeCalls.push(hostId); },
        async http(hostId, req) {
          httpCalls.push({ hostId, req });
          const payload = JSON.stringify({ messages: [{ text: 'from-desktop-bulk' }] });
          return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, bodyBase64: Buffer.from(payload).toString('base64') };
        },
        onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); },
      };

      const states = [];
      const events = [];
      const conn = createDesktopHostConnection(HOST_B, {
        bridge, createTransport, message: k => k, canSend: () => true, protocolVersion: 4, WebSocketCtor: WS,
      });
      conn.onState(s => states.push(s.state));
      conn.subscribe(frame => events.push(frame));
      await settle();

      const ws = sockets[0];
      t.ok('デスクトップの口はプロキシの /ws へトークン付きでつなぐ', ws.url === `ws://127.0.0.1:52001/ws?token=secret-${HOST_B}`);
      ws.open();
      // version・build が画面と違っても protocolVersion が合えば ready（リロードしない）
      ws.receive({ kind: 'ready', protocolVersion: 4, version: '0.1.0-other', build: 'other-build', hostInstance: 'inst-b', homeDir: '/home/b' });
      t.ok('protocolVersion が合えば ready になり、ready フレームは subscribe へ漏らさない',
        conn.state === 'ready' && conn.connected && conn.ready.hostInstance === 'inst-b' && events.length === 0);

      // bulk 応答が bridge.http 経由で取れる
      const bulkId = 'a'.repeat(32);
      const histP = conn.request('loadSession', { sessionId: 's1' }, { bulk: true });
      const sent = ws.sent.at(-1);
      ws.receive({ kind: 'response', id: sent.id, ok: true, bulk: `/bulk/${bulkId}` });
      const hist = await histP;
      t.ok('デスクトップの口で /bulk 応答を main 経由の HTTP で読める',
        hist.messages[0].text === 'from-desktop-bulk' && httpCalls.at(-1)?.req.path === `/bulk/${bulkId}`);

      // 通常のイベントは subscribe に届く
      ws.receive({ kind: 'event', event: { type: 'text.delta', sessionId: 's1', delta: 'hi' } });
      t.ok('command 以外のイベントは subscribe へ届く', events.length === 1 && events[0].event.delta === 'hi');

      // 端末の取り消し（revoked）で no-access になり止まる
      for (const fn of statusListeners) fn({ hostId: HOST_B, status: { state: 'revoked' } });
      t.ok('revoked 通知で no-access になり切断される', conn.state === 'no-access' && !conn.connected);

      conn.close();
      t.ok('close で bridge.close(hostId) を呼ぶ', closeCalls.includes(HOST_B));
    }

    // ワークスペースの券の線が reapprove で止まったあと共有の線へ移ったときは、埋め込みの口を開き直す
    {
      const { FakeWebSocket: WS, sockets } = createFakeWsFactory();
      const statusListeners = new Set();
      let opens = 0;
      const bridge = {
        async open(hostId) {
          opens++;
          return { ok: true, hostId, url: `http://127.0.0.1:52003/?token=t-${opens}`, status: { state: 'connected' } };
        },
        async http() { return { ok: false }; },
        onStatus(fn) { statusListeners.add(fn); return () => statusListeners.delete(fn); },
      };
      const conn = createDesktopHostConnection(HOST_PC1, {
        bridge, createTransport, message: k => k, canSend: () => true, protocolVersion: 4, WebSocketCtor: WS,
      });
      await settle();
      sockets[0].open();
      sockets[0].receive({ kind: 'ready', protocolVersion: 4 });
      for (const fn of statusListeners) fn({ hostId: HOST_PC1, status: { state: 'reapprove' } });
      t.ok('reapprove で埋め込みの口は no-access で止まる', conn.state === 'no-access' && conn.reason === 'reapprove' && !conn.connected);
      const before = opens;
      for (const fn of statusListeners) fn({ hostId: HOST_PC1, status: { state: 'connecting', migrated: true } });
      await settle();
      t.ok('共有の線への移行で埋め込みの口を開き直す', opens === before + 1 && sockets.length === 2 && conn.state === 'connecting',
        JSON.stringify({ opens, sockets: sockets.length, state: conn.state }));
      sockets.at(-1).open();
      sockets.at(-1).receive({ kind: 'ready', protocolVersion: 4 });
      t.ok('開き直した口は共有の線で ready に戻る', conn.state === 'ready' && conn.connected);
      conn.close();
    }

    // GET/HEAD は端末内プロキシから直接 stream で読み（base64・36 MiB の橋を通らない）、Range・500,000,000 バイトの長さを保つ
    {
      const { default: nodeHttp } = await import('node:http');
      const seen = [];
      const FULL = 500_000_000;
      const proxy = nodeHttp.createServer((req, res) => {
        seen.push({ method: req.method, url: req.url, range: req.headers.range });
        const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
        if (m) {
          const [begin, end] = [Number(m[1]), Number(m[2])];
          res.writeHead(206, { 'content-range': `bytes ${begin}-${end}/${FULL}`, 'content-length': end - begin + 1 });
          return res.end(Buffer.alloc(end - begin + 1, 98));
        }
        res.writeHead(200, { 'content-length': FULL });
        if (req.method === 'HEAD') return res.end();
        res.end(Buffer.alloc(4, 97)); // 長さの申告だけ 500,000,000 で、本体は読まれなくてよい
      });
      await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
      const port = proxy.address().port;
      const { FakeWebSocket: WS } = createFakeWsFactory();
      let httpBridgeCalls = 0;
      const conn = createDesktopHostConnection(HOST_B, {
        bridge: {
          async open(id) { return { ok: true, hostId: id, url: `http://127.0.0.1:${port}/?token=tok-direct`, status: { state: 'connected' } }; },
          async http() { httpBridgeCalls++; return { ok: false }; },
        },
        createTransport, message: k => k, canSend: () => true, protocolVersion: 4, WebSocketCtor: WS,
      });
      try {
        await settle();
        const head = await conn.http('/present-body?sessionId=s&id=a', { method: 'HEAD' });
        t.ok('HEAD は端末内プロキシへ直接届き、500,000,000 バイトの長さが保たれる',
          head.status === 200 && head.headers.get('content-length') === String(FULL) && seen.at(-1).method === 'HEAD' &&
          seen.at(-1).url.includes('token=tok-direct') && httpBridgeCalls === 0);
        const part = await conn.http('/present-body?sessionId=s&id=a', { headers: { range: `bytes=${FULL - 8}-${FULL - 1}` } });
        const partBytes = new Uint8Array(await part.arrayBuffer());
        t.ok('Range は 206 と Content-Range のまま、必要な分だけ返る',
          part.status === 206 && part.headers.get('content-range') === `bytes ${FULL - 8}-${FULL - 1}/${FULL}` && partBytes.length === 8 && httpBridgeCalls === 0);
        const whole = await conn.http('/present-body?sessionId=s&id=a');
        t.ok('本文は Response の stream のまま渡り、読み始める前に全量を集めない', whole.status === 200 && whole.body != null && httpBridgeCalls === 0);
        await whole.body.cancel().catch(() => {});
        t.ok('原本の口だけ <img>/<a> が直接読める URL を持つ',
          conn.mediaUrl('/present-body?sessionId=s&id=a') === `http://127.0.0.1:${port}/present-body?sessionId=s&id=a&token=tok-direct` &&
          conn.mediaUrl('/file-preview?path=a') === null && conn.mediaUrl('//evil.example/present-body?x=1') === null);
        await conn.http('/api/x', { method: 'POST', body: '{}' }).catch(() => null);
        t.ok('GET/HEAD 以外は直接読まず、従来の main の橋を通る', httpBridgeCalls === 1 && !seen.some(s => s.method === 'POST'));
      } finally {
        conn.close();
        proxy.closeAllConnections?.();
        await new Promise(resolve => proxy.close(resolve));
      }
    }

    // protocolVersion 不一致 → update-required
    {
      const { FakeWebSocket: WS, sockets } = createFakeWsFactory();
      const conn = createDesktopHostConnection(HOST_OLD, {
        bridge: { async open(id) { return { ok: true, hostId: id, url: 'http://127.0.0.1:52002/?token=t', status: { state: 'connected' } }; }, async http() { return { ok: false }; } },
        createTransport, message: k => k, canSend: () => true, protocolVersion: 4, WebSocketCtor: WS,
      });
      await settle();
      sockets[0].open();
      sockets[0].receive({ kind: 'ready', protocolVersion: 3, version: '0.1.0' });
      t.ok('protocolVersion 不一致は update-required になり切断される', conn.state === 'update-required' && !conn.connected);
      conn.close();
    }

    // ---------------------------------------------------------------- 2. createHostConnections (desktop) & capabilities & hostStartup
    {
      const { FakeWebSocket: WS, sockets } = createFakeWsFactory();
      const localSent = [];
      const local = {
        connected: true,
        generation: 1,
        ready: { protocolVersion: 4, hostInstance: 'inst-local' },
        request(command, args) {
          localSent.push({ command, args });
          if (command === 'hostCapabilities') return Promise.resolve({ hostName: 'LocalPC', osActions: true, features: { childHosts: true } });
          return Promise.resolve({ ok: true, from: 'local', command, args });
        },
        subscribe: () => () => {},
        subscribeStatus: () => () => {},
      };
      const hostConnections = createHostConnections({
        localHostId: OWN,
        local,
        desktop: {
          create: hostId => createDesktopHostConnection(hostId, {
            bridge: {
              async open(id) { return { ok: true, hostId: id, url: `http://127.0.0.1:52010/?token=tok`, status: { state: 'connected' } }; },
              async http(_id, req) { return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, bodyBase64: Buffer.from(JSON.stringify({ preview: req.path })).toString('base64') }; },
            },
            createTransport, message: k => k, canSend: () => true, protocolVersion: 4, WebSocketCtor: WS,
          }),
        },
      });
      const localConn = hostConnections.hostConnection(OWN);
      const remoteConn = hostConnections.hostConnection(HOST_B);
      const emptyErr = (() => { try { hostConnections.hostConnection(''); return null; } catch (e) { return e; } })();
      t.ok('自分のホストの実 ID の口は own、宛先の無い口は張らず NO_HOST で失敗する（手元へ倒さない）',
        localConn.kind === 'own' && emptyErr?.code === NO_HOST && !hostConnections.openHosts().includes('local'));
      await settle();
      sockets[0].open();
      sockets[0].receive({ kind: 'ready', protocolVersion: 4, hostInstance: 'inst-b', homeDir: '/home/b' });
      await settle();
      // hostCapabilities の自動取得へ応答
      const capReq = sockets[0].sent.find(m => m.command === 'hostCapabilities');
      sockets[0].receive({ kind: 'response', id: capReq.id, ok: true, result: { hostName: 'RemotePC', osActions: false, features: { childHosts: true } } });
      await settle();

      t.ok('desktop の口が ready になり、ローカルとは別の capabilities を持つ',
        remoteConn.kind === 'desktop' && remoteConn.state === HOST_READY
        && remoteConn.capabilities?.hostName === 'RemotePC'
        && localConn.capabilities?.hostName === 'LocalPC');

      // createHostStartupOperations がホストごとに能力を保持する
      const startup = createHostStartupOperations({ request: local.request, transport: local, hostConnections, ownHostId: () => OWN });
      let localApplied = null;
      await startup.hostCapabilities(c => { localApplied = c; }, OWN);
      t.ok('hostStartup はローカルと別ホストの能力を独立に返す',
        localApplied?.hostName === 'LocalPC'
        && startup.capabilitiesFor(OWN)?.hostName === 'LocalPC'
        && startup.capabilitiesFor(HOST_B)?.hostName === 'RemotePC');

      // http が desktop の口から取れる
      const preview = await remoteConn.http('/file-preview?path=notes.md');
      t.ok('hostConnection.http が desktop の口の HTTP 橋を通る', preview.status === 200 && preview.json().preview === '/file-preview?path=notes.md');

      hostConnections.closeAll();
    }

    // ---------------------------------------------------------------- 3. resolveConversation (contract §2)
    {
      const known = new Set([HOST_B, HOST_OFF]);
      const states = { [OWN]: 'ready', [HOST_B]: 'ready', [HOST_OFF]: 'offline' };
      const ctx = { localHostId: OWN, knownHosts: known, stateOf: id => states[id] };
      t.ok('既知のホストで ready → open',
        resolveConversation({ hostId: HOST_B, sessionId: 's1' }, ctx).kind === 'open');
      const own = resolveConversation({ hostId: OWN, sessionId: 's1' }, ctx);
      t.ok('自分のホストの実 ID は既知の一覧に無くても開け、実 ID のまま返す（別名へ写さない）',
        own.kind === 'open' && own.hostId === OWN);
      t.ok('\'local\' はもう手元の別名ではなく、知らないホストとして not-found',
        resolveConversation({ hostId: 'local', sessionId: 's1' }, ctx).kind === 'not-found');
      t.ok('知らないホスト（鍵作り直し後の古い鍵等）→ not-found（探して回らない）',
        resolveConversation({ hostId: HOST_UNKNOWN, sessionId: 's1' }, ctx).kind === 'not-found');
      const noHostErr = (() => { try { resolveConversation({ sessionId: 's1' }, ctx); return null; } catch (e) { return e; } })();
      t.ok('hostId 無しの古いリンク → issuerHostId、それも無ければ手元へ倒さず NO_HOST で失敗する',
        resolveConversation({ sessionId: 's1' }, { ...ctx, issuerHostId: HOST_B }).hostId === HOST_B
        && noHostErr?.code === NO_HOST);
      const unavail = resolveConversation({ hostId: HOST_OFF, sessionId: 's1' }, ctx);
      t.ok('知っているホストだが offline → unavailable（8 分類付き）',
        unavail.kind === 'unavailable' && unavail.hostId === HOST_OFF && unavail.state === 'offline');
    }

    // ---------------------------------------------------------------- 4. createHistoryApprovals（ホスト分離）
    {
      const changed = [];
      const approvals = createHistoryApprovals({ ownHostId: () => OWN, onChange: (ev, hostId) => changed.push({ hostId, rev: ev.revision }) });
      approvals.connectHost(OWN, 'inst-local');
      approvals.connectHost(HOST_B, 'inst-b');
      approvals.apply({ type: 'waitingCards', hostInstance: 'inst-local', revision: 1, cards: [{ id: 'perm-local', sessionId: 'same-sid', tool: 'Bash' }] }, OWN);
      approvals.apply({ type: 'waitingCards', hostInstance: 'inst-b', revision: 1, cards: [{ id: 'perm-remote', sessionId: 'same-sid', tool: 'Write' }] }, HOST_B);
      t.ok('両ホストの waitingCards が互いを消さずに保持される',
        approvals.cards.has('perm-local') && approvals.cards.has('perm-remote')
        && approvals.isReady(OWN) && approvals.isReady(HOST_B));
      t.ok('hostOf と forSession(sid, hostId) で同名 sessionId でもホストごとに分離される（自分のホストも実 ID で返す）',
        approvals.hostOf('perm-local') === OWN && approvals.hostOf('perm-remote') === HOST_B
        && approvals.forSession('same-sid', OWN).map(c => c.id).join() === 'perm-local'
        && approvals.forSession('same-sid', HOST_B).map(c => c.id).join() === 'perm-remote'
        && changed.map(c => c.hostId).join() === `${OWN},${HOST_B}`);
      // ローカル側で承認が解決しても、host-b の承認カードは残る
      approvals.apply({ type: 'waitingCards', hostInstance: 'inst-local', revision: 2, cards: [], resolutions: [{ id: 'perm-local', by: 'user', allow: true }] }, OWN);
      t.ok('片方のホストの更新で別ホストの承認カードは消えない',
        !approvals.cards.has('perm-local') && approvals.cards.has('perm-remote'));
    }

    // ---------------------------------------------------------------- 5. createHostRouter（会話の開始・切替・承認・取り消し・同名衝突・非 ready 拒否・HTTP）
    {
      const localCalls = [];
      const remoteCalls = [];
      let remoteState = 'ready';
      let cloudState = 'cloud-stopped';
      let cloudWoke = 0;

      const remoteConn = {
        hostId: HOST_B, kind: 'desktop', generation: 7,
        get state() { return remoteState; },
        command: async (command, args) => {
          remoteCalls.push({ command, args });
          if (command === 'newSession') return { sessionId: 'remote-s1', session: { id: 'remote-s1' } };
          return { ok: true, host: HOST_B, command, args };
        },
        http: async (path) => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          bytes: new TextEncoder().encode(JSON.stringify({ from: HOST_B, path })),
        }),
      };
      const cloudConn = {
        hostId: HOST_CLOUD, kind: 'base', generation: 2,
        get state() { return cloudState; },
        async wake() { cloudWoke += 1; cloudState = 'ready'; },
        command: async (command, args) => {
          remoteCalls.push({ host: HOST_CLOUD, command, args });
          if (command === 'newSession') return { sessionId: 'cloud-s1' };
          return { ok: true };
        },
      };
      const offlineConn = { hostId: HOST_OFF, kind: 'desktop', state: 'offline', generation: 1, command: () => Promise.reject(new Error('should not call')) };

      const connections = {
        hostConnection(id) {
          if (id === HOST_B) return remoteConn;
          if (id === HOST_CLOUD) return cloudConn;
          if (id === HOST_OFF) return offlineConn;
          return { hostId: id, kind: 'none', state: 'error', generation: 0 };
        },
      };
      const router = createHostRouter({
        localHostId: () => OWN,
        localRequestHost: async (command, args) => { localCalls.push({ command, args }); return { ok: true, host: 'local', command, args }; },
        hostConnections: connections,
        localGeneration: () => 3,
        fetch: async (path) => ({ ok: true, status: 200, json: async () => ({ from: 'local', path }) }),
      });

      // 非ローカルホストで会話を始める（sourceSessionId がローカルのものなら引き継がない）
      router.setCurrent(OWN, 'local-src');
      const created = await router.requestHost('newSession', { hostId: HOST_B, cwd: '/work/b', sourceSessionId: 'local-src' });
      t.ok('非ローカルホストでの会話開始はそのホストの口へ送られ、ローカルに中継せず、別ホストの sourceSessionId を落とす',
        created.sessionId === 'remote-s1' && localCalls.length === 0
        && remoteCalls.at(-1).command === 'newSession'
        && !('hostId' in remoteCalls.at(-1).args)
        && remoteCalls.at(-1).args.sourceSessionId === null);

      // 非 ready のホストで会話を始めようとしたら 8 分類で失敗し、黙ってローカルへ送らない
      const errOff = await router.requestHost('newSession', { hostId: HOST_OFF, cwd: '/x' }).then(() => null, e => e);
      t.ok('offline ホストでの会話開始は offline の失敗を返し、ローカルへフォールバックしない',
        errOff?.hostId === HOST_OFF && errOff?.state === 'offline' && localCalls.length === 0);

      // cloud-stopped のホストへ送ると先に wake() してから newSession を送る
      const cloudCreated = await router.requestHost('newSession', { hostId: HOST_CLOUD, cwd: '/cloud' });
      t.ok('cloud-stopped のホストは送る前に wake() して会話を始める', cloudWoke === 1 && cloudCreated.sessionId === 'cloud-s1');

      // (hostId, sessionId) を開くと loadSession・sendMessage・abort・messageAction・承認・HTTP がそのホストへ届く
      router.setCurrent(HOST_B, 'remote-s1');
      await router.requestHost('loadSession', { sessionId: 'remote-s1' });
      await router.requestHost('sendMessage', { sessionId: 'remote-s1', prompt: 'hello' });
      await router.requestHost('messageAction', { sessionId: 'remote-s1', messageId: 'm1', action: 'cancel' });
      await router.requestHost('abort', { sessionId: 'remote-s1' });
      router.recordEvent(HOST_B, { type: 'waitingCards', cards: [{ id: 'p-99', sessionId: 'remote-s1', secretRequest: { requestId: 'sec-9' } }] });
      await router.requestHost('resolvePermission', { id: 'p-99', allow: true });
      await router.requestHost('invoke', { op: 'secrets.answerRequest', args: { requestId: 'sec-9', value: 'ok' } });
      const httpRes = await router.fetchForSession('remote-s1', '/file-preview?path=README.md');
      const httpJson = await httpRes.json();
      t.ok('履歴・送信・取り消し・中断・承認・秘密回答・HTTP プレビューがすべて host-b の口を通り、ローカルには 1 件も届かない',
        localCalls.length === 0
        && ['loadSession', 'sendMessage', 'messageAction', 'abort', 'resolvePermission', 'invoke'].every(c => remoteCalls.some(r => r.command === c))
        && httpJson.from === HOST_B && httpJson.path === '/file-preview?path=README.md');
      // 会話の分からない添付（チャンネルの投稿の画像など）も、ホストを指して同じ口から取れる
      const hostRes = await router.fetchForHost(HOST_B, '/local-file?path=a.png&sessionId=remote-s1');
      const hostJson = await hostRes.json();
      t.ok('fetchForHost はホストを指して、その口の HTTP を通る（手元には届かない）',
        localCalls.length === 0 && hostJson.from === HOST_B && hostJson.path === '/local-file?path=a.png&sessionId=remote-s1');

      // 同じ sessionId が 2 台のホストにある場合でも混線しない
      router.setCurrent(HOST_B, 'shared-sid');
      router.recordEvent(OWN, { type: 'text.delta', sessionId: 'shared-sid', delta: 'from-local' });
      t.ok('別ホストから同名 sessionId のイベントが届いても現在開いているホストを上書きせず、matchesCurrent は false',
        router.hostOfSession('shared-sid') === HOST_B
        && router.matchesCurrent(HOST_B, 'shared-sid') === true
        && router.matchesCurrent(OWN, 'shared-sid') === false);
      await router.requestHost('sendMessage', { sessionId: 'shared-sid', prompt: 'to-b' });
      t.ok('同名 sessionId への送信も現在開いている host-b へ届く',
        localCalls.length === 0 && remoteCalls.at(-1).args.prompt === 'to-b');

      // 宛先の分からない会話・ホストのものを書く操作は、手元（自分のホスト）へ倒さず NO_HOST で失敗する
      const unknownSession = (() => { try { router.hostOfSession('never-seen'); return null; } catch (e) { return e; } })();
      const unknownSend = await router.requestHost('sendMessage', { sessionId: 'never-seen', prompt: 'x' }).then(() => null, e => e);
      const unroutedWrite = await router.requestHost('worktreeDiscard', { path: '/w' }).then(() => null, e => e);
      const unroutedOp = await router.requestHost('invoke', { op: 'brain.wakeCancel', args: {} }).then(() => null, e => e);
      t.ok('知らない会話・宛先の無いホストのものを書く操作は NO_HOST で失敗し、手元にもほかのホストにも送らない',
        unknownSession?.code === NO_HOST && unknownSend?.code === NO_HOST && unroutedWrite?.code === NO_HOST && unroutedOp?.code === NO_HOST
        && router.knownHostOfSession('never-seen') === null
        && localCalls.length === 0 && remoteCalls.at(-1).args.prompt === 'to-b',
        JSON.stringify({ unknownSession: unknownSession?.code, unknownSend: unknownSend?.code, unroutedWrite: unroutedWrite?.code, unroutedOp: unroutedOp?.code }));
    }

    // 自分のホストの会話は登録せず、ownHasSession（自分の一覧）で持ち主が分かる。hello 前（自分の ID が空）は NO_HOST
    {
      const calls = [];
      let own = '';
      const router = createHostRouter({
        localHostId: () => own,
        ownHasSession: id => id === 's-own',
        localRequestHost: async (command, args) => { calls.push({ command, args }); return { ok: true }; },
        hostConnections: { hostConnection: id => ({ hostId: id, kind: 'none', state: 'error', generation: 0 }) },
      });
      const beforeHello = await router.requestHost('sendMessage', { sessionId: 's-own', prompt: 'x' }).then(() => null, e => e);
      const settingsBefore = await router.requestHost('listSessions', {}).then(() => null, e => e);
      t.ok('hello 前（自分の ID が分からない）は、自分の一覧にある会話も宛先無しの操作も NO_HOST で失敗し、送らない',
        beforeHello?.code === NO_HOST && settingsBefore?.code === NO_HOST && calls.length === 0 && router.currentHostId === null);
      own = 'cloud:new';
      t.ok('クラウドを起動していないブラウザー版の仮の ID は、今のホストとして返さない（脇が鍵にすると NO_HOST で描画が落ちる）',
        router.currentHostId === null);
      own = OWN;
      await router.requestHost('sendMessage', { sessionId: 's-own', prompt: 'y' });
      t.ok('hello の後は、自分の一覧にある会話は自分のホストの実 ID に解決して手元の口へ送る',
        router.hostOfSession('s-own') === OWN && router.knownHostOfSession('s-own') === OWN && router.currentHostId === OWN
        && calls.length === 1 && calls[0].args.prompt === 'y');
      router.noteSessionHost('s-own', HOST_B);
      const dupOwn = await router.requestHost('sendMessage', { sessionId: 's-own', prompt: 'z' }).then(() => null, e => e);
      t.ok('自分の一覧にある会話と同じ id をほかのホストも持てば、どちらへも送らず ambiguous-id',
        dupOwn?.code === 'ambiguous-id' && dupOwn.hosts.join() === `${HOST_B},${OWN}` && calls.length === 1);
      const setEmpty = (() => { try { router.setCurrent('', 's1'); return null; } catch (e) { return e; } })();
      t.ok('setCurrent に空の宛先を渡すと NO_HOST（手元へ倒さない）', setEmpty?.code === NO_HOST);
    }

    // ---------------------------------------------------------------- 6. createWorkspacePlace（口が ready で canOpen=true）
    {
      let remoteState = 'connecting';
      let onStateFn = null;
      let repaints = 0;
      const connections = {
        hasTransport: () => true,
        hostStateIfOpen: id => (id === OWN ? 'ready' : remoteState),
        hostConnection: id => (id === OWN
          ? { state: 'ready', capabilities: {}, request: async () => ({}) }
          : {
              get state() { return remoteState; },
              ready: { homeDir: '/home/remote-b' },
              capabilities: {},
              onState(fn) { onStateFn = fn; return () => {}; },
              request: async () => ({}),
            }),
      };
      let cwd = '/home/local';
      const place = createWorkspacePlace({
        connections,
        localHost: () => ({ id: OWN, name: 'Local' }),
        remoteHosts: () => ({ [HOST_B]: { name: 'Remote B', online: true } }),
        getCwd: () => cwd,
        setCwd: next => { cwd = next; },
        repaint: () => { repaints += 1; },
      });
      await place.refresh();
      t.ok('接続前は ready でないため host-b はまだ開けない', place.place().hosts.find(h => h.id === HOST_B)?.available === false);
      remoteState = 'ready';
      onStateFn?.('ready');
      t.ok('口が ready になると canOpen が true になりメインに選べる',
        repaints >= 1 && place.place().hosts.find(h => h.id === HOST_B)?.available === true);
      place.selectMain(HOST_B);
      t.ok('メインに選ぶとフォルダー面が利用可能になり、リモートホストの homeDir に切り替わる',
        place.mainHostId === HOST_B && place.place().folderUnavailable === false && cwd === '/home/remote-b');
    }

    // ブラウザーで初めて選ぶ PC は、選択してから接続と承認を始める。
    {
      const pc = { id: HOST_PC1, kind: 'pc', status: 'ready' };
      let report;
      let approvals = 0;
      const plus = {
        connected: true, request: async () => ({}),
        openConnection(id, { onState }) {
          report = (state, code) => onState({ state, ...(code && { code }) });
          return { approve() { approvals++; }, request: async () => ({}), ready: { homeDir: '/pc' } };
        },
      };
      const connections = createHostConnections({ localHostId: OWN, local: plus, plus });
      let cwd = '/cloud';
      const place = createWorkspacePlace({
        connections, browser: true, localHost: () => ({ id: OWN, cloud: true }), plusHosts: () => [pc],
        getCwd: () => cwd, setCwd: path => { cwd = path; }, repaint() {},
      });
      const row = () => place.place().hosts.find(h => h.id === pc.id);
      await place.refresh();
      t.ok('接続履歴のないオンラインの PC を選べる', row()?.available === true);
      t.ok('一覧を開いただけでは接続も承認依頼もしない', !report && approvals === 0);
      place.selectMain(pc.id);
      t.ok('選んで接続を始めてもメインはまだ変えない', report && place.mainHostId === OWN);
      t.ok('接続を待つ間は文字の案内を出さず、行の接続中の印に任せる', row().state === 'connecting' && !row().note, row().note);
      report('approval-required');
      report('approval-waiting');
      await place.refresh();
      place.selectMain(pc.id);
      t.ok('承認待ちの案内を表示する', row().status === hostStatusText('approval-required'));
      t.ok('確認コードが届く前は、コード無しで許可待ちを出す', row().note?.includes('許可を待っています') && !/\d{4}/.test(row().note), row().note);
      report('approval-waiting', '4821');
      t.ok('確認コードが届いたら、その PC の行に出す', row().note?.includes('確認コード 4821'), row().note);
      t.ok('承認依頼は一度だけで、承認待ちの間は元のメインのまま',
        approvals === 1 && row().state === 'approval-required' && place.mainHostId === OWN && cwd === '/cloud');
      report('ready');
      t.ok('接続後に PC とそのホームへ切り替える', place.mainHostId === pc.id && cwd === '/pc');
      t.ok('切り替わったら案内は消える', !row().note);
      place.selectMain(OWN);
      report('connecting');
      place.selectMain(pc.id);
      report('access-denied');
      t.ok('拒否された PC は選べず元のメインを保つ',
        !row().available && row().state === 'no-access' && place.mainHostId === OWN);
      t.ok('つなげなかった理由を、その PC の行に残す（黙って消さない）', row().note?.includes('つなげませんでした'), row().note);
      report('ready');
      t.ok('失敗した選択を後から反映しない', place.mainHostId === OWN);
    }

    // PC で許可されなかったとき・待つ間に PC がオフラインになったときは、理由を行に出す
    {
      const pc = { id: HOST_PC1, kind: 'pc', status: 'ready' };
      let report;
      const plus = {
        connected: true, request: async () => ({}),
        openConnection(id, { onState }) {
          report = (state, code) => onState({ state, ...(code && { code }) });
          return { approve() {}, request: async () => ({}), ready: { homeDir: '/pc' } };
        },
      };
      const connections = createHostConnections({ localHostId: OWN, local: plus, plus });
      const place = createWorkspacePlace({
        connections, browser: true, localHost: () => ({ id: OWN, cloud: true }), plusHosts: () => [pc],
        getCwd: () => '/cloud', setCwd() {}, repaint() {},
      });
      const row = () => place.place().hosts.find(h => h.id === pc.id);
      await place.refresh();
      place.selectMain(pc.id);
      report('approval-waiting', '7305');
      t.ok('許可待ちの確認コードが行に出る', row().note?.includes('7305'), row().note);
      report('approval-required');
      t.ok('PC で許可されなかったら、その旨を行に出す', row().note?.includes('許可されませんでした') && place.mainHostId === OWN, row().note);
      place.selectMain(pc.id);
      t.ok('もう一度選ぶと、前の案内を消して待ち直す', row().note?.includes('許可を待っています'), row().note);
      pc.status = 'offline';
      report('connecting');
      t.ok('待つ間にオフラインになった PC は選べず、理由を出す', row().available === false && row().note?.includes('つなげませんでした'), row().note);
    }

    // ---------------------------------------------------------------- 7. Plus の土台は実 ID の 1 行（手元の別名を持たない）・mainFixed
    // Plus のブラウザーでは、自分のホスト＝土台のクラウド（cloud1）
    setOwnHostSource(() => HOST_CLOUD1);
    try {
      const cloud = { id: HOST_CLOUD1, name: 'Cloud', kind: 'cloud', status: 'ready' };
      const pc = { id: HOST_PC1, name: 'PC One', kind: 'pc', status: 'online', approved: true };
      let current = '';
      const hostOf = new Map();   // 会話 ID -> ホスト（ルーターが知っている出所。手元も土台の実 ID）
      const conn = { state: 'ready', capabilities: {}, request: async () => ({}), onState() { return () => {}; } };
      const connections = {
        hasTransport: () => true,
        hostStateIfOpen: id => (id === HOST_PC1 ? 'ready' : 'ready'),
        hostConnection: () => conn,
      };
      let cwd = '/srv/work';
      const place = createWorkspacePlace({
        connections,
        localHost: () => ({ id: cloud.id, name: cloud.name }),
        plusHosts: () => [cloud, pc],
        sessionId: () => current,
        sessionHost: id => hostOf.get(id) ?? null,
        mainFixed: () => current !== '' && hostOf.has(current),
        getCwd: () => cwd,
        setCwd: next => { cwd = next; },
        repaint: () => {},
      });
      const shown = place.place();
      t.ok('土台のクラウドは実 ID の 1 行だけ（手元の別名の行を足さない）',
        shown.hosts.filter(h => h.id === HOST_CLOUD1).length === 1 && !shown.hosts.some(h => h.id === 'local') && shown.hosts.length === 2);
      t.ok('メインも画面の外へ渡す鍵も土台の実 ID（手元の別名へ写さない）',
        shown.mainHostId === HOST_CLOUD1 && place.mainHostId === HOST_CLOUD1 && shown.localHostId === HOST_CLOUD1);
      t.ok('最初の実行まではメインを選べる', shown.mainFixed === false);
      place.selectMain(HOST_PC1);
      t.ok('始まる前なら別のホストをメインに変えられる', place.mainHostId === HOST_PC1);
      // 別の PC（pc1）にある会話を開く。手元の一覧に無くても、ルーターが知っていれば固定する
      hostOf.set('s-remote', HOST_PC1);
      hostOf.set('s-local', HOST_CLOUD1);
      current = 's-remote';
      t.ok('別の PC の会話を開くと、メインはその PC（エラーにならない）', place.mainHostId === HOST_PC1 && place.place().mainHostId === HOST_PC1);
      t.ok('別の PC の会話は mainFixed が立つ', place.place().mainFixed === true);
      place.selectMain(HOST_CLOUD1);
      t.ok('別の PC の会話でメインを手元へ変えようとしても断る', place.mainHostId === HOST_PC1 && cwd === '/srv/work');
      current = 's-local';
      t.ok('手元の会話へ移ると、メインは手元（土台の実 ID）', place.mainHostId === HOST_CLOUD1 && place.place().mainHostId === HOST_CLOUD1);
      current = 's-remote';
      t.ok('別の PC の会話へ戻っても、メインはその PC のまま（保存した値が捨てられて手元へ戻らない）', place.mainHostId === HOST_PC1);
      t.ok('メインが別の PC のとき、チップは PC の名前', place.chipText().startsWith('PC One'), place.chipText());
      current = 's-local';
      t.ok('メインが手元のとき、チップは「この PC」（土台の実 ID の名前ではない）', place.chipText().startsWith('この PC') && !place.chipText().includes('Cloud'), place.chipText());
      current = '';
      t.ok('新しい会話の欄（会話なし）に戻ると、また選べる（メインは手元から始め直す）', place.place().mainFixed === false && place.mainHostId === HOST_CLOUD1);

      // 口の入れ物: 土台の実 ID の口は手元の口（own）で、1 つだけ
      const status = { state: 'ready', host: { id: HOST_CLOUD1 } };
      const plus = { status, hosts: [cloud], connected: true, request: async () => ({}), subscribe: () => () => {}, subscribeStatus: () => () => {} };
      const hosts = createHostConnections({ localHostId: () => plus.status.host?.id ?? '', local: plus, plus });
      const baseConn = hosts.hostConnection(HOST_CLOUD1);
      t.ok('Plus のブラウザーでは土台の実 ID の口が手元の口（own）で、同じ ID は同じ口',
        baseConn.kind === 'own' && hosts.hostConnection(HOST_CLOUD1) === baseConn && hosts.openHosts().join() === HOST_CLOUD1);
      hosts.closeAll();
    } finally {
      setOwnHostSource(() => OWN);
    }

    // ---------------------------------------------------------------- 8. ほかのホストのホスト全体のイベントは手元の画面へ渡さない
    {
      const { onRemoteHostMessage } = await import('../../web/client-wire/hosts.mjs');
      const { app } = await import('../../web/client-app.mjs');
      const seen = [];
      const recorded = [];
      const taskHosts = [];
      const prevApp = { ...app };
      Object.assign(app, {
        onEvent: (ev, replay, host) => { seen.push({ type: ev.type, sessionId: ev.sessionId, host }); },
        hostRouter: { recordEvent: (host, ev) => recorded.push({ host, type: ev.type }), currentHostId: OWN },
        approvals: { apply: () => false },
        taskIndex: { update: (rows, host) => taskHosts.push(host) },
        cards: { receiveTaskSettings: (ev, host) => taskHosts.push(host) },
        state: { current: null, runningIds: new Set() },
        sys: () => {},
      });
      try {
        const hostWide = ['prefs', 'remoteStatus', 'remotePairing', 'plusStatus', 'usageChanged', 'apiKeysChanged', 'settingsChanged', 'mcpAuth', 'claudeLogin', 'inbox'];
        for (const type of hostWide) onRemoteHostMessage(HOST_PC_B, { kind: 'event', event: { type, locale: 'en', model: 'x' } });
        t.ok('ほかのホストの会話 ID の無いイベント（prefs・remotePairing・plusStatus・usageChanged ほか）は手元の onEvent へ渡さない', seen.length === 0, JSON.stringify(seen));
        t.ok('渡さなくても、出所の記録（recordEvent）は全部のイベントで取る', recorded.length === hostWide.length);
        onRemoteHostMessage(HOST_PC_B, { kind: 'event', event: { type: 'text.delta', sessionId: 's1', text: 'hi' } });
        t.ok('会話のイベント（sessionId あり）は届いたホストの出所を付けて渡す', seen.length === 1 && seen[0].type === 'text.delta' && seen[0].host === HOST_PC_B, JSON.stringify(seen));
        onRemoteHostMessage(HOST_PC_B, { kind: 'event', event: { type: 'sessionsChanged', sessionId: 's1' } });
        t.ok('sessionsChanged は会話 ID があっても渡さない（手元の一覧を上書きしない）', seen.length === 1);

        // ほかのホストの running のターン行から、会話ごとの印（開始時刻）を覚える（中断の確かめが開いた時の応答を覚えるのに使う）
        const { createHostActivity } = await import('../../web/host-activity.mjs');
        app.hostActivity = createHostActivity();
        const turns = (host = HOST_PC_B) => app.hostActivity.forHost(host).work.turns;
        const receive = rows => onRemoteHostMessage(HOST_PC_B, { kind: 'event', event: { type: 'running', turns: rows } });
        receive([{ sessionId: 'r1', startedAt: 'T1' }, { sessionId: 'r2', startedAt: 'T2' }]);
        t.ok('応答の開始時刻は通知元のホストに残る', turns().length === 2 && turns()[1].startedAt === 'T2');
        receive([{ sessionId: 'r1', startedAt: 'T3' }]);
        t.ok('次の応答に替わり、終わった会話は消える', turns().length === 1 && turns()[0].startedAt === 'T3');
        app.hostActivity.setRunning(HOST_PC_C, { turns: [{ sessionId: 'r1', startedAt: 'X' }] });
        receive([]);
        t.ok('別のホストの同じ会話番号の印は消さない', turns(HOST_PC_C)[0].startedAt === 'X' && !turns().length);
        receive([{ sessionId: 'r3' }]);
        t.ok('開始時刻が届かなければ印なし', !turns()[0].startedAt);
        onRemoteHostMessage(HOST_CLOUD_ORG, { kind: 'event', event: { type: 'agentTaskChanged', taskId: 'same' } });
        t.ok('実行中の配信と委譲の変更通知は送信元の索引へ渡す', taskHosts.length === 5
          && taskHosts.slice(0, 4).every(host => host === HOST_PC_B) && taskHosts[4] === HOST_CLOUD_ORG);
        t.ok('running は手元の onEvent へ渡さない', seen.length === 1);

        // チャンネル・DM・スレッドの出来事は会話の id を持たないが、そのホストの画面を動かす。捨てず hostId を添えて渡す
        // （捨てると、クラウドのチャンネルで bot の返事が、開き直すまで画面に出ない）
        seen.length = 0;
        const channelEvents = ['channelPost', 'channelReaction', 'channelThread', 'channelRead', 'channelsChanged', 'botsChanged', 'botNextActionsChanged'];
        const forwarded = [];
        app.onEvent = (ev, replay, host) => { forwarded.push({ type: ev.type, hostId: ev.hostId, channelId: ev.channelId, host }); };
        for (const type of channelEvents) onRemoteHostMessage(HOST_CLOUD_ORG, { kind: 'event', event: { type, channelId: 'c1', op: 'add', post: { id: 'p1', threadId: 'th1' } } });
        t.ok('ほかのホストのチャンネルの出来事（channelPost・botNextActionsChanged ほか）は捨てず、hostId を添えて onEvent へ渡す',
          forwarded.length === channelEvents.length
          && forwarded.every((ev, i) => ev.type === channelEvents[i] && ev.hostId === HOST_CLOUD_ORG && ev.host === HOST_CLOUD_ORG && ev.channelId === 'c1'),
          JSON.stringify(forwarded));
        forwarded.length = 0;
        for (const type of ['memoryChanged', 'brainChanged', 'todosChanged']) onRemoteHostMessage(HOST_CLOUD_ORG, { kind: 'event', event: { type } });
        t.ok('チャンネルの面を動かさないホスト全体の出来事は、今までどおり渡さない', forwarded.length === 0, JSON.stringify(forwarded));

        // 通知の件数の変化も、そのホストの受信箱・あなた待ちが変わった印。捨てず hostId を添えて渡す
        // （捨てると、組織のクラウドのホストの bot の完了・@ の知らせ・承認待ちが、ブラウザー版の受信箱・あなた待ちへ届かない）
        forwarded.length = 0;
        onRemoteHostMessage(HOST_CLOUD_ORG, { kind: 'event', event: { type: 'notificationsChanged', unread: 1, waiting: 1 } });
        t.ok('ほかのホストの notificationsChanged は捨てず、hostId を添えて onEvent へ渡す',
          forwarded.length === 1 && forwarded[0].type === 'notificationsChanged' && forwarded[0].hostId === HOST_CLOUD_ORG && forwarded[0].host === HOST_CLOUD_ORG, JSON.stringify(forwarded));

        // 受ける側: 見ている面と別のホストの出来事は、開いているスレッド・チャンネルの面へ渡さない（同じチャンネル id でも）
        const { isForeignChannelEvent } = await import('../../web/channels/index.mjs');
        const view = { ownHostId: () => OWN };
        t.ok('手元の面で、手元の出来事（hostId なし・自分の実 ID）は受ける', !isForeignChannelEvent(view, { type: 'channelPost' }, null) && !isForeignChannelEvent(view, { type: 'channelPost', hostId: OWN }, null) && !isForeignChannelEvent(view, { type: 'channelPost' }, OWN));
        t.ok('形式の合わないホストの印は印なしと同じ扱い', !isForeignChannelEvent(view, { type: 'channelPost', hostId: 'local' }, OWN));
        t.ok('クラウドを見ている面で、そのクラウドの出来事は受ける', !isForeignChannelEvent(view, { type: 'channelPost', hostId: HOST_CLOUD_ORG }, HOST_CLOUD_ORG));
        t.ok('クラウドを見ている面で、手元・別のホストの出来事は渡さない', isForeignChannelEvent(view, { type: 'channelPost' }, HOST_CLOUD_ORG) && isForeignChannelEvent(view, { type: 'channelPost', hostId: HOST_PC_B }, HOST_CLOUD_ORG));
        t.ok('手元の面で、クラウドの出来事は渡さない', isForeignChannelEvent(view, { type: 'channelPost', hostId: HOST_CLOUD_ORG }, null));
        t.ok('チャンネルの出来事でないもの（permission など）は見分けない', !isForeignChannelEvent(view, { type: 'permission', hostId: HOST_CLOUD_ORG }, null));
      } finally {
        for (const key of Object.keys(app)) delete app[key];
        Object.assign(app, prevApp);
      }
    }

    // ---------------------------------------------------------------- 9. 承認・秘密・shell の id は (hostId, id) の組で持つ（後のホストが先のホストの id を奪わない）
    {
      const sent = [];
      const conn = hostId => ({ hostId, kind: 'desktop', state: 'ready', generation: 1, command: async (command, args) => { sent.push({ hostId, command, args }); return { ok: true }; } });
      const conns = { [HOST_A]: conn(HOST_A), [HOST_B]: conn(HOST_B) };
      const local = [];
      const router = createHostRouter({
        localHostId: () => OWN,
        localRequestHost: async (command, args) => { local.push({ command, args }); return { ok: true }; },
        hostConnections: { hostConnection: id => conns[id] },
      });
      router.recordEvent(OWN, { type: 'waitingCards', cards: [{ id: 'dup-perm', sessionId: 's-l', secretRequest: { requestId: 'dup-sec' } }, { id: 'only-local' }] });
      router.recordEvent(HOST_A, { type: 'permission', id: 'only-a', sessionId: 's-a' });
      t.ok('持ち主が 1 つの承認は、そのホストへ届く（自分のホストも別のホストも）',
        router.hostForRequest('resolvePermission', { id: 'only-local' }) === OWN
        && router.hostForRequest('resolvePermission', { id: 'only-a' }) === HOST_A);
      // host-a が自分のホストと同じ id を名乗る
      router.recordEvent(HOST_A, { type: 'waitingCards', cards: [{ id: 'dup-perm', sessionId: 's-a', secretRequest: { requestId: 'dup-sec' } }] });
      const approveErr = await router.requestHost('resolvePermission', { id: 'dup-perm', allow: true }).then(() => null, e => e);
      t.ok('同じ承認 id を 2 つのホストが持つと、どちらへも送らず ambiguous-id で断る（後に名乗ったホストへ渡さない）',
        approveErr?.code === 'ambiguous-id' && approveErr.hosts.join() === `${OWN},${HOST_A}` && local.length === 0 && sent.length === 0);
      const secretErr = await router.requestHost('invoke', { op: 'secrets.answerRequest', args: { requestId: 'dup-sec', value: 'x' } }).then(() => null, e => e);
      t.ok('同じ秘密の依頼 id も、どちらのホストへも送らず断る', secretErr?.code === 'ambiguous-id' && local.length === 0 && sent.length === 0);
      t.ok('持ち主の決まる別の承認は、衝突があっても影響を受けない',
        router.hostForRequest('resolvePermission', { id: 'only-local' }) === OWN && router.hostForRequest('resolvePermission', { id: 'only-a' }) === HOST_A);
      await router.requestHost('resolvePermission', { id: 'dup-perm', allow: true, hostId: HOST_A });
      t.ok('hostId を明示すれば、衝突している id でもそのホストへ送れる（hostId は送る内容から外す）',
        sent.length === 1 && sent[0].hostId === HOST_A && !('hostId' in sent[0].args));
      t.ok('知らない id は、自分のホストを開いている間は今のホスト（自分のホストの実 ID）', router.hostForRequest('resolvePermission', { id: 'unknown' }) === OWN);

      // shell の runId は呼び出し側が決められる。今のホストが持っていればそれ、無ければ断る
      router.recordEvent(OWN, { type: 'shell.started', runId: 'build', sessionId: 's-l' });
      router.recordEvent(HOST_A, { type: 'shell.started', runId: 'build', sessionId: 's-a' });
      router.recordEvent(HOST_A, { type: 'shell.started', runId: 'only-a-run', sessionId: 's-a' });
      router.recordEvent(HOST_B, { type: 'shell.started', runId: 'b-run', sessionId: 's-b' });
      router.recordEvent(OWN, { type: 'shell.started', runId: 'b-run', sessionId: 's-l' });
      router.setCurrent(HOST_A, 's-a');
      t.ok('shell の runId が衝突したとき、今のホストが持っていればそのホストへ止めを送る',
        router.hostForRequest('stopShell', { runId: 'build' }) === HOST_A && router.hostForRequest('stopShell', { runId: 'only-a-run' }) === HOST_A);
      const stopErr = await router.requestHost('stopShell', { runId: 'b-run' }).then(() => null, e => e);
      t.ok('今のホストが持たない衝突した runId は、どちらへも送らず断る', stopErr?.code === 'ambiguous-id');

      // 同じ sessionId が 2 つのホストにある場合: 開いている間は今のホスト、別の会話へ移った後は hostId なしで黙って片方へ振らない
      router.recordEvent(OWN, { type: 'text.delta', sessionId: 'dup-s', delta: 'from-local' });
      router.recordEvent(HOST_A, { type: 'text.delta', sessionId: 'dup-s', delta: 'from-a' });
      router.setCurrent(OWN, 'dup-s');
      t.ok('同じ sessionId が 2 ホストにあっても、現在開いている会話は currentHostId を返す', router.hostOfSession('dup-s') === OWN && router.currentHostId === OWN);
      router.setCurrent(OWN, 'other-s');
      const dupSendErr = await router.requestHost('sendMessage', { sessionId: 'dup-s', prompt: 'x' }).then(() => null, e => e);
      const dupFetchErr = await router.fetchForSession('dup-s', '/file-preview?path=a.txt').then(() => null, e => e);
      t.ok('別の会話に移ったあと、2 ホストが持つ sessionId へ hostId なしで送ろうとすると ambiguous-id で断る',
        dupSendErr?.code === 'ambiguous-id' && dupFetchErr?.code === 'ambiguous-id' && router.knownHostOfSession('dup-s') === null);
      await router.requestHost('sendMessage', { sessionId: 'dup-s', hostId: HOST_A, prompt: 'explicit' });
      t.ok('hostId を明示すれば、衝突した sessionId でも指定のホストへ送れる', sent.at(-1)?.hostId === HOST_A && sent.at(-1)?.args?.prompt === 'explicit');
    }

    // ---------------------------------------------------------------- 10. createHistoryApprovals は同じ id を別のホストが持っても差し替え・先着選びをしない
    {
      const approvals = createHistoryApprovals({ ownHostId: () => OWN });
      approvals.connectHost(OWN, 'inst-local');
      approvals.connectHost(HOST_B, 'inst-b');
      approvals.apply({ type: 'waitingCards', hostInstance: 'inst-local', revision: 1, cards: [{ id: 'dup', sessionId: 's-l', tool: 'Bash' }] }, OWN);
      approvals.apply({ type: 'waitingCards', hostInstance: 'inst-b', revision: 1, cards: [{ id: 'dup', sessionId: 's-b', tool: 'Write' }, { id: 'b-only', sessionId: 's-b' }] }, HOST_B);
      t.ok('同じ id の承認を後のホストが持っても、先のホストのカードを差し替えない',
        approvals.cards.get('dup')?.tool === 'Bash' && approvals.cards.has('b-only'));
      t.ok('hostsOf は持ち主をすべて返し、hostOf は決まらない id では null（先に見つけたホストを選ばない）',
        approvals.hostsOf('dup').join() === `${OWN},${HOST_B}` && approvals.hostOf('dup') === null
        && approvals.hostOf('b-only') === HOST_B && approvals.hostOf('nothing') === null);
      t.ok('forSession(sid, hostId) は衝突した id でもホストごとに分かれる',
        approvals.forSession('s-b', HOST_B).filter(c => c.id === 'dup').map(c => c.tool).join() === 'Write'
        && approvals.forSession('s-l', OWN).map(c => c.tool).join() === 'Bash');
    }

    // ---------------------------------------------------------------- 11. cloud-stopped の newSession は wake() のあと ready を待つ（上限つき）
    {
      function cloud({ wakeTo, afterMs = null, finalState = 'ready' }) {
        const listeners = new Set();
        const sent = [];
        const c = {
          hostId: 'cloudxzzzzzzzzzzzzzznwevlo', kind: 'base', generation: 1, state: 'cloud-stopped', wakes: 0,
          onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
          async wake() {
            c.wakes += 1;
            c.state = wakeTo;
            for (const fn of [...listeners]) fn(c.state);
            if (afterMs !== null) setTimeout(() => { c.state = finalState; for (const fn of [...listeners]) fn(c.state); }, afterMs);
          },
          command: async (command, args) => { sent.push({ command, args }); return { sessionId: 'cloud-new' }; },
        };
        return { c, sent, listeners };
      }
      const route = (c, limit) => createHostRouter({
        localRequestHost: async () => ({}), hostConnections: { hostConnection: () => c }, wakeReadyLimitMs: limit,
      });

      // wake() が返った時点ではまだ cloud-stopped（起動の途中）。あとで ready になる
      const slow = cloud({ wakeTo: 'cloud-stopped', afterMs: 20 });
      const made = await route(slow.c, 1000).requestHost('newSession', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo', cwd: '/c' });
      t.ok('wake() が返った時点で ready でなくても、ready になるのを待ってから会話を始める',
        made.sessionId === 'cloud-new' && slow.sent.length === 1 && slow.c.wakes === 1 && slow.listeners.size === 0);

      // 上限を過ぎても ready にならない: そのときの状態で失敗し、送らない
      const stuck = cloud({ wakeTo: 'connecting' });
      const stuckErr = await route(stuck.c, 30).requestHost('newSession', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo', cwd: '/c' }).then(() => null, e => e);
      t.ok('上限まで ready にならなければ、そのときの状態の失敗を返し、newSession は送らない（購読も外す）',
        stuckErr?.hostId === 'cloudxzzzzzzzzzzzzzznwevlo' && stuckErr?.state === 'connecting' && stuck.sent.length === 0 && stuck.listeners.size === 0);

      // 起動に失敗した（offline など）ときは上限を待たずに失敗する
      const dead = cloud({ wakeTo: 'cloud-stopped', afterMs: 5, finalState: 'offline' });
      const started = Date.now();
      const deadErr = await route(dead.c, 5000).requestHost('newSession', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo', cwd: '/c' }).then(() => null, e => e);
      t.ok('起動が offline で終わったら、上限を待たずに offline の失敗を返す',
        deadErr?.state === 'offline' && dead.sent.length === 0 && Date.now() - started < 2000 && dead.listeners.size === 0);

      // 既に ready のときは待たない
      const ready = cloud({ wakeTo: 'ready' });
      const quick = await route(ready.c, 5000).requestHost('newSession', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo', cwd: '/c' });
      t.ok('wake() で直ちに ready になるときは、待たずに送る', quick.sessionId === 'cloud-new' && ready.listeners.size === 0);

      // チャンネルの投稿も、止まったクラウドを起こしてから届ける（チャットの送信と同じ）。見る・開く・一覧は起こさない
      for (const op of ['channels.post', 'channels.resend', 'channels.branchThread']) {
        const posting = cloud({ wakeTo: 'ready' });
        await route(posting.c, 1000).requestHost('invoke', { op, hostId: 'cloudxzzzzzzzzzzzzzznwevlo', args: { channelId: 'c1', text: 'hi' } });
        t.ok(`${op} は止まったクラウドを 1 回起こしてから届ける`, posting.c.wakes === 1 && posting.sent.length === 1 && posting.sent[0].args.op === op, JSON.stringify({ wakes: posting.c.wakes, sent: posting.sent.length }));
      }
      for (const [command, args] of [
        ['invoke', { op: 'channels.read', hostId: 'cloudxzzzzzzzzzzzzzznwevlo', args: { channelId: 'c1' } }],
        ['invoke', { op: 'channels.list', hostId: 'cloudxzzzzzzzzzzzzzznwevlo', args: {} }],
        ['invoke', { op: 'channels.markRead', hostId: 'cloudxzzzzzzzzzzzzzznwevlo', args: { channelId: 'c1', at: 1 } }],
        ['loadSession', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo', sessionId: 's1' }],
        ['listSessions', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo' }],
      ]) {
        const quiet = cloud({ wakeTo: 'ready' });
        await route(quiet.c, 1000).requestHost(command, args).catch(() => {});
        t.ok(`${args.op ?? command} は止まったクラウドを起こさない（見る・開く・一覧では起こさない）`, quiet.c.wakes === 0, `wakes=${quiet.c.wakes}`);
      }
    }

    // ---------------------------------------------------------------- 11b. a wake that takes 31 seconds still delivers (fake clock)
    {
      function slowCloud(limit) {
        const listeners = new Set();
        const sent = [];
        const timers = [];
        const c = { state: 'cloud-stopped', wakes: 0,
          onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
          async wake() { c.wakes += 1; },
          command: async (command, args) => { sent.push({ command, args }); return { sessionId: 'cloud-new' }; } };
        const setTimer = (fn, ms) => { const entry = { fn, ms, cleared: false }; timers.push(entry); return entry; };
        const clearTimer = entry => { if (entry) entry.cleared = true; };
        const now = () => 0;
        const router = limit === undefined
          ? createHostRouter({ localRequestHost: async () => ({}), hostConnections: { hostConnection: () => c }, setTimer, clearTimer, now })
          : createHostRouter({ localRequestHost: async () => ({}), hostConnections: { hostConnection: () => c }, wakeReadyLimitMs: limit, setTimer, clearTimer, now });
        return { c, sent, timers, router,
          readyAfter() { c.state = 'ready'; for (const fn of [...listeners]) fn('ready'); },
          expire() { for (const entry of timers) if (!entry.cleared) entry.fn(); } };
      }
      const tick = () => new Promise(resolve => setTimeout(resolve, 0));

      const long = slowCloud();
      const pending = long.router.requestHost('newSession', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo', cwd: '/c' });
      await tick();
      const timer = long.timers.find(entry => !entry.cleared);
      t.ok('the wake wait is 210 seconds (the desktop main process 180 seconds plus 30 seconds to connect)', timer?.ms === 210000);
      long.readyAfter();
      const made = await pending;
      t.ok('a wake that takes 31 seconds still delivers the message after the host is ready',
        made.sessionId === 'cloud-new' && long.c.wakes === 1 && long.sent.length === 1);

      // The old 30 second limit gives up before a 31 second wake, which is what this change fixes
      const short = slowCloud(30000);
      const failing = short.router.requestHost('newSession', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo', cwd: '/c' }).then(() => null, e => e);
      await tick();
      short.expire();
      const error = await failing;
      short.readyAfter();
      t.ok('with the old 30 second limit a 31 second wake fails and the message is not sent',
        error?.hostId === 'cloudxzzzzzzzzzzzzzznwevlo' && short.sent.length === 0);
    }
    // ---------------------------------------------------------------- 11c. the start wait is one 210 second budget counted from the send (fake clock)
    {
      const S = 1000;
      const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
      function rig(c) {
        const clock = { t: 0, timers: [] };
        const setTimer = (fn, ms) => { const entry = { fn, at: clock.t + ms, cleared: false, fired: false }; clock.timers.push(entry); return entry; };
        const clearTimer = entry => { if (entry) entry.cleared = true; };
        async function advanceTo(ms) {
          for (;;) {
            const due = clock.timers.filter(e => !e.cleared && !e.fired && e.at <= ms).sort((a, b) => a.at - b.at)[0];
            if (!due) break;
            due.fired = true; clock.t = due.at; due.fn(); await flush();
          }
          clock.t = ms; await flush();
        }
        const router = createHostRouter({
          localRequestHost: async () => ({}), hostConnections: { hostConnection: () => c },
          setTimer, clearTimer, now: () => clock.t,
        });
        const send = () => {
          const o = { done: false, error: null, result: null };
          o.promise = router.requestHost('newSession', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo', cwd: '/c' }).then(v => { o.done = true; o.result = v; }, e => { o.done = true; o.error = e; });
          return o;
        };
        return { advanceTo, send };
      }
      function stoppedCloud({ kind = 'base', state = 'cloud-stopped' } = {}) {
        const listeners = new Set();
        const c = {
          hostId: 'cloudxzzzzzzzzzzzzzznwevlo', kind, cloud: true, state, generation: 1, wakes: 0, sent: [], wakeDone: [],
          onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
          wake() { c.wakes += 1; return new Promise(resolve => c.wakeDone.push(resolve)); },
          command: async (command) => { c.sent.push(command); return { sessionId: 'cloud-new' }; },
          become(next) { c.state = next; for (const fn of [...listeners]) fn(next); },
        };
        return c;
      }

      // wake() が 150 秒かかり、そのあと ready にならない: 待ちは送りから 210 秒で終わる（wake の後にもう 210 秒を足さない）
      {
        const c = stoppedCloud(); const r = rig(c);
        const s = r.send(); await flush();
        await r.advanceTo(150 * S); c.wakeDone[0](true); await flush();
        await r.advanceTo(210 * S - 100);
        t.ok('a wake that returns at 150 seconds and never gets ready is still waiting just before 210 seconds', !s.done);
        await r.advanceTo(210 * S); await flush();
        t.ok('the wait ends 210 seconds after the send (not 210 seconds after wake returned); nothing is sent',
          s.done && s.error?.hostId === 'cloudxzzzzzzzzzzzzzznwevlo' && s.error?.state === 'cloud-stopped' && c.sent.length === 0, JSON.stringify({ done: s.done, state: s.error?.state }));
      }

      // wake() が返ってこない: 210 秒で失敗にし、あとで ready になっても自動では送らない（下書きは呼び出し側に残る）
      {
        const c = stoppedCloud(); const r = rig(c);
        const s = r.send(); await flush();
        await r.advanceTo(210 * S - 100);
        const early = s.done;
        await r.advanceTo(210 * S); await flush();
        c.wakeDone[0](true); c.become('ready'); await flush();
        t.ok('a wake that never returns fails at 210 seconds, and a later ready does not send it by itself',
          !early && s.done && s.error?.hostId === 'cloudxzzzzzzzzzzzzzznwevlo' && c.sent.length === 0 && c.wakes === 1, JSON.stringify({ early, sent: c.sent.length, wakes: c.wakes }));
      }

      // 92・97・145・180・209 秒で ready になれば、1 回だけ届く。210 秒を過ぎた ready では届かない
      for (const readyAt of [92, 97, 145, 180, 209]) {
        const c = stoppedCloud(); const r = rig(c);
        const s = r.send(); await flush();
        await r.advanceTo(readyAt * S); c.wakeDone[0](true); await flush();
        c.become('ready'); await flush(); await flush();
        await r.advanceTo(400 * S);
        t.ok(`ready at ${readyAt} seconds delivers the message exactly once`, s.result?.sessionId === 'cloud-new' && c.sent.length === 1 && c.wakes === 1, JSON.stringify({ sent: c.sent.length, wakes: c.wakes }));
      }
      {
        const c = stoppedCloud(); const r = rig(c);
        const s = r.send(); await flush();
        await r.advanceTo(211 * S); await flush();
        c.become('ready'); await flush(); await r.advanceTo(400 * S);
        t.ok('ready at 211 seconds is too late: the send failed and is not delivered afterwards', s.error?.state === 'cloud-stopped' && c.sent.length === 0);
      }

      // つなぎ直し（connecting → cloud-stopped）でも、上限を足し直さない
      {
        const c = stoppedCloud({ kind: 'desktop', state: 'connecting' }); const r = rig(c);
        const s = r.send(); await flush();
        await r.advanceTo(100 * S); c.become('cloud-stopped'); await flush();
        await r.advanceTo(120 * S); c.wakeDone[0](true); await flush();
        await r.advanceTo(210 * S - 100);
        const early = s.done;
        await r.advanceTo(210 * S); await flush();
        t.ok('a reconnect that falls back to cloud-stopped at 100 seconds shares the same 210 seconds (one wake, no new budget)',
          !early && s.done && s.error?.state === 'cloud-stopped' && c.wakes === 1 && c.sent.length === 0, JSON.stringify({ early, wakes: c.wakes }));
      }

      // ブラウザーのほかの人のクラウド（peer の口）も、起動の途中の connecting が cloud-stopped に落ちたら、起こして待つ
      {
        const c = stoppedCloud({ kind: 'peer', state: 'connecting' }); const r = rig(c);
        const s = r.send(); await flush();
        await r.advanceTo(5 * S); c.become('cloud-stopped'); await flush();
        await r.advanceTo(10 * S); c.wakeDone[0](true); await flush();
        c.become('ready'); await flush(); await flush();
        await r.advanceTo(400 * S);
        t.ok('a shared cloud connection that falls from connecting to cloud-stopped is woken once and the message is delivered',
          s.result?.sessionId === 'cloud-new' && c.wakes === 1 && c.sent.length === 1, JSON.stringify({ wakes: c.wakes, sent: c.sent.length, error: s.error?.state }));
      }

      // 複数のタブ（同じ口への送りが重なる）: あとの送りも最初の送りから数える。ready になれば、それぞれ 1 回だけ届く
      {
        const c = stoppedCloud(); const r = rig(c);
        const first = r.send(); await flush();
        await r.advanceTo(100 * S);
        const second = r.send(); await flush();
        await r.advanceTo(210 * S); await flush();
        t.ok('a second send that joins at 100 seconds still ends at 210 seconds from the first send',
          first.error?.state === 'cloud-stopped' && second.error?.state === 'cloud-stopped' && c.sent.length === 0);
      }
      {
        const c = stoppedCloud(); const r = rig(c);
        const first = r.send(); await flush();
        await r.advanceTo(100 * S);
        const second = r.send(); await flush();
        await r.advanceTo(150 * S); for (const done of c.wakeDone) done(true);
        c.become('ready'); await flush(); await flush();
        t.ok('two overlapping sends are each delivered exactly once when the host becomes ready', c.sent.length === 2 && first.result && second.result);
      }
      // 期限が過ぎたあとの新しい送りは、新しい 210 秒を持つ（前の送りの終わりで数え始めが消える）
      {
        const c = stoppedCloud(); const r = rig(c);
        const first = r.send(); await flush();
        await r.advanceTo(210 * S); await flush();
        const next = r.send(); await flush();
        await r.advanceTo(300 * S); c.wakeDone.at(-1)(true); c.become('ready'); await flush(); await flush();
        t.ok('a new send after the first one gave up gets its own wait', next.result?.sessionId === 'cloud-new' && c.sent.length === 1);
      }
    }

    // ---------------------------------------------------------------- 12. 子のホストの ID は画面でも相手でも同じ実 ID（手元の別名へ写し合わない）
    {
      const savedByHost = new Map();
      const sentOps = [];
      const hostBConn = {
        state: 'ready',
        capabilities: { hostId: HOST_B, features: { childHosts: true } },
        readCapabilities: async () => ({ hostId: HOST_B, features: { childHosts: true } }),
        request: async (op, args) => {
          sentOps.push({ op, args });
          if (op === 'sessions.setChildHosts') {
            savedByHost.set(args.sessionId, args.hosts);
            return { sessionId: args.sessionId, hosts: args.hosts };
          }
          if (op === 'sessions.childHosts') {
            return { sessionId: args.sessionId, hosts: savedByHost.get(args.sessionId) ?? null };
          }
          return {};
        },
        onState: () => () => {},
      };
      const localConn = {
        state: 'ready',
        capabilities: { hostId: OWN, features: { childHosts: true } },
        readCapabilities: async () => ({ hostId: OWN, features: { childHosts: true } }),
        request: async () => ({}),
        onState: () => () => {},
      };
      let sid = 'remote-s1';
      const makePlace = () => createWorkspacePlace({
        connections: {
          hasTransport: () => true,
          hostStateIfOpen: () => 'ready',
          hostConnection: (id) => (id === HOST_B ? hostBConn : localConn),
        },
        localHost: () => ({ id: OWN, name: 'This PC' }),
        ownHostId: () => OWN,
        remoteHosts: () => ({ [HOST_B]: { name: 'Host B', online: true }, 'hostczzzzzzzzzzzzzzbt5w52p': { name: 'Host C', online: true } }),
        sessionId: () => sid,
        sessionHost: (id) => (id ? HOST_B : null),
        mainFixed: () => sid !== '',
        getCwd: () => '/work/b',
        setCwd: () => {},
        repaint: () => {},
      });

      const place1 = makePlace();
      const ownJson = JSON.stringify([OWN]);
      savedByHost.set('remote-s1', [OWN, 'hostczzzzzzzzzzzzzzbt5w52p', HOST_B]);
      await place1.refresh();
      t.ok('別ホストから読んだ子のホストは、手元の実 ID をそのまま画面の行 ID に使い、相手自身の ID は除く',
        JSON.stringify(place1.childHostIds) === JSON.stringify([OWN, 'hostczzzzzzzzzzzzzzbt5w52p']), JSON.stringify(place1.childHostIds));

      place1.toggleChild('hostczzzzzzzzzzzzzzbt5w52p', false);
      await place1.settle('remote-s1');
      t.ok('別ホストへ送るとき、手元は実 ID のまま送り、画面も同じ実 ID を保つ',
        JSON.stringify(savedByHost.get('remote-s1')) === ownJson && JSON.stringify(place1.childHostIds) === ownJson,
        JSON.stringify({ saved: savedByHost.get('remote-s1'), ui: place1.childHostIds }));

      // 新規作成でメインを別ホスト・子に手元を選んだ場合も、手元の実 ID を送る
      sid = '';
      const place2 = makePlace();
      place2.selectMain(HOST_B);
      place2.toggleChild(OWN, true);
      await place2.applyNewSession('remote-new-1', [OWN], { hostId: HOST_B });
      t.ok('新規会話で別ホストをメイン・手元を子に選ぶと、相手にも画面にも手元の実 ID が残る',
        JSON.stringify(savedByHost.get('remote-new-1')) === ownJson && JSON.stringify(place2.place().childHostIds) === ownJson,
        JSON.stringify({ saved: savedByHost.get('remote-new-1'), ui: place2.place().childHostIds }));
    }

    // ---------------------------------------------------------------- 13. 新しい会話の sourceSessionId 引き継ぎ判定は作る先のホスト一致で決める
    {
      const calls = [];
      const hostB = {
        hostId: HOST_B, kind: 'desktop', state: 'ready', generation: 1,
        command: async (command, args) => { calls.push({ target: HOST_B, command, args }); return { sessionId: 'b-new' }; },
      };
      const router = createHostRouter({
        localHostId: () => OWN,
        localRequestHost: async (command, args) => { calls.push({ target: 'local', command, args }); return { sessionId: 'l-new' }; },
        hostConnections: { hostConnection: (id) => (id === HOST_B ? hostB : { hostId: id, kind: 'none', state: 'error', generation: 0 }) },
      });
      router.setCurrent(OWN, 'local-src');
      router.noteSessionHost('remote-src', HOST_B);

      await router.requestHost('newSession', { hostId: HOST_B, cwd: '/b', sourceSessionId: 'local-src' });
      await router.requestHost('newSession', { cwd: '/a', sourceSessionId: 'remote-src' });
      await router.requestHost('newSession', { hostId: HOST_B, cwd: '/b', sourceSessionId: 'remote-src' });

      t.ok('異なるホストの sourceSessionId は手元←→host-b のどちら向きでも落とし、同じホストのときだけ残す',
        calls[0].args.sourceSessionId === null
        && calls[1].target === 'local' && calls[1].args.sourceSessionId === null
        && calls[2].args.sourceSessionId === 'remote-src',
        JSON.stringify(calls));
      t.ok('keepsSourceSession も host-router と同じ結果になる（異ホストは false、同ホストは true、宛先が空なら false）',
        keepsSourceSession('local-src', HOST_B, { sessionHost: router.knownHostOfSession }) === false
        && keepsSourceSession('remote-src', OWN, { sessionHost: router.knownHostOfSession }) === false
        && keepsSourceSession('remote-src', HOST_B, { sessionHost: router.knownHostOfSession }) === true
        && keepsSourceSession('local-src', OWN, { sessionHost: router.knownHostOfSession }) === true
        && keepsSourceSession('local-src', '', { sessionHost: router.knownHostOfSession }) === false);
    }

    // ---------------------------------------------------------------- 14. U-4-3 チャンネル操作の invoke 振り分け・op 引数 hostId の保持・承認/秘密/shell の別ホスト迂回防止
    {
      const localCalls = [];
      const remoteCalls = [];
      const makeConn = (id) => ({
        hostId: id, kind: 'desktop', state: 'ready', generation: 1,
        command: async (command, args) => { remoteCalls.push({ hostId: id, command, args }); return { ok: true, host: id }; },
      });
      const conns = { [HOST_A]: makeConn(HOST_A), [HOST_B]: makeConn(HOST_B) };
      const router = createHostRouter({
        localHostId: () => OWN,
        localRequestHost: async (command, args) => { localCalls.push({ command, args }); return { ok: true, host: 'local' }; },
        hostConnections: { hostConnection: (id) => conns[id] ?? { hostId: id, kind: 'none', state: 'error', generation: 0 } },
      });
      const actions = createChannelActions(router.requestHost);

      // ほかのホストのチャンネル操作（invokeOn / setThreadStatus / organizeThreads）はそのホストの口へ届き、hostId は送る引数から外れる
      await actions.invokeOn(HOST_B, 'channels.archive', { channelId: 'c1', on: true });
      await actions.setThreadStatus({ channelId: 'c1', threadId: 't1', hostId: HOST_B }, 'done');
      await actions.organizeThreads({ channelId: 'c1', hostId: HOST_B, action: 'createFolder', name: 'A' });
      t.ok('ほかのホストのチャンネル操作（invokeOn / setThreadStatus / organizeThreads）は host-b の口へ届き、手元へ流れず hostId も外れる',
        localCalls.length === 0
        && remoteCalls.length === 3
        && remoteCalls.every((c) => c.hostId === HOST_B && c.command === 'invoke' && !('hostId' in c.args) && !('hostId' in (c.args.args ?? {})))
        && remoteCalls[0].args.op === 'channels.archive' && remoteCalls[0].args.args.channelId === 'c1' && remoteCalls[0].args.args.on === true
        && remoteCalls[1].args.op === 'channels.setThreadStatus' && remoteCalls[1].args.args.threadId === 't1'
        && remoteCalls[2].args.op === 'channels.organizeThreads' && remoteCalls[2].args.args.name === 'A',
        JSON.stringify({ localCalls, remoteCalls }));

      // 手元のチャンネル操作（hostId なし・空・自分のホストの実 ID）は手元へ届き、hostId は残らない
      localCalls.length = 0;
      remoteCalls.length = 0;
      await actions.invoke('channels.archive', { channelId: 'c-local-1', on: true });
      await actions.invokeOn(null, 'channels.archive', { channelId: 'c-local-2', on: false });
      await actions.invokeOn(OWN, 'channels.archive', { channelId: 'c-local-3', on: true });
      t.ok('手元のチャンネル操作（hostId なし・空・手元の実 ID）は手元へ届き、外側・内側とも hostId を残さない',
        remoteCalls.length === 0
        && localCalls.length === 3
        && localCalls.every((c) => c.command === 'invoke' && !('hostId' in c.args) && !('hostId' in (c.args.args ?? {})))
        && localCalls.map((c) => c.args.args.channelId).join(',') === 'c-local-1,c-local-2,c-local-3',
        JSON.stringify({ localCalls, remoteCalls }));

      // op 自身が正規引数として hostId を持つ手元専用操作（delegation.hostView・plus.syncApprove）は手元へ届き、内側の hostId を壊さない
      localCalls.length = 0;
      remoteCalls.length = 0;
      await router.requestHost('invoke', { op: 'delegation.hostView', args: { taskId: 'ply-task-1', hostId: HOST_B } });
      await router.requestHost('invoke', { op: 'plus.syncApprove', hostId: OWN, args: { hostId: HOST_B, code: '123456' } });
      t.ok('delegation.hostView と plus.syncApprove は内側の args.hostId を保ったまま手元へ届く',
        remoteCalls.length === 0
        && localCalls.length === 2
        && localCalls[0].args.op === 'delegation.hostView' && localCalls[0].args.args.hostId === HOST_B
        && localCalls[1].args.op === 'plus.syncApprove' && localCalls[1].args.args.hostId === HOST_B,
        JSON.stringify({ localCalls, remoteCalls }));

      // サーバー側の op スキーマは .strict() のため、内側に余分な hostId が混ざった channels.archive は INVALID で断られる
      const strictRejected = await opsRegistry.invoke(
        { by: 'human', via: 'ui', local: true },
        'channels.archive',
        { channelId: 'c1', on: true, hostId: HOST_B },
        {},
      );
      t.ok('channels.archive の内側に余分な hostId が残るとサーバーの strict 検査が INVALID で断る',
        strictRejected.ok === false && strictRejected.code === 'INVALID', JSON.stringify(strictRejected));

      // 承認・秘密の回答・shell 停止は、外側や内側の hostId を付けても持ち主以外のホストへ回せない
      localCalls.length = 0;
      remoteCalls.length = 0;
      router.setCurrent(OWN, 's-local');
      router.recordEvent(OWN, {
        type: 'waitingCards',
        cards: [
          { id: 'only-local-perm', sessionId: 's-local', secretRequest: { requestId: 'only-local-sec' } },
          { id: 'dup-perm-2', sessionId: 's-local', secretRequest: { requestId: 'dup-sec-2' } },
        ],
      });
      router.recordEvent(HOST_A, {
        type: 'waitingCards',
        cards: [{ id: 'dup-perm-2', sessionId: 's-a', secretRequest: { requestId: 'dup-sec-2' } }],
      });
      router.recordEvent(HOST_A, { type: 'shell.started', runId: 'run-a-only', sessionId: 's-a' });

      await router.requestHost('resolvePermission', { id: 'only-local-perm', allow: true, hostId: HOST_B });
      await router.requestHost('invoke', { op: 'secrets.answerRequest', hostId: HOST_B, args: { requestId: 'only-local-sec', value: 'top-secret' } });
      await router.requestHost('invoke', { op: 'secrets.answerRequest', args: { requestId: 'only-local-sec', value: 'top-secret', hostId: HOST_B } });
      await router.requestHost('invoke', { op: 'secrets.answerRequest', hostId: HOST_B, args: { requestId: 'unknown-sec', value: 'top-secret' } });
      await router.requestHost('stopShell', { runId: 'run-a-only', hostId: HOST_B });
      const dupPermWrong = await router.requestHost('resolvePermission', { id: 'dup-perm-2', allow: true, hostId: HOST_B }).then(() => null, (e) => e);
      const dupSecWrong = await router.requestHost('invoke', { op: 'secrets.answerRequest', hostId: HOST_B, args: { requestId: 'dup-sec-2', value: 'x' } }).then(() => null, (e) => e);

      t.ok('承認・秘密の回答・shell 停止は、外側や内側の hostId で持ち主以外の host-b へ回せない',
        !remoteCalls.some((c) => c.hostId === HOST_B)
        && localCalls.length === 4
        && localCalls[0].command === 'resolvePermission' && !('hostId' in localCalls[0].args)
        && localCalls[1].command === 'invoke' && localCalls[1].args.op === 'secrets.answerRequest' && !('hostId' in localCalls[1].args)
        && localCalls[2].command === 'invoke' && localCalls[2].args.op === 'secrets.answerRequest'
        && localCalls[3].command === 'invoke' && localCalls[3].args.args.requestId === 'unknown-sec'
        && remoteCalls.length === 1 && remoteCalls[0].hostId === HOST_A && remoteCalls[0].command === 'stopShell' && !('hostId' in remoteCalls[0].args)
        && dupPermWrong?.code === 'ambiguous-id' && dupSecWrong?.code === 'ambiguous-id',
        JSON.stringify({ localCalls, remoteCalls, dupPermWrong: dupPermWrong?.code, dupSecWrong: dupSecWrong?.code }));

      // 報告の 6:
      // 1) 今のホストがほかのホスト（host-b）で、記録の無い承認・秘密の id は送らずに失敗にする（手元にも送らない）
      localCalls.length = 0;
      remoteCalls.length = 0;
      router.setCurrent(HOST_B, 's-b');
      const unknownPermLocalHost = await router.requestHost('resolvePermission', { id: 'unknown-perm-remote', allow: true, hostId: OWN }).then(() => null, (e) => e);
      const unknownPermNoHost = await router.requestHost('resolvePermission', { id: 'unknown-perm-remote', allow: true }).then(() => null, (e) => e);
      const unknownSecNoHost = await router.requestHost('invoke', { op: 'secrets.answerRequest', args: { requestId: 'unknown-sec-remote', value: 'top-secret' } }).then(() => null, (e) => e);
      const unknownSecLocalHost = await router.requestHost('invoke', { op: 'secrets.answerRequest', hostId: OWN, args: { requestId: 'unknown-sec-remote', value: 'top-secret' } }).then(() => null, (e) => e);
      t.ok('今のホストがほかのホスト（host-b）のとき、記録の無い承認・秘密の id は送らずに unknown-id で失敗する',
        unknownPermLocalHost?.code === 'unknown-id'
        && unknownPermNoHost?.code === 'unknown-id'
        && unknownSecNoHost?.code === 'unknown-id'
        && unknownSecLocalHost?.code === 'unknown-id'
        && localCalls.length === 0 && remoteCalls.length === 0,
        JSON.stringify({ unknownPermLocalHost: unknownPermLocalHost?.code, unknownSecNoHost: unknownSecNoHost?.code, localCalls, remoteCalls }));

      // 2) 持ち主が 2 つあり、明示の hostId がその片方のときはそちらへ送る
      localCalls.length = 0;
      remoteCalls.length = 0;
      await router.requestHost('resolvePermission', { id: 'dup-perm-2', allow: true, hostId: HOST_A });
      await router.requestHost('invoke', { op: 'secrets.answerRequest', hostId: HOST_A, args: { requestId: 'dup-sec-2', value: 'secret-a' } });
      await router.requestHost('resolvePermission', { id: 'dup-perm-2', allow: false, hostId: OWN });
      t.ok('持ち主が 2 つある id でも、明示の hostId がその片方ならそのホストへ送り hostId は外す',
        remoteCalls.length === 2
        && remoteCalls[0].hostId === HOST_A && remoteCalls[0].command === 'resolvePermission' && !('hostId' in remoteCalls[0].args)
        && remoteCalls[1].hostId === HOST_A && remoteCalls[1].command === 'invoke' && remoteCalls[1].args.op === 'secrets.answerRequest' && !('hostId' in remoteCalls[1].args)
        && localCalls.length === 1 && localCalls[0].command === 'resolvePermission' && !('hostId' in localCalls[0].args),
        JSON.stringify({ localCalls, remoteCalls }));

      // 3) 承認・秘密の要求の sessionId が別ホスト（手元）の会話でも、持ち主のホスト（host-b）へ送る
      localCalls.length = 0;
      remoteCalls.length = 0;
      router.noteSessionHost('s-local', OWN);
      router.setCurrent(OWN, 's-local');
      router.recordEvent(HOST_B, {
        type: 'waitingCards',
        cards: [{ id: 'perm-on-b', sessionId: 's-b', secretRequest: { requestId: 'sec-on-b' } }],
      });
      await router.requestHost('resolvePermission', { id: 'perm-on-b', allow: true, hostId: OWN, sessionId: 's-local' });
      await router.requestHost('invoke', { op: 'secrets.answerRequest', hostId: OWN, sessionId: 's-local', args: { requestId: 'sec-on-b', sessionId: 's-local', value: 'secret-b' } });
      t.ok('承認・秘密の要求に別ホストの sessionId や hostId が付いていても、持ち主の host-b へ送る',
        localCalls.length === 0
        && remoteCalls.length === 2
        && remoteCalls[0].hostId === HOST_B && remoteCalls[0].command === 'resolvePermission' && !('hostId' in remoteCalls[0].args)
        && remoteCalls[1].hostId === HOST_B && remoteCalls[1].command === 'invoke' && remoteCalls[1].args.op === 'secrets.answerRequest' && !('hostId' in remoteCalls[1].args),
        JSON.stringify({ localCalls, remoteCalls }));

      // remotePcWorkspaces はルーターを通しても pcHostId を失わず、host-b へ宛先を取り違えられない（修正 1）
      localCalls.length = 0;
      remoteCalls.length = 0;
      // 画面は手元の id を付けて呼ぶ（web/ui/data/client-settings.mjs の requestOwn）。宛先が無ければ送らない
      const remoteSettings = createRemoteSettings({ request: (command, args) => router.requestHost(command, { ...args, hostId: OWN }) });
      remoteSettings.event({ type: 'plusStatus', status: { signedIn: true, uid: 'u1' } });
      await remoteSettings.loadPcWorkspaces(HOST_B);
      await remoteSettings.setPcWorkspace(HOST_B, '11111111-1111-4111-8111-111111111111', true);
      remoteSettings.dispose();
      t.ok('remotePcWorkspaces はルーターを通しても手元へ届き、pcHostId を保ち、宛先の hostId は手元の id のまま',
        remoteCalls.length === 0
        && localCalls.length === 2
        && localCalls[0].command === 'remotePcWorkspaces' && localCalls[0].args.pcHostId === HOST_B && localCalls[0].args.hostId === OWN
        && localCalls[1].command === 'remotePcWorkspaces' && localCalls[1].args.pcHostId === HOST_B
        && localCalls[1].args.tenantId === '11111111-1111-4111-8111-111111111111' && localCalls[1].args.enabled === true && localCalls[1].args.hostId === OWN,
        JSON.stringify({ localCalls, remoteCalls }));
    }

    // ---------------------------------------------------------------- 15. 送るときの起こしと待ち（確かめの直すもの 1〜3）
    {
      const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
      const later = (fn, ms = 10) => setTimeout(fn, ms);

      // 15a. ブラウザーの土台が止まったクラウド: 送ると wakeCloud が 1 回だけ走り、ready の後に 1 回だけ届く
      {
        const listeners = new Set();
        const requests = [];
        const plus = {
          status: { state: 'cloud-stopped', host: { id: HOST_CLOUD1, kind: 'cloud' } },
          hosts: [{ id: HOST_CLOUD1, kind: 'cloud', status: 'offline' }],
          ready: null, connected: false, wakes: 0,
          subscribeStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); },
          async wakeCloud() {
            plus.wakes += 1;
            plus.status = { ...plus.status, state: 'cloud-starting' };
            for (const fn of [...listeners]) fn(plus.status);
            later(() => {
              plus.status = { ...plus.status, state: 'ready' };
              plus.hosts = [{ id: HOST_CLOUD1, kind: 'cloud', status: 'ready' }];
              for (const fn of [...listeners]) fn(plus.status);
            });
          },
          async request(command, args) { requests.push({ command, args }); return { sessionId: 'cloud-session' }; },
        };
        const connections = createHostConnections({ localHostId: () => HOST_CLOUD1, local: plus, plus });
        const delivered = [];
        const router = createHostRouter({
          localHostId: () => HOST_CLOUD1,
          localRequestHost: async (command, args) => {
            delivered.push({ command, args, state: connections.hostConnection(HOST_CLOUD1).state });
            return { sessionId: 'cloud-session' };
          },
          hostConnections: connections,
        });
        const base =connections.hostConnection(HOST_CLOUD1);
        t.ok('ブラウザーの土台が止まったクラウドの口は cloud-stopped で、クラウドと分かる',
          base.state === 'cloud-stopped' && base.cloud === true, base.state);
        const made = await router.requestHost('newSession', { cwd: '/c' });
        t.ok('ブラウザーで止まったクラウドへ送ると、wakeCloud は 1 回だけで、ready の後に 1 回だけ届く',
          plus.wakes === 1 && delivered.length === 1 && delivered[0].state === 'ready' && made.sessionId === 'cloud-session',
          JSON.stringify({ wakes: plus.wakes, delivered: delivered.map(d => d.state) }));
        connections.closeAll();
      }

      // 15b2. 起こせなかった（wake が false）ときは、ready を上限まで待たずにすぐ失敗にする
      {
        const listeners = new Set();
        // 待ちのために張った（まだ外していない）タイマーの数。wake() の待ちを切るタイマーは、wake() が返れば外れる
        const armed = new Set();
        const conn = {
          hostId: 'cloudnzzzzzzzzzzzzzzbk2t67', kind: 'base', cloud: true, state: 'cloud-stopped',
          onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
          async wake() { return false; },
          async command() { throw new Error('起こせていないので届けてはいけない'); },
        };
        const router = createHostRouter({
          localRequestHost: async () => ({ ok: true }),
          hostConnections: { hostConnection: () => conn },
          setTimer: (fn, ms) => { const id = setTimeout(fn, ms); armed.add(id); return id; },
          clearTimer: (id) => { armed.delete(id); clearTimeout(id); },
        });
        const error = await router.requestHost('sendMessage', { hostId: 'cloudnzzzzzzzzzzzzzzbk2t67', sessionId: 's1', prompt: 'hi' }).then(() => null, e => e);
        t.ok('起こせなかったクラウドへ送ると、待たずに cloud-stopped の失敗になる',
          error?.state === 'cloud-stopped' && armed.size === 0, JSON.stringify({ state: error?.state, armed: armed.size }));
        for (const id of armed) clearTimeout(id);
      }

      // 15c. 起動の途中（connecting）のクラウドの口へ続きを送る: 起こさず、ready の後に 1 回だけ届く
      {
        const listeners = new Set();
        const sent = [];
        let wakes = 0;
        const conn = {
          hostId: 'cloudxzzzzzzzzzzzzzznwevlo', kind: 'base', cloud: true, state: 'connecting',
          onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
          async wake() { wakes += 1; },
          async command(command, args) { sent.push({ command, args, state: conn.state }); return { ok: true }; },
        };
        const router = createHostRouter({
          localRequestHost: async () => ({ ok: true }),
          hostConnections: { hostConnection: () => conn },
        });
        const pending = router.requestHost('sendMessage', { hostId: 'cloudxzzzzzzzzzzzzzznwevlo', sessionId: 's1', prompt: 'hello' }).then(() => null, e => e);
        await tick();
        t.ok('connecting のクラウドへ送っている間は、まだ届けない',
          sent.length === 0, JSON.stringify({ sent: sent.length }));
        conn.state = 'ready';
        for (const fn of [...listeners]) fn('ready');
        const connectingErr = await pending;
        t.ok('connecting のクラウドの口へ送ると、wake は 0 回で ready の後に 1 回だけ届く',
          connectingErr === null && wakes === 0 && sent.length === 1 && sent[0].state === 'ready',
          JSON.stringify({ wakes, sent: sent.map(s => s.state) }));

        // 待つのはクラウドの口だけ。PC の口は今までどおり、待たずに失敗させる
        const pcConn = {
          hostId: 'pcxzzzzzzzzzzzzzzzzs7k2tmx', kind: 'desktop', cloud: false, state: 'connecting',
          onState() { return () => {}; },
          async command() { throw new Error('should not send'); },
        };
        const pcRouter = createHostRouter({ localRequestHost: async () => ({}), hostConnections: { hostConnection: () => pcConn } });
        const pcErr = await pcRouter.requestHost('sendMessage', { hostId: 'pcxzzzzzzzzzzzzzzzzs7k2tmx', sessionId: 's1', prompt: 'x' }).then(() => null, e => e);
        t.ok('connecting の PC の口は今までどおり待たずに失敗する', pcErr?.state === 'connecting', pcErr?.state);
      }

      // 15d. 止まったクラウドの口へ続きの会話を送る: 1 回だけ起こして待ち、届ける
      {
        const listeners = new Set();
        const sent = [];
        let wakes = 0;
        const conn = {
          hostId: 'cloudyzzzzzzzzzzzzz7oxbkpq', kind: 'desktop', cloud: true, state: 'cloud-stopped',
          onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
          async wake() {
            wakes += 1;
            later(() => { conn.state = 'ready'; for (const fn of [...listeners]) fn('ready'); });
          },
          async command(command, args) { sent.push({ command, args, state: conn.state }); return { ok: true }; },
        };
        const router = createHostRouter({ localRequestHost: async () => ({}), hostConnections: { hostConnection: () => conn } });
        const continueErr = await router.requestHost('sendMessage', { hostId: 'cloudyzzzzzzzzzzzzz7oxbkpq', sessionId: 's1', prompt: 'continue' }).then(() => null, e => e);
        t.ok('止まったクラウドの続きの会話へ送ると、1 回だけ起こして待ち、起動の後に届ける',
          continueErr === null && wakes === 1 && sent.length === 1 && sent[0].state === 'ready' && sent[0].args.prompt === 'continue',
          JSON.stringify({ wakes, sent: sent.map(s => s.state) }));
      }

      // 15e. client-wire/hosts.mjs の配線: クラウドの行へ送っても、入力欄へ「起動しています…」を出さない
      {
        const prevWindow = globalThis.window;
        const prevAddEventListener = globalThis.addEventListener;
        globalThis.window = {};
        globalThis.addEventListener = () => {};
        const { app } = await import('../../web/client-app.mjs');
        const prevApp = { ...app };
        try {
          const listeners = new Set();
          const requests = [];
          const plus = {
            status: { state: 'cloud-stopped', host: { id: HOST_CLOUD1, kind: 'cloud' } },
            hosts: [{ id: HOST_PC1, kind: 'pc', status: 'online', approved: true }, { id: HOST_CLOUD1, kind: 'cloud', status: 'offline' }],
            ready: null, connected: false, wakes: 0,
            subscribeStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); },
            async wakeCloud() {
              plus.wakes += 1;
              plus.status = { ...plus.status, state: 'cloud-starting' };
              for (const fn of [...listeners]) fn(plus.status);
              later(() => {
                plus.status = { ...plus.status, state: 'ready' };
                plus.connected = true;
                plus.hosts = [{ id: HOST_PC1, kind: 'pc', status: 'online', approved: true }, { id: HOST_CLOUD1, kind: 'cloud', status: 'ready' }];
                for (const fn of [...listeners]) fn(plus.status);
              });
            },
            async request(command, args) { requests.push({ command, args, host: plus.status.host?.id }); return { sessionId: 'cloud-session' }; },
          };
          const composer = [];
          Object.assign(app, {
            transport: plus,
            plusHost: plus,
            requestHost: plus.request,
            composerWait: {
              mode: 'idle',
              busy(mode) { composer.push(['busy', mode]); this.mode = mode; },
              idle() { composer.push(['idle']); this.mode = 'idle'; },
            },
            approvals: { isReady: () => true, connectHost() {}, disconnectHost() {} },
            controls: { paint() {} },
            state: { work: { remoteHosts: {} } },
          });
          const { wireHosts } = await import('../../web/client-wire/hosts.mjs');
          wireHosts({ protocolVersion: 4 });
          const made = await app.requestHost('newSession', { hostId: HOST_CLOUD1, cwd: '/c' });
          t.ok('起動待ちを入力欄へ出さない', composer.length === 0, composer.map(c => c.join(':')).join(','));
          t.ok('起こしたクラウドへ 1 回だけ届く',
            plus.wakes === 1 && requests.filter(r => r.command === 'newSession' && r.host === HOST_CLOUD1).length === 1 && made.sessionId === 'cloud-session');
          const settings = createSettingsOperations(app.requestHost);
          const args = { key: 'repoDefaults', scope: 'host' };
          await settings.invoke('settings.get', args);
          await settings.invoke('settings.set', { ...args, value: {} });
          const scoped = requests.filter(r => r.command === 'invoke' && r.args.args?.scope === 'host');
          t.ok('設定の帯の「この PC」は土台のクラウドで読み書きする',
            scoped.map(r => r.args.op).join(',') === 'settings.get,settings.set' && scoped.every(r => r.host === HOST_CLOUD1));
        } finally {
          for (const key of Object.keys(app)) delete app[key];
          Object.assign(app, prevApp);
          globalThis.window = prevWindow;
          globalThis.addEventListener = prevAddEventListener;
          // wireHosts は自分のホストの出どころを差し替える（Plus の土台 cloud1）。後の試験のために戻す
          setOwnHostSource(() => OWN);
        }
      }
    }

    // ---------------------------------------------------------------- 16. 添付・フォルダーの続き（id だけの送り）と画像の取り込みの取り消しは、始めを受けたホストへ
    {
      const localCalls = [];
      const remoteCalls = [];
      const importGate = {};
      const reply = (id, command, args) => {
        if (command === 'attachStart') return { uploadId: args.sessionId ? `att-${args.sessionId}` : `att-new-${id}`, path: `/u/${id}/x.png`, received: 0, chunkBytes: 4 };
        if (command === 'uploadStart') return args.name === 'confirm' ? { needsConfirm: true } : { uploadId: 'fold-same', received: [0], chunkBytes: 4 };
        if (command === 'attachFinish' && args.uploadId === 'att-s-fail') throw Object.assign(new Error('finish failed'), { commandRejected: true });
        if (command === 'attachImport') return new Promise((resolve) => { importGate[args.importId] = () => resolve({ path: `/u/${id}/img.png` }); });
        return { ok: true, host: id };
      };
      const makeConn = (id) => ({
        hostId: id, kind: 'desktop', state: 'ready', generation: 1,
        command: async (command, args) => { remoteCalls.push({ hostId: id, command, args }); return reply(id, command, args); },
      });
      const conns = { [HOST_A]: makeConn(HOST_A), [HOST_B]: makeConn(HOST_B) };
      const router = createHostRouter({
        localHostId: () => OWN,
        localRequestHost: async (command, args) => { localCalls.push({ command, args }); return reply('local', command, args); },
        hostConnections: { hostConnection: (id) => conns[id] ?? { hostId: id, kind: 'none', state: 'error', generation: 0 } },
      });
      const reset = () => { localCalls.length = 0; remoteCalls.length = 0; };
      const hostsOf = () => remoteCalls.map((c) => `${c.hostId}:${c.command}`).concat(localCalls.map((c) => `local:${c.command}`));

      // ほかのホスト（host-b）の会話に貼った画像: 始め・断片・終わりがすべて host-b へ届く（前は断片から先が手元へ行き「送れませんでした」）
      router.setCurrent(HOST_B, 's-b');
      reset();
      const started = await router.requestHost('attachStart', { sessionId: 's-b', name: 'x.png', mime: 'image/png', size: 4 });
      await router.requestHost('attachChunk', { uploadId: started.uploadId, offset: 0, data: 'AAAA' });
      await router.requestHost('attachFinish', { uploadId: started.uploadId });
      t.ok('ほかのホストの会話の添付は、始め・断片・終わりをそのホストへ送り、手元へは送らない',
        localCalls.length === 0 && remoteCalls.length === 3 && remoteCalls.every((c) => c.hostId === HOST_B),
        JSON.stringify(hostsOf()));

      // 終わったら表から消える: 同じ id の続きは、ほかのホストを開いている間は送らずに失敗にする（手元へ黙って送らない）
      reset();
      const afterFinish = await router.requestHost('attachChunk', { uploadId: started.uploadId, offset: 0, data: '' }).then(() => null, (e) => e);
      t.ok('終わった添付の id は表から消え、ほかのホストを開いている間は unknown-id で送らない',
        afterFinish?.code === 'unknown-id' && localCalls.length === 0 && remoteCalls.length === 0,
        JSON.stringify({ code: afterFinish?.code, calls: hostsOf() }));

      // 終わりが失敗したら覚えたまま: 続く取り消しも同じホストへ届き、取り消しのあとは消える
      reset();
      const failing = await router.requestHost('attachStart', { sessionId: 's-fail', hostId: HOST_B, name: 'y.png', size: 4 });
      const finishErr = await router.requestHost('attachFinish', { uploadId: failing.uploadId }).then(() => null, (e) => e);
      await router.requestHost('attachCancel', { uploadId: failing.uploadId });
      const afterCancel = await router.requestHost('attachCancel', { uploadId: failing.uploadId }).then(() => null, (e) => e);
      t.ok('終わりが失敗した添付の取り消しも始めのホストへ届き、取り消しのあとは表から消える',
        finishErr?.message === 'finish failed'
        && remoteCalls.map((c) => `${c.hostId}:${c.command}`).join(',') === `${HOST_B}:attachStart,${HOST_B}:attachFinish,${HOST_B}:attachCancel`
        && localCalls.length === 0 && afterCancel?.code === 'unknown-id',
        JSON.stringify({ calls: hostsOf(), afterCancel: afterCancel?.code }));

      // 新しい会話（sessionId なし）の添付は、明示の hostId のホストへ置き、続きもそのホストへ
      reset();
      const draft = await router.requestHost('attachStart', { sessionId: null, hostId: HOST_A, name: 'z.png', size: 4 });
      await router.requestHost('attachChunk', { uploadId: draft.uploadId, offset: 0, data: 'AAAA' });
      await router.requestHost('attachFinish', { uploadId: draft.uploadId });
      t.ok('新しい会話の添付は、作るホスト（hostId）へ始め・断片・終わりを送り、hostId は送る引数から外す',
        localCalls.length === 0 && remoteCalls.length === 3 && remoteCalls.every((c) => c.hostId === HOST_A && !('hostId' in c.args)),
        JSON.stringify(hostsOf()));

      // 手元で始めた添付は、送っている間にほかのホストへ切り替えても手元へ続ける
      router.setCurrent(OWN, 's-local');
      reset();
      const local = await router.requestHost('attachStart', { sessionId: 's-local', name: 'l.png', size: 4 });
      router.setCurrent(HOST_B, 's-b');
      await router.requestHost('attachChunk', { uploadId: local.uploadId, offset: 0, data: 'AAAA' });
      await router.requestHost('attachFinish', { uploadId: local.uploadId });
      t.ok('手元で始めた添付は、ほかのホストへ切り替えた後の断片・終わりも手元へ送る',
        remoteCalls.length === 0 && localCalls.map((c) => c.command).join(',') === 'attachStart,attachChunk,attachFinish',
        JSON.stringify(hostsOf()));

      // フォルダーも同じ: 始めを受けたホストへ続きを送る。確認待ち（uploadId なし）は覚えない
      reset();
      const folder = await router.requestHost('uploadStart', { hostId: HOST_A, name: 'dir', files: [] });
      await router.requestHost('uploadChunk', { uploadId: folder.uploadId, file: 0, offset: 0, data: 'AAAA' });
      await router.requestHost('uploadFinish', { uploadId: folder.uploadId });
      await router.requestHost('uploadStart', { hostId: HOST_A, name: 'confirm', files: [] });
      t.ok('フォルダーの断片・終わりは始めを受けたホストへ送る',
        localCalls.length === 0 && remoteCalls.length === 4 && remoteCalls.every((c) => c.hostId === HOST_A),
        JSON.stringify(hostsOf()));

      // フォルダーの uploadId は中身から決まる。同じ id を別のホストで始め直したら、最後に始めたホストへ続きを送る（どちらかに迷って止まらない）
      reset();
      await router.requestHost('uploadStart', { hostId: HOST_A, name: 'dir', files: [] });
      await router.requestHost('uploadStart', { hostId: HOST_B, name: 'dir', files: [] });
      await router.requestHost('uploadCancel', { uploadId: 'fold-same' });
      t.ok('同じフォルダーの id を別のホストで始め直したら、取り消しは最後に始めたホストへ送る',
        remoteCalls.map((c) => `${c.hostId}:${c.command}`).join(',') === `${HOST_A}:uploadStart,${HOST_B}:uploadStart,${HOST_B}:uploadCancel` && localCalls.length === 0,
        JSON.stringify(hostsOf()));

      // 貼り付けた画像の取り込み: 取りに行っている途中の取り消しも、取り込みを受けたホストへ届く。済んだら表から消える
      reset();
      const importing = router.requestHost('attachImport', { url: 'https://example.com/a.png', sessionId: 's-b', name: 'a.png', importId: 'imp-1' });
      await settle();
      await router.requestHost('attachImportCancel', { importId: 'imp-1' });
      importGate['imp-1']();
      await importing;
      const afterImport = await router.requestHost('attachImportCancel', { importId: 'imp-1' }).then(() => null, (e) => e);
      t.ok('取り込みの途中の取り消しは取り込みを受けたホストへ届き、取り込みが済んだら表から消える',
        remoteCalls.map((c) => `${c.hostId}:${c.command}`).join(',') === `${HOST_B}:attachImport,${HOST_B}:attachImportCancel`
        && localCalls.length === 0 && afterImport?.code === 'unknown-id',
        JSON.stringify({ calls: hostsOf(), afterImport: afterImport?.code }));

      // 新しい会話の取り込みも、作るホスト（hostId）へ
      reset();
      const draftImport = router.requestHost('attachImport', { url: 'https://example.com/b.png', sessionId: null, name: 'b.png', importId: 'imp-2', hostId: HOST_A });
      await settle();
      await router.requestHost('attachImportCancel', { importId: 'imp-2' });
      importGate['imp-2']();
      await draftImport;
      t.ok('新しい会話の画像の取り込みと取り消しは、作るホスト（hostId）へ送る',
        remoteCalls.map((c) => `${c.hostId}:${c.command}`).join(',') === `${HOST_A}:attachImport,${HOST_A}:attachImportCancel` && localCalls.length === 0,
        JSON.stringify(hostsOf()));
    }

  } finally {
    globalThis.WebSocket = prevWS;
    setOwnHostSource(null);
  }
}
