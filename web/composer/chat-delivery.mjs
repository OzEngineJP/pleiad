import { remoteBridge } from '../shell-bridge.mjs';
import { fixable, sendFailureRecovery } from '../send-fail.mjs';
import { el, randomId } from '../dom.mjs';
import { t, lang as uiLang } from '../i18n.mjs';
import { createSender, UNKNOWN_WORKSPACE } from './sender.mjs';
import { attachmentLine } from '../timeline.mjs';
import { commentMessage } from '../comment-text.mjs';
import { annotatePictures, attachmentPlans, keepUnattachedInk } from '../chat-annotations.mjs';
import { inkEntries, sentInks } from '../preview-ink.mjs';
import { sendAttachment } from '../attach-upload.mjs';
import { hostStatusText, keepsSourceSession } from '../workspace-hosts.mjs';
import { hostOrOwn, hostOrOwnOrNull, isOwnHost, noHost, ownHostIdOrNull } from '../host-ref.mjs';
import { currentWorkspaceId, currentWorkspaceReady, workspaceClaim } from '../current-workspace.mjs';
import { isOwnPersonal, PERSONAL, recordWorkspace } from '../workspace-key.mjs';
import { settleForSend } from '../host-router.mjs';
import { failureOf, HOST_STATES } from '../host-connection.mjs';

