import { notify } from "./file-actions.mjs";
import { browserEmbedded } from "./remote/browser-view.mjs";
import { remoteInfo } from "./remote-badge.mjs";
import { clock } from "./tool-bundle.mjs";
import { resolvedModel } from "./composer-controls.mjs";
import { modelDisplayName } from "./composer-labels.mjs";
import { satMark } from "./arc.mjs";
import { taskTree, backgroundTotals, createChildSubagentIndex, groupByOwner, visibleRows, workItems } from "./background-model.mjs";
import { hostRowRunning } from "./host-view.mjs";
import { createBackgroundChip } from "./background-chip.mjs";
import { createEffortsView } from "./composer-vocab.mjs";
import { backendLogo } from "./side.mjs";
import { subagentCalls } from "./history-sync.mjs";
import { motionDuration } from "./branch-view.mjs";
import { randomId } from "./dom.mjs";
import { t, lang as uiLang } from "./i18n.mjs";
import { attachmentLine } from "./timeline.mjs";
import { workStop } from "./work-stop.mjs";
import { paintOpenList } from "./open-sidebar-mark.mjs";
import { createSessionTodo } from "./session-todo.mjs";
import { openExternalLink } from "./link-open.mjs";
// 作業のダイアログ（#workDialog）の一覧の開け閉め。メインの脇の決まり（web/client.mjs の「脇の開閉」・web/file-preview.css の
// 761〜1150px で脇を畳む決まり）に合わせ、違いはモーダルが 0 ではなく 52px のレールを残すこと（docs/design-system.md「バックグラウンド」）。
//   ・広さの決まり（RAIL・LIST・CONV_MIN・自動で畳む幅）と、右の欄の幅の式はこのファイルが持つ（web/file-preview.mjs も使う）。
//   ・状態は { folded, auto }。auto は「右の欄を開いたとき、自動で畳んだ」印で、欄を閉じるときに戻すのは auto のときだけ。
//     利用者が決めた状態（folded を押した・保存した状態）は、自動では変えない
//   ・DOM は dialog に付ける list-folded / list-moving の 2 つのクラスと、2 つのボタンだけ（見た目は style.css）

export const RAIL = 52;          // 畳んだ一覧の列の幅（メインの --rail-w と同じ）
export const LIST = 320;         // 開いた一覧の列の幅
export const CONV_MIN = 360;     // 会話の列の最小の幅（これを割らないよう右の欄が縮む）
export const AUTO_MIN = 761;     // 右の欄を開いたとき一覧を自動で畳む幅（メインの脇と同じ範囲）
export const AUTO_MAX = 1150;
export const SIDE_STORE = 'agent-host-work-list';
export const PANE_MAX = 520;

export const autoRange = vw => vw >= AUTO_MIN && vw <= AUTO_MAX;
export const listWidth = folded => (folded ? RAIL : LIST);

/** 保存した値（'folded' / 'open'）から、最初の状態を作る */
export const initialState = saved => ({ folded: saved === 'folded', auto: false });

/** 右の欄が開いた。自動で畳める幅で一覧が開いていれば畳み、auto の印を付ける */
export function paneOpened(state, vw) {
  if (autoRange(vw) && !state.folded) return { folded: true, auto: true };
  return state;
}
/** 右の欄が閉じた。自動で畳んだ分だけ開き直す（利用者が畳んだ状態は触らない） */
export function paneClosed(state) {
  return state.auto ? { folded: false, auto: false } : state;
}
/** 窓の幅が変わった。自動で畳んだ後に 3 列が入る幅（1150px 超）になったら開き直す */
export function resized(state, vw) {
  return state.auto && vw > AUTO_MAX ? { folded: false, auto: false } : state;
}
/** 利用者が決めた。以降は自動で変えない */
export const userSet = folded => ({ folded, auto: false });

/**
 * ダイアログの中の右の欄の幅(px)。窓の 96%（ダイアログの最大幅）から一覧の列を除いた分を分母にし、
 * 会話の列に CONV_MIN を残す。目安は 48%（300px 以上・520px まで）で、足りなければ 0 まで縮む（一覧を開き直したときも会話を割らない）。
 * fixed は幅を決めた中身（目次など）の幅
 */
export function modalPaneWidth(vw, folded, { percentage = 48, fixed = 0 } = {}) {
  const available = Math.round(vw * 0.96) - listWidth(folded);
  const room = Math.max(0, available - CONV_MIN);
  const want = fixed || Math.min(PANE_MAX, Math.max(300, available * percentage / 100));
  return Math.min(room, want);
}

/**
 * 一覧の開け閉めの部品。dialog が開いている間だけ生きる想定で、begin() で保存した状態を戻し、
 * 右の欄の開閉は dialog に飛ぶ 'file-preview:layout' で受ける（web/file-preview.mjs の layout が、幅を決める前に飛ばす）。
 * @param {object} o
 * @param {HTMLElement} o.dialog   list-folded / list-moving を付ける
 * @param {HTMLElement} o.openButton  畳んだ列の左上の「一覧を開く」
 * @param {HTMLElement} o.closeButton  一覧の右上の「一覧を閉じる」
 * @param {() => number} o.width   窓の幅
 * @param {() => number} o.duration  動きの長さ(ms)。動きを減らす設定では 0
 * @param {() => boolean} o.steps  700px 以下（一覧・会話・ページの 3 段）か。畳む操作は無い
 * @param {{get:()=>string|null,set:(v:string)=>void}} o.store
 * @param {() => void} [o.relayout]  畳んだ・開いた後に右の欄の幅を測り直す
 * @param {(waiting:boolean)=>void} [o.paint]  開くボタンの名前と ◆
 */
