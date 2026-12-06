// 1 つの画面から複数ホストの会話を開き、始め、承認・取り消し・能力・HTTP を切り替える契約（U-1-0 / U-3-2b）の試験。
//   - createDesktopHostConnection: /ws 接続・ready の protocolVersion 判定（不一致は update-required、version/build 違いでは読み直さない）・revoked 停止・bulk/HTTP
//   - createHostConnections (desktop): source()・capabilities のホスト分離・ready の遮断・http
//   - resolveConversation: (hostId, sessionId) の解決・local・古いリンク・知らないホスト・非 ready
//   - createHostStartupOperations: ホストごとの hostCapabilities 保持
//   - createHistoryApprovals: ホストごとの waitingCards 分離（互いを消さない）
//   - createHostRouter: newSession（非 ready 時の 8 分類拒否・cloud-stopped の wake・sourceSessionId 非継承）・loadSession・sendMessage・abort・messageAction・resolvePermission・同名 sessionId の混線防止・HTTP プレビュー中継
//   - createWorkspacePlace: 口が ready のホストで canOpen が true になり、folderUnavailable が false になる
import { createTransport, createHostStartupOperations } from '../../web/transport.mjs';
import { createDesktopHostConnection } from '../../web/desktop-host-transport.mjs';
import { createHostConnections, resolveConversation, HOST_READY } from '../../web/host-connection.mjs';
import { createHistoryApprovals } from '../../web/history-approvals.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createWorkspacePlace } from '../../web/workspace-place.mjs';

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
  try {
    // ---------------------------------------------------------------- 1. createDesktopHostConnection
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
      const conn = createDesktopHostConnection('host-b', {
        bridge, createTransport, message: k => k, canSend: () => true, protocolVersion: 4, WebSocketCtor: WS,
      });
      conn.onState(s => states.push(s.state));
      conn.subscribe(frame => events.push(frame));
      await settle();

      const ws = sockets[0];
      t.ok('デスクトップの口はプロキシの /ws へトークン付きでつなぐ', ws.url === 'ws://127.0.0.1:52001/ws?token=secret-host-b');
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
      for (const fn of statusListeners) fn({ hostId: 'host-b', status: { state: 'revoked' } });
      t.ok('revoked 通知で no-access になり切断される', conn.state === 'no-access' && !conn.connected);

      conn.close();
      t.ok('close で bridge.close(hostId) を呼ぶ', closeCalls.includes('host-b'));
    }

    // protocolVersion 不一致 → update-required
    {
      const { FakeWebSocket: WS, sockets } = createFakeWsFactory();
      const conn = createDesktopHostConnection('host-old', {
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
        localHostId: 'local-relay-id',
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
      const localConn = hostConnections.hostConnection('local');
      const remoteConn = hostConnections.hostConnection('host-b');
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
      const startup = createHostStartupOperations({ request: local.request, transport: local, hostConnections });
      let localApplied = null;
      await startup.hostCapabilities(c => { localApplied = c; }, 'local');
      t.ok('hostStartup はローカルと別ホストの能力を独立に返す',
        localApplied?.hostName === 'LocalPC'
        && startup.capabilitiesFor('local')?.hostName === 'LocalPC'
        && startup.capabilitiesFor('host-b')?.hostName === 'RemotePC');

      // http が desktop の口から取れる
      const preview = await remoteConn.http('/file-preview?path=notes.md');
      t.ok('hostConnection.http が desktop の口の HTTP 橋を通る', preview.status === 200 && preview.json().preview === '/file-preview?path=notes.md');

      hostConnections.closeAll();
    }

    // ---------------------------------------------------------------- 3. resolveConversation (contract §2)
    {
      const known = new Set(['host-b', 'host-off']);
      const states = { local: 'ready', 'host-b': 'ready', 'host-off': 'offline' };
      const ctx = { localHostId: 'host-local', knownHosts: known, stateOf: id => states[id] };
      t.ok('既知のホストで ready → open',
        resolveConversation({ hostId: 'host-b', sessionId: 's1' }, ctx).kind === 'open');
      t.ok('local も localHostId も手元へ解決',
        resolveConversation({ hostId: 'local', sessionId: 's1' }, ctx).hostId === 'local'
        && resolveConversation({ hostId: 'host-local', sessionId: 's1' }, ctx).hostId === 'local');
      t.ok('知らないホスト（鍵作り直し後の古い鍵等）→ not-found（探して回らない）',
        resolveConversation({ hostId: 'host-unknown', sessionId: 's1' }, ctx).kind === 'not-found');
      t.ok('hostId 無しの古いリンク → issuerHostId、無ければ local',
        resolveConversation({ sessionId: 's1' }, { ...ctx, issuerHostId: 'host-b' }).hostId === 'host-b'
        && resolveConversation({ sessionId: 's1' }, ctx).hostId === 'local');
      const unavail = resolveConversation({ hostId: 'host-off', sessionId: 's1' }, ctx);
      t.ok('知っているホストだが offline → unavailable（8 分類付き）',
        unavail.kind === 'unavailable' && unavail.hostId === 'host-off' && unavail.state === 'offline');
    }

    // ---------------------------------------------------------------- 4. createHistoryApprovals（ホスト分離）
    {
      const changed = [];
      const approvals = createHistoryApprovals({ onChange: (ev, hostId) => changed.push({ hostId, rev: ev.revision }) });
      approvals.connectHost('local', 'inst-local');
      approvals.connectHost('host-b', 'inst-b');
      approvals.apply({ type: 'waitingCards', hostInstance: 'inst-local', revision: 1, cards: [{ id: 'perm-local', sessionId: 'same-sid', tool: 'Bash' }] }, 'local');
      approvals.apply({ type: 'waitingCards', hostInstance: 'inst-b', revision: 1, cards: [{ id: 'perm-remote', sessionId: 'same-sid', tool: 'Write' }] }, 'host-b');
      t.ok('両ホストの waitingCards が互いを消さずに保持される',
        approvals.cards.has('perm-local') && approvals.cards.has('perm-remote')
        && approvals.isReady('local') && approvals.isReady('host-b'));
      t.ok('hostOf と forSession(sid, hostId) で同名 sessionId でもホストごとに分離される',
        approvals.hostOf('perm-local') === 'local' && approvals.hostOf('perm-remote') === 'host-b'
        && approvals.forSession('same-sid', 'local').map(c => c.id).join() === 'perm-local'
        && approvals.forSession('same-sid', 'host-b').map(c => c.id).join() === 'perm-remote');
      // ローカル側で承認が解決しても、host-b の承認カードは残る
      approvals.apply({ type: 'waitingCards', hostInstance: 'inst-local', revision: 2, cards: [], resolutions: [{ id: 'perm-local', by: 'user', allow: true }] }, 'local');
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
        hostId: 'host-b', kind: 'desktop', generation: 7,
        get state() { return remoteState; },
        command: async (command, args) => {
          remoteCalls.push({ command, args });
          if (command === 'newSession') return { sessionId: 'remote-s1', session: { id: 'remote-s1' } };
          return { ok: true, host: 'host-b', command, args };
        },
        http: async (path) => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          bytes: new TextEncoder().encode(JSON.stringify({ from: 'host-b', path })),
        }),
      };
      const cloudConn = {
        hostId: 'cloud-1', kind: 'base', generation: 2,
        get state() { return cloudState; },
        async wake() { cloudWoke += 1; cloudState = 'ready'; },
        command: async (command, args) => {
          remoteCalls.push({ host: 'cloud-1', command, args });
          if (command === 'newSession') return { sessionId: 'cloud-s1' };
          return { ok: true };
        },
      };
      const offlineConn = { hostId: 'host-off', kind: 'desktop', state: 'offline', generation: 1, command: () => Promise.reject(new Error('should not call')) };

      const connections = {
        hostConnection(id) {
          if (id === 'host-b') return remoteConn;
          if (id === 'cloud-1') return cloudConn;
          if (id === 'host-off') return offlineConn;
          return { hostId: id, kind: 'none', state: 'error', generation: 0 };
        },
      };
      const router = createHostRouter({
        localHostId: () => 'host-local',
        localRequestHost: async (command, args) => { localCalls.push({ command, args }); return { ok: true, host: 'local', command, args }; },
        hostConnections: connections,
        localGeneration: () => 3,
        fetch: async (path) => ({ ok: true, status: 200, json: async () => ({ from: 'local', path }) }),
      });

      // 非ローカルホストで会話を始める（sourceSessionId がローカルのものなら引き継がない）
      router.setCurrent('local', 'local-src');
      const created = await router.requestHost('newSession', { hostId: 'host-b', cwd: '/work/b', sourceSessionId: 'local-src' });
      t.ok('非ローカルホストでの会話開始はそのホストの口へ送られ、ローカルに中継せず、別ホストの sourceSessionId を落とす',
        created.sessionId === 'remote-s1' && localCalls.length === 0
        && remoteCalls.at(-1).command === 'newSession'
        && !('hostId' in remoteCalls.at(-1).args)
        && remoteCalls.at(-1).args.sourceSessionId === null);

      // 非 ready のホストで会話を始めようとしたら 8 分類で失敗し、黙ってローカルへ送らない
      const errOff = await router.requestHost('newSession', { hostId: 'host-off', cwd: '/x' }).then(() => null, e => e);
      t.ok('offline ホストでの会話開始は offline の失敗を返し、ローカルへフォールバックしない',
        errOff?.hostId === 'host-off' && errOff?.state === 'offline' && localCalls.length === 0);

      // cloud-stopped のホストへ送ると先に wake() してから newSession を送る
      const cloudCreated = await router.requestHost('newSession', { hostId: 'cloud-1', cwd: '/cloud' });
      t.ok('cloud-stopped のホストは送る前に wake() して会話を始める', cloudWoke === 1 && cloudCreated.sessionId === 'cloud-s1');

      // (hostId, sessionId) を開くと loadSession・sendMessage・abort・messageAction・承認・HTTP がそのホストへ届く
      router.setCurrent('host-b', 'remote-s1');
      await router.requestHost('loadSession', { sessionId: 'remote-s1' });
      await router.requestHost('sendMessage', { sessionId: 'remote-s1', prompt: 'hello' });
      await router.requestHost('messageAction', { sessionId: 'remote-s1', messageId: 'm1', action: 'cancel' });
      await router.requestHost('abort', { sessionId: 'remote-s1' });
      router.recordEvent('host-b', { type: 'waitingCards', cards: [{ id: 'p-99', sessionId: 'remote-s1', secretRequest: { requestId: 'sec-9' } }] });
      await router.requestHost('resolvePermission', { id: 'p-99', allow: true });
      await router.requestHost('invoke', { op: 'secrets.answerRequest', args: { requestId: 'sec-9', value: 'ok' } });
      const httpRes = await router.fetchForSession('remote-s1', '/file-preview?path=README.md');
      const httpJson = await httpRes.json();
      t.ok('履歴・送信・取り消し・中断・承認・秘密回答・HTTP プレビューがすべて host-b の口を通り、ローカルには 1 件も届かない',
        localCalls.length === 0
        && ['loadSession', 'sendMessage', 'messageAction', 'abort', 'resolvePermission', 'invoke'].every(c => remoteCalls.some(r => r.command === c))
        && httpJson.from === 'host-b' && httpJson.path === '/file-preview?path=README.md');

      // 同じ sessionId が 2 台のホストにある場合でも混線しない
      router.setCurrent('host-b', 'shared-sid');
      router.recordEvent('local', { type: 'text.delta', sessionId: 'shared-sid', delta: 'from-local' });
      t.ok('別ホストから同名 sessionId のイベントが届いても現在開いているホストを上書きせず、matchesCurrent は false',
        router.hostOfSession('shared-sid') === 'host-b'
        && router.matchesCurrent('host-b', 'shared-sid') === true
        && router.matchesCurrent('local', 'shared-sid') === false);
      await router.requestHost('sendMessage', { sessionId: 'shared-sid', prompt: 'to-b' });
      t.ok('同名 sessionId への送信も現在開いている host-b へ届く',
        localCalls.length === 0 && remoteCalls.at(-1).args.prompt === 'to-b');
    }

    // ---------------------------------------------------------------- 6. createWorkspacePlace（口が ready で canOpen=true）
    {
      let remoteState = 'connecting';
      let onStateFn = null;
      let repaints = 0;
      const connections = {
        hasTransport: () => true,
        hostStateIfOpen: id => (id === 'local' ? 'ready' : remoteState),
        hostConnection: id => (id === 'local'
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
        localHost: () => ({ id: 'local', name: 'Local' }),
        remoteHosts: () => ({ 'host-b': { name: 'Remote B', online: true } }),
        getCwd: () => cwd,
        setCwd: next => { cwd = next; },
        repaint: () => { repaints += 1; },
      });
      await place.refresh();
      t.ok('接続前は ready でないため host-b はまだ開けない', place.place().hosts.find(h => h.id === 'host-b')?.available === false);
      remoteState = 'ready';
      onStateFn?.('ready');
      t.ok('口が ready になると canOpen が true になりメインに選べる',
        repaints >= 1 && place.place().hosts.find(h => h.id === 'host-b')?.available === true);
      place.selectMain('host-b');
      t.ok('メインに選ぶとフォルダー面が利用可能になり、リモートホストの homeDir に切り替わる',
        place.mainHostId === 'host-b' && place.place().folderUnavailable === false && cwd === '/home/remote-b');
    }

    // ---------------------------------------------------------------- 7. Plus の土台は実 ID の 1 行（'local' と二重にしない）・mainFixed
    {
      const cloud = { id: 'cloud1', name: 'Cloud', kind: 'cloud', status: 'ready' };
      const pc = { id: 'pc1', name: 'PC One', kind: 'pc', status: 'online', approved: true };
      let current = '';
      const hostOf = new Map();   // 会話 ID -> ホスト（ルーターが知っている出所。手元は 'local'）
      const conn = { state: 'ready', capabilities: {}, request: async () => ({}), onState() { return () => {}; } };
      const connections = {
        hasTransport: () => true,
        hostStateIfOpen: id => (id === 'pc1' ? 'ready' : 'ready'),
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
      t.ok('土台のクラウドは実 ID の 1 行だけ（local と二重にしない）',
        shown.hosts.filter(h => h.id === 'cloud1').length === 1 && !shown.hosts.some(h => h.id === 'local') && shown.hosts.length === 2);
      t.ok('メインは実 ID で見せ、画面の外へ渡す鍵は local（会話の作成が手元の印に使う）',
        shown.mainHostId === 'cloud1' && place.mainHostId === 'local' && shown.localHostId === 'cloud1');
      t.ok('最初の実行まではメインを選べる', shown.mainFixed === false);
      place.selectMain('pc1');
      t.ok('始まる前なら別のホストをメインに変えられる', place.mainHostId === 'pc1');
      // 別の PC（pc1）にある会話を開く。手元の一覧に無くても、ルーターが知っていれば固定する
      hostOf.set('s-remote', 'pc1');
      hostOf.set('s-local', 'local');
      current = 's-remote';
      t.ok('別の PC の会話を開くと、メインはその PC（エラーにならない）', place.mainHostId === 'pc1' && place.place().mainHostId === 'pc1');
      t.ok('別の PC の会話は mainFixed が立つ', place.place().mainFixed === true);
      place.selectMain('cloud1');
      t.ok('別の PC の会話でメインを手元へ変えようとしても断る', place.mainHostId === 'pc1' && cwd === '/srv/work');
      current = 's-local';
      t.ok('手元の会話へ移ると、メインは手元（local）', place.mainHostId === 'local' && place.place().mainHostId === 'cloud1');
      current = 's-remote';
      t.ok('別の PC の会話へ戻っても、メインはその PC のまま（保存した値が捨てられて手元へ戻らない）', place.mainHostId === 'pc1');
      t.ok('メインが別の PC のとき、チップは PC の名前', place.chipText().startsWith('PC One'), place.chipText());
      current = 's-local';
      t.ok('メインが手元のとき、チップは「この PC」（土台の実 ID の名前ではない）', place.chipText().startsWith('この PC') && !place.chipText().includes('Cloud'), place.chipText());
      current = '';
      t.ok('新しい会話の欄（会話なし）に戻ると、また選べる（メインは手元から始め直す）', place.place().mainFixed === false && place.mainHostId === 'local');

      // 口の入れ物: 土台の実 ID と local は 1 つの口
      const status = { state: 'ready', host: { id: 'cloud1' } };
      const plus = { status, hosts: [cloud], connected: true, request: async () => ({}), subscribe: () => () => {}, subscribeStatus: () => () => {} };
      const hosts = createHostConnections({ localHostId: () => plus.status.host?.id ?? '', local: plus, plus });
      t.ok('Plus のブラウザーでは土台の実 ID と local が同じ口', hosts.hostConnection('local') === hosts.hostConnection('cloud1') && hosts.openHosts().length === 1);
      hosts.closeAll();
    }

    // ---------------------------------------------------------------- 8. ほかのホストのホスト全体のイベントは手元の画面へ渡さない
    {
      const { onRemoteHostMessage } = await import('../../web/client-wire/hosts.mjs');
      const { app } = await import('../../web/client-app.mjs');
      const seen = [];
      const recorded = [];
      const prevApp = { ...app };
      Object.assign(app, {
        onEvent: (ev, replay, host) => { seen.push({ type: ev.type, sessionId: ev.sessionId, host }); },
        hostRouter: { recordEvent: (host, ev) => recorded.push({ host, type: ev.type }), currentHostId: 'local' },
        approvals: { apply: () => false },
        state: { current: null, runningIds: new Set() },
        sys: () => {},
      });
      try {
        const hostWide = ['prefs', 'remoteStatus', 'remotePairing', 'plusStatus', 'usageChanged', 'apiKeysChanged', 'settingsChanged', 'voiceChanged', 'mcpAuth', 'claudeLogin', 'inbox'];
        for (const type of hostWide) onRemoteHostMessage('pc-b', { kind: 'event', event: { type, locale: 'en', model: 'x' } });
        t.ok('ほかのホストの会話 ID の無いイベント（prefs・remotePairing・plusStatus・usageChanged ほか）は手元の onEvent へ渡さない', seen.length === 0, JSON.stringify(seen));
        t.ok('渡さなくても、出所の記録（recordEvent）は全部のイベントで取る', recorded.length === hostWide.length);
        onRemoteHostMessage('pc-b', { kind: 'event', event: { type: 'text.delta', sessionId: 's1', text: 'hi' } });
        t.ok('会話のイベント（sessionId あり）は届いたホストの出所を付けて渡す', seen.length === 1 && seen[0].type === 'text.delta' && seen[0].host === 'pc-b', JSON.stringify(seen));
        onRemoteHostMessage('pc-b', { kind: 'event', event: { type: 'sessionsChanged', sessionId: 's1' } });
        t.ok('sessionsChanged は会話 ID があっても渡さない（手元の一覧を上書きしない）', seen.length === 1);
      } finally {
        for (const key of Object.keys(app)) delete app[key];
        Object.assign(app, prevApp);
      }
    }
  } finally {
    globalThis.WebSocket = prevWS;
  }
}
