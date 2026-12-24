import { t, fmt } from './i18n.mjs';
import { createSidebarMenus, createRowConnectionMenu } from './sidebar-menus.mjs';
import { createMoveLanes, settleAll } from './sidebar-moves.mjs';
import { familiesOf } from './family.mjs';
import { currentRows, overlaySessions } from './pending-sidebar.mjs';
import { migrateStatusPrefs } from './side-status-prefs.mjs';
import { currentWorkspaceId } from './current-workspace.mjs';

/** Keep sidebar writes, their visible overlays and undo in one controller. */
export function createSidebarWrites({
  actions, createSaveOperation, sessions, statuses, patch, publishStatuses, refresh, paint,
  showUndo, notice, clearDraft, animateDelete, bounce, t,
  enqueuePaint = requestAnimationFrame, cancelPaint = cancelAnimationFrame,
}) {
  const rowLabel = s => s.title && s.title !== '(no title)' ? s.title : t('session.untitled');
  const statusWord = status => status || t('session.status.none');
  const pendingRows = new Map();
  const pendingStatuses = new Map();
  const pendingDeletedRows = new Map();
  const renames = new Map();
  const timers = new Set();
  let frame = null;
  let disposed = false;

  function pendingAfterDelay(entry) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      entry.visible = true;
      paint();
    }, 150);
    timers.add(timer);
    return () => { clearTimeout(timer); timers.delete(timer); };
  }

  function schedulePaint() {
    if (disposed || frame !== null) return;
    frame = enqueuePaint(() => { frame = null; paint(); });
  }

  const moveLanes = createMoveLanes({
    createSaveOperation,
    onChange() {
      for (const [id, entry] of moveLanes.entries) if (!pendingDeletedRows.has(id)) pendingRows.set(id, entry);
      for (const [id, entry] of pendingRows) if (entry.kind === 'move' && !moveLanes.entries.has(id)) pendingRows.delete(id);
      schedulePaint();
    },
    describe: ({ unknown, queued, target }) => unknown ? t('pending.saveUnknown')
      : queued ? t('pending.movingTo', { status: statusWord(target) }) : t('pending.moving'),
  });

  function visibleSessionRows() {
    const patches = new Map(moveLanes.patches());
    for (const row of sessions()) {
      const current = patches.get(row.id)?.status ?? row.status;
      if (renames.has(current)) patches.set(row.id, { ...patches.get(row.id), status: renames.get(current) });
    }
    return patches.size || pendingDeletedRows.size
      ? overlaySessions(sessions(), patches, pendingDeletedRows) : sessions();
  }

  function receiveSessionMove(id, fields) {
    if (disposed) return;
    patch({ rows: [{ id, ...fields }], existingOnly: true });
    if (fields.status && !statuses().some(row => row.status === fields.status)) {
      publishStatuses([...statuses(), { status: fields.status }]);
    }
    schedulePaint();
  }

  async function changeStatusName(from, to) {
    const next = to.trim();
    if (disposed || !from || next === from || [...pendingStatuses.values()].some(row =>
      row.from === from || row.to === from || next && (row.from === next || row.to === next))) return;
    const deleting = !next;
    const key = next || from;
    const affected = sessions().filter(row => row.status === from);
    const progress = {
      from, to: next, done: 0, total: affected.length, visible: false,
      text: deleting ? t('pending.deletingProgress', { done: 0, total: affected.length })
        : t('pending.movingProgress', { done: 0, total: affected.length }),
    };
    pendingStatuses.set(key, progress);
    if (!deleting) renames.set(from, next);
    paint();
    const cancel = pendingAfterDelay(progress);
    try {
      const renamed = await actions.renameStatus(from, next);
      if (!renamed?.failed) migrateStatusPrefs(from, next, currentWorkspaceId());
      if (disposed) return;
      patch({ rows: sessions().filter(row => row.status === from).map(row => ({ id: row.id, status: next })), existingOnly: true });
      publishStatuses(deleting ? statuses().filter(row => row.status !== from)
        : statuses().map(row => row.status === from ? { ...row, status: next } : row));
      await refresh().catch(() => {});
      if (disposed) return;
      if (deleting) showUndo(t('pending.deletedStatus', { status: from }));
    } catch (error) {
      pendingStatuses.delete(key);
      renames.delete(from);
      if (!disposed) {
        paint();
        void refresh().catch(() => {});
        showUndo(t('pending.failed', { reason: error.message }), () => changeStatusName(from, next), { retry: true });
      }
    } finally {
      pendingStatuses.delete(key);
      renames.delete(from);
      cancel();
      if (!disposed) paint();
    }
  }

  function receiveStatusProgress({ from, to, done, total }) {
    const pending = pendingStatuses.get(to || from);
    if (disposed || !pending || pending.from !== from || pending.to !== to) return;
    pending.done = done;
    pending.total = total;
    pending.text = to ? t('pending.movingProgress', { done, total }) : t('pending.deletingProgress', { done, total });
    if (pending.visible) paint();
  }

  // 一覧本体へ移した値（行 → 項目 → 値）。続けて受けた移動の保存が済んだとき、前の移動で自分が書いた値を「動いていない」と見分ける
  const carried = new Map();
  /**
   * 保存が済んだ値を一覧本体へ移す。重ねて見せていた値は、保存が済んだ時点で外れる。移さないと、選んでいない会話は
   * 一覧本体が古いまま（status の知らせは選んだ会話にしか直接届かない）で、行が元のグループへ戻って見え、取り直しの後で直る。
   * 受理した後に一覧本体が動いた項目（別のクライアントの新しい値）は、古い値で上書きしない
   */
  function carryConfirmed(rows, patches, baseBefore) {
    for (const row of rows) {
      const base = sessions().find(item => item.id === row.id);
      const first = baseBefore.get(row.id);
      const own = carried.get(row.id) ?? {};
      const fields = {};
      for (const [key, value] of Object.entries(patches?.get(row.id) ?? {})) {
        if (base && (base[key] === first?.[key] || (key in own && base[key] === own[key]))) fields[key] = value;
      }
      if (Object.keys(fields).length) {
        receiveSessionMove(row.id, fields);
        carried.set(row.id, { ...own, ...fields });
      }
      if (!moveLanes.isActive(row.id)) carried.delete(row.id);
    }
  }

  async function sidebarChange({ rows, patches, run, success, retry, coalesceKey }) {
    if (disposed) return;
    rows = [...new Map(currentRows(rows, visibleSessionRows()).map(row => [row.id, row])).values()];
    if (rows.some(row => pendingDeletedRows.has(row.id))) return;
    showUndo(null);
    const before = snapOf(rows);
    const baseBefore = new Map(rows.map(row => [row.id, { ...sessions().find(base => base.id === row.id) }]));
    const result = await moveLanes.accept({
      rows, patches, before: new Map(before.map(b => [b.sessionId, b])), coalesceKey,
      run: () => disposed ? undefined : run(),
    });
    if (disposed || result.status === 'superseded') return;
    if (result.status === 'done') carryConfirmed(rows, result.patches, baseBefore);
    const settledRows = !rows.some(row => moveLanes.isActive(row.id));
    // 全対象の意図が後続の移動に覆われていれば、失敗は札にしない（最新の意図がこの後に保存される）。一部の行だけ覆われるなら、覆われない行の失敗は知らせる
    const covered = rows.every(row => moveLanes.isActive(row.id));
    const snapshots = [...result.before.values()];
    if (result.status === 'done') {
      // 先行の失敗が一部だけ保存できていたかもしれない行（uncertain）は、戻す先が確かでない。確かでない過去の値を「元に戻す」として書かない
      if (success && settledRows && !snapshots.some(b => b.uncertain)) showUndo(success, () => restore(snapshots));
      return;
    }
    if (!result.error?.commandRejected) {
      notice(t('pending.saveUnknown'));
      return;
    }
    bounce(rows.map(row => row.id));
    const reason = result.error?.message ?? String(result.error);
    // 再試行は操作の全対象をやり直す。後続の移動に覆われた行まで巻き戻さないよう、再試行の札は全対象が落ち着いたときだけ付ける
    if (settledRows) showUndo(t('pending.failed', { reason }), retry, { retry: true });
    else if (!covered) notice(t('pending.failed', { reason }));
  }
  /** 取り消し用に、触る前の状態と所属を覚える */
  const snapOf = (rows) => rows.map((s) => ({ sessionId: s.id, status: s.status ?? "", ungrouped: Boolean(s.ungrouped) }));
  /** 覚えた通りに戻す。1 本ずつ戻すので、途中の伝播（根を動かすと中も動く）は起こさない。全部の応答が決着してから結果を返す */
  function restoreServer(before) {
    return settleAll(before.map(async (b) => {
      await actions.setStatus({ sessionId: b.sessionId, status: b.status, reasonKey: "undo", alone: true });
      await actions.setGrouped({ sessionId: b.sessionId, ungrouped: b.ungrouped });
    }));
  }
  /** 元に戻す。ほかの移動と同じ列に並べるので、保存中の移動と重ならない */
  function restore(before) {
    // 受理の時点で一覧に居る行だけを戻す（消えた行へは書かない。表示の対象と保存の対象を同じにする）
    const rows = before.map(b => sessions().find(row => row.id === b.sessionId)).filter(Boolean);
    const live = before.filter(b => rows.some(row => row.id === b.sessionId));
    if (!live.length) return;
    return sidebarChange({ rows, patches: new Map(live.map(b => [b.sessionId, { status: b.status, ungrouped: b.ungrouped }])),
      run: () => restoreServer(live), retry: () => restore(before) });
  }
  /** その行と同じグループに居る行（描画と同じ規則。web/family.mjs） */
  function groupOf(root) {
    const rows = visibleSessionRows();
    const fam = familiesOf(rows, rows).find((f) => f.root.id === root.id);
    return fam ? [fam.root, ...fam.kin] : [root];
  }
  /**
   * 行の状態を変える。グループの根なら、まとまりごと移る（サーバが根の移動として広げる）。
   * 中の行なら、その 1 本だけが出る。どちらも脇の下に「元に戻す」を出す
   */
  function changeStatus(s, status) {
    const rows = visibleSessionRows();
    const families = familiesOf(rows, rows);
    const fam = families.find((f) => f.kin.length && f.root.id === s.id);
    if (fam) return moveGroup(s, status);
    const wasIn = families.some((f) => f.kin.some((k) => k.id === s.id));
    return sidebarChange({ rows: [s], patches: new Map([[s.id, { status }]]),
      run: () => actions.setStatus({ sessionId: s.id, status, reasonKey: "manual", alone: true }),
      success: wasIn ? t("session.undo.statusLeft", { title: rowLabel(s), status: statusWord(status) }) : t("session.undo.status", { title: rowLabel(s), status: statusWord(status) }),
      retry: () => changeStatus(s, status), coalesceKey: `status:${s.id}` });
  }
  /** グループごと別の状態へ。中の会話も一緒に動く（サーバが根の移動として広げる） */
  function moveGroup(root, status) {
    const rows = groupOf(root);
    return sidebarChange({ rows, patches: new Map(rows.map(s => [s.id, { status }])),
      run: async () => {
        await actions.setStatus({ sessionId: root.id, status, reasonKey: "groupMove", alone: true });
        await settleAll(rows.filter(row => row.id !== root.id).map(row => actions.setStatus({ sessionId: row.id, status, reasonKey: "groupMove", alone: true })));
      },
      success: t("session.undo.groupMoved", { title: rowLabel(root), status: statusWord(status), count: rows.length }),
      retry: () => moveGroup(root, status), coalesceKey: `status:${root.id}` });
  }
  /** グループから外す / 戻す。外すだけなら状態は動かさない */
  function setGrouped(s, ungrouped) {
    return sidebarChange({ rows: [s], patches: new Map([[s.id, { ungrouped }]]),
      run: () => actions.setGrouped({ sessionId: s.id, ungrouped }),
      success: ungrouped ? t("session.undo.left", { title: rowLabel(s) }) : t("session.undo.rejoined", { title: rowLabel(s) }),
      retry: () => setGrouped(s, ungrouped), coalesceKey: `grouped:${s.id}` });
  }
  /** そのグループへ入れる。状態を根に合わせるところまでが 1 つの操作 */
  function joinGroup(s, root) {
    s = sessions().find(row => row.id === s.id) ?? s;
    root = sessions().find(row => row.id === root.id) ?? root;
    const rows = groupOf(s);
    const status = root.status ?? '';
    return sidebarChange({ rows, patches: new Map(rows.map(row => [row.id, { status, ungrouped: false }])),
      run: async () => {
        await actions.setGrouped({ sessionId: s.id, ungrouped: false });
        await settleAll(rows.map(row => actions.setStatus({ sessionId: row.id, status, reasonKey: row.id === s.id ? "joinGroup" : "groupMove", alone: true })));
      },
      success: t("session.undo.joined", { title: rowLabel(s), group: rowLabel(root), status: statusWord(status) }),
      retry: () => joinGroup(s, root), coalesceKey: `join:${s.id}` });
  }
  /** グループを解除する。中の会話は独立した行になり、状態はそのまま */
  function ungroupFamily(root, members) {
    return sidebarChange({ rows: members, patches: new Map(members.map(m => [m.id, { ungrouped: true }])),
      run: () => settleAll(members.map(m => actions.setGrouped({ sessionId: m.id, ungrouped: true }))),
      success: t("session.undo.ungrouped", { title: rowLabel(root), count: members.length }),
      retry: () => ungroupFamily(root, members), coalesceKey: `ungroup:${root.id}` });
  }
  /** 散らばっている枝をまとめてグループにする。状態は根に揃える */
  function gatherKin(root, loose) {
    root = sessions().find(row => row.id === root.id) ?? root;
    loose = loose.map(m => sessions().find(row => row.id === m.id) ?? m);
    const rows = [root, ...loose];
    const status = root.status ?? '';
    const different = new Set(rows.filter(m => (m.status ?? null) !== (root.status ?? null)).map(m => m.id));
    return sidebarChange({ rows, patches: new Map(rows.map(m => [m.id, { ungrouped: false, status }])),
      run: () => settleAll(rows.map(async (m) => {
      await actions.setGrouped({ sessionId: m.id, ungrouped: false });
      if (different.has(m.id)) {
        await actions.setStatus({ sessionId: m.id, status, reasonKey: "mergeBranches", alone: true });
      }
    })), success: t("session.undo.gathered", { title: rowLabel(root), count: loose.length, status: statusWord(status) }),
      retry: () => gatherKin(root, loose), coalesceKey: `gather:${root.id}` });
  }
  /** その行の系譜（fork でつながった会話。グループに入っているかどうかは見ない） */
  function kinOf(s) {
    const byId = new Map(sessions().map((r) => [r.id, r]));
    const rootOf = (r) => {
      let cur = r;
      const seen = new Set([r.id]);
      for (let i = 0; i < 64; i++) {
        const p = cur.parent?.sessionId;
        if (!p || seen.has(p) || !byId.has(p)) break;
        seen.add(p);
        cur = byId.get(p);
      }
      return cur;
    };
    const root = rootOf(s);
    return { root, all: sessions().filter((r) => rootOf(r).id === root.id) };
  }
  /** 行の右クリックに出すグループの項目。当てはまらないときは何も出さない */
  function groupItems(s) {
    const fams = familiesOf(sessions(), sessions());
    const mine = fams.find((f) => f.kin.length && (f.root.id === s.id || f.kin.some((k) => k.id === s.id)));
    if (mine && mine.root.id === s.id) {
      const members = [mine.root, ...mine.kin];
      return [{ label: t("session.menu.ungroup"), hint: t("session.menu.count", { count: members.length }), onClick: () => ungroupFamily(mine.root, members) }];
    }
    if (mine) return [{ label: t("session.menu.leaveGroup"), hint: t("session.menu.keepStatus"), onClick: () => setGrouped(s, true) }];
    // 外に居る行。入れる先（同じ系譜にできているグループ）があれば入れる、無ければ枝をまとめる
    const { root, all } = kinOf(s);
    if (all.length < 2) return [];
    const host = fams.find((f) => f.kin.length && all.some((r) => r.id === f.root.id));
    if (host) return [{ label: t("session.menu.joinGroup", { title: rowLabel(host.root) }), hint: t("session.menu.joinStatus", { status: statusWord(host.root.status) }),
      onClick: () => joinGroup(s, host.root) }];
    const loose = all.filter((r) => r.id !== root.id);
    return [{ label: t("session.menu.gather"), hint: t("session.menu.count", { count: loose.length }), onClick: () => gatherKin(root, loose) }];
  }
  /** 受理した移動を終えてから会話を削除する。 */
  async function deleteSessionRow(s, command = 'deleteUnsentSession') {
    if (disposed || pendingDeletedRows.has(s.id)) return;
    const pending = { kind: 'delete', text: t('pending.deleting'), visible: false };
    pendingRows.set(s.id, pending);
    pendingDeletedRows.set(s.id, s);
    paint();
    const cancel = pendingAfterDelay(pending);
    try {
      // 受理済みの移動（待っているものも含む）の保存が決着してから消す（削除済みの会話へ移動の保存が走らない）。
      // 削除を受理した後の新しい移動は sidebarChange が受けない
      await moveLanes.idle(s.id);
      if (disposed) return;
      await actions.deleteSession(s.id, command);
      if (disposed) return;
      clearDraft(s.id);
      await animateDelete(s.id);
      if (disposed) return;
      pendingRows.delete(s.id); pendingDeletedRows.delete(s.id);
      patch({ removed: [s.id] });
      paint();
      await refresh().catch(() => {});
    } catch (e) {
      if (disposed) return;
      pendingRows.delete(s.id); pendingDeletedRows.delete(s.id);
      await refresh().catch(() => {});
      if (disposed) return;
      paint();
      bounce([s.id]);
      showUndo(t('pending.failed', { reason: e.message }), () => deleteSessionRow(s, command), { retry: true });
    } finally { cancel(); }
  }
  return {
    pendingRows, pendingStatuses, visibleSessionRows, receiveSessionMove, receiveStatusProgress, schedulePaint,
    visibleStatuses: () => statuses().map(row => renames.has(row.status) ? { ...row, status: renames.get(row.status) } : row),
    beforeSnapshot: () => moveLanes.unknownIds(),
    reconcile: token => moveLanes.reconcile(token),
    sidebarChange, restore, deleteSessionRow, changeStatusName, changeStatus, moveGroup, setGrouped, joinGroup, groupItems, ungroupFamily,
    dispose() {
      disposed = true;
      if (frame !== null) cancelPaint(frame);
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}

export function mountSidebarWrites(ports) {
  const {
    sidebarActions, state, renderSessions, side, sideNote,
    drafts, narrowView, phoneView, repository, panels,
    reportPanelError, showMenu, capsOf, labelOf, showRowCompactionError,
    endpointOf, loadVocab, effortsLoader,
    createSaveOperation, openChangeLog,
  } = ports;

  // 移動・状態変更の描き直しは次のフレームを待たず、今のタスクの終わり（microtask）にまとめる。
  // rAF だと、操作の直後の行の移りがフレームの前後で 1 フレーム（約 17 ms）ぶれる。同じ連なりの呼び出しは 1 回にまとまる
  const microPaints = new Map();
  let microId = 0;
  const enqueuePaint = (fn) => {
    const id = ++microId;
    microPaints.set(id, fn);
    queueMicrotask(() => { const run = microPaints.get(id); if (run) { microPaints.delete(id); run(); } });
    return id;
  };
  const cancelPaint = (id) => { microPaints.delete(id); };
  const sidebarWrites = createSidebarWrites({
    enqueuePaint, cancelPaint,
    actions: sidebarActions, createSaveOperation, sessions: () => state.sessions, statuses: () => state.statuses,
    patch: ports.applySessionListDelta, publishStatuses: statuses => { state.statuses = statuses; },
    refresh: () => ports.refresh(), paint: renderSessions, showUndo: (...args) => side.showUndo(...args), notice: sideNote, t,
    clearDraft: drafts.discard,
    async animateDelete(id) {
      const row = document.querySelector(`[data-session="${CSS.escape(id)}"]`);
      if (!row) return;
      row.style.height = `${row.offsetHeight}px`;
      row.getBoundingClientRect();
      row.classList.add('pending-gone');
      await new Promise(resolve => setTimeout(resolve, 240));
    },
    bounce(ids) {
      for (const id of ids) document.querySelector(`#groups .row[data-session="${CSS.escape(id)}"]`)?.classList.add('pending-bounce');
    },
  });
  const { pendingRows, pendingStatuses, visibleSessionRows, receiveSessionMove, schedulePaint: scheduleSessionPaint,
    setGrouped, joinGroup, moveGroup } = sidebarWrites;
  const menus = createSidebarMenus({
    side, writes: sidebarWrites, sidebarActions, sessions: () => state.sessions, statuses: () => sidebarWrites.visibleStatuses(),
    currentId: () => state.current, showGitEntry: () => narrowView.matches && !phoneView.matches,
    gitData: () => repository.git, openGit: opener => panels.openGit(state.current, opener).catch(reportPanelError),
    patch: ports.applySessionListDelta, paintSidebar: renderSessions, refresh: () => ports.refresh(), showMenu, sideNote, t,
    openConversation: ports.openConversation, commitTitle: ports.commitTitle, capsOf, labelOf, forkTail: ports.forkTail, showRowCompactionError, selectedMode: ports.selectedMode, endpointOf,
    loadVocab, effortsLoader, rowConnItems: ports.rowConnItems, openChangeLog, formatDate: fmt.dateTime,
  });
  const { showSidebarMenu, copy, setStatusOf, rowMenu, groupMenu, newGroupItem } = menus;

  // 手元と同じに扱うホスト（同じ PC の WSL）の行の書き込みとメニュー。手元と同じ書き込み（createSidebarWrites。元に戻す・まとまり）を、
  // そのホストへ宛てて（hostId を添えて送る）もう 1 組作る。行の書き換えは脇のそのホストの行へ、取り直しはそのホストの一覧へ。
  // 接続先（手元の登録）は持たない
  const hostMenus = new Map();
  function hostMenusOf(hostId) {
    if (hostMenus.has(hostId)) return hostMenus.get(hostId);
    const actions = ports.createHostSidebarActions(hostId);
    const refreshRows = () => ports.refreshHostRows(hostId);
    const reason = e => e?.message ?? String(e);
    const onHost = () => (ports.currentHostId?.() ?? null) === hostId;
    const rows = () => ports.hostRows(hostId);
    const base = createSidebarWrites({
      enqueuePaint, cancelPaint,
      actions, createSaveOperation, sessions: rows, statuses: () => state.statuses,
      // 受けた値を脇のそのホストの行へ重ねる（次の取り直しでそのホストの値に置き換わる）
      patch: ({ rows: changed = [], removed = [] } = {}) => {
        const byId = new Map(changed.map(row => [row.id, row]));
        const gone = new Set(removed);
        side.setRemoteRows(hostId, rows().filter(row => !gone.has(row.id)).map(row => byId.has(row.id) ? { ...row, ...byId.get(row.id) } : row));
      },
      publishStatuses: () => {}, refresh: refreshRows, paint: renderSessions, showUndo: (...args) => side.showUndo(...args), notice: sideNote, t,
      clearDraft: drafts.discard, animateDelete: async () => {}, bounce: () => {},
    });
    const writes = {
      ...base,
      changeStatus: base.changeStatus,
      // 開いている会話を消したら、新しい会話の欄へ（手元の削除と同じ）
      deleteSessionRow: async (s, command) => {
        const wasOpen = onHost() && state.current === s.id;
        await base.deleteSessionRow(s, command);
        if (wasOpen && !rows().some(row => row.id === s.id)) await ports.startNew?.({ keepDrawer: true, lazy: true });
      },
      changeStatusName() {},
    };
    // 接続先・アカウントはそのホストの登録。読めるホスト（同じ PC の WSL）だけ、行のメニューにそのホストの候補を出す
    const kit = ports.hostConnKit?.(hostId) ?? null;
    const connMenu = kit ? createRowConnectionMenu({
      capsOf: bid => ports.capsOn(hostId, bid), loadAccounts: kit.loadAccounts, compatEndpoints: kit.compatEndpoints, endpointOf,
      defaultEndpointLabel: kit.defaultEndpointLabel, endpointLabel: kit.endpointLabel, accountLabel: kit.accountLabel,
      sidebarActions: actions, sideNote, refresh: refreshRows,
    }) : null;
    const menu = createSidebarMenus({
      side, sidebarActions: actions, sessions: rows, statuses: () => sidebarWrites.visibleStatuses(),
      writes,
      currentId: () => (onHost() ? state.current : null), showGitEntry: () => narrowView.matches && !phoneView.matches,
      gitData: () => repository.git, openGit: opener => panels.openGit(state.current, opener).catch(reportPanelError),
      patch: () => {}, paintSidebar: () => {}, refresh: refreshRows, showMenu, sideNote, t,
      openConversation: id => ports.openOnHost(id, hostId),
      // 開いている会話は見出しの題の保存（題の欄と同じ待ち・失敗の出し方）、ほかはそのホストへ直接
      commitTitle: (id, title) => (onHost() && state.current === id ? ports.commitTitle(id, title, 'menu')
        : ports.requestHost('setTitle', { sessionId: id, title, reasonKey: 'menu', hostId }).catch(e => sideNote(t('session.titleFailed', { error: reason(e) }))))
        .then(refreshRows),
      capsOf: bid => ports.capsOn(hostId, bid), labelOf,
      forkTail: async id => { if (!onHost() || state.current !== id) await ports.openOnHost(id, hostId); if (onHost() && state.current === id) await ports.forkTail(id); },
      showRowCompactionError, selectedMode: ports.selectedMode, endpointOf,
      loadVocab: (bid, account, cwd) => loadVocab(bid, account, cwd, hostId),
      effortsLoader: { load: query => effortsLoader.load({ ...query, hostId }) },
      rowConnItems: connMenu ? connMenu.rowConnItems : async () => [], openChangeLog, formatDate: fmt.dateTime,
    });
    hostMenus.set(hostId, { menu, writes });
    return hostMenus.get(hostId);
  }
  /** ほかのホストの行のメニュー。手元と同じに扱うホストなら手元の行と同じ項目、ほかは読み取りだけ（呼び手が決める） */
  const hostRowMenu = (s, x, y, lead = []) => hostMenusOf(s.hostId).menu.rowMenu(s, x, y, lead);
  /** 脇の一覧（web/side.mjs の remoteWrites）が、手元と同じに扱うホストの行をつかんで落とした・まとまりを開いたときの口 */
  const hostRowWrites = {
    setStatus: (s, status) => hostMenusOf(s.hostId).writes.changeStatus(s, status),
    moveGroup: (root, status) => hostMenusOf(root.hostId).writes.moveGroup(root, status),
    setGrouped: (s, ungrouped) => hostMenusOf(s.hostId).writes.setGrouped(s, ungrouped),
    joinGroup: (s, root) => hostMenusOf(s.hostId).writes.joinGroup(s, root),
    familyMenu: (root, members, x, y) => hostMenusOf(root.hostId).menu.familyMenu(root, members, x, y),
  };

  return {
    sidebarWrites, pendingRows, pendingStatuses, visibleSessionRows, receiveSessionMove,
    scheduleSessionPaint, setGrouped, joinGroup, moveGroup, menus,
    showSidebarMenu, copy, setStatusOf, rowMenu, groupMenu,
    newGroupItem, hostRowMenu, hostRowWrites,
  };
}
