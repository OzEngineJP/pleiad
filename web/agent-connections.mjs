import { notify } from './file-actions.mjs';
import { usableReport } from './agent-usable.mjs';
import { createRowKit } from './agent-row.mjs';
import { isComposingKey } from './keyboard.mjs';
import { html } from './client-format.mjs';
import { paintAuthFailure } from './auth-expired.mjs';
import { tailInfo } from './resend-band.mjs';
import { setupClaudeAccounts } from './claude-accounts.mjs';
import { setupAgentAccounts } from './agent-accounts.mjs';
import { weekUsage } from './header-usage.mjs';
import { setupCompatEndpoints } from './compat-endpoints.mjs';
import { lostText, CLAUDE_ROLES } from './compat-presets.mjs';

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

  /** 接続先の一覧の中の 1 節（管理の面が入る枠。見出しは置かない） */
  function connSection(which) {
    const sec = el('section', 'conn-sec');
    sec.dataset.sec = which;
    sec.append(el('div', 'conn-slot'));
    return sec;
  }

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

  /** CLI のログインの接続先のカード（一覧の先頭。［ログインする］［既定にする］［ログアウト］。ログイン中のメールは状態の行） */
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
      else if (kind === 'agent') { agentAccounts.add(); renderAuth(); }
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

  /** 接続先の一覧の面（灰色の面 1 枚: CLI のログイン → 登録したアカウント → 互換の接続先 →［＋ 接続先を追加］） */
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

  /** 認証の状態を取り直す。refresh() は毎イベント走るので、ここは起動時とログイン / ログアウトの後だけ */
  async function refreshAuth({ unsettled = false } = {}) {
    // unsettled: 使えると分かっているエージェントは読み直さない（裏の確かめ直しが、CLI を起こすのは「まだ変わりうるもの」だけ）
    const levels = unsettled ? usableNow().levels : null;
    const targets = levels ? state.backends.filter((b) => !state.auth.has(b.id) || levels.get(b.id)?.level !== 'usable') : state.backends;
    await Promise.all(targets.map(async (b) => {
      const st = await settingsOperations.authStatus(b.id).catch((e) => ({ supported: false, error: e.message }));
      // ログインの途中は、取り直した結果で「待っている」を消さない（行が「ログイン」に戻り、URL の欄が消え、二重に始められてしまう）
      state.auth.set(b.id, loginRunning(b.id) && !st.loggedIn && !st.pending ? { ...st, pending: true } : st);
    }));
    renderAuth();
    await dependencies.onboarding.refresh();
    dependencies.noAgent?.sync();
  }

  const agentConnections = createAgentConnections({
    state, capsOf, accountList, loadAccounts, settingsOperations, renderAuth, refreshAuth, forgetVocab, syncTopbar,
    readPanels: () => ({ claudeAccounts: dependencies.claudeAccounts, agentAccounts: dependencies.agentAccounts, compatEndpoints: dependencies.compatEndpoints }),
    login: b => { authFocus = { agent: b.id, pending: true }; authLogin(b); },
    openPlusPage: () => dependencies.openPlusPage(), plusSignedIn: () => dependencies.plusSettings.status?.signedIn, isRemote: () => Boolean(window.plyRemote), notify,
  });
  const { connIsDefault, setConnDefault, askConnLists, connCounts, connPanel, askLogout, connAddEnd,
    revealAgentConns, mountPanel, closeAgentConns, toggleAgentConn, parkConnPanels, restoreConnPanels, restoreConnFocus } = agentConnections;

  /** 設定のそのエージェントの「接続先」の一覧を開く（入力欄の「接続先を管理…」・API キーのページなど） */
  function openAgentConns(bid) {
    if ($('onboardingDialog').open) $('onboardingDialog').close();
    return dependencies.settingsConnection.openSettings('setup', bid ? [bid] : []);
  }

  /** ［やめる］を押して、ログインの終わりを待っているエージェント（描き直しても押せないままにする） */
  const authCancelling = new Set();
  /** ［ログイン］→［やめる］、［やめる］→［ログイン］と、押したボタンが消えるカードの焦点の行き先（{ agent, pending: 待つ状態 }） */
  let authFocus = null;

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
    isRemote: () => Boolean(window.plyRemote),
    termsUrl: CLAUDE_TERMS_URL,
    actions: {
      login: (b) => { authFocus = { agent: b.id, pending: true }; authLogin(state.backends.find((x) => x.id === b.id) ?? b); },
      cancel: (b) => { authFocus = { agent: b.id, pending: false }; cancelLogin(state.backends.find((x) => x.id === b.id) ?? b); },
      check: (b) => checkAuthNow(state.backends.find((x) => x.id === b.id) ?? b),
      sdk: () => installClaudeSdk(),
    },
    onChange: () => { renderAuth(); dependencies.onboarding.paint(); },
  });
  const authListeners = new Set();

  function renderAuth() {
    for (const id of authCancelling) if (!state.auth.get(id)?.pending) authCancelling.delete(id);
    for (const listener of authListeners) listener();
    if (!state.backends.length) { $("authNeed").hidden = true; dependencies.syncAuthDot(); return; }
    const need = state.backends.filter(b => {
      const st = state.auth.get(b.id) ?? {};
      return st.installed !== false && st.supported && !st.loggedIn && !st.pending && !st.unconfirmed;
    }).map(b => b.label);
    const line = $("authNeed");
    // 使えるものが 1 つも無いと分かっているときは、その一言（押すと設定）。一部にだけログインが要るときは従来どおり
    const none = usableNow().count0;
    line.hidden = !none && need.length === 0;
    if (none) line.textContent = t("app.noUsableAgent");
    else if (need.length) {
      const names = need.join(t("app.listSeparator"));
      // リモートの窓ではログインはホストの PC で行う（行の押し先は設定。一覧の行と同じ言い方にそろえる）
      line.textContent = window.plyRemote ? `${names} · ${t("remote.loginOnHostShort")}` : t("app.authNeed", { agents: names });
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

  /**
   * Claude Agent SDK の取得の案内と、端末で打つコマンドの案内と、コールバックを取れないときの手貼り。
   * 設定画面と初期設定ダイアログの両方に出す。**初期設定は modal なので、
   * ここを設定画面にしか出さないと、初回の利用者はログインを終われない。**
   * ログインの画面を開く・リンクを写す入口は、カード（初回の案内は行）の authLinks
   */
  function authUrlBox(id) {
    const b = state.backends.find((x) => x.id === id);
    const sdk = null;   // SDK の取得は行の下の同じ形の行（web/agent-row.mjs）
    const pend = b && state.authUrl.get(id);
    if (!pend) return sdk;
    const frag = document.createDocumentFragment();
    if (sdk) frag.append(sdk);
    // ブラウザーで開く URL は入口のボタンだけで足りる。端末で打つコマンドは、どこで打つかの案内を添える
    if (pend.message && !/^https?:\/\//i.test(pend.url)) frag.append(el("div", "auth-url", pend.message));
    // 貼り戻しを受けられるバックエンドにだけ入力欄を出す。
    // 受け取る口が無いのに出すと、貼っても何も起きない欄になる（agy がそれ）
    if (pend.message && b.capabilities?.submitCode) {
      const paste = el("div", "auth-paste");
      const inp = document.createElement("input");
      inp.className = "field";
      inp.placeholder = t("settings.agents.pasteCode");
      const send = el("button", "btn", t("settings.agents.submitCode"));
      send.type = "button";
      const submit = async () => {
        const v = inp.value.trim();
        if (!v) return;
        send.disabled = true;
        if (!(await submitAuthCode(b, v))) send.disabled = false;
      };
      send.onclick = (e) => { e.stopPropagation(); submit(); };
      inp.onkeydown = (e) => { if (isComposingKey(e)) return; if (e.key === "Enter") { e.preventDefault(); submit(); } };
      paste.append(inp, send);
      frag.append(paste);
    }
    return frag.childNodes.length ? frag : null;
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
    if (window.plyRemote) { sys(html.t("remote.loginOnHost")); return Promise.resolve(null); }   // リモートの窓からは始めない（renderAuth と同じ理由）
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
   * ターンがログインの期限切れ（401）で失敗した行を、何が切れたかの一文と直す入口にする（docs/design-system.md「ログインの期限切れ」）。
   * CLI のログインなら、設定の行にも期限切れを出す（server も覚えている。開いていない窓は次の authStatus で知る）
   */
  function authFailureRow(node, ev) {
    const b = state.backends.find((x) => x.id === ev.backend);
    const agent = b?.label ?? ev.backend ?? '';
    const auth = ev.auth;
    const pristine = ev.pristine === true;
    const before = auth.mode === 'cli' ? auth.email ?? state.auth.get(ev.backend)?.account ?? null : null;
    const accountName = auth.accountId ? accountList(ev.backend).find(a => a.id === auth.accountId)?.name ?? '' : '';
    const row = paintAuthFailure(node, {
      auth, pristine, agent, accountName, before, remote: Boolean(window.plyRemote) || !b,
      login: () => authLogin(b, { fromRow: true }),
      cancel: () => historyActions.cancelLogin(ev.backend).catch(() => {}),
      resend: ({ auto }) => resendFailedTurn({ sessionId: ev.sessionId, messageId: ev.messageId, node, auto, pristine, auth, agent }),
      reissue: () => auth.mode === 'token' ? dependencies.claudeAccounts.open({ usageLogin: auth.accountId }) : dependencies.agentAccounts.open(ev.backend),
      project: historyBodies.auth(node),
    });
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
    const tail = tailInfo(data.messages, index, { running: state.runningIds.has(sessionId), forkOnly: Boolean(state.sessions.find((x) => x.id === sessionId)?.delegation) });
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
      // URL はホストの窓にだけ出す（リモートの窓で開いても、ログインの戻り先はホストの PC。docs/specs/remote-relay.md）
      if (window.plyRemote) { renderAuth(); dependencies.onboarding.paint(); return; }
      // URL はサーバ経由とはいえ外から来うる。http(s) だと確かめたものだけリンクにする（web/auth-links.mjs）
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
    refreshAuth().catch(() => {});
  }

  // ---------------------------------------------------------------- 入力欄の combo
  // 人間が入力する箇所は同時に候補も出す（docs/design-system.md §2.4）。

  /**
   * 互換の接続先の会話で Web 検索が失敗したら、そのカードに理由を一文足す（画面 4）。
   * エージェントの失敗文だけでは接続先が原因だと分からないため。公式の会話では何もしない。
   * sessionId はカードのある会話（作業の詳細では子の会話。既定はメインパネルの会話）
   */
  function noteEndpointFailure(card, result, sessionId = state.current) {
    if (!card || !(result?.isError ?? result?.is_error) || !/^(WebSearch|webSearch|web_search)$/.test(card.dataset?.tool ?? "")) return;
    const s = state.sessions.find((x) => x.id === sessionId);
    const e = s?.compatEndpoint ? dependencies.compatEndpoints.get(s.compatEndpoint) : null;
    if (!e || card.querySelector(".tc-endpoint-note")) return;
    const note = el("p", "tc-endpoint-note", t("chat.endpoint.noWebSearch", { name: e.name }));
    const more = el("button", "clink", t("chat.endpoint.details")); more.type = "button";
    more.onclick = () => openAgentConns(e.agent);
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
        break;
      case 'agentAccountsChanged':
        dependencies.agentAccounts.invalidate(ev.backend);
        forgetVocab(ev.backend);
        agentConnections.invalidate(); renderAuth();
        try { dependencies.channelsUi.connChanged(); } catch {}
        break;
      case 'compatEndpointsChanged':
        dependencies.compatEndpoints.invalidate();
        effortsLoader.invalidate(selection => Boolean(selection.endpoint));
        sessionStore.invalidateHeader();
        syncTopbar().catch(() => {});
        // 数と既定の印は取り直した一覧で描く（askConnLists が読み終えてから描き直す）
        agentConnections.invalidate(); renderAuth();
        try { dependencies.channelsUi.connChanged(); } catch {}
        // 設定 › 委譲の互換の接続先の候補（名前・「使えない（確認に失敗）」）を取り直す
        break;
    }
  }

  function authEvent(ev) {
    switch (ev.type) {
      case "auth":
        // アカウントのログイン（Claude 以外。web/agent-accounts.mjs）は accountId 付き
        if (ev.accountId) { dependencies.agentAccounts.authEvent(ev); return; }
        return onAuthEvent(ev);
    }
  }

  return {
    agentConnections, connIsDefault, setConnDefault, askConnLists, connCounts, connPanel, askLogout,
    connAddEnd, revealAgentConns, mountPanel, closeAgentConns, toggleAgentConn, parkConnPanels,
    restoreConnPanels, restoreConnFocus, authCancelling, rowAgent, usableNow, agentRows, authListeners,
    refreshAuth, openAgentConns, loadConfirmedEndpoints, renderAuth, authUrlBox, submitAuthCode, authLogin, checkAuthNow,
    authFailureRow, resendFailedTurn, noteEndpointFailure,
    get confirmedEndpoints() { return confirmedEndpoints; }, get authFocus() { return authFocus; },
    set authFocus(value) { authFocus = value; }, connectionEvent,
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
    setConnDefault, connAddEnd, labelOf, capsOf, state, effortsLoader, syncTopbar, mountPanel,
    openAgentConns
  } = dependencies;
  let compatEndpoints,
    connChoices;

  // Claude のアカウントの設定（web/claude-accounts.mjs）。入力欄のチップが候補を引くので、controls より先に作る
  const claudeAccounts = setupClaudeAccounts({ cmd: requestHost, requests: sessionStore.connections.claude,
    openSettings: () => { if ($('onboardingDialog').open) $('onboardingDialog').close(); dependencies.onboarding.open(); },
    onChange: () => { forgetVocab(claudeAccounts.agent); agentConnections.invalidate(); renderAuth(); },
    isDefault: (id) => connIsDefault(claudeAccounts.agent, 'account', id),
    makeDefault: (id) => setConnDefault(claudeAccounts.agent, { account: id }),
    onAddEnd: () => connAddEnd() });
  // Claude 以外のエージェントのアカウントの設定（web/agent-accounts.mjs）
  const agentAccounts = setupAgentAccounts({ cmd: requestHost, labelOf, requests: sessionStore.connections.accounts,
    openSettings: () => { if ($('onboardingDialog').open) $('onboardingDialog').close(); dependencies.onboarding.open(); },
    onChange: backend => { forgetVocab(backend); agentConnections.invalidate(); renderAuth(); },
    isDefault: (bid, id) => connIsDefault(bid, 'account', id),
    makeDefault: (bid, id) => setConnDefault(bid, { account: id }),
    onAddEnd: () => connAddEnd() });
  /** エージェントのアカウントの一覧（共通の形 { id, name, ready }）。取ってあるもの（同期） */
  function accountList(bid) {
    const kind = capsOf(bid).accounts;
    if (kind === 'token') return claudeAccounts.list().map((a) => ({
      id: a.id, name: a.name, ready: Boolean(a.usageLogin), connectors: a.connectors ?? null,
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
    return compatEndpoints.get(id)?.name ?? t("chat.endpoint.deleted");
  }

  /** 接続先の値と口（選んでいる接続先 selected を渡す版。子の会話のモーダルの入力欄もこれで作る） */
  function endpointViewOf(bid, selected) {
    const list = compatEndpoints.list(bid);
    const row = list.find((e) => e.id === selected) ?? null;
    const where = (e) => e.kind === 'chatgpt-plan' ? t('chatgpt.usingPlan') : `${KIND_LABEL[e.kind]} · ${e.baseUrl.replace(/^https?:\/\//, "")}`;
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
      manage: () => openAgentConns(bid),
    };
  }

  function startEndpoints() {
    // 互換の接続先の設定（web/compat-endpoints.mjs）。入力欄の面が候補を引くので、controls より先に作る
    compatEndpoints = setupCompatEndpoints({ cmd: requestHost, requests: sessionStore.connections.endpoints,
      openSettings: () => { if ($('onboardingDialog').open) $('onboardingDialog').close(); dependencies.onboarding.open(); },
      openPage: name => $(`${name}Tab`)?.click(),
      onChange: () => { effortsLoader.invalidate(selection => Boolean(selection.endpoint)); sessionStore.invalidateHeader(); syncTopbar().catch(() => {}); renderAuth(); },
      onAddEnd: () => connAddEnd() });
    // 管理の面が開きたいとき、面をそのエージェントのカードの「接続先」の一覧の中へ移す
    claudeAccounts.onOpen(() => mountPanel(claudeAccounts.agent, 'accounts', claudeAccounts.panel));
    agentAccounts.onOpen(id => mountPanel(id, 'accounts', agentAccounts.panel));
    compatEndpoints.onOpen(id => { if (id) mountPanel(id, 'endpoints', compatEndpoints.panel); });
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
    claudeAccounts, agentAccounts, accountList, loadAccounts, accountOptionsOf, accountLabel,
    defaultEndpointLabel, endpointLabel, endpointViewOf, startEndpoints,
    connectChoices
  };
}
