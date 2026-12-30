import { workspaceScope } from '../../web/workspace-hosts.mjs';
import { createWorkspaceHostGate } from '../../web/workspace-host-gate.mjs';
import { wireSession } from '../../web/client-wire/session.mjs';
import { app } from '../../web/client-app.mjs';
import { wireHosts } from '../../web/client-wire/hosts.mjs';
import { installHostMedia } from '../../web/host-media.mjs';
import { mountConversationPresence } from '../../web/presence.mjs';
import { createSidebar } from '../../web/channels/sidebar.mjs';
import { forwardChannelEvent } from '../../web/session-list-sync.mjs';
import { withPage } from '../lib/channels-page.mjs';
import { waitForBotHost } from '../../web/bot-enablement.mjs';
import { creationCloud, CLOUD_ID } from '../lib/creation-cloud.mjs';
// 脇の Channels 側（web/channels/side-model.mjs・sidebar.mjs、web/side.mjs の bot の会話の行と検索の横断）の、画面を持たない判定と配線。
// 描画・キー操作は tests/browser/session-list-keys.cjs（Chats の一覧）と目視（temporary/screenshots/bots-w1-side-*）。
import { mountClientChannels, setupChannels } from '../../web/channels/index.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBotService } from '../../core/bots/service.mjs';
import { sideChannels, botState, tabDots, channelNameRows, postRows, showDetail, selectedRow, showsRow, withRowCounts } from '../../web/channels/side-model.mjs';
import { createSideTabs } from '../../web/channels/side-tabs.mjs';
import { createThreadIndex } from '../../web/channels/thread-index.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createNativeNavigation } from '../../web/view-address.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { setReducedMotion } from '../../web/motion.mjs';
import { parseTerms } from '../../web/session-find.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { paintSidebar, sidebarRows } from '../../web/sidebar-rows.mjs';
import { groupMarkState } from '../../web/sidebar-marks.mjs';
import { N, installDomStub } from '../lib/dom-stub.mjs';
import { testPlaces } from '../lib/test-places.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { stoppedTreatment } from '../../web/stopped-treatment.mjs';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';

export const name = 'channels-side-ui';
export const title = '脇の Channels: 並べ方・bot の状態・タブの点・検索の行・開く先・配線';

// 組織の保存先にだけある行を開く試験の足場。ホストは定義を知らず、止まったクラウドを起こさない。
// late: 保存先の一覧が届く前に住所を直接開く（読み込み直し・起動し直し）。'held' 届いて定義がある / 'absent' 届いたが定義が無い /
// 'down' 読めない / 'known' 共有済みの PC が定義を知っていて、一覧は届かないまま / 'woke' 待つ間にクラウドが起き、保存先に定義は無く、
// ホストが bot を返す。link は未共有の PC を指す住所で開く
async function orgStoredCase(t, label, { shape = 'pc', cloud = true, fresh = false, kind = 'channel', late = null, link = false } = {}) {
  await withPage(async ui => {
    const stopped = shape === 'cloud' ? creationCloud('organization') : null;
    const ownId = shape === 'cloud' ? CLOUD_ID : shape === 'none' ? '' : OWN;
    if (shape === 'none') setOwnHostSource(() => '', () => true);
    const offWorkspace = watchCurrentWorkspace({ getState: () => ({ current: 'org', status: 'ready' }) });
    let channel = { id: 'stored', kind: 'channel', name: 'stored channel', purpose: '', memo: '', members: [], createdAt: 1 };
    const bot = { id: 'assistant', name: 'stored bot', usualHostId: OWN, color: 'blue', createdAt: 1 };
    let storage = late ? 'loading' : null;
    const listeners = new Set();
    const items = {
      current: () => (storage ? null : items),
      list: itemKind => (storage ? null : late === 'absent' || late === 'woke' ? [] : itemKind === 'channel' ? [channel] : itemKind === 'bot' ? [bot] : []),
      pending: () => storage, settled: () => true, localOnly: () => false, workspaceId: () => 'org', withHeadings: rows => rows,
      onChange: f => { listeners.add(f); return () => listeners.delete(f); }, sync: async () => {}, accountChanged() {}, close() {},
    };
    let wired;
    let unknown = false;
    let awake = false;
    const shared = late === 'known';
    const target = fresh ? 'cloud:new' : shared ? OWN : cloud ? CLOUD_ID : null;
    const hosts = !target ? [] : shared ? [{ id: OWN, name: 'pc', kind: 'pc', status: 'online' }]
      : [{ id: target, name: 'cloud', kind: 'cloud', status: 'stopped' }];
    let directory;
    const calls = [];
    const invokeOn = async (at, op, args, _extra, options) => {
      if (unknown && at === CLOUD_ID) {
        calls.push(op);
        if (op === 'channels.get') return channel;
        if (op === 'channels.read') return { posts: [], summaries: {}, threads: [], nextBefore: null };
        return { bots: [], channels: [], routines: [], next: null };
      }
      if (stoppedTreatment(op, args, options) === 'wake') {
        calls.push('wake:' + op);
        await stopped?.host.plusHost.wakeCloud();
      }
      calls.push(`${op}@${at ?? 'own'}`);
      if (op === 'channels.list') return { channels: [], next: null };
      if (op === 'bots.list') return { bots: [], next: null };
      if (op === 'routines.list') return { routines: [], next: null };
      if (shared && op === 'channels.get') return channel;
      if (shared && op === 'channels.read') return { posts: [], summaries: {}, threads: [], nextBefore: null };
      if (awake && op === 'bots.get') return bot;
      if (op === 'channels.get' && shape === 'cloud') return null;
      if (op === 'channels.get' || op === 'channels.read') throw Object.assign(new Error('channel not found'), { code: 'CHANNEL_NOT_FOUND' });
      throw new Error('unsupported-stopped-read');
    };
    const host = {
      ...ui, ...stopped?.host, items, invoke: (op, args, extra, options) => invokeOn(null, op, args, extra, options), invokeOn,
      botEnablement: { check: async () => 'enabled', request: async () => 'enabled' },
      workspace: () => unknown ? { name: 'org', localShared: false, hosts: [] }
        : { id: 'org', name: 'org', localShared: hosts.some(h => h.id === ownId), hosts },
      ownHostId: () => ownId, defaultHost: () => unknown ? null : target,
      blockedHost: id => unknown || !hosts.some(h => h.id === id),
      hostStateOf: id => (!unknown && !awake && cloud && id === CLOUD_ID ? 'cloud-stopped' : 'ready'),
      plusHosts: () => [], remoteHosts: () => ({}),
      forgetViews() {}, createDeleteConfirmation: h => { wired = h; return {}; },
      noteView() {}, onOpenView() {}, openSidebar() {}, navigate() {}, openSession() {},
      side: { setDirectory(value) { directory = value; }, refreshChannelExtras() {} }, state: { sessions: [], backends: [] }, initialTab: 'channels',
      loadModes: async () => ({}), loadSkills: async () => [], renderAssistantMarkdown: text => text,
    };
    const channels = setupChannels(host, { legacyEvents: false });
    const settle = async () => {
      for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
    };
    try {
      await settle();
      channels.setTab('channels');
      await settle();
      if (late) {
        const id = kind === 'bot' ? bot.id : channel.id;
        const at = link ? OWN : cloud && !shared ? CLOUD_ID : undefined;
        const text = () => document.querySelector('#channelsView')?.textContent ?? '';
        const opening = channels.show({ kind, id, ...(at && at !== ownId && { hostId: at }), ...(link && { hostId: at }) });
        await settle();
        if (!shared) {
          t.ok(`${label}: 一覧が届くまでは、読めないとも無いとも言わない`, !/読み込めません|見つかりません|起動する/.test(text()), text());
          awake = late === 'woke';
          storage = late === 'down' ? 'down' : null;
          for (const listener of [...listeners]) listener();
        }
        const opened = await opening;
        await settle();
        if (kind === 'bot') {
          t.ok(label, opened && document.querySelector('#botName')?.value === bot.name, JSON.stringify({ calls, text: text() }));
        } else if (late === 'held') {
          t.ok(label, opened && text().includes(channel.name) && text().includes('今使えるホストから読める投稿はありません'), text());
        } else if (late === 'known') {
          t.ok(label, opened && text().includes(channel.name) && text().includes('まだ投稿がありません') && storage === 'loading', text());
        } else {
          const reason = late === 'absent' ? 'このチャンネルは見つかりません' : '読み込めませんでした';
          t.ok(label, text().includes(reason) && !/channel not found|CHANNEL_NOT_FOUND|Cannot read/.test(text()), text());
        }
        t.ok(`${label}: 起動も、未共有の PC への送信もしない`,
          !calls.some(call => call.startsWith('wake:') || (!shared && shape !== 'cloud' && call.endsWith('@own'))), JSON.stringify(calls));
        if (stopped) t.ok(`${label}: クラウドを起こさない`, !stopped.events.includes('wake'), stopped.events.join());
        return;
      }
      const row = directory?.[kind + 's'].find(item => item.id === (kind === 'bot' ? bot.id : channel.id));
      const expected = cloud && !fresh ? CLOUD_ID : undefined;
      t.ok(label + ' の行き先', row?.hostId === expected, row?.hostId);
      if (kind === 'channel' && !expected) {
        const first = await channels.show({});
        await settle();
        t.ok(label + ' では最初に保存済みのチャンネルを開く', first?.id === channel.id, JSON.stringify(first));
      }
      const opened = row && await channels.show({ kind, id: row.id, ...(row.hostId && row.hostId !== ownId && { hostId: row.hostId }) });
      await settle();
      if (kind === 'bot') {
        t.ok(label, opened && document.querySelector('#botName')?.value === bot.name, JSON.stringify(calls));
      } else {
        const text = document.querySelector('#channelsView')?.textContent ?? '';
        t.ok(label, opened && text.includes(channel.name) && text.includes('今使えるホストから読める投稿はありません'), JSON.stringify(calls));
      }
      t.ok(`${label}: 未共有の PC に送らず、起動も投稿の取得もしない`,
        !calls.some(call => call.startsWith('wake:') || call.startsWith('channels.read@') || (shape !== 'cloud' && call.endsWith('@own'))), JSON.stringify(calls));
      t.ok(label + ' の行が選択される', directory.selected?.id === row.id && showsRow(row, directory.selected.hostId));
      if (stopped) t.ok(label + ' ではクラウドを起こさない', !stopped.events.includes('wake'), stopped.events.join());
      if (shape === 'pc') {
        const linked = await channels.show({ kind, id: row.id, hostId: OWN });
        t.ok(label + ' の未共有 PC を指すリンクも既定の行き先で開く', linked?.id === row.id && linked.hostId === expected, JSON.stringify(linked));
      }
      if (shape === 'pc' && kind === 'channel') {
        const refused = await channels.show({ kind: 'channel', id: 'missing', hostId: OWN });
        t.ok(`${label}: 使えないリンクでは理由を出す`, refused === false && Boolean(document.querySelector('.file-toast')?.textContent));
        t.ok(`${label}: 保存先にあっても未共有のスレッドは開かない`,
          await channels.show({ kind: 'channel', id: channel.id, threadId: 'post' }) === false);
      }
      if (shape === 'pc' && kind === 'channel' && expected) {
        // 別のチャンネルを開き、表示済みの流れを再利用しない。
        channel = { ...channel, id: 'another' };
        unknown = true;
        const view = await channels.show({ kind, id: channel.id, hostId: expected });
        await settle();
        t.ok('共有一覧の再取得中も指定したクラウドから流れを読む', view?.hostId === expected && calls.includes('channels.read'), JSON.stringify({ view, calls }));
        for (const op of ['channels.read', 'channels.post', 'channels.markRead']) {
          const ok = await wired.invokeOn(expected, op, { channelId: channel.id }).then(() => true, () => false);
          t.ok('共有一覧の再取得中もクラウドに届く ' + op, ok && calls.includes(op));
        }
        unknown = false;
        const denied = await wired.invokeOn(OWN, 'channels.post', { channelId: channel.id }).then(() => false, () => true);
        t.ok('共有一覧にないと分かった PC には投稿しない', denied && !calls.includes('channels.post@own'));
      }
    } finally {
      channels.dispose();
      stopped?.dispose();
      offWorkspace();
      watchCurrentWorkspace(null)();
    }
  });
}

// 偽のホスト ID（HostId の形 [a-z2-7]{26}。名前を z で埋める）
const fakeHost = (label) => label.padEnd(26, 'z');
const OWN = 'hostownzzzzzzzzzzzzl56od73';
const PC = fakeHost('pc');
const STUDIO = fakeHost('studio');
const OTHER = fakeHost('other');
const UNKNOWN = fakeHost('unknown');
const HOST_A = 'hostazzzzzzzzzzzzzzw6qh4kg';
const HOST_B = 'hostbzzzzzzzzzzzzzzq4kuqxt';
const HOST_C = 'hostczzzzzzzzzzzzzzbt5w52p';
// 全ホストを並べ替えた読み順（A・B・C・自分。文字の順）
const ALL_HOSTS = [HOST_A, HOST_B, HOST_C, OWN].join();
const AB_OWN = [HOST_A, HOST_B, OWN].join();


