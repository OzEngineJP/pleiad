import { withPage } from '../lib/channels-page.mjs';
import { createFeed } from '../../web/channels/feed.mjs';
import { ownHostIdOrNull } from '../../web/host-ref.mjs';
import { createFeedOthers } from '../../web/channels/feed-others.mjs';
import { startHostOf } from '../../web/channels/start-host.mjs';

export const name = 'feed-others';
export const title = 'チャンネルの流れに、ホストの違うスレッドが日時の順に並ぶ。止まっているホストの分は題・返信の数・日時だけになり、操作は投稿のあるホストへ届く';

const MAC = 'pcbzzzzzzzzzzzzzzzzc7vwhhi';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const human = (id, at) => ({ id, channelId: 'c1', at, author: { kind: 'human' }, text: `本文 ${id}` });
const row = (id, at, more = {}) => ({ hostId: MAC, id, kind: 'thread', channelId: 'c1', title: `題 ${id}`, status: null, state: null, folder: null,
  createdAt: at, activityAt: at + 5, newsAt: at + 5, replyCount: 2, botIds: ['owl'], mentionAt: null, readAt: at + 5, ...more });

async function paging(t) {
  // Mac は 2 件ずつ読む。読み元（この PC）は全部読めている
  const stored = [10, 20, 30, 40, 50].map((at) => human(`m${at}`, at));
  const reads = [];
  const others = createFeedOthers({
    rows: () => [{ hostId: MAC, offline: false, rows: stored.map((p) => row(p.id, p.at)) }],
    invokeOn: async (hostId, op, args) => {
      reads.push({ hostId, op, ...args });
      const end = args.before ? stored.findIndex((p) => p.id === args.before) : stored.length;
      const posts = stored.slice(Math.max(0, end - 2), end);
      return { posts, nextBefore: end > 2 ? posts[0].id : null };
    },
    limit: () => 2, keep: (posts) => posts, onChange() {},
  });
  const own = [human('w15', 15), human('w45', 45)];
  const ids = () => others.merge(own, { older: false, newer: false }).map((p) => p.id).join(' ');
  others.open('c1', null);
  t.ok('文を読む前は、行だけの投稿が日時の順に並ぶ', ids() === 'm10 w15 m20 m30 m40 w45 m50', ids());
  await others.read();
  t.ok('続きのあるホストの、読めている所より前は出さない（後から間に割り込まない）', ids() === 'm40 w45 m50' && others.more(), ids());
  await others.readBefore(others.floor());
  t.ok('続きを読むと、読めた所まで並ぶ', ids() === 'm20 m30 m40 w45 m50', ids());
  await others.readBefore(others.floor());
  t.ok('最後まで読むと、全部が日時の順に並ぶ', ids() === 'm10 w15 m20 m30 m40 w45 m50' && !others.more(), ids());
  t.ok('ほかのホストの無いチャンネルでは、渡した投稿をそのまま返す', (() => {
    const none = createFeedOthers({ rows: () => [], invokeOn: async () => ({}), limit: () => 2, keep: (p) => p, onChange() {} });
    none.open('c1', null);
    return none.merge(own, { older: true, newer: false }) === own;
  })());
  others.close();
}

