import { remoteBridge } from '../shell-bridge.mjs';
import { PLEIAD_AGENT } from '../agent-brands.mjs';
import { composerAccount } from '../account-utils.mjs';
import { t } from '../i18n.mjs';
import { pickMode } from '../mode-defaults.mjs';
import { folderChoice } from '../chat-defaults.mjs';
import { defaultModelOf, vocabKey, vocabReady } from '../composer-vocab.mjs';
import { weekUsage } from '../header-usage.mjs';
import { modelDisplayName } from '../composer-labels.mjs';
import { createWorkspacePlace } from '../workspace-place.mjs';
import { workspaceHostsFromPlus, workspaceScope } from '../workspace-hosts.mjs';
import { createWorkspaceHostGate } from '../workspace-host-gate.mjs';
import { currentWorkspaceName, workspaceReadyWithin } from '../current-workspace.mjs';
import { createHostConnections } from '../host-connection.mjs';
import { remoteHostDisplay } from '../remote-shell.mjs';
import { contextTarget } from '../context-limit.mjs';
import { fitChangesToHost, fitChoiceToHost, newConversationCwd } from '../host-agents.mjs';
import { hostOrOwn, isOwnHost, ownHostIdOrNull } from '../host-ref.mjs';

/**
 * 「エージェントとモデルを自動で選ぶ」のスイッチ。会話の見え方を先に書き換えて描き、予約の保存に失敗したら書き換える前の値へ戻す。
 * 失敗を待つ間に別の通知が session.autoPick を置き換えていたら、その新しい値を残す（戻さない）。
 * 新しい会話の欄（session なし）は下書きに集めるだけで、保存の応答は無い。
 */
export function toggleAutoPick({ session, value, choose, paint }) {
  const before = session?.autoPick;
  const optimistic = session ? { ...(before ?? {}), on: Boolean(value) } : null;
  if (session) session.autoPick = optimistic;
  paint();
  return Promise.resolve(choose({ autoPick: Boolean(value) })).catch(() => {
    if (session && session.autoPick === optimistic) session.autoPick = before;
    paint();
  });
}

