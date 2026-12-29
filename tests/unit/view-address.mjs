// いま見ている場所のアドレス（web/view-address.mjs）。通知の一覧・検索・脇の行が渡す行き先の形を 1 つにし、見ている場所を 1 つで残す。
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { toAddress, toShowDetail, storedAddress, sameAddress, readAddress, HOME, VIEW_KEY } from '../../web/view-address.mjs';
import { createNativeNavigation, createClientNativeRoutes, readLegacyFrameRoute } from '../../web/view-address.mjs';

export const name = 'view-address';
export const title = '見ている場所のアドレス: 通知・検索・channels:show の形をまとめる・残す・前の版の印を読む';

const memoryStorage = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
};

const OWN = 'ownhostownhostownhoqgp5zic';
// 別のホストの実 ID（/^[a-z2-7]{26}$/）
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt';
const STUDIO = 'hoststudiozzzzzzzzzzzzzzzz';

export default async function (t) {
  setOwnHostSource(() => OWN);
  const events = [];
  const opening = Promise.withResolvers();
  const nav = createNativeNavigation({
    navigate: (route, detail) => events.push({ route, detail }),
    setTab: tab => events.push(tab),
    openSession: () => opening.promise,
    openChannels: (view, postId) => {
      if (!view) return { kind: 'bot', id: 'default' };
      return postId ? { kind: 'channel', id: 'c', threadId: postId } : true;
    },
    onDisplayed: (address, route) => events.push({ address, route }),
  });
  nav.open({ channelId: 'c', postId: 'p' });
  t.ok('投稿の位置を URL 用の経路と分けて枠に渡す', events[0].route.path.join('/') === 'channel/c' && events[0].detail.postId === 'p');
  const old = nav.applyRoute({ area: 'chats', path: ['s'] });
  const redirect = await nav.applyRoute({ area: 'channels', path: ['channel', 'c'] }, { postId: 'p' });
  opening.resolve();
  t.ok('スレッドへ移った表示結果を枠へ返し、先に開いた会話は完了を通知しない', redirect.path.join('/') === 'channel/c/p' && await old === false && events.filter(e => e.address).length === 1);
  const defaultRoute = await nav.applyRoute({ area: 'channels', path: [] });
  t.ok('Channels の既定の行き先は新しい移動を始めずに枠へ返す', defaultRoute.path.join('/') === 'bot/default' && events.filter(e => e.detail).length === 1);
  nav.dispose();
  t.ok('解除した移動口を呼んでも表示しない', await nav.applyRoute({ area: 'chats', path: [] }) === false);
  t.ok('旧版の会話を枠の経路へ復元できる', readLegacyFrameRoute(memoryStorage({ 'pleiad-current': 's9' })).path[0] === 's9');
  // 枠の navigate(path, { hostId }) の hostId は、会話を開く口（openSession）まで届く（一覧の行は自分のホスト ID を渡す）
  const hostSeen = [];
  const hostNav = createNativeNavigation({
    navigate: () => {}, setTab: () => {}, openChannels: () => true, onDisplayed: () => {},
    openSession: address => { hostSeen.push(address); },
  });
  await hostNav.applyRoute({ area: 'chats', path: ['s_dup'] }, { hostId: OWN });
  await hostNav.applyRoute({ area: 'chats', path: ['s_plain'] });
  hostNav.dispose();
  t.ok('枠の移動で渡した hostId を、会話を開く口へそのまま渡す（渡さなければ付けない）',
    hostSeen[0]?.sessionId === 's_dup' && hostSeen[0]?.hostId === OWN
    && hostSeen[1]?.sessionId === 's_plain' && !('hostId' in hostSeen[1]), JSON.stringify(hostSeen));
  // ---- 形をまとめる
  const j =(v) => JSON.stringify(v);
  t.ok('会話（通知の target）は一時チャットのスレッド。発言へ送るなら uuid', j(toAddress({ sessionId: 's1', uuid: 'u1' })) === j({ channelId: HOME, sessionId: 's1', uuid: 'u1' }));
  t.ok('通知の target のチャンネル・スレッド・投稿', j(toAddress({ channelId: 'c_1', threadId: 'p_0', postId: 'p_2' })) === j({ channelId: 'c_1', threadId: 'p_0', postId: 'p_2' }));
  t.ok('channels:show の detail（チャンネル・スレッド・投稿）', j(toAddress({ kind: 'channel', id: 'c_1', threadId: 'p_0', postId: 'p_2' })) === j({ channelId: 'c_1', threadId: 'p_0', postId: 'p_2' }));
  t.ok('channels:show の detail（bot のページ・ルーティン）', j(toAddress({ kind: 'bot', id: 'b_1' })) === j({ botId: 'b_1' }) && j(toAddress({ kind: 'routine', id: 'r_1' })) === j({ routineId: 'r_1' }));
  t.ok('わからない形・空は null', toAddress(null) === null && toAddress({}) === null && toAddress({ kind: 'channel' }) === null && toAddress('x') === null);
  t.ok('hostId は行き先に残る（複数のホストの画面の通知・URL 以外の行き先）', toAddress({ sessionId: 's1', hostId: HOST_B })?.hostId === HOST_B
    && toAddress({ channelId: 'c_1', hostId: HOST_B })?.hostId === HOST_B && !('hostId' in toAddress({ channelId: 'c_1' })));
  t.ok('空の threadId・postId は持たない', j(toAddress({ channelId: 'c_1', threadId: null, postId: '' })) === j({ channelId: 'c_1' }));

  // ---- channels:show へ戻す
  t.ok('会話は channels:show にしない', toShowDetail(toAddress({ sessionId: 's1' })) === null);
  t.ok('スレッドの投稿は channels:show の detail に戻る', j(toShowDetail(toAddress({ channelId: 'c_1', threadId: 'p_0', postId: 'p_2' }))) === j({ kind: 'channel', id: 'c_1', threadId: 'p_0', postId: 'p_2' }));
  t.ok('一時チャットの流れは id home のチャンネルとして開く', j(toShowDetail(toAddress({ kind: 'channel', id: 'home' }))) === j({ kind: 'channel', id: 'home' }));
  t.ok('bot・ルーティン', j(toShowDetail({ botId: 'b_1' })) === j({ kind: 'bot', id: 'b_1' }) && j(toShowDetail({ routineId: 'r_1' })) === j({ kind: 'routine', id: 'r_1' }));

  // ---- 残す形・同じ場所
  t.ok('残す形は送る先（uuid・postId）を持たない', j(storedAddress({ channelId: HOME, sessionId: 's1', uuid: 'u' })) === j({ channelId: HOME, sessionId: 's1' }));
  t.ok('同じ場所かは送る先を見ない', sameAddress({ channelId: 'c', threadId: 't', postId: 'p' }, { channelId: 'c', threadId: 't' }) && !sameAddress({ channelId: 'c' }, { channelId: 'c', threadId: 't' }));

  // ---- 読む
  t.ok('残したアドレスを読む', j(readAddress(memoryStorage({ [VIEW_KEY]: j({ channelId: 'c_1', threadId: 'p_0' }) }))) === j({ channelId: 'c_1', threadId: 'p_0' }));
  t.ok('無ければ前の版の「開いていた会話」から', j(readAddress(memoryStorage({ 'pleiad-current': 's9' }))) === j({ channelId: HOME, sessionId: 's9' }));
  t.ok('壊れていたら前の版の印へ・どちらも無ければ null', j(readAddress(memoryStorage({ [VIEW_KEY]: '{', 'pleiad-current': 's9' }))) === j({ channelId: HOME, sessionId: 's9' })
    && readAddress(memoryStorage()) === null);

  const prevLoc = globalThis.location, prevLs = globalThis.localStorage, prevHistory = globalThis.history;
  globalThis.location = { hash: '' };
  globalThis.localStorage = memoryStorage();
  try {
    const frameNoted = [];
    const frameNavigated = [];
    const shownChannels = [];
    const ports = {
      frame: {
        noteNative: (a) => frameNoted.push(a),
        navigate: (r, d) => frameNavigated.push({ r, d }),
      },
      state: { current: null },
      nativeAddress: null,
      lastChannelAddress: null,
      channelsUi: {
        setTab() {},
        show: (detail) => {
          shownChannels.push(detail);
          routes.noteNativeAddress(detail);
          return detail;
        },
        panelSession: () => 'remote-session',
      },
      panels: { browserDestinationChanged() {} },
    };
    const routes = createClientNativeRoutes(ports);
    globalThis.history = { replaceState(_state, _title, url) { globalThis.location = url; } };
    for (const [hash, expected] of [
      ['#pleiad/channels/channel/c_link/root', ['host', STUDIO, 'channel', 'c_link', 'root']],
      ['#pleiad/channels/channel/c_link/root?msg=reply', ['host', STUDIO, 'channel', 'c_link', 'root']],
      ['#pleiad/channels/host/' + HOST_B + '/channel/c_link/root', ['host', HOST_B, 'channel', 'c_link', 'root']],
      ['#pleiad/chats/s_link', [STUDIO, 's_link']],
    ]) {
      globalThis.location = new URL('https://example.test/?workspace=test&host=' + STUDIO + hash);
      const start = createClientNativeRoutes(ports);
      t.ok('起動時の住所にリンクのホストを含める ' + hash, j(start.initialNativeRoute.path) === j(expected)
        && location.search === '?workspace=test' && location.hash.endsWith(expected.join('/') + (hash.includes('?') ? '?msg=reply' : '')));
    }
    globalThis.location = { hash: '' };
    routes.noteNativeAddress({ kind: 'channel', id: 'c_local' });
    t.ok('手元のチャンネルでは lastChannelAddress と frame.noteNative を更新する',
      ports.lastChannelAddress?.id === 'c_local' && frameNoted.length === 1 && frameNoted[0].channelId === 'c_local');
    routes.nativeNavigation.open({ kind: 'channel', id: 'c_remote', hostId: STUDIO });
    t.ok('別ホストも枠と最後のチャンネルにホストを残す',
      frameNoted.at(-1).hostId === STUDIO && ports.lastChannelAddress.hostId === STUDIO);
    await routes.nativeNavigation.applyRoute({ area: 'channels', path: ['host', STUDIO, 'channel', 'c_remote', 'thread'] });
    t.ok('履歴からもそのホストのスレッドを開く', shownChannels.at(-1).hostId === STUDIO && shownChannels.at(-1).threadId === 'thread');
    const rejected = await routes.nativeNavigation.applyRoute({ area: 'channels', path: ['host', 'bad', 'channel', 'c_wrong'] });
    t.ok('履歴のホストが壊れていても手元で開かない', rejected === false && shownChannels.at(-1).hostId === STUDIO);
    routes.noteNativeAddress({ sessionId: 's_remote', hostId: STUDIO });
    t.ok('会話の履歴にもホストを残す', frameNoted.at(-1).sessionId === 's_remote' && frameNoted.at(-1).hostId === STUDIO);
    const searched = [];
    const tabs = [];
    ports.openFromSearch = (id, jump, hostId) => { searched.push({ id, jump, hostId }); };
    ports.channelsUi.setTab = (tab) => tabs.push(tab);
    routes.nativeNavigation.open({ sessionId: 's_remote', hostId: STUDIO });
    routes.nativeNavigation.open({ sessionId: 's_remote', uuid: 'u_1', hostId: STUDIO });
    t.ok('ほかのホストの会話は URL を通さず、Chats の面へ移してホストを添えて開く（発言の位置も渡す）',
      frameNavigated.length === 0 && tabs.join(',') === 'chats,chats'
      && searched.length === 2 && searched.every(s => s.id === 's_remote' && s.hostId === STUDIO)
      && searched[0].jump === null && searched[1].jump?.uuid === 'u_1',
      j({ frameNavigated, tabs, searched }));
    routes.nativeNavigation.open({ sessionId: 's_local', uuid: 'u_2' });
    routes.nativeNavigation.open({ sessionId: 's_own', hostId: OWN });
    t.ok('手元の会話は今までどおり URL の経路で開く（ホストの口を使わない）',
      searched.length === 2 && frameNavigated.length === 2
      && frameNavigated[0].r.area === 'chats' && frameNavigated[0].r.path.join('/') === 's_local' && frameNavigated[0].d.uuid === 'u_2'
      && frameNavigated[1].r.path.join('/') === 's_own',
      j({ frameNavigated, searched }));
  } finally {
    if (prevHistory === undefined) delete globalThis.history; else globalThis.history = prevHistory;
    if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
    if (prevLs === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLs;
  }
}
