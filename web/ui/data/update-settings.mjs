import { createStore } from 'zustand/vanilla';
import { fmt, t } from '../../i18n.mjs';

/** @typedef {{ version?: string, phase: string, enabled?: boolean, store?: boolean, error?: string,
 * lastChecked?: string, target?: string, progress?: number,
 * channel?: string, releases?: object[], notice?: boolean, previousVersion?: string, notes?: string,
 * blockers?: UpdateBlocker[], serverSwitch?: ServerSwitch | null }} State */
/** 更新を断ったときに止めていた会話（サーバーの update-lock の sessions を desktop/main.cjs が載せる。docs/specs/host.md） @typedef {{ sessionId: string, title?: string }} UpdateBlocker */
/**
 * サーバーが本体と違う版のまま、切り替えが待っている・止まっているときの知らせ（desktop/switch.cjs の pendingNotice を desktop/main.cjs が載せる）。
 * 切り替えが要らない・終わっているときは載らない（null）。state: waiting（update-lock を断られて自動でやり直し待ち）・held・incompatible・failed・done（前の版で動いている）
 * @typedef {{ state: string, reason?: string | null, blockers?: UpdateBlocker[], nextRetryAt?: number | null, retryable?: boolean }} ServerSwitch
 */
/** @typedef {{ version?: string, releases?: object[] }} ReleaseInfo */
/** @typedef {{ channel: string }} Preferences */

/**
 * Owns the desktop updater and notices for the lifetime of the window.
 * @param {{
 * desktop?: { update?: (action: string, value?: string | Preferences) => Promise<State>, onUpdate?: (listen: (state: State) => void) => (() => void) },
 * remote?: boolean,
 * releaseInfoUrl?: URL | string,
 * fullReleaseInfoUrl?: URL | string,
 * open: () => void,
 * lock: (applying: boolean) => void,
 * hasUpdate: (available: boolean) => void,
 * focusSettings: () => void,
 * presentNotices: (value: import('../conversation-support/UpdateNotices').UpdateNoticesProps) => void,
 * openConversation?: (sessionId: string) => void,
 * rowsPrivacy: { openLink: (url: string) => void, shown: (destinations: string[]) => Promise<unknown> },
 * }} options
 */
