// 同じ PC の WSL のホストの「エージェント設定」と「使用量」の設定ページの口。
// この PC と同じ部品（web/agent-connections.mjs のログイン・接続先の一覧・アカウントと互換の接続先の面）を、
// そのホストへ宛てた口と、そのホスト専用の状態（ログインの状態・接続先の既定）で作り直す。
// 手元の state（この PC のエージェント・ログイン・入力欄の上の「ログインが必要」）には触れない。
import { createAgentAuthentication, createConnectionChoices } from './agent-connections.mjs';
import { createSettingsOperations } from './settings-operations.mjs';
import { createAccountRequestCache } from './account-utils.mjs';

/** このホストの口の知らせのうち、ここで受けるもの（ログインの進み・アカウントと接続先の変更・Claude Agent SDK の取得） */
const SETUP_EVENTS = new Set(['auth', 'claudeSdk', 'claudeAccountsChanged', 'agentAccountsChanged', 'compatEndpointsChanged', 'claudeLogin']);

const LOCAL_ONLY = new Set(['authNeed', 'onboardingDialog', 'setupTab']);

/**
 * @param {{
 *   request: (command: string, args?: object, options?: object) => Promise<any>,
 *   agents: () => Array<{ id: string, label?: string, capabilities?: object }>,
 *   prefs: () => object,
 *   $: (id: string) => any,
 *   labelOf: (id: string) => string,
 *   forgetVocab: (id: string) => void,
 *   settingsConnection: () => { openSettings: (page: string, path?: string[]) => any },
 *   usageSource: { get: (id: string) => any } | null,
 *   sys: Function, append: Function,
 * }} dependencies
 */
export function createHostSetup(dependencies) {
  const { request, agents, prefs, labelOf, forgetVocab, sys, append } = dependencies;
  // 入力欄の上の「ログインが必要」の一行は、この PC のエージェントのもの。このホストの描き直しでは触らない。
  // 初回の案内の窓とその「エージェント設定」のタブも、この PC のもの（開き方は下の onboarding.open が設定のページで行う）
  const detached = new Map();
  const $ = id => {
    if (!LOCAL_ONLY.has(id)) return dependencies.$(id);
    // 画面に出ない入れ物（描き直しが書く hidden・textContent と、開いているかの問い合わせだけを受ける）
    if (!detached.has(id)) detached.set(id, { hidden: true, textContent: '', open: false, getAttribute: () => null });
    return detached.get(id);
  };
  let localPrefs = null;
  const state = {
    get backends() { return agents() ?? []; },
    // 接続先の既定を選んだ直後は、ホストの prefs が届くまで選んだ値を見せる
    get prefs() { return localPrefs ?? prefs(); },
    set prefs(value) { localPrefs = value; },
    auth: new Map(), authUrl: new Map(), authNote: new Map(), logoutNote: new Map(),
    current: null, sessions: [], messages: [], runningIds: new Set(),
  };
  const capsOf = id => (agents() ?? []).find(b => b.id === id)?.capabilities ?? {};
  const settingsOperations = createSettingsOperations(request);
  const connections = {
    claude: createAccountRequestCache({ read: () => request('claudeAccounts') }),
    accounts: createAccountRequestCache({ read: async backend => (await request('invoke', { op: 'accounts.list', args: { backend } })).accounts ?? [] }),
    endpoints: createAccountRequestCache({ read: () => request('compatEndpoints') }),
  };
  // アカウント・接続先が変わったら、入力欄（そのホストの会話を開いていれば候補が変わる）を描き直す
  const sessionStore = { connections, invalidateHeader: () => dependencies.invalidateHeader?.() };
  const idle = () => Promise.resolve();
  const syncTopbar = () => dependencies.syncTopbar?.() ?? idle();
  // 初回の案内（onboarding）は無い。ログインは設定のページから始めるので「開いている」とし、URL が届いても開き直さない
  // アカウントの面を外から開く（使用量の［認可する］など）ときは、そのホストの「エージェント設定」のページへ
  const onboarding = { refresh: idle, paint() {}, isOpen: () => true, open: () => dependencies.settingsConnection().openSettings('setup') };
  let choices = null;
  const auth = createAgentAuthentication({
    openSettings: () => onboarding.open(), forgetVocab, effortsLoader: { invalidate() {} }, sessionStore, syncTopbar, state, settingsOperations,
    capsOf, accountList: bid => choices?.accountList(bid) ?? [], loadAccounts: bid => choices?.loadAccounts(bid) ?? Promise.resolve([]), $,
    repaintSendFailures() {}, sys, append, onboarding, noAgent: null, syncAuthDot() {},
    get claudeAccounts() { return choices?.claudeAccounts; },
    get agentAccounts() { return choices?.agentAccounts; },
    get compatEndpoints() { return compatEndpoints; },
    get settingsConnection() { return dependencies.settingsConnection(); },
    get usageSource() { return dependencies.usageSource; },
  });
  choices = createConnectionChoices({
    requestHost: request, sessionStore, $, onboarding, forgetVocab, agentConnections: auth.agentConnections, renderAuth: auth.renderAuth,
    connIsDefault: auth.connIsDefault, setConnDefault: auth.setConnDefault, labelOf, capsOf, state, effortsLoader: { invalidate() {} }, syncTopbar,
    usageSource: dependencies.usageSource, openAgentConns: auth.openAgentConns,
  });
  const { compatEndpoints } = choices.startEndpoints();
  let loaded = null;

  return {
    state, auth, choices, compatEndpoints,
    /** 設定のページを開いたとき（最初の 1 回）にログインの状態を読む */
    load() { loaded ??= auth.refreshAuth().catch(() => { loaded = null; }); return loaded; },
    /** そのホストの知らせ。ここで受けたら true（手元の画面へは流さない） */
    event(ev) {
      if (!SETUP_EVENTS.has(ev?.type)) return false;
      if (ev.type === 'auth') auth.authEvent(ev);
      else if (ev.type === 'claudeLogin') choices.claudeAccounts.loginEvent(ev);
      else auth.connectionEvent(ev);
      return true;
    },
    /** ホストの prefs が届いた（接続先の既定の印を描き直す） */
    prefsChanged() { localPrefs = null; auth.agentConnections.refreshDefaults(); },
  };
}
