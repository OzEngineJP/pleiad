import { createStore } from 'zustand/vanilla';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { createWorkspaceHostGate } from '../../web/workspace-host-gate.mjs';
import { createOtherRows } from '../../web/rows/other-rows.mjs';
import { channelHosts } from '../../web/workspace-hosts.mjs';
import { createHostActivity } from '../../web/host-activity.mjs';
import { renderOutbox } from '../../web/generated/react.mjs';
import { withChannel, withPage } from '../lib/channels-page.mjs';
import { createFeed } from '../../web/channels/feed.mjs';
import { ownHostIdOrNull } from '../../web/host-ref.mjs';
import { createFeedOthers } from '../../web/channels/feed-others.mjs';
import { channelSchedules, startHostOf, unshared, hostBlocked } from '../../web/channels/start-host.mjs';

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
  let fail = true;
  const others = createFeedOthers({
    rows: () => [{ hostId: MAC, offline: false, rows: stored.map((p) => row(p.id, p.at)) }],
    invokeOn: async (hostId, op, args) => {
      reads.push({ hostId, op, ...args });
      if (fail) { fail = false; throw new Error('temporary'); }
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
  await others.read();
  t.ok('行が変わらなくても読み直せる', reads.length === 2 && !others.get('m50')?.away);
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
    const previousInput = globalThis.HTMLInputElement;
    globalThis.HTMLInputElement = window.HTMLInputElement;
    const menu = ui.createMenuPresentation();
    const selected = [];
    menu.open(10, 10, [{ label: '別のホストで新しいチャット', picker: () => ({
      hosts: ['A', 'B', 'C'].map(id => ({ id, name: id, available: id !== 'A' })),
      onSelectMain: id => selected.push(id),
    }) }]);
    document.querySelector('.pop.menu [role="menuitem"]').click();
    await wait(0);
    const choices = document.querySelectorAll('.host-picker-option input');
    t.ok('最初に使えるホストへフォーカス', document.activeElement === choices[1]);
    const press = (node, key) => node.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    t.ok('矢印の既定の選択を止め、フォーカスだけ移す', !press(choices[1], 'ArrowDown') && document.activeElement === choices[2] && !selected.length);
    press(choices[2], 'Enter');
    t.ok('Enter で一度だけ実行', selected.join() === 'C');
    menu.close();
    globalThis.HTMLInputElement = previousInput;
    const calls = [], opened = [], menus = [];
    let macState = 'offline', offline = true, rows = [row('M', 150)], names = true;
    const pages = {
      own: { posts: [human('A', 100), human('B', 200)], summaries: { A: { count: 1, lastAt: 110, authors: [] } }, threads: [], rows: [], nextBefore: null },
      [MAC]: { posts: [human('M', 150)], summaries: { M: { count: 2, lastAt: 155, authors: [] } }, threads: [], rows: [], nextBefore: null },
    };
    const invokeOn = async (hostId, op, args) => {
      calls.push({ hostId, op, args });
      if (op === 'channels.get') return { id: args.channelId, kind: 'channel', name: 'daily', cwd, threadStatuses: [], members: ['owl'] };
      if (op === 'bots.list') return { bots: [{ id: 'owl', name: 'Owl', backend: 'claude' }] };
      if (op === 'channels.read') return structuredClone(pages[hostId ?? 'own']);
      return {};
    };
    const store = createStore(() => ({ connectionNotice: { kind: 'hidden' } }));
    let composer, placeState, edits = 0;
    let cwd = '/first';
    const uploads = [];
    const hostActivity = createHostActivity();
    const plan = { kind: 'post', channelId: 'c1', id: 'remote', at: Date.now() + 600000, args: { prompt: '予約の投稿' } };
    const host = {
      hostActivity, renderOutbox, schedules: () => [],
      requestAttachment: async (op, args) => {
        if (op === 'attachStart') { uploads.push(args.hostId); return { uploadId: uploads.length }; }
        return { path: '/files/' + args.uploadId, kind: 'file' };
      },
      state: { sessions: [], backends: [] },
      watchSession: async () => ({}), loadModes: async () => ({}), loadSkills: async () => [],
      createChannelPosts: ui.createChannelPosts, createComposerNotices: ui.createComposerNotices,
      renderAssistantMarkdown: text => text, createTocRowsPresentation: ui.createTocRowsPresentation, createThreadComposer: opts => {
        placeState = opts.placeState;
        return composer = ui.createThreadComposer({
          ...opts, connection: { store }, edit: { ...opts.edit, send: async () => { edits++; return false; } },
        });
      },
      invoke: (op, args) => invokeOn(null, op, args), invokeOn,
      side: { rowHost: (hostId) => (names ? hostId === MAC ? 'MacBook Pro' : 'Windows PC' : null) },
      otherRows: () => ({ channel: () => [{ hostId: MAC, offline, rows }], offline: (id) => id === MAC && offline }),
      ownHostId: () => ownHostIdOrNull(), localHost: () => ({ id: ownHostIdOrNull(), name: 'Windows PC' }), listFolders: async () => ({ folders: [] }),
      remoteHosts: () => ({ [MAC]: { name: 'MacBook Pro', online: macState !== 'offline' } }), plusHosts: () => [],
      openThread: (channelId, threadId, opts) => opened.push([threadId, opts?.hostId ?? null]),
      showChannelMenu: (_at, items) => menus.push(items),
    };
    let settings = 0;
    const scope = { id: 'org', localShared: true, localAccepts: false, hosts: [] };
    host.workspace = () => scope;
    host.openSharing = () => settings++;
    const feed = createFeed(host);
    document.body.classList.add('channels');
    await feed.show({ kind: 'channel', id: 'c1' });
    const submit = document.querySelector('#chFeedSend');
    const notice = () => document.querySelector('#chFeedComposer .conn-note[data-kind=host]');
    composer.input.value = '確認をお願いします';
    await wait(30);
    notice()?.querySelector('button')?.click();
    t.ok('共有を切った PC では理由と共有の設定への入口が残る', submit.disabled && settings === 1 && notice()?.textContent.includes('この PC を共有'));
    store.setState({ connectionNotice: { id: 'placeGrace', sendBlocked: true, kind: 'host', title: '契約終了', actionLabel: '移行', secondaryLabel: '再開' } });
    await wait(30);
    t.ok('個人の送信停止とチーム共有の案内は重ねない', notice()?.textContent === '契約終了移行再開'
      && document.querySelectorAll('#chFeedComposer .conn-note[data-kind=host]').length === 1);
    store.setState({ connectionNotice: { kind: 'hidden' } });
    await wait(30);
    t.ok('個人の案内が消えると共有の案内に戻る', notice()?.textContent.includes('この PC を共有'));
    host.plusBrowser = () => true;
    feed.hostsChanged();
    await wait(30);
    t.ok('ブラウザー版では共有ホストが無い見出しだけを出す', submit.disabled && notice()?.textContent === 'チームに共有しているホストがありません' && !notice().querySelector('button'));
    host.plusBrowser = () => false;
    scope.localAccepts = true;
    scope.localNeedsFolder = true;
    feed.hostsChanged();
    await wait(30);
    t.ok('共有をオンにしたらフォルダーの登録を案内', submit.disabled && notice()?.textContent.includes('フォルダー'));
    scope.localNeedsFolder = false;
    feed.hostsChanged();
    await wait(30);
    t.ok('フォルダー登録後は書きかけをそのまま送れる', !submit.disabled && composer.input.value === '確認をお願いします');
    submit.click();
    await wait(30);
    t.ok('開き直さずに元の文で投稿できる', calls.some(c => c.op === 'channels.post' && c.hostId === null && c.args.text === '確認をお願いします'));
    calls.length = 0;
    host.workspace = () => null;
    feed.hostsChanged();
    composer.edit.begin({ id: 'A', time: '10:02', tail: { save: true } }, { text: '修正', attached: [] });
    store.setState({ connectionNotice: { id: 'placeExpired', sendBlocked: true, kind: 'hidden' } });
    await composer.edit.send();
    t.ok('ログイン期限切れの間は編集を保存できない', edits === 0 && composer.edit.active);
    store.setState({ connectionNotice: { kind: 'hidden' } });
    await composer.edit.send();
    t.ok('ログインすると再び保存できる', edits === 1);
    composer.edit.cancel();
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

    localStorage.setItem('pleiad-channel-view', JSON.stringify({ view: 'board' }));
    feed.forgetChannel();
    await feed.show({ kind: 'channel', id: 'c1' });
    await wait(10);
    document.querySelector('[data-thread="M"] .bd-more').click();
    t.ok('停止中のカードも開くことと ID のコピーだけ', menus.at(-1).length === 2, String(menus.at(-1).length));
    localStorage.removeItem('pleiad-channel-view');
    feed.forgetChannel();
    await feed.show({ kind: 'channel', id: 'c1' });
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
    cwd = '/second';
    feed.onEvent({ type: 'channelsChanged', hostId: MAC, channel: { id: 'c1', cwd } });
    await wait(0);
    t.ok('別ホストの変更後に作業フォルダーを更新', placeState().cwd === cwd, placeState().cwd);
    const botLoads = () => calls.filter(c => c.hostId === MAC && c.op === 'bots.list').length;
    const before = botLoads();
    feed.onEvent({ type: 'botsChanged', hostId: MAC, bot: { id: 'owl' } });
    await wait(0);
    t.ok('別ホストの bot 変更を読み直す', botLoads() > before);
    composer.input.value = '下書き';
    await feed.show({ kind: 'channel', id: 'c2' });
    await feed.show({ kind: 'channel', id: 'c1' });
    t.ok('書きかけと送り先を一緒に復元', composer.input.value === '下書き' && chip.textContent.includes('MacBook Pro'), chip.textContent);
    await pick(ownHostIdOrNull());
    const upload = composer.attach.attachFiles([{ name: 'note.txt', size: 0, type: 'text/plain' }]);
    await pick(MAC);
    await upload;
    document.querySelector('#chFeedSend').click();
    await wait(30);
    const posted = calls.filter((c) => c.op === 'channels.post');
    t.ok('投稿は選んだホストで始まる', posted.length === 1 && posted[0].hostId === MAC, JSON.stringify(posted));
    t.ok('添付の後でホストを替えたら新しいホストに置き直して本文と添付を送る',
      uploads[1] === MAC && posted[0]?.args.attachments?.[0].path === '/files/2' && posted[0].args.text.includes('/files/2'), JSON.stringify(posted));
    await pick(ownHostIdOrNull());
    composer.input.value = '確認をお願いします';
    await composer.attach.attachFiles([{ name: 'note.txt', size: 0, type: 'text/plain' }]);
    composer.attach.restore(JSON.parse(JSON.stringify(composer.attach.items)));
    await pick(MAC);
    document.querySelector('#chFeedSend').click();
    await wait(30);
    t.ok('元ファイルのない添付は送り直しを案内して投稿を残す', calls.filter(c => c.op === 'channels.post').length === 1
      && composer.el.textContent.includes('添付し直してください') && composer.attach.items.length === 1);
    composer.clear();
    hostActivity.setSchedules(MAC, [plan, { ...plan, id: 'reply', threadId: 'M' }]);
    await pick(ownHostIdOrNull());
    const replies = channelSchedules({ ...host, viewHostId: () => MAC }, 'c1', 'M');
    t.ok('返信の予約はそのスレッドと同じホストだけ', replies.length === 1 && replies[0].hostId === MAC && replies[0].id === 'reply'
      && !channelSchedules(host, 'c1', 'M').length);
    feed.schedulesChanged();
    const planned = () => document.querySelector('#chFeed [data-schedule-id="remote"]');
    t.ok('別のホストの流れの予約だけを表示', planned() && !document.querySelector('#chFeed [data-schedule-id="reply"]'));
    for (const [index, op] of [[0, 'sessions.sendScheduledNow'], [2, 'sessions.cancelSchedule'], [1, 'sessions.cancelSchedule']]) {
      planned()?.querySelectorAll('.acts button')[index].click();
      await wait(0);
      t.ok('予約のホストに操作を送る ' + index, calls.some(c => c.hostId === MAC && c.op === op && c.args.id === plan.id));
    }
    t.ok('予約の編集で送り先も戻る', chip.textContent.includes('MacBook Pro'));
    await pick(MAC);
    macState = 'offline'; offline = true;
    hostActivity.drop(MAC);
    feed.workChanged();
    t.ok('停止中は予約と理由を残し操作を止める', planned()?.textContent.includes('MacBook Pro') && planned().querySelectorAll('.acts button:disabled').length === 3);
    await send('切れた後');
    t.ok('選んだホストが途中で切れたら、黙って別のホストに替えず、書いた文を残して送らない', calls.filter((c) => c.op === 'channels.post').length === 1
      && document.querySelector('#chFeedSend').disabled && document.querySelector('#chFeedPrompt').textContent.includes('切れた後') && document.querySelector('#chFeedSend').title.includes('MacBook Pro'), document.querySelector('#chFeedSend').title);

    names = false; rows = [];
    feed.forgetChannel();
    await feed.show({ kind: 'channel', id: 'c1' });
    t.ok('ホスト名を出さない間は、足元に何も足さない', !document.querySelector('#chFeed .ts-host'));
    macState = 'ready'; offline = false;
    hostActivity.setSchedules(MAC, [plan]);
    feed.schedulesChanged();
    t.ok('再接続で予約の操作を戻す', planned()?.querySelectorAll('.acts button:enabled').length === 3);
    await feed.show({ kind: 'channel', id: 'c1', hostId: MAC });
    await wait(0);
    t.ok('別のホストから読んでも既定の手元を表示する', !chip.hidden && chip.textContent.includes('Windows PC'));
    await send('手元で始める');
    t.ok('手元を読み先で上書きしない', calls.filter(c => c.op === 'channels.post').at(-1)?.hostId === null);

    const workspaces = createStore(() => ({ current: 'org', items: [{ id: 'org', kind: 'team' }], status: 'ready' }));
    const unwatch = watchCurrentWorkspace(workspaces);
    let tick = () => {}, shared = false, failing = false;
    const target = Object.assign(new EventTarget(), { setTimeout(fn) { tick = fn; } });
    const gate = createWorkspaceHostGate({
      target, enabled: () => workspaces.getState().status === 'ready', retryMs: [],
      request: async () => failing ? null : { workspaceId: 'org', localAccepts: false, localShared: false,
        hosts: shared ? [{ id: MAC, name: 'MacBook Pro', kind: 'pc', status: 'online', mine: false,
          workspaces: [{ tenantId: 'org', shared: true, ownerRole: 'admin' }] }] : [] },
      onChange() { if (gate.value) { feed.hostsChanged(); void others.sync(); } },
    });
    host.workspace = () => gate.value;
    const connection = {
      state: 'ready', onState: () => () => {}, subscribe: () => () => {},
      async command(_, { op }) {
        return { epoch: 'e', seq: 1, rows: op === 'rows.list' ? [row('M', 150)] : [], removed: [], hosts: [], next: null };
      },
    };
    const others = createOtherRows({
      hosts: () => channelHosts(host), connectionOf: () => connection,
      workspaceId: () => 'org', workspaceReady: async () => {}, onChange: () => feed.workChanged(),
    });
    host.otherRows = () => others;
    try {
      await gate.load();
      feed.forgetChannel();
      await feed.show({ kind: 'channel', id: 'c1' });
      composer.input.value = '書きかけ';
      const advance = async () => { tick(); await gate.settled(); await wait(30); };
      t.ok('共有前は投稿先がない', !node('M') && submit.disabled);
      shared = true;
      await advance();
      t.ok('開いたまま後から共有された PC の投稿が現れる', node('M')?.textContent.includes('本文 M'), node('M')?.textContent);
      t.ok('共有された PC で投稿できる', !submit.disabled && notice()?.hidden);
      failing = true;
      await advance();
      t.ok('読み直せない間も投稿が消えない', !!node('M'));
      failing = shared = false;
      await advance();
      t.ok('共有を外すと候補が消え、案内と書きかけが残る', !gate.value?.hosts.length && submit.disabled && notice()?.hidden === false && composer.input.value === '書きかけ');
    } finally {
      workspaces.setState({ current: null, status: 'loading' });
      unwatch();
      others.dispose();
    }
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
  const dead = startHostOf(at({ otherRows: () => ({ offline: () => true }), hostStateOf: () => 'offline' }), channel, { at: HERE, chosen: null });
  t.ok('ホストが 1 つでも止まっていれば、送れなくして理由を出す', Boolean(dead?.blocked) && dead.none === 'ここでスレッドを始められるホストがありません', JSON.stringify(dead));
  t.ok('どのホストにも送れないときは、替える案内を出さず、そのホストの状態を添える',
    dead?.notice?.title === 'ここでスレッドを始められるホストがありません' && dead.notice.text === 'Here がオフラインです', JSON.stringify(dead?.notice));
  t.ok('bot のメインのホストで始める', startHostOf(at(two), channel, { at: HERE, chosen: null, usual: MAC }).id === MAC);
  const stopped = startHostOf(at({ ...two, otherRows: () => off }), channel, { at: HERE, chosen: null, usual: MAC });
  t.ok('メインのホストが止まっていれば、つながっているホストを最初に選ぶ', stopped.id === HERE && !stopped.blocked
    && stopped.hosts.find((h) => h.id === MAC).available === false, JSON.stringify(stopped));
  t.ok('人が選んだ後に止まったら、替えずに送れなくする', (({ id, blocked }) => id === MAC && Boolean(blocked))(startHostOf(at({ ...two, otherRows: () => off }), channel, { at: HERE, chosen: MAC })));
  const org = (...hosts) => at({ ...two, workspace: () => ({ id: 'org', name: 'Acme', localShared: false, hosts }) });
  const cloud = { id: CLOUD, name: 'Cloud', kind: 'cloud', status: 'ready', workspaces: [{ tenantId: 'org', shared: true }] };
  const pc = { id: MAC, name: 'Mac', kind: 'pc', status: 'online', workspaces: [{ tenantId: 'org', shared: true }] };
  const own = { id: HERE, name: 'Here', kind: 'pc', status: 'online', workspaces: [{ tenantId: 'org', shared: false }] };
  const owner = at({ workspace: () => ({ id: 'org', localShared: true, localAccepts: false, hosts: [{ ...own, id: MAC, mine: true }] }) });
  t.ok('共有を切っても持ち主は手元のスレッドを開き返信できる', !unshared(owner, null) && !hostBlocked(owner, HERE));
  t.ok('自分の別の PC の既存スレッドも開き返信できる', !unshared(owner, MAC) && !hostBlocked(owner, MAC));
  const other = { ...org({ ...own, mine: false }), plusBrowser: () => true };
  t.ok('ブラウザー版の接続先が他人の PC なら共有解除後は開けない', !!unshared(other, null) && !!hostBlocked(other, HERE));
  t.ok('ほかのメンバーは共有を切った PC や名簿から消えた PC を開けない', !!unshared(org({ ...own, id: MAC, mine: false }), MAC) && !!unshared(org(), MAC));
  const denied = { ...org(pc), openSharing() {}, hostStateOf: () => 'no-access' };
  const stale = startHostOf(denied, channel, { at: MAC, chosen: null });
  t.ok('一覧に利用権を失った PC だけが残っても共有の案内を出す', stale?.blocked && stale.notice?.actionLabel && stale.notice.title.includes('共有しているホストがありません'));
  const down = startHostOf({ ...org(pc), openSharing() {}, otherRows: () => ({ offline: () => true }) }, channel, { at: MAC, chosen: null });
  t.ok('読み先の PC が停止中なら共有の設定を開ける', down?.blocked && !!down.notice?.actionLabel);
  const lost = startHostOf(org(cloud), channel, { at: CLOUD, chosen: MAC });
  t.ok('選んだホストが外れたら別のホストに送らない', lost?.id === MAC && !!lost.blocked && lost.hosts[0].id === CLOUD);
  t.ok('自動選択なら共有中の別のホストへ替える', startHostOf(org(cloud), channel, { at: HERE, chosen: null, usual: MAC }).id === CLOUD);
  const team = startHostOf(org(cloud, pc, own), channel, { at: CLOUD, chosen: null });
  t.ok('組織では共有ホストだけから選び、共有していないこの PC は出さない', team.hosts.map((h) => h.id).join() === `${CLOUD},${MAC}` && team.id === CLOUD, JSON.stringify(team));
  t.ok('共有ホストが読み先の 1 つだけなら選ばない。読み先と違えば、そこで始める', startHostOf(org(cloud, own), channel, { at: CLOUD, chosen: null }) === null
    && startHostOf(org(cloud, own), channel, { at: HERE, chosen: null }).id === CLOUD);
  const none = startHostOf(org(own), channel, { at: HERE, chosen: null });
  t.ok('組織に共有ホストが無ければ送れず、その理由を出す', none.id === null && none.blocked === none.none && none.none.includes('共有しているホストがありません'), JSON.stringify(none));
  const restricted = startHostOf(at({ openSharing() {}, workspace: () => ({ id: 'org', hosts: [], pcNotAllowed: true }) }), channel, { at: HERE, chosen: null });
  t.ok('管理者が PC の共有を禁じた時も見出しだけを出す', restricted.notice.title === none.none && !restricted.notice.text && !restricted.notice.actionLabel);
  const member = (host) => ({ ...host, workspaces: [{ tenantId: 'ORG', shared: true, ownerRole: 'member', ownerUid: 'u2' }] });
  const closed = startHostOf(org(member(pc), member(cloud)), channel, { at: HERE, chosen: null });
  t.ok('共有ホストの持ち主が誰もチャンネルに居なければ、ここで始められるホストが無いと出す', closed.id === null && closed.blocked === closed.none
    && closed.none.includes('始められるホストがありません') && closed.notice.text.includes('共有しているホストが必要'), JSON.stringify(closed));
  t.ok('持ち主がチャンネルに居れば、そのメンバーの PC とクラウドで始められる',
    startHostOf(org(member(pc), member(cloud)), { ...channel, people: [{ uid: 'u2' }] }, { at: HERE, chosen: null }).hosts.length === 2);
  const unread = startHostOf(at({ workspace: () => ({ name: 'Acme', localShared: false, hosts: [] }) }), channel, { at: HERE, chosen: null });
  t.ok('組織のホストの一覧を読めるまでは、送れないだけで「無い」とは言わない', Boolean(unread.blocked) && unread.none === null, JSON.stringify(unread));
  // 個人: 使っていないクラウドを自動で選ばない
  const down2 = { offline: (id) => id === MAC };
  const first = (host, more = {}) => startHostOf(host, channel, { at: null, chosen: null, ...more });
  const ownless = (more) => ({ ownHostId: () => 'cloud:new', localHost: () => ({ name: 'Pleiad Cloud' }), workspace: () => null,
    remoteHosts: () => ({}), defaultHost: () => 'cloud:new', hostStateOf: () => undefined,
    plusHosts: () => [{ id: MAC, name: 'Mac', kind: 'pc', status: 'online' }], ...more });
  t.ok('まだ作っていないクラウドは、PC があれば最初の値にしない', first(ownless()).id === MAC);
  const onlyDown = first(ownless({ otherRows: () => down2 }));
  t.ok('PC が全部止まっていれば、その PC のまま送れなくする', onlyDown.id === MAC && onlyDown.blocked === 'Mac がオフラインです', JSON.stringify(onlyDown));
  const picked = first(ownless({ otherRows: () => down2 }), { chosen: 'cloud:new' });
  t.ok('人がクラウドを選べば送れる', picked.id === 'cloud:new' && !picked.blocked, JSON.stringify(picked));
  t.ok('PC を持たない人は、まだ作っていないクラウドのまま', first(ownless({ plusHosts: () => [] })) === null);
  // 自分のホストがまだ分からない・無い画面。空の id の口を引くと NO_HOST で、開いたチャンネルごと「読み込めませんでした」になる
  const nobody = first(ownless({ ownHostId: () => '', defaultHost: () => null, otherRows: () => down2,
    hostConnections: { hostConnection: (id) => { if (!id) throw new Error('NO_HOST: hostConnection'); return null; } } }), { usual: MAC });
  t.ok('自分のホストが無くても落ちず、無いホストへ自動で替えない', nobody.id === MAC && Boolean(nobody.blocked), JSON.stringify(nobody));
  const second = first(ownless({ otherRows: () => down2,
    plusHosts: () => [{ id: MAC, name: 'Mac', kind: 'pc', status: 'online' }, { id: HERE, name: 'Win', kind: 'pc', status: 'online' }] }));
  t.ok('つながっている PC があれば、それを最初の値にする', second.id === HERE && !second.blocked, JSON.stringify(second));
  const sleeping = { id: CLOUD, name: 'Cloud', kind: 'cloud', status: 'stopped' };
  const beside = first(ownless({ otherRows: () => down2, plusHosts: () => [{ id: MAC, name: 'Mac', kind: 'pc', status: 'online' }, sleeping] }),
    { usual: MAC });
  t.ok('一覧の止まっているクラウドへは自動で替えない', beside.id === MAC && Boolean(beside.blocked), JSON.stringify(beside));
  // 個人: 送れない理由は、投稿欄の案内にも出す
  t.ok('止まった PC を選んだままでも、ほかに送れるホストがあれば、替えると送れると出す',
    onlyDown.notice?.title === 'Mac がオフラインです' && onlyDown.notice.text === '別のホストを選ぶと送れます' && !onlyDown.notice.actionLabel, JSON.stringify(onlyDown.notice));
  t.ok('送れるホストを選んだら案内は出さない', !picked.notice && !second.notice, JSON.stringify([picked.notice, second.notice]));
  const base = (state) => at({ ...two, localHost: () => ({ name: 'Cloud' }), otherRows: () => down2,
    hostConnections: { hostConnection: (id) => (id === HERE ? { cloud: true, state } : null) } });
  const asleepBase = first(base('cloud-stopped'), { usual: MAC });
  t.ok('土台のクラウドが止まっていれば、そこへは自動で替えない', asleepBase.id === MAC && Boolean(asleepBase.blocked), JSON.stringify(asleepBase));
  t.ok('土台のクラウドがつながっていれば、そこへ替える', first(base('ready'), { usual: MAC }).id === HERE);
  t.ok('bot のメインが止まっているクラウドなら、そのクラウドで始める', (({ id, blocked }) => id === HERE && !blocked)(first(base('cloud-stopped'), { usual: HERE })));
  t.ok('組織の既定は、止まっていてもクラウド', startHostOf(org({ ...cloud, status: 'stopped' }, pc), channel, { at: HERE, chosen: null }).id === CLOUD);
}

/** スレッドの本文を読んだ後にそのホストが止まると、返信欄の上に理由を出す。戻ると消える */
async function heldReply(t) {
  const store = createStore(() => ({ connectionNotice: { kind: 'hidden' } }));
  let down = false;
  await withChannel(async ({ pane, composers }) => {
    const reply = composers.at(-1).view;
    const notice = () => document.querySelector('#chThread .conn-note[data-kind=host]:not([hidden])');
    const submit = () => document.querySelector('#chThread .composer button[type=submit]');
    reply.input.value = '金曜日でお願いします';
    pane.workChanged();
    await wait(30);
    t.ok('つながっているホストのスレッドでは、返信欄の上に何も出さない', !notice());
    down = true;
    pane.workChanged();
    await wait(30);
    t.ok('開いた後に止まると、返信欄の上に理由が出て、書いた文は残り、送れない',
      notice()?.textContent === 'MacBook Pro がオフラインです' && submit().disabled && reply.input.value === '金曜日でお願いします', notice()?.textContent);
    down = false;
    pane.workChanged();
    await wait(30);
    t.ok('戻ると理由が消えて、そのまま送れる', !notice() && !submit().disabled && reply.input.value === '金曜日でお願いします');
  }, {
    services: {
      ownHostId: () => ownHostIdOrNull(), viewHostId: () => MAC, localHost: () => ({ id: ownHostIdOrNull(), name: 'Windows PC' }),
      remoteHosts: () => ({ [MAC]: { name: 'MacBook Pro', online: true } }), plusHosts: () => [],
      otherRows: () => ({ channel: () => [], offline: (id) => id === MAC && down }),
    },
    composerOptions: { connection: { store } },   // 案内の箱は、接続の状態の口がある欄だけが描く（web/client-wire/panels.mjs）
    posts: [{ ...human('P', Date.now()), text: '公開日を確認します' }],
  });
}

/** 返信欄の `!` は、この画面に行が無い会話（ほかのホストの会話）へは、画面が推した作業場所を渡さない（サーバーが会話の記録を使う） */
async function shellPlace(t) {
  const runs = [];
  await withChannel(async ({ host, composers }) => {
    const reply = composers.at(-1).view;
    const run = async (command) => {
      reply.input.value = '';
      reply.input.dispatchEvent(new window.InputEvent('beforeinput', { inputType: 'insertText', data: '!', bubbles: true, cancelable: true }));
      reply.input.value = command;
      document.querySelector('#chThread .composer button[type=submit]').click();
      await wait(30);
    };
    await run('pwd');
    t.ok('この画面に行が無い会話の `!` は、cwd を送らない', runs.length === 1 && runs[0].command === 'pwd' && !('cwd' in runs[0]), JSON.stringify(runs));
    host.state.sessions = [{ id: 's1', cwd: '/Users/me/real', backend: 'claude' }];
    await run('ls');
    t.ok('行がある会話の `!` は、その会話の cwd を送る', runs.length === 2 && runs[1].cwd === '/Users/me/real', JSON.stringify(runs));
  }, {
    bots: [{ id: 'owl', name: 'Owl', backend: 'claude', folders: [{ path: '/Users/me/guess', access: 'rw' }] }],
    services: { runShell: async (args) => { runs.push(args); } },
    posts: [{ ...human('P', Date.now()), text: '公開日を確認します' }],
  });
}

// ボードのほかのホストのカード: 印は稼働状況だけが動いても描き直す（行の口の行が変わらなくても）。
// 投稿を読んでいないカードは、そのホストの channels.threads の行（sessions）から印を出す
// saved: ボードを保存した表示から直接開く（流れの投稿を読まないので、どのカードも投稿を読んでいない）
async function boardMarks(t, saved) {
  await withPage(async (ui) => {
    if (saved) localStorage.setItem('pleiad-channel-view', JSON.stringify({ view: 'board' }));
    const how = saved ? '（ボードから開く）' : '（投稿を見てから）';
    let rows = [row('M', 150), row('OLD', 50)];
    const asked = [];
    const sessions = { M: { owl: 'sm' }, OLD: { owl: 'so' } };
    const invokeOn = async (hostId, op, args) => {
      if (op === 'channels.get') return { id: 'c1', kind: 'channel', name: 'daily', threadStatuses: [], members: [] };
      if (op === 'bots.list') return { bots: [] };
      if (op === 'channels.threads') {
        if (hostId !== MAC) return { threads: [], statusTotals: { c1: {} }, nextOffset: null };
        asked.push(args.rootIds);
        return { threads: args.rootIds.map((id) => ({ threadId: id, channelId: 'c1', sessions: sessions[id], statusId: '', state: 'idle' })) };
      }
      if (op === 'channels.read') return hostId !== MAC ? { posts: [], summaries: {}, threads: [], rows: [], nextBefore: null }
        : { posts: [human('M', 150)], summaries: {}, threads: [{ threadId: 'M', sessions: sessions.M, state: 'idle' }],
          rows: [{ threadId: 'M', sessions: sessions.M, statusId: '' }], nextBefore: null };
      return {};
    };
    const activity = createHostActivity();
    const mac = activity.forHost(MAC);
    const feed = createFeed({
      state: { sessions: [], backends: [] }, hostActivity: activity, renderOutbox, schedules: () => [],
      activityForHost: (id) => (id === MAC ? mac : {}),
      watchSession: async () => ({}), loadModes: async () => ({}), loadSkills: async () => [],
      createChannelPosts: ui.createChannelPosts, createComposerNotices: ui.createComposerNotices,
      renderAssistantMarkdown: (text) => text, createTocRowsPresentation: ui.createTocRowsPresentation,
      createThreadComposer: (opts) => ui.createThreadComposer(opts),
      invoke: (op, args) => invokeOn(null, op, args), invokeOn,
      side: { rowHost: () => null },
      otherRows: () => ({ channel: () => [{ hostId: MAC, offline: false, rows }], offline: () => false }),
      remoteHosts: () => ({ [MAC]: { name: 'MacBook Pro', online: true } }), plusHosts: () => [],
      listFolders: async () => ({ folders: [] }), openThread() {}, showChannelMenu() {},
    });
    document.body.classList.add('channels');
    await feed.show({ kind: 'channel', id: 'c1' });
    const circles = (id) => document.querySelector(`.bd-card[data-thread="${id}"]`)?.querySelectorAll('.run.sat circle').length ?? null;
    const paint = async () => { feed.workChanged(); await wait(40); };
    await wait(80);
    if (!saved) document.querySelector('.ch-view-seg [data-view=board]').click();
    await wait(80);
    await paint();
    t.ok('投稿を読んでいないスレッドもカードになり、印は無い' + how, circles('OLD') === 0 && circles('M') === 0, `${circles('OLD')} ${circles('M')}`);
    mac.bgWaiting = new Map([['sm', 1]]);
    await paint();
    t.ok('読み込んだカード: 裏の仕事が始まれば衛星が出る（行の口の行は変わらない）' + how, circles('M') === 1, String(circles('M')));
    mac.bgWaiting = new Map([['sm', 2]]);
    await paint();
    t.ok('読み込んだカード: 数が増えれば印も増える' + how, circles('M') === 2, String(circles('M')));
    mac.bgWaiting = new Map([['so', 1]]);
    await paint();
    t.ok('投稿を読んでいないカード: そのホストの稼働状況から衛星を出し、終わったカードは消す' + how, circles('OLD') === 1 && circles('M') === 0, `${circles('OLD')} ${circles('M')}`);
    const before = asked.length;
    await paint();
    await paint();
    t.ok('行が変わらない放送では、ほかのホストの行を読み直さない' + how, asked.length === before && before === 1 && asked[0].join() === (saved ? 'M,OLD' : 'OLD'), JSON.stringify(asked));
    rows = [row('M', 150), row('OLD', 50, { title: '変えた題' })];
    await paint();
    await wait(40);
    t.ok('投稿を読んでいないカードの題が変われば描き直す' + how, document.querySelector('.bd-card[data-thread="OLD"] .bd-t')?.textContent === '変えた題');
    feed.hide();
  });
}

export default async function (t) {
  starting(t);
  await withChannel(async ({ calls, composers }) => {
    const reply = composers.at(-1).view;
    t.ok('共有を切っても手元のスレッドの本文が出る', document.querySelector('#chThread').textContent.includes('公開日を確認します'));
    reply.input.value = '金曜日でお願いします';
    document.querySelector('#chThread .composer button[type=submit]')?.click();
    await wait(30);
    t.ok('共有を切った後も元のスレッドに返信する', calls.some(c => c.op === 'channels.post' && c.args.threadId === 'P'));
  }, {
    services: { ownHostId: ownHostIdOrNull, workspace: () => ({ id: 'org', localShared: true, localAccepts: false, hosts: [] }) },
    posts: [{ ...human('P', Date.now()), text: '公開日を確認します' }],
  });
  await heldReply(t);
  await shellPlace(t);
  await paging(t);
  await boardMarks(t, false);
  await boardMarks(t, true);
  await screen(t);
}