export function createUpdateSettings({ desktop, remote = false, releaseInfoUrl = './release-info.json', fullReleaseInfoUrl, open, lock, hasUpdate, focusSettings, presentNotices, openConversation, rowsPrivacy }) {
  const store = createStore(() => ({
    info: /** @type {ReleaseInfo | null} */ (null),
    state: /** @type {State | null} */ (null),
    // failedAction: failure を出した操作（'install' のときだけ、更新を止めている会話 state.blockers を断りの文に添える）
    busy: false, installing: false, failure: '', failedAction: '', notesRequest: 0,
    // 今更新すると引き継げない、動いている会話（running のターンの updateStops。setRunningTurns が置く）。更新の促しと入れるボタンのそばに印で出す
    stops: { count: 0, truncated: 0 },
  }));
  const deferred = new Set();
  let shownNotice;
  let rowsTargets = [];
  let rowsDisplayed = [];
  const rowsSeen = new Set();      // 案内が画面に見えた行き先
  const rowsWritten = new Set();   // そのうち、見えた記録を保存できた行き先
  let rowsWriting = false;
  const rowsDismissed = new Set();
  const rowsKindOf = targets => (targets.includes('relay') ? (targets.length > 1 ? 'Both' : 'Relay') : 'Plus');
  const sameRows = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
  let pageOpen = false;
  let disposed = false;
  let eventVersion = 0;
  const readFlag = key => { try { return sessionStorage.getItem(key); } catch { return null; } };
  const writeFlag = (key, value) => { try { sessionStorage.setItem(key, value); } catch {} };
  const isApplying = () => store.getState().installing || store.getState().state?.phase === 'installing';
  const noticeKey = state => `${state.target}:${state.phase}`;
  const onView = () => open();
  function onNotes() {
    store.setState(({ notesRequest }) => ({ notesRequest: notesRequest + 1 }));
    open();
    void action('dismiss');
  }
  function onLater() {
    const { state } = store.getState();
    if (!state) return;
    const key = noticeKey(state);
    deferred.add(key);
    writeFlag(`pleiad-update-deferred:${key}`, 'yes');
    publish();
    focusSettings();
  }
  function onRowsShown() {
    for (const destination of rowsDisplayed) rowsSeen.add(destination);
    publish();
    void writeRowsSeen();
  }
  /** 見えた記録を保存する。失敗したら、つなぎ直した時（setRowsNotice）にやり直す */
  async function writeRowsSeen() {
    if (rowsWriting) return;
    rowsWriting = true;
    try {
      for (let rest; (rest = [...rowsSeen].filter(destination => !rowsWritten.has(destination))).length;) {
        await rowsPrivacy.shown(rest);
        for (const destination of rest) rowsWritten.add(destination);
      }
    } catch { /* 切れている */ }
    rowsWriting = false;
  }
  function publish() {
    const { state, installing, stops } = store.getState();
    if (!state || disposed) return;
    const { applying, downloading, progressing, progress, stage } = updateProgress(state, installing, t);
    lock(applying);
    hasUpdate(['available', 'downloaded'].includes(state.phase));
    const show = Boolean(state.notice && (shownNotice === state.version || readFlag('pleiad-update-notice') !== state.version));
    if (show) { shownNotice = state.version; writeFlag('pleiad-update-notice', state.version); }
    const ready = state.phase === 'downloaded';
    const key = noticeKey(state);
    const postponed = deferred.has(key) || readFlag(`pleiad-update-deferred:${key}`) === 'yes';
    const visible = !pageOpen && state.enabled && Boolean(state.target)
      && (progressing || (!postponed && ready));
    const text = progressing ? `Pleiad ${state.target} · ${stage}`
      : ready ? t('updates.promptReady', { target: state.target }) : t('updates.promptAvailable', { target: state.target });
    // i18n-dynamic: rowsPrivacy.text
    const rowsFresh = rowsTargets.filter(destination => !rowsDismissed.has(destination));
    if (!rowsDisplayed.length && !show && !visible && rowsFresh.length) rowsDisplayed = [...rowsFresh];
    else if (rowsDisplayed.length) {
      const additions = rowsFresh.filter(destination => !rowsDisplayed.includes(destination));
      if (additions.length) rowsDisplayed = [...rowsDisplayed, ...additions];
    }
    const rowsPending = rowsDisplayed.length
      ? { targets: [...rowsDisplayed], kind: rowsKindOf(rowsDisplayed) }
      : null;
    presentNotices({
      notice: { visible: show, text: t('updates.updated', { version: state.version }), notesLabel: t('app.update.viewNotes'), dismissLabel: t('app.update.dismiss') },
      rows: { visible: Boolean(rowsPending), unseen: rowsDisplayed.some(destination => !rowsSeen.has(destination)), text: t(`rowsPrivacy.text${rowsPending?.kind ?? 'Plus'}`), linkLabel: t('rowsPrivacy.link'), dismissLabel: t('rowsPrivacy.dismiss') },
      prompt: { visible: Boolean(visible), text, stage: progressing ? stage : t('app.update.progress'),
        progress: downloading && !applying ? progress : null, progressing, applying,
        stops: progressing ? '' : updateStopsLabel(stops),
        viewLabel: t('app.update.view'), laterLabel: t('app.update.later') },
      onNotes, onDismiss: () => action('dismiss'), onView, onLater,
      onRowsLink: () => rowsPrivacy.openLink(t('rowsPrivacy.url')),
      onRowsDismiss: () => {
        onRowsShown();
        for (const destination of rowsPending?.targets ?? []) rowsDismissed.add(destination);
        rowsDisplayed = [];
        publish();
      },
      onRowsShown,
    });
  }
  /** @param {State} state */
  function receive(state) {
    const old = store.getState().state;
    store.setState({ state: state.releases === undefined && old ? { ...state, releases: old.releases } : state });
    publish();
  }
  /** @param {string} name @param {string | Preferences} [value] */
  async function action(name, value) {
    const { busy, state } = store.getState();
    if (busy || !desktop?.update || disposed) return;
    const at = eventVersion;
    store.setState({ busy: true, failure: '', failedAction: '', installing: name === 'install' });
    publish();
    try {
      const next = await desktop.update(name, name === 'install' ? state?.target : value);
      if (!disposed && at === eventVersion) receive(next);
    } catch (error) {
      if (!disposed) store.setState({ failure: String(error.message).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), failedAction: name });
    } finally {
      if (!disposed) { store.setState({ busy: false, installing: false }); publish(); }
    }
  }
  const unsubscribe = desktop?.onUpdate?.(state => { eventVersion++; receive(state); });
  const stopped = new AbortController();
  const initial = eventVersion;
  void (async () => {
    try {
      const response = await fetch(releaseInfoUrl, { signal: stopped.signal });
      if (!response.ok) throw new Error(t('updates.notesFailed'));
      const info = await response.json();
      if (!disposed) store.setState({ info });
    } catch (error) {
      if (!disposed) store.setState({ failure: error.message });
    }
    if (disposed || eventVersion !== initial) return;
    const unavailable = { version: store.getState().info?.version ?? '', phase: 'unavailable', enabled: false };
    try {
      const state = desktop?.update ? await desktop.update('status') : unavailable;
      if (!disposed && eventVersion === initial) receive(state);
    } catch (error) {
      if (!disposed && eventVersion === initial) {
        store.setState(({ failure }) => ({ failure: failure || error.message }));
        receive(unavailable);
      }
    }
  })();
  let fullNotesPromise = null;
  /** 設定を開いたときだけ、全部のリリースノートを読み替える。起動で読む小さい一覧が取れていれば、失敗しても画面はそのまま使える */
  function loadFullNotes() {
    if (!fullReleaseInfoUrl || disposed) return Promise.resolve();
    fullNotesPromise ??= (async () => {
      try {
        const response = await fetch(fullReleaseInfoUrl, { signal: stopped.signal });
        if (!response.ok) throw new Error(t('updates.notesFailed'));
        const info = await response.json();
        if (!disposed) store.setState({ info });
      } catch {
        fullNotesPromise = null;
      }
    })();
    return fullNotesPromise;
  }
  let displayedNotes = 0;
  return {
    getSnapshot: store.getState, subscribe: store.subscribe, action, loadFullNotes,
    /** 更新を止めている会話を開く（題名の一覧から）。開く口が無い画面では何もしない @param {string} sessionId */
    openConversation(sessionId) { if (sessionId && !disposed) openConversation?.(sessionId); },
    get applying() { return isApplying(); },
    get remote() { return remote && !desktop?.update; },
    get desktop() { return Boolean(desktop?.update); },
    /** @param {boolean} visible */
    setPageOpen(visible) { if (pageOpen !== visible) { pageOpen = visible; publish(); } },
    /** プライバシー改定の案内が要る行き先（remoteStatus.rowsNotice.destinations）。空なら出さない。つなぎ直すたびにも呼ばれる @param {string[]} destinations */
    setRowsNotice(destinations) {
      const next = [...new Set((Array.isArray(destinations) ? destinations : []).filter(x => typeof x === 'string' && x))];
      void writeRowsSeen();
      if (sameRows(next, rowsTargets)) return;
      rowsTargets = next;
      publish();
    },
    /** running のターン（core/server.mjs の runningWork の turns）を受け、今更新すると引き継げない会話の数を置く（web/work-status.mjs の applyRunning が呼ぶ） @param {object[]} turns */
    setRunningTurns(turns, serverStops = null) {
      const next = updateStopsOf(turns, serverStops);
      const { stops } = store.getState();
      if (next.count === stops.count && next.truncated === stops.truncated && JSON.stringify(next.reasons ?? []) === JSON.stringify(stops.reasons ?? [])) return;
      store.setState({ stops: next });
      publish();
    },
    /** @param {number} request */
    consumeNotesRequest(request) {
      if (request <= displayedNotes) return false;
      displayedNotes = request;
      return true;
    },
    dispose() { disposed = true; stopped.abort(); unsubscribe?.(); },
  };
}

