// チャットの入力欄の作業場所（チップとポップ）のデータ側。メインのホスト・子にも許すホスト・ホストごとのフォルダーを持ち、
// ポップ（web/ui/composer/WorkspacePlacePop.tsx）に渡す形（place）と、選んだときの連動（メインの変更）を返す。画面は持たない。
//   - ホストの状態は web/host-connection.mjs の口（hostConnection(hostId).state）だけを見る
//   - 状態は会話 ID ごとに分ける。会話が変わったら未確定の選択を捨て、その会話のサーバーの値が届くまでチェックを操作できないようにする
//   - 新しい会話は []（0 台）で始め、会話の作成直後・最初の送信の前に sessions.setChildHosts で保存する
//   - 既存の会話の null（一覧なし = 従来どおり制限なし）は [] や「今あるホスト全部」と混ぜず、別の表示にする
//   - 古いホスト（hostCapabilities.features.childHosts が無い）では黙ってチェックを付けず、保存できない旨を画面に出す
import { t } from './i18n.mjs';
import { workspaceHosts, changeMain, placeLabel, defaultMainHost, hostStatusText } from './workspace-hosts.mjs';
import { baseName } from './path-names.mjs';

/**
 * @param {object} o
 * @param {() => { id: string, name?: string }} o.localHost 手元のホスト
 * @param {() => Record<string, { name?: string, online?: boolean }> | null} [o.remoteHosts] 委譲でつないでいるホスト
 * @param {() => readonly object[] | null} [o.plusHosts] Plus のホストの一覧
 * @param {boolean} [o.browser] ブラウザー版では一覧から PC に接続を頼める
 * @param {{ hostConnection: (hostId: string) => any, hostStateIfOpen?: (hostId: string) => string | undefined, hasTransport?: (hostId: string) => boolean }} o.connections
 * @param {() => string} [o.ownHostId] 手元のホストの実 ID（別ホストと childHosts をやり取りするとき、自分の ID を除く・足すのに使う）
 * @param {(hostId: string) => boolean} [o.canOpen] そのホストをメインとして開けるか。既定は手元と、口が ready（または起こせる cloud-stopped）のホスト
 * @param {() => boolean} [o.mainFixed] 会話が始まっていて、メインのホストを変えられないか（最初の実行まで false。どのホストにある会話でも true）
 * @param {(sessionId: string) => string | null} [o.sessionHost] 既にある会話のホスト。知らない会話は null。既存の会話のメインはここから毎回求める
 * @param {() => string} o.getCwd 今の作業場所
 * @param {(path: string) => void} o.setCwd 作業場所を変える（次のターンから適用）
 * @param {(hostId: string, path: string) => void} [o.onDraftMainChange] 下書きのメイン変更を通知する。ホームが未取得ならパスは空
 * @param {() => { value: string }[]} [o.recent] 手元の最近のフォルダー
 * @param {() => string} [o.sessionId] 今の会話（まだ無ければ ''）
 * @param {() => readonly string[]} [o.getDraftChildHosts] 新しい会話の下書きに選んだ「子にも許可」を読む
 * @param {(hosts: string[]) => void} [o.setDraftChildHosts] 新しい会話の下書きに選んだ「子にも許可」を書く
 * @param {() => void} o.repaint チップとポップの描き直し
 * @param {() => import('./workspace-hosts.mjs').WorkspaceHosts | null} [o.workspace] 組織のワークスペースのホスト（デスクトップの組織だけ。web/workspace-host-gate.mjs）。
 *   あれば、組織につないでいないホストを使えない行にし、新しい会話の既定を組織のホストにする（無ければ未選択）
 */
/** 最後に新しい会話を作ったメインのホスト（この PC なら覚えない）。新しい会話の既定にする。端末ごと（localStorage） */
const LAST_MAIN_KEY = 'pleiad-last-main-host';
const storedLastMain = {
  get() { try { return globalThis.localStorage?.getItem(LAST_MAIN_KEY) || null; } catch { return null; } },
  set(hostId) {
    try {
      if (hostId) globalThis.localStorage?.setItem(LAST_MAIN_KEY, hostId);
      else globalThis.localStorage?.removeItem(LAST_MAIN_KEY);
    } catch { /* 保存できない端末では覚えない */ }
  },
};