async function screen(t) {
  await withPage(async (ui) => {
    const calls = [], opened = [], menus = [];
    let macState = 'offline', offline = true, rows = [row('M', 150)], names = true;
    const pages = {
      own: { posts: [human('A', 100), human('B', 200)], summaries: { A: { count: 1, lastAt: 110, authors: [] } }, threads: [], rows: [], nextBefore: null },
      [MAC]: { posts: [human('M', 150)], summaries: { M: { count: 2, lastAt: 155, authors: [] } }, threads: [], rows: [], nextBefore: null },
    };
    const invokeOn = async (hostId, op, args) => {
      calls.push({ hostId, op, args });
      if (op === 'channels.get') return { id: 'c1', kind: 'channel', name: 'daily', members: ['owl'] };
      if (op === 'bots.list') return { bots: [{ id: 'owl', name: 'Owl', backend: 'claude' }] };
      if (op === 'channels.read') return structuredClone(pages[hostId ?? 'own']);
      return {};
    };
    const host = {
      state: { sessions: [], backends: [] },
      watchSession: async () => ({}), loadModes: async () => ({}), loadSkills: async () => [],
      createChannelPosts: ui.createChannelPosts, createComposerNotices: ui.createComposerNotices,
      renderAssistantMarkdown: text => text, createTocRowsPresentation: ui.createTocRowsPresentation, createThreadComposer: ui.createThreadComposer,
      invoke: (op, args) => invokeOn(null, op, args), invokeOn,
      side: { rowHost: (hostId) => (names ? hostId === MAC ? 'MacBook Pro' : 'Windows PC' : null) },
      otherRows: () => ({ channel: () => [{ hostId: MAC, offline, rows }], offline: (id) => id === MAC && offline }),
      ownHostId: () => ownHostIdOrNull(), localHost: () => ({ id: ownHostIdOrNull(), name: 'Windows PC' }), listFolders: async () => ({ folders: [] }),
      remoteHosts: () => ({ [MAC]: { name: 'MacBook Pro', online: macState !== 'offline' } }), plusHosts: () => [],
      openThread: (channelId, threadId, opts) => opened.push([threadId, opts?.hostId ?? null]),
      showChannelMenu: (_at, items) => menus.push(items),
    };
    const feed = createFeed(host);
    document.body.classList.add('channels');
    await feed.show({ kind: 'channel', id: 'c1' });
    await wait(0);
    const nodes = () => [...document.querySelectorAll('#chFeed .post')];
    const node = (id) => document.querySelector(`#chFeed .post[data-post-id="${id}"]`);
    const order = () => nodes().map((n) => n.dataset.postId).join(' ');

    t.ok('止まっているホストのスレッドも、日時の順に並ぶ', order() === 'A M B', order());
    t.ok('止まっているホストの分は、投稿の文と名前を出さない', !node('M').querySelector('.post-body, .post-head, .reactions') && !node('M').textContent.includes('本文'), node('M').textContent);
    t.ok('題・返信の数・日時・ホスト名は出す', ['題 M', '2', 'MacBook Pro'].every((x) => node('M').querySelector('.thread-summary').textContent.includes(x)), node('M').textContent);
    t.ok('止まっているホストへは読みに行かない', !calls.some((c) => c.hostId === MAC), JSON.stringify(calls.map((c) => c.hostId)));
    t.ok('この PC のスレッドにもホスト名を出す', node('A').querySelector('.ts-host')?.textContent === '· Windows PC', node('A').querySelector('.ts-host')?.textContent);
    node('M').querySelector('.post-tool.more').click();
    t.ok('止まっているホストのスレッドのメニューは、開くことと ID のコピーだけ', menus.at(-1)?.length === 2, String(menus.at(-1)?.length));
    node('M').querySelector('.thread-summary').click();
    t.ok('開くと、そのホストのスレッドになる', JSON.stringify(opened.at(-1)) === JSON.stringify(['M', MAC]), JSON.stringify(opened));

    offline = false;
    feed.workChanged();
    await wait(20);
    t.ok('ホストが戻ると、同じ場所で投稿の文になる', order() === 'A M B' && node('M').querySelector('.post-body')?.textContent.includes('本文 M'), node('M').textContent);
    await node('M').querySelector('.post-tool.quick').click();
    await wait(0);
    t.ok('リアクションは、投稿のあるホストへ届く', calls.filter((c) => c.op === 'channels.react').at(-1)?.hostId === MAC, JSON.stringify(calls.at(-1)));

    offline = true;
    feed.workChanged();
    await wait(0);
    t.ok('途中で切れると、題・返信の数・日時だけに戻る', order() === 'A M B' && !node('M').querySelector('.post-body'), node('M').textContent);

    rows = [...rows, row('N', 300, { replyCount: 0, newsAt: 300, readAt: 0 })];
    feed.workChanged();
    await wait(0);
    t.ok('増えた行が流れに載り、返信が無ければ数を出さない', order() === 'A M B N' && !node('N').textContent.includes('💬') && Boolean(node('N').querySelector('.unread-mark')), node('N')?.textContent);

    rows = [row('M', 150, { status: 'archive' })];
    feed.workChanged();
    await wait(0);
    t.ok('アーカイブしたスレッドは流れから外れる', order() === 'A B', order());

    // 始めるホスト
    const chip = document.querySelector('#chFeedCwdChip');
    t.ok('ホストが 2 つ以上なら、投稿を始めるホストが入力欄に出る', !chip.hidden && chip.textContent.includes('Windows PC'), chip.outerHTML.slice(0, 200));
    const send = async (text) => {
      const input = document.querySelector('#chFeedPrompt');
      input.textContent = text;
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
      await wait(0);
      document.querySelector('#chFeedSend').click();
      await wait(30);
    };
    const pick = async (id) => {
      chip.click();
      await wait(0);
      const radio = document.querySelector(`#chFeedCwdPop input[type=radio][value="${id}"]`);
      const disabled = radio.disabled;
      if (!disabled) radio.click();
      else document.querySelector('#chFeedCwdPop .host-picker-back').click();
      await wait(0);
      return disabled;
    };
    t.ok('止まっているホストは選べない', await pick(MAC) === true);
    macState = 'ready'; offline = false;
    feed.workChanged();
    t.ok('つながっているホストは選べる', await pick(MAC) === false && chip.textContent.includes('MacBook Pro'), chip.textContent);
    await send('Mac で始める');
    const posted = calls.filter((c) => c.op === 'channels.post');
    t.ok('投稿は選んだホストで始まる', posted.length === 1 && posted[0].hostId === MAC, JSON.stringify(posted));
    macState = 'offline'; offline = true;
    feed.workChanged();
    await send('切れた後');
    t.ok('選んだホストが途中で切れたら、黙って別のホストに替えず、書いた文を残して送らない', calls.filter((c) => c.op === 'channels.post').length === 1
      && document.querySelector('#chFeedSend').disabled && document.querySelector('#chFeedPrompt').textContent.includes('切れた後') && document.querySelector('#chFeedSend').title.includes('MacBook Pro'), document.querySelector('#chFeedSend').title);

    names = false; rows = [];
    feed.forgetChannel();
    await feed.show({ kind: 'channel', id: 'c1' });
    t.ok('ホスト名を出さない間は、足元に何も足さない', !document.querySelector('#chFeed .ts-host'));
    macState = 'ready'; offline = false;
    await feed.show({ kind: 'channel', id: 'c1', hostId: MAC });
    await wait(0);
    t.ok('別のホストから読んでも既定の手元を表示する', !chip.hidden && chip.textContent.includes('Windows PC'));
    await send('手元で始める');
    t.ok('手元を読み先で上書きしない', calls.filter(c => c.op === 'channels.post').at(-1)?.hostId === null);
    await wait(400);   // 既読の遅れが、画面を片付けた後に走らないように
  });
}

