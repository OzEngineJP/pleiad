import { sidebarSchedules } from '../../work-status.mjs';
import { screenCount } from '../../history-page.mjs';
import { desktopBridge } from '../../shell-bridge.mjs';
import { randomId } from '../../dom.mjs';
import { createOpenGate } from '../../child-route.mjs';
import { html as formatted, escText } from '../../client-format.mjs';
import { keepDepth, retainPlan } from '../../history-sync.mjs';
import { isInterrupted, interruptReadPoint } from '../../interrupt.mjs';
import { forkPending } from '../../branch-view.mjs';
import { show, closeDialog } from '../../motion.mjs';
import { ACTIVITY_LABEL } from '../../live-turn.mjs';
import { commonPrefix } from '../../branches.mjs';
import { createSaveOperation } from './save-operation.mjs';
import { blankKey } from '../../window-drafts.mjs';
import { UNKNOWN_WORKSPACE } from '../../composer/sender.mjs';
import { workspaceClaim } from '../../current-workspace.mjs';
import { createAttachmentOperations } from '../../attachment-operations.mjs';
import { requestConversationMessage } from '../../conversation-message-request.mjs';
import { childRoute } from '../../child-route.mjs';
import { startHistoryOpen } from '../../history-open.mjs';
import { t } from '../../i18n.mjs';
import { retryBeforeRead } from '../../host-router.mjs';
import { hostStatusText, keepsSourceSession } from '../../workspace-hosts.mjs';
import { fitChangesToHost, fitChoiceToHost, newConversationCwd } from '../../host-agents.mjs';
import { streamSkills } from './skill-stream.mjs';
import { hostIdOf, hostOrOwn, hostOrOwnOrNull, isNoHost, isOwnHost, ownHostIdOrNull } from '../../host-ref.mjs';

const timeout = { timeoutMs: 15_000 };
const receiptStorageKey = 'pleiad-message-receipts';

/**
 * @param {{ request: (name: string, args: object, options?: object) => Promise<any> }} transport
 * @param {{ outboxes: Map<string, any[]>, onAccepted: (sessionId: string, messages: any[]) => void }} [outbox]
 */
export function createConversationWrites(transport, outbox) {
  const saving = createSaveOperation(null, (_value, patch) => patch);
  const send = createSaveOperation(null, (_value, patch) => patch);
  const request = transport.request.bind(transport);

  return {
    async create(request) {
      if (!request.requestId) return transport.request('newSession', request, timeout);
      saving.settle(request.requestId);
      let result;
      await saving.save(request.requestId, request, async () => {
        result = await transport.request('newSession', request, timeout);
        saving.settle(request.requestId);
      }, { independent: true });
      return result;
    },
    async send(messageId, patch, write) {
      send.settle(messageId);
      // Each message is independent. A disconnected session must not hold
      // acceptance for a different conversation.
      let result;
      await send.save(messageId, patch, async () => {
        result = await write();
        send.settle(messageId);
      }, { independent: true });
      return result;
    },
    isSending: id => send.store.getState().operations.some(item => item.id === id && item.status === 'saving'),
    settleSend: send.settle,
    async accept(message, options = timeout) {
      const { sessionId } = message;
      const before = outbox?.outboxes.get(sessionId);
      const generation = transport.generation;
      const item = await requestConversationMessage(request, message, options);
      // A notification or targeted read may already have supplied a newer list.
      if (outbox && generation === transport.generation && outbox.outboxes.get(sessionId) === before &&
          !before?.some(message => message.id === item.id)) {
        const messages = [...(before ?? []), item];
        outbox.outboxes.set(sessionId, messages);
        outbox.onAccepted(sessionId, messages);
      }
      return item;
    },
    watchEmpty: sessionId => transport.request('watchSession', { sessionId, checkEmpty: true }),
    messageAction: (sessionId, messageId, action) => transport.request('messageAction', { sessionId, messageId, action }),
  };
}

/** Host requests shared by the conversation controller and its callers. */
export function createConversationRequests(request) {
  return {
    attachments: createAttachmentOperations(request),
    listMessages: sessionId => request('listMessages', { sessionId }),
    loadSession: sessionId => request('loadSession', { sessionId }),
    messageAction: (sessionId, messageId, action) => request('messageAction', { sessionId, messageId, action }),
    sentMessages: ({ sessionId, shell, limit, offset } = {}) => request('invoke', { op: 'sessions.sentMessages', args: {
      ...(sessionId ? { sessionId } : {}), ...(shell ? { shell: true } : {}),
      ...(Number.isInteger(limit) ? { limit } : {}), ...(Number.isInteger(offset) ? { offset } : {}),
    } }),
    sendMessage: (args, options) => request('sendMessage', args, options),
    accept: args => requestConversationMessage(request, args),
    saveDraft: args => request('saveDraft', args),
    applyTurnSettingsNow: args => request('applyTurnSettingsNow', args),
    runShell: args => request('runShell', args),
    backends: () => request('backends'),
    // 入力欄の「/」の候補。読めたものから順に届く（イテレーター。web/slash-skills.mjs が受ける）
    // 候補は、書いている会話（新しい会話なら作成先）のホストに聞く。分からなければ手元へ聞かずに失敗する
    slashSkills: (cwd, backend, options) => streamSkills(request, { cwd, backend, hostId: hostIdOf(options?.hostId, 'slashSkills'), current: options?.current }),
    // turn = 止めるつもりのターンの印。今走っているターンが違えばサーバーは止めない（確かめの間の入れ替わり）。省くと今のターンを止める
    abort: (sessionId, turn) => request('abort', turn ? { sessionId, turn } : { sessionId }),
    draftReview: args => request('newSession', args),
  };
}

/** Stores unconfirmed sends until history or the host outbox confirms them. */
export function createConversationDelivery({ storage, commands, generation, settleSend, alive = () => true, changed, destination }) {
  const outboxes = new Map();
  const receipts = new Map();
  const sending = new Set();
  const local = new Map();
  try {
    for (const [id, value] of JSON.parse(storage?.getItem(receiptStorageKey) ?? '[]')) {
      // 旧版は会話が決まった後も新規欄の鍵で保存していた。
      receipts.set(id || value.sessionId || '', value);
    }
  } catch { /* The host outbox remains available. */ }

  // 同じブラウザーの別窓で書いた分を、古い一覧で消さない。変更した発言だけを差し替える。
  function saveReceipts(messageId) {
    try {
      const saved = new Map(JSON.parse(storage?.getItem(receiptStorageKey) ?? '[]'));
      for (const [key, value] of saved) if (value.messageId === messageId) saved.delete(key);
      for (const [key, value] of receipts) if (value.messageId === messageId) saved.set(key, value);
      storage?.setItem(receiptStorageKey, JSON.stringify([...saved]));
    } catch { /* Keep the in-memory receipt. */ }
  }

  function settleReceipt(messageId) {
    if (!messageId) return;
    settleSend(messageId);
    local.delete(messageId);
    let removed = false;
    for (const [key, receipt] of receipts) {
      if (receipt.messageId === messageId) removed = receipts.delete(key);
    }
    if (removed) saveReceipts(messageId);
  }

  function publishOutbox(id, messages) {
    for (const message of messages) settleReceipt(message.id);
    if (alive()) changed(id, messages);
  }

  function receiveOutbox(id, messages) {
    outboxes.set(id, messages);
    publishOutbox(id, messages);
  }

  async function refreshOutbox(id) {
    const before = outboxes.get(id);
    const opened = generation();
    const messages = await commands.listMessages(id);
    if (!alive() || generation() !== opened || outboxes.get(id) !== before) return outboxes.get(id) ?? [];
    receiveOutbox(id, messages);
    return messages;
  }

  // 初回のクラウドは起動までホストが決まらない。その間もワークスペースは必須。
  function firstKey({ hostId, workspaceId }) {
    return hostId ? blankKey(hostId, workspaceId) : '\0' + workspaceId;
  }

  function getReceipt(id) {
    if (id && receipts.has(id)) return receipts.get(id);
    const here = destination?.(id);
    if (!here) return null;
    const unknown = receipts.get(firstKey({ ...here, workspaceId: UNKNOWN_WORKSPACE }));
    for (const first of [receipts.get(firstKey(here)), receipts.get(firstKey({ workspaceId: here.workspaceId })), unknown]) {
      const hostId = first?.hostId ?? first?.creationRequest?.hostId;
      if (!first || (hostId && hostId !== here.hostId)) continue;
      if (first.workspaceId !== here.workspaceId && first.workspaceId !== UNKNOWN_WORKSPACE) continue;
      if (!id && first.workspaceId === here.workspaceId) return first;
      if (id && (first.sessionId === id || (!first.sessionId && here.creationRequestId
          && here.creationRequestId === first.creationRequest?.requestId))) return first;
    }
    // 所属が分からず会話も見つからない文は、コピーと端末内の取り消しだけ。
    const old = !id && here.personal && (receipts.get('') ?? (!unknown?.sessionId && unknown));
    return old ? { messageId: old.messageId, prompt: old.prompt } : null;
  }

  return {
    outboxes, receipts, sending, local, saveReceipts, settleReceipt, publishOutbox, receiveOutbox, refreshOutbox, getReceipt, firstKey,
    async cancelReceipt(receipt) {
      if (receipt.sessionId) await commands.messageAction(receipt.sessionId, receipt.messageId, 'cancel').catch(() => {});
      settleReceipt(receipt.messageId);
    },
  };
}

