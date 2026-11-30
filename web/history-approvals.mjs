import { createCardRoll } from './card-roll.mjs';
import { el } from './dom.mjs';
import { t } from './i18n.mjs';

/** One host snapshot, shared by the conversation surfaces connected to that host. */
export function createHistoryApprovals({ onChange, canPrune = () => true } = {}) {
  const open = createCardRoll();
  let host;
  let revision = -1;
  let ready = false;
  let cards = new Map();

  function connect(hostInstance) {
    if (hostInstance !== host) {
      for (const id of open.ids()) open.fold(id, { by: null });
      host = hostInstance;
      revision = -1;
      cards = new Map();
    }
    ready = false;
  }

  function apply(event) {
    if (event.type !== 'waitingCards' || event.hostInstance !== host
      || !Number.isSafeInteger(event.revision) || !Array.isArray(event.cards)
      || event.revision < revision) return false;
    ready = true;
    if (event.revision === revision) return false;
    revision = event.revision;
    const previous = cards;
    cards = new Map(event.cards.map(card => [card.id, card]));
    const resolved = new Map((event.resolutions ?? []).map(result => [result.id, result]));
    if (canPrune()) open.prune();
    for (const id of open.ids()) {
      const card = cards.get(id);
      const before = previous.get(id);
      if (card) {
        if (JSON.stringify(card.browserHandoff ?? card.chromeWait) !== JSON.stringify(before?.browserHandoff ?? before?.chromeWait)) {
          open.update(id, card);
        }
        if (card.remote && card.remote.online !== before?.remote?.online) {
          for (const entry of open.of(id)) entry.setOnline?.(card.remote.online !== false);
        }
        continue;
      }
      const result = resolved.get(id);
      const how = result && Object.hasOwn(result, 'by') ? { by: result.by, allow: result.allow === true, peer: result.peer }
        : before?.browserHandoff && result ? { by: 'handoff', settled: result } : { by: 'elsewhere' };
      open.fold(id, how, { keepSending: true });
    }
    onChange?.(event);
    return true;
  }

  return {
    connect, disconnect: () => { ready = false; }, apply, open,
    get host() { return host; },
    get revision() { return revision; },
    get ready() { return ready; },
    get cards() { return cards; },
    forSession: sessionId => Array.from(cards.values()).filter(card => card.sessionId === sessionId),
    dispose() {
      for (const id of open.ids()) open.fold(id, { by: null });
      host = undefined;
      revision = -1;
      ready = false;
      cards.clear();
    },
  };
}

export function mountSecretRequest(event, { project, actions, place, track, formatTime, alreadyResolved }) {
  const request = event.secretRequest;
  const name = request.name || request.label || '';
  const row = el('div', 'm card');
  const show = project(row);
  let status;
  let settled;
  const paint = () => show({ request, status, settled, save: fields => send(true, fields), cancel: () => send(false) });
  function collapse(text) {
    if (!row.isConnected || settled) return;
    settled = { text, at: formatTime(new Date()) };
    row.classList.add('done');
    row.closest('.mw')?.classList.add('done');
    paint();
  }
  const outcomeText = outcome => outcome === 'allowed' ? t('chat.secretRequest.saved', { name })
    : outcome === 'denied' ? t('chat.secretRequest.cancelled') : t('chat.settingApproval.withdrawn');
  async function send(allow, fields) {
    if (status?.sending || settled) return;
    status = { startedAt: performance.now(), sending: allow ? t('chat.secretRequest.saving')
      : t('chat.approval.sending', { action: t('chat.secretRequest.cancel') }) };
    paint();
    try {
      if (allow) await actions.saveSecret(request.requestId, fields);
      else await actions.decide(event.id, { allow: false });
    } catch (error) {
      if (!row.isConnected || settled) return;
      if (alreadyResolved?.(error, event.id)) { collapse(resultText()); return; }
      status = { error: `✕ ${error.message}` };
      paint();
      return;
    }
    collapse(resultText(allow ? 'allowed' : 'denied'));
  }
  paint();
  place(row, event);
  const resultText = track(event, row, () => Boolean(status?.sending && !settled), collapse, outcomeText);
  return row;
}
