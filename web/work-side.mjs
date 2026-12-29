import { desktopBridge, remoteBridge } from './shell-bridge.mjs';
import { notify } from "./file-actions.mjs";
import { clock } from "./tool-bundle.mjs";
import { resolvedModel } from "./composer-controls.mjs";
import { modelDisplayName } from "./composer-labels.mjs";
import { satMark } from "./arc.mjs";
import { CHILD_LIST_PAGE, taskTree, backgroundTotals, createChildSubagentIndex, groupByOwner, visibleRows, workItems } from "./background-model.mjs";
import { hostRowRunning } from "./host-view.mjs";
import { createBackgroundChip } from "./background-chip.mjs";
import { backendLogo } from "./side.mjs";
import { subagentCalls } from "./history-sync.mjs";
import { motionDuration } from "./branch-view.mjs";
import { t } from "./i18n.mjs";
import { shortcutLabel } from "./keyboard.mjs";
import { workStop } from "./work-stop.mjs";
import { createSessionTodo, originTitle } from "./session-todo.mjs";
import { openExternalLink } from "./link-open.mjs";
import { todoWaitShown } from "./work-status.mjs";
import { formatTaskAccount, inheritTaskAccount, resolveTaskAccount, taskModelParts } from "./task-account.mjs";
// 作業のダイアログ（#workDialog）の一覧の開け閉め。メインの脇の決まり（web/client.mjs の「脇の開閉」・web/file-preview.css の
// 761〜1150px で脇を畳む決まり）に合わせ、違いはモーダルが 0 ではなく 52px のレールを残すこと。
//   ・広さの決まり（RAIL・LIST・CONV_MIN・自動で畳む幅）と、右の欄の幅の式はこのファイルが持つ（web/file-preview.mjs も使う）。
//   ・状態は { folded, auto }。auto は「右の欄を開いたとき、自動で畳んだ」印で、欄を閉じるときに戻すのは auto のときだけ。
//     利用者が決めた状態（folded を押した・保存した状態）は、自動では変えない
//   ・DOM は dialog に付ける list-folded / list-moving の 2 つのクラスと、2 つのボタンだけ（見た目は style.css）

export const RAIL = 52;          // 畳んだ一覧の列の幅（メインの --rail-w と同じ）
export const LIST = 320;         // 開いた一覧の列の幅
export const CONV_MIN = 360;     // 会話の列の最小の幅（これを割らないよう右の欄が縮む）
export const AUTO_MIN = 761;     // 右の欄を開いたとき一覧を自動で畳む幅（メインの脇と同じ範囲）
export const AUTO_MAX = 1150;
export const SIDE_STORE = 'pleiad-work-list';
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
 */
export function createWorkSide({ dialog, openButton, closeButton, width, duration, steps, store, relayout }) {
  let state = { folded: false, auto: false };
  let paneOpen = false, timer = 0;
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
  };
  const api = {
    /** ダイアログを開くとき。保存した状態に戻す（動きなし） */
    begin() {
      paneOpen = false;
      clearTimeout(timer);
      dialog.classList.remove('list-moving');
      state = initialState(store.get());
      dialog.classList.toggle('list-folded', state.folded);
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
    folded: () => state.folded,
    state: () => ({ ...state }),
    dispose: () => api.end(),
  };
  return api;
}

export function workDialogState(items) {
  return { ...backgroundTotals(items), waiting: items.some(item => item.waiting) };
}

