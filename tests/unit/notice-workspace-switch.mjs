// 通知・一覧から別のワークスペースのチャンネル・スレッドを開くとき、先に画面の選択をその所へ切り替えること。
// サーバーは人の書き込みでも、選んでいる所の外の bot・チャンネルなら断る（core/ops/workspace-scope.mjs の refuseOutsideHumanWrite）。
// 開いたまま返信・リアクション・既読にしても断られないよう、web/current-workspace.mjs の enterWorkspace が切り替え、
// web/notifications.mjs の createNotificationNavigation が切り替えられたときだけ開く。本物の画面での流れは tests/browser/workspace-switch-isolation.mjs の 6。
import { createNotificationNavigation, mountNotificationNavigation } from '../../web/notifications.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { watchCurrentWorkspace, workspaceClaim } from '../../web/current-workspace.mjs';

export const name = 'notice-workspace-switch';
export const title = '通知から別のワークスペースを開く: 先にその所へ切り替え、切り替えられなければ開かない';

/** web/ui/workspace-pages/workspaces.ts の切り替えの形だけを持つ偽物。select は答えを待ってから current を替える */
function fakeSwitcher({ current = 'personal-id', status = 'ready', fail = false } = {}) {
  const state = {
    status, current, failed: false,
    items: [{ id: 'personal-id', kind: 'personal' }, { id: 'tenant-a', kind: 'organization' }, { id: 'tenant-b', kind: 'organization' }],
  };
  let view = { ...state };
  const listeners = new Set();
  const selected = [];
  const set = (next) => { Object.assign(state, next); view = { ...state }; for (const fn of [...listeners]) fn(); };
  return {
    selected, set,
    getState: () => view,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    ready: async () => { if (state.status === 'loading') set({ status: 'ready' }); },
    async select(id, during = () => {}) {
      selected.push(id);
      await Promise.resolve();
      during();
      if (fail) set({ failed: true });
      else set({ current: id, failed: false });
    },
  };
}

