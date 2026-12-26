// 状態の操作（statuses.*）が読み書くワークスペースの決め方（core/remote/browser-workspace.mjs の resolveStatusWorkspace）と、
// その配線・送り側（web）が workspaceId を添えること。
// 端末の接続は server-status-workspaces.mjs、組織のブラウザー接続は shared-host.mjs で確かめる。
import { CLAIMED_WORKSPACE_OPS, WORKSPACE_MISMATCH, claimedWorkspace, resolveStatusWorkspace } from '../../core/remote/browser-workspace.mjs';
import { statusOps } from '../../core/ops/statuses.mjs';
import { rowOps } from '../../core/ops/rows.mjs';
import { itemOps } from '../../core/ops/items.mjs';
import { currentWorkspaceReady, onCurrentWorkspace, watchCurrentWorkspace, workspaceClaim } from '../../web/current-workspace.mjs';
import { createSidebarActions } from '../../web/ui/data/sidebar-actions.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';
import { ownHostIdOrNull, setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'status-workspace-claim';
export const title = '状態のワークスペースの決め方: scope があれば scope で決め違えば断る・scope の無い接続は送り側の workspaceId に従う・渡さない古い端末は個人';

const PERSONAL_SCOPE = { workspaceKind: 'personal', tenantId: 'tenant-personal', uid: 'user-1' };
const ORG_SCOPE = { workspaceKind: 'organization', tenantId: 'tenant-a', uid: 'user-1' };
const refused = { ok: false, code: WORKSPACE_MISMATCH };
// 自分のホストの実 ID（hello で分かる。別名 'local' は無い）
const OWN = 'ownhostownhostownhoqgp5zic';
const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);

export default async function (t) {
  const previousOwn = ownHostIdOrNull();
  setOwnHostSource(() => OWN);
  try {
    await body(t);
  } finally {
    setOwnHostSource(() => previousOwn ?? '');
  }
}