/** Owns scheduled messages and prevents in-flight reads from replacing newer events. */
export function createConversationSchedules({ invoke, generation, changed = () => {}, hostFor, remoteEntries }) {
  let entries = [];
  let revision = 0;
  let disposed = false;
  const armed = new Map();
  const key = id => JSON.stringify([hostFor?.(id), id ?? '']);
  const invokeOn = (hostId, op, args) => invoke(op, args, undefined, hostId);

  function publish(next) {
    entries = next ?? [];
    changed(entries);
  }

  return {
    async refresh() {
      const ticket = ++revision;
      const opened = generation();
      const next = await invokeOn(ownHostIdOrNull(), 'sessions.schedules');
      if (!disposed && ticket === revision && generation() === opened) publish(next);
      return entries;
    },
    receive(next) {
      if (disposed) return;
      revision++;
      publish(next);
    },
    forSession(id) {
      const hostId = hostFor?.(id);
      if (hostFor && !hostId) return [];
      const source = hostId && !isOwnHost(hostId) ? remoteEntries(hostId) : entries;
      return source.filter(item => item.kind === 'send' && item.sessionId === id)
        .map(item => hostId ? { ...item, hostId } : item).sort((a, b) => a.at - b.at);
    },
    sidebar() {
      return sidebarSchedules(entries);
    },
    arm: (id, at) => armed.set(key(id), at),
    armed: id => armed.get(key(id)),
    disarm: id => armed.delete(key(id)),
    sendNow: (id, hostId) => invokeOn(hostId, 'sessions.sendScheduledNow', { id }),
    cancel: (id, hostId) => invokeOn(hostId, 'sessions.cancelSchedule', { id }),
    dispose() { disposed = true; armed.clear(); },
  };
}

