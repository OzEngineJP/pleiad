import { createCardRoll } from './card-roll.mjs';
import { el } from './dom.mjs';
import { t } from './i18n.mjs';

// 自分のホストの枠の内部の鍵（ホストの ID ではない。外へは出さず、ownHostId() の実 ID に直して返す）
const OWN = Symbol('own host');

/**
 * Per-host approval snapshots shared by the conversation surfaces (U-1-0).
 * @param {{ onChange?: Function, canPrune?: () => boolean, ownHostId?: () => string }} [o] ownHostId は自分のホストの実 ID（hello で分かる。分かるまでは空）
 */
export function createHistoryApprovals({ onChange, canPrune = () => true, ownHostId = () => '' } = {}) {
  // 宛先の無い呼び出し（自分のホストの便り）と、自分の実 ID の呼び出しは同じ枠
  const slotKey = (hostId) => (!hostId || hostId === ownHostId() ? OWN : hostId);
  const hostIdOfKey = (key) => (key === OWN ? (ownHostId() || null) : key);
  const open = createCardRoll();
  // 応答を送り続けるまま一覧から消えたカードの畳み方（web/card-roll.mjs は決着の fold を送信中のカードに保留する）。
  // 決着の便りの後に届く waitingCards には resolutions が載らない（core/server.mjs の waitingChanged は差分で渡す）ので、
  // 応答が戻ったときに通知のときと同じ決着で畳めるよう、ここに取っておく（history-approval-cards.mjs の foldIfResolved が引く）
  const deferredFolds = new Map();
  const hosts = new Map(); // hostId -> { host, revision, ready, cards }
  const ensureHost = (hostId = null) => {
    const key = slotKey(hostId);
    let slot = hosts.get(key);
    if (!slot) hosts.set(key, slot = { host: undefined, revision: -1, ready: false, cards: new Map() });
    return slot;
  };
  const localSlot = ensureHost(null);

  function mergedCards() {
    if (hosts.size === 1) return localSlot.cards;
    const all = new Map();
    for (const slot of hosts.values()) {
      // 同じ id を別のホストが名乗っても、先に持っていたホストのカードを差し替えない（後のホストが勝たない）
      for (const [id, card] of slot.cards) if (!all.has(id)) all.set(id, card);
    }
    return all;
  }

  function hostsOf(id) {
    const holders = [];
    for (const [key, slot] of hosts) if (slot.cards.has(id)) holders.push(hostIdOfKey(key));
    return holders;
  }

  function connectHost(hostId, hostInstance) {
    const slot = ensureHost(hostId);
    if (hostInstance !== slot.host) {
      for (const id of slot.cards.keys()) open.fold(id, { by: null });
      if (slot === localSlot) {
        for (const id of open.ids()) {
          if (![...hosts.values()].some(other => other !== slot && other.cards.has(id))) open.fold(id, { by: null });
        }
      }
      for (const id of slot.cards.keys()) deferredFolds.delete(id);
      slot.host = hostInstance;
      slot.revision = -1;
      slot.cards = new Map();
    }
    slot.ready = false;
  }

  function connect(hostInstance) { connectHost(null, hostInstance); }

  function disconnectHost(hostId = null) {
    const slot = hosts.get(slotKey(hostId));
    if (slot) slot.ready = false;
  }

  function apply(event, hostId = null) {
    const slot = ensureHost(hostId);
    if (event.type !== 'waitingCards' || event.hostInstance !== slot.host
      || !Number.isSafeInteger(event.revision) || !Array.isArray(event.cards)
      || event.revision < slot.revision) return false;
    slot.ready = true;
    if (event.revision === slot.revision) return false;
    slot.revision = event.revision;
    const previous = slot.cards;
    slot.cards = new Map(event.cards.map(card => [card.id, card]));
    const resolved = new Map((event.resolutions ?? []).map(result => [result.id, result]));
    if (canPrune()) open.prune();
    for (const id of open.ids()) {
      const card = slot.cards.get(id);
      const before = previous.get(id);
      if (card) {
        deferredFolds.delete(id);
        if (JSON.stringify(card.browserHandoff ?? card.chromeWait) !== JSON.stringify(before?.browserHandoff ?? before?.chromeWait)) {
          open.update(id, card);
        }
        if (card.remote && card.remote.online !== before?.remote?.online) {
          for (const entry of open.of(id)) entry.setOnline?.(card.remote.online !== false);
        }
        continue;
      }
      // ほかのホストが持っているカードは、このホストの waitingCards で畳まない
      if (!before && !resolved.has(id) && [...hosts.values()].some(other => other !== slot && other.cards.has(id))) continue;
      const result = resolved.get(id);
      const how = result && Object.hasOwn(result, 'by') ? { by: result.by, allow: result.allow === true, peer: result.peer }
        : before?.browserHandoff && result ? { by: 'handoff', settled: result } : { by: 'elsewhere' };
      open.fold(id, how, { keepSending: true });
      // 決着の便りが応答より先に届いたカードは、畳み方を取っておく。先に届いた決着が正しい（後の一覧は載せてこない）
      if (open.has(id)) { if (!deferredFolds.has(id)) deferredFolds.set(id, how); }
      else deferredFolds.delete(id);
    }
    const all = mergedCards();
    // 一覧に戻った・名簿から外れたカードの取り置きは落とす
    for (const id of deferredFolds.keys()) if (all.has(id) || !open.has(id)) deferredFolds.delete(id);
    onChange?.(event, hostIdOfKey(slotKey(hostId)));
    return true;
  }

  return {
    connect, connectHost, disconnect: () => disconnectHost(null), disconnectHost, apply, open,
    /** 応答待ちのまま一覧から消えたカードの、通知時の畳み方を引き取る（無ければ undefined） */
    takeDeferredFold: id => {
      const how = deferredFolds.get(id);
      deferredFolds.delete(id);
      return how;
    },
    isReady: (hostId = null) => Boolean(hosts.get(slotKey(hostId))?.ready),
    /** 1 ホスト分のカード（hostId は自分なら null/''。見るだけで、無いホストの枠は作らない） */
    cardsOf(hostId = null) {
      return hosts.get(slotKey(hostId))?.cards ?? new Map();
    },
    /** その id を持っているホストすべて（通常は 1 つ）。(hostId, id) の組で数える */
    hostsOf,
    /** 持ち主が 1 つに決まるときだけ返す。複数のホストが同じ id を持つとき・無いときは null（最初に見つけたホストを選ばない） */
    hostOf(id) {
      const holders = hostsOf(id);
      return holders.length === 1 ? holders[0] : null;
    },
    get host() { return localSlot.host; },
    get revision() { return localSlot.revision; },
    get ready() { return localSlot.ready; },
    get cards() { return mergedCards(); },
    forSession: (sessionId, hostId = null) => {
      if (hostId) {
        const slot = hosts.get(slotKey(hostId));
        return slot ? Array.from(slot.cards.values()).filter(card => card.sessionId === sessionId) : [];
      }
      return Array.from(mergedCards().values()).filter(card => card.sessionId === sessionId);
    },
    dispose() {
      for (const id of open.ids()) open.fold(id, { by: null });
      deferredFolds.clear();
      hosts.clear();
      localSlot.host = undefined;
      localSlot.revision = -1;
      localSlot.ready = false;
      localSlot.cards = new Map();
      hosts.set(OWN, localSlot);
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
