// エージェントの行の状態と操作の決め方（DOM に触らない核）。表示は web/ui/agents/ArowList.tsx（選べる一覧・直す行）と web/ui/frame/settings/AgentConnections.tsx（設定のカード）。
import { t } from './i18n.mjs';
import { agentLevel, canPick } from './agent-usable.mjs';
import { openExternalLink } from './link-open.mjs';
import { formatBytes } from './folder-upload.mjs';
import { copyOrNotify } from './file-actions.mjs';

/** 本体の段: noinst | waiting-install | nologin | expired | pending | unconfirmed | checkFailed | unknown | ok */
export function bodyKey(agent, st, { waiting = false, endpointConfirmed = false, endpointsKnown = true } = {}) {
  const lv = agentLevel({ st: st && { ...st, sdk: undefined }, endpointConfirmed, endpointsKnown, canEndpoint: Boolean(agent.capabilities?.compatEndpoints) });
  switch (lv.reason) {
    case 'notInstalled': return waiting ? 'waiting-install' : 'noinst';
    case 'loggedOut': return 'nologin';
    case 'pending': return 'pending';
    case 'expired': return 'expired';
    case 'unconfirmed': return 'unconfirmed';
    case 'checkFailed': return 'checkFailed';
    case 'unknown': return 'unknown';
    default: return st?.pending && st.loggedIn && !st.expired ? 'pending' : 'ok';
  }
}

/** SDK の段: none | fetching | failed | ready。SDK を持たないエージェントは null */
export function sdkKey(st) {
  const sdk = st?.sdk;
  if (!sdk) return null;
  if (sdk.ready) return 'ready';
  if (sdk.fetching) return 'fetching';
  if (sdk.error) return 'failed';
  return 'none';
}

/** 塗りのボタンを付ける一歩。使えるものが 0 のときだけ、いちばん近い 1 つ */
export function nearestStep(items, usableCount) {
  if (usableCount > 0) return null;
  for (const it of items) {
    if (it.body === 'nologin' || it.body === 'expired') return { id: it.id, step: 'body' };
    if (it.body === 'ok' && (it.sdk === 'none' || it.sdk === 'failed')) return { id: it.id, step: 'sdk' };
  }
  return null;
}

/** 取得の失敗の 1 行。理由があるときだけ「: 理由」を付ける */
export function sdkFailedText(error) {
  const reason = String(error?.detail ?? error?.message ?? '').trim();
  return reason ? t('settings.agents.claudeSdk.failedWith', { error: reason }) : t('settings.agents.claudeSdk.failed');
}

/** 本体が済んで SDK も済んだら SDK の行は畳む */
export const sdkFolded = (body, sdk) => body === 'ok' && sdk === 'ready';

/** 取得中の言葉（総量が分かれば「受け取った / 総量」） */
export function sdkFetchingText(f) {
  const received = formatBytes(f?.received ?? 0);
  return f?.total ? t('settings.agents.claudeSdk.fetching', { received, total: formatBytes(f.total) }) : t('settings.agents.claudeSdk.fetchingUnknown', { received });
}

const filled = (primary) => (primary ? 'btn btn-primary' : 'btn btn-quiet');

/** 本体の操作（1 つ）。null は操作なし。表示は React がボタンにする */
export function bodyAction(agent, key, { primary = false, remote = false, on = {} } = {}) {
  if (remote) return null;
  switch (key) {
    case 'noinst': return { label: t('settings.agents.install'), className: filled(primary), run: () => on.install?.(agent), act: 'install' };
    case 'waiting-install': return { label: '', className: 'ibtn', run: () => on.reopen?.(agent), act: 'reopen', aria: t('settings.agents.row.openInstall') };
    case 'nologin': return { label: t('settings.agents.signIn'), className: filled(primary), run: () => on.login?.(agent), act: 'login' };
    case 'expired': return { label: t('settings.agents.signInAgain'), className: filled(primary), run: () => on.login?.(agent), act: 'login' };
    case 'pending': return { label: t('settings.agents.cancelLogin'), className: 'btn', run: () => on.cancel?.(agent), act: 'cancel', aria: t('settings.agents.cancelLoginLabel', { agent: agent.label }) };
    case 'unconfirmed': return { label: t('settings.agents.checkStatus'), className: 'btn btn-quiet', run: () => on.check?.(agent), act: 'check' };
    default: return null;
  }
}

/** SDK の操作（1 つ） */
export function sdkAction(agent, st, { primary = false, remote = false, on = {} } = {}) {
  if (remote) return null;
  const k = sdkKey(st);
  if (k === 'none') return { label: t('settings.agents.claudeSdk.fetch'), className: filled(primary), run: () => on.sdk?.(agent), act: 'sdk' };
  if (k === 'failed') return { label: t('settings.agents.claudeSdk.retry'), className: filled(primary), run: () => on.sdk?.(agent), act: 'sdk' };
  return null;
}

