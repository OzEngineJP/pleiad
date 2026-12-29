import { remoteBridge } from './shell-bridge.mjs';
import { isOtherHost, ownHostIdOrNull } from './host-ref.mjs';
import { notify } from './file-actions.mjs';
import { usableReport } from './agent-usable.mjs';
import { createRowKit } from './agent-row-core.mjs';
import { html } from './client-format.mjs';
import { paintAuthFailure } from './auth-expired.mjs';
import { tailInfo } from './resend-band.mjs';
import { createClaudeAccountsStore } from './ui/data/connections/claude-accounts-store.mjs';
import { createAgentAccountsStore } from './ui/data/connections/agent-accounts-store.mjs';
import { createCompatEndpointsStore } from './ui/data/connections/compat-endpoints-store.mjs';
import { createConnectionController } from './ui/data/connections/connection-controller.mjs';
import { weekUsage } from './header-usage.mjs';
import { lostText, CLAUDE_ROLES } from './compat-presets.mjs';

import { KIND_LABEL } from './compat-presets.mjs';
import { el } from './dom.mjs';
import { t } from './i18n.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';

export function createAgentAuthentication(dependencies) {
  const {
    openSettings, forgetVocab, effortsLoader, sessionStore, syncTopbar, state, settingsOperations,
    capsOf, accountList, loadAccounts, $, repaintSendFailures, sys, historyActions, historyBodies,
    messageRow, syncHistory, composerError, resendFrom, conversationRequests, rewindSend,
    messageAttachments, thread, wrap, relayoutBranches,
    append
  } = dependencies;

  /** 自分の窓が始めて、いま走っているログイン（backend id → 始めた時刻）。サーバーが pending を返さないエージェントでも、終わるまで待つ状態を保つ。
   *  ほかの窓のログインの終わりを取りこぼしても外れるよう、ログインの有効な時間（サーバーは 10 分で時間切れ）を過ぎたら外す */
  const loginActive = new Map();
  const LOGIN_HOLD_MS = 10 * 60 * 1000;
  function loginRunning(id) {
    const at = loginActive.get(id);
    if (at === undefined) return false;
    if (Date.now() - at > LOGIN_HOLD_MS) { loginActive.delete(id); return false; }
    return true;
  }

  /** 認証の状態を取り直す。refresh() は毎イベント走るので、ここは起動時とログイン / ログアウト・CLI 更新の後だけ */
  async function refreshAuth({ unsettled = false, probe = false, backend = null } = {}) {
    // unsettled: 使えると分かっているエージェントは読み直さない（裏の確かめ直しが、CLI を起こすのは「まだ変わりうるもの」だけ）
    const levels = unsettled ? usableNow().levels : null;
    const targets = levels ? state.backends.filter((b) => !state.auth.has(b.id) || levels.get(b.id)?.level !== 'usable') : state.backends;
    await Promise.all(targets.map(async (b) => {
      if (backend && b.id !== backend) return;
      const st = await settingsOperations.authStatus(b.id, probe).catch((e) => ({ supported: false, error: e.message }));
      // ログインの途中は、取り直した結果で「待っている」を消さない（行が「ログイン」に戻り、URL の欄が消え、二重に始められてしまう）
      state.auth.set(b.id, loginRunning(b.id) && !st.loggedIn && !st.pending ? { ...st, pending: true } : st);
    }));
    // 案内の窓（refresh が決める）を先に出し、その後に auth の行を描く。refresh が失敗しても行は必ず描く
    try { await dependencies.onboarding.refresh(); } finally { renderAuth(); }
    dependencies.noAgent?.sync();
  }

  /** 設定のカードの焦点の行き先。auth: ［ログイン］→［やめる］など押したボタンが消えるカード（{ agent, pending }）、logout: 接続先の一覧の中（{ agent, sel }） */
  const focusTargets = { auth: null, logout: null };
  const agentConnections = createConnectionController({
    state, capsOf, accountList, loadAccounts, settingsOperations, renderAuth, refreshAuth, forgetVocab,
    readPanels: () => ({ claudeAccounts: dependencies.claudeAccounts, agentAccounts: dependencies.agentAccounts, compatEndpoints: dependencies.compatEndpoints }),
    login: b => { focusTargets.auth = { agent: b.id, pending: true }; authLogin(b); },
    notify, t, focusTargets,
    setupErrorLine: () => $('setupError'),
  });
  const { connIsDefault, setConnDefault, askConnLists, connCounts, askLogout,
    revealAgentConns, closeAgentConns, toggleAgentConn } = agentConnections;

  /** 設定 › 接続先のそのエージェントを開く（入力欄の「接続先を管理…」・秘密情報と変数のページなど） */
  function openAgentConns(bid) {
    if ($('onboardingDialog').open) $('onboardingDialog').close();
    return dependencies.settingsConnection.openSettings('connections', bid ? ['agents', bid] : ['agents']);
  }

  /** ［やめる］を押して、ログインの終わりを待っているエージェント（描き直しても押せないままにする） */
  const authCancelling = new Set();

  /** Anthropic の規約（Claude Code の Legal and compliance。商用・消費者の規約と利用ポリシーへの入口） */
  const CLAUDE_TERMS_URL = "https://code.claude.com/docs/en/legal-and-compliance";

  /** 確かめ済みの互換の接続先を持つエージェントの id。読めなければ null（使えるかの判定は「分からない」に倒す。web/agent-usable.mjs） */
  let confirmedEndpoints = null;
  async function loadConfirmedEndpoints(force = false) {
    try {
      const list = await dependencies.compatEndpoints.load(force);
      confirmedEndpoints = new Set(list.filter((e) => e.verifiedAt).map((e) => e.agent));
    } catch { confirmedEndpoints = null; }
    return confirmedEndpoints;
  }
  /** 行の部品に渡すエージェントの形（状態は state.auth から読む） */
  const rowAgent = (b) => {
    const st = state.auth.get(b.id);
    return { id: b.id, label: b.label, capabilities: b.capabilities, installUrl: st?.installUrl, installCommand: st?.installCommand };
  };
  /** いま使えるエージェントの見立て（0 件かどうかの判定は 1 か所: web/agent-usable.mjs） */
  const usableNow = () => usableReport({ agents: state.backends, auth: state.auth, endpoints: confirmedEndpoints });
  /** 空の会話の中の「使えるエージェントがありません」（setupNoAgent で作る。作る前の描き直しでは触らない） */

  const agentRows = createRowKit({
    getAuth: (id) => state.auth.get(id),
    getEndpoints: () => confirmedEndpoints,
    isRemote: () => Boolean(remoteBridge(window)),
    termsUrl: CLAUDE_TERMS_URL,
    actions: {
      login: (b) => { focusTargets.auth = { agent: b.id, pending: true }; authLogin(state.backends.find((x) => x.id === b.id) ?? b); },
      cancel: (b) => { focusTargets.auth = { agent: b.id, pending: false }; cancelLogin(state.backends.find((x) => x.id === b.id) ?? b); },
      check: (b) => checkAuthNow(state.backends.find((x) => x.id === b.id) ?? b),
      sdk: () => installClaudeSdk(),
    },
    onChange: () => { renderAuth(); dependencies.onboarding.paint(); },
  });
  const authListeners = new Set();

  function renderAuth() {
    for (const id of authCancelling) if (!state.auth.get(id)?.pending) authCancelling.delete(id);
    for (const listener of authListeners) listener();
    if (!state.backends.length) { void setShownOnChange($("authNeed"), false); dependencies.syncAuthDot(); return; }
    const need = state.backends.filter(b => {
      const st = state.auth.get(b.id) ?? {};
      return st.installed !== false && st.supported && !st.loggedIn && !st.pending && !st.unconfirmed;
    }).map(b => b.label);
    const line = $("authNeed");
    // 使えるものが 1 つも無いと分かっているときは、その一言（押すと設定）。一部にだけログインが要るときは従来どおり
    const none = usableNow().count0;
    void setShownOnChange(line, none || need.length > 0);
    if (none) line.textContent = t("app.noUsableAgent");
    else if (need.length) {
      const names = need.join(t("app.listSeparator"));
      // スマホのアプリではログインはホストの PC で行う（行の押し先は設定。一覧の行と同じ言い方にそろえる）
      line.textContent = remoteBridge(window) ? `${names} · ${t("remote.loginOnHostShort")}` : t("app.authNeed", { agents: names });
    }
    dependencies.syncAuthDot();
    dependencies.noAgent?.sync();
    repaintSendFailures();
  }

  /** 手貼りした認可コードを渡す。失敗はそのカードの一文にして描き直す（true = 渡せた） */
  async function submitAuthCode(b, input) {
    try {
      await settingsOperations.authSubmit({ backend: b.id, input });
      return true;
    } catch (err) {
      state.authNote.set(b.id, t("settings.agents.loginFailed", { error: err.message }));
      renderAuth();
      dependencies.onboarding.paint();
      return false;
    }
  }

  /** 取得の状態を置き換えて描き直す。取り終えたら Claude のモデルの一覧を引き直させる */
  function setClaudeSdk(status) {
    const before = state.auth.get("claude");
    state.auth.set("claude", { ...(before ?? {}), sdk: status });
    if (status?.ready && before?.sdk && !before.sdk.ready) forgetVocab("claude");
    renderAuth();
    dependencies.onboarding.paint();
  }

  /** 「取得する」（同意して取る）。進みは claudeSdk イベントで届く。答えは取り終わったか失敗した後の状態 */
  function installClaudeSdk() {
    const sdk = state.auth.get("claude")?.sdk ?? {};
    setClaudeSdk({ ...sdk, fetching: sdk.fetching ?? { received: 0, total: null }, error: null });
    settingsOperations.installClaudeSdk()
      .then((status) => { if (status && typeof status.ready === "boolean") setClaudeSdk(status); })
      .catch((e) => setClaudeSdk({ ...sdk, fetching: null, error: { kind: "disk", message: e.message } }));
  }

  /**
   * ログインは完了まで返ってこない（サーバがコールバックを待つ。10 分で時間切れ）。応答待ちで画面を止めない。
   * fromRow は会話の失敗の行の［ログインし直す］（web/auth-expired.mjs）: 設定の面を開かず、済んだ・やめたの一行も会話に足さない。
   * そのときだけ、終わりを待てる約束（成功ならログインの状態、失敗・取り消しは reject）を返す
   */
  function authLogin(b, { fromRow = false } = {}) {
    if (remoteBridge(window)) { sys(html.t("remote.loginOnHost")); return Promise.resolve(null); }   // スマホのアプリからは始めない（renderAuth と同じ理由）
    state.auth.set(b.id, { ...(state.auth.get(b.id) ?? {}), supported: true, pending: true });
    loginActive.set(b.id, Date.now());
    state.authNote.delete(b.id);
    state.logoutNote.delete(b.id);
    renderAuth();
    dependencies.onboarding.paint();
    if (fromRow) rowLogins.add(b.id);
    let failure, result = null;
    const done = settingsOperations.authLogin({ backend: b.id })
      .then((r) => { result = r; })
      .catch((e) => { failure = e; })
      .finally(async () => {
        rowLogins.delete(b.id);
        loginActive.delete(b.id);
        state.authUrl.delete(b.id);
        forgetVocab(b.id);
        // やめた（［やめる］）は失敗として出さない。失敗の行から始めたものは、行が理由を出す
        if (failure && failure.code !== 'CANCELLED' && !fromRow) state.authNote.set(b.id, authFailureNote(failure));
        await refreshAuth().catch(() => {});
        // ログインが済んだ: 期限切れのまま待っているほかの失敗の行を［もう一度送る］にする（自動では送らない。始めた行は待っている最中なので触らない）
        if (!failure) authRowsSignedIn(b.id);
      })
      .then(() => { if (failure) throw failure; return result; });
    if (!fromRow) done.catch(() => {});
    return done;
  }

  /**
   * ［状態を確認］（受動で分からない接続を、明示の操作で確かめる）。
   * probe:true で CLI を起こしてよいのはこの明示操作だけ（通常の refreshAuth・設定の表示・定期の確認では付けない）
   */
  async function checkAuthNow(b) {
    try {
      const st = await settingsOperations.authStatus(b.id, true);
      // 確かめたのに、まだ確かめられない（時間切れ・起動の失敗）: 「確かめられなかった」として、初回の窓では選べる行にする（web/agent-usable.mjs の canPick）
      if (st) state.auth.set(b.id, st.unconfirmed ? { ...st, checkFailed: true } : st);
    } catch {
      // 確かめる呼び出し自体が失敗（CLI の起動失敗・切れた接続）。生の文は出さず固定の一文だけ添え、
      // 前の状態と supported は消さないので［状態を確認］［ログイン］の入口は残る
      state.auth.set(b.id, { ...(state.auth.get(b.id) ?? {}), checkFailed: true });
    }
    renderAuth();
    dependencies.onboarding?.paint();
  }

  /** カードに出す時間切れ・失敗の一文 */
  function authFailureNote(e) {
    if (e?.code === 'TIMEOUT') return t("settings.agents.loginTimedOut");
    // agy が断った理由（「Antigravity がログインを断りました: …」）はそれだけで 1 行。前置きを重ねない
    if (e?.code === 'AGY_LOGIN_REFUSED') return String(e.message ?? "");
    return t("settings.agents.loginFailed", { error: e?.message ?? "" });
  }

  /**
   * ［やめる］（設定のカード・初回の案内）。待っている authLogin は CANCELLED で返り、カードは未ログインに戻る（一文は出さない）。
   * ほかの窓が始めたログインもやめられる（その窓はサーバーの cancelled のイベントで待ちを畳む）
   */
  async function cancelLogin(b) {
    if (authCancelling.has(b.id)) return;
    authCancelling.add(b.id);
    dependencies.onboarding.paint();
    await settingsOperations.authCancel(b.id).catch(() => null);
    // 「やめる」を押したら、返事の中身によらず待ちを外し、いまの状態を読み直して描き直す（やめたの便りを取りこぼしても戻る）
    loginActive.delete(b.id);
    authCancelling.delete(b.id);
    await refreshAuth().catch(() => {});
  }

  // 失敗の行から始めたログイン（バックエンドの id）。設定の面を開かず、済んだの一行を会話に足さない（onAuthEvent）
  const rowLogins = new Set();
  // 会話の中の、ログインの期限切れの失敗の行（{ backend, row }。web/auth-expired.mjs の paintAuthFailure の返り）
  let authRows = [];
  function authRowsSignedIn(backend) {
    authRows = authRows.filter((x) => x.node.isConnected);
    for (const x of authRows) if (x.backend === backend) x.row.signedIn();
  }

  /**
   * ターンがログインの期限切れ（401）で失敗した行を、何が切れたかの一文と直す入口にする。
   * CLI のログインなら、設定の行にも期限切れを出す（server も覚えている。開いていない窓は次の authStatus で知る）
   */
  function authFailureRow(node, ev) {
    const b = state.backends.find((x) => x.id === ev.backend);
    const agent = b?.label ?? ev.backend ?? '';
    const auth = ev.auth;
    const pristine = ev.pristine === true;
    const before = auth.mode === 'cli' ? auth.email ?? state.auth.get(ev.backend)?.account ?? null : null;
    const accountName = auth.accountId ? accountList(ev.backend).find(a => a.id === auth.accountId)?.name ?? '' : '';
    // 別のホストの会話の失敗: ログインもアカウントの開き直しもそのホストの PC のこと。この PC のログインを始めず、設定の行も触らない
    let sessionHost = null;
    try { sessionHost = ev.sessionId ? dependencies.hostOfSession?.(ev.sessionId) ?? null : null; } catch { /* 持ち主が分からない会話は、この PC のものとして扱わない（別のホストとも決めない） */ }
    const elsewhere = isOtherHost(sessionHost);
    const row = paintAuthFailure(node, {
      auth, pristine, agent, accountName, before, remote: Boolean(remoteBridge(window)) || !b, elsewhere,
      login: () => authLogin(b, { fromRow: true }),
      cancel: () => historyActions.cancelLogin(ev.backend).catch(() => {}),
      resend: ({ auto }) => resendFailedTurn({ sessionId: ev.sessionId, messageId: ev.messageId, node, auto, pristine, auth, agent }),
      reissue: () => auth.mode === 'token' || auth.mode === 'connectorsLogin' ? dependencies.claudeAccounts.open({ usageLogin: auth.accountId }) : dependencies.agentAccounts.open(ev.backend),
      project: historyBodies.auth(node),
    });
    if (elsewhere) return;
    authRows = authRows.filter((x) => x.node.isConnected);
    authRows.push({ backend: ev.backend, node, row });
    const st = state.auth.get(ev.backend);
    // 保存された中断から描いた行（stored）は、もうログインし直したかもしれないので、設定の行の期限切れには数えない
    if (!ev.stored && auth.mode === 'cli' && st?.loggedIn && !st.expired) { state.auth.set(ev.backend, { ...st, expired: true }); renderAuth(); }
  }

  /** 失敗したターンの自分の発言の行（.m）。送信待ちの id の行、無ければ失敗の行より前の最後の自分の発言 */
  function failedUserRow(node, messageId) {
    const own = messageRow(messageId)?.querySelector('.m[data-role="user"]');
    if (own) return own;
    for (let w = node.closest('.mw')?.previousElementSibling; w; w = w.previousElementSibling) {
      const m = w.querySelector(':scope .m[data-role="user"]');
      if (m) return m;
    }
    return null;
  }

  /**
   * 失敗した発言をもう一度送る（ログインし直したあと）。同じ会話の中で、その発言の手前まで巻き戻して送り直す（「再送信」と同じ rewindSend）。
   * 巻き戻すので、失敗した発言と失敗の返答は履歴に二重に残らない。何も出ていないターン（pristine）で、後ろに自分の発言も走っている返答も無いときだけ
   * 確かめずに送る。そうでなければ（auto なら送らずに false）、いつもの「再送信」（消えるものを入力欄の上の帯で確かめる）に任せる。
   * auto で送れたら、送り直した発言の手前に「ログインし直して、もう一度送りました」の行を置く（元の失敗の行は巻き戻した範囲と一緒に消える）
   */
  async function resendFailedTurn({ sessionId, messageId, node, auto, pristine, auth, agent }) {
    if (state.current !== sessionId || !node.isConnected) return false;
    let m = failedUserRow(node, messageId);
    // 発言の uuid はターンの後の履歴の読み直し（syncHistory）で付く。まだなら読み直す
    if (m && !m.dataset.uuid) { await syncHistory().catch(() => {}); m = failedUserRow(node, messageId); }
    if (!m?.dataset.uuid || state.current !== sessionId) {
      if (!auto) composerError(t('chat.resend.failed', { error: t('chat.message.notSaved') }));
      return false;
    }
    const confirm = async () => { if (!auto) await resendFrom(m, false); return false; };
    if (!pristine) return confirm();
    const data = await conversationRequests.loadSession(sessionId).catch(() => null);
    if (!data || state.current !== sessionId || !m.isConnected) return false;
    const index = data.messages.findIndex((x) => x.uuid === m.dataset.uuid);
    if (index < 0) return confirm();
    const tail = tailInfo(data.messages, index, { running: (dependencies.currentActivity?.() ?? state).runningIds.has(sessionId), forkOnly: Boolean(dependencies.conversationRows.find(sessionId)?.delegation) });
    if (tail.users > 0 || tail.running || tail.forkOnly || tail.files) return confirm();
    return rewindSend({ m, source: sessionId, tail, text: data.messages[index].text ?? '', attached: messageAttachments(data, index),
      after: auto ? () => placeResentNote(auth, agent) : null });
  }

  /** 送り直した発言（会話の最後の自分の発言）の手前に「ログインし直して、もう一度送りました」の行を置く */
  function placeResentNote(auth, agent) {
    const users = thread.querySelectorAll('.m[data-role="user"]');
    const target = users[users.length - 1]?.closest('.mw');
    const node = sys('', { mount: false });
    node.classList.add('turn-failed', 'auth-fail');
    historyBodies.authResent(node, { auth, agent });
    const w = wrap(node);
    if (target) target.before(w); else thread.append(w);
    relayoutBranches();
  }

  function onAuthEvent(ev) {
    const b = state.backends.find((x) => x.id === ev.backend);
    const name = b?.label ?? ev.backend ?? "";
    if (ev.phase === "url") {
      // ほかの窓が始めたログインでも、待っている間はカードに［やめる］を出す
      state.auth.set(ev.backend, { ...(state.auth.get(ev.backend) ?? {}), supported: true, pending: true });
      state.authNote.delete(ev.backend);
      // URL はホストの窓にだけ出す（スマホのアプリで開いても、ログインの戻り先はホストの PC。docs/specs/remote-relay.md）
      if (remoteBridge(window)) { renderAuth(); dependencies.onboarding.paint(); return; }
      // URL はサーバ経由とはいえ外から来うる。http(s) だと確かめたものだけリンクにする（web/auth-link-utils.mjs）
      state.authUrl.set(ev.backend, { url: String(ev.url ?? ""), message: ev.message ? String(ev.message) : "" });
      renderAuth();
      dependencies.onboarding.paint();             // 初期設定ダイアログの中でログインを始めたときは、そちらに出す
      // 設定・初回の案内から始めたログインは、カード（行）が待っている様子と開く・写す入口を出すので、会話に URL の一行を足さない
      // 開いている設定・案内はそのまま（開き直すと、押した［やめる］から焦点が外れる）
      if (!rowLogins.has(ev.backend)) { if (!dependencies.onboarding.isOpen()) openSettings(); return; }
      // 会話の失敗の行から始めたログインは、設定の面を開かず、その行に開く・写す入口を出す（URL の一行も会話に残す）
      authRows = authRows.filter((x) => x.node.isConnected);
      for (const x of authRows) if (x.backend === ev.backend) x.row.authUrl?.(String(ev.url ?? ""));
      const row = el("div", "m sys", t("settings.agents.loginUrl", { agent: name }));
      const url = String(ev.url ?? "");
      const a = el("a", null, url);
      if (/^https?:\/\//i.test(url)) { a.href = url; a.target = "_blank"; a.rel = "noreferrer"; }
      row.append(a);
      if (ev.message) row.append(el("span", null, ` ${ev.message}`));
      return append(row);
    }
    state.authUrl.delete(ev.backend);
    loginActive.delete(ev.backend);
    const fromRow = rowLogins.has(ev.backend);
    // やめた（どの窓の［やめる］でも）: 一文は出さず、未ログインに戻す
    if (ev.phase === "cancelled") { refreshAuth().catch(() => {}); return; }
    if (ev.phase === "error") { if (!fromRow) state.authNote.set(ev.backend, authFailureNote(ev)); }
    // 失敗の行から始めたログインは、その行が「✓ ログインしました」に替わるので、会話に一行を足さない
    else if (!fromRow) {
      sys(html.t("settings.agents.loginMessage", { agent: name, message: ev.message ?? t("settings.agents.loginDone") }));
      // ほかの窓・設定からのログイン。期限切れのまま待っている失敗の行を［もう一度送る］にする
      if (ev.phase === "done") authRowsSignedIn(ev.backend);
    }
    refreshAuth().catch(() => {}).finally(() => {
      // CLI のログインが済んだ: チャンネルのスレッドの「ログインし直す」の待ちも解く（web/channels/thread.mjs の connChanged）
      if (ev.phase === "done") { try { dependencies.channelsUi.connChanged(); } catch { /* 画面がまだ無いとき */ } }
    });
  }

  // ---------------------------------------------------------------- 入力欄の combo
  // 人間が入力する箇所は同時に候補も出す。

  /**
   * 互換の接続先の会話で Web 検索が失敗したら、そのカードに理由を一文足す（画面 4）。
   * エージェントの失敗文だけでは接続先が原因だと分からないため。公式の会話では何もしない。
   * sessionId はカードのある会話（作業の詳細では子の会話。既定はメインパネルの会話）
   */
  function noteEndpointFailure(card, result, sessionId = state.current) {
    if (!card || !(result?.isError ?? result?.is_error) || !/^(WebSearch|webSearch|web_search)$/.test(card.dataset?.tool ?? "")) return;
    const s = dependencies.conversationRows.find(sessionId);
    if (!s?.compatEndpoint) return;
    const host = dependencies.conversationRows.hostOf(sessionId);
    const hostId = host || ownHostIdOrNull();
    const details = endpoint => {
      if (dependencies.openNotificationTarget) return dependencies.openNotificationTarget({ settings: 'conn:' + endpoint.agent, hostId });
      // ブラウザーとスマホの案内は従来のまま。
      return host ? dependencies.settingsConnection.openSettings('remote') : openAgentConns(endpoint.agent);
    };
    if (!host) return paintEndpointNote(card, dependencies.compatEndpoints.get(s.compatEndpoint), details);
    // ほかのホストの会話の接続先は、そのホストの一覧から名前を引く。接続先の設定はその PC のものなので、「詳細」はそこを開く口へ案内する
    dependencies.requestHost('compatEndpoints', { hostId: host })
      .then(r => paintEndpointNote(card, r?.endpoints?.find(e => e.id === s.compatEndpoint), details))
      .catch(() => {});
  }

  function paintEndpointNote(card, endpoint, openDetails) {
    if (!endpoint || card.querySelector(".tc-endpoint-note")) return;
    const note = el("p", "tc-endpoint-note", t("chat.endpoint.noWebSearch", { name: endpoint.name }));
    const more = el("button", "clink", t("chat.endpoint.details")); more.type = "button";
    more.onclick = () => openDetails(endpoint);
    note.append(" ", more);
    card.append(note);   // 畳んだ詳細（details）の外に置く。畳んでいても見える
  }

  function connectionEvent(ev) {
    switch (ev.type) {
      // Claude Agent SDK の取得の状態。prompt は、同意が無いまま Claude の会話を始めようとした（取得の案内を開く）
      case 'claudeSdk': {
        if (!ev.status) break;
        const { prompt, ...status } = ev.status;
        setClaudeSdk(status);
        if (prompt) openSettings();
        break;
      }
      case 'claudeAccountsChanged':
        dependencies.claudeAccounts.invalidate();
        forgetVocab(dependencies.claudeAccounts.agent);
        window.dispatchEvent(new CustomEvent('pleiad:claude-accounts-changed'));
        agentConnections.invalidate(); renderAuth();
        try { dependencies.channelsUi.connChanged(); } catch {}
        try { dependencies.workConnectionsChanged?.(dependencies.claudeAccounts.agent); } catch {}
        break;
      case 'agentAccountsChanged':
        dependencies.agentAccounts.invalidate(ev.backend);
        forgetVocab(ev.backend);
        agentConnections.invalidate(); renderAuth();
        try { dependencies.channelsUi.connChanged(); } catch {}
        try { dependencies.workConnectionsChanged?.(ev.backend ?? null); } catch {}
        break;
      case 'compatEndpointsChanged':
        dependencies.compatEndpoints.invalidate();
        effortsLoader.invalidate(selection => Boolean(selection.endpoint));
        sessionStore.invalidateHeader();
        syncTopbar().catch(() => {});
        // 数と既定の印は取り直した一覧で描く（askConnLists が読み終えてから描き直す）
        agentConnections.invalidate(); renderAuth();
        try { dependencies.channelsUi.connChanged(); } catch {}
        try { dependencies.workConnectionsChanged?.(null); } catch {}
        // 設定 › 委譲の互換の接続先の候補（名前・「使えない（確認に失敗）」）を取り直す
        break;
    }
  }

  function authEvent(ev) {
    switch (ev.type) {
      case "auth":
        // アカウントのログイン（Claude 以外。web/ui/data/connections/agent-accounts-store.mjs）は accountId 付き
        if (ev.accountId) { dependencies.agentAccounts.authEvent(ev); return; }
        return onAuthEvent(ev);
    }
  }

  return {
    agentConnections, connIsDefault, setConnDefault, askConnLists, connCounts, askLogout,
    revealAgentConns, closeAgentConns, toggleAgentConn,
    authCancelling, rowAgent, usableNow, agentRows, authListeners, focusTargets,
    refreshAuth, openAgentConns, loadConfirmedEndpoints, renderAuth, submitAuthCode, authLogin, checkAuthNow,
    authFailureRow, resendFailedTurn, noteEndpointFailure,
    get confirmedEndpoints() { return confirmedEndpoints; }, connectionEvent,
    authEvent
  };
}

/** 次のターンで使う接続先。エージェントだけを変える予約は公式の接続先に戻る。 */
export function endpointOf(session) {
  if (!session) return "";
  const next = session.nextSettings;
  return next?.endpoint ?? (next && next.backend !== session.backend ? "" : session.compatEndpoint ?? "");
}

export function createConnectionChoices(dependencies) {
  const {
    requestHost, sessionStore, $, forgetVocab, agentConnections, renderAuth, connIsDefault,
    setConnDefault, labelOf, capsOf, state, effortsLoader, syncTopbar,
    openAgentConns
  } = dependencies;
  let compatEndpoints,
    connChoices;

  // Claude のアカウントの設定（web/ui/data/connections/claude-accounts-store.mjs）。入力欄のチップが候補を引くので、controls より先に作る
  const openSettings = () => {
    if (dependencies.frame?.settingsPageOpen('connections/agents')) return;
    if ($('onboardingDialog').open) $('onboardingDialog').close();
    dependencies.onboarding.open('connections/agents');
  };
  // loginHost: 画面の PC と別のホストの口で開くとき（web/ui/data/settings-connections.mjs）
  const claudeAccounts = createClaudeAccountsStore({ ...dependencies.loginHost, cmd: requestHost, requests: sessionStore.connections.claude, openSettings,
    onChange: () => { forgetVocab(claudeAccounts.agent); agentConnections.invalidate(); renderAuth(); },
    isDefault: (id) => connIsDefault(claudeAccounts.agent, 'account', id),
    makeDefault: (id) => setConnDefault(claudeAccounts.agent, { account: id }),
    onAddEnd: () => agentConnections.addEnding() });
  // Claude 以外のエージェントのアカウントの設定（web/ui/data/connections/agent-accounts-store.mjs）
  const agentAccounts = createAgentAccountsStore({ ...dependencies.loginHost, cmd: requestHost, labelOf, requests: sessionStore.connections.accounts, openSettings,
    onChange: backend => { forgetVocab(backend); agentConnections.invalidate(); renderAuth(); },
    isDefault: (bid, id) => connIsDefault(bid, 'account', id),
    makeDefault: (bid, id) => setConnDefault(bid, { account: id }) });
  const view = connectionView({
    capsOf, state, connIsDefault, claudeAccounts, agentAccounts, openAgentConns,
    get compatEndpoints() { return compatEndpoints; },
    get usageSource() { return dependencies.usageSource; },
  });
  const { loadAccounts, accountList, accountOptionsOf, endpointViewOf } = view;

  function startEndpoints() {
    // 互換の接続先の設定（web/ui/data/connections/compat-endpoints-store.mjs）。入力欄の面が候補を引くので、controls より先に作る
    compatEndpoints = createCompatEndpointsStore({ cmd: requestHost, requests: sessionStore.connections.endpoints,
      openSettings,
      openPage: name => $(`${name}Tab`)?.click(),
      onChange: () => { effortsLoader.invalidate(selection => Boolean(selection.endpoint)); sessionStore.invalidateHeader(); syncTopbar().catch(() => {}); renderAuth(); },
      onAddEnd: () => agentConnections.addEnding() });
    // 管理の面が外から開かれたら、そのエージェントの「接続先」の一覧を開く（面は一覧の中に React で出る）
    for (const store of [claudeAccounts, agentAccounts, compatEndpoints]) store.subscribe(() => agentConnections.panelOpened(store.openAgent));
    return { compatEndpoints };
  }

  function connectChoices() {
    /**
     * 接続先の候補の取得口（メインの入力欄と同じ部品で、選んでいる値だけ呼び手のもの）。子の会話のモーダルの入力欄・bot のページが使う。
     * 登録が無く選んでもいないアカウントの節、選べないエージェントの接続先の節は出さない（syncAccount / syncEndpoint と同じ）
     */
    connChoices = {
      load: async (backend) => {
        await Promise.all([loadAccounts(backend), capsOf(backend).compatEndpoints ? compatEndpoints.load().catch(() => []) : null]);
      },
      accounts: (backend, value, model) => {
        if (!capsOf(backend).accounts) return null;
        if (!accountList(backend).length && !value) return null;
        return accountOptionsOf(backend, value, dependencies.usageSource.get(backend)?.quota, model);
      },
      endpointView: (backend, selected) => (capsOf(backend).compatEndpoints ? endpointViewOf(backend, selected) : null),
      hasAccounts: (backend) => accountList(backend).length > 0,
    };
    return { connChoices };
  }

  return {
    claudeAccounts, agentAccounts, ...view, startEndpoints,
    connectChoices
  };
}

/** 入力欄と右クリックの表示。登録・認証・既定・使用量を同じホストから受け取る。 */
export function connectionView(dependencies) {
  const { capsOf, state, connIsDefault, claudeAccounts, agentAccounts, openAgentConns } = dependencies;
  /** エージェントのアカウントの一覧（共通の形 { id, name, ready }）。取ってあるもの（同期） */
  function accountList(bid) {
    const kind = capsOf(bid).accounts;
    if (kind === 'token') return claudeAccounts.list().map((a) => ({
      id: a.id, name: a.name, ready: Boolean(a.usageLogin), expired: Boolean(a.usageExpired), connectors: a.connectors ?? null,
    }));
    if (kind === 'agent') return agentAccounts.list(bid).map((a) => ({ id: a.id, name: a.name, ready: Boolean(a.hasCredential) }));
    return [];
  }
  /** エージェントのアカウントの一覧を取り直す */
  async function loadAccounts(bid) {
    const kind = capsOf(bid).accounts;
    if (kind === 'token') await claudeAccounts.load().catch(() => []);
    else if (kind === 'agent') await agentAccounts.load(bid).catch(() => []);
    return accountList(bid);
  }

  /**
   * 登録した Claude アカウントの claude.ai のコネクターの、モデルの面の 2 行目の短い文。
   * スイッチがオンのアカウントだけ（サーバーの enrichClaudeAccountsList が connectors を足す）。止まっていれば warn
   */
  // i18n-dynamic: composer.account.connectors.why.
  function connectorsNote(c) {
    if (!c?.enabled) return null;
    if (c.status !== 'ok') {
      const key = c.blockKind === 'env' && c.blockScope === 'settings' ? 'settings' : (c.blockKind ?? 'login');
      return { text: t('composer.account.connectors.stopped', { why: t(`composer.account.connectors.why.${key}`) }), warn: true };
    }
    if (c.connectedCount == null) return null;
    return { text: c.needsAuthCount ? t('composer.account.connectors.countAuth', { n: c.connectedCount, auth: c.needsAuthCount }) : t('composer.account.connectors.count', { n: c.connectedCount }) };
  }

  /** 「CLI のログイン」の接続先の 2 行目（公式 · ログイン中のメール。メールが分からなければ「公式」） */
  function cliLoginSub(bid) {
    const st = state.auth.get(bid);
    return st?.loggedIn && st.account ? t("conn.officialAs", { email: st.account }) : t("conn.official");
  }

  function accountOptionsOf(backend, value, quota, model) {
    const list = accountList(backend);
    return [
      { value: "", label: t("conn.cliLogin"), hint: cliLoginSub(backend), usage: weekUsage(quota, "", model), isDefault: connIsDefault(backend, "cli") },
      ...list.map((a) => ({ value: a.id, label: a.name, hint: a.ready ? t("conn.official") : t("conn.subSignedOut"), warn: !a.ready,
        usage: a.ready ? weekUsage(quota, a.id, model) : null, conn: a.ready ? connectorsNote(a.connectors) : null, isDefault: connIsDefault(backend, "account", a.id) })),
      ...(value && !list.some((a) => a.id === value) ? [{ value, label: t("chat.endpoint.deleted"), hint: t("chat.account.chooseAgain"), gone: true }] : []),
    ];
  }

  function accountLabel(id, bid = null) {
    if (!id) return defaultEndpointLabel(bid);
    const lists = bid ? [accountList(bid)] : state.backends.map((b) => accountList(b.id));
    return lists.flat().find((a) => a.id === id)?.name ?? t("chat.endpoint.deleted");
  }

  function defaultEndpointLabel(bid) {
    return state.backends.find(b => b.id === bid)?.defaultConnectionLabel ?? t("conn.cliLogin");
  }

  function endpointLabel(id) {
    return dependencies.compatEndpoints.get(id)?.name ?? t("chat.endpoint.deleted");
  }

  /** 接続先の値と口（選んでいる接続先 selected を渡す版。子の会話のモーダルの入力欄もこれで作る） */
  function endpointViewOf(bid, selected) {
    const list = dependencies.compatEndpoints.list(bid);
    const row = list.find((e) => e.id === selected) ?? null;
    const where = (e) => `${KIND_LABEL[e.kind]} · ${e.baseUrl.replace(/^https?:\/\//, "")}`;
    return {
      selected, row, lost: lostText(bid),
      roleNames: bid === "claude" ? CLAUDE_ROLES.map((r) => [r.key, r.short]) : [],
      // 先頭は CLI のログイン（アカウントの節が無い面ではこれが公式の行。web/composer-controls.mjs の connOptions）
      options: [
        { value: "", label: defaultEndpointLabel(bid), sub: cliLoginSub(bid), usage: weekUsage(dependencies.usageSource.get(bid)?.quota, ""), isDefault: connIsDefault(bid, "cli") },
        ...list.map((e) => ({ value: e.id, label: e.name, isDefault: connIsDefault(bid, "endpoint", e.id), warn: e.ready === false,
          sub: e.ready === false ? t("conn.subFailed", { kind: where(e) }) : where(e), title: `${e.name}（${e.baseUrl}）` })),
        ...(selected && !row ? [{ value: selected, label: t("chat.endpoint.deleted"), sub: t("chat.account.chooseAgain"), gone: true }] : []),
      ],
      manage: openAgentConns && (() => openAgentConns(bid)),
    };
  }


  return { accountList, loadAccounts, accountOptionsOf, accountLabel, defaultEndpointLabel, endpointLabel, endpointViewOf };
}