export function createMainConversationSelection(ports) {
  const {
    state, uiStore, runtime, draftView,
    saveReceipts, composerWait, $, clearThread,
    conversationWrites, side, sendDraftSettings, renderSessions, settingsWrites,
    modeWrites, conversationRequests, chatRecall, chatAttach, closedQuestions,
    paintContextStrip, syncSettingsHold, chatSuggestion, suggestions, connStatus,
    sessionStore, sessionLoads, displayed, loadHistory, sys,
    mainView, paintOutbox, refreshOutbox, restoreSwitched, nav,
    thread, paintPendingPerms, paintComputerWait, paintInterruptLine, acknowledgeDisplayed,
    noteShown, activity, behindHere, syncResume, atBottom,
    scrollToEnd, resendPayload, provisionalByMessage, provisionalPresent, log,
    settingsFailures, transport, composerError, startForkPending,
    html = formatted,
  } = ports;

  function openCreated(result, creationHost) {
    // 開き直しと違い、欄に触らない（無効にしない・下書きを読み直さない）。写しも取らない:
    // 作っている間に書いた字は、終わった時点で欄にあるものがそのまま、この会話の下書きになる
    if (result.session) state.mode = result.session.mode;
    const transferDraft = Boolean($('prompt').value || state.attached.length);
    const opening = select(result.sessionId, { fresh: true, hostId: creationHost }).catch(() => {});
    if (state.current === result.sessionId) {
      // 監視の登録を待つ間に閉じても残るように、移し先に保存してから元を片付ける。
      if (transferDraft) ports.saveDraft().catch(() => {});
      ports.dropBlankDraft();
    }
    return opening;
  }

  /**
   * 新しいセッション。絞り込みの条件（一意に定まるもの）を引き継ぐ。
   * lazy: 起動で自動で開く新しい会話の欄（開くだけでは、サーバーに「未送信」の会話を作らない）。欄を整えるだけで作らず、
   * 最初の送信（chat-delivery の resolveSession が creatingSession ?? startNew() で作る）まで待つ。何も入れずに閉じれば何も残らない
   */
  async function startNew({ status = null, cwd = "", backend, hostId, changes, childHosts, keepDrawer = false, retryRequest, lazy = false, keepInput = false, onCreated, firstSend, claim = workspaceClaim(ports.plusHost) } = {}) {
    if (state.busy || ports.creatingSession) return ports.creatingSession;
    if (!keepDrawer) ports.setDrawer(false);   // keepDrawer: 起動で自動で作るとき（利用者が開いた脇のパネルを閉じない）
    ports.bootHold = null; uiStore.setState({ historyWait: null });
    const source = state.current;
    if (lazy && claim.workspaceId !== undefined) ports.switchBlankDraft?.(claim.workspaceId);
    ports.saveDraft().catch(() => {});
    // 入力欄の作業ディレクトリと、それがどのホストのフォルダーか（chat-attachments の applyCwd が添える。元の会話が手元にあれば手元）
    const composerCwd = keepInput ? '' : state.cwd;
    // （入力欄の値が下書きの値と違えば、どのホストのものか分からない: ほかのホストにはそのホストのホームで作る）
    const sourceListed = source ? ports.conversationRows.find(source) : null;
    const composerCwdHost = source ? (sourceListed ? ports.conversationRows.hostOf(source) || ownHostIdOrNull() : null)
      : state.draft.cwd === composerCwd ? state.draft.cwdHost ?? ownHostIdOrNull() : null;
    // もう新しい会話の欄にいる（作成に失敗してやり直す・最初の送信）なら、そこで選んだ設定（chooseSettings）を持ち越す。
    // 別の会話から作るときは、その会話の設定をサーバーが引き継ぐ（newSession の sourceSessionId）
    const draftChanges = changes ?? (source ? [] : state.draft.changes ?? []);
    // 新しい会話で人が明示的に選んだ「子にも許可」（未選択は null。元の会話があればサーバーの引き継ぎを使い、無ければ [] で始める）
    const carriedChildHosts = Array.isArray(childHosts) ? [...childHosts]
      : source ? null
        : Array.isArray(state.draft.childHosts) ? [...state.draft.childHosts] : null;
    // 別の会話から作るときは、作る前に見えていた選択を表示の元に残す（サーバーも同じ作業場所の会話からは同じ値を引き継ぐ。
    // 持ち越した変更とは別: 作成の引数には載せず、「選んだ」印（selectedSettings）も付けない）
    // サーバーが引き継ぐのは、同じリポジトリで、元の会話のエージェントのまま作るとき。ここで確実に言えるのは、同じ作業場所（同じリポジトリの
    // 別の場所はサーバーの判定が要るので、作る前の選択は残さず、できた会話の値に合わせる）と、別のエージェントを明示していないとき
    const sourceRow = changes ? null : sourceListed;
    const shownBackend = state.shownBackend ?? ports.activeBackendId();
    state.current = null;
    // 前の履歴が届いても、表示先が変わった後は読み込み中の印を消す処理まで進まない。
    if (lazy && state.loadingSession && state.loadingSession !== ports.freshSessionId) {
      sessionLoads.cancel(state.displayLoad);
      state.displayLoad = null;
      state.loadingSession = null;
    }
    ports.watchTaskRoot(null);
    // hostId: 脇の絞り込みから引き継ぐメインのホスト（web/new-item-defaults.mjs）。渡されたときだけ下書きの選択を置き換える
    if (hostId !== undefined && !retryRequest) ports.presetDraftHost?.(hostId);
    // changes: 作っている間も集め続ける。created: できた会話の id（できた後の選び直しはその場で流す）
    const creationHost = hostOrOwn(retryRequest ? retryRequest.hostId : ports.mainHostId?.());
    // 削除した会話の作成要求が空の欄に残っていても、別のホストへは持ち越さない。
    const saved = !source ? ports.drafts.get('')?.creationRequest : null;
    const previousRequest = retryRequest ?? (hostOrOwnOrNull(saved?.hostId) === creationHost
      && saved?.workspaceId === claim.workspaceId ? saved : null);
    const remoteCreation = Boolean(ports.hostAgents?.isRemote(creationHost));
    // ほかのホストに作るときは、そのホストのエージェント・フォルダーで作る（手元で選んだものがそのホストに無いことがある）
    const hostList = remoteCreation ? ports.hostAgents.listOn(creationHost) : null;
    const requestedCwd = newConversationCwd({ cwd, composerCwd, cwdHost: composerCwdHost, localHome: runtime.homeDir, host: remoteCreation ? creationHost : ownHostIdOrNull(),
      hostHome: remoteCreation ? ports.hostConnections?.hostConnection(creationHost)?.ready?.homeDir ?? '' : '' });
    const carried = fitChangesToHost(lazy && backend ? [{ backend }, ...draftChanges] : draftChanges, hostList);
    const chosen = draftView(carried);
    // 送信まで作成を待つ欄は、送信時に sourceSessionId を渡さない。直前の会話の値で作業場所の設定を覆わない。
    const base = !lazy && sourceRow && requestedCwd === (sourceRow.nextSettings?.cwd ?? sourceRow.cwd) && (!backend || backend === shownBackend)
      ? { backend: shownBackend, model: state.model ?? '', effort: state.effort ?? '', mode: state.mode, endpoint: state.endpoint ?? '', account: state.account ?? '' }
      : null;
    const mode = source ? chosen.mode : firstSend?.settings?.mode ?? chosen.mode;
    const creationRequest = previousRequest ?? fitChoiceToHost({ requestId: randomId(), includeSession: true, sourceSessionId: source,
      ...claim,
      hostId: isOwnHost(creationHost) ? undefined : creationHost,
      backend: backend ?? chosen.backend, cwd: requestedCwd, status,
      ...Object.fromEntries(['model', 'effort', 'endpoint'].filter(k => chosen[k] !== undefined).map(k => [k, chosen[k]])),
      ...(mode ? { mode } : {}) }, hostList);
    // lazy の欄は作成の約束（requestId）をまだ持たない。送信の時に startNew が作り、その約束で受け取りと作成が揃う
    const draft = { status, creationHost, cwd: requestedCwd, cwdHost: remoteCreation && requestedCwd ? creationHost : ownHostIdOrNull(), changes: [...carried],
      childHosts: carriedChildHosts ? [...carriedChildHosts] : null, base, created: null, ...(lazy ? {} : { creationRequest }) };
    state.draft = draft;
    if (!lazy && firstSend && !firstSend.sessionId) {
      // 初めて起こしたクラウドはここでホストが分かる。再送先にも同じホストを残す。
      firstSend.creationRequest = firstSend.hostId ? creationRequest : { ...creationRequest, hostId: creationHost };
      saveReceipts(firstSend.messageId);
    }
    state.messages = [];
    state.base = 0;
    state.contextInfo = null;
    state.contextInfoId = null;
    // 入力欄は作っている間もずっと書ける（読み込むものが無い）。空にするのは別の会話から移ってきたときだけ。
    // もう新しい会話の欄にいる（作成に失敗してやり直す・最初の接続）なら、書いてある字と添付はそのまま新しい会話の下書きになる
    composerWait.idle();
    if (keepInput) state.cwd = requestedCwd;
    if (source && !keepInput) {
      ports.draftRevision = randomId();
      $('prompt').value = '';
      state.attached = [];
      ports.renderAttached();
      ports.fitPrompt();
    }
    if (source) ports.drafts.selectBlank?.(null);
    if (!keepInput) {
      const switched = ports.drafts.selectBlank?.(creationHost, claim.workspaceId === null ? '' : claim.workspaceId);
      // 起動直後も、前の会話から新規チャットに戻るときも、宛先を決めてから復元する。
      const blank = ports.drafts.get('');
      if (switched || (!$('prompt').value && !state.attached.length && (blank?.text || blank?.attached?.length))) ports.loadDraft();
    }
    ports.saveDraft(keepInput ? { moveTo: creationHost } : undefined).catch(() => {});
    clearThread();
    ports.syncTopbar({ list: false });
    ports.settleDrawer();   // 閉じた脇の背後の inert を、入力欄へ置く前に外す（setDrawer は後ろへ回している）
    $('prompt').focus();
    if (lazy) {
      paintOutbox();
      // 送信まで作成後の一覧更新がないので、前の会話の選択をここで外す。
      renderSessions();
      return null;
    }
    let creationError;
    ports.creatingSession = (async () => {
      try {
        const result = await conversationWrites.create(creationRequest);
        delete draft.creationRequest;
        onCreated?.(result.session);
        ports.noteSessionHost?.(result.sessionId, creationHost);
        if (result.session && !isOwnHost(creationHost)) ports.openRemote?.adopt?.(result.session, creationHost);
        side.keep(status);
        // 別のホストで作った会話の行は手元の一覧に入れない（手元の一覧は手元の会話だけ。入れると手元の会話に見え、メインの固定の判定も揺れる）
        if (result.session && isOwnHost(creationHost)) ports.applySessionListDelta({ rows: [result.session], insertOnly: true });
        draft.created = draft.sessionId = result.sessionId;
        const targetHost = hostOrOwn(creationRequest.hostId);
        const inherited = keepsSourceSession(creationRequest.sourceSessionId, targetHost, ports);
        const childHostsSaved = sendDraftSettings(draft, result.sessionId, creationRequest.cwd, { inherited, hostId: targetHost });
        // 予約は送り終えたので、表示は会話の行と予約（turnSettings）を正本にする。書き込みの完了待ちの間も、送る前の下書きの選択を見せ続けない
        draft.created = null;
        let opening;
        if (state.current === null && state.draft === draft) {
          opening = openCreated(result, creationHost);
        } else if (ports.drafts.get("")) {
          // 作っている間に別の会話へ移った。新しい会話の欄に書いてあった分（"" の下書き）は、この会話の下書きへ移す
          const blank = ports.drafts.get("");
          const { creationRequest: _, ...value } = blank;
          if (value.text || value.attached?.length) ports.persistDraft(result.sessionId, { ...value, dirty: true }).catch(() => {});
          ports.dropBlankDraft();
        }
        ports.adoptUploads(result.sessionId);   // 作っている間に始めた添付（会話を開けなかった・別の会話へ移った場合も、できた会話のもの）
        renderSessions();
        Promise.resolve(settingsWrites.get(result.sessionId)).catch(() => {}).then(() => {
          const touched = draft.changes.length > 0 || draft.cwd !== requestedCwd;
          if (state.draft === draft) { draft.changes = []; draft.childHosts = null; draft.base = null; draft.created = null; }
          if (touched && state.current === result.sessionId) ports.syncTopbar().catch(() => {});
        }).catch(() => {});
        await opening;
        await childHostsSaved;
        return result.sessionId;
      } catch (e) {
        creationError = e;
        renderSessions();
        // 理由を案内の窓か空の会話の一覧が見せているときだけ、失敗の札を出さない（0 件でも、一覧が出ない場面 = 「たぶん」だけ・会話が開いている・リモートでは、札が唯一の知らせ）
        if (ports.noAgent?.visible() || ports.onboarding.gated()) return null;
        // やり直しは、失敗の後に欄で選び直した作業場所・設定も引き継ぐ
        side.showUndo(t('pending.failed', { reason: e.message }), () => startNew({ status, cwd: draft.cwd || cwd, backend, changes: draft.changes, childHosts: draft.childHosts, retryRequest: creationRequest }), { retry: true });
      }
      finally { ports.creatingSession = null; }
    })();
    // 作成を始めた送信だけに元の理由を返す。通話などが待つ creatingSession は失敗時も解決する。
    const id = await ports.creatingSession;
    if (firstSend && creationError) throw creationError;
    return id;
  }

  /**
   * 「見直しを頼む」（「③ 見直しを頼む」。右パネルの指示の量の面）。同じ作業場所に未送信の新しい会話を作り、
   * 入力欄に依頼文の下書きを入れて開く。送らない。設定（エージェント・モデルなど）は今の会話から新しい会話を作るときと同じ引き継ぎ
   * （newSession の sourceSessionId）。下書きはサーバーが作るのと同時に保存する（開き直しても残る）。作っている間の二度目は同じ約束を返す
   */
  let reviewDrafting = null;
  function draftReview({ cwd, text }) {
    if (reviewDrafting) return reviewDrafting;
    const source = state.current;
    reviewDrafting = (async () => {
      try {
        await ports.saveDraft().catch(() => {});
        await settingsWrites.get(source)?.catch(() => {});
        await modeWrites.get(source);
        // 見直しの会話は、元の会話（今開いている会話）と同じホストに作る（newSession は sessionId を持たないので、宛先を付けないと手元に作ってしまう）
        const hostId = hostOrOwn(ports.currentHostId?.());
        const { sessionId } = await conversationRequests.draftReview({ sourceSessionId: source, cwd: cwd || state.cwd || runtime.homeDir || "", draft: text, hostId });
        await ports.refresh().catch(() => {});
        await select(sessionId, { hostId });
        // 依頼文は頭から読むので、欄の先頭を見せる（末尾に置くと下書きの終わりだけが見える）
        if (state.current === sessionId) { const p = $('prompt'); p.focus({ preventScroll: true }); p.setSelectionRange(0, 0); p.scrollTop = 0; }
        return sessionId;
      } finally { reviewDrafting = null; }
    })();
    return reviewDrafting;
  }

  function branchIsFresh(id) {
    const r = ports.branches.family?.rows.get(id);
    return Boolean(r) && r.messages.length === r.k + 1;
  }

  async function select(id, { keepUpTo, reload = false, latest = false, fresh = false, retry = false, jump = null, keepDrawer = false, viaOpen = false, restoreAccess = false, hostId = null } = {}) {
    let targetHost = hostId;
    if (targetHost == null) {
      try { targetHost = hostOrOwn(ports.hostOfSession?.(id)); } catch (e) {
        // 宛先の無いリンク（#pleiad/chats/<id>）で、起動直後に会話の一覧がまだ無くルーターが知らない id は、この画面のホストの会話として開く。
        // 無ければ開くときにそのホストが断る（ほかのホストへは振らない）
        if (isNoHost(e)) targetHost = hostOrOwn(null);
        // 2 つ以上のホストが同じ ID を持つ（ambiguous-id）。どちらかへ黙って振らず、何も開かないまま黙りもしない
        else if (e?.code !== 'ambiguous-id') throw e;
        else {
          sys(html.t("chat.sys.historyFailed", { error: e.message }));
          return;
        }
      }
    }
    const currentHost = hostOrOwnOrNull(ports.currentHostId?.());
    const sameTarget = id === state.current && targetHost === currentHost;
    let stoppedCloud = false;
    if (state.busy || (sameTarget && keepUpTo === undefined && !reload && !retry)) return;
    if (!isOwnHost(targetHost)) {
      const resolved = ports.resolveConversationTarget?.({ hostId: targetHost, sessionId: id });
      if (resolved && !opensAnyway(resolved)) {
        const reason = resolved.kind === 'unavailable' ? (ports.hostStatusMessage?.(resolved.state) ?? resolved.state) : t('chat.sys.sessionNotFound');
        sys(html.t("chat.sys.historyFailed", { error: reason }));
        return;
      }
      stoppedCloud = resolved?.state === 'cloud-stopped';
    }
    // 利用者・他の入口が別の会話を選んだ。開く途中の openConversation（子のモーダルを開くはずの呼び出し）は、後から重ねずに終わる
    if (!viaOpen && keepUpTo === undefined && !reload && !retry) openGate.interrupt();
    const quiet = reload && !retry && sameTarget && keepUpTo === undefined && !state.loadingSession;
    if (keepUpTo === undefined && !quiet && !fresh && !keepDrawer) ports.setDrawer(false);
    if (keepUpTo === undefined && !quiet) {
      // 開き直し: 先に空にして「読み込み中」。切り替え（keepUpTo）は剥がれた後に一緒に描くので、ここでは触らない
      // ↑ で呼び出している間は、下書きへ戻してから保存する（呼び出した文を下書きにしない）
      chatRecall.release();
      const editedBeforeRetry = retry && ports.openingDraft?.id === id && ports.openingDraft.revision !== ports.draftRevision;
      if (!fresh) ports.saveDraft().catch(() => {});
      // 同じ ID の別の PC へ前の欄を書き込まないよう、保存後に宛先を替える。
      ports.setCurrentHost?.(targetHost, id);
      // 新しい会話の欄で始めた添付: できた会話へ付け替える。作っていないのに別の会話へ移るなら、その欄の持ち物として "" に切り離す
      // （後で作る別の会話に紛れ込まない。届いたら "" の下書きに積む）
      if (state.current === null && !fresh && !ports.creatingSession) chatAttach.adoptOwner(null, "");
      state.current = id;
      ports.watchTaskRoot(id, targetHost);
      ports.taskChromeRows.clear(); ports.chromeWindowRows = [];
      if (fresh) ports.adoptUploads(id);
      state.contextWindow = null; state.compactionAt = null; state.compactionPhase = null; state.compactions = [];
      state.rebuilds = []; state.rebuildPhase = null; state.handoff = null; closedQuestions.replace();
      paintContextStrip();
      if (ports.channelsUi.tab !== 'channels') ports.noteNativeAddress({ sessionId: id, ...(targetHost && !isOwnHost(targetHost) ? { hostId: targetHost } : {}) });
      state.loadingSession = id;
      ports.syncWorkEntry();
      if (fresh) ports.freshSessionId = id;
      ports.openingDraft = null;
      $("settingsError").textContent = "";
      syncSettingsHold();
      state.awaitingSession = false;
      state.submitting = false;
      ports.syncRunState();
      ports.syncTopbar().catch(() => {});
      clearThread();
      // 履歴が届く前に編集元の発言を「消えた」と判定しない。編集の復元は beforeFirstPaint で行う。
      if (!fresh) ports.loadDraft({ waitForHistory: true });
      const row = ports.conversationRows.find(id, targetHost);
      const editable = fresh || canEditDraft(row);
      const localDraft = ports.drafts.get(id);
      const transferDraft = fresh && Boolean($('prompt').value || state.attached.length);
      ports.openingDraft = { id, editable, restoreAccess, revision: ports.draftRevision, localDraft, transferDraft,
        pendingEdit: fresh ? null : localDraft?.edit,
        dirty: editedBeforeRetry || localDraft?.dirty || transferDraft };
      if (editable) {
        $("prompt").disabled = false;
        if (composerWait.mode !== null) composerWait.idle();
      } else composerWait.busy('access');
      chatRecall.reset();
      chatSuggestion.set(suggestions.get(id) ?? null);
    } else ports.setCurrentHost?.(targetHost, id);
    try {
      await loadAndPaint(id, { retry, latest, jump, keepUpTo, quiet, fresh, from: viaOpen ? 'other' : 'list', stopped: stoppedCloud });
    } finally { if (ports.freshSessionId === id) ports.freshSessionId = null; }
    if (jump && state.current === id && !state.loadingSession) ports.revealMessage(jump);
  }

  function canEditDraft(row) {
    return Boolean(row && !row.retired && !row.deletedBot && !row.viewOnly && !connStatus.blocksSend());
  }

  /**
   * 脇の検索の結果を押した。抜粋（jump）があればその発言へ飛び、無ければ（題・状態・場所だけの一致）ただ開く。
   * 今開いている会話の抜粋なら、読み直さずにその発言へ送る
   */
  const openFromSearch = (id, jump, hostId = null) => openConversation(id, { jump, ...(hostId ? { hostId } : {}) });

  /** 開く呼び出しの順番札（web/child-route.mjs）。openConversation が取り、select（利用者の選び直し）が古くする */
  const openGate = createOpenGate();
  /** モーダルの中身が読み直しを終えるのを待つ上限。これを越えたら待たずに終える（子のモーダルは開いたまま・検索の発言へは送らない） */
  const OPEN_SETTLE_MAX_MS = 3000;

  /**
   * 会話を開く入口。メインの画面に出るのは根の会話だけで、委譲の子（孫を含む）は依頼元の根の会話をメインに開き、その上のモーダルで出す
   * （子の行き先は web/child-route.mjs）。脇の検索・通知・スマホの通知・起動の復元・ロック待ち・代理送信・Channels・Chrome の窓から、ここを通る。
   * - 子でない会話（根として扱う子 = 端末の AI から任された子・依頼元を消した子 を含む）は、今までどおりメインで開く
   * - jump（検索の抜粋）があれば、開いた会話の中のその発言へ送って輪を付ける（子ならモーダルの中の筋）
   * - タスクの行が引けない（古い記録・上書きされた古い会話）子は、根の会話だけを開く
   * - モーダルが開いているとき: 子でない会話・別の根の子を開くなら、先に今のモーダルを閉じる（前の根の子を上に残さない）。同じ根の別の子は、モーダルの中身を替える
   * - 待ちの間（会話の読み込み・タスクの行・最初の描画）に、後の openConversation や利用者の選び直し（select）があれば、前の呼び出しは何もせずに終わる
   *   （順番札 openGate）。最後に呼んだ会話だけが開く。待ちの間に利用者がモーダルを閉じた・別の子へ替えたときも、その子の筋へは送らない
   */
  async function openConversation(id, { jump = null, keepDrawer = false, hostId = null, issuerHostId = null } = {}) {
    if (!id) return false;
    let resolvedHost = hostId ?? null;
    if (ports.prepareHost && ((hostId !== null && !isOwnHost(hostId)) || issuerHostId !== null)) {
      await ports.prepareHost(hostId ?? issuerHostId);
    }
    if (ports.resolveConversationTarget && (hostId !== null || issuerHostId !== null)) {
      const resolved = ports.resolveConversationTarget({ hostId, sessionId: id, issuerHostId });
      if (!opensAnyway(resolved)) {
        const reason = resolved.kind === 'unavailable' ? (ports.hostStatusMessage?.(resolved.state) ?? resolved.state) : t('chat.sys.sessionNotFound');
        sys(html.t("chat.sys.historyFailed", { error: reason }));
        return false;
      }
      resolvedHost = resolved.hostId ?? hostId ?? issuerHostId;
    }
    if (resolvedHost) ports.noteSessionHost?.(id, resolvedHost);
    const ticket = openGate.begin();
    const localHost = !resolvedHost || isOwnHost(resolvedHost);
    // 一覧を閉じている間（小さい一覧）に行がまだ無い会話は、行を頼んでから行き先を決める（委譲の子なら根の会話の上のモーダルで開く）
    if (localHost && ports.ensureListRows && !state.sessions.some(s => s.id === id)) {
      await ports.ensureListRows([id]);
      if (ticket.stale()) return false;
    }
    // ほかのホストの委譲の子も、そのホストの行で親を引き、根の会話の上のモーダルで開く。
    // 行はつながっているホストからだけ読む（止まっているクラウドは、開くだけでは起こさず、子だけを開く）
    const remoteHost = localHost ? '' : resolvedHost;
    if (remoteHost) {
      await ports.hostRows?.ensure(remoteHost, [id]);
      if (ticket.stale()) return false;
    }
    const listedRows = remoteHost ? ports.hostRows?.rows(remoteHost) ?? [] : state.sessions;
    const route = childRoute(id, listedRows);
    const taskHost = remoteHost || ownHostIdOrNull();
    const dialog = $('workDialog');
    if (!route) {
      if (dialog.open) void closeDialog(dialog);
      const sameHost = !resolvedHost || resolvedHost === hostOrOwnOrNull(ports.currentHostId?.());
      if (jump && id === state.current && sameHost && !state.loadingSession) {
        if (ports.narrowView.matches) ports.setDrawer(false);
        ports.revealMessage(jump);
        return true;
      }
      await select(id, { ...(jump ? { jump } : {}), keepDrawer, viaOpen: true, ...(resolvedHost ? { hostId: resolvedHost } : {}) });
      return !ticket.stale() && state.current === id && !state.loadingSession && composerWait.mode !== 'failed';
    }
    if (ports.narrowView.matches && !keepDrawer) ports.setDrawer(false);
    const byId = new Map(listedRows.map(s => [s.id, s]));
    const taskIds = [];
    for (let child = id; child !== route.root; ) {
      const delegation = byId.get(child).delegation;
      if (delegation.taskId && ports.taskById(delegation.taskId, undefined, taskHost)?.sessionId !== child) taskIds.push(delegation.taskId);
      child = delegation.parentSessionId;
    }
    const requested = sessionStore.tasks(taskIds, { hostId: taskHost }).catch(() => []);
    // 根の会話と同じ番号でも、別のホストの会話を開いているなら開き直す
    const onRoot = () => state.current === route.root && (!remoteHost || ports.currentHostId?.() === remoteHost);
    if (!onRoot()) {
      // 別の根の会話のモーダルを残さない。閉じる動きは読み込みと並べ、このあとモーダルを開き直す前に閉じ終わらせる
      const closing = dialog.open ? closeDialog(dialog) : null;
      await select(route.root, { keepDrawer, viaOpen: true, ...(remoteHost ? { hostId: remoteHost } : {}) });
      await closing;
      if (ticket.stale() || state.current !== route.root) return false;
    }
    if (!route.taskId) return false;
    const rows = await requested;
    if (ticket.stale() || state.current !== route.root) return false;
    if (rows.length) {
      ports.watchTaskRoot(route.root, taskHost);
      ports.taskIndex.forHost(taskHost).add(route.root, rows);
    }
    const key = `t:${route.taskId}`;
    // 上書きされた古い会話（タスクが今の子として指す会話が別）・まだ行が無い子は開けない。根の会話だけを開いたままにする
    if (ticket.stale() || state.current !== route.root || ports.taskById(route.taskId, undefined, taskHost)?.sessionId !== id || !ports.backgroundItems().some(x => x.key === key)) return false;
    ports.openWork(key);
    const view = ports.bg.view;
    await view?.firstPaint;
    // 最初の描画の直後に、溜まっていた読み直しが続けて筋を作り直す。作り直す前に送ると、送った先の行が消えて輪も付かないので、読み直しが済むのを待つ
    // （refreshDetail が済んだ印 settleWaiters で待つ。上限 OPEN_SETTLE_MAX_MS を越えたら待たずに終える）
    await ports.waitDetailSettled(view, OPEN_SETTLE_MAX_MS);
    const opened = !ticket.stale() && ports.bg.view === view && view?.key === key;
    if (jump && opened) ports.revealMessage(jump, true);
    return opened;
  }

  /**
   * 会話を開いてよいか。つながっていないホストのうち、止まっているクラウド（起こさない。履歴は読み込み中の形で、送れば起こす）と、
   * オフラインの PC（中身の代わりに、オフラインと出す）は、ふつうに開く
   */
  function opensAnyway({ kind, state }) {
    return kind === 'open' || kind === 'unavailable' && (state === 'cloud-stopped' || state === 'offline');
  }
  function beginHistoryWait(wait) {
    uiStore.setState({ historyWait: wait });
  }
  /** 一覧に出る会話（委譲の子・bot の会話ではない）のうち、いちばん最近動いたもの。無ければ null */
  function mostRecentSession(sessions = state.sessions) {
    const at = (s) => new Date(s.lastModified ?? 0).getTime() || 0;
    let best = null;
    for (const s of sessions) if (!s.bot && !s.delegation && !s.unsent && (!best || at(s) > at(best))) best = s;
    return best;
  }
  let stopOfflineNote;
  async function loadAndPaint(id, { retry, latest = false, jump = null, keepUpTo, quiet, fresh, from = 'list', stopped = false }) {
    stopOfflineNote?.();
    stopOfflineNote = null;
    sessionLoads.cancel(state.displayLoad);
    // 開き直し・枝の切り替えは描き終えるまで「表示した」と言わない（静かな読み直しの間は、今の表示が映している位置のまま）
    if (!quiet) displayed.clearShown(id);
    const load = sessionLoads.begin(id);
    state.displayLoad = load;
    const draftAtOpen = ports.openingDraft?.id === id ? ports.openingDraft : null;
    const previousWait = uiStore.getState().historyWait;
    const wait = keepUpTo === undefined && !quiet && !fresh
      ? { id: ++ports.historyWaitId, sessionId: id, startedAt: previousWait?.sessionId === null ? previousWait.startedAt : performance.now() } : null;
    const clearWait = () => { if (uiStore.getState().historyWait === wait) uiStore.setState({ historyWait: null }); };
    // 開いてから最新が見えるまでの印（1 秒以上か、最新より先に古い行が見えたときだけ slow-commands.log へ）
    const probe = wait ? startHistoryOpen({
      record: ports.recordHistoryOpen, pane: 'main', sessionId: id, from, at: wait.startedAt,
      running: (ports.currentActivity?.() ?? state).runningIds?.has?.(id), backend: ports.conversationRows.find(id)?.backend, log,
      alive: () => state.displayLoad === load,
    }) : null;
    let data, empty = false, draft, historyRequestId;
    try {
      const retryHost = retry && ports.currentHostId?.();
      const reconnecting = retryHost && retryBeforeRead(ports.hostConnections?.hostConnection(retryHost));
      if (reconnecting) {
        beginHistoryWait(wait);
        await reconnecting;
        if (state.displayLoad !== load || state.current !== id) return;
      }
      // 初回の React の読み込みより先に履歴を要求する。静かな読み直しでは今の履歴の続きだけを頼む。
      if (fresh) {
        const watched = await conversationWrites.watchEmpty(id);
        empty = watched.empty === true;
        draft = watched.draft;
        if (state.current !== id || state.displayLoad !== load) return;
        if (!empty && ports.freshSessionId === id) { ports.freshSessionId = null; ports.syncRunState(); }
      }
      // 止まっているクラウドの履歴は、起こさずには読めない（Plus の新しい口が来るまでは空。送れば起こして届く）
      if (stopped) empty = true;
      const history = empty ? { messages: [], presents: [], streamCursor: 0, draft } : loadHistory({ sessionId: id, live: true, watch: true, exact: true, tail: screenCount(log.clientHeight), ...(jump?.uuid ? { around: { uuid: jump.uuid, at: jump.at } } : {}) },
          !latest && quiet && state.messages.length ? { messages: state.messages, presents: state.presents, base: state.base, presentBase: state.presentBase } : null,
          { window: true, bulk: true, open: true, onRequest: key => { historyRequestId = key; }, current: () => state.displayLoad === load });
      if (!reconnecting) beginHistoryWait(wait);
      data = await history;
      if (quiet && keepUpTo === undefined && !latest && !jump && !empty) {
        data = await keepDepth(data,
          () => state.current === id && state.displayLoad === load && state.messages.length ? state.base : Infinity,
          (older) => sessionStore.loadOlderHistory(id, older));
      }
      if (jump?.offset != null && data.target >= 0) jump.uuid = data.messages[data.target - data.base]?.uuid;
      probe?.load(data);
    } catch (e) {
      probe?.cancel();
      clearWait();
      sessionLoads.cancel(load);
      if (state.current !== id || state.displayLoad !== load) return;
      // 読み直しが切れただけなら、今の表示を残す（つながり直せばもう一度読む）
      if (quiet) return;
      state.loadingSession = null;
      clearThread();
      // 欄は書けるように戻す（以前は無効のまま戻らなかった）。送信は読み込めるまで押せない。欄の上に理由と「もう一度読む」
      if (keepUpTo === undefined) composerWait.failed(() => select(id, { retry: true }), draftAtOpen?.editable === false);
      ports.syncRunState();
      renderSessions(); // 一覧の選択は描き終わりに切り替わる。描かずに終わるので、ここで切り替える
      if (e.state !== 'offline') return sys(html.t("chat.sys.historyFailed", { error: e.message }));
      const text = () => hostStatusText('offline', { host: ports.side.hostName(e.hostId), reason: ports.hostConnections?.offlineReasonOf?.(e.hostId) });
      const note = sys(escText(text()));
      const connection = ports.hostConnections?.hostConnection(e.hostId);
      if (connection?.reason) stopOfflineNote = connection.onState(next => {
        if (next === 'offline' && state.displayLoad === load) note.textContent = text();
      });
      return note;
    }
    try {
      if (state.displayLoad !== load || keepUpTo === undefined && state.current !== id) { probe?.cancel(); return; }
      // 静かな読み直しは、今の画面と同じ先頭の行を残して、変わった所から後ろだけ描く
      const plan = quiet && keepUpTo === undefined
        ? retainPlan({ messages: state.messages, presents: state.presents, compactions: state.compactions, base: state.base, presentBase: state.presentBase },
          { messages: data?.messages, presents: data?.presents, compactions: data?.compactions, base: data?.base, presentBase: data?.presentBase })
        : null;
      // Restoration now yields; the loading skeleton must never replace a partial replay.
      clearWait();
      await paintSession(id, data, { keepUpTo, load, quiet, fresh, empty, plan, draftAtOpen });
      if (state.current === id && state.displayLoad === load) {
        if (historyRequestId) console.info('[history-request]', historyRequestId, 'applied');
        probe?.shown();
      } else probe?.cancel();
    } catch (e) {
      probe?.cancel();
      // 描く途中（枝の読み込みなど）で落ちても、欄を待ちのまま残さない
      if (state.current === id && state.loadingSession === id && keepUpTo === undefined && !quiet) {
        state.loadingSession = null;
        composerWait.failed(() => select(id, { retry: true }), draftAtOpen?.editable === false);
        sys(html.t("chat.sys.historyFailed", { error: e.message }));
      } else throw e;
    } finally { clearWait(); sessionLoads.cancel(load); }
  }

  /**
   * 読んだ履歴を今の会話にする。keepUpTo を渡すと、その添字より前の発言（と剥がれていない印）は画面に残し、
   * 続きだけ描く。タイトル・一覧の選択・入力欄もここで一緒に切り替わる（= 描画の最終コマと同じタイミング）。
   * transition は選択前のノード座標。本文の高さを畳まず、ノードを横移動する。
   */
  async function paintSession(id, data, { keepUpTo, transition, load, quiet = false, fresh = false, empty = false, plan = null, draftAtOpen = null } = {}) {
    mainView.prepare({ keepUpTo, plan });
    const snapshots = ports.branchSnapshots();
    if (keepUpTo !== undefined) ports.saveDraft().catch(() => {});
    if (state.current !== id) { ports.taskChromeRows.clear(); ports.chromeWindowRows = []; }
    state.current = id;
    if (ports.bootHold?.id !== id) ports.bootHold = null;
    if (state.contextInfoId !== id) { state.contextInfo = null; state.contextInfoId = null; }   // 前の会話の記録を持ち越さない
    paintOutbox();
    if (!empty) refreshOutbox(id).catch(() => {});
    const paintedHost = hostOrOwnOrNull(ports.currentHostId?.());
    if (ports.channelsUi.tab !== 'channels') ports.noteNativeAddress({ sessionId: id, ...(paintedHost && !isOwnHost(paintedHost) ? { hostId: paintedHost } : {}) });
    state.awaitingSession = false;
    state.submitting = false;
    mainView.adopt(data);   // 発言・窓の先頭・提示・開いた直後の発言の id は本文の面の持ち物
    state.contextWindow = data?.contextWindow ?? null;
    state.compactionAt = data?.compactionAt ?? null;
    state.compactionPhase = null;
    state.compactions = data?.compactions ?? [];
    state.rebuildPhase = null;
    state.rebuilds = data?.rebuilds ?? [];
    state.handoff = data?.handoff ?? null;
    closedQuestions.replace(data?.closedQuestions);
    restoreSwitched(id, data?.messages);
    paintContextStrip();
    // 系譜（lineage）は待たずに本文を先に描き、分岐点の印は届いてから付ける（下の family）。
    // 系譜はサーバーが全エージェントの一覧から組むので、待つと開くたびに 1〜3 秒止まっていた。
    // 別の家族の会話へ移ったなら、前の家族で分岐点を描かないように先に忘れる
    if (!ports.branches.has(id)) ports.branches.reset();
    if (state.current !== id || load && state.displayLoad !== load) return;
    // 読み込み中の再生が終わるまで、送信や読み足しは始めない。

    if (ports.navSession !== id) { ports.navSession = id; nav.reset(); ports.toc.reset(); }
    // つなぎ直しで本文を再生しても、入力途中の単独カードは同じ要素を使う。
    const waitingRows = quiet ? [...thread.querySelectorAll(':scope > .mw[data-key^="perm:"]:not(.done)')] : [];
    const waitingEditors = new Map();
    if (quiet) for (const input of thread.querySelectorAll('.tc-appr [data-approval-input]')) {
      waitingEditors.set(input.closest('.tc-appr').dataset.permId, input);
    }
    // 読んだ履歴を筋に描き、取り置いた出来事を流し直す（本体は mainView.paint。入力欄の下書きを戻すのは主だけの仕事）
    const res = await mainView.paint(data, {
      id, load, keepUpTo, transition, quiet, plan,
      beforeFirstPaint: () => {
        if (quiet || draftAtOpen && ports.openingDraft !== draftAtOpen) return;
        // 履歴待ちの打鍵は読み直さず、元の発言に対する編集だけを再開する。
        const pendingEdit = draftAtOpen?.pendingEdit;
        if (pendingEdit) draftAtOpen.pendingEdit = null;
        if (empty && !data?.draft || fresh && draftAtOpen?.dirty || draftAtOpen && ports.draftRevision !== draftAtOpen.revision) {
          if (pendingEdit) ports.loadDraft({ editOnly: true });
          return;
        }
        const local = ports.drafts.get(id);
        // 下書きの欄が無い返事（止まったクラウドの読み取り）は「下書きは空」ではない。端末の写しのまま出す
        if (data?.draft !== undefined && !local?.dirty && (!draftAtOpen || !draftAtOpen.dirty && local === draftAtOpen.localDraft)) {
          const draft = data?.draft ?? { text: "", attached: [] };
          const attached = (draft.attached ?? []).map(a => ({ ...a, dataUri: local?.attached?.find(old => old.path === a.path)?.dataUri }));
          ports.drafts.replace(id, { ...draft, attached });
        }
        ports.loadDraft();
        if (draftAtOpen) draftAtOpen.revision = ports.draftRevision;
      },
    });
    if (!res || state.current !== id || load && state.displayLoad !== load) return;
    if (ports.openingDraft === draftAtOpen) ports.openingDraft = null;
    state.loadingSession = null;
    $("prompt").disabled = false;
    if (composerWait.mode === null) ports.syncRunState();
    else composerWait.idle();
    ports.syncTopbar();
    // 現在の待ちカードを本文の後に描く。
    for (const row of waitingRows) {
      if (!row.isConnected && state.waitingCards.has(row.dataset.key.slice(5))) mainView.place(row);
    }
    paintPendingPerms(id);
    for (const input of thread.querySelectorAll('.tc-appr [data-approval-input]')) {
      const previous = waitingEditors.get(input.closest('.tc-appr').dataset.permId);
      if (!previous || previous === input) continue;
      input.value = previous.value;
      input.closest('details').open = previous.closest('details').open;
      input.setSelectionRange(previous.selectionStart, previous.selectionEnd, previous.selectionDirection);
    }
    paintComputerWait();
    // 中断した会話は末尾に「■ 中断しました」（保存された状態から。読み直しても消えない）。loadSession の値が一覧より新しい
    const opened = ports.conversationRows.find(id) ?? { id };
    if (data && 'interrupted' in data) opened.interrupted = data.interrupted ?? null;
    paintInterruptLine(!ports.isRunningHere() && isInterrupted(opened) ? opened.interrupted : undefined);
    acknowledgeDisplayed(id, Math.max(data?.completedAt ?? 0, isInterrupted(opened) ? interruptReadPoint(opened) : 0) || data?.completedAt);
    noteShown(id, data?.shownAt);   // 描き終えた。次の閲覧状況の報告（1 秒ごとに見比べる）でホストへ届く
    const groups = ports.placeJunctions({ snapshots });
    const moving = transition ? groups.find(r => r.dataset.key === transition.key) : null;
    if (transition) {
      for (const node of res.added) void show(node);   // 切り替えの口: 薄いところから現れる（動きを減らす設定では 0）
    }
    if (ports.panels.isContextOpen()) ports.refreshContextInfo().catch(() => {});
    if (ports.rightPane.isOpen() || $('workDialog').open) ports.refreshTaskChromeWindows();
    void ports.loadTaskCards(id, { force: false });
    thread.classList.toggle("branched", ports.branches.has(id));   // 枝があるとき、筋は「今いる枝」として青く太い
    if (ports.isRunningHere()) activity.show(activity.text || ACTIVITY_LABEL.running);   // 走っている会話を開いたら末尾に弧
    else if (behindHere() || ports.backgroundCounts().live) activity.show(t("activity.waitingBackground"));     // ターンは終わったが裏の子が残っている会話は衛星（待てないものだけなら印なし）
    ports.relayoutBranches();     // 稼働表示が出た後の高さで、今いる枝の終端ノードを置き直す
    $("prompt").placeholder = branchIsFresh(id) ? t("chat.composer.firstMessage", { name: ports.branches.nameOf(id) }) : ports.promptPlaceholder();
    // 対応を終えたエージェントの会話は読むだけ。入力欄を閉じ、理由を末尾に出す（送信はサーバーも断る）
    const retired = data?.retired ?? null;
    if (retired) { sys(escText(retired)); $("prompt").disabled = true; $("prompt").placeholder = retired; }
    // 止まっているクラウドの本文が、理由つきで空だった。空の会話に見せず、末尾に理由を出す（読み直しで重ねない。入力欄は閉じない: 送れば起こす）
    mainView.setNote('note:body-unavailable', data?.bodyNotice ? sys(escText(data.bodyNotice), { mount: false }) : null);
    syncResume();
    mainView.finish(res, { keepUpTo, quiet });
    ports.restorePastSubagents(id);
    if (!runtime?.conversationOnly) ports.loadBranches(id).then(() => {
      if (state.current !== id || load && state.displayLoad !== load) return;
      if (state.busy) { ports.pendingBranchReload = true; return; }
      const stick = atBottom();
      thread.classList.toggle("branched", ports.branches.has(id));
      ports.placeJunctions();
      if (!retired) $("prompt").placeholder = branchIsFresh(id) ? t("chat.composer.firstMessage", { name: ports.branches.nameOf(id) }) : ports.promptPlaceholder();
      syncResume();
      if (stick) scrollToEnd();
    }).catch(() => {});
    if (moving) await moving.promote(transition.snapshot);
    if (load?.syncHistory && state.current === id && state.displayLoad === load) void syncHistory();

  }

  /**
   * ターンが終わった後、履歴を静かに読み直す。ライブで描いた発言（data-key が live:）に
   * 履歴の添字と uuid を付け（同じ id で「ここから分岐」が押せるように）、枝の筋の件数を合わせる。
   * 照合するのはライブで描いた節だけ。履歴から描いた古い発言は本文が同じでも触らない。
   * 1 つの添字は 1 つの節にしか付けない（分岐点や切り替えはこの対応を信じる）。
   */
  async function syncHistory() {
    if (state.busy) { ports.pendingHistorySync = true; return; }
    const id = state.current;
    if (!id) return;
    const update = await mainView.syncSavedHistory(loadHistory);
    if (state.current !== id) return;
    if (update.kind === 'busy') { ports.pendingHistorySync = true; return; }
    if (update.kind === 'reload') { await select(id, { reload: true }); return; }
    if (update.kind !== 'saved') return;
    ports.restorePastSubagents(id);
    ports.branches.update(id, state.messages, { base: state.base });
    if (!ports.branches.has(id)) await ports.loadBranches(id);
    if (state.current !== id) return;
    if (state.busy) { ports.pendingBranchReload = true; return; }
    ports.placeJunctions();
  }

  // ---------------------------------------------------------------- 分岐

  async function revealFork(source, child, cut, parent) {
    if (state.current !== source) return;
    ports.branches.recordFork(source, child, state.messages, { base: state.base, cut, parent });
    ports.refresh({ listedOnly: true }).catch(() => {});
    const row = ports.placeJunctions().find(group => group.dataset.key === `m:${cut}`);
    if (row) await row.grow(child);
    if (state.current === source) await changeBranch(child, row);
  }

  /**
   * Create the actual child first, then grow its edge, reveal its node, and promote it.
   * draft（［分岐して送る］）: 送る中身は押した時に決め、分岐を作るのと同じ 1 つの操作（fork の send）でサーバーが分岐先の送信待ちに受け付ける。
   * 分岐の先へ移った後に入力欄を読み直して送ることはしない。受け付けられなかったら、中身は分岐先の下書きに残す。
   * 返り値: 分岐を作れたら { sessionId, sent }、作れなかったら null
   */
  async function forkFrom(m, { draft, pending } = {}) {
    const uuid = m.dataset.uuid, mw = m.closest('.mw');
    if (!uuid || !state.current || state.busy) return null;
    const key = mw?.dataset.key ?? '';
    const found = state.messages.findIndex(x => x.uuid === uuid);
    const mi = draft ? draft.index - 1 : key.startsWith('m:') ? Number(key.slice(2)) : found < 0 ? -1 : state.base + found;
    const source = state.current;
    const clearPending = forkPending(pending ?? m.querySelector(':scope > .who .who-more'));
    const payload = draft ? resendPayload(draft.text, draft.attached, source) : null;
    const send = payload ? { messageId: randomId(), prompt: payload.prompt, ...(payload.attachments.length ? { attachments: payload.attachments } : {}) } : null;
    if (send && draft.attached.length) provisionalByMessage.set(send.messageId, draft.attached.map(provisionalPresent));
    let made = null, sendError = null;
    state.busy = true;
    log.classList.add('branch-transition');
    try {
      await settingsWrites.get(source);
      if (settingsFailures.has(source)) throw new Error(settingsFailures.get(source).error);
      await modeWrites.get(source);
      const boundary = draft ? { beforeMessageId: uuid } : { upToMessageId: uuid };
      const result = await transport.request('fork', { sessionId: source, ...boundary, ...(send ? { send } : {}) });
      if (!result?.sessionId) throw new Error(t('chat.fork.noId'));
      made = { sessionId: result.sessionId, sent: Boolean(send) && !result.sendError };
      if (send && result.sendError) {
        // 分岐はできたが受け付けられなかった。直した中身は分岐先の下書きに残す（移った先で、もう一度送れる）
        sendError = result.sendError;
        provisionalByMessage.delete(send.messageId);
        ports.persistDraft(result.sessionId, { text: draft.text, attached: draft.attached, editing: draft.editing, version: 2, revision: randomId(), dirty: true }).catch(() => {});
      }
      await revealFork(source, result.sessionId, mi, draft ? { beforeMessage: uuid } : { atMessage: uuid });
      if (made.sent) refreshOutbox(result.sessionId).catch(() => {});
      $('prompt').focus({ preventScroll: true });
    } catch (e) {
      if (send && !made) provisionalByMessage.delete(send.messageId);
      ports.placeJunctions();
      composerError(t("chat.fork.failed", { error: e.message }));
    } finally { clearPending(); ports.finishBranchChange(); }
    if (sendError) composerError(t('chat.send.failed', { error: sendError }));
    return made;
  }

  /** The session menu uses the same creation animation as the message action. */
  async function forkTail(id) {
    if (state.busy) return;
    const rowButton = document.querySelector(`[data-session="${CSS.escape(id)}"] .row-more`);
    const clearPending = rowButton ? forkPending(rowButton) : startForkPending();
    try {
    await select(id);
    if (state.current !== id || state.busy) return;
    const last = [...thread.querySelectorAll('.m[data-uuid]')].at(-1);
    if (last) return forkFrom(last);
    state.busy = true;
    log.classList.add('branch-transition');
    try {
      await settingsWrites.get(id);
      if (settingsFailures.has(id)) throw new Error(settingsFailures.get(id).error);
      await modeWrites.get(id);
      const { sessionId } = await transport.request('fork', { sessionId: id });
      await revealFork(id, sessionId, state.base + state.messages.length - 1);
    } catch (e) { composerError(t("chat.fork.failed", { error: e.message })); }
    finally { ports.finishBranchChange(); }
    } finally { clearPending(); }
  }

  async function changeBranch(id, row) {
    const source = state.current;
    // Resolve data before touching the visible selection or conversation.
    sessionLoads.cancel(state.displayLoad);
    const load = sessionLoads.begin(id);
    state.displayLoad = load;
    let painted = false;
    try {
      const data = await loadHistory({ sessionId: id, live: true, watch: true, exact: true, tail: screenCount(log.clientHeight) }, null, { window: true, bulk: true, open: true });
      const target = data?.messages ?? [];
      // 窓のときは通し番号がずれるので、共通の行を残さず描き直す
      let keep = state.base || data.base ? 0 : commonPrefix(state.messages, target);
      const cut = ports.branches.boundary(source, id);
      if (cut != null) keep = Math.min(keep, cut + 1);
      const anchor = keep ? ports.branchAnchor(keep - 1) : null;
      const retainedIndex = anchor?.dataset.key?.startsWith('m:') ? Number(anchor.dataset.key.slice(2)) : -1;
      keep = Math.min(keep, retainedIndex + 1);
      const transition = row ? { key: row.dataset.key, snapshot: row.snapshot() } : null;
      if (state.current !== source) return;
      // 枝の切り替えは select を通らない。以後の配信を新しい枝で受け取る。
      ports.setCurrentHost?.(hostOrOwn(ports.currentHostId?.()), id);
      await paintSession(id, data, { keepUpTo: keep, transition, load });
      painted = true;
    } finally {
      sessionLoads.cancel(load);
      // 読んだ時点でサーバーは移り先を開いたものとして流れを絞っている。移れなかったなら元の会話に戻す
      if (!painted && state.current === source) transport.request('watchSession', { sessionId: source }).catch(() => {});
    }
  }
  async function switchTo(id, row) {
    if (state.busy || id === state.current) return;
    state.busy = true; row?.lock();
    log.classList.add('branch-transition');
    try { await changeBranch(id, row); }
    catch (e) { row?.unlock(); composerError(t("chat.fork.switchFailed", { error: e.message })); }
    finally { ports.finishBranchChange(); }
  }

  return {
    startNew, openCreated, draftReview, select, canEditDraft, openFromSearch,
    openGate, openConversation, beginHistoryWait, mostRecentSession, syncHistory,
    forkFrom, forkTail, switchTo,
  };
}

