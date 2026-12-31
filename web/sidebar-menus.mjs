import { t } from './i18n.mjs';
import { writeClipboard } from './clipboard.mjs';
import { branchLabel } from './git-view.mjs';
import { resolvedModel, modelRowIds } from './composer-labels.mjs';
import { compatModelText } from './compat-models.mjs';
import { changeRows } from './change-log.mjs';
import { externalPlace } from './row-origin.mjs';

export function createSidebarMenus({
  side, writes, sidebarActions, sessions, statuses, currentId, showGitEntry, gitData, openGit,
  patch, paintSidebar, refresh, showMenu, sideNote, t, openConversation, commitTitle,
  capsOf, labelOf, forkTail, carryItems = () => [], showRowCompactionError, selectedMode, endpointOf, loadVocab,
  effortsLoader, rowConnItems, openChangeLog, formatDate,
}) {
  const $ = id => document.getElementById(id);
  const rowLabel = row => row.title && row.title !== '(no title)' ? row.title : t('session.untitled');
  const statusWord = status => status || t('session.status.none');
  const { changeStatus, deleteSessionRow, groupItems, ungroupFamily, moveGroup, changeStatusName } = writes;
  const timers = new Set();
  let disposed = false;

  function showSidebarMenu(x, y, items, title, opener = document.activeElement, onClose) {
    return showMenu(x, y, items, title, { opener: () => opener?.isConnected && opener !== document.body ? opener : $('groups'), onClose });
  }

  /** クリップボードへ写し、結果を脇の帯に出す（脇の行のメニューの操作）。done / failed は出す文 */
  const copy = async (text, done, failed) => {
    if (await writeClipboard(text)) sideNote(done, { failed: false });
    else sideNote(failed);
  };

  function setStatusOf(sessionId, status) {
    const s = sessions().find((x) => x.id === sessionId);
    if (s) return changeStatus(s, status);
    return sidebarActions.setStatus({ sessionId, status, reasonKey: "menu" })
      .catch((e) => sideNote(t("session.statusFailed", { error: e.message })));
  }

  /** 親の会話の操作に、グループごとの状態変更を加える。 */
  function familyMenu(root, members, x, y, existing) {
    const count = members.length;
    const ungroup = t("session.menu.ungroup");
    rowMenu(root, x, y, [
      // 絞り込みで元の親が隠れた場合も、表示中のまとまりを解除できる。
      ...(groupItems(root).some(item => item.label === ungroup) ? [] : [
        { label: ungroup, hint: t("session.menu.count", { count }), onClick: () => ungroupFamily(root, members) },
      ]),
      { label: t("session.menu.groupStatus"), hint: statusWord(root.status), sub: () => [
        { input: { placeholder: t("session.menu.newStatus"), onCommit: (v) => moveGroup(root, v) } },
        ...side.statusChoices().map((k) => ({ label: k, hint: t("session.menu.count", { count }), checked: k === root.status, onClick: () => moveGroup(root, k) })),
        { sep: true },
        { label: t("session.menu.clearStatus"), onClick: () => moveGroup(root, "") },
      ] },
    ], existing);
  }

  /**
   * 会話の操作のメニュー（脇の行の右クリック・「…」、701px以上のタイトル行の「…」）。lead は先頭への追加項目。
   */
  function rowMenu(s, x, y, lead = [], existing) {
    let vocab = null, efforts = null, conns = null;
    let waitingVisible = false;
    const known = side.statusChoices();   // 脇の見出しと同じ候補（web/side.mjs の statusChoices）
    const external = Boolean(externalPlace(s));   // Pleiad の外で作った会話。消さずに、一覧から外すだけ
    const view = Boolean(s.viewOnly);
    const parentId = s.parent?.sessionId;
    const parent = parentId ? sessions().find(row => row.id === parentId) : null;
    // 枝の行き来。親があるか子がある行だけ。家族は開いている間に取り寄せる（メニューは同期で組む）
    const hasKin = Boolean(parentId) || sessions().some((z) => z.parent?.sessionId === s.id);
    let kin = null;
    if (hasKin) sidebarActions.lineage(s.id).then((r) => { kin = r; }).catch(() => {});
    const kinItems = () => !kin ? [{ label: t("session.menu.loading") }]
      : kin.sessions.map((r) => ({ label: r.title && r.title !== "(no title)" ? r.title : t("session.untitled"),
          hint: r.id === s.id ? t("session.menu.thisRow") : r.parent?.sessionId ? t("session.menu.branch") : t("session.menu.root"), checked: r.id === currentId(), onClick: () => openConversation(r.id) }));
    const paint = () => {
    const mode = vocab ? selectedMode(s, s.nextSettings?.backend ?? s.backend, vocab.modes) : '';
    const items = [
      ...lead, ...(lead.length ? [{ sep: true }] : []),
      // 頭の「…」（開いている会話。先頭に「開く」の見出しを足したとき）では、同じ語の「開く」（この会話を開く）を出さない
      ...(lead.length && s.id === currentId() ? [] : [{ label: t("session.menu.open"), onClick: () => openConversation(s.id) }]),
      ...(parentId ? [{ label: t("session.menu.openParent"), hint: parent ? rowLabel(parent).slice(0, 20) : "", onClick: () => openConversation(parentId) }] : []),
      ...(hasKin ? [{ label: t("session.menu.branches"), sub: kinItems }] : []),
      // 閲覧用の会話（Pleiad の外の Antigravity）は続けられないので、題・圧縮・分岐・モード・モデル・努力量の項目は並べない（承認したモック）
      ...(view ? [] : [
      { label: t("session.menu.rename"), sub: () => [
        { input: { placeholder: t("session.menu.newTitle"), value: s.title === "(no title)" ? "" : s.title,
          onCommit: (v) => commitTitle(s.id, v, "menu") } },
      ] },
      { label: t('compaction.compact'), disabled: !capsOf(s.nextSettings?.backend ?? s.backend).compact,
        note: !capsOf(s.nextSettings?.backend ?? s.backend).compact ? t('compaction.agentManaged', { agent: labelOf(s.nextSettings?.backend ?? s.backend) }) : '',
        onClick: () => sidebarActions.compact(s.id).catch(error => showRowCompactionError(s, error)) },
      ...(!capsOf(s.nextSettings?.backend ?? s.backend).compact ? [] : [{ label: t('compaction.disableConversation'), checked: Boolean(s.autoCompactionOff),
        onClick: () => sidebarActions.setAutoCompaction(s.id, !s.autoCompactionOff)
          .then(({ off }) => { patch({ rows: [{ id: s.id, autoCompactionOff: off }], existingOnly: true }); paintSidebar(); }).catch(error => showRowCompactionError(s, error, true)) }]),
      ]),
      { label: t("session.menu.changeStatus"), hint: s.status ?? t("session.status.none"), sub: () => [
        { input: { placeholder: t("session.menu.newStatus"), onCommit: (v) => setStatusOf(s.id, v) } },
        ...known.map((k) => ({ label: k, checked: k === s.status, onClick: () => setStatusOf(s.id, k) })),
        { sep: true },
        { label: t("session.menu.clearStatus"), onClick: () => setStatusOf(s.id, "") },
      ] },
      // 会話の設定を誰がいつ変えたか（AI が変えた状態・タイトルもここで辿れる。会話の中には行を出さない）
      ...(view ? [] : [{ label: t("changeLog.menu"), onClick: () => showChangeLog(s) }]),
      ...(view || capsOf(s.backend).fork === false ? [] : [{ label: t("session.menu.forkTail"), disabled: Boolean(s.deletedBot), onClick: () => forkTail(s.id) }]),
      ...(view ? [] : carryItems(s)),
      ...groupItems(s),
      ...(view ? [] : [
      { sep: true },
      { label: t("session.menu.mode"), pending: !vocab && waitingVisible, hint: vocab?.modes[mode]?.label ?? mode, sub: () =>
        Object.entries(vocab?.modes ?? {}).map(([id, m]) => ({
          label: m.label, hint: m.note, checked: id === mode,
          onClick: () => (s.nextSettings?.backend && s.nextSettings.backend !== s.backend
            ? sidebarActions.setTurnSettings(s.id, { backend: s.nextSettings.backend, mode: id, rememberMode: true })
            : sidebarActions.setMode(s.id, id))
            .then(refresh).catch((e) => sideNote(t("session.menu.modeFailed", { error: e.message }))),
        })) },
      // 名前は版付き（入力欄のチップと同じ）。「既定に従う」には実際に当たるモデルを添える。隠した別名は選んでいるときだけ。
      // 段違いを系統にまとめた一覧（antigravity）は系統ごとに 1 行（composer-labels.mjs の modelRowIds）
      { label: t("session.menu.model"), pending: !vocab && waitingVisible, hint: vocab ? (endpointOf(s) && (s.nextSettings?.model ?? s.model) ? compatModelText(s.nextSettings?.model ?? s.model) : resolvedModel(vocab.models, s.nextSettings?.model ?? s.model ?? "").label) : '', sub: () =>
        Object.entries(vocab?.models ?? {}).filter(([id]) => id === "" || modelRowIds(vocab.models, s.nextSettings?.model ?? s.model ?? "").includes(id)).map(([id, m]) => ({
          label: id === "" && m.resolvesTo ? `${m.label}（${vocab?.models[m.resolvesTo]?.label ?? m.resolvesTo}）` : m.label,
          hint: m.note, checked: id === (s.nextSettings?.model ?? s.model ?? ""),
          onClick: () => sidebarActions.setTurnSettings(s.id, { backend: s.nextSettings?.backend ?? s.backend, model: id, rememberModel: true })
            .then(refresh).catch((e) => sideNote(t("session.menu.modelFailed", { error: e.message }))),
        })) },
      ...(conns ?? (capsOf(s.nextSettings?.backend ?? s.backend).compatEndpoints || capsOf(s.nextSettings?.backend ?? s.backend).accounts ? [{ label: t('session.menu.endpoint'), pending: waitingVisible, sub: () => [] }] : [])),
      { sep: true },
      { label: t("session.menu.effort"), pending: !efforts && waitingVisible, hint: efforts ? ((s.nextSettings?.effort ?? s.effort) || efforts[""]?.resolvesTo || t("chat.model.default")) : '', sub: () =>
        Object.entries(efforts ?? {}).map(([effort, m]) => ({
          label: effort === "" && m.resolvesTo ? `${m.label}（${m.resolvesTo}）` : m.label,
          hint: m.note, checked: effort === (s.nextSettings?.effort ?? s.effort ?? ""),
          onClick: () => sidebarActions.setTurnSettings(s.id, { effort, rememberEffort: true })
            .then(refresh).catch(e => sideNote(t("session.menu.effortFailed", { error: e.message }))),
        })) },
      ]),
      // サイドバーの全操作メニューにも git の入口を残す。
      ...(s.id === currentId() && showGitEntry() && gitData() ? [{ label: t('git.entry'), hint: branchLabel(gitData()), onClick: openGit }] : []),
      { label: t("session.menu.copyCwd"), hint: s.cwd ?? "", hintTitle: s.cwd, onClick: () => copy(s.cwd, t("session.menu.cwdCopied"), t("session.menu.cwdCopyFailed")) },
      { label: t("session.menu.copyId"), onClick: () => copy(s.id, t("session.menu.idCopied"), t("session.menu.idCopyFailed")) },
      ...(s.unsent ? [{ label: t("session.menu.deleteUnsent"), sub: () => [
        { label: t("session.menu.deleteWithDraft"), onClick: () => deleteSessionRow(s) },
      ] }] : [{ label: external ? t("session.menu.removeFromList") : t("session.menu.delete"), onClick: () => confirmDeleteSession(s, x, y) }]),
    ];
    return items;
    };
    const title = s.title && s.title !== "(no title)" ? s.title : t("session.untitled");
    const update = existing ?? showSidebarMenu(x, y, paint(), title);
    if (existing) update(paint(), title);
    const repaint = () => { if (!disposed) update(paint(), title); };
    const timer = setTimeout(() => { timers.delete(timer); waitingVisible = true; repaint(); }, 150);
    timers.add(timer);
    const bid = s.nextSettings?.backend ?? s.backend;
    (async () => { try { vocab = await loadVocab(bid, s.nextSettings?.account ?? s.claudeAccount ?? '', s.nextSettings?.cwd || s.cwd || ''); } catch { vocab = { modes: {}, models: {} }; } repaint(); })();
    effortsLoader.load({ backend: bid, account: s.nextSettings?.account ?? s.claudeAccount ?? '', endpoint: endpointOf(s),
      model: s.nextSettings?.model ?? s.model ?? "", cwd: s.nextSettings?.cwd || s.cwd || '' })
      .then(value => { efforts = value; repaint(); }).catch(() => { efforts = {}; repaint(); });
    rowConnItems(s).then(value => { conns = value; repaint(); }).catch(() => {});
  }

  /** 脇の会話の行の「変更の記録」。会話の記録の history を、時刻・誰が・前 → 後・理由で並べる面を開く */
  async function showChangeLog(s) {
    const opener = document.querySelector(`[data-session="${CSS.escape(s.id)}"]`);
    try {
      const { changes } = await sidebarActions.changes(s.id);
      if (disposed) return;
      openChangeLog({ title: rowLabel(s), rows: changeRows(changes), opener, formatDate: formatDate, labels: {
        heading: t('changeLog.title'), close: t('changeLog.close'), closeHint: t('dialog.closeWithEscape'), empty: t('changeLog.empty'),
      } });
    } catch (e) { sideNote(t("changeLog.failed", { error: e.message })); }
  }

  /** 「新しいグループを作る…」。その場に名前の欄が出て、Enter で作る。空のままでも一覧に残る（statuses.json） */
  function newGroupItem() {
    return { label: t("session.menu.newStatusEllipsis"), sub: () => [
      { input: { placeholder: t("session.menu.statusName"), onCommit: (v) =>
        sidebarActions.createStatus(v).then(refresh)
          .catch((e) => sideNote(t("session.menu.createStatusFailed", { error: e.message }))) } },
    ] };
  }

  /** 送った会話を消す前の確かめ。戻せないことと、エージェント側の会話の記録は残ることを書く */
  function confirmDeleteSession(s, x, y) {
    const title = s.title && s.title !== "(no title)" ? s.title : t("session.untitled");
    // Pleiad の外で作った会話は、Pleiad の一覧から外すだけ（エージェント側の記録は消えない）
    const external = Boolean(externalPlace(s));
    showSidebarMenu(x, y, [
      { label: t('pending.cancel'), onClick: () => {} },
      { label: external ? t('session.menu.removeFromListConfirm') : t('session.menu.deleteConfirm'), onClick: () => deleteSessionRow(s, 'deleteSession') },
    ], { text: external ? t('pending.removeFromListConfirm', { title, agent: labelOf(s.backend) }) : t('pending.deleteSessionConfirm', { title }), wrap: true });
  }

  function confirmDeleteStatus(st, count, x, y) {
    const base = t('pending.deleteStatusConfirm', { status: st, count, destination: t('session.status.none') });
    const impact = side?.statusDeleteImpact?.(st);
    let text = base;
    if (impact?.otherHosts > 0) {
      if (impact.counts?.length) {
        const details = impact.counts
          .map((c) => t('pending.deleteStatusHostCount', { host: c.name, count: c.count }))
          .join(t('pending.deleteStatusHostSep'));
        text = t('pending.deleteStatusConfirmOtherHostsCounts', { base, count: impact.otherHosts, details });
      } else {
        text = t('pending.deleteStatusConfirmOtherHosts', { base, count: impact.otherHosts });
      }
    }
    showSidebarMenu(x, y, [
      { label: t('pending.cancel'), onClick: () => {} },
      { label: t('session.menu.deleteStatus'), onClick: () => changeStatusName(st, '') },
    ], { text, wrap: true });
  }

  function groupMenu(st, x, y) {
    if (st == null) return showSidebarMenu(x, y, [newGroupItem()], t("session.status.none"));
    const n = sessions().filter((s) => s.status === st).length;
    showSidebarMenu(x, y, [
      // 見出しの ＋ と同じ。キーボード（Shift+F10）からも届くように
      { label: t("sidebar.group.newSession"), onClick: () => side.newIn(st) },
      { label: t("session.menu.changeIcon"), hint: statuses().find((s) => s.status === st)?.icon ?? "", onClick: () => side.pickIcon(st) },
      { label: t("session.menu.renameStatus"), sub: () => [
        { input: { placeholder: t("session.menu.newName"), value: st, onCommit: (v) =>
          changeStatusName(st, v) } },
      ] },
      newGroupItem(),
      { sep: true },
      { label: t("session.menu.deleteStatus"), hint: n ? t("session.menu.deleteStatusHint", { count: n }) : t("session.menu.empty"),
        onClick: () => confirmDeleteStatus(st, n, x, y) },
    ], st);
  }

  return {
    copy, showSidebarMenu, setStatusOf, rowMenu, familyMenu, groupMenu, newGroupItem,
    dispose() {
      disposed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}

export function createRowConnectionMenu(ports) {
  const {
    capsOf, loadAccounts, compatEndpoints, endpointOf, defaultEndpointLabel,
    endpointLabel, accountLabel, sidebarActions, sideNote,
  } = ports;

  /**
   * 右クリックメニューの「接続先（次のターン）」（入力欄と同じ並び: CLI のログイン → アカウント → 互換）。
   * 選べる先が CLI のログインだけで、それを選んでいれば出さない
   */
  async function rowConnItems(s) {
    const bid = s.nextSettings?.backend ?? s.backend;
    const caps = capsOf(bid);
    if (!caps.accounts && !caps.compatEndpoints) return [];
    const [list, eps] = await Promise.all([caps.accounts ? loadAccounts(bid) : [],
      caps.compatEndpoints ? compatEndpoints.load().then((all) => all.filter((e) => e.agent === bid)).catch(() => []) : []]);
    const account = caps.accounts ? s.nextSettings?.account ?? s.claudeAccount ?? "" : "";
    const endpoint = caps.compatEndpoints ? endpointOf(s) : "";
    if (!list.length && !eps.length && !account && !endpoint) return [];
    const official = caps.compatEndpoints ? { endpoint: "" } : {};
    const choices = [
      { key: "account:", label: defaultEndpointLabel(bid), note: "", patch: { ...official, account: "" } },
      ...list.map((a) => ({ key: `account:${a.id}`, label: a.name, note: a.ready ? "" : t("conn.subSignedOut"), patch: { ...official, account: a.id } })),
      ...eps.map((e) => ({ key: `endpoint:${e.id}`, label: e.name, note: e.ready === false ? t("chat.endpoint.failedNote") : "", patch: { endpoint: e.id } })),
    ];
    const sel = endpoint ? `endpoint:${endpoint}` : `account:${account}`;
    return [{ label: t("session.menu.endpoint"), hint: endpoint ? endpointLabel(endpoint) : accountLabel(account, bid), sub: () => choices.map((c) => ({
      label: c.label, hint: c.note, checked: c.key === sel,
      onClick: () => sidebarActions.setTurnSettings(s.id, c.patch)
        .then(ports.refresh).catch((e) => sideNote(t("session.menu.endpointFailed", { error: e.message }))),
    })) }];
  }

  return {
    rowConnItems,
  };
}