export function createWorkSide({ dialog, openButton, closeButton, width, duration, steps, store, relayout, paint }) {
  let state = { folded: false, auto: false };
  let paneOpen = false, timer = 0, waiting = false;
  const apply = (next, { animate = true } = {}) => {
    const changed = next.folded !== state.folded;
    state = next;
    if (!changed) return;
    const ms = animate ? duration() : 0;
    clearTimeout(timer);
    if (ms > 0) {
      dialog.classList.add('list-moving');
      timer = setTimeout(() => { dialog.classList.remove('list-moving'); relayout?.(); }, ms + 40);
    } else dialog.classList.remove('list-moving');
    dialog.classList.toggle('list-folded', state.folded);
    paint?.(waiting);
  };
  const api = {
    /** ダイアログを開くとき。保存した状態に戻す（動きなし） */
    begin() {
      paneOpen = false;
      clearTimeout(timer);
      dialog.classList.remove('list-moving');
      state = initialState(store.get());
      dialog.classList.toggle('list-folded', state.folded);
      paint?.(waiting);
    },
    /** ダイアログを閉じたとき。印を外す */
    end() {
      clearTimeout(timer);
      dialog.classList.remove('list-moving', 'list-folded');
      paneOpen = false; state = { folded: false, auto: false };
    },
    /** 右の欄の layout の前（open はその時点の開閉）。畳む・開き直すをここで決める */
    layout(open) {
      if (open !== paneOpen) { paneOpen = open; apply(open ? paneOpened(state, width()) : paneClosed(state)); }
      else if (open) apply(resized(state, width()));
    },
    /** 利用者の操作（ボタン・Ctrl+B）。押したボタンは消えるので、反対側のボタンへ焦点を移す */
    set(folded, { focus = true } = {}) {
      if (steps()) return false;
      apply(userSet(folded));
      try { store.set(folded ? 'folded' : 'open'); } catch { /* 保存できなくても動く */ }
      relayout?.();
      if (focus) (folded ? openButton : closeButton).focus({ preventScroll: true });
      return true;
    },
    toggle() { return api.set(!state.folded); },
    /** 承認待ちの子がいるか（開くボタンの ◆） */
    setWaiting(value) { waiting = Boolean(value); paint?.(waiting); },
    folded: () => state.folded,
    state: () => ({ ...state }),
    dispose() { api.end(); openButton.onclick = null; closeButton.onclick = null; },
  };
  openButton.onclick = () => api.set(false);
  closeButton.onclick = () => api.set(true);
  return api;
}

export function workDialogState(items) {
  return { ...backgroundTotals(items), waiting: items.some(item => item.waiting) };
}

