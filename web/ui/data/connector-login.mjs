import { paintConnectorsFailure } from '../../connectors-fail.mjs';

export function createConnectorLogin(dependencies) {
  const {
    state, conversationRequests, resendFailedTurn,
    composerError
  } = dependencies;

  const connectorsLogins = new Map();
  function connectorsLoginEvent(ev) {
    if (ev.kind !== 'usage-login' || !ev.accountId || !['done', 'error', 'cancelled'].includes(ev.phase)) return;
    const waiting = connectorsLogins.get(ev.accountId);
    connectorsLogins.delete(ev.accountId);
    for (const done of waiting ?? []) done(ev.phase);
  }
  function connectorsFailure(node, { sessionId, messageId, ce, layout, pristine = true, ev = null }) {
    const accountId = ce?.accountId ?? '';
    const acct = accountId ? dependencies.claudeAccounts.list().find((a) => a.id === accountId) : null;
    const name = acct?.name || ce?.accountName || '';
    const outbox = layout === 'outbox' || ev?.undelivered === true;
    const b = ev ? state.backends.find((x) => x.id === ev.backend) : null;
    // 委譲の子の会話は、ログインし直しても自動で送り直さない（親がすでに頼み直しているかもしれないため）。
    // 開き直した行（ev.noResend）も同じ。済んでいれば「✓ ログインし直しました」だけを出す
    const child = Boolean(sessionId && state.sessions?.find((s) => s.id === sessionId)?.delegation);
    const noResend = Boolean(ev?.noResend || child);
    const initialDone = Boolean(noResend && ev?.stored && acct && acct.usageLogin && !acct.usageExpired);
    const on = {
      login: () => new Promise((resolve) => {
        const set = connectorsLogins.get(accountId) ?? new Set();
        set.add(resolve);
        connectorsLogins.set(accountId, set);
        dependencies.claudeAccounts.open({ usageLogin: accountId });
      }),
      cancel: outbox ? () => conversationRequests.messageAction(sessionId, messageId, 'cancel').catch((e) => composerError(e.message)) : null,
    };
    if (!noResend) on.resend = async ({ auto }) => {
      if (outbox) { await conversationRequests.messageAction(sessionId, messageId, 'retry'); return true; }
      return resendFailedTurn({ sessionId, messageId, node, auto, pristine, auth: ev?.auth, agent: b?.label ?? '' });
    };
    return paintConnectorsFailure(node, { ce, name, layout, present: dependencies.present, on, initialDone });
  }

  return {
    connectorsLoginEvent,
    connectorsFailure
  };
}
