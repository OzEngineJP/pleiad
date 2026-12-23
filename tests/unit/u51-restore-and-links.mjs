// U-5-1: 自分の中継だけの利用者の守り・前回ワークスペースと会話（リモート含む）の復元・古い会話リンクの解決
import { createRequire } from 'node:module';
import { createPlusBrowserTransport, PLUS_WORKSPACE_KEY } from '../../web/transport.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { createClientNativeRoutes, readAddress, writeAddress, VIEW_KEY } from '../../web/view-address.mjs';
import { currentFrameRoute, nativeViewForRoute, readFrameRoute } from '../../web/frame-routes.mjs';
import { setupMobileNotify } from '../../web/mobile-notify.mjs';
import { createNotificationNavigation } from '../../web/notifications.mjs';
import { restoreConversationAtStartup } from '../../web/conversation-startup.mjs';
import { createMainConversationSelection } from '../../web/ui/data/conversation-writes.mjs';

export const name = 'u51-restore-and-links';
export const title = 'U-5-1: 自分の中継の守り・ワークスペース/会話復元・古い会話リンク解決';

const require = createRequire(import.meta.url);

// 偽のホストの実 ID（/^[a-z2-7]{26}$/）
const LOCAL_PC = 'hostlocalpczzzzzzzzzzzzzzz';
const OWN_PC = 'hostownpcazzzzzzzzzzzzzzzz';
const OWN_CLOUD = 'ownhostownhostownhoqgp5zic';
const MAC = 'hostmaczzzzzzzzzzzzmhyuywm';
const WIN = 'hostwinzzzzzzzzzzzzzzzzzzz';
const CLOUD = 'cloudzzzzzzzzzzzzzzsuqzjlw';
const COLD = 'coldzzzzzzzzzzzzzzzzzzzzzz';
const CLOUD_X = 'cloudxzzzzzzzzzzzzzznwevlo';
const HOST_A = 'hostazzzzzzzzzzzzzzw6qh4kg';
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt';
const UNREACHABLE = 'hostunreachablezzzzzzzzzzz';

const memoryStorage = (init = {}) => {
  const m = new Map(Object.entries(init));
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
    map: m,
  };
};