export function createWorkspacePlace({
  localHost,
  ownHostId = () => '',
  remoteHosts = () => null,
  plusHosts = () => null,
  browser = false,
  connections,
  canOpen,
  mainFixed = () => false,
  sessionHost = () => null,
  getCwd,
  setCwd,
  onDraftMainChange,
  recent = () => [],
  recentOn = () => [],
  lastMain = storedLastMain,
  sessionId = () => '',
  getDraftChildHosts,
  setDraftChildHosts,
  repaint,
  workspace = () => null,
}) {
  /** 新しい会話（まだ ID が無い間）の選択。getDraftChildHosts が渡されればそちら（state.draft）を正本にする */
  let draftChosenMain = null;
  // 接続・許可を待っている間の選択 { id, workspaceId, asked }。待ちが実らず終わったときは、理由を failedMain { id, state } に残して一覧に出す
  let pendingMain = null;
  let failedMain = null;
  let draftChildHosts = [];
  const readDraftChildren = () => {
    const raw = getDraftChildHosts ? getDraftChildHosts() : draftChildHosts;
    return Array.isArray(raw) ? [...raw] : [];
  };
  const writeDraftChildren = (next) => {
    const copy = [...next];
    if (setDraftChildHosts) setDraftChildHosts(copy);
    else draftChildHosts = copy;
  };

  /** 会話 ID ごとの状態。会話が変わったら前の会話の未確定の選択を捨て、次に開いたときはサーバーの最新値を取り直す */
  const entries = new Map();
  let activeSid = '';
  const createEntry = () => ({
    chosenMain: null,
    status: 'idle',        // 'idle' | 'loading' | 'loaded' | 'error'
    serverHosts: undefined, // undefined: 未読込 / null: 一覧なし（制限なし） / string[]: 明示の一覧
    hosts: undefined,
    saveFailed: false,
    stale: false,
    needsRefresh: false,
    initialPending: null,
    initialError: null,
    initialReported: false,
    loadSeq: 0,
    saveSeq: 0,
    saving: false,
    saveChain: Promise.resolve(),
  });
  const getOrCreateEntry = (sid) => {
    let entry = entries.get(sid);
    if (!entry) { entry = createEntry(); entries.set(sid, entry); }
    return entry;
  };

  /** ホストごとに最後に使ったフォルダー（メインを戻したとき、そのホストの先頭に戻す） */
  const lastFolder = new Map();
  const watched = new Set();

  const isLocalId = (hostId) => hostId !== '' && hostId === localHost().id;
  const hasTransport = (hostId) => Boolean(hostId) && (isLocalId(hostId) || Boolean(connections.hasTransport?.(hostId)));
  const resolveOwnId = () => {
    const own = typeof ownHostId === 'function' ? ownHostId() : ownHostId;
    if (own) return own;
    const id = localHost().id;
    return id ? connections.hostConnection(id)?.capabilities?.hostId ?? '' : '';
  };

  /** 画面上のホスト ID の一覧から、送り先 main のホストから見て要らないもの（main 自身・自分）を除く */
  function toHostIds(list, main, connection) {
    const own = resolveOwnId();
    const remoteSelf = connection?.capabilities?.hostId || '';
    const out = [];
    const seen = new Set();
    for (const id of list) {
      if (typeof id !== 'string' || !id) continue;
      if (isLocalId(main)) {
        if (isLocalId(id) || (own && id === own)) continue;
      } else if (id === main || (remoteSelf && id === remoteSelf)) continue;
      if (!seen.has(id)) { seen.add(id); out.push(id); }
    }
    return out;
  }

  /** メインのホストが返した「子にも許可」から、画面の一覧に要らないもの（main 自身・自分）を除く */
  function fromHostIds(raw, main, connection) {
    if (raw == null) return null;
    const own = resolveOwnId();
    const remoteSelf = connection?.capabilities?.hostId || '';
    const out = [];
    const seen = new Set();
    for (const id of raw) {
      if (typeof id !== 'string' || !id) continue;
      if (isLocalId(main)) {
        if (isLocalId(id) || (own && id === own)) continue;
      } else if (id === main || (remoteSelf && id === remoteSelf)) continue;
      if (!seen.has(id)) { seen.add(id); out.push(id); }
    }
    return out;
  }

  // 口の状態変化でポップ・チップを描き直す（1 つの口につき 1 回だけ購読）。
  // ポップを開いたまま再接続して能力が届いたときは、読み込み中のまま止めず refresh() を呼び直す
  function watchHost(hostId) {
    const key = hostId;
    if (watched.has(key) || !hasTransport(hostId)) return;
    watched.add(key);
    const connection = connections.hostConnection(hostId);
    connection.onState?.(() => {
      const sid = syncSession();
      if (pendingMain?.id === key) advanceSelection(connection);
      const entry = sid ? entries.get(sid) : null;
      if (entry?.needsRefresh && key === mainId(sid) && connection.capabilities !== null) {
        entry.needsRefresh = false;
        void refresh();
        return;
      }
      repaint();
    });
  }

  // 口が ready のホストは開ける。cloud-stopped は人が選んで起こせるのでメイン選択は許し、フォルダー面で起動を案内する
  const defaultCanOpen = (hostId) => {
    if (isLocalId(hostId)) return true;
    const state = connections.hostStateIfOpen?.(hostId);
    if (state === 'ready' || state === 'cloud-stopped') return true;
    if (!hasTransport(hostId)) return false;
    // 口を張れる環境で、一覧上のクラウド停止中は選んで起こせる
    const plus = (plusHosts() ?? []).find(h => h.id === hostId);
    if (plus?.kind === 'cloud' && plus.status !== 'ready' && plus.status !== 'online' && !plus.updateRequired) return true;
    return false;
  };
  const openable = canOpen ?? defaultCanOpen;
  // 既定のメインには接続前の PC を使わない。人が選ぶ一覧でだけ接続を始められるようにする。
  function onlinePc(id) {
    return browser && hasTransport(id) && plusHosts()?.some(host => host.id === id && host.kind === 'pc'
      && !host.updateRequired && (host.status === 'ready' || host.status === 'online'));
  }
  const selectable = canOpen ?? (id => openable(id) || onlinePc(id));

  // すでに張ってある口の状態を優先。メインに選んだホストと手元は必ず口を見る
  const stateOf = (hostId, main = mainId()) => {
    // 画面は接続時の ID が届く前にも描かれる。空の ID で接続を開かない。
    if (!hostId) return 'connecting';
    if (isLocalId(hostId) || hostId === main) return connections.hostConnection(hostId).state;
    return connections.hostStateIfOpen?.(hostId);
  };

  /** 今の会話 ID へ合わせる。会話が変わったら未確定の選択を捨て、新しい会話のサーバー値が届くまで押せない状態にする */
  function syncSession() {
    const sid = sessionId() || '';
    if (sid === activeSid) return sid;
    pendingMain = null;
    failedMain = null;
    const prev = activeSid;
    activeSid = sid;
    if (prev) {
      const prevEntry = entries.get(prev);
      if (prevEntry) {
        prevEntry.loadSeq++;
        prevEntry.stale = true;
        prevEntry.needsRefresh = false;
        if (!prevEntry.saving && !prevEntry.initialPending) entries.delete(prev);
      }
    }
    if (!sid) {
      draftChosenMain = null;
      if (!getDraftChildHosts) draftChildHosts = [];
    } else {
      const nextEntry = entries.get(sid);
      if (nextEntry?.stale) {
        nextEntry.chosenMain = null;
        nextEntry.status = 'idle';
        nextEntry.serverHosts = undefined;
        nextEntry.hosts = undefined;
        nextEntry.saveFailed = false;
        nextEntry.needsRefresh = false;
        nextEntry.stale = false;
      }
    }
    return sid;
  }

  // 既にある会話のメインは、会話を持つホスト（ルーターが知っている出所）から毎回求める。保存するのは新しい会話の下書きの選択だけ。
  // 別のホストの会話を開いた・別の会話から戻ったときも、保存した値が捨てられて手元へ戻ることがない
  const hostOfExisting = (sid) => sessionHost(sid) ?? null;
  // 新しい会話のメイン。組織では、選んだものが使えなければ組織の既定（組織のクラウド → 使える組織のホストの先頭）。どれも無ければ null（未選択）
  const draftMain = () => {
    const ws = workspace();
    if (!ws) return draftChosenMain;
    return defaultMainHost(hosts(localHost().id), { localId: localHost().id, workspace: ws, preferred: draftChosenMain });
  };
  const chosenMainFor = (sid) => (sid ? hostOfExisting(sid) ?? entries.get(sid)?.chosenMain ?? null : draftMain());
  const mainId = (sid = syncSession()) => chosenMainFor(sid) ?? localHost().id;
  /** 新しい会話で、組織につないだホストが 1 つも無い（チップは「ホストを選ぶ」、送れない） */
  const unsetFor = (sid) => !sid && Boolean(workspace()) && draftMain() === null;

  function hosts(main = mainId(), canOpen = openable) {
    return workspaceHosts({ local: localHost(), remoteHosts: remoteHosts(), plusHosts: plusHosts(), stateOf: (id) => stateOf(id, main), canOpen,
      reasonOf: (id) => connections.hostReasonIfOpen?.(id), workspace: workspace() });
  }

  const nameOf = (hostId, list = hosts()) => list.find((host) => host.id === hostId)?.name ?? hostId;

  function firstFolder(hostId) {
    if (lastFolder.has(hostId)) return lastFolder.get(hostId);
    if (isLocalId(hostId)) return recent()[0]?.value ?? getCwd();
    // ほかのホスト（WSL など）は、そのホストで最後に使ったフォルダー → そのホストのホーム
    return recentOn(hostId)[0]?.value ?? connections.hostConnection(hostId)?.ready?.homeDir ?? '';
  }

  async function readCapabilities(connection) {
    if (connection.capabilities !== null) return connection.capabilities;
    if (typeof connection.readCapabilities === 'function') return connection.readCapabilities();
    return connection.capabilities;
  }

  /** 能力の読み込み自体に失敗した（null）ときは 1 回だけ読み直す（古いホストの {} とは分ける） */
  async function readCapabilitiesWithRetry(connection) {
    let caps = await readCapabilities(connection);
    if (caps === null) caps = await readCapabilities(connection);
    return caps;
  }

  /** その会話の保存を直列に送る。失敗時は直近の確定値へ戻し、画面に失敗を出す */
  function enqueueSave(sid, entry, main, nextHosts, { initial = false } = {}) {
    const seq = ++entry.saveSeq;
    const snapshot = [...nextHosts];
    entry.saving = true;
    const work = entry.saveChain.catch(() => {}).then(async () => {
      const connection = connections.hostConnection(main);
      const caps = await readCapabilitiesWithRetry(connection);
      if (caps === null) throw new Error(t('composer.place.childSaveFailed'));
      if (!caps?.features?.childHosts) {
        // 古いホスト（features.childHosts なし）: 保存できないため初期保存の待ちだけ解く
        if (initial && entry.saveSeq === seq) {
          entry.initialPending = null;
          entry.initialError = null;
          entry.initialReported = false;
        }
        return;
      }
      const toSave = toHostIds(snapshot, main, connection);
      const saved = await connection.request('sessions.setChildHosts', { sessionId: sid, hosts: toSave });
      const confirmed = Array.isArray(saved?.hosts) ? fromHostIds(saved.hosts, main, connection) : fromHostIds(toSave, main, connection);
      entry.serverHosts = confirmed;
      if (entry.saveSeq === seq) {
        entry.hosts = [...confirmed];
        entry.status = 'loaded';
        entry.saveFailed = false;
        entry.initialPending = null;
        entry.initialError = null;
        entry.initialReported = false;
        if ((sessionId() || '') === sid) repaint();
      }
    }).catch((error) => {
      if (entry.saveSeq === seq) {
        if (initial) {
          entry.status = 'error';
          entry.hosts = undefined;
          entry.initialPending = { main, hosts: snapshot };
          entry.initialError = error instanceof Error ? error : new Error(t('composer.place.childSaveFailed'));
          entry.initialReported = false;
        } else {
          entry.hosts = entry.serverHosts === null ? null : Array.isArray(entry.serverHosts) ? [...entry.serverHosts] : [];
        }
        entry.saveFailed = true;
        if ((sessionId() || '') === sid) repaint();
      }
    }).finally(() => {
      if (entry.saveSeq === seq) {
        entry.saving = false;
        if (entry.stale && !entry.initialPending && (sessionId() || '') !== sid) entries.delete(sid);
      }
    });
    entry.saveChain = work;
    return work;
  }

  /** ポップに渡す形 */
  function place() {
    const sid = syncSession();
    const mainRaw = mainId(sid);
    watchHost(mainRaw);
    const baseList = hosts(mainRaw, selectable);
    const note = selectionNote(baseList);
    const list = note ? baseList.map(item => (item.id === note.id ? { ...item, note: note.text } : item)) : baseList;
    // 組織では手元の行が無いこともあるので ID で引く
    const local = localHost().id;
    const main = isLocalId(mainRaw) ? local : mainRaw;
    const connection = main ? connections.hostConnection(main) : null;
    const browserCloud = main === local && localHost().cloud;
    const caps = connection?.capabilities ?? null;
    const capsKnown = caps !== null;
    const supported = Boolean(caps?.features?.childHosts);
    const entry = sid ? entries.get(sid) : null;

    let childHostIds = [];
    let childDisabled = false;
    let summaryNote;
    let explanation;

    if (capsKnown && !supported) {
      // 古いホスト（features.childHosts が無い）: チェックを無効にし、保存できないことを隠さず出す
      childDisabled = true;
      summaryNote = t('composer.place.childUnsupportedSummary');
      explanation = t('composer.place.childUnsupported');
    } else if (!capsKnown) {
      // hostCapabilities の読み込み前・未接続: 能力が分かるまでチェックを止める
      childHostIds = sid ? [] : readDraftChildren();
      childDisabled = true;
      if (connection?.state === 'cloud-stopped' && (connection.wakeable ?? connection.cloud) === true && !browserCloud) {
        // 止まっているクラウドは能力を読めない（読み取りは止まった側の応答だけ）。読み込み中に見せず、起こす方法を出す
        // （画面を開いただけでは起こさない。送る・作るときに起こす: web/host-router.mjs の settleForSend）
        summaryNote = t('composer.place.childStoppedSummary');
        explanation = connection.wsl === true ? t('composer.place.childStoppedWsl') : t('composer.place.childStopped');
      } else {
        summaryNote = sid && entry?.status === 'loading' ? t('composer.place.childLoadingSummary') : undefined;
        explanation = browserCloud && connection?.state === 'cloud-stopped' ? t('composer.place.mainFixed') : t('composer.place.childLoading');
      }
    } else if (!sid) {
      // 新しい会話: 0 台（[]）から始まり、最初の送信の前に選んだ一覧を保存する
      childHostIds = readDraftChildren();
    } else if (entry?.status === 'loaded') {
      if (entry.hosts === null) {
        // 既存の会話で一覧を持たない（null = 制限なし）: [] や「今あるホスト全部」と混ぜずに別表示
        childHostIds = [];
        summaryNote = t('composer.place.childUnrestricted');
        explanation = entry.saveFailed ? t('composer.place.childSaveFailed') : t('composer.place.childUnrestrictedNote');
      } else {
        childHostIds = entry.hosts;
        explanation = entry.saveFailed ? t('composer.place.childSaveFailed') : undefined;
      }
    } else if (entry?.status === 'error') {
      childDisabled = true;
      summaryNote = t('composer.place.childLoadFailedSummary');
      explanation = entry.saveFailed ? t('composer.place.childSaveFailed') : t('composer.place.childLoadFailed');
    } else {
      // 既存の会話のサーバー値がまだ届いていない: 届くまでチェックを押せない
      childDisabled = true;
      summaryNote = entry?.status === 'loading' ? t('composer.place.childLoadingSummary') : undefined;
      explanation = t('composer.place.childLoading');
    }

    const wslWait = wslWaitOf(main, connection);
    const unset = unsetFor(sid);
    // 前の会話・選んだホストが組織につないでいない
    const outside = Boolean(workspace()) && !list.some(item => item.id === main);
    return {
      hosts: list, mainHostId: unset ? '' : main, childHostIds,
      ...(unset ? { unset: true } : {}),
      ...(outside ? { outsideWorkspace: true } : {}),
      mainFixed: Boolean(mainFixed()),
      childDisabled,
      ...(summaryNote ? { summaryNote } : {}),
      ...(explanation ? { explanation } : {}),
      folderUnavailable: !main || !openable(main) || (!isLocalId(main) && stateOf(main, main) !== 'ready'),
      host: nameOf(main, list),
      ...(list.find(item => item.id === main)?.kind === 'wsl' ? { hostKind: 'wsl' } : {}),
      ...(wslWait ? { wslWait } : {}),
      // WSL のディストロのホーム（フォルダーの欄が、ホームのままならその中のフォルダーを先に並べる）
      ...(connection?.wsl === true && typeof connection.ready?.homeDir === 'string' ? { homeDir: connection.ready.homeDir } : {}),
      ...(browserCloud ? { defaultFolder: 'workspace' } : {}),
      localHostId: local,
    };
  }

  /** チップの字（ホスト名 / フォルダー名） */
  function chipText(cwd = getCwd()) {
    const sid = syncSession();
    if (unsetFor(sid)) return t('composer.place.chooseHost');
    const main = mainId(sid);
    const folderName = cwd ? baseName(cwd) : t('composer.cwd.unset');
    // 個人の手元だけ「この PC」。組織の土台も一覧と同じ名前にする。
    const hostName = !workspace() && isLocalId(main) ? t('composer.place.localName') : nameOf(main, hosts(main));
    return placeLabel({ hostName, folderName });
  }

  function outsideWorkspace(id) {
    return Boolean(workspace()) && !hosts(localHost().id).some(item => item.id === (isLocalId(id) ? localHost().id : id));
  }

  /**
   * メインの WSL のディストロが動いていないときのフォルダーの欄の中身（web/ui/composer/WorkspacePlacePop.tsx）。動いていれば null。
   *   { kind: 'starting' | 'copying' | 'noNode' | 'failed' | 'stopped', host }
   * 一覧の行（web/wsl-hosts.mjs）の段階・失敗と、口の状態から決める
   */
  function wslWaitOf(main, connection) {
    if (!main || connection?.wsl !== true) return null;
    const row = remoteHosts()?.[main];
    const host = row?.name ?? nameOf(main);
    if (connection.state === 'ready') return null;
    if (row?.wslState === 'starting' || connection.state === 'connecting') return { kind: row?.phase === 'copying' ? 'copying' : 'starting', host };
    if (row?.wslState === 'needNode' || row?.failure === 'no-node') return { kind: 'noNode', host };
    if (row?.failure) return { kind: 'failed', host };
    return connection.state === 'cloud-stopped' ? { kind: 'stopped', host } : null;
  }

  /**
   * メインが止まった WSL のディストロなら起こす（選んだとき・作業場所の面を開いたとき）。
   * WSL は手元で費用がかからないので、送るまで待たずにその場で起こし、フォルダーを選べるようにする（クラウドは送るときに起こす）
   */
  function wakeMain(id = mainId()) {
    if (!id || isLocalId(id) || !hasTransport(id)) return;
    const connection = connections.hostConnection(id);
    if (connection.wsl !== true || connection.state !== 'cloud-stopped') return;
    void connection.wake?.()?.catch?.(() => {});
    repaint();
  }

  /** 待ちを実らず終える。理由は一覧の行に残す（黙って消さない） */
  function failSelection(id, state) {
    pendingMain = null;
    failedMain = { id, state };
  }

  function advanceSelection(connection) {
    const { id, workspaceId } = pendingMain;
    if (workspaceId !== workspace()?.id || mainFixed() || outsideWorkspace(id)) {
      pendingMain = null;
      return;
    }
    if (!onlinePc(id)) {
      // 一覧から消えた・古い版になった・オフラインになった
      const row = (plusHosts() ?? []).find(host => host.id === id);
      return failSelection(id, row?.updateRequired ? 'update-required' : 'offline');
    }
    if (connection.state === 'connecting') return;
    if (connection.state === 'approval-required') {
      // 承認待ちも同じ状態で届く。選択 1 回につき依頼は 1 回まで。
      if (!pendingMain.asked) {
        pendingMain.asked = true;
        connection.approve();
        return;
      }
      // 頼んだあとで確認コードの待ちでなくなった（PC で断られた・期限が切れた）
      if (connection.approvalCode === null) failSelection(id, 'approval-required');
      return;
    }
    pendingMain = null;
    if (connection.state === 'ready') selectMain(id);
    else failedMain = { id, state: connection.state };
  }

  /** 待っている・失敗した PC の行に添える一言。無ければ null */
  function selectionNote(list) {
    const row = id => list.find(item => item.id === id);
    if (pendingMain) {
      // 接続中は文字を出さず、行の副題の接続中の印（RunningMark）に任せる。許可待ちは、PC でしてもらうことを書く
      const connection = connections.hostConnection(pendingMain.id);
      if (connection.state !== 'approval-required') return null;
      const host = row(pendingMain.id)?.name ?? pendingMain.id;
      const code = connection.approvalCode;
      return { id: pendingMain.id, text: code ? t('composer.place.pending.approval', { host, code })
        : t('composer.place.pending.approvalNoCode', { host }) };
    }
    if (failedMain && row(failedMain.id)) {
      const host = row(failedMain.id).name;
      return { id: failedMain.id, text: failedMain.state === 'approval-required' ? t('composer.place.pending.denied', { host })
        : t('composer.place.pending.failed', { host, reason: hostStatusText(failedMain.state) }) };
    }
    return null;
  }

  function selectMain(nextMainId) {
    if (outsideWorkspace(nextMainId)) return;
    // 会話が始まったあとはメインのホストを変えない（一覧でも押せない。ほかの道から来ても断る）
    if (mainFixed()) return;
    const sid = syncSession();
    if (pendingMain?.id === nextMainId) return;
    pendingMain = null;
    failedMain = null;
    if (!canOpen && !openable(nextMainId) && onlinePc(nextMainId)) {
      watchHost(nextMainId);
      pendingMain = { id: nextMainId, workspaceId: workspace()?.id, asked: false };
      advanceSelection(connections.hostConnection(nextMainId));
      repaint();
      return;
    }
    const from = mainId(sid);
    if (getCwd()) lastFolder.set(from, getCwd());
    watchHost(nextMainId);
    wakeMain(nextMainId);
    const currentChildren = !sid ? readDraftChildren()
      : Array.isArray(entries.get(sid)?.hosts) ? entries.get(sid).hosts : [];
    const next = changeMain({ mainHostId: from, childHostIds: currentChildren, cwd: getCwd(), nextMainId, firstFolder });
    if (!next.changed) return;
    const changeFolder = next.cwd && next.cwd !== getCwd();
    if (!sid) {
      draftChosenMain = next.mainHostId;
      writeDraftChildren(next.childHostIds);
      onDraftMainChange?.(next.mainHostId, next.cwd);
    } else {
      const entry = getOrCreateEntry(sid);
      entry.chosenMain = next.mainHostId;
      if (entry.status === 'loaded' && Array.isArray(entry.hosts)) {
        entry.hosts = next.childHostIds;
        void enqueueSave(sid, entry, next.mainHostId, next.childHostIds);
      }
    }
    if (changeFolder) setCwd(next.cwd);
    repaint();
  }

  /**
   * 新しい会話の欄のメインを、作る入口の初期値（サイドバーの絞り込み）で決める。作業ディレクトリは呼び手が決めるので動かさない。
   * 自分のホストなら手元。組織で使えないホストなら draftMain が組織の既定へ戻す
   */
  function presetDraftMain(hostId) {
    if (syncSession()) return;
    pendingMain = null;
    failedMain = null;
    draftChosenMain = !hostId || isLocalId(hostId) || outsideWorkspace(hostId) ? null : hostId;
    if (draftChosenMain) watchHost(draftChosenMain);
    repaint();
  }

  function toggleChild(hostId, allowed) {
    const sid = syncSession();
    const main = mainId(sid);
    if (hostId === main || (allowed && outsideWorkspace(hostId))) return;
    const connection = connections.hostConnection(main);
    if (!connection.capabilities?.features?.childHosts) return;
    if (!sid) {
      const current = readDraftChildren();
      const has = current.includes(hostId);
      if (allowed === has) return;
      writeDraftChildren(allowed ? [...current, hostId] : current.filter((id) => id !== hostId));
      repaint();
      return;
    }
    const entry = entries.get(sid);
    // サーバーの値が届くまで操作しない（前の会話の値を別会話に書かない）
    if (!entry || entry.status !== 'loaded') return;
    let next;
    if (entry.hosts === null) {
      if (!allowed) return;
      next = [hostId];
    } else {
      const has = entry.hosts.includes(hostId);
      if (allowed === has) return;
      next = allowed ? [...entry.hosts, hostId] : entry.hosts.filter((id) => id !== hostId);
    }
    entry.hosts = next;
    entry.saveFailed = false;
    repaint();
    void enqueueSave(sid, entry, main, next);
  }

  /**
   * 新しい会話を作った直後に呼ぶ。選んだ「子にも許可」（未選択なら [] = 0 台）を、最初の送信の前にサーバーへ保存する。
   * 保存は会話 ID に結び付けて直列に流し、できた会話の初期状態として持つ。
   */
  function applyNewSession(sid, initialHosts = readDraftChildren(), { hostId } = {}) {
    if (!sid) return Promise.resolve();
    const explicitMain = typeof hostId === 'string' && hostId ? (isLocalId(hostId) ? localHost().id : hostId) : null;
    const main = explicitMain ?? draftChosenMain ?? localHost().id;
    // 次の新しい会話の既定（組織では組織の既定が先なので覚えない）
    if (!workspace()) lastMain.set(isLocalId(main) ? null : main);
    const normalized = Array.isArray(initialHosts)
      ? [...new Set(initialHosts.filter((id) => typeof id === 'string' && id && id !== main && !(isLocalId(main) && isLocalId(id))))]
      : [];
    const entry = getOrCreateEntry(sid);
    entry.chosenMain = explicitMain ?? draftChosenMain;
    entry.status = 'loaded';
    entry.stale = false;
    entry.needsRefresh = false;
    entry.serverHosts = [...normalized];
    entry.hosts = [...normalized];
    entry.saveFailed = false;
    return enqueueSave(sid, entry, main, normalized, { initial: true });
  }

  /** その会話で進行中の「子にも許可」の保存が終わるのを待つ（最初の送信の前に揃える）。
   *  新しい会話の初期保存ができなかったときは送信を止め、再送時にやり直す */
  async function settle(sid = sessionId() || '') {
    if (!sid) return;
    const entry = entries.get(sid);
    if (!entry) return;
    await entry.saveChain.catch(() => {});
    if (!entry.initialError) return;
    if (entry.initialReported && entry.initialPending) {
      const { main, hosts: pendingHosts } = entry.initialPending;
      await enqueueSave(sid, entry, main, pendingHosts, { initial: true });
      if (!entry.initialError) return;
    }
    entry.initialReported = true;
    throw entry.initialError;
  }

  /** 使ってよいオンラインのホストの口を張る（cloud-stopped は起こさず、未承認 PC には承認を求めない） */
  function warmHosts() {
    const allowed = workspace() ? new Set(hosts(localHost().id).map(h => h.id)) : null;
    for (const [id, host] of Object.entries(remoteHosts() ?? {})) {
      if (allowed && !allowed.has(id)) continue;
      if (host?.online !== false && hasTransport(id)) watchHost(id);
    }
    for (const host of plusHosts() ?? []) {
      if (allowed && !allowed.has(host?.id)) continue;
      if (!host?.id || !hasTransport(host.id) || host.updateRequired || host.status === 'offline') continue;
      if (host.kind === 'cloud' && host.status !== 'ready' && host.status !== 'online') continue;
      if (host.kind === 'pc' && host.approved !== true) continue;
      watchHost(host.id);
    }
  }

  /** ポップを開いたとき。メインのホストから会話の子に許すホストを読み直す（null は制限なしのまま保持し、[] と混ぜない） */
  async function refresh() {
    warmHosts();
    const sid = syncSession();
    const main = mainId(sid);
    if (!main) return;
    const connection = connections.hostConnection(main);
    watchHost(main);
    if (!sid) {
      if (connection.capabilities === null) {
        await readCapabilities(connection);
        if ((sessionId() || '') === '') repaint();
      }
      return;
    }
    const entry = getOrCreateEntry(sid);
    const seq = ++entry.loadSeq;
    entry.needsRefresh = false;
    if (entry.status !== 'loaded') {
      entry.status = 'loading';
      entry.saveFailed = false;
      repaint();
    }
    if (entry.saving) await entry.saveChain.catch(() => {});
    if ((sessionId() || '') !== sid || entry.loadSeq !== seq) return;
    if (entry.initialPending) {
      const { main: pendingMain, hosts: pendingHosts } = entry.initialPending;
      await enqueueSave(sid, entry, pendingMain, pendingHosts, { initial: true });
      if ((sessionId() || '') !== sid || entry.loadSeq !== seq) return;
    }
    const caps = await readCapabilities(connection);
    if ((sessionId() || '') !== sid || entry.loadSeq !== seq) return;
    if (caps === null) {
      // 接続前・再接続中などで能力をまだ読めない: ポップを開いたまま能力が届いたら自動で refresh() し直す
      entry.needsRefresh = true;
      if (entry.status === 'loading') entry.status = 'idle';
      repaint();
      return;
    }
    if (!caps?.features?.childHosts) {
      if (entry.status === 'loading') entry.status = 'idle';
      repaint();
      return;
    }
    const read = await connection.request('sessions.childHosts', { sessionId: sid }).catch(() => null);
    if ((sessionId() || '') !== sid || entry.loadSeq !== seq) return;
    if (!read) {
      entry.status = 'error';
      repaint();
      return;
    }
    if (entry.saving) { repaint(); return; }
    const serverHosts = fromHostIds(read.hosts, main, connection);
    entry.serverHosts = serverHosts;
    entry.hosts = serverHosts === null ? null : [...serverHosts];
    entry.status = 'loaded';
    entry.saveFailed = false;
    repaint();
  }

  return {
    place, chipText, selectMain, wakeMain, presetDraftMain, toggleChild, refresh, warmHosts, applyNewSession, settle,
    /** 新しい会話の既定のホスト（人が選ぶ前）。組織で使えるホストが無ければ null */
    get defaultHostId() {
      const ws = workspace();
      // 個人のワークスペースは、最後に新しい会話を作ったホスト（今も選べるもの）。無ければこの PC
      const id = defaultMainHost(hosts(localHost().id), { localId: localHost().id, workspace: ws, ...(ws ? {} : { preferred: lastMain.get() }) });
      return id ?? null;
    },
    /** そのホストが今の組織につないでいない（組織の作成には使わない）。個人のワークスペースでは false */
    blockedHost: outsideWorkspace,
    /** 画面の外へ渡す鍵（いつも実際のホストの ID。手元の別名は無い） */
    get mainHostId() { return mainId(); },
    /** 送れない理由（組織のワークスペースだけ）。'unset': 新しい会話で使えるホストが無い / 'outside': メインが組織につないでいない / null */
    get blockReason() {
      const sid = syncSession();
      if (!workspace()) return null;
      if (unsetFor(sid)) return 'unset';
      return outsideWorkspace(mainId(sid)) ? 'outside' : null;
    },
    /** 今のメインのホスト名（案内の文に使う） */
    get mainHostName() { return nameOf(mainId()); },
    get childHostIds() {
      const sid = syncSession();
      if (!sid) return readDraftChildren();
      const hostsValue = entries.get(sid)?.hosts;
      return Array.isArray(hostsValue) ? hostsValue : [];
    },
    get childHostsState() {
      const sid = syncSession();
      if (!sid) return readDraftChildren();
      return entries.get(sid)?.hosts;
    },
  };
}
