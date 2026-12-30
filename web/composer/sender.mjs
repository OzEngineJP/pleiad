// 入力欄から会話へ送る配送の核。
// 「入力欄 × 送る先の会話」の組で動く: メインの会話の入力欄（web/client.mjs の submit）と、子の会話のモーダルの入力欄が同じものを使う。
//   - 本文と添付から送る文を作る（文中の印はそのまま、文中に無い添付だけ末尾に印を足す）
//   - 日時を指定した送信は予定として置く（応答が届かず送り直しても同じ予定を二重に作らない）
//   - 送信は受け取り（receipts）で冪等にする（応答が失われたまま読み直しても二重に送らない）
// 送る前の確かめ（編集中・シェル・書けない待ち・設定の保存待ち・/compact）と、送った後の欄の片付けは呼び出し側が持つ。
// 状態（送信中の集合・受け取り・予定の印）は入力欄ごとに呼び出し側が渡す（会話の id で引く）。
export const NL = String.fromCharCode(10);
// PC で所属を読めない間の受け取り専用。サーバーには渡さない。
export const UNKNOWN_WORKSPACE = 'unknown';

/** 本文と添付から、エージェントへ送る文を作る。文中の印（[添付] パス）にある添付は足さず、無いものだけ末尾に印で足す */
export function composeSend({ text, attachments, inDoc, attachedKey, attachmentLine, agentLang }) {
  const tail = attachments.filter((a) => !inDoc.has(attachedKey(a.path)));
  return [String(text).trim(), tail.map((a) => attachmentLine(agentLang, a.path)).join(NL)].filter(Boolean).join(NL + NL);
}

/** 送る添付（画面の添付の札 → 送る形） */
export const sendAttachments = (ordered) => ordered.map((a) => ({ path: a.path, name: a.name, mime: a.mime ?? '' }));

/**
 * @param {object} d
 * @param {(key: string, args?: object) => string} d.t
 * @param {(command: string, args: object, options?: object) => Promise<any>} [d.cmd]
 * @param {(request: object) => Promise<void>} [d.accept]
 * @param {(op: string, args: object) => Promise<any>} d.limitOp
 * @param {() => string} d.randomId
 * @param {Map<string, object>} d.receipts 会話 id → 送りかけの要求（再読み込みを越えて持つ。saveReceipts で保存）
 * @param {(messageId: string) => void} d.saveReceipts
 * @param {(id?: string) => object | null} [d.destination] 今選んでいるワークスペースとホスト
 * @param {(sessionId: string) => Promise<object[]>} [d.refreshOutbox] 送信待ちを読み直す
 * @param {(sessionId: string) => void} d.scheduled 予定を置いた（時刻のチップを外す）
 * @param {(sessionId: string, text: string, attachments: object[]) => void} d.clearSent 送った分の下書きを片付け、保存は裏で進める
 * @param {(sessionId: string, request: object, full: string, ordered: object[]) => void} [d.beforeSend] 送る前に仮の添付を覚える
 * @param {(sessionId: string, request: object, full: string) => void} [d.afterSend] 送った後の仮の行
 * @param {(text: string) => void} d.say 理由の一行（成功のときは ''）
 */