/** 行の操作と「待っている」状態を持つ束。DOM は持たず、React の行が model() / condensed() の値を描く。 */
export function createRowKit({ getAuth, getEndpoints, isRemote, termsUrl, actions, onChange }) {
  const waiting = new Set();
  const copied = new Set();
  const on = {
    install: (a) => { if (a.installUrl) openExternalLink(a.installUrl); waiting.add(a.id); onChange?.(); },
    reopen: (a) => { if (a.installUrl) openExternalLink(a.installUrl); },
    copy: async (a) => {
      if (!(await copyOrNotify(a.installCommand))) return;
      copied.add(a.id); onChange?.();
      setTimeout(() => { copied.delete(a.id); onChange?.(); }, 2000);
    },
    login: (a) => actions.login?.(a),
    cancel: (a) => actions.cancel?.(a),
    check: (a) => actions.check?.(a),
    sdk: (a) => actions.sdk?.(a),
  };
  const ctx = () => {
    const endpoints = getEndpoints?.() ?? null;
    return { endpoints, remote: Boolean(isRemote?.()) };
  };
  const bodyOf = (agent, c = ctx()) => bodyKey(agent, getAuth(agent.id), { waiting: waiting.has(agent.id), endpointConfirmed: Boolean(c.endpoints?.has(agent.id)), endpointsKnown: c.endpoints !== null });
  function plan(agents) {
    const c = ctx();
    const items = agents.map((a) => ({ id: a.id, body: bodyOf(a, c), sdk: sdkKey(getAuth(a.id)) }));
    const levelOf = (a) => agentLevel({ st: getAuth(a.id), endpointConfirmed: Boolean(c.endpoints?.has(a.id)), endpointsKnown: c.endpoints !== null, canEndpoint: Boolean(a.capabilities?.compatEndpoints) });
    const usable = agents.filter((a) => levelOf(a).level === 'usable').map((a) => a.id);
    const pickable = agents.filter((a) => canPick(levelOf(a))).map((a) => a.id);
    return { items, usable, pickable, near: nearestStep(items, usable.length) };
  }
  function model(agent, { near = null, sdkOnly = false } = {}) {
    const c = ctx();
    const st = getAuth(agent.id);
    const body = bodyOf(agent, c);
    const sdk = sdkKey(st);
    return {
      agent, st, body, sdk, remote: c.remote, sdkOnly,
      waiting: waiting.has(agent.id), copied: copied.has(agent.id),
      primary: near?.id === agent.id ? near.step : null,
      termsUrl,
      bodyAction: bodyAction(agent, body, { primary: near?.id === agent.id && near.step === 'body', remote: c.remote, on }),
      sdkAction: sdkAction(agent, st, { primary: near?.id === agent.id && near.step === 'sdk', remote: c.remote, on }),
    };
  }
  function condensed(agent) {
    const m = model(agent);
    const c = ctx();
    const st = getAuth(agent.id);
    const lv = agentLevel({ st, endpointConfirmed: Boolean(c.endpoints?.has(agent.id)), endpointsKnown: c.endpoints !== null, canEndpoint: Boolean(agent.capabilities?.compatEndpoints) });
    const bodyWord = {
      noinst: t('settings.agents.notInstalled'), waitingInstall: t('settings.agents.notInstalled'),
      nologin: c.remote ? t('remote.loginOnHostShort') : t('settings.agents.loggedOut'), expired: t('settings.agents.expired'),
      pending: t('settings.agents.loginPending'), unconfirmed: t('settings.agents.unconfirmed'), checkFailed: t('settings.agents.checkFailed'),
      ok: t('settings.agents.stateOn'), unknown: t('settings.agents.unconfirmed'),
    }[m.body === 'waiting-install' ? 'waitingInstall' : m.body] ?? t('settings.agents.unconfirmed');
    const words = [bodyWord];
    if (st?.sdk) {
      const key = sdkKey(st);
      words.push(key === 'none' ? t('settings.agents.row.sdkNone') : key === 'failed' ? sdkFailedText(st.sdk.error) : key === 'ready' ? t('settings.agents.row.sdkReady') : sdkFetchingText(st.sdk.fetching));
    }
    let op = m.bodyAction;
    let terms = false;
    if (!op && m.body === 'ok' && st?.sdk) {
      op = m.sdkAction;
      terms = Boolean(op && (m.sdk === 'none' || m.sdk === 'failed'));
    }
    // 状態が 1 つだけ（SDK の無いエージェント）なら、名前の行の右に置けるよう、印（.st の種類・待ちの印）つきでも返す
    const stKind = { noinst: 'out', 'waiting-install': 'wait', nologin: 'out', expired: 'fail', pending: 'wait', ok: '' }[m.body] ?? 'out';
    return {
      usable: lv.level === 'usable', status: words.filter(Boolean).join(' · '),
      state: st?.sdk ? null : { kind: stKind, text: bodyWord, wait: stKind === 'wait' }, op, terms, termsUrl,
    };
  }
  return { on, waiting, copied, termsUrl, plan, model, bodyOf, condensed };
}