/** The shared entry calls each mount at its existing startup phase. */
export function createClientWorkSupport(dependencies) {
  let workDialog;

  function mountDialog() {
    workDialog = dependencies.mountWorkDialog(dependencies.$('workDialog'), {
      openListTitle: t('dialog.work.openListTitle', { key: shortcutLabel('B') }), closeListTitle: t('dialog.work.closeListTitle', { key: shortcutLabel('B') }),
      closeList: t('dialog.work.closeList'), list: t('dialog.work.listLabel'),
    }, folded => workSide.set(folded));
  }

  let workSide;
  let narrowWork;

  function mountListSide() {
    narrowWork = matchMedia("(max-width:700px)");
    // 作業のダイアログの一覧の開け閉め（web/work-side.mjs）。ボタンの名前は ◆ の有無で替わるので、HTML の data-i18n には置かない。
    // 右の欄の幅の測り直しは filePreview（後で作る）へ。Ctrl+B はダイアログが開いている間、この一覧を開け閉めする（脇には効かない）
    workSide = createWorkSide({
      dialog: dependencies.$("workDialog"), openButton: dependencies.$("workOpenList"), closeButton: dependencies.$("workCloseList"),
      width: () => innerWidth, duration: () => motionDuration(240), steps: () => narrowWork.matches,
      store: { get: () => { try { return localStorage.getItem(SIDE_STORE); } catch { return null; } }, set: v => localStorage.setItem(SIDE_STORE, v) },
      relayout: () => { if (dependencies.filePreview.mounted() === dependencies.$("workDialog")) dependencies.filePreview.layout(); },
    });
    dependencies.$("workDialog").addEventListener("file-preview:layout", e => workSide.layout(e.detail.open));
    narrowWork.addEventListener('change', () => {
      if (dependencies.$('workDialog').open) renderBackground();
    });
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
  /**
   * scope なしは今の Chats の会話の分。scope 付き（Channels のスレッド）は、scope の会話（bot の会話）と、そこから委譲した子の会話の分。
   * scope 付きの行には owner（根の会話 = bot）を付け、一覧はその bot の見出しの下に出す。
   */
  const activityOf = scope => dependencies.activityForHost?.(scope?.hostId) ?? dependencies.state;
  function backgroundHere(scope = null) {
    const work = activityOf(scope).work ?? {};
    const ownerOf = scope ? sessionOwners(scope) : null;
    const mine = scope ? (x) => ownerOf.has(x.sessionId) : dependencies.belongsHere;
    const ownerFor = (sessionId) => (scope ? { owner: ownerOf.get(sessionId) } : {});
    const rows = (work.background ?? []).filter(mine)
      .flatMap((entry) => (entry.tasks ?? []).map((task) => ({ task, entry, ...ownerFor(entry.sessionId) })));
    for (const turn of (work.turns ?? []).filter(mine)) {
      for (const task of turn.background ?? []) {
        if (task.kind === "agent") continue;
        rows.push({ task, entry: { sessionId: turn.sessionId, backend: turn.backend }, ...ownerFor(turn.sessionId) });
      }
    }
    return rows;
  }

  /** scope の会話（根）と、そこから委譲した子孫の会話 → 根の会話。子の会話の裏のコマンドも、根の bot に寄せるため */
  function sessionOwners(scope) {
    const owners = new Map();
    const roots = [...scope.sessions()];
    for (const root of roots) owners.set(root, root);
    for (const root of roots) {
      for (const { task } of taskTree(dependencies.allTasks({ outline: true }, scope?.hostId), root)) if (task.sessionId && !owners.has(task.sessionId)) owners.set(task.sessionId, root);
    }
    return owners;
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
    if (dependencies.runtime?.conversationOnly || !dependencies.$('workDialog').open || !sessionId || dependencies.state.current !== sessionId) return;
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

  function restoreChildSubagents(items, groups) {
    if (dependencies.runtime?.conversationOnly || !dependencies.$('workDialog').open) return;
    if (narrowWork.matches && bg.narrowDetail) { childSubagents.close(); return; }
    items ??= dialogItems();
    groups ??= workListGroups(items);
    const visible = new Set(groups.flatMap(group => group.rows.map(row => row.key)));
    childSubagents.update(items.filter(item => item.source === 'task' && visible.has(item.key)));
  }

  let childTails = null;

  /** 作業の一覧の、key の行（無ければ null） */
  function workRow(key) {
    return dependencies.$('workList').querySelector(`[data-key="${CSS.escape(key)}"]`);
  }

  /**
   * 子をまだ読み切っていない親ごとに、読み込んだ最後の子の行を見張る。その行が一覧の中で画面に入ったら（巻いて見えたら）、
   * その親の次の CHILD_ROWS_PER_PARENT 件の行を読む。見えるまでは読まない
   */
  function watchChildTails(items) {
    childTails?.disconnect();
    childTails = null;
    if (typeof IntersectionObserver === 'undefined') return;
    const tails = new Map();
    for (const item of items) {
      if (item.source === 'native' && item.parentSessionId && childSubagents.remaining(item.parentSessionId)) tails.set(item.parentSessionId, item.key);
    }
    if (!tails.size) return;
    const list = dependencies.$('workList'), parents = new Map();
    const observer = new IntersectionObserver(records => {
      for (const record of records) if (record.isIntersecting && parents.has(record.target)) childSubagents.more(parents.get(record.target));
    }, { root: list });
    for (const [parent, key] of tails) {
      const row = workRow(key);
      if (row) { parents.set(row, parent); observer.observe(row); }
    }
    childTails = observer;
  }

  const accountLookup = {
    accountName: (id, bid) => {
      const lists = bid ? [dependencies.accountList?.(bid) ?? []] : (dependencies.state.backends ?? []).map(b => dependencies.accountList?.(b.id) ?? []);
      return lists.flat().find(a => a.id === id)?.name ?? null;
    },
    endpointName: id => dependencies.compatEndpoints?.get?.(id)?.name ?? null,
    hasAccounts: bid => Boolean(dependencies.capsOf?.(bid)?.accounts),
    defaultConnectionLabel: bid => dependencies.state.backends?.find(b => b.id === bid)?.defaultConnectionLabel ?? null,
  };

  let connAsked;

  /** 会話の行から、直下のネイティブサブエージェントが継ぐアカウント・接続先を引く */
  function sessionAccountFor(sessionId, agent = null, scope = null) {
    const hostId = scope?.hostId ?? (sessionId ? dependencies.conversationRows?.hostOf?.(sessionId) : null);
    const session = sessionId
      ? (dependencies.conversationRows?.find?.(sessionId, hostId) ?? dependencies.state.sessions?.find(s => s.id === sessionId) ?? null)
      : null;
    const backend = agent?.backend ?? session?.backend ?? dependencies.activeBackendId();
    const endpoint = session?.compatEndpoint || null;
    const account = endpoint ? null : (dependencies.capsOf?.(backend)?.accounts ? (session?.claudeAccount ?? '') : null);
    if (backend && ((account && !accountLookup.accountName(account, backend)) || (endpoint && !accountLookup.endpointName(endpoint)))
      && connAsked && !connAsked.has(backend)) {
      connAsked.add(backend);
      dependencies.connChoices?.load?.(backend).then(() => { if (dependencies.$('workDialog').open) renderBackground({ skipDetailRead: true }); }).catch(() => {});
    }
    return { backend, account, endpoint };
  }

  function backgroundItems(scope = null) {
    const roots = scope ? [...scope.sessions()] : [dependencies.state.current];
    const items = workItems({
      roots,
      // 全部の行をまだ読んでいない子（stub）は、骨組みの行で数える（閉じている間の入口の数・パネルの行の数）
      tasks: dependencies.allTasks({ outline: true }, scope?.hostId),
      subagents: (activityOf(scope).work?.subagents ?? []).filter(agent => agent.sessionId || (!scope && dependencies.belongsHere(agent))),
      past: [...bg.history.values()],
      commands: backgroundHere(scope).map(({ task, entry, owner }) => ({ task, entry, owner, kindLabel: KIND_SUB[task.kind] ?? KIND_SUB.other })),
      extra: bg.extra.values(),
      scoped: Boolean(scope),
      backend: dependencies.activeBackendId(),
      sessionAccount: (root, agent) => sessionAccountFor(root, agent, scope),
      hostTree: dependencies.hostTree,
      childSubagents,
      waiting: dependencies.taskWaiting,
      hostState(task, live) {
        const hostOffline = live && !dependencies.hostOnlineNow(task.host.hostId);
        return { hostOffline, hostUntil: hostOffline ? dependencies.hostUntil(task.host.hostId, task.taskId, task.updatedAt) : null };
      },
    });
    // 表示済みの行と配信された行は重ねて数えない。
    const index = dependencies.taskIndex.forScope(scope);
    for (const owner of roots) {
      const totals = index.counts?.(owner);
      if (!totals) continue;
      for (const live of [true, false]) {
        const shown = items.filter(item => item.owner === owner && item.source === 'task' && item.live === live).length;
        const count = (live ? totals.live : totals.ended) - shown;
        if (count > 0) items.push({ summary: true, group: 'agent', owner, live, count });
      }
    }
    return items;
  }

  function backgroundCounts() {
    return backgroundTotals(backgroundItems());
  }

  let workChip;

  function syncWorkEntry() {
    const items = backgroundItems();
    if (dependencies.state.current && !dependencies.state.loadingSession && !dependencies.runtime?.conversationOnly && !dependencies.isRunningHere()) {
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

  /** 作業の項目の会話のアカウント（項目が持つか、無ければタスクの記録から。ログイン中・持たないもの・別ホストは ''）。モデルの表示名はこのアカウントの一覧で引く */
  function itemAccount(item) {
    if (item?.host || item?.hostDescendant) return '';
    const stored = item?.taskId ? dependencies.taskById(item.taskId, undefined, bg.scope?.hostId) : null;
    return item?.account ?? item?.routing?.target?.account ?? stored?.account ?? stored?.routing?.target?.account ?? '';
  }

  let vocabAsked;

  /** 作業の項目に出すアカウント・接続先の名前（1 か所の解決。見る画面の言語で出す） */
  function itemAccountText(item) {
    const resolved = resolveTaskAccount(item, accountLookup);
    return formatTaskAccount(resolved, {
      cliLabel: t('conn.cliLogin'),
      unknownLabel: t('dialog.work.unknownAccount'),
    });
  }

  /** モデル・思考の強さ・アカウントの部品（一覧・詳細の見出し・委譲カードの読み上げ名で共有）。語彙がまだ無いエージェントは取りに行き、取れたら描き直す */
  function modelParts(item, { fallbackBackend = false } = {}) {
    const account = itemAccount(item);
    const vocab = dependencies.cachedVocabFor(item.backend, account, { exact: true });
    const askedKey = JSON.stringify([item.backend, account]);
    if (!vocab && item.backend && !vocabAsked.has(askedKey)) {
      vocabAsked.add(askedKey);
      const localCwd = (!item.host && !item.hostDescendant && item.taskId && dependencies.taskById(item.taskId, undefined, bg.scope?.hostId)?.cwd) || '';
      dependencies.loadVocab(item.backend, account, localCwd).then(() => { if (dependencies.$('workDialog').open) renderBackground(); }).catch(() => {});
    }
    const models = (vocab ?? dependencies.cachedVocabFor(item.backend, account))?.models ?? {};
    const rawModel = item.model ? modelDisplayName(models, item.model) : item.source === 'task' ? resolvedModel(models, '').label : '';
    const model = rawModel || (fallbackBackend ? dependencies.labelOf(item.backend) : '');
    const accountText = itemAccountText(item);
    return taskModelParts({ model, effort: item.effort || '', account: accountText });
  }

  /** モデルの表示名（アカウントを含む）。委譲カードの読み上げ名などが使う */
  function modelText(item) {
    return modelParts(item).full;
  }

  /**
   * 状態の字。弧・印で足りる状態（実行中・待機中・完了・停止）は字にしない（読み上げ名・title は印が持つ）。
   * 字を残すのは、人を待っている「承認待ち」（差し色）と「✕ 失敗」だけ
   */
  function statusText(item) {
    if (item.group === 'command') return item.kindLabel;
    if (item.waiting) return dependencies.TASK_STATUS.waiting;
    const failed = item.source === 'task' ? item.taskStatus === 'failed' : item.status === 'failed';
    // ログイン切れで失敗した委譲の子は「✕ ログイン切れ」（形と色は「✕ 失敗」と同じ）
    return failed ? (item.loginExpired ? t('timeline.result.loginExpired') : t('timeline.result.failed')) : '';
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
      // 骨組みだけの行（stub）は、モデル・アカウント・待っている指示の欄を空けておく（行の中身が届いたら描き直す）
      if (!item.stub) {
        const parts = modelParts(item);
        if (parts.full) details.push({ text: parts.full, className: 'bg-model', model: parts });
      }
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

  function requestTaskPage(more = false) {
    const roots = bg.scope ? [...bg.scope.sessions()] : [dependencies.state.current].filter(Boolean);
    const height = dependencies.$('workList').clientHeight || innerHeight * 0.75;
    const size = Math.min(CHILD_LIST_PAGE, Math.max(1, Math.floor(height / 60) + 1));
    if (more) bg.shownEnded += size;
    void dependencies.taskIndex.forScope(bg.scope).page(roots, size, more);
  }

  function workListGroups(items) {
    const summaries = items.filter(item => item.summary);
    const missing = owner => summaries.reduce((sum, item) => sum + (!owner || item.owner === owner ? item.count : 0), 0);
    if (bg.scope) return [...groupByOwner(items)].map(([owner, rows]) => {
      const who = bg.scope.group(owner);
      const { rows: visible, remaining } = visibleRows(rows.filter(item => !item.summary), bg.shownEnded);
      return { id: owner, name: who.name, logo: who.icon?.(), rows: visible.map(workListRow), more: moreWork(remaining + missing(owner)) };
    });
    items = items.filter(item => !item.summary);
    const groups = [];
    const agents = items.filter(x => x.group === 'agent');
    const active = agents.filter(x => x.rootLive ?? x.live);
    const finished = agents.filter(x => !(x.rootLive ?? x.live));
    if (active.length) groups.push({ id: 'running', name: t('dialog.work.groupRunning'), rows: active.map(workListRow) });
    if (finished.length || missing()) {
      let roots = 0;
      const rows = finished.filter(item => {
        if (!item.depth) roots++;
        return roots <= bg.shownEnded;
      });
      groups.push({ id: 'ended', name: t('dialog.work.groupEnded'), rows: rows.map(workListRow), more: moreWork(Math.max(0, roots - bg.shownEnded) + missing()) });
    }
    const commands = items.filter(x => x.group === 'command');
    if (commands.length) groups.push({ id: 'commands', name: t('dialog.work.groupCommands'), rows: commands.map(workListRow) });
    return groups;
  }

  /**
   * パネルに出している行のうち、全部の行をまだ読んでいない子（stub）を id で読む。出していない行（「さらに N 件」の先）は読まない。
   * 読めたら index が描き直す。同じ行は開いている間に 1 度だけ頼む
   */
  function fetchShownRows(items, groups) {
    const shown = new Set(groups.flatMap(group => group.rows.map(row => row.key)));
    if (bg.selected) shown.add(bg.selected);
    // running の短い行・骨組みの行は、どちらも依頼の本文を持たない。見えている行だけを id で読む
    const ids = items.filter(x => x.source === 'task' && shown.has(x.key) && !bg.asked.has(x.taskId)
      && (x.stub || typeof x.task !== 'string')).map(x => x.taskId);
    if (!ids.length) return;
    for (const id of ids) bg.asked.add(id);
    const roots = bg.scope ? [...bg.scope.sessions()] : [dependencies.state.current].filter(Boolean);
    for (let offset = 0; offset < ids.length; offset += CHILD_LIST_PAGE) {
      void dependencies.taskIndex.forScope(bg.scope).fetch(ids.slice(offset, offset + CHILD_LIST_PAGE), { roots }).catch(() => {});
    }
  }

  /** 一覧を更新し、選択が変わったときに詳細を読み直す。 */
  function renderBackground({ skipDetailRead = false } = {}) {
    const all = dialogItems();
    const items = all.filter(item => !item.summary);
    if (!items.some(x => x.key === bg.selected) && !(bg.view?.item.group === 'command' && bg.view.key === bg.selected)) bg.selected = items[0]?.key ?? null;
    const { live, ended, waiting } = workDialogState(all);
    workDialog.setWaiting(waiting);
    dependencies.$('workCount').textContent = t('dialog.work.count', { live, ended });
    const groups = workListGroups(all);
    fetchShownRows(items, groups);
    paintWorkList({ groups, selected: bg.selected, empty: t('dialog.work.none'),
      select: selectBackground, showMore: () => { requestTaskPage(true); renderBackground(); } });
    dependencies.$('workSplit').classList.toggle('showing', bg.narrowDetail && Boolean(bg.selected));
    restoreChildSubagents(items, groups);
    watchChildTails(items);
    if (narrowWork.matches && !bg.narrowDetail) {
      if (bg.view || dependencies.$('workBody').dataset.paneKind) dependencies.openDetail(null);
      return;
    }
    let item = items.find(x => x.key === bg.selected) ?? null;
    // Keep an open command's last output when it leaves the running list.
    if (!item && bg.view?.item.group === 'command' && bg.view.key === bg.selected) item = { ...bg.view.item, live: false };
    // 全部の行をまだ読んでいない子は、行が届いてから詳細を開く（届いたら index が描き直す）
    if (item?.stub) return;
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
    bg.press = { from: 'list', at: performance.now() };
    renderBackground();
    bg.press = null;
  }

  /**
   * ダイアログを開く。key を渡すとその項目を選んだ状態で開く（会話の中のカードから）。
   * press: 押した入口と時刻（{ from: card | tool, at }。開いて最新が見えるまでの印に載る。web/history-open.mjs）。
   * 渡さなければ、スレッドの中（scope あり）・作業の一覧（key なし）・ほか（承認・ToDo・外から）
   */
  function openWork(key, scope = null, press = null) {
    bg.press = { from: press?.from ?? (scope ? 'thread' : typeof key === 'string' ? 'other' : 'list'), at: press?.at ?? performance.now() };
    bg.scope = scope;
    bg.shownEnded = 10;
    bg.asked.clear();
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
    workDialog.open();
    restorePastSubagents(dependencies.state.current);
    dependencies.refreshTaskChromeWindows();
    renderBackground();
    bg.press = null;
    // 閉じている間に始まって終わった子孫の委譲も一覧に出すため、見えている会話（今の会話か、範囲の会話）の委譲の木だけを読み直す。
    // 中身（発言）は読まない。木は会話ごとに覚えていて、配信・つなぎ直しで古くなった会話の分だけが実際に取りに行く
    requestTaskPage();
    if (typeof key !== 'string') dependencies.$('workList').scrollTop = 0;
    else workRow(key)?.scrollIntoView({ block: 'nearest' });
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
    const canOpenHost = item.source === 'task' && item.host && !remoteBridge(window) && item.remoteSessionId;
    const canStop = command && item.live !== false && (item.entry.capabilities ?? dependencies.capsOf(item.entry.backend)).stopBackground;
    const stop = canStop ? {
      label: t('dialog.work.stopLabel', { name: item.task.label || item.task.id }),
      text: t('dialog.work.stop'),
      run: button => dependencies.stopBackground(button, item.entry.sessionId, item.task),
    } : null;
    const parts = agent ? modelParts(item, { fallbackBackend: true }) : null;
    presentWorkDetailHead({
      title: item.title, request: item.request ?? item.title, command, mark: markOf(item),
      host: agent && item.host ? dependencies.hostMark(item.host) : null,
      model: agent ? { label: parts.full, parts, logo: backendLogo(item.backend, dependencies.labelOf(item.backend)) } : null,
      status: statusText(item), waiting: Boolean(item.waiting),
      elapsed: item.hostOffline ? (item.hostUntil ? t('dialog.work.hostOfflineUntil', { time: dependencies.clockOf(item.hostUntil) }) : t('dialog.work.hostOfflineThread')) : elapsedText(item),
      backLabel: t('dialog.work.backToList'),
      back: () => { bg.narrowDetail = false; renderBackground(); },
      entries: workDetailEntries, remote: canOpenHost ? { label: desktopBridge(window) ? t('timeline.delegate.openChild') : t('dialog.work.openOnHost'), open: () => dependencies.openOnHost(item) } : null, stop,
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
    const activity = activityOf(bg.scope);
    const live = (task) => dependencies.TASK_LIVE.has(task.status);
    dependencies.workComposer.setStop(workStop({
      item,
      running: Boolean(id) && activity.runningIds.has(id),
      approval: Boolean(id) && [...dependencies.state.waitingCards.values()].some((p) => (p.blocking ?? !p.detached) && p.sessionId === id),
      grandchild: Boolean(id) && dependencies.allTasks(undefined, bg.scope?.hostId).some((task) => task.parentSessionId === id && live(task)),
      stopping: Boolean(id) && activity.stopping.has(id),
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
    bg = { scope: null, selected: null, extra: new Map(), history: new Map(), finding: new Set(), notFound: new Set(), view: null, narrowDetail: false, shownEnded: 10, press: null, asked: new Set() };
    childSubagents = createChildSubagentIndex({
      subagentPages: dependencies.conversationSupport.subagentPages,
      changed: () => {
        syncWorkEntry();
        if (dependencies.$('workDialog').open) renderBackground();
      },
    });
    workChip = createBackgroundChip(dependencies.$('workEntryButton'));
    dependencies.$('workEntryButton').onclick = () => openWork();
    vocabAsked = new Set();
    connAsked = new Set();
    paintWorkList = dependencies.createWorkListPresentation(dependencies.$('workList'));
    presentWorkDetailHead = dependencies.createWorkDetailHeadPresentation(dependencies.$('workHead'));
    workDetailEntries = ['workTocEntry', 'workBrowserEntry', 'workMore'].map(dependencies.$);
    return { bg, childSubagents };
  }

  async function openFromCard(card, button) {
    const ctx = dependencies.cardCtx.get(card) ?? null, scope = ctx?.scope ?? null;
    const at = performance.now();   // 押した時刻（道具のカードは子を探す往復の分も、開く待ちに入れる）
    if (card.dataset.taskId) {
      const id = card.dataset.taskId, key = `t:${id}`;
      // 読み足した本文の札は、委譲一覧の初回の範囲にないことがある。
      // 一覧の先頭に選択が移る前に、押された子だけを取得する。
      const hasTask = () => backgroundItems(scope).some(item => item.key === key);
      if (!hasTask()) {
        const owner = ctx?.sessionId ?? dependencies.state.current;
        button.disabled = true;
        try {
          await dependencies.taskIndex.forScope(scope).fetch([id], { roots: [owner] });
          if (!hasTask()) throw new Error(t('dialog.work.notFound'));
        } catch (e) {
          dependencies.cardNote(card, t('dialog.work.openFailed', { error: e.message }));
          return;
        } finally { button.disabled = false; }
        if (!card.isConnected || card.dataset.taskId !== id) return;
      }
      return openWork(key, scope, { from: 'card', at });
    }
    const toolId = card.dataset.id;
    const live = backgroundItems(scope).find(x => x.origin === toolId);
    if (live) return openWork(live.key, scope, { from: 'tool', at });
    const sessionId = ctx?.sessionId ?? dependencies.state.current;
    button.disabled = true;
    try {
      const { agentId, status, startedAt, endedAt } = await dependencies.conversationSupport.findSubagent(sessionId, toolId);
      if (!agentId) throw new Error(t('dialog.work.notFound'));
      const key = `a:${sessionId}:${agentId}`;
      const title = card.dataset.bgTitle;
      const backend = ctx?.backend ?? dependencies.activeBackendId();
      const parentTask = dependencies.allTasks({ outline: true }, scope?.hostId).find(row => row.sessionId === sessionId);
      const inherited = parentTask && !parentTask.stub ? inheritTaskAccount(parentTask) : sessionAccountFor(sessionId, { backend }, scope);
      bg.extra.set(key, { key, group: 'agent', source: 'native', title: title || agentId, backend, model: null, effort: null,
        ...inherited,
        status: status ?? (card.classList.contains('tc-fail') ? 'failed' : 'completed'), live: status === 'running', extra: true,
        startedAt: startedAt ?? null, endedAt: endedAt ?? null, origin: toolId, parentId: sessionId, agentId });
      openWork(key, scope, { from: 'tool', at });
    } catch (e) { dependencies.cardNote(card, t('dialog.work.openFailed', { error: e.message })); }
    finally { button.disabled = false; }
  }

  function bindDialogClose() {
    dependencies.$('workDialog').addEventListener('close', () => {
      // close は次の子を開いた後にも届く。新しい表示は破棄しない。
      if (dependencies.$('workDialog').open) return;
      dependencies.disposeModalChild();
      dependencies.workComposer?.hide();
      workSide.end();
      childSubagents.close();
      childTails?.disconnect();
      childTails = null;
      bg.view?.command?.dispose();
      clearTimeout(bg.view?.commandTimer);
      bg.view?.follow?.cancel();
      dependencies.flushDetailSettled(bg.view);
      bg.view = null;
      bg.extra.clear();
      bg.scope = null;
      dependencies.modalToc.reset();
      dependencies.closeModalPane();
      delete dependencies.$('workBody').dataset.paneKind;
      dependencies.syncModalWatch();
    });
  }

  let sessionTodo;

  function mountTodo() {
    // 会話の ToDo（承認済み 2026-11-19。web/session-todo.mjs）。PC は頭の ToDo の入口、700px 以下は ⋮ のメニューの先頭から開く。
    // 成果物はファイルのリンクと同じ開き方（ファイル・フォルダーは Pleiad のページ、URL は既定のブラウザー）。右クリックはファイルのメニュー
    sessionTodo = createSessionTodo({
      mountControls: dependencies.mountTodoControls, mountRow: dependencies.mountTodoRow, createMenu: dependencies.createTodoMenu, mountCanvas: dependencies.mountTodoCanvas, mountTabs: dependencies.mountTodoTabs, mountPage: dependencies.mountTodoPage, mountEdges: dependencies.mountTodoEdges, mountMap: dependencies.mountTodoMap, mountStack: dependencies.mountTodoStack,
      items: { get: () => dependencies.uiStore.getState().todoItems, set: todoItems => dependencies.uiStore.setState({ todoItems }) },
      host: document.querySelector('body > main'), header: document.querySelector('body > main > header.top'), entry: dependencies.$('todoEntry'), narrow: dependencies.navNarrow,
      moreButton: dependencies.$('sessionMore'), invoke: dependencies.conversationSupport.invoke, invokeFor: dependencies.conversationSupport.invokeFor, login: dependencies.conversationSupport.plusLogin, notify, labelOf: dependencies.labelOf, logo: (backend) => backendLogo(backend, ''),
      presentEntry: patch => dependencies.updateHeaderEntry('todo', patch),
      waitMark: sessionId => todoWaitShown(activityOf(null), sessionId),
      openTask: taskId => { sessionTodo.close(); openWork(`t:${taskId}`); },
      // ◆ 会話で答える: 項目に開いた文字の質問（あなた待ち）があれば、入力欄の上の一覧の行と同じに、質問した発言のリンクをその場所の入力欄へ入れる
      // （web/ui/composer/waits-hub.mjs の answerTodo）。無ければ項目を作った会話（無ければ今の会話）の入力欄へ
      answer: (item) => {
        if (dependencies.answerTodoWait?.(item.id)) return;
        const sid = item.origin?.sessionId;
        // 項目を作った会話は、開いている会話と同じホストのもの
        const host = dependencies.conversationRows.hostOf(dependencies.state.current);
        if (sid && sid !== dependencies.state.current && dependencies.conversationRows.find(sid, host)) dependencies.select(sid, host ? { hostId: host } : undefined);
        dependencies.$('prompt').focus({ preventScroll: true });
      },
      openSession: sessionId => dependencies.select(sessionId),
      sessionTitle: (sessionId) => {
        const host = dependencies.conversationRows.hostOf(dependencies.state.current);
        return originTitle(host ? { sessions: [dependencies.conversationRows.find(sessionId, host)].filter(Boolean) } : dependencies.state, sessionId);
      },
      openLink: (link) => (link.kind === 'url' ? openExternalLink(link.url) : dependencies.filePreview.open({ path: link.path, line: null }, null)),
      linkMenu: (x, y, link, missing) => dependencies.filePreview.menu(x, y, { path: link.path, kind: link.kind === 'dir' ? 'directory' : 'file', sessionId: dependencies.state.current, missing }),
      onChange: () => dependencies.paintMoreEntry(),
    });
    return { sessionTodo };
  }

  function connectionsChanged(backend = null) {
    if (backend) connAsked?.delete(backend);
    else connAsked?.clear();
    if (!dependencies.$('workDialog')?.open) return;
    const targets = backend ? [backend] : [...new Set(dialogItems().map(item => item.backend).filter(Boolean))];
    void Promise.all(targets.map(bid => Promise.resolve(dependencies.connChoices?.load?.(bid)).catch(() => {}))).then(() => {
      if (dependencies.$('workDialog')?.open) renderBackground({ skipDetailRead: true });
    });
  }

  return {
    mountDialog, mountListSide, backgroundHere, timeOf, restorePastSubagents,
    restoreChildSubagents, backgroundItems, backgroundCounts, syncWorkEntry, itemAccount,
    modelText, clockText, elapsedText, markOf, renderBackground, openWork, paintDetailHead,
    syncWorkStop, mountWorkList, openFromCard, bindDialogClose, mountTodo, connectionsChanged,
  };
}