export function createSender(d) {
  const accept = d.accept ?? ((request, options) => d.cmd('sendMessage', request, options));
  const scheduleSend = d.scheduleSend ?? (request => d.limitOp('sessions.scheduleSend', request));
  const scheduleAttempts = new Map();   // 予定を置く応答が届かず送り直しても、同じ予定を二重に作らない
  function checkDestination(receipt, target) {
    if (receipt.sessionId && !receipt.hostId && !receipt.creationRequest?.hostId) return;
    const current = d.destination?.(receipt.sessionId ?? target);
    // 会話が決まったら、画面が別の所に移ってもその会話のホストへ送る。
    if ((receipt.hostId && receipt.hostId !== current?.hostId) ||
        (receipt.creationRequest?.hostId && receipt.creationRequest.hostId !== current?.hostId)) {
      throw new Error(d.t('chat.send.destinationChanged'));
    }
    if (receipt.sessionId) return;
    if (!receipt.workspaceId || (target
      ? !current?.creationRequestId || current.creationRequestId !== receipt.creationRequest?.requestId
      : receipt.workspaceId !== current?.workspaceId)) {
      throw new Error(d.t('chat.send.destinationChanged'));
    }
  }
  return {
    capture({ sessionId, text, ordered, agentLang, inDoc, attachedKey, attachmentLine, settings, revision }) {
      const attachments = sendAttachments(ordered);
      const prompt = composeSend({ text, attachments, inDoc, attachedKey, attachmentLine, agentLang });
      const destination = sessionId ? null : d.destination?.();
      if (!sessionId && !destination?.workspaceId) throw new Error(d.t('chat.send.destinationChanged'));
      const scope = destination && { workspaceId: destination.workspaceId, hostId: destination.hostId };
      return { sessionId, ...scope, messageId: d.randomId(), prompt, ...(attachments.length ? { attachments } : {}), settings, revision };
    },
    async sendCaptured(key, captured, resolveSession, refreshSettings, target) {
      if (!key && !captured.workspaceId) throw new Error(d.t('chat.send.destinationChanged'));
      let receipt = d.receipts.get(key);
      checkDestination(captured, target);
      if (receipt && receipt !== captured) checkDestination(receipt, target);
      if (!refreshSettings && receipt && !receipt.workspaceId && receipt.revision === undefined) {
        const { sessionId, messageId } = receipt;
        await accept(receipt, { timeoutMs: 15_000 });
        d.receipts.delete(key);
        d.saveReceipts(messageId);
        return { sessionId, messageId, revision: undefined };
      }
      if (receipt && captured.messageId !== receipt.messageId) throw new Error(d.t('chat.send.unknownPrevious'));
      receipt ??= captured;
      d.receipts.set(key, receipt);
      d.saveReceipts(receipt.messageId);
      const sessionId = receipt.sessionId ?? target ?? await resolveSession();
      if (!sessionId) throw new Error(d.t('app.noReply'));
      if (!receipt.sessionId) {
        receipt = { ...receipt, sessionId };
        d.receipts.set(key, receipt);
        d.saveReceipts(receipt.messageId);
      }
      checkDestination(receipt);
      const { revision, creationRequest, dispatchedSettings, workspaceId, hostId, ...request } = receipt;
      // 失敗しても受け取りは残す。送れなかった発言は会話の中の吹き出しに残り、［再送する］は同じ発言（同じ messageId）として送り直す
      try {
        await accept(request, { timeoutMs: 15_000, ...(refreshSettings && {
          prepareSend: async (payload, read, waited) => {
            // 応答を失った送信は、サーバーが同じ要求として扱えるように送出済みの設定を再利用する。
            const settings = dispatchedSettings === undefined
              ? await refreshSettings(payload, read, waited)
              : dispatchedSettings ?? undefined;
            checkDestination(receipt);
            receipt.dispatchedSettings = settings ?? null;
            d.saveReceipts(receipt.messageId);
            return { ...payload, settings };
          },
        }) });
      } catch (error) {
        if (error.commandRejected && dispatchedSettings === undefined) {
          delete receipt.dispatchedSettings;
          d.saveReceipts(receipt.messageId);
        }
        throw error;
      }
      d.receipts.delete(key);
      d.saveReceipts(receipt.messageId);
      return receipt;
    },
    /**
     * 1 通送る。失敗は投げる（呼び出し側が理由の一行にする）。成功か「すでに届いていた」なら true、何も送らなかったなら false
     * @param {object} o
     * @param {string} o.sessionId 送る先の会話
     * @param {string} o.text 欄の本文
     * @param {object[]} o.ordered 添付の札（並び順）
     * @param {number|null} [o.at] 日時を指定した送信
     * @param {string} o.agentLang 添付の印を書く言語
     * @param {Set<string>} o.inDoc 文中の印の添付の鍵
     * @param {(path: string) => string} o.attachedKey
     * @param {(lang: string, path: string) => string} o.attachmentLine
     * @param {string} [o.cwd]
     * @param {string} [o.mode]
     */
    async send({ sessionId, text, ordered, at = null, agentLang, inDoc, attachedKey, attachmentLine, cwd, mode, revision }) {
      if (!sessionId) throw new Error(d.t('app.noReply'));
      const attachments = sendAttachments(ordered);
      const full = composeSend({ text, attachments, inDoc, attachedKey, attachmentLine, agentLang });
      const args = { sessionId, prompt: full, cwd: cwd || undefined, mode, ...(attachments.length ? { attachments } : {}) };
      // 日時を指定した送信は、送信待ちではなく予定として置く（時刻が来たら同じ送信待ちへ入る。core/send-schedule.mjs）
      if (at) {
        const key = `${full}\n${at}`;
        let scheduleAttempt = scheduleAttempts.get(sessionId);
        if (scheduleAttempt?.key !== key) {
          scheduleAttempt = { key, messageId: d.randomId() };
          scheduleAttempts.set(sessionId, scheduleAttempt);
        }
        await scheduleSend({ sessionId, prompt: full, at, messageId: scheduleAttempt.messageId,
          ...(args.cwd ? { cwd: args.cwd } : {}), ...(args.mode ? { mode: args.mode } : {}), ...(attachments.length ? { attachments } : {}) });
        if (scheduleAttempts.get(sessionId) === scheduleAttempt) scheduleAttempts.delete(sessionId);
        d.scheduled(sessionId);
        d.clearSent(sessionId, text, attachments, revision);
        d.say('');
        return true;
      }
      const previous = d.receipts.get(sessionId);
      if (previous) {
        const known = (await d.refreshOutbox(sessionId)).find((m) => m.id === previous.messageId);
        if (!known && previous.prompt !== full) throw new Error(d.t('chat.send.unknownPrevious'));
        if (known && previous.prompt === full) {
          d.clearSent(sessionId, text, attachments, revision);
          d.receipts.delete(sessionId); d.saveReceipts(previous.messageId);
          return true;
        }
      }
      const request = previous && previous.prompt === full ? previous : { ...args, messageId: d.randomId() };
      d.receipts.set(sessionId, request); d.saveReceipts(request.messageId);
      d.beforeSend(sessionId, request, full, ordered);
      await accept(request);
      d.afterSend(sessionId, request, full);
      d.clearSent(sessionId, text, attachments, revision);
      d.receipts.delete(sessionId); d.saveReceipts(request.messageId);
      d.say('');
      return true;
    },
  };
}
