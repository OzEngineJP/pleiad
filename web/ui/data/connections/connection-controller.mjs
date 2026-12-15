// 設定 › エージェントの「接続先」の一覧の状態と操作（DOM に触らない）。表示は web/ui/agents/ConnectionPanels.tsx。
// 開いている一覧・種類の選択・新しい会話の既定・ChatGPT・CLI のログアウトの確かめを持つ。
// 管理の面（Claude のアカウント・ほかのエージェントのアカウント・互換の接続先）は store が持ち、ここは開け閉めだけを束ねる。
import { composerAccount } from '../../../account-utils.mjs';

export function createConnectionController({
  state, readPanels, capsOf, accountList, loadAccounts, settingsOperations, renderAuth,
  refreshAuth, forgetVocab, syncTopbar, login, isRemote, notify, t, focusTargets, setupErrorLine,
}) {
  /** 「接続先」の一覧を開いているエージェント（'' は全部閉じ）。一度に開くのは 1 枚 */
  let openConnAgent = '';
  /** 「接続先の種類」（［＋ 接続先を追加］の次）を開いているエージェント（'' は閉じ） */
  let connAddOpen = '';

  /**
   * 新しい会話の既定の接続先（設定のカードの「· 新しい会話の既定」は 1 か所だけ）。
   * 互換の既定があればそれ。無ければ既定のアカウント（無い・消えたなら CLI のログイン）。保存の形は今のまま（既定の接続先・既定のアカウント）
   */
  function connDefaultOf(bid) {
    const { compatEndpoints } = readPanels();
    const caps = capsOf(bid);
    const ep = caps.compatEndpoints ? compatEndpoints.defaults()[bid] : '';
    if (ep && compatEndpoints.get(ep)) return { kind: 'endpoint', id: ep };
    const acct = composerAccount({ backend: bid, prefs: state.prefs ?? {}, kind: caps.accounts });
    if (acct && accountList(bid).some((a) => a.id === acct)) return { kind: 'account', id: acct };
    return { kind: 'cli', id: '' };
  }
  const connIsDefault = (bid, kind, id = '') => { const d = connDefaultOf(bid); return d.kind === kind && d.id === id; };
  /**
   * ［既定にする］。互換の接続先は既定の接続先を書く。アカウント・CLI のログイン（''）は既定のアカウントを書き、既定の接続先を公式に戻す
   * （サーバーの compatEndpointDefault が 1 回で両方を書く）
   */
  async function setConnDefault(bid, target) {
    const { compatEndpoints } = readPanels();
    // 失敗は設定の「いまのエラー行」へ。設定が開いていなければ（行が画面に無ければ）通知で出す
    const errorLine = setupErrorLine?.();
    if (errorLine) errorLine.textContent = '';
    try { await settingsOperations.defaultEndpoint(bid, target); }
    catch (error) {
      const text = t('conn.defaultFailed', { error: error.message });
      if (errorLine?.isConnected) errorLine.textContent = text;
      else notify(text);
      return;
    }
    if (target.account !== undefined) {
      // prefs の便りを待たずに印を移す（便りが来れば同じ値で上書きされる）
      const prefs = state.prefs ?? {};
      const value = target.account || null;
      state.prefs = { ...prefs, backends: { ...(prefs.backends ?? {}), [bid]: { ...(prefs.backends?.[bid] ?? {}), account: value } },
        ...(capsOf(bid).accounts === 'token' ? { claudeAccount: value } : {}) };
    }
    if (capsOf(bid).compatEndpoints) await compatEndpoints.load(true).catch(() => {});
    repaintConn();
  }
  /** 既定のアカウントの記憶の写し（prefs の便りで変わったときだけ描き直す） */
  const connPrefsSig = () => JSON.stringify([state.prefs?.claudeAccount ?? null,
    Object.entries(state.prefs?.backends ?? {}).map(([k, v]) => [k, v?.account ?? null])]);
  let connPrefsSeen = '';

  /** 頭の行の数を出すために一覧（アカウント・互換）を取りに行ったエージェント（変わったという便りで空にする） */
  const connAsked = new Set();
  const chatGptAvailable = b => b.chatGptConnection === true && !isRemote();
  const chatGpt = { status: {}, action: '', error: '', logout: '' };

  async function updateChatGpt(action, args) {
    const { compatEndpoints } = readPanels();
    if (action !== 'status' && action !== 'cancel' && chatGpt.action) return;
    if (action !== 'status' && action !== 'cancel') {
      chatGpt.action = action;
      chatGpt.error = '';
      renderAuth();
    }
    try {
      const status = await settingsOperations.chatGptConnection(action, args);
      if (action === 'status') chatGpt.status = { ...chatGpt.status, ...status };
      else chatGpt.status = status;
      if (action !== 'status') compatEndpoints.invalidate();
    } catch (error) {
      if (action !== 'status') chatGpt.error = error.message;
    } finally {
      if (action === chatGpt.action) chatGpt.action = '';
      repaintConn();
      if (action !== 'status') syncTopbar().catch(() => {});
    }
  }
  function askChatGptLogout(id) { chatGpt.logout = id; renderAuth(); }

  function askConnLists(b) {
    const { compatEndpoints } = readPanels();
    if (connAsked.has(b.id)) return;
    connAsked.add(b.id);
    if (chatGptAvailable(b)) void updateChatGpt('status');
    Promise.all([b.capabilities?.accounts ? loadAccounts(b.id) : null, b.capabilities?.compatEndpoints ? compatEndpoints.load().catch(() => []) : null])
      .then(() => repaintConn()).catch(() => {});
  }
  /** 既定・数が変わった: 設定のカードと、開いている一覧の面を描き直す（面は自分の store の購読で描き直る） */
  function repaintConn() {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    renderAuth();
    claudeAccounts?.repaint?.(); agentAccounts?.repaint?.(); compatEndpoints?.repaint?.();
  }
  /** 一覧の接続先の数と、対応が要る数（アカウントのログインがまだ・互換の確認に失敗・既定の CLI のログインが切れている） */
  function connCounts(b, st) {
    const { compatEndpoints } = readPanels();
    const accts = b.capabilities?.accounts ? accountList(b.id) : [];
    const eps = b.capabilities?.compatEndpoints ? compatEndpoints.list(b.id) : [];
    const cliBad = st.supported && (!st.loggedIn || st.expired) && !st.pending && !st.unconfirmed;
    const fix = accts.filter((a) => !a.ready).length + eps.filter((e) => e.ready === false).length + (cliBad && connDefaultOf(b.id).kind === 'cli' ? 1 : 0);
    return { n: 1 + accts.length + eps.length, fix };
  }

  /** 確かめを開いている CLI のログインのカード（エージェントの id。'' は閉じ。一度に 1 枚） */
  let logoutAsking = '';
  /** ログアウトを頼んで、答えを待っているエージェント（［ログアウト］を二度押させない） */
  const loggingOut = new Set();
  const focusAfter = (agent, sel) => { focusTargets.logout = { agent, sel }; };

  /** ［ログアウト］: 記述に確かめ（logoutConfirm）があれば、カードの中で確かめてから外す。無ければ今までどおりすぐ外す */
  function askLogout(b) {
    if (loggingOut.has(b.id)) return;
    if (!b.logoutConfirm) { authLogout(b); return; }
    logoutAsking = b.id;
    focusAfter(b.id, '.mp-confirm [data-confirm="no"]');
    renderAuth();
  }
  function cancelLogoutAsk(b) { logoutAsking = ''; focusAfter(b.id, '[data-act="logout"]'); renderAuth(); }
  function confirmLogout(b) { logoutAsking = ''; authLogout(b); }

  /** ログアウト。失敗は押したカードの中（CLI のログインのカード、接続先の一覧を持たないエージェントはそのカード）に出す */
  async function authLogout(b) {
    if (loggingOut.has(b.id)) return;
    loggingOut.add(b.id);
    state.logoutNote.delete(b.id);
    renderAuth();
    let failed = false;
    try {
      await settingsOperations.authLogout({ backend: b.id });
    } catch (e) {
      failed = true;
      state.logoutNote.set(b.id, t('settings.agents.logoutFailed', { agent: b.label, error: e.message }));
    } finally { loggingOut.delete(b.id); }
    forgetVocab(b.id);
    // 済んだら［ログインする］へ、失敗したら［ログアウト］へ焦点を戻す（描き直しでボタンが入れ替わるため）
    focusAfter(b.id, failed ? '[data-act="logout"]' : '[data-act="login"]');
    await refreshAuth().catch(() => renderAuth());
  }

  // ---------------------------------------------------------------- ［＋ 接続先を追加］と接続先の種類
  const addEnding = () => {
    // 追加の欄を閉じた（足し終えた・やめた）: 一覧の［＋ 接続先を追加］を戻し、そこへフォーカスを置く
    if (openConnAgent) focusAfter(openConnAgent, '[data-add]');
    renderAuth();
  };
  /** 種類を選ぶまでもなく公式（アカウント）を足す */
  function addOfficial(b) {
    const { claudeAccounts, agentAccounts } = readPanels();
    const kind = b.capabilities?.accounts;
    connAddOpen = '';
    if (kind === 'token') claudeAccounts.add().then(() => renderAuth());
    else if (kind === 'agent') { agentAccounts.add(); renderAuth(); }
  }
  function openAddKinds(b) {
    const kind = b.capabilities?.accounts, compat = Boolean(b.capabilities?.compatEndpoints);
    // 互換を持たないエージェントは、種類を選ぶまでもなく公式（アカウント）を足す
    if (!compat && kind) { addOfficial(b); return; }
    connAddOpen = b.id;
    focusAfter(b.id, '.conn-kinds .mp-preset');
    renderAuth();
  }
  function closeAddKinds(b) { connAddOpen = ''; focusAfter(b.id, '[data-add]'); renderAuth(); }
  function addCompat(b, presetId) {
    const { compatEndpoints } = readPanels();
    connAddOpen = '';
    compatEndpoints.startAdd(b.id, presetId).then(() => renderAuth());
  }
  function addChatGpt() { connAddOpen = ''; void updateChatGpt('login'); }
  /** 追加の欄が開いている間は［＋ 接続先を追加］を出さない */
  function adding(b) {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    const kind = b.capabilities?.accounts, compat = Boolean(b.capabilities?.compatEndpoints);
    return (kind === 'token' && claudeAccounts.openAgent === b.id && claudeAccounts.adding)
      || (kind === 'agent' && agentAccounts.openAgent === b.id && agentAccounts.adding)
      || (compat && compatEndpoints.openAgent === b.id && compatEndpoints.adding);
  }

  // ---------------------------------------------------------------- 開け閉め
  /** そのエージェントの一覧の面（アカウント・互換）のうち、まだ開いていないものを開く（片方だけが外から開かれたとき） */
  function openConnModules(id) {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    const b = state.backends.find((x) => x.id === id);
    if (!b || state.auth.get(id)?.installed === false) return;
    const caps = b.capabilities ?? {};
    if (caps.accounts === 'token' && claudeAccounts.openAgent !== id) claudeAccounts.open();
    if (caps.accounts === 'agent' && agentAccounts.openAgent !== id) agentAccounts.open(id);
    if (caps.compatEndpoints && compatEndpoints.openAgent !== id) compatEndpoints.open(id);
  }

  /**
   * 管理の面が（外から）開いた: そのエージェントの一覧を開き、ほかの面も開く（store の購読から呼ぶ）。
   * 一覧が開いているエージェントと同じなら何もしない
   */
  function panelOpened(agentId) {
    // アカウントの台帳を共有していても、一覧にいない台帳の持ち主へ切り替えない。
    if (!agentId || openConnAgent === agentId || !state.backends.some(b => b.id === agentId)) return;
    openConnAgent = agentId;
    connAddOpen = '';
    openConnModules(agentId);
    renderAuth();
  }

  /** 「接続」を全部畳む（面側も閉じて、途中の追加・ログインの流れも片付ける） */
  function closeAgentConns() {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    openConnAgent = ''; connAddOpen = '';
    claudeAccounts.close(); agentAccounts.close(); compatEndpoints.close();
    renderAuth();
  }

  /** カードの［接続先］。開いていれば畳み、畳んでいればそのエージェントの一覧を開く */
  function toggleAgentConn(b) {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    if (openConnAgent === b.id) { closeAgentConns(); return; }
    const st = state.auth.get(b.id) ?? {};
    const accounts = b.capabilities?.accounts && st.installed !== false;
    const endpoints = b.capabilities?.compatEndpoints && st.installed !== false;
    openConnAgent = b.id; connAddOpen = '';
    // 面の store が開くと設定の脇のメニューへフォーカスが移ることがある。［接続先］を押した人は、そこに残す
    if (accounts) (b.capabilities.accounts === 'token' ? claudeAccounts.open() : agentAccounts.open(b.id));
    if (endpoints) compatEndpoints.open(b.id);
    focusAfter(b.id, '.connect');
    renderAuth();
  }

  /** 設定のそのエージェントの一覧を（外から）開く。開いていなければ開いて返す */
  function revealAgentConns(bid) {
    const b = state.backends.find(agent => agent.id === bid);
    if (!b) return;
    if (openConnAgent !== bid) toggleAgentConn(b);
  }

  return {
    get openAgent() { return openConnAgent; },
    get addOpen() { return connAddOpen; },
    get logoutAsking() { return logoutAsking; },
    loggingOut, chatGpt, chatGptAvailable,
    refreshDefaults() {
      const signature = connPrefsSig();
      if (signature === connPrefsSeen) return;
      connPrefsSeen = signature;
      repaintConn();
    },
    invalidate() { connAsked.clear(); },
    invalidateChatGpt() {
      for (const backend of state.backends.filter(chatGptAvailable)) connAsked.delete(backend.id);
    },
    connDefaultOf, connIsDefault, setConnDefault, updateChatGpt, askChatGptLogout, askConnLists, connCounts, repaintConn,
    askLogout, cancelLogoutAsk, confirmLogout, authLogout, login,
    addEnding, addOfficial, openAddKinds, closeAddKinds, addCompat, addChatGpt, adding,
    panelOpened, closeAgentConns, toggleAgentConn, revealAgentConns,
  };
}