/** 更新の前にサーバーへの保存を待つ長さ。越えた分は端末に残したまま更新を進め、再起動の後に送り直す */
export const UPDATE_FLUSH_LIMIT_MS = 2500;

function createConversationUpdateFlush({
  waitCreating, saveCurrentDraft = () => {}, pendingWrites, flushDrafts, keepDrafts, limit = UPDATE_FLUSH_LIMIT_MS,
  translate = t,
}) {
  // 文言は呼び出し側から渡される translate（既定は t）で引くので、翻訳の検査は t('…') として数えられない。使うキーを印で示す
  // i18n-dynamic: app.update.draftNotKept
  return async function flushBeforeUpdate() {
    // 下書きは端末が正。サーバーへの保存は短く試すだけで、間に合わない・失敗した分は端末に dirty のまま残り、再起動の後に送り直す。
    // 断るのは、端末に書けたことを確かめられないときだけ
    // 画面の下書きは先に端末へ書く。会話の作成中は、作り終わるのを（上の長さまで）待ってから、作った会話の分を送る。読み込み中は止める理由が無い
    const current = Promise.resolve().then(saveCurrentDraft).catch(() => {});
    const attempt = (async () => {
      await Promise.resolve(waitCreating()).catch(() => {});
      await current;
      await flushDrafts();
    })();
    let timer;
    await Promise.race([attempt, new Promise(resolve => { timer = setTimeout(resolve, limit); })]);
    clearTimeout(timer);
    // 設定・モードの保存は上限を付けず、走っている分が終わるまで待つ。送られないまま再起動すると、選んだ設定は端末にも残らず消える。
    // 失敗した書き込みは別の所で知らせ済みなので、ここでは止めない（デスクトップ版では応答がないと更新を中止する）
    await Promise.all(Array.from(pendingWrites(), write => write.catch(() => {})));
    if (!keepDrafts()) throw new Error(translate('app.update.draftNotKept'));
  };
}

export function createMainUpdateFlush(ports) {
  const { settingsWrites, modeWrites, drafts, saveDraft, translate, limit } = ports;
  return createConversationUpdateFlush({
    waitCreating: () => ports.creatingSession,
    saveCurrentDraft: saveDraft,
    pendingWrites: function* () { yield* settingsWrites.values(); yield* modeWrites.values(); },
    flushDrafts: drafts.flush,
    keepDrafts: drafts.keep,
    translate, limit,
  });
}

export function mountUpdateDraftFlush(ports) {
  const flushUpdateDrafts = createMainUpdateFlush(ports);
  // 設定画面・会話・コマンドラインからの操作を同じ保存処理に通す。
  // 保存した後に入力される下書きも失わないよう、停止または取り消しまで入力を止める。
  let updateDraftLock = null;
  desktopBridge(window)?.onUpdateDrafts?.(async id => {
    updateDraftLock = id;
    document.body.inert = true;
    await flushUpdateDrafts();
  }, id => {
    if (updateDraftLock !== id) return;
    document.body.inert = false;
    updateDraftLock = null;
  });
}
