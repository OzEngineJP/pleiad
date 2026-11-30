import { paintConnectorsFailure } from '../../connectors-fail.mjs';
import { runMark } from '../../arc.mjs';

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
    const name = (accountId && dependencies.claudeAccounts.list().find((a) => a.id === accountId)?.name) || ce?.accountName || '';
    const outbox = layout === 'outbox' || ev?.undelivered === true;
    const b = ev ? state.backends.find((x) => x.id === ev.backend) : null;
    return paintConnectorsFailure(node, { ce, name, layout, on: {
      login: () => new Promise((resolve) => {
        const set = connectorsLogins.get(accountId) ?? new Set();
        set.add(resolve);
        connectorsLogins.set(accountId, set);
        dependencies.claudeAccounts.open({ usageLogin: accountId });
      }),
      resend: async ({ auto }) => {
        if (outbox) { await conversationRequests.messageAction(sessionId, messageId, 'retry'); return true; }
        return resendFailedTurn({ sessionId, messageId, node, auto, pristine, auth: ev?.auth, agent: b?.label ?? '' });
      },
      cancel: outbox ? () => conversationRequests.messageAction(sessionId, messageId, 'cancel').catch((e) => composerError(e.message)) : null,
      spinner: () => runMark(),
    } });
  }

  return {
    connectorsLoginEvent,
    connectorsFailure
  };
}
