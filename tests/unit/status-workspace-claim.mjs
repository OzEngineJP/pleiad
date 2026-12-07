// 状態の操作（statuses.*）が読み書くワークスペースの決め方（core/remote/browser-workspace.mjs の resolveStatusWorkspace）と、
// その配線・送り側（web）が workspaceId を添えること。
// 本物のサーバーでの端末の振る舞いは tests/unit/server-status-workspaces.mjs。ブラウザー版の scope の付いた接続はテストから作れないので、ここは関数と配線で確かめる。
import fs from 'node:fs/promises';
import { STATUS_WORKSPACE_OPS, WORKSPACE_MISMATCH, claimedWorkspace, resolveStatusWorkspace } from '../../core/remote/browser-workspace.mjs';
import { statusOps } from '../../core/ops/statuses.mjs';
import { watchCurrentWorkspace, workspaceClaim } from '../../web/current-workspace.mjs';
import { createSidebarActions } from '../../web/ui/data/sidebar-actions.mjs';
import { createChannelActions } from '../../web/ui/data/channel-actions.mjs';

export const name = 'status-workspace-claim';
export const title = '状態のワークスペースの決め方: scope があれば scope で決め違えば断る・scope の無い接続は送り側の workspaceId に従う・渡さない古い端末は個人';

const PERSONAL_SCOPE = { workspaceKind: 'personal', tenantId: 'tenant-personal', uid: 'user-1' };
const ORG_SCOPE = { workspaceKind: 'organization', tenantId: 'tenant-a', uid: 'user-1' };
const refused = { ok: false, code: WORKSPACE_MISMATCH };
const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);

export default async function (t) {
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
  const ids = statusOps.map((op) => op.id);
  t.ok('statuses.* の操作はすべて対象（足したのに入れ忘れて受け側の選択へ書くことを防ぐ）',
    ids.length >= 5 && ids.every((id) => STATUS_WORKSPACE_OPS.has(id)) && [...STATUS_WORKSPACE_OPS].every((id) => ids.includes(id)), JSON.stringify({ ids, set: [...STATUS_WORKSPACE_OPS] }));
  const src = await fs.readFile(new URL('../../core/server.mjs', import.meta.url), 'utf8');
  t.ok('配線: 画面の操作のワークスペースは、対象の操作では resolveStatusWorkspace（scope・渡された workspaceId・local）で決める',
    /STATUS_WORKSPACE_OPS\.has\(id\)/.test(src) && /resolveStatusWorkspace\(\{\s*scope:\s*browserScope,\s*claimed:\s*claimedWorkspace\(msg\.args\),\s*local\s*\}\)/.test(src));
  t.ok('配線: 断るときは code を付けて投げる（viaOp・invoke のどちらも code を画面へ返す）',
    /if \(!r\.ok\) throw Object\.assign\(new Error\(t\('statuses\.workspaceMismatch'\)\), \{ code: r\.code \}\)/.test(src));
  t.ok('配線: 画面の命令（listStatuses・renameStatus・setStatusIcon・createStatus）は viaOp、一般の invoke は uiOpsScope を通る',
    /case "listStatuses":\s*\r?\n\s*return await viaOp\('statuses\.list'/.test(src) && /case "renameStatus":\s*\r?\n\s*return await viaOp\('statuses\.rename'/.test(src)
    && /case "setStatusIcon":\s*\r?\n\s*return await viaOp\('statuses\.setIcon'\)/.test(src) && /case "createStatus":\s*\r?\n\s*return await viaOp\('statuses\.create'\)/.test(src)
    && /case 'invoke': \{\s*\r?\n\s*const r = await opsRegistry\.invoke\([^\n]*await uiOpsScope\(msg\.args\?\.op\)/.test(src));

  // ---- 3) 送り側（web）は、いま見ているワークスペースをはっきり添える
  const state = { current: 'tenant-a', items: [{ id: 'tenant-a', kind: 'organization' }, { id: 'personal', kind: 'personal' }] };
  const listeners = new Set();
  const stop = watchCurrentWorkspace({ getState: () => state, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } });
  const switchTo = (id) => { state.current = id; for (const fn of [...listeners]) fn(); };
  try {
    const calls = [];
    const request = (command, args) => { calls.push({ command, args }); return Promise.resolve({}); };
    const actions = createSidebarActions(request, () => [{ id: 'local' }, { id: 'peer', workspaces: [{ tenantId: 'tenant-a' }] }]);
    const lastOf = (command, hostId) => calls.filter((x) => x.command === command && (hostId === undefined ? !x.args.hostId : x.args.hostId === hostId)).at(-1)?.args;

    await actions.renameStatus('旧', '新');
    t.ok('組織を見ているとき: 手元・fanout・読みの要求が組織の workspaceId を添える',
      lastOf('renameStatus')?.workspaceId === 'tenant-a' && lastOf('renameStatus', 'peer')?.workspaceId === 'tenant-a', JSON.stringify(calls));
    await actions.listStatuses();
    t.ok('読み（listStatuses）も添える', lastOf('listStatuses')?.workspaceId === 'tenant-a');

    calls.length = 0;
    switchTo('personal');
    const personalActions = createSidebarActions(request, () => [{ id: 'local' }, { id: 'peer' }]);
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
    await channelActions.invokeOn('local', 'statuses.list', {}, { workspaceId: 'tenant-a' });
    await channelActions.invokeOn('peer', 'channels.list', {});
    t.ok('invokeOn は外側の欄を envelope に載せ、op の入力には混ぜない',
      same(sent[0], { command: 'invoke', args: { workspaceId: null, op: 'statuses.rename', args: { from: 'a', to: 'b', repair: true }, hostId: 'peer' } })
      && same(sent[1], { command: 'invoke', args: { workspaceId: 'tenant-a', op: 'statuses.list', args: {} } })
      && same(sent[2], { command: 'invoke', args: { op: 'channels.list', args: {}, hostId: 'peer' } }), JSON.stringify(sent));
    const sidebarSrc = await fs.readFile(new URL('../../web/channels/sidebar.mjs', import.meta.url), 'utf8');
    t.ok('配線: 脇の一覧の状態の読み（statuses.list・statuses.renames）と修復の statuses.rename は workspaceId を添える',
      /invokeAt\(h\.id, 'statuses\.list', \{\}, workspaceClaim\(\)\)/.test(sidebarSrc) && /invokeAt\(h\.id, 'statuses\.renames', \{\}, workspaceClaim\(\)\)/.test(sidebarSrc)
      && /invokeAt\(act\.hostId, 'statuses\.rename', \{[^}]*repair: true \}, claim\)/.test(sidebarSrc) && /const claim = workspaceClaim\(\)/.test(sidebarSrc));
  } finally {
    // このモジュールは画面全体で 1 つの状態を持つ。ほかの suite を個人のワークスペースに戻しておく
    switchTo('personal');
    stop();
  }
}
