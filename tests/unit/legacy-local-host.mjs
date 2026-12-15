// 前の版が端末に残した「手元の印 'local'」と、手元のホストの ID が変わったときの動き。
//   - HostId は /^[a-z2-7]{26}$/ だけ。それ以外（'local'・'?'）は「ホストの印なし」で、'local' だけを見る分岐は持たない
//   - 下書き（pleiad-drafts-v1）: 印なしの下書きはどこへも送らず、文章は捨てない。開いて書けば手元の ID が付く
//   - 保存した画面（pleiad-view）: 印なしの会話として、手元のホストで開く
//   - 手元の ID が変わる（リモートを有効にした・Plus の「つなぎ直す」）: 古い画面へ新しい接続の出来事を渡さずに読み直す
import { isHostId, hostIdOf, placeKey, parsePlaceKey, isNoHost, setOwnHostSource, ownHostIdOrNull, isOtherHost } from '../../web/host-ref.mjs';
import { createClientTransport } from '../../web/transport.mjs';
import { restoreConversationAtStartup } from '../../web/conversation-startup.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createConversationDrafts } from '../../web/ui/data/conversation-drafts.mjs';
import { readAddress, toAddress, createClientNativeRoutes, VIEW_KEY } from '../../web/view-address.mjs';
import { panelHostKey } from '../../web/ui/side-tools/panel-host.mjs';

export const name = 'legacy-local-host';
export const title = '前の版の \'local\' を読む・\'?\' の鍵を作らない・手元の ID が変わっても会話の持ち主が割れない';

const OWN = 'ownhostownhostownhoqgp5zic';
const OWN_NEW = 'newownhost'.padEnd(26, 'z');
const ORG = 'hostorg'.padEnd(26, 'z');
const j = JSON.stringify;
const memoryStorage = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), map: m };
};
const failure = (fn) => { try { fn(); return null; } catch (e) { return e; } };

