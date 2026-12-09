// U-5-1: 自分の中継だけの利用者の守り・前回ワークスペースと会話（リモート含む）の復元・古い会話リンクの解決
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createPlusBrowserTransport, PLUS_WORKSPACE_KEY } from '../../web/transport.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createClientNativeRoutes, readAddress, writeAddress, VIEW_KEY } from '../../web/view-address.mjs';
import { currentFrameRoute, nativeViewForRoute, readFrameRoute } from '../../web/frame-routes.mjs';
import { setupMobileNotify } from '../../web/mobile-notify.mjs';
import { createNotificationNavigation } from '../../web/notifications.mjs';
import { restoreConversationAtStartup } from '../../web/conversation-startup.mjs';
import { createMainConversationSelection } from '../../web/ui/data/conversation-writes.mjs';
import { t as translate } from '../../web/i18n.mjs';

export const name = 'u51-restore-and-links';
export const title = 'U-5-1: 自分の中継の守り・ワークスペース/会話復元・古い会話リンク解決';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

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
      localHostId: 'local-pc',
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
    await router.requestHost('invoke', { op: 'channels.list', args: { hostId: 'own-pc-1' } });
    t.ok('U-4-3 の channels.list (invokeOn) は現状 local へ流れてしまい、自分の中継ホストを読めない',
      called.length === 1 && called[0][0] === 'local', JSON.stringify(called));
  }

  // ---- 2. desktop/remote-hosts.cjs 分離と --remote-hosts 起動時のチャット窓表示
  {
    const rh = require('../../desktop/remote-hosts.cjs');
    const mainSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'main.cjs'), 'utf8');
    t.ok('desktop/remote-hosts.cjs が一覧・状態・フォーマットを独立して提供する',
      typeof rh.createRemoteHosts === 'function' && rh.formatCode('123456') === '123 456');
    t.ok('desktop/main.cjs は --remote-hosts を再起動引数から外し、handleArgv に奪われない',
      !/remoteWindows\??\.handleArgv/.test(mainSrc) && mainSrc.includes('--remote-hosts'));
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
        { id: 'personal', kind: 'personal', name: 'Personal' },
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
    writeAddress(ls, { sessionId: 'rem-s1', hostId: 'host-mac' }, { workspaceId: 'ws-a' });
    t.ok('VIEW_KEY にリモートホストの会話とワークスペースを保存できる',
      readAddress(ls, { workspaceId: 'ws-a' })?.sessionId === 'rem-s1'
      && readAddress(ls, { workspaceId: 'ws-a' })?.hostId === 'host-mac'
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
        routes.initialNativeAddress?.sessionId === 'rem-s1' && routes.initialNativeAddress?.hostId === 'host-mac');

      routes.noteNativeAddress({ sessionId: 'rem-s2', hostId: 'host-win' });
      t.ok('リモートの会話を表示しても URL の履歴（frame.noteNative）には載せず、保存値（VIEW_KEY）は更新する',
        frameNoted.length === 0
        && readAddress(ls, { workspaceId: 'ws-a' })?.sessionId === 'rem-s2'
        && readAddress(ls, { workspaceId: 'ws-a' })?.hostId === 'host-win');

      // デスクトップ側では、リモート→ローカルへ戻したら古いリモート VIEW_KEY を消して pleiad-current に保つ
      const deskLs = memoryStorage({ [VIEW_KEY]: JSON.stringify({ channelId: 'home', sessionId: 'rem-old', hostId: 'host-mac' }) });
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
      initialAddress: { sessionId: 'rem-s2', hostId: 'host-mac' },
      currentId: () => null,
      sessions: () => [{ id: 'local-only' }],
      listReady: () => true,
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
      openedRemote.length === 1 && openedRemote[0][0] === 'rem-s2' && openedRemote[0][1]?.hostId === 'host-mac'
      && fallbackCount === 0);
  }

  // ---- 4b. prepareHost は止まっているクラウドを自動で起こさない（人の送信は host-router が起こす）
  {
    const src = fs.readFileSync(path.join(ROOT, 'web', 'client-wire', 'hosts.mjs'), 'utf8');
    const start = src.indexOf('app.prepareHost = async');
    const end = src.indexOf('app.requestHost = app.hostRouter.requestHost;', start);
    t.ok('起動時の復元・リンク解決の prepareHost は cloud-stopped のホストを勝手に起こさない',
      start >= 0 && end > start && !src.slice(start, end).includes('.wake('));
  }

  // ---- 4c. Opening a stopped-cloud conversation from a link neither wakes nor opens it; the notice's start action wakes once
  {
    const messages = [];
    const wakes = [];
    const selection = createMainConversationSelection({
      state: { current: null, sessions: [], busy: false, loadingSession: null },
      html: { t: key => key },
      sys(text, options = {}) { messages.push({ text, action: options.action ?? null }); return {}; },
      resolveConversationTarget: () => ({ kind: 'unavailable', state: 'cloud-stopped', hostId: 'cloud-x' }),
      hostStatusMessage: state => state,
      wakeHost: hostId => { wakes.push(hostId); return Promise.resolve(); },
      $: () => ({ open: false, close() {} }),
      currentHostId: () => 'cloud-x',
    });
    const opened = await selection.openConversation('s-cloud', { hostId: 'cloud-x' });
    t.ok('a link to a stopped-cloud conversation shows "sending starts it" and does not wake',
      opened === false && messages.length === 1 && messages[0].text === 'composer.place.cloudStopped' && wakes.length === 0);
    const action = messages[0].action;
    t.ok('the notice hands the UI one "start" action with the translated label',
      action !== null && action.label === translate('app.hostNotice.stopped.action'));
    await action.onStart();
    t.ok('only starting wakes that cloud once', wakes.length === 1 && wakes[0] === 'cloud-x');
  }

  // ---- 4d. 「起動する」を押して起きたら、開こうとした会話をそのまま開く。起きなかったら理由を出し、待つ間に別の会話へ移っていたら引き戻さない
  {
    const make = ({ woke, resolveAfterWake }) => {
      const messages = [];
      let awake = false;
      const prepared = [];
      const state = { current: null, sessions: [], busy: false, loadingSession: null };
      const selection = createMainConversationSelection({
        state,
        html: { t: (key, args) => (args ? `${key}:${args.error}` : key) },
        sys(text, options = {}) { messages.push({ text, action: options.action ?? null }); return {}; },
        resolveConversationTarget: () => (awake && resolveAfterWake ? { kind: 'unknown' } : { kind: 'unavailable', state: 'cloud-stopped', hostId: 'cloud-x' }),
        hostStatusMessage: s => `status-${s}`,
        wakeHost: () => { awake = true; return Promise.resolve(woke); },
        prepareHost: async hostId => { prepared.push(hostId); },
        $: () => ({ open: false, close() {} }),
        currentHostId: () => 'cloud-x',
      });
      return { messages, selection, state, prepared };
    };
    {
      const { messages, selection, prepared } = make({ woke: true, resolveAfterWake: true });
      await selection.openConversation('s-cloud', { hostId: 'cloud-x' });
      const before = prepared.length;
      await messages[0].action.onStart();
      t.ok('起こした後は、口が使えるまで待ってから、開こうとした会話をもう一度開く',
        prepared.length === before + 2 && messages.length === 2 && messages[1].text.startsWith('chat.sys.historyFailed'), JSON.stringify(messages.map(m => m.text)));
    }
    {
      const { messages, selection, prepared } = make({ woke: false, resolveAfterWake: false });
      await selection.openConversation('s-cloud', { hostId: 'cloud-x' });
      const before = prepared.length;
      await messages[0].action.onStart();
      t.ok('起こせなかったときは、開き直さず止まったままの理由を出す',
        prepared.length === before && messages.length === 2 && messages[1].text === 'chat.sys.historyFailed:status-cloud-stopped', JSON.stringify(messages.map(m => m.text)));
    }
    {
      const { messages, selection, state, prepared } = make({ woke: true, resolveAfterWake: true });
      await selection.openConversation('s-cloud', { hostId: 'cloud-x' });
      state.current = 'other-session';
      const before = prepared.length;
      await messages[0].action.onStart();
      t.ok('起こす間に別の会話へ移っていたら、その会話へ引き戻さない', messages.length === 1 && prepared.length === before + 1, JSON.stringify(messages.map(m => m.text)));
    }
  }
  // ---- 5. 古い会話リンクの解決（?open=&host=・#pleiad/hosts/...・通知・届かない時）
  {
    const linkHost = {
      location: { href: 'http://127.0.0.1:41000/?token=t1&open=s-old&host=host-a' },
      history: { replaceState: (_s, _t, url) => { linkHost.location.href = `http://127.0.0.1:41000${url}`; } },
    };
    const notify = setupMobileNotify({ host: linkHost, present: () => {}, openSession: () => {}, managedLifecycle: true });
    const req = notify.takeOpenTarget();
    t.ok('?open=<id>&host=<hostId> の古いリンクを取り出して URL から消す',
      req?.sessionId === 's-old' && req?.hostId === 'host-a' && linkHost.location.href === 'http://127.0.0.1:41000/?token=t1');

    const r1 = readFrameRoute('#pleiad/hosts/host-a/chats/sess-1');
    const a1 = r1 && nativeViewForRoute(r1);
    t.ok('#pleiad/hosts/<hostId>/chats/<sessionId> を (hostId, sessionId) に解決する',
      a1?.hostId === 'host-a' && a1?.sessionId === 'sess-1');

    const r2 = currentFrameRoute({ area: 'chats', path: ['host-b', 'sess-2'] });
    const a2 = nativeViewForRoute(r2);
    t.ok('#pleiad/chats/<hostId>/<sessionId> も (hostId, sessionId) に解決する',
      a2?.hostId === 'host-b' && a2?.sessionId === 'sess-2');

    const navSeen = [];
    const nav = createNotificationNavigation({
      openSession: async (id, opts) => { navSeen.push([id, opts]); return true; },
      openChannel: async () => true,
      openSettings: () => {},
      closeDrawer: () => {},
      resolveSession: () => ({ bot: true }),
    });
    await nav.open({ sessionId: 'sess-remote', hostId: 'host-a' });
    t.ok('通知からのリンク解決はリモート hostId をそのまま openSession へ渡す',
      navSeen.length === 1 && navSeen[0][0] === 'sess-remote' && navSeen[0][1]?.hostId === 'host-a');

    // wanted に { sessionId, hostId } を渡した起動で、ローカル一覧待ちせずに openNotification へ流す
    const wantedCalls = [];
    await restoreConversationAtStartup({
      wanted: { sessionId: 's-old', hostId: 'host-unreachable' },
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
      wantedCalls.length === 1 && wantedCalls[0]?.sessionId === 's-old' && wantedCalls[0]?.hostId === 'host-unreachable');
  }
}
