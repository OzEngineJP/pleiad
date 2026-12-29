import { createVoiceDelivery } from '../voice/delivery.mjs';
import { setupVoice } from '../voice/index.mjs';
import { el, randomId } from '../dom.mjs';
import { t } from '../i18n.mjs';
import { createChatVoiceSender } from '../voice/chat-send.mjs';
import { isOwnHost } from '../host-ref.mjs';

export function createChatVoice(ports) {
  let voiceDelivery, voiceUi, submitVoiceText, chatCall = null;

  const voiceWraps = new WeakMap();

  function initVoiceDelivery() {
    // 会話の本文の面（web/conversation-view.mjs。-5）。進行中のターン（live-turn.mjs）と履歴の面（history-pane.mjs）の実例、
    // 履歴を読む間の出来事の取り置き、筋への行の置き方をこの実例が持つ。今の関数名は、この実例への薄い委任として残す。
    // 部品は state.current などを直に読まない。主の会話の値は下の hooks で渡す。
    // 声で送った発言の配送の一行（3 つの言い方。web/voice/delivery.mjs）。入力欄から送った発言の言い方は変えない
    voiceDelivery = createVoiceDelivery({ cancel: (item) => ports.conversationRequests.messageAction(ports.current, item.id, 'cancel') });
    return { voiceDelivery };
  }

  // The workspace picker and router use the real host id for the base host.
  const chatSignal = () => ports.plusHost?.chatVoiceSignal;
  function sameHost(id) {
    if (!ports.plusHost) return true;
    const here = host => isOwnHost(host) || (host && host === ports.plusHost.status.host?.id);
    if (!ports.runtime.voice || !here(ports.mainHostId?.())) return false;
    if (!id) return true;
    const owner = ports.sessionHost(id);
    return owner == null ? id === ports.freshSessionId : here(owner);
  }

  function initVoice() {
    // 通話モード（承認済み 2026-10-06。web/voice/、docs/specs/web.md）。部品を差し込む口は 1 か所ずつ: Chats の会話はこの下の voiceUi.mount、スレッドは web/channels/thread.mjs
    voiceUi = setupVoice({
      token: ports.token, invoke: ports.conversationSupport.invoke,
      openChatVoiceSocket: ports.openChatVoiceSocket, chatSignal,
      openSettings: () => ports.settingsConnection.openSettings('voice'),
      available: () => ports.runtime.voice === true,
    });
    return { voiceUi };
  }

  function mountVoice() {
    // 会話を開くまでは ID が付いても下書きを使い、その会話を開いた後も同じ下書きを使う。
    const dictationTarget = () => {
      const { current, draft } = ports;
      return !current || current === draft.sessionId ? draft : current;
    };
    voiceUi.dictation.mount(ports.chatComposer, dictationTarget, () => sameHost(ports.current) && !ports.retiredHere(),
      () => ({ place: ports.current ? { sessionId: ports.current } : null }));
    chatCall = voiceUi.mount({
      id: 'chat',
      canStart: () => !ports.retiredHere() && sameHost(ports.current),
      botCall() {
        const id = ports.current;
        if (!id) return null;
        const session = ports.sessions.find(s => s.id === id);
        return ports.channelsUi?.botCall(ports.hostOfSession(id), session?.bot);
      },
      header: document.querySelector('body > main > header.top'), headerBefore: ports.$('todoEntry'),
      composer: ports.chatComposer.voiceSlot(),
      main: document.querySelector('body > main'), log: ports.$('log'), overlay: ports.$('logFrame'), replyScope: () => ports.$('log'),
      tail: {
        // 本物の行と同じ入れ物（.mw > 筋 + .mw-body。wrap・place が作る）に入れて、同じ列・同じ幅の規則で出す。「止める」の行も同じ列へ（一度だけ包む）
        place: (node) => ports.place(node.classList.contains('mw') ? node : (voiceWraps.get(node) ?? voiceWraps.set(node, ports.wrap(node)).get(node))), rows: ports.thread,
        isRow: (node) => node.classList.contains('mw') && Boolean(node.querySelector('.m.user')),   // 会話の列の行は .mw の中に .m.user が入る
        markHost: (row) => row.querySelector('.m.user > .who > span'),
        createRow: () => { const m = el('div', 'm user'); m.append(ports.whoLine(t('chat.message.you'), new Date().toISOString())); const body = el('div', 'body'); m.append(body); return { el: ports.wrap(m), body }; },
      },
      target: () => ({ kind: 'chat', sessionId: ports.current && ports.current !== ports.freshSessionId ? ports.current : null }),
      // 送り先は発言を確定した時の会話（target）。新しい会話の欄（sessionId: null）なら、そのとき会話を作る
      send: (text, target) => submitVoiceText(text, target ? { sessionId: target.sessionId ?? null, fresh: !target.sessionId } : null),
      sendTo: (target, text) => submitVoiceText(text, { sessionId: target.sessionId ?? null }),
      follow: () => { const log = ports.$('log'); if (log.scrollHeight - log.scrollTop - log.clientHeight < 160) log.scrollTop = log.scrollHeight; },
    });
  }

  function initVoiceSender() {
    /**
     * 通話で確定した発言を会話へ送る（web/voice/index.mjs の slot.send）。入力欄を通さず、sendMessage へ直に渡して会話の行に置く
     * （状態は声の 3 つの言い方。web/voice/chat-send.mjs・delivery.mjs）。入力欄の書きかけには触れない
     */
    submitVoiceText = createChatVoiceSender({
      canSend: sameHost, signal: chatSignal,
      operations: ports.conversationRequests, randomId, freshId: () => ports.freshSessionId, delivery: voiceDelivery,
      currentId: () => ports.current,
      isDeletedBot: id => ports.sessions.find(s => s.id === id)?.deletedBot,
      ensureSession: async () => {
        const id = ports.current ?? await (ports.creatingSession ?? ports.startNew());
        return ports.current === id ? id : null;
      },
      settingsSettled: async (id) => { await ports.settingsWrites.get(id)?.catch(() => {}); await ports.modeWrites.get(id); },
      // その会話を開いて落ち着いているときだけ、入力欄の今の設定（メインの送信と同じ settings）。開き途中・移った後は添えない
      captureSettings: (id) => {
        if (ports.current !== id || ports.busy || ports.loadingSession) return undefined;
        const settings = ports.captureSendSettings();
        return typeof settings?.worktreePending === 'boolean' ? settings : undefined;
      },
      place: (sessionId, messageId, text) => {
        if (ports.messageRow(messageId)) return;
        ports.markDelivery(ports.ensureMessageRow(messageId, text, new Date().toISOString()), 'sending');
        ports.syncOutboxRows(ports.outboxes.get(sessionId) ?? []);
      },
    });
  }

  /** Chats の会話の ⋮ に出す通話の項目（{ label, onClick }。出さないときは null。web/ui/side-tools/conversation-panels.mjs） */
  const callEntry = () => chatCall?.menuItem() ?? null;

  return { initVoiceDelivery, initVoice, mountVoice, initVoiceSender, callEntry };
}