/** 始めるホスト。個人は一覧のホスト、組織は共有ホストだけ（web/workspace-hosts.mjs の threadHosts） */
function starting(t) {
  const [HERE, CLOUD] = ['h', 'c'].map((c) => c.repeat(26));
  const at = (more) => ({ ownHostId: () => HERE, localHost: () => ({ name: 'Here' }), workspace: () => null, remoteHosts: () => ({}), ...more });
  const channel = { id: 'c1', people: [] };
  const off = { offline: (id) => id === MAC };
  const two = { remoteHosts: () => ({ [MAC]: { name: 'Mac', online: true } }) };
  t.ok('個人でホストが 1 つなら選ばない', startHostOf(at(), channel, { at: HERE, chosen: null }) === null);
  t.ok('bot のメインのホストで始める', startHostOf(at(two), channel, { at: HERE, chosen: null, usual: MAC }).id === MAC);
  const stopped = startHostOf(at({ ...two, otherRows: () => off }), channel, { at: HERE, chosen: null, usual: MAC });
  t.ok('メインのホストが止まっていれば、つながっているホストを最初に選ぶ', stopped.id === HERE && !stopped.blocked
    && stopped.hosts.find((h) => h.id === MAC).available === false, JSON.stringify(stopped));
  t.ok('人が選んだ後に止まったら、替えずに送れなくする', (({ id, blocked }) => id === MAC && Boolean(blocked))(startHostOf(at({ ...two, otherRows: () => off }), channel, { at: HERE, chosen: MAC })));
  const org = (...hosts) => at({ ...two, workspace: () => ({ id: 'org', name: 'Acme', localShared: false, hosts }) });
  const cloud = { id: CLOUD, name: 'Cloud', kind: 'cloud', status: 'ready', workspaces: [{ tenantId: 'org', shared: true }] };
  const pc = { id: MAC, name: 'Mac', kind: 'pc', status: 'online', workspaces: [{ tenantId: 'org', shared: true }] };
  const own = { id: HERE, name: 'Here', kind: 'pc', status: 'online', workspaces: [{ tenantId: 'org', shared: false }] };
  const team = startHostOf(org(cloud, pc, own), channel, { at: CLOUD, chosen: null });
  t.ok('組織では共有ホストだけから選び、共有していないこの PC は出さない', team.hosts.map((h) => h.id).join() === `${CLOUD},${MAC}` && team.id === CLOUD, JSON.stringify(team));
  t.ok('共有ホストが読み先の 1 つだけなら選ばない。読み先と違えば、そこで始める', startHostOf(org(cloud, own), channel, { at: CLOUD, chosen: null }) === null
    && startHostOf(org(cloud, own), channel, { at: HERE, chosen: null }).id === CLOUD);
  const none = startHostOf(org(own), channel, { at: HERE, chosen: null });
  t.ok('組織に共有ホストが無ければ送れず、その理由を出す', none.id === null && none.blocked === none.none && none.none.includes('共有しているホストがありません'), JSON.stringify(none));
  const member = (host) => ({ ...host, workspaces: [{ tenantId: 'ORG', shared: true, ownerRole: 'member', ownerUid: 'u2' }] });
  const closed = startHostOf(org(member(pc), member(cloud)), channel, { at: HERE, chosen: null });
  t.ok('共有ホストの持ち主が誰もチャンネルに居なければ、ここで始められるホストが無いと出す', closed.id === null && closed.blocked === closed.none
    && closed.none.includes('始められるホストがありません'), JSON.stringify(closed));
  t.ok('持ち主がチャンネルに居れば、そのメンバーの PC とクラウドで始められる',
    startHostOf(org(member(pc), member(cloud)), { ...channel, people: [{ uid: 'u2' }] }, { at: HERE, chosen: null }).hosts.length === 2);
  const unread = startHostOf(at({ workspace: () => ({ name: 'Acme', localShared: false, hosts: [] }) }), channel, { at: HERE, chosen: null });
  t.ok('組織のホストの一覧を読めるまでは、送れないだけで「無い」とは言わない', Boolean(unread.blocked) && unread.none === null, JSON.stringify(unread));
}

export default async function (t) {
  starting(t);
  await paging(t);
  await screen(t);
}