export default async function (t) {
  setOwnHostSource(() => OWN);

  // ---- HostId の形
  t.ok('HostId は小文字と 2〜7 の 26 字だけ', isHostId(OWN) && isHostId(ORG) && isHostId(OWN_NEW));
  t.ok('\'local\'・\'?\'・空・長さ違い・大文字は HostId ではない',
    ![ 'local', '?', '', 'host-a', OWN.toUpperCase(), `${OWN}a`, null, undefined, 7 ].some(isHostId));
  t.ok('HostId でない値の宛先は NO_HOST で失敗する（\'local\' へも \'?\' へも送らない）',
    ['local', '?', ''].every(v => isNoHost(failure(() => hostIdOf(v, 'test')))));
  t.ok('placeKey は HostId でない印の鍵を作らず、前の形の鍵も読まない',
    isNoHost(failure(() => placeKey('?', 's1'))) && isNoHost(failure(() => placeKey('local', 's1')))
    && parsePlaceKey(`local\u0000s1`) === null && parsePlaceKey(`?\u0000s1`) === null && parsePlaceKey(placeKey(ORG, 's1'))?.id === 's1');
  t.ok('自分のホストの ID を HostId でない値で答える口は「分からない」と見る',
    (() => { setOwnHostSource(() => 'local'); const r = ownHostIdOrNull() === null && !isOtherHost('local'); setOwnHostSource(() => OWN); return r; })());

  // ---- 前の版の下書き: hostId: 'local' が付いた手元の下書き
  {
    const storage = memoryStorage({
      'pleiad-drafts-v1': j([['s1', { text: '前の版の書きかけ', attached: [], dirty: true, hostId: 'local' }]]),
    });
    const sent = [];
    const router = createHostRouter({
      localHostId: () => OWN,
      localRequestHost: async (command, args) => { sent.push({ host: 'own', command, args }); return {}; },
      hostConnections: { hostConnection: id => ({ hostId: id, kind: 'desktop', state: 'ready', generation: 1, command: async (command, args) => { sent.push({ host: id, command, args }); return {}; } }) },
    });
    let n = 0;
    const drafts = createConversationDrafts({
      storage, randomId: () => `r${++n}`, changed: () => {}, generation: () => 0, notConnected: () => 'not connected',
      request: args => router.requestHost('saveDraft', args),
      sessionExists: async () => true,
      hostOf: id => router.knownHostOfSession(id),
      hostReady: () => true,
    });
    const loaded = drafts.get('s1');
    t.ok('前の版の下書きは文章を残して読む（捨てない）', loaded?.text === '前の版の書きかけ' && loaded.dirty === true, j(loaded));
    t.ok('読んだ下書きは \'local\' の印を持たない（印なし）', loaded?.hostId === undefined, j(loaded));
    router.noteSessionHost('s1', ORG); // 別のホストに同じ ID があっても送らない
    await drafts.flush();
    t.ok('印なしの下書きは、どこへも送らない（存在しないホストへ送らない）', sent.length === 0, j(sent));
    t.ok('送れなくても下書きの文章は残る', drafts.get('s1')?.text === '前の版の書きかけ');
    // その会話を開いて書けば、手元の ID が付く
    router.setCurrent(OWN, 's1');
    await drafts.edit('s1', { text: '前の版の書きかけ。続き', attached: [] }, { debounce: false });
    const after = drafts.get('s1');
    t.ok('開いて書けば、下書きは手元の ID を持ち、手元へ送る', after?.hostId === OWN && sent.some(s => s.host === 'own' && s.command === 'saveDraft'), j({ after, sent: sent.map(s => s.host) }));
  }

  // 古い ID も形は正しい。宛先を推測せず、会話を新しい ID で開いて編集したときに付け替える。
  {
    const storage = memoryStorage({
      'pleiad-drafts-v1': j([['s1', { text: '書きかけ', attached: [], dirty: true, hostId: OWN }]]),
    });
    const sent = [];
    const drafts = createConversationDrafts({
      storage, randomId: () => 'rev', changed() {}, generation: () => 0, notConnected: () => 'not connected',
      request: async args => { sent.push(args.hostId); return {}; },
      hostOf: () => OWN_NEW, hostReady: id => id === OWN_NEW,
    });
    await drafts.flush();
    t.ok('古い ID に接続できない間は下書きを端末に残す', !sent.length && drafts.get('s1')?.text === '書きかけ');
    await drafts.edit('s1', { text: '書きかけの続き', attached: [] }, { debounce: false });
    t.ok('編集後は新しい ID にだけ保存する', sent.length === 1 && sent[0] === OWN_NEW, j(sent));
  }

  // ---- 前の版の保存した画面: pleiad-view の hostId: 'local'
  {
    const stored = { channelId: 'home', sessionId: 's1', hostId: 'local' };
    const storage = memoryStorage({ [VIEW_KEY]: j(stored) });
    const address = readAddress(storage);
    t.ok('保存した画面の \'local\' は印なしの会話に落ちる', address?.sessionId === 's1' && !('hostId' in address), j(address));
    t.ok('toAddress も HostId でない印を持たない', !('hostId' in (toAddress(stored) ?? {})) && toAddress({ ...stored, hostId: ORG })?.hostId === ORG);

    const prevLoc = globalThis.location, prevLs = globalThis.localStorage;
    globalThis.location = { hash: '', search: '' };
    globalThis.localStorage = storage;
    try {
      const routes = createClientNativeRoutes({
        frame: { noteNative() {}, navigate() {} }, state: { current: null }, nativeAddress: null, lastChannelAddress: null,
        channelsUi: { setTab() {}, show: d => d, panelSession: () => null }, panels: { browserDestinationChanged() {} },
        storage,
      });
      const start = routes.initialNativeAddress;
      const opened = [];
      await restoreConversationAtStartup({
        initialAddress: start, initialRoute: routes.initialNativeRoute,
        currentId: () => null, listReady: () => false, sessions: () => [{ id: 's1' }],
        openGate: { checkpoint: () => ({ stale: () => false }) },
        select: async id => opened.push(id), openHostSession: async () => opened.push('remote'),
        onFirstList() {}, loadThreadIndex() {}, refreshList: async () => {}, historyFailed: () => false, startFrame() {},
      });
      t.ok('起動時に手元の会話だけを開いた', opened.join() === 's1', j(opened));
      t.ok('起動で、保存した画面を手元のホストの会話として開く（ほかのホストの印を持たない）',
        start?.sessionId === 's1' && !isOtherHost(start.hostId) && !start.hostId, j(start));
      t.ok('起動の経路は手元の会話 s1', routes.initialNativeRoute?.area === 'chats' && routes.initialNativeRoute.path.join('/') === 's1', j(routes.initialNativeRoute));
    } finally {
      if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
      if (prevLs === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLs;
    }
  }

  // ---- パネルの鍵: ホストが分からない会話は鍵を作らない（'?' で束ねない）
  t.ok('panelHostKey は、ホストが分からなければ null、分かれば鍵', panelHostKey(null, 's1') === null && panelHostKey('?', 's1') === null
    && panelHostKey('local', 's1') === null && panelHostKey(ORG, 's1') === placeKey(ORG, 's1'));

  // 再接続の hello で自分の ID が変わったら、以前の表を使う画面には新しい出来事を渡さない。
  let reloads = 0;
  const { transport } = createClientTransport({
    document: null, location: { reload: () => reloads++ }, message: key => key, canSend: () => true,
  });
  const seen = [];
  transport.subscribe(frame => seen.push(frame.hostId));
  function connect(hostId) {
    const socket = {};
    transport.attach(socket, {});
    socket.onmessage({ data: j({ kind: 'ready', hostId }) });
    return socket;
  }
  connect(OWN);
  connect(OWN);
  t.ok('同じ ID なら再読み込みは不要', reloads === 0 && seen.length === 2);
  const changed = connect(OWN_NEW);
  changed.onmessage({ data: j({ kind: 'event', hostId: OWN_NEW }) });
  t.ok('新しい ID で一度だけ読み直し、古い画面には通知しない', reloads === 1 && seen.length === 2 && !transport.ready);
  setOwnHostSource(null);
}
