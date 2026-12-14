// 本物のサーバー 2 台（手元と別ホスト）と web/channels/sidebar.mjs をつなぎ、状態の自動修復を確かめる（U-4-3 修正 1 の本直し）。
// 1) 改名して読み直すと statuses.rename を送らない
// 2) 改名の後に旧名を付け直しても変わらない
// 3) 削除の後に同じ名前を付け直しても外れない
// 4) オフラインだったホストはつながった 1 回で直り、修復先のサーバーには改名の記録を残さない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { N, installDomStub } from '../lib/dom-stub.mjs';
import { createSidebar } from '../../web/channels/sidebar.mjs';
// 自分のホストの実 ID（hello で分かる。別名 OWN は無い）
const OWN = 'ownhostownhostownhoqgp5zic';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';

export const name = 'server-status-repair';
export const title = '本物のサーバーで状態の自動修復: 改名後に送らない・旧名や削除後の付け直しを変えない・オフライン復帰の 1 回で直す';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-status-repair-')));
  const dirA = path.join(scratch, 'host-a');
  const dirB = path.join(scratch, 'host-b');
  const srvA = await startServer({ dataDir: dirA, env: { PLEIAD_BACKENDS: 'fake' }, timeoutMs: 30_000 });
  const srvB = await startServer({ dataDir: dirB, env: { PLEIAD_BACKENDS: 'fake' }, timeoutMs: 30_000 });
  const cA = await open({ port: srvA.port, token: srvA.token, autoAllow: true });
  const cB = await open({ port: srvB.port, token: srvB.token, autoAllow: true });

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevLoc = globalThis.location;
  const prevLs = globalThis.localStorage;
  const prevNav = globalThis.navigator;
  installDomStub();
  const panel = new N('div');
  const secCh = new N('div');
  const secRt = new N('div');
  panel.querySelector = (sel) => (sel.includes('channels') ? secCh : sel.includes('routines') ? secRt : null);
  const origGetById = document.getElementById;
  document.getElementById = (id) => (id === 'channelsSide' ? panel : origGetById?.(id) ?? null);
  const ls = new Map();
  globalThis.localStorage = { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, v) };
  if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { language: 'ja' }, configurable: true });

  let sidebar = null;
  let offWorkspace = null;
  try {
    const invokeOnHost = (hostId, op, args = {}) => (hostId === 'studiozzzzzzzzzzzzzzzzzzzz' ? cB : cA).cmd('invoke', { op, args });
    const renameCalls = [];
    const statusCalls = [];
    let slowLocalChannels = false;
    let studioState = 'ready';
    let triggerRender = null;
    const host = {
      invokeBase: (op, args = {}) => invokeOnHost(OWN, op, args),
      invoke: (op, args = {}) => invokeOnHost(OWN, op, args),
      invokeOn: async (hostId, op, args = {}) => {
        if (op.startsWith('statuses.')) statusCalls.push({ hostId: hostId ?? OWN, op });
        if (op === 'statuses.rename') renameCalls.push({ hostId: hostId ?? OWN, args });
        if (slowLocalChannels && op === 'channels.list' && hostId === OWN) await sleep(200);
        return invokeOnHost(hostId, op, args);
      },
      localHost: () => ({ id: OWN, name: 'この PC' }),
      ownHostId: () => OWN,
      plusHosts: () => [{ id: 'studiozzzzzzzzzzzzzzzzzzzz', name: 'Studio', online: studioState === 'ready' }],
      remoteHosts: () => ({}),
      hostStateOf: (id) => (id === OWN ? 'ready' : studioState),
      side: {
        setDirectory() {},
        setFace() {},
        refreshChannelExtras() {},
        connectChannels() { return () => {}; },
        onRender(fn) { triggerRender = fn; return () => {}; },
      },
      navigate() {},
      openRoutine() {},
      showMenu() {},
    };

    const reloadSidebar = async () => {
      sidebar.onEvent({ type: 'channelsChanged' });
      await sleep(350);
    };

    // ---- 1) 改名して読み直すと statuses.rename を送らない
    const sA1 = await cA.runTurn({ prompt: 'echo:a1' });
    await cA.cmd('setStatus', { sessionId: sA1.sessionId, status: '作業中' });
    await sleep(20);
    await cA.cmd('invoke', { op: 'statuses.rename', args: { from: '作業中', to: '進行中' } });

    const listAfterRename = await cA.cmd('invoke', { op: 'statuses.list', args: {} });
    const oldRow = listAfterRename.find((r) => r.status === '作業中');
    const newRow = listAfterRename.find((r) => r.status === '進行中');
    t.ok('改名後の statuses.list は旧名の currentCount が 0・kept が false、新名は currentCount が 1',
      oldRow && oldRow.count >= 1 && oldRow.currentCount === 0 && oldRow.kept === false && oldRow.activeAt === null
      && newRow && newRow.currentCount === 1 && typeof newRow.activeAt === 'string',
      JSON.stringify({ oldRow, newRow }));

    // ---- 0) 切り替えの登録前は、ほかのホストへ状態の読み・修復を送らない（既定は待つ）
    // 前の suite が同じプロセスで残した状態を、起動直後と同じ「登録なし・未 ready」に戻す（登録はしない）
    watchCurrentWorkspace({ getState: () => ({ status: 'loading', items: [] }), subscribe: () => () => {} })();
    statusCalls.length = 0;
    sidebar = createSidebar(host, () => ({ tab: 'chats', setDot() {} }));
    await sleep(300);
    await reloadSidebar();
    t.ok('切り替えを登録する前は、ほかのホストへ statuses.list・statuses.renames を送らない',
      !statusCalls.some((x) => x.hostId === 'studiozzzzzzzzzzzzzzzzzzzz'), JSON.stringify(statusCalls));
    t.ok('切り替えを登録する前は、修復の rename も送らない', renameCalls.length === 0, JSON.stringify(renameCalls));
    sidebar.dispose();

    // ---- 0b) 初回の読みの進行中に ready になっても、終わった後にもう 1 回読む（吸収されない）
    const workspaceState = { status: 'loading', items: [] };
    const workspaceListeners = new Set();
    const setWorkspace = (next) => { Object.assign(workspaceState, next); for (const fn of [...workspaceListeners]) fn(); };
    offWorkspace = watchCurrentWorkspace({
      getState: () => workspaceState,
      subscribe: (fn) => { workspaceListeners.add(fn); return () => workspaceListeners.delete(fn); },
    });
    slowLocalChannels = true;
    statusCalls.length = 0;
    sidebar = createSidebar(host, () => ({ tab: 'chats', setDot() {} }));
    await sleep(50);
    t.ok('読みの進行中（loading）は、ほかのホストへ状態の読みを送らない', !statusCalls.some((x) => x.hostId === 'studiozzzzzzzzzzzzzzzzzzzz'), JSON.stringify(statusCalls));
    setWorkspace({ status: 'ready', current: 'personal', items: [{ id: 'personal', kind: 'personal' }] });
    await sleep(700);
    slowLocalChannels = false;
    t.ok('初回の読みの間に ready になると、終わってからもう 1 回読み、ほかのホストへ statuses.list と statuses.renames が届く',
      statusCalls.some((x) => x.hostId === 'studiozzzzzzzzzzzzzzzzzzzz' && x.op === 'statuses.list')
      && statusCalls.some((x) => x.hostId === 'studiozzzzzzzzzzzzzzzzzzzz' && x.op === 'statuses.renames'), JSON.stringify(statusCalls));
    t.ok('改名して読み直しても statuses.rename を送らない', renameCalls.length === 0, JSON.stringify(renameCalls));

    // ---- 2) 旧名を付け直しても変わらない（手元でも、オフラインから復帰した別ホストでも）
    await sleep(30);
    await cA.cmd('setStatus', { sessionId: sA1.sessionId, status: '作業中' });
    await reloadSidebar();
    const sA1After = (await cA.cmd('listSessions')).find((s) => s.id === sA1.sessionId);
    t.ok('改名の後に手元で旧名を付け直して読み直しても変わらない',
      renameCalls.length === 0 && sA1After?.status === '作業中', JSON.stringify({ renameCalls, status: sA1After?.status }));

    // 別ホストでも改名記録の後に旧名を付け直し、オフライン→復帰しても変わらない
    studioState = 'offline';
    await reloadSidebar();
    const sBRe = await cB.runTurn({ prompt: 'echo:b-reattach' });
    await cB.cmd('setStatus', { sessionId: sBRe.sessionId, status: '作業中' });
    studioState = 'ready';
    await reloadSidebar();
    const sBReAfter = (await cB.cmd('listSessions')).find((s) => s.id === sBRe.sessionId);
    t.ok('改名記録の後に別ホストで旧名を付け直して再接続しても変わらない',
      renameCalls.length === 0 && sBReAfter?.status === '作業中', JSON.stringify({ renameCalls, status: sBReAfter?.status }));

    // ---- 3) 削除の後に同じ名前を付け直しても外れない
    const sADel = await cA.runTurn({ prompt: 'echo:a-del' });
    await cA.cmd('setStatus', { sessionId: sADel.sessionId, status: '保留' });
    await sleep(20);
    await cA.cmd('invoke', { op: 'statuses.rename', args: { from: '保留', to: '' } });
    await sleep(30);
    await cA.cmd('setStatus', { sessionId: sADel.sessionId, status: '保留' });
    await reloadSidebar();
    const sADelAfter = (await cA.cmd('listSessions')).find((s) => s.id === sADel.sessionId);
    t.ok('削除の後に同じ名前を付け直しても外れない',
      renameCalls.length === 0 && sADelAfter?.status === '保留', JSON.stringify({ renameCalls, status: sADelAfter?.status }));

    // ---- 4) オフラインだったホストはつながった 1 回で直る（修復先は改名記録を増やさない・再読み込みでも再送しない）
    const sBOld = await cB.runTurn({ prompt: 'echo:b-old' });
    await cB.cmd('setStatus', { sessionId: sBOld.sessionId, status: '旧タスク' });
    studioState = 'offline';
    await reloadSidebar();
    await sleep(30);
    await cA.cmd('invoke', { op: 'statuses.rename', args: { from: '旧タスク', to: '新タスク' } });

    studioState = 'ready';
    await reloadSidebar();
    await sleep(300);
    const sBOldAfter = (await cB.cmd('listSessions')).find((s) => s.id === sBOld.sessionId);
    const renamesOnB = (await cB.cmd('invoke', { op: 'statuses.renames', args: {} })).renames;
    t.ok('オフラインだったホストがつながると 1 回だけ repair: true で rename を送り、旧名が直る',
      renameCalls.length === 1 && renameCalls[0].hostId === 'studiozzzzzzzzzzzzzzzzzzzz'
      && renameCalls[0].args.from === '旧タスク' && renameCalls[0].args.to === '新タスク' && renameCalls[0].args.repair === true
      && sBOldAfter?.status === '新タスク',
      JSON.stringify({ renameCalls, status: sBOldAfter?.status }));
    t.ok('修復から送った rename は改名の記録を残さない', renamesOnB.length === 0, JSON.stringify(renamesOnB));

    // 続けて読み直しても・もう一度オフライン→復帰しても、もう送らない
    await reloadSidebar();
    studioState = 'offline';
    await reloadSidebar();
    studioState = 'ready';
    await reloadSidebar();
    t.ok('直った後に読み直しても・再度つながり直しても rename を送り直さない',
      renameCalls.length === 1, JSON.stringify(renameCalls));

    // ---- 5) ずっと届いていたホストに旧名が残っていても修復を送らない
    const sBStay = await cB.runTurn({ prompt: 'echo:b-stay-online' });
    await cB.cmd('setStatus', { sessionId: sBStay.sessionId, status: '常時接続旧' });
    await reloadSidebar();
    await sleep(30);
    await cA.cmd('invoke', { op: 'statuses.rename', args: { from: '常時接続旧', to: '常時接続新' } });
    await reloadSidebar();
    const sBStayAfter = (await cB.cmd('listSessions')).find((s) => s.id === sBStay.sessionId);
    t.ok('ずっと届いていたホストに旧名が残っていても修復を送らない',
      renameCalls.length === 1 && sBStayAfter?.status === '常時接続旧',
      JSON.stringify({ renameCalls, status: sBStayAfter?.status }));
    await cB.cmd('setStatus', { sessionId: sBStay.sessionId, status: '' });

    // ---- 6) 一時チャットのスレッドの状態も statuses.rename（と修復）で移る（チャンネルのスレッドはワークスペースの別の組で、ここでは動かない）
    await cA.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    await cB.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
    const postA = await cA.cmd('invoke', { op: 'channels.post', args: { channelId: 'home', text: 'スレッドの根' } });
    const chA = { id: postA.channelId };
    await cA.cmd('invoke', { op: 'channels.setThreadStatus', args: { channelId: chA.id, threadId: postA.id, status: '旧スレッド' } });
    await sleep(20);
    await cA.cmd('invoke', { op: 'statuses.rename', args: { from: '旧スレッド', to: '新スレッド' } });
    const pageA = await cA.cmd('invoke', { op: 'channels.read', args: { channelId: chA.id, threadId: postA.id } });
    const stAfterThreadRename = await cA.cmd('invoke', { op: 'statuses.list', args: {} });
    const oldThRow = stAfterThreadRename.find((r) => r.status === '旧スレッド');
    const newThRow = stAfterThreadRename.find((r) => r.status === '新スレッド');
    t.ok('改名でスレッドの状態も新名に移り、statuses.list の旧名の currentCount が 0 になる',
      pageA?.threads?.[0]?.status === '新スレッド' && (oldThRow?.currentCount ?? 0) === 0 && newThRow?.currentCount === 1,
      JSON.stringify({ thread: pageA?.threads?.[0], oldThRow, newThRow }));

    // 削除でもスレッドの状態が外れる
    await cA.cmd('invoke', { op: 'statuses.rename', args: { from: '新スレッド', to: '' } });
    const pageAAfterDel = await cA.cmd('invoke', { op: 'channels.read', args: { channelId: chA.id, threadId: postA.id } });
    t.ok('削除でスレッドの状態も外れる',
      !pageAAfterDel?.threads?.[0]?.status, JSON.stringify(pageAAfterDel?.threads?.[0]));

    // 別ホストのスレッドに旧名が残っていたときも、復帰の 1 回で直り、2 回目は送り直さない
    const postB = await cB.cmd('invoke', { op: 'channels.post', args: { channelId: 'home', text: '別ホストのスレッド' } });
    const chB = { id: postB.channelId };
    await cB.cmd('invoke', { op: 'channels.setThreadStatus', args: { channelId: chB.id, threadId: postB.id, status: '旧スレッド修復' } });
    studioState = 'offline';
    await reloadSidebar();
    await sleep(30);
    await cA.cmd('invoke', { op: 'statuses.rename', args: { from: '旧スレッド修復', to: '新スレッド修復' } });
    studioState = 'ready';
    await reloadSidebar();
    await sleep(300);
    const pageBAfter = await cB.cmd('invoke', { op: 'channels.read', args: { channelId: chB.id, threadId: postB.id } });
    studioState = 'offline';
    await reloadSidebar();
    studioState = 'ready';
    await reloadSidebar();
    t.ok('別ホストのスレッドの旧名も復帰の 1 回で直り、再度つながり直しても送り直さない',
      pageBAfter?.threads?.[0]?.status === '新スレッド修復' && renameCalls.length === 2,
      JSON.stringify({ thread: pageBAfter?.threads?.[0], renameCalls }));
    void triggerRender;
  } finally {
    offWorkspace?.();
    sidebar?.dispose?.();
    cA.close();
    cB.close();
    await srvA.stop();
    await srvB.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
    globalThis.localStorage = prevLs;
    if (!prevNav) delete globalThis.navigator;
  }
}