// PC 版の起動時。ログイン待ちの一覧と、停止を返すデスクトップの接続を別々に進める。
async function restoreStopped(t, { early = false, thread = false, empty = false, mine = true, outcome = 'listed' }) {
  await withPage(async ui => {
    const before = { ...app };
    const off = watchCurrentWorkspace({ getState: () => ({ current: 'org', status: 'ready' }) });
    const channel = { id: 'stored', kind: 'channel', name: 'test', members: [], createdAt: 1 };
    const post = { id: 'root', channelId: channel.id, author: { kind: 'human' }, text: '保存済みの本文', at: 1 };
    const reads = [], opens = [];
    const stopped = Promise.withResolvers();
    const cloud = { id: CLOUD_ID, kind: 'cloud', status: 'stopped', mine, workspaces: [{ tenantId: 'org', shared: true }] };
    let channels, listed = early, active = true;
    const gate = createWorkspaceHostGate({
      enabled: () => active, target: null, onChange: () => channels?.hostsChanged(),
      request: async () => listed ? { workspaceId: 'org', hosts: outcome === 'absent' ? [] : [cloud] } : { pending: true },
    });
    const plusHosts = () => gate.value?.hosts;
    const workspace = () => workspaceScope(gate.value);
    const blockedHost = id => Boolean(workspace()) && !workspace().hosts.some(h => h.id === id);
    const text = () => document.querySelector(thread ? '#chThread' : '#channelsView')?.textContent.replaceAll(/\s+/g, '') ?? '';
    const settle = () => new Promise(resolve => setImmediate(resolve));
    try {
      window.pleiadDesktop = { hostConnections: { async open(id, options) {
        opens.push(options);
        if (early && !thread && !mine) await stopped.promise;
        return { ok: false, code: 'cloud-stopped' };
      } } };
      app.state = { work: { remoteHosts: {} }, sessions: [], backends: [] };
      app.mainControls = { plusHosts };
      app.transport = { helloHostId: OWN };
      app.requestHost = async (command, args) => {
        if (command !== 'plusCloudStoppedRead') throw new Error(command);
        reads.push(args);
        return { state: 'ready', sessions: [], channels: empty ? [] : [channel], bots: [], posts: empty ? [] : [post] };
      };
      wireHosts({ protocolVersion: 1 });
      const { hostConnections } = app;
      void gate.load();
      await gate.settled();
      channels = setupChannels({
        ...ui, ...createChannelActions(app.requestHost), hostConnections, state: app.state,
        ownHostId: () => OWN, defaultHost: () => CLOUD_ID, plusHosts, workspace, blockedHost, workspaceHostsSettled: gate.settled, initialTab: 'channels',
        hostStateOf: id => id === OWN ? 'ready' : hostConnections.hostStateIfOpen(id),
        items: { current: () => true, list: kind => kind === 'channel' && outcome !== 'absent' ? [channel] : [], onChange: () => () => {},
          localOnly: () => false, workspaceId: () => 'org', withHeadings: rows => rows, sync: async () => {}, close() {} },
        botEnablement: { check: async () => 'enabled' }, side: { refreshChannelExtras() {} },
        forgetViews() {}, createDeleteConfirmation: () => ({}), noteView() {}, onOpenView() {}, openSidebar() {},
        navigate() {}, openSession() {}, loadModes: async () => ({}), loadSkills: async () => [], renderAssistantMarkdown: value => value,
      }, { legacyEvents: false });
      const opening = channels.show({ kind: 'channel', id: channel.id, hostId: CLOUD_ID, ...(thread && { threadId: post.id }) });
      if (early && !thread && !mine) {
        await settle();
        t.ok('接続中は定義だけで開き、停止の通知まで本文は読まない', text().includes('今使えるホストから読める投稿はありません') && !reads.length);
      }
      stopped.resolve();
      await opening;
      await settle();
      if (!early) {
        t.ok('一覧が来ない間は停止の理由と再読み込みを出し、宛先を推測しない',
          !reads.length && text().includes(thread ? 'サーバーから返事がありません' : '停止中')
          && text().includes('もう一度読む') && !text().includes('共有されていません'), text().slice(0, 100));
        if (outcome === 'missing') return;
        if (outcome === 'leave') await channels.show({ kind: 'channel', id: 'home' });
        listed = true;
        await gate.load();
        await settle();
      }
      if (outcome === 'leave') {
        t.ok('別の画面に移った後は本文を取り直さない', !reads.some(r => r.kind === 'channel'));
        return;
      }
      if (outcome === 'absent') {
        const reason = early ? document.querySelector('#channelsBody > .ch-empty')?.textContent ?? '' : text();
        t.ok('共有されていないホストの理由を本文に残す', !reads.length && reason.includes(thread ? '共有されていません' : '接続できません'), reason);
        return;
      }
      t.ok('停止したクラウドの復元 ' + JSON.stringify({ early, thread, empty, mine }),
        text().includes('#test') && !text().includes('もう一度読む') && (thread && empty
          ? text().includes('返信はまだありません') && reads.some(r => r.kind === 'channel' && r.params.threadId === post.id)
          : text().includes(empty ? '今使えるホストから読める投稿はありません' : post.text)),
        JSON.stringify({ text: text().slice(0, 100), reads }));
      t.ok('起こさず、共有ならホストを指定して読む', opens.length && opens.every(o => !o.wake)
        && reads.length && reads.every(r => r.hostId === (mine ? null : CLOUD_ID)), JSON.stringify({ opens, reads }));
    } finally {
      active = false;
      channels?.dispose();
      channels = null;
      app.hostConnections?.closeAll();
      installHostMedia(before.hostRouter);
      for (const key of Object.keys(app)) if (!Object.hasOwn(before, key)) delete app[key];
      Object.assign(app, before);
      off();
    }
  });
}