export function createMainControls(ports) {
  let controls;

  function chooseModel(v) {
    ports.switched = null;
    ports.model = v;
    controls.paint();
    adoptEfforts().catch(() => {});
    ports.chooseSettings({ model: v, rememberModel: true });
    if (retryRow) {
      const row = retryRow; retryRow = null;
      ports.resendFrom(row, false);
    }
  }

  let retryRow = null;

  /** 応答が止まって切り替え先も無いとき: モデルの選び直しを開き、選んだら同じ発言をそのモデルで送り直す */
  function retryWithModel() {
    const rows = ports.thread.querySelectorAll('.m[data-role="user"]:not(.cmd)');
    retryRow = rows[rows.length - 1] ?? null;
    controls.panels.model.show();
  }

  function pendingChoice(session) {
    const list = session ? ports.turnSettings.operations(session.id) : null;
    if (!list?.length || list.some((e) => e.patch.cancel)) return null;
    const view = ports.draftView(list.map((e) => e.patch));
    const saved = session.nextSettings?.backend ?? session.backend;
    return view.backend !== undefined && view.backend !== saved ? { ...view, reset: true } : view;
  }

  /**
   * 入力欄のメインのホスト（開いている会話のホスト・新しい会話の欄で選んだホスト）。手元なら ''。
   * ほかのホストでは、エージェント・モデル・既定をそのホストから読む（手元の一覧には、そのホストに無いエージェントがある）
   */
  function composerHost() {
    const host = place.mainHostId;
    return ports.hostAgents?.isRemote(host) ? host : '';
  }
  /** メインのホストのエージェントの一覧（ほかのホストでまだ読めていなければ空） */
  const backendsOn = (host) => (host ? ports.hostAgents.listOn(host) ?? [] : ports.backends);
  // 手元の口は設定画面と共有している。ほかのホストでは読める登録だけを使う。
  const choicesOn = host => host ? ports.hostAccounts?.of(host) : ports;
  let selectionHost = '';
  const capsOn = (host, id) => (host ? ports.hostAgents.capsOn(host, id) : ports.capsOf(id));
  const prefsOn = (host) => (host ? ports.hostAgents.prefsOn(host) : ports.prefs);
  const prefsOfBackend = (prefs, bid) => (prefs.backends ? prefs.backends[bid] : prefs) ?? {};
  // 最近の作業場所は、そのホストの会話から（ほかのホストは web/rows/other-rows.mjs の hostRows の行。手元のパスを混ぜない）
  const recentOn = (hostId) => ports.cwdOptions(ports.hostAgents?.isRemote(hostId) ? ports.hostRows?.rows(hostId) ?? [] : undefined);

  /**
   * 開いている会話の行。手元の一覧に無いほかのホストの会話は、開いている 1 つだけをそのホストから読んだ行
   * （web/open-remote-session.mjs。読めるまでは undefined で、入力欄はそのホストの既定を出す）
   */
  function currentSession() {
    const host = ports.current ? composerHost() : '';
    if (host) return ports.openRemote?.rowOf(ports.current, host) ?? undefined;
    // 手元の会話・新しい会話の欄に移ったら、持っていた行を捨てる（ホストを空で渡す）。開き直したら読み直す
    ports.openRemote?.rowOf(ports.current, '');
    return ports.conversationRows.find(ports.current, '') ?? undefined;
  }

  // サブフォルダーや worktree の所属はホストだけが知っている。停止中も同じ settings.get の控えを使う。
  let lookup;
  function folderDefaults(host, prefs) {
    if (!prefs.scopes) return null;
    const folders = prefs.scopes.folders;
    if (!Object.keys(folders ?? {}).length) return {};
    const folder = draftCwd(host) || prefs.homeDir || (!host && ports.runtime?.homeDir);
    if (!folder) return null;
    const scope = host || ownHostIdOrNull();
    const same = lookup?.host === scope && lookup?.folder === folder;
    if (!same || lookup.folders !== folders) {
      const pending = lookup = { folders, host: scope, folder, key: same ? lookup.key : null };
      ports.requestHost('invoke', { ...(host ? { hostId: host } : {}), op: 'settings.get',
        args: { scope: 'folder', folder, key: 'backend' } }, { settingsPage: true }).then(result => {
        if (lookup !== pending || !result.folderKey) return;
        pending.key = result.folderKey;
        controls?.paint();
        return syncTopbar();
      }).catch(() => {});
    }
    return lookup.key ? folderChoice(prefs, lookup.key) ?? {} : null;
  }

  function conversationOnly(host) {
    return ports.hostAgents?.isRemote(host) ? connections.hostConnection(host)?.ready?.browserAccess === 'conversation'
      : ports.runtime?.browserAccess === 'conversation';
  }

  function composerSelection() {
    const session = currentSession();
    const host = composerHost();
    const remote = Boolean(session) && Boolean(host);
    const pending = ports.current ? pendingChoice(session ?? { id: ports.current }) : null;
    const hostList = host ? ports.hostAgents.listOn(host) : null;
    // ほかのホスト: 選んだエージェントがそのホストに無ければ、そのホストの既定に戻す（モデル・エフォートも外す）
    let draft = !session || ports.justCreated() ? ports.draftView(fitChangesToHost(ports.draft.changes, hostList), ports.draft.base) : pending;
    if (pending?.cwd !== undefined) draft.cwd = pending.cwd;
    if (hostList && draft) draft = fitChoiceToHost(draft, hostList);
    // ほかのホストの会話は、その会話の設定（予約があれば次のターン）。会話が無い・まだ読めていなければそのホストの既定
    const newChat = !ports.current && !ports.draft.base && !ports.draft.creationRequest;
    const prefs = prefsOn(host);
    const status = ports.plusHost?.status;
    const followsHost = newChat && ((status?.freshCloud && (!host || host === status.host?.id)) || conversationOnly(host));
    const selected = draft?.mode;
    const folder = newChat && !followsHost ? folderDefaults(host, prefs) : null;
    const preferred = folder?.backend || prefs.backend;
    const available = newChat && preferred && backendsOn(host)?.some(b => b.id === preferred);
    const backend = draft?.backend ?? (available ? preferred : null) ?? (host ? (session ? session.nextSettings?.backend ?? session.backend : null) ?? ports.hostAgents.defaultOn(host) ?? ''
      : session?.nextSettings?.backend ?? ports.activeBackendId());
    if (newChat) {
      const saved = prefsOfBackend(prefs, backend);
      const scoped = folder?.rowFor?.(backend);
      // 読めなかった設定と、設定を読めて値が無い場合を区別する。
      const known = Boolean(folder);
      draft = {
        mode: known ? scoped?.mode ?? saved.mode ?? '' : followsHost ? '' : 'default',
        model: known ? scoped?.model ?? saved.model ?? '' : '',
        effort: known ? scoped?.effort ?? saved.effort ?? '' : '',
        ...draft,
      };
    }
    const account = composerAccount({ backend, session, draft, prefs: prefsOn(host), kind: capsOn(host, backend).accounts });
    const endpoint = draft?.endpoint ?? (draft?.reset ? '' : ports.endpointOf(session));
    const model = draft?.model ?? (draft?.reset ? '' : session?.nextSettings?.model ?? session?.model) ?? '';
    const autoPick = draft?.autoPick !== undefined ? { on: Boolean(draft.autoPick) } : session?.autoPick ?? null;
    const unknownModel = newChat && !folder && !model;
    // 画面と送信が同じ値を見る。別の場所の一覧が残っている間は許可を広げない。
    const ready = newChat && vocabReady(ports.vocabKey, vocabKey({ backend, account, endpoint, cwd: vocabCwd(null, draft), hostId: host }));
    // 未設定・閲覧対象外・一覧待ちは作成時のホストの判断を使う。読み取り失敗だけ毎回確認にする。
    const mode = !newChat ? ports.mode : !folder && !selected ? (followsHost ? '' : 'default')
      : (ready && pickMode(ports.modes, draft.mode)) || selected || '';
    return { session, draft, backend, account, endpoint, model, mode, autoPick, newChat, unknownModel, followsHost, hasAccounts: Boolean(capsOn(host, backend).accounts), hostId: host,
      ...(remote ? { remote: true } : {}) };
  }

  function selectedBackend() { return composerSelection().backend; }

  /**
   * アカウントの候補。選んでいたものが消えていれば、その旨の行を残す（黙って別のものに見せない）。
   * 使えるアカウントの行には、その週の使用量を添える（quota はそのエージェントの使用量。web/header-usage.mjs の weekUsage）
   */
  function accountOptions(source, quota) {
    const { backend, account, model } = composerSelection();
    return source.accountOptionsOf(backend, account, quota, model || ports.models['']?.resolvesTo);
  }

  const connWarnings = { account: "", endpoint: "" };

  let connWarning = "";

  function paintConnWarning(part, text) {
    connWarnings[part] = text;
    const next = ports.endpoint ? connWarnings.endpoint : connWarnings.account;
    if (connWarning && ports.$("settingsError").textContent === connWarning) ports.$("settingsError").textContent = "";
    connWarning = next;
    if (next) ports.$("settingsError").textContent = next;
  }

  /** 入力欄のアカウントの出し分け。登録が無く、選んでもいない会話には、モデルの面にアカウントの節を出さない */
  async function syncAccount(s, bid, { value = composerSelection().account, visible = true, current = () => true } = {}) {
    const host = composerHost(), source = choicesOn(host);
    const supported = Boolean(source && capsOn(host, bid).accounts);
    const list = supported && visible && !ports.runtime?.conversationOnly ? await source.loadAccounts(bid) : [];
    if (!current()) return;
    ports.accountShown = visible && supported && (!host || source.hasAccounts(bid)) && (list.length > 0 || Boolean(value));
    const chosen = list.find((a) => a.id === value);
    const warning = !ports.accountShown || !value ? "" : !chosen ? t("chat.endpoint.deletedWarning")
      : !chosen.ready ? t("chat.account.noTokenWarning", { name: chosen.name }) : "";
    ports.account = value;
    paintConnWarning("account", warning);
  }

  /** 入力欄の接続先の出し分け。選べないエージェントでは節を出さない。消えた・確認に失敗した接続先は入力欄の上に一文 */
  async function syncEndpoint(s, bid, { value: selected = ports.endpointOf(s), visible = Boolean(s), current = () => true } = {}) {
    const host = composerHost(), source = choicesOn(host);
    const supported = Boolean(source && capsOn(host, bid).compatEndpoints);
    const list = supported && !ports.runtime?.conversationOnly ? await source.compatEndpoints.load().catch(() => []) : [];
    if (!current()) return;
    const available = supported && (!host || source.hasEndpoints());
    const value = available ? selected : '';
    ports.endpointShown = visible && available;
    const chosen = list.find((e) => e.id === value);
    const warning = !value ? "" : !chosen ? t("chat.endpoint.deletedWarning")
      : chosen.ready === false ? t("chat.endpoint.failedWarning", { name: chosen.name }) : "";
    ports.endpoint = value;
    paintConnWarning("endpoint", warning);
  }

  /** 入力欄のモデルの面に渡す接続先の値と口（web/composer-controls.mjs の endpointSection / compatModelSection） */
  function endpointView(bid) {
    if (!ports.endpointShown) return null;
    const host = composerHost();
    return selectionHost === host ? choicesOn(host)?.endpointViewOf(bid, ports.endpoint) ?? null : null;
  }

  /**
   * モデルの一覧の終わりに出す「更新があります」（選んでいるエージェントの CLI が古いときだけ）。状態は覚えてあるものを読むだけで、
   * 読みに行くのは面を開いたとき（openModel）。ほかのホストの会話では、更新はそのホストの Pleiad でするので押し先が無い（open が null）
   */
  function cliUpdateNotice(host, bid) {
    if (host) return ports.hostAgents.cliOutdatedOn(host, bid) ? { host: place.mainHostName, open: null } : null;
    const source = ports.cliSelection?.(bid);
    if (!source?.status?.newerVersion) return null;
    return { host: source.hostName, open: () => { void ports.settingsConnection.openSettings('connections', ['agents', bid, 'update']); } };
  }

  function vocabCwd(s, choice = null) {
    if (s) return choice?.cwd ?? pendingChoice(s)?.cwd ?? s.nextSettings?.cwd ?? s.cwd ?? '';
    if (ports.current && composerHost()) return '';
    return choice?.cwd ?? draftCwd();
  }

  /**
   * 新しい会話の欄の作業ディレクトリ。ほかのホストでは、そのホストで選んだフォルダー（chat-attachments の applyCwd が cwdHost を添える）だけを使い、
   * 違うホストのフォルダーならそのホストのホーム（conversation-writes の startNew と同じ。web/host-agents.mjs の newConversationCwd）
   */
  function draftCwd(host = composerHost()) {
    const cwd = ports.draft.cwd || ports.cwd || '';
    if (!host) return cwd;
    return newConversationCwd({ composerCwd: ports.draft.cwd || '', cwdHost: ports.draft.cwdHost ?? ownHostIdOrNull(), host,
      hostHome: connections.hostConnection(host)?.ready?.homeDir ?? '' });
  }

  /** いま入力欄で選んでいるものの、エフォートの段の問い合わせ（モデル・作業場所・接続先・ホストまで。表示の鍵と取得の鍵は同じ） */
  function effortSelection() {
    const choice = composerSelection();
    return { backend: ports.shownBackend ?? ports.activeBackendId(), account: choice.account, endpoint: choice.endpoint, model: ports.model, cwd: vocabCwd(choice.session, choice.draft),
      ...(choice.hostId ? { hostId: choice.hostId } : {}) };
  }

  /**
   * これから選ぶ値（予約の保存はまだ）のエフォートの段を、裏で取っておく。予約が書けたあとの描き直しは、同じ鍵の取得に相乗りする。
   * 選び直された後の結果は、鍵が違うので使われない
   */
  function warmEfforts(next) {
    ports.effortsLoader.load({ ...effortSelection(), ...next }).catch(() => {});
  }

  /** いま選んでいるもののエフォートの段を取り、まだ同じ選択なら描く。モデルを選んだ直後から始め、予約の保存を待たない */
  async function adoptEfforts() {
    const selection = effortSelection();
    if (ports.effortsView.fresh(selection)) return true;
    if (!await ports.effortsView.adopt(selection, effortSelection, ports.noEfforts())) return false;
    ports.efforts = ports.effortsView.efforts;
    ports.effortDisabled = Object.keys(ports.efforts).length <= 1;
    controls.paint();
    return true;
  }

  /**
   * エージェントを選んだ瞬間に、そのエージェントのモデル・エフォートの取得を始める。会話があるときは、選択の予約を書き終えてから
   * syncTopbar が描き直すので、取得をそれまで待たせない（同じ鍵の取得は相乗りする）。選び直されたら結果は使われない（鍵が違う）
   */
  function warmAgentChoices(backend) {
    const { session: s, backend: curBackend, endpoint: curEndpoint, hostId } = composerSelection();
    const draft = s ? ports.drafts.get(s.id) : ports.draft;
    const sameDraft = draft && (!draft.backend || draft.backend === backend);
    const account = curBackend === backend && curEndpoint ? '' : composerAccount({
      backend, session: s, draft: sameDraft ? draft : null, prefs: prefsOn(hostId), kind: capsOn(hostId, backend).accounts,
    });
    const cwd = vocabCwd(s);
    ports.loadVocab(backend, account, cwd, hostId).then(({ models }) => {
      if (ports.shownBackend !== backend) return;
      ports.effortsLoader.load({ backend, account, model: defaultModelOf(models), cwd, ...(hostId ? { hostId } : {}) }).catch(() => {});
    }).catch(() => {});
  }

  async function syncTopbar({ list = true } = {}) {
    const listed = ports.conversationRows.current();
    ports.setRemoteOrigin(listed?.delegation?.remote, ports.modes?.[listed?.mode]?.label);
    if (listed?.title && listed.title !== "(no title)") ports.rememberTitle(listed.id, listed.title);
    const id = ports.current;
    syncPlaceNotice();
    ports.$("cwdChip").classList.toggle("saving", ports.turnSettings.operations(id)
      .some(item => item.status === 'saving' && Object.hasOwn(item.patch, 'cwd')));
    // 新しい会話の欄（まだ会話が無い）と、作ったばかりの会話（startNew が予約を流し終えるまで）は、そこで選んだ設定を見せる。
    // 流している途中に来た一覧の読み直しは書く前の予約を持つことがあり、そのまま見せるとチップが一瞬戻る（chooseSettings）
    // s は入力欄に出す会話の行（ほかのホストの会話は、そのホストから読んだ開いている会話の行）
    const { session: s, draft: chosen, newChat, backend: bid, account: selectedAccount, endpoint: selectedEndpoint, model: selectedModel, hostId } = composerSelection();
    // 会話を読めるまではホームや直前の会話を使わない。エージェント一覧より先に読めた場合も反映する。
    const workingDirectory = vocabCwd(s, chosen);
    if (id && hostId) ports.cwd = workingDirectory;
    ports.syncResume();
    ports.paintContextStrip();
    ports.syncTitleControls();

    if (selectionHost !== hostId) {
      selectionHost = hostId;
      ports.accountShown = ports.endpointShown = false;
      ports.endpoint = ports.account = '';
      paintConnWarning('account', '');
      paintConnWarning('endpoint', '');
      ports.headerUsage?.show({ hidden: true });
      ports.sessionStore.invalidateHeader?.();
    }
    // 復元 ID で履歴を開く間は、別のエージェントの候補を先に取りに行かない。
    if (id && !listed && !ports.listLoaded.sessions) return;
    // ほかのホストのエージェントの一覧が読めるまでは、手元のエージェントの候補を取りに行かない（読めたら host-agents が描き直す）。
    if (hostId && !bid) { ports.headerUsage?.show({ hidden: true }); controls?.paint(); return; }
    const prefs = prefsOfBackend(prefsOn(hostId), bid);
    const cwd = hostId ? workingDirectory : chosen?.cwd ?? (s ? s.nextSettings?.cwd ?? s.cwd ?? ports.runtime.homeDir ?? ''
      : ports.draft.cwd || ports.runtime.homeDir || ports.cwd);
    const key = JSON.stringify([id, bid, selectedAccount, selectedEndpoint, selectedModel, cwd, workingDirectory, s?.cwd,
      chosen?.mode, chosen?.reset, chosen?.effort, s?.backend, s?.mode, s?.nextSettings?.mode,
      s?.effort, s?.nextSettings?.effort, s?.contextLimit, chosen?.contextLimit, prefs.mode, prefs.model, capsOn(hostId, bid).accounts, capsOn(hostId, bid).compatEndpoints,
      ports.plusHost?.status?.tenant?.id, ports.plusHost?.status?.tenant?.role,
      ports.switched?.sessionId === id ? ports.switched?.model : null, document.documentElement.lang, ...(hostId ? [hostId] : [])]);
    return ports.sessionStore.updateHeader(key, current => paintComposerHeader({
      s, bid, chosen, newChat, selectedAccount, selectedEndpoint, selectedModel, cwd, workingDirectory, current, list, hostId,
    }));
  }

  async function paintComposerHeader({ s, bid, chosen, newChat, selectedAccount, selectedEndpoint, selectedModel, cwd, workingDirectory, current, list, hostId = '' }) {
    if (bid) ports.shownBackend = bid;
    ports.account = selectedAccount;
    // 帯の使用量の札は、この会話（予約があれば次のターン）のエージェントとアカウントの枠を出す。
    // ブラウザーの Pleiad Agent はワークスペースの残高と、会話を置いたホストの費用を組み合わせる。
    const tenant = ports.plusHost?.status?.tenant;
    const sessionId = ports.current;
    const showUsage = next => {
      const agent = bid || (!hostId && ports.plusHost?.status?.freshCloud ? PLEIAD_AGENT : '');
      if (!ports.plusHost || agent !== PLEIAD_AGENT) {
        if (!hostId) return ports.headerUsage.show(next);
        const scope = choicesOn(hostId);
        return ports.headerUsage.show(scope ? { ...next, scope } : { hidden: true });
      }
      if (!tenant || !ports.plusHost.status.canReadCredits) return ports.headerUsage.show({ hidden: true });
      ports.headerUsage.show({ backend: agent, credits: {
        key: JSON.stringify([tenant.id, hostId, sessionId]),
        balance: () => ports.plusHost.readCredits(tenant.id),
        cost: async () => {
          if (!sessionId) return 0;
          const connection = connections.hostConnection(hostOrOwn(hostId));
          if (connection?.state !== 'ready') return null;
          return (await connection.command('loadSession', { sessionId, conversationCost: true })).costUsd;
        },
      } });
    };
    showUsage({ backend: bid, account: selectedEndpoint ? '' : selectedAccount, endpoint: selectedEndpoint, model: selectedModel });

    ports.cwd = cwd;
    controls.paint();
    ports.refreshGit().catch(() => {});

    // 語彙はエージェントごとに違う。切り替えたら取り直す。互いに待たない問い合わせ（語彙・接続先・アカウント）は一緒に出す
    const wanted = vocabKey({ backend: bid, account: selectedAccount, endpoint: selectedEndpoint, cwd: workingDirectory, hostId });
    const vocabRequest = ports.loadVocab(bid, selectedEndpoint ? '' : selectedAccount, workingDirectory, hostId);
    const endpointRequest = syncEndpoint(s, bid, { value: selectedEndpoint, visible: Boolean(s || hostId), current });
    const accountRequest = syncAccount(s, bid, { value: selectedAccount, visible: true, current });
    endpointRequest.catch(() => {}); accountRequest.catch(() => {});
    const { modes, models } = await vocabRequest;
    if (!current()) return;
    ports.modes = modes;
    ports.models = models;
    if (s) { ports.mode = s.mode ?? "default"; ports.model = selectedModel; }
    else { const prefs = prefsOfBackend(prefsOn(hostId), bid); ports.mode = prefs.mode ?? "default"; ports.model = chosen.model ?? prefs.model ?? ""; }
    ports.mode = newChat ? pickMode(modes, chosen.mode) || 'default' : ports.selectedMode(s, bid, modes, chosen);
    ports.refreshWorktree().catch(() => {});   // 作業場所・モードが決まったら始める（接続先・エフォート・アカウントの取得を待たない）
    await endpointRequest;
    if (!current()) return;
    // 互換の接続先のモデルは接続先の一覧＋自由入力なので、公式の一覧に無くても戻さない
    if (!newChat && !ports.endpoint && !(ports.model in models)) ports.model = defaultModelOf(models);
    // モデルの一覧が揃ったらすぐ描く（エフォートの段を待たない）。エフォートは取れるまで「読み込み中」
    ports.vocabKey = wanted;
    controls.paint();
    const adopted = await adoptEfforts();
    if (!current()) return;
    if (adopted) {
      ports.effort = chosen?.effort ?? (chosen?.reset ? '' : s?.nextSettings?.effort ?? s?.effort) ?? '';
      controls.paint();
    }
    await accountRequest;
    if (!current()) return;
    controls.paint();
    // 確定したモデルで使用量の札をもう一度絞り直す（先の呼び出し時点ではモデルが未確定のことがある）
    showUsage({ backend: bid, account: selectedEndpoint ? '' : selectedAccount, endpoint: selectedEndpoint, model: (ports.switched?.sessionId === ports.current ? ports.switched.model : '') || ports.model, models: ports.models });
    ports.paintSettingsNotice();
    if (list) ports.renderSessions();
  }

  const baseHost = () => ports.plusHost?.status?.host ?? null;
  const connections = ports.hostConnections ?? createHostConnections({ localHostId: () => baseHost()?.id || ownHostIdOrNull() || '', local: ports.transport, plus: ports.plusHost ?? null });
  /** 今のメインのホストが、まだつながっていないクラウド（止まっている・起動中）か。新しい会話の欄を開くだけで起こさないために見る */
  const mainIsColdCloud = () => {
    const mainId = place.mainHostId || ownHostIdOrNull();
    if (!mainId) return false;
    const conn = connections.hostConnection(mainId);
    return Boolean(conn?.cloud) && conn.state !== 'ready';
  };
  // 組織のワークスペースでは、その組織につないだホストだけを使える
  const gate = createWorkspaceHostGate({
    // transport がまだ無いときも同期で投げず、reject で返す（async）
    request: async (command, args) => ports.transport.request(command, args),
    // デスクトップは手元のサーバーが、ブラウザー版は Plus のホストの一覧が同じ形を返す（どちらも workspaces の共有で決める）
    includePersonal: !ports.plusHost,
    refreshHosts: ports.plusHost ? () => ports.plusHost.refreshHosts() : undefined,
    onError: () => { if (!ports.plusHost) ports.notify?.(t('app.noReply')); },
    read: (workspaceId) => ports.plusHost
      ? workspaceHostsFromPlus({ workspaceId, name: currentWorkspaceName(), hosts: ports.plusHost.hosts, localId: baseHost()?.id ?? '' })
      : ports.transport.request('workspaceHosts', {}),
    // 会話だけの接続でも Plus の一覧は読める。ホストへの管理用の問い合わせは送らない。
    enabled: () => ports.plusHost ? Boolean(baseHost()) : !ports.runtime?.conversationOnly,
    onChange: () => {
      ports.channelsUi?.hostsChanged?.();
      controls?.paint();
      syncPlaceNotice();
    },
  });
  const deferDraft = () => gate.active || (!ports.plusHost && Object.keys(ports.remoteHosts ?? {}).length > 0) || mainIsColdCloud();
  const plusHosts = () => ports.plusHost?.status?.hosts ?? gate.value?.hosts ?? gate.personalHosts;
  ports.plusHost?.subscribeHosts?.(() => { void gate.load(); });
  // 一覧の通知の後で土台が決まる。その時点で作成先の「手元」を結び直す。
  let baseId = baseHost()?.id;
  ports.plusHost?.subscribeStatus?.(({ host }) => {
    if (host?.id === baseId) return;
    baseId = host?.id;
    void gate.load();
  });
  /** 送ろうとして止めた会話（その会話にいる間は、前の会話の案内を出し続ける） */
  let attemptedFor = null;

  /** 「この PC をつなぐ」: 設定 › リモート接続 › 組織と共有のワークスペースの一覧を開き、その組織のチェックに焦点を当てる */
  function connectThisPc() {
    const id = gate.value?.id;
    void ports.settingsConnection.openSettings('remote', id ? ['share', 'workspaces', id] : ['share']);
  }

  /** 入力欄の上の案内（.conn-note）。新しい会話で使えるホストが無い・前の会話の PC がつないでいない（送ろうとしたとき） */
  function syncPlaceNotice() {
    const status = ports.connStatus;
    if (!status?.setPlaceNotice) return;
    const ws = workspaceScope(gate.value);
    const reason = ws ? place.blockReason : null;
    const sid = ports.current || null;
    if (attemptedFor !== sid) attemptedFor = null;
    if (reason === 'unset') {
      status.setPlaceNotice(ws.pcNotAllowed
        ? { id: 'pcNotAllowed', params: { workspace: ws.name } }
        : { id: 'noWorkspaceHost', params: { workspace: ws.name }, action: 'connect', run: connectThisPc });
      return;
    }
    if (reason === 'outside' && attemptedFor === sid && sid) {
      // 「この PC をつなぐ」は、会話の PC がこの PC のときだけ（ほかの PC は、その PC の設定でつなぐ）
      const here = place.mainHostId === place.place().localHostId;
      status.setPlaceNotice({ id: 'notInWorkspace', params: { workspace: ws.name, pc: place.mainHostName },
        ...(ws.pcNotAllowed || !here ? {} : { action: 'connect', run: connectThisPc }) });
      return;
    }
    status.setPlaceNotice(null);
  }

  /**
   * 送る前に確かめる。組織につないだホストが無い・前の会話の PC がつないでいないときは送らず、
   * 案内を出して焦点を案内へ移し（「つなぐ」は次の Tab）、揺らして知らせる（送るボタンは押せたまま）
   */
  function placeHold() {
    if (ports.connStatus?.sendBlocked) return true;
    const reason = place.blockReason;
    if (!reason) return false;
    attemptedFor = ports.current || null;
    syncPlaceNotice();
    // 案内は React が描く（tabIndex -1 を持つ）。描き終えてから焦点を移す
    requestAnimationFrame(() => {
      const target = ports.$('connNote');
      if (!target || target.hidden) return;
      target.focus();
      target.classList.remove('pending-bounce');
      void target.offsetWidth;
      target.classList.add('pending-bounce');
      target.addEventListener('animationend', () => target.classList.remove('pending-bounce'), { once: true });
    });
    return true;
  }

  const startingClouds = new Set();
  /** 最後に描いたメインのホスト（手元は ''。place の repaint が選び直しを見分ける） */
  let paintedHost = '';
  /** 入力欄に最後に渡した「手元 1 台だけか」の判定（true/false/null） */
  let paintedSingleLocal;
  function savedDraft() {
    if (ports.plusHost || !ports.current || ports.busy || ports.creatingSession || ports.receiptFor?.(ports.current)) return null;
    const row = currentSession();
    return row?.unsent ? row : null;
  }

  function resetHostSettings() {
    ports.model = ports.effort = ports.account = ports.endpoint = '';
    ports.switched = null;
  }

  const place = createWorkspacePlace({
    connections,
    browser: Boolean(ports.plusHost),
    workspace: () => workspaceScope(gate.value),
    // Plus のブラウザーでは、最初につないだホスト（土台のクラウド）を実 ID の 1 行にする（Plus の一覧の同じホストと重ならない）
    localHost: () => ({
      id: baseHost()?.id || ports.ownHostId?.() || ownHostIdOrNull() || '',
      cloud: baseHost()?.kind === 'cloud',
      name: baseHost()?.kind === 'cloud' ? t('composer.place.cloud') : remoteHostDisplay(remoteBridge(globalThis.window), baseHost()?.name ?? ports.runtime.hostCaps?.hostName),
    }),
    ownHostId: () => ports.ownHostId?.() ?? ownHostIdOrNull() ?? '',
    // 最初の実行まではメインのホストを選べ、会話ができたら固定する（その会話のホストは変えられない）。
    // 会話がどのホストにあっても固定する（別のホストの会話は手元の一覧に無いので、ルーターが知っている会話も数える）
    mainFixed: () => Boolean(ports.creatingSession) || Boolean(ports.current) && !savedDraft()
      && (ports.conversationRows.find(ports.current, '') || ports.sessionHost?.(ports.current) != null),
    // 既にある会話のメインは、その会話を持つホストから毎回求める（別のホストの会話を開いても手元へ戻らない）
    sessionHost: (id) => ports.sessionHost?.(id) ?? null,
    remoteHosts: () => ports.remoteHosts,
    plusHosts,
    // ホームの取得待ちに、前のホストのパスを移動先の履歴に残さない。
    getCwd: () => ports.current || ports.plusHost ? ports.cwd : ports.draft.cwd ?? ports.cwd,
    setCwd: (path) => ports.applyCwd(path),
    onDraftMainChange: (hostId, path) => {
      // メインを選び直したら、同じエージェントが両方にあっても前のホストの設定を引き継がない。
      ports.selectBlankHost?.(hostId);
      if (!ports.plusHost) {
        ports.draft.cwdHost = hostId;
        ports.draft.cwd = path;
        ports.draft.changes = [];
        ports.draft.base = null;
        delete ports.draft.creationRequest;
        const blank = ports.drafts.get('');
        if (blank?.creationRequest) {
          const { creationRequest: _, ...input } = blank;
          ports.drafts.replace('', input);
        }
        resetHostSettings();
      }
    },
    recent: (hostId) => recentOn(hostId),
    sessionId: () => ports.current ?? '',
    getDraftChildHosts: () => ports.draft?.childHosts ?? [],
    setDraftChildHosts: (hosts) => { if (ports.draft) ports.draft.childHosts = hosts; },
    repaint: () => {
      controls?.paint(); syncPlaceNotice();
      if (ports.plusHost) ports.voiceUi?.sync();
      // メインのホストを選び直した: そのホストのエージェント・モデルで描き直す（ほかのホストの一覧は host-agents が読む）
      const host = controls ? composerHost() : paintedHost;
      if (host !== paintedHost) { paintedHost = host; syncTopbar({ list: false }).catch(() => {}); }
    },
  });
  void gate.load();

  function mountControls() {
    controls = ports.chatComposer.useControls({
      listFolders: (path) => {
        const host = place.mainHostId;
        if (!host || isOwnHost(host)) return ports.sessionStore.listFolders(path);
        return ports.requestHost ? ports.requestHost('listDirs', { path, hostId: host }) : ports.sessionStore.listFolders(path);
      },
      agentCard: ports.mountAgentCard,
      workspacePlace: ports.mountWorkspacePlace,
      get: () => {
        const choice = composerSelection();
        const host = choice.hostId;
        const source = choicesOn(host);
        // ほかのホストでは、そのホストの一覧に無いエージェント（手元で選んだもの）を出さない
        const bid = host || choice.newChat ? choice.backend : ports.shownBackend ?? ports.activeBackendId();
        const backends = backendsOn(host);
        const hostRows = host ? ports.hostAgents.rowsOn(host) : null;
        // 切り替えた直後は、前のエージェントのモデル・エフォートの一覧を出さない（取れたら syncTopbar が鍵を合わせる）
        const wanted = vocabKey({ backend: bid, account: choice.account, endpoint: choice.endpoint,
          cwd: vocabCwd(choice.session, choice.draft), hostId: host });
        const modelsReady = vocabReady(ports.vocabKey, wanted), effortsReady = modelsReady && ports.effortsView.ready(effortSelection());
        const placeView = place.place();
        const waitingForFolder = host && ports.current && !choice.session;
        // 一覧の cwd は末尾の名前だけ。チップの表示に限り、ファイルの探索やフォルダー選択には渡さない。
        if (waitingForFolder) placeView.defaultFolder = ports.otherRows?.find(host, ports.current)?.cwd;
        paintedSingleLocal = placeView.singleLocal;
        // ブラウザー版で自分のクラウドを選ぶと choice.hostId は空になる。起動先は選択中のホストで決める。
        const mainId = place.mainHostId;
        const hostConn = mainId ? connections.hostConnection(mainId) : null;
        const cloudStopped = hostConn?.state === 'cloud-stopped' && hostConn.cloud === true;
        return {
          // 写しにモデルがあれば普段の欄を使う。未取得・空のときだけ停止中の案内に切り替える。
          ...(cloudStopped && (!modelsReady || !Object.keys(ports.models).length) ? { cloudStopped: true } : {}),
          // 起動中も接続の状態が cloud-stopped のままのことがある。
          ...(cloudStopped && !startingClouds.has(mainId) ? { async startCloud() {
            if (place.mainHostId !== mainId || hostConn.state !== 'cloud-stopped' || startingClouds.has(mainId)) return;
            startingClouds.add(mainId);
            try {
              controls.paint();
              if (await hostConn.wake('notice').catch(() => false) === false) ports.notify?.(t('app.noReply'));
            } finally {
              startingClouds.delete(mainId);
              controls.paint();
            }
          } } : {}),
          cwd: ports.cwd, recent: recentOn(placeView.mainHostId),
          // ホストの口を持つ欄（チップは「ホスト名 / フォルダー名」、ポップの先頭にホストの一覧）
          place: placeView,
          newChat: choice.newChat, unknownModel: choice.unknownModel, backends, backend: bid,
          // エージェントの行の右端の週の使用量（取れないものは出さない）
          backendUsage: (id) => weekUsage(source?.usageSource.get(id)?.quota, ""),
          // 一覧のほかのエージェントがアカウントを登録しているか（登録していれば棒はアカウントの行だけ。今のエージェントは accounts で決まる）
          backendHasAccounts: (id) => Boolean(source && source.accountList(id).length > 0),
          // 過去の会話で使ったエージェントが無ければ、候補が 1 つでも切り替えられる
          backendSwitchable: backends.some(b => b.id !== bid),
          autoPick: choice.autoPick,
          agentView: (id) => {
            const b = backends.find((x) => x.id === id);
            if (!b) return null;
            // ほかのホストのログインの状態は、そのホストが確かめたもの（ログインはそのホストの PC でする）
            return hostRows ? hostRows.condensed({ id: b.id, label: b.label, capabilities: b.capabilities }) : ports.agentRows.condensed(ports.rowAgent(b));
          },
          agentHint: null,
          models: choice.unknownModel ? { ...(modelsReady ? ports.models : {}), '': { label: t('composer.model.afterStart') } }
            : modelsReady ? ports.models : {}, modelsPending: !choice.unknownModel && !modelsReady && !cloudStopped && (Boolean(host) || !ports.plusHost?.status?.freshCloud), model: choice.newChat ? choice.model : ports.model,
          cliUpdate: cliUpdateNotice(host, bid),
          // 安全装置で切り替わったモデル（選んだモデルの札に「⇄ X」を添える）
          switched: ports.switched && ports.switched.sessionId === ports.current && !ports.answeredByChosen(ports.switched.model) ? { label: modelDisplayName(ports.models ?? {}, ports.switched.model) } : null,
          efforts: effortsReady ? ports.efforts : {}, effortsPending: !effortsReady && !cloudStopped, effort: ports.effort, effortDisabled: !effortsReady || ports.effortDisabled,
          // コンテキスト（自動圧縮の線）。選んだ値は会話の contextLimit（予約を通さない。web/context-limit.mjs）
          context: contextTarget({
            kind: "conversation", key: `conversation:${ports.current ?? "draft"}`, agent: backends.find((b) => b.id === bid), models: modelsReady ? ports.models : {}, model: ports.model,
            measured: ports.current ? ports.contextWindow?.windowTokens : null, known: endpointView(bid)?.row?.options?.contextTokens ?? null, loading: !modelsReady && !cloudStopped,
            value: choice.draft && Object.hasOwn(choice.draft, "contextLimit") ? choice.draft.contextLimit : choice.session?.contextLimit,
          }),
          accounts: source && selectionHost === host && ports.accountShown ? accountOptions(source, source.usageSource.get(bid)?.quota) : null, account: selectionHost === host ? ports.account : "",
          endpoint: endpointView(bid),
          modes: modelsReady ? ports.modes : {}, modesPending: !modelsReady && !cloudStopped && !choice.followsHost, mode: choice.mode,
          showMode: choice.followsHost, hostMode: choice.followsHost && !choice.mode ? { label: t('composer.model.hostSettings') } : null,
          // 普通のチャットは bot を選ばない（bot の仕事は bot の面の DM から）。エージェントの名前と「使用量」の口だけ
          destination: {
            // ほかのホストにしか無いエージェントは、手元の名前の一覧に無い（そのホストの一覧の名前を使う）
            sent: true, backendLabel: host ? (id) => backends.find((b) => b.id === id)?.label ?? ports.labelOf(id) : ports.labelOf,
            // エージェントの一覧の下の「使用量」（使用量の画面を開く）
            openUsage: () => { void ports.settingsConnection.openSettings('connections', ['usage'], { hostId: host }); },
          },
          git: waitingForFolder ? null : ports.repository.git,
          worktree: waitingForFolder ? null : ports.repository.worktree,
          worktreePending: Boolean(ports.conversationRows.current()?.worktreePending),
          // 別の会話が同じリポジトリに書き込み中なら { who }。チップと面に知らせる
          worktreeBusy: ports.worktreeBusyPlan(),
          // 書き込み中の確認の状態（'checking' / 'failed' / 'confirmed'）。確認中・失敗を「書き込みなし」の顔で出さない
          worktreeCheck: ports.worktreeCheckState(),
        };
      },
      on: {
        cwd: ports.applyCwd,
        // hello の前（自分のホストが分からない間）は NO_HOST で何もしない
        openPlace: () => { void place.refresh().catch(() => {}); },
        mainHost: (id) => {
          const draft = savedDraft();
          if (!draft) return place.selectMain(id);
          if (id === place.mainHostId || place.blockedHost(id)) return;
          // 旧版で既に保存した未送信の行は元のホストに残し、本文と添付を新しい欄に引き継ぐ。
          resetHostSettings();
          return ports.startNew({ hostId: id, lazy: true, keepInput: true, changes: [], status: draft.status });
        },
        childHost: (id, allowed) => place.toggleChild(id, allowed),
        connectHost: () => connectThisPc(),
        worktreeSplit: () => ports.startWorktree(),
        worktreeBack: () => ports.backFromWorktree(),
        backend: (v) => {
          const same = v === composerSelection().backend;
          ports.shownBackend = v;
          warmAgentChoices(v);
          ports.chooseSettings(same ? { ...ports.draftView(ports.draft.changes), backend: v } : { backend: v, model: "" });
          controls.paint();
        },
        autoPick: (v) => toggleAutoPick({
          session: currentSession(), value: v,
          choose: (patch) => ports.chooseSettings(patch), paint: () => controls.paint(),
        }),
        model: (v) => chooseModel(v),
        // 互換の接続先。'' は公式。モデルは接続先の既定（メイン）に戻る（server も同じ）
        endpoint: (v) => { ports.endpoint = v; ports.model = ""; ports.effort = ""; controls.paint(); ports.chooseSettings({ endpoint: v }); warmEfforts({ endpoint: v, model: "" }); },
        // Claude のアカウント。'' は CLI のログイン
        account: (v) => { ports.account = v; controls.paint(); ports.chooseSettings({ account: v }); warmEfforts({ account: v }); },
        // 接続先の一覧で CLI のログイン・アカウントを選んだ（互換を選んでいれば公式に戻す。1 回の予約で両方を書く）
        conn: ({ endpoint = "", account = "" }) => {
          const moved = endpoint !== (ports.endpoint ?? "");
          ports.endpoint = endpoint; ports.account = account;
          if (moved) { ports.model = ""; ports.effort = ""; }
          controls.paint();
          ports.chooseSettings(capsOn(composerHost(), ports.shownBackend ?? ports.activeBackendId()).compatEndpoints ? { endpoint, account } : { account });
          warmEfforts(moved ? { endpoint, account, model: "" } : { account });
        },
        effort: (effort) => { ports.effort = effort; controls.paint(); ports.chooseSettings({ effort, rememberEffort: true }); },
        // 自動圧縮の線。null は選んでいない（既定に戻す）。次のターンの頭から効く（core/server.mjs の reserveTurnSettings）
        context: (contextLimit) => { ports.chooseSettings({ contextLimit }); },
        mode: (v) => {
          ports.mode = v;
          controls.paint();
          // 新しい会話の欄（まだ会話が無い・作っている間）: 覚える印つきで集め、会話ができたらそこへ流す。
          // 以前はここで setPref を送り、新しい会話に届かないまま既定のモードだけを書き換えていた
          if (!ports.current) { ports.chooseSettings({ mode: v, rememberMode: true }); return; }
          if (ports.justCreated()) ports.noteDraftChange({ mode: v, rememberMode: true });
          const sessionId = ports.current, backend = ports.activeBackendId();
          const s = currentSession();
          if (s?.nextSettings?.backend && s.nextSettings.backend !== backend) {
            ports.reserveSettings({ mode: v, rememberMode: true });
            return;
          }
          // この会話の次の送信と、同じエージェントで作る会話の既定に使う
          ports.writeMode(sessionId, v).catch(() => {});
        },
        // モデルの面を開いた。候補を裏で取り直し、変わっていたら描き直す
        openModel: () => {
          const { session, backend, account, endpoint, hostId } = composerSelection();
          ports.revalidateVocab(backend, endpoint ? '' : account, vocabCwd(session), hostId);
          // 実行ファイルの版。ホストは覚えた版と公開中の版で答える（開くたびに CLI を起こしたり、取りに行ったりしない）
          if (capsOn(hostId, backend).cliSelection && !ports.runtime?.conversationOnly) {
            if (hostId) ports.hostAgents.readCli(hostId, backend); else void ports.cliSelection?.(backend)?.refresh();
          }
          const source = choicesOn(hostId);
          if (!source) return;
          const backends = backendsOn(hostId);
          source.usageSource.load(backend).catch(() => {});
          // エージェントの一覧で、ほかのエージェントの棒を出すかを決めるのに、そのアカウントの登録も要る（取ってあれば何もしない）
          const registered = () => backends.map((b) => source.accountList(b.id).length > 0).join();
          const before = registered();
          Promise.all(backends.filter((b) => b.id !== backend && capsOn(hostId, b.id).accounts).map((b) => source.loadAccounts(b.id)))
            .then(() => { if (registered() !== before && controls.panels.model.open) controls.paint(); }).catch(() => {});
        },
      },
    });
    // カーソル位置の「/」。候補はコンテキスト画面と同じ探索結果から来る（core の slashSkills）。
    // 送信・下書きの後片付けからも触るので、入力欄と送信の配線より先に用意する
    const slashSkills = ports.chatComposer.useSlash({
      cwd: () => ports.cwd.trim() || (ports.current && composerHost() ? "" : ports.draft.cwd || ""),
      backend: () => selectedBackend() || "",
      host: () => place.mainHostId,
      canCompact: () => ports.canCompactHere(),
      compactNote: () => t('compaction.agentManaged', { agent: ports.labelOf(selectedBackend()) }),
      load: ports.conversationRequests.slashSkills,
      off: () => ports.shellComposer.active || ports.composerEditor.inCode(),
    });
    return { controls, slashSkills };
  }

  return {
    chooseModel, retryWithModel, pendingChoice, composerSelection, selectedBackend, vocabCwd, adoptEfforts, syncTopbar, mountControls,
    mainHostId: () => place.mainHostId,
    hostNameOf: (hostId) => place.hostName(hostId),
    // 直接の接続先の一覧は running で届き、それだけでは入力欄を描き直さない。「手元 1 台だけか」の判定が変わったときだけ描き直す
    hostsChanged: () => { if (place.singleLocal() !== paintedSingleLocal) controls?.paint(); },
    placeHold,
    workspace: () => workspaceScope(gate.value),
    plusHosts,
    workspaceHostsSettled: gate.settled,
    defaultHost: () => place.defaultHostId,
    blockedHost: (hostId) => place.blockedHost(hostId),
    presetDraftHost: (hostId) => place.presetDraftMain(hostId),
    // 組織や複数のホストがある個人のワークスペースでは、新しい会話の欄を開くだけでサーバーに下書きを作らない（作るのは最初の送信。どのホストで作るかは送るときに決まり、
    // 先に手元へ作ると、つないでいない PC の「前の会話」に見えてしまう）
    // 止まっているクラウドがメインのときも同じ（作るのは newSession なので、欄を開いただけでクラウドを起こしてしまう）
    deferDraft,
    // 起動時はワークスペースの確定と、その通知で読み始めるホスト一覧を合わせて最長 1500 ms 待つ。
    deferDraftSettled: async () => {
      const limit = 1500;
      let timer;
      const timeout = new Promise(resolve => { timer = setTimeout(resolve, limit); });
      try {
        await workspaceReadyWithin(limit);
        // 所属だけが分かった時点では、保存したクラウドがまだ一覧になく、手元の PC が選ばれる。
        if (deferDraft() && !ports.drafts?.get('')?.hostId) return true;
        await Promise.race([gate.settled(), timeout]);
        return deferDraft();
      } finally {
        clearTimeout(timer);
      }
    },
    warmHosts: () => place.warmHosts(),
    // 会話だけの接続では、未選択の「子にも許可」をホストに書き込めない。
    applyNewChildHosts: (sessionId, hosts, options) => !hosts?.length && conversationOnly(options?.hostId)
      ? Promise.resolve() : place.applyNewSession(sessionId, hosts, options),
    settleChildHosts: (sessionId) => place.settle(sessionId),
  };
}