export function createChatDelivery(ports) {
  let delivery, outboxes, receipts, saveReceipts, refreshOutbox, settleReceipt, cancelReceipt, receiptFor, sendingIds, unsentLocal, conversationWrites, chatSender;

  const sendFailures = new Map();
  function sendFailureText(e) {
    if (!HOST_STATES.includes(e.state) || (e.message !== e.state && e.message !== e.code)) return e.message;
    const host = ports.hostNameOf?.(e.hostId) || (e.state === 'cloud-stopped' ? t('composer.place.cloud') : '');
    const reason = hostStatusText(e.state, { reason: ports.hostConnections?.hostReasonIfOpen?.(e.hostId) });
    return host ? t('composer.place.pending.failed', { host, reason }) : reason;
  }

  function receiptDestination(id) {
    const status = ports.plusHost?.status;
    const tenant = status?.tenant;
    if (ports.plusHost && !tenant?.id) return null;
    const workspaceId = tenant?.id ?? (currentWorkspaceReady() ? recordWorkspace({ workspaceId: currentWorkspaceId() }) : UNKNOWN_WORKSPACE);
    const hostId = id ? ports.sessionHost?.(id) ?? ports.mainHostId?.() : ports.mainHostId?.();
    const row = id && ports.conversationRows.find(id);
    return { workspaceId, hostId: status?.freshCloud && hostId === status.host?.id ? null : hostOrOwnOrNull(hostId),
      creationRequestId: row?.unsent ? row.creationRequestId : undefined,
      personal: tenant ? isOwnPersonal(tenant) : workspaceId === PERSONAL };
  }
  // 送りかけの発言（messageId）ごとに、送る直前に写したプレビューのコメントと書き込み。送信が成功した後に、送った分だけ消す
  const sentPreviews = new Map();

  function paintFixableFailure(status, item) {
    const sid = ports.current;
    const bid = item.args?.backend ?? ports.conversationRows.find(sid)?.backend ?? ports.backendId;
    const backend = ports.backends.find(x => x.id === bid);
    if (!backend || remoteBridge(window) || !fixable(ports.usableNow().levels.get(bid))) return false;
    const paint = () => {
      const recovery = sendFailureRecovery({
        agent: ports.rowAgent(backend), st: ports.auth.get(bid), kit: ports.agentRows, level: ports.usableNow().levels.get(bid),
      });
      status.classList.add('outbox-fix');
      paintFailure(status, sid, item, recovery);
    };
    sendFailures.set(status, paint);
    paint();
    return true;
  }

  function paintFailure(status, sessionId, item, recovery) {
    ports.mainView.historyBodies.deliveryFailure(status, item.id, {
      error: item.error, recovery,
      act: (operation) => ports.conversationRequests.messageAction(sessionId, item.id, operation),
      onError: ports.composerError,
    });
  }

  function repaintSendFailures() {
    for (const [status, paint] of sendFailures) {
      if (!status.isConnected || !status.classList.contains('outbox-fix') || status.dataset.connectors) sendFailures.delete(status);
      else paint();
    }
  }

  // 送れなかった時点で画面の状態が古く「使える」のままだったとき: 状態を読み直して、原因が分かれば行に出す（発言ごとに 1 回）
  const failureChecked = new Set();

  function recheckFailure(status, item) {
    if (failureChecked.has(item.id)) return;
    failureChecked.add(item.id);
    ports.refreshAuth().then(() => { if (status.isConnected && status.classList.contains('outbox-status-failed')) paintFixableFailure(status, item); }).catch(() => {});
  }

  function markFailedMessage(row, item) {
    const status = row.querySelector('.outbox-status');
    // コネクターで止まった発言。描いた行は送信待ちの読み直しのたびに描き直さない（ログインを待っている間の姿を保つ）
    if (item.connectorsError) {
      if (status.dataset.connectors === item.id && status.isConnected) return;
      sendFailures.delete(status);
      ports.mainView.historyBodies.clearDeliveryStatus(status);
      ports.mainView.clearDeliveryTimer(row);
      delete row.dataset.deliveryPending;
      delete row.dataset.deliverySending;
      status.classList.remove('outbox-status-mark');
      status.classList.add('outbox-status-failed');
      status.dataset.connectors = item.id;
      ports.connectorsFailure(status, { sessionId: ports.current, messageId: item.id, ce: item.connectorsError, layout: 'outbox' });
      return;
    }
    if (status.dataset.connectors) {
      delete status.dataset.connectors;
      status.classList.remove('outbox-fix', 'conn-fail');
    }
    ports.mainView.clearDeliveryTimer(row);
    delete row.dataset.deliveryPending;
    delete row.dataset.deliverySending;
    status.classList.remove('outbox-status-mark');
    status.classList.add('outbox-status-failed');
    if (!ports.mainView.historyBodies.hasDeliveryFailure(status)) {
      ports.mainView.historyBodies.clearDeliveryStatus(status);
      status.replaceChildren();
    }
    if (paintFixableFailure(status, item)) return;
    if (sendFailures.has(status)) {
      // The latest auth refresh can mark an existing recovery row usable.
      sendFailures.get(status)();
      return;
    }
    paintFailure(status, ports.current, item);
    recheckFailure(status, item);
  }

  function hasFailedOutbox() {
    return (outboxes.get(ports.current) ?? []).some(m => m.status === 'failed');
  }

  function syncOutboxRows(messages) { ports.mainView.syncOutboxRows(messages); }

  function receiveOutbox(ev) {
    delivery.receiveOutbox(ev.sessionId, ev.messages);
    if (ports.current === ev.sessionId) ports.noAgent?.sync();
    if (ports.workComposer?.childId === ev.sessionId) ports.workComposer.paintOutbox();
  }

  function clearSentDraft(id, text, attachments, revision) {
    const key = id ?? '';   // 新しい会話の欄（id が null）の下書きのキーは ''
    const draft = ports.current === id ? { text: ports.$('prompt').value, attached: ports.attached } : ports.drafts.get(key);
    if (revision !== undefined) {
      if (ports.current === id) {
        if (ports.draftRevision !== revision) return;
        const saved = ports.drafts.get(key);
        if (saved && (saved.text !== draft.text || JSON.stringify(saved.attached) !== JSON.stringify(draft.attached))) return;
      } else if (draft?.revision !== revision) return;
    } else {
      const paths = (list) => JSON.stringify(list.map(a => a.path).sort());
      if (draft?.text !== text || paths(draft.attached ?? []) !== paths(attachments)) return;
    }
    const cleared = randomId();
    const sent = ports.noteSent(id, draft?.text ?? text);
    if (ports.current === id) {
      ports.$('prompt').value = ''; ports.attached = []; ports.renderAttached(); ports.$('slashHint').textContent = ''; ports.slashSkills.close(); ports.fitPrompt();
      ports.draftRevision = cleared;
      ports.chatRecall.sent(sent);
    }
    ports.dropSuggestion(id);
    ports.persistDraft(key, { text: '', attached: [], revision: cleared, dirty: true }).catch(() => {});
  }

  function acceptChatMessage(request, options) {
    return conversationWrites.accept(request, options);
  }

  async function acceptMainMessage(request, options) {
    // メインの履歴を読み直している間も、子の入力欄は子の表示状態に従う。
    if (request.sessionId === ports.freshSessionId) await ports.creatingSession;
    if (request.sessionId === ports.loadingSession) throw new Error(t('chat.composer.historyNotLoaded'));
    await ports.settleChildHosts?.(request.sessionId);
    return acceptChatMessage(request, options);
  }

  function captureSendSettings({ session, draft, backend, account, endpoint, hostId = '', remote = false } = ports.composerSelection()) {
    // 一覧より先に開いた会話と、ほかのホストの会話（入力欄に出すためにそのホストから読んだ行）は、ホストに保存済みの設定で送る。
    if (ports.current && (!session || remote)) return undefined;
    // ほかのホストに作る会話は、そのホストの既定（prefs）・モデルの一覧・フォルダーで決める（main-controls の composerSelection が選んだホスト）
    const hostPrefs = hostId ? ports.hostAgents?.prefsOn(hostId) ?? {} : ports.prefs;
    const prefs = (hostPrefs.backends ? hostPrefs.backends[backend] : hostPrefs) ?? {};
    const vocab = ports.peekVocab(backend, endpoint ? '' : account, ports.vocabCwd(session, draft), hostId);
    const mode = draft?.mode ?? (draft?.reset ? undefined : session?.nextSettings?.mode)
      ?? (session?.backend === backend ? session.mode : prefs.mode);
    return {
      backend,
      account: account ?? '',
      endpoint: endpoint ?? '',
      cwd: (draft?.cwd ?? session?.nextSettings?.cwd ?? session?.cwd ?? (hostId ? ports.vocabCwd(null, draft) : ports.cwd)).trim(),
      model: draft?.model ?? (draft?.reset ? '' : session?.nextSettings?.model ?? session?.model ?? (session ? '' : ports.model ?? prefs.model ?? '')),
      effort: draft?.effort ?? (draft?.reset ? '' : session?.nextSettings?.effort ?? session?.effort ?? (session ? '' : ports.effort ?? prefs.effort ?? '')),
      mode: mode ?? (vocab ? ports.selectedMode(session, backend, vocab.modes, draft) : ''),
      worktreePending: Boolean(session?.worktreePending),
    };
  }

  async function refreshSendSettings(request, read, { retry, cold, waited, createdSession, firstChat }) {
    const { sessionId, settings } = request;
    // ほかのホストの会話: 押した時の設定がそのホストで使えるか、毎回そのホストの一覧で確かめる（手元の一覧で選んだものを送らない）
    const host = ports.hostOfSession?.(sessionId) ?? ownHostIdOrNull();
    const remote = ports.hostAgents?.isRemote(host);
    if (remote || firstChat) {
      const usable = remote && settings?.backend ? remoteSendSettings(settings, await read('backends', {}), host) : settings;
      if (!firstChat || usable?.backend) return usable;
      // 初回接続までエージェントが不明、または送信先に無い場合も、表示した承認モードは守る。
      const row = createdSession ?? ports.conversationRows.find(sessionId);
      if (!row?.backend) throw new Error(t('app.noReply'));
      return { ...captureSendSettings({ session: row, backend: row.backend, account: row.claudeAccount, endpoint: row.compatEndpoint }), mode: settings.mode };
    }
    if (!retry && !cold && !waited && (!settings || settings.backend)) return settings;
    const backends = await read('backends', {});
    const available = (id) => Boolean(id && backends.some(backend => backend.id === id));
    const listedSession = ports.conversationRows.find(sessionId);
    if (listedSession && ports.current === sessionId) {
      const current = captureSendSettings();
      if (available(current?.backend)) return current;
    }
    const row = listedSession ?? createdSession;
    const next = row?.nextSettings;
    const backend = next?.backend ?? row?.backend;
    if (row && available(backend)) {
      return captureSendSettings({ session: row, backend,
        account: next?.account ?? row.claudeAccount, endpoint: next?.endpoint ?? row.compatEndpoint });
    }
    // 画面に宛先の会話の設定がなければ、ホストに保存された設定で送る。
    return undefined;
  }

  /**
   * ほかのホストの会話へ送る設定。エージェントがそのホストに無い（使えない）なら設定を添えず、そのホストに保存された設定で送る。
   * モデルの一覧を読んであれば、そのホストに無いモデルは外してエージェントの既定で送る
   */
  function remoteSendSettings(settings, backends, hostId) {
    if (!settings?.backend || !Array.isArray(backends)) return settings;
    if (!backends.some(backend => backend.id === settings.backend)) return undefined;
    const vocab = settings.model ? ports.peekVocab(settings.backend, settings.endpoint ? '' : settings.account, settings.cwd, hostId) : null;
    const models = vocab?.models;
    return models && Object.keys(models).length && !(settings.model in models) && !settings.endpoint ? { ...settings, model: '', effort: '' } : settings;
  }

  /**
   * コメントや書き込みが付いた絵（パスの無い画像・Mermaid の図と、書き込み・札のあるパスのあるファイル）を PNG にして
   * 普段の画像の添付と同じ経路で送る（1 つの絵・ファイルに 1 枚）。作れない・送れない絵は付けず、文だけを送る。
   * attached はコメントの id と書き込みのファイル（'file:<鍵>'）→ 添付の画像の番号（発言の画像の添付の中での 1 からの番号）
   * pictures は送れた絵のファイルの鍵（送った後に、その絵の書き込みを消すため。web/ui/preview/ink.ts の inkClearSent）
   */
  async function pictureAttachments({ target, notes, ordered, ink, inkMeta, agentLang }) {
    const annotate = ports.annotatePictures ?? annotatePictures;
    const pictures = await annotate({ scope: target, notes, ink, inkMeta, locale: agentLang, capture: ports.previewComments?.capture });
    if (!pictures?.length) return { ordered, attached: null, pictures: [] };
    const operations = ports.conversationRequests?.attachments;
    if (!operations) return { ordered, attached: null, pictures: [] };
    const extra = [];
    const attached = new Map();
    const sent = [];
    let images = ordered.filter(a => a.kind === 'image').length;
    for (const pic of pictures) {
      try {
        const file = typeof File === 'function'
          ? new File([pic.blob], pic.name, { type: 'image/png' })
          : { name: pic.name, type: 'image/png', size: pic.blob.size, slice: (a, b) => pic.blob.slice(a, b) };
        // 宛先は普段の添付（web/composer/attachments.mjs の hostOf）と同じ。会話があるので hostId は付けず、
        // sessionId だけで送る（ホストは host-router が会話のホストで決める。別のホストの会話も同じ）。
        // 新しい会話の下書き（target が null）はここを通らない（普段の添付は draftHost を hostId に付ける）
        const r = await sendAttachment({ operations, file, sessionId: target, hostId: null });
        if (!r?.path) continue;
        extra.push({ name: pic.name, path: r.path, kind: r.kind ?? 'image', mime: 'image/png', from: 'device', size: file.size, width: pic.width, height: pic.height });
        sent.push(pic.id);
        images += 1;
        for (const id of pic.commentIds ?? []) attached.set(id, images);
        // 書き込みの行も同じ番号を指せるように（comment-text.mjs の attachOf が 'file:<鍵>' を見る）
        attached.set('file:' + pic.id, images);
      } catch {
        // 送れなかった絵は付けずに文だけを送る
      }
    }
    return { ordered: extra.length ? [...ordered, ...extra] : ordered, attached: attached.size ? attached : null, pictures: sent };
  }

  /**
   * 入力欄から送る。押した瞬間に入力欄を空にし、会話の中に吹き出し（下に「送信中」）を出す。渡れば行になり、
   * 応答が無い・送れなかったときは、同じ吹き出しの下に［再送する］［取り消す］が残る（retry: 吹き出しの［再送する］）
   */
  async function submit({ at = ports.schedules.armed(ports.current), retry = false } = {}) {
    if (!retry) {
      if (ports.chatEdit.active) return ports.chatEdit.send();
      if (ports.shellComposer.active) return ports.runShellFromComposer();
      if (ports.shellComposer.blocked) return ports.shellComposer.flash();
      if (ports.composerWait.held) { ports.composerWait.point(); return; }
      // 組織につないだホストが無い・この会話の PC がつないでいない: 送らず、入力欄の上の案内へ焦点を移す
      if (ports.placeHold?.()) return;
      const upBlock = ports.uploadBlockReason();
      if (upBlock) { ports.notify(upBlock); ports.flashAttachEntry(); return; }
    }
    const target = ports.current;
    if (ports.submittingMessages.has(target) || ports.busy ||
        (ports.loadingSession && ports.loadingSession !== ports.freshSessionId) || (!retry && (ports.composerWait.blocksSend() || ports.retiredHere()))) return;
    const found = receiptFor(target);
    const pending = found?.sessionId || found?.workspaceId ? found : null;
    if (target && pending && ports.submittingMessages.has(null) && !receipts.has(target)) return;
    const text = retry ? '' : ports.$('prompt').value;
    const ordered = retry ? [] : ports.orderedAttachments();
    // プレビューで付けたコメントと書き込み（web/ui/preview/CommentTray.tsx の束）。送る文の末尾に [コメント N 件] として足す。コメント・書き込みだけでも送れる
    const notes = retry || !target ? [] : ports.previewComments?.get(target) ?? [];
    const inkNow = retry || !target ? [] : ports.previewComments?.inkEntries?.(target) ?? [];
    const inksNow = sentInks(notes, inkNow);
    if (!pending && !text.trim() && !ordered.length && !notes.length && !inksNow.length) return;
    if (retry && !pending) return;
    if (!retry) ports.saveDraft().catch(() => {});
    // 送りかけの発言（応答が無かった・送れなかった）が残っている間は、次の発言を送らない。その吹き出しの［再送する］か［取り消す］で片付ける
    if (!retry && pending) {
      if (text.trim() || ordered.length || notes.length || inksNow.length) { ports.paintOutbox(); ports.notify(t('chat.send.unknownPrevious')); }
      return;
    }
    ports.completionNotifications.requestPermission();
    ports.slashSkills.close();
    const revision = ports.draftRevision;
    const choice = pending ? null : ports.composerSelection();
    const firstChat = !target && (pending ? !pending.creationRequest?.sourceSessionId && Boolean(pending.settings) : choice?.newChat);
    const settings = pending ? pending.settings : captureSendSettings(choice);
    if (firstChat && settings) {
      // 作成前に失敗した再送では、選び直したときだけ受け取りの値を替える。
      settings.mode = pending ? ports.draftView(ports.draft?.changes ?? []).mode ?? settings.mode : choice.mode;
    }
    const destination = !target && (pending?.creationRequest?.hostId ?? ports.mainHostId?.());
    const status = ports.plusHost?.status;
    const fresh = status?.freshCloud && destination === status.host?.id;
    const creationHost = !target && ports.hostConnections?.hostConnection(fresh ? destination : hostOrOwn(destination));
    const cold = creationHost?.cloud && creationHost.state !== 'ready';
    const agentLang = ports.conversationRows.find(target)?.agentLocale ?? uiLang;
    const compact = !pending && text.trim() === '/compact' && !ordered.length && !notes.length;
    if (compact && !ports.canCompactHere()) {
      ports.sys(t('compaction.agentManaged', { agent: ports.labelOf(ports.selectedBackend()) }));
      return;
    }
    // 送る前の下書きを写しておく。送信が成功した後で、写した分だけを消す（送れなかったとき・送っている間に足した分は残す）
    const sentPreview = compact ? null
      : retry ? sentPreviews.get(pending?.messageId)
      : target && ports.previewComments?.snapshot ? { scope: target, sent: ports.previewComments.snapshot(target) } : null;
    // 送る文に並べる書き込み（束・一覧と同じ並び。番号は 1 から）
    const sentInk = target ? inkEntries(target, sentPreview?.sent?.ink ?? null, sentPreview?.sent?.inkMeta ?? null) : [];
    const inksForMessage = sentInks(notes, sentInk);
    // 絵（パスの無い画像・Mermaid の図と、書き込み・札のあるパスのあるファイル）にコメントや書き込みが付いていれば、
    // 印を描き込んだ PNG を作って添付に足す。対象が無いとき（ほとんどの送信）は同期の判定だけで、await を挟まず今までどおり送る。
    // 作れない・送れない絵は付けず、文だけを送る（送ることは止めない）
    let sendOrdered = ordered;
    let attachedImages = null;
    const plans = !pending && !retry && !compact && target && sentPreview
      ? attachmentPlans(sentPreview, notes, sentInk, ports.previewComments?.capture) : [];
    if (plans.length) {
      // PNG を作って送る間は、送信中と同じ見せ方にする（送るボタンは押せなくなる。欄は書けるまま）。
      // 待つ間に打った字は draftRevision が変わるので、clearSentDraft が入力欄を空にしない（残す）
      ports.submittingMessages.add(target);
      ports.syncRunState();
      try {
        const prepared = await pictureAttachments({ target, notes, ordered, ink: sentPreview.sent?.ink ?? null,
          inkMeta: sentPreview.sent?.inkMeta ?? null, agentLang });
        sendOrdered = prepared.ordered;
        attachedImages = prepared.attached;
        // 送れた絵の書き込みだけを送信後に消す（送っていないファイルの書き込みは下書きのまま残す）
        if (prepared.pictures?.length) sentPreview.sent.pictures = new Set(prepared.pictures);
      } catch {
        // PNG にできなくても今の文だけで送る
      }
      if (keepUnattachedInk(sentPreview, plans)) ports.notify(t('chat.send.inkNotAttached'));
    }
    const input = pending ? null : { text: commentMessage(text, notes, agentLang, attachedImages, inksForMessage), ordered: sendOrdered, at, agentLang,
      inDoc: ports.composerEditor.attachmentKeys(), attachedKey: ports.attachedKey, attachmentLine, cwd: settings?.cwd, mode: settings?.mode, settings, revision };
    if (!target && !receiptDestination()) { ports.notify(t('chat.send.destinationChanged')); return; }
    const claim = workspaceClaim(ports.plusHost);
    const submittedDraft = ports.draft;
    const captured = pending ?? (!at && !compact ? chatSender.capture({ ...input, sessionId: target }) : null);
    if (captured && !pending && !target && ports.creatingSession && ports.draft.creationRequest
        && hostOrOwn(ports.draft.creationRequest.hostId) === hostOrOwn(ports.mainHostId?.())) {
      captured.creationRequest = ports.draft.creationRequest;
    }
    if (captured && !pending && sendOrdered.length) ports.provisionalByMessage.set(captured.messageId, sendOrdered.map(ports.provisionalPresent));
    if (captured && !pending && sentPreview) sentPreviews.set(captured.messageId, sentPreview);
    // 押した瞬間に入力欄を空にする。送れなかった発言は入力欄へ戻さず、会話の中の吹き出しに残る（［再送する］は同じ発言を送り直す）
    if (captured && !retry) clearSentDraft(target, undefined, [], revision);
    const acceptStart = performance.now();
    let sessionId = target;
    let createdSession;
    const createSession = async () => {
      // 初回は起動すると初めて実 ID が届く。仮の宛先で会話や再送用の要求を作らない。
      if (fresh && creationHost) {
        await settleForSend(creationHost, { cause: 'first-send' });
        if (creationHost.state !== 'ready') throw failureOf(creationHost.hostId, creationHost.state);
        const current = ports.plusHost.status;
        if (current.tenant?.id !== status.tenant?.id || current.accountId !== status.accountId ||
            !isOwnHost(current.host?.id) || !isOwnHost(ports.mainHostId?.())) throw noHost('first cloud');
      }
      let id;
      if (pending?.creationRequest && !ports.creatingSession) {
        const creationHost = hostOrOwn(pending.hostId ?? pending.creationRequest.hostId);
        const result = await conversationWrites.create({ ...pending.creationRequest, ...claim, hostId: creationHost,
          ...(firstChat && settings.mode ? { mode: settings.mode } : {}) });
        id = result.sessionId;
        createdSession = result.session;
        ports.noteSessionHost?.(id, creationHost);
        const inherited = keepsSourceSession(pending.creationRequest.sourceSessionId, creationHost, ports);
        const chosen = Array.isArray(submittedDraft?.childHosts) ? submittedDraft.childHosts : null;
        if (chosen !== null || !inherited) await Promise.resolve(ports.applyNewChildHosts?.(id, chosen ?? [], { hostId: creationHost })).catch(() => {});
        if (result.session && !isOwnHost(creationHost)) ports.openRemote?.adopt?.(result.session, creationHost);
        if (result.session && isOwnHost(creationHost) && ports.applySessionListDelta({ rows: [result.session], insertOnly: true })) ports.renderSessions();
        const blank = ports.drafts.get('');
        if (ports.current === null && ports.draft === submittedDraft && workspaceClaim(ports.plusHost).workspaceId === claim.workspaceId) {
          await ports.openCreated(result, creationHost);
        } else if (blank?.creationRequest?.requestId === pending.creationRequest.requestId) {
          const { creationRequest: _, ...value } = blank;
          if (value.text || value.attached?.length) ports.persistDraft(id, value).catch(() => {});
          ports.dropBlankDraft();
        }
      } else {
        id = await (ports.creatingSession ?? ports.startNew({ status: ports.draft.status, firstSend: captured, claim, onCreated: session => { createdSession = session; } }));
      }
      if (captured?.settings) {
        // 作成中に画面に出ていなかったリポジトリの初期設定だけを補う。
        const row = createdSession ?? ports.conversationRows.find(id);
        // モデル未指定なら作成したホストの決定を使う。起動を待っても画面の選択は取り直さない。
        if (firstChat && choice?.unknownModel && row?.backend === captured.settings.backend) {
          captured.settings.model = row.model ?? '';
          captured.settings.effort ||= row.effort ?? '';
        }
        captured.settings.worktreePending = Boolean(row?.worktreePending && row.cwd === captured.settings.cwd);
      }
      // 会話を作ると画面が開き直る（吹き出しが消える）。受け取りが会話の id を持った後に、吹き出しを置き直す
      setTimeout(ports.paintOutbox, 0);
      return id;
    };
    const waitInfo = { phase: 'send', hasNewSession: !target, hadWorktree: Boolean(settings?.worktreePending) };
    const resolveSession = () => createSession().finally(() => {
      waitInfo.newSessionMs = Math.round(performance.now() - acceptStart);
    });
    ports.submittingMessages.add(target);
    if (captured) unsentLocal.delete(captured.messageId);
    ports.syncRunState();
    let outcome = 'error';
    let errorCode;
    try {
      if (captured) {
        const key = captured.workspaceId ? delivery.firstKey(captured) : target;
        // 受け取りは同期で置かれる。応答を待たずに、会話の中へ「送信中」の吹き出しを出す
        const sending = conversationWrites.send(captured.messageId, captured, () => chatSender.sendCaptured(key, captured, resolveSession,
          (request, read, waited) => refreshSendSettings(request, read, { retry, cold, waited, createdSession, firstChat }), target));
        ports.paintOutbox();
        if (cold && ports.plusHost) ports.renderSessions();
        const receipt = await sending;
        sessionId = receipt.sessionId;
        // 送れた。送る前に写したコメントとえんぴつの書き込みだけを消す（送れなかったときは残し、［再送する］で送れたら消す）
        if (sentPreview && ports.previewComments) {
          ports.previewComments.clearSent(sentPreview.scope, sentPreview.sent);
          sentPreviews.delete(captured.messageId);
        }
        // 新しい会話の最初の発言も、↑ の並びと入力欄の呼び出しに足す（会話があるときは押した瞬間に足した）
        if (!target && !retry && text.trim()) {
          const sent = ports.noteSent(sessionId, text);
          if (ports.current === sessionId) ports.chatRecall.sent(sent);
        }
      } else {
        sessionId ??= await resolveSession();
        if (!sessionId) return;
        if (compact) {
          await ports.historyActions.compact(sessionId);
          clearSentDraft(sessionId, text, [], revision);
        } else {
          await chatSender.send({ ...input, sessionId });
          if (sentPreview && ports.previewComments) ports.previewComments.clearSent(sentPreview.scope, sentPreview.sent);
        }
      }
      if (ports.current === sessionId) ports.$('settingsError').textContent = '';
      outcome = 'sent';
    } catch (e) {
      if (waitInfo.hasNewSession) {
        errorCode = e.code || (e.noReply ? 'noReply' : e.disconnected ? 'disconnected'
          : HOST_STATES.includes(e.state) ? e.state : 'error');
      }
      const here = ports.current === target || sessionId && ports.current === sessionId;
      if (captured) {
        // 受け取りが残っているなら、吹き出しの下に出す（応答が無かった・線が切れた = 結果不明、それ以外 = 送れなかった）。
        // 受け取りがもう無いのは、サーバーの送信待ちが引き取った（応答だけ失われた）とき。以後の姿はサーバーが決める
        if ([...receipts.values()].some((r) => r.messageId === captured.messageId)) {
          const error = sendFailureText(e);
          unsentLocal.set(captured.messageId, { kind: e.noReply || e.disconnected ? 'unknown' : 'failed', error });
          if (!here) ports.notify(`${t('chat.delivery.failed')} · ${error}`);
        }
      } else {
        const message = at ? t('schedule.scheduleFailed', { error: e.message }) : t('chat.send.failed', { error: e.message });
        if (here) ports.$('settingsError').textContent = message;
        else ports.notify(message);
      }
    } finally {
      waitInfo.sendMs = Math.round(performance.now() - acceptStart) - (waitInfo.newSessionMs ?? 0);
      ports.slowClient.recordSubmitWait({ sessionId: sessionId ?? undefined, ms: performance.now() - acceptStart, outcome, errorCode, wait: waitInfo });
      ports.submittingMessages.delete(target);
      if (cold && ports.plusHost) ports.renderSessions();
      ports.paintOutbox();
      ports.syncRunState();
    }
  }

  function initDelivery() {
    const writesTransport = ports.hostTransport ?? ports.transport;
    delivery = ports.createConversationDelivery({
      destination: receiptDestination,
      storage: ports.readStorage, commands: ports.conversationRequests, generation: () => writesTransport.generation,
      settleSend: id => conversationWrites.settleSend(id),
      changed(id, messages) {
        if (ports.current === id) syncOutboxRows(messages);
        if (ports.modalChild?.id === id) ports.modalChild.view.syncOutboxRows(messages);
      },
    });
    ({ outboxes, receipts, saveReceipts, refreshOutbox, settleReceipt, cancelReceipt,
      getReceipt: receiptFor, sending: sendingIds, local: unsentLocal } = delivery);
    conversationWrites = ports.createConversationWrites(writesTransport, { outboxes,
      onAccepted: (id, messages) => { if (ports.current === id) syncOutboxRows(messages); } });
    return { outboxes, receipts, saveReceipts, refreshOutbox, settleReceipt, cancelReceipt, receiptFor, sendingIds, unsentLocal, conversationWrites };
  }

  function initSender() {
    // 子の会話のモーダルの入力欄も同じ配送の核を使う。
    chatSender = createSender({
      destination: receiptDestination,
      t, accept: acceptMainMessage, limitOp: ports.limitOp, randomId, receipts, saveReceipts,
      scheduled: (sessionId) => { ports.schedules.disarm(sessionId); ports.paintArmed(); },
      clearSent: clearSentDraft,
      say: (text) => { ports.$('settingsError').textContent = text; },
    });
  }

  return { repaintSendFailures, markFailedMessage, hasFailedOutbox, syncOutboxRows, receiveOutbox, acceptChatMessage, captureSendSettings, submit, initDelivery, initSender };
}