export default async function (t) {
  for (const thread of [false, true]) {
    for (const early of [false, true]) for (const empty of [false, true]) for (const mine of [false, true]) {
      await restoreStopped(t, { thread, early, empty, mine });
    }
    await restoreStopped(t, { thread, early: true, outcome: 'absent' });
    for (const outcome of ['missing', 'absent', 'leave']) await restoreStopped(t, { thread, outcome });
  }
  for (const kind of ['personal', 'organization']) await withPage(async () => {
    const cloud = creationCloud(kind);
    const access = createStoppedCloudAccess({ read: async () => ({
      state: 'ready', sessions: [], bots: [{ id: 'owl', name: 'Owl' }],
      channels: [{ id: 'news', name: 'News', kind: 'channel' }, { id: 'dm', kind: 'dm', botId: 'owl' }],
    }) });
    let directory, pending;
    const sidebar = createSidebar({
      ...cloud.host, hostConnections: undefined,
      side: { setDirectory(data) { directory = data; }, refreshChannelExtras() {} },
      plusHosts: () => kind === 'personal' ? [{ id: PC, status: 'online' }] : [],
      hostStateOf: id => id === PC ? 'ready' : 'cloud-stopped',
      invokeOn: async (id, op, args) => id === PC
        ? { channels: [{ id: 'desk', name: 'Desk', kind: 'channel' }], bots: [] }
        : access.request(id, op, args),
    }, () => ({ tab: 'channels', setDot() {} }));
    try {
      await sidebar.loadFresh();
      t.ok(kind + ' 停止中のチャンネルと併設したホストの行を表示する',
        directory.channels.some(c => c.id === 'news') && directory.channels.some(c => c.id === 'desk') === (kind === 'personal'), JSON.stringify(directory));
      t.ok(kind + ' 起動せずに最初の bot の会話を開く', (await sidebar.defaultView())?.id === 'dm' && !cloud.events.length);
      paintSidebar({
        side: { render(_, options) { pending = options.threadsPending; } },
        t: key => key, frame: { attention() {}, syncList() {} }, sessions: [], rows: [], runningIds: new Set(), waitingIds: new Set(),
        bgWaiting: new Map(), sessionsLoaded: true, threadsLoaded: false, stopped: true,
      });
      t.ok(kind + ' 停止中に取得しないスレッド一覧を待たない', pending === false);
    } finally { sidebar.dispose(); cloud.dispose(); }
  });
  // 別の PC がつなぎ直しを繰り返しても、止まっているクラウドは読み直さない
  await withPage(async () => {
    const cloud = creationCloud('personal');
    let pc = 'offline', askable = 0;
    const access = createStoppedCloudAccess({ read: async () => ({ state: 'ready', sessions: [], channels: [], bots: [] }) });
    const sidebar = createSidebar({
      ...cloud.host, hostConnections: undefined,
      side: { setDirectory() {}, refreshChannelExtras() {} },
      plusHosts: () => [{ id: PC, status: 'online' }],
      hostStateOf: id => id === PC ? pc : 'cloud-stopped',
      invokeOn: async (id, op, args) => {
        if (id === PC) return { channels: [], bots: [] };
        askable++;
        return access.request(id, op, args);
      },
    }, () => ({ tab: 'channels', setDot() {} }));
    const settle = () => new Promise(resolve => setTimeout(resolve, 5));
    try {
      await sidebar.loadFresh();
      const opened = askable;
      for (let i = 0; i < 10; i++) {
        pc = i % 2 ? 'offline' : 'connecting';
        sidebar.hostsChanged();
        await settle();
      }
      t.ok('別の PC の状態が 10 回変わっても、止まっているクラウドの一覧は読み直さない', opened > 0 && askable === opened, `${opened} → ${askable}`);
    } finally { sidebar.dispose(); cloud.dispose(); }
  });
  // ブラウザー版で、クラウドのホストをまだ作っていない（仮の行 cloud:new は ID を持たない）時の保存先のチャンネル
  await withPage(async () => {
    const cloud = creationCloud('personal');
    let directory;
    const sidebar = createSidebar({
      ...cloud.host, hostConnections: undefined,
      side: { setDirectory(data) { directory = data; }, refreshChannelExtras() {} },
      items: { current: () => ({}), pending: () => null, localOnly: () => false, onChange: () => () => {},
        list: kind => kind === 'channel' ? [{ id: 'news', name: 'News', kind: 'channel' }] : [] },
      plusHosts: () => [{ id: 'cloud:new', kind: 'cloud', status: 'offline' }, { id: PC, status: 'online' }],
      hostStateOf: id => id === PC ? 'ready' : 'cloud-stopped',
      invokeOn: async () => ({ channels: [], bots: [] }),
    }, () => ({ tab: 'channels', setDot() {} }));
    try {
      await sidebar.loadFresh();
      const hosts = directory?.channels.find(c => c.id === 'news')?.hosts;
      t.ok('保存先のチャンネルは ID の無い仮のホストを持たない', hosts?.includes(PC) && !hosts.includes('cloud:new'), JSON.stringify(hosts));
    } finally { sidebar.dispose(); cloud.dispose(); }
  });
  const requests = [];
  const received = [];
  let ready = 0;
  const threadIndex = createThreadIndex({
    loadThreadIndex() {
      const request = Promise.withResolvers();
      requests.push(request);
      return request.promise;
    },
    onIndex: index => received.push(index),
    onReady: () => ready++,
  });
  const firstIndex = threadIndex.refresh();
  const againIndex = threadIndex.refresh();
  t.ok('同じ索引の読み込みは共有する', requests.length === 1 && firstIndex === againIndex);
  threadIndex.onEvent({ type: 'channelPost' });
  const first = [{ id: 'first' }];
  requests[0].resolve(first);
  await new Promise(resolve => setImmediate(resolve));
  // bot の投稿のイベントが続いて再要求が重なっても、初回の結果で一度描く（脇のスケルトンを残さない）
  t.ok('再要求が重なっても、初回の結果で一覧を出す', threadIndex.loaded && received.length === 1 && received[0] === first && ready === 1);
  t.ok('終わったら最後に 1 回だけやり直す', requests.length === 2);
  const latest = [{ id: 'latest' }];
  requests[1].resolve(latest);
  t.ok('やり直しの結果を返す', await firstIndex === latest && await againIndex === latest);
  t.ok('新しい結果で上書きする', received.length === 2 && received[1] === latest && ready === 2 && requests.length === 2);
  const pendingIndex = threadIndex.refresh();
  threadIndex.onEvent({ type: 'channelPost' });
  threadIndex.dispose();
  requests[2].resolve([]);
  await pendingIndex;
  t.ok('索引の解除で取得済みの応答と次の取得を取り消す', received.length === 2 && await threadIndex.refresh() === undefined && requests.length === 3);

  // ---- 並べ方
  const channels = [
    { id: 'c_3', kind: 'channel', name: 'mobile-release', archivedAt: 5 },
    { id: 'c_1', kind: 'channel', name: 'daily', unread: 2 },
    { id: 'c_d', kind: 'dm', name: 'Owl', botId: 'b_owl', unread: 1, mentions: 1 },
    { id: 'c_2', kind: 'channel', name: 'Checkout-perf', unread: 1, mentions: 2 },
    { id: 'c_4', kind: 'channel', name: 'checkout10' },
    { id: 'c_5', kind: 'channel', name: 'checkout9' },
  ];
  const pair = { id: 'c_pair', kind: 'direct', name: 'Mika' };
  t.ok('人どうしの DM はチャンネル・bot の行と分ける', !sideChannels([pair]).length
    && selectedRow({ kind: 'channel', id: pair.id }, [{ id: 'b_owl', dmChannelId: 'c_d' }]).kind === 'channel');
  const names = sideChannels(channels).map((c) => c.name).join(',');
  t.ok('DM は出さない・名前順（大小を区別せず、数は数として）・アーカイブは後ろ', names === 'Checkout-perf,checkout9,checkout10,daily,mobile-release', names);
  t.ok('入力を変えない・空でも落ちない', channels[0].name === 'mobile-release' && sideChannels(undefined).length === 0);

  // ---- bot の状態（一覧の会話の印から。会話が無ければ bots.list の rowState）
  const owl = { id: 'b_owl', state: 'idle', dmChannelId: 'c_dm_owl' }, lynx = { id: 'b_lynx', state: 'waiting' }, kit = { id: 'b_kit', state: 'working' };
  const sessions = [{ id: 's1', bot: { botId: 'b_owl', channelId: 'c_1', threadId: 'p_1', kind: 'thread' } }, { id: 's2', bot: { botId: 'b_owl', channelId: 'c_dm_owl', kind: 'dm' } },
    { id: 's3', bot: { botId: 'b_lynx' } }, { id: 's4' }];
  t.ok('走っている会話があれば作業中', botState(owl, { sessions, runningIds: new Set(['s1']) }) === 'working');
  t.ok('DM の会話があなたを待っていれば、走っていてもあなた待ちが先', botState(owl, { sessions, runningIds: new Set(['s1']), waitingIds: new Set(['s2']) }) === 'waiting');
  t.ok('会話が一覧にあって動いていなければ待機（bots.list の古い state を使わない）', botState(lynx, { sessions }) === 'idle');
  t.ok('会話が一覧に 1 つも無ければ bots.list の rowState（無い古いホストは state）', botState(kit, { sessions }) === 'working' && botState({ id: 'b_x' }, {}) === 'idle'
    && botState({ ...kit, state: 'waiting', rowState: 'idle' }, { sessions }) === 'idle' && botState({ ...kit, state: 'waiting' }, { sessions }) === 'waiting');
  // あなた待ちの ◆ は、行を押すと開く DM に答えるものがあるときだけ。チャンネルのスレッド・ToDo の返事待ち（waitingIds に入る）は、そのスレッドの行が出す
  t.ok('チャンネルのスレッドの会話だけが待っていれば（DM は空）、bot の行はあなた待ちにしない', botState(owl, { sessions, waitingIds: new Set(['s1']) }) === 'idle'
    && botState(owl, { sessions, runningIds: new Set(['s1']), waitingIds: new Set(['s1']) }) === 'working');
  t.ok('DM の無い bot・スレッドの無いルーティンの会話の待ちも bot の行に出さない',
    botState({ id: 'b_owl' }, { sessions, waitingIds: new Set(['s2']) }) === 'idle'
    && botState(owl, { sessions: [{ id: 'r1', bot: { botId: 'b_owl', channelId: 'c_1', kind: 'routine' } }], waitingIds: new Set(['r1']) }) === 'idle');
  const emptyDmBots = [owl, { id: 'b_mgr', dmChannelId: 'c_dm_mgr' }];
  const threadWaits = [{ id: 'm1', bot: { botId: 'b_mgr', channelId: 'c_2', threadId: 'p_2', kind: 'thread' } }, ...sessions];
  t.ok('空の DM の bot が並んでも、ほかのスレッドの待ちで左のアイコン列の点を bot から立てない（スレッドの待ちは channelThreadsWaiting が立てる）',
    tabDots({ botStates: emptyDmBots.map((b) => botState(b, { sessions: threadWaits, waitingIds: new Set(['s1', 'm1']) })) }).channels === null);

  const worktree = { origin: '/projects/repo' };
  const workSessions = [
    { id: 'w1', cwd: '/trees/work', worktree, lastModified: 10 },
    { id: 'w2', cwd: '/projects/other', lastModified: 20 },
    { id: 'w3', cwd: '/projects/pending', lastModified: 30, unsent: true },
  ];
  const workRow = (sessionIds, live) => sidebarRows({
    sessions: workSessions,
    runningIds: new Set(), waitingIds: new Set(), bgWaiting: new Map(),
    threadIndex: { threads: [{ channelId: 'c_1', threadId: 'p_0', sessions: sessionIds, live }] },
  }, [], () => false).threadRows[0];
  const workSessionIds = { b_owl: 'w1', b_lynx: 'w2', b_kit: 'w3' };
  t.ok('作業を始めていない bot のフォルダーは出さない', !workRow({ b_kit: 'w3' }).cwd);
  const activeWork = workRow(workSessionIds, { b_owl: 'working' });
  t.ok('最近終了した会話より稼働中のフォルダーを優先し、作業ツリーの元を渡す', activeWork.cwd === '/trees/work' && activeWork.worktree === worktree);
  t.ok('複数が稼働中なら各フォルダーを渡し、終了後は最後に使った作業場所を出す',
    workRow(workSessionIds, { b_owl: 'working', b_lynx: 'working' }).workFolders?.join(',') === '/trees/work,/projects/other'
    && workRow(workSessionIds).cwd === '/projects/other');

  // ---- サーバーの bots.list の rowState（ほかのホストの bot の行・会話が一覧に無い bot の行の元）も、DM の承認待ちだけをあなた待ちにする
  {
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'bot-row-state-'));
    try {
      const metas = {};
      const backend = { id: 'fake', modes: () => ({ default: { scope: 'workspace', autonomy: 'ask' } }) };
      const runtime = { turns: new Map(), waiting: new Map() };
      const host = {
        listBackends: () => [backend], getBackend: () => backend, currentLocale: () => 'ja', resolveModel: async () => '', resolveEffort: async () => '',
        createConversation: async () => 'unused', runtime,
        store: { getAll: async () => metas, get: async (id) => metas[id] ?? {}, setMeta: async () => {}, setMode: async () => {}, setModel: async () => {}, setSessionData: async () => {} },
      };
      const places = await testPlaces();
      const svc = createBotService({ dataDir: scratch, places, hostId: () => 'h1', host, channels: { createDm: places.createDm } });
      await svc.start();
      const made = await svc.create({ name: 'Manager', backend: 'fake' }, { kind: 'human' });
      metas.th = { bot: { botId: made.id, channelId: 'c_1', threadId: 'p_1', kind: 'thread' } };
      metas.dm = { bot: { botId: made.id, channelId: made.dmChannelId, kind: 'dm' } };
      const row = async () => (await svc.overview({}))[0];
      runtime.waiting.set('w1', { payload: { sessionId: 'th' } });
      const threadOnly = await row();
      t.ok('スレッドの承認待ちだけなら、bot 全体の state はあなた待ち・行の rowState は待機', threadOnly.state === 'waiting' && threadOnly.rowState === 'idle'
        && botState({ ...threadOnly }, {}) === 'idle', JSON.stringify([threadOnly.state, threadOnly.rowState]));
      runtime.turns.set('t1', { info: { sessionId: 'th' } });
      t.ok('スレッドが走っていれば行は作業中', (await row()).rowState === 'working');
      runtime.waiting.set('w2', { payload: { sessionId: 'dm' } });
      t.ok('DM の承認待ちがあれば行もあなた待ち', (await row()).rowState === 'waiting');
      svc.stop?.();
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }

  // ---- タブの点（05-2: 作業中 ◌ は出さない。05-3: あなた待ちの点は見ている側でも片付くまで残す）
  const dots = (o) => tabDots({ channels: [], botStates: [], chats: {}, ...o });
  t.ok('Chats を見ていて bot があなた待ち → Channels に mark', dots({ tab: 'chats', botStates: ['idle', 'waiting'] }).channels === 'mark');
  t.ok('あなた宛ては未読より優先。未読だけなら選択中の面にも出す', dots({ channels: [{ mentions: 1, unread: 3 }] }).channels === 'mark'
    && dots({ botStates: ['working'] }).channels === null && dots({ tab: 'channels', channels: [{ unread: 3 }] }).channels === 'unread'
    && dots({ channelThreadsUnread: true }).channels === 'unread');
  t.ok('アーカイブしたチャンネルの未読は数えない', dots({ tab: 'chats', channels: [{ unread: 3, mentions: 1, archivedAt: 1 }] }).channels === null);
  t.ok('見ている側でもあなた待ちが残っている間は mark を残す', dots({ tab: 'channels', botStates: ['waiting'], chats: { waiting: true } }).channels === 'mark'
    && dots({ tab: 'channels', chats: { waiting: true } }).chats === 'mark');
  t.ok('チャット側でも未読を表示し、あなた待ちを優先する', dots({ chats: { waiting: true, unread: true } }).chats === 'mark'
    && dots({ chats: { running: true } }).chats === null && dots({ tab: 'chats', chats: { unread: true } }).chats === 'unread'
    && dots({}).chats === null);

  // ---- 検索の行
  const rows = channelNameRows(channels, parseTerms('check'));
  t.ok('名前の一致: 全角・大小を畳んで部分一致。DM は出さない', rows.map((r) => r.channelName).join(',') === 'Checkout-perf,checkout9,checkout10'
    && channelNameRows(channels, parseTerms('ＣＨＥＣＫ　perf')).length === 1 && channelNameRows(channels, parseTerms('owl')).length === 0);
  t.ok('名前の一致: 語が無ければ出さない・"…" は畳まない', channelNameRows(channels, []).length === 0 && channelNameRows(channels, parseTerms('"Check"')).length === 1);
  t.ok('名前の一致の行の形（id は投稿と重ならない）', rows[0].id === 'channel:c_2' && rows[0].channelId === 'c_2' && !rows[0].postId);
  const hits = [{ channelId: 'c_2', channelName: 'checkout-perf', postId: 'p_1', threadId: 'p_0', author: { kind: 'bot', botId: 'b_owl' }, at: 9, snippet: '…N+1 を直した' },
    { channelId: 'c_1', channelName: 'daily', postId: 'p_2', threadId: null, author: { kind: 'human' }, at: 7, snippet: 'おはよう' }];
  const posts = postRows(hits, (a) => (a.kind === 'bot' ? 'Owl' : 'あなた'));
  t.ok('投稿の行: 誰の発言か・抜粋・時刻・スレッド', posts[0].who === 'Owl' && posts[1].who === 'あなた' && posts[0].snippet === '…N+1 を直した'
    && posts[0].lastModified === 9 && posts[0].threadId === 'p_0' && posts[1].threadId === null && posts[0].id === 'post:c_2:p_1');
  t.ok('開く先: スレッドの中の投稿はスレッドも開き、投稿の行は着いたその投稿へ送る（channels:show の detail）',
    JSON.stringify(showDetail(posts[0])) === '{"kind":"channel","id":"c_2","threadId":"p_0","postId":"p_1"}'
    && JSON.stringify(showDetail(posts[1])) === '{"kind":"channel","id":"c_1","postId":"p_2"}' && JSON.stringify(showDetail(rows[0])) === '{"kind":"channel","id":"c_2"}');

  // ---- 脇で選ばれて見える行
  const bots = [{ id: 'b_owl', dmChannelId: 'c_d' }];
  t.ok('チャンネル → その行。DM → bot の行。bot のページ → bot の行。作る画面・無し → 無し',
    selectedRow({ kind: 'channel', id: 'c_1' }, bots)?.id === 'c_1' && JSON.stringify(selectedRow({ kind: 'channel', id: 'c_d' }, bots)) === '{"kind":"bot","id":"b_owl"}'
    && selectedRow({ kind: 'bot', id: 'b_owl' }, bots)?.kind === 'bot' && selectedRow({ kind: 'bot', id: 'new' }, bots) === null && selectedRow(null, bots) === null);

  // ---- 何台ものホストが持つチャンネル・bot
  {
    const [HERE, THERE] = ['a', 'b'].map((c) => c.repeat(26));
    const shared = [{ id: 'b_owl', dmChannelId: 'c_d', hostId: HERE, hosts: [HERE, THERE] }];
    t.ok('ほかのホストのスレッドを開いていても、選ばれるのは同じ bot の行', selectedRow({ kind: 'channel', id: 'c_d', hostId: THERE }, shared)?.id === 'b_owl');
    t.ok('bot の状態は、ほかのホストでの状態と合わせて強い方', botState({ id: 'b_x', elsewhere: ['idle', 'waiting'] }, {}) === 'waiting'
      && botState({ id: 'b_x', rowState: 'working', elsewhere: ['idle'] }, {}) === 'working' && botState({ id: 'b_x', elsewhere: ['idle'] }, {}) === 'idle');
    const row = (channelId, newsAt, readAt, mentionAt = null) => ({ channelId, newsAt, readAt, mentionAt });
    const counted = withRowCounts([{ id: 'c_1', unread: 1, mentions: 0 }, { id: 'c_2', unread: 0, mentions: 0 }],
      [{ ...row('c_1', 5, null), id: 'a' }, { ...row('c_1', 5, null), id: 'a' }, { ...row('c_1', 5, 4, 5), id: 'b' }, row('c_1', 5, 5, 5), row('c_2', null, null)]);
    t.ok('答えの無いホストの未読は、行の未読のスレッドの数。@ は読んでいない物だけ',
      JSON.stringify(counted.map((c) => [c.unread, c.mentions])) === '[[3,1],[0,0]]', JSON.stringify(counted));
  }

  for (const kind of ['personal', 'organization']) await withPage(async () => {
    const cloud = creationCloud(kind);
    const sidebar = createSidebar({ ...cloud.host, navigate() {} }, () => ({ tab: 'channels', setDot() {} }));
    try {
      const form = document.querySelector('.cs-sec[data-sec="channels"]');
      await form.startCreate(form, () => {});
      const input = form.querySelector('input');
      t.ok(kind + ' は起こさずに名前の欄を開く', input && !cloud.events.length);
      input.value = 'created';
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(resolve => setImmediate(resolve));
      cloud.ready();
      await new Promise(resolve => setImmediate(resolve));
      t.ok(kind + ' は確定で一度起こしてからチャンネルを作る',
        cloud.events.join() === 'wake,ready,bots.enabled,channels.create', cloud.events.join());
    } finally { sidebar.dispose(); cloud.dispose(); }
  });

  await withPage(async () => {
    const cloud = creationCloud('organization', { fresh: true });
    let createdAt;
    let directory;
    let listCalls = 0;
    const sidebar = createSidebar({
      ...cloud.host,
      side: { setDirectory(data) { directory = data; }, refreshChannelExtras() {} },
      invokeOn: async (id, op) => {
        if (op === 'channels.create') createdAt = id;
        if (op === 'channels.list' || op === 'bots.list') { listCalls += 1; throw new Error('404'); }
        return cloud.host.invoke(op);
      },
      navigate() {},
    }, () => ({ tab: 'channels', setDot() {} }));
    try {
      await sidebar.loadFresh();
      t.ok('組織の未作成クラウドでは停止中の一覧取得を呼ばず、届かなかった扱いにもしない',
        listCalls === 0 && directory.channels.length === 0 && directory.bots.length === 0 && directory.unreached.length === 0,
        JSON.stringify({ listCalls, directory }));
      const form = document.querySelector('.cs-sec[data-sec="channels"]');
      await form.startCreate(form, () => {});
      const input = form.querySelector('input');
      input.value = 'created';
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(resolve => setImmediate(resolve));
      cloud.ready();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('初回に作ったチャンネルは起動後の実 ID に一度だけ送る',
        createdAt === CLOUD_ID && cloud.events.join() === 'wake,ready,bots.enabled,channels.create',
        JSON.stringify({ createdAt, events: cloud.events }));
    } finally { sidebar.dispose(); cloud.dispose(); }
  });

  await withPage(async () => {
    const settled = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const studio = Promise.withResolvers();
    let studioState = 'connecting';
    let hosts = [];
    const opened = [];
    const sidebar = createSidebar({
      side: { setDirectory() {}, refreshChannelExtras() {} },
      workspaceHostsSettled: () => settled.promise,
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      plusHosts: () => hosts,
      hostStateOf: id => id === STUDIO ? studioState : 'ready',
      navigate: view => opened.push(view),
      async invokeOn(id, op) {
        if (id === 'hostownzzzzzzzzzzzzl56od73' && op === 'bots.list') return reply.promise;
        if (id === STUDIO && op === 'bots.list') return studio.promise;
        return {};
      },
    }, () => ({ tab: 'channels', setDot() {} }));
    try {
      await new Promise(resolve => setImmediate(resolve));
      const fresh = sidebar.loadFresh();
      hosts = [{ id: STUDIO, status: 'online' }];
      sidebar.hostsChanged();
      settled.resolve();
      await new Promise(resolve => setImmediate(resolve));
      studioState = 'ready';
      sidebar.hostsChanged();
      reply.resolve({ bots: [{ id: 'owl', name: 'owl', dmChannelId: 'first' }] });
      await new Promise(resolve => setImmediate(resolve));
      studio.resolve({ bots: [] });
      t.ok('ホスト一覧の確定と別ホストの接続で続けて読み込みが差し替わっても、最後の一覧を待つ', await fresh);
      await sidebar.openDefault();
      t.ok('差し替え後の最初の bot の会話を開く', opened[0]?.id === 'first', JSON.stringify(opened));
    } finally { sidebar.dispose(); }
  });

  await withPage(async () => {
    let connected = false, listReads = 0;
    const routine = { kind: 'routine', id: 'saved' };
    const sidebar = createSidebar({
      side: { setDirectory() {}, refreshChannelExtras() {} },
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      async invoke(op) {
        if (op === 'routines.list') {
          listReads += 1;
          if (!connected) throw new Error('offline');
          return { routines: [{ id: routine.id, name: 'Daily' }] };
        }
        if (op === 'routines.get') return routine;
        return { channels: [], bots: [] };
      },
    }, () => ({ tab: 'channels', setDot() {} }));
    try {
      await new Promise(resolve => setImmediate(resolve));
      t.ok('起動時にルーティンの一覧だけ読めなければ所属は不明', await sidebar.belongsToWorkspace(routine) === null);
      connected = true;
      t.ok('接続前の空の一覧で再読み込みしたルーティンを閉じない', await sidebar.belongsToWorkspace(routine) === true);
      t.ok('読めた一覧に無いルーティンは復元しない', await sidebar.belongsToWorkspace({ ...routine, id: 'other' }) === false);
      const before = listReads;
      connected = false;
      t.ok('タブに戻るときに一覧の取得ができなくてもルーティンを復元する', await sidebar.validView(routine));
      t.ok('同じワークスペースで取得済みの一覧を取り直さない', listReads === before, `${before} → ${listReads}`);
      await sidebar.forgetWorkspace();
      t.ok('切り替え先の一覧を読めなければルーティンの所属は不明', await sidebar.belongsToWorkspace(routine) === null);
    } finally { sidebar.dispose(); }
  });

  for (const hostId of ['hostownzzzzzzzzzzzzl56od73', STUDIO]) await withPage(async () => {
    const routine = { kind: 'routine', id: 'created-offline', hostId };
    const nextList = Promise.withResolvers();
    let reads = 0, onState;
    const connection = { state: 'ready', onState(fn) { onState = fn; } };
    const notify = state => { connection.state = state; onState(state); };
    const invokeOn = async (id, op) => {
      if (op === 'routines.get') return routine;
      if (op === 'routines.list' && id === hostId && ++reads > 1) return nextList.promise;
      return { channels: [], bots: [], routines: [] };
    };
    const sidebar = createSidebar({
      side: { setDirectory() {}, refreshChannelExtras() {} },
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      hostConnections: { hostConnection: id => id === STUDIO ? connection : null },
      invoke: op => invokeOn('hostownzzzzzzzzzzzzl56od73', op), invokeOn,
    }, () => ({ tab: 'chats', setDot() {} }));
    try {
      t.ok(`${hostId}: 切断前の一覧にはまだルーティンが無い`, !await sidebar.validView(routine));
      if (hostId === 'hostownzzzzzzzzzzzzl56od73') sidebar.reconnected();
      else { notify('offline'); notify('ready'); }
      t.ok(`${hostId}: 再接続で脇の一覧を読み直す`, reads === 2);
      const restored = sidebar.validView(routine);
      await new Promise(resolve => setImmediate(resolve));
      if (hostId === STUDIO) {
        notify('ready');
        t.ok('能力の取得で ready が続けて届いても、再接続後の一覧は一度だけ読む', reads === 2);
      }
      nextList.resolve({ routines: [{ id: routine.id, name: 'New' }] });
      t.ok(`${hostId}: 再接続後の一覧を待ち、切断中に作られたルーティンを復元する`, await restored && reads === 2);
      if (hostId === STUDIO) {
        sidebar.show(routine);
        const before = reads;
        sidebar.reconnected();
        t.ok('手元の再接続では購読中の別ホストの一覧を読み直さない', await sidebar.validView(routine) && reads === before);
      }
    } finally { sidebar.dispose(); }
  });

  await withPage(async () => {
    const routine = { kind: 'routine', id: 'saved' };
    const lists = [];
    const sidebar = createSidebar({
      side: { setDirectory() {}, refreshChannelExtras() {} },
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      async invoke(op) {
        if (op === 'routines.list') {
          const request = Promise.withResolvers();
          lists.push(request);
          return request.promise;
        }
        if (op === 'routines.get') return routine;
        return { channels: [], bots: [] };
      },
    }, () => ({ tab: 'chats', setDot() {} }));
    try {
      const initial = sidebar.validView(routine);
      await new Promise(resolve => setImmediate(resolve));
      sidebar.reconnected();
      t.ok('最初の ready は起動時の一覧の読み込みに合流する', lists.length === 1);
      for (const request of lists) request.resolve({ routines: [routine] });
      t.ok('起動時に ready が届いてもルーティンを復元する', await initial);

      sidebar.reconnected();
      const pending = lists.at(-1);
      const restored = sidebar.validView(routine);
      await new Promise(resolve => setImmediate(resolve));
      sidebar.reconnected();
      const latest = lists.at(-1);
      pending.resolve({ routines: [] });
      await new Promise(resolve => setImmediate(resolve));
      latest.resolve({ routines: [routine] });
      t.ok('復元を待つ途中で再接続したら、新しい一覧を待って復元する', latest !== pending && await restored);

      sidebar.reconnected();
      const failed = sidebar.inCurrentWorkspace(routine);
      const count = lists.length;
      lists.at(-1).reject(new Error('offline'));
      t.ok('今の一覧の取得が失敗したら、その場で再試行せず所属は不明', await failed === null && lists.length === count);
    } finally { sidebar.dispose(); }
  });

  await withPage(async () => {
    const slow = Promise.withResolvers();
    let directory, fail = false, botsUnavailable = false, localReads = 0;
    const states = { 'hostownzzzzzzzzzzzzl56od73': 'cloud-stopped', [STUDIO]: 'connecting' };
    const listeners = new Map();
    const connections = Object.fromEntries(Object.keys(states).map(id => [id, {
      onState(fn) { listeners.set(id, fn); return () => listeners.delete(id); },
    }]));
    const sidebar = createSidebar({
      side: { setDirectory(data) { directory = data; }, refreshChannelExtras() {} },
      hostConnections: { hostConnection: id => connections[id] },
      hostStateOf: id => states[id],
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      plusHosts: () => [{ id: STUDIO, status: 'online' }],
      async invokeOn(id, op) {
        if (op === 'channels.list' && id === 'hostownzzzzzzzzzzzzl56od73') { localReads++; return slow.promise; }
        if (op === 'channels.list' && fail) throw new Error('timeout');
        if (botsUnavailable && op === 'channels.list') return { channels: [{ id: 'latest', name: 'latest', kind: 'channel' }] };
        if (botsUnavailable && op === 'bots.list' && id === STUDIO) throw Object.assign(new Error(), { code: 'bots-unavailable' });
        if (op === 'channels.list') return { channels: [{ id: 'news', name: 'news', kind: 'channel' }] };
        if (op === 'bots.list' && id === STUDIO) return { bots: [{ id: 'owl', name: 'owl' }] };
        return {};
      },
    }, () => ({ tab: 'chats', setDot() {} }));
    try {
      await new Promise(resolve => setImmediate(resolve));
      t.ok('接続前は一覧を確定しない', !directory.channels.length && !directory.bots.length);
      states[STUDIO] = 'ready';
      listeners.get(STUDIO)('ready');
      await new Promise(resolve => setImmediate(resolve));
      const visible = () => directory.channels[0]?.id === 'news' && directory.bots[0]?.id === 'owl';
      t.ok('同じホストが接続したら、停止中の自分の返事を待たずにチャンネルと bot を出す', visible());
      t.ok('接続が変わらないホストに同じ要求を重ねない', localReads === 1);
      slow.reject(new Error('timeout'));
      t.ok('別のホストだけ読めたときは、起動時のチャンネルの所属は不明',
        await sidebar.belongsToWorkspace({ kind: 'channel', id: 'saved' }) === null);
      fail = true;
      await sidebar.load();
      t.ok('一時的な失敗では表示を保ち、読めなかったことも伝える', visible() && directory.unreached.some(h => h.hostId === STUDIO));
      fail = false;
      botsUnavailable = true;
      await sidebar.load();
      t.ok('bot だけ読めないときは最新のチャンネルと取得失敗を一緒に出す',
        directory.channels[0]?.id === 'latest' && directory.unreached.some(h => h.hostId === STUDIO));
      states[STUDIO] = 'no-access';
      listeners.get(STUDIO)('no-access');
      t.ok('権限を失えばすぐに両方消す', !directory.channels.length && !directory.bots.length);
    } finally { slow.resolve({ channels: [] }); sidebar.dispose(); }
  });

  // 出来事の発生元のホストだけ読み直す（止まったクラウドの一覧を、ほかのホストの出来事のたびに読まない）
  await withPage(async () => {
    const states = { 'hostownzzzzzzzzzzzzl56od73': 'ready', [HOST_A]: 'ready', [HOST_C]: 'ready', [HOST_B]: 'cloud-stopped' };
    const reads = [];
    const sidebar = createSidebar({
      side: { setDirectory() {}, refreshChannelExtras() {} },
      hostConnections: { hostConnection: () => ({}) },
      hostStateOf: id => states[id],
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      plusHosts: () => [HOST_A, HOST_B, HOST_C].map(id => ({ id, status: 'online' })),
      async invokeOn(id, op) {
        if (op === 'channels.list') reads.push(id);
        return {};
      },
    }, () => ({ tab: 'chats', setDot() {} }));
    const settle = () => new Promise(resolve => setTimeout(resolve, 300));
    const readBy = async (...events) => {
      reads.length = 0;
      for (const ev of events) sidebar.onEvent(ev);
      await settle();
      return [...new Set(reads)].sort().join();
    };
    try {
      await sidebar.load();
      t.ok('最初の読み込みは止まったクラウドも含む全ホスト', [...new Set(reads)].sort().join() === ALL_HOSTS, reads.join());
      // 読み込み中に重ねた load() は「全ホストをもう一度」の控えを残す。控えを使い切ってから部分読みを確かめる
      await settle();
      reads.length = 0;
      await sidebar.load();
      t.ok('引数なしの load() は全ホストを読む', [...new Set(reads)].sort().join() === ALL_HOSTS, reads.join());
      t.ok('ホスト A の出来事は A だけ読み直し、止まったクラウド B は読まない',
        await readBy({ type: 'channelPost', op: 'edit', hostId: HOST_A }) === HOST_A, reads.join());
      t.ok('150 ms 以内に A と C から来たら A と C を読む（出来事の数だけ重ねない）',
        await readBy({ type: 'channelPost', hostId: HOST_A }, { type: 'channelPost', hostId: HOST_C }, { type: 'channelRead', hostId: HOST_A }) === [HOST_A, HOST_C].join() && reads.length === 2, reads.join());
      t.ok('hostId の無い出来事は全ホストを読む', await readBy({ type: 'channelPost' }) === ALL_HOSTS);
      t.ok('知らない hostId の出来事は全ホストを読む', await readBy({ type: 'channelPost', hostId: UNKNOWN }) === ALL_HOSTS);
      t.ok('全ホストの出来事が混ざれば全ホストを読む', await readBy({ type: 'channelPost', hostId: HOST_A }, { type: 'channelsChanged' }) === ALL_HOSTS);
      t.ok('この PC 自身のホスト id の出来事は手元だけ読む', await readBy({ type: 'botsChanged', hostId: 'hostownzzzzzzzzzzzzl56od73' }) === 'hostownzzzzzzzzzzzzl56od73');
      t.ok('手元の出来事が重なっても 1 回だけ読む',
        await readBy({ type: 'channelPost', hostId: 'hostownzzzzzzzzzzzzl56od73' }, { type: 'channelPost', hostId: 'hostownzzzzzzzzzzzzl56od73' }) === 'hostownzzzzzzzzzzzzl56od73' && reads.length === 1, reads.join());
      // 手元の出来事は hostId を持たない。受けた接続（sourceHost）が渡ったときだけ、それを発生元にする
      const readFrom = async (ev, sourceHost) => {
        reads.length = 0;
        sidebar.onEvent(ev, false, sourceHost);
        await settle();
        return [...new Set(reads)].sort().join();
      };
      t.ok('hostId の無い手元の出来事は、受けた接続（手元）だけ読む（止まったクラウドを読まない）',
        await readFrom({ type: 'channelPost', op: 'edit' }, 'hostownzzzzzzzzzzzzl56od73') === 'hostownzzzzzzzzzzzzl56od73');
      t.ok('出来事の hostId があれば、受けた接続より hostId を取る',
        await readFrom({ type: 'channelPost', hostId: HOST_A }, 'hostownzzzzzzzzzzzzl56od73') === HOST_A);
      t.ok('受けた接続が渡らなければ、hostId の無い出来事は今までどおり全ホスト',
        await readFrom({ type: 'channelPost' }, undefined) === ALL_HOSTS);
      t.ok('知らない接続が渡ったときも全ホスト', await readFrom({ type: 'channelPost' }, UNKNOWN) === ALL_HOSTS);
      reads.length = 0;
      await sidebar.load();
      t.ok('引数なしの load() は今までどおり全ホスト', [...new Set(reads)].sort().join() === ALL_HOSTS);
    } finally { sidebar.dispose(); }
  });

  // 受けた接続は、onChannelEvent → channelsUi.onEvent → setupChannels → 脇まで通る。出来事の中身に hostId は書き足さない
  await withPage(async ui => {
    const reads = [];
    const states = { 'hostownzzzzzzzzzzzzl56od73': 'ready', [HOST_A]: 'ready', [HOST_B]: 'cloud-stopped' };
    const channels = setupChannels({
      ...ui, botEnablement: { check: async () => 'on', request: async () => 'on' },
      hostConnections: { hostConnection: () => ({ state: 'ready', onState: () => () => {} }) },
      hostStateOf: id => states[id], ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      plusHosts: () => [HOST_A, HOST_B].map(id => ({ id, status: 'online' })),
      invoke: async op => { if (op === 'channels.list') reads.push('hostownzzzzzzzzzzzzl56od73'); return {}; },
      invokeOn: async (id, op) => { if (op === 'channels.list') reads.push(id); return {}; },
      forgetViews() {}, createDeleteConfirmation: () => ({}), createBotPage: () => ({}), noteView() {}, onOpenView() {}, openSidebar() {},
      navigate() {}, openSession() {}, side: { setDirectory() {}, refreshChannelExtras() {} }, state: { sessions: [], backends: [] },
    }, { legacyEvents: false });
    const settle = () => new Promise(resolve => setTimeout(resolve, 300));
    const indexed = [];
    const threadIndex = { onEvent: ev => indexed.push(ev) };
    const ev = { type: 'channelPost', op: 'edit' };
    const seen = [];
    const probe = { onEvent: (e, replay, sourceHost) => { seen.push({ e, replay, sourceHost }); return true; } };
    try {
      forwardChannelEvent(threadIndex, probe, ev, false, 'hostownzzzzzzzzzzzzl56od73');
      forwardChannelEvent(threadIndex, probe, ev, false);
      t.ok('onChannelEvent は受けた接続を channelsUi へ渡し、渡らなければ渡さない',
        seen.length === 2 && seen[0].sourceHost === 'hostownzzzzzzzzzzzzl56od73' && seen[1].sourceHost === undefined && indexed.length === 2
        && seen[0].e === ev && !('hostId' in ev), JSON.stringify(seen));
      // 起動の読み込みが終わり、全ホストの答えが揃うまで待つ（受けた接続を渡さない出来事は全ホストを読む）
      await settle();
      reads.length = 0;
      channels.onEvent(ev, false);
      await settle();
      t.ok('受けた接続を渡さない呼び出し（承認の履歴など）は今までどおり全ホストを読む',
        [...new Set(reads)].sort().join() === AB_OWN, reads.join());
      reads.length = 0;
      channels.onEvent(ev, false, 'hostownzzzzzzzzzzzzl56od73');
      await settle();
      t.ok('setupChannels の onEvent は受けた接続を脇へ渡し、手元の出来事は手元だけ読む',
        [...new Set(reads)].sort().join() === 'hostownzzzzzzzzzzzzl56od73' && reads.length === 1 && !('hostId' in ev), reads.join());
    } finally { channels.dispose?.(); }
  });

  await withPage(async () => {
    const at = 'hostownzzzzzzzzzzzzl56od73';
    const reads = [];
    let labels;
    const sidebar = createSidebar({
      ownHostId: () => at,
      side: {
        setDirectory(data) {
          labels = ['one', 'two', 'one'].map(id => {
            const row = data.cachedChannel(at, id);
            if (!row) void data.lookupChannel(at, id);
            return row?.name;
          });
        },
        refreshChannelExtras() {},
      },
      async invoke(op, args) {
        if (op !== 'channels.list') return {};
        if (!args.channelId) return { channels: [] };
        reads.push(args.channelId);
        return { channels: [{ id: args.channelId, name: args.channelId }] };
      },
    }, () => ({ tab: 'channels', setDot() {} }));
    try {
      await new Promise(resolve => setImmediate(resolve));
      for (let i = 0; i < 4; i++) sidebar.show(null);
      await sidebar.callChannel(at, 'two');
      t.ok('一覧外の名前は通話と再描画で共有し、描くときにすぐ使える', reads.join() === 'one,two' && labels.join() === 'one,two,one', reads.join());
      sidebar.onEvent({ type: 'channelsChanged', channel: { id: 'one' } }, false, at);
      sidebar.show(null);
      await sidebar.callChannel(at, 'one');
      t.ok('変更した行だけを読み直す', reads.join() === 'one,two,one', reads.join());
    } finally { sidebar.dispose(); }
  });

  await withPage(async () => {
    let reads = 0;
    const pending = Promise.withResolvers();
    const opened = [];
    let search, directory, menu, searchQuery, deleted;
    let lastRead;
    let duringRead = 'channelsChanged';
    let offline = false;
    const sidebar = createSidebar({
      side: { connectChannels(api) { search = api; }, setDirectory(data) { directory = data; }, refreshChannelExtras() {} },
      deleteBot(bot) { deleted = bot; },
      state: { sessions, waitingIds: new Set(['s2']) },
      otherRows: () => ({ channel: () => [], botSessions: id => id === OTHER ? sessions : [] }),
      activityForHost: id => id === OTHER ? { runningIds: new Set(['s1']) } : {},
      showSidebarMenu(_x, _y, entries) { menu = entries; },
      navigate: view => opened.push(view),
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      async invoke(op, args) {
        if (op === 'channels.search') {
          searchQuery = args.query;
          return { hits };
        }
        if (op === 'channels.create') return { id: 'created', kind: 'channel', name: 'created' };
        if (op !== 'channels.list') return {};
        lastRead = args;
        reads++;
        if (reads === 1) return pending.promise;
        if (duringRead) {
          sidebar.onEvent({ type: duringRead });
          duringRead = null;
        }
        if (offline) throw new Error('offline');
        return { channels: [{ kind: 'channel', id: reads < 3 ? 'old' : 'new-channel', name: 'daily' }] };
      },
    }, () => ({ tab: 'channels', setDot() {} }));
    try {
      await new Promise(resolve => setImmediate(resolve));
      const fresh = sidebar.loadFresh();
      pending.resolve({ channels: [] });
      t.ok('進行中の一覧を待ち、更新が来た回の結果も読み直す', await fresh && reads === 3, String(reads));
      await sidebar.openDefault();
      t.ok('最新の一覧の先頭へ移る', opened[0]?.id === 'new-channel', JSON.stringify(opened));
      t.ok('前の場所を今の一覧に無ければ復元しない', await sidebar.belongsToWorkspace({ kind: 'channel', id: 'old' }) === false);
      const beforeRead = reads;
      sidebar.onEvent({ type: 'channelRead', channelId: 'new-channel' });
      await new Promise(resolve => setImmediate(resolve));
      t.ok('既読はそのチャンネルだけを更新する', reads === beforeRead + 1 && lastRead.channelId === 'new-channel');
      for (const type of ['channelPost', 'channelThread', 'botsChanged']) {
        duringRead = type;
        const before = reads;
        t.ok(type + ' が届いた一覧は読み直す', await sidebar.loadFresh() && reads === before + 2);
      }
      offline = true;
      t.ok('一覧を読めないときは古い一覧を使えない', !await sidebar.loadFresh());
      t.ok('同じ bot と会話 ID でも待ちと作業中をホストごとに判定する',
        directory.stateOf(owl) === 'waiting' && directory.stateOf({ ...owl, hostId: OTHER }) === 'working');
      directory.botMenu({ id: 'owl', dmChannelId: 'direct', hostId: OTHER }, 0, 0);
      for (const item of menu) item.onClick?.();
      t.ok('削除する bot は選んだホストのもの', deleted?.hostId === OTHER && deleted.id === 'owl');
      directory.botMenu({ id: 'owl', hostId: OTHER, readOnly: true }, 0, 0);
      t.ok('閲覧だけの bot は削除できない', !menu.some(item => item.danger));
      t.ok('脇の DM と bot ページは行のホストで開く', opened[1]?.id === 'direct' && opened[2]?.id === 'owl'
        && opened.slice(1).every(view => view.hostId === OTHER));
      const [hit] = await search.searchPosts('N+1');
      t.ok('検索語を送って投稿元のチャンネルを表示する', searchQuery === 'N+1' && hit.channelName === 'checkout-perf');
      search.open({ ...hit, hostId: OTHER });
      t.ok('検索の結果から元のホストと投稿へ移る', opened.at(-1).hostId === OTHER && opened.at(-1).postId === 'p_1'
        && opened.at(-1).threadId === 'p_0' && opened.at(-1).id === 'c_2');
      const form = document.querySelector('.cs-sec[data-sec="channels"]');
      await form.startCreate(form, () => {});
      const input = form.querySelector('input');
      input.value = 'created';
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(resolve => setImmediate(resolve));
      t.ok('作成したチャンネルをそのまま開く', opened.at(-1).id === 'created' && opened.at(-1).kind === 'channel');
    } finally { sidebar.dispose(); }
  });

  await withPage(async () => {
    const before = { ...app };
    const sent = [];
    const local = [];
    try {
      app.state = { runningIds: new Set(['here']), stopping: new Set() };
      app.transport = { helloHostId: 'hostownzzzzzzzzzzzzl56od73', request: (...args) => local.push(args) };
      app.requestHost = app.transport.request;
      wireHosts({ protocolVersion: 1 });
      app.hostConnections.hostConnection = hostId => ({
        state: 'ready', hostId,
        async command(command, args) {
          sent.push([hostId, command, args.sessionId]);
          return { turns: [{ sessionId: 'away', stopping: true }] };
        },
      });
      app.noteSessionHost('away', 'hostbzzzzzzzzzzzzzzq4kuqxt');
      Object.assign(app, {
        $: id => document.getElementById(id),
        narrowView: { matches: false },
        syncWorkResume() {}, syncTopbar() {},
        sessionStore: { connections: {} }, chatAttachments: { initFolderUpload: () => ({}) },
        mainControls: { mountControls: () => ({}) },
        interrupt: { bindResume: () => ({}), mountResume: () => ({}) },
        chatOutbox: { initSchedules: () => ({}) },
      });
      const { createUiStore } = await import('../../web/generated/store.mjs');
      const { setupFrame } = await import('../../web/frame-bridge.mjs');
      app.uiStore = createUiStore();
      app.frame = setupFrame(app.uiStore, {});
      t.ok('チャンネルとチャットを切り替えるボタンがある', Boolean(document.querySelector('#faceChannels svg') && document.querySelector('#faceChats svg')));
      const groups = document.querySelector('#groups');
      Object.defineProperty(groups, 'clientHeight', { value: 600 });
      Object.defineProperty(groups, 'offsetHeight', { value: 600 });
      wireSession();
      app.side.setFace('chats');
      app.side.setDirectory({ channels: [{ id: 'home', name: 'daily', home: true }] });
      const bot = { botId: 'owl', channelId: 'home' };
      app.side.render([{ id: 'chat', title: 'Ordinary' }, { id: 'hidden', title: 'Owl · #daily › task', bot }], {
        threads: [{ id: 'thread:home:t1', title: 'Discussion', thread: { channelId: 'home', threadId: 't1' }, bot }],
      });
      await new Promise(requestAnimationFrame);
      t.ok('チャットの状態一覧には通常の会話を出し、bot の会話を独立した行にしない', groups.textContent.includes('Ordinary') && !groups.textContent.includes('task'));
      const mark = groups.querySelector('.row-ch');
      t.ok('スレッドの行はチャンネル名を添え、状態へ移せる', mark?.textContent.includes('チャット') && Boolean(mark.closest('[draggable="true"]')), groups.textContent);
      // PC 版の形（実際の配線）: 作成先が停止中の組織のクラウドなら、脇の「新しい bot」は bots.enabled を読まず bot の作成画面へ進む
      const reads = [];
      const navigated = [];
      const stopped = { state: 'cloud-stopped', cloud: true, wake: async () => {}, onState: () => () => {}, request: async op => { reads.push(op); return {}; } };
      const connectionOf = app.hostConnections.hostConnection;
      app.hostConnections.hostConnection = () => stopped;
      app.defaultHost = () => CLOUD_ID;
      app.botEnablement = { request: async () => { reads.push('bots.enabled'); return false; } };
      app.nativeNavigation = { open: address => navigated.push(address) };
      app.side.setFace('channels');
      app.side.render([], {});
      await new Promise(requestAnimationFrame);
      document.getElementById('side-add-bots-heading')?.click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('PC 版の形: 停止中の組織のクラウドが作成先なら、脇の新しい bot は bots.enabled を読まず作成画面へ進む',
        reads.length === 0 && JSON.stringify(navigated) === JSON.stringify([{ kind: 'bot', id: 'new' }]), JSON.stringify({ reads, navigated }));
      app.hostConnections.hostConnection = connectionOf;
      await app.writeMode('away', 'plan');
      await app.readRunning('away');
      t.ok('本体の会話のモード変更と中断後の再確認は会話のホストへ送り、手元の稼働を残す',
        !local.length && JSON.stringify(sent) === JSON.stringify([['hostbzzzzzzzzzzzzzzq4kuqxt', 'setTurnSettings', 'away'], ['hostbzzzzzzzzzzzzzzq4kuqxt', 'running', undefined]])
        && app.state.runningIds.has('here') && !app.state.runningIds.has('away') && !app.state.stopping.has('away')
        && app.currentActivity('hostbzzzzzzzzzzzzzzq4kuqxt').runningIds.has('away')
        && app.currentActivity('hostbzzzzzzzzzzzzzzq4kuqxt').stopping.has('away'), JSON.stringify(sent));
    } finally {
      app.frame?.dispose();
      app.sessionSidebar?.dispose();
      app.hostConnections?.closeAll();
      installHostMedia(before.hostRouter);
      for (const key of Object.keys(app)) if (!Object.hasOwn(before, key)) delete app[key];
      Object.assign(app, before);
    }
  });

  await withPage(async ui => {
    document.body.replaceChildren(document.getElementById('channelsView'));
    let opened;
    const { channelsUi } = mountClientChannels({
      ...ui, channelRoots: new Map(), channelTaskListeners: new Set(), backgroundItems: () => [],
      usageSource: { onResult() {}, get() {} }, setupComposerUsage: () => null,
      $: id => document.getElementById(id), sessionStore: {}, transport: {}, runtime: {},
      state: { sessions: [], backends: [] }, side: { refreshChannelExtras() {} }, narrowView: { matches: false },
      conversationSupport: {}, watchSessions() {}, paintDelegateCards() {},
      channelActions: { invoke: async () => ({}), invokeOn: async (_, op) => {
        if (op === 'channels.get') return { id: 'c-b', kind: 'channel', name: 'daily', members: [] };
        if (op === 'channels.read') return { posts: [{ id: 'P', channelId: 'c-b', author: { kind: 'human' },
          text: '図', at: 1, attachments: [{ kind: 'image', path: '/work/x.png', name: 'x.png' }] }] };
        return {};
      } },
      createDeleteConfirmation: () => ({}),
      createBotPage: () => ({}), noteNativeAddress() {}, renderSessions() {}, channelPresence: { report() {} },
      openLightbox(src, caption, path, origin, options) { opened = { path, origin, ...options }; },
    });
    try {
      await channelsUi.show({ kind: 'channel', id: 'c-b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
      const image = document.querySelector('.post-body .msg-att-zoom img');
      image?.click();
      t.ok('投稿画像を拡大すると表示中のホストと画像のパスが渡る',
        opened?.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && opened.path === '/work/x.png' && opened.origin === image);
    } finally { channelsUi.dispose(); }
  });

  await withPage(async ui => {
    const remembered = { kind: 'channel', id: 'previous' };
    const faces = document.createElement('div');
    faces.id = 'sideFace';
    faces.innerHTML = '<button data-face="chats"></button><button data-face="channels"></button>';
    document.body.append(faces);
    const reads = [];
    let opened;
    const invoke = async (op, args) => {
      const row = { ...remembered, name: 'previous', members: [], unread: 0, mentions: 0, unreadThreads: 0 };
      if (op === 'channels.get') return { ...row, id: args.channelId };
      if (op === 'channels.read') return { posts: [] };
      if (op !== 'channels.list') return {};
      if (args.channelId) {
        reads.push(args.channelId);
        return { channels: [], included: args.summaryOnly && args.channelId === remembered.id };
      }
      return { channels: [{ ...row, id: 'first', name: 'first' }], next: 'first',
        attention: { byChannel: {}, unread: 0, mentions: 0, unreadThreads: 0, channel: 0 } };
    };
    const channels = setupChannels({
      ...ui, invoke, invokeOn: (_, op, args) => invoke(op, args),
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      botEnablement: { check: async () => 'enabled' }, lastBotView: () => remembered,
      forgetViews() {}, createDeleteConfirmation: () => ({}), createBotPage: () => ({}),
      noteView(view) { opened = view; }, onOpenView() {}, openSidebar() {},
      navigate() {}, openSession() {}, side: { refreshChannelExtras() {} }, state: { sessions: [], backends: [] },
    }, { legacyEvents: false });
    try {
      faces.querySelector('[data-face="channels"]').click();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('Channels を開くと先頭ページにない既読のチャンネルを復元する',
        opened?.id === remembered.id && reads.join() === remembered.id, JSON.stringify({ opened, reads }));
      const before = reads.length;
      channels.onEvent({ type: 'channelRead', channelId: remembered.id });
      await new Promise(resolve => setImmediate(resolve));
      t.ok('未読のないチャンネルの既読通知では再取得しない', reads.length === before);
    } finally { channels.dispose(); }
  });

  // PC 版の形（plusHost が無く、作成先の組織のクラウドの口だけが cloud-stopped）: タブを開くだけでは bots.enabled を読まず、起こさない
  await withPage(async ui => {
    const calls = [];
    const connection = { state: 'cloud-stopped', cloud: true, wake: async () => { calls.push('wake'); }, onState: () => () => {} };
    const enabledOn = [];
    const botEnablement = { check: async () => { calls.push('local-check'); return 'on'; }, request: async () => 'on' };
    // タブの札は React の枠が描くので、ここでは同じ印の札だけ置く
    const faces = document.createElement('div');
    faces.id = 'sideFace';
    faces.innerHTML = '<button data-face="chats"></button><button data-face="channels"></button>';
    document.body.append(faces);
    const channels = setupChannels({
      ...ui, botEnablement, hostConnections: { hostConnection: () => connection },
      workspace: () => ({ name: 'org', localShared: false, hosts: [{ id: CLOUD_ID, name: 'Agent', kind: 'cloud', status: 'offline' }] }),
      defaultHost: () => CLOUD_ID, blockedHost: () => false, ownHostId: () => 'pcownzzzzzzzzzzzzzzbtakwzl',
      invoke: async () => ({}), invokeOn: async (_id, op) => { enabledOn.push(op); return { value: true }; },
      forgetViews() {}, createDeleteConfirmation: () => ({}), createBotPage: () => ({}), noteView() {}, onOpenView() {}, openSidebar() {},
      navigate() {}, openSession() {}, side: { refreshChannelExtras() {} }, state: { sessions: [], backends: [] },
    }, { legacyEvents: false });
    try {
      faces.querySelector('[data-face="channels"]').click();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      t.ok('PC 版の形: 停止中の組織のクラウドで bot のタブを開いても、bots.enabled を読まず起こさない',
        channels && faces.querySelector('[data-face="channels"]') && enabledOn.length === 0 && !calls.length, JSON.stringify({ enabledOn, calls }));
    } finally { channels.dispose(); }
  });

  // 自分のホストが無い画面（クラウドを起動していないブラウザー版）: bot の有効を聞く相手がいないので聞かずに、つながっている PC の行き先を開く
  await withPage(async ui => {
    const PC = 'pcbzzzzzzzzzzzzzzzzq4kuqxt';
    // Plus のホストの一覧が届く前は、自分のホストの有無も分からない（再読み込みで Channels の面が開いた直後）
    const listeners = new Set();
    let status = { state: 'loading-hosts' };
    const plusHost = { get status() { return status; }, subscribeStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
    setOwnHostSource(() => '', () => Boolean(status.freshCloud));
    const asked = [];
    const navigated = [];
    const faces = document.createElement('div');
    faces.id = 'sideFace';
    faces.innerHTML = '<button data-face="chats"></button><button data-face="channels"></button>';
    document.body.append(faces);
    const invokeOn = async (at, op) => {
      if (at !== PC) throw new Error('未接続');
      if (op === 'channels.list') return { channels: [{ id: 'first', name: 'first', kind: 'channel', unread: 0, mentions: 0 }], next: null };
      if (op === 'bots.list') return { bots: [], next: null };
      return { routines: [], next: null };
    };
    const channels = setupChannels({
      ...ui, plusHost, invoke: (op, args) => invokeOn(null, op, args), invokeOn,
      botEnablement: { check: async () => { asked.push('bots.enabled'); throw new Error('未接続'); } },
      plusHosts: () => [{ id: PC, kind: 'pc', name: 'pc', status: 'online' }],
      ownHostId: () => 'cloud:new', defaultHost: () => 'cloud:new', hostStateOf: id => (id === PC ? 'ready' : 'offline'),
      forgetViews() {}, createDeleteConfirmation: () => ({}), createBotPage: () => ({}), noteView() {}, onOpenView() {}, openSidebar() {},
      navigate(view) { navigated.push(view); }, openSession() {}, side: { refreshChannelExtras() {} }, state: { sessions: [], backends: [] },
    }, { legacyEvents: false });
    try {
      faces.querySelector('[data-face="channels"]').click();
      for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
      t.ok('ホストの一覧が届く前は、bot の有効を聞かずに待つ', !asked.length && !navigated.length, JSON.stringify({ asked, navigated }));
      status = { state: 'cloud-stopped', freshCloud: true };
      for (const fn of [...listeners]) fn(status);
      for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
      t.ok('自分のホストが無い画面で Channels を開くと、bot の有効を聞かずに、つながっている PC のチャンネルを開く',
        !asked.length && navigated.at(-1)?.id === 'first' && navigated.at(-1)?.hostId === PC, JSON.stringify({ asked, navigated }));
    } finally { channels.dispose(); setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73'); }
  });

  // 同じ画面の再読み込み: 住所の無い依頼が、PC がつながる前（一覧がまだ無い間）に処理される
  await withPage(async ui => {
    const PC = 'pcbzzzzzzzzzzzzzzzzq4kuqxt';
    setOwnHostSource(() => '', () => true);
    let pcState = 'connecting';
    const listeners = new Set();
    let status = { state: 'loading-hosts' };
    const plusHost = { get status() { return status; }, subscribeStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
    const navigated = [];
    const faces = document.createElement('div');
    faces.id = 'sideFace';
    faces.innerHTML = '<button data-face="chats"></button><button data-face="channels"></button>';
    document.body.append(faces);
    const invokeOn = async (at, op) => {
      if (at !== PC || pcState !== 'ready') throw new Error('未接続');
      if (op === 'channels.list') return { channels: [{ id: 'first', name: 'first', kind: 'channel', unread: 0, mentions: 0 }], next: null };
      if (op === 'bots.list') return { bots: [], next: null };
      return { routines: [], next: null };
    };
    const channels = setupChannels({
      ...ui, plusHost, invoke: (op, args) => invokeOn(null, op, args), invokeOn,
      botEnablement: { check: async () => { throw new Error('未接続'); } },
      plusHosts: () => [{ id: PC, kind: 'pc', name: 'pc', status: 'online' }],
      ownHostId: () => 'cloud:new', defaultHost: () => 'cloud:new', hostStateOf: id => (id === PC ? pcState : 'offline'),
      forgetViews() {}, createDeleteConfirmation: () => ({}), createBotPage: () => ({}), noteView() {}, onOpenView() {}, openSidebar() {},
      navigate(view) { navigated.push(view); }, openSession() {}, side: { refreshChannelExtras() {} }, state: { sessions: [], backends: [] },
    }, { legacyEvents: false });
    try {
      // 起動の順: 面の確かめがホストの一覧を待つ間に、住所の表示の依頼が来る。一覧はまだ 1 つも無い
      faces.querySelector('[data-face="channels"]').click();
      void channels.show(null);
      status = { state: 'cloud-stopped', freshCloud: true };
      for (const fn of [...listeners]) fn(status);
      for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
      pcState = 'ready';
      channels.hostsChanged();
      channels.hostReady(PC);
      for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setTimeout(resolve, 400));
      t.ok('一覧が届く前に開いた Channels の面は、PC がつながって一覧が届いたら、そのチャンネルを開く',
        navigated.at(-1)?.id === 'first' && navigated.at(-1)?.hostId === PC, JSON.stringify(navigated));
    } finally { channels.dispose(); setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73'); }
  });

  // 自分のホストが無い画面で PC が全部止まっている: チャンネルは保存先の定義で開き、PC が戻ったら読み直す
  await withPage(async ui => {
    const PC = 'pcbzzzzzzzzzzzzzzzzq4kuqxt';
    setOwnHostSource(() => '', () => true);
    let pcState = 'offline';
    const other = 'hostbzzzzzzzzzzzzzzq4kuqxt';
    const asked = [];
    const faces = document.createElement('div');
    faces.id = 'sideFace';
    faces.innerHTML = '<button data-face="chats"></button><button data-face="channels"></button>';
    document.body.append(faces);
    const channel = { id: 'first', name: 'first', kind: 'channel', members: [] };
    const items = {
      current: () => items, list: kind => (kind === 'channel' ? [channel] : []), pending: () => null, localOnly: () => false,
      workspaceId: () => null, withHeadings: rows => rows, onChange: () => () => {}, sync: async () => {}, accountChanged() {}, close() {},
    };
    const invokeOn = async (at, op) => {
      asked.push(`${op}@${at}`);
      if (at !== PC || pcState !== 'ready') throw new Error('未接続');
      if (op === 'channels.get') return { ...channel, unread: 0, mentions: 0, unreadThreads: 0 };
      if (op === 'channels.read') return { posts: [{ id: 'p1', channelId: 'first', at: 1, text: 'from the PC', author: { kind: 'human' } }], summaries: {}, threads: [] };
      if (op === 'channels.list') return { channels: [channel], next: null };
      if (op === 'bots.list') return { bots: [], next: null };
      return { routines: [], next: null };
    };
    const channels = setupChannels({
      ...ui, items, invoke: (op, args) => invokeOn(null, op, args), invokeOn,
      botEnablement: { check: async () => 'enabled', request: async () => 'enabled' },
      plusHosts: () => [{ id: PC, kind: 'pc', name: 'pc', status: 'offline' }, { id: other, kind: 'pc', status: 'offline' }],
      ownHostId: () => 'cloud:new', defaultHost: () => 'cloud:new', hostStateOf: id => (id === PC ? pcState : 'offline'),
      forgetViews() {}, createDeleteConfirmation: () => ({}), createBotPage: () => ({}), noteView() {}, onOpenView() {}, openSidebar() {},
      navigate() {}, openSession() {}, side: { refreshChannelExtras() {} }, state: { sessions: [], backends: [] },
      loadModes: async () => ({}), loadSkills: async () => [], renderAssistantMarkdown: text => text,
    }, { legacyEvents: false });
    const settle = async () => { await new Promise(resolve => setTimeout(resolve, 400)); };
    try {
      await channels.show({ kind: 'channel', id: 'first' });
      await settle();
      const feed = document.querySelector('#chFeed');
      t.ok('PC が全部止まっていても、チャンネルは保存先の定義で開き、投稿の流れを読みに行かず、止まった PC にも聞かない',
        !feed.hidden && !document.querySelector('#chDeck .ch-failed') && document.querySelector('#channelsView').textContent.includes('first')
        && !asked.some(x => x.startsWith('channels.read@') || x.endsWith(`@${PC}`)), JSON.stringify({ asked, text: document.querySelector('#chDeck').textContent.slice(0, 200) }));
      pcState = 'ready';
      channels.hostsChanged();
      channels.hostReady(PC);
      await settle();
      t.ok('PC が戻ったら、開いたままの流れをその PC から読み直す', feed.textContent.includes('from the PC'), feed.textContent.slice(0, 200));
      await channels.show({ kind: 'channel', id: 'first', hostId: other });
      channels.hostReady(PC);
      await settle();
      t.ok('ほかの PC がつながっても指定した PC のまま保存先の定義を表示する',
        channels.currentHostId() === other && feed.textContent.includes('first') && !feed.textContent.includes('from the PC'));
      asked.length = 0;
      await channels.show({ kind: 'channel', id: 'first', hostId: other, threadId: 'p2' });
      await settle();
      t.ok('指定した PC が止まっている間は、ほかの PC から流れもスレッドも読まない',
        !asked.includes('channels.read@' + PC) && asked.includes('channels.read@' + other), JSON.stringify(asked));
    } finally { channels.dispose(); setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73'); }
  });

  // 組織の保存先にだけある行。止まったクラウドが既定でも、ホストが無くても、定義と空の流れを開く
  for (const personal of [true, false]) await withPage(async ui => {
    const cloud = creationCloud(personal ? 'personal' : 'organization', { fresh: true });
    const snapshot = cloud.host.workspace();
    setOwnHostSource(() => OWN);
    let wired;
    let sharedCloud = false;
    const sent = [];
    const latest = { id: 'room', name: 'new', members: ['assistant'] };
    const invoke = async op => {
      sent.push(op);
      if (op === 'channels.get') return latest;
      return cloud.host.invoke(op);
    };
    const channels = setupChannels({
      ...ui, ...cloud.host, invoke, invokeOn: (_at, op) => invoke(op),
      ownHostId: () => OWN, hostStateOf: id => id === OWN ? 'ready' : cloud.host.plusHost.status.state,
      workspace: () => snapshot && { ...snapshot, localShared: true },
      blockedHost: id => !personal && id !== OWN && !(sharedCloud && id === CLOUD_ID),
      workspaceHostsSettled: async () => {
        if (cloud.host.plusHost.status.state !== 'ready') return;
        await new Promise(resolve => setImmediate(resolve));
        sharedCloud = true;
      },
      items: { current: () => true, sync: async () => {}, workspaceId: () => personal ? null : 'org',
        list: kind => kind === 'channel' ? [{ id: 'room', name: 'old', members: [] }] : [], onChange: () => () => {}, close() {} },
      createDeleteConfirmation: host => { wired = host; return {}; }, createBotPage: () => ({}),
      forgetViews() {}, noteView() {}, onOpenView() {}, openSidebar() {}, navigate() {},
      state: { sessions: [], backends: [] }, initialTab: 'chats',
    }, { legacyEvents: false });
    try {
      t.ok((personal ? '個人' : '共有済み PC') + ' ではホストの新しい名前と参加者をそのまま使う',
        await wired.invokeOn(OWN, 'channels.get', { channelId: latest.id }) === latest);
      if (!personal) {
        setOwnHostSource(cloud.host.ownHostId);
        const waking = waitForBotHost(wired, cloud.host.defaultHost());
        await new Promise(resolve => setImmediate(resolve));
        cloud.ready();
        const at = await waking;
        t.ok('初回起動で実 ID の共有が確定してから作成に進む', at === CLOUD_ID && !wired.blockedHost(at));
        for (const op of ['channels.create', 'bots.create', 'channels.post']) {
          await wired.invokeOn(at, op).catch(error => sent.push(error.message));
        }
        t.ok('一覧が仮の行の間も共有が確定した実ホストで作成・投稿できる',
          sent.slice(-3).join() === 'channels.create,bots.create,channels.post', sent.join());
      }
    } finally { channels.dispose(); cloud.dispose(); }
  });
  await orgStoredCase(t, 'PC 版・未作成のクラウドだけ', { fresh: true });
  await orgStoredCase(t, 'PC 版・ホスト無しの bot', { cloud: false, kind: 'bot' });
  await orgStoredCase(t, 'PC 版・共有していない手元と停止中の組織クラウド');
  await orgStoredCase(t, 'PC 版・組織にホストが無い', { cloud: false });
  await orgStoredCase(t, 'ブラウザー版・自分のホストが停止中の組織クラウド', { shape: 'cloud' });
  await orgStoredCase(t, 'ブラウザー版・自分のホストも組織のホストも無い', { shape: 'none', cloud: false });
  await orgStoredCase(t, 'PC 版・保存先にだけある bot', { kind: 'bot' });
  await orgStoredCase(t, 'ブラウザー版・停止中のクラウドの bot', { shape: 'cloud', kind: 'bot' });
  await orgStoredCase(t, 'ブラウザー版・ホスト無しの bot', { shape: 'none', cloud: false, kind: 'bot' });
  await orgStoredCase(t, 'PC 版で起動し直す（保存先は後から届く）', { late: 'held' });
  await orgStoredCase(t, 'ブラウザー版で読み込み直す（保存先は後から届く）', { shape: 'cloud', late: 'held' });
  await orgStoredCase(t, '保存先が後から届く bot', { kind: 'bot', late: 'held' });
  await orgStoredCase(t, '保存先を待つ間にクラウドが起きた bot はホストから開く', { kind: 'bot', late: 'woke' });
  await orgStoredCase(t, 'ブラウザー版で保存先が後から届く bot', { shape: 'cloud', kind: 'bot', late: 'held' });
  await orgStoredCase(t, '保存先が届く前の未共有 PC を指すリンク', { late: 'held', link: true });
  await orgStoredCase(t, '届いた保存先にも定義が無い', { late: 'absent' });
  await orgStoredCase(t, '届いた保存先にも定義が無い（停止中のクラウドは null）', { shape: 'cloud', late: 'absent' });
  await orgStoredCase(t, '保存先が読めない', { late: 'down' });
  await orgStoredCase(t, '共有済みの PC は保存先を待たない', { late: 'known' });

  // 止まったまま読み込んだチャンネルの住所は、接続できなかった時の始め方でも開く（チャットに置き換えない）
  await withPage(async () => {
    const { createUiStore } = await import('../../web/generated/store.mjs');
    const { setupFrame } = await import('../../web/frame-bridge.mjs');
    history.replaceState(null, '', '#pleiad/channels/channel/c_first');
    const applied = [];
    const frame = setupFrame(createUiStore(), {
      getSettings: () => ({ isOpen: () => false, close() {} }),
      getNativeNavigation: () => ({ applyRoute: async route => { applied.push(route.path.join('/')); return route; }, invalidate() {} }),
    });
    try {
      frame.start({ nativeAlreadyRestored: true });
      await new Promise(resolve => setTimeout(resolve, 50));
      t.ok('接続できずに始めても、住所のチャンネルは開き、チャットに置き換えない',
        applied.includes('channel/c_first') && location.hash === '#pleiad/channels/channel/c_first', JSON.stringify({ applied, hash: location.hash }));
    } finally { frame.dispose(); }
  });

  // ---- 配線（setupChannels に偽の request とルーターを渡して動かして見る）
  {
    await withPage(async () => {
      document.body.replaceChildren(document.getElementById('channelsBody'));
      const localCalls = [];
      const remoteCalls = [];
      const router = createHostRouter({
        localHostId: () => 'hostownzzzzzzzzzzzzl56od73',
        localRequestHost: async (command, args) => { localCalls.push({ command, args }); return { ok: true }; },
        hostConnections: {
          hostConnection: (id) => ({
            hostId: id, kind: 'desktop', state: 'ready', generation: 1,
            command: async (command, args) => { remoteCalls.push({ hostId: id, command, args }); return { ok: true }; },
          }),
        },
      });
      const actions = createChannelActions(router.requestHost);
      let channelsHost = null;
      let forgotten = 0;
      const navigated = [];
      const sessionsOpened = [];
      const ui = setupChannels({
        ...actions,
        forgetViews() { forgotten++; },
        createDeleteConfirmation: (h) => { channelsHost = h; return {}; },
        createBotPage: () => ({}),
        noteView() {},
        onOpenView() {},
        openSidebar() {},
        navigate(address) { navigated.push(address); },
        openSession(id, opts) { sessionsOpened.push({ id, opts }); },
        side: { refreshChannelExtras() {} },
        state: { sessions: [], backends: [] },
      }, { legacyEvents: false });
      localCalls.length = 0;
      remoteCalls.length = 0;

      await ui.show({ kind: 'channel', id: 'c-b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
      const presence = mountConversationPresence({
        state: {}, watchingNow: () => true, displayed: {}, conversationSupport: { presence() {} },
        modalPresence: { start() {}, report() {} }, channelActions: actions,
        channelsUi: { ...ui, completionScope: () => ({ channelId: 'c-b', threadId: 'p', shownAt: 42 }) },
      });
      try {
        presence.channelPresence.report();
        await new Promise(resolve => setImmediate(resolve));
        const sent = remoteCalls.pop();
        t.ok('在席は表示中のスレッドを持つホストへ送る', sent?.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'
          && sent.command === 'presence' && sent.args.sessionId === 'channel:c-b:p:' && !localCalls.length, JSON.stringify(sent));
        await ui.show({ kind: 'channel', id: 'c-b' });
        localCalls.length = remoteCalls.length = 0;
        presence.channelPresence.report();
        await new Promise(resolve => setImmediate(resolve));
        t.ok('同じスレッド ID・表示位置でもホストが替われば、前の在席を消して今のホストへ知らせる',
          remoteCalls.length === 1 && remoteCalls[0].hostId === HOST_B && remoteCalls[0].command === 'presence'
          && remoteCalls[0].args.visible === false && remoteCalls[0].args.sessionId === null
          && localCalls.length === 1 && localCalls[0].command === 'presence' && localCalls[0].args.visible === true
          && localCalls[0].args.sessionId === 'channel:c-b:p:', JSON.stringify({ localCalls, remoteCalls }));
        await ui.show({ kind: 'channel', id: 'c-b', hostId: HOST_B });
        localCalls.length = remoteCalls.length = 0;
      } finally {
        presence.channelPresence.stop();
        presence.presenceReporter.stop();
      }
      await channelsHost.invoke('channels.read', { channelId: 'c-b' });
      await channelsHost.invoke('delegation.hostView', { taskId: 'ply-1', hostId: 'hostlocalzzzzzzzzzzuqtvcue' });
      await ui.toggleArchiveChannel({ id: 'c-b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt', archivedAt: null });
      await ui.show({ kind: 'channel', id: 'c-local' });
      await channelsHost.invoke('channels.read', { channelId: 'c-local' });

      t.ok('setupChannels は viewHostId がほかのホストのとき host.invoke をルーター経由でそのホストへ送り、内側の args に外側の hostId を混ぜない',
        remoteCalls.length === 3
        && remoteCalls[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && remoteCalls[0].args.op === 'channels.read' && !('hostId' in remoteCalls[0].args.args)
        && remoteCalls[1].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && remoteCalls[1].args.op === 'delegation.hostView' && remoteCalls[1].args.args.hostId === 'hostlocalzzzzzzzzzzuqtvcue'
        && remoteCalls[2].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && remoteCalls[2].args.op === 'channels.archive' && remoteCalls[2].args.args.on === true
        && localCalls.length === 1 && localCalls[0].args.op === 'channels.read' && localCalls[0].args.args.channelId === 'c-local',
        JSON.stringify({ localCalls, remoteCalls }));

      // channelActions の口（invoke ではない WS コマンド）も、見ている面のホストへ送る。
      // hostId を付けないと、ルーターが知らないスレッドの会話・チャンネル id を手元とみなし、手元で失敗するか手元の中身が出る
      await ui.show({ kind: 'channel', id: 'c-b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
      localCalls.length = 0;
      remoteCalls.length = 0;
      await channelsHost.watchSession({ channelId: 'c-b', threadId: 't-b' });
      await channelsHost.loadToolSession('s-b');
      await channelsHost.suggestTitle('s-b');
      await channelsHost.runShell({ sessionId: 's-b', runId: 'r-b', command: 'pwd' });
      await channelsHost.loadModes('claude');
      await channelsHost.loadModels({ backend: 'claude' });
      await channelsHost.loadSkills('D:/work', 'claude');
      await channelsHost.routing.loadEfforts({ backend: 'claude' });
      await channelsHost.reportPresence(true, 's-b', 1);
      await channelsHost.scheduleEnvironment('UTC');
      await channelsHost.requestAttachment('attachStart', { sessionId: 'c-b', name: 'x.png', size: 1 });
      const routedCommands = ['watchSession', 'loadSession', 'suggestTitle', 'runShell', 'modes', 'models', 'slashSkills', 'efforts', 'presence', 'remoteStatus', 'attachStart'];
      t.ok('ほかのホストの面では channelActions の読み書き（watch・作業ログ・題・シェル・種類・スキル・在席・環境・添付の開始）をそのホストへ送り、hostId は送る内容に残さない',
        localCalls.length === 0
        && remoteCalls.length === routedCommands.length
        && remoteCalls.every((c, i) => c.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && c.command === routedCommands[i] && !('hostId' in c.args)),
        JSON.stringify({ localCalls, remoteCalls }));
      await ui.show({ kind: 'channel', id: 'c-local' });
      localCalls.length = 0;
      remoteCalls.length = 0;
      router.noteSessionHost('c-local', HOST_B);
      await channelsHost.runShell({ sessionId: 's-local', runId: 'r-local', command: 'pwd' });
      await channelsHost.requestAttachment('attachStart', { sessionId: 'c-local', name: 'x.png', size: 1 });
      await channelsHost.invokeOn(null, 'brain.wakeCancel', { botId: 'b', id: 'w' });
      t.ok('手元のチャンネルのシェル・添付・予約の取り消しは、別ホストに同じ ID の会話があっても手元だけに届く',
        remoteCalls.length === 0 && localCalls.map(c => c.command).join() === 'runShell,attachStart,invoke'
        && localCalls[2].args.op === 'brain.wakeCancel' && localCalls.every(c => !('hostId' in c.args)),
        JSON.stringify({ localCalls, remoteCalls }));

      // ほかのホストのチャンネルの流れからスレッドを開く（要約の行・「スレッドで返信」は host.openThread を呼ぶ）。
      // 開く先に hostId が無いと、移動は URL の経路を通り、show が hostId 無しで呼ばれてスレッドの読み込みが手元の PC へ行く（手元に無いチャンネルで失敗する）
      navigated.length = 0;
      await ui.show({ kind: 'channel', id: 'c-b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
      channelsHost.openThread('c-b', 't-b');
      await ui.show({ kind: 'channel', id: 'c-local' });
      channelsHost.openThread('c-local', 't-local');
      t.ok('ほかのホストのチャンネルから開くスレッドは、そのホストの hostId を添えて移る。手元のチャンネルからは今までどおり hostId を添えない',
        navigated.length === 2
        && navigated[0].channelId === 'c-b' && navigated[0].threadId === 't-b' && navigated[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'
        && navigated[1].channelId === 'c-local' && navigated[1].threadId === 't-local' && !('hostId' in navigated[1]),
        JSON.stringify(navigated));

      // 移った先: hostId のある行き先は URL の経路（hostId を持たず、show が手元の面として開く）を通らず、そのホストの面として開く
      const routes = [];
      const hostViews = [];
      const nav = createNativeNavigation({
        navigate: (route) => { routes.push(route); },
        setTab() {}, openSession: async () => false, openChannels: async () => false,
        openHostView: (address) => { hostViews.push(address); return true; },
      });
      nav.open(navigated[0]);
      t.ok('ほかのホストのスレッドへの移動は URL の経路を通らず、そのホストの面（hostId・threadId 付き）として開く',
        routes.length === 0 && hostViews.length === 1
        && hostViews[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && hostViews[0].channelId === 'c-b' && hostViews[0].threadId === 't-b',
        JSON.stringify({ routes, hostViews }));
      // そのホストの面として開いた後のスレッドの読み込み（channels.read）は、手元ではなくそのホストへ行く
      await ui.show({ kind: 'channel', id: 'c-b', ...(hostViews[0]?.hostId ? { hostId: hostViews[0].hostId } : {}) });
      remoteCalls.length = 0;
      localCalls.length = 0;
      await channelsHost.invoke('channels.read', { channelId: 'c-b', threadId: 't-b' });
      t.ok('ほかのホストの面では、スレッドの読み込み（channels.read）は手元ではなくそのホストへ行く',
        remoteCalls.length === 1 && remoteCalls[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && remoteCalls[0].args.op === 'channels.read' && localCalls.length === 0,
        JSON.stringify({ localCalls, remoteCalls }));
      // ほかのホストの bot のページの記憶から、記憶の元の会話を開く（BotPage の host.openSession(id)）。ホストを添えないと手元の同じ id の会話を開く
      sessionsOpened.length = 0;
      await ui.show({ kind: 'bot', id: 'b-b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
      channelsHost.openSession('s-b');
      await ui.show({ kind: 'bot', id: 'b-local' });
      channelsHost.openSession('s-local');
      t.ok('ほかのホストの面から開く会話は、そのホストの hostId を添える。手元の面からは今までどおり添えない',
        sessionsOpened.length === 2
        && sessionsOpened[0].id === 's-b' && sessionsOpened[0].opts?.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'
        && sessionsOpened[1].id === 's-local' && !sessionsOpened[1].opts?.hostId,
        JSON.stringify(sessionsOpened));


      let fallbackHost = null;
      const fallbackBase = [];
      await ui.show({ kind: 'channel', id: 'c-b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
      const settings = await ui.openChannelSettings({ id: 'c-other', kind: 'channel', name: 'other', hostId: 'hostczzzzzzzzzzzzzzbt5w52p' });
      t.ok('設定の候補は見ている面ではなく設定する行のホストから読む',
        remoteCalls.some(call => call.hostId === 'hostczzzzzzzzzzzzzzbt5w52p' && call.args.op === 'bots.list'));
      settings.close();
      // 止まっている組織のクラウドの設定: 押した瞬間（人の操作）に起こし、ダイアログはすぐ開く。起きる前は読まず、起きたら最新を読む。
      // 起こさなくてよいホスト（ready）は今までどおり読んでから開く
      for (const target of [OWN, 'cloudazzzzzzzzzzzzzbdepnjm']) for (const wakes of [true, false]) {
        const seen = [];
        let woke = 0;
        const stoppedConnection = {
          hostId: target, kind: 'cloud', cloud: true, state: 'cloud-stopped', onState() {},
          async wake() { woke++; if (wakes) stoppedConnection.state = 'ready'; return wakes; },
        };
        const readyConnection = { hostId: 'cloudbzzzzzzzzzzzzzjuja3bg', kind: 'cloud', cloud: true, state: 'ready', onState() {}, async wake() { woke++; return true; } };
        const readSettings = async (hostId, op) => {
          seen.push({ hostId, op, state: stoppedConnection.state });
          return op === 'bots.list' ? { bots: [] } : { id: 'c-s', kind: 'channel', name: 'fresh', members: [] };
        };
        const ui2 = setupChannels({
          invoke: (op, args, { hostId } = {}) => readSettings(hostId, op),
          invokeOn: readSettings,
          hostConnections: { hostConnection: id => (id === target ? stoppedConnection : id === 'cloudbzzzzzzzzzzzzzjuja3bg' ? readyConnection : null) },
          createDeleteConfirmation: () => ({}), createBotPage: () => ({}), noteView() {}, onOpenView() {}, openSidebar() {}, navigate() {},
          side: { refreshChannelExtras() {} }, state: { sessions: [], backends: [] },
        }, { legacyEvents: false });
        const opened = await ui2.openChannelSettings({ id: 'c-s', kind: 'channel', name: 'stale', hostId: target });
        t.ok(`止まったクラウド（手元=${target === OWN}、起こせる=${wakes}）: 設定はホストの応答を待たずに開き、起こすのは 1 回`, woke === 1 && Boolean(document.querySelector('dialog.ch-settings')));
        await new Promise(resolve => setTimeout(resolve, 20));
        const readAfterWake = seen.filter(call => call.op === 'channels.get' || call.op === 'bots.list');
        t.ok(`止まったクラウド（手元=${target === OWN}、起こせる=${wakes}）: ${wakes ? '起きてから最新のチャンネルと bot を読む（その前は読まない）' : '起きなければ読まない'}`,
          wakes ? readAfterWake.length === 2 && readAfterWake.every(call => call.hostId === target && call.state === 'ready') : readAfterWake.length === 0,
          JSON.stringify(seen));
        opened.close();
        woke = 0;
        seen.length = 0;
        const direct = await ui2.openChannelSettings({ id: 'c-t', kind: 'channel', name: 'running', hostId: 'cloudbzzzzzzzzzzzzzjuja3bg' });
        t.ok('起きているクラウドは起こさず、今までどおり bot を読んでから開く', woke === 0 && seen.some(call => call.hostId === 'cloudbzzzzzzzzzzzzzjuja3bg' && call.op === 'bots.list'));
        direct.close();
        ui2.dispose();
      }
      document.dispatchEvent(new CustomEvent('pleiad:workspace-switched', { detail: { switchId: 1 } }));
      t.ok('ワークスペース切替で前の画面と記憶を消す', forgotten === 1 && !channelsHost.currentView() && !channelsHost.viewHostId());
      ui.dispose();
      const uiNoRemote = setupChannels({
        invoke: async (op, args) => { fallbackBase.push({ op, args }); return {}; },
        createDeleteConfirmation: (h) => { fallbackHost = h; return {}; },
        createBotPage: () => ({}),
        noteView() {},
        onOpenView() {},
        openSidebar() {},
        navigate() {},
        side: { refreshChannelExtras() {} },
        state: { sessions: [], backends: [] },
      }, { legacyEvents: false });
      fallbackBase.length = 0;
      const noRemoteErr = await Promise.resolve().then(() => fallbackHost.invokeOn('hostbzzzzzzzzzzzzzzq4kuqxt', 'channels.archive', { channelId: 'c-b' })).then(() => null, (e) => e);
      uiNoRemote.dispose();
      t.ok('setupChannels に invokeOn も hostConnections も無いとき、ほかのホスト宛てを手元へ流さず throw する',
        noRemoteErr instanceof Error && fallbackBase.length === 0,
        JSON.stringify({ err: noRemoteErr?.message, fallbackBase }));

      // チャンネル・スレッド・bot の面から移る口（navigateHere）。ほかのホストの面なら行き先にそのホストを添える。
      // 添えないと移動は URL の経路を通り、移った先が手元の面として開き直されて、読み込みが手元の PC へ行く
      let hereHost = null;
      const hereNav = [];
      const uiHere = setupChannels({
        invoke: async () => ({}),
        createDeleteConfirmation: (h) => { hereHost = h; return {}; },
        createBotPage: () => ({}),
        noteView() {},
        onOpenView() {},
        openSidebar() {},
        navigate(address) { hereNav.push(address); },
        side: { refreshChannelExtras() {} },
        state: { sessions: [], backends: [] },
      }, { legacyEvents: false });
      const { openBotRun } = await import('../../web/channels/agent-run.mjs');
      await uiHere.show({ kind: 'channel', id: 'c-b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
      hereHost.navigateHere?.({ kind: 'bot', id: 'b-dm' });          // DM の頭の bot 名
      openBotRun(hereHost, 'b-run');                                  // スレッドの入力欄の札 → bot の「動かし方」
      await uiHere.show({ kind: 'bot', id: 'b-dm', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
      hereHost.navigateHere?.({ kind: 'channel', id: 'dm-b' });      // bot のページの DM ボタン・記憶の出どころ
      hereHost.navigateHere?.({ kind: 'channel', id: 'c-x', hostId: 'hostczzzzzzzzzzzzzzbt5w52p' });   // 行き先が自分のホストを持てばそれを使う
      await uiHere.show({ kind: 'channel', id: 'c-local' });
      hereHost.navigateHere?.({ kind: 'bot', id: 'b-local' });
      openBotRun(hereHost, 'b-local-run');
      uiHere.dispose();
      t.ok('ほかのホストの面から移る先（bot のページ・「動かし方」・DM）は、そのホストを添える。手元の面からは今までどおり添えない',
        hereNav.length === 6
        && hereNav[0].kind === 'bot' && hereNav[0].id === 'b-dm' && hereNav[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'
        && hereNav[1].kind === 'bot' && hereNav[1].id === 'b-run' && hereNav[1].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'
        && hereNav[2].kind === 'channel' && hereNav[2].id === 'dm-b' && hereNav[2].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'
        && hereNav[3].id === 'c-x' && hereNav[3].hostId === 'hostczzzzzzzzzzzzzzbt5w52p'
        && hereNav[4].id === 'b-local' && !('hostId' in hereNav[4])
        && hereNav[5].id === 'b-local-run' && !('hostId' in hereNav[5]),
        JSON.stringify(hereNav));

      // ToDo（スレッド・DM の頭、bot のページ）。ほかのホストの面なら、一覧・更新はそのホストへ送り、手元の一覧（行）を読み直さない。
      // 送り先を添えないと、手元の PC の同じ会話の id の ToDo（無いか別物）が出る
      let todoHost = null;
      const todoOpts = [];
      const todoLocal = [], todoRemote = [], todoEnsured = [];
      const uiTodo = setupChannels({
        invoke: async (op, args) => { todoLocal.push({ op, args }); return {}; },
        invokeOn: async (hostId, op, args) => { todoRemote.push({ hostId, op, args }); return {}; },
        ensureListRows: (ids) => { todoEnsured.push(ids); return Promise.resolve(true); },
        todo: (o) => { todoOpts.push(o); return { load() {}, onEvent() {} }; },
        createDeleteConfirmation: (h) => { todoHost = h; return {}; },
        createBotPage: () => ({}),
        noteView() {},
        onOpenView() {},
        openSidebar() {},
        navigate() {},
        side: { refreshChannelExtras() {} },
        state: { sessions: [], backends: [] },
      }, { legacyEvents: false });
      todoLocal.length = 0;
      todoHost.todo({ sessionId: () => 's-1' });
      const todoO = todoOpts[0];
      await uiTodo.show({ kind: 'channel', id: 'c-b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
      const remoteAt = todoO?.hostId?.();
      if (remoteAt) await todoO.invokeOn(remoteAt, 'todos.list', { sessionId: 's-b' });
      const remoteEnsure = await todoHost.ensureListRows(['s-b']);
      await uiTodo.show({ kind: 'channel', id: 'c-local' });
      const localAt = todoO?.hostId?.();
      const localEnsure = await todoHost.ensureListRows(['s-local']);
      uiTodo.dispose();
      t.ok('ほかのホストの面の ToDo は、そのホストを知って読み書きをそのホストへ送り、手元の一覧を読み直さない。手元の面は今までどおり',
        remoteAt === 'hostbzzzzzzzzzzzzzzq4kuqxt' && localAt === null
        && todoRemote.length === 1 && todoRemote[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && todoRemote[0].op === 'todos.list'
        && !todoLocal.some((c) => c.op === 'todos.list')
        && remoteEnsure === false && localEnsure === true
        && todoEnsured.length === 1 && todoEnsured[0][0] === 's-local',
        JSON.stringify({ remoteAt, localAt, todoRemote, todoLocal, todoEnsured, remoteEnsure, localEnsure }));
    });
  }
  await withPage(async () => {
    const follow = Promise.withResolvers();
    const home = { id: 'home', kind: 'channel', home: true, name: 'Quick chats' };
    const opened = [];
    let channelReads = 0;
    const sidebar = createSidebar({
      side: { setDirectory() {}, refreshChannelExtras() {} },
      ownHostId: () => 'hostownzzzzzzzzzzzzl56od73',
      navigate: view => opened.push(view),
      async invoke(op) {
        if (op === 'bots.list') return { bots: [{ id: 'owl', name: 'Owl' }] };
        if (op !== 'channels.list') return {};
        channelReads += 1;
        return channelReads === 1 ? { channels: [home], next: '' } : follow.promise;
      },
    }, () => ({ tab: 'channels', setDot() {} }));
    try {
      for (let i = 0; i < 10 && channelReads < 2; i++) await new Promise(resolve => setImmediate(resolve));
      t.ok('概要だけの一覧は最初のページを読み始める', channelReads === 2, String(channelReads));
      const opening = sidebar.openDefault();
      await new Promise(resolve => setImmediate(resolve));
      t.ok('DM の無い先頭 bot だけでは既定を開かない', opened.length === 0, JSON.stringify(opened));
      follow.resolve({ channels: [home, { id: 'daily', kind: 'channel', name: 'daily' }], next: null });
      await opening;
      t.ok('最初のページを共有して待ち、見つかったチャンネルを開く', opened[0]?.id === 'daily' && channelReads === 2,
        JSON.stringify({ opened, channelReads }));
    } finally { sidebar.dispose(); }
  });

  // ---- 脇の切り替え（節 05・11: 板 1 枚・アイコン・傾き/弾む・reducedMotion・あなた待ちの点・新しいチャット）
  const prevDoc = globalThis.document, prevLoc = globalThis.location, prevStorage = globalThis.localStorage;
  try {
    installDomStub();
    const store = new Map();
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
    const mk = (tag, id, cls = '') => { const n = new N(tag); if (id) n.id = id; if (cls) n.className = cls; return n; };
    document.documentElement = mk('html');
    document.body = mk('body');
    document.querySelector = () => null;
    const events = [];
    document.dispatchEvent = event => { events.push(event.type); return true; };
    const faceGroup = mk('div', 'sideFace', 'side-face');
    const faceChats = mk('button', 'faceChats'); faceChats.dataset.face = 'chats';
    const chatWrap = mk('span', 'faceChatsWrap', 'side-face-ico-wrap');
    const chatIco = mk('svg', '', 'side-face-ico side-face-chat');
    chatWrap.append(chatIco);
    faceChats.append(chatWrap);
    const faceChannels = mk('button', 'faceChannels'); faceChannels.dataset.face = 'channels';
    const channelWrap = mk('span', 'faceChannelsWrap', 'side-face-ico-wrap');
    const channelIco = mk('svg', '', 'side-face-ico side-face-hash');
    channelWrap.append(channelIco);
    faceChannels.append(channelWrap);
    faceGroup.append(faceChats, faceChannels);
    faceGroup.querySelectorAll = (sel) => (sel === '[data-face]' ? [faceChats, faceChannels] : N.prototype.querySelectorAll.call(faceGroup, sel));
    const byId = new Map([['sideFace', faceGroup], ['faceChatsWrap', chatWrap], ['faceChannelsWrap', channelWrap]]);
    document.getElementById = (id) => byId.get(id) ?? null;

    setReducedMotion(false);
    const tabs = createSideTabs();
    t.ok('初期表示では data-on が chats で、アイコンは動かない（play が付かない）',
      faceGroup.dataset.on === 'chats' && faceChats.getAttribute('aria-pressed') === 'true'
      && !chatIco.classList.contains('play') && !channelIco.classList.contains('play'));

    events.length = 0;
    tabs.set('channels');
    t.ok('チャンネルへ切り替えた時に入力欄の変更を知らせる', events.includes('pleiad:composer-surfaces-changed'));
    t.ok('チャンネルへ切り替えると data-on が channels になり、チャンネル側だけに play が付く',
      faceGroup.dataset.on === 'channels' && faceChannels.getAttribute('aria-pressed') === 'true'
      && channelIco.classList.contains('play') && !chatIco.classList.contains('play'));

    tabs.set('chats');
    t.ok('チャットへ戻すと data-on が chats になり、チャット側だけに play が付く',
      faceGroup.dataset.on === 'chats' && chatIco.classList.contains('play') && !channelIco.classList.contains('play'));

    setReducedMotion(true);
    tabs.set('channels');
    t.ok('reducedMotion では切り替えても play が付かない',
      faceGroup.dataset.on === 'channels' && !channelIco.classList.contains('play') && !chatIco.classList.contains('play'));

    tabs.setDot('chats', 'mark');
    t.ok('あなた待ちはアイコン右上の点（has-wait）と読み上げ名・title を付ける',
      chatWrap.classList.contains('has-wait')
      && faceChats.getAttribute('aria-label') === 'チャット · あなたを待っている会話があります' && faceChats.attrs.title?.length > 0);
    tabs.set('chats');
    t.ok('今いる側へ切り替えても、あなた待ちが残っている間は点が消えない',
      chatWrap.classList.contains('has-wait') && faceChats.getAttribute('aria-label') === 'チャット · あなたを待っている会話があります');
    tabs.setDot('chats', 'working');
    t.ok('作業中（working）は点を出さず、ラベルも外す',
      !chatWrap.classList.contains('has-wait') && !faceChats.hasAttribute('aria-label') && !faceChats.hasAttribute('title'));
    tabs.setDot('channels', 'mark');
    t.ok('チャンネルの札の読み上げ名は「チャンネル」（bot ではない）',
      faceChannels.getAttribute('aria-label') === 'チャンネル · あなたを待っているものがあります', faceChannels.getAttribute('aria-label'));
    tabs.setDot('channels', 'unread');
    t.ok('チャンネルの未読の読み上げ名も「チャンネル」から始まる',
      /^チャンネル · /.test(faceChannels.getAttribute('aria-label') ?? ''), faceChannels.getAttribute('aria-label'));
    tabs.setDot('channels', null);
    t.ok('印が消えたら点と aria-label と title を外す',
      !channelWrap.classList.contains('has-wait') && !faceChannels.hasAttribute('aria-label') && !faceChannels.hasAttribute('title'));
  } finally {
    setReducedMotion(null);
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
    if (prevStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevStorage;
  }
}