async function body(t) {
  // ---- 1) 決め方
  t.ok('引数に workspaceId が無ければ undefined・null は個人として区別する',
    claimedWorkspace(undefined) === undefined && claimedWorkspace({}) === undefined && claimedWorkspace({ workspaceId: null }) === null && claimedWorkspace({ workspaceId: 'tenant-a' }) === 'tenant-a');

  // scope のある接続（ブラウザー版）: scope で決める。引数の workspaceId が違えば断る
  t.ok('scope（個人）: 渡さない・null は個人',
    same(resolveStatusWorkspace({ scope: PERSONAL_SCOPE, claimed: undefined }), { ok: true, workspaceId: null })
    && same(resolveStatusWorkspace({ scope: PERSONAL_SCOPE, claimed: null }), { ok: true, workspaceId: null }));
  t.ok('scope（個人）で別のワークスペースを渡すと断る',
    same(resolveStatusWorkspace({ scope: PERSONAL_SCOPE, claimed: 'tenant-a' }), refused) && same(resolveStatusWorkspace({ scope: PERSONAL_SCOPE, claimed: 5 }), refused));
  t.ok('scope（組織）: 渡さない・同じ組織はその組織',
    same(resolveStatusWorkspace({ scope: ORG_SCOPE, claimed: undefined }), { ok: true, workspaceId: 'tenant-a' })
    && same(resolveStatusWorkspace({ scope: ORG_SCOPE, claimed: 'tenant-a' }), { ok: true, workspaceId: 'tenant-a' }));
  t.ok('scope（組織）で個人・別の組織・型の違う値を渡すと断る',
    same(resolveStatusWorkspace({ scope: ORG_SCOPE, claimed: null }), refused)
    && same(resolveStatusWorkspace({ scope: ORG_SCOPE, claimed: 'tenant-b' }), refused)
    && same(resolveStatusWorkspace({ scope: ORG_SCOPE, claimed: '' }), refused)
    && same(resolveStatusWorkspace({ scope: ORG_SCOPE, claimed: {} }), refused));
  t.ok('scope があれば、画面（local）かどうかで決め方は変わらない（受け側の選択へは落ちない）',
    same(resolveStatusWorkspace({ scope: ORG_SCOPE, claimed: undefined, local: true }), { ok: true, workspaceId: 'tenant-a' })
    && same(resolveStatusWorkspace({ scope: ORG_SCOPE, claimed: null, local: true }), refused));

  // scope の無い接続: 送り側が渡した workspaceId に従う（個人を渡せば、受け側が組織を選んでいても個人）
  for (const local of [false, true]) {
    const where = local ? '画面' : '端末';
    t.ok(`scope 無し（${where}）: 個人を渡せば個人、組織を渡せばその組織`,
      same(resolveStatusWorkspace({ claimed: null, local }), { ok: true, workspaceId: null })
      && same(resolveStatusWorkspace({ claimed: 'tenant-a', local }), { ok: true, workspaceId: 'tenant-a' }));
    t.ok(`scope 無し（${where}）: 型の違う・空の workspaceId は断る（受け側の選択へ落とさない）`,
      same(resolveStatusWorkspace({ claimed: 5, local }), refused) && same(resolveStatusWorkspace({ claimed: '', local }), refused)
      && same(resolveStatusWorkspace({ claimed: false, local }), refused) && same(resolveStatusWorkspace({ claimed: [], local }), refused));
  }
  t.ok('scope 無しで渡さない: 画面は受け側が選んでいるワークスペース（undefined）',
    same(resolveStatusWorkspace({ claimed: undefined, local: true }), { ok: true }) );
  t.ok('scope 無しで渡さない: 端末（古い版を含む）は個人。受け側の選択には従わない',
    same(resolveStatusWorkspace({ claimed: undefined, local: false }), { ok: true, workspaceId: null })
    && same(resolveStatusWorkspace({ claimed: undefined }), { ok: true, workspaceId: null }));

  // ---- 2) 対象の操作と配線
  const ids = [...statusOps, ...rowOps, ...itemOps].map((op) => op.id);
  t.ok('statuses.*・rows.*・items.* の操作はすべて対象（足したのに入れ忘れて受け側の選択へ書くことを防ぐ）',
    ids.length >= 5 && ids.every((id) => CLAIMED_WORKSPACE_OPS.has(id)) && [...CLAIMED_WORKSPACE_OPS].every((id) => ids.includes(id)), JSON.stringify({ ids, set: [...CLAIMED_WORKSPACE_OPS] }));

  // ---- 3) 送り側（web）は、いま見ているワークスペースをはっきり添える
  const state = { status: 'ready', current: 'tenant-a', items: [{ id: 'tenant-a', kind: 'organization' }, { id: 'personal', kind: 'personal' }] };
  const listeners = new Set();
  const stop = watchCurrentWorkspace({ getState: () => state, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } });
  const switchTo = (id) => { state.current = id; for (const fn of [...listeners]) fn(); };
  try {
    const calls = [];
    const request = (command, args) => { calls.push({ command, args }); return Promise.resolve({}); };
    const actions = createSidebarActions(request, () => [{ id: OWN }, { id: 'peer', kind: 'pc', workspaces: [{ tenantId: 'tenant-a', shared: true }, { tenantId: 'tenant-b', shared: true }] }]);
    const lastOf = (command, hostId) => calls.filter((x) => x.command === command && (hostId === undefined ? !x.args.hostId : x.args.hostId === hostId)).at(-1)?.args;

    await actions.renameStatus('旧', '新');
    t.ok('組織を見ているとき: 手元・fanout・読みの要求が組織の workspaceId を添える',
      lastOf('renameStatus')?.workspaceId === 'tenant-a' && lastOf('renameStatus', 'peer')?.workspaceId === 'tenant-a', JSON.stringify(calls));
    await actions.listStatuses();
    t.ok('読み（listStatuses）も添える', lastOf('listStatuses')?.workspaceId === 'tenant-a');

    calls.length = 0;
    switchTo('personal');
    const personalActions = createSidebarActions(request, () => [{ id: OWN }, { id: 'peer' }]);
    await personalActions.setIcon('進行中', '◎');
    await personalActions.createStatus('器');
    await personalActions.renameStatus('旧', '新');
    t.ok('個人を見ているとき: workspaceId は null を添える（受け側が組織を選んでいても個人に書かれる）',
      ['setStatusIcon', 'createStatus', 'renameStatus'].every((command) => Object.hasOwn(lastOf(command) ?? {}, 'workspaceId') && lastOf(command).workspaceId === null
        && Object.hasOwn(lastOf(command, 'peer') ?? {}, 'workspaceId') && lastOf(command, 'peer').workspaceId === null), JSON.stringify(calls));
    t.ok('workspaceClaim は読めた後だけ値を返す（個人は null）', same(workspaceClaim(), { workspaceId: null }));

    // 修復・読みの外側の欄（invokeOn の 4 つ目）が、envelope の workspaceId になる。op の入力（args）には混ぜない（op の入力は strict）
    const sent = [];
    const channelActions = createChannelActions((command, args) => { sent.push({ command, args }); return Promise.resolve({}); });
    await channelActions.invokeOn('peer', 'statuses.rename', { from: 'a', to: 'b', repair: true }, { workspaceId: null });
    await channelActions.invokeOn(OWN, 'statuses.list', {}, { workspaceId: 'tenant-a' });
    await channelActions.invokeOn('peer', 'channels.list', {});
    t.ok('invokeOn は外側の欄を envelope に載せ、op の入力には混ぜない',
      same(sent[0], { command: 'invoke', args: { workspaceId: null, op: 'statuses.rename', args: { from: 'a', to: 'b', repair: true }, hostId: 'peer' } })
      && same(sent[1], { command: 'invoke', args: { workspaceId: 'tenant-a', op: 'statuses.list', args: {}, hostId: OWN } })
      && same(sent[2], { command: 'invoke', args: { op: 'channels.list', args: {}, hostId: 'peer' } }), JSON.stringify(sent));
  } finally {
    // このモジュールは画面全体で 1 つの状態を持つ。ほかの suite を個人のワークスペースに戻しておく
    switchTo('personal');
    stop();
  }

  // ---- 4) 切り替えの登録前は待つ（既定）。明示の印を立てた画面だけ送ってよい
  {
    const fresh = await import('../../web/current-workspace.mjs?before-registration');
    t.ok('登録前は送らない側（workspaceClaim は空）', fresh.currentWorkspaceReady() === false && !Object.hasOwn(fresh.workspaceClaim(), 'workspaceId'));
    fresh.declareNoWorkspaceSwitcher?.();
    t.ok('切り替えを持たないと明示した画面だけ ready', fresh.currentWorkspaceReady() === true);
    const stopFresh = fresh.watchCurrentWorkspace({ getState: () => ({ status: 'loading', items: [] }), subscribe: () => () => {} });
    t.ok('切り替えを登録したら明示の印は消え、loading の間は待つ', fresh.currentWorkspaceReady() === false);
    stopFresh();
  }

  // ---- 4b) ワークスペースの一覧を読み終える前（loading）と、答えられない（unavailable）ときは「個人」と決めつけない
  const loadingState = { status: 'loading', items: [] };
  const loadingListeners = new Set();
  const heard = [];
  const offHeard = onCurrentWorkspace((id) => heard.push(id));
  const stopLoading = watchCurrentWorkspace({
    getState: () => loadingState,
    subscribe: (fn) => { loadingListeners.add(fn); return () => loadingListeners.delete(fn); },
  });
  const fire = () => { for (const fn of [...loadingListeners]) fn(); };
  try {
    const calls = [];
    // 手元の直接コマンドが返す「実際に書いたワークスペース」。サーバーは viaOp の返り値に workspaceId を付ける
    let applied = { workspaceId: null };
    // 次の呼び出しだけ別の答え（拒否・workspaceId の無い成功）にしたいときに使う
    const queuedResults = [];
    const request = (command, args) => {
      calls.push({ command, args });
      const next = queuedResults.shift();
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next === undefined ? applied : next);
    };
    const tick = () => new Promise((done) => setTimeout(done, 0));
    const actions = createSidebarActions(request, () => [{ id: OWN }, { id: 'peer', kind: 'pc', workspaces: [{ tenantId: 'tenant-a', shared: true }, { tenantId: 'tenant-b', shared: true }] }]);
    const lastOf = (command, hostId) => calls.filter((x) => x.command === command && (hostId === undefined ? !x.args.hostId : x.args.hostId === hostId)).at(-1)?.args;

    t.ok('loading の間は workspaceClaim が個人（workspaceId: null）を返さない', !Object.hasOwn(workspaceClaim(), 'workspaceId') && currentWorkspaceReady() === false);
    await actions.createStatus('器');
    await actions.setIcon('進行中', '◎');
    await actions.renameStatus('旧', '新');
    t.ok('loading の間も手元への操作は通り、workspaceId を添えず、ほかのホストへは送らない',
      ['createStatus', 'setStatusIcon', 'renameStatus'].every((command) => lastOf(command) && !Object.hasOwn(lastOf(command), 'workspaceId'))
      && !calls.some((x) => x.args.hostId), JSON.stringify(calls));

    // 同じ loading のままの知らせでは listeners を呼ばない
    heard.length = 0;
    fire();
    t.ok('状態が変わらなければ listeners を呼ばない', heard.length === 0, JSON.stringify(heard));

    // 一覧を読み終えた。kind の無い移行状態では手元は個人へ書いた（applied は null）が、この tenant は組織と分かる
    loadingState.status = 'ready';
    loadingState.current = 'tenant-a';
    loadingState.items = [{ id: 'tenant-a', kind: 'organization' }, { id: 'personal', kind: 'personal' }];
    heard.length = 0;
    fire();
    await tick();
    t.ok('loading から ready になったら listeners へ知らせる',
      heard.length === 1 && heard[0] === 'tenant-a', JSON.stringify(heard));
    t.ok('ready になったら workspaceClaim はその組織を返す', same(workspaceClaim(), { workspaceId: 'tenant-a' }));

    t.ok('kind の無い移行状態: loading 中に頼まれた fanout は、ready 時点の組織ではなく手元に書いた個人（null）へ同じ順で送る（作成→アイコン→改名）',
      calls.filter((x) => x.args.hostId).map((x) => x.command).join(',') === 'createStatus,setStatusIcon,renameStatus'
      && calls.filter((x) => x.args.hostId).every((x) => x.args.workspaceId === null && x.args.hostId === 'peer'), JSON.stringify(calls));

    calls.length = 0;
    applied = { workspaceId: 'tenant-a' };
    await actions.renameStatus('旧', '新');
    await tick();
    t.ok('ready になった後の fanout も、手元の答えのワークスペースを添える',
      lastOf('renameStatus', 'peer')?.workspaceId === 'tenant-a' && lastOf('renameStatus')?.workspaceId === 'tenant-a', JSON.stringify(calls));

    // 別の窓で切り替え: ready 前に手元へ書いた後で、一覧が別のワークスペースで ready になっても、送り先は手元に書いた方
    loadingState.status = 'loading';
    fire();
    applied = { workspaceId: 'tenant-a' };
    calls.length = 0;
    await actions.createStatus('器2');
    loadingState.status = 'ready';
    loadingState.current = 'tenant-b';
    loadingState.items = [{ id: 'tenant-a', kind: 'organization' }, { id: 'tenant-b', kind: 'organization' }, { id: 'personal', kind: 'personal' }];
    fire();
    await tick();
    t.ok('ready の前に書いた後で別の窓がワークスペースを切り替えても、fanout は手元に書いた A へ送る',
      lastOf('createStatus', 'peer')?.workspaceId === 'tenant-a', JSON.stringify(calls));

    // 先の操作の応答が遅く、後の操作だけ先に保存先が分かった場合。
    loadingState.status = 'loading';
    fire();
    calls.length = 0;
    const first = Promise.withResolvers();
    queuedResults.push(first.promise, { workspaceId: 'tenant-b' });
    const writing = actions.createStatus('先');
    await actions.createStatus('後');
    loadingState.status = 'ready';
    fire();
    await tick();
    t.ok('準備が整っても先の保存先が未確定なら後の変更を追い越させない',
      !calls.some(call => call.args.hostId));
    first.resolve({ workspaceId: 'tenant-a' });
    await writing;
    await tick();
    const sent = calls.filter(call => call.args.hostId === 'peer');
    t.ok('応答が逆順でも変更ごとの保存先を保ち、操作順に送信する',
      same(sent.map(({ args }) => [args.status, args.workspaceId]), [['先', 'tenant-a'], ['後', 'tenant-b']]));

    // 待たせている間に 2 件書く。1 件目は手元の書き込みが拒否され、2 件目は成功して workspaceId を返す
    loadingState.status = 'loading';
    fire();
    calls.length = 0;
    queuedResults.push(new Error('手元の書き込みが拒否された'), { workspaceId: 'tenant-a' });
    actions.createStatus('拒否される器').catch(() => {});
    await actions.setIcon('進行中', '◎');
    loadingState.status = 'ready';
    loadingState.current = 'tenant-b';
    fire();
    for (let i = 0; i < 5; i++) await tick();
    t.ok('待たせた fanout: 手元で拒否された 1 件目はどのホストにも送らず、成功した 2 件目は返り値の workspaceId で送る',
      calls.filter((x) => x.args.hostId).map((x) => x.command).join(',') === 'setStatusIcon'
      && calls.filter((x) => x.args.hostId).every((x) => x.args.workspaceId === 'tenant-a' && x.args.hostId === 'peer'), JSON.stringify(calls));

    // 成功しても workspaceId の欄が無い返り値は、書いた場所が分からないので送らない（null は個人として有効な値なので送る）
    loadingState.status = 'loading';
    fire();
    calls.length = 0;
    queuedResults.push({ status: '器3' });
    await actions.createStatus('器3');
    loadingState.status = 'ready';
    fire();
    for (let i = 0; i < 5; i++) await tick();
    t.ok('待たせた fanout: 成功しても workspaceId の欄が無い返り値は送らない',
      !calls.some((x) => x.args.hostId), JSON.stringify(calls));

    // Plus に届かないローカルの答え（fallback: 'unreachable'）は ready と見なさない。サインイン無し・契約無し（offline）のローカルは個人でよい
    loadingState.local = true;
    loadingState.fallback = 'unreachable';
    fire();
    t.ok('Plus に届かずローカルへ落ちた答え（unreachable）は ready にせず、claim も空',
      currentWorkspaceReady() === false && !Object.hasOwn(workspaceClaim(), 'workspaceId'));
    calls.length = 0;
    await actions.createStatus('器');
    t.ok('unreachable の間は fanout を送らない', !calls.some((x) => x.args.hostId), JSON.stringify(calls));

    loadingState.current = 'personal';
    loadingState.items = [{ id: 'personal', kind: 'personal' }];
    loadingState.fallback = 'offline';
    fire();
    t.ok('サインイン無し・契約無しのローカル（offline）は個人 ready',
      currentWorkspaceReady() === true && same(workspaceClaim(), { workspaceId: null }));

    // 答えられなかった（unavailable）ときも、個人か組織か分からないので送らない側にする
    loadingState.status = 'unavailable';
    fire();
    t.ok('unavailable の間も workspaceClaim は個人を返さない', !Object.hasOwn(workspaceClaim(), 'workspaceId') && currentWorkspaceReady() === false);
    calls.length = 0;
    await actions.createStatus('器');
    t.ok('unavailable の間は fanout を送らない', !calls.some((x) => x.args.hostId), JSON.stringify(calls));
  } finally {
    loadingState.status = 'ready';
    loadingState.current = 'personal';
    loadingState.items = [{ id: 'personal', kind: 'personal' }];
    fire();
    stopLoading();
    offHeard();
  }
}