export default async function (t) {
  // ---- 1. 自分の中継だけ（U-4-3 混合一覧の制限を証明する）
  {
    const called = [];
    const router = createHostRouter({
      localHostId: LOCAL_PC,
      localRequestHost: async (cmd, args) => { called.push(['local', cmd, args]); return []; },
      hostConnections: {
        hostConnection: id => ({
          state: 'ready',
          generation: 1,
          command: async (cmd, args) => { called.push([id, cmd, args]); return []; },
        }),
      },
      localGeneration: () => 1,
    });
    // web/channels/index.mjs の invokeOn は args.args.hostId に載せるため、hostForRequest は 'local' を返す
    await router.requestHost('invoke', { op: 'channels.list', args: { hostId: OWN_PC } });
    t.ok('U-4-3 の channels.list (invokeOn) は現状 local へ流れてしまい、自分の中継ホストを読めない',
      called.length === 1 && called[0][0] === 'local', JSON.stringify(called));
  }

  // ---- 2. リモートホスト一覧の表示
  {
    const rh = require('../../desktop/remote-hosts.cjs');
    t.ok('desktop/remote-hosts.cjs が一覧・状態・フォーマットを独立して提供する',
      typeof rh.createRemoteHosts === 'function' && rh.formatCode('123456') === '123 456');
  }

  // ---- 3. Plus ブラウザーの前回ワークスペースの保存と復元
  {
    const wsStorage = memoryStorage();
    const account = {
      uid: 'u-1',
      accountId: 'u-1',
      csrf: 'csrf-1',
      appApi: { browser: 1 },
      preferredTenant: 'personal',
      tenants: [
        { id: 'personal', kind: 'personal', own: true, name: 'Personal' },
        { id: 'team-a', kind: 'organization', name: 'Team A' },
      ],
    };
    const manifest = { release: 'a'.repeat(64), api: { browser: 1 } };
    const fakeFetch = async p => ({
      ok: true,
      status: 200,
      json: async () => (p === '/session' ? account : manifest),
    });

    const first = createPlusBrowserTransport(`/_app/releases/${'a'.repeat(64)}/startup.json`,
      { search: '?workspace=team-a' }, fakeFetch, { workspaceStorage: () => wsStorage });
    const loaded1 = await first.loadSession();
    t.ok('?workspace=team-a で開くとワークスペースを記憶する',
      loaded1.tenant.id === 'team-a' && JSON.parse(wsStorage.getItem(PLUS_WORKSPACE_KEY)).tenantId === 'team-a');

    const reopen = createPlusBrowserTransport(`/_app/releases/${'a'.repeat(64)}/startup.json`,
      { search: '' }, fakeFetch, { workspaceStorage: () => wsStorage });
    const loaded2 = await reopen.loadSession();
    t.ok('次回 URL に指定が無くても前回のワークスペース（team-a）を復元する', loaded2.tenant.id === 'team-a');

    account.uid = 'u-2';
    account.accountId = 'u-2';
    const otherUser = createPlusBrowserTransport(`/_app/releases/${'a'.repeat(64)}/startup.json`,
      { search: '' }, fakeFetch, { workspaceStorage: () => wsStorage });
    const loaded3 = await otherUser.loadSession();
    t.ok('別ユーザーになった場合は前ユーザーの記憶を使わず preferredTenant に戻る', loaded3.tenant.id === 'personal');

    account.uid = 'u-1';
    account.accountId = 'u-1';
    wsStorage.setItem(PLUS_WORKSPACE_KEY, JSON.stringify({ uid: 'u-1', tenantId: 'team-a' }));
    const missing = createPlusBrowserTransport(`/_app/releases/${'a'.repeat(64)}/startup.json`,
      { search: '?workspace=missing-team' }, fakeFetch, { workspaceStorage: () => wsStorage });
    let missingError = null;
    try { await missing.loadSession(); } catch (error) { missingError = error; }
    t.ok('?workspace= が一致しないときは止め、保存したワークスペースを上書きしない',
      missingError?.reason === 'workspace_not_found' && JSON.parse(wsStorage.getItem(PLUS_WORKSPACE_KEY)).tenantId === 'team-a');
  }

  // ---- 4. 前回の会話復元（デスクトップ・Plus ブラウザー・リモートホストの会話・ワークスペース分離）
  {
    const ls = memoryStorage();
    writeAddress(ls, { sessionId: 'rem-s1', hostId: MAC }, { workspaceId: 'ws-a' });
    t.ok('VIEW_KEY にリモートホストの会話とワークスペースを保存できる',
      readAddress(ls, { workspaceId: 'ws-a' })?.sessionId === 'rem-s1'
      && readAddress(ls, { workspaceId: 'ws-a' })?.hostId === MAC
      && readAddress(ls, { workspaceId: 'ws-b' }) === null);

    const prevLoc = globalThis.location;
    globalThis.location = { hash: '', search: '?workspace=ws-a' };
    try {
      const frameNoted = [];
      const ports = {
        plusBrowser: {},
        storage: () => ls,
        frame: { noteNative: a => frameNoted.push(a), navigate: () => {} },
        state: { current: null },
        channelsUi: { setTab() {}, show: () => {}, panelSession: () => null },
        panels: { browserDestinationChanged() {} },
      };
      const routes = createClientNativeRoutes(ports);
      t.ok('Plus ブラウザーでも URL ハッシュ無しで前回のリモート会話と hostId を復元候補にする',
        routes.initialNativeAddress?.sessionId === 'rem-s1' && routes.initialNativeAddress?.hostId === MAC);

      routes.noteNativeAddress({ sessionId: 'rem-s2', hostId: WIN });
      t.ok('リモートの会話を表示しても URL の履歴（frame.noteNative）には載せず、保存値（VIEW_KEY）は更新する',
        frameNoted.length === 0
        && readAddress(ls, { workspaceId: 'ws-a' })?.sessionId === 'rem-s2'
        && readAddress(ls, { workspaceId: 'ws-a' })?.hostId === WIN);

      const previousHistory = globalThis.history;
      try {
        for (const hostId of [WIN, CLOUD]) {
          globalThis.location = new URL('https://example.test/?workspace=ws-a#pleiad/chats/local');
          globalThis.history = { replaceState(_, __, url) { location.href = new URL(url, location); } };
          ports.state.current = 'reading';
          routes.noteNativeAddress({ sessionId: 'reading', hostId });
          let restored;
          location.reload = () => { restored = createClientNativeRoutes(ports).initialNativeAddress; };
          routes.reloadView();
          t.ok(`${hostId} の会話で画面を読み直すと、以前の会話のハッシュだけを外して保存値から開く`,
            location.href === 'https://example.test/?workspace=ws-a' && restored?.sessionId === 'reading' && restored.hostId === hostId);
        }
      } finally {
        if (previousHistory === undefined) delete globalThis.history;
        else globalThis.history = previousHistory;
      }

      // デスクトップ側では、リモート→ローカルへ戻したら古いリモート VIEW_KEY を消して pleiad-current に保つ
      const deskLs = memoryStorage({ [VIEW_KEY]: JSON.stringify({ channelId: 'home', sessionId: 'rem-old', hostId: MAC }) });
      const deskRoutes = createClientNativeRoutes({
        plusBrowser: null,
        storage: () => deskLs,
        frame: { noteNative: () => {}, navigate: () => {} },
        state: { current: null },
        channelsUi: { setTab() {}, show: () => {}, panelSession: () => null },
        panels: { browserDestinationChanged() {} },
      });
      deskRoutes.noteNativeAddress({ sessionId: 'local-1' });
      t.ok('デスクトップのローカル会話へ戻るとリモート VIEW_KEY を外し pleiad-current から復元できる',
        deskLs.getItem(VIEW_KEY) === null && readAddress(deskLs)?.sessionId === 'local-1');
    } finally {
      if (prevLoc === undefined) delete globalThis.location;
      else globalThis.location = prevLoc;
    }

    // 起動復元でリモートホストの会話を openHostSession へ渡し、ローカル一覧に無いため openFallback で消さない
    const openedRemote = [];
    let fallbackCount = 0;
    await restoreConversationAtStartup({
      wanted: null,
      initialRoute: { area: 'chats', path: ['rem-s2'] },
      initialAddress: { sessionId: 'rem-s2', hostId: MAC },
      currentId: () => null,
      sessions: () => [{ id: 'local-only' }],
      listReady: () => false,
      openGate: { checkpoint: () => ({ stale: () => false }) },
      isDelegated: async () => false,
      onFirstList: () => {},
      refreshList: async () => {},
      loadThreadIndex: () => {},
      mobile: () => true,
      chatsVisible: () => true,
      newest: () => ({ id: 'local-only' }),
      select: async () => {},
      startNew: async () => { fallbackCount++; },
      openHostSession: async (id, opts) => { openedRemote.push([id, opts]); return false; },
      openNotification: async () => {},
      historyFailed: () => true,
      disconnected: () => 'disconnected',
      startFrame: () => {},
    });
    t.ok('起動復元はリモートホスト会話を hostId 付きで開き、届かない時も別のローカル会話に上書きしない',
      openedRemote.length === 1 && openedRemote[0][0] === 'rem-s2' && openedRemote[0][1]?.hostId === MAC
      && fallbackCount === 0);
  }

  // ---- 4b. prepareHost は止まっているクラウドを自動で起こさない（人の送信は host-router が起こす）
  {
    const { app } = await import('../../web/client-app.mjs');
    const saved = { ...app };
    const previous = globalThis.addEventListener;
    const win = globalThis.window;
    let wakes = 0, lookups = 0;
    try {
      globalThis.window = {};
      globalThis.addEventListener = () => {};
      const { wireHosts } = await import('../../web/client-wire/hosts.mjs');
      Object.assign(app, { transport: {}, requestHost: async () => ({}), state: { work: { remoteHosts: { [COLD]: { cloud: true } } } } });
      wireHosts({ protocolVersion: 4 });
      app.hostConnections.hostConnection = () => {
        lookups++;
        return { state: 'cloud-stopped', wake: () => { wakes++; } };
      };
      await app.prepareHost(COLD);
      t.ok('起動時の復元は止まったクラウドを起こさない', lookups > 0 && wakes === 0);
    } finally {
      for (const k of Object.keys(app)) delete app[k];
      Object.assign(app, saved);
      if (previous === undefined) delete globalThis.addEventListener;
      else globalThis.addEventListener = previous;
      if (win === undefined) delete globalThis.window;
      else globalThis.window = win;
    }
  }

  // ---- 4c. 止まっているクラウドの会話へのリンクは、「止まっています」も「起動する」も出さず、起こしもしない（ふつうに開く。送れば起こす）
  {
    const messages = [];
    const wakes = [];
    let revealed;
    const state = { current: 's-cloud', sessions: [], busy: false, loadingSession: null };
    const selection = createMainConversationSelection({
      state,
      html: { t: (key, args) => (args ? `${key}:${args.error}` : key) },
      sys(text, options = {}) { messages.push({ text, action: options.action ?? null }); return {}; },
      resolveConversationTarget: () => ({ kind: 'unavailable', state: 'cloud-stopped', hostId: CLOUD_X }),
      hostStatusMessage: s => `status-${s}`,
      wakeHost: hostId => { wakes.push(hostId); return Promise.resolve(); },
      noteSessionHost: () => {},
      $: () => ({ open: false, close() {} }),
      currentHostId: () => CLOUD_X,
      narrowView: { matches: false },
      revealMessage: jump => { revealed = jump; },
    });
    const opened = await selection.openConversation('s-cloud', { hostId: CLOUD_X, jump: 'message' });
    t.ok('復元済みのクラウドの会話で指定した投稿へ移動する', opened && revealed === 'message');
    t.ok('止まっているクラウドの会話リンクは、止まっている知らせも「起動する」も出さず、起こさない',
      wakes.length === 0 && messages.every(m => m.action === null && !/cloudStopped|historyFailed:status-cloud-stopped/.test(m.text)), JSON.stringify(messages));
  }
  // ---- 4d. つなぎ始め・止まった WSL の会話を select で開くときは、先にホストを待つ（起動の復元で「つないでいます…」で終わらせない）
  {
    const WSL = 'wslhostzzzzzzzzzzzzzz4tq2a';
    const make = ({ states, wsl = true }) => {
      const messages = [];
      const prepared = [];
      let n = 0;
      const state = { current: null, sessions: [], busy: false, loadingSession: null };
      const selection = createMainConversationSelection({
        state,
        html: { t: (key, args) => (args ? `${key}:${args.error}` : key) },
        sys(text) { messages.push(text); return {}; },
        resolveConversationTarget: () => ({ kind: 'unavailable', state: states[Math.min(n++, states.length - 1)], hostId: WSL }),
        hostStatusMessage: s => `status-${s}`,
        prepareHost: async hostId => { prepared.push(hostId); },
        isWslHost: () => wsl,
        currentHostId: () => null,
        $: () => ({ open: false, close() {} }),
      });
      return { selection, messages, prepared };
    };
    {
      const { selection, messages, prepared } = make({ states: ['connecting', 'offline'] });
      await selection.select('s-wsl', { hostId: WSL });
      t.ok('つなぎ始めの口の会話は、開く前にホストを待ち、待った後の状態で判断する（「つないでいます…」で終わらない）',
        prepared.join() === WSL && messages.length === 1 && messages[0] === 'chat.sys.historyFailed:status-offline', JSON.stringify({ prepared, messages }));
    }
    {
      const { selection, messages, prepared } = make({ states: ['cloud-stopped', 'offline'] });
      await selection.select('s-wsl', { hostId: WSL });
      t.ok('止まった WSL の会話は、開く前に起こして待つ', prepared.join() === WSL, JSON.stringify({ prepared, messages }));
    }
    {
      const { selection, prepared } = make({ states: ['cloud-stopped'], wsl: false });
      await selection.select('s-cloud', { hostId: CLOUD_X }).catch(() => {});
      t.ok('止まったクラウドの会話は今までどおり待たない（起こさない）', prepared.length === 0, JSON.stringify(prepared));
    }
  }
  // ---- 4e. WSL の起こしに失敗した案内は、そのホストが動き出したら消える（送り直して起き直ったとき）
  {
    const { app } = await import('../../web/client-app.mjs');
    const saved = { ...app };
    const previous = globalThis.addEventListener;
    const win = globalThis.window;
    const notices = [];
    const WSL = 'wslhostzzzzzzzzzzzzzz4tq2a';
    let rows = { [WSL]: { name: 'Ubuntu', online: false, wsl: true, wslState: 'stopped', failure: 'start-timeout', features: {} } };
    let mainHost = WSL;
    try {
      globalThis.window = {};
      globalThis.addEventListener = () => {};
      const { wireHosts } = await import('../../web/client-wire/hosts.mjs');
      Object.assign(app, {
        transport: { subscribe: () => () => {} }, requestHost: async () => ({}),
        state: { work: { remoteHosts: { [WSL]: rows[WSL] } } },
        wslHosts: { hosts: () => rows, has: id => id in rows },
        connStatus: { setHostNotice: n => notices.push(n) },
        mainHostId: () => mainHost,
      });
      wireHosts({ protocolVersion: 4 });
      app.hostConnections.hostConnection = () => ({ state: 'cloud-stopped', wsl: true, wake: async () => {} });
      await app.prepareHost(WSL);
      t.ok('止まった WSL を開くと、失敗の案内（もう一度）を出す', notices.at(-1)?.id === 'wslStartFailed' && notices.at(-1)?.action === 'start', JSON.stringify(notices));
      app.syncWslNotice();
      t.ok('止まったままの間は、失敗の案内を消さない', notices.at(-1)?.id === 'wslStartFailed');
      // 入力欄のメインのホストがほかの会話（この PC など）に移ったら隠し、戻れば出し直す（ほかの会話に別のディストロの失敗を出さない）
      mainHost = 'ownhostzzzzzzzzzzzzzzzzzz';
      app.syncWslNotice();
      t.ok('ほかのホストの会話へ移ると、失敗の案内を隠す', notices.at(-1) === null, JSON.stringify(notices));
      const hiddenCount = notices.length;
      app.syncWslNotice();
      t.ok('隠している間は出し直さない', notices.length === hiddenCount);
      mainHost = WSL;
      app.syncWslNotice();
      t.ok('そのディストロの会話へ戻ると、失敗の案内を出し直す', notices.at(-1)?.id === 'wslStartFailed', JSON.stringify(notices));
      const shownCount = notices.length;
      app.syncWslNotice();
      t.ok('出している間に描き直しても、同じ案内を出し直さない（読み上げを繰り返さない）', notices.length === shownCount);
      rows = { [WSL]: { name: 'Ubuntu', online: true, wsl: true, wslState: 'running', features: {} } };
      app.syncWslNotice();
      t.ok('送り直すなどでホストが動き出したら、失敗の案内は消える', notices.at(-1) === null, JSON.stringify(notices));
    } finally {
      for (const k of Object.keys(app)) delete app[k];
      Object.assign(app, saved);
      if (previous === undefined) delete globalThis.addEventListener;
      else globalThis.addEventListener = previous;
      if (win === undefined) delete globalThis.window;
      else globalThis.window = win;
    }
  }
  // ---- 5. 古い会話リンクの解決（?open=&host=・#pleiad/hosts/...・通知・届かない時）
  {
    const { createMainControls } = await import('../../web/composer/main-controls.mjs');
    const { watchCurrentWorkspace } = await import('../../web/current-workspace.mjs');
    const stop = watchCurrentWorkspace({ getState: () => ({ status: 'ready', current: null }) });
    // 自分のクラウドの ID（hello で分かったもの）。分からないうちは、どのホストが冷えたクラウドかも決められない
    setOwnHostSource(() => OWN_CLOUD);
    try {
      const conn = { cloud: true };
      const controls = createMainControls({ runtime: { conversationOnly: true },
        hostConnections: { hostConnection: () => conn }, remoteHosts: [], sessions: [] });
      for (const state of ['cloud-stopped', 'starting', 'ready']) {
        conn.state = state;
        const expected = state !== 'ready';
        t.ok(state + ' の下書き保留を復元の前後で揃える',
          controls.deferDraft() === expected && await controls.deferDraftSettled() === expected);
      }
    } finally { stop(); setOwnHostSource(null); }
  }
  {
    const linkHost = {
      location: { href: `http://127.0.0.1:41000/?token=t1&open=s-old&host=${HOST_A}` },
      history: { replaceState: (_s, _t, url) => { linkHost.location.href = `http://127.0.0.1:41000${url}`; } },
    };
    const notify = setupMobileNotify({ host: linkHost, present: () => {}, openSession: () => {}, managedLifecycle: true });
    const req = notify.takeOpenTarget();
    t.ok('?open=<id>&host=<hostId> の古いリンクを取り出して URL から消す',
      req?.sessionId === 's-old' && req?.hostId === HOST_A && linkHost.location.href === 'http://127.0.0.1:41000/?token=t1');

    const r1 = readFrameRoute(`#pleiad/hosts/${HOST_A}/chats/sess-1`);
    const a1 = r1 && nativeViewForRoute(r1);
    t.ok('#pleiad/hosts/<hostId>/chats/<sessionId> を (hostId, sessionId) に解決する',
      a1?.hostId === HOST_A && a1?.sessionId === 'sess-1');

    const r2 = currentFrameRoute({ area: 'chats', path: [HOST_B, 'sess-2'] });
    const a2 = nativeViewForRoute(r2);
    t.ok('#pleiad/chats/<hostId>/<sessionId> も (hostId, sessionId) に解決する',
      a2?.hostId === HOST_B && a2?.sessionId === 'sess-2');

    const navSeen = [];
    const nav = createNotificationNavigation({
      openSession: async (id, opts) => { navSeen.push([id, opts]); return true; },
      openChannel: async () => true,
      openSettings: () => {},
      closeDrawer: () => {},
      resolveSession: () => ({ bot: true }),
    });
    await nav.open({ sessionId: 'sess-remote', hostId: HOST_A });
    t.ok('通知からのリンク解決はリモート hostId をそのまま openSession へ渡す',
      navSeen.length === 1 && navSeen[0][0] === 'sess-remote' && navSeen[0][1]?.hostId === HOST_A);

    // wanted に { sessionId, hostId } を渡した起動で、ローカル一覧待ちせずに openNotification へ流す
    const wantedCalls = [];
    await restoreConversationAtStartup({
      wanted: { sessionId: 's-old', hostId: UNREACHABLE },
      initialRoute: null,
      initialAddress: null,
      currentId: () => null,
      sessions: () => [],
      listReady: () => false,
      openGate: { checkpoint: () => ({ stale: () => false }) },
      isDelegated: async () => { throw new Error('must not query local isDelegated for remote'); },
      onFirstList: () => {},
      refreshList: async () => {},
      loadThreadIndex: () => {},
      mobile: () => false,
      chatsVisible: () => true,
      newest: () => null,
      select: async () => {},
      startNew: async () => {},
      openNotification: async target => { wantedCalls.push(target); },
      historyFailed: () => false,
      disconnected: () => 'disconnected',
      startFrame: () => {},
    });
    t.ok('リモートリンク指定（wanted）はローカル検索を待たずに解決へ渡す',
      wantedCalls.length === 1 && wantedCalls[0]?.sessionId === 's-old' && wantedCalls[0]?.hostId === UNREACHABLE);
  }
}
