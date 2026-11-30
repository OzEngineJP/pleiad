import { authLinks } from './auth-links.mjs';
import { composerAccount } from './agent-accounts.mjs';
import { KIND, KIND_LABEL, PRESETS } from './compat-presets.mjs';
import { connCard, connConfirm } from './conn-card.mjs';
import { el } from './dom.mjs';
import { t } from './i18n.mjs';

/** Connection lists, account panels, and their focus within agent settings. */
export function createAgentConnections({
  state, readPanels, capsOf, accountList, loadAccounts, settingsOperations, renderAuth,
  refreshAuth, forgetVocab, syncTopbar, login, openPlusPage, plusSignedIn, isRemote, notify,
}) {
  const byId = id => document.getElementById(id);
  /** 「接続先」の一覧を開いているエージェント（'' は全部閉じ）。一度に開くのは 1 枚 */
  let openConnAgent = '';
  /** 「接続先の種類」（［＋ 接続先を追加］の次）を開いているエージェント（'' は閉じ） */
  let connAddOpen = '';

  /** 接続先の一覧の中の 1 節（管理の面が入る枠。見出しは置かない。ADR 0359） */
  function connSection(which) {
    const sec = el('section', 'conn-sec');
    sec.dataset.sec = which;
    sec.append(el('div', 'conn-slot'));
    return sec;
  }

  /**
   * 新しい会話の既定の接続先（設定のカードの「· 新しい会話の既定」は 1 か所だけ。ADR 0359）。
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
    const errorLine = byId('setupError');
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
  let chatGptStatus = {};
  let chatGptAction = '';
  let chatGptError = '';
  let chatGptLogout = '';

  async function updateChatGpt(action, args) {
    const { compatEndpoints } = readPanels();
    if (action !== 'status' && action !== 'cancel' && chatGptAction) return;
    if (action !== 'status' && action !== 'cancel') {
      chatGptAction = action;
      chatGptError = '';
      renderAuth();
    }
    try {
      const status = await settingsOperations.chatGptConnection(action, args);
      if (action === 'status') {
        chatGptStatus = { ...chatGptStatus, ...status };
      } else {
        chatGptStatus = status;
      }
      if (action !== 'status') compatEndpoints.invalidate();
    } catch (error) {
      if (action !== 'status') chatGptError = error.message;
    } finally {
      if (action === chatGptAction) chatGptAction = '';
      repaintConn();
      if (action !== 'status') syncTopbar().catch(() => {});
    }
  }

  function chatGptCards(b) {
    const cards = [];
    if (chatGptStatus.legacy) cards.push(el('p', 'mp-note mp-warn', t('chatgpt.legacy')));
    if (chatGptError || chatGptStatus.note || chatGptStatus.firstSignIn) {
      const message = chatGptError || (chatGptStatus.note === 'chatgpt.revokeUnconfirmed' ? t('chatgpt.revokeUnconfirmed')
        : chatGptStatus.note ? t('chatgpt.refreshRequired') : t('chatgpt.firstSignIn'));
      const notice = el('p', 'mp-note', message);
      notice.setAttribute('role', 'status');
      cards.push(notice);
    }
    if (chatGptAction === 'login' || chatGptStatus.pending) {
      cards.push(connCard({ name: 'ChatGPT', status: t('chatgpt.pending'), actions: [
        { label: t('conn.cancel'), onClick: () => updateChatGpt('cancel') },
      ] }));
    }
    for (const account of chatGptStatus.accounts ?? []) {
      const { id, endpointId, connected, planEnabled, limited, models } = account;
      const busy = Boolean(chatGptAction || chatGptStatus.pending);
      const isDefault = connIsDefault(b.id, 'endpoint', endpointId);
      const confirming = chatGptLogout === id;
      const usage = el('a', 'btn mp-link', t('chatgpt.manageUsage'));
      usage.href = 'https://chatgpt.com/settings/usage';
      usage.target = '_blank'; usage.rel = 'noopener noreferrer';
      const status = !connected ? t('conn.signedOut')
        : limited ? t('chatgpt.limitTurn')
        : !planEnabled ? t('chatgpt.consentRequired')
        : models.length ? t('chatgpt.usingPlan') : t('chatgpt.refreshRequired');
      cards.push(connCard({
        name: account.email ? 'ChatGPT · ' + account.email : 'ChatGPT',
        status, isDefault, confirming, warn: !connected || !planEnabled || limited || !models.length,
        actions: confirming ? [] : [
          !connected && { label: t('chatgpt.signIn'), disabled: busy, onClick: () => updateChatGpt('login', { id }) },
          connected && !planEnabled && { label: t('chatgpt.enablePlan'), disabled: busy, onClick: () => updateChatGpt('login', { id, consent: true }) },
          connected && planEnabled && !limited && { label: t('chatgpt.refreshModels'), disabled: busy, onClick: () => updateChatGpt('models', { id }) },
          limited && { label: t('chatgpt.resume'), disabled: busy, onClick: () => updateChatGpt('resume', { id }) },
          connected && planEnabled && !limited && models.length && !isDefault && {
            label: t('conn.makeDefault'), disabled: busy, onClick: () => setConnDefault(b.id, { endpoint: endpointId }),
          },
          connected && { label: t('conn.logout'), disabled: busy, onClick: () => { chatGptLogout = id; renderAuth(); } },
        ],
        extra: [
          connected && !confirming && usage,
          confirming && connConfirm({ text: t('chatgpt.logoutConfirm'), yesLabel: t('conn.logout'),
            onNo: () => { chatGptLogout = ''; renderAuth(); },
            onYes: () => { chatGptLogout = ''; void updateChatGpt('logout', { id }); } }),
        ],
      }));
    }
    return cards;
  }
  function askConnLists(b) {
    const { compatEndpoints } = readPanels();
    if (connAsked.has(b.id)) return;
    connAsked.add(b.id);
    if (chatGptAvailable(b)) void updateChatGpt('status');
    Promise.all([b.capabilities?.accounts ? loadAccounts(b.id) : null, b.capabilities?.compatEndpoints ? compatEndpoints.load().catch(() => []) : null])
      .then(() => repaintConn()).catch(() => {});
  }
  /** 既定・数が変わった: 設定のカードと、開いている一覧の面を描き直す */
  function repaintConn() {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    renderAuth();
    if (!claudeAccounts.panel.hidden) claudeAccounts.repaint();
    agentAccounts.repaint(); compatEndpoints.repaint();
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

  /** CLI のログインの接続先のカード（一覧の先頭。［ログインする］［既定にする］［ログアウト］。ログイン中のメールは状態の行。ADR 0359） */
  function cliLoginCard(b, st) {
    const remote = isRemote();
    const isDef = connIsDefault(b.id, 'cli');
    if (b.defaultConnectionLabel) {
      const signedIn = b.managedConnection || plusSignedIn();
      return connCard({
        name: b.defaultConnectionLabel, isDefault: isDef, dataset: { conn: 'cli' },
        status: signedIn ? t('conn.official') : t('conn.signedOut'), warn: !signedIn,
        actions: [
          !signedIn && !remote && { label: t('conn.login'), act: 'login', quiet: true, onClick: openPlusPage },
          !isDef && { label: t('conn.makeDefault'), act: 'default', onClick: () => setConnDefault(b.id, { endpoint: '' }) },
        ],
      });
    }
    const status = !st.supported ? (st.error ? t("settings.agents.statusError", { error: st.error }) : t("settings.agents.loginUnsupported"))
      : st.pending ? t('conn.pending')
      : st.expired ? t('conn.expired')
      : st.loggedIn ? (st.account ? t('conn.officialAs', { email: st.account }) : t('conn.signedIn'))
      : st.checkFailed ? t("settings.agents.checkFailed")
      : st.unconfirmed ? t("settings.agents.unconfirmed")
      : remote ? `${t('conn.signedOut')} · ${t("remote.loginOnHostShort")}` : t('conn.signedOut');
    const warn = Boolean(st.supported && !st.pending && !st.unconfirmed && (!st.loggedIn || st.expired));
    // ログインを待っている間の［やめる］は頭の行（初回の案内の行と同じ部品）が持つ
    const canLogin = !remote && st.supported && !st.pending && (!st.loggedIn || st.expired);
    // ログイン済みで外せる場面。Pleiad から外せるエージェント（能力の印 logout）は［ログアウト］、外せないもの（OpenCode・Antigravity）は押しても失敗するので
    // ボタンを出さず、状態の行の下に外し方を案内する（コマンドがあればそれと［コピー］、無ければ説明の 1 行）
    const signedIn = !remote && st.supported && st.loggedIn && !st.pending;
    // 状態が口の無いことを知らせたとき（logout: false。ACP の logout を返さない古い agy）は出さない
    const canLogout = Boolean(b.capabilities?.logout) && st.logout !== false;
    // i18n-dynamic: conn.logoutConfirm.
    // 外す前に確かめるエージェント（記述の logoutConfirm。1 つ目のログインをほかのアプリと共用する Antigravity）は、削除と同じ確かめをカードの中に出す
    const asking = signedIn && canLogout && Boolean(b.logoutConfirm) && logoutAsking === b.id;
    const busy = loggingOut.has(b.id);
    return connCard({
      name: t('conn.cliLogin'), isDefault: isDef, status, warn, dataset: { conn: 'cli' }, confirming: asking,
      note: state.logoutNote.get(b.id) ?? '',
      actions: [
        canLogin && { label: st.expired ? t('conn.relogin') : t('conn.login'), act: 'login', quiet: true,
          onClick: () => login(b) },
        !isDef && { label: t('conn.makeDefault'), act: 'default', onClick: () => setConnDefault(b.id, { account: '' }) },
        signedIn && canLogout && { label: t('conn.logout'), act: 'logout', disabled: busy, onClick: () => askLogout(b) },
      ],
      extra: [
        asking && connConfirm({ text: t(b.logoutConfirm), yesLabel: t('conn.logout'),
          onNo: () => { logoutAsking = ''; logoutFocus = { agent: b.id, sel: '[data-act="logout"]' }; renderAuth(); },
          onYes: () => { logoutAsking = ''; authLogout(b); } }),
        signedIn && !canLogout && logoutGuide(b),
      ],
    });
  }

  /** 確かめを開いている CLI のログインのカード（エージェントの id。'' は閉じ。一度に 1 枚） */
  let logoutAsking = '';
  /** ログアウトを頼んで、答えを待っているエージェント（［ログアウト］を二度押させない） */
  const loggingOut = new Set();
  /** 描き直しの後に焦点を置く所（{ agent, sel }。確かめを開いた・閉じた・ログアウトが済んだ） */
  let logoutFocus = null;

  /** ［ログアウト］: 記述に確かめ（logoutConfirm）があれば、カードの中で確かめてから外す。無ければ今までどおりすぐ外す */
  function askLogout(b) {
    if (loggingOut.has(b.id)) return;
    if (!b.logoutConfirm) { authLogout(b); return; }
    logoutAsking = b.id;
    logoutFocus = { agent: b.id, sel: '.mp-confirm [data-confirm="no"]' };
    renderAuth();
  }

  /** 外せないエージェントの「CLI のログイン」のカードに出す外し方の案内。外すコマンド（logoutCommand）があれば 1 文 + コマンドと［コピー］、
   *  無いもの（agy の口が無い古い版）は、その CLI 側で外す説明の 1 行だけ（名前は埋め込み、エージェントで分けない） */
  function logoutGuide(b) {
    if (!b.logoutCommand) return el('div', 'mp-note conn-guide', t('conn.logoutElsewhere', { agent: b.label }));
    const guide = el('div', 'mp-note conn-guide');
    guide.append(el('span', null, t('conn.logoutGuide')), authLinks(b.logoutCommand));
    return guide;
  }

  /** 一覧の下の［＋ 接続先を追加］と、押した後の「接続先の種類」（公式 1 つ・互換のプリセット）。追加の欄が開いている間は出さない */
  function connAddArea(b) {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    const box = el('div', 'conn-add');
    const kind = b.capabilities?.accounts, compat = Boolean(b.capabilities?.compatEndpoints);
    const adding = (kind === 'token' && claudeAccounts.openAgent === b.id && claudeAccounts.adding)
      || (kind === 'agent' && agentAccounts.openAgent === b.id && agentAccounts.adding)
      || (compat && compatEndpoints.openAgent === b.id && compatEndpoints.adding);
    if (adding) { box.hidden = true; return box; }
    const official = () => {
      connAddOpen = '';
      if (kind === 'token') claudeAccounts.add().then(() => renderAuth());
      // 記述に注意（accountAddNotice）があるエージェントは、モーダルで［理解して追加する］を押してから名前の欄が開く
      else if (kind === 'agent') agentAccounts.add({ notice: b.accountAddNotice ?? null }).then(() => renderAuth());
    };
    const closeKinds = () => { connAddOpen = ''; renderAuth(); byId("authSec").querySelector(`[data-agent="${b.id}"] [data-add]`)?.focus(); };
    if (connAddOpen !== b.id) {
      const add = el('button', 'btn mp-link', t('conn.add'));
      add.type = 'button'; add.dataset.add = b.id;
      add.onclick = (e) => {
        e.stopPropagation();
        // 互換を持たないエージェントは、種類を選ぶまでもなく公式（アカウント）を足す
        if (!compat && kind) { official(); return; }
        connAddOpen = b.id; renderAuth();
        byId("authSec").querySelector(`[data-agent="${b.id}"] .conn-kinds .mp-preset`)?.focus();
      };
      box.append(add);
      return box;
    }
    const stage = connCard({ name: t('conn.kindTitle'), actions: [{ label: t('conn.cancel'), onClick: closeKinds }] });
    stage.classList.add('is-open', 'conn-kinds');
    stage.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeKinds(); } };
    const preset = (name, hint, onClick, id) => {
      const p = el('button', 'mp-preset');
      p.type = 'button'; p.dataset.kind = id;
      p.append(el('span', null, name), el('small', null, hint));
      p.onclick = (e) => { e.stopPropagation(); onClick(); };
      return p;
    };
    const group = (label, buttons) => {
      const g = el('div', 'mp-presets');
      g.setAttribute('role', 'group'); g.setAttribute('aria-label', label);
      g.append(...buttons);
      stage.append(el('div', 'conn-kind-h', label), g);
    };
    if (kind) group(t('conn.kindOfficial'), [preset(t('conn.officialPreset'), t('conn.officialHint', { agent: b.label }), official, 'official')]);
    if (chatGptAvailable(b)) {
      const button = el('button', 'btn chatgpt-sign-in', t('chatgpt.signIn'));
      button.type = 'button'; button.setAttribute('data-oai-siwc-button', '');
      button.disabled = Boolean(chatGptAction || chatGptStatus.pending);
      button.onclick = () => { connAddOpen = ''; void updateChatGpt('login'); };
      stage.append(button, el('p', 'mp-note', t('chatgpt.hint')));
    }
    if (compat) {
      const defaultKind = KIND[b.id];
      const presets = PRESETS[b.id] ?? [];
      const multipleKinds = presets.some(p => p.kind && p.kind !== defaultKind);
      const label = multipleKinds ? t('compat.form.apiKey') : t('conn.kindCompat', { kind: KIND_LABEL[defaultKind] ?? '' });
      group(label, presets.map((p) => preset(p.name, p.hint ?? '', () => {
        connAddOpen = '';
        compatEndpoints.startAdd(b.id, p.id).then(() => renderAuth());
      }, p.id)));
    }
    box.append(stage);
    return box;
  }

  /** 接続先の一覧の面（灰色の面 1 枚: CLI のログイン → 登録したアカウント → 互換の接続先 →［＋ 接続先を追加］。ADR 0359） */
  function connPanel(b, st, { accounts, endpoints }) {
    const { claudeAccounts } = readPanels();
    const p = el('div', 'mp-panel conn-panel');
    // 環境変数の API キーは、どの接続先を選んでもそちらが使われる（事故になるので、そのときだけ 1 行）
    if (b.capabilities?.accounts === 'token' && claudeAccounts.envApiKey()) p.append(el('p', 'mp-note mp-warn conn-env', t('conn.envKey')));
    p.append(cliLoginCard(b, st));
    if (chatGptAvailable(b)) p.append(...chatGptCards(b));
    if (accounts) p.append(connSection('accounts'));
    if (endpoints) p.append(connSection('endpoints'));
    if (accounts || endpoints) p.append(connAddArea(b));
    return p;
  }
  /** 追加の欄を閉じた（足し終えた・やめた）: 一覧の［＋ 接続先を追加］を戻し、そこへフォーカスを置く */
  function connAddEnd() {
    const id = openConnAgent;
    renderAuth();
    if (id) byId("authSec")?.querySelector(`[data-agent="${id}"] [data-add]`)?.focus({ preventScroll: true });
  }

  function revealAgentConns(bid, cards) {
    const b = state.backends.find(agent => agent.id === bid);
    if (!b) return;
    if (openConnAgent !== bid) toggleAgentConn(b);
    cards.querySelector(`[data-agent="${CSS.escape(bid)}"]`)?.scrollIntoView({ block: 'nearest' });
  }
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
   * 管理の面を、そのエージェントのカードの中の枠へ移して開く（各モジュールの onOpen が呼ぶ）。
   * 面は ID で探さず、モジュールが返した参照で受ける（カードの描き直しで文書から外れていても見失わない）
   */
  function mountPanel(agentId, sec, panel) {
    const slot = document.querySelector(`#authSec [data-agent="${agentId}"] .agent-conn [data-sec="${sec}"] .conn-slot`);
    if (!panel) return;
    const fresh = openConnAgent !== agentId;
    openConnAgent = agentId;
    if (fresh) connAddOpen = '';
    if (!slot) return;
    slot.append(panel);
    if (fresh) openConnModules(agentId);
    paintConnState();
  }

  function paintConnState() {
    for (const card of document.querySelectorAll('#authSec .agent-card')) {
      const open = card.dataset.agent === openConnAgent;
      const conn = card.querySelector('.agent-conn');
      if (conn) conn.hidden = !open;
      card.classList.toggle('open', open);
      card.querySelector('.connect')?.setAttribute('aria-expanded', String(open));
    }
  }

  /** 「接続」を全部畳む（面側も閉じて、途中の追加・ログインの流れも片付ける） */
  function closeAgentConns() {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    openConnAgent = ''; connAddOpen = '';
    claudeAccounts.close(); agentAccounts.close(); compatEndpoints.close();
    paintConnState();
  }

  /** カードの［接続先］。開いていれば畳み、畳んでいればそのエージェントの一覧を開く */
  function toggleAgentConn(b) {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    if (openConnAgent === b.id) { closeAgentConns(); return; }
    const st = state.auth.get(b.id) ?? {};
    const accounts = b.capabilities?.accounts && st.installed !== false;
    const endpoints = b.capabilities?.compatEndpoints && st.installed !== false;
    openConnAgent = b.id; connAddOpen = '';
    const onToggle = document.activeElement?.matches?.("#authSec .connect");
    paintConnState();
    // open() が onOpen → mountPanel を呼び、面がカードの中の枠へ移る
    if (accounts) (b.capabilities.accounts === 'token' ? claudeAccounts.open() : agentAccounts.open(b.id));
    if (endpoints) compatEndpoints.open(b.id);
    // open() は設定の脇のメニューへフォーカスを移す（onboarding.open）。［接続先］を押した人は、そこに残す
    if (onToggle) byId("authSec").querySelector(`[data-agent="${b.id}"] .connect`)?.focus({ preventScroll: true });
  }

  /** 描き直しで外れた管理の面を、開いているカードの枠へ戻す（面は作り直さない。中身と途中の流れはそのまま） */
  function restoreConnPanels() {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    if (!openConnAgent) return;
    const conn = document.querySelector(`#authSec [data-agent="${openConnAgent}"] .agent-conn`);
    if (!conn) return;
    openConnModules(openConnAgent);
    const slots = {
      accounts: conn.querySelector('[data-sec="accounts"] .conn-slot'),
      endpoints: conn.querySelector('[data-sec="endpoints"] .conn-slot'),
    };
    if (claudeAccounts.openAgent === openConnAgent && slots.accounts) slots.accounts.append(claudeAccounts.panel);
    if (agentAccounts.openAgent === openConnAgent && slots.accounts) slots.accounts.append(agentAccounts.panel);
    if (compatEndpoints.openAgent === openConnAgent && slots.endpoints) slots.endpoints.append(compatEndpoints.panel);
    conn.hidden = false;
    conn.closest('.agent-card')?.classList.add('open');
    conn.closest('.agent-card')?.querySelector('.connect')?.setAttribute('aria-expanded', 'true');
  }

  /**
   * 描き直しの前に、カードの枠へ移した管理の面を一時的に外す。
   * 戻さないと、面は古いカードごと文書から外れて二度と出せない。面は作り直さないので、打ちかけのフォームと認可の途中はそのまま。
   * 面の中で打っていた欄を返す（移すとフォーカスが外れるので、描き直しの後に restoreConnFocus で戻す）
   */
  function parkConnPanels(sec) {
    const { claudeAccounts, agentAccounts, compatEndpoints } = readPanels();
    const panels = [claudeAccounts.panel, agentAccounts.panel, compatEndpoints.panel].filter((p) => sec.contains(p));
    const active = document.activeElement;
    const focus = active && panels.some((p) => p.contains(active))
      ? { el: active, start: active.selectionStart ?? null, end: active.selectionEnd ?? null } : null;
    for (const panel of panels) panel.remove();
    return focus;
  }

  /** parkConnPanels が覚えた欄が描き直しの後も見えていれば、フォーカスと選択の位置を戻す */
  function restoreConnFocus(focus) {
    if (!focus?.el.isConnected || focus.el.closest("[hidden]")) return;
    focus.el.focus({ preventScroll: true });
    if (focus.start !== null) try { focus.el.setSelectionRange(focus.start, focus.end); } catch {}
  }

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
      state.logoutNote.set(b.id, t("settings.agents.logoutFailed", { agent: b.label, error: e.message }));
    } finally { loggingOut.delete(b.id); }
    forgetVocab(b.id);
    // 済んだら［ログインする］へ、失敗したら［ログアウト］へ焦点を戻す（描き直しでボタンが入れ替わるため）
    logoutFocus = { agent: b.id, sel: failed ? '[data-act="logout"]' : '[data-act="login"]' };
    await refreshAuth().catch(() => renderAuth());
  }

  return {
    get openAgent() { return openConnAgent; },
    get logoutFocus() { return logoutFocus; },
    set logoutFocus(value) { logoutFocus = value; },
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
    connIsDefault, setConnDefault, askConnLists, connCounts, connPanel, askLogout, connAddEnd,
    revealAgentConns, mountPanel, closeAgentConns, toggleAgentConn, parkConnPanels, restoreConnPanels, restoreConnFocus,
  };
}