/**
 * running のターンのうち、今更新すると新しいサーバーへ引き継げないもの（サーバーが updateStops に理由を置く。docs/specs/host.md）。
 * truncated は、長いターンの記録が保持役の上限を超えて引き継げない数
 * @param {object[] | undefined} turns
 */
export function updateStopsOf(turns, serverStops = null) {
  if (serverStops && typeof serverStops === 'object' && Array.isArray(serverStops.reasons)) {
    return { count: Number(serverStops.count) || 0, truncated: Number(serverStops.truncated) || 0, reasons: serverStops.reasons };
  }
  const list = (Array.isArray(turns) ? turns : []).filter(turn => turn?.updateStops);
  return { count: list.length, truncated: list.filter(turn => turn.updateStops === 'truncated').length, reasons: [] };
}

/**
 * 更新の印に添える説明（title と aria-label）。引き継げない会話が無ければ空。記録の欠けを先に言う（ターンが終わるまで待つしかない）
 * @param {{ count: number, truncated: number }} stops
 */
export function updateStopsLabel(stops) {
  if (!stops?.count) return '';
  // i18n-dynamic: updates.stops
  const keys = { truncated: 'updates.stopsTruncated', nonResumable: 'updates.stopsTurns', turns: 'updates.stopsTurns',
    approvals: 'updates.stopsApprovals', delegation: 'updates.stopsDelegation', background: 'updates.stopsBackground' };
  const reasonLabels = (Array.isArray(stops.reasons) ? stops.reasons : []).map(reason => {
    const key = keys[reason?.id];
    return key ? t(key, { count: Number(reason.count) || (Array.isArray(reason.sessionIds) ? reason.sessionIds.length : stops.count) }) : '';
  }).filter(Boolean);
  if (reasonLabels.length) return [...new Set(reasonLabels)].join(' / ');
  return stops.truncated ? t('updates.stopsTruncated', { count: stops.truncated }) : t('updates.stopsTurns', { count: stops.count });
}