export default async function (t) {
  // ---- 1) enterWorkspace（モジュールは画面全体で 1 つの状態を持つので、別の実体で確かめる）
  const cw = await import('../../web/current-workspace.mjs?notice-workspace-switch');
  t.ok('切り替えを登録していない画面は、分からないので今までどおり開く', await cw.enterWorkspace('tenant-a') === true);

  {
    const sw = fakeSwitcher({ current: 'tenant-a' });
    const stop = cw.watchCurrentWorkspace(sw);
    t.ok('開く先が今の所（大文字小文字の違いも同じ）なら切り替えない',
      await cw.enterWorkspace('tenant-a') === true && await cw.enterWorkspace('TENANT-A') === true && sw.selected.length === 0);
    let enteringDuring = null;
    const origSelect = sw.select;
    sw.select = (id) => origSelect(id, () => { enteringDuring = cw.enteringWorkspace(id); });
    const toB = await cw.enterWorkspace('tenant-b');
    t.ok('別の組織なら、その行を選んでから開いてよいと答える',
      toB === true && sw.selected.join() === 'tenant-b' && cw.currentWorkspaceId() === 'tenant-b');
    t.ok('切り替えの間だけ「開いた先のための切り替え」の印が立つ（チャンネルの面が一番上を開かない）',
      enteringDuring === true && cw.enteringWorkspace('tenant-b') === false);
    const toPersonal = await cw.enterWorkspace(null);
    t.ok('個人のチャンネル（workspaceId なし）は個人の行を選ぶ',
      toPersonal === true && sw.selected.join() === 'tenant-b,personal-id' && cw.currentWorkspaceId() === null);
    t.ok('選べる一覧に無い所（もう入っていない組織）は開かない', await cw.enterWorkspace('tenant-gone') === false && sw.selected.length === 2);
    t.ok('ほかの切り替えの印とは取り違えない', cw.enteringWorkspace('tenant-b') === false && cw.enteringWorkspace(undefined) === false);
    stop();
    t.ok('登録を外した後は、切り替えずに今までどおり開く', await cw.enterWorkspace('tenant-b') === true && sw.selected.length === 2);
  }

  {
    const sw = fakeSwitcher({ current: 'personal-id', fail: true });
    const stop = cw.watchCurrentWorkspace(sw);
    t.ok('切り替えに失敗したら開かない（開いても書けない）', await cw.enterWorkspace('tenant-a') === false && sw.selected.join() === 'tenant-a');
    stop();
  }

  {
    const sw = fakeSwitcher({ current: 'personal-id', status: 'loading' });
    const stop = cw.watchCurrentWorkspace(sw);
    t.ok('一覧を読み終える前は、読み終えるのを待ってから決める', await cw.enterWorkspace('tenant-a') === true && sw.selected.join() === 'tenant-a');
    stop();
  }

  {
    const sw = fakeSwitcher({ current: 'personal-id', status: 'unavailable' });
    const stop = cw.watchCurrentWorkspace(sw);
    t.ok('選択が分からない（unavailable）ときは切り替えずに今までどおり開く', await cw.enterWorkspace('tenant-a') === true && sw.selected.length === 0);
    stop();
  }

  // ---- 2) createNotificationNavigation: 切り替えられたときだけチャンネルを開く
  {
    const channels = [], sessions = [], failed = [], asked = [];
    let allow = false;
    const nav = createNotificationNavigation({
      openSession: async (id) => { sessions.push(id); return true; },
      jumpToMessage: async () => {}, openSettings: async () => {}, closeDrawer() {},
      openChannel: async (target) => { channels.push(target.channelId); return true; },
      openFailed: () => failed.push('failed'),
      enterWorkspaceOf: async (target) => { asked.push(target.channelId); return allow; },
    });
    const refused = await nav.open({ channelId: 'c-other', threadId: 'p1' });
    t.ok('切り替えられなければチャンネルを開かず、開けなかったことを伝える',
      refused === false && channels.length === 0 && failed.length === 1 && asked.join() === 'c-other');
    allow = true;
    const opened = await nav.open({ channelId: 'c-other', threadId: 'p1' });
    t.ok('切り替えられたらチャンネルを開く', opened === true && channels.join() === 'c-other' && failed.length === 1);
    await nav.open({ channelId: 'home', threadId: 'p2', sessionId: 's_home' });
    await nav.open('s_plain');
    t.ok('一時チャット（home）と会話は、切り替えを確かめない', asked.join() === 'c-other,c-other' && sessions.join() === 's_home,s_plain');
    nav.dispose();
  }

  {
    let release;
    const channels = [], failed = [];
    const nav = createNotificationNavigation({
      openSession: async () => true, jumpToMessage: async () => {}, openSettings: async () => {}, closeDrawer() {},
      openChannel: async (target) => { channels.push(target.channelId); return true; },
      openFailed: () => failed.push('failed'),
      enterWorkspaceOf: (target) => (target.channelId === 'c-slow' ? new Promise((resolve) => { release = resolve; }) : Promise.resolve(true)),
    });
    const slow = nav.open({ channelId: 'c-slow', threadId: 'p1' });
    await Promise.resolve();
    const later = nav.open({ channelId: 'c-next', threadId: 'p2' });
    release(true);
    await Promise.all([slow, later]);
    t.ok('切り替えを待つ間にほかを開いたら、前の行き先は開かない', channels.join() === 'c-next' && failed.length === 0);
    nav.dispose();
  }

  const { workspaceId: previous } = workspaceClaim();
  const sw = fakeSwitcher();
  const stop = watchCurrentWorkspace(sw);
  const before = globalThis.document;
  try {
    globalThis.document = new EventTarget();
    const calls = [];
    const own = 'hostownzzzzzzzzzzzzl56od73';
    const other = 'hostbzzzzzzzzzzzzzzq4kuqxt';
    const routes = [], failed = [];
    let state = 'ready';
    const { notificationNavigation } = mountNotificationNavigation({
      $: () => ({ open: false }),
      openFailed: () => failed.push(true),
      hostState: () => state,
      settingsConnection: { openSettings: (page, path, options) => routes.push([page, path, options?.hostId]) },
      narrowView: { matches: false },
      requestHost: async (command, { hostId, op, args }) => {
        calls.push([hostId, command, op, args.channelId]);
        return { workspaceId: 'tenant-b' };
      },
      nativeNavigation: { open: target => calls.push([target.hostId, sw.getState().current, target.threadId]) },
    });
    for (const hostId of [undefined, 'hostbzzzzzzzzzzzzzzq4kuqxt']) {
      sw.set({ current: 'personal-id' });
      calls.length = 0;
      await notificationNavigation.open({ channelId: 'dev', threadId: 'thread', hostId });
      const expected = [[hostId, 'invoke', 'channels.get', 'dev'], [hostId, 'tenant-b', 'thread']];
      t.ok('通知元で所属先を取得し、その組織で同じホストのスレッドを開く',
        JSON.stringify(calls) === JSON.stringify(expected), JSON.stringify(calls));
    }
    setOwnHostSource(() => own);
    await notificationNavigation.open({ settings: 'conn:claude:a:b', hostId: other });
    await notificationNavigation.open('settings:remote', { hostId: other });
    await notificationNavigation.open('settings:sync');
    t.ok('ベルと通知は対象の PC の接続先・許可した端末へ、同期は手元へ', JSON.stringify(routes) === JSON.stringify([
      ['connections', ['agents', 'claude', 'account', 'a:b'], other], ['remote', ['allow'], other], ['data', [], own],
    ]), JSON.stringify(routes));
    await notificationNavigation.open({ settings: 'sync', hostId: other });
    for (state of ['offline', 'no-access', 'approval-required']) {
      await notificationNavigation.open('settings:conn:claude:a', { hostId: other });
      await notificationNavigation.open({ settings: 'remote', hostId: other });
    }
    t.ok('対象外・未接続・許可なしでは手元の設定を開かず失敗を知らせる', routes.length === 3 && failed.length === 7);
    notificationNavigation.dispose();
  } finally {
    setOwnHostSource(null);
    // 監視を外しても選択は残るので、未読み込み・個人・組織の別も含めて先に戻す。
    sw.set({ status: previous === undefined ? 'loading' : 'ready', current: previous ?? 'personal-id' });
    stop();
    if (before === undefined) delete globalThis.document;
    else globalThis.document = before;
  }
}
