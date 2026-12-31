import { shortPath } from './worktree-ui.mjs';
import { writeClipboard } from './clipboard.mjs';
import { t } from './i18n.mjs';
import { whenText } from './schedule-times.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';

export function createChatOutbox(ports, renderOutbox) {
  let scheduleActions, limitOp, schedules;

  /** 入力欄の上は送信予定だけ。送った発言は会話の中の吹き出しに出す（送信待ち・保留は conversation-view.mjs の syncOutboxRows、送りかけは paintReceiptRow） */
  function paintOutbox() {
    renderOutbox(ports.$('outbox'), schedules.forSession(ports.current), scheduleActions);
    paintReceiptRow(ports.mainView, ports.current, () => ports.submit({ retry: true }));
    // 保留の件数で「再開」の字が変わる（renderSessions より先に届くこともある）
    ports.syncResume();
  }

  /**
   * 送りかけの発言の吹き出しを、会話（view。主か子のモーダル）の中に出す・描き直す。応答を待つ間は「送信中」、応答が無かったものは
   * 「送信結果を確認できません」、送れなかったものは「送れませんでした · 理由」。ページを開き直したあとの受け取りは、結果不明として出す。
   * サーバーの送信待ちが持っている発言の姿はそちらが決める（conversation-view.mjs の syncOutboxRows）ので、受け取りは捨てる。
   * retry: 吹き出しの［再送する］（欄ごとの送り直し）
   */
  function paintReceiptRow(view, id, retry) {
    const receipt = ports.receiptFor(id);
    if (!receipt || (view === ports.mainView && ports.loadingSession && ports.loadingSession !== ports.freshSessionId)) return;
    const sending = ports.conversationWrites.isSending(receipt.messageId) || ports.sendingIds.has(receipt.messageId);
    let row = view.messageRow(receipt.messageId);
    // サーバーの送信待ちに載った・もう会話の行になって渡った（送信中の印も、送れなかった印も付いていない）: 役目を終えた
    if ((ports.outboxes.get(id) ?? []).some(m => m.id === receipt.messageId)
      || (!sending && row && !row.dataset.unsent && !row.dataset.deliverySending)) { ports.settleReceipt(receipt.messageId); return; }
    row ??= view.ensureMessageRow(receipt.messageId, receipt.prompt, new Date().toISOString());
    if (sending) {
      const starting = !id && ['cloud-stopped', 'cloud-starting'].includes(ports.plusHost?.status?.state);
      if (row.dataset.unsent || !row.dataset.deliverySending || starting !== Boolean(row.dataset.cloudStarting)) {
        if (starting) row.dataset.cloudStarting = '1';
        else delete row.dataset.cloudStarting;
        view.markDelivery(row, 'sending');
      }
      return;
    }
    const local = ports.unsentLocal.get(receipt.messageId) ?? { kind: 'unknown' };
    if (row.dataset.unsent === local.kind) return;
    const action = !receipt.sessionId && !receipt.workspaceId ? { copy: async () => { if (!await writeClipboard(receipt.prompt)) throw new Error(t('timeline.code.copyFailed')); } } : { retry };
    view.paintUnsentRow(row, local.kind, { error: local.error, leave: ['cancel'], act: { ...action, cancel: () => ports.cancelReceipt(receipt) } });
  }

  function restoreScheduled(entry) {
    if (ports.current !== entry.sessionId) return;
    const prompt = entry.args?.prompt ?? '';
    const field = ports.$('prompt');
    const current = field.value;
    if (current.trim()) field.setRangeText(`${prompt}\n\n`, 0, 0);
    else field.value = prompt;
    for (const a of entry.args?.attachments ?? []) {
      if (!ports.attachedByPath(a.path)) ports.attached.push({ path: a.path, name: a.name ?? shortPath(a.path), kind: 'file', mime: a.mime ?? '', from: 'host' });
    }
    schedules.arm(entry.sessionId, entry.at);
    ports.renderAttached(); ports.fitPrompt(); paintArmed();
    ports.saveDraft().catch(() => {});
    ports.$('prompt').focus();
  }

  /** 時刻のチップ「◷ 10/4（日）9:00 ×」と、入力欄の下の「送ると、〜の送信予定にし直します」 */
  function paintArmed() {
    const at = schedules.armed(ports.current);
    const chip = ports.$('armedChip'), note = ports.$('armedNote');
    const was = !chip.hidden;
    setShownOnChange(chip, Boolean(at), { kind: 'fast' });
    if (was !== Boolean(at)) ports.controls.fit();
    if (!at) { if (note.dataset.armed) { setShownOnChange(note, false, { kind: 'fast' }); delete note.dataset.armed; } return; }
    ports.$('armedText').textContent = whenText(at);
    note.dataset.armed = '1';
    note.classList.remove('quiet');
    note.textContent = t('schedule.armedNoteEdit', { when: whenText(at) });
    setShownOnChange(note, true, { kind: 'fast' });
  }

  function receiveSchedules(ev) {
    schedules.receive(ev.entries);
  }

  /** いま日時を指定して送れるか（送る中身があり、シェルの形でなく、送れる会話か） */
  function canScheduleHere() { return Boolean((ports.$('prompt').value.trim() || ports.attached.length) && !ports.composerShellMode && !ports.retiredHere()); }

  function syncSendMore() { ports.$('sendMore').disabled = !canScheduleHere() || ports.$('send').disabled; }

  function initSubmissions() {
    const submittingMessages = new Set();
    scheduleActions = {
      get sendBlocked() { return ports.connStatus?.sendBlocked; },
      now: entry => schedules.sendNow(entry.id, entry.hostId),
      cancel: entry => schedules.cancel(entry.id, entry.hostId),
      async edit(entry) {
        const taken = await schedules.cancel(entry.id, entry.hostId);
        if (taken?.entry && ports.sessionHost(entry.sessionId) === entry.hostId) restoreScheduled(taken.entry);
      },
    };
    return { submittingMessages };
  }

  function initSchedules() {
    limitOp = ports.conversationSupport.invoke;
    schedules = ports.createConversationSchedules({
      invoke: limitOp,
      hostFor: id => id ? ports.sessionHost(id) : ports.mainHostId(),
      remoteEntries: ports.remoteSchedules,
      generation: () => ports.transport.generation,
      changed(entries) {
        paintOutbox();
        ports.workComposer?.paintOutbox();
        ports.syncWorkResume();
        ports.renderSessions();
        ports.channelsUi.schedulesChanged(entries);
      },
    });
    return { limitOp, schedules };
  }

  function mountSchedule() {
    const sendMenu = ports.chatComposer.useSchedule({
      context: () => ({ available: canScheduleHere() }),
      // 窓を閉じても動き続けるか（常駐しているか）。動き続けないときだけ、面の一言「閉じている間は送れません」を出す
      environment: async () => ports.channelActions.scheduleEnvironment(ports.runtime.hostTimeZone,
        ports.current ? ports.hostOfSession(ports.current) : ports.mainHostId()),
      onSchedule: (at) => ports.submit({ at }),
      onSendNow: () => ports.submit({ at: null }) });
    ports.$('armedRemove').onclick = () => { schedules.disarm(ports.current); paintArmed(); ports.$('prompt').focus(); };
    // 時刻が近づくと「あと 7 時間」が変わる。予定のある会話を開いている間だけ、30 秒ごとに描き直す
    setInterval(() => { if (ports.current && schedules.forSession(ports.current).some(r => !r.held)) paintOutbox(); }, 30_000);
    return { sendMenu };
  }

  return { paintOutbox, paintReceiptRow, paintArmed, receiveSchedules, syncSendMore, initSubmissions, initSchedules, mountSchedule };
}