/**
 * 設定の「更新」に出す、サーバーの切り替えの待ちの文。本体とサーバーの版が違うあいだ、「最新バージョンです」と出さないために使う。
 * 切り替えが待っていなければ null
 * @param {ServerSwitch | null | undefined} pending
 * @param {import('../frame/types').Translate} translate
 * @param {{ time: (when: number) => string }} [format]
 */
export function updateSwitchNotice(pending, translate, format = fmt) {
  if (!pending || typeof pending.state !== 'string') return null;
  const state = ['waiting', 'held', 'incompatible', 'failed', 'done'].includes(pending.state) ? pending.state : 'waiting';
  const detail = String(pending.reason ?? '').trim();
  // i18n-dynamic: updates.switch.
  const status = translate(`updates.switch.${state}`, { reason: detail ? translate('updates.switch.reason', { reason: detail }) : '' });
  const next = state === 'waiting' && Number.isFinite(pending.nextRetryAt) ? format.time(/** @type {number} */ (pending.nextRetryAt)) : '';
  const note = next ? translate('updates.switch.next', { when: next }) : translate('updates.switch.hint');
  const blockers = (Array.isArray(pending.blockers) ? pending.blockers : []).filter(blocker => blocker?.sessionId);
  return { status, note, blockers, retryable: pending.retryable === true };
}

/** @param {State} state @param {boolean} installing @param {import('../frame/types').Translate} translate */
export function updateProgress(state, installing, translate) {
  // i18n-dynamic: ui:updates.stage.
  const applying = installing || state.phase === 'installing';
  const downloading = state.phase === 'downloading';
  const progress = typeof state.progress === 'number' && Number.isFinite(state.progress)
    ? Math.max(0, Math.min(100, Math.round(state.progress))) : null;
  const stage = applying ? (state.phase === 'installing' ? translate('updates.stage.installing') : translate('updates.stage.saving'))
    : progress === null ? translate('updates.stage.downloading') : translate('updates.stage.downloadingPercent', { percent: progress });
  return { applying, downloading, progressing: applying || downloading, progress, stage };
}