/** The shared entry calls each mount at its existing startup phase. */
export function createClientWorkSupport(dependencies) {
  let showWorkDialog;

  function mountDialog() {
    showWorkDialog = dependencies.mountWorkDialog(dependencies.$('workDialog'), {
      openListTitle: t('dialog.work.openListTitle'), closeListTitle: t('dialog.work.closeListTitle'),
      closeList: t('dialog.work.closeList'), list: t('dialog.work.listLabel'),
    });
  }

  let workSide;

  function mountListSide() {
    // 作業のダイアログの一覧の開け閉め（web/work-side.mjs）。ボタンの名前は ◆ の有無で替わるので、HTML の data-i18n には置かない。
    // 右の欄の幅の測り直しは filePreview（後で作る）へ。Ctrl+B はダイアログが開いている間、この一覧を開け閉めする（脇には効かない）
    workSide = createWorkSide({
      dialog: dependencies.$("workDialog"), openButton: dependencies.$("workOpenList"), closeButton: dependencies.$("workCloseList"),
      width: () => innerWidth, duration: () => motionDuration(240), steps: () => matchMedia("(max-width:700px)").matches,
      store: { get: () => { try { return localStorage.getItem(SIDE_STORE); } catch { return null; } }, set: v => localStorage.setItem(SIDE_STORE, v) },
      relayout: () => { if (dependencies.filePreview.mounted() === dependencies.$("workDialog")) dependencies.filePreview.layout(); },
      paint: waiting => paintOpenList(dependencies.$("workOpenList"), waiting, t),
    });
    dependencies.$("workDialog").addEventListener("file-preview:layout", e => workSide.layout(e.detail.open));
    workSide.setWaiting(false);
    return { workSide };
  }

  let KIND_SUB;

  /**
   * この会話で裏に動いているコマンドを、行ごとに平らにする。
   *
   * 2 つある。ターンの外に残っているもの（Codex の端末）と、
   * 走っているターンが抱えているもの（Claude のバックグラウンドのコマンド）。
   * ターンの中のサブエージェントは会話を読む専用の行が別にあるので、ここでは重ねない。
   */
  function backgroundHere() {
    const rows = (dependencies.state.work.background ?? []).filter(dependencies.belongsHere)
      .flatMap((entry) => (entry.tasks ?? []).map((task) => ({ task, entry })));
    for (const turn of (dependencies.state.work.turns ?? []).filter(dependencies.belongsHere)) {
      for (const task of turn.background ?? []) {
        if (task.kind === "agent") continue;
        rows.push({ task, entry: { sessionId: turn.sessionId, backend: turn.backend } });
      }
    }
    return rows;
  }

  const timeOf = (v) => (v ? new Date(v).getTime() || 0 : 0);

  let bg;

  /**
   * Past native subagents no longer appear in runningWork; resolve their tool IDs from the loaded history.
   * 窓の手前の分（state.earlierCalls）も同じに引く。窓の外の子が過去の一覧から消えない
   */
  function pastSubagentCalls() {
    const backend = dependencies.activeBackendId();
    return [...(dependencies.state.earlierCalls ?? []), ...subagentCalls(dependencies.state.messages ?? [], 0, (dependencies.state.messages ?? []).length, id => dependencies.subagentToolsOf(id ?? backend))];
  }

  function restorePastSubagents(sessionId) {
    if (browserEmbedded || !dependencies.$('workDialog').open || !sessionId || dependencies.state.current !== sessionId) return;
    if (dependencies.isRunningHere()) return;
    const backend = dependencies.activeBackendId();
    const liveOrigins = new Set(dependencies.subagentsHere().map(a => a.origin));
    for (const call of pastSubagentCalls()) {
      if (liveOrigins.has(call.id)) continue;
      const lookup = `${sessionId}:${call.id}`;
      if ((bg.history.has(lookup) && !dependencies.subagentLive(bg.history.get(lookup))) || bg.finding.has(lookup) || bg.notFound.has(lookup)) continue;
      bg.finding.add(lookup);
      dependencies.conversationSupport.findSubagent(sessionId, call.id).then(({ agentId, status, startedAt, endedAt }) => {
        if (!agentId) {
          if (call.done) {
            bg.notFound.add(lookup);
            if (dependencies.state.current === sessionId) syncWorkEntry();
          }
          return;
        }
        bg.history.set(lookup, { id: agentId, sessionId, backend, origin: call.id,
          description: call.said || agentId,
          status: status ?? (call.failed ? 'failed' : 'completed'), startedAt: startedAt ?? call.at ?? null,
          endedAt: endedAt ?? call.at ?? null });
        if (dependencies.state.current === sessionId) { syncWorkEntry(); if (dependencies.$('workDialog').open) renderBackground(); }
      }).catch(() => {}).finally(() => bg.finding.delete(lookup));
    }
  }

  let childSubagents;

  function restoreChildSubagents() {
    if (browserEmbedded || !dependencies.$('workDialog').open) return;
    const roots = new Set(bg.scope?.sessions() ?? []);
    if (dependencies.state.current) roots.add(dependencies.state.current);
    childSubagents.update([...roots].flatMap(id => taskTree(dependencies.allTasks(), id).map(({ task }) => task)));
  }

  function backgroundItems(scope = null) {
    const roots = scope ? [...scope.sessions()] : [dependencies.state.current];
    return workItems({
      roots,
      tasks: dependencies.allTasks(),
      subagents: (dependencies.state.work.subagents ?? []).filter(agent => agent.sessionId || (!scope && dependencies.belongsHere(agent))),
      past: [...bg.history.values()],
      commands: scope ? [] : backgroundHere().map(({ task, entry }) => ({ task, entry, kindLabel: KIND_SUB[task.kind] ?? KIND_SUB.other })),
      extra: bg.extra.values(),
      scoped: Boolean(scope),
      backend: dependencies.activeBackendId(),
      hostTree: dependencies.hostTree,
      childSubagents,
      waiting: dependencies.taskWaiting,
      hostState(task, live) {
        const hostOffline = live && !dependencies.hostOnlineNow(task.host.hostId);
        return { hostOffline, hostUntil: hostOffline ? dependencies.hostUntil(task.host.hostId, task.taskId, task.updatedAt) : null };
      },
    });
  }

  function backgroundCounts() {
    return backgroundTotals(backgroundItems());
  }

  let workChip;

  function syncWorkEntry() {
    const items = backgroundItems();
    if (dependencies.state.current && !dependencies.state.loadingSession && !browserEmbedded && !dependencies.isRunningHere()) {
      const known = new Set(items.filter(item => item.source === 'native').map(item => item.origin));
      for (const call of pastSubagentCalls()) {
        if (known.has(call.id) || bg.notFound.has(`${dependencies.state.current}:${call.id}`)) continue;
        items.push({ group: 'agent', live: false });
        known.add(call.id);
      }
    }
    const { live, ended } = backgroundTotals(items);
    dependencies.$('workEntry').hidden = !live && !ended;
    workChip.update(items, dependencies.state.current);
    dependencies.syncStripVisible();
    dependencies.notifyWatchers();
  }

  /** 作業の項目の会話のアカウント（項目が持つか、無ければタスクの記録から。ログイン中・持たないものは ''）。モデルの表示名はこのアカウントの一覧で引く */
  function itemAccount(item) {
    return item?.account ?? (item?.taskId && dependencies.taskById(item.taskId)?.account) ?? '';
  }

  let vocabAsked;

  /** モデルの表示名。語彙がまだ無いエージェントは取りに行き、取れたら描き直す */
  function modelText(item) {
    const account = itemAccount(item);
    const vocab = dependencies.cachedVocabFor(item.backend, account, { exact: true });
    const askedKey = JSON.stringify([item.backend, account]);
    if (!vocab && item.backend && !vocabAsked.has(askedKey)) {
      vocabAsked.add(askedKey);
      dependencies.loadVocab(item.backend, account, (item.taskId && dependencies.taskById(item.taskId)?.cwd) || '').then(() => { if (dependencies.$('workDialog').open) renderBackground(); }).catch(() => {});
    }
    const models = (vocab ?? dependencies.cachedVocabFor(item.backend, account))?.models ?? {};
    const name = item.model ? modelDisplayName(models, item.model) : item.source === 'task' ? resolvedModel(models, '').label : '';
    return name && item.effort ? `${name} · ${item.effort}` : name;
  }

  /**
   * 状態の字。弧・印で足りる状態（実行中・待機中・完了・停止）は字にしない（読み上げ名・title は印が持つ）。
   * 字を残すのは、人を待っている「承認待ち」（差し色）と「✕ 失敗」だけ（ADR 0067）
   */
  function statusText(item) {
    if (item.group === 'command') return item.kindLabel;
    if (item.waiting) return dependencies.TASK_STATUS.waiting;
    const failed = item.source === 'task' ? item.taskStatus === 'failed' : item.status === 'failed';
    return failed ? t('timeline.result.failed') : '';
  }

  /** 経過の形は 1 つ。`m:ss`、1 時間以上は `h:mm:ss`（会話の中のカード・一覧・詳細で同じ。web/tool-bundle.mjs の clock） */
  const clockText = (ms) => clock(ms / 1000);

  /** 経過時間。走っている間は今まで（m:ss）、終わったら終わった時刻（今日は HH:MM） */
  function elapsedText(item) {
    // 古い孫の行（しばらく読めていない）は、最後に読んだ時刻までの経過で止める（終わった時刻ではない）
    if (item.hostStale) { const start = timeOf(item.startedAt); return start && item.hostUntil ? clockText(item.hostUntil - start) : ''; }
    if (!item.live) {
      const end = timeOf(item.endedAt);
      if (!end) return '';
      const date = new Date(end), now = new Date();
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      if (end >= day) return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
      if (end >= day - 86400000) return t('dialog.work.yesterday');
      return `${date.getMonth() + 1}/${date.getDate()}`;
    }
    const start = timeOf(item.startedAt);
    // ホストがオフラインの間は、知らないことを進めない（最後に届いた時刻までで止める）
    if (item.hostOffline) return start && item.hostUntil ? clockText(item.hostUntil - start) : '';
    return start ? clockText(Date.now() - start) : '';
  }

  /** 行・詳細の頭の状態の印。字は出さないので、名前（読み上げ・title）は印が持つ。Pleiad タスクはタスクの状態の語（待機中・承認待ち…） */
  function markOf(item) {
    // ホストがオフラインの間は、走っている弧の代わりに衛星（「裏で待っている」の既存の印）。時計も止める（elapsedText）
    if ((item.hostOffline && item.live && !item.waiting) || item.hostStale) {
      const label = item.hostStale ? t('dialog.work.hostStaleMark') : t('dialog.work.hostOfflineMark');
      const sat = satMark(1, label);
      sat.setAttribute('role', 'img');
      sat.setAttribute('aria-label', label);
      return sat;
    }
    const mark = item.waiting ? dependencies.stateMark('running') : dependencies.stateMark(item.status);
    if (!mark) return mark;
    if (item.waiting) mark.classList.add('waiting');
    const name = item.waiting ? dependencies.TASK_STATUS.waiting : item.source === 'task' ? dependencies.TASK_STATUS[item.taskStatus] : '';
    if (name) { mark.setAttribute('aria-label', name); mark.title = name; }
    return mark;
  }

  function workListRow(item) {
    const command = item.group === 'command';
    const details = [];
    const add = (text, className) => { if (text) details.push({ text, className }); };
    if (command) {
      add(item.kindLabel);
      add(item.task?.cwd, 'mono');
    } else {
      add(modelText(item), 'bg-model');
      add(statusText(item), item.waiting ? 'bg-waiting' : undefined);
      if (item.hostOffline) add(item.hostUntil ? t('dialog.work.hostOfflineRow', { time: dependencies.clockOf(item.hostUntil) }) : t('chat.approval.relay.hostOffline'));
      else if (item.hostStale) add(item.hostUntil ? t('dialog.work.hostStaleRow', { time: dependencies.clockOf(item.hostUntil) }) : t('dialog.work.hostStaleRowNoTime'));
      if (item.source === 'task' && item.pendingMessages > 0) add(t('dialog.work.instructionsWaiting', { count: item.pendingMessages }));
      if (item.childCount) add(t('dialog.work.delegated', { count: item.childCount }));
    }
    return {
      key: item.key, depth: item.depth ?? 0, title: item.title, command, elapsed: elapsedText(item), details,
      mark: markOf(item), logo: command ? null : backendLogo(item.backend, dependencies.labelOf(item.backend)),
      host: item.host ? dependencies.hostMark(item.host) : null,
    };
  }

  const dialogItems = () => backgroundItems(bg.scope);

  let paintWorkList;

  const moreWork = remaining => remaining > 0 ? t('dialog.work.showMore', { count: remaining }) : undefined;

  function workListGroups(items) {
    if (bg.scope) return [...groupByOwner(items)].map(([owner, rows]) => {
      const who = bg.scope.group(owner);
      const { rows: visible, remaining } = visibleRows(rows, bg.shownEnded);
      return { id: owner, name: who.name, logo: who.icon?.(), rows: visible.map(workListRow), more: moreWork(remaining) };
    });
    const groups = [];
    const agents = items.filter(x => x.group === 'agent');
    const active = agents.filter(x => x.rootLive ?? x.live);
    const finished = agents.filter(x => !(x.rootLive ?? x.live));
    if (active.length) groups.push({ id: 'running', name: t('dialog.work.groupRunning'), rows: active.map(workListRow) });
    if (finished.length) {
      let roots = 0;
      const rows = finished.filter(item => {
        if (!item.depth) roots++;
        return roots <= bg.shownEnded;
      });
      groups.push({ id: 'ended', name: t('dialog.work.groupEnded'), rows: rows.map(workListRow), more: moreWork(roots - bg.shownEnded) });
    }
    const commands = items.filter(x => x.group === 'command');
    if (commands.length) groups.push({ id: 'commands', name: t('dialog.work.groupCommands'), rows: commands.map(workListRow) });
    return groups;
  }

  /** 一覧を更新し、選択が変わったときに詳細を読み直す。 */
  function renderBackground({ skipDetailRead = false } = {}) {
    const items = dialogItems();
    if (!items.some(x => x.key === bg.selected) && !(bg.view?.item.group === 'command' && bg.view.key === bg.selected)) bg.selected = items[0]?.key ?? null;
    const { live, ended, waiting } = workDialogState(items);
    workSide.setWaiting(waiting);
    dependencies.$('workCount').textContent = t('dialog.work.count', { live, ended });
    paintWorkList({ groups: workListGroups(items), selected: bg.selected, empty: t('dialog.work.none'),
      select: selectBackground, showMore: () => { bg.shownEnded += 10; renderBackground(); } });
    dependencies.$('workSplit').classList.toggle('showing', bg.narrowDetail && Boolean(bg.selected));
    let item = items.find(x => x.key === bg.selected) ?? null;
    // Keep an open command's last output when it leaves the running list.
    if (!item && bg.view?.item.group === 'command' && bg.view.key === bg.selected) item = { ...bg.view.item, live: false };
    if (!bg.view || bg.view.key !== item?.key) return dependencies.openDetail(item);
    // 同じ項目。見出し（状態・経過時間）だけ更新し、動いている子は続きを読み直す
    bg.view.item = item;
    paintDetailHead(item);
    dependencies.workComposer?.show(item);
    syncWorkStop();
    if (bg.view.liveChild) { dependencies.syncModalChildItem(item); return; }
    if (skipDetailRead) return;
    const changed = item?.source === 'task' && bg.view.instructionRevision !== item.instructionRevision;
    const becameIdle = bg.view.wasLive && !item?.live;
    // ホストの線がオフライン・オンラインに変わったら、すぐ読み直す（筋の末尾の「ホストがオフライン」の行を替える・追いつく）
    const hostFlipped = Boolean(item?.host) && bg.view.hostOffline !== undefined && bg.view.hostOffline !== item.hostOffline;
    if (hostFlipped) bg.view.hostOffline = item.hostOffline;
    // ホストの根の詳細は、根が終わっていても孫が走っている間は読み直す（孫の行を新しく保つ）
    const treeLive = Boolean(item?.host) && !item.hostDescendant && (dependencies.hostTree.get(item.taskId) ?? []).some(hostRowRunning);
    if (item?.live || treeLive || becameIdle || changed || hostFlipped) dependencies.refreshDetail({ force: changed || becameIdle || hostFlipped });
  }

  function selectBackground(key) {
    bg.selected = key;
    bg.narrowDetail = true;
    renderBackground();
  }

  /** ダイアログを開く。key を渡すとその項目を選んだ状態で開く（会話の中のカードから） */
  function openWork(key, scope = null) {
    bg.scope = scope;
    dependencies.$('workTitle').textContent = scope ? t('dialog.work.titleSub') : t('dialog.work.title');
    bg.shownEnded = 10;
    if (typeof key === 'string') {
      const rows = dialogItems().filter(x => x.group === 'agent' && !(x.rootLive ?? x.live));
      let root = 0;
      for (const row of rows) {
        if (!row.depth) root++;
        if (row.key === key) { bg.shownEnded = Math.max(10, Math.ceil(root / 10) * 10); break; }
      }
    }
    bg.narrowDetail = typeof key === 'string';
    if (typeof key === 'string') bg.selected = key;
    else if (!bg.selected || !dialogItems().some(x => x.key === bg.selected && x.live)) bg.selected = dialogItems()[0]?.key ?? null;
    dependencies.disposeModalChild();
    bg.view?.command?.dispose();
    clearTimeout(bg.view?.commandTimer);
    bg.view?.follow?.cancel();
    dependencies.flushDetailSettled(bg.view);
    bg.view = null;
    // 先に開く。詳細の読み込みは開いているときだけ走る
    if (!dependencies.$('workDialog').open) workSide.begin();
    showWorkDialog();
    restorePastSubagents(dependencies.state.current);
    dependencies.refreshTaskChromeWindows();
    renderBackground();
    restoreChildSubagents();
    // 配信の間に始まって終わった子孫の委譲も一覧に出すため、会話の分を読み直す
    if (scope) dependencies.watchSessions([...scope.sessions()], { force: true });
    else void dependencies.loadTaskCards(dependencies.state.current);
    if (typeof key !== 'string') dependencies.$('workList').scrollTop = 0;
    else dependencies.$('workList').querySelector(`[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  let presentWorkDetailHead;

  let workDetailEntries;

  function paintDetailHead(item) {
    if (!item) {
      dependencies.$('workEntries').append(...workDetailEntries);
      presentWorkDetailHead(null);
      return;
    }
    const agent = item.group === 'agent';
    const command = item.group === 'command';
    const canOpenHost = item.source === 'task' && item.host && window.plyDesktop?.openRemoteSession && !window.plyRemote && item.remoteSessionId;
    const canStop = command && item.live !== false && (item.entry.capabilities ?? dependencies.capsOf(item.entry.backend)).stopBackground;
    const stop = canStop ? {
      label: t('dialog.work.stopLabel', { name: item.task.label || item.task.id }),
      text: t('dialog.work.stop'),
      run: button => dependencies.stopBackground(button, item.entry.sessionId, item.task),
    } : null;
    presentWorkDetailHead({
      title: item.title, request: item.request ?? item.title, command, mark: markOf(item),
      host: agent && item.host ? dependencies.hostMark(item.host) : null,
      model: agent ? { label: modelText(item) || dependencies.labelOf(item.backend), logo: backendLogo(item.backend, dependencies.labelOf(item.backend)) } : null,
      status: statusText(item), waiting: Boolean(item.waiting),
      elapsed: item.hostOffline ? (item.hostUntil ? t('dialog.work.hostOfflineUntil', { time: dependencies.clockOf(item.hostUntil) }) : t('dialog.work.hostOfflineThread')) : elapsedText(item),
      backLabel: t('dialog.work.backToList'),
      back: () => { bg.narrowDetail = false; dependencies.$('workSplit').classList.remove('showing'); },
      entries: workDetailEntries, remote: canOpenHost ? { label: t('dialog.work.openOnHost'), open: () => dependencies.openOnHost(item) } : null, stop,
    });
  }

  /**
   * 子の会話のモーダルの中断ボタンを今に合わせる（出す条件と押せるかは web/work-stop.mjs）。
   * 子のターンの出入り・承認の出入り・タスクの状態が変わるたびに呼ぶ
   */
  function syncWorkStop() {
    if (!dependencies.workComposer) return;
    const item = dependencies.workComposer.item;
    const id = item?.childId ?? null;
    const live = (task) => dependencies.TASK_LIVE.has(task.status);
    dependencies.workComposer.setStop(workStop({
      item,
      running: Boolean(id) && dependencies.state.runningIds.has(id),
      approval: Boolean(id) && [...dependencies.state.waitingCards.values()].some((p) => (p.blocking ?? !p.detached) && p.sessionId === id),
      grandchild: Boolean(id) && dependencies.allTasks().some((task) => task.parentSessionId === id && live(task)),
      stopping: Boolean(id) && dependencies.state.stopping.has(id),
    }));
    dependencies.syncWorkContext();
    dependencies.syncWorkResume();
  }

  function mountWorkList() {
    /** 詳細の中に置く中継のカード（registerRelayCard が「詳細を見る」を出さない・同じ id のカードを重ねて持つ） */

    KIND_SUB = {
      terminal: t("dialog.work.kind.terminal"),
      agent: t("dialog.work.kind.agent"),
      shell: t("dialog.work.kind.shell"),
      other: t("dialog.work.kind.other"),
    };
    /** history は過去のツールカードから findSubagent で引き直した子。 */
    bg = { scope: null, selected: null, extra: new Map(), history: new Map(), finding: new Set(), notFound: new Set(), view: null, narrowDetail: false, shownEnded: 10 };
    childSubagents = createChildSubagentIndex({
      subagents: dependencies.conversationSupport.subagents,
      changed: () => {
        syncWorkEntry();
        if (dependencies.$('workDialog').open) renderBackground();
      },
    });
    workChip = createBackgroundChip(dependencies.$('workEntryButton'));
    dependencies.$('workEntryButton').onclick = () => openWork();
    vocabAsked = new Set();
    paintWorkList = dependencies.createWorkListPresentation(dependencies.$('workList'));
    presentWorkDetailHead = dependencies.createWorkDetailHeadPresentation(dependencies.$('workHead'));
    workDetailEntries = ['workTocEntry', 'workBrowserEntry', 'workMore'].map(dependencies.$);
    return { bg, childSubagents };
  }

  async function openFromCard(card, button) {
    const ctx = dependencies.cardCtx.get(card) ?? null, scope = ctx?.scope ?? null;
    if (card.dataset.taskId) return openWork(`t:${card.dataset.taskId}`, scope);
    const toolId = card.dataset.id;
    const live = backgroundItems(scope).find(x => x.origin === toolId);
    if (live) return openWork(live.key, scope);
    const sessionId = ctx?.sessionId ?? dependencies.state.current;
    button.disabled = true;
    try {
      const { agentId, status, startedAt, endedAt } = await dependencies.conversationSupport.findSubagent(sessionId, toolId);
      if (!agentId) throw new Error(t('dialog.work.notFound'));
      const key = `a:${sessionId}:${agentId}`;
      const title = card.dataset.bgTitle;
      bg.extra.set(key, { key, group: 'agent', source: 'native', title: title || agentId, backend: ctx?.backend ?? dependencies.activeBackendId(), model: null, effort: null,
        status: status ?? (card.classList.contains('tc-fail') ? 'failed' : 'completed'), live: status === 'running', extra: true,
        startedAt: startedAt ?? null, endedAt: endedAt ?? null, origin: toolId, parentId: sessionId, agentId });
      openWork(key, scope);
    } catch (e) { dependencies.cardNote(card, t('dialog.work.openFailed', { error: e.message })); }
    finally { button.disabled = false; }
  }

  function bindDialogClose() {
    dependencies.$('workDialog').addEventListener('close', () => { dependencies.disposeModalChild(); dependencies.workComposer?.hide(); workSide.end(); childSubagents.close(); bg.view?.command?.dispose(); clearTimeout(bg.view?.commandTimer); bg.view?.follow?.cancel(); dependencies.flushDetailSettled(bg.view); bg.view = null; bg.extra.clear(); bg.scope = null; dependencies.modalToc.reset(); dependencies.closeModalPane(); delete dependencies.$('workBody').dataset.paneKind; dependencies.syncModalWatch(); });
  }

  let workEfforts;

  let workControls;

  function mountChildComposer() {
    // 子の会話のモーダルの入力欄（ADR 0315 段 4）。メインと同じ部品を #workBody の外に置き、送る先は「いま詳細に出している子」。
    // 下書き・添付・送信中・送信待ちは子ごと。送る核・送信待ちの行・チップ・日時の面はメインと同じ部品
    workEfforts = createEffortsView({ loader: dependencies.effortsLoader });
    workControls = dependencies.createWorkControls({
      row: (id) => dependencies.state.sessions.find(s => s.id === id),
      item: (id) => (dependencies.workComposer?.childId === id ? dependencies.workComposer.item : null),
      pending: dependencies.pendingChoice,
      backends: () => dependencies.state.backends,
      labelOf: dependencies.labelOf,
      vocab: dependencies.peekVocab,
      loadVocab: dependencies.loadVocab,
      efforts: workEfforts,
      reserve: (patch, id) => dependencies.reserveSettings(patch, id),
      setMode: dependencies.writeMode,
      recent: dependencies.cwdOptions,
      worktreeNote: (branch) => t('worktree.childLocked', { branch }),
      // 子のアカウント・接続先の候補（メインの入力欄と同じ部品。選んでいる値だけ子のもの。connChoices）
      loadChoices: dependencies.connChoices.load,
      accounts: dependencies.connChoices.accounts,
      endpointView: dependencies.connChoices.endpointView,
      revalidate: dependencies.revalidateVocab,
      repaint: () => { dependencies.workComposer?.paintControls(); dependencies.syncWorkUsage(); dependencies.syncWorkResume(); },
      fail: (error, kind) => dependencies.workComposer?.say(kind === 'mode' ? t('chat.sys.modeSaveFailed', { error }) : t('chat.settingsHold.settings', { error }), true),
      empty: dependencies.noEfforts,
    });
    dependencies.workComposer = dependencies.createWorkComposer({
      slot: dependencies.$('workComposerSlot'),
      mountContextMeterMenu: dependencies.mountContextMeterMenu,
      slashSkills: dependencies.conversationRequests.slashSkills,
      editQueued: (id, messageId) => dependencies.conversationRequests.messageAction(id, messageId, 'cancel'),
      drafts: { get: (id) => dependencies.drafts.get(id), set: dependencies.persistDraft },
      attachHost: { operations: dependencies.conversationRequests.attachments, whenOnline: (err) => dependencies.whenOnline(err), openImage: (src, name, path) => dependencies.openLightbox(src, name, path),
        filePreview: { open: (...a) => dependencies.filePreview.open(...a) } },
      adopt: (owner, item) => dependencies.adoptAttachment(owner, item),
      notify: (text) => notify(text),
      agentLang: (id) => dependencies.state.sessions.find(s => s.id === id)?.agentLocale ?? uiLang,
      format: { attachedKey: dependencies.attachedKey, attachmentLine },
      send: { accept: dependencies.conversationRequests.sendMessage, limitOp: dependencies.limitOp, randomId, receipts: dependencies.receipts, saveReceipts: dependencies.saveReceipts, refreshOutbox: dependencies.refreshOutbox,
        // 子の吹き出しの「送りかけ」の表示（メインと同じ。paintReceiptRow）
        sending: dependencies.sendingIds, local: dependencies.unsentLocal, shown: (id) => dependencies.modalChild?.id === id,
        paintRow: (id, retry) => { if (dependencies.modalChild?.id === id) dependencies.paintReceiptRow(dependencies.modalChild.view, id, retry); },
        settle: dependencies.settleReceipt, cancelReceipt: dependencies.cancelReceipt },
      submitting: dependencies.submittingMessages,
      settled: async (id) => { await dependencies.settingsWrites.get(id)?.catch(() => {}); await dependencies.modeWrites.get(id)?.catch(() => {}); },
      sendOptions: (id) => { const s = workControls.selection(id); return { cwd: s.cwd || '', mode: s.mode || undefined }; },
      // 押した時の子の設定（メインの captureSendSettings と同じ形。サーバーが届ける前にこの値で会話を整える）
      captureSettings: (id) => {
        const s = workControls.selection(id);
        const row = dependencies.state.sessions.find(x => x.id === id);
        if (!s.backend || !row) return undefined;
        return { backend: s.backend, account: s.endpoint ? '' : s.account ?? '', endpoint: s.endpoint ?? '', cwd: s.cwd ?? '', model: s.model ?? '', effort: s.effort ?? '', mode: s.mode ?? '',
          worktreePending: Boolean(row.worktreePending) };
      },
      controls: workControls,
      outbox: {
        schedules: dependencies.schedules.forSession,
        cancelSchedule: dependencies.schedules.cancel,
        sendScheduledNow: dependencies.schedules.sendNow,
      },
      environment: () => dependencies.channelActions.scheduleEnvironment(dependencies.runtime.hostTimeZone),
      cwdOf: (id) => workControls.selection(id).cwd || '',
      hostName: () => remoteInfo(window.plyRemote)?.host ?? dependencies.runtime.hostCaps?.hostName ?? '',
      compactNote: (id) => t('compaction.agentManaged', { agent: dependencies.labelOf(workControls.selection(id).backend) }),
      onStop: (item) => dependencies.stopFromDialog(item),
      onStripLevel: () => dependencies.syncWorkContext(),
      onResume: (id) => {
        dependencies.completionNotifications.requestPermission();
        dependencies.workComposer.say('');
        dependencies.resumeSession(id).catch((e) => dependencies.workComposer.say(t('interrupt.resumeFailed', { error: e.message }), true));
      },
      onSync: () => dependencies.syncWorkResume(),
      compact: (id) => dependencies.compactFromDialog(id),
      // 自動圧縮の設定は全体のページ。モーダルを閉じてそのページを開く
      compactionSettings: () => { dependencies.$('workDialog').close(); dependencies.openAutoCompactionSettings(); },
    });
    return { workControls };
  }

  let sessionTodo;

  function mountTodo() {
    // 会話の ToDo（承認済み 2026-11-19。web/session-todo.mjs。ADR 0342）。PC は頭の ToDo の入口、700px 以下は ⋮ のメニューの先頭から開く。
    // 成果物はファイルのリンクと同じ開き方（ファイル・フォルダーは Pleiad のページ、URL は既定のブラウザー）。右クリックはファイルのメニュー
    sessionTodo = createSessionTodo({
      mountControls: dependencies.mountTodoControls, mountRow: dependencies.mountTodoRow, createMenu: dependencies.createTodoMenu, mountCanvas: dependencies.mountTodoCanvas, mountTabs: dependencies.mountTodoTabs, mountRename: dependencies.mountTodoRename, mountEdges: dependencies.mountTodoEdges, mountMap: dependencies.mountTodoMap, mountStack: dependencies.mountTodoStack,
      items: { get: () => dependencies.uiStore.getState().todoItems, set: todoItems => dependencies.uiStore.setState({ todoItems }) },
      host: document.querySelector('body > main'), header: document.querySelector('body > main > header.top'), entry: dependencies.$('todoEntry'), narrow: dependencies.navNarrow,
      moreButton: dependencies.$('sessionMore'), invoke: dependencies.conversationSupport.invoke, login: dependencies.conversationSupport.plusLogin, notify, labelOf: dependencies.labelOf, logo: (backend) => backendLogo(backend, ''),
      presentEntry: patch => dependencies.updateHeaderEntry('todo', patch),
      openTask: taskId => { sessionTodo.close(); openWork(`t:${taskId}`); },
      openLink: (link) => (link.kind === 'url' ? openExternalLink(link.url) : dependencies.filePreview.open({ path: link.path, line: null }, null)),
      linkMenu: (x, y, link, missing) => dependencies.filePreview.menu(x, y, { path: link.path, kind: link.kind === 'dir' ? 'directory' : 'file', sessionId: dependencies.state.current, missing }),
      onChange: () => dependencies.paintMoreEntry(),
    });
    return { sessionTodo };
  }

  return {
    mountDialog, mountListSide, backgroundHere, timeOf, restorePastSubagents,
    restoreChildSubagents, backgroundItems, backgroundCounts, syncWorkEntry, itemAccount,
    modelText, clockText, elapsedText, markOf, renderBackground, openWork, paintDetailHead,
    syncWorkStop, mountWorkList, openFromCard, bindDialogClose, mountChildComposer, mountTodo,
  };
}
